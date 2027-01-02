import React from "react";
import { Box, Button, IconButton, Portal, Tooltip, Typography } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import DeleteForeverIcon from "@mui/icons-material/DeleteForever";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import DownloadIcon from "@mui/icons-material/Download";
import RestoreIcon from "@mui/icons-material/Restore";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import MovieIcon from "@mui/icons-material/Movie";
import DoneAllIcon from "@mui/icons-material/DoneAll";
import { sharedFrostGlassStyle } from "../../utils/styles";

interface SelectionActionBarProps {
  selectedCount: number;
  allSelected: boolean;
  isTrash: boolean;
  isMobile: boolean;
  canUseAsRef: boolean;
  canAnimate: boolean;
  canTransition: boolean;
  canStitch?: boolean;
  stitching?: boolean;
  onClear: () => void;
  onSelectAllToggle: () => void;
  onUseAsRef: () => void;
  onAnimate?: () => void;
  onTransition?: () => void;
  onStitch?: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onPurge: () => void;
  onRestore: () => void;
}

const SelectionActionBar: React.FC<SelectionActionBarProps> = ({
  selectedCount,
  allSelected,
  isTrash,
  isMobile,
  canUseAsRef,
  canAnimate,
  canTransition,
  canStitch = false,
  stitching = false,
  onClear,
  onSelectAllToggle,
  onUseAsRef,
  onAnimate,
  onTransition,
  onStitch,
  onDownload,
  onDelete,
  onPurge,
  onRestore,
}) => {
  if (selectedCount === 0) return null;

  return (
    <Portal>
      {/* Top Frosted Glass Selection Header (renders above mobile menu button) */}
      <Box
        style={{ zIndex: 1400 }}
        sx={{
          ...sharedFrostGlassStyle,
          position: "fixed",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 1400,
          minHeight: 56,
          px: isMobile ? 1 : 2.5,
          pt: "env(safe-area-inset-top)",
          display: "flex",
          alignItems: "center",
          gap: 1,
          backgroundColor:
            "color-mix(in oklab, var(--mui-palette-background-paper) 78%, transparent)",
          backdropFilter: "blur(12px)",
          borderBottom: "1px solid",
          borderColor: "divider",
        }}
      >
        <Tooltip title="Exit selection (Esc)">
          <IconButton onClick={onClear} size="medium" aria-label="Clear selection">
            <CloseIcon />
          </IconButton>
        </Tooltip>

        <Typography variant="subtitle1" sx={{ fontWeight: 600, minWidth: 96 }}>
          {selectedCount} selected
        </Typography>

        <Box sx={{ flex: 1 }} />

        {isMobile ? (
          <Tooltip title={allSelected ? "Deselect all" : "Select all loaded"}>
            <IconButton onClick={onSelectAllToggle} aria-label="Toggle select all">
              <DoneAllIcon color={allSelected ? "primary" : "inherit"} />
            </IconButton>
          </Tooltip>
        ) : (
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
            <Button
              size="small"
              variant="text"
              startIcon={<DoneAllIcon />}
              onClick={onSelectAllToggle}
            >
              {allSelected ? "Deselect all" : "Select all"}
            </Button>

            {canUseAsRef && (
              <Button
                size="small"
                variant="contained"
                color="primary"
                startIcon={<AutoFixHighIcon />}
                onClick={onUseAsRef}
              >
                Edit / Use as Ref
              </Button>
            )}

            {canAnimate && onAnimate && (
              <Button
                size="small"
                variant="contained"
                color="info"
                startIcon={<MovieIcon />}
                onClick={onAnimate}
              >
                Animate
              </Button>
            )}

            {canTransition && onTransition && (
              <Button
                size="small"
                variant="contained"
                color="info"
                startIcon={<MovieIcon />}
                onClick={onTransition}
              >
                Start -&gt; End Video
              </Button>
            )}

            {canStitch && onStitch && (
              <Button
                size="small"
                variant="contained"
                color="info"
                disabled={stitching}
                startIcon={<MovieIcon />}
                onClick={onStitch}
              >
                {stitching ? "Stitching..." : `Stitch ${selectedCount} Clips`}
              </Button>
            )}

            <Tooltip title="Download selected">
              <IconButton onClick={onDownload} aria-label="Download selected">
                <DownloadIcon />
              </IconButton>
            </Tooltip>

            {!isTrash ? (
              <Tooltip title="Move to trash">
                <IconButton onClick={onDelete} color="error" aria-label="Delete selected">
                  <DeleteOutlineIcon />
                </IconButton>
              </Tooltip>
            ) : (
              <>
                <Button
                  size="small"
                  variant="contained"
                  color="primary"
                  startIcon={<RestoreIcon />}
                  onClick={onRestore}
                >
                  Restore
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  color="error"
                  startIcon={<DeleteForeverIcon />}
                  onClick={onPurge}
                >
                  Delete permanently
                </Button>
              </>
            )}
          </Box>
        )}
      </Box>

      {/* Mobile Frosted Glass Bottom Thumb Dock */}
      {isMobile && (
        <Box
          style={{ zIndex: 1400 }}
          sx={{
            ...sharedFrostGlassStyle,
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 1400,
            pb: "calc(8px + env(safe-area-inset-bottom))",
            pt: 1,
            px: 1.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-around",
            backgroundColor:
              "color-mix(in oklab, var(--mui-palette-background-paper) 82%, transparent)",
            backdropFilter: "blur(12px)",
            borderTop: "1px solid",
            borderColor: "divider",
          }}
        >
          {canUseAsRef && (
            <Button
              size="small"
              color="primary"
              startIcon={<AutoFixHighIcon />}
              onClick={onUseAsRef}
            >
              Use as Ref
            </Button>
          )}

          {canAnimate && onAnimate && (
            <Button
              size="small"
              color="info"
              startIcon={<MovieIcon />}
              onClick={onAnimate}
            >
              Animate
            </Button>
          )}

          {canTransition && onTransition && (
            <Button
              size="small"
              color="info"
              startIcon={<MovieIcon />}
              onClick={onTransition}
            >
              Transition
            </Button>
          )}

          {canStitch && onStitch && (
            <Button
              size="small"
              color="info"
              disabled={stitching}
              startIcon={<MovieIcon />}
              onClick={onStitch}
            >
              {stitching ? "Stitching..." : "Stitch"}
            </Button>
          )}

          <Button
            size="small"
            color="inherit"
            startIcon={<DownloadIcon />}
            onClick={onDownload}
          >
            Download
          </Button>

          {!isTrash ? (
            <Button
              size="small"
              color="error"
              startIcon={<DeleteOutlineIcon />}
              onClick={onDelete}
            >
              Delete
            </Button>
          ) : (
            <>
              <Button
                size="small"
                color="primary"
                startIcon={<RestoreIcon />}
                onClick={onRestore}
              >
                Restore
              </Button>
              <Button
                size="small"
                color="error"
                startIcon={<DeleteForeverIcon />}
                onClick={onPurge}
              >
                Delete forever
              </Button>
            </>
          )}
        </Box>
      )}
    </Portal>
  );
};

export default SelectionActionBar;
