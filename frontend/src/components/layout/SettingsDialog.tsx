import React, { useCallback, useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogActions,
  Button,
  Chip,
  IconButton,
  Switch,
  FormControlLabel,
  Typography,
  Box,
  Divider,
  Tabs,
  Tab,
  TextField,
  Tooltip,
  FormControl,
  Select,
  MenuItem,
  Alert,
  DialogTitle,
  DialogContentText,
} from "@mui/material";
import RefreshIcon from "@mui/icons-material/Refresh";
import { useChat } from "../../context/ChatContext";
import { useThemeContext } from "../../context/ThemeContext";
import { fetchSandboxStatus } from "../../api/chatTurns";
import type { SandboxHealthStatus } from "../../types/chat";
import ApiKeyDropdown from "../ui/ApiKeyDropdown";
import { halfFadeColor } from "../../utils/styles";
import DashboardSettings from "./DashboardSettings";
import MemoryManagerDialog from "../chat/MemoryManagerDialog";

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

const SettingsDialog: React.FC<SettingsDialogProps> = ({ open, onClose }) => {
  const {
    apiKeys,
    selectedKeyId,
    setSelectedApiKeyId,
    chatSettings,
    setChatSettings,
    availableProfiles,
    switchConversation,
  } = useChat();

  const selectedProfile =
    availableProfiles.find((p) => p.id === chatSettings.profileId) ??
    availableProfiles[0];

  const { mode, toggleTheme } = useThemeContext();

  const [activeTab, setActiveTab] = useState(0);
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
  const [sandboxStatus, setSandboxStatus] = useState<SandboxHealthStatus | null>(
    null,
  );
  const [sandboxChecking, setSandboxChecking] = useState(false);
  const [aborting, setAborting] = useState(false);

  const refreshSandboxStatus = useCallback(async () => {
    setSandboxChecking(true);
    try {
      const status = await fetchSandboxStatus();
      setSandboxStatus(status);
    } finally {
      setSandboxChecking(false);
    }
  }, []);

  useEffect(() => {
    if (open && activeTab === 0) {
      void refreshSandboxStatus();
    }
  }, [open, activeTab, refreshSandboxStatus]);
  const [showAbortConfirm, setShowAbortConfirm] = useState(false);
  const [abortResult, setAbortResult] = useState<{ success: boolean; count: number } | null>(null);

  const handleAbortAll = async () => {
    setAborting(true);
    try {
      const response = await fetch("/api/server-stats/abort-all", {
        method: "POST",
        credentials: "include",
      });
      if (response.ok) {
        const data = await response.json();
        setAbortResult({ success: true, count: data.aborted });
      } else {
        setAbortResult({ success: false, count: 0 });
      }
    } catch {
      setAbortResult({ success: false, count: 0 });
    } finally {
      setAborting(false);
    }
  };

  const handleCloseAbortConfirm = () => {
    setShowAbortConfirm(false);
    setAbortResult(null);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      <Typography
        variant="h6"
        sx={{
          px: 2,
          py: 1,
        }}
      >
        Settings
      </Typography>
      <Box sx={{ borderBottom: 1, borderColor: "divider" }}>
        <Tabs
          value={activeTab}
          onChange={(_, newValue) => setActiveTab(newValue)}
          sx={{ borderBottom: 1, borderColor: "divider" }}
        >
          <Tab label="General" />
          <Tab label="Dashboard" />
          <Tab label="Chat" />
          <Tab label="Advanced" />
        </Tabs>
      </Box>
      <DialogContent dividers>
        {/* General Tab */}
        {activeTab === 0 && (
          <Box sx={{ py: 2 }}>
            <Box sx={{ mb: 3 }}>
              <FormControlLabel
                control={
                  <Switch
                    checked={mode === "dark"}
                    onChange={() => toggleTheme()}
                    size="small"
                  />
                }
                label="Dark mode"
                sx={{ mb: 1 }}
              />
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ ml: 3.5 }}
              >
                Switch between light and dark theme
              </Typography>
            </Box>
          </Box>
        )}

        {/* Dashboard Tab */}
        {activeTab === 1 && (
          <Box sx={{ py: 2 }}>
            <DashboardSettings />
          </Box>
        )}

        {/* Chat Tab */}
        {activeTab === 2 && (
          <Box sx={{ py: 2 }}>
            {/* API Key Selector */}
            <Box sx={{ mb: 3 }}>
              <Typography
                variant="caption"
                sx={{
                  color: halfFadeColor,
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: 0.05,
                  display: "block",
                  mb: 0.5,
                }}
              >
                API Key
              </Typography>
              <ApiKeyDropdown
                apiKeys={apiKeys}
                selectedKeyId={selectedKeyId}
                onSelectKey={setSelectedApiKeyId}
                onNavigate={() => {
                  onClose();
                }}
              />
            </Box>

            <Divider sx={{ my: 2 }} />

            {/* Saved durable memories toggle (Phase 5) */}
            <Box sx={{ mb: 3 }}>
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <FormControlLabel
                  control={
                    <Switch
                      checked={chatSettings.includeMemories !== false}
                      onChange={(e) =>
                        setChatSettings({
                          ...chatSettings,
                          includeMemories: e.target.checked,
                        })
                      }
                      size="small"
                    />
                  }
                  label="Include saved memories in new chats"
                  sx={{ mb: 0.5 }}
                />
                <Button
                  size="small"
                  variant="outlined"
                  onClick={() => setMemoryDialogOpen(true)}
                  sx={{ textTransform: "none", flexShrink: 0 }}
                >
                  Manage Memories
                </Button>
              </Box>
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ ml: 3.5 }}
              >
                Snapshot your explicitly saved preferences and notes once when a
                new conversation starts (preserves KV prefix caching).
              </Typography>
            </Box>

            <Divider sx={{ my: 2 }} />

            {/* Scrolling memory toggle (Phase 4) */}
            <Box sx={{ mb: 3 }}>
              <FormControlLabel
                control={
                  <Switch
                    checked={chatSettings.includeRecentMemory ?? false}
                    onChange={(e) =>
                      setChatSettings({
                        ...chatSettings,
                        includeRecentMemory: e.target.checked,
                      })
                    }
                    size="small"
                  />
                }
                label="Scrolling memory (recent chat digests)"
                sx={{ mb: 1 }}
              />
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ ml: 3.5 }}
              >
                Snapshot up to 5 recent conversation digests when starting a new
                chat (pinned once at start to preserve KV prefix caching). Past
                chats remain searchable on demand either way.
              </Typography>
            </Box>

            <Divider sx={{ my: 2 }} />

            {/* Thinking blocks toggles */}
            <Box sx={{ mb: 3 }}>
              <FormControlLabel
                control={
                  <Switch
                    checked={chatSettings.showThinkingBlocks}
                    onChange={(e) =>
                      setChatSettings({
                        ...chatSettings,
                        showThinkingBlocks: e.target.checked,
                      })
                    }
                    size="small"
                  />
                }
                label="Show thinking blocks"
                sx={{ mb: 1 }}
              />
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ ml: 3.5 }}
              >
                Display reasoning/thinking content from assistant messages
              </Typography>
            </Box>

            <Divider sx={{ my: 2 }} />

            <Box sx={{ mb: 2 }}>
              <FormControlLabel
                control={
                  <Switch
                    checked={chatSettings.defaultThinkingCollapsed}
                    onChange={(e) =>
                      setChatSettings({
                        ...chatSettings,
                        defaultThinkingCollapsed: e.target.checked,
                      })
                    }
                    size="small"
                  />
                }
                label="Collapse thinking blocks by default"
                sx={{ mb: 1 }}
              />
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ ml: 3.5 }}
              >
                Start thinking blocks in collapsed state
              </Typography>
            </Box>

            <Divider sx={{ my: 2 }} />

            <Box sx={{ mb: 3 }}>
              <Typography
                variant="caption"
                sx={{
                  color: halfFadeColor,
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: 0.05,
                  display: "block",
                  mb: 0.5,
                }}
              >
                Display Mode
              </Typography>
              <FormControl fullWidth size="small">
                <Select
                  value={chatSettings.displayMode}
                  onChange={(e) =>
                    setChatSettings({
                      ...chatSettings,
                      displayMode: e.target.value as "markdown" | "monospace",
                    })
                  }
                  sx={{ fontSize: "0.8125rem" }}
                >
                  <MenuItem value="markdown">Markdown</MenuItem>
                  <MenuItem value="monospace">Monospace</MenuItem>
                </Select>
              </FormControl>
            </Box>

            <Divider sx={{ my: 2 }} />

            <Box sx={{ mb: 3 }}>
              <Typography
                variant="caption"
                sx={{
                  color: halfFadeColor,
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: 0.05,
                  display: "block",
                  mb: 0.5,
                }}
              >
                Thinking Display Mode
              </Typography>
              <FormControl fullWidth size="small">
                <Select
                  value={chatSettings.thinkingDisplayMode}
                  onChange={(e) =>
                    setChatSettings({
                      ...chatSettings,
                      thinkingDisplayMode: e.target.value as
                        | "markdown"
                        | "monospace",
                    })
                  }
                  sx={{ fontSize: "0.8125rem" }}
                >
                  <MenuItem value="markdown">Markdown</MenuItem>
                  <MenuItem value="monospace">Monospace</MenuItem>
                </Select>
              </FormControl>
            </Box>

            <Divider sx={{ my: 2 }} />

            <Box sx={{ mb: 3 }}>
              <Typography
                variant="caption"
                sx={{
                  color: halfFadeColor,
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: 0.05,
                  display: "block",
                  mb: 0.5,
                }}
              >
                Assistant Profile
              </Typography>
              <FormControl fullWidth size="small">
                <Select
                  value={chatSettings.profileId || "default"}
                  onChange={(e) =>
                    setChatSettings({
                      ...chatSettings,
                      profileId: e.target.value,
                    })
                  }
                  sx={{ fontSize: "0.8125rem" }}
                >
                  {(availableProfiles.length > 0
                    ? availableProfiles
                    : [
                        {
                          id: "default",
                          name: "General Assistant",
                          description:
                            "Balanced everyday assistant for questions, writing, and structured answers.",
                          systemPrompt: "",
                        },
                      ]
                  ).map((profile) => (
                    <MenuItem key={profile.id} value={profile.id}>
                      {profile.name}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              {selectedProfile?.description && (
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ mt: 0.5 }}
                >
                  {selectedProfile.description}
                </Typography>
              )}
            </Box>

            <Divider sx={{ my: 2 }} />

            {/* Sandbox execution health indicator */}
            <Box sx={{ mb: 2 }}>
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 1,
                  mb: 0.5,
                }}
              >
                <Typography
                  variant="caption"
                  sx={{
                    color: halfFadeColor,
                    fontWeight: 600,
                    textTransform: "uppercase",
                    letterSpacing: 0.05,
                  }}
                >
                  Python Execution Sandbox
                </Typography>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                  <Chip
                    size="small"
                    variant="outlined"
                    color={
                      sandboxStatus?.healthy
                        ? "success"
                        : sandboxStatus?.configured
                          ? "warning"
                          : "default"
                    }
                    label={
                      sandboxChecking && !sandboxStatus
                        ? "Checking..."
                        : sandboxStatus?.healthy
                          ? `Ready (${sandboxStatus.active ?? 0}/${sandboxStatus.maxConcurrent ?? 2} active)`
                          : sandboxStatus?.status === "worker_image_missing"
                            ? "Worker image missing"
                            : sandboxStatus?.configured
                              ? "Unreachable"
                              : "Not configured"
                    }
                    sx={{ height: 22, fontSize: "0.7rem" }}
                  />
                  <Tooltip title="Refresh sandbox status">
                    <span>
                      <IconButton
                        size="small"
                        disabled={sandboxChecking}
                        onClick={() => void refreshSandboxStatus()}
                        sx={{ p: 0.35 }}
                      >
                        <RefreshIcon sx={{ fontSize: 16 }} />
                      </IconButton>
                    </span>
                  </Tooltip>
                </Box>
              </Box>
              <Typography variant="body2" color="text.secondary">
                {sandboxStatus?.healthy
                  ? "Ephemeral network-isolated Python containers are active for workspace_run."
                  : sandboxStatus?.configured
                    ? sandboxStatus.error ||
                      "Sandbox sidecar is configured but not responding. Start it via Docker Compose."
                    : "Private conversation scratch files are active; set SANDBOX_URL to enable isolated Python execution."}
              </Typography>
            </Box>

            <Divider sx={{ my: 2 }} />

            <Box sx={{ mb: 2 }}>
              <Typography
                variant="caption"
                sx={{
                  color: halfFadeColor,
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: 0.05,
                  display: "block",
                  mb: 0.5,
                }}
              >
                Custom Instructions (Optional)
              </Typography>
              <TextField
                fullWidth
                multiline
                rows={4}
                value={chatSettings.customInstructions}
                onChange={(e) =>
                  setChatSettings({
                    ...chatSettings,
                    customInstructions: e.target.value,
                  })
                }
                placeholder="Optional preferences appended to the selected profile for new conversations..."
                sx={{
                  mt: 0.5,
                  fontSize: "0.8125rem",
                  "& .MuiInputBase-input": { fontSize: "0.8125rem" },
                }}
              />
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ mt: 0.5, ml: 0 }}
              >
                Pinned when a conversation starts so upstream KV prefix caching
                stays warm across turns.
              </Typography>
            </Box>
          </Box>
        )}

        {/* Advanced Tab */}
        {activeTab === 3 && (
          <Box sx={{ py: 2 }}>
            <Box sx={{ mb: 3 }}>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Upstream timeout: {Math.round(3600000 / 60000)} minutes
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Active requests: {0}
              </Typography>
              <Alert severity="warning" sx={{ mb: 2 }}>
                This will immediately terminate all currently streaming requests to the upstream LLM server.
              </Alert>
              <Button
                fullWidth
                variant="contained"
                color="error"
                onClick={() => setShowAbortConfirm(true)}
                disabled={aborting}
              >
                Abort All Requests
              </Button>
            </Box>
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 2, pb: 2 }}>
        <Button onClick={onClose} variant="outlined">
          Done
        </Button>
      </DialogActions>

      {/* Abort confirmation dialog */}
      <Dialog
        open={showAbortConfirm}
        onClose={handleCloseAbortConfirm}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ color: "error.main" }}>
          Abort All Requests?
        </DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            This will terminate all currently streaming requests to the upstream LLM server.
            This action cannot be undone.
          </DialogContentText>
          {abortResult && (
            <Alert severity={abortResult.success ? "success" : "error"} sx={{ mt: 1 }}>
              {abortResult.success
                ? `Successfully aborted ${abortResult.count} request(s).`
                : "Failed to abort requests. Please try again."}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button onClick={handleCloseAbortConfirm} variant="outlined">
            Cancel
          </Button>
          <Button
            onClick={() => {
              handleAbortAll();
            }}
            variant="contained"
            color="error"
            disabled={aborting}
          >
            {aborting ? "Aborting..." : "Confirm Abort"}
          </Button>
        </DialogActions>
      </Dialog>
      <MemoryManagerDialog
        open={memoryDialogOpen}
        onClose={() => setMemoryDialogOpen(false)}
        onJumpToConversation={(convId) => {
          switchConversation(convId);
          onClose();
        }}
      />
    </Dialog>
  );
};

export default SettingsDialog;
