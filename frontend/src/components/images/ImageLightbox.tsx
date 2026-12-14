import React, { useEffect } from "react";
import { Box, IconButton, Modal, Typography } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import DownloadIcon from "@mui/icons-material/Download";

export interface ImageLightboxProps {
  open: boolean;
  src: string;
  caption?: string;
  onClose: () => void;
}

const ImageLightbox: React.FC<ImageLightboxProps> = ({
  open,
  src,
  caption,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <Modal open={open} onClose={onClose} sx={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Box
        sx={{
          position: "relative",
          maxWidth: "90vw",
          maxHeight: "90vh",
          bgcolor: "background.paper",
          p: 1,
          borderRadius: 1,
          boxShadow: 6,
        }}
      >
        <Box sx={{ position: "absolute", top: 4, right: 4, display: "flex", gap: 0.5 }}>
          <IconButton size="small" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </IconButton>
        </Box>
        {src && (
          <Box
            component="img"
            src={src}
            sx={{ maxWidth: "88vw", maxHeight: "82vh", display: "block", objectFit: "contain" }}
          />
        )}
        {(caption || src) && (
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", px: 1, py: 0.5 }}>
            <Typography variant="caption">{caption ?? ""}</Typography>
            <IconButton
              size="small"
              onClick={() => {
                const a = document.createElement("a");
                a.href = src;
                a.download = "image.png";
                a.click();
              }}
            >
              <DownloadIcon fontSize="inherit" />
            </IconButton>
          </Box>
        )}
      </Box>
    </Modal>
  );
};

export default ImageLightbox;
