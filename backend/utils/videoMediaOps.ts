import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";

export type StitchTransitionMode = "cut" | "crossfade";

export interface VideoProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export interface TrimVideoOptions {
  startSec?: number;
  endSec: number;
  excludeAudio?: boolean;
}

export interface StitchVideoOptions {
  transition?: StitchTransitionMode;
  excludeAudio?: boolean;
  trimDuplicateFrames?: boolean;
}

function extractFfmpegError(stderr: string | undefined, fallback: string): string {
  const raw = (stderr || "").trim();
  if (!raw) return fallback;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith("ffmpeg version") &&
        !l.startsWith("built with") &&
        !l.startsWith("configuration:") &&
        !l.startsWith("lib") &&
        !l.startsWith("Input #") &&
        !l.startsWith("Metadata:") &&
        !l.startsWith("Stream #") &&
        !l.startsWith("Duration:") &&
        !l.startsWith("major_brand") &&
        !l.startsWith("minor_version") &&
        !l.startsWith("compatible_brands") &&
        !l.startsWith("encoder"),
    );
  const concise = lines.slice(-3).join(" | ").trim();
  return concise || fallback;
}

function runProcess(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            reject(new Error(`${cmd} is not installed on the gateway server (install ffmpeg in backend/Dockerfile or on the host).`));
            return;
          }
          reject(new Error(extractFfmpegError(stderr, err.message)));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

function parseFps(raw?: string): number {
  if (!raw) return 24;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.max(8, Math.min(60, num / den));
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) && n >= 8 && n <= 60 ? n : 24;
}

export async function probeVideoStream(diskPath: string): Promise<VideoProbeInfo> {
  try {
    const out = await runProcess("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,width,height,r_frame_rate",
      "-of",
      "json",
      diskPath,
    ]);
    const parsed = JSON.parse(out || "{}");
    const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === "video");
    const aStream = streams.find((s) => s.codec_type === "audio");
    const dur = Number(parsed.format?.duration);
    return {
      durationSec: Number.isFinite(dur) && dur > 0 ? dur : 2.0,
      width: Number(vStream?.width) || 768,
      height: Number(vStream?.height) || 512,
      fps: parseFps(vStream?.r_frame_rate),
      hasAudio: Boolean(aStream),
    };
  } catch {
    return { durationSec: 2.0, width: 768, height: 512, fps: 24, hasAudio: false };
  }
}

