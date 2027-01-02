import { useCallback, useEffect, useRef, useState } from "react";
import type { GalleryAsset, GalleryMediaFilter, StudioUploadItem } from "./useImageApi";
import { readFileAsUploadItem } from "../utils/studioFileUtils";

const PAGE_SIZE = 48;

export interface GallerySnackbar {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export type PurgeConfirmRequest =
  | { kind: "ids"; ids: string[] }
  | { kind: "empty-trash"; count: number };

interface UseGalleryFeedOptions {
  trashTab: boolean;
  mediaFilter: GalleryMediaFilter;
  onTrashTabChange: (isTrash: boolean) => void;
  listImages: (opts?: {
    media?: GalleryMediaFilter;
    onlyDeleted?: boolean;
    limit?: number;
    offset?: number;
  }) => Promise<{ assets: GalleryAsset[]; total: number }>;
  uploadImages: (items: StudioUploadItem[]) => Promise<GalleryAsset[]>;
  removeImage: (id: string, purge?: boolean) => Promise<void>;
  removeManyImages: (ids: string[], purge?: boolean) => Promise<number>;
  emptyTrashApi: () => Promise<number>;
  restoreManyImages: (ids: string[]) => Promise<void>;
  onSnackbar: (sb: GallerySnackbar) => void;
}

export function useGalleryFeed({
  trashTab,
  mediaFilter,
  onTrashTabChange,
  listImages,
  uploadImages,
  removeImage,
  removeManyImages,
  emptyTrashApi,
  restoreManyImages,
  onSnackbar,
}: UseGalleryFeedOptions) {
  const trashTabRef = useRef(trashTab);
  trashTabRef.current = trashTab;
  const setTrashTab = onTrashTabChange;

  const [assets, setAssets] = useState<GalleryAsset[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadedForTrash, setLoadedForTrash] = useState<boolean | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fetchSeqRef = useRef(0);

  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const viewerIndexRef = useRef<number | null>(null);
  viewerIndexRef.current = viewerIndex;

  const [confirmPurge, setConfirmPurge] = useState<PurgeConfirmRequest | null>(null);

  const fetchGallery = useCallback(
    async (offset: number, append: boolean, forTrash: boolean, silent = false) => {
      const seq = ++fetchSeqRef.current;
      if (append) setLoadingMore(true);
      else if (!silent) setLoading(true);
      try {
        const res = await listImages({
          limit: PAGE_SIZE,
          offset,
          media: forTrash ? "all" : mediaFilter,
          onlyDeleted: forTrash || undefined,
        });
        if (seq !== fetchSeqRef.current) return [];
        setTotal(res.total);
        setAssets((prev) => {
          if (!append) return res.assets;
          const seen = new Set(prev.map((a) => a.assetId));
          const merged = [...prev];
          for (const item of res.assets) {
            if (!seen.has(item.assetId)) merged.push(item);
          }
          return merged;
        });
        if (!append) setLoadedForTrash(forTrash);
        setError(null);
        return res.assets;
      } catch (e) {
        if (seq !== fetchSeqRef.current) return [];
        setError(e instanceof Error ? e.message : String(e));
        return [];
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [listImages, mediaFilter],
  );

  useEffect(() => {
    setViewerIndex(null);
    void fetchGallery(0, false, trashTab);
  }, [trashTab, mediaFilter, fetchGallery]);

  const hasMore = assets.length < total;
  const loadMore = useCallback(() => {
    if (!hasMore || loading || loadingMore) return;
    void fetchGallery(assets.length, true, trashTab);
  }, [assets.length, fetchGallery, hasMore, loading, loadingMore, trashTab]);

  const prependAssets = useCallback((produced: GalleryAsset[]) => {
    if (trashTabRef.current || produced.length === 0) return;
    setAssets((prev) => {
      const seen = new Set(prev.map((a) => a.assetId));
      const fresh = produced.filter((a) => !seen.has(a.assetId));
      if (fresh.length === 0) return prev;
      setTotal((t) => t + fresh.length);
      return [...fresh.reverse(), ...prev];
    });
  }, []);

  const uploadToGallery = useCallback(
    async (files: FileList) => {
      setUploading(true);
      try {
        const items = await Promise.all(Array.from(files).slice(0, 20).map(readFileAsUploadItem));
        const uploaded = await uploadImages(items);
        if (trashTab) {
          setTrashTab(false);
        } else {
          setAssets((prev) => [...uploaded, ...prev]);
          setTotal((t) => t + uploaded.length);
        }
        onSnackbar({
          message: `Uploaded ${uploaded.length} image${uploaded.length === 1 ? "" : "s"} to gallery`,
        });
      } catch (e) {
        onSnackbar({ message: e instanceof Error ? e.message : "Upload failed" });
      } finally {
        setUploading(false);
      }
    },
    [onSnackbar, trashTab, uploadImages],
  );

  const deleteIds = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const prevAssets = assets;
      const remaining = assets.filter((a) => !idSet.has(a.assetId));
      setAssets(remaining);
      setTotal((t) => Math.max(0, t - ids.length));
      if (viewerIndex !== null) {
        setViewerIndex(remaining.length === 0 ? null : Math.min(viewerIndex, remaining.length - 1));
      }
      try {
        if (ids.length === 1) await removeImage(ids[0]);
        else await removeManyImages(ids);
        onSnackbar({
          message: `Moved ${ids.length} image${ids.length === 1 ? "" : "s"} to Trash`,
          actionLabel: "Undo",
          onAction: () => void restoreManyImages(ids).then(() => fetchGallery(0, false, trashTab)),
        });
      } catch (e) {
        setAssets(prevAssets);
        setTotal((t) => t + ids.length);
        onSnackbar({ message: e instanceof Error ? e.message : "Delete failed" });
      }
    },
    [assets, fetchGallery, onSnackbar, removeImage, removeManyImages, restoreManyImages, trashTab, viewerIndex],
  );

  const restoreIds = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const remaining = assets.filter((a) => !idSet.has(a.assetId));
      setAssets(remaining);
      setTotal((t) => Math.max(0, t - ids.length));
      if (viewerIndex !== null) {
        setViewerIndex(remaining.length === 0 ? null : Math.min(viewerIndex, remaining.length - 1));
      }
      await restoreManyImages(ids);
      onSnackbar({ message: `Restored ${ids.length} image${ids.length === 1 ? "" : "s"}` });
    },
    [assets, onSnackbar, restoreManyImages, viewerIndex],
  );

  const executePurgeConfirm = useCallback(async () => {
    const req = confirmPurge;
    if (!req) return;
    setConfirmPurge(null);

    if (req.kind === "empty-trash") {
      try {
        const deleted = await emptyTrashApi();
        setAssets([]);
        setTotal(0);
        setViewerIndex(null);
        onSnackbar({
          message: `Permanently deleted ${deleted} image${deleted === 1 ? "" : "s"}`,
        });
      } catch (e) {
        onSnackbar({ message: e instanceof Error ? e.message : "Failed to empty trash" });
      }
      return;
    }

    const ids = req.ids;
    const idSet = new Set(ids);
    const prevAssets = assets;
    const remaining = assets.filter((a) => !idSet.has(a.assetId));
    setAssets(remaining);
    setTotal((t) => Math.max(0, t - ids.length));
    if (viewerIndex !== null) {
      setViewerIndex(remaining.length === 0 ? null : Math.min(viewerIndex, remaining.length - 1));
    }
    try {
      if (ids.length === 1) await removeImage(ids[0], true);
      else await removeManyImages(ids, true);
      onSnackbar({
        message: `Permanently deleted ${ids.length} image${ids.length === 1 ? "" : "s"}`,
      });
    } catch (e) {
      setAssets(prevAssets);
      setTotal((t) => t + ids.length);
      onSnackbar({ message: e instanceof Error ? e.message : "Permanent delete failed" });
    }
  }, [assets, confirmPurge, emptyTrashApi, onSnackbar, removeImage, removeManyImages, viewerIndex]);

  return {
    trashTab,
    trashTabRef,
    setTrashTab,
    assets,
    total,
    loading,
    loadedForTrash,
    loadingMore,
    hasMore,
    error,
    uploading,
    viewerIndex,
    viewerIndexRef,
    setViewerIndex,
    confirmPurge,
    setConfirmPurge,
    fetchGallery,
    loadMore,
    prependAssets,
    uploadToGallery,
    deleteIds,
    restoreIds,
    executePurgeConfirm,
  };
}
