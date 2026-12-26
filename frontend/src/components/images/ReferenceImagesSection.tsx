import React, { useEffect, useState } from "react";
import { Box, Button, IconButton, Tooltip, Typography } from "@mui/material";
import BrushIcon from "@mui/icons-material/Brush";
import CloseIcon from "@mui/icons-material/Close";
import CollectionsIcon from "@mui/icons-material/Collections";
import FileUploadIcon from "@mui/icons-material/FileUpload";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import type { RefImageItem } from "./studioTools";

interface ReferenceImagesSectionProps {
  refImages: RefImageItem[];
  paintedMaskDataUrl: string | null;
  onPickFromGallery: () => void;
  onTriggerUpload: () => void;
  onRemoveRef: (index: number) => void;
  onOpenMaskEditor: () => void;
  onClearMask: () => void;
}

const CHECKERBOARD_BG =
  "repeating-conic-gradient(rgba(128,128,128,0.22) 0% 25%, rgba(128,128,128,0.06) 0% 50%) 50% / 12px 12px";

/**
 * Generates a small transparent cutout data URL showing ONLY the pixels inside
 * the white region of `maskDataUrl` from `sourceUrl`.
 */
function useMaskCutoutPreview(
  sourceUrl: string | undefined,
  maskDataUrl: string | null,
): string | null {
  const [cutoutUrl, setCutoutUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!sourceUrl || !maskDataUrl) {
      setCutoutUrl(null);
      return;
    }

    let cancelled = false;
    const srcImg = new Image();
    srcImg.crossOrigin = "anonymous";
    const maskImg = new Image();

    let srcLoaded = false;
    let maskLoaded = false;

    const composite = () => {
      if (cancelled || !srcLoaded || !maskLoaded) return;
      const maxDim = 160;
      const natW = srcImg.naturalWidth || 160;
      const natH = srcImg.naturalHeight || 160;
      const scale = Math.min(maxDim / natW, maxDim / natH, 1);
      const w = Math.max(32, Math.round(natW * scale));
      const h = Math.max(32, Math.round(natH * scale));

      // Convert B&W mask into alpha mask (white -> opaque, black -> transparent)
      const mCanvas = document.createElement("canvas");
      mCanvas.width = w;
      mCanvas.height = h;
      const mCtx = mCanvas.getContext("2d");
      if (!mCtx) return;
      mCtx.drawImage(maskImg, 0, 0, w, h);
      const imgData = mCtx.getImageData(0, 0, w, h);
      for (let i = 0; i < imgData.data.length; i += 4) {
        const lum = imgData.data[i];
        imgData.data[i] = 255;
        imgData.data[i + 1] = 255;
        imgData.data[i + 2] = 255;
        imgData.data[i + 3] = lum > 127 ? 255 : 0;
      }
      mCtx.putImageData(imgData, 0, 0);

      // Draw only the selected pixels of the source image
      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      const oCtx = out.getContext("2d");
      if (!oCtx) return;
      oCtx.drawImage(mCanvas, 0, 0, w, h);
      oCtx.globalCompositeOperation = "source-in";
      oCtx.drawImage(srcImg, 0, 0, w, h);
      oCtx.globalCompositeOperation = "source-over";

      setCutoutUrl(out.toDataURL("image/png"));
    };

    srcImg.onload = () => {
      srcLoaded = true;
      composite();
    };
    maskImg.onload = () => {
      maskLoaded = true;
      composite();
    };
    srcImg.src = sourceUrl;
    maskImg.src = maskDataUrl;

    return () => {
      cancelled = true;
    };
  }, [sourceUrl, maskDataUrl]);

  return cutoutUrl;
}