export async function trimVideoFile(
  diskPath: string,
  opts: TrimVideoOptions,
): Promise<{
  buffer: Buffer;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}> {
  const probe = await probeVideoStream(diskPath);
  const startSec = Math.max(0, Number.isFinite(opts.startSec ?? 0) ? (opts.startSec ?? 0) : 0);
  const rawEnd = Number.isFinite(opts.endSec) ? opts.endSec : probe.durationSec;
  const endSec = Math.min(probe.durationSec, Math.max(startSec + 0.1, rawEnd));
  if (endSec <= startSec + 0.05) {
    throw new Error("Trim range must be at least 0.1 seconds.");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-trim-"));
  const outPath = path.join(tmpDir, "trimmed.mp4");
  const keepAudio = probe.hasAudio && !opts.excludeAudio;

  try {
    const args: string[] = [
      "-y",
      "-i",
      diskPath,
      "-ss",
      startSec.toFixed(3),
      "-to",
      endSec.toFixed(3),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "18",
      ...(keepAudio ? ["-c:a", "aac", "-b:a", "192k"] : ["-an"]),
      "-movflags",
      "+faststart",
      outPath,
    ];
    await runProcess("ffmpeg", args);
    return {
      buffer: fs.readFileSync(outPath),
      durationSec: Number((endSec - startSec).toFixed(2)),
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      hasAudio: keepAudio,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function stitchVideoFiles(
  diskPaths: string[],
  opts: StitchVideoOptions = {},
): Promise<{
  buffer: Buffer;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  durationSec: number;
}> {
  if (diskPaths.length < 2) {
    throw new Error("At least 2 video clips are required to stitch.");
  }
  const transition: StitchTransitionMode =
    opts.transition === "crossfade" ? "crossfade" : "cut";
  const excludeAudio = Boolean(opts.excludeAudio);
  const trimDup = opts.trimDuplicateFrames !== false;

  const probes = await Promise.all(diskPaths.map((p) => probeVideoStream(p)));
  const targetW = Math.max(2, Math.round(probes[0].width / 2) * 2);
  const targetH = Math.max(2, Math.round(probes[0].height / 2) * 2);
  const targetFps = Math.max(8, Math.min(60, Math.round(probes[0].fps) || 24));
  const includeAudio = !excludeAudio && probes.some((p) => p.hasAudio);
  const oneFrameSec = 1 / targetFps;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-stitch-"));
  const outPath = path.join(tmpDir, "stitched.mp4");

  try {
    const args: string[] = ["-y"];
    for (const p of diskPaths) {
      args.push("-i", p);
    }

    const filters: string[] = [];
    const effDurs: number[] = [];

    for (let i = 0; i < diskPaths.length; i++) {
      const pr = probes[i];
      const trimStart = transition === "cut" && trimDup && i > 0 ? oneFrameSec : 0;
      const effDur = Math.max(0.15, pr.durationSec - trimStart);
      effDurs.push(effDur);

      const vParts = [
        `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease:flags=lanczos`,
        `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=black`,
        "setsar=1",
        `fps=${targetFps}`,
        `settb=1/${targetFps}`,
        "format=yuv420p",
      ];
      if (trimStart > 0) {
        vParts.push(`trim=start=${trimStart.toFixed(4)}`, "setpts=PTS-STARTPTS");
      } else {
        vParts.push("setpts=PTS-STARTPTS");
      }
      filters.push(`[${i}:v]${vParts.join(",")}[v${i}]`);

      if (includeAudio) {
        if (pr.hasAudio) {
          const aParts = [
            "aformat=sample_rates=48000:channel_layouts=stereo",
            ...(trimStart > 0 ? [`atrim=start=${trimStart.toFixed(4)}`] : []),
            "asetpts=PTS-STARTPTS",
          ];
          if (transition === "cut") {
            const fadeD = Math.min(0.03, effDur * 0.2);
            if (i > 0) aParts.push(`afade=t=in:st=0:d=${fadeD.toFixed(4)}`);
            if (i < diskPaths.length - 1) {
              const fadeStart = Math.max(0, effDur - fadeD);
              aParts.push(`afade=t=out:st=${fadeStart.toFixed(4)}:d=${fadeD.toFixed(4)}`);
            }
          }
          filters.push(`[${i}:a]${aParts.join(",")}[a${i}]`);
        } else {
          filters.push(
            `anullsrc=r=48000:cl=stereo,atrim=duration=${effDur.toFixed(4)},asetpts=PTS-STARTPTS[a${i}]`,
          );
        }
      }
    }

    let vOut = "[vout]";
    let aOut = "[aout]";
    let totalDur = effDurs.reduce((a, b) => a + b, 0);

    if (transition === "cut") {
      const vInputs = diskPaths.map((_, i) => `[v${i}]`).join("");
      filters.push(`${vInputs}concat=n=${diskPaths.length}:v=1:a=0${vOut}`);
      if (includeAudio) {
        const aInputs = diskPaths.map((_, i) => `[a${i}]`).join("");
        filters.push(`${aInputs}concat=n=${diskPaths.length}:v=0:a=1${aOut}`);
      }
    } else {
      // Matched A/V crossfade: both video xfade and audio acrossfade use exact same `d` per seam
      let curV = "[v0]";
      let curA = "[a0]";
      let accDur = effDurs[0];
      for (let i = 1; i < diskPaths.length; i++) {
        const d = Math.min(0.2, effDurs[i - 1] * 0.35, effDurs[i] * 0.35);
        const offset = Math.max(0.05, accDur - d);
        const nextV = i === diskPaths.length - 1 ? vOut : `[vx${i}]`;
        filters.push(
          `${curV}[v${i}]xfade=transition=fade:duration=${d.toFixed(4)}:offset=${offset.toFixed(4)}${nextV}`,
        );
        curV = nextV;
        if (includeAudio) {
          const nextA = i === diskPaths.length - 1 ? aOut : `[ax${i}]`;
          filters.push(`${curA}[a${i}]acrossfade=d=${d.toFixed(4)}:c1=tri:c2=tri${nextA}`);
          curA = nextA;
        }
        accDur = offset + effDurs[i];
      }
      totalDur = accDur;
    }

    args.push("-filter_complex", filters.join(";"), "-map", vOut);
    if (includeAudio) {
      args.push("-map", aOut, "-c:a", "aac", "-b:a", "192k");
    } else {
      args.push("-an");
    }
    args.push(
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "18",
      "-movflags",
      "+faststart",
      outPath,
    );

    await runProcess("ffmpeg", args);
    return {
      buffer: fs.readFileSync(outPath),
      width: targetW,
      height: targetH,
      fps: targetFps,
      hasAudio: includeAudio,
      durationSec: Number(totalDur.toFixed(2)),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
