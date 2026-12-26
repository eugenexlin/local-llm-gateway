import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, CircularProgress, Skeleton, Typography } from "@mui/material";
import type { GalleryAsset } from "../../hooks/useImageApi";
import { computeJustifiedRows } from "../../utils/justifiedLayout";
import GalleryTile from "./GalleryTile";
import SelectionCheckIcon from "./SelectionCheckIcon";

export interface ShimmerPlaceholder {
  width: number;
  height: number;
  label?: string;
}

interface GalleryDateSectionProps {
  label: string;
  assets: GalleryAsset[];
  startIndex: number;
  containerWidth: number;
  isMobile: boolean;
  mobileCols: number;
  canHover: boolean;
  selected: Set<string>;
  selectionMode: boolean;
  pickerMode: boolean;
  pickedAssetIds: Set<string>;
  dimensionOverrides: Record<string, { width: number; height: number }>;
  shimmer?: ShimmerPlaceholder | null;
  scrollTop: number;
  viewportHeight: number;
  pinnedAssetId?: string | null;
  hiddenHeroAssetId?: string | null;
  onShimmerClick?: () => void;
  onToggleGroup: (assetIds: string[]) => void;
  onTileClick: (asset: GalleryAsset, flatIndex: number, e: React.MouseEvent) => void;
  onCheckClick: (asset: GalleryAsset, flatIndex: number, e: React.MouseEvent) => void;
  onTileMouseDown?: (flatIndex: number, isCheckTarget: boolean, e: React.MouseEvent) => void;
  onTileTouchStart?: (flatIndex: number, e: React.TouchEvent) => void;
  onNaturalDimensions: (assetId: string, w: number, h: number) => void;
}

type LayoutEntry =
  | { kind: "shimmer"; id: string; width: number; height: number; label?: string }
  | { kind: "asset"; id: string; width: number | null; height: number | null; asset: GalleryAsset; flatIndex: number };

const DESKTOP_ROW_HEIGHT = 220;
const DESKTOP_GAP = 4;
const MOBILE_GAP = 2;
const SECTION_HEADER_EST = 42;
const VIRTUAL_OVERSCAN_PX = 680;

