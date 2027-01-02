import React, { useRef } from "react";
import { Box, Typography } from "@mui/material";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import VolumeUpIcon from "@mui/icons-material/VolumeUp";
import { isVideoAsset, type GalleryAsset } from "../../hooks/useImageApi";
import { formatTrashDaysLeft } from "../../utils/justifiedLayout";
import SelectionCheckIcon from "./SelectionCheckIcon";

export interface GalleryTileProps {
  asset: GalleryAsset;
  flatIndex: number;
  width?: number;
  height?: number;
  isSquare: boolean;
  isSelected: boolean;
  selectionMode: boolean;
  pickerMode: boolean;
  alreadyPicked: boolean;
  canHover: boolean;
  hiddenForHero?: boolean;
  onTileClick: (asset: GalleryAsset, flatIndex: number, e: React.MouseEvent) => void;
  onCheckClick: (asset: GalleryAsset, flatIndex: number, e: React.MouseEvent) => void;
  onTileMouseDown?: (flatIndex: number, isCheckTarget: boolean, e: React.MouseEvent) => void;
  onTileTouchStart?: (flatIndex: number, e: React.TouchEvent) => void;
  onNaturalDimensions?: (assetId: string, w: number, h: number) => void;
}

const CHECKERBOARD_BG =
  "repeating-conic-gradient(rgba(128,128,128,0.22) 0% 25%, rgba(128,128,128,0.06) 0% 50%) 50% / 12px 12px";

