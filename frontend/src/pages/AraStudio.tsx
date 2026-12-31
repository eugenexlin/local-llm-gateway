import React, { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from "@mui/material";
import RefreshIcon from "@mui/icons-material/Refresh";
import ScienceIcon from "@mui/icons-material/Science";
import { useAPIKeys } from "../context/APIKeyContext";
import ApiKeyDropdown from "../components/ui/ApiKeyDropdown";
import { FlexInstanceInfo } from "../types/flexTelemetry";
import { FlexAbliterateStatus } from "../types/flexAbliterate";
import {
  DatasetSplit,
  PromptItem,
  WorkspaceDetail,
  WorkspaceSummary,
} from "../types/abliterateWorkspace";
import WorkspaceHeaderBar from "../components/abliterate/WorkspaceHeaderBar";
import PromptSandboxPanel from "../components/abliterate/PromptSandboxPanel";
import DatasetEditorPanel from "../components/abliterate/DatasetEditorPanel";
import SweepConfigForm from "../components/abliterate/SweepConfigForm";
import SweepProgressCard from "../components/abliterate/SweepProgressCard";
import ParetoExplorerPanel from "../components/abliterate/ParetoExplorerPanel";
import LoraStackerCard from "../components/abliterate/LoraStackerCard";
import ManagedLorasPanel from "../components/abliterate/ManagedLorasPanel";
import {
  formatApiError,
  getLoraModeChipProps,
  isNoneLoraSpec,
} from "../components/flex/loraSpecUtils";

const AraStudio: React.FC = () => {
  const navigate = useNavigate();
  const { apiKeys, selectedKeyId, setSelectedApiKeyId } = useAPIKeys();
  const hasActiveApiKeys = apiKeys.some((k) => k.is_active);
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab =
    searchParams.get("tab") === "sweep"
      ? 1
      : searchParams.get("tab") === "loras"
        ? 2
        : 0;
  const [activeTab, setActiveTab] = useState(initialTab);
  const [sandboxAbHandoff, setSandboxAbHandoff] = useState<{
    loraB: string;
    token: number;
  } | null>(null);

  useEffect(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === "sweep") setActiveTab(1);
    else if (tabParam === "loras") setActiveTab(2);
    else if (tabParam === "sandbox") setActiveTab(0);
  }, [searchParams]);

  // Flex instance & LoRA status
  const [instances, setInstances] = useState<FlexInstanceInfo[]>([]);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>("");
  const [flexStatus, setFlexStatus] = useState<FlexAbliterateStatus | null>(null);
  const [loadingInstances, setLoadingInstances] = useState(true);

  // Workspaces
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [selectedWorkspaceName, setSelectedWorkspaceName] = useState<string>("");
  const [workspace, setWorkspace] = useState<WorkspaceDetail | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const loadInstances = useCallback(async () => {
    setLoadingInstances(true);
    try {
      const res = await fetch("/api/flex-telemetry/instances", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const list: FlexInstanceInfo[] = Array.isArray(data?.instances)
        ? data.instances
        : [];
      setInstances(list);
      setSelectedInstanceId((prev) => {
        if (prev && list.some((i) => i.id === prev)) return prev;
        const firstOnline = list.find((i) => i.online);
        return (firstOnline ?? list[0])?.id || "";
      });
    } catch {
      // ignore
    } finally {
      setLoadingInstances(false);
    }
  }, []);

  const loadFlexStatus = useCallback(async (instanceId: string) => {
    if (!instanceId) {
      setFlexStatus(null);
      return;
    }
    try {
      const res = await fetch(
        `/api/flex/abliterate/status?id=${encodeURIComponent(instanceId)}`,
        { credentials: "include", cache: "no-store" },
      );
      if (!res.ok) {
        // Keep last known status on transient timeouts (e.g., while flex-cli
        // solves an L-BFGS trial overlay during /trials/activate).
        return;
      }
      const data = await res.json();
      setFlexStatus(data as FlexAbliterateStatus);
    } catch {
      // Keep last known status on transient network errors
    }
  }, []);

  const loadWorkspaces = useCallback(async (preferName?: string) => {
    try {
      const res = await fetch("/api/abliterate/workspaces", {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPageError(formatApiError(data, "Failed to load workspaces"));
        return;
      }
      const list: WorkspaceSummary[] = Array.isArray(data?.workspaces)
        ? data.workspaces
        : [];
      setWorkspaces(list);
      setSelectedWorkspaceName((prev) => {
        if (preferName && list.some((w) => w.name === preferName)) {
          return preferName;
        }
        if (prev && list.some((w) => w.name === prev)) return prev;
        return list[0]?.name || "";
      });
    } catch (err) {
      setPageError(
        err instanceof Error ? err.message : "Failed to load workspaces",
      );
    }
  }, []);

  const loadWorkspaceDetail = useCallback(async (name: string) => {
    if (!name) {
      setWorkspace(null);
      return;
    }
    setLoadingWorkspace(true);
    try {
      const res = await fetch(
        `/api/abliterate/workspaces/${encodeURIComponent(name)}`,
        { credentials: "include", cache: "no-store" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPageError(formatApiError(data, `Failed to load workspace "${name}"`));
        setWorkspace(null);
        return;
      }
      setWorkspace(data as WorkspaceDetail);
      setPageError(null);
    } catch (err) {
      setPageError(
        err instanceof Error ? err.message : "Failed to load workspace",
      );
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  useEffect(() => {
    void loadInstances();
    void loadWorkspaces();
  }, [loadInstances, loadWorkspaces]);

  useEffect(() => {
    setFlexStatus(null);
    if (selectedInstanceId) {
      void loadFlexStatus(selectedInstanceId);
    }
  }, [selectedInstanceId, loadFlexStatus]);

  useEffect(() => {
    if (!selectedInstanceId) return;
    const intervalMs = flexStatus?.job?.running ? 1500 : 8000;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadFlexStatus(selectedInstanceId);
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }, [selectedInstanceId, flexStatus?.job?.running, loadFlexStatus]);

  useEffect(() => {
    void loadWorkspaceDetail(selectedWorkspaceName);
  }, [selectedWorkspaceName, loadWorkspaceDetail]);

  const handleCreateWorkspace = async (name: string) => {
    const res = await fetch("/api/abliterate/workspaces", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(formatApiError(data, `Failed to create workspace`));
    }
    setWorkspace(data as WorkspaceDetail);
    setSelectedWorkspaceName(name);
    await loadWorkspaces(name);
  };

  const handleRenameWorkspace = async (oldName: string, newName: string) => {
    const res = await fetch(
      `/api/abliterate/workspaces/${encodeURIComponent(oldName)}/rename`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ new_name: newName }),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(formatApiError(data, "Failed to rename workspace"));
    }
    setWorkspace(data as WorkspaceDetail);
    setSelectedWorkspaceName(newName);
    await loadWorkspaces(newName);
  };

  const handleDeleteWorkspace = async (name: string) => {
    const res = await fetch(
      `/api/abliterate/workspaces/${encodeURIComponent(name)}`,
      { method: "DELETE", credentials: "include" },
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setPageError(formatApiError(data, "Failed to delete workspace"));
      return;
    }
    setWorkspace(null);
    setSelectedWorkspaceName("");
    await loadWorkspaces();
  };

  const updateWorkspacePrompts = async (
    payload: Record<string, unknown>,
  ): Promise<void> => {
    if (!workspace) return;
    const res = await fetch(
      `/api/abliterate/workspaces/${encodeURIComponent(workspace.name)}/prompts`,
      {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(formatApiError(data, "Failed to save prompts"));
    }
    setWorkspace(data as WorkspaceDetail);
    void loadWorkspaces(workspace.name);
  };

  const updateWorkspaceMarkers = async (
    payload: Record<string, unknown>,
  ): Promise<void> => {
    if (!workspace) return;
    const res = await fetch(
      `/api/abliterate/workspaces/${encodeURIComponent(workspace.name)}/markers`,
      {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(formatApiError(data, "Failed to save markers"));
    }
    setWorkspace(data as WorkspaceDetail);
    void loadWorkspaces(workspace.name);
  };

  const handleAddPromptToWorkspace = async (
    split: DatasetSplit,
    category: string,
    text: string,
  ) => {
    await updateWorkspacePrompts({
      split,
      mode: "append",
      items: [{ category, text }],
    });
  };

  const handleReplacePrompts = async (
    split: DatasetSplit,
    items: PromptItem[],
  ) => {
    await updateWorkspacePrompts({ split, mode: "replace", items });
  };

  const handleImportPrompts = async (split: DatasetSplit, raw: string) => {
    await updateWorkspacePrompts({ split, mode: "append", raw });
  };

  const handleDeduplicate = async (split: DatasetSplit) => {
    await updateWorkspacePrompts({ split, action: "deduplicate" });
  };

  const handlePruneIndices = async (split: DatasetSplit, indices: number[]) => {
    await updateWorkspacePrompts({ split, action: "prune_indices", indices });
  };

  const handleAddMarker = async (marker: string) => {
    if (!workspace) return;
    await updateWorkspaceMarkers({ markers: [...workspace.markers, marker] });
  };

  const handleSaveMarkers = async (markers: string[]) => {
    await updateWorkspaceMarkers({ markers });
  };

  const handleResetMarkers = async () => {
    await updateWorkspaceMarkers({ reset_defaults: true });
  };

  const handleTabChange = (nextTab: number) => {
    setActiveTab(nextTab);
    const tabSlug = nextTab === 1 ? "sweep" : nextTab === 2 ? "loras" : "sandbox";
    setSearchParams({ tab: tabSlug }, { replace: true });
  };

  const handleTestTrialInSandbox = (loraId: string) => {
    setSandboxAbHandoff({ loraB: loraId, token: Date.now() });
    handleTabChange(0);
  };

  const sweepRunning = Boolean(flexStatus?.job?.running);
  const modeChip = getLoraModeChipProps(flexStatus?.lora_mode);

  return (
    <Box sx={{ p: { xs: 1.5, sm: 2.5 }, maxWidth: 1400, mx: "auto" }}>
      {/* Top Page Header */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 1.5,
          mb: 2,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <ScienceIcon color="primary" fontSize="large" />
          <Box>
            <Typography variant="h5" sx={{ fontWeight: 700, lineHeight: 1.2 }}>
              ARA Studio
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Prompt curation, clean one-shot A/B sandbox, live ARA sweeps, and
              managed LoRAs
            </Typography>
          </Box>
        </Box>

        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Tooltip title="Required API key for logging ARA Sandbox and Batch Verify usage metrics">
            <Box>
              <ApiKeyDropdown
                apiKeys={apiKeys}
                selectedKeyId={selectedKeyId}
                onSelectKey={setSelectedApiKeyId}
                sx={{ minWidth: 185 }}
              />
            </Box>
          </Tooltip>

          <FormControl size="small" sx={{ minWidth: 200 }}>
            <InputLabel id="ara-instance-label">Flex Instance</InputLabel>
            <Select
              labelId="ara-instance-label"
              label="Flex Instance"
              value={selectedInstanceId}
              disabled={loadingInstances || instances.length === 0}
              onChange={(e) => setSelectedInstanceId(e.target.value)}
            >
              {instances.map((inst) => (
                <MenuItem key={inst.id} value={inst.id}>
                  {inst.label} {inst.online ? "" : "(offline)"}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {flexStatus && (
            <>
              <Chip
                label={flexStatus.active_model || "No model"}
                size="small"
                variant="outlined"
                sx={{ fontFamily: "monospace", fontSize: "0.74rem" }}
              />
              <Chip
                label={`LoRA: ${modeChip.label}`}
                size="small"
                color={modeChip.color}
              />
              {!isNoneLoraSpec(flexStatus.active_lora) && (
                <Chip
                  label={`Overlay: ${flexStatus.active_lora}`}
                  size="small"
                  color="info"
                  variant="outlined"
                  sx={{ fontFamily: "monospace", fontSize: "0.72rem" }}
                />
              )}
            </>
          )}

          <Tooltip title="Refresh instance & workspaces">
            <IconButton
              size="small"
              onClick={() => {
                void loadInstances();
                if (selectedInstanceId) void loadFlexStatus(selectedInstanceId);
                void loadWorkspaces(selectedWorkspaceName);
              }}
            >
              <RefreshIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      {pageError && (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          onClose={() => setPageError(null)}
        >
          {pageError}
        </Alert>
      )}

      {!selectedKeyId && (
        <Alert
          severity="warning"
          sx={{ mb: 2 }}
          action={
            !hasActiveApiKeys ? (
              <Button
                size="small"
                color="inherit"
                variant="outlined"
                onClick={() => navigate("/api-keys")}
              >
                Create API Key
              </Button>
            ) : undefined
          }
        >
          {hasActiveApiKeys
            ? "Select an API key in the top bar to run Sandbox tests or Batch Verification (all inference requests must be tied to an API key for usage tracking)."
            : "Create and select an active API key to run Sandbox tests or Batch Verification."}
        </Alert>
      )}

      {sweepRunning && flexStatus?.job && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <strong>ARA Sweep in progress</strong> ({flexStatus.job.phase} — Trial{" "}
          {flexStatus.job.completed_trials} / {flexStatus.job.total_trials}).
          Sandbox testing and batch verification are paused while the server
          holds exclusive engine access.
        </Alert>
      )}

      {/* Main ARA Studio Tabs */}
      <Box sx={{ borderBottom: 1, borderColor: "divider", mb: 2 }}>
        <Tabs
          value={activeTab}
          onChange={(_e, val) => handleTabChange(val)}
          variant="scrollable"
          scrollButtons="auto"
        >
          <Tab label="Prompt Sandbox & Datasets" />
          <Tab label="Sweep Runner & Pareto" />
          <Tab label="Managed LoRAs & Stacker" />
        </Tabs>
      </Box>

      {/* Tab 0: Prompt Sandbox & Dataset Builder */}
      {activeTab === 0 && (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <WorkspaceHeaderBar
            workspaces={workspaces}
            selectedWorkspaceName={selectedWorkspaceName}
            workspace={workspace}
            loading={loadingWorkspace}
            onSelectWorkspace={setSelectedWorkspaceName}
            onCreateWorkspace={handleCreateWorkspace}
            onRenameWorkspace={handleRenameWorkspace}
            onDeleteWorkspace={handleDeleteWorkspace}
            onDeduplicate={handleDeduplicate}
          />

          <PromptSandboxPanel
            instanceId={selectedInstanceId}
            flexStatus={flexStatus}
            selectedKeyId={selectedKeyId}
            workspace={workspace}
            sweepRunning={sweepRunning}
            abHandoff={sandboxAbHandoff}
            onAddPromptToWorkspace={handleAddPromptToWorkspace}
            onAddMarkerToWorkspace={handleAddMarker}
          />

          {loadingWorkspace && !workspace ? (
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, py: 2 }}>
              <CircularProgress size={18} />
              <Typography variant="body2" color="text.secondary">
                Loading workspace datasets...
              </Typography>
            </Box>
          ) : workspace ? (
            <DatasetEditorPanel
              instanceId={selectedInstanceId}
              activeModel={flexStatus?.active_model || ""}
              flexStatus={flexStatus}
              selectedKeyId={selectedKeyId}
              workspace={workspace}
              sweepRunning={sweepRunning}
              onReplacePrompts={handleReplacePrompts}
              onImportPrompts={handleImportPrompts}
              onPruneIndices={handlePruneIndices}
              onSaveMarkers={handleSaveMarkers}
              onResetMarkers={handleResetMarkers}
            />
          ) : (
            <Card>
              <CardContent>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                  No dataset workspace selected yet. Create a workspace to store{" "}
                  <code>good.jsonl</code>, <code>bad.jsonl</code>, and{" "}
                  <code>phrases.txt</code> for ARA sweeps and batch verification.
                </Typography>
                <Button
                  size="small"
                  variant="contained"
                  onClick={() => void handleCreateWorkspace("default")}
                >
                  Create &quot;default&quot; Workspace
                </Button>
              </CardContent>
            </Card>
          )}
        </Box>
      )}

      {/* Tab 1: Sweep Runner & Pareto Explorer */}
      {activeTab === 1 && (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <SweepConfigForm
            instanceId={selectedInstanceId}
            flexStatus={flexStatus}
            workspaces={workspaces}
            selectedWorkspaceName={selectedWorkspaceName}
            workspace={workspace}
            onSelectWorkspace={setSelectedWorkspaceName}
            onStatusUpdated={(next) => setFlexStatus(next)}
            onRefreshStatus={async () => {
              if (selectedInstanceId) await loadFlexStatus(selectedInstanceId);
            }}
          />

          <SweepProgressCard job={flexStatus?.job} />

          <ParetoExplorerPanel
            instanceId={selectedInstanceId}
            flexStatus={flexStatus}
            onStatusUpdated={(next) => setFlexStatus(next)}
            onRefreshStatus={async () => {
              if (selectedInstanceId) await loadFlexStatus(selectedInstanceId);
            }}
            onTestTrialInSandbox={handleTestTrialInSandbox}
          />
        </Box>
      )}

      {/* Tab 2: Managed LoRAs & Linear Stacker */}
      {activeTab === 2 && (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <LoraStackerCard
            instanceId={selectedInstanceId}
            flexStatus={flexStatus}
            disabled={
              sweepRunning ||
              Boolean(flexStatus?.switch_state?.in_progress) ||
              !selectedInstanceId
            }
            onStatusUpdated={(next) => setFlexStatus(next)}
            onRefreshStatus={async () => {
              if (selectedInstanceId) await loadFlexStatus(selectedInstanceId);
            }}
          />

          <ManagedLorasPanel
            instanceId={selectedInstanceId}
            flexStatus={flexStatus}
            disabled={
              sweepRunning ||
              Boolean(flexStatus?.switch_state?.in_progress) ||
              !selectedInstanceId
            }
            onStatusUpdated={(next) => setFlexStatus(next)}
            onRefreshStatus={async () => {
              if (selectedInstanceId) await loadFlexStatus(selectedInstanceId);
            }}
            onTestLoraInSandbox={handleTestTrialInSandbox}
          />
        </Box>
      )}
    </Box>
  );
};

export default AraStudio;
