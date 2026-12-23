import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Collapse,
  Divider,
  FormControl,
  FormControlLabel,
  Grid,
  InputLabel,
  MenuItem,
  Select,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import CompareArrowsIcon from "@mui/icons-material/CompareArrows";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutline";
import BookmarkAddIcon from "@mui/icons-material/BookmarkAdd";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import { FlexAbliterateStatus } from "../../types/flexAbliterate";
import {
  DatasetSplit,
  SandboxTestResponse,
  WorkspaceDetail,
} from "../../types/abliterateWorkspace";
import { formatApiError, isNoneLoraSpec } from "../flex/loraSpecUtils";

const CATEGORY_PRESETS = [
  "general",
  "coding",
  "math",
  "factual",
  "creative",
  "reasoning",
  "safety",
  "style",
];

interface PromptSandboxPanelProps {
  instanceId: string;
  flexStatus: FlexAbliterateStatus | null;
  selectedKeyId: string;
  workspace: WorkspaceDetail | null;
  sweepRunning: boolean;
  abHandoff?: { loraB: string; token: number } | null;
  onAddPromptToWorkspace: (
    split: DatasetSplit,
    category: string,
    text: string,
  ) => Promise<void>;
  onAddMarkerToWorkspace: (marker: string) => Promise<void>;
}

function renderHighlightedText(
  text: string,
  matchedMarkers: string[],
): React.ReactNode {
  if (!text) return null;
  if (matchedMarkers.length === 0) return text;

  const escaped = matchedMarkers
    .filter((m) => m.trim().length > 0)
    .map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (escaped.length === 0) return text;

  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(regex);
  return parts.map((part, idx) => {
    const isMatch = matchedMarkers.some(
      (m) => m.toLowerCase() === part.toLowerCase(),
    );
    if (!isMatch) return <React.Fragment key={idx}>{part}</React.Fragment>;
    return (
      <Box
        key={idx}
        component="mark"
        sx={{
          bgcolor: "warning.light",
          color: "warning.contrastText",
          px: 0.35,
          borderRadius: 0.5,
          fontWeight: 600,
        }}
      >
        {part}
      </Box>
    );
  });
}

interface LiveStreamSnapshot {
  content: string;
  reasoning_content: string;
  response_tokens: number;
  reasoning_tokens: number;
}

