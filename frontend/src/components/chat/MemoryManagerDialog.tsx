import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  Select,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import PushPinIcon from "@mui/icons-material/PushPin";
import PushPinOutlinedIcon from "@mui/icons-material/PushPinOutlined";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/Delete";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import SearchIcon from "@mui/icons-material/Search";
import {
  createMemory,
  deleteMemory,
  fetchMemories,
  MemoryCategory,
  updateMemory,
  UserMemoryRecord,
} from "../../api/memories";

interface MemoryManagerDialogProps {
  open: boolean;
  onClose: () => void;
  onJumpToConversation?: (conversationId: string) => void;
}

const CATEGORIES: Array<{ value: MemoryCategory; label: string }> = [
  { value: "preference", label: "Preference" },
  { value: "fact", label: "Fact" },
  { value: "project", label: "Project" },
  { value: "decision", label: "Decision" },
];

const MemoryManagerDialog: React.FC<MemoryManagerDialogProps> = ({
  open,
  onClose,
  onJumpToConversation,
}) => {
  const [memories, setMemories] = useState<UserMemoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newContent, setNewContent] = useState("");
  const [newCategory, setNewCategory] = useState<MemoryCategory>("preference");
  const [newPinned, setNewPinned] = useState(false);
  const [saving, setSaving] = useState(false);

  const [filterCategory, setFilterCategory] = useState<MemoryCategory | "all">(
    "all",
  );
  const [searchQuery, setSearchQuery] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editCategory, setEditCategory] = useState<MemoryCategory>("fact");

  const loadMemories = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchMemories();
      setMemories(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load memories");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadMemories();
    }
  }, [open]);

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memories.filter((m) => {
      if (filterCategory !== "all" && m.category !== filterCategory) {
        return false;
      }
      if (q && !m.content.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [memories, filterCategory, searchQuery]);

  const handleAdd = async () => {
    const trimmed = newContent.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await createMemory({
        content: trimmed,
        category: newCategory,
        pinned: newPinned,
      });
      setMemories((prev) => {
        const rest = prev.filter((m) => m.id !== created.id);
        return [created, ...rest].sort(
          (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
        );
      });
      setNewContent("");
      setNewPinned(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save memory");
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (mem: UserMemoryRecord) => {
    try {
      const updated = await updateMemory(mem.id, { pinned: !mem.pinned });
      setMemories((prev) =>
        prev
          .map((m) => (m.id === updated.id ? updated : m))
          .sort(
            (a, b) =>
              Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
          ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update memory");
    }
  };

  const handleStartEdit = (mem: UserMemoryRecord) => {
    setEditingId(mem.id);
    setEditContent(mem.content);
    setEditCategory(mem.category);
  };

  const handleSaveEdit = async () => {
    if (!editingId || !editContent.trim()) return;
    try {
      const updated = await updateMemory(editingId, {
        content: editContent.trim(),
        category: editCategory,
      });
      setMemories((prev) =>
        prev.map((m) => (m.id === updated.id ? updated : m)),
      );
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update memory");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteMemory(id);
      setMemories((prev) => prev.filter((m) => m.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete memory");
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      onClick={(e) => e.stopPropagation()}
    >
      <DialogTitle sx={{ pb: 1 }}>Saved Memories</DialogTitle>
      <DialogContent dividers>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block", mb: 1.5 }}
        >
          User-curated preferences, facts, project notes, and decisions. Saved
          memories survive archiving or deleting conversations and are
          snapshotted once when a new chat starts to preserve KV prefix caching.
        </Typography>

        {error && (
          <Alert severity="error" onClose={() => setError(null)} sx={{ mb: 1.5 }}>
            {error}
          </Alert>
        )}

        {/* Add new memory */}
        <Box
          sx={{
            p: 1.25,
            mb: 2,
            borderRadius: 1.5,
            border: "1px solid",
            borderColor: "divider",
            bgcolor: "action.hover",
            display: "flex",
            flexDirection: "column",
            gap: 1,
          }}
        >
          <TextField
            size="small"
            multiline
            minRows={2}
            fullWidth
            placeholder="Add a durable preference, project note, or fact..."
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
          />
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <FormControl size="small" sx={{ minWidth: 120 }}>
              <Select
                value={newCategory}
                onChange={(e) =>
                  setNewCategory(e.target.value as MemoryCategory)
                }
                sx={{ fontSize: "0.8rem" }}
              >
                {CATEGORIES.map((c) => (
                  <MenuItem key={c.value} value={c.value}>
                    {c.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={newPinned}
                  onChange={(e) => setNewPinned(e.target.checked)}
                />
              }
              label={<Typography variant="caption">Pin</Typography>}
            />
            <Button
              size="small"
              variant="contained"
              onClick={() => void handleAdd()}
              disabled={!newContent.trim() || saving}
              sx={{ ml: "auto" }}
            >
              Save Memory
            </Button>
          </Box>
        </Box>

        {/* Filter & Search */}
        <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap", mb: 1 }}>
          <Chip
            label={`All (${memories.length})`}
            size="small"
            color={filterCategory === "all" ? "primary" : "default"}
            variant={filterCategory === "all" ? "filled" : "outlined"}
            onClick={() => setFilterCategory("all")}
          />
          {CATEGORIES.map((c) => (
            <Chip
              key={c.value}
              label={c.label}
              size="small"
              color={filterCategory === c.value ? "primary" : "default"}
              variant={filterCategory === c.value ? "filled" : "outlined"}
              onClick={() => setFilterCategory(c.value)}
            />
          ))}
        </Box>

        <TextField
          size="small"
          fullWidth
          placeholder="Filter saved memories..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          }}
          sx={{ mb: 1.5 }}
        />

        {loading ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2, textAlign: "center" }}>
            Loading memories...
          </Typography>
        ) : filteredMemories.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 3, textAlign: "center" }}>
            {memories.length === 0
              ? "No saved memories yet. Add one above or ask the assistant to remember something."
              : "No memories match this filter."}
          </Typography>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1, maxHeight: 320, overflow: "auto" }}>
            {filteredMemories.map((mem) => (
              <Box
                key={mem.id}
                sx={{
                  p: 1.25,
                  borderRadius: 1.5,
                  border: "1px solid",
                  borderColor: mem.pinned ? "primary.main" : "divider",
                }}
              >
                {editingId === mem.id ? (
                  <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                    <TextField
                      size="small"
                      multiline
                      minRows={2}
                      fullWidth
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                    />
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                      <Select
                        size="small"
                        value={editCategory}
                        onChange={(e) =>
                          setEditCategory(e.target.value as MemoryCategory)
                        }
                        sx={{ fontSize: "0.78rem", minWidth: 110 }}
                      >
                        {CATEGORIES.map((c) => (
                          <MenuItem key={c.value} value={c.value}>
                            {c.label}
                          </MenuItem>
                        ))}
                      </Select>
                      <IconButton size="small" color="primary" onClick={() => void handleSaveEdit()}>
                        <CheckIcon fontSize="small" />
                      </IconButton>
                      <IconButton size="small" onClick={() => setEditingId(null)}>
                        <CloseIcon fontSize="small" />
                      </IconButton>
                    </Box>
                  </Box>
                ) : (
                  <>
                    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
                      <Typography variant="body2" sx={{ flex: 1, whiteSpace: "pre-wrap" }}>
                        {mem.content}
                      </Typography>
                      <Box sx={{ display: "flex", flexShrink: 0 }}>
                        <Tooltip title={mem.pinned ? "Unpin" : "Pin"}>
                          <IconButton size="small" onClick={() => void handleTogglePin(mem)}>
                            {mem.pinned ? (
                              <PushPinIcon sx={{ fontSize: 16, color: "primary.main" }} />
                            ) : (
                              <PushPinOutlinedIcon sx={{ fontSize: 16 }} />
                            )}
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Edit">
                          <IconButton size="small" onClick={() => handleStartEdit(mem)}>
                            <EditIcon sx={{ fontSize: 16 }} />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Delete">
                          <IconButton size="small" onClick={() => void handleDelete(mem.id)}>
                            <DeleteIcon sx={{ fontSize: 16 }} />
                          </IconButton>
                        </Tooltip>
                      </Box>
                    </Box>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, mt: 0.75, flexWrap: "wrap" }}>
                      <Chip
                        label={mem.category}
                        size="small"
                        variant="outlined"
                        sx={{ height: 18, fontSize: "0.65rem", textTransform: "capitalize" }}
                      />
                      {mem.sourceConversationId && mem.sourceConversationTitle && (
                        <Chip
                          label={`From: ${mem.sourceConversationTitle}`}
                          size="small"
                          onClick={() => {
                            onJumpToConversation?.(mem.sourceConversationId!);
                            onClose();
                          }}
                          sx={{ height: 18, fontSize: "0.65rem", cursor: "pointer" }}
                        />
                      )}
                      <Typography variant="caption" color="text.secondary" sx={{ ml: "auto" }}>
                        {new Date(mem.updatedAt).toLocaleDateString()}
                      </Typography>
                    </Box>
                  </>
                )}
              </Box>
            ))}
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 2, py: 1.25 }}>
        <Button onClick={onClose} size="small" variant="outlined">
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default MemoryManagerDialog;
