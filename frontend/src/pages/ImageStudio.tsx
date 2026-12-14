import React, { useState, useEffect, useRef } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Slider,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import ImageIcon from "@mui/icons-material/Image";
import BrushIcon from "@mui/icons-material/Brush";
import RefreshIcon from "@mui/icons-material/Refresh";
import UploadIcon from "@mui/icons-material/FileUpload";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import { useServerContext } from "../context/ServerContext";
import { useImageApi } from "../hooks/useImageApi";
import { useFlexJobStatus } from "../hooks/useFlexJobStatus";
import LiveJobStatusBanner from "../components/ui/LiveJobStatusBanner";
import MaskEditorDialog from "../components/images/MaskEditorDialog";
import GalleryStrip from "../components/images/GalleryStrip";

const ASPECT_RATIOS = [
  { label: "1:1 (1024x1024)", w: 1024, h: 1024 },
  { label: "16:9 (1280x768)", w: 1280, h: 768 },
  { label: "9:16 (768x1280)", w: 768, h: 1280 },
  { label: "3:2 (1280x856)", w: 1280, h: 856 },
  { label: "2:3 (856x1280)", w: 856, h: 1280 },
] as const;

const ASPECT_PRESET_DEFAULT = 0;

interface RefImage {
  assetId?: string;
  dataUrl?: string; // base64
  name: string;
}

