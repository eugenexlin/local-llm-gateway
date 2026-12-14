import React, { useMemo } from "react";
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

  const justifiedRows = useMemo(() => {
    if (isMobile) return [];
    const usableWidth = containerWidth > 0 ? containerWidth : 900;
    return computeJustifiedRows(layoutEntries, usableWidth, DESKTOP_ROW_HEIGHT, DESKTOP_GAP);
  }, [isMobile, layoutEntries, containerWidth]);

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
    <Box sx={{ mb: isMobile ? 1.5 : 2.5 }}>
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

      {/* Mobile Square Grid */}
      {isMobile ? (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: `repeat(${mobileCols}, minmax(0, 1fr))`,
            gap: "2px",
          }}
        >
          {shimmer && renderShimmerBox(undefined, undefined, true, shimmer.label)}
          {assets.map((asset, idx) => (
            <GalleryTile
              key={asset.assetId}
              asset={asset}
              flatIndex={startIndex + idx}
              isSquare
              isSelected={selected.has(asset.assetId)}
              selectionMode={selectionMode}
              pickerMode={pickerMode}
              alreadyPicked={pickedAssetIds.has(asset.assetId)}
              canHover={canHover}
              onTileClick={onTileClick}
              onCheckClick={onCheckClick}
              onTileMouseDown={onTileMouseDown}
              onTileTouchStart={onTileTouchStart}
              onNaturalDimensions={onNaturalDimensions}
            />
          ))}
        </Box>
      ) : (
        /* Desktop Justified Full-Aspect-Ratio Rows */
        <Box sx={{ display: "flex", flexDirection: "column", gap: `${DESKTOP_GAP}px` }}>
          {justifiedRows.map((row, rowIdx) => (
            <Box
              key={rowIdx}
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
                    onTileClick={onTileClick}
                    onCheckClick={onCheckClick}
                    onTileMouseDown={onTileMouseDown}
                    onTileTouchStart={onTileTouchStart}
                    onNaturalDimensions={onNaturalDimensions}
                  />
                ),
              )}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};

export default GalleryDateSection;