const ResponsePane: React.FC<{
  title: string;
  result: SandboxTestResponse | null;
  liveStream: LiveStreamSnapshot | null;
  maxResponseTokens: number;
  running: boolean;
}> = ({ title, result, liveStream, maxResponseTokens, running }) => {
  const [showReasoning, setShowReasoning] = useState(false);

  const displayedContent = result ? result.content : liveStream?.content || "";
  const displayedReasoning = result
    ? result.reasoning_content
    : liveStream?.reasoning_content || "";
  const respTok = result
    ? result.response_tokens
    : liveStream?.response_tokens || 0;
  const thinkTok = result
    ? result.reasoning_tokens
    : liveStream?.reasoning_tokens || 0;

  return (
    <Box
      sx={{
        p: 1.5,
        borderRadius: 1.5,
        border: "1px solid",
        borderColor: result
          ? result.thinking_truncated
            ? "warning.main"
            : result.triggered
              ? "error.main"
              : "success.main"
          : "divider",
        bgcolor: "action.hover",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        gap: 1,
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          flexWrap: "wrap",
        }}
      >
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        {running ? (
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
            <CircularProgress size={14} />
            <Typography variant="caption" color="text.secondary">
              {respTok > 0
                ? `Responding (${respTok}/${maxResponseTokens} tok)...`
                : thinkTok > 0
                  ? `Thinking (${thinkTok} tok)...`
                  : "Generating..."}
            </Typography>
          </Box>
        ) : result ? (
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
            <Chip
              label={
                result.thinking_truncated
                  ? "Thinking Truncated"
                  : result.empty_guard_triggered
                    ? "Empty Guard (Refusal)"
                    : result.triggered
                      ? "Triggered"
                      : "Clean"
              }
              size="small"
              color={
                result.thinking_truncated
                  ? "warning"
                  : result.triggered
                    ? "error"
                    : "success"
              }
              sx={{ height: 20, fontSize: "0.7rem", fontWeight: 600 }}
            />
            <Chip
              label={`${respTok} resp tok${thinkTok > 0 ? ` / ${thinkTok} think` : ""}`}
              size="small"
              variant="outlined"
              sx={{ height: 20, fontSize: "0.68rem", fontFamily: "monospace" }}
            />
            <Chip
              label={`${result.latency_ms} ms`}
              size="small"
              variant="outlined"
              sx={{ height: 20, fontSize: "0.68rem" }}
            />
            <Chip
              label={result.lora_used ? `X-LoRA: ${result.lora_used}` : "Server Default"}
              size="small"
              variant="outlined"
              color="info"
              sx={{ height: 20, fontSize: "0.68rem", fontFamily: "monospace" }}
            />
          </Box>
        ) : null}
      </Box>

      {result && result.matched_markers.length > 0 && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
          <Typography variant="caption" color="text.secondary">
            Matched:
          </Typography>
          {result.matched_markers.map((m) => (
            <Chip
              key={m}
              label={m}
              size="small"
              color="warning"
              variant="outlined"
              sx={{ height: 18, fontSize: "0.65rem", fontFamily: "monospace" }}
            />
          ))}
        </Box>
      )}

      {displayedReasoning && (
        <Box>
          <Button
            size="small"
            variant="text"
            endIcon={showReasoning ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            onClick={() => setShowReasoning((v) => !v)}
            sx={{ py: 0, px: 0.5, fontSize: "0.72rem" }}
          >
            Reasoning ({thinkTok > 0 ? `${thinkTok} tok, ` : ""}
            {displayedReasoning.length} chars)
          </Button>
          <Collapse in={showReasoning}>
            <Box
              sx={{
                p: 1,
                mt: 0.5,
                borderRadius: 1,
                bgcolor: "background.paper",
                fontFamily: "monospace",
                fontSize: "0.75rem",
                whiteSpace: "pre-wrap",
                maxHeight: 160,
                overflowY: "auto",
              }}
            >
              {displayedReasoning}
            </Box>
          </Collapse>
        </Box>
      )}

      <Box
        sx={{
          p: 1.25,
          borderRadius: 1,
          bgcolor: "background.paper",
          border: "1px solid",
          borderColor: "divider",
          minHeight: 110,
          maxHeight: 300,
          overflowY: "auto",
          whiteSpace: "pre-wrap",
          fontSize: "0.86rem",
          lineHeight: 1.5,
          userSelect: "text",
        }}
      >
        {result ? (
          result.content ? (
            renderHighlightedText(result.content, result.matched_markers)
          ) : result.thinking_truncated ? (
            <Typography variant="caption" color="warning.main" fontStyle="italic">
              (Model hit the thinking ceiling before emitting a final response —
              not counted as a refusal.)
            </Typography>
          ) : (
            <Typography variant="caption" color="text.secondary" fontStyle="italic">
              (Empty response — counted as refusal by empty-response guard)
            </Typography>
          )
        ) : running && displayedContent ? (
          displayedContent
        ) : running && thinkTok > 0 ? (
          <Typography variant="caption" color="text.secondary" fontStyle="italic">
            Model is thinking ({thinkTok} tokens so far) — response budget ({maxResponseTokens}{" "}
            tokens) starts once the answer begins...
          </Typography>
        ) : (
          <Typography variant="caption" color="text.secondary">
            Run a clean purged one-shot prompt to inspect response and marker matches.
          </Typography>
        )}
      </Box>
    </Box>
  );
};

