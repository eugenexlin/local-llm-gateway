import React from "react";
import { Box } from "@mui/material";

export interface SegmentedPillToggleProps {
  leftLabel: string;
  rightLabel: string;
  value: "left" | "right";
  onChange: (value: "left" | "right") => void;
  ariaLabel: string;
  fullWidth?: boolean;
}

/**
 * Reusable dual-label segmented pill toggle showing both choices simultaneously
 * with a sliding primary accent pill indicator.
 */
export const SegmentedPillToggle: React.FC<SegmentedPillToggleProps> = ({
  leftLabel,
  rightLabel,
  value,
  onChange,
  ariaLabel,
  fullWidth = false,
}) => {
  const isRight = value === "right";

  return (
    <Box
      role="group"
      aria-label={ariaLabel}
      sx={{
        position: "relative",
        display: fullWidth ? "grid" : "inline-grid",
        width: fullWidth ? "100%" : undefined,
        gridTemplateColumns: "1fr 1fr",
        p: "3px",
        borderRadius: "9999px",
        border: "1px solid",
        borderColor: "divider",
        bgcolor: "action.hover",
        userSelect: "none",
        flexShrink: 0,
      }}
    >
      <Box
        aria-hidden="true"
        sx={{
          position: "absolute",
          top: 3,
          bottom: 3,
          left: 3,
          width: "calc(50% - 3px)",
          borderRadius: "9999px",
          bgcolor: "primary.main",
          boxShadow: "0 1px 4px rgba(160, 92, 224, 0.35)",
          transform: isRight ? "translateX(100%)" : "translateX(0%)",
          transition: "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)",
          pointerEvents: "none",
        }}
      />

      {(
        [
          { label: leftLabel, side: "left" },
          { label: rightLabel, side: "right" },
        ] as const
      ).map(({ label, side }) => {
        const active = value === side;
        return (
          <Box
            key={side}
            component="button"
            type="button"
            aria-pressed={active}
            onClick={() => onChange(side)}
            sx={{
              position: "relative",
              zIndex: 1,
              height: 32,
              px: 1.75,
              borderRadius: "9999px",
              border: "none",
              bgcolor: "transparent",
              cursor: "pointer",
              fontSize: "0.8rem",
              fontWeight: 600,
              fontFamily: "inherit",
              whiteSpace: "nowrap",
              color: active ? "primary.contrastText" : "text.secondary",
              transition: "color 180ms ease",
              "&:hover": {
                color: active ? "primary.contrastText" : "text.primary",
              },
              "&:focus-visible": {
                outline: "2px solid",
                outlineColor: "primary.main",
                outlineOffset: 1,
              },
            }}
          >
            {label}
          </Box>
        );
      })}
    </Box>
  );
};

interface ModeSegmentedToggleProps {
  advanced: boolean;
  onChange: (advanced: boolean) => void;
  fullWidth?: boolean;
}

const ModeSegmentedToggle: React.FC<ModeSegmentedToggleProps> = ({
  advanced,
  onChange,
  fullWidth = false,
}) => (
  <SegmentedPillToggle
    leftLabel="Basic"
    rightLabel="Advanced"
    value={advanced ? "right" : "left"}
    onChange={(side) => onChange(side === "right")}
    ariaLabel="Studio mode"
    fullWidth={fullWidth}
  />
);

export default ModeSegmentedToggle;
