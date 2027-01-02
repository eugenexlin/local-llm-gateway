import React, { useState } from "react";
import {
  Box,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import AutoFixNormalIcon from "@mui/icons-material/AutoFixNormal";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import DeleteForeverIcon from "@mui/icons-material/DeleteForever";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import DownloadIcon from "@mui/icons-material/Download";
import FastForwardIcon from "@mui/icons-material/FastForward";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import MovieIcon from "@mui/icons-material/Movie";
import ReplayIcon from "@mui/icons-material/Replay";
import RestoreIcon from "@mui/icons-material/Restore";
import { isVideoAsset, type GalleryAsset } from "../../hooks/useImageApi";

interface PhotoViewerTopBarProps {
  asset: GalleryAsset;
  currentIndex: number;
  totalCount: number;
  isNarrow: boolean;
  chromeVisible: boolean;
  hasPrompt: boolean;
  onClose: () => void;
  onPhotoToolsAsset?: (asset: GalleryAsset) => void;
  onEditAsset: (asset: GalleryAsset) => void;
  onAnimateAsset?: (asset: GalleryAsset) => void;
  onExtendVideoAsset?: (asset: GalleryAsset) => void;
  onTrimVideoAsset?: (asset: GalleryAsset) => void;
  onReuseParams: (asset: GalleryAsset) => void;
  onDownload: (asset: GalleryAsset) => void;
  onToggleInfo: () => void;
  onDelete: (asset: GalleryAsset) => void;
  onPurge: (asset: GalleryAsset) => void;
  onRestore: (asset: GalleryAsset) => void;
}

function formatViewerTimestamp(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const PhotoViewerTopBar: React.FC<PhotoViewerTopBarProps> = ({
  asset,
  currentIndex,
  totalCount,
  isNarrow,
  chromeVisible,
  hasPrompt,
  onClose,
  onPhotoToolsAsset,
  onEditAsset,
  onAnimateAsset,
  onExtendVideoAsset,
  onTrimVideoAsset,
  onReuseParams,
  onDownload,
  onToggleInfo,
  onDelete,
  onPurge,
  onRestore,
}) => {
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const isDeleted = Boolean(asset.deletedAt);
  const isVideo = isVideoAsset(asset);

  return (
    <Box
      data-viewer-chrome="true"
      onClick={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      sx={{
        position: "absolute",
        zIndex: 10,
        top: 0,
        left: 0,
        right: 0,
        pt: "calc(8px + env(safe-area-inset-top))",
        pb: 3,
        px: isNarrow ? 1 : 2,
        display: "flex",
        alignItems: "center",
        gap: 0.5,
        background:
          "linear-gradient(to bottom, rgba(0, 0, 0, 0.74) 0%, rgba(0, 0, 0, 0.28) 65%, rgba(0, 0, 0, 0) 100%)",
        opacity: chromeVisible ? 1 : 0,
        visibility: chromeVisible ? "visible" : "hidden",
        pointerEvents: chromeVisible ? "auto" : "none",
        transition: "opacity 180ms ease",
      }}
    >
      <Tooltip title="Back to gallery (Esc)">
        <IconButton onClick={onClose} sx={{ color: "#fff" }} aria-label="Back to gallery">
          <ArrowBackIcon />
        </IconButton>
      </Tooltip>

      <Box sx={{ ml: 0.5, minWidth: 0 }}>
        <Typography
          variant="body2"
          noWrap
          sx={{ color: "#fff", fontWeight: 500, textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}
        >
          {formatViewerTimestamp(asset.createdAt)}
        </Typography>
        <Typography
          variant="caption"
          sx={{ color: "rgba(255,255,255,0.72)", display: "block", lineHeight: 1.1 }}
        >
          {`${currentIndex + 1} / ${totalCount}`}
        </Typography>
      </Box>

      <Box sx={{ flex: 1 }} />

      {/* Desktop inline secondary actions (tucked into ... menu on narrow/mobile screens) */}
      {!isNarrow && !isDeleted && (
        <>
          {!isVideo && onPhotoToolsAsset && (
            <Tooltip title="Magic Eraser & Photo Tools">
              <IconButton
                onClick={() => onPhotoToolsAsset(asset)}
                sx={{ color: "#fff" }}
                aria-label="Magic Eraser and Photo Tools"
              >
                <AutoFixNormalIcon />
              </IconButton>
            </Tooltip>
          )}
          {!isVideo && (
            <Tooltip title="Edit / Use as reference">
              <IconButton
                onClick={() => onEditAsset(asset)}
                sx={{ color: "#fff" }}
                aria-label="Edit image"
              >
                <AutoFixHighIcon />
              </IconButton>
            </Tooltip>
          )}
          {!isVideo && onAnimateAsset && (
            <Tooltip title="Animate into video (Image to Video)">
              <IconButton
                onClick={() => onAnimateAsset(asset)}
                sx={{ color: "#fff" }}
                aria-label="Animate into video"
              >
                <MovieIcon />
              </IconButton>
            </Tooltip>
          )}
          {isVideo && onExtendVideoAsset && (
            <Tooltip title="Continue clip from current/last frame">
              <IconButton
                onClick={() => onExtendVideoAsset(asset)}
                sx={{ color: "#fff" }}
                aria-label="Continue clip from current or last frame"
              >
                <FastForwardIcon />
              </IconButton>
            </Tooltip>
          )}
          {isVideo && onTrimVideoAsset && (
            <Tooltip title="Trim video clip">
              <IconButton
                onClick={() => onTrimVideoAsset(asset)}
                sx={{ color: "#fff" }}
                aria-label="Trim video clip"
              >
                <ContentCutIcon />
              </IconButton>
            </Tooltip>
          )}
          {(hasPrompt || isVideo) && (
            <Tooltip title="Reuse prompt & settings">
              <IconButton
                onClick={() => onReuseParams(asset)}
                sx={{ color: "#fff" }}
                aria-label="Reuse prompt and settings"
              >
                <ReplayIcon />
              </IconButton>
            </Tooltip>
          )}
        </>
      )}

      <Tooltip title={isVideo ? "Download MP4 (D)" : "Download PNG (D)"}>
        <IconButton
          onClick={() => onDownload(asset)}
          sx={{ color: "#fff" }}
          aria-label={isVideo ? "Download video" : "Download image"}
        >
          <DownloadIcon />
        </IconButton>
      </Tooltip>

      {!isNarrow && (
        <Tooltip title="Details (I)">
          <IconButton
            onClick={onToggleInfo}
            sx={{ color: "#fff" }}
            aria-label="Image details"
          >
            <InfoOutlinedIcon />
          </IconButton>
        </Tooltip>
      )}

      {!isDeleted ? (
        <Tooltip title="Move to trash (Del)">
          <IconButton
            onClick={() => onDelete(asset)}
            sx={{ color: "#fff" }}
            aria-label="Move to trash"
          >
            <DeleteOutlineIcon />
          </IconButton>
        </Tooltip>
      ) : (
        <>
          <Tooltip title="Restore from trash">
            <IconButton
              onClick={() => onRestore(asset)}
              sx={{ color: "#fff" }}
              aria-label="Restore image"
            >
              <RestoreIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Delete permanently">
            <IconButton
              onClick={() => onPurge(asset)}
              sx={{ color: "#f87171" }}
              aria-label="Delete permanently"
            >
              <DeleteForeverIcon />
            </IconButton>
          </Tooltip>
        </>
      )}

      {isNarrow && (
        <>
          <IconButton
            onClick={(e) => setMoreAnchor(e.currentTarget)}
            sx={{ color: "#fff" }}
            aria-label="More actions"
          >
            <MoreVertIcon />
          </IconButton>
          <Menu
            anchorEl={moreAnchor}
            open={Boolean(moreAnchor)}
            onClose={() => setMoreAnchor(null)}
            sx={{ zIndex: 1560 }}
          >
            {!isDeleted && !isVideo && onPhotoToolsAsset && (
              <MenuItem
                onClick={() => {
                  setMoreAnchor(null);
                  onPhotoToolsAsset(asset);
                }}
              >
                <ListItemIcon>
                  <AutoFixNormalIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Magic Eraser & Photo Tools" />
              </MenuItem>
            )}
            {!isDeleted && !isVideo && (
              <MenuItem
                onClick={() => {
                  setMoreAnchor(null);
                  onEditAsset(asset);
                }}
              >
                <ListItemIcon>
                  <AutoFixHighIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Edit / Use as reference" />
              </MenuItem>
            )}
            {!isDeleted && !isVideo && onAnimateAsset && (
              <MenuItem
                onClick={() => {
                  setMoreAnchor(null);
                  onAnimateAsset(asset);
                }}
              >
                <ListItemIcon>
                  <MovieIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Animate into video" />
              </MenuItem>
            )}
            {!isDeleted && isVideo && onExtendVideoAsset && (
              <MenuItem
                onClick={() => {
                  setMoreAnchor(null);
                  onExtendVideoAsset(asset);
                }}
              >
                <ListItemIcon>
                  <FastForwardIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Continue from current/last frame" />
              </MenuItem>
            )}
            {!isDeleted && isVideo && onTrimVideoAsset && (
              <MenuItem
                onClick={() => {
                  setMoreAnchor(null);
                  onTrimVideoAsset(asset);
                }}
              >
                <ListItemIcon>
                  <ContentCutIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Trim video clip" />
              </MenuItem>
            )}
            {!isDeleted && (hasPrompt || isVideo) && (
              <MenuItem
                onClick={() => {
                  setMoreAnchor(null);
                  onReuseParams(asset);
                }}
              >
                <ListItemIcon>
                  <ReplayIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary="Reuse prompt & settings" />
              </MenuItem>
            )}
            <MenuItem
              onClick={() => {
                setMoreAnchor(null);
                onToggleInfo();
              }}
            >
              <ListItemIcon>
                <InfoOutlinedIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText primary="Details & metadata" />
            </MenuItem>
          </Menu>
        </>
      )}
    </Box>
  );
};

export default PhotoViewerTopBar;
