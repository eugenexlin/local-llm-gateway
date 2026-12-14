import { useCallback, useEffect, useRef, useState } from "react";
import type { GalleryAsset } from "./useImageApi";

export interface UseGallerySelectionOptions {
  assets: GalleryAsset[];
  pickerMode: boolean;
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  gridContainerRef: React.RefObject<HTMLElement | null>;
  onOpenViewer: (asset: GalleryAsset, flatIndex: number) => void;
  onPickAsset: (asset: GalleryAsset) => void;
}

const LONG_PRESS_MS = 350;
const MOVE_CANCEL_PX = 8;
const MOUSE_DRAG_THRESHOLD_PX = 6;
const EDGE_ZONE_PX = 64;
const MAX_AUTOSCROLL_PX = 14;

export function useGallerySelection({
  assets,
  pickerMode,
  scrollContainerRef,
  gridContainerRef,
  onOpenViewer,
  onPickAsset,
}: UseGallerySelectionOptions) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [isDragSelecting, setIsDragSelecting] = useState(false);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const pickerModeRef = useRef(pickerMode);
  pickerModeRef.current = pickerMode;

  const anchorIndexRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);

  // Active drag state (shared between touch long-press drag and desktop drag)
  const dragRef = useRef<{
    active: boolean;
    pointerType: "touch" | "mouse";
    anchorIndex: number;
    lastIndex: number;
    mode: "add" | "remove";
    preDrag: Set<string>;
    pointerX: number;
    pointerY: number;
    rafId: number | null;
  }>({
    active: false,
    pointerType: "touch",
    anchorIndex: -1,
    lastIndex: -1,
    mode: "add",
    preDrag: new Set(),
    pointerX: 0,
    pointerY: 0,
    rafId: null,
  });

  // Pending long-press / mouse drag-arm state
  const pendingTouchRef = useRef<{
    timerId: number | null;
    startX: number;
    startY: number;
    index: number;
  }>({ timerId: null, startX: 0, startY: 0, index: -1 });

  const pendingMouseRef = useRef<{
    armed: boolean;
    startX: number;
    startY: number;
    index: number;
  }>({ armed: false, startX: 0, startY: 0, index: -1 });

  const selectionMode = selected.size > 0;

  const armClickSuppress = useCallback(() => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current) window.clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 180);
  }, []);

  const clearSelection = useCallback(() => {
    setSelected(new Set());
    anchorIndexRef.current = null;
  }, []);

  const selectAll = useCallback(() => {
    setSelected(new Set(assetsRef.current.map((a) => a.assetId)));
  }, []);

  const toggleGroup = useCallback((assetIds: string[]) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const allIn = assetIds.length > 0 && assetIds.every((id) => next.has(id));
      if (allIn) {
        for (const id of assetIds) next.delete(id);
      } else {
        for (const id of assetIds) next.add(id);
      }
      return next;
    });
  }, []);

  const applyRangeSelection = useCallback(
    (base: Set<string>, fromIdx: number, toIdx: number, mode: "add" | "remove") => {
      const list = assetsRef.current;
      const start = Math.max(0, Math.min(fromIdx, toIdx));
      const end = Math.min(list.length - 1, Math.max(fromIdx, toIdx));
      const next = new Set(base);
      for (let i = start; i <= end; i++) {
        const id = list[i]?.assetId;
        if (!id) continue;
        if (mode === "add") next.add(id);
        else next.delete(id);
      }
      setSelected(next);
    },
    [],
  );

  const hitTestIndexAt = useCallback((clientX: number, clientY: number): number | null => {
    const el = document.elementFromPoint(clientX, clientY);
    const tile = el?.closest<HTMLElement>("[data-asset-index]");
    if (!tile) return null;
    const raw = tile.dataset.assetIndex;
    if (raw == null) return null;
    const idx = parseInt(raw, 10);
    return Number.isNaN(idx) ? null : idx;
  }, []);

  const stopAutoScroll = useCallback(() => {
    if (dragRef.current.rafId !== null) {
      cancelAnimationFrame(dragRef.current.rafId);
      dragRef.current.rafId = null;
    }
  }, []);

  const runAutoScrollTick = useCallback(() => {
    const drag = dragRef.current;
    const container = scrollContainerRef.current;
    if (!drag.active || !container) {
      drag.rafId = null;
      return;
    }

    const rect = container.getBoundingClientRect();
    let delta = 0;
    if (drag.pointerY < rect.top + EDGE_ZONE_PX) {
      const ratio = Math.min(1, (rect.top + EDGE_ZONE_PX - drag.pointerY) / EDGE_ZONE_PX);
      delta = -Math.ceil(ratio * MAX_AUTOSCROLL_PX);
    } else if (drag.pointerY > rect.bottom - EDGE_ZONE_PX) {
      const ratio = Math.min(1, (drag.pointerY - (rect.bottom - EDGE_ZONE_PX)) / EDGE_ZONE_PX);
      delta = Math.ceil(ratio * MAX_AUTOSCROLL_PX);
    }

    if (delta !== 0) {
      container.scrollTop += delta;
      const hitIdx = hitTestIndexAt(drag.pointerX, drag.pointerY);
      if (hitIdx !== null && hitIdx !== drag.lastIndex) {
        drag.lastIndex = hitIdx;
        applyRangeSelection(drag.preDrag, drag.anchorIndex, hitIdx, drag.mode);
      }
      drag.rafId = requestAnimationFrame(runAutoScrollTick);
    } else {
      drag.rafId = null;
    }
  }, [applyRangeSelection, hitTestIndexAt, scrollContainerRef]);

  const ensureAutoScrollLoop = useCallback(() => {
    if (dragRef.current.rafId === null && dragRef.current.active) {
      dragRef.current.rafId = requestAnimationFrame(runAutoScrollTick);
    }
  }, [runAutoScrollTick]);

  const beginDragSelect = useCallback(
    (
      pointerType: "touch" | "mouse",
      anchorIndex: number,
      clientX: number,
      clientY: number,
    ) => {
      const anchorAsset = assetsRef.current[anchorIndex];
      if (!anchorAsset) return;
      const preDrag = new Set(selectedRef.current);
      const mode: "add" | "remove" = preDrag.has(anchorAsset.assetId) ? "remove" : "add";
      dragRef.current = {
        active: true,
        pointerType,
        anchorIndex,
        lastIndex: anchorIndex,
        mode,
        preDrag,
        pointerX: clientX,
        pointerY: clientY,
        rafId: null,
      };
      anchorIndexRef.current = anchorIndex;
      setIsDragSelecting(true);
      applyRangeSelection(preDrag, anchorIndex, anchorIndex, mode);
    },
    [applyRangeSelection],
  );

  const finishDragSelect = useCallback(() => {
    stopAutoScroll();
    if (dragRef.current.active) {
      dragRef.current.active = false;
      setIsDragSelecting(false);
      armClickSuppress();
    }
    if (pendingTouchRef.current.timerId !== null) {
      window.clearTimeout(pendingTouchRef.current.timerId);
      pendingTouchRef.current.timerId = null;
    }
    pendingMouseRef.current.armed = false;
  }, [armClickSuppress, stopAutoScroll]);

  // Prune selection when assets list changes (e.g., tab switch or deletion)
  useEffect(() => {
    const validIds = new Set(assets.map((a) => a.assetId));
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [assets]);

  // Clear selection when entering Picker Mode
  useEffect(() => {
    if (pickerMode) clearSelection();
  }, [pickerMode, clearSelection]);

  // Keyboard shortcuts (Escape clears selection, Ctrl/Cmd+A selects all while selecting)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (selectedRef.current.size === 0) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        clearSelection();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        selectAll();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearSelection, selectAll]);

  // Non-passive touchmove on grid so drag-select cleanly locks native scroll only when active
  useEffect(() => {
    const grid = gridContainerRef.current;
    if (!grid) return;

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        if (pendingTouchRef.current.timerId !== null) {
          window.clearTimeout(pendingTouchRef.current.timerId);
          pendingTouchRef.current.timerId = null;
        }
        if (dragRef.current.active && dragRef.current.pointerType === "touch") {
          finishDragSelect();
        }
        return;
      }

      const touch = e.touches[0];
      if (!dragRef.current.active) {
        if (pendingTouchRef.current.timerId !== null) {
          const dx = touch.clientX - pendingTouchRef.current.startX;
          const dy = touch.clientY - pendingTouchRef.current.startY;
          if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) {
            window.clearTimeout(pendingTouchRef.current.timerId);
            pendingTouchRef.current.timerId = null;
          }
        }
        return;
      }

      if (dragRef.current.pointerType !== "touch") return;
      e.preventDefault();
      dragRef.current.pointerX = touch.clientX;
      dragRef.current.pointerY = touch.clientY;

      const hitIdx = hitTestIndexAt(touch.clientX, touch.clientY);
      if (hitIdx !== null && hitIdx !== dragRef.current.lastIndex) {
        dragRef.current.lastIndex = hitIdx;
        applyRangeSelection(
          dragRef.current.preDrag,
          dragRef.current.anchorIndex,
          hitIdx,
          dragRef.current.mode,
        );
      }
      ensureAutoScrollLoop();
    };

    const onTouchEnd = () => {
      finishDragSelect();
    };

    grid.addEventListener("touchmove", onTouchMove, { passive: false });
    grid.addEventListener("touchend", onTouchEnd);
    grid.addEventListener("touchcancel", onTouchEnd);
    return () => {
      grid.removeEventListener("touchmove", onTouchMove);
      grid.removeEventListener("touchend", onTouchEnd);
      grid.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [
    applyRangeSelection,
    ensureAutoScrollLoop,
    finishDragSelect,
    gridContainerRef,
    hitTestIndexAt,
  ]);

  // Desktop mouse drag-select listeners
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (pendingMouseRef.current.armed && !dragRef.current.active) {
        const dx = e.clientX - pendingMouseRef.current.startX;
        const dy = e.clientY - pendingMouseRef.current.startY;
        if (Math.hypot(dx, dy) >= MOUSE_DRAG_THRESHOLD_PX) {
          pendingMouseRef.current.armed = false;
          beginDragSelect("mouse", pendingMouseRef.current.index, e.clientX, e.clientY);
        }
      }

      if (!dragRef.current.active || dragRef.current.pointerType !== "mouse") return;
      dragRef.current.pointerX = e.clientX;
      dragRef.current.pointerY = e.clientY;
      const hitIdx = hitTestIndexAt(e.clientX, e.clientY);
      if (hitIdx !== null && hitIdx !== dragRef.current.lastIndex) {
        dragRef.current.lastIndex = hitIdx;
        applyRangeSelection(
          dragRef.current.preDrag,
          dragRef.current.anchorIndex,
          hitIdx,
          dragRef.current.mode,
        );
      }
      ensureAutoScrollLoop();
    };

    const onMouseUp = () => {
      finishDragSelect();
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [
    applyRangeSelection,
    beginDragSelect,
    ensureAutoScrollLoop,
    finishDragSelect,
    hitTestIndexAt,
  ]);

  const toggleSingle = useCallback(
    (asset: GalleryAsset, flatIndex: number, shiftKey: boolean) => {
      if (shiftKey && anchorIndexRef.current !== null) {
        const targetMode: "add" | "remove" = selectedRef.current.has(asset.assetId)
          ? "remove"
          : "add";
        applyRangeSelection(selectedRef.current, anchorIndexRef.current, flatIndex, targetMode);
        return;
      }

      anchorIndexRef.current = flatIndex;
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(asset.assetId)) next.delete(asset.assetId);
        else next.add(asset.assetId);
        return next;
      });
    },
    [applyRangeSelection],
  );

  const handleCheckClick = useCallback(
    (asset: GalleryAsset, flatIndex: number, e: React.MouseEvent) => {
      if (suppressClickRef.current || pickerModeRef.current) return;
      toggleSingle(asset, flatIndex, e.shiftKey);
    },
    [toggleSingle],
  );

  const handleTileClick = useCallback(
    (asset: GalleryAsset, flatIndex: number, e: React.MouseEvent) => {
      if (suppressClickRef.current) return;
      if (pickerModeRef.current) {
        onPickAsset(asset);
        return;
      }
      if (selectedRef.current.size > 0) {
        toggleSingle(asset, flatIndex, e.shiftKey);
        return;
      }
      onOpenViewer(asset, flatIndex);
    },
    [onOpenViewer, onPickAsset, toggleSingle],
  );

  const handleTileMouseDown = useCallback(
    (flatIndex: number, isCheckTarget: boolean, e: React.MouseEvent) => {
      if (e.button !== 0 || pickerModeRef.current) return;
      if (isCheckTarget || selectedRef.current.size > 0) {
        pendingMouseRef.current = {
          armed: true,
          startX: e.clientX,
          startY: e.clientY,
          index: flatIndex,
        };
      }
    },
    [],
  );

  const handleTileTouchStart = useCallback(
    (flatIndex: number, e: React.TouchEvent) => {
      if (pickerModeRef.current) return;
      if (e.touches.length !== 1) {
        if (pendingTouchRef.current.timerId !== null) {
          window.clearTimeout(pendingTouchRef.current.timerId);
          pendingTouchRef.current.timerId = null;
        }
        return;
      }

      const touch = e.touches[0];
      pendingTouchRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        index: flatIndex,
        timerId: window.setTimeout(() => {
          pendingTouchRef.current.timerId = null;
          if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            navigator.vibrate(15);
          }
          beginDragSelect("touch", flatIndex, touch.clientX, touch.clientY);
        }, LONG_PRESS_MS),
      };
    },
    [beginDragSelect],
  );

  return {
    selected,
    selectionMode,
    isDragSelecting,
    clearSelection,
    selectAll,
    toggleGroup,
    handleCheckClick,
    handleTileClick,
    handleTileMouseDown,
    handleTileTouchStart,
  };
}
