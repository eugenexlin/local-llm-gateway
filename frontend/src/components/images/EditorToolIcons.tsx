import React from "react";
import { SvgIcon, type SvgIconProps } from "@mui/material";

/** Classic angled block eraser icon (replaces MUI broom/CleaningServices icon). */
export const EraserSvgIcon: React.FC<SvgIconProps> = (props) => (
  <SvgIcon {...props} viewBox="0 0 24 24">
    <path d="M16.24 3.56a2 2 0 0 0-2.83 0L3.56 13.41a2 2 0 0 0 0 2.83l3.18 3.18A2 2 0 0 0 8.15 20H19a1 1 0 1 0 0-2h-5.59l7.03-7.03a2 2 0 0 0 0-2.83l-4.2-4.58ZM14.83 5l4.19 4.2-5.66 5.66-4.2-4.2L14.83 5Zm-9.85 9.85 2.77-2.77 4.2 4.2L10.22 18H8.15l-3.17-3.15Z" />
  </SvgIcon>
);

/** Classic freehand rope lasso loop with knot tail (replaces MUI Gesture squiggle). */
export const LassoSvgIcon: React.FC<SvgIconProps> = (props) => (
  <SvgIcon {...props} viewBox="0 0 24 24">
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M12 4.5c4.7 0 8.5 2.7 8.5 6.1 0 3.4-3.8 6.1-8.5 6.1-4.7 0-8.5-2.7-8.5-6.1 0-3.4 3.8-6.1 8.5-6.1Z"
    />
    <circle cx="9.2" cy="16.4" r="1.75" fill="currentColor" />
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      d="M9.4 17.9c0.2 1.8 1.4 3.1 3.4 3.1 1.3 0 2.3-.5 3.1-1.3"
    />
  </SvgIcon>
);
