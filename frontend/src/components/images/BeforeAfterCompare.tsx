import React, { useCallback, useRef, useState } from "react";
import { Box, Typography } from "@mui/material";
import CompareArrowsIcon from "@mui/icons-material/CompareArrows";

export interface BeforeAfterCompareProps {
  beforeUrl: string;
  afterUrl: string;
  beforeLabel?: string;
  afterLabel?: string;
}

/**
 * Interactive Before / After split-slider preview for inspecting full-resolution
 * photo edits against the untouched original image.
 */
const BeforeAfterCompare: React.FC<BeforeAfterCompareProps> = ({
  beforeUrl,
  afterUrl,
  beforeLabel = "Original",
  afterLabel = "Edited",
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [splitPct, setSplitPct] = useState(50);

  const updateFromClientX = useCallback((clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(0, Math.min(100, pct)));
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    updateFromClientX(e.clientX);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientX(e.clientX);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <Box
      sx={{
        flex: 1,
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        bgcolor: "#14141c",
        p: 1.5,
        overflow: "hidden",
        userSelect: "none",
      }}
    >
      <Box
        ref={containerRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="slider"
        aria-label="Before and after comparison split"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(splitPct)}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setSplitPct((p) => Math.max(0, p - 4));
          else if (e.key === "ArrowRight") setSplitPct((p) => Math.min(100, p + 4));
        }}
        sx={{
          position: "relative",
          maxWidth: "100%",
          maxHeight: "100%",
          lineHeight: 0,
          cursor: "ew-resize",
          touchAction: "none",
          borderRadius: "4px",
          overflow: "hidden",
          boxShadow: "0 8px 32px rgba(0,0,0,0.55)",
        }}
      >
        {/* Base layer: Edited ("After") image sets exact aspect ratio */}
        <Box
          component="img"
          src={afterUrl}
          alt={afterLabel}
          draggable={false}
          sx={{
            display: "block",
            maxWidth: "100%",
            maxHeight: "calc(100dvh - 170px)",
            objectFit: "contain",
          }}
        />

        {/* Clipped overlay: Original ("Before") image on the left of the divider */}
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            clipPath: `inset(0 ${100 - splitPct}% 0 0)`,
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

        {/* Corner Labels */}
        <Typography
          variant="caption"
          sx={{
            position: "absolute",
            top: 10,
            left: 10,
            px: 1,
            py: 0.35,
            borderRadius: 1,
            bgcolor: "rgba(0,0,0,0.65)",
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
            top: 10,
            right: 10,
            px: 1,
            py: 0.35,
            borderRadius: 1,
            bgcolor: "rgba(0,0,0,0.65)",
            color: "#fff",
            fontWeight: 600,
            pointerEvents: "none",
          }}
        >
          {afterLabel}
        </Typography>

        {/* Vertical divider + handle */}
        <Box
          sx={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: `${splitPct}%`,
            width: "2px",
            transform: "translateX(-1px)",
            bgcolor: "rgba(255,255,255,0.9)",
            boxShadow: "0 0 6px rgba(0,0,0,0.6)",
            pointerEvents: "none",
          }}
        >
          <Box
            sx={{
              position: "absolute",
              top: "50%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              width: 34,
              height: 34,
              borderRadius: "50%",
              bgcolor: "rgba(18,18,26,0.85)",
              border: "2px solid #fff",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: "0 2px 10px rgba(0,0,0,0.5)",
            }}
          >
            <CompareArrowsIcon sx={{ fontSize: 18 }} />
          </Box>
        </Box>
      </Box>
    </Box>
  );
};

export default BeforeAfterCompare;
