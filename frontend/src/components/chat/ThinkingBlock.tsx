import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Box, Typography } from "@mui/material";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { useStickyScroll } from "../../hooks/useStickyScroll";

interface ThinkingBlockProps {
  content: string;
  isStreaming: boolean;
  displayMode: "markdown" | "monospace";
  defaultCollapsed: boolean;
  /** Resets sticky-scroll pin state when a reused list slot switches messages. */
  resetKey: string | number;
}

const ThinkingBlock: React.FC<ThinkingBlockProps> = ({
  content,
  isStreaming,
  displayMode,
  defaultCollapsed,
  resetKey,
}) => {
  const { containerRef, scrollToBottomIfPinned, resetPinState } =
    useStickyScroll({
      repinThresholdPx: 20,
      initialPinned: true,
    });

  const prevResetKeyRef = useRef<string | number>(resetKey);
  const [isOpen, setIsOpen] = useState<boolean>(!defaultCollapsed);

  useEffect(() => {
    setIsOpen(!defaultCollapsed);
  }, [defaultCollapsed]);

  useLayoutEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      resetPinState(true);
      setIsOpen(!defaultCollapsed);
    }
  }, [resetKey, defaultCollapsed, resetPinState]);

  useLayoutEffect(() => {
    if (!isStreaming || !isOpen) return;
    scrollToBottomIfPinned();
  }, [content, isStreaming, isOpen, displayMode, scrollToBottomIfPinned]);

  const handleToggle = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    const nextOpen = event.currentTarget.open;
    setIsOpen(nextOpen);
    if (nextOpen && isStreaming) {
      scrollToBottomIfPinned();
    }
  };

  return (
    <Box
      sx={{
        my: 0.75,
        width: "100%",
        minWidth: 0,
        maxWidth: "100%",
        borderRadius: "8px",
        bgcolor:
          "color-mix(in oklab, var(--mui-palette-primary-dark) 16%, var(--mui-palette-background-default))",
        overflow: "hidden",
        border: "1px solid var(--mui-palette-primary-main)",
      }}
    >
      <details open={isOpen} onToggle={handleToggle}>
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
        <Box
          ref={containerRef}
          sx={{
            p: 1.5,
            fontSize: "0.8125rem",
            color: "primary.main",
            maxHeight: 300,
            maxWidth: "100%",
            minWidth: 0,
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            wordBreak: "break-word",
            lineHeight: 1.5,
            ...(displayMode === "monospace"
              ? {
                  fontFamily:
                    '"Fira Code", "Cascadia Code", "Consolas", monospace',
                }
              : {}),
          }}
        >
          {displayMode === "monospace" ? (
            content
          ) : (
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
          )}
        </Box>
      </details>
    </Box>
  );
};

export default ThinkingBlock;
