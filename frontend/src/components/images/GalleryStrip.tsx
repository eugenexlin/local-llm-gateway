/**
 * P4.3 — Image gallery grid (gallery strip on right side of Image Studio).
 */
import React, { useEffect, useState } from "react";
import { Box, IconButton, Typography, Skeleton, Tooltip } from "@mui/material";
import DeleteIcon from "@mui/icons-material/Delete";
import DownloadIcon from "@mui/icons-material/Download";
import ImageIcon from "@mui/icons-material/Image";
import { useImageApi } from "../../hooks/useImageApi";

interface GalleryStripProps {
  refreshKey?: number;
  onSelect?: (assetId: string, url: string) => void;
}

const PAGE_SIZE = 12;

/**
 * Paginated image gallery grid.  Images are loaded on mount and
 * automatically refreshed when the `refreshKey` prop changes.
 */
const GalleryStrip: React.FC<GalleryStripProps> = ({ refreshKey, onSelect }) => {
  const api = useImageApi();
  const [assets, setAssets] = useState<{ assetId: string; url: string; createdAt: number }[]>([]);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadPage = (offset: number) => {
    api
      .list({ limit: PAGE_SIZE, offset })
      .then((res) => {
        setTotal(res.total);
        setAssets(res.assets.map((a) => ({ assetId: a.assetId, url: a.url, createdAt: a.createdAt })));
        setError(null);
      })
      .catch((e) => setError(e?.message ?? String(e)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadPage(page * PAGE_SIZE);
  }, [page, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1, height: "100%" }}>
      {/* Toolbar */}
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Typography variant="subtitle2">Gallery ({total})</Typography>
        <Box sx={{ display: "flex", gap: 0.5 }}>
          <IconButton size="small" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
            Prev
          </IconButton>
          <IconButton size="small" disabled={(page + 1) * PAGE_SIZE >= total} onClick={() => setPage((p) => p + 1)}>
            Next
          </IconButton>
        </Box>
      </Box>

      {/* Error */}
      {error && (
        <Typography variant="caption" color="error.main">
          {error}
        </Typography>
      )}

      {/* Loading skeletons */}
      {loading && (
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(80px, 1fr)))", gap: 0.5 }}>
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} variant="rectangular" width="100%" height={80} />
          ))}
        </Box>
      )}

      {/* Image grid */}
      {!loading && assets.length === 0 && (
        <Box sx={{ textAlign: "center", py: 4 }}>
          <ImageIcon sx={{ fontSize: 32, opacity: 0.3 }} />
          <Typography variant="caption" color="text.secondary">
            No images yet. Generate or upload one!
          </Typography>
        </Box>
      )}
      {!loading && (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(80px, 1fr)))",
            gap: 0.5,
            overflow: "auto",
            maxHeight: "calc(100vh - 260px))",
          }}
        >
          {assets.map((a) => (
            <Tooltip key={a.assetId} title={`Created ${new Date(a.createdAt).toLocaleString()}`} placement="top">
              <Box
                sx={{
                  position: "relative",
                  cursor: "pointer",
                  "&:hover .actions": { opacity: 1 },
                  aspectRatio: "1",
                  borderRadius: 1,
                  overflow: "hidden",
                  border: "1px solid",
                  borderColor: "divider",
                }}
                onClick={() => onSelect?.(a.assetId, a.url)}
              >
                <Box component="img" src={a.url} loading="lazy" sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                <Box className="actions" sx={{ position: "absolute", top: 2, right: 2, display: "flex", gap: 0.25, opacity: 0, transition: "opacity .15s" }}>
                  <IconButton
                    size="small"
                    onClick={(e) => {
                      e.stopPropagation();
                      const a2 = document.createElement("a");
                      a2.href = a.url;
                      a2.download = `image-${a.assetId}.png`;
                      a2.click();
                    }}
                  >
                    <DownloadIcon fontSize="inherit" />
                  </IconButton>
                  <IconButton
                    size="small"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm("Delete this image?")) {
                        api.remove(a.assetId).then(() => loadPage(page * PAGE_SIZE));
                      }
                    }}
                  >
                    <DeleteIcon fontSize="inherit" />
                  </IconButton>
                </Box>
              </Box>
            </Tooltip>
          ))}
        </Box>
      )}
    </Box>
  );
};

export default GalleryStrip;
