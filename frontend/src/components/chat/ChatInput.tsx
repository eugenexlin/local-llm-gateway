import React, { useRef, useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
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
import DescriptionIcon from "@mui/icons-material/Description";
import HistoryIcon from "@mui/icons-material/History";
import { useChat } from "../../context/ChatContext";
import type {
  DocumentArtifactSummary,
  ReferencedConversationSummary,
} from "../../types/chat";
import { sharedFrostGlassStyle, sharedGlassStyle } from "../../utils/styles";
import { formatTokenCount } from "../../utils/format";
import MaskEditorScreen from "../images/MaskEditorScreen";
import ReferenceChatDialog from "./ReferenceChatDialog";

const ACCEPTED_DOCUMENT_EXTENSIONS =
  ".pdf,.docx,.xlsx,.csv,.tsv,.txt,.md,.markdown,.json,.html,.htm,.xml,.yaml,.yml,.toml,.ini,.log,.ts,.tsx,.js,.jsx,.py,.rs,.go,.cpp,.c,.h,.hpp,.sql,.sh,.css";

interface ChatInputProps {
  onConversationListClick?: () => void;
  scrollToUserMessage: (direction: "next" | "prev") => void;
}

const ChatInput: React.FC<ChatInputProps> = (_props: ChatInputProps) => {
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
    conversations,
    activeConversationId,
    compactActiveConversation,
    resetActiveContext,
    generateImageInline,
    editImageInline,
    attachFileToConversation,
    uploadDocumentToConversation,
  } = useChat();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);

  // ---- P4.4 / Phase 2, 3 & 4 attachments + quick actions ----
  const [attachments, setAttachments] = useState<
    Array<{ assetId: string; url: string; mimeType: string; width?: number | null; height?: number | null; name: string }>
  >([]);
  const [documents, setDocuments] = useState<DocumentArtifactSummary[]>([]);
  const [referencedChats, setReferencedChats] = useState<
    ReferencedConversationSummary[]
  >([]);
  const [refDialogOpen, setRefDialogOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [contextMenuAnchor, setContextMenuAnchor] = useState<HTMLElement | null>(null);
  const [contextNotice, setContextNotice] = useState<string | null>(null);
  const [maskOpen, setMaskOpen] = useState(false);
  const [maskSource, setMaskSource] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const selectedModelMeta = availableModels.find(
    (m) => m.name === chatSettings.selectedModel,
  );
  const visionModelAlternative = availableModels.find(
    (m) => m.supportsVision === true && m.name !== chatSettings.selectedModel,
  );
  const isTextOnlyBlocked =
    attachments.length > 0 && selectedModelMeta?.supportsVision === false;

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height =
        Math.min(textareaRef.current.scrollHeight, window.innerHeight / 3) +
        "px";
    }
  }, [inputContent]);

  const handleSubmit = async () => {
    const hasText = inputContent.trim().length > 0;
    const hasFiles = attachments.length > 0;
    const hasDocs = documents.length > 0;
    const hasRefs = referencedChats.length > 0;
    if ((!hasText && !hasFiles && !hasDocs && !hasRefs) || isLoading || isTextOnlyBlocked) return;
    const message = inputContent.trim();
    const toSendImages = attachments.length ? [...attachments] : undefined;
    const toSendDocs = documents.length ? [...documents] : undefined;
    const toSendRefs = referencedChats.length ? [...referencedChats] : undefined;
    setInputContent("");
    setAttachments([]);
    setDocuments([]);
    setReferencedChats([]);
    setUploadError(null);
    await sendMessage(message, toSendImages, toSendDocs, toSendRefs);
  };

  // ---- P4.4 / Phase 2 & 3 attach / upload / generate / edit helpers ----
  const onFilesPicked = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    setUploadError(null);
    setUploading(true);
    try {
      for (const file of arr) {
        if (file.type.startsWith("image/")) {
          const asset = await attachFileToConversation(
            file,
            activeConversationId || undefined,
          );
          setAttachments((prev) => [...prev, { ...asset, name: file.name }]);
        } else {
          const doc = await uploadDocumentToConversation(
            file,
            activeConversationId || undefined,
          );
          setDocuments((prev) => [...prev, doc]);
        }
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : "Failed to upload file",
      );
    } finally {
      setUploading(false);
    }
  };

  const onDragOverBox = (e: React.DragEvent) => {
    if (Array.from(e.dataTransfer.types || []).includes("Files")) {
      e.preventDefault();
      setIsDraggingFiles(true);
    }
  };

  const onDragLeaveBox = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDraggingFiles(false);
    }
  };

  const onDropBox = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await onFilesPicked(e.dataTransfer.files);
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
  const canSend =
    (hasContent ||
      attachments.length > 0 ||
      documents.length > 0 ||
      referencedChats.length > 0) &&
    !isLoading &&
    !uploading &&
    !isTextOnlyBlocked;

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
        boxShadow: isDraggingFiles
          ? "0px 0px 0px 2px var(--mui-palette-primary-main)"
          : "0px 0px 0px 1px color-mix(in oklab, var(--mui-palette-primary-contrastText) 40%, transparent)",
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
      onDragOver={onDragOverBox}
      onDragLeave={onDragLeaveBox}
      onDrop={onDropBox}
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
      {/* Phase 3 document upload chips */}
      {documents.length > 0 && (
        <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", px: 1, pt: 0.5 }}>
          {documents.map((doc, idx) => {
            const isScanned = doc.metadata?.isScannedPdf === true;
            return (
              <Chip
                key={doc.id}
                icon={<DescriptionIcon fontSize="small" />}
                label={`${doc.filename} (${doc.format.toUpperCase()} · ~${formatTokenCount(doc.estimatedTokens)} tok${isScanned ? " · scanned" : ""})`}
                color={isScanned ? "warning" : "default"}
                variant="outlined"
                size="small"
                onDelete={() =>
                  setDocuments((prev) => prev.filter((_, i) => i !== idx))
                }
                sx={{ maxWidth: 320 }}
              />
            );
          })}
        </Box>
      )}
      {/* Phase 4 referenced past conversation chips */}
      {referencedChats.length > 0 && (
        <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", px: 1, pt: 0.5 }}>
          {referencedChats.map((ref, idx) => (
            <Chip
              key={ref.id}
              icon={<HistoryIcon fontSize="small" />}
              label={`Past chat: ${ref.title}`}
              color="secondary"
              variant="outlined"
              size="small"
              onDelete={() =>
                setReferencedChats((prev) => prev.filter((_, i) => i !== idx))
              }
              sx={{ maxWidth: 320 }}
            />
          ))}
        </Box>
      )}
      {isTextOnlyBlocked && (
        <Alert
          severity="warning"
          sx={{ py: 0.25, px: 1.5, fontSize: "0.75rem", alignItems: "center" }}
          action={
            visionModelAlternative ? (
              <Button
                size="small"
                color="inherit"
                onClick={(e) => {
                  e.stopPropagation();
                  setChatSettings({ selectedModel: visionModelAlternative.name });
                }}
              >
                Switch to {visionModelAlternative.displayName || visionModelAlternative.name}
              </Button>
            ) : undefined
          }
        >
          {selectedModelMeta?.displayName || chatSettings.selectedModel} is marked
          text-only and cannot read attached images.
        </Alert>
      )}
      {uploadError && (
        <Alert
          severity="error"
          onClose={() => setUploadError(null)}
          sx={{ py: 0.25, px: 1.5, fontSize: "0.75rem" }}
        >
          {uploadError}
        </Alert>
      )}
      {contextNotice && (
        <Alert
          severity="info"
          onClose={() => setContextNotice(null)}
          sx={{ py: 0.25, px: 1.5, fontSize: "0.75rem" }}
        >
          {contextNotice}
        </Alert>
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
          <Tooltip title="Attach document / image">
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
          <input ref={fileInputRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={(e) => { if (e.target.files) { void onFilesPicked(e.target.files); e.target.value = ""; } }} />
          <input ref={docInputRef} type="file" accept={ACCEPTED_DOCUMENT_EXTENSIONS} multiple style={{ display: "none" }} onChange={(e) => { if (e.target.files) { void onFilesPicked(e.target.files); e.target.value = ""; } }} />
          <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
            <MenuItem
              onClick={(e) => { e.stopPropagation(); docInputRef.current?.click(); setMenuAnchor(null); }}
              disabled={!selectedKeyId}
            >
              Attach Document (PDF, DOCX, XLSX, CSV, Text)
            </MenuItem>
            <MenuItem
              onClick={(e) => { e.stopPropagation(); setRefDialogOpen(true); setMenuAnchor(null); }}
              disabled={!selectedKeyId}
            >
              Reference Past Chat
            </MenuItem>
            <MenuItem
              onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); setMenuAnchor(null); }}
              disabled={!selectedKeyId}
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
                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, width: "100%" }}>
                      <span>{model.displayName || model.name}</span>
                      {model.supportsVision === true && (
                        <Chip
                          label="Vision"
                          size="small"
                          color="primary"
                          variant="outlined"
                          sx={{ height: 18, fontSize: "0.625rem", ml: "auto" }}
                        />
                      )}
                    </Box>
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
          {/* Context chip - clickable for Compact / Reset Context */}
          {estimatedContextTokens > 0 && (
            <>
              <Tooltip title="Click to compact or reset model context">
                <Chip
                  label={`${formatTokenCount(estimatedContextTokens)} / ${formatTokenCount(maxContextTokens)}`}
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation();
                    setContextMenuAnchor(e.currentTarget);
                  }}
                  sx={{
                    bgcolor: contextBgColor,
                    color: contextColor,
                    fontSize: "0.625rem",
                    height: 22,
                    fontWeight: 600,
                    letterSpacing: 0.02,
                    cursor: "pointer",
                  }}
                />
              </Tooltip>
              <Menu
                anchorEl={contextMenuAnchor}
                open={Boolean(contextMenuAnchor)}
                onClose={() => setContextMenuAnchor(null)}
                onClick={(e) => e.stopPropagation()}
              >
                <MenuItem disabled sx={{ fontSize: "0.75rem", opacity: 0.8 }}>
                  Context: {formatTokenCount(estimatedContextTokens)} / {formatTokenCount(maxContextTokens)} ({Math.round(contextPct)}%)
                </MenuItem>
                <MenuItem
                  disabled={!activeConversationId || isLoading}
                  onClick={async () => {
                    setContextMenuAnchor(null);
                    const res = await compactActiveConversation();
                    if (res && !res.compacted && res.reason) {
                      setContextNotice(res.reason);
                    }
                  }}
                  sx={{ fontSize: "0.8125rem" }}
                >
                  Compact Context (keep visible history)
                </MenuItem>
                <MenuItem
                  disabled={!activeConversationId || isLoading}
                  onClick={async () => {
                    setContextMenuAnchor(null);
                    await resetActiveContext();
                  }}
                  sx={{ fontSize: "0.8125rem" }}
                >
                  Reset Context (start fresh from here)
                </MenuItem>
              </Menu>
            </>
          )}
        </Box>

        {/* Send/Abort button - bottom right */}
        <Box
          sx={{
            bottom: 8,
            right: 8,
          }}
        >
          <Tooltip title={isLoading ? "Stop generating" : isTextOnlyBlocked ? "Selected model is text-only" : "Send message"}>
            <span>
              <IconButton
                disabled={!isLoading && !canSend}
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
            </span>
          </Tooltip>
        </Box>
      </Box>
      <ReferenceChatDialog
        open={refDialogOpen}
        onClose={() => setRefDialogOpen(false)}
        conversations={conversations}
        activeConversationId={activeConversationId}
        selected={referencedChats}
        onConfirm={setReferencedChats}
      />
      {/* P4.4 mask editor for attached images */}
      {maskSource && maskOpen && (
        <MaskEditorScreen
          open={maskOpen}
          overlay
          sourceUrl={maskSource}
          sourceDataUrl={maskSource.startsWith("data:") ? maskSource : undefined}
          width={512}
          height={512}
          onExport={(blob, meta) => {
            void meta;
            const reader = new FileReader();
            reader.onloadend = () => {
              const maskData = typeof reader.result === "string" ? reader.result : undefined;
              setMaskOpen(false);
              onEditImage(maskData).catch((e) => console.error(e));
            };
            reader.readAsDataURL(blob);
          }}
          onCancel={() => setMaskOpen(false)}
        />
      )}
    </Box>
  );
};

export default ChatInput;
