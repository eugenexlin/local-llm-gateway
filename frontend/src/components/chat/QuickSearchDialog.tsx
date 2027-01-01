import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  InputAdornment,
  List,
  ListItemButton,
  TextField,
  Typography,
} from "@mui/material";
import SearchIcon from "@mui/icons-material/Search";
import ChatIcon from "@mui/icons-material/Chat";
import ArchiveIcon from "@mui/icons-material/Archive";
import { useChat } from "../../context/ChatContext";
import { searchServerConversations } from "../../api/chatTurns";
import type { ConversationSearchHit } from "../../types/chat";

interface QuickSearchDialogProps {
  open: boolean;
  onClose: () => void;
}

interface QuickSearchRow {
  id: string;
  title: string;
  archived: boolean;
  updatedAt: number;
  snippet?: string;
  matchCount?: number;
}

function renderSnippet(raw: string): React.ReactNode {
  const parts = raw.split(/(\[\[.*?\]\])/g);
  return parts.map((part, idx) => {
    if (part.startsWith("[[") && part.endsWith("]]")) {
      return (
        <Box
          key={idx}
          component="strong"
          sx={{ color: "primary.main", fontWeight: 700 }}
        >
          {part.slice(2, -2)}
        </Box>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const QuickSearchDialog: React.FC<QuickSearchDialogProps> = ({
  open,
  onClose,
}) => {
  const { conversations, activeConversationId, switchConversation } = useChat();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ConversationSearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setHits(null);
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits(null);
      setLoading(false);
      setSelectedIdx(0);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      searchServerConversations(trimmed, { filter: "all", limit: 20 })
        .then((res) => {
          if (!cancelled) {
            setHits(res);
            setSelectedIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, open]);

  const rows: QuickSearchRow[] = useMemo(() => {
    if (hits !== null) {
      return hits.map((h) => ({
        id: h.conversation.id,
        title: h.conversation.displayTitle || h.conversation.title || "Untitled",
        archived: h.conversation.archived,
        updatedAt: h.conversation.updatedAt,
        snippet: h.snippet,
        matchCount: h.matchCount,
      }));
    }
    return Object.values(conversations)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 15)
      .map((c) => ({
        id: c.id,
        title: c.title || "New Chat",
        archived: Boolean(c.archived),
        updatedAt: c.updatedAt || 0,
        snippet: c.summaryText || undefined,
      }));
  }, [hits, conversations]);

  const handleSelect = (id: string) => {
    switchConversation(id);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(Math.max(0, rows.length - 1), i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && rows[selectedIdx]) {
      e.preventDefault();
      handleSelect(rows[selectedIdx].id);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      PaperProps={{ sx: { borderRadius: 2.5, overflow: "hidden" } }}
    >
      <DialogContent sx={{ p: 0 }} onKeyDown={handleKeyDown}>
        <Box sx={{ p: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
          <TextField
            fullWidth
            size="small"
            inputRef={inputRef}
            placeholder="Search active & archived conversations... (Enter to open)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" color="action" />
                </InputAdornment>
              ),
              endAdornment: loading ? (
                <InputAdornment position="end">
                  <CircularProgress size={16} />
                </InputAdornment>
              ) : (
                <InputAdornment position="end">
                  <Chip
                    label="Esc"
                    size="small"
                    variant="outlined"
                    sx={{ height: 20, fontSize: "0.65rem" }}
                  />
                </InputAdornment>
              ),
            }}
          />
        </Box>

        <List sx={{ maxHeight: 400, overflowY: "auto", py: 0.5 }}>
          {rows.length === 0 ? (
            <Box sx={{ py: 4, textAlign: "center" }}>
              <Typography variant="body2" color="text.secondary">
                {query.trim()
                  ? "No matching conversations found."
                  : "No conversations yet."}
              </Typography>
            </Box>
          ) : (
            rows.map((row, idx) => (
              <ListItemButton
                key={row.id}
                selected={idx === selectedIdx}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => handleSelect(row.id)}
                sx={{
                  py: 1,
                  px: 2,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "stretch",
                  gap: 0.25,
                }}
              >
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 0.75,
                    minWidth: 0,
                  }}
                >
                  {row.archived ? (
                    <ArchiveIcon sx={{ fontSize: 16, opacity: 0.6, flexShrink: 0 }} />
                  ) : (
                    <ChatIcon sx={{ fontSize: 16, color: "primary.main", flexShrink: 0 }} />
                  )}
                  <Typography
                    variant="body2"
                    sx={{
                      fontWeight: row.id === activeConversationId ? 700 : 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    {row.title}
                  </Typography>
                  {row.archived && (
                    <Chip
                      label="Archived"
                      size="small"
                      variant="outlined"
                      sx={{ height: 18, fontSize: "0.625rem" }}
                    />
                  )}
                  {row.matchCount !== undefined && row.matchCount > 0 && (
                    <Chip
                      label={`${row.matchCount} hit${row.matchCount === 1 ? "" : "s"}`}
                      size="small"
                      color="primary"
                      variant="outlined"
                      sx={{ height: 18, fontSize: "0.625rem" }}
                    />
                  )}
                </Box>
                {row.snippet && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{
                      pl: 3,
                      overflow: "hidden",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                    }}
                  >
                    {renderSnippet(row.snippet)}
                  </Typography>
                )}
              </ListItemButton>
            ))
          )}
        </List>
      </DialogContent>
    </Dialog>
  );
};

export default QuickSearchDialog;
