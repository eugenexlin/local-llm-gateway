import React, { useRef, useEffect, useState } from "react";
import {
  Box,
  TextField,
  IconButton,
  Typography,
  Tooltip,
  Chip,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Menu,
  LinearProgress,
} from "@mui/material";
import SendIcon from "@mui/icons-material/Send";
import StopIcon from "@mui/icons-material/Stop";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import BrushIcon from "@mui/icons-material/Brush";
import { useChat } from "../../context/ChatContext";
import { sharedFrostGlassStyle, sharedGlassStyle } from "../../utils/styles";
import { formatTokenCount } from "../../utils/format";
import MaskEditorDialog from "../images/MaskEditorDialog";

interface ChatInputProps {
  onConversationListClick?: () => void;
  scrollToUserMessage: (direction: "next" | "prev") => void;
}

const ChatInput: React.FC<ChatInputProps> = (props: ChatInputProps) => {
  const {
    sendMessage,
    isLoading,
    selectedKeyId,
    inputContent,
    setInputContent,
    estimatedContextTokens,
    maxContextTokens,
    abortCurrentRequest,
    chatSettings,
    setChatSettings,
    availableModels,
    activeConversationId,
    generateImageInline,
    editImageInline,
    attachFileToConversation,
  } = useChat();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // ---- P4.4 attachments + quick actions ----
  const [attachments, setAttachments] = useState<
    Array<{ assetId: string; url: string; mimeType: string; width?: number | null; height?: number | null; name: string }>
  >([]);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [maskOpen, setMaskOpen] = useState(false);
  const [maskSource, setMaskSource] = useState<string | null>(null);
  const [maskPaintedBase64, setMaskPaintedBase64] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height =
        Math.min(textareaRef.current.scrollHeight, window.innerHeight / 3) +
        "px";
    }
  }, [inputContent]);

  const handleSubmit = async () => {
    if (!inputContent.trim() || isLoading) return;
    const message = inputContent.trim();
    setInputContent("");
    await sendMessage(message, attachments.length ? attachments : undefined);
    setAttachments([]);
  };

  // ---- P4.4 attach / generate / edit helpers ----
  const onFilesPicked = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    if (!activeConversationId) return;
    setUploading(true);
    try {
      for (const file of arr) {
        if (!file.type.startsWith("image/")) continue;
        const asset = await attachFileToConversation(file, activeConversationId);
        setAttachments((prev) => [...prev, { ...asset, name: file.name }]);
      }
    } finally {
      setUploading(false);
    }
  };

  const onPaste = async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.files;
    if (!items || items.length === 0) return;
    e.preventDefault();
    await onFilesPicked(items);
  };

  const onGenerateImage = async () => {
    if (!inputContent.trim() || !activeConversationId) return;
    try {
      await generateImageInline({ prompt: inputContent.trim(), conversationId: activeConversationId });
      setInputContent("");
    } catch (e) {
      console.error("generateImageInline failed", e);
    }
  };

  const onEditImage = async (maskBase64?: string | null) => {
    if (!inputContent.trim() || !activeConversationId || attachments.length === 0) return;
    try {
      await editImageInline({
        images: attachments.map((a) => a.assetId),
        mask: maskBase64 ?? undefined,
        prompt: inputContent.trim(),
        conversationId: activeConversationId,
      });
      setAttachments([]);
      setInputContent("");
    } catch (e) {
      console.error("editImageInline failed", e);
    }
  };

  const openMaskEditorFor = async (asset: { assetId: string; url: string }) => {
    try {
      // Fetch to get dimensions
      const img = new window.Image();
      img.onload = () => {
        setMaskSource(asset.url);
        setMaskPaintedBase64(null);
        setMaskOpen(true);
      };
      img.src = asset.url;
    } catch {
      // ignore
    }
  };

  const handleClear = () => {
    setInputContent("");
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
    if (e.key === "Escape" && isLoading) {
      e.preventDefault();
      abortCurrentRequest();
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputContent(e.target.value);
  };

  const hasContent = inputContent.trim().length > 0;
  const canSend = hasContent && !isLoading;

  const contextPct =
    estimatedContextTokens > 0 ? (estimatedContextTokens / maxContextTokens) * 100 : 0;
  const contextBgColor =
    contextPct > 90
      ? "rgba(239, 68, 68, 0.1)"
      : contextPct > 70
        ? "rgba(245, 158, 11, 0.1)"
        : "rgba(139, 92, 246, 0.1)";
  const contextColor =
    contextPct > 90 ? "#dc2626" : contextPct > 70 ? "#d97706" : "#8b5cf6";

  return (
    <Box
      sx={{
        ...sharedFrostGlassStyle,
        backdropFilter: "blur(12px)",
        position: "sticky",
        bottom: 0,
        borderRadius: "16px",
        display: "flex",
        flexDirection: "column",
        gap: 1,
        p: 1,
        boxShadow:
          "0px 0px 0px 1px color-mix(in oklab, var(--mui-palette-primary-contrastText) 40%, transparent)",
        "&:hover": {
          boxShadow:
            "0px 0px 3px 1px color-mix(in oklab, var(--mui-palette-primary-contrastText) 50%, transparent)",
        },
        "&:active": {
          boxShadow: "0px 0px 0px 2px var(--mui-palette-primary-light)",
        },
        "&:focus-within": {
          boxShadow: "0px 0px 0px 2px var(--mui-palette-primary-light)",
        },
      }}
      onClick={() => {
        textareaRef.current?.focus();
      }}
    >
      {!selectedKeyId && (
        <Typography
          variant="caption"
          sx={{
            display: "block",
            mb: 1,
            color: "#f59e0b",
            px: 1,
          }}
        >
          Select an API key to start chatting (popup will appear)
        </Typography>
      )}

      {/* P4.4 attachments thumbnails */}
      {attachments.length > 0 && (
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", p: 1 }}>
          {attachments.map((a, idx) => (
            <Box
              key={a.assetId}
              sx={{ position: "relative" }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={async (e) => {
                e.preventDefault();
                e.stopPropagation();
                const maskSrc = a.url;
                setMaskSource(maskSrc);
                setMaskPaintedBase64(null);
                setMaskOpen(true);
              }}
            >
              <Box component="img" src={a.url} loading="lazy" sx={{ height: 56, borderRadius: 1, border: "1px solid", borderColor: "divider", display: "block" }} />
              <IconButton size="small" onClick={() => setAttachments(attachments.filter((_, i) => i !== idx))} sx={{ position: "absolute", top: -6, right: -6, bgcolor: "rgba(0,0,0,.6)", color: "#fff" }}>
                <CloseIcon fontSize="inherit" />
              </IconButton>
            </Box>
          ))}
          <IconButton size="small" onClick={() => openMaskEditorFor(attachments[0])}>
            <BrushIcon fontSize="inherit" />
          </IconButton>
        </Box>
      )}
      {uploading && <LinearProgress />}

      <Box
        sx={{
          display: "flex",
          flexDirection: "row",
        }}
      >
        {/* Textarea */}
        <TextField
          fullWidth
          multiline
          maxRows={6}
          value={inputContent}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onPaste={onPaste as React.ClipboardEventHandler<HTMLDivElement>}
          inputRef={textareaRef}
          placeholder={
            selectedKeyId ? "Type a message..." : "Select an API key to chat"
          }
          disabled={!selectedKeyId}
          size="small"
          sx={{
            "& fieldset": { border: "none" },
          }}
        />
        {/* Clear button - top right of textarea area */}
        {hasContent && (
          <Box
            sx={{
              flex: 0,
            }}
          >
            <Tooltip title="Clear text">
              <IconButton
                sx={{
                  ...sharedGlassStyle,
                  width: 40,
                  height: 40,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleClear();
                }}
              >
                <CloseIcon />
              </IconButton>
            </Tooltip>
          </Box>
        )}
      </Box>

      <Box
        sx={{
          display: "flex",
          flexDirection: "row",
          position: "relative",
        }}
      >
        {/* Model selector + Plus button - bottom left */}

        <Box
          sx={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            gap: 0.5,
          }}
        >
          <Tooltip title="Attach / Generate image">
            <IconButton
              sx={{
                ...sharedGlassStyle,
                width: 40,
                height: 40,
              }}
              onClick={(e) => { e.stopPropagation(); setMenuAnchor(e.currentTarget as HTMLElement); }}
            >
              <AddIcon />
            </IconButton>
          </Tooltip>
          <input ref={fileInputRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={(e) => e.target.files && onFilesPicked(e.target.files)} />
          <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
            <MenuItem
              onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); setMenuAnchor(null); }}
              disabled={!activeConversationId}
            >
              Attach Image
            </MenuItem>
            <MenuItem
              onClick={(e) => { e.stopPropagation(); onGenerateImage().catch((err) => console.error(err)); setMenuAnchor(null); }}
              disabled={!activeConversationId || !inputContent.trim()}
            >
              Generate Image (Direct)
            </MenuItem>
            <MenuItem
              onClick={(e) => { e.stopPropagation(); if (attachments[0]) openMaskEditorFor(attachments[0]); setMenuAnchor(null); }}
              disabled={!activeConversationId || attachments.length === 0 || !inputContent.trim()}
            >
              Edit / Inpaint Attached
            </MenuItem>
          </Menu>

          {availableModels.length > 1 && (
            <FormControl size="small" sx={{ minWidth: 120, marginLeft: "4px" }}>
              <InputLabel>Model</InputLabel>
              <Select
                value={chatSettings.selectedModel}
                label="Model"
                onChange={(e) =>
                  setChatSettings({ selectedModel: e.target.value })
                }
                onClick={(e) => e.stopPropagation()}
              >
                {availableModels.map((model) => (
                  <MenuItem key={model.name} value={model.name}>
                    {model.displayName || model.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
          {/* Context chip - left of send button */}
          {estimatedContextTokens > 0 && (
            <Chip
              label={`${formatTokenCount(estimatedContextTokens)} / ${formatTokenCount(maxContextTokens)}`}
              size="small"
              sx={{
                bgcolor: contextBgColor,
                color: contextColor,
                fontSize: "0.625rem",
                height: 22,
                fontWeight: 600,
                letterSpacing: 0.02,
              }}
              title={`Estimated context: ${estimatedContextTokens} tokens (of ${formatTokenCount(maxContextTokens)} max)`}
            />
          )}
        </Box>

        {/* Send/Abort button - bottom right */}
        <Box
          sx={{
            bottom: 8,
            right: 8,
          }}
        >
          <Tooltip title={isLoading ? "Stop generating" : "Send message"}>
            <IconButton
              sx={{
                ...sharedGlassStyle,
                width: 40,
                height: 40,
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (isLoading) {
                  abortCurrentRequest();
                } else {
                  handleSubmit();
                }
              }}
            >
              {isLoading ? <StopIcon /> : <SendIcon />}
            </IconButton>
          </Tooltip>
        </Box>
      </Box>
      {/* P4.4 mask editor for attached images */}
      {maskSource && (
        <MaskEditorDialog
          open={maskOpen}
          sourceUrl={maskSource}
          width={512}
          height={512}
          onExport={(blob, meta) => {
            const reader = new FileReader();
            reader.onloadend = () => setMaskPaintedBase64(reader.result as string);
            reader.readAsDataURL(blob);
            setMaskOpen(false);
            void meta;
            onEditImage(maskPaintedBase64 ?? undefined).catch((e) => console.error(e));
          }}
          onCancel={() => setMaskOpen(false)}
        />
      )}
    </Box>
  );
};

export default ChatInput;