const ImageStudio: React.FC = () => {
  // ---- Server config ----
  const { serverConfig } = useServerContext();
  const imageModels = serverConfig
    .flatMap((s) => s.models)
    .filter((m) => m.type === "image");
  const loras = imageModels.flatMap((m) => m.loras || []);

  // ---- Form state ----
  const [model, setModel] = useState(imageModels[0]?.name ?? "");
  const [lora, setLora] = useState<string>("");
  const [loraScale, setLoraScale] = useState(1.0);
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [steps, setSteps] = useState(28);
  const [guidance, setGuidance] = useState(3.5);
  const [seed, setSeed] = useState<number | string>(() =>
    Math.floor(Math.random() * 1e9),
  );
  const [lockSeed, setLockSeed] = useState(false);
  const [aspectIdx, setAspectIdx] = useState<number>(ASPECT_PRESET_DEFAULT);
  const [customW, setCustomW] = useState<number>(1024);
  const [customH, setCustomH] = useState<number>(1024);
  const [useCustomSize, setUseCustomSize] = useState(false);

  // ---- Reference images / mask editor ----
  const [refImages, setRefImages] = useState<RefImage[]>([]);
  const [maskEditorOpen, setMaskEditorOpen] = useState(false);
  const [maskSourceUrl, setMaskSourceUrl] = useState<string | null>(null);
  const [maskSourceDims, setMaskSourceDims] = useState({ width: 512, height: 512 });
  const [paintedMaskBase64, setPaintedMaskBase64] = useState<string | null>(null);
  const [maskDilate, setMaskDilate] = useState(0);
  const [maskFeather, setMaskFeather] = useState(0);

  // ---- Generation ----
  const api = useImageApi();
  const [lastResult, setLastResult] = useState<{
    assets: Array<{ assetId: string; url: string; width: number | null; height: number | null }>;
    timings_ms?: Record<string, number>;
    params: Record<string, unknown>;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // ---- Gallery ----
  const [galleryRefresh, setGalleryRefresh] = useState(0);
  const [liveRequestId, setLiveRequestId] = useState<string | null>(null);

  const { status, needsHotSwap, denoiseEtaSec, denoiseSecPerStep, cancelling, cancelJob, isFlexBackend } = useFlexJobStatus({
    modelName: model,
    requestId: liveRequestId,
    active: api.generating,
  });

  useEffect(() => {
    if (imageModels.length > 0 && !model) setModel(imageModels[0].name);
  }, [imageModels, model]);

  // ---- Handlers ----
  const handleGenerate = async () => {
    const abortController = new AbortController();
    abortRef.current = abortController;

    try {
      const width = useCustomSize ? customW : ASPECT_RATIOS[aspectIdx]?.w ?? customW;
      const height = useCustomSize ? customH : ASPECT_RATIOS[aspectIdx]?.h ?? customH;
      const effectiveSeed = lockSeed ? (seed as number) : Math.floor(Math.random() * 1e9);
      if (!lockSeed) setSeed(effectiveSeed);

      // If we have ref images + mask, go through edits endpoint
      const hasRefs = refImages.length > 0;
      const effectiveMask = paintedMaskBase64;
      const result = hasRefs
        ? await api.edit({
            model,
            prompt,
            images: refImages.map((r) => r.assetId || r.dataUrl!),
            ...(effectiveMask ? { mask: effectiveMask, mask_dilate_px: maskDilate, mask_feather_px: maskFeather } : {}),
            steps,
            guidance_scale: guidance,
            seed: effectiveSeed,
            ...(lora ? { lora, lora_scale: loraScale } : {}),
          })
        : await api.generate({
            model,
            prompt,
            width,
            height,
            steps,
            guidance_scale: guidance,
            seed: effectiveSeed,
            ...(lora ? { lora, lora_scale: loraScale } : {}),
            ...(negativePrompt ? { negative_prompt: negativePrompt } : {}),
          });

      if (abortController.signal.aborted) return;

      setLastResult({
        assets: result.assets,
        timings_ms: result.timings_ms,
        params: result.params as Record<string, unknown>,
      });
      setLiveRequestId(result.gatewayRequestId || null);
      setGalleryRefresh((v) => v + 1);
    } catch (e: unknown) {
      if ((e as Error)?.name !== "AbortError") console.error(e);
    } finally {
      abortRef.current = null;
    }
  };

  const handleCancel = async () => {
    if (abortRef.current) abortRef.current.abort();
    await cancelJob();
  };

  // ---- Mask editor ----
  const onMaskExport = (blob: Blob, meta: { maskDilatePx: number; maskFeatherPx: number }) => {
    setMaskDilate(meta.maskDilatePx);
    setMaskFeather(meta.maskFeatherPx);
    const reader = new FileReader();
    reader.onloadend = () => setPaintedMaskBase64(reader.result as string);
    reader.readAsDataURL(blob);
    setMaskEditorOpen(false);
  };

  const openMaskEditorFor = async (url: string) => {
    setMaskSourceUrl(url);
    // Derive dimensions from the source image
    const img = new Image();
    img.onload = () => {
      setMaskSourceDims({ width: img.naturalWidth, height: img.naturalHeight });
      setMaskEditorOpen(true);
    };
    img.src = url;
  };

  const onRefUpload = async (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const dataUrl = await new Promise<string>((resolve) => {
        const r = new FileReader();
        r.onloadend = () => resolve(r.result as string);
        r.readAsDataURL(file);
      });
      setRefImages((r) => [...r, { name: file.name, dataUrl }]);
    }
  };

  // ---- Ref chips ----
  const refChips = refImages.map((r, i) => (
    <Chip
      key={`${r.assetId || r.dataUrl}-${i}`}
      label={r.name}
      onDelete={() => setRefImages(refImages.filter((_, idx) => idx !== i))}
      icon={<ImageIcon />}
      size="small"
    />
  ));

  return (
    <Box
      sx={{
        p: 2,
        display: "grid",
        gridTemplateColumns: { xs: "1fr", lg: "minmax(360px, 420px) 1fr" },
        gap: 2,
        height: "100%",
      }}
    >
      {/* ============ LEFT: Form ============ */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <ImageIcon color="primary" />
          <Typography variant="h5">Image Studio</Typography>
        </Box>

        {/* Model + LoRA */}
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
          <FormControl fullWidth size="small">
            <InputLabel>Image Model</InputLabel>
            <Select value={model} onChange={(e) => setModel(e.target.value)} label="Image Model">
              {imageModels.length === 0 ? (
                <MenuItem disabled>No image models configured</MenuItem>
              ) : (
                imageModels.map((m) => (
                  <MenuItem key={m.name} value={m.name}>
                    {m.name}
                  </MenuItem>
                ))
              )}
            </Select>
          </FormControl>
          <FormControl fullWidth size="small">
            <InputLabel>LoRA</InputLabel>
            <Select value={lora} onChange={(e) => setLora(e.target.value)} label="LoRA" disabled={!loras.length}>
              <MenuItem value="">(none)</MenuItem>
              {loras.map((l) => (
                <MenuItem key={l} value={l}>
                  {l}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          {lora && (
            <Box sx={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 2 }}>
              <Typography variant="caption">LoRA scale</Typography>
              <Slider size="small" value={loraScale} min={0} max={2} step={0.05} onChange={(_, v) => setLoraScale(v as number)} />
              <code>{loraScale.toFixed(2)}</code>
            </Box>
          )}
        </Box>

        {/* Prompt */}
        <TextField
          multiline
          rows={4}
          label="Prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <TextField
          multiline
          rows={2}
          label="Negative prompt (optional)"
          value={negativePrompt}
          onChange={(e) => setNegativePrompt(e.target.value)}
        />

        {/* Aspect ratio presets + params */}
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
          <FormControl size="small">
            <InputLabel>Aspect ratio</InputLabel>
            <Select
              value={useCustomSize ? -1 : aspectIdx}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (v < 0) setUseCustomSize(true);
                else {
                  setUseCustomSize(false);
                  setAspectIdx(v);
                }
              }}
              label="Aspect ratio"
            >
              {ASPECT_RATIOS.map((a, i) => (
                <MenuItem key={i} value={i}>
                  {a.label}
                </MenuItem>
              ))}
              <MenuItem value={-1}>Custom</MenuItem>
            </Select>
          </FormControl>
          {useCustomSize ? (
            <Box sx={{ display: "flex", gap: 1 }}>
              <TextField type="number" size="small" label="W" value={customW} onChange={(e) => setCustomW(+e.target.value)} />
              <TextField type="number" size="small" label="H" value={customH} onChange={(e) => setCustomH(+e.target.value)} />
            </Box>
          ) : null}
        </Box>

        {/* Steps / guidance / seed */}
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
          <TextField
            type="number"
            size="small"
            label="Steps"
            value={steps}
            onChange={(e) => {
              const v = Number(e.target.value) || 0;
              setSteps(Math.max(1, Math.min(200, v)));
            }}
          />
          <TextField
            type="number"
            size="small"
            label="Guidance"
            inputProps={{ step: 0.1 }}
            value={guidance}
            onChange={(e) => setGuidance(Number(e.target.value) || 0)}
          />
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Button size="small" onClick={() => setLockSeed(!lockSeed)} color={lockSeed ? "primary" : "inherit"}>
            {lockSeed ? "Locked" : "Randomize"}
          </Button>
          {!lockSeed && (
            <IconButton size="small" onClick={() => setSeed(Math.floor(Math.random() * 1e9))}>
              <RefreshIcon fontSize="inherit" />
            </IconButton>
          )}
          <TextField type="number" size="small" label="Seed" value={seed} onChange={(e) => setSeed(+e.target.value || 0)} disabled={!lockSeed} sx={{ width: 200 }} />
        </Box>

        {/* Reference uploads + Paint Mask */}
        <Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
            <UploadIcon fontSize="inherit" />
            <Typography variant="subtitle2">Reference images (optional)</Typography>
          </Box>
          <input
            type="file"
            multiple
            accept="image/*"
            style={{ display: "none" }}
            id="ref-upload-input"
            onChange={(e) => e.target.files && onRefUpload(e.target.files)}
          />
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 0.5 }}>
            <label htmlFor="ref-upload-input">
              <Button component="span" size="small" variant="outlined" startIcon={<UploadIcon />}>
                Upload
              </Button>
            </label>
            {refImages.length > 0 && (
              <Button size="small" color="primary" startIcon={<BrushIcon />} onClick={() => refImages[0]?.dataUrl && openMaskEditorFor(refImages[0].dataUrl)}>
                Paint Mask
              </Button>
            )}
            {refChips}
          </Box>
        </Box>

        {/* Buttons */}
        <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
          <Button
            variant="contained"
            color="primary"
            disabled={!imageModels.length || !prompt.trim() || api.generating}
            onClick={handleGenerate}
          >
            {api.generating ? "Generating…" : refImages.length ? "Edit" : "Generate"}
          </Button>
          <Button
            color="error"
            variant="outlined"
            disabled={!api.generating}
            onClick={handleCancel}
          >
            {cancelling ? "Cancelling..." : "Cancel"}
          </Button>
          {!isFlexBackend && (
            <Tooltip title="Live progress unavailable; no Flex instance detected.">
              <span style={{ opacity: 0.6 }}><InfoOutlined fontSize="inherit" /></span>
            </Tooltip>
          )}
        </Box>

        {/* Live job banner */}
        {api.generating && (
          <LiveJobStatusBanner
            status={status}
            targetModel={model}
            active={api.generating}
            kind="image"
            needsHotSwap={needsHotSwap}
            denoiseEtaSec={denoiseEtaSec}
            denoiseSecPerStep={denoiseSecPerStep}
            onCancel={handleCancel}
            cancelling={cancelling}
          />
        )}
      </Box>

      {/* ============ RIGHT: Result + Gallery ============ */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 2, overflow: "hidden", height: "100%" }}>
        <Divider flexItem sx={{ mb: 1 }}>Result</Divider>

        {api.generating && (
          <Box sx={{ textAlign: "center", my: 4 }}>
            <CircularProgress />
          </Box>
        )}

        {lastResult?.assets.map((a, i) => (
          <Box key={a.assetId}>
            <img src={a.url} style={{ width: "100%", borderRadius: 8, display: "block" }} />
            {lastResult.timings_ms && (
              <Typography variant="caption" color="text.secondary">
                {`total ${(lastResult.timings_ms.total / 1000).toFixed(1)}s | text ${Math.round(lastResult.timings_ms.text ?? 0)}ms | dit ${Math.round(lastResult.timings_ms.dit ?? 0)}ms | vae ${Math.round(lastResult.timings_ms.vae ?? 0)}ms`}
              </Typography>
            )}
            <Box sx={{ display: "flex", gap: 1, mt: 0.5 }}>
              <Button size="small" href={a.url} download={`generated-${Date.now()}.png`} startIcon={<UploadIcon />}>
                Download
              </Button>
              {i === 0 && (
                <>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={() =>
                      setRefImages([{ assetId: a.assetId, name: `gen-${a.assetId}`, dataUrl: a.url }, ...refImages.slice(0, 2)])}
                  >
                    Use as reference
                  </Button>
                  <Button size="small" variant="outlined" startIcon={<BrushIcon />} onClick={() => openMaskEditorFor(a.url)}>
                    Paint Mask
                  </Button>
                </>
              )}
            </Box>
          </Box>
        ))}

        {/* Gallery strip */}
        <Box sx={{ overflow: "auto", flex: 1 }}>
          <GalleryStrip refreshKey={galleryRefresh} onSelect={(assetId, url) => setRefImages([{ assetId, dataUrl: url, name: `gallery-${assetId.slice(0, 6)}` }])} />
        </Box>
      </Box>

      {/* ====== Mask editor dialog (lazy-rendered) ====== */}
      {maskEditorOpen && maskSourceUrl && (
        <MaskEditorDialog
          open={maskEditorOpen}
          sourceUrl={maskSourceUrl}
          width={maskSourceDims.width}
          height={maskSourceDims.height}
          maskDilatePx={maskDilate}
          maskFeatherPx={maskFeather}
          onExport={onMaskExport}
          onCancel={() => setMaskEditorOpen(false)}
        />
      )}
    </Box>
  );
};

export default ImageStudio;
