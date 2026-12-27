import React, { useEffect, useMemo, useState } from "react";
import {
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  InputAdornment,
  List,
  ListItemButton,
  ListItemText,
  TextField,
  Typography,
} from "@mui/material";
import SearchIcon from "@mui/icons-material/Search";
import ArchiveIcon from "@mui/icons-material/Archive";
import { searchServerConversations } from "../../api/chatTurns";
import type {
  Conversation,
  ConversationSearchHit,
  ReferencedConversationSummary,
} from "../../types/chat";

interface ReferenceChatDialogProps {
  open: boolean;
  onClose: () => void;
  conversations: Record<string, Conversation>;
  activeConversationId: string;
  selected: ReferencedConversationSummary[];
  onConfirm: (refs: ReferencedConversationSummary[]) => void;
}

const ReferenceChatDialog: React.FC<ReferenceChatDialogProps> = ({
  open,
  onClose,
  conversations,
  activeConversationId,
  selected,
  onConfirm,
}) => {
  const [query, setQuery] = useState("");
  const [searchHits, setSearchHits] = useState<ConversationSearchHit[] | null>(
    null,
  );
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) {
      setPickedIds(new Set(selected.map((s) => s.id)));
      setQuery("");
      setSearchHits(null);
    }
  }, [open, selected]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchHits(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      searchServerConversations(trimmed, {
        filter: "all",
        excludeId: activeConversationId || undefined,
        limit: 20,
      })
        .then((hits) => {
          if (!cancelled) setSearchHits(hits);
        })
        .catch(() => {
          if (!cancelled) setSearchHits([]);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, activeConversationId]);

  const recentCandidates = useMemo(() => {
    return Object.values(conversations)
      .filter((c) => c.id !== activeConversationId && (c.turnCount ?? 0) > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 25);
  }, [conversations, activeConversationId]);

  const displayItems = useMemo(() => {
    if (searchHits !== null) {
      return searchHits.map((h) => ({
        id: h.conversation.id,
        title: h.conversation.displayTitle || h.conversation.title,
        archived: h.conversation.archived,
        updatedAt: h.conversation.updatedAt,
        summaryText: h.conversation.summaryText ?? null,
        subtitle: h.snippet.replace(/\[\[|\]\]/g, ""),
      }));
    }
    return recentCandidates.map((c) => ({
      id: c.id,
      title: c.title,
      archived: Boolean(c.archived),
      updatedAt: c.updatedAt,
      summaryText: c.summaryText ?? null,
      subtitle:
        c.summaryText || new Date(c.updatedAt).toLocaleDateString(),
    }));
  }, [searchHits, recentCandidates]);

  const toggleId = (id: string) => {
    setPickedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else if (next.size < 5) {
        next.add(id);
      }
      return next;
    });
  };

  const handleApply = () => {
    const byId = new Map<string, ReferencedConversationSummary>();
    for (const s of selected) byId.set(s.id, s);
    for (const item of displayItems) {
      byId.set(item.id, {
        id: item.id,
        title: item.title,
        archived: item.archived,
        updatedAt: item.updatedAt,
        summaryText: item.summaryText,
      });
    }
    for (const c of Object.values(conversations)) {
      if (!byId.has(c.id)) {
        byId.set(c.id, {
          id: c.id,
          title: c.title,
          archived: c.archived,
          updatedAt: c.updatedAt,
          summaryText: c.summaryText,
        });
      }
    }
    const result: ReferencedConversationSummary[] = [];
    for (const id of pickedIds) {
      const found = byId.get(id);
      if (found) result.push(found);
    }
    onConfirm(result);
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ pb: 1 }}>Reference Past Conversation</DialogTitle>
      <DialogContent dividers>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1.5 }}>
          Select up to 5 active or archived conversations to attach as context for your next message.
        </Typography>
        <TextField
          size="small"
          fullWidth
          autoFocus
          placeholder="Search all active & archived conversations..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          }}
          sx={{ mb: 1 }}
        />

        {displayItems.length === 0 ? (
          <Box sx={{ py: 3, textAlign: "center" }}>
            <Typography variant="body2" color="text.secondary">
              {query.trim()
                ? "No matching conversations found."
                : "No past conversations available yet."}
            </Typography>
          </Box>
        ) : (
          <List dense sx={{ maxHeight: 320, overflow: "auto" }}>
            {displayItems.map((item) => {
              const checked = pickedIds.has(item.id);
              return (
                <ListItemButton
                  key={item.id}
                  onClick={() => toggleId(item.id)}
                  sx={{ borderRadius: 1, mb: 0.25 }}
                >
                  <Checkbox
                    edge="start"
                    checked={checked}
                    size="small"
                    tabIndex={-1}
                    disableRipple
                  />
                  <ListItemText
                    primary={
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                        <Typography variant="body2" sx={{ fontWeight: 500 }} noWrap>
                          {item.title}
                        </Typography>
                        {item.archived && (
                          <Chip
                            icon={<ArchiveIcon sx={{ fontSize: 12 }} />}
                            label="Archived"
                            size="small"
                            sx={{ height: 18, fontSize: "0.625rem" }}
                          />
                        )}
                      </Box>
                    }
                    secondary={
                      <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                        {item.subtitle}
                      </Typography>
                    }
                  />
                </ListItemButton>
              );
            })}
          </List>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 2, py: 1.25 }}>
        <Button onClick={onClose} size="small">
          Cancel
        </Button>
        <Button onClick={handleApply} variant="contained" size="small">
          Attach ({pickedIds.size})
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default ReferenceChatDialog;