const GalleryTile: React.FC<GalleryTileProps> = React.memo(
  ({
    asset,
    flatIndex,
    width,
    height,
    isSquare,
    isSelected,
    selectionMode,
    pickerMode,
    alreadyPicked,
    canHover,
    hiddenForHero = false,
    onTileClick,
    onCheckClick,
    onTileMouseDown,
    onTileTouchStart,
    onNaturalDimensions,
  }) => {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const isVideo = isVideoAsset(asset);
    const daysLeft = formatTrashDaysLeft(asset.deletedAt);
    const showCheckAtRest = !pickerMode && (isSelected || selectionMode);
    const toolName = typeof asset.metadata?.tool === "string" ? asset.metadata.tool : "";
    const isCutout = toolName === "cutout" || toolName === "smart_cutout";
    const imgSrc = asset.thumbUrl || asset.url;

    const meta = asset.metadata || {};
    const durationLabel =
      typeof meta.duration_sec === "number" && meta.duration_sec > 0
        ? `${meta.duration_sec.toFixed(1)}s`
        : typeof meta.num_frames === "number" && typeof meta.fps === "number" && meta.fps > 0
          ? `${(meta.num_frames / meta.fps).toFixed(1)}s`
          : null;
    const hasAudio = Boolean(meta.has_audio);

    const handleMouseEnter = () => {
      if (!isVideo || !canHover || pickerMode) return;
      videoRef.current?.play().catch(() => undefined);
    };

    const handleMouseLeave = () => {
      if (!isVideo) return;
      const el = videoRef.current;
      if (!el) return;
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        // ignore seek errors before metadata loads
      }
    };

    return (
      <Box
        data-asset-id={asset.assetId}
        data-asset-index={flatIndex}
        onClick={(e) => onTileClick(asset, flatIndex, e)}
        onMouseDown={(e) => onTileMouseDown?.(flatIndex, false, e)}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onTouchStart={(e) => onTileTouchStart?.(flatIndex, e)}
        onContextMenu={(e) => e.preventDefault()}
        sx={{
          position: "relative",
          width: isSquare ? "100%" : width,
          height: isSquare ? undefined : height,
          aspectRatio: isSquare ? "1 / 1" : undefined,
          overflow: "hidden",
          cursor: alreadyPicked && pickerMode ? "default" : "pointer",
          userSelect: "none",
          WebkitUserSelect: "none",
          WebkitTouchCallout: "none",
          bgcolor: isSelected
            ? "rgba(160, 92, 224, 0.16)"
            : "action.hover",
          borderRadius: isSquare ? 0 : "2px",
          visibility: hiddenForHero ? "hidden" : "visible",
          transition: "background-color 140ms ease",
          ...(canHover && !pickerMode
            ? {
                "&:hover .tile-scrim": { opacity: 1 },
                "&:hover .tile-check-btn": { opacity: 1 },
              }
            : {}),
          ...(canHover && pickerMode && !alreadyPicked
            ? {
                "&:hover .picker-ring": { opacity: 1 },
              }
            : {}),
        }}
      >
        {/* Photo surface with Google Photos inset shrink when selected */}
        <Box
          sx={{
            width: "100%",
            height: "100%",
            overflow: "hidden",
            transform: isSelected ? "scale(0.86)" : "scale(1)",
            borderRadius: isSelected ? "8px" : "0px",
            transition:
              "transform 150ms cubic-bezier(0.2, 0.8, 0.2, 1), border-radius 150ms ease",
            opacity: alreadyPicked && pickerMode ? 0.48 : 1,
            ...(isCutout ? { background: CHECKERBOARD_BG } : {}),
          }}
        >
          {isVideo ? (
            <Box
              component="video"
              ref={videoRef}
              src={asset.url}
              muted
              loop
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                if ((!asset.width || !asset.height) && onNaturalDimensions) {
                  const vid = e.currentTarget;
                  if (vid.videoWidth > 0 && vid.videoHeight > 0) {
                    onNaturalDimensions(asset.assetId, vid.videoWidth, vid.videoHeight);
                  }
                }
              }}
              sx={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                display: "block",
                bgcolor: "#000",
                pointerEvents: "none",
              }}
            />
          ) : (
            <Box
              component="img"
              src={imgSrc}
              alt={typeof asset.metadata?.prompt === "string" ? asset.metadata.prompt.slice(0, 80) : "Gallery image"}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={(e) => {
                const img = e.currentTarget;
                if (asset.thumbUrl && img.src !== asset.url && !img.dataset.thumbFallback) {
                  img.dataset.thumbFallback = "1";
                  img.src = asset.url;
                }
              }}
              onLoad={(e) => {
                if ((!asset.width || !asset.height) && onNaturalDimensions) {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    onNaturalDimensions(asset.assetId, img.naturalWidth, img.naturalHeight);
                  }
                }
              }}
              sx={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                display: "block",
                pointerEvents: "none",
              }}
            />
          )}
        </Box>

        {/* Video badge (top-right play + duration + audio icon) */}
        {isVideo && (
          <Box
            sx={{
              position: "absolute",
              top: 6,
              right: 6,
              display: "inline-flex",
              alignItems: "center",
              gap: 0.35,
              px: 0.75,
              py: 0.2,
              borderRadius: "9999px",
              bgcolor: "rgba(0, 0, 0, 0.68)",
              color: "#fff",
              pointerEvents: "none",
              backdropFilter: "blur(4px)",
            }}
          >
            <PlayArrowIcon sx={{ fontSize: 13 }} />
            {durationLabel && (
              <Typography
                variant="caption"
                sx={{ fontSize: 11, fontWeight: 600, fontFamily: "monospace", lineHeight: 1.1 }}
              >
                {durationLabel}
              </Typography>
            )}
            {hasAudio && <VolumeUpIcon sx={{ fontSize: 12, ml: 0.15, opacity: 0.9 }} />}
          </Box>
        )}

        {/* Subtle top-left gradient scrim so white check SVG stays readable on bright images */}
        {!pickerMode && (
          <Box
            className="tile-scrim"
            sx={{
              position: "absolute",
              inset: 0,
              pointerEvents: "none",
              opacity: showCheckAtRest && !isSelected ? 0.85 : 0,
              background:
                "radial-gradient(circle at 0% 0%, rgba(0,0,0,0.48) 0%, rgba(0,0,0,0.12) 38%, transparent 65%)",
              transition: "opacity 140ms ease",
            }}
          />
        )}

        {/* Top-left custom circular SVG selection hit target */}
        {!pickerMode && (
          <Box
            className="tile-check-btn"
            role="checkbox"
            aria-checked={isSelected}
            aria-label={isSelected ? "Deselect image" : "Select image"}
            onMouseDown={(e) => {
              e.stopPropagation();
              onTileMouseDown?.(flatIndex, true, e);
            }}
            onClick={(e) => {
              e.stopPropagation();
              onCheckClick(asset, flatIndex, e);
            }}
            sx={{
              position: "absolute",
              top: 0,
              left: 0,
              width: 38,
              height: 38,
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "flex-start",
              pt: "6px",
              pl: "6px",
              zIndex: 2,
              opacity: showCheckAtRest ? 1 : 0,
              transition: "opacity 140ms ease",
              "&:hover svg": {
                transform: "scale(1.08)",
              },
            }}
          >
            <SelectionCheckIcon
              variant={
                isSelected
                  ? "selected"
                  : selectionMode
                    ? "unselected-mode"
                    : "hover-browse"
              }
              size={22}
              darkSurface
            />
          </Box>
        )}

        {/* Picker Mode hover ring & already-added badge */}
        {pickerMode && !alreadyPicked && (
          <Box
            className="picker-ring"
            sx={{
              position: "absolute",
              inset: 0,
              border: "3px solid",
              borderColor: "primary.main",
              opacity: 0,
              pointerEvents: "none",
              transition: "opacity 120ms ease",
            }}
          />
        )}
        {pickerMode && alreadyPicked && (
          <Box
            sx={{
              position: "absolute",
              top: 6,
              left: 6,
              bgcolor: "rgba(0, 0, 0, 0.72)",
              color: "#fff",
              px: 1,
              py: 0.25,
              borderRadius: "9999px",
            }}
          >
            <Typography variant="caption" sx={{ fontSize: 11, fontWeight: 600 }}>
              Added
            </Typography>
          </Box>
        )}

        {/* Minimal Trash retention pill */}
        {daysLeft && (
          <Box
            sx={{
              position: "absolute",
              bottom: 6,
              right: 6,
              bgcolor: "rgba(0, 0, 0, 0.68)",
              color: "#fff",
              px: 0.75,
              py: 0.15,
              borderRadius: "4px",
              pointerEvents: "none",
            }}
          >
            <Typography variant="caption" sx={{ fontSize: 11, lineHeight: 1.2 }}>
              {daysLeft}
            </Typography>
          </Box>
        )}
      </Box>
    );
  },
);

GalleryTile.displayName = "GalleryTile";

export default GalleryTile;
