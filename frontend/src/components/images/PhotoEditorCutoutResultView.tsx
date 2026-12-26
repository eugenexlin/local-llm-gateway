import React, { useState } from "react";
import {
  Box,
  Button,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import AutoFixNormalIcon from "@mui/icons-material/AutoFixNormal";
import CheckIcon from "@mui/icons-material/Check";
import DownloadIcon from "@mui/icons-material/Download";
import ReplayIcon from "@mui/icons-material/Replay";
import type { GalleryAsset } from "../../hooks/useImageApi";
import { triggerAssetDownload } from "../../utils/studioFileUtils";

type BackdropMode = "checker" | "dark" | "light";

const CHECKER_BG =
  "repeating-conic-gradient(#2d2d3a 0% 25%, #1e1e28 0% 50%) 50% / 20px 20px";

interface PhotoEditorCutoutResultViewProps {
  cutoutResult: GalleryAsset;
  cutoutTimingMs: number | null;
  onRetry: () => void;
  onEditFurther: (nextAsset: GalleryAsset) => void;
  onDone: (finalAsset: GalleryAsset) => void;
}

export const PhotoEditorCutoutResultView: React.FC<PhotoEditorCutoutResultViewProps> = ({
  cutoutResult,
  cutoutTimingMs,
  onRetry,
  onEditFurther,
  onDone,
}) => {
  const [backdrop, setBackdrop] = useState<BackdropMode>("checker");

  const stageBg =
    backdrop === "light" ? "#f4f4f6" : backdrop === "dark" ? "#0d0d12" : "#14141c";
  const imageBoxBg =
    backdrop === "checker"
      ? { background: CHECKER_BG }
      : { bgcolor: backdrop === "light" ? "#ffffff" : "#0b0b10" };

  return (
    <>
      <Box
        sx={{
          position: "relative",
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          bgcolor: stageBg,
          p: 2,
          userSelect: "none",
        }}
      >
        <Box
          sx={{
            position: "relative",
            maxWidth: "100%",
            maxHeight: "calc(100dvh - 210px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: "6px",
            overflow: "hidden",
            boxShadow: "0 8px 32px rgba(0,0,0,0.45)",
            ...imageBoxBg,
          }}
        >
          <Box
            component="img"
            src={cutoutResult.url}
            alt="Extracted subject cutout"
            draggable={false}
            sx={{
              display: "block",
              maxWidth: "100%",
              maxHeight: "calc(100dvh - 210px)",
              objectFit: "contain",
            }}
          />
        </Box>

        <Box
          sx={{
            position: "absolute",
            bottom: 12,
            left: "50%",
            transform: "translateX(-50%)",
            bgcolor: "rgba(18,18,26,0.85)",
            border: "1px solid rgba(255,255,255,0.14)",
            borderRadius: 99,
            px: 0.75,
            py: 0.25,
            backdropFilter: "blur(6px)",
          }}
        >
          <ToggleButtonGroup
            size="small"
            exclusive
            value={backdrop}
            onChange={(_, val: BackdropMode | null) => {
              if (val) setBackdrop(val);
            }}
            sx={{
              "& .MuiToggleButton-root": {
                color: "rgba(255,255,255,0.75)",
                border: "none",
                borderRadius: "99px !important",
                px: 1.25,
                py: 0.25,
                fontSize: "0.72rem",
                textTransform: "none",
                "&.Mui-selected": {
                  bgcolor: "rgba(255,255,255,0.18)",
                  color: "#fff",
                },
              },
            }}
          >
            <ToggleButton value="checker">Checker</ToggleButton>
            <ToggleButton value="dark">Dark</ToggleButton>
            <ToggleButton value="light">Light</ToggleButton>
          </ToggleButtonGroup>
        </Box>
      </Box>

      <Box
        sx={{
          px: 2,
          py: 1.25,
          borderTop: "1px solid",
          borderColor: "divider",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <Typography variant="caption" color="text.secondary">
          Transparent PNG
          {cutoutResult.width && cutoutResult.height
            ? ` (${cutoutResult.width}x${cutoutResult.height})`
            : ""}
          {cutoutTimingMs ? ` · ${(cutoutTimingMs / 1000).toFixed(2)}s` : ""}
          {" · Saved automatically to gallery."}
        </Typography>
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <Button variant="outlined" startIcon={<ReplayIcon />} onClick={onRetry}>
            Try Again
          </Button>
          <Button
            variant="outlined"
            startIcon={<DownloadIcon />}
            onClick={() => triggerAssetDownload(cutoutResult)}
          >
            Download PNG
          </Button>
          <Button
            variant="outlined"
            startIcon={<AutoFixNormalIcon />}
            onClick={() => onEditFurther(cutoutResult)}
          >
            Edit Further
          </Button>
          <Button variant="contained" startIcon={<CheckIcon />} onClick={() => onDone(cutoutResult)}>
            Done
          </Button>
        </Box>
      </Box>
    </>
  );
};

export default PhotoEditorCutoutResultView;
