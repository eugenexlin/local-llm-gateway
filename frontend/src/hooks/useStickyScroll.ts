import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  DEFAULT_STICKY_SCROLL_CONFIG,
  applyProgrammaticScrollToBottom,
  applyScrollEvent,
  applyUserScrollIntent,
  createStickyScrollState,
  syncScrollMetrics,
  type ScrollMetrics,
  type StickyScrollConfig,
  type StickyScrollState,
} from "../utils/stickyScrollState";

export interface UseStickyScrollOptions {
  /**
   * Optional resolver for an external scroll container (e.g. `#main-content`).
   * Omit when attaching the returned `containerRef` directly to a JSX element.
   */
  getElement?: () => HTMLElement | null;
  /** Distance from the bottom (px) within which scrolling down re-pins. */
  repinThresholdPx?: number;
  /** Whether the container starts pinned to the bottom. Defaults to true. */
  initialPinned?: boolean;
  /** Optional listener invoked on every scroll event of the container. */
  onScroll?: (el: HTMLElement) => void;
  /** Optional listener invoked only when `isPinned` transitions true <-> false. */
  onPinChange?: (pinned: boolean) => void;
}

export interface UseStickyScrollResult {
  /** Callback ref to attach directly to a component-owned scroll container. */
  containerRef: (node: HTMLElement | null) => void;
  /** Live ref indicating whether bottom-pinning is currently active. */
  isPinnedRef: React.RefObject<boolean>;
  /** Scrolls instantaneously to the bottom if currently pinned (and not dragging the scrollbar). */
  scrollToBottomIfPinned: () => void;
  /** Re-enables bottom-pinning and immediately scrolls to the bottom. */
  pinToBottom: () => void;
  /** Cancels bottom-pinning immediately without moving scroll position. */
  unpin: () => void;
  /** Resets pin state (default: true) and syncs metrics without forcing a scroll. */
  resetPinState: (pinned?: boolean) => void;
}

function readMetrics(el: HTMLElement): ScrollMetrics {
  return {
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  };
}

