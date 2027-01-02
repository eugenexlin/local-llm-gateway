import React from "react";
import { Box, CircularProgress, Fab, Portal, Tooltip, Typography } from "@mui/material";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import { sharedGlassStyle } from "../../utils/styles";

interface CreateFabProps {
  visible: boolean;
  isMobile: boolean;
  generating: boolean;
  progressLabel?: string | null;
  onClick: () => void;
}

/**
 * Bottom-right frosted-glass AI Generate FAB using AutoAwesomeIcon.
 * Morphs into a live progress pill when a generation runs with the drawer closed.
 */
const CreateFab: React.FC<CreateFabProps> = ({
  visible,
  isMobile,
  generating,
  progressLabel,
  onClick,
}) => {
  const showExtended = generating || !isMobile;

  return (
    <Portal>
      <Box
        sx={{
          position: "fixed",
          right: isMobile ? 16 : 24,
          bottom: "calc(20px + env(safe-area-inset-bottom))",
          zIndex: 1120,
          transform: visible ? "scale(1)" : "scale(0.8)",
          opacity: visible ? 1 : 0,
          pointerEvents: visible ? "auto" : "none",
          transition: "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 160ms ease",
        }}
      >
        <Tooltip title={generating ? "View active generation" : "Generate image or video"}>
          <Fab
            variant={showExtended ? "extended" : "circular"}
            onClick={onClick}
            aria-label={generating ? "View active generation" : "Generate image or video"}
            sx={{
              ...sharedGlassStyle,
              px: showExtended ? 2.25 : 0,
              gap: showExtended ? 1 : 0,
              textTransform: "none",
              fontWeight: 600,
              color: "#ffffff",
              background: "none",
              backgroundColor:
                "color-mix(in oklab, var(--mui-palette-primary-main) 76%, transparent)",
              backdropFilter: "blur(10px)",
              border: "1px solid rgba(255, 255, 255, 0.24)",
              boxShadow:
                "0 4px 18px rgba(160, 92, 224, 0.34), inset 0.5px 0.5px 1px rgba(255, 255, 255, 0.35)",
              "&:hover": {
                backgroundColor:
                  "color-mix(in oklab, var(--mui-palette-primary-main) 90%, transparent)",
              },
            }}
          >
            {generating ? (
              <>
                <CircularProgress size={18} color="inherit" />
                <Typography variant="body2" sx={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                  {progressLabel || "Generating..."}
                </Typography>
              </>
            ) : (
              <>
                <AutoAwesomeIcon />
                {!isMobile && (
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    Generate
                  </Typography>
                )}
              </>
            )}
          </Fab>
        </Tooltip>
      </Box>
    </Portal>
  );
};

export default CreateFab;
