import React from "react";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Typography,
} from "@mui/material";

interface StudioGuideDialogProps {
  open: boolean;
  onClose: () => void;
}

const SECTIONS = [
  {
    title: "Reference Images & Multi-Image Edits",
    body: "Attach 1 to 4 reference images using Gallery or Upload. No special syntax or placeholders are required — refer to them naturally by number or subject in your prompt (for example: \"Place the person from image 1 into the cafe scene from image 2\").",
  },
  {
    title: "Targeted Masking (Inpainting)",
    body: "A mask tells the image model which pixels to regenerate (painted blue / shown in the Editable Area cutout thumbnail) and which pixels to keep frozen (unpainted). Use it for localized fixes like removing an object or swapping clothing. To change only a background, paint the subject and click Invert in the mask editor. For major relighting or full pose changes (like moving yourself onto a beach), an unmasked reference edit often blends more naturally.",
  },
  {
    title: "Guidance, Steps & Seed (Advanced)",
    body: "Guidance controls how strictly the model follows your prompt vs. taking creative freedom. Lower values (1.5-2.5) look softer and more natural; mid values (3.5-7 depending on model) balance accuracy and realism; overly high values can look harsh or oversaturated. Steps control refinement passes (driven automatically by Quality in Basic mode). Seed is always random in Basic mode; switch to Fixed in Advanced to reproduce or iterate on a specific composition.",
  },
  {
    title: "Gallery & Viewer Shortcuts",
    body: "Desktop: hover the top-left of any tile to select, Shift+Click for ranges, click any photo for full-screen view, and use Arrow keys, I (Details), D (Download), Del (Trash), or Esc. Mobile: pinch the gallery with two fingers to change column count, touch-and-hold (then drag) to multi-select, swipe left/right in the viewer to browse, swipe up for details, swipe down to close details or the viewer, or single-touch the image to close details.",
  },
];

const StudioGuideDialog: React.FC<StudioGuideDialogProps> = ({ open, onClose }) => (
  <Dialog
    open={open}
    onClose={onClose}
    maxWidth="sm"
    fullWidth
    style={{ zIndex: 1620 }}
    sx={{ zIndex: 1620 }}
  >
    <DialogTitle sx={{ fontWeight: 600 }}>Image Studio Guide</DialogTitle>
    <DialogContent dividers sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {SECTIONS.map((sec, idx) => (
        <Box key={sec.title}>
          {idx > 0 && <Divider sx={{ mb: 2 }} />}
          <Typography variant="subtitle2" sx={{ fontWeight: 600, mb: 0.5 }}>
            {sec.title}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.55 }}>
            {sec.body}
          </Typography>
        </Box>
      ))}
    </DialogContent>
    <DialogActions sx={{ px: 2.5, py: 1.5 }}>
      <Button variant="contained" onClick={onClose}>
        Got it
      </Button>
    </DialogActions>
  </Dialog>
);

export default StudioGuideDialog;
