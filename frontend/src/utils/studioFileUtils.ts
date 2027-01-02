import { isVideoAsset, type GalleryAsset, type StudioUploadItem } from "../hooks/useImageApi";

export function readFileAsUploadItem(file: File): Promise<StudioUploadItem> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.onloadend = () => {
      const dataUrl = String(reader.result || "");
      const img = new Image();
      img.onload = () =>
        resolve({
          dataUrl,
          name: file.name,
          width: img.naturalWidth || undefined,
          height: img.naturalHeight || undefined,
        });
      img.onerror = () => resolve({ dataUrl, name: file.name });
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function triggerAssetDownload(asset: GalleryAsset): void {
  const a = document.createElement("a");
  a.href = asset.url;
  if (isVideoAsset(asset)) {
    const ext = asset.mimeType.includes("webm")
      ? "webm"
      : asset.mimeType.includes("avi")
        ? "avi"
        : "mp4";
    a.download = `video-${asset.assetId}.${ext}`;
  } else {
    a.download = `image-${asset.assetId}.png`;
  }
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
