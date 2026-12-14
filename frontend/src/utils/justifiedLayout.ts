import type { GalleryAsset } from "../hooks/useImageApi";

export interface LayoutDimensionItem {
  id: string;
  width: number | null;
  height: number | null;
}

export interface JustifiedBox<T extends LayoutDimensionItem> {
  item: T;
  width: number;
  height: number;
}

export interface JustifiedRow<T extends LayoutDimensionItem> {
  items: JustifiedBox<T>[];
  height: number;
}

const MIN_ASPECT = 0.45;
const MAX_ASPECT = 2.6;

export function getSafeAspectRatio(width: number | null, height: number | null): number {
  if (!width || !height || width <= 0 || height <= 0) return 1;
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, width / height));
}

/**
 * Packs items into Google Photos-style justified horizontal rows preserving
 * each item's aspect ratio while keeping strict chronological order.
 */
export function computeJustifiedRows<T extends LayoutDimensionItem>(
  items: T[],
  containerWidth: number,
  targetRowHeight: number = 220,
  gap: number = 4,
): JustifiedRow<T>[] {
  if (items.length === 0 || containerWidth <= 0) return [];

  const rows: JustifiedRow<T>[] = [];
  let currentRow: Array<{ item: T; ratio: number }> = [];
  let sumRatios = 0;

  const flushRow = (isLastRow: boolean) => {
    if (currentRow.length === 0) return;
    const totalGap = gap * (currentRow.length - 1);
    const availableWidth = Math.max(1, containerWidth - totalGap);
    const exactHeight = availableWidth / sumRatios;

    // Prevent a sparse trailing row from stretching far past target height.
    const rowHeight = isLastRow
      ? Math.min(targetRowHeight * 1.15, exactHeight)
      : Math.max(targetRowHeight * 0.65, Math.min(targetRowHeight * 1.45, exactHeight));

    const boxes: JustifiedBox<T>[] = [];
    let usedWidth = 0;

    for (let i = 0; i < currentRow.length; i++) {
      const entry = currentRow[i];
      let w = Math.floor(entry.ratio * rowHeight);
      // Absorb fractional pixel remainder on the last item of full rows so edges align cleanly.
      if (!isLastRow && i === currentRow.length - 1) {
        w = Math.max(1, Math.floor(availableWidth - usedWidth));
      }
      usedWidth += w;
      boxes.push({
        item: entry.item,
        width: w,
        height: Math.round(rowHeight),
      });
    }

    rows.push({
      items: boxes,
      height: Math.round(rowHeight),
    });
    currentRow = [];
    sumRatios = 0;
  };

  for (const item of items) {
    const ratio = getSafeAspectRatio(item.width, item.height);
    currentRow.push({ item, ratio });
    sumRatios += ratio;

    const naturalRowWidth = sumRatios * targetRowHeight + gap * (currentRow.length - 1);
    if (naturalRowWidth >= containerWidth) {
      flushRow(false);
    }
  }

  flushRow(true);
  return rows;
}

export interface DateGroup {
  dateKey: string;
  label: string;
  assets: GalleryAsset[];
}

function toLocalDateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatFriendlyDateLabel(ts: number, now: Date = new Date()): string {
  const d = new Date(ts);
  const todayKey = toLocalDateKey(now.getTime());
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = toLocalDateKey(yesterday.getTime());
  const targetKey = toLocalDateKey(ts);

  if (targetKey === todayKey) return "Today";
  if (targetKey === yesterdayKey) return "Yesterday";

  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, {
    weekday: sameYear ? "short" : undefined,
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

export function groupAssetsByDate(
  assets: GalleryAsset[],
  useDeletedAt: boolean = false,
): DateGroup[] {
  const map = new Map<string, DateGroup>();
  const now = new Date();

  for (const asset of assets) {
    const ts = useDeletedAt && asset.deletedAt ? asset.deletedAt : asset.createdAt;
    const dateKey = toLocalDateKey(ts);
    let group = map.get(dateKey);
    if (!group) {
      group = {
        dateKey,
        label: formatFriendlyDateLabel(ts, now),
        assets: [],
      };
      map.set(dateKey, group);
    }
    group.assets.push(asset);
  }

  return Array.from(map.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
}

const TRASH_RETENTION_MS = 7 * 86_400_000;

export function formatTrashDaysLeft(deletedAt: number | null | undefined, nowMs: number = Date.now()): string | null {
  if (!deletedAt) return null;
  const remainingMs = deletedAt + TRASH_RETENTION_MS - nowMs;
  if (remainingMs <= 0) return "<1d";
  const days = Math.ceil(remainingMs / 86_400_000);
  return `${days}d`;
}
