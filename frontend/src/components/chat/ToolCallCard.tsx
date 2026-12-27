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

  return (
    <Box
      sx={{
        border: "1px solid",
        borderColor: isError ? "error.main" : "divider",
        borderRadius: 1.5,
        px: 1.25,
        py: 0.5,
        bgcolor: "action.hover",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          cursor: "pointer",
        }}
        onClick={() => setOpen((v) => !v)}
      >
        {isError ? (
          <ErrorOutlineIcon sx={{ fontSize: 15, color: "error.main" }} />
        ) : isRunning ? (
          <BuildIcon sx={{ fontSize: 15, color: "primary.main" }} />
        ) : (
          <CheckCircleOutlineIcon sx={{ fontSize: 15, color: "success.main" }} />
        )}
        <Typography
          variant="caption"
          sx={{
            fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
            fontWeight: 600,
          }}
        >
          {tool.name}
        </Typography>
        <Chip
          label={isRunning ? "Running" : isError ? "Failed" : "Done"}
          size="small"
          color={isError ? "error" : isRunning ? "primary" : "success"}
          variant="outlined"
          sx={{ height: 18, fontSize: "0.625rem" }}
        />
        {tool.summary && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {tool.summary}
          </Typography>
        )}
        <IconButton size="small" sx={{ p: 0.25, ml: "auto" }}>
          {open ? (
            <ExpandLessIcon sx={{ fontSize: 16 }} />
          ) : (
            <ExpandMoreIcon sx={{ fontSize: 16 }} />
          )}
        </IconButton>
      </Box>

      <Collapse in={open}>
        {tool.arguments && Object.keys(tool.arguments).length > 0 && (
          <Box
            component="pre"
            sx={{
              mt: 0.75,
              mb: 0.25,
              p: 1,
              borderRadius: 1,
              bgcolor: "background.paper",
              fontSize: "0.72rem",
              fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
              overflow: "auto",
              maxHeight: 160,
            }}
          >
            {JSON.stringify(tool.arguments, null, 2)}
          </Box>
        )}
      </Collapse>
    </Box>
  );
};

const ToolCallCard: React.FC<ToolCallCardProps> = ({ toolCalls }) => {
  if (!toolCalls || toolCalls.length === 0) return null;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, my: 0.75 }}>
      {toolCalls.map((tool, i) => (
        <SingleToolCall key={tool.id || `${tool.name}-${i}`} tool={tool} />
      ))}
    </Box>
  );
};

export default ToolCallCard;
