import React, { useRef, useEffect, useState } from "react";
import {
  Box,
  Chip,
  Typography,
  IconButton,
  Tooltip,
  Menu,
  MenuItem,
  useTheme,
} from "@mui/material";
import MenuBookIcon from "@mui/icons-material/MenuBook";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import HistoryIcon from "@mui/icons-material/History";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { ChatMessageItem, useChat } from "../../context/ChatContext";
import ChatDots from "./ChatDots";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DownloadIcon from "@mui/icons-material/Download";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import ReplayIcon from "@mui/icons-material/Replay";
import CallSplitIcon from "@mui/icons-material/CallSplit";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import RevertWarningDialog from "./RevertWarningDialog";
import ImageAttachmentCard from "./ImageAttachmentCard";
import DocumentArtifactCard from "./DocumentArtifactCard";
import ToolCallCard from "./ToolCallCard";
import ThinkingBlock from "./ThinkingBlock";
import CodeBlock from "./CodeBlock";
import { exportContentAsFile } from "../../api/chatTurns";
import { resolveRenderableBlocks } from "../../utils/messageBlocks";

interface ChatMessageProps {
  message: ChatMessageItem;
  isStreaming: boolean;
  isLastAssistant?: boolean;
  index: number;
  isHighlighted?: boolean;
}

