import http from "http";
import * as crypto from "crypto";
import { Response } from "express";
import { selectModel } from "../config";
import database from "../database";
import { resolveVirtualModelRoute } from "./loraModelAlias";
import { prepareUpstreamBody } from "./proxy-util";
import {
  markRequestFinished,
  mintGatewayRequestId,
  registerRequest,
} from "./requestRegistry";
import {
  createStreamTimingState,
  flushStreamTiming,
  computeStreamTiming,
} from "./stream-timing";
import {
  ConversationContextMessage,
  ConversationMessageBlock,
  ConversationMessagePayload,
  createConversation,
  rowToSummary,
} from "./conversationStore";
import { appendCompletedTurn, prepareTurnContext } from "./conversationTurns";
import { getHarnessProfile } from "./systemPrompts";
import { getModelInfo } from "./serverHealth";
import { getMediaAssetForUser } from "./mediaStore";
import {
  DocumentArtifactSummary,
  getDocumentForUser,
  linkStandaloneDocumentsToConversation,
  toDocumentSummary,
} from "./documentStore";
import { hydrateUpstreamMessages } from "./visionHydrator";
import {
  streamUpstreamCompletionRound,
  ThinkTagStreamSplitter,
} from "./upstreamStreamClient";
import { buildDefaultHarnessToolRegistry } from "./tools/documentTools";
import { touchScratchWorkspace } from "./scratchStore";
import { CreatedImageArtifact, ToolRegistry } from "./tools/registry";
import {
  compactConversationContext,
  computeContextBudget,
} from "./contextCompactor";

export { ThinkTagStreamSplitter };

const MAX_TOOL_ROUNDS = Math.min(
  20,
  Math.max(1, parseInt(process.env.HARNESS_MAX_TOOL_ROUNDS || "10", 10) || 10),
);

export interface RunChatTurnParams {
  userId: string;
  keyId: string;
  apiKeyName: string | null;
  conversationId?: string;
  model: string;
  message: string;
  profileId?: string;
  customInstructions?: string | null;
  includeReasoningInContext?: boolean;
  includeMemories?: boolean;
  includeRecentMemory?: boolean;
  attachments?: ConversationMessagePayload["attachments"];
  documentIds?: string[];
  referencedConversationIds?: string[];
  incomingHeaders: http.IncomingHttpHeaders;
  res: Response;
  toolRegistry?: ToolRegistry;
}

function writeSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function getClientRequestId(headers: http.IncomingHttpHeaders): string | null {
  const raw = headers["x-request-id"];
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === "string" && raw[0].trim()) {
    return raw[0].trim();
  }
  return null;
}

function looksLikeUnsupportedToolsError(
  statusCode: number,
  message?: string,
): boolean {
  if (statusCode !== 400 && statusCode !== 422) return false;
  const lower = (message || "").toLowerCase();
  return (
    lower.includes("tool") ||
    lower.includes("function") ||
    lower.includes("unsupported")
  );
}