function scrollElementToBottom(el: HTMLElement): void {
  if (typeof el.scrollTo === "function") {
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
  } else {
    el.scrollTop = el.scrollHeight;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

/**
 * Returns true if a scrollable element nested inside `container` can consume
 * a scroll gesture in `direction` (or traps overscroll), so outer containers
 * like `#main-content` do not falsely unpin while the user scrolls an inner
 * thinking block or code block.
 */
function canScrollableDescendantConsume(
  target: EventTarget | null,
  container: HTMLElement,
  direction: "up" | "down",
): boolean {
  if (!(target instanceof Node)) return false;
  let node: HTMLElement | null =
    target instanceof HTMLElement ? target : target.parentElement;

  while (node && node !== container) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    const isScrollableY =
      (overflowY === "auto" ||
        overflowY === "scroll" ||
        overflowY === "overlay") &&
      node.scrollHeight > node.clientHeight + 1;

    if (isScrollableY) {
      const overscrollY = style.overscrollBehaviorY;
      const trapsOverscroll =
        overscrollY === "contain" || overscrollY === "none";

      if (direction === "up") {
        if (node.scrollTop > 0.5 || trapsOverscroll) {
          return true;
        }
      } else {
        const distToBottom =
          node.scrollHeight - node.scrollTop - node.clientHeight;
        if (distToBottom > 1 || trapsOverscroll) {
          return true;
        }
      }
    }

    node = node.parentElement;
  }

  return false;
}

function isPointerOnVerticalScrollbar(
  el: HTMLElement,
  event: PointerEvent,
): boolean {
  if (event.target !== el) return false;
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  if (el.offsetWidth <= el.clientWidth) return false;

  const rect = el.getBoundingClientRect();
  const isRtl = window.getComputedStyle(el).direction === "rtl";

  if (isRtl) {
    return event.clientX <= rect.left + (el.offsetWidth - el.clientWidth);
  }
  return event.clientX >= rect.left + el.clientLeft + el.clientWidth;
}

export function useStickyScroll(
  options: UseStickyScrollOptions = {},
): UseStickyScrollResult {
  const {
    getElement,
    repinThresholdPx = DEFAULT_STICKY_SCROLL_CONFIG.repinThresholdPx,
    initialPinned = true,
    onScroll,
    onPinChange,
  } = options;

  const configRef = useRef<StickyScrollConfig>({
    ...DEFAULT_STICKY_SCROLL_CONFIG,
    repinThresholdPx,
  });
  configRef.current = {
    ...DEFAULT_STICKY_SCROLL_CONFIG,
    repinThresholdPx,
  };

  const getElementRef = useRef(getElement);
  getElementRef.current = getElement;

  const onScrollRef = useRef(onScroll);
  onScrollRef.current = onScroll;

  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;

  const stateRef = useRef<StickyScrollState>(
    createStickyScrollState(initialPinned),
  );
  const isPinnedRef = useRef<boolean>(initialPinned);
  const attachedElRef = useRef<HTMLElement | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);
  const isDraggingScrollbarRef = useRef<boolean>(false);

  const commitState = useCallback((next: StickyScrollState) => {
    const prevPinned = stateRef.current.isPinned;
    stateRef.current = next;
    isPinnedRef.current = next.isPinned;
    if (next.isPinned !== prevPinned) {
      onPinChangeRef.current?.(next.isPinned);
    }
  }, []);

  const resolveElement = useCallback((): HTMLElement | null => {
    if (attachedElRef.current) return attachedElRef.current;
    return getElementRef.current?.() ?? null;
  }, []);

  const scrollToBottomNow = useCallback(
    (el: HTMLElement) => {
      scrollElementToBottom(el);
      commitState(applyProgrammaticScrollToBottom(stateRef.current, readMetrics(el)));
    },
    [commitState],
  );

  const scrollToBottomIfPinned = useCallback(() => {
    if (!stateRef.current.isPinned || isDraggingScrollbarRef.current) return;
    const el = resolveElement();
    if (!el) return;
    scrollToBottomNow(el);
  }, [resolveElement, scrollToBottomNow]);

  const pinToBottom = useCallback(() => {
    const el = resolveElement();
    if (!el) {
      commitState({ ...stateRef.current, isPinned: true, lastUpwardInputMs: 0 });
      return;
    }
    isDraggingScrollbarRef.current = false;
    scrollToBottomNow(el);
  }, [commitState, resolveElement, scrollToBottomNow]);

  const unpin = useCallback(() => {
    commitState({ ...stateRef.current, isPinned: false });
  }, [commitState]);

  const resetPinState = useCallback(
    (pinned = true) => {
      const el = resolveElement();
      const metrics = el ? readMetrics(el) : undefined;
      isDraggingScrollbarRef.current = false;
      commitState(createStickyScrollState(pinned, metrics));
    },
    [commitState, resolveElement],
  );

  const attachToElement = useCallback(
    (node: HTMLElement | null) => {
      if (attachedElRef.current === node) return;

      detachListenersRef.current?.();
      detachListenersRef.current = null;
      attachedElRef.current = node;
      isDraggingScrollbarRef.current = false;

      if (!node) return;

      commitState(syncScrollMetrics(stateRef.current, readMetrics(node)));

      let lastTouchY: number | null = null;
      let removeDragReleaseListeners: (() => void) | null = null;

      const handleScroll = () => {
        const next = applyScrollEvent(
          stateRef.current,
          readMetrics(node),
          performance.now(),
          configRef.current,
        );
        commitState(next);
        onScrollRef.current?.(node);
      };

      const handleWheel = (event: WheelEvent) => {
        if (event.ctrlKey || event.deltaY === 0) return;
        const direction = event.deltaY < 0 ? "up" : "down";
        if (canScrollableDescendantConsume(event.target, node, direction)) {
          return;
        }
        const next = applyUserScrollIntent(
          stateRef.current,
          direction,
          readMetrics(node),
          performance.now(),
          configRef.current,
        );
        commitState(next);
      };

      const handleTouchStart = (event: TouchEvent) => {
        if (event.touches.length === 1) {
          lastTouchY = event.touches[0].clientY;
        } else {
          lastTouchY = null;
        }
      };

      const handleTouchMove = (event: TouchEvent) => {
        if (event.touches.length !== 1 || lastTouchY === null) return;
        const currentY = event.touches[0].clientY;
        const deltaY = currentY - lastTouchY;
        if (Math.abs(deltaY) < 2) return;

        // Dragging finger down scrolls content up; dragging finger up scrolls content down.
        const direction = deltaY > 0 ? "up" : "down";
        lastTouchY = currentY;

        if (canScrollableDescendantConsume(event.target, node, direction)) {
          return;
        }
        const next = applyUserScrollIntent(
          stateRef.current,
          direction,
          readMetrics(node),
          performance.now(),
          configRef.current,
        );
        commitState(next);
      };

      const handleTouchEnd = () => {
        lastTouchY = null;
      };

      const handleKeyDown = (event: KeyboardEvent) => {
        if (
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          isEditableTarget(event.target)
        ) {
          return;
        }

        let direction: "up" | "down" | null = null;
        if (
          event.key === "ArrowUp" ||
          event.key === "PageUp" ||
          event.key === "Home" ||
          (event.key === " " && event.shiftKey)
        ) {
          direction = "up";
        } else if (
          event.key === "ArrowDown" ||
          event.key === "PageDown" ||
          event.key === "End" ||
          (event.key === " " && !event.shiftKey)
        ) {
          direction = "down";
        }

        if (!direction) return;
        if (canScrollableDescendantConsume(event.target, node, direction)) {
          return;
        }
        const next = applyUserScrollIntent(
          stateRef.current,
          direction,
          readMetrics(node),
          performance.now(),
          configRef.current,
        );
        commitState(next);
      };

      const handlePointerDown = (event: PointerEvent) => {
        if (!isPointerOnVerticalScrollbar(node, event)) return;
        isDraggingScrollbarRef.current = true;

        removeDragReleaseListeners?.();
        const finishDrag = () => {
          isDraggingScrollbarRef.current = false;
          removeDragReleaseListeners?.();
          removeDragReleaseListeners = null;
          if (stateRef.current.isPinned) {
            scrollToBottomNow(node);
          }
        };

        window.addEventListener("pointerup", finishDrag, { once: true });
        window.addEventListener("pointercancel", finishDrag, { once: true });
        window.addEventListener("blur", finishDrag, { once: true });
        removeDragReleaseListeners = () => {
          window.removeEventListener("pointerup", finishDrag);
          window.removeEventListener("pointercancel", finishDrag);
          window.removeEventListener("blur", finishDrag);
        };
      };

      node.addEventListener("scroll", handleScroll, { passive: true });
      node.addEventListener("wheel", handleWheel, { passive: true });
      node.addEventListener("touchstart", handleTouchStart, { passive: true });
      node.addEventListener("touchmove", handleTouchMove, { passive: true });
      node.addEventListener("touchend", handleTouchEnd, { passive: true });
      node.addEventListener("touchcancel", handleTouchEnd, { passive: true });
      node.addEventListener("keydown", handleKeyDown);
      node.addEventListener("pointerdown", handlePointerDown, { passive: true });

      detachListenersRef.current = () => {
        node.removeEventListener("scroll", handleScroll);
        node.removeEventListener("wheel", handleWheel);
        node.removeEventListener("touchstart", handleTouchStart);
        node.removeEventListener("touchmove", handleTouchMove);
        node.removeEventListener("touchend", handleTouchEnd);
        node.removeEventListener("touchcancel", handleTouchEnd);
        node.removeEventListener("keydown", handleKeyDown);
        node.removeEventListener("pointerdown", handlePointerDown);
        removeDragReleaseListeners?.();
        removeDragReleaseListeners = null;
      };
    },
    [commitState, scrollToBottomNow],
  );

  // External element mode (`getElement` provided)
  useLayoutEffect(() => {
    if (!getElement) return;
    attachToElement(getElement());
    return () => {
      attachToElement(null);
    };
  }, [getElement, attachToElement]);

  // Safety cleanup for callback ref mode on unmount
  useEffect(() => {
    return () => {
      attachToElement(null);
    };
  }, [attachToElement]);

  return {
    containerRef: attachToElement,
    isPinnedRef,
    scrollToBottomIfPinned,
    pinToBottom,
    unpin,
    resetPinState,
  };
}
