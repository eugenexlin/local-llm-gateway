import { Alert, Box, Button, Fade, IconButton, Menu, MenuItem, Tooltip } from "@mui/material";
import ChatMessageList from "../chat/ChatMessageList";
import ChatSetupModal from "../chat/ChatSetupModal";
import ChatInput from "../chat/ChatInput";
import QuickSearchDialog from "../chat/QuickSearchDialog";
import LiveJobStatusBanner from "../ui/LiveJobStatusBanner";
import { useChat } from "../../context/ChatContext";
import { useFlexJobStatus } from "../../hooks/useFlexJobStatus";
import { useState, useCallback, useEffect, useRef } from "react";
import { sharedFrostGlassStyle, sharedGlassStyle } from "../../utils/styles";
import { exportConversationToFile } from "../../utils/chatExport";
import KeyboardArrowUpIcon from "@mui/icons-material/KeyboardArrowUp";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import UnarchiveIcon from "@mui/icons-material/Unarchive";
import SearchIcon from "@mui/icons-material/Search";
import DownloadIcon from "@mui/icons-material/Download";

export const ChatLayout = () => {
  const {
    activeConversation,
    messages,
    selectedKeyId,
    scrollState,
    apiKeys,
    setSelectedApiKeyId,
    isLoading,
    streamingConversationId,
    activeRequestId,
    hasFirstToken,
    chatSettings,
    abortCurrentRequest,
    unarchiveConversation,
  } = useChat();
  const [highlightIndex, setHighlightIndex] = useState<number | null>(null);
  const [showJumpButton, setShowJumpButton] = useState(false);
  const jumpToBottomRef = useRef<(() => void) | null>(null);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [exportMenuAnchor, setExportMenuAnchor] = useState<HTMLElement | null>(
    null,
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuickSearchOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const flexJobStatus = useFlexJobStatus({
    modelName: chatSettings.selectedModel,
    requestId: activeRequestId,
    active: isLoading && !hasFirstToken,
    pollPreflight: Boolean(selectedKeyId),
  });

  const scrollToUserMessage = useCallback(
    (direction: "next" | "prev") => {
      const el = document.getElementById("main-content");
      if (!el) return;
      const elRect = el.getBoundingClientRect();
      const currentTop = el.scrollTop;

      const userMessageIndices = messages
        .map((msg, idx) => (msg.role === "user" ? idx : -1))
        .filter((idx) => idx !== -1);

      if (userMessageIndices.length === 0) return;

      let targetIndexInArray = -1;
      const currentIndexInArray = userMessageIndices.indexOf(
        scrollState.targetMessageIndex,
      );

      if (direction === "next") {
        targetIndexInArray = currentIndexInArray + 1;
      } else {
        if (currentTop != scrollState.previousScrollTop) {
          targetIndexInArray = currentIndexInArray;
        } else {
          targetIndexInArray = currentIndexInArray - 1;
        }
      }
      if (targetIndexInArray < 0) {
        targetIndexInArray = 0;
      }

      if (targetIndexInArray >= userMessageIndices.length) {
        el.scrollTo(0, el.scrollHeight + elRect.height);
        setHighlightIndex(-1);
      } else {
        const targetMsgIndex = userMessageIndices[targetIndexInArray];
        scrollState.targetMessageIndex = targetMsgIndex;
        setHighlightIndex(targetMsgIndex);
        const targetChild = el.querySelector(
          `[data-index="${scrollState.targetMessageIndex}"]`,
        ) as HTMLElement;
        if (targetChild) {
          targetChild.scrollIntoView({ behavior: "instant", block: "center" });
          setTimeout(() => {
            scrollState.previousScrollTop = el.scrollTop;
            setHighlightIndex(-1);
          }, 50);
        }
      }
    },
    [messages, scrollState],
  );

  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        minWidth: 0,
        width: "100%",
      }}
    >
      {/* Archived conversation banner */}
      {activeConversation?.archived && (
        <Alert
          severity="info"
          sx={{ mb: 1.5 }}
          action={
            <Button
              color="inherit"
              size="small"
              startIcon={<UnarchiveIcon fontSize="small" />}
              onClick={() => unarchiveConversation(activeConversation.id)}
            >
              Restore
            </Button>
          }
        >
          This conversation is archived. Sending a new message will automatically
          restore it to Active.
        </Alert>
      )}
      {/* Navigation Controls */}
      {messages.length > 0 && (
        <Box
          sx={{
            position: "sticky",
            zIndex: 1200,
            top: 0,
            left: 0,
            right: 0,
            textAlign: "center",
            gap: 1,
          }}
        >
          <Box
            sx={{
              display: "inline-block",
              borderRadius: "20px",
              ...sharedGlassStyle,
            }}
          >
            <Tooltip title="Next User Message">
              <IconButton
                sx={{ width: 40, height: 40 }}
                onClick={() => scrollToUserMessage("next")}
              >
                <KeyboardArrowDownIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Previous User Message">
              <IconButton
                sx={{ width: 40, height: 40 }}
                onClick={() => scrollToUserMessage("prev")}
              >
                <KeyboardArrowUpIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Quick Search Chats (Ctrl+K)">
              <IconButton
                sx={{ width: 40, height: 40 }}
                onClick={() => setQuickSearchOpen(true)}
              >
                <SearchIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            {activeConversation && (
              <Tooltip title="Export Conversation">
                <IconButton
                  sx={{ width: 40, height: 40 }}
                  onClick={(e) => setExportMenuAnchor(e.currentTarget)}
                >
                  <DownloadIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Box>
          <Menu
            anchorEl={exportMenuAnchor}
            open={Boolean(exportMenuAnchor)}
            onClose={() => setExportMenuAnchor(null)}
          >
            <MenuItem
              onClick={() => {
                if (activeConversation) {
                  exportConversationToFile(activeConversation, "md");
                }
                setExportMenuAnchor(null);
              }}
            >
              Export Chat as Markdown (.md)
            </MenuItem>
            <MenuItem
              onClick={() => {
                if (activeConversation) {
                  exportConversationToFile(activeConversation, "json");
                }
                setExportMenuAnchor(null);
              }}
            >
              Export Chat as JSON (.json)
            </MenuItem>
          </Menu>
        </Box>
      )}
      <Box
        sx={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          minWidth: 0,
          width: "100%",
        }}
      >
        {/* padding for input box overlap */}
        <Box
          sx={{
            flex: 0,
            minHeight: "32px",
          }}
        ></Box>
        <Box
          sx={{
            flex: 1,
            display: "flex",
            flexDirection: "row",
            justifyContent: "center",
            minWidth: 0,
            width: "100%",
          }}
        >
          {/* main chat window */}
          <ChatMessageList
            highlightIndex={highlightIndex}
            onShowJumpButtonChange={setShowJumpButton}
            jumpToBottomRef={jumpToBottomRef}
          />
        </Box>

        {/* padding for input box overlap */}
        <Box
          sx={{
            flex: 0,
            minHeight: "32px",
          }}
        ></Box>
      </Box>

      {/* Setup modal overlay */}
      {!selectedKeyId && (
        <ChatSetupModal
          open={true}
          apiKeys={apiKeys}
          selectedKeyId={selectedKeyId}
          onSelectKey={setSelectedApiKeyId}
        />
      )}
      <LiveJobStatusBanner
        status={flexJobStatus.status}
        targetModel={chatSettings.selectedModel}
        active={isLoading}
        hasFirstToken={hasFirstToken}
        kind="chat"
        denoiseEtaSec={flexJobStatus.denoiseEtaSec}
        denoiseSecPerStep={flexJobStatus.denoiseSecPerStep}
        needsHotSwap={flexJobStatus.needsHotSwap}
        onCancel={abortCurrentRequest}
        cancelling={flexJobStatus.cancelling}
      />
      <Box
        sx={{
          position: "sticky",
          bottom: 0,
          zIndex: 50,
          width: "100%",
        }}
      >
        {messages.length > 0 && (
          <Fade in={showJumpButton} unmountOnExit>
            <Box
              sx={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: "calc(100% + 12px)",
                display: "flex",
                justifyContent: "center",
                pointerEvents: "none",
              }}
            >
              <Button
                size="small"
                variant="outlined"
                onClick={() => jumpToBottomRef.current?.()}
                endIcon={<KeyboardArrowDownIcon fontSize="small" />}
                sx={{
                  ...sharedFrostGlassStyle,
                  backdropFilter: "blur(10px)",
                  pointerEvents: "auto",
                  borderRadius: "999px",
                  px: 1.75,
                  py: 0.4,
                  textTransform: "none",
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  color: "text.primary",
                  borderColor: "divider",
                  boxShadow: "0 4px 14px rgba(0,0,0,0.22)",
                }}
              >
                {streamingConversationId === activeConversation?.id
                  ? "Latest output"
                  : "Jump to bottom"}
              </Button>
            </Box>
          </Fade>
        )}
        <ChatInput scrollToUserMessage={scrollToUserMessage} />
      </Box>
      <QuickSearchDialog
        open={quickSearchOpen}
        onClose={() => setQuickSearchOpen(false)}
      />
    </Box>
  );
};
