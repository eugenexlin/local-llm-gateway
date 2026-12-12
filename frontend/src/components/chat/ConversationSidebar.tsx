import React, { useState, useRef, useMemo } from "react";
import {
  Box,
  Typography,
  IconButton,
  Menu,
  MenuItem,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  Button,
  InputAdornment,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import ChatIcon from "@mui/icons-material/Chat";
import AddCircleIcon from "@mui/icons-material/AddCircle";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import ArchiveIcon from "@mui/icons-material/Archive";
import UnarchiveIcon from "@mui/icons-material/Unarchive";
import PushPinIcon from "@mui/icons-material/PushPin";
import SearchIcon from "@mui/icons-material/Search";
import CloseIcon from "@mui/icons-material/Close";
import ChatDots from "./ChatDots";
import { useChat, Conversation } from "../../context/ChatContext";
import { sidebarItemBase, sidebarIconContainer } from "../../utils/styles";

interface ConversationSidebarProps {
  onSuggestClose: () => void;
  highlightActive?: boolean;
  onConversationSelect?: (convId: string) => void;
  onNewConversation?: () => void;
}

const ConversationList: React.FC<ConversationSidebarProps> = (
  props: ConversationSidebarProps,
) => {
  const {
    conversations,
    activeConversationId,
    streamingConversationId,
    createConversation,
    switchConversation,
    archiveConversation,
    unarchiveConversation,
    pinConversation,
    deleteConversation,
    renameConversation,
  } = useChat();

  const [viewMode, setViewMode] = useState<"active" | "archived">("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [menuConvId, setMenuConvId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [confirmDeleteConv, setConfirmDeleteConv] =
    useState<Conversation | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);

  const allConversations = useMemo(
    () => Object.values(conversations),
    [conversations],
  );

  const activeCount = useMemo(
    () => allConversations.filter((c) => !c.archived).length,
    [allConversations],
  );
  const archivedCount = useMemo(
    () => allConversations.filter((c) => c.archived).length,
    [allConversations],
  );

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allConversations
      .filter((c) => (viewMode === "archived" ? Boolean(c.archived) : !c.archived))
      .filter((c) => {
        if (!q) return true;
        return (
          c.title.toLowerCase().includes(q) ||
          (c.customTitle || "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return b.updatedAt - a.updatedAt;
      });
  }, [allConversations, viewMode, searchQuery]);

  const handleNewChat = () => {
    setViewMode("active");
    createConversation();
    props.onSuggestClose();
    props.onNewConversation?.();
  };

  const theme = useTheme();
  const ui = theme.custom.ui;

  const menuConv = menuConvId ? conversations[menuConvId] : null;

  const handleOpenMenu = (event: React.MouseEvent<HTMLElement>, id: string) => {
    setAnchorEl(event.currentTarget);
    setMenuConvId(id);
  };

  const handleCloseMenu = () => {
    setAnchorEl(null);
    setMenuConvId(null);
  };

  const handleArchiveToggle = () => {
    if (!menuConv) return;
    if (menuConv.archived) {
      unarchiveConversation(menuConv.id);
    } else {
      archiveConversation(menuConv.id);
    }
    handleCloseMenu();
  };

  const handlePinToggle = () => {
    if (!menuConv) return;
    pinConversation(menuConv.id, !menuConv.pinned);
    handleCloseMenu();
  };

  const handleRequestPermanentDelete = () => {
    if (menuConv) {
      setConfirmDeleteConv(menuConv);
    }
    handleCloseMenu();
  };

  const handleConfirmPermanentDelete = () => {
    if (confirmDeleteConv) {
      deleteConversation(confirmDeleteConv.id);
    }
    setConfirmDeleteConv(null);
  };

  const handleStartEdit = (conv: Conversation) => {
    setEditingId(conv.id);
    setEditValue(conv.title);
    handleCloseMenu();
    setTimeout(() => {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }, 100);
  };

  const handleSaveEdit = () => {
    if (editingId && editValue.trim()) {
      renameConversation(editingId, editValue.trim());
    }
    setEditingId(null);
    setEditValue("");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleSaveEdit();
    } else if (e.key === "Escape") {
      setEditingId(null);
      setEditValue("");
    }
  };

  const formatTimeAgo = (timestamp: number): string => {
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 60) return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(timestamp).toLocaleDateString();
  };

  return (
    <Box
      className="conversation-sidebar"
      sx={{
        width: "100%",
        minWidth: "100%",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        flex: 1,
        minHeight: 0,
      }}
    >
      {/* New Conversation Button */}
      <Box
        onClick={handleNewChat}
        sx={{
          ...sidebarItemBase,
          paddingLeft: 3,
          "&:hover": { backgroundColor: ui.activeBg },
          flexShrink: 0,
        }}
      >
        <Box
          sx={{
            ...sidebarIconContainer,
            color: ui.activeColor,
          }}
        >
          <AddCircleIcon fontSize="small" />
        </Box>
        <Typography
          sx={{
            fontSize: "0.875rem",
            color: ui.activeColor,
            fontWeight: 500,
            whiteSpace: "nowrap",
          }}
        >
          New Conversation
        </Typography>
      </Box>

      {/* Active / Archived Filter & Search */}
      <Box
        sx={{ px: 1.5, pt: 0.5, pb: 1, flexShrink: 0, display: "flex", flexDirection: "column", gap: 0.75 }}
        onClick={(e) => e.stopPropagation()}
      >
        <ToggleButtonGroup
          value={viewMode}
          exclusive
          fullWidth
          size="small"
          onChange={(_, val) => {
            if (val) setViewMode(val);
          }}
        >
          <ToggleButton value="active" sx={{ py: 0.3, fontSize: "0.72rem", textTransform: "none" }}>
            Active ({activeCount})
          </ToggleButton>
          <ToggleButton value="archived" sx={{ py: 0.3, fontSize: "0.72rem", textTransform: "none" }}>
            Archived ({archivedCount})
          </ToggleButton>
        </ToggleButtonGroup>

        {(activeCount > 3 || archivedCount > 0) && (
          <TextField
            size="small"
            placeholder={viewMode === "archived" ? "Search archive..." : "Filter chats..."}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            fullWidth
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon sx={{ fontSize: 16, color: "text.disabled" }} />
                </InputAdornment>
              ),
              endAdornment: searchQuery ? (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    onClick={() => setSearchQuery("")}
                    sx={{ p: 0.25 }}
                  >
                    <CloseIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </InputAdornment>
              ) : null,
            }}
            sx={{
              "& .MuiInputBase-root": { fontSize: "0.78rem", height: 30 },
            }}
          />
        )}
      </Box>

      {/* Conversation List */}
      <Box
        sx={{
          flex: 1,
          overflow: "auto",
          minHeight: 0,
        }}
      >
        {filteredConversations.length === 0 ? (
          <Box
            sx={{
              px: 2,
              py: 3,
              textAlign: "center",
            }}
          >
            {viewMode === "archived" ? (
              <ArchiveIcon sx={{ color: ui.textMuted, mb: 1 }} />
            ) : (
              <ChatIcon sx={{ color: ui.textMuted, mb: 1 }} />
            )}
            <Typography
              variant="body2"
              sx={{ color: ui.textSecondary, fontSize: "0.875rem" }}
            >
              {searchQuery
                ? "No matching conversations"
                : viewMode === "archived"
                  ? "No archived conversations"
                  : "No active conversations"}
            </Typography>
            <Typography
              variant="caption"
              sx={{ color: ui.textMuted, fontSize: "0.75rem" }}
            >
              {viewMode === "archived"
                ? "Archived chats stay here until restored or permanently deleted"
                : 'Click "New Conversation" to start a chat'}
            </Typography>
          </Box>
        ) : (
          filteredConversations.map((conv) => (
            <Box key={conv.id}>
              {editingId === conv.id ? (
                <Box
                  sx={{
                    px: 1.5,
                    py: 1,
                    display: "flex",
                    alignItems: "center",
                    bgcolor: ui.editBg,
                    borderRadius: 0,
                    height: "50px",
                  }}
                >
                  <TextField
                    inputRef={editInputRef}
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onKeyDown={handleKeyDown}
                    onBlur={handleSaveEdit}
                    size="small"
                    fullWidth
                    autoFocus
                    sx={{
                      "& .MuiInputBase-root": {
                        fontSize: "0.8125rem",
                      },
                    }}
                  />
                </Box>
              ) : (
                <Box
                  onClick={() => {
                    props.onConversationSelect?.(conv.id);
                    switchConversation(conv.id);
                    props.onSuggestClose();
                  }}
                  sx={{
                    ...sidebarItemBase,
                    paddingLeft: 3,
                    bgcolor:
                      props.highlightActive && activeConversationId === conv.id
                        ? ui.activeBg
                        : "transparent",
                    "&:hover": {
                      bgcolor:
                        props.highlightActive &&
                        activeConversationId === conv.id
                          ? ui.activeBg
                          : ui.hoverBg,
                    },
                    "&:hover .conv-menu-btn": {
                      opacity: 1,
                    },
                  }}
                >
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                      {conv.pinned && (
                        <PushPinIcon
                          sx={{
                            fontSize: 13,
                            color: ui.activeColor,
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <Typography
                        variant="body2"
                        sx={{
                          fontSize: "0.875rem",
                          color:
                            props.highlightActive &&
                            activeConversationId === conv.id
                              ? ui.activeColor
                              : ui.textPrimary,
                          fontWeight:
                            props.highlightActive &&
                            activeConversationId === conv.id
                              ? 600
                              : 400,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {conv.title}
                      </Typography>
                    </Box>
                    <Box
                      sx={{
                        display: "flex",
                        color: ui.textSecondary,
                        height: "16px",
                      }}
                    >
                      {streamingConversationId === conv.id ? (
                        <ChatDots size="6px" />
                      ) : (
                        <Typography
                          variant="caption"
                          sx={{
                            fontSize: "0.6875rem",
                          }}
                        >
                          {formatTimeAgo(conv.updatedAt)}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                  <IconButton
                    className="conv-menu-btn"
                    size="small"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenMenu(e, conv.id);
                    }}
                    sx={{
                      ml: "auto",
                      color: ui.textSecondary,
                      "&:hover": { color: ui.textPrimary },
                      opacity: activeConversationId === conv.id ? 1 : 0,
                      transition: "opacity 0.15s ease",
                    }}
                  >
                    <MoreVertIcon fontSize="small" />
                  </IconButton>
                </Box>
              )}
            </Box>
          ))
        )}
      </Box>

      {/* Context Menu */}
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={handleCloseMenu}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        sx={{ "& .MuiPaper-root": { minWidth: 165 } }}
      >
        {menuConv && !menuConv.archived && (
          <MenuItem onClick={handlePinToggle} sx={{ gap: 1, fontSize: "0.875rem" }}>
            <PushPinIcon fontSize="small" />
            {menuConv.pinned ? "Unpin" : "Pin"}
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            if (menuConv) handleStartEdit(menuConv);
          }}
          sx={{ gap: 1, fontSize: "0.875rem" }}
        >
          <EditIcon fontSize="small" />
          Rename
        </MenuItem>
        <MenuItem onClick={handleArchiveToggle} sx={{ gap: 1, fontSize: "0.875rem" }}>
          {menuConv?.archived ? (
            <>
              <UnarchiveIcon fontSize="small" />
              Restore
            </>
          ) : (
            <>
              <ArchiveIcon fontSize="small" />
              Archive
            </>
          )}
        </MenuItem>
        <MenuItem
          onClick={handleRequestPermanentDelete}
          sx={{
            gap: 1,
            fontSize: "0.875rem",
            color: ui.deleteColor,
            "&:hover": { bgcolor: ui.deleteHoverBg },
          }}
        >
          <DeleteIcon fontSize="small" />
          Delete Permanently
        </MenuItem>
      </Menu>

      {/* Permanent Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(confirmDeleteConv)}
        onClose={() => setConfirmDeleteConv(null)}
        maxWidth="xs"
        fullWidth
        onClick={(e) => e.stopPropagation()}
      >
        <DialogTitle sx={{ color: "error.main" }}>
          Delete Conversation Permanently?
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            Permanently delete{" "}
            <strong>{confirmDeleteConv?.title}</strong> and any attached media?
            This cannot be undone. Use <strong>Archive</strong> instead if you
            want to hide it without losing history.
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button
            onClick={() => setConfirmDeleteConv(null)}
            variant="outlined"
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirmPermanentDelete}
            variant="contained"
            color="error"
          >
            Delete Permanently
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ConversationList;
