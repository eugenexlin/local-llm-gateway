import http from "http";
import https from "https";
import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";
import { getServers, selectModel } from "../config";
import { getModelInfo } from "./serverHealth";
import type { VideoJobMode } from "./videoJobManager";

export interface EnhanceVideoPromptInput {
  prompt: string;
  mode: VideoJobMode;
  enableAudio: boolean;
  chatModel?: string;
}

export interface EnhanceVideoPromptResult {
  enhancedPrompt: string;
  modelUsed: string;
}

function selectChatModel(
  requestedModel?: string,
): { baseUrl: string; modelName: string } | null {
  const info = getModelInfo();
  if (requestedModel) {
    const match = selectModel(requestedModel);
    if (match) return { baseUrl: match.model.url, modelName: match.model.name };
  }
  const servers = getServers();
  // Prefer models explicitly tagged as chat first, then any non-image/non-video model
  for (const pass of [0, 1]) {
    for (const server of servers) {
      for (const model of server.models) {
        const t = info[model.name]?.type;
        if (t === "image" || t === "video") continue;
        if (pass === 0 && t !== "chat") continue;
        return { baseUrl: model.url, modelName: model.name };
      }
    }
  }
  return null;
}

function postJson(
  baseUrl: string,
  endpointPath: string,
  body: Record<string, unknown>,
  timeoutMs = 90_000,
): Promise<{ statusCode: number; json: any }> {
  return new Promise((resolve, reject) => {
    const url = `${baseUrl.replace(/\/+$/, "")}${endpointPath}`;
    const urlObj = new URL(url);
    const payload = JSON.stringify(body);
    const transport = urlObj.protocol === "https:" ? https : http;

    const req = transport.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port || (urlObj.protocol === "https:" ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload)),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          try {
            const raw = Buffer.concat(chunks).toString("utf8");
            const json = raw ? JSON.parse(raw) : {};
            resolve({ statusCode: res.statusCode ?? 502, json });
          } catch (err) {
            reject(err);
          }
        });
        res.on("error", reject);
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error("Prompt enhancement request timed out"));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function cleanEnhancedText(raw: string): string {
  // Strip reasoning blocks (<think>...</think>) emitted by reasoning LLMs
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  // Strip accidental markdown code fences or surrounding quotes
  text = text.replace(/^```[\w-]*\s*/i, "").replace(/\s*```$/, "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text.replace(/\s+/g, " ").trim();
}

export async function enhanceVideoPrompt(
  input: EnhanceVideoPromptInput,
): Promise<EnhanceVideoPromptResult> {
  const target = selectChatModel(input.chatModel);
  if (!target) {
    throw new Error("No chat LLM is configured on this gateway to enhance prompts.");
  }

  const modeHint =
    input.mode === "i2v"
      ? "This is an Image-to-Video prompt: describe natural, physically plausible motion bringing the existing starting photograph to life without contradicting its framing."
      : input.mode === "transition"
        ? "This is a Start-to-End keyframe transition prompt: describe smooth continuous subject and camera motion bridging the start frame seamlessly into the end frame."
        : "This is a Text-to-Video prompt: establish the scene, subject details, continuous physical motion, lighting, and camera movement.";

  const audioHint = input.enableAudio
    ? "Include natural, concrete diegetic ambient audio and sound effects matching the action (e.g. footsteps, wind, room tone, soft music, or clear spoken cadence)."
    : "Do not describe audio or sound because audio generation is disabled.";

  const systemPrompt = [
    "You are an expert cinematography prompt writer for the LTX-2.5 audio-video diffusion model.",
    "Rewrite the user's brief idea into a single rich, vivid paragraph (3 to 5 sentences, 60 to 110 words).",
    modeHint,
    audioHint,
    "Keep motion smooth and anatomically coherent (avoid abrupt 180-degree spins or chaotic cuts).",
    "Output ONLY the final rewritten prompt paragraph with no preamble, no labels, no bullet points, and no quotes.",
  ].join(" ");

  const resp = await postJson(target.baseUrl, "/chat/completions", {
    model: target.modelName,
    temperature: 0.7,
    max_tokens: 350,
    stream: false,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: input.prompt },
    ],
  });

  if (resp.statusCode < 200 || resp.statusCode >= 300) {
    const errMsg =
      resp.json?.error?.message ||
      (typeof resp.json?.error === "string" ? resp.json.error : null) ||
      `LLM returned HTTP ${resp.statusCode}`;
    throw new Error(errMsg);
  }

  const content = resp.json?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Chat LLM returned an empty response.");
  }

  const enhancedPrompt = cleanEnhancedText(content);
  if (!enhancedPrompt) {
    throw new Error("Chat LLM returned an empty enhanced prompt.");
  }
  return { enhancedPrompt, modelUsed: target.modelName };
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message));
      } else {
        resolve();
      }
    });
  });
}

export async function stitchVideoFiles(diskPaths: string[]): Promise<Buffer> {
  if (diskPaths.length < 2) {
    throw new Error("At least 2 video clips are required to stitch.");
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-stitch-"));
  const listPath = path.join(tmpDir, "clips.txt");
  const outPath = path.join(tmpDir, "stitched.mp4");
  try {
    const listContent = diskPaths
      .map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
      .join("\n");
    fs.writeFileSync(listPath, listContent, "utf8");

    try {
      // Fast lossless stream copy when clips share matching codec/resolution/audio layout
      await runFfmpeg([
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        outPath,
      ]);
    } catch {
      // Fallback: normalize video stream via libx264 + AAC when clips differ in stream params
      await runFfmpeg([
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "19",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        outPath,
      ]);
    }

    return fs.readFileSync(outPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