const GalleryDateSection: React.FC<GalleryDateSectionProps> = ({
  label,
  assets,
  startIndex,
  containerWidth,
  isMobile,
  mobileCols,
  canHover,
  selected,
  selectionMode,
  pickerMode,
  pickedAssetIds,
  dimensionOverrides,
  shimmer,
  scrollTop,
  viewportHeight,
  pinnedAssetId = null,
  hiddenHeroAssetId = null,
  onShimmerClick,
  onToggleGroup,
  onTileClick,
  onCheckClick,
  onTileMouseDown,
  onTileTouchStart,
  onNaturalDimensions,
}) => {
  const groupIds = useMemo(() => assets.map((a) => a.assetId), [assets]);
  const selectedInGroup = useMemo(() => {
    let count = 0;
    for (const id of groupIds) {
      if (selected.has(id)) count++;
    }
    return count;
  }, [groupIds, selected]);

  const allInGroupSelected = groupIds.length > 0 && selectedInGroup === groupIds.length;
  const someInGroupSelected = selectedInGroup > 0 && !allInGroupSelected;

  const layoutEntries: LayoutEntry[] = useMemo(() => {
    const entries: LayoutEntry[] = [];
    if (shimmer) {
      entries.push({
        kind: "shimmer",
        id: "__shimmer__",
        width: shimmer.width,
        height: shimmer.height,
        label: shimmer.label,
      });
    }
    assets.forEach((asset, idx) => {
      const override = dimensionOverrides[asset.assetId];
      entries.push({
        kind: "asset",
        id: asset.assetId,
        width: asset.width ?? override?.width ?? null,
        height: asset.height ?? override?.height ?? null,
        asset,
        flatIndex: startIndex + idx,
      });
    });
    return entries;
  }, [assets, dimensionOverrides, shimmer, startIndex]);

  const sectionRef = useRef<HTMLDivElement | null>(null);
  const [sectionTop, setSectionTop] = useState(0);

  const justifiedRows = useMemo(() => {
    if (isMobile) return [];
    const usableWidth = containerWidth > 0 ? containerWidth : 900;
    return computeJustifiedRows(layoutEntries, usableWidth, DESKTOP_ROW_HEIGHT, DESKTOP_GAP);
  }, [isMobile, layoutEntries, containerWidth]);

  const mobileRows = useMemo(() => {
    if (!isMobile) return [];
    const cols = Math.max(1, mobileCols);
    const rows: LayoutEntry[][] = [];
    for (let i = 0; i < layoutEntries.length; i += cols) {
      rows.push(layoutEntries.slice(i, i + cols));
    }
    return rows;
  }, [isMobile, layoutEntries, mobileCols]);

  const mobileCellSize = useMemo(() => {
    const cols = Math.max(1, mobileCols);
    const usable = containerWidth > 0 ? containerWidth : 360;
    return Math.max(48, (usable - (cols - 1) * MOBILE_GAP) / cols);
  }, [containerWidth, mobileCols]);

  useLayoutEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const top = el.offsetTop;
    setSectionTop((prev) => (Math.abs(prev - top) > 1 ? top : prev));
  }, [containerWidth, isMobile, mobileCols, layoutEntries.length, startIndex]);

  const visStart = scrollTop - VIRTUAL_OVERSCAN_PX;
  const visEnd = scrollTop + Math.max(600, viewportHeight) + VIRTUAL_OVERSCAN_PX;
  const isRangeVisible = (relY: number, height: number) => {
    const absTop = sectionTop + SECTION_HEADER_EST + relY;
    return absTop + height >= visStart && absTop <= visEnd;
  };

  const renderShimmerBox = (w?: number, h?: number, isSquare?: boolean, text?: string) => (
    <Box
      key="__shimmer__"
      role="button"
      tabIndex={0}
      aria-label="Open active generation"
      onClick={() => onShimmerClick?.()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onShimmerClick?.();
        }
      }}
      sx={{
        position: "relative",
        width: isSquare ? "100%" : w,
        height: isSquare ? undefined : h,
        aspectRatio: isSquare ? "1 / 1" : undefined,
        borderRadius: isSquare ? 0 : "2px",
        overflow: "hidden",
        bgcolor: "action.hover",
        cursor: "pointer",
        "&:hover .shimmer-overlay": {
          bgcolor: "rgba(0, 0, 0, 0.34)",
        },
      }}
    >
      <Skeleton variant="rectangular" width="100%" height="100%" animation="wave" />
      <Box
        className="shimmer-overlay"
        sx={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 0.75,
          px: 1,
          textAlign: "center",
          bgcolor: "rgba(0, 0, 0, 0.22)",
          transition: "background-color 140ms ease",
        }}
      >
        <CircularProgress size={22} sx={{ color: "primary.light" }} />
        {text && (
          <Typography variant="caption" sx={{ color: "#fff", fontWeight: 500, fontSize: 11 }}>
            {text}
          </Typography>
        )}
      </Box>
    </Box>
  );

  return (
    <Box ref={sectionRef} sx={{ mb: isMobile ? 1.5 : 2.5 }}>
      {/* Sticky Date Header */}
      <Box
        sx={{
          position: "sticky",
          top: 0,
          zIndex: 8,
          display: "flex",
          alignItems: "center",
          gap: 1,
          px: isMobile ? 1.25 : 0.5,
          py: 1,
          backdropFilter: "blur(10px)",
          bgcolor: (theme) =>
            theme.palette.mode === "dark"
              ? "rgba(18, 18, 18, 0.82)"
              : "rgba(245, 245, 245, 0.85)",
          ...(canHover && !pickerMode
            ? {
                "&:hover .group-check": { opacity: 1 },
              }
            : {}),
        }}
      >
        {!pickerMode && groupIds.length > 0 && (
          <Box
            className="group-check"
            role="checkbox"
            aria-checked={allInGroupSelected ? true : someInGroupSelected ? "mixed" : false}
            aria-label={`Select all images from ${label}`}
            onClick={() => onToggleGroup(groupIds)}
            sx={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              color: "text.secondary",
              opacity: selectionMode || allInGroupSelected || someInGroupSelected ? 1 : 0,
              width: selectionMode || canHover ? 24 : 0,
              overflow: "hidden",
              transition: "opacity 140ms ease, width 140ms ease",
            }}
          >
            <SelectionCheckIcon
              variant={
                allInGroupSelected
                  ? "selected"
                  : someInGroupSelected
                    ? "partial"
                    : selectionMode
                      ? "unselected-mode"
                      : "hover-browse"
              }
              size={20}
              darkSurface={false}
            />
          </Box>
        )}

        <Typography
          variant="subtitle2"
          sx={{
            fontWeight: 600,
            fontSize: isMobile ? "0.875rem" : "0.95rem",
            letterSpacing: "0.01em",
            color: "text.primary",
          }}
        >
          {label}
        </Typography>
      </Box>

      {/* Mobile Virtualized Square Grid */}
      {isMobile ? (
        <Box sx={{ display: "flex", flexDirection: "column", gap: `${MOBILE_GAP}px` }}>
          {mobileRows.map((rowItems, rowIdx) => {
            const relY = rowIdx * (mobileCellSize + MOBILE_GAP);
            const hasPinned = Boolean(
              pinnedAssetId &&
                rowItems.some((it) => it.kind === "asset" && it.asset.assetId === pinnedAssetId),
            );
            const mounted = hasPinned || isRangeVisible(relY, mobileCellSize);
            if (!mounted) {
              return (
                <Box
                  key={`m-ph-${rowIdx}`}
                  sx={{ height: mobileCellSize, flexShrink: 0 }}
                />
              );
            }
            return (
              <Box
                key={`m-row-${rowIdx}`}
                sx={{
                  display: "grid",
                  gridTemplateColumns: `repeat(${mobileCols}, minmax(0, 1fr))`,
                  gap: `${MOBILE_GAP}px`,
                }}
              >
                {rowItems.map((entry) =>
                  entry.kind === "shimmer" ? (
                    renderShimmerBox(undefined, undefined, true, entry.label)
                  ) : (
                    <GalleryTile
                      key={entry.asset.assetId}
                      asset={entry.asset}
                      flatIndex={entry.flatIndex}
                      isSquare
                      isSelected={selected.has(entry.asset.assetId)}
                      selectionMode={selectionMode}
                      pickerMode={pickerMode}
                      alreadyPicked={pickedAssetIds.has(entry.asset.assetId)}
                      canHover={canHover}
                      hiddenForHero={hiddenHeroAssetId === entry.asset.assetId}
                      onTileClick={onTileClick}
                      onCheckClick={onCheckClick}
                      onTileMouseDown={onTileMouseDown}
                      onTileTouchStart={onTileTouchStart}
                      onNaturalDimensions={onNaturalDimensions}
                    />
                  ),
                )}
              </Box>
            );
          })}
        </Box>
      ) : (
        /* Desktop Virtualized Justified Full-Aspect-Ratio Rows */
        <Box sx={{ display: "flex", flexDirection: "column", gap: `${DESKTOP_GAP}px` }}>
          {(() => {
            let accY = 0;
            return justifiedRows.map((row, rowIdx) => {
              const relY = accY;
              accY += row.height + DESKTOP_GAP;
              const hasPinned = Boolean(
                pinnedAssetId &&
                  row.items.some(({ item }) => item.kind === "asset" && item.asset.assetId === pinnedAssetId),
              );
              const mounted = hasPinned || isRangeVisible(relY, row.height);
              if (!mounted) {
                return (
                  <Box
                    key={`d-ph-${rowIdx}`}
                    sx={{ height: row.height, flexShrink: 0 }}
                  />
                );
              }
              return (
                <Box
                  key={`d-row-${rowIdx}`}
                  sx={{
                    display: "flex",
                    flexDirection: "row",
                    gap: `${DESKTOP_GAP}px`,
                    height: row.height,
                  }}
                >
                  {row.items.map(({ item, width, height }) =>
                    item.kind === "shimmer" ? (
                      renderShimmerBox(width, height, false, item.label)
                    ) : (
                      <GalleryTile
                        key={item.asset.assetId}
                        asset={item.asset}
                        flatIndex={item.flatIndex}
                        width={width}
                        height={height}
                        isSquare={false}
                        isSelected={selected.has(item.asset.assetId)}
                        selectionMode={selectionMode}
                        pickerMode={pickerMode}
                        alreadyPicked={pickedAssetIds.has(item.asset.assetId)}
                        canHover={canHover}
                        hiddenForHero={hiddenHeroAssetId === item.asset.assetId}
                        onTileClick={onTileClick}
                        onCheckClick={onCheckClick}
                        onTileMouseDown={onTileMouseDown}
                        onTileTouchStart={onTileTouchStart}
                        onNaturalDimensions={onNaturalDimensions}
                      />
                    ),
                  )}
                </Box>
              );
            });
          })()}
        </Box>
      )}
    </Box>
  );
};

export default GalleryDateSection;