export async function runChatTurn(params: RunChatTurnParams): Promise<void> {
  const {
    userId,
    keyId,
    apiKeyName,
    model,
    profileId,
    customInstructions,
    includeReasoningInContext = false,
    includeMemories = true,
    includeRecentMemory = false,
    attachments,
    documentIds,
    referencedConversationIds,
    incomingHeaders,
    res,
  } = params;

  const trimmedMessage = (params.message || "").trim();
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  const hasDocuments = Array.isArray(documentIds) && documentIds.length > 0;
  const hasRefChats =
    Array.isArray(referencedConversationIds) &&
    referencedConversationIds.length > 0;
  if (!trimmedMessage && !hasAttachments && !hasDocuments && !hasRefChats) {
    res.status(400).json({
      error: "message, attachments, documentIds, or referencedConversationIds are required",
    });
    return;
  }

  const resolvedRoute = resolveVirtualModelRoute(
    model,
    { model, stream: true },
    incomingHeaders,
    selectModel,
  );
  if (!resolvedRoute) {
    res.status(404).json({
      error: "Model not found",
      message: `No server configured for model "${model}"`,
    });
    return;
  }

  const { match, loggedModel, loraSpec, upstreamModel, upstreamHeaders } =
    resolvedRoute;

  const discoveredInfo = getModelInfo();
  const modelMeta = discoveredInfo[loggedModel] ?? discoveredInfo[upstreamModel];
  const modelVisionFlag =
    match.model.supportsVision !== undefined
      ? match.model.supportsVision
      : modelMeta?.supportsVision;

  // Validate ownership of attached images
  let verifiedAttachments: ConversationMessagePayload["attachments"] | undefined;
  if (hasAttachments) {
    if (modelVisionFlag === false) {
      res.status(400).json({
        error:
          "Selected model does not support image inputs. Switch to a vision-capable model or remove attached images.",
        code: "VISION_NOT_SUPPORTED",
      });
      return;
    }

    verifiedAttachments = [];
    for (const att of attachments!) {
      if (!att || typeof att.assetId !== "string" || !att.assetId.trim()) {
        res.status(400).json({ error: "Invalid attachment: assetId is required" });
        return;
      }
      const found = getMediaAssetForUser(att.assetId.trim(), userId);
      if (!found) {
        res
          .status(404)
          .json({ error: `Attached media asset "${att.assetId}" not found` });
        return;
      }
      verifiedAttachments.push({
        assetId: found.asset.id,
        url: found.asset.url,
        mimeType: found.asset.mimeType,
        width: found.asset.width,
        height: found.asset.height,
        ...(typeof att.name === "string" && att.name.trim()
          ? { name: att.name.trim() }
          : typeof found.asset.metadata?.filename === "string"
            ? { name: found.asset.metadata.filename }
            : {}),
      });
    }
  }

  // Validate ownership of attached documents
  let verifiedDocuments: DocumentArtifactSummary[] | undefined;
  if (hasDocuments) {
    verifiedDocuments = [];
    for (const rawId of documentIds!) {
      const docId = typeof rawId === "string" ? rawId.trim() : "";
      if (!docId) {
        res.status(400).json({ error: "Invalid documentIds entry" });
        return;
      }
      const foundDoc = getDocumentForUser(docId, userId);
      if (!foundDoc) {
        res.status(404).json({ error: `Attached document "${docId}" not found` });
        return;
      }
      verifiedDocuments.push(toDocumentSummary(foundDoc.doc, 600));
    }
  }

  // Validate ownership of referenced past conversations
  let verifiedReferencedChats:
    | ConversationMessagePayload["referencedChats"]
    | undefined;
  if (hasRefChats) {
    const db = database.getDb();
    verifiedReferencedChats = [];
    const seenIds = new Set<string>();
    for (const rawRefId of referencedConversationIds!.slice(0, 5)) {
      const refId = typeof rawRefId === "string" ? rawRefId.trim() : "";
      if (!refId || seenIds.has(refId)) continue;
      seenIds.add(refId);
      const refRow = db
        ?.prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
        .get(refId, userId);
      if (!refRow) {
        res
          .status(404)
          .json({ error: `Referenced conversation "${refId}" not found` });
        return;
      }
      const refSummary = rowToSummary(refRow);
      verifiedReferencedChats.push({
        id: refSummary.id,
        title: refSummary.displayTitle,
        archived: refSummary.archived,
        updatedAt: refSummary.updatedAt,
        summaryText: refSummary.summaryText,
      });
    }
  }

  const effectiveUserText =
    trimmedMessage ||
    (verifiedDocuments?.length
      ? `Please review and summarize the attached document${verifiedDocuments.length > 1 ? "s" : ""}.`
      : verifiedReferencedChats?.length
        ? `Please review the referenced conversation${verifiedReferencedChats.length > 1 ? "s" : ""}.`
        : verifiedAttachments?.length
          ? "Please analyze the attached image."
          : "");

  let conversationId = params.conversationId?.trim() || "";
  if (!conversationId) {
    const created = createConversation(userId, {
      model: loggedModel,
      profileId: getHarnessProfile(profileId).id,
      customInstructions: customInstructions ?? null,
    });
    conversationId = created.id;
  }

  // Link standalone pre-conversation uploads to this conversation for cleanup
  if (verifiedAttachments?.length) {
    const db = database.getDb();
    if (db) {
      const linkStmt = db.prepare(
        `UPDATE media_assets SET conversation_id = ?
         WHERE id = ? AND user_id = ? AND kind = 'upload' AND conversation_id IS NULL`,
      );
      for (const att of verifiedAttachments) {
        linkStmt.run(conversationId, att.assetId, userId);
      }
    }
  }
  if (verifiedDocuments?.length) {
    linkStandaloneDocumentsToConversation(
      verifiedDocuments.map((d) => d.id),
      conversationId,
      userId,
    );
  }

  let prepared = prepareTurnContext(userId, conversationId, {
    userContent: effectiveUserText,
    attachments: verifiedAttachments,
    documents: verifiedDocuments,
    referencedChats: verifiedReferencedChats,
    includeMemories,
    includeRecentMemory,
    profileId,
    customInstructions,
  });
  if (!prepared) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }

  // Conservative automatic pre-turn deterministic compaction if approaching context limit
  let autoCompactionMarker: ConversationMessagePayload | undefined;
  const pendingDeltaTokens =
    Math.ceil(effectiveUserText.length / 3.5) +
    (verifiedAttachments?.length || 0) * 512 +
    (verifiedDocuments || []).reduce(
      (sum, d) => sum + Math.min(8000, d.estimatedTokens || 0),
      0,
    );
  const budget = computeContextBudget({
    contextLength: modelMeta?.contextLength ?? null,
    lastPromptTokens: prepared.conversation.lastPromptTokens,
    lastCompletionTokens: prepared.conversation.lastCompletionTokens,
    context: prepared.pinnedContext,
    pendingDeltaTokens,
  });

  if (budget.shouldAutoCompact) {
    const compacted = compactConversationContext(userId, conversationId, {
      reason: "auto",
    });
    if (compacted?.compacted) {
      autoCompactionMarker = compacted.markerMessage;
      const rePrepared = prepareTurnContext(userId, conversationId, {
        userContent: effectiveUserText,
        attachments: verifiedAttachments,
        documents: verifiedDocuments,
        referencedChats: verifiedReferencedChats,
        includeMemories,
        includeRecentMemory,
        profileId,
        customInstructions,
      });
      if (rePrepared) {
        prepared = rePrepared;
      }
    }
  }

  const hydrated = await hydrateUpstreamMessages(userId, prepared.contextForTurn, {
    allowVision: modelVisionFlag !== false,
    contextLength: modelMeta?.contextLength ?? null,
  });
  const shouldPurgeUpstreamCache = prepared.conversation.cachePurgePending;

  const gatewayRequestId = mintGatewayRequestId();
  const clientRequestId = getClientRequestId(incomingHeaders);
  const turnId = `turn-${crypto.randomUUID()}`;
  const userTimestamp = Date.now();
  const streamStartMs = Date.now();
  const fullUrl = `${match.model.url}/chat/completions`;

  if (process.env.SUPPRESS_CONSOLE !== "true") {
    const loraTag = loraSpec ? ` [LORA:${loraSpec}]` : "";
    console.log(
      `[HARNESS] [SERVER:${match.server.name}] [KEY:${keyId}] [REQ:${gatewayRequestId}] [CONV:${conversationId}]${loraTag} POST ${fullUrl}`,
    );
  }

  // Open typed SSE response stream
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("X-Gateway-Request-ID", gatewayRequestId);
  res.flushHeaders();

  writeSseEvent(res, "turn_start", {
    conversationId,
    turnId,
    requestId: gatewayRequestId,
    clientRequestId,
    conversation: prepared.conversation,
  });
  if (autoCompactionMarker) {
    writeSseEvent(res, "system_notice", { message: autoCompactionMarker });
  }
  writeSseEvent(res, "status", { stage: "prefilling" });

  registerRequest({
    requestId: gatewayRequestId,
    clientRequestId,
    userId,
    apiKeyId: keyId,
    apiKeyName,
    source: "web",
    kind: "chat",
    model: loggedModel,
    serverName: match.server.name,
  });

  const abortController = new AbortController();
  let streamFinished = false;
  const onClientClose = () => {
    if (!streamFinished && !res.writableEnded) {
      abortController.abort();
    }
  };
  res.on("close", onClientClose);

  const registry = params.toolRegistry ?? buildDefaultHarnessToolRegistry();
  const openAiTools = registry.toOpenAiTools();
  let sendTools = openAiTools.length > 0;
  touchScratchWorkspace(userId, conversationId);

  const timingState = createStreamTimingState(streamStartMs);
  const workingUpstreamMessages: Array<Record<string, unknown>> = [
    ...hydrated.messages,
  ];
  const intermediateContext: ConversationContextMessage[] = [];
  const executedToolRecords: Array<Record<string, unknown>> = [];
  const messageBlocks: ConversationMessageBlock[] = [];
  let nextBlockSeq = 0;
  const appendThinkingBlock = (delta: string) => {
    if (!delta) return;
    const last = messageBlocks[messageBlocks.length - 1];
    if (last && last.type === "thinking") {
      last.content += delta;
    } else {
      messageBlocks.push({
        type: "thinking",
        id: `blk-${nextBlockSeq++}`,
        content: delta,
      });
    }
  };
  const appendTextBlock = (delta: string) => {
    if (!delta) return;
    const last = messageBlocks[messageBlocks.length - 1];
    if (last && last.type === "text") {
      last.content += delta;
    } else {
      messageBlocks.push({
        type: "text",
        id: `blk-${nextBlockSeq++}`,
        content: delta,
      });
    }
  };
  const appendToolCallBlock = (record: Record<string, unknown>) => {
    const last = messageBlocks[messageBlocks.length - 1];
    if (last && last.type === "tool_group") {
      last.toolCalls.push(record);
    } else {
      messageBlocks.push({
        type: "tool_group",
        id: `blk-${nextBlockSeq++}`,
        toolCalls: [record],
      });
    }
  };
  const createdArtifacts: DocumentArtifactSummary[] = [];
  const createdImages: CreatedImageArtifact[] = [];

  let totalContent = "";
  let totalThinking = "";
  let firstTokenTimeMs = 0;
  let lastPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCacheCreation = 0;
  let totalCacheRead = 0;
  let fatalError: { message: string; code: string } | null = null;

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (abortController.signal.aborted) break;

      const isPurgeRound = round === 0 && shouldPurgeUpstreamCache;
      const bodyPayload = prepareUpstreamBody(
        {
          model: upstreamModel,
          messages: workingUpstreamMessages,
          stream: true,
          ...(sendTools ? { tools: openAiTools, tool_choice: "auto" } : {}),
          ...(isPurgeRound ? { session_action: "compact" } : {}),
        },
        keyId,
      );
      const roundHeaders: http.IncomingHttpHeaders = isPurgeRound
        ? { ...upstreamHeaders, "x-cache-action": "purge-parent" }
        : upstreamHeaders;

      let roundResult = await streamUpstreamCompletionRound({
        fullUrl,
        payload: JSON.stringify(bodyPayload),
        upstreamHeaders: roundHeaders,
        apiKeyId: keyId,
        gatewayRequestId,
        conversationId,
        timingState,
        signal: abortController.signal,
        onFirstOutput: () => {
          if (firstTokenTimeMs === 0) {
            firstTokenTimeMs = Date.now();
            writeSseEvent(res, "status", { stage: "streaming" });
          }
        },
        onThinking: (delta) => {
          appendThinkingBlock(delta);
          writeSseEvent(res, "thinking", { delta });
        },
        onToken: (delta) => {
          appendTextBlock(delta);
          writeSseEvent(res, "token", { delta });
        },
      });

      // Fallback cleanly if an upstream backend rejects `tools` on round 0
      if (
        !roundResult.ok &&
        !roundResult.aborted &&
        round === 0 &&
        sendTools &&
        looksLikeUnsupportedToolsError(
          roundResult.statusCode,
          roundResult.errorMessage,
        )
      ) {
        sendTools = false;
        messageBlocks.length = 0;
        const retryBody = prepareUpstreamBody(
          {
            model: upstreamModel,
            messages: workingUpstreamMessages,
            stream: true,
          },
          keyId,
        );
        roundResult = await streamUpstreamCompletionRound({
          fullUrl,
          payload: JSON.stringify(retryBody),
          upstreamHeaders,
          apiKeyId: keyId,
          gatewayRequestId,
          conversationId,
          timingState,
          signal: abortController.signal,
          onFirstOutput: () => {
            if (firstTokenTimeMs === 0) {
              firstTokenTimeMs = Date.now();
              writeSseEvent(res, "status", { stage: "streaming" });
            }
          },
          onThinking: (delta) => {
            appendThinkingBlock(delta);
            writeSseEvent(res, "thinking", { delta });
          },
          onToken: (delta) => {
            appendTextBlock(delta);
            writeSseEvent(res, "token", { delta });
          },
        });
      }

      if (roundResult.thinking) totalThinking += roundResult.thinking;
      if (roundResult.content) totalContent += roundResult.content;
      if (roundResult.promptTokens > 0) {
        lastPromptTokens = roundResult.promptTokens;
      }
      totalCompletionTokens += roundResult.completionTokens;
      totalCacheCreation += roundResult.cacheCreationTokens;
      totalCacheRead += roundResult.cacheReadTokens;

      if (roundResult.aborted) break;

      if (!roundResult.ok) {
        fatalError = {
          message:
            roundResult.errorMessage ||
            `Upstream error (HTTP ${roundResult.statusCode})`,
          code:
            roundResult.statusCode > 0
              ? `UPSTREAM_${roundResult.statusCode}`
              : "UPSTREAM_CONNECT_ERROR",
        };
        break;
      }

      if (roundResult.toolCalls.length === 0) {
        break;
      }

      // Append assistant tool_calls turn to working context.
      // Pass reasoning_content back only on live in-turn tool sub-rounds (interleaved thinking
      // + KV prefix hit); omit it from persisted intermediateContext so future user turns stay lean.
      const assistantToolMsg: ConversationContextMessage = {
        role: "assistant",
        content: roundResult.content || null,
        tool_calls: roundResult.toolCalls,
      };
      intermediateContext.push(assistantToolMsg);
      workingUpstreamMessages.push({
        role: "assistant",
        content: roundResult.content || null,
        ...(roundResult.thinking
          ? { reasoning_content: roundResult.thinking }
          : {}),
        tool_calls: roundResult.toolCalls,
      });

      writeSseEvent(res, "status", { stage: "running_tools" });

      for (const tc of roundResult.toolCalls) {
        if (abortController.signal.aborted) break;

        let parsedArgsPreview: Record<string, unknown> = {};
        try {
          parsedArgsPreview = tc.function.arguments
            ? JSON.parse(tc.function.arguments)
            : {};
        } catch {
          parsedArgsPreview = {};
        }

        writeSseEvent(res, "tool_call", {
          id: tc.id,
          name: tc.function.name,
          arguments: parsedArgsPreview,
        });

        const execRecord = await registry.execute(
          tc.id,
          tc.function.name,
          tc.function.arguments,
          {
            userId,
            conversationId,
            turnId,
            keyId,
            apiKeyName,
            signal: abortController.signal,
            onArtifactCreated: (artifact) => {
              createdArtifacts.push(artifact);
              writeSseEvent(res, "artifact", { artifact });
            },
            onImageCreated: (image) => {
              createdImages.push(image);
              writeSseEvent(res, "image_artifact", { image });
            },
          },
        );

        const toolRecord = {
          id: execRecord.id,
          name: execRecord.name,
          arguments: execRecord.arguments,
          status: execRecord.ok ? "done" : "error",
          ok: execRecord.ok,
          summary: execRecord.summary,
          ...(execRecord.output ? { output: execRecord.output } : {}),
        };
        executedToolRecords.push(toolRecord);
        appendToolCallBlock(toolRecord);

        writeSseEvent(res, "tool_result", {
          id: execRecord.id,
          name: execRecord.name,
          ok: execRecord.ok,
          summary: execRecord.summary,
          ...(execRecord.output ? { output: execRecord.output } : {}),
        });

        const toolMsg: ConversationContextMessage = {
          role: "tool",
          tool_call_id: tc.id,
          name: tc.function.name,
          content: execRecord.resultText,
        };
        intermediateContext.push(toolMsg);
        workingUpstreamMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.function.name,
          content: execRecord.resultText,
        });
      }

      // If final round ended on tool calls with no user-facing text yet, loop continues
      if (round < MAX_TOOL_ROUNDS - 1 && !abortController.signal.aborted) {
        writeSseEvent(res, "status", { stage: "prefilling" });
      }
    }

    const endTime = Date.now();
    const durationMs = endTime - streamStartMs;

    if (fatalError && !abortController.signal.aborted) {
      writeSseEvent(res, "error", fatalError);
      return;
    }

    const finalContent = abortController.signal.aborted
      ? totalContent.trim().length > 0
        ? totalContent
        : "Generation cancelled."
      : totalContent ||
        (createdArtifacts.length > 0
          ? `Created ${createdArtifacts.map((a) => a.filename).join(", ")}.`
          : createdImages.length > 0
            ? `Generated ${createdImages.length} image${createdImages.length === 1 ? "" : "s"}.`
            : "");

    if (!totalContent && finalContent) {
      appendTextBlock(finalContent);
    }

    const promptSeconds =
      firstTokenTimeMs > 0
        ? Math.round(((firstTokenTimeMs - streamStartMs) / 1000) * 10) / 10
        : undefined;
    const completionSeconds =
      firstTokenTimeMs > 0
        ? Math.round(((endTime - firstTokenTimeMs) / 1000) * 10) / 10
        : undefined;
    const effectiveCompletion =
      totalCompletionTokens ||
      Math.max(0, Math.round((finalContent.length + totalThinking.length) / 4));

    const saved = appendCompletedTurn(userId, conversationId, {
      turnId,
      userContent: effectiveUserText,
      userTimestamp,
      attachments: verifiedAttachments,
      documents: verifiedDocuments,
      referencedChats: verifiedReferencedChats,
      assistantContent: finalContent,
      assistantThinking: totalThinking || undefined,
      assistantBlocks: messageBlocks.length ? messageBlocks : undefined,
      assistantTimestamp: endTime,
      assistantAttachments: createdImages.length
        ? createdImages.map((img) => ({
            assetId: img.assetId,
            url: img.url,
            mimeType: img.mimeType,
            width: img.width,
            height: img.height,
          }))
        : undefined,
      artifacts: createdArtifacts.length ? createdArtifacts : undefined,
      toolCalls: executedToolRecords.length ? executedToolRecords : undefined,
      clearCachePurgePending: shouldPurgeUpstreamCache,
      intermediateContextMessages: intermediateContext.length
        ? intermediateContext
        : undefined,
      streamStartMs,
      promptTokens: lastPromptTokens || undefined,
      promptSeconds,
      completionTokens: effectiveCompletion,
      completionSeconds,
      includeReasoningInContext,
      model: loggedModel,
      profileId: prepared.effectiveProfileId,
      customInstructions: prepared.effectiveCustomInstructions,
      pinnedContext: prepared.pinnedContext,
    });

    try {
      flushStreamTiming(timingState, endTime);
      const timing = computeStreamTiming({
        state: timingState,
        tEndMs: endTime,
        promptTokens: lastPromptTokens,
        completionTokens: totalCompletionTokens,
        cacheReadTokens: totalCacheRead,
      });
      database.logUsage({
        api_key_id: keyId,
        prompt_tokens: lastPromptTokens,
        completion_tokens: totalCompletionTokens,
        total_tokens: lastPromptTokens + totalCompletionTokens,
        duration_ms: durationMs,
        timestamp: new Date().toISOString(),
        cache_creation_input_tokens: totalCacheCreation,
        cache_read_input_tokens: totalCacheRead,
        ttft_ms: timing.ttftMs,
        stream_duration_ms: timing.streamDurationMs,
        model: loggedModel,
      });
      database.incrementApiKeyStats(keyId);
    } catch (err) {
      console.error("Failed to log harness turn usage:", err);
    }

    if (!abortController.signal.aborted) {
      const totalToks = lastPromptTokens + effectiveCompletion;
      writeSseEvent(res, "metrics", {
        promptTokens: lastPromptTokens,
        completionTokens: effectiveCompletion,
        totalTokens: totalToks,
        promptSeconds,
        completionSeconds,
        contextTokens: saved?.conversation.estimatedTokens ?? totalToks,
      });
      writeSseEvent(res, "done", {
        conversation: saved?.conversation ?? prepared.conversation,
        turnId,
        userMessage: saved?.userMessage,
        assistantMessage: saved?.assistantMessage,
        usage: {
          promptTokens: lastPromptTokens,
          completionTokens: effectiveCompletion,
          totalTokens: totalToks,
        },
      });
    }
  } finally {
    streamFinished = true;
    res.off("close", onClientClose);
    markRequestFinished(gatewayRequestId);
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}