const ReferenceImagesSection: React.FC<ReferenceImagesSectionProps> = ({
  refImages,
  paintedMaskDataUrl,
  onPickFromGallery,
  onTriggerUpload,
  onRemoveRef,
  onOpenMaskEditor,
  onClearMask,
}) => {
  const hasRefs = refImages.length > 0;
  const canAddMore = refImages.length < 4;
  const primaryRef = refImages[0];
  const cutoutUrl = useMaskCutoutPreview(primaryRef?.previewUrl, paintedMaskDataUrl);

  return (
    <Box
      sx={{
        p: 1.5,
        borderRadius: 2,
        border: "1px solid",
        borderColor: "divider",
        display: "flex",
        flexDirection: "column",
        gap: 1.25,
      }}
    >
      {/* Header with helper tooltip */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          <Typography variant="caption" sx={{ fontWeight: 600 }}>
            Reference images ({refImages.length}/4)
          </Typography>
          <Tooltip title="Attach 1-4 photos to edit or combine. Refer to them naturally in your prompt by number (e.g. 'the subject from image 1 in the scene of image 2').">
            <HelpOutlineIcon sx={{ fontSize: 15, color: "text.secondary", cursor: "help" }} />
          </Tooltip>
        </Box>
      </Box>

      {/* Matched pair of equal-weight action buttons */}
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1 }}>
        <Button
          size="small"
          variant="outlined"
          disabled={!canAddMore}
          startIcon={<CollectionsIcon sx={{ fontSize: 16 }} />}
          onClick={onPickFromGallery}
          fullWidth
        >
          Gallery
        </Button>
        <Button
          size="small"
          variant="outlined"
          disabled={!canAddMore}
          startIcon={<FileUploadIcon sx={{ fontSize: 16 }} />}
          onClick={onTriggerUpload}
          fullWidth
        >
          Upload
        </Button>
      </Box>

      {hasRefs ? (
        <>
          {/* Numbered reference thumbnails + matched Mask Cutout card for #1 */}
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "flex-start" }}>
            {refImages.map((ref, idx) => (
              <Box
                key={`${ref.assetId || ref.name}-${idx}`}
                sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 0.35 }}
              >
                <Box
                  sx={{
                    position: "relative",
                    width: 76,
                    height: 76,
                    borderRadius: 1.5,
                    overflow: "hidden",
                    border: "1.5px solid",
                    borderColor: "divider",
                    ...(ref.isCutout ? { background: CHECKERBOARD_BG } : { bgcolor: "action.hover" }),
                  }}
                >
                  <Box
                    component="img"
                    src={ref.previewUrl}
                    alt={ref.name}
                    sx={{
                      width: "100%",
                      height: "100%",
                      objectFit: ref.isCutout ? "contain" : "cover",
                      display: "block",
                    }}
                  />

                  {/* Image number badge (#1 .. #4) */}
                  <Box
                    sx={{
                      position: "absolute",
                      top: 4,
                      left: 4,
                      px: 0.6,
                      py: 0.1,
                      borderRadius: "4px",
                      bgcolor: "rgba(0, 0, 0, 0.72)",
                      color: "#fff",
                      fontSize: "0.68rem",
                      fontWeight: 700,
                      lineHeight: 1.2,
                    }}
                  >
                    #{idx + 1}
                  </Box>

                  <IconButton
                    size="small"
                    onClick={() => onRemoveRef(idx)}
                    aria-label={`Remove reference ${idx + 1}`}
                    sx={{
                      position: "absolute",
                      top: 2,
                      right: 2,
                      width: 20,
                      height: 20,
                      bgcolor: "rgba(0,0,0,0.68)",
                      color: "#fff",
                      "&:hover": { bgcolor: "rgba(0,0,0,0.88)" },
                    }}
                  >
                    <CloseIcon sx={{ fontSize: 13 }} />
                  </IconButton>
                </Box>
                <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.68rem" }}>
                  Image {idx + 1}
                </Typography>
              </Box>
            ))}

            {/* Live Cutout Mask Card (attached to Image #1) */}
            <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 0.35 }}>
              {paintedMaskDataUrl ? (
                <Tooltip title="Click to edit mask (shows only pixels that will be regenerated)">
                  <Box
                    role="button"
                    tabIndex={0}
                    onClick={onOpenMaskEditor}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenMaskEditor();
                      }
                    }}
                    sx={{
                      position: "relative",
                      width: 76,
                      height: 76,
                      borderRadius: 1.5,
                      overflow: "hidden",
                      border: "1.5px solid",
                      borderColor: "primary.main",
                      background: CHECKERBOARD_BG,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {cutoutUrl && (
                      <Box
                        component="img"
                        src={cutoutUrl}
                        alt="Masked region preview"
                        sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                      />
                    )}
                    <Box
                      sx={{
                        position: "absolute",
                        bottom: 0,
                        left: 0,
                        right: 0,
                        py: 0.15,
                        textAlign: "center",
                        bgcolor: "rgba(160, 92, 224, 0.82)",
                        color: "#fff",
                        fontSize: "0.65rem",
                        fontWeight: 600,
                      }}
                    >
                      Edit mask
                    </Box>
                    <IconButton
                      size="small"
                      onClick={(e) => {
                        e.stopPropagation();
                        onClearMask();
                      }}
                      aria-label="Clear mask"
                      sx={{
                        position: "absolute",
                        top: 2,
                        right: 2,
                        width: 20,
                        height: 20,
                        bgcolor: "rgba(0,0,0,0.68)",
                        color: "#fff",
                        "&:hover": { bgcolor: "rgba(0,0,0,0.88)" },
                      }}
                    >
                      <CloseIcon sx={{ fontSize: 13 }} />
                    </IconButton>
                  </Box>
                </Tooltip>
              ) : (
                <Tooltip title="Optional: paint specific pixels on Image #1 to regenerate while keeping the rest unchanged">
                  <Box
                    component="button"
                    type="button"
                    onClick={onOpenMaskEditor}
                    sx={{
                      width: 76,
                      height: 76,
                      borderRadius: 1.5,
                      border: "1.5px dashed",
                      borderColor: "divider",
                      bgcolor: "transparent",
                      color: "text.secondary",
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 0.4,
                      fontFamily: "inherit",
                      transition: "border-color 140ms ease, color 140ms ease, background-color 140ms ease",
                      "&:hover": {
                        borderColor: "primary.main",
                        color: "primary.main",
                        bgcolor: "rgba(160, 92, 224, 0.08)",
                      },
                    }}
                  >
                    <BrushIcon sx={{ fontSize: 20 }} />
                    <Typography variant="caption" sx={{ fontSize: "0.68rem", fontWeight: 600, lineHeight: 1.1 }}>
                      Add mask
                    </Typography>
                  </Box>
                </Tooltip>
              )}
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.68rem" }}>
                {paintedMaskDataUrl ? "Mask (#1)" : "Optional"}
              </Typography>
            </Box>
          </Box>

          <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.4 }}>
            {paintedMaskDataUrl
              ? "Only the pixels shown in the Mask (#1) cutout will be regenerated; unpainted areas stay locked."
              : refImages.length > 1
                ? "Refer to each image by number in your prompt (e.g. \"subject from image 1 in the background of image 2\")."
                : "Describe how to edit Image #1, or add a mask to restrict changes to a specific region."}
          </Typography>
        </>
      ) : (
        <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.4 }}>
          Optional: pick from your gallery or upload a photo to edit, combine, or mask-inpaint.
        </Typography>
      )}
    </Box>
  );
};

export default ReferenceImagesSection;
