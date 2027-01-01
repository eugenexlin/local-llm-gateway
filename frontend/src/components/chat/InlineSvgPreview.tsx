import React, { useId, useMemo } from "react";
import { Box, Typography } from "@mui/material";
import { sanitizeSvgForInlineRender } from "../../utils/svgSanitizer";

interface InlineSvgPreviewProps {
  svgMarkup: string;
  darkBackdrop?: boolean;
  maxHeight?: number;
}

/**
 * Renders sanitized SVG directly inline in normal DOM (no iframe, no shadow root).
 * CSS inside the SVG is scoped to `data-svg-scope` and dangerous elements/handlers
 * are stripped via an inert DOMParser pass before rendering.
 */
const InlineSvgPreview: React.FC<InlineSvgPreviewProps> = ({
  svgMarkup,
  darkBackdrop = false,
  maxHeight = 520,
}) => {
  const reactId = useId();
  const scopeId = useMemo(
    () => `svg-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    [reactId],
  );

  const sanitized = useMemo(
    () => sanitizeSvgForInlineRender(svgMarkup, scopeId),
    [svgMarkup, scopeId],
  );

  if (!sanitized) {
    return (
      <Box sx={{ p: 2, textAlign: "center" }}>
        <Typography variant="caption" color="text.secondary">
          Unable to parse SVG markup. Switch to Code view to inspect the source.
        </Typography>
      </Box>
    );
  }

  return (
    <Box
      data-svg-scope={scopeId}
      sx={{
        p: 2,
        bgcolor: darkBackdrop ? "#0f172a" : "#ffffff",
        color: darkBackdrop ? "#f8fafc" : "#0f172a",
        overflow: "auto",
        maxWidth: "100%",
        width: "100%",
        boxSizing: "border-box",
        "& svg": {
          maxHeight: `${maxHeight}px`,
        },
      }}
      dangerouslySetInnerHTML={{ __html: sanitized }}
    />
  );
};

export default InlineSvgPreview;
