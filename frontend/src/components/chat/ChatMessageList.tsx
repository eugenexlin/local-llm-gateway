import React, { useRef, useLayoutEffect, useEffect, useCallback } from "react";
import { Box, Typography } from "@mui/material";
import ChatMessage from "./ChatMessage";
import ChatDots from "./ChatDots";
import { useChat } from "../../context/ChatContext";
import { useStickyScroll } from "../../hooks/useStickyScroll";

const getMainContent = () => document.getElementById("main-content");

interface ChatMessageListProps {
  onMobileClose?: () => void;
  highlightIndex?: number | null;
  onShowJumpButtonChange?: (show: boolean) => void;
  jumpToBottomRef?: React.MutableRefObject<(() => void) | null>;
}

const ChatMessageList: React.FC<ChatMessageListProps> = (
  props: ChatMessageListProps,
) => {
  const {
    messages,
    isLoading,
    streamingConversationId,
    activeConversation,
    createConversation,
    scrollState,
  } = useChat();
  const { highlightIndex, onShowJumpButtonChange, jumpToBottomRef } = props;

  const isPinnedMirrorRef = useRef(true);

  const updateTargetMessageIndex = useCallback(
    (el: HTMLElement) => {
      const distFromBottom = Math.max(
        0,
        el.scrollHeight - el.scrollTop - el.clientHeight,
      );
      onShowJumpButtonChange?.(!isPinnedMirrorRef.current && distFromBottom > 48);

      // because we want to target the element in the middle of screen calculate it
      const userMessageIndices = messages
        .map((msg, idx) => (msg.role === "user" ? idx : -1))
        .filter((idx) => idx !== -1);
      if (userMessageIndices.length === 0) return;

      let closestIndex = -1;
      let minDistance = Infinity;
      const elRect = el.getBoundingClientRect();

      const parentTop = elRect.top / 2; // this is basically the height of the top bar to be subtracted
      const targetOffset = el.clientHeight / 2 + 3; // plus few pixel to tie break so that seeking to the next number surely
      for (let i = 0; i < userMessageIndices.length; i++) {
        const msgIdx = userMessageIndices[i];
        const child = el.querySelector(
          `[data-index="${msgIdx}"]`,
        ) as HTMLElement;
        if (child) {
          const childRect = child.getBoundingClientRect();
          const distance = targetOffset - (childRect.top - parentTop);
          if (distance >= 0 && distance < minDistance) {
            minDistance = distance;
            closestIndex = msgIdx;
          }
        }
      }
      if (closestIndex !== -1) {
        scrollState.targetMessageIndex = closestIndex;
      }
    },
    [messages, scrollState, onShowJumpButtonChange],
  );

  const handlePinChange = useCallback(
    (pinned: boolean) => {
      isPinnedMirrorRef.current = pinned;
      if (pinned) {
        onShowJumpButtonChange?.(false);
      } else {
        const el = getMainContent();
        if (el) {
          const dist = Math.max(
            0,
            el.scrollHeight - el.scrollTop - el.clientHeight,
          );
          onShowJumpButtonChange?.(dist > 48);
        }
      }
    },
    [onShowJumpButtonChange],
  );

  const { scrollToBottomIfPinned, pinToBottom } = useStickyScroll({
    getElement: getMainContent,
    repinThresholdPx: 28,
    onScroll: updateTargetMessageIndex,
    onPinChange: handlePinChange,
  });

  useEffect(() => {
    if (!jumpToBottomRef) return;
    jumpToBottomRef.current = pinToBottom;
    return () => {
      jumpToBottomRef.current = null;
    };
  }, [jumpToBottomRef, pinToBottom]);

  useEffect(() => {
    return () => {
      onShowJumpButtonChange?.(false);
    };
  }, [onShowJumpButtonChange]);

  const activeConversationId = activeConversation?.id ?? "";
  const prevConversationIdRef = useRef<string>(activeConversationId);
  const prevMessagesLengthRef = useRef<number>(0);

  useLayoutEffect(() => {
    const convChanged = prevConversationIdRef.current !== activeConversationId;
    const prevLen = prevMessagesLengthRef.current;
    const currLen = messages.length;

    prevConversationIdRef.current = activeConversationId;
    prevMessagesLengthRef.current = currLen;

    if (convChanged || (prevLen === 0 && currLen > 0) || currLen > prevLen) {
      pinToBottom();
      return;
    }

    scrollToBottomIfPinned();
  }, [
    activeConversationId,
    messages,
    isLoading,
    pinToBottom,
    scrollToBottomIfPinned,
  ]);

  const handleEmptyStateClick = () => {
    if (activeConversation && activeConversation.messages.length === 0) {
      // Already have a conversation, just focus input
    } else {
      createConversation();
    }
    props.onMobileClose?.();
  };

  return (
    <Box
      sx={{
        flex: 1,
        minWidth: 0,
        width: "100%",
        maxWidth: "100%",
        overflow: "visible",
        position: "relative",
      }}
    >
      {messages.length === 0 ? (
        <Box
          sx={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            height: "100%",
            p: { xs: 2, sm: 4 },
            textAlign: "center",
          }}
          onClick={handleEmptyStateClick}
        >
          <Box
            sx={{
              width: 56,
              height: 56,
              borderRadius: "50%",
              bgcolor: "rgba(139, 92, 246, 0.1)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              mb: 2,
            }}
          >
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#8b5cf6"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </Box>
          <Typography
            variant="h6"
            sx={{ color: "#475569", fontWeight: 600, mb: 1 }}
          >
            Start a conversation
          </Typography>
          <Typography variant="body2" sx={{ color: "#94a3b8", maxWidth: 280 }}>
            Type a message to chat with the LLM.
          </Typography>
        </Box>
      ) : (
        <>
          {(() => {
            let lastAssistantIdx = -1;
            for (let i = messages.length - 1; i >= 0; i--) {
              if (messages[i]?.role === "assistant") {
                lastAssistantIdx = i;
                break;
              }
            }
            return messages.map((msg, idx) => (
              <Box
                key={idx}
                data-index={idx}
                data-role={msg.role}
                sx={{ minWidth: 0, maxWidth: "100%" }}
              >
                <ChatMessage
                  index={idx}
                  message={msg}
                  isStreaming={
                    streamingConversationId === activeConversation?.id &&
                    idx === messages.length - 1 &&
                    msg.role === "assistant"
                  }
                  isLastAssistant={idx === lastAssistantIdx}
                  isHighlighted={idx === highlightIndex}
                />
              </Box>
            ));
          })()}
          {streamingConversationId === activeConversation?.id &&
            messages.length > 0 &&
            messages[messages.length - 1].role === "user" && (
              <Box
                sx={{
                  px: { xs: 1, sm: 2 },
                  display: "flex",
                  justifyContent: "flex-start",

                  mb: 1.5,
                }}
              >
                <Box
                  sx={{
                    display: "flex",
                    gap: 0.5,
                    px: 2,
                    py: 1.25,
                    bgcolor: "#f1f5f9",
                    borderRadius: "16px 16px 16px 4px",
                  }}
                >
                  <ChatDots />
                </Box>
              </Box>
            )}
        </>
      )}
    </Box>
  );
};

export default ChatMessageList;
