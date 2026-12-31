import React from "react";
import { Box, Tooltip } from "@mui/material";
import {
  getModelCapabilityPills,
  type CapabilityCode,
  type CapableImageModel,
} from "../../utils/imageModelCapabilities";

export interface ModelCapabilityPillsProps {
  model: CapableImageModel;
  requiredCapability?: CapabilityCode;
}

const ModelCapabilityPills: React.FC<ModelCapabilityPillsProps> = ({
  model,
  requiredCapability = "T2I",
}) => {
  const pills = getModelCapabilityPills(model);

  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.5,
        flexShrink: 0,
        ml: 1,
      }}
    >
      {pills.map((pill) => {
        const isRequired = pill.code === requiredCapability;
        const statusText = pill.supported
          ? isRequired
            ? "Supported (active mode)"
            : "Supported"
          : isRequired
            ? "Not supported (required for active mode)"
            : "Not supported";
        const tooltipTitle = `${pill.label}: ${statusText} — ${pill.description}`;

        return (
          <Tooltip
            key={pill.code}
            title={tooltipTitle}
            arrow
            placement="top"
            enterDelay={150}
            slotProps={{
              popper: { sx: { zIndex: 1700 } },
            }}
          >
            <Box
              component="span"
              sx={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                minWidth: 32,
                px: 0.6,
                py: 0.15,
                borderRadius: "9999px",
                fontSize: "0.65rem",
                fontWeight: isRequired ? 700 : 600,
                letterSpacing: "0.03em",
                lineHeight: 1.3,
                border: "1px solid",
                borderStyle: !isRequired && !pill.supported ? "dashed" : "solid",
                borderColor: isRequired
                  ? pill.supported
                    ? "success.main"
                    : "error.main"
                  : "divider",
                color: isRequired
                  ? pill.supported
                    ? "success.main"
                    : "error.main"
                  : pill.supported
                    ? "text.secondary"
                    : "text.disabled",
                bgcolor: isRequired
                  ? pill.supported
                    ? "rgba(46, 125, 50, 0.16)"
                    : "rgba(211, 47, 47, 0.16)"
                  : pill.supported
                    ? "action.hover"
                    : "transparent",
                opacity: isRequired ? 1 : pill.supported ? 0.58 : 0.28,
                textDecoration: pill.supported ? "none" : "line-through",
              }}
            >
              {pill.code}
            </Box>
          </Tooltip>
        );
      })}
    </Box>
  );
};

export default ModelCapabilityPills;
