import React from "react";
import { Box } from "@mui/material";
import type { SegmentBoxPrompt, SegmentPointPrompt } from "../../hooks/useImageApi";
import type { SelectionPolarity } from "./PhotoEditorSmartStrip";

interface PhotoEditorCanvasOverlaysProps {
  zoom: number;
  smartPoints: SegmentPointPrompt[];
  smartBoxes: SegmentBoxPrompt[];
  draftBox: { x: number; y: number; w: number; h: number; exclude?: boolean } | null;
  lassoPts: Array<{ x: number; y: number }>;
  lassoActiveMode: SelectionPolarity;
  onSmartPinRemove?: (index: number) => void;
  onSmartBoxRemove?: (id: string) => void;
}

export const PhotoEditorCanvasOverlays: React.FC<PhotoEditorCanvasOverlaysProps> = ({
  zoom,
  smartPoints,
  smartBoxes,
  draftBox,
  lassoPts,
  lassoActiveMode,
  onSmartPinRemove,
  onSmartBoxRemove,
}) => (
  <>
    {smartBoxes.map((b) => (
      <Box
        key={b.id}
        sx={{
          position: "absolute",
          left: `${b.x * 100}%`,
          top: `${b.y * 100}%`,
          width: `${b.w * 100}%`,
          height: `${b.h * 100}%`,
          border: `${1.5 / zoom}px dashed ${b.exclude ? "#ef4444" : "#38bdf8"}`,
          boxShadow: "0 0 0 1px rgba(0,0,0,0.45)",
          pointerEvents: "none",
        }}
      >
        {onSmartBoxRemove && (
          <Box
            role="button"
            aria-label="Remove box"
            title="Remove box"
            onPointerDown={(ev) => {
              ev.stopPropagation();
              onSmartBoxRemove(b.id);
            }}
            sx={{
              position: "absolute",
              top: -9 / zoom,
              right: -9 / zoom,
              width: 18 / zoom,
              height: 18 / zoom,
              borderRadius: "50%",
              bgcolor: "#0f172a",
              border: `${1.5 / zoom}px solid #ffffff`,
              color: "#ffffff",
              fontSize: 11 / zoom,
              fontWeight: 700,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              pointerEvents: "auto",
              "&:hover": { bgcolor: "#ef4444" },
            }}
          >
            x
          </Box>
        )}
      </Box>
    ))}

    {draftBox && (
      <Box
        sx={{
          position: "absolute",
          left: `${draftBox.x * 100}%`,
          top: `${draftBox.y * 100}%`,
          width: `${draftBox.w * 100}%`,
          height: `${draftBox.h * 100}%`,
          border: `${2 / zoom}px dashed ${draftBox.exclude ? "#f87171" : "#ffffff"}`,
          bgcolor: draftBox.exclude ? "rgba(239, 68, 68, 0.16)" : "rgba(56, 189, 248, 0.14)",
          pointerEvents: "none",
        }}
      />
    )}

    {lassoPts.length >= 2 && (
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
      >
        <polygon
          points={lassoPts.map((p) => `${p.x * 100},${p.y * 100}`).join(" ")}
          fill={lassoActiveMode === "subtract" ? "rgba(239,68,68,0.22)" : "rgba(77,159,255,0.22)"}
          stroke={lassoActiveMode === "subtract" ? "#f87171" : "#60a5fa"}
          strokeWidth={0.5 / zoom}
          strokeDasharray={`${1.4 / zoom} ${0.9 / zoom}`}
        />
      </svg>
    )}

    {smartPoints.map((pt, idx) => (
      <Box
        key={pt.id || `${idx}-${pt.x.toFixed(3)}-${pt.y.toFixed(3)}`}
        role="button"
        title={`${pt.label === 1 ? `Include (${pt.scope || "whole"})` : "Exclude"} — click or right-click to remove`}
        onPointerDown={(ev) => {
          ev.stopPropagation();
          onSmartPinRemove?.(idx);
        }}
        onContextMenu={(ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        }}
        sx={{
          position: "absolute",
          left: `${pt.x * 100}%`,
          top: `${pt.y * 100}%`,
          transform: `translate(-50%, -50%) scale(${1 / zoom})`,
          width: 20,
          height: 20,
          borderRadius: "50%",
          bgcolor: pt.label === 1 ? "#22c55e" : "#ef4444",
          border: "2px solid #ffffff",
          boxShadow: "0 2px 6px rgba(0,0,0,0.65)",
          color: "#ffffff",
          fontSize: 12,
          fontWeight: 800,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          lineHeight: 1,
          cursor: "pointer",
          pointerEvents: "auto",
          "&:hover": {
            bgcolor: "#111827",
            transform: `translate(-50%, -50%) scale(${1.15 / zoom})`,
          },
        }}
      >
        {pt.label === 1 ? "+" : "-"}
      </Box>
    ))}
  </>
);

export default PhotoEditorCanvasOverlays;
