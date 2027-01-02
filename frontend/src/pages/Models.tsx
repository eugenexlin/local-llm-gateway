import React, { useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Collapse,
  Divider,
  IconButton,
  InputAdornment,
  TextField,
  Tooltip,
  Typography,
  keyframes,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CloudOffIcon from "@mui/icons-material/CloudOff";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DnsIcon from "@mui/icons-material/Dns";
import InfoIcon from "@mui/icons-material/Info";
import RefreshIcon from "@mui/icons-material/Refresh";
import SearchIcon from "@mui/icons-material/Search";
import VisibilityIcon from "@mui/icons-material/Visibility";
import VisibilityOffIcon from "@mui/icons-material/VisibilityOff";
import { useServerContext } from "../context/ServerContext";

const spin = keyframes({
  "0%": { transform: "rotate(0deg)" },
  "100%": { transform: "rotate(360deg)" },
});

type ModelType = "chat" | "image" | "video" | "unknown";

interface ModelRow {
  serverName: string;
  name: string;
  displayName?: string;
  url: string;
  type: ModelType;
  contextLength?: number | null;
  provider?: string;
  ownedBy?: string;
  created?: number;
  loras?: string[];
  id?: string;
  healthy: boolean;
  error?: string;
}

interface ServerRow {
  name: string;
  baseUrl: string | null;
  models: ModelRow[];
  lastChecked?: string;
  serverHealthy: boolean;
  offline: boolean;
}

const HEALTH_GREEN = "#4caf50";
const HEALTH_RED = "#f44336";

function normalizeType(raw: string | undefined): ModelType {
  if (!raw) return "unknown";
  const lower = raw.toLowerCase();
  if (lower === "image") return "image";
  if (lower === "video") return "video";
  if (lower === "chat") return "chat";
  return "unknown";
}

function formatDate(ts?: number): string | null {
  if (!ts) return null;
  try {
    return new Date(ts * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return null;
  }
}

function formatRelative(iso?: string): string | null {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function extractBaseHost(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

type StringMap = Record<string, boolean>;

const Models: React.FC = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const { serverConfig, healthMap, refresh } = useServerContext();

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | ModelType>("all");
  const [showUrl, setShowUrl] = useState<StringMap>({});
  const [copied, setCopied] = useState<StringMap>({});
  const [refreshing, setRefreshing] = useState(false);
  const [lastChecked, setLastChecked] = useState<string | undefined>(undefined);

  const rows: ServerRow[] = useMemo(() => {
    return serverConfig.map((server) => {
      const health = healthMap[server.name];
      const models: ModelRow[] = (server.models || []).map((m) => {
        const mh = health?.models.find((x) => x.name === m.name);
        return {
          serverName: server.name,
          name: m.name,
          displayName: m.displayName,
          url: m.url,
          type: normalizeType(m.type ?? mh?.type),
          contextLength: m.contextLength ?? mh?.contextLength,
          provider: m.provider ?? mh?.provider,
          ownedBy: m.ownedBy ?? mh?.ownedBy,
          created: m.created ?? mh?.created,
          loras: m.loras ?? mh?.loras,
          id: mh?.name ? mh.name : undefined,
          healthy: mh?.healthy ?? true,
          error: mh?.error,
        };
      });

      return {
        name: server.name,
        baseUrl: server.baseUrl,
        models,
        lastChecked: health?.lastChecked,
        serverHealthy: health?.healthy ?? true,
        offline: health?.offline ?? false,
      };
    });
  }, [serverConfig, healthMap]);

  const latestCheck = useMemo(() => {
    const stamps = rows
      .map((r) => r.lastChecked)
      .filter(Boolean)
      .sort();
    return stamps[stamps.length - 1];
  }, [rows]);

  void lastChecked;
  void setLastChecked;

  const allModels = rows.flatMap((s) => s.models);

  const filteredServers: ServerRow[] = rows
    .map((server) => ({
      ...server,
      models: server.models.filter((m) => {
        const matchesType = typeFilter === "all" || m.type === typeFilter;
        if (!matchesType) return false;
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          m.name.toLowerCase().includes(q) ||
          (m.displayName || "").toLowerCase().includes(q) ||
          (m.provider || "").toLowerCase().includes(q) ||
          (m.ownedBy || "").toLowerCase().includes(q) ||
          server.name.toLowerCase().includes(q)
        );
      }),
    }))
    .filter((s) => s.models.length > 0);

  const counts = useMemo(
    () => ({
      total: allModels.length,
      online: allModels.filter((m) => m.healthy).length,
      offline: allModels.filter((m) => !m.healthy).length,
      chat: allModels.filter((m) => m.type === "chat").length,
      image: allModels.filter((m) => m.type === "image").length,
      video: allModels.filter((m) => m.type === "video").length,
      unknown: allModels.filter((m) => m.type === "unknown").length,
      servers: rows.length,
    }),
    [allModels, rows],
  );

  const toggleUrl = (key: string) =>
    setShowUrl((prev: StringMap) => ({ ...prev, [key]: !prev[key] }));

  const copyModelName = async (value: string, key: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        window.prompt("Copy model name", value);
      }
      setCopied((prev: StringMap) => ({ ...prev, [key]: true }));
      setTimeout(() => setCopied((prev: StringMap) => ({ ...prev, [key]: false })), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <>
      {/* Header */}
      <Box
        sx={{
          display: "flex",
          flexDirection: isMobile ? "column" : "row",
          justifyContent: "space-between",
          alignItems: isMobile ? "stretch" : "flex-start",
          gap: 2,
          pb: 2,
        }}
      >
        <Box sx={{ textAlign: isMobile ? "center" : "start" }}>
          <Typography variant="h5">Models</Typography>
          <Typography variant="caption" color="text.secondary">
            Registered upstream models and their live health across the gateway.
          </Typography>
        </Box>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1,
            flexWrap: "wrap",
            justifyContent: isMobile ? "center" : "flex-end",
          }}
        >
          {latestCheck && (
            <Tooltip title={`Last health check ${formatRelative(latestCheck)}`}>
              <Typography variant="caption" color="text.secondary">
                Updated {formatRelative(latestCheck)}
              </Typography>
            </Tooltip>
          )}
          <Button
            size="small"
            variant="outlined"
            startIcon={
              <RefreshIcon
                fontSize="small"
                sx={{
                  animation: refreshing ? `${spin} 1s linear infinite` : "none",
                }}
              />
            }
            onClick={async () => {
              setRefreshing(true);
              await refresh();
              setLastChecked(new Date().toISOString());
              setRefreshing(false);
            }}
            disabled={refreshing}
          >
            Refresh
          </Button>
        </Box>
      </Box>

      {/* Summary / filter toolbar */}
      <Card
        sx={{
          mb: 2,
          bgcolor: "background.paper",
          boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
        }}
      >
        <CardContent>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 2,
              flexWrap: "wrap",
            }}
          >
            <TextField
              size="small"
              placeholder="Filter by name, provider, or server"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              fullWidth
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon sx={{ fontSize: 16, color: "text.disabled" }} />
                  </InputAdornment>
                ),
              }}
              sx={{ maxWidth: 400 }}
            />

            <Box
              sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}
            >
              <Chip label={`Servers ${counts.servers}`} variant="outlined" size="small" />
              <Chip
                label={`Chat ${counts.chat}`}
                variant={typeFilter === "chat" ? "filled" : "outlined"}
                color={typeFilter === "chat" ? "primary" : "default"}
                onClick={() => setTypeFilter(typeFilter === "chat" ? "all" : "chat")}
                sx={{ cursor: "pointer" }}
              />
              <Chip
                label={`Image ${counts.image}`}
                variant={typeFilter === "image" ? "filled" : "outlined"}
                color={typeFilter === "image" ? "secondary" : "default"}
                onClick={() => setTypeFilter(typeFilter === "image" ? "all" : "image")}
                sx={{ cursor: "pointer" }}
              />
              <Chip
                label={`Video ${counts.video}`}
                variant={typeFilter === "video" ? "filled" : "outlined"}
                color={typeFilter === "video" ? "info" : "default"}
                onClick={() => setTypeFilter(typeFilter === "video" ? "all" : "video")}
                sx={{ cursor: "pointer" }}
              />
              {counts.unknown > 0 && (
                <Chip
                  label={`Unknown ${counts.unknown}`}
                  variant={typeFilter === "unknown" ? "filled" : "outlined"}
                  size="small"
                  onClick={() => setTypeFilter(typeFilter === "unknown" ? "all" : "unknown")}
                  sx={{ cursor: "pointer" }}
                />
              )}
            </Box>
          </Box>

          <Box sx={{ mt: 1, display: "flex", gap: 1.5, flexWrap: "wrap" }}>
            <Chip
              size="small"
              icon={<CheckCircleIcon fontSize="small" />}
              color="success"
              variant="outlined"
              label={`${counts.online} online`}
              sx={{ height: 22 }}
            />
            {counts.offline > 0 && (
              <Chip
                size="small"
                icon={<CloudOffIcon fontSize="small" />}
                color="error"
                variant="outlined"
                label={`${counts.offline} offline`}
                sx={{ height: 22 }}
              />
            )}
          </Box>
        </CardContent>
      </Card>

      {/* Empty state */}
      {!serverConfig.length && (
        <Alert severity="info">No upstream servers are configured.</Alert>
      )}

      {Boolean(serverConfig.length) && filteredServers.length === 0 && (
        <Alert severity="warning">No models match the current filters.</Alert>
      )}

      {/* Server cards */}
      {filteredServers.map((server) => (
        <Card
          key={server.name}
          sx={{
            mb: 2,
            bgcolor: "background.paper",
            boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
          }}
        >
          <CardContent>
            <Box
              sx={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 1,
                flexWrap: "wrap",
                mb: 1.5,
              }}
            >
              <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                <Box
                  sx={{
                    width: 10,
                    height: 10,
                    borderRadius: "50%",
                    bgcolor:
                      server.serverHealthy && !server.offline ? HEALTH_GREEN : HEALTH_RED,
                  }}
                />
                <Typography variant="h6" sx={{ fontWeight: 700 }}>
                  {server.name}
                </Typography>
                {server.baseUrl ? (
                  <Chip
                    label={extractBaseHost(server.baseUrl)}
                    size="small"
                    variant="outlined"
                    sx={{ fontFamily: "monospace", fontSize: "0.7rem", height: 22 }}
                  />
                ) : (
                  <Chip
                    label="Local"
                    size="small"
                    color="default"
                    variant="outlined"
                    icon={<DnsIcon fontSize="small" />}
                    sx={{ height: 22 }}
                  />
                )}
              </Box>

              <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
                {server.offline && (
                  <Chip
                    label="Offline"
                    size="small"
                    color="error"
                    icon={<CloudOffIcon fontSize="small" />}
                    sx={{ height: 22 }}
                  />
                )}
                <Chip
                  label={`${server.models.length} model${
                    server.models.length === 1 ? "" : "s"
                  }`}
                  size="small"
                  variant="outlined"
                  sx={{ height: 22 }}
                />
              </Box>
            </Box>

            <Divider sx={{ mb: 1.5 }} />

            {server.models.length === 0 && (
              <Typography variant="body2" color="text.secondary">
                No models match the filters for this server.
              </Typography>
            )}

            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {server.models.map((model) => {
                const key = `${server.name}:${model.name}`;
                const createdDate = formatDate(model.created);
                return (
                  <Box
                    key={key}
                    sx={{
                      p: 1.5,
                      borderRadius: 1,
                      border: "1px solid",
                      borderColor: "divider",
                      bgcolor: "background.paper",
                      "&:hover": {
                        bgcolor: "action.hover",
                        transition: "background-color 0.1s ease",
                      },
                    }}
                  >
                    {/* Top row: dot, name, chips, actions */}
                    <Box
                      sx={{
                        display: "flex",
                        alignItems: "center",
                        gap: 1,
                        flexWrap: "wrap",
                      }}
                    >
                      <Tooltip
                        title={
                          model.healthy
                            ? "Endpoint reachable"
                            : model.error || "Endpoint unreachable"
                        }
                      >
                        <Box
                          sx={{
                            width: 8,
                            height: 8,
                            borderRadius: "50%",
                            bgcolor: model.healthy ? HEALTH_GREEN : HEALTH_RED,
                            flexShrink: 0,
                          }}
                        />
                      </Tooltip>

                      <Box>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {model.displayName || model.name}
                        </Typography>
                        {model.displayName && model.displayName !== model.name && (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ fontFamily: "monospace", display: "block" }}
                          >
                            {model.name}
                          </Typography>
                        )}
                      </Box>

                      {/* Image / Video / Chat pill */}
                      <Chip
                        label={
                          model.type === "image"
                            ? "Image"
                            : model.type === "video"
                              ? "Video"
                              : model.type === "chat"
                                ? "Chat"
                                : "Unknown"
                        }
                        size="small"
                        color={
                          model.type === "image"
                            ? "secondary"
                            : model.type === "video"
                              ? "info"
                              : model.type === "chat"
                                ? "primary"
                                : "default"
                        }
                        sx={{ height: 20, fontSize: "0.65rem" }}
                      />

                      {/* Context length */}
                      {model.contextLength != null && (
                        <Tooltip title="Context window">
                          <Chip
                            label={`${Math.round(model.contextLength / 1000)}K ctx`}
                            size="small"
                            variant="outlined"
                            sx={{ height: 20, fontFamily: "monospace", fontSize: "0.65rem" }}
                          />
                        </Tooltip>
                      )}

                      {/* Provider */}
                      {model.provider && (
                        <Tooltip title={`Provider: ${model.provider}`}>
                          <Chip
                            label={model.provider}
                            size="small"
                            variant="outlined"
                            sx={{ height: 20, fontSize: "0.65rem" }}
                          />
                        </Tooltip>
                      )}

                      {/* Owned by */}
                      {model.ownedBy && (
                        <Chip
                          label={model.ownedBy}
                          size="small"
                          variant="outlined"
                          sx={{ height: 20, fontSize: "0.65rem" }}
                        />
                      )}

                      {/* Created date */}
                      {createdDate && (
                        <Tooltip title={`Upstream model created ${createdDate}`}>
                          <Chip
                            icon={<InfoIcon fontSize="small" />}
                            label={createdDate}
                            size="small"
                            variant="outlined"
                            sx={{ height: 20, fontSize: "0.65rem" }}
                          />
                        </Tooltip>
                      )}

                      {/* LoRA count */}
                      {model.loras && model.loras.length > 0 && (
                        <Tooltip title={`LoRAs: ${model.loras.join(", ")}`}>
                          <Chip
                            label={`${model.loras.length} LoRA${model.loras.length === 1 ? "" : "s"}`}
                            size="small"
                            color="secondary"
                            variant="outlined"
                            sx={{ height: 20, fontSize: "0.65rem" }}
                          />
                        </Tooltip>
                      )}

                      {/* Right-side action buttons */}
                      <Box sx={{ ml: "auto", display: "flex", alignItems: "center", gap: 0.5 }}>
                        <Tooltip title={copied[key] ? "Copied" : "Copy model name"}>
                          <IconButton size="small" onClick={() => copyModelName(model.name, key)}>
                            <ContentCopyIcon fontSize="small" sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                        <Tooltip
                          title={
                            showUrl[key]
                              ? "Hide direct endpoint"
                              : "Reveal direct endpoint (will be retired)"
                          }
                        >
                          <IconButton size="small" onClick={() => toggleUrl(key)}>
                            {showUrl[key] ? (
                              <VisibilityOffIcon fontSize="small" sx={{ fontSize: 15 }} />
                            ) : (
                              <VisibilityIcon fontSize="small" sx={{ fontSize: 15 }} />
                            )}
                          </IconButton>
                        </Tooltip>
                      </Box>
                    </Box>

                    {/* Error message */}
                    {!model.healthy && model.error && (
                      <Typography
                        variant="caption"
                        color="error"
                        sx={{ display: "block", mt: 0.75, fontFamily: "monospace" }}
                      >
                        {model.error}
                      </Typography>
                    )}

                    {/* Collapsed endpoint URL */}
                    <Collapse in={Boolean(showUrl[key])}>
                      <Box sx={{ pt: 1 }}>
                        <Typography
                          variant="caption"
                          sx={{ fontFamily: "monospace", wordBreak: "break-all", color: "text.secondary" }}
                        >
                          {model.url || "\u2014"}
                        </Typography>
                      </Box>
                    </Collapse>
                  </Box>
                );
              })}
            </Box>
          </CardContent>
        </Card>
      ))}
    </>
  );
};

export default Models;
