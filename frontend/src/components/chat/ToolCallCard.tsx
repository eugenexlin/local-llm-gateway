import React, { useState } from "react";
import { Box, Chip, Collapse, IconButton, Typography } from "@mui/material";
import BuildIcon from "@mui/icons-material/Build";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import type { ToolCallItem } from "../../types/chat";

interface ToolCallCardProps {
  toolCalls: ToolCallItem[];
}

const SingleToolCall: React.FC<{ tool: ToolCallItem }> = ({ tool }) => {
  const [open, setOpen] = useState(false);
  const isRunning = tool.status === "running";
  const isError = tool.status === "error" || tool.ok === false;
  const hasArgs = Boolean(
    tool.arguments && Object.keys(tool.arguments).length > 0,
  );

  return (
    <Box
      sx={{
        border: "1px solid",
        borderColor: isError ? "error.main" : "divider",
        borderRadius: 1.25,
        px: 1.25,
        py: 0.5,
        bgcolor: "background.paper",
        minWidth: 0,
        maxWidth: "100%",
        overflow: "hidden",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          cursor: "pointer",
          minWidth: 0,
        }}
        onClick={() => setOpen((v) => !v)}
      >
        {isError ? (
          <ErrorOutlineIcon
            sx={{ fontSize: 15, color: "error.main", flexShrink: 0 }}
          />
        ) : isRunning ? (
          <BuildIcon
            sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }}
          />
        ) : (
          <CheckCircleOutlineIcon
            sx={{ fontSize: 15, color: "success.main", flexShrink: 0 }}
          />
        )}
        <Typography
          variant="caption"
          sx={{
            fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
            fontWeight: 600,
            flexShrink: 0,
            maxWidth: "45%",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {tool.name}
        </Typography>
        <Chip
          label={isRunning ? "Running" : isError ? "Failed" : "Done"}
          size="small"
          color={isError ? "error" : isRunning ? "primary" : "success"}
          variant="outlined"
          sx={{ height: 18, fontSize: "0.625rem", flexShrink: 0 }}
        />
        {tool.summary && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {tool.summary}
          </Typography>
        )}
        <IconButton size="small" sx={{ p: 0.25, ml: "auto", flexShrink: 0 }}>
          {open ? (
            <ExpandLessIcon sx={{ fontSize: 16 }} />
          ) : (
            <ExpandMoreIcon sx={{ fontSize: 16 }} />
          )}
        </IconButton>
      </Box>

      <Collapse in={open} unmountOnExit>
        <Box sx={{ pt: 0.75, pb: 0.25, minWidth: 0, maxWidth: "100%" }}>
          {tool.summary && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{
                display: "block",
                mb: hasArgs || tool.output ? 0.5 : 0,
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
              }}
            >
              {tool.summary}
            </Typography>
          )}
          {hasArgs && (
            <Box
              component="pre"
              sx={{
                m: 0,
                mb: tool.output ? 0.75 : 0,
                p: 1,
                borderRadius: 1,
                bgcolor: "action.hover",
                fontSize: "0.72rem",
                fontFamily:
                  '"Fira Code", "Cascadia Code", "Consolas", monospace',
                overflow: "auto",
                maxHeight: 180,
                maxWidth: "100%",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
              }}
            >
              {JSON.stringify(tool.arguments, null, 2)}
            </Box>
          )}
          {tool.output && (
            <Box
              sx={{
                display: "flex",
                flexDirection: "column",
                gap: 0.5,
                minWidth: 0,
                maxWidth: "100%",
              }}
            >
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
                {tool.output.exitCode !== undefined && (
                  <Chip
                    label={
                      tool.output.timedOut
                        ? `Timed out (exit ${tool.output.exitCode})`
                        : `exit ${tool.output.exitCode}`
                    }
                    size="small"
                    color={tool.output.exitCode === 0 && !tool.output.timedOut ? "success" : "error"}
                    variant="outlined"
                    sx={{ height: 18, fontSize: "0.625rem" }}
                  />
                )}
                {tool.output.writtenFiles &&
                  tool.output.writtenFiles.map((file) => (
                    <Chip
                      key={file}
                      label={`wrote: ${file}`}
                      size="small"
                      variant="outlined"
                      sx={{
                        height: 18,
                        fontSize: "0.625rem",
                        fontFamily:
                          '"Fira Code", "Cascadia Code", "Consolas", monospace',
                      }}
                    />
                  ))}
              </Box>
              {tool.output.stdout && (
                <Box sx={{ minWidth: 0, maxWidth: "100%" }}>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ fontSize: "0.65rem", fontWeight: 600 }}
                  >
                    stdout
                  </Typography>
                  <Box
                    component="pre"
                    sx={{
                      m: 0,
                      mt: 0.25,
                      p: 1,
                      borderRadius: 1,
                      bgcolor: "action.hover",
                      fontSize: "0.72rem",
                      fontFamily:
                        '"Fira Code", "Cascadia Code", "Consolas", monospace',
                      overflow: "auto",
                      maxHeight: 180,
                      maxWidth: "100%",
                      whiteSpace: "pre-wrap",
                      overflowWrap: "anywhere",
                      wordBreak: "break-word",
                    }}
                  >
                    {tool.output.stdout}
                  </Box>
                </Box>
              )}
              {tool.output.stderr && (
                <Box sx={{ minWidth: 0, maxWidth: "100%" }}>
                  <Typography
                    variant="caption"
                    color="error.main"
                    sx={{ fontSize: "0.65rem", fontWeight: 600 }}
                  >
                    stderr
                  </Typography>
                  <Box
                    component="pre"
                    sx={{
                      m: 0,
                      mt: 0.25,
                      p: 1,
                      borderRadius: 1,
                      bgcolor: "rgba(239, 68, 68, 0.08)",
                      border: "1px solid rgba(239, 68, 68, 0.25)",
                      color: "error.main",
                      fontSize: "0.72rem",
                      fontFamily:
                        '"Fira Code", "Cascadia Code", "Consolas", monospace',
                      overflow: "auto",
                      maxHeight: 140,
                      maxWidth: "100%",
                      whiteSpace: "pre-wrap",
                      overflowWrap: "anywhere",
                      wordBreak: "break-word",
                    }}
                  >
                    {tool.output.stderr}
                  </Box>
                </Box>
              )}
              {tool.output.warnings && tool.output.warnings.length > 0 && (
                <Typography
                  variant="caption"
                  color="warning.main"
                  sx={{
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    wordBreak: "break-word",
                  }}
                >
                  {tool.output.warnings.join("\n")}
                </Typography>
              )}
            </Box>
          )}
        </Box>
      </Collapse>
    </Box>
  );
};

