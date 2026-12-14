import React from "react";
import { Box } from "@mui/material";

export type SelectionCheckVariant =
  | "selected"
  | "unselected-mode"
  | "hover-browse"
  | "partial";

interface SelectionCheckIconProps {
  variant: SelectionCheckVariant;
  size?: number;
  darkSurface?: boolean;
}

/**
 * Custom circular SVG selection indicator matching Google Photos aesthetics.
 * Avoids plain MUI checkboxes on photo tiles and date headers.
 */
const SelectionCheckIcon: React.FC<SelectionCheckIconProps> = ({
  variant,
  size = 22,
  darkSurface = true,
}) => {
  const strokeInactive = darkSurface
    ? "rgba(255, 255, 255, 0.92)"
    : "currentColor";
  const hoverCheckStroke = darkSurface
    ? "rgba(255, 255, 255, 0.72)"
    : "currentColor";

  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        lineHeight: 0,
        filter:
          darkSurface && variant !== "selected"
            ? "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.65))"
            : "drop-shadow(0 1px 3px rgba(0, 0, 0, 0.35))",
        transition: "transform 140ms ease",
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        {variant === "selected" && (
          <>
            <circle cx="12" cy="12" r="10.5" fill="#a05ce0" />
            <path
              d="M7.5 12.4L10.6 15.5L16.8 9"
              stroke="#ffffff"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}

        {variant === "partial" && (
          <>
            <circle
              cx="12"
              cy="12"
              r="9.75"
              fill="rgba(160, 92, 224, 0.22)"
              stroke="#a05ce0"
              strokeWidth="2"
            />
            <path
              d="M8.2 12H15.8"
              stroke="#a05ce0"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </>
        )}

        {variant === "unselected-mode" && (
          <circle
            cx="12"
            cy="12"
            r="9.75"
            fill={darkSurface ? "rgba(0, 0, 0, 0.18)" : "transparent"}
            stroke={strokeInactive}
            strokeWidth="2"
          />
        )}

        {variant === "hover-browse" && (
          <>
            <circle
              cx="12"
              cy="12"
              r="9.75"
              fill={darkSurface ? "rgba(0, 0, 0, 0.22)" : "transparent"}
              stroke={strokeInactive}
              strokeWidth="1.8"
            />
            <path
              d="M8 12.3L10.7 15L16.2 9.4"
              stroke={hoverCheckStroke}
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}
      </svg>
    </Box>
  );
};

export default SelectionCheckIcon;
