import type { DocumentArtifactSummary } from "../documentStore";

const MAX_TOOL_RESULT_CHARS = 24_000;

export interface CreatedImageArtifact {
  assetId: string;
  url: string;
  thumbUrl: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  kind: "generated" | "edited";
  metadata?: Record<string, unknown>;
}

export interface ToolExecutionContext {
  userId: string;
  conversationId: string;
  turnId: string;
  keyId?: string;
  apiKeyName?: string | null;
  signal?: AbortSignal;
  onArtifactCreated?: (artifact: DocumentArtifactSummary) => void;
  onImageCreated?: (image: CreatedImageArtifact) => void;
}

export interface ToolExecutionResult {
  ok: boolean;
  summary: string;
  data: unknown;
  /** Optional bounded structured output shown in UI tool call details (e.g. stdout/stderr). */
  output?: Record<string, unknown>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    ctx: ToolExecutionContext,
    args: Record<string, unknown>,
  ) => Promise<ToolExecutionResult> | ToolExecutionResult;
}

export interface OpenAiToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ExecutedToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  summary: string;
  resultText: string;
  output?: Record<string, unknown>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(def: ToolDefinition): void {
    this.tools.set(def.name, def);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  /**
   * Deterministic OpenAI `tools[]` array (insertion order preserved for KV cache stability).
   */
  toOpenAiTools(): OpenAiToolSpec[] {
    return this.list().map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  async execute(
    callId: string,
    name: string,
    rawArgs: string,
    ctx: ToolExecutionContext,
  ): Promise<ExecutedToolCallRecord> {
    const def = this.tools.get(name);
    let parsedArgs: Record<string, unknown> = {};
    if (rawArgs && rawArgs.trim()) {
      try {
        const parsed = JSON.parse(rawArgs);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedArgs = parsed as Record<string, unknown>;
        }
      } catch {
        const errPayload = {
          ok: false,
          error: `Invalid JSON arguments for tool "${name}".`,
        };
        return {
          id: callId,
          name,
          arguments: {},
          ok: false,
          summary: errPayload.error,
          resultText: JSON.stringify(errPayload),
        };
      }
    }

    if (!def) {
      const errPayload = {
        ok: false,
        error: `Unknown tool "${name}".`,
      };
      return {
        id: callId,
        name,
        arguments: parsedArgs,
        ok: false,
        summary: errPayload.error,
        resultText: JSON.stringify(errPayload),
      };
    }

    try {
      const result = await def.execute(ctx, parsedArgs);
      let serialized = JSON.stringify({
        ok: result.ok,
        summary: result.summary,
        data: result.data,
      });
      if (serialized.length > MAX_TOOL_RESULT_CHARS) {
        serialized =
          serialized.slice(0, MAX_TOOL_RESULT_CHARS) +
          "\n... [tool output truncated]";
      }
      return {
        id: callId,
        name,
        arguments: parsedArgs,
        ok: result.ok,
        summary: result.summary,
        resultText: serialized,
        ...(result.output ? { output: result.output } : {}),
      };
    } catch (err: any) {
      const msg = err?.message || `Tool "${name}" failed`;
      return {
        id: callId,
        name,
        arguments: parsedArgs,
        ok: false,
        summary: msg,
        resultText: JSON.stringify({ ok: false, error: msg }),
      };
    }
  }
}