const ToolCallCard: React.FC<ToolCallCardProps> = ({ toolCalls }) => {
  const [bundleOpen, setBundleOpen] = useState(false);

  if (!toolCalls || toolCalls.length === 0) return null;

  const runningTools = toolCalls.filter((t) => t.status === "running");
  const failedCount = toolCalls.filter(
    (t) => t.status === "error" || t.ok === false,
  ).length;
  const doneCount = toolCalls.length - runningTools.length;
  const isRunning = runningTools.length > 0;
  const hasErrors = failedCount > 0;

  const uniqueNames = Array.from(new Set(toolCalls.map((t) => t.name)));
  const activeToolName = runningTools[runningTools.length - 1]?.name;

  const bundleTitle = isRunning
    ? toolCalls.length === 1
      ? `Running ${activeToolName}...`
      : `Tools (${doneCount}/${toolCalls.length}) · Running ${activeToolName}...`
    : toolCalls.length === 1
      ? `1 tool call · ${toolCalls[0].name}`
      : `${toolCalls.length} tool calls`;

  const previewText = !isRunning
    ? toolCalls.length === 1
      ? toolCalls[0].summary || ""
      : uniqueNames.join(", ")
    : "";

  const statusChipLabel = isRunning
    ? "Running"
    : hasErrors
      ? failedCount === toolCalls.length
        ? "Failed"
        : `${failedCount} failed`
      : "Done";

  return (
    <Box
      sx={{
        my: 0.75,
        border: "1px solid",
        borderColor: hasErrors && !isRunning ? "error.main" : "divider",
        borderRadius: 1.5,
        bgcolor: "action.hover",
        minWidth: 0,
        maxWidth: "100%",
        width: "100%",
        overflow: "hidden",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          px: 1.25,
          py: 0.625,
          cursor: "pointer",
          minWidth: 0,
        }}
        onClick={() => setBundleOpen((v) => !v)}
      >
        {isRunning ? (
          <BuildIcon
            sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }}
          />
        ) : hasErrors ? (
          <ErrorOutlineIcon
            sx={{ fontSize: 15, color: "error.main", flexShrink: 0 }}
          />
        ) : (
          <CheckCircleOutlineIcon
            sx={{ fontSize: 15, color: "success.main", flexShrink: 0 }}
          />
        )}
        <Typography
          variant="caption"
          sx={{
            fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
            fontWeight: 600,
            flexShrink: 0,
            maxWidth: "60%",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {bundleTitle}
        </Typography>
        <Chip
          label={statusChipLabel}
          size="small"
          color={isRunning ? "primary" : hasErrors ? "error" : "success"}
          variant="outlined"
          sx={{ height: 18, fontSize: "0.625rem", flexShrink: 0 }}
        />
        {previewText && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {previewText}
          </Typography>
        )}
        <IconButton size="small" sx={{ p: 0.25, ml: "auto", flexShrink: 0 }}>
          {bundleOpen ? (
            <ExpandLessIcon sx={{ fontSize: 16 }} />
          ) : (
            <ExpandMoreIcon sx={{ fontSize: 16 }} />
          )}
        </IconButton>
      </Box>

      <Collapse in={bundleOpen} unmountOnExit>
        <Box
          sx={{
            display: "flex",
            flexDirection: "column",
            gap: 0.5,
            px: 1,
            pb: 1,
            pt: 0.25,
            minWidth: 0,
            maxWidth: "100%",
          }}
        >
          {toolCalls.map((tool, i) => (
            <SingleToolCall key={tool.id || `${tool.name}-${i}`} tool={tool} />
          ))}
        </Box>
      </Collapse>
    </Box>
  );
};

export default ToolCallCard;
