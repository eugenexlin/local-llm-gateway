import React, { useState } from "react";
import {
  Box,
  Button,
  CircularProgress,
  Divider,
  IconButton,
  InputAdornment,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Portal,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import CloseIcon from "@mui/icons-material/Close";
import DeleteForeverIcon from "@mui/icons-material/DeleteForever";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FileUploadIcon from "@mui/icons-material/FileUpload";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import SearchIcon from "@mui/icons-material/Search";
import type { GalleryMediaFilter } from "../../hooks/useImageApi";
import { sharedFrostGlassStyle, sharedGlassStyle } from "../../utils/styles";

interface GalleryHeaderBarProps {
  isMobile: boolean;
  trashTab: boolean;
  total: number;
  hasAssets: boolean;
  uploading: boolean;
  pickerMode: boolean;
  pickerPrompt?: string;
  mediaFilter: GalleryMediaFilter;
  onMediaFilterChange: (next: GalleryMediaFilter) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onTabChange: (trash: boolean) => void;
  onEmptyTrash: () => void;
  onCancelPicker: () => void;
  onOpenGenerate: () => void;
  onTriggerUpload: () => void;
  onStartEditFlow: () => void;
  onOpenGuide: () => void;
}

const GalleryHeaderBar: React.FC<GalleryHeaderBarProps> = ({
  isMobile,
  trashTab,
  total,
  hasAssets,
  uploading,
  pickerMode,
  pickerPrompt,
  mediaFilter,
  onMediaFilterChange,
  searchQuery,
  onSearchChange,
  onTabChange,
  onEmptyTrash,
  onCancelPicker,
  onOpenGenerate,
  onTriggerUpload,
  onStartEditFlow,
  onOpenGuide,
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  const closeSearch = () => {
    onSearchChange("");
    setSearchOpen(false);
  };

  return (
    <>
      {/* Picker Mode Banner (Portal above mobile menu FAB) */}
      {pickerMode && (
        <Portal>
          <Box
            style={{ zIndex: 1400 }}
            sx={{
              ...sharedGlassStyle,
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              zIndex: 1400,
              minHeight: 56,
              px: 2,
              pt: "env(safe-area-inset-top)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              background: "none",
              backgroundColor:
                "color-mix(in oklab, var(--mui-palette-primary-main) 84%, transparent)",
              backdropFilter: "blur(12px)",
              color: "primary.contrastText",
              borderBottom: "1px solid rgba(255,255,255,0.2)",
            }}
          >
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <AutoFixHighIcon fontSize="small" />
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                {pickerPrompt || "Tap a photo to add as reference"}
              </Typography>
            </Box>
            <Button
              size="small"
              variant="outlined"
              onClick={onCancelPicker}
              sx={{
                color: "#fff",
                borderColor: "rgba(255,255,255,0.55)",
                "&:hover": { borderColor: "#fff", bgcolor: "rgba(255,255,255,0.12)" },
              }}
            >
              Cancel
            </Button>
          </Box>
        </Portal>
      )}

      {/* Mobile Full-Width Top Filter Bar (spans entire top row when searching) */}
      {isMobile && searchOpen && !trashTab && (
        <Portal>
          <Box
            style={{ zIndex: 1260 }}
            sx={{
              ...sharedFrostGlassStyle,
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              zIndex: 1260,
              minHeight: 56,
              px: 1,
              pt: "env(safe-area-inset-top)",
              display: "flex",
              alignItems: "center",
              gap: 0.75,
              backgroundColor:
                "color-mix(in oklab, var(--mui-palette-background-paper) 88%, transparent)",
              backdropFilter: "blur(12px)",
              borderBottom: "1px solid",
              borderColor: "divider",
            }}
          >
            <IconButton onClick={closeSearch} aria-label="Close filter">
              <ArrowBackIcon />
            </IconButton>
            <TextField
              size="small"
              autoFocus
              fullWidth
              placeholder="Filter prompts or models..."
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              variant="standard"
              slotProps={{
                input: {
                  disableUnderline: true,
                  endAdornment: searchQuery ? (
                    <InputAdornment position="end">
                      <IconButton
                        size="small"
                        onClick={() => onSearchChange("")}
                        aria-label="Clear filter text"
                      >
                        <CloseIcon fontSize="small" />
                      </IconButton>
                    </InputAdornment>
                  ) : undefined,
                },
              }}
            />
          </Box>
        </Portal>
      )}

      {/* Main Gallery Top Header (Photos view vs. dedicated <- Trash view) */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          minHeight: 56,
          pl: isMobile ? "56px" : 2.5,
          pr: isMobile ? 1 : 2.5,
          py: 1,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: "background.default",
        }}
      >
        {trashTab ? (
          <>
            <Tooltip title="Back to photos">
              <IconButton
                size="small"
                onClick={() => onTabChange(false)}
                aria-label="Back to photos"
              >
                <ArrowBackIcon />
              </IconButton>
            </Tooltip>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>
              Trash{total > 0 ? ` (${total})` : ""}
            </Typography>
            <Box sx={{ flex: 1 }} />
            <Button
              size="small"
              color="error"
              variant="outlined"
              disabled={total === 0}
              startIcon={<DeleteForeverIcon />}
              onClick={onEmptyTrash}
            >
              Empty trash
            </Button>
          </>
        ) : (
          <>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>
              Gallery
            </Typography>

            {/* Compact All | Photos | Videos segmented filter */}
            <Box
              role="group"
              aria-label="Filter media type"
              sx={{
                display: "inline-flex",
                alignItems: "center",
                p: "2px",
                ml: isMobile ? 0.5 : 1.5,
                borderRadius: "9999px",
                border: "1px solid",
                borderColor: "divider",
                bgcolor: "action.hover",
              }}
            >
              {(
                [
                  { id: "all", label: "All" },
                  { id: "image", label: "Photos" },
                  { id: "video", label: "Videos" },
                ] as const
              ).map((opt) => {
                const active = mediaFilter === opt.id;
                return (
                  <Box
                    key={opt.id}
                    component="button"
                    type="button"
                    aria-pressed={active}
                    onClick={() => onMediaFilterChange(opt.id)}
                    sx={{
                      px: isMobile ? 1 : 1.35,
                      height: 26,
                      borderRadius: "9999px",
                      border: "none",
                      bgcolor: active ? "primary.main" : "transparent",
                      color: active ? "primary.contrastText" : "text.secondary",
                      cursor: "pointer",
                      fontSize: isMobile ? "0.72rem" : "0.76rem",
                      fontWeight: 600,
                      fontFamily: "inherit",
                      transition: "all 140ms ease",
                    }}
                  >
                    {opt.label}
                  </Box>
                );
              })}
            </Box>

            <Box sx={{ flex: 1 }} />

            {/* Desktop inline search / Mobile trigger for full-width filter bar */}
            {!isMobile && searchOpen ? (
              <TextField
                size="small"
                autoFocus
                placeholder="Filter prompts or models..."
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                sx={{ width: 240 }}
                slotProps={{
                  input: {
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton
                          size="small"
                          onClick={closeSearch}
                          aria-label="Clear filter"
                        >
                          <CloseIcon fontSize="small" />
                        </IconButton>
                      </InputAdornment>
                    ),
                  },
                }}
              />
            ) : (
              <Tooltip title="Filter by prompt or model">
                <IconButton
                  size="small"
                  color={searchQuery ? "primary" : "default"}
                  onClick={() => setSearchOpen(true)}
                  aria-label="Filter images"
                >
                  <SearchIcon />
                </IconButton>
              </Tooltip>
            )}

            {/* Plain ... (MoreVert) Options Menu */}
            <Tooltip title="Studio options">
              <span>
                <IconButton
                  size="small"
                  disabled={uploading}
                  onClick={(e) => setMenuAnchor(e.currentTarget)}
                  aria-label="Studio options"
                >
                  {uploading ? <CircularProgress size={18} /> : <MoreVertIcon />}
                </IconButton>
              </span>
            </Tooltip>

            <Menu
              anchorEl={menuAnchor}
              open={Boolean(menuAnchor)}
              onClose={() => setMenuAnchor(null)}
              anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
              transformOrigin={{ vertical: "top", horizontal: "right" }}
            >
              <MenuItem
                onClick={() => {
                  setMenuAnchor(null);
                  onOpenGenerate();
                }}
              >
                <ListItemIcon>
                  <AutoAwesomeIcon fontSize="small" color="primary" />
                </ListItemIcon>
                <ListItemText primary="Generate" secondary="Create an image or video" />
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenuAnchor(null);
                  onTriggerUpload();
                }}
              >
                <ListItemIcon>
                  <FileUploadIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Upload photo" secondary="Add image to library" />
              </MenuItem>
              <MenuItem
                disabled={!hasAssets}
                onClick={() => {
                  setMenuAnchor(null);
                  onStartEditFlow();
                }}
              >
                <ListItemIcon>
                  <AutoFixHighIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Edit a photo" secondary="Pick from gallery" />
              </MenuItem>

              <Divider />

              <MenuItem
                onClick={() => {
                  setMenuAnchor(null);
                  onTabChange(true);
                }}
              >
                <ListItemIcon>
                  <DeleteOutlineIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText
                  primary="Trash"
                  secondary="Deleted items (7-day auto-purge)"
                />
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setMenuAnchor(null);
                  onOpenGuide();
                }}
              >
                <ListItemIcon>
                  <HelpOutlineIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText
                  primary="Studio guide"
                  secondary="Masking, multi-ref & settings tips"
                />
              </MenuItem>
            </Menu>
          </>
        )}
      </Box>

      {/* Trash retention notice */}
      {trashTab && (
        <Box
          sx={{
            px: isMobile ? 1.5 : 2.5,
            py: 1,
            bgcolor: "action.hover",
            borderBottom: "1px solid",
            borderColor: "divider",
          }}
        >
          <Typography variant="caption" color="text.secondary">
            Items in Trash are permanently deleted after 7 days.
          </Typography>
        </Box>
      )}
    </>
  );
};

export default GalleryHeaderBar;
