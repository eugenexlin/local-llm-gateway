import React, { useRef } from "react";
import { Box, IconButton, Tooltip, Typography } from "@mui/material";
import CompareArrowsIcon from "@mui/icons-material/CompareArrows";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import {
  COMPARE_ZOOM_MAX,
  COMPARE_ZOOM_MIN,
  useCompareViewport,
} from "./useCompareViewport";

export interface BeforeAfterCompareProps {
  beforeUrl: string;
  afterUrl: string;
  beforeLabel?: string;
  afterLabel?: string;
}

/**
 * Interactive Before / After split-slider preview with cursor-centered zoom and pan.
 * The split line stays anchored to its image-space pixel column when zooming/panning;
 * tapping anywhere brings the split line to that spot, while the top corner labels
 * stay fixed to the viewport.
 */
const BeforeAfterCompare: React.FC<BeforeAfterCompareProps> = ({
  beforeUrl,
  afterUrl,
  beforeLabel = "Original",
  afterLabel = "Edited",
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const vp = useCompareViewport({ beforeUrl, afterUrl, viewportRef, stageRef });

  const scaledW = vp.fitDims.w * vp.zoom;
  const scaledH = vp.fitDims.h * vp.zoom;
  const splitOffsetX = vp.pan.x + (vp.splitPct / 100 - 0.5) * scaledW;
  const handleOffsetY = Math.max(
    vp.pan.y - scaledH / 2 + 22,
    Math.min(vp.pan.y + scaledH / 2 - 22, 0),
  );

  return (
    <Box
      ref={viewportRef}
      onPointerDown={vp.onPointerDown}
      onPointerMove={vp.onPointerMove}
      onPointerUp={vp.endPointer}
      onPointerCancel={vp.endPointer}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={(e) => {
        e.preventDefault();
        vp.zoomAtPoint(vp.zoom * (e.deltaY > 0 ? 0.85 : 1.18), e.clientX, e.clientY);
      }}
      role="slider"
      aria-label="Before and after comparison split"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(vp.splitPct)}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") vp.setSplitPct((p) => Math.max(0, p - 4));
        else if (e.key === "ArrowRight") vp.setSplitPct((p) => Math.min(100, p + 4));
        else if (e.key === "+" || e.key === "=") vp.zoomAtPoint(vp.zoom * 1.35);
        else if (e.key === "-") vp.zoomAtPoint(vp.zoom / 1.35);
        else if (e.key === "0") vp.zoomAtPoint(1);
      }}
      sx={{
        position: "relative",
        flex: 1,
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        bgcolor: "#14141c",
        overflow: "hidden",
        userSelect: "none",
        touchAction: "none",
        cursor: vp.cursorStyle,
      }}
    >
      {/* Transformable photo stage (split line stays anchored to its image-space pixel column) */}
      <Box
        ref={stageRef}
        sx={{
          position: "relative",
          width: vp.fitDims.w > 0 ? vp.fitDims.w : "auto",
          height: vp.fitDims.h > 0 ? vp.fitDims.h : "auto",
          maxWidth: vp.fitDims.w > 0 ? "none" : "calc(100% - 24px)",
          maxHeight: vp.fitDims.h > 0 ? "none" : "calc(100% - 24px)",
          transform: `translate3d(${vp.pan.x}px, ${vp.pan.y}px, 0) scale(${vp.zoom})`,
          transformOrigin: "center center",
          willChange: "transform",
          lineHeight: 0,
          borderRadius: "4px",
          overflow: "hidden",
          boxShadow: "0 8px 32px rgba(0,0,0,0.55)",
        }}
      >
        <Box
          component="img"
          src={afterUrl}
          alt={afterLabel}
          draggable={false}
          onLoad={(e) => vp.setNaturalDims(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
          sx={{
            display: "block",
            width: "100%",
            height: "100%",
            objectFit: "contain",
            pointerEvents: "none",
          }}
        />

        <Box
          sx={{
            position: "absolute",
            inset: 0,
            clipPath: `inset(0 ${100 - vp.splitPct}% 0 0)`,
            pointerEvents: "none",
          }}
        >
          <Box
            component="img"
            src={beforeUrl}
            alt={beforeLabel}
            draggable={false}
            sx={{
              width: "100%",
              height: "100%",
              objectFit: "contain",
              display: "block",
            }}
          />
        </Box>
      </Box>

      {/* Native-resolution viewport overlay for the split bar and handle (never scaled/blurred) */}
      {vp.fitDims.w > 0 && (
        <>
          <Box
            sx={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: "2px",
              height: `${scaledH}px`,
              transform: `translate3d(${splitOffsetX - 1}px, ${vp.pan.y - scaledH / 2}px, 0)`,
              bgcolor: "rgba(255,255,255,0.92)",
              boxShadow: "0 0 6px rgba(0,0,0,0.6)",
              pointerEvents: "none",
            }}
          />
          <Box
            sx={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: 34,
              height: 34,
              transform: `translate3d(${splitOffsetX}px, ${handleOffsetY}px, 0) translate(-50%, -50%)`,
              borderRadius: "50%",
              bgcolor: "rgba(18,18,26,0.85)",
              border: "2px solid #fff",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: "0 2px 10px rgba(0,0,0,0.5)",
              pointerEvents: "none",
            }}
          >
            <CompareArrowsIcon sx={{ fontSize: 18 }} />
          </Box>
        </>
      )}

      {/* Fixed viewport corner labels */}
      <Typography
        variant="caption"
        sx={{
          position: "absolute",
          top: 12,
          left: 12,
          px: 1,
          py: 0.35,
          borderRadius: 1,
          bgcolor: "rgba(0,0,0,0.68)",
          color: "#fff",
          fontWeight: 600,
          pointerEvents: "none",
        }}
      >
        {beforeLabel}
      </Typography>
      <Typography
        variant="caption"
        sx={{
          position: "absolute",
          top: 12,
          right: 12,
          px: 1,
          py: 0.35,
          borderRadius: 1,
          bgcolor: "rgba(0,0,0,0.68)",
          color: "#fff",
          fontWeight: 600,
          pointerEvents: "none",
        }}
      >
        {afterLabel}
      </Typography>

      {/* Compact floating Zoom HUD */}
      <Box
        data-compare-hud="true"
        sx={{
          position: "absolute",
          bottom: 12,
          left: "50%",
          transform: "translateX(-50%)",
          display: "flex",
          alignItems: "center",
          gap: 0.25,
          px: 1,
          py: 0.25,
          borderRadius: 99,
          bgcolor: "rgba(18,18,26,0.82)",
          border: "1px solid rgba(255,255,255,0.14)",
          color: "#fff",
          backdropFilter: "blur(6px)",
          cursor: "default",
        }}
      >
        <Tooltip title="Zoom out">
          <span>
            <IconButton
              size="small"
              disabled={vp.zoom <= COMPARE_ZOOM_MIN}
              onClick={() => vp.zoomAtPoint(vp.zoom / 1.4)}
              sx={{ color: "#fff", "&.Mui-disabled": { color: "rgba(255,255,255,0.3)" } }}
              aria-label="Zoom out"
            >
              <ZoomOutIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Typography variant="caption" sx={{ minWidth: 42, textAlign: "center", fontWeight: 600 }}>
          {Math.round(vp.zoom * 100)}%
        </Typography>
        <Tooltip title="Zoom in">
          <span>
            <IconButton
              size="small"
              disabled={vp.zoom >= COMPARE_ZOOM_MAX}
              onClick={() => vp.zoomAtPoint(vp.zoom * 1.4)}
              sx={{ color: "#fff", "&.Mui-disabled": { color: "rgba(255,255,255,0.3)" } }}
              aria-label="Zoom in"
            >
              <ZoomInIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        {vp.zoom > 1.001 && (
          <Tooltip title="Reset zoom (0)">
            <IconButton
              size="small"
              onClick={() => vp.zoomAtPoint(1)}
              sx={{ color: "#fff" }}
              aria-label="Reset zoom"
            >
              <FitScreenIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Box>
    </Box>
  );
};

export default BeforeAfterCompare;
