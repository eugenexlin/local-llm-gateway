import { useEffect, useRef, useState } from "react";

interface UsePullToRefreshOptions {
  enabled: boolean;
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  onRefresh: () => Promise<void> | void;
}

const TRIGGER_PX = 58;
const MAX_PULL_PX = 96;

/**
 * In-place touch pull-to-refresh for fixed-shell scrollable views where native
 * browser pull-to-refresh does not fire.
 */
export function usePullToRefresh({
  enabled,
  scrollContainerRef,
  onRefresh,
}: UsePullToRefreshOptions) {
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;

  const stateRef = useRef({
    tracking: false,
    startY: 0,
    startX: 0,
    currentPull: 0,
  });

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !enabled) {
      setPullDistance(0);
      return;
    }

    const onTouchStart = (e: TouchEvent) => {
      if (refreshingRef.current || e.touches.length !== 1) return;
      if (el.scrollTop > 1) return;
      stateRef.current = {
        tracking: true,
        startY: e.touches[0].clientY,
        startX: e.touches[0].clientX,
        currentPull: 0,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const st = stateRef.current;
      if (!st.tracking || e.touches.length !== 1) {
        st.tracking = false;
        if (st.currentPull > 0) {
          st.currentPull = 0;
          setPullDistance(0);
        }
        return;
      }

      if (el.scrollTop > 1) {
        st.tracking = false;
        if (st.currentPull > 0) {
          st.currentPull = 0;
          setPullDistance(0);
        }
        return;
      }

      const dy = e.touches[0].clientY - st.startY;
      const dx = Math.abs(e.touches[0].clientX - st.startX);

      if (dy <= 0 || (st.currentPull === 0 && dx > dy)) {
        if (st.currentPull > 0) {
          st.currentPull = 0;
          setPullDistance(0);
        }
        return;
      }

      if (dy > 8) {
        e.preventDefault();
        const damped = Math.min(MAX_PULL_PX, (dy - 8) * 0.48);
        st.currentPull = damped;
        setPullDistance(damped);
      }
    };

    const onTouchEnd = () => {
      const st = stateRef.current;
      if (!st.tracking) return;
      st.tracking = false;

      if (st.currentPull >= TRIGGER_PX && !refreshingRef.current) {
        st.currentPull = 0;
        setPullDistance(TRIGGER_PX);
        setRefreshing(true);
        Promise.resolve(onRefreshRef.current()).finally(() => {
          setRefreshing(false);
          setPullDistance(0);
        });
      } else {
        st.currentPull = 0;
        setPullDistance(0);
      }
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchEnd);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [enabled, scrollContainerRef]);

  return {
    pullDistance,
    refreshing,
    readyToRelease: pullDistance >= TRIGGER_PX,
  };
}
