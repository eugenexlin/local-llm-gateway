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
import CallSplitIcon from "@mui/icons-material/CallSplit";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import RevertWarningDialog from "./RevertWarningDialog";
import ImageAttachmentCard from "./ImageAttachmentCard";
import DocumentArtifactCard from "./DocumentArtifactCard";
import ToolCallCard from "./ToolCallCard";
import { exportContentAsFile } from "../../api/chatTurns";

interface ChatMessageProps {
  message: ChatMessageItem;
  isStreaming: boolean;
  index: number;
  isHighlighted?: boolean;
}

const ChatMessage: React.FC<ChatMessageProps> = ({
  message,
  isStreaming,
  index,
  isHighlighted,
}) => {
  const isUser = message.role === "user";
  const isStreamingResponse = !isUser && isStreaming;
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const thinkingRef = useRef<HTMLDivElement>(null);
  const { chatSettings, forkConversation, switchConversation } = useChat();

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
    if (isStreaming && message.thinking && thinkingRef.current) {
      thinkingRef.current.scrollTop = thinkingRef.current.scrollHeight;
    }
  }, [message.thinking, isStreaming]);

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
            wordBreak: "break-word",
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
          pre: ({ children }) => (
            <Box
              sx={{
                bgcolor: "color-mix(in oklab, currentColor 20%, transparent);",
                borderRadius: 1,
                p: 1.5,
                my: 1,
                position: "relative",
                overflow: "auto",
              }}
            >
              {children}
            </Box>
          ),
          code: ({ className, children, ...props }) => {
            const match = /language-(\w+)/.exec(className || "");
            const lang = match ? match[1] : "";
            const text = String(children).replace(/\n$/, "");

            if (lang) {
              return (
                <Box>
                  <Typography
                    variant="caption"
                    sx={{
                      position: "absolute",
                      top: 4,
                      right: 8,
                      textTransform: "uppercase",
                    }}
                  >
                    {lang}
                  </Typography>
                  <Box
                    component="pre"
                    sx={{
                      m: 0,
                      fontSize: "0.8125rem",
                      fontFamily:
                        '"Fira Code", "Cascadia Code", "Consolas", monospace',
                      lineHeight: 1.5,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    <code className={className} {...props}>
                      {text}
                    </code>
                  </Box>
                </Box>
              );
            }

            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
          p: ({ children }) => (
            <Typography
              variant="body2"
              sx={{
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                mb: 0.5,
              }}
            >
              {children}
            </Typography>
          ),
          table: ({ children }) => (
            <Box
              sx={{
                overflow: "auto",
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

  const renderThinking = (content: string) => {
    if (chatSettings.thinkingDisplayMode === "monospace") {
      return (
        <Box
          ref={thinkingRef}
          sx={{
            p: 1.5,
            fontSize: "0.8125rem",
            color: "primary.main",
            maxHeight: 300,
            overflow: "auto",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
            lineHeight: 1.5,
          }}
        >
          {content}
        </Box>
      );
    }

    return (
      <Box
        ref={thinkingRef}
        sx={{
          p: 1.5,
          fontSize: "0.8125rem",
          color: "primary.main",
          maxHeight: 300,
          overflow: "auto",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          lineHeight: 1.5,
        }}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeRaw, rehypeSanitize]}
          components={{
            p: ({ children }) => (
              <Typography
                variant="body2"
                sx={{
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  mb: 0.5,
                }}
              >
                {children}
              </Typography>
            ),
            code: ({ children }) => (
              <code
                style={{
                  fontFamily:
                    '"Fira Code", "Cascadia Code", "Consolas", monospace',
                  fontSize: "inherit",
                  backgroundColor: "rgba(139, 92, 246, 0.1)",
                  borderRadius: 0.5,
                  padding: 0.5,
                }}
              >
                {children}
              </code>
            ),
            pre: ({ children }) => (
              <Box
                sx={{
                  bgcolor: "rgba(139, 92, 246, 0.08)",
                  borderRadius: 1,
                  p: 1.5,
                  my: 0.5,
                  overflow: "auto",
                }}
              >
                {children}
              </Box>
            ),
          }}
        >
          {content}
        </ReactMarkdown>
      </Box>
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

  return (
    <Box
      sx={{
        display: "flex",
        justifyContent: isUser ? "flex-end" : "flex-start",
        mb: 1.5,
        position: "relative",
      }}
    >
      <Box
        sx={{
          maxWidth: "100%",
          minWidth: 40,
          position: "relative",
        }}
      >
        {chatSettings.showThinkingBlocks && !isUser && message.thinking && (
          <Box
            sx={{
              mb: 1,
              minWidth: "240px",
              borderRadius: "8px",
              bgcolor:
                "color-mix(in oklab, var(--mui-palette-primary-dark) 16%, var(--mui-palette-background-default))",
              overflow: "hidden",
              border: "1px solid var(--mui-palette-primary-main)",
            }}
          >
            <details open={!chatSettings.defaultThinkingCollapsed}>
              <summary
                style={{
                  cursor: "pointer",
                  fontSize: "0.8rem",
                  color: "var(--mui-palette-primary-main)",
                  fontWeight: 600,
                  listStyle: "none",
                  marginTop: "4px",
                  marginBottom: "4px",
                }}
              >
                <Box
                  component="span"
                  sx={{
                    marginLeft: 2,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 0.5,
                  }}
                >
                  <Box
                    sx={{
                      width: 8,
                      height: 8,
                      marginRight: 0.5,
                      borderRadius: "100%",
                      bgcolor: "primary.main",
                      display: "inline-block",
                    }}
                  />
                  Thinking
                </Box>
              </summary>
              {renderThinking(message.thinking)}
            </details>
          </Box>
        )}
        <Box
          sx={{
            py: 1,
            px: { xs: 1.5, sm: 2 },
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
          {!isUser && message.toolCalls && message.toolCalls.length > 0 && (
            <ToolCallCard toolCalls={message.toolCalls} />
          )}

          {renderContent(message.content)}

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
