export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface StickyScrollConfig {
  /** Distance from the bottom (px) within which scrolling down re-enables pinning. */
  repinThresholdPx: number;
  /** Cooldown (ms) after explicit upward user input before a scroll event alone can re-pin. */
  upwardInputCooldownMs: number;
  /** Minimum upward scrollTop decrease (px) treated as a genuine upward scroll (filters HiDPI sub-pixel jitter). */
  upwardScrollEpsilonPx: number;
  /** Minimum downward scrollTop increase (px) treated as downward scroll progress. */
  downwardScrollEpsilonPx: number;
  /** Tolerance (px) for recognizing that scrollTop is clamped at maxScrollTop after content shrinks. */
  bottomClampEpsilonPx: number;
}

export interface StickyScrollState {
  isPinned: boolean;
  prevScrollTop: number;
  prevMaxScrollTop: number;
  lastUpwardInputMs: number;
}

export const DEFAULT_STICKY_SCROLL_CONFIG: StickyScrollConfig = {
  repinThresholdPx: 24,
  upwardInputCooldownMs: 120,
  upwardScrollEpsilonPx: 1,
  downwardScrollEpsilonPx: 0.5,
  bottomClampEpsilonPx: 2,
};

export function createStickyScrollState(
  initialPinned = true,
  initialMetrics?: ScrollMetrics,
): StickyScrollState {
  return {
    isPinned: initialPinned,
    prevScrollTop: initialMetrics ? initialMetrics.scrollTop : 0,
    prevMaxScrollTop: initialMetrics ? getMaxScrollTop(initialMetrics) : 0,
    lastUpwardInputMs: 0,
  };
}

export function getMaxScrollTop(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.clientHeight);
}

export function getDistanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, getMaxScrollTop(metrics) - metrics.scrollTop);
}

export function isVerticallyScrollable(metrics: ScrollMetrics): boolean {
  return metrics.scrollHeight > metrics.clientHeight + 1;
}

/**
 * Handles explicit directional user input (wheel, touch drag, keyboard) before
 * the browser's async `scroll` event fires so upward gestures cancel pinning
 * with zero race against rapid streaming updates.
 */
export function applyUserScrollIntent(
  state: StickyScrollState,
  direction: "up" | "down",
  metrics: ScrollMetrics,
  nowMs: number,
  config: StickyScrollConfig = DEFAULT_STICKY_SCROLL_CONFIG,
): StickyScrollState {
  if (!isVerticallyScrollable(metrics)) {
    return state;
  }

  if (direction === "up") {
    // Only unpin if there is room to scroll up or we are currently pinned
    if (metrics.scrollTop > 0 || state.isPinned) {
      return {
        ...state,
        isPinned: false,
        lastUpwardInputMs: nowMs,
      };
    }
    return state;
  }

  // direction === "down"
  const distanceFromBottom = getDistanceFromBottom(metrics);
  const shouldRepin =
    !state.isPinned && distanceFromBottom <= config.repinThresholdPx;

  return {
    ...state,
    isPinned: shouldRepin ? true : state.isPinned,
    lastUpwardInputMs: 0,
  };
}

/**
 * Handles a DOM `scroll` event.
 * - Any genuine upward movement immediately cancels pinning (even if still near the bottom),
 *   while ignoring browser clamping when content shrinks or viewport grows taller.
 * - Downward movement only re-enables pinning once within `repinThresholdPx` of the bottom
 *   and outside the post-upward-intent cooldown window.
 * - Pure content growth (scrollHeight increasing while scrollTop stays constant) never
 *   causes a false unpin.
 */
export function applyScrollEvent(
  state: StickyScrollState,
  metrics: ScrollMetrics,
  nowMs: number,
  config: StickyScrollConfig = DEFAULT_STICKY_SCROLL_CONFIG,
): StickyScrollState {
  const maxScrollTop = getMaxScrollTop(metrics);
  const distanceFromBottom = Math.max(0, maxScrollTop - metrics.scrollTop);
  const scrollDelta = metrics.scrollTop - state.prevScrollTop;
  const maxScrollDelta = maxScrollTop - state.prevMaxScrollTop;

  let nextPinned = state.isPinned;

  const isShrinkClamp =
    maxScrollDelta < -0.5 && distanceFromBottom <= config.bottomClampEpsilonPx;

  if (scrollDelta < -config.upwardScrollEpsilonPx && !isShrinkClamp) {
    nextPinned = false;
  } else if (
    !state.isPinned &&
    scrollDelta > config.downwardScrollEpsilonPx &&
    distanceFromBottom <= config.repinThresholdPx &&
    nowMs - state.lastUpwardInputMs > config.upwardInputCooldownMs
  ) {
    nextPinned = true;
  }

  return {
    ...state,
    isPinned: nextPinned,
    prevScrollTop: metrics.scrollTop,
    prevMaxScrollTop: maxScrollTop,
  };
}

/**
 * Records metrics right after our hook programmatically scrolls to the bottom
 * so the subsequent async `scroll` event sees zero delta and cannot misclassify it.
 */
export function applyProgrammaticScrollToBottom(
  state: StickyScrollState,
  metrics: ScrollMetrics,
): StickyScrollState {
  return {
    ...state,
    isPinned: true,
    prevScrollTop: metrics.scrollTop,
    prevMaxScrollTop: getMaxScrollTop(metrics),
    lastUpwardInputMs: 0,
  };
}

/**
 * Syncs baseline metrics (e.g. when attaching to a newly mounted element)
 * without altering the current pin state.
 */
export function syncScrollMetrics(
  state: StickyScrollState,
  metrics: ScrollMetrics,
): StickyScrollState {
  return {
    ...state,
    prevScrollTop: metrics.scrollTop,
    prevMaxScrollTop: getMaxScrollTop(metrics),
  };
}