const ChatMessage: React.FC<ChatMessageProps> = ({
  message,
  isStreaming,
  isLastAssistant = false,
  index,
  isHighlighted,
}) => {
  const isUser = message.role === "user";
  const isStreamingResponse = !isUser && isStreaming;
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const {
    activeConversation,
    chatSettings,
    isLoading,
    forkConversation,
    regenerateLastResponse,
    switchConversation,
  } = useChat();

  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [exportAnchorEl, setExportAnchorEl] = useState<HTMLElement | null>(null);
  const [showRevertDialog, setShowRevertDialog] = useState(false);
  const [showTokenView, setShowTokenView] = useState<"prompt" | "completion">(
    "completion",
  );
  const [liveElapsed, setLiveElapsed] = useState(0);
  const theme = useTheme();

  const [activateHighlight, setActivateHighlight] = useState<boolean>(false);

  const triggerHighlightAction = isHighlighted && !activateHighlight;
  if (triggerHighlightAction) {
    setTimeout(() => {
      setActivateHighlight(true);
    }, 100);
  }
  const resetHighlightAction = !isHighlighted && activateHighlight;
  if (resetHighlightAction) {
    setActivateHighlight(false);
  }

  useEffect(() => {
    if (!isStreaming || !message.streamStartMs) return;
    const interval = setInterval(() => {
      setLiveElapsed((Date.now() - message.streamStartMs!) / 1000);
    }, 250);
    return () => clearInterval(interval);
  }, [isStreaming, message.streamStartMs]);

  const handleActionClick = (event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget);
  };

  const handleCloseMenu = () => {
    setAnchorEl(null);
  };

  const handleCopy = async () => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(message.content);
    } else {
      const textarea = document.createElement("textarea");
      textarea.value = message.content;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }
    handleCloseMenu();
  };

  const handleRevertClick = () => {
    handleCloseMenu();
    setShowRevertDialog(true);
  };

  const handleForkClick = () => {
    handleCloseMenu();
    forkConversation(index);
  };

  const handleRegenerateClick = () => {
    handleCloseMenu();
    void regenerateLastResponse();
  };

  const handleExportMessage = async (
    format: "docx" | "pdf" | "xlsx" | "md" | "txt",
  ) => {
    setExportAnchorEl(null);
    handleCloseMenu();
    if (!message.content.trim()) return;
    try {
      await exportContentAsFile({
        content: message.content,
        format,
        filename: `response-${index + 1}`,
      });
    } catch (err) {
      console.error("Failed to export message:", err);
    }
  };

  const handleRevertDialogClose = () => {
    setShowRevertDialog(false);
  };

  const formatTokenStat = (
    tokens: number,
    seconds: number | undefined,
    isLive = false,
  ) => {
    const elapsed = isLive && liveElapsed > 0 ? liveElapsed : seconds;
    const tps = elapsed && elapsed > 0 ? (tokens / elapsed).toFixed(1) : "—";
    const sec = elapsed !== undefined ? `${elapsed.toFixed(1)}` : "—";
    return `${tokens} tokens · ${sec}s · ${tps} t/s`;
  };

  const isMobile =
    theme.breakpoints.values.sm > 0 &&
    window.innerWidth < theme.breakpoints.values.sm;

  const subMenuBarColor =
    "color-mix(in oklab, var(--mui-palette-text-primary) 50%, var(--mui-palette-background-paper))";

  const renderContent = (content: string) => {
    if (chatSettings.displayMode === "monospace") {
      return (
        <Box
          sx={{
            fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
            fontSize: "0.8125rem",
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            wordBreak: "break-word",
            maxWidth: "100%",
            minWidth: 0,
          }}
        >
          {content}
        </Box>
      );
    }

    return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          pre: ({ children }) => {
            const extractText = (node: React.ReactNode): string => {
              if (typeof node === "string" || typeof node === "number") {
                return String(node);
              }
              if (Array.isArray(node)) {
                return node.map(extractText).join("");
              }
              if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
                return extractText(node.props.children);
              }
              return "";
            };
            const child = React.Children.toArray(children)[0];
            if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(child)) {
              const match = /language-([\w-]+)/.exec(child.props.className || "");
              const lang = match ? match[1] : "";
              const text = extractText(child.props.children).replace(/\n$/, "");
              return (
                <CodeBlock
                  code={text}
                  language={lang}
                  isStreaming={isStreamingResponse}
                />
              );
            }
            return (
              <CodeBlock
                code={extractText(children).replace(/\n$/, "")}
                isStreaming={isStreamingResponse}
              />
            );
          },
          code: ({ className, children, ...props }) => (
            <code
              className={className}
              style={{
                display: "inline",
                padding: "1px 5px",
                fontSize: "0.85em",
                borderRadius: 4,
                maxWidth: "100%",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
                whiteSpace: "pre-wrap",
              }}
              {...props}
            >
              {children}
            </code>
          ),
          p: ({ children }) => (
            <Typography
              variant="body2"
              sx={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
                mb: 0.5,
                maxWidth: "100%",
              }}
            >
              {children}
            </Typography>
          ),
          table: ({ children }) => (
            <Box
              sx={{
                overflowX: "auto",
                maxWidth: "100%",
                minWidth: 0,
                my: 1,
                border: "1px solid var(--mui-palette-divider)",
                borderRadius: 1,
              }}
            >
              <table
                style={{
                  borderCollapse: "collapse",
                  width: "100%",
                  fontSize: "0.8125rem",
                }}
              >
                {children}
              </table>
            </Box>
          ),
          th: ({ children }) => (
            <th
              style={{
                padding: "6px 12px",
                border: "1px solid var(--mui-palette-divider)",
                backgroundColor:
                  "color-mix(in oklab, var(--mui-palette-text-primary) 8%, var(--mui-palette-background-paper))",
                fontWeight: 600,
                textAlign: "left",
                color: "var(--mui-palette-text-primary)",
              }}
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td
              style={{
                padding: "6px 12px",
                border: "1px solid var(--mui-palette-divider)",
                fontSize: "0.8125rem",
                color: "var(--mui-palette-text-primary)",
              }}
            >
              {children}
            </td>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    );
  };

  const vertButton = (
    <Box
      sx={{
        display: { xs: "flex", sm: "none" },
        alignItems: "center",
      }}
    >
      <Tooltip title="Actions">
        <IconButton
          size="small"
          onClick={handleActionClick}
          sx={{
            color: subMenuBarColor,
            p: 0.5,
            "&:hover": { bgcolor: "rgba(0,0,0,0.04)" },
          }}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );

  const timestampBlock = (timestamp: string) => (
    <Typography variant="caption">{timestamp}</Typography>
  );
  const actionButtons = (
    <Box
      sx={{
        display: { xs: "none", sm: "flex" },
        alignItems: "center",
        gap: 0.25,
      }}
    >
      <Tooltip title="Copy">
        <IconButton
          size="small"
          onClick={handleCopy}
          sx={{
            color: subMenuBarColor,
            "&:hover": { bgcolor: "rgba(0,0,0,0.04)" },
          }}
        >
          <ContentCopyIcon fontSize="inherit" />
        </IconButton>
      </Tooltip>
      {!isUser && isLastAssistant && !isLoading && (
        <Tooltip title="Regenerate response">
          <IconButton
            size="small"
            onClick={handleRegenerateClick}
            sx={{
              color: subMenuBarColor,
              "&:hover": { bgcolor: "rgba(0,0,0,0.04)" },
            }}
          >
            <ReplayIcon fontSize="inherit" />
          </IconButton>
        </Tooltip>
      )}
      {!isUser && (
        <Tooltip title="Fork">
          <IconButton
            size="small"
            onClick={handleForkClick}
            sx={{
              color: subMenuBarColor,
              "&:hover": { bgcolor: "rgba(0,0,0,0.04)" },
            }}
          >
            <CallSplitIcon fontSize="inherit" />
          </IconButton>
        </Tooltip>
      )}
      {!isUser && message.content.trim().length > 0 && (
        <Tooltip title="Export as file">
          <IconButton
            size="small"
            onClick={(e) => {
              e.stopPropagation();
              setExportAnchorEl(e.currentTarget);
            }}
            sx={{
              color: subMenuBarColor,
              "&:hover": { bgcolor: "rgba(0,0,0,0.04)" },
            }}
          >
            <DownloadIcon fontSize="inherit" />
          </IconButton>
        </Tooltip>
      )}
      {isUser && (
        <Tooltip title="Revert">
          <IconButton
            size="small"
            onClick={handleRevertClick}
            sx={{
              color: subMenuBarColor,
              "&:hover": { bgcolor: "rgba(0,0,0,0.04)" },
            }}
          >
            <RestartAltIcon fontSize="inherit" />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );

  const timestamp = new Date(message.timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

  if (message.role === "system") {
    return (
      <Box
        sx={{
          display: "flex",
          justifyContent: "center",
          my: 1.5,
          px: 2,
        }}
      >
        <Box
          sx={{
            px: 2,
            py: 0.75,
            borderRadius: 2,
            border: "1px dashed",
            borderColor: "divider",
            bgcolor: "action.hover",
            maxWidth: "85%",
            textAlign: "center",
          }}
        >
          <Typography variant="caption" color="text.secondary">
            {message.content}
          </Typography>
        </Box>
      </Box>
    );
  }

  const assistantBlocks = !isUser
    ? resolveRenderableBlocks(message, chatSettings.showThinkingBlocks)
    : [];
  const rawLastBlock =
    message.blocks && message.blocks.length > 0
      ? message.blocks[message.blocks.length - 1]
      : null;

  return (
    <Box
      sx={{
        display: "flex",
        justifyContent: isUser ? "flex-end" : "flex-start",
        mb: 1.5,
        position: "relative",
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      <Box
        sx={{
          maxWidth: "100%",
          minWidth: 0,
          width: isUser ? undefined : "100%",
          position: "relative",
        }}
      >
        <Box
          sx={{
            py: 1,
            px: { xs: 1.5, sm: 2 },
            minWidth: 0,
            maxWidth: "100%",
            borderRadius: isUser
              ? { xs: "16px 16px 4px 16px", sm: "16px 16px 4px 16px" }
              : { xs: "16px 16px 16px 4px", sm: "16px 16px 16px 4px" },
            bgcolor: isUser ? "primary.main" : "transparent",
            color: isUser
              ? "white"
              : "color-mix(in oklab, currentColor 80%, transparent)",
            transition: "box-shadow 1s ease-out, filter 1s ease-out",
            ...(triggerHighlightAction
              ? {
                  boxShadow: `0px 0px 6px 2px ${theme.palette.secondary.main}, inset 0px 0px 4px 2px ${theme.palette.background.default}`,
                  filter: "brightness(140%)",
                  transition: "unset",
                }
              : {}),
          }}
        >
          {isUser ? (
            renderContent(message.content)
          ) : (
            assistantBlocks.map((block, blockIdx) => {
              if (block.type === "thinking") {
                const isActiveThinking =
                  isStreaming &&
                  (rawLastBlock
                    ? rawLastBlock.id === block.id
                    : blockIdx === assistantBlocks.length - 1);
                return (
                  <ThinkingBlock
                    key={block.id}
                    content={block.content}
                    isStreaming={isActiveThinking}
                    displayMode={chatSettings.thinkingDisplayMode}
                    defaultCollapsed={chatSettings.defaultThinkingCollapsed}
                    resetKey={`${activeConversation?.id ?? ""}-${index}-${block.id}`}
                  />
                );
              }
              if (block.type === "tool_group") {
                return (
                  <ToolCallCard
                    key={block.id}
                    toolCalls={block.toolCalls}
                  />
                );
              }
              return (
                <Box key={block.id} sx={{ minWidth: 0, maxWidth: "100%" }}>
                  {renderContent(block.content)}
                </Box>
              );
            })
          )}

          {isUser && message.documents && message.documents.length > 0 && (
            <DocumentArtifactCard documents={message.documents} variant="upload" />
          )}

          {isUser && message.referencedChats && message.referencedChats.length > 0 && (
            <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", mt: 0.75 }}>
              {message.referencedChats.map((ref) => (
                <Chip
                  key={ref.id}
                  icon={<HistoryIcon sx={{ fontSize: 14, color: "inherit !important" }} />}
                  label={`Past chat: ${ref.title}`}
                  size="small"
                  onClick={() => switchConversation(ref.id)}
                  sx={{
                    height: 22,
                    fontSize: "0.7rem",
                    bgcolor: "rgba(255,255,255,0.16)",
                    color: "inherit",
                    cursor: "pointer",
                  }}
                />
              ))}
            </Box>
          )}

          {!isUser && message.artifacts && message.artifacts.length > 0 && (
            <DocumentArtifactCard documents={message.artifacts} variant="artifact" />
          )}

          {message.attachments && message.attachments.length > 0 && (
            <ImageAttachmentCard attachments={message.attachments} variant={isUser ? "inline" : "artifact"} />
          )}

          {isStreamingResponse && <ChatDots />}
        </Box>

        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: isUser ? "right" : "left",
            gap: 0.5,
            mt: 0.5,
            color: subMenuBarColor,
            px: 0.5,
          }}
        >
          {isUser ? (
            <>
              {/* User message: timestamp first, then buttons on the right */}
              {timestampBlock(timestamp)}
              {actionButtons}
              {vertButton}
            </>
          ) : (
            <>
              {/* Assistant message: buttons on the left, then timestamp */}

              {actionButtons}
              {vertButton}
              {timestampBlock(timestamp)}
              {message.completionTokens !== undefined &&
                message.completionTokens > 0 && (
                  <>
                    {isMobile ? (
                      <Box
                        sx={{ display: "flex", alignItems: "center", gap: 0.5 }}
                      >
                        <Box
                          sx={{
                            display: "inline-flex",
                            bgcolor:
                              "color-mix(in oklab, var(--mui-palette-common-onBackground) 10%, transparent)",
                            borderRadius: "8px",
                            boxShadow: "inset 1px 1px 2px rgba(0,0,0,0.4)",
                            p: "2px",
                          }}
                        >
                          <Tooltip title="Prompt Tokens">
                            <IconButton
                              size="small"
                              onClick={() => setShowTokenView("prompt")}
                              sx={{
                                bgcolor:
                                  showTokenView === "prompt"
                                    ? "var(--mui-palette-background-default)"
                                    : "transparent",
                                color:
                                  showTokenView === "prompt"
                                    ? "#8b5cf6"
                                    : "rgba(127,127,127,0.8)",
                                boxShadow:
                                  showTokenView === "prompt"
                                    ? "1px 1px 2px rgba(0,0,0,0.4)"
                                    : "transparent",
                                borderRadius: "6px",
                                p: 0.35,
                                minWidth: 22,
                                "&:hover": {
                                  bgcolor:
                                    showTokenView === "prompt"
                                      ? "var(--mui-palette-background-paper)"
                                      : "rgba(255,255,255,0.04)",
                                },
                              }}
                            >
                              <MenuBookIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Completion Tokens">
                            <IconButton
                              size="small"
                              onClick={() => setShowTokenView("completion")}
                              sx={{
                                bgcolor:
                                  showTokenView === "completion"
                                    ? "var(--mui-palette-background-default)"
                                    : "transparent",
                                color:
                                  showTokenView === "completion"
                                    ? "#8b5cf6"
                                    : "rgba(127,127,127,0.8)",
                                boxShadow:
                                  showTokenView === "completion"
                                    ? "1px 1px 2px rgba(0,0,0,0.4)"
                                    : "transparent",
                                borderRadius: "6px",
                                p: 0.35,
                                minWidth: 22,
                                "&:hover": {
                                  bgcolor:
                                    showTokenView === "completion"
                                      ? "var(--mui-palette-background-paper)"
                                      : "rgba(255,255,255,0.04)",
                                },
                              }}
                            >
                              <AutoAwesomeIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </Box>
                        <Typography
                          variant="caption"
                          sx={{ color: subMenuBarColor }}
                        >
                          {showTokenView === "prompt"
                            ? formatTokenStat(
                                message.promptTokens ?? 0,
                                message.promptSeconds,
                              )
                            : formatTokenStat(
                                message.completionTokens ?? 0,
                                message.completionSeconds,
                                isStreaming,
                              )}
                        </Typography>
                      </Box>
                    ) : (
                      <Typography
                        variant="caption"
                        sx={{
                          color: subMenuBarColor,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "8px",
                          marginLeft: "8px",
                        }}
                      >
                        <Tooltip title="Prompt Tokens">
                          <MenuBookIcon
                            fontSize="small"
                            sx={{ color: subMenuBarColor }}
                          />
                        </Tooltip>

                        {formatTokenStat(
                          message.promptTokens ?? 0,
                          message.promptSeconds,
                        )}
                        <Tooltip title="Completion Tokens">
                          <AutoAwesomeIcon
                            fontSize="small"
                            sx={{ color: subMenuBarColor }}
                          />
                        </Tooltip>
                        {formatTokenStat(
                          message.completionTokens ?? 0,
                          message.completionSeconds,
                          isStreaming,
                        )}
                      </Typography>
                    )}
                  </>
                )}
            </>
          )}
        </Box>
      </Box>

      <div ref={messagesEndRef} />

      {/* Mobile menu */}
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={handleCloseMenu}
        onClick={(e) => e.stopPropagation()}
      >
        <MenuItem onClick={handleCopy}>
          <ContentCopyIcon fontSize="small" sx={{ mr: 1 }} />
          Copy
        </MenuItem>
        {!isUser && isLastAssistant && !isLoading && (
          <MenuItem onClick={handleRegenerateClick}>
            <ReplayIcon fontSize="small" sx={{ mr: 1 }} />
            Regenerate
          </MenuItem>
        )}
        {!isUser && (
          <MenuItem onClick={handleForkClick}>
            <CallSplitIcon fontSize="small" sx={{ mr: 1 }} />
            Fork
          </MenuItem>
        )}
        {!isUser && message.content.trim().length > 0 && (
          <MenuItem
            onClick={(e) => {
              setExportAnchorEl(e.currentTarget);
            }}
          >
            <DownloadIcon fontSize="small" sx={{ mr: 1 }} />
            Export as...
          </MenuItem>
        )}
        {isUser && (
          <MenuItem onClick={handleRevertClick}>
            <RestartAltIcon fontSize="small" sx={{ mr: 1 }} />
            Revert
          </MenuItem>
        )}
      </Menu>

      <Menu
        anchorEl={exportAnchorEl}
        open={Boolean(exportAnchorEl)}
        onClose={() => setExportAnchorEl(null)}
        onClick={(e) => e.stopPropagation()}
      >
        <MenuItem onClick={() => void handleExportMessage("docx")}>
          Word (.docx)
        </MenuItem>
        <MenuItem onClick={() => void handleExportMessage("pdf")}>
          PDF (.pdf)
        </MenuItem>
        <MenuItem onClick={() => void handleExportMessage("xlsx")}>
          Excel (.xlsx)
        </MenuItem>
        <MenuItem onClick={() => void handleExportMessage("md")}>
          Markdown (.md)
        </MenuItem>
        <MenuItem onClick={() => void handleExportMessage("txt")}>
          Plain Text (.txt)
        </MenuItem>
      </Menu>

      <RevertWarningDialog
        open={showRevertDialog}
        onClose={handleRevertDialogClose}
        messageContent={message.content}
        messageIndex={index}
      />
    </Box>
  );
};

export default ChatMessage;