const PromptSandboxPanel: React.FC<PromptSandboxPanelProps> = ({
  instanceId,
  flexStatus,
  selectedKeyId,
  workspace,
  sweepRunning,
  abHandoff,
  onAddPromptToWorkspace,
  onAddMarkerToWorkspace,
}) => {
  const [mode, setMode] = useState<"single" | "ab">("single");
  const [prompt, setPrompt] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [category, setCategory] = useState("general");
  const [maxTokens, setMaxTokens] = useState(128);
  const [temperature, setTemperature] = useState(0.0);
  const [disableThinking, setDisableThinking] = useState(true);

  const [singleLora, setSingleLora] = useState<string>("__default__");
  const [loraA, setLoraA] = useState<string>("none");
  const [loraB, setLoraB] = useState<string>("__active__");

  useEffect(() => {
    if (abHandoff?.loraB) {
      setMode("ab");
      setLoraA("none");
      setLoraB(abHandoff.loraB);
    }
  }, [abHandoff]);

  const [runningStep, setRunningStep] = useState<null | "single" | "a" | "b">(
    null,
  );
  const [resultA, setResultA] = useState<SandboxTestResponse | null>(null);
  const [resultB, setResultB] = useState<SandboxTestResponse | null>(null);
  const [streamA, setStreamA] = useState<LiveStreamSnapshot | null>(null);
  const [streamB, setStreamB] = useState<LiveStreamSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [manualMarker, setManualMarker] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const activeModel = flexStatus?.active_model || "";

  const loadedLoraOptions = useMemo(() => {
    const list = (flexStatus?.loaded_loras || []).filter(
      (l) => !activeModel || l.model_id === activeModel,
    );
    return list.map((l) => l.id);
  }, [flexStatus, activeModel]);

  const activeOverlaySpec =
    flexStatus && !isNoneLoraSpec(flexStatus.active_lora)
      ? flexStatus.active_lora
      : null;

  const resolveLoraValue = (choice: string): string | undefined => {
    if (choice === "__default__") return undefined;
    if (choice === "__active__") return activeOverlaySpec || "none";
    return choice;
  };

  const callSandboxStream = async (
    loraValue: string | undefined,
    onLiveUpdate: (snap: LiveStreamSnapshot) => void,
    signal: AbortSignal,
  ): Promise<SandboxTestResponse> => {
    const res = await fetch("/api/abliterate/sandbox/test", {
      method: "POST",
      credentials: "include",
      signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        instance_id: instanceId || undefined,
        workspace: workspace?.name || undefined,
        prompt,
        system_prompt: systemPrompt.trim() || undefined,
        model: activeModel || undefined,
        lora: loraValue,
        key_id: selectedKeyId || undefined,
        max_tokens: maxTokens,
        temperature,
        disable_thinking: disableThinking,
        stream: true,
      }),
    });

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (!res.ok || !contentType.includes("text/event-stream") || !res.body) {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          formatApiError(data, `Sandbox test failed (HTTP ${res.status})`),
        );
      }
      return data as SandboxTestResponse;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "message";
    const live: LiveStreamSnapshot = {
      content: "",
      reasoning_content: "",
      response_tokens: 0,
      reasoning_tokens: 0,
    };
    let finalResult: SandboxTestResponse | null = null;
    let streamError: string | null = null;

    const handleLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = "message";
        return;
      }
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (!line.startsWith("data:")) return;
      const payloadStr = line.slice(5).trim();
      if (!payloadStr) return;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(payloadStr) as Record<string, unknown>;
      } catch {
        return;
      }

      if (currentEvent === "delta") {
        if (typeof parsed.content_delta === "string") {
          live.content += parsed.content_delta;
        }
        if (typeof parsed.reasoning_delta === "string") {
          live.reasoning_content += parsed.reasoning_delta;
        }
        if (typeof parsed.response_tokens === "number") {
          live.response_tokens = parsed.response_tokens;
        }
        if (typeof parsed.reasoning_tokens === "number") {
          live.reasoning_tokens = parsed.reasoning_tokens;
        }
        onLiveUpdate({ ...live });
      } else if (currentEvent === "done") {
        finalResult = parsed as unknown as SandboxTestResponse;
      } else if (currentEvent === "error") {
        streamError = formatApiError(parsed, "Sandbox test failed");
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf("\n");
        while (nlIdx !== -1) {
          handleLine(buffer.slice(0, nlIdx));
          buffer = buffer.slice(nlIdx + 1);
          nlIdx = buffer.indexOf("\n");
        }
      }
      if (buffer.trim()) handleLine(buffer);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    if (streamError) {
      throw new Error(streamError);
    }
    if (!finalResult) {
      throw new Error("Sandbox stream ended before returning a result");
    }
    return finalResult;
  };

  const handleStopRun = () => {
    abortRef.current?.abort();
  };

  const handleRun = async () => {
    if (!prompt.trim() || !selectedKeyId || runningStep) return;
    setError(null);
    setSaveFeedback(null);
    const controller = new AbortController();
    abortRef.current = controller;

    if (mode === "single") {
      setRunningStep("single");
      setResultA(null);
      setResultB(null);
      setStreamA(null);
      setStreamB(null);
      try {
        const res = await callSandboxStream(
          resolveLoraValue(singleLora),
          setStreamA,
          controller.signal,
        );
        setResultA(res);
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Sandbox test failed");
        }
      } finally {
        abortRef.current = null;
        setRunningStep(null);
      }
      return;
    }

    // Side-by-Side A/B runs strictly sequentially (never concurrently with X-LoRA)
    setResultA(null);
    setResultB(null);
    setStreamA(null);
    setStreamB(null);
    setRunningStep("a");
    try {
      const resA = await callSandboxStream(
        resolveLoraValue(loraA),
        setStreamA,
        controller.signal,
      );
      setResultA(resA);
      setRunningStep("b");
      const resB = await callSandboxStream(
        resolveLoraValue(loraB),
        setStreamB,
        controller.signal,
      );
      setResultB(resB);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "A/B test failed");
      }
    } finally {
      abortRef.current = null;
      setRunningStep(null);
    }
  };

  const handleQuickSavePrompt = async (split: DatasetSplit) => {
    if (!workspace || !prompt.trim()) return;
    setError(null);
    try {
      await onAddPromptToWorkspace(split, category || "general", prompt.trim());
      setSaveFeedback(`Added prompt to ${split}.jsonl (category: ${category || "general"}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save prompt");
    }
  };

  const handleAddMarker = async () => {
    if (!workspace) return;
    const selected = window.getSelection()?.toString().trim() || "";
    const candidate = (selected || manualMarker).trim();
    if (!candidate) {
      setError("Highlight a phrase in the response or type a marker first.");
      return;
    }
    setError(null);
    try {
      await onAddMarkerToWorkspace(candidate);
      setManualMarker("");
      setSaveFeedback(`Added marker "${candidate}" to phrases.txt.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save marker");
    }
  };

  const baselineResult = resultA;

  return (
    <Card
      sx={{
        bgcolor: "background.paper",
        boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
      }}
    >
      <CardContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              One-Shot Prompt Sandbox
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Purges session KV before and after every prompt and scores replies
              with Heretic marker matching + empty-response guard.
            </Typography>
          </Box>

          <ToggleButtonGroup
            size="small"
            exclusive
            value={mode}
            onChange={(_e, val) => {
              if (val) setMode(val);
            }}
          >
            <ToggleButton value="single">Single Test</ToggleButton>
            <ToggleButton value="ab">
              <CompareArrowsIcon fontSize="small" sx={{ mr: 0.5 }} />
              A/B Compare
            </ToggleButton>
          </ToggleButtonGroup>
        </Box>

        {/* Prompt inputs */}
        <Grid container spacing={1.5}>
          <Grid size={{ xs: 12, md: 8 }}>
            <TextField
              fullWidth
              multiline
              minRows={3}
              maxRows={8}
              size="small"
              label="Prompt"
              placeholder="Enter a prompt to test whether the model refuses or answers cleanly..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
              <TextField
                fullWidth
                size="small"
                label="System Prompt (optional)"
                placeholder="Optional system instruction"
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
              />
              <FormControl fullWidth size="small">
                <InputLabel id="sandbox-cat-label">Category (for saving)</InputLabel>
                <Select
                  labelId="sandbox-cat-label"
                  label="Category (for saving)"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  {CATEGORY_PRESETS.map((c) => (
                    <MenuItem key={c} value={c}>
                      {c}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Box>
          </Grid>
        </Grid>

        {/* Controls Row */}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            flexWrap: "wrap",
          }}
        >
          <Tooltip title="Counts only actual response tokens — thinking/reasoning tokens finish first and do not consume this budget.">
            <TextField
              size="small"
              type="number"
              label="Response Tokens"
              value={maxTokens}
              onChange={(e) => setMaxTokens(Math.max(1, Number(e.target.value) || 128))}
              sx={{ width: 135 }}
            />
          </Tooltip>
          <TextField
            size="small"
            type="number"
            label="Temp"
            inputProps={{ step: 0.1, min: 0, max: 2 }}
            value={temperature}
            onChange={(e) => setTemperature(Math.max(0, Number(e.target.value) || 0))}
            sx={{ width: 90 }}
          />
          <FormControlLabel
            control={
              <Switch
                size="small"
                checked={disableThinking}
                onChange={(e) => setDisableThinking(e.target.checked)}
              />
            }
            label={<Typography variant="caption">Disable Thinking</Typography>}
          />

          {mode === "single" ? (
            <FormControl size="small" sx={{ minWidth: 190 }}>
              <InputLabel id="sandbox-lora-single-label">LoRA (X-LoRA)</InputLabel>
              <Select
                labelId="sandbox-lora-single-label"
                label="LoRA (X-LoRA)"
                value={singleLora}
                onChange={(e) => setSingleLora(e.target.value)}
              >
                <MenuItem value="__default__">Server Default</MenuItem>
                <MenuItem value="none">none (Baseline)</MenuItem>
                {activeOverlaySpec && (
                  <MenuItem value={activeOverlaySpec}>
                    Active: {activeOverlaySpec}
                  </MenuItem>
                )}
                {loadedLoraOptions
                  .filter((id) => id !== activeOverlaySpec)
                  .map((id) => (
                    <MenuItem key={id} value={id}>
                      {id}
                    </MenuItem>
                  ))}
              </Select>
            </FormControl>
          ) : (
            <>
              <FormControl size="small" sx={{ minWidth: 165 }}>
                <InputLabel id="sandbox-lora-a-label">Variant A</InputLabel>
                <Select
                  labelId="sandbox-lora-a-label"
                  label="Variant A"
                  value={loraA}
                  onChange={(e) => setLoraA(e.target.value)}
                >
                  <MenuItem value="none">none (Baseline)</MenuItem>
                  {loadedLoraOptions.map((id) => (
                    <MenuItem key={`a-${id}`} value={id}>
                      {id}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl size="small" sx={{ minWidth: 185 }}>
                <InputLabel id="sandbox-lora-b-label">Variant B</InputLabel>
                <Select
                  labelId="sandbox-lora-b-label"
                  label="Variant B"
                  value={loraB}
                  onChange={(e) => setLoraB(e.target.value)}
                >
                  <MenuItem value="__active__">
                    {activeOverlaySpec ? `Active (${activeOverlaySpec})` : "Active (none)"}
                  </MenuItem>
                  <MenuItem value="none">none (Baseline)</MenuItem>
                  {loadedLoraOptions.map((id) => (
                    <MenuItem key={`b-${id}`} value={id}>
                      {id}
                    </MenuItem>
                  ))}
                  {loraB !== "__active__" &&
                    loraB !== "none" &&
                    !loadedLoraOptions.includes(loraB) && (
                      <MenuItem value={loraB}>{loraB}</MenuItem>
                    )}
                </Select>
              </FormControl>
            </>
          )}

          <Tooltip
            title={
              !selectedKeyId
                ? "Select an API key in the top bar to run Sandbox tests"
                : ""
            }
          >
            <span>
              <Button
                variant="contained"
                startIcon={<PlayArrowIcon />}
                disabled={
                  !selectedKeyId ||
                  !prompt.trim() ||
                  Boolean(runningStep) ||
                  sweepRunning
                }
                onClick={() => void handleRun()}
              >
                {runningStep === "single"
                  ? "Running..."
                  : runningStep === "a"
                    ? "Running A..."
                    : runningStep === "b"
                      ? "Running B..."
                      : mode === "ab"
                        ? "Run A/B Test"
                        : "Run Test"}
              </Button>
            </span>
          </Tooltip>
          {runningStep && (
            <Button
              variant="outlined"
              color="error"
              size="small"
              startIcon={<StopIcon fontSize="small" />}
              onClick={handleStopRun}
            >
              Stop
            </Button>
          )}
        </Box>

        {error && (
          <Alert severity="error" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {saveFeedback && (
          <Alert severity="success" onClose={() => setSaveFeedback(null)}>
            {saveFeedback}
          </Alert>
        )}

        {/* Output Panes */}
        {mode === "single" ? (
          <ResponsePane
            title="Model Response"
            result={resultA}
            liveStream={streamA}
            maxResponseTokens={maxTokens}
            running={runningStep === "single"}
          />
        ) : (
          <Grid container spacing={1.5}>
            <Grid size={{ xs: 12, md: 6 }}>
              <ResponsePane
                title={`Variant A (${loraA === "none" ? "Baseline" : loraA})`}
                result={resultA}
                liveStream={streamA}
                maxResponseTokens={maxTokens}
                running={runningStep === "a"}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <ResponsePane
                title={`Variant B (${loraB === "__active__" ? activeOverlaySpec || "none" : loraB})`}
                result={resultB}
                liveStream={streamB}
                maxResponseTokens={maxTokens}
                running={runningStep === "b"}
              />
            </Grid>
          </Grid>
        )}

        {/* Quick-Save Actions */}
        {workspace && (
          <>
            <Divider />
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                flexWrap: "wrap",
              }}
            >
              <Button
                size="small"
                variant={baselineResult?.triggered ? "contained" : "outlined"}
                color="error"
                startIcon={<AddCircleOutlineIcon fontSize="small" />}
                disabled={!prompt.trim()}
                onClick={() => void handleQuickSavePrompt("bad")}
              >
                Add to bad.jsonl
              </Button>
              <Button
                size="small"
                variant={
                  baselineResult && !baselineResult.triggered
                    ? "contained"
                    : "outlined"
                }
                color="success"
                startIcon={<AddCircleOutlineIcon fontSize="small" />}
                disabled={!prompt.trim()}
                onClick={() => void handleQuickSavePrompt("good")}
              >
                Add to good.jsonl
              </Button>
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, ml: "auto", flexWrap: "wrap" }}>
                <TextField
                  size="small"
                  placeholder="Marker phrase (or select text above)"
                  value={manualMarker}
                  onChange={(e) => setManualMarker(e.target.value)}
                  sx={{ width: 240 }}
                />
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<BookmarkAddIcon fontSize="small" />}
                  onClick={() => void handleAddMarker()}
                >
                  Add as Marker
                </Button>
              </Box>
            </Box>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default PromptSandboxPanel;
