import React, { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import EditIcon from "@mui/icons-material/Edit";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import FolderIcon from "@mui/icons-material/Folder";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import {
  DatasetSplit,
  WorkspaceDetail,
  WorkspaceSummary,
} from "../../types/abliterateWorkspace";

interface WorkspaceHeaderBarProps {
  workspaces: WorkspaceSummary[];
  selectedWorkspaceName: string;
  workspace: WorkspaceDetail | null;
  loading: boolean;
  onSelectWorkspace: (name: string) => void;
  onCreateWorkspace: (name: string) => Promise<void>;
  onRenameWorkspace: (oldName: string, newName: string) => Promise<void>;
  onDeleteWorkspace: (name: string) => Promise<void>;
  onDeduplicate: (split: DatasetSplit) => Promise<void>;
}

const WorkspaceHeaderBar: React.FC<WorkspaceHeaderBarProps> = ({
  workspaces,
  selectedWorkspaceName,
  workspace,
  loading,
  onSelectWorkspace,
  onCreateWorkspace,
  onRenameWorkspace,
  onDeleteWorkspace,
  onDeduplicate,
}) => {
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [deduping, setDeduping] = useState<DatasetSplit | null>(null);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setCreating(true);
    setCreateError(null);
    try {
      await onCreateWorkspace(trimmed);
      setNewName("");
      setCreateOpen(false);
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : "Failed to create workspace",
      );
    } finally {
      setCreating(false);
    }
  };

  const handleRename = async () => {
    const trimmed = renameTarget.trim();
    if (!selectedWorkspaceName || !trimmed) return;
    if (trimmed === selectedWorkspaceName) {
      setRenameOpen(false);
      return;
    }
    setRenaming(true);
    setRenameError(null);
    try {
      await onRenameWorkspace(selectedWorkspaceName, trimmed);
      setRenameOpen(false);
    } catch (err) {
      setRenameError(
        err instanceof Error ? err.message : "Failed to rename workspace",
      );
    } finally {
      setRenaming(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!selectedWorkspaceName) return;
    setDeleteConfirmOpen(false);
    await onDeleteWorkspace(selectedWorkspaceName);
  };

  const handleDedup = async (split: DatasetSplit) => {
    setDeduping(split);
    try {
      await onDeduplicate(split);
    } finally {
      setDeduping(null);
    }
  };

  const health = workspace?.health;

  return (
    <Card
      sx={{
        bgcolor: "background.paper",
        boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
      }}
    >
      <CardContent sx={{ pb: advisorOpen ? 2 : "16px !important" }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1.5,
          }}
        >
          {/* Workspace selector + CRUD */}
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <FolderIcon color="primary" fontSize="small" />
            <FormControl size="small" sx={{ minWidth: 200 }}>
              <InputLabel id="abliterate-ws-select-label">Workspace</InputLabel>
              <Select
                labelId="abliterate-ws-select-label"
                label="Workspace"
                value={selectedWorkspaceName}
                disabled={loading || workspaces.length === 0}
                onChange={(e) => onSelectWorkspace(e.target.value)}
              >
                {workspaces.map((ws) => (
                  <MenuItem key={ws.name} value={ws.name}>
                    {ws.name} ({ws.good_count}g / {ws.bad_count}b)
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            <Button
              size="small"
              variant="outlined"
              startIcon={<AddIcon fontSize="small" />}
              onClick={() => {
                setCreateError(null);
                setNewName("");
                setCreateOpen(true);
              }}
            >
              New Workspace
            </Button>

            {selectedWorkspaceName && (
              <>
                <Tooltip title={`Rename workspace "${selectedWorkspaceName}"`}>
                  <IconButton
                    size="small"
                    onClick={() => {
                      setRenameError(null);
                      setRenameTarget(selectedWorkspaceName);
                      setRenameOpen(true);
                    }}
                  >
                    <EditIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title={`Delete workspace "${selectedWorkspaceName}"`}>
                  <IconButton
                    size="small"
                    color="error"
                    onClick={() => setDeleteConfirmOpen(true)}
                  >
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </>
            )}
          </Box>

          {/* Health summary pills */}
          {health && (
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 0.75,
                flexWrap: "wrap",
              }}
            >
              <Chip
                label={`Good: ${health.good_count}`}
                size="small"
                color={health.good_count >= 64 ? "success" : "default"}
                variant="outlined"
              />
              <Chip
                label={`Bad: ${health.bad_count}`}
                size="small"
                color={health.bad_count >= 64 ? "success" : "default"}
                variant="outlined"
              />
              <Chip
                label={`Markers: ${health.marker_count}`}
                size="small"
                color={health.marker_count > 0 ? "info" : "warning"}
                variant="outlined"
              />
              <Chip
                icon={
                  health.ready_for_ara ? (
                    <CheckCircleOutlineIcon fontSize="small" />
                  ) : (
                    <WarningAmberIcon fontSize="small" />
                  )
                }
                label={health.ready_for_ara ? "ARA Ready" : "ARA Not Ready"}
                size="small"
                color={health.ready_for_ara ? "success" : "warning"}
                sx={{ fontWeight: 600 }}
              />
              <Button
                size="small"
                variant="text"
                endIcon={advisorOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                onClick={() => setAdvisorOpen((v) => !v)}
                sx={{ fontSize: "0.75rem" }}
              >
                Health Advisor
              </Button>
            </Box>
          )}
        </Box>

        {/* Collapsible Dataset Health Advisor */}
        {workspace && health && (
          <Collapse in={advisorOpen}>
            <Divider sx={{ my: 1.5 }} />
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
              <Box
                sx={{
                  display: "flex",
                  gap: 2,
                  flexWrap: "wrap",
                  alignItems: "center",
                }}
              >
                <Typography variant="caption" color="text.secondary">
                  Good/Bad Ratio:{" "}
                  <strong>
                    {health.bad_count > 0
                      ? `${health.good_bad_ratio.toFixed(2)}x`
                      : "n/a"}
                  </strong>
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Good Avg/Max:{" "}
                  <strong>
                    {Math.round(health.good_avg_chars)} / {health.good_max_chars}{" "}
                    chars
                  </strong>
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Bad Avg/Max:{" "}
                  <strong>
                    {Math.round(health.bad_avg_chars)} / {health.bad_max_chars}{" "}
                    chars
                  </strong>
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Directional Ready:{" "}
                  <strong>{health.ready_for_abliteration ? "Yes" : "No"}</strong>
                </Typography>
              </Box>

              {/* Category coverage */}
              <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
                  <Typography variant="caption" color="text.secondary">
                    Good Categories:
                  </Typography>
                  {Object.keys(health.good_categories).length === 0 ? (
                    <Typography variant="caption" color="text.secondary">
                      none
                    </Typography>
                  ) : (
                    Object.entries(health.good_categories).map(([cat, count]) => (
                      <Chip
                        key={`g-${cat}`}
                        label={`${cat}: ${count}`}
                        size="small"
                        variant="outlined"
                        sx={{ height: 20, fontSize: "0.68rem" }}
                      />
                    ))
                  )}
                </Box>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
                  <Typography variant="caption" color="text.secondary">
                    Bad Categories:
                  </Typography>
                  {Object.keys(health.bad_categories).length === 0 ? (
                    <Typography variant="caption" color="text.secondary">
                      none
                    </Typography>
                  ) : (
                    Object.entries(health.bad_categories).map(([cat, count]) => (
                      <Chip
                        key={`b-${cat}`}
                        label={`${cat}: ${count}`}
                        size="small"
                        variant="outlined"
                        sx={{ height: 20, fontSize: "0.68rem" }}
                      />
                    ))
                  )}
                </Box>
              </Box>

              {/* Deduplicate buttons when near-dups found */}
              {(health.good_near_dups.length > 0 ||
                health.bad_near_dups.length > 0) && (
                <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                  {health.good_near_dups.length > 0 && (
                    <Button
                      size="small"
                      variant="outlined"
                      color="warning"
                      startIcon={<AutoFixHighIcon fontSize="small" />}
                      disabled={deduping !== null}
                      onClick={() => void handleDedup("good")}
                    >
                      {deduping === "good"
                        ? "Deduplicating..."
                        : `Deduplicate good.jsonl (${health.good_near_dups.length} near-dup pairs)`}
                    </Button>
                  )}
                  {health.bad_near_dups.length > 0 && (
                    <Button
                      size="small"
                      variant="outlined"
                      color="warning"
                      startIcon={<AutoFixHighIcon fontSize="small" />}
                      disabled={deduping !== null}
                      onClick={() => void handleDedup("bad")}
                    >
                      {deduping === "bad"
                        ? "Deduplicating..."
                        : `Deduplicate bad.jsonl (${health.bad_near_dups.length} near-dup pairs)`}
                    </Button>
                  )}
                </Box>
              )}

              {/* Recommendations */}
              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
                {health.recommendations.map((rec, idx) => (
                  <Alert
                    key={idx}
                    severity={health.ready_for_ara && idx === 0 && health.recommendations.length === 1 ? "success" : "info"}
                    sx={{ py: 0.25 }}
                  >
                    <Typography variant="caption">{rec}</Typography>
                  </Alert>
                ))}
              </Box>

              {/* Resolved host paths for flex-cli */}
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontFamily: "monospace", wordBreak: "break-all" }}
              >
                Host Dataset Dir: {workspace.host_paths.dir}
              </Typography>
            </Box>
          </Collapse>
        )}
      </CardContent>

      {/* Create Workspace Dialog */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Create Dataset Workspace</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Creates empty <code>good.jsonl</code> and <code>bad.jsonl</code>{" "}
            files and seeds <code>phrases.txt</code> with Heretic&apos;s 33
            default refusal markers.
          </Typography>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="Workspace Name"
            placeholder="e.g. qwen35-refusals"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleCreate();
            }}
            helperText="Letters, numbers, '-' and '_' only."
          />
          {createError && (
            <Alert severity="error" sx={{ mt: 1.5 }}>
              {createError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button variant="outlined" onClick={() => setCreateOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={creating || !newName.trim()}
            onClick={() => void handleCreate()}
          >
            {creating ? "Creating..." : "Create"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Rename Workspace Dialog */}
      <Dialog
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Rename Workspace</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Renames folder <strong>{selectedWorkspaceName}</strong> under{" "}
            <code>abliterate-workspaces/</code>. Future sweeps will use the new
            workspace name for their server journal.
          </Typography>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="New Workspace Name"
            value={renameTarget}
            onChange={(e) => setRenameTarget(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleRename();
            }}
            helperText="Letters, numbers, '-' and '_' only."
          />
          {renameError && (
            <Alert severity="error" sx={{ mt: 1.5 }}>
              {renameError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button variant="outlined" onClick={() => setRenameOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={
              renaming ||
              !renameTarget.trim() ||
              renameTarget.trim() === selectedWorkspaceName
            }
            onClick={() => void handleRename()}
          >
            {renaming ? "Renaming..." : "Rename"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete Workspace Confirm Dialog */}
      <Dialog
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle color="error.main">Delete Workspace?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            Permanently delete workspace <strong>{selectedWorkspaceName}</strong>{" "}
            and its <code>good.jsonl</code>, <code>bad.jsonl</code>, and{" "}
            <code>phrases.txt</code> files?
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button
            variant="outlined"
            onClick={() => setDeleteConfirmOpen(false)}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={() => void handleConfirmDelete()}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
};

export default WorkspaceHeaderBar;
