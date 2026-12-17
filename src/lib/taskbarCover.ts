import { useEffect } from "react";
import { usePlayerStore } from "../store/usePlayerStore";
import { buildProxiedCoverUrl } from "./format";
import { api, isTauriRuntime } from "./tauri";

const THUMB_SIZE = 320;

function rgbaToBase64(data: Uint8ClampedArray): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < data.length; i += chunk) {
    binary += String.fromCharCode(...data.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Feeds the current track's cover art to the Windows taskbar hover thumbnail.
 * The image is decoded/resized in the WebView (already CORS-safe through the
 * local cover proxy) and handed to Rust as square RGBA pixels, so the native
 * side can hand DWM a ready 32bpp bitmap with no image decoding dependency.
 */
export function useTaskbarCover() {
  const picUrl = usePlayerStore(
    (s) => s.queue[s.currentIndex]?.album.picUrl ?? "",
  );
  const proxyPort = usePlayerStore((s) => s.proxyPort);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (!picUrl) {
      void api.setTaskbarCover(0, 0, null).catch(() => {});
      return;
    }

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";

    img.onload = () => {
      if (cancelled) return;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = THUMB_SIZE;
        canvas.height = THUMB_SIZE;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        const iw = img.naturalWidth || THUMB_SIZE;
        const ih = img.naturalHeight || THUMB_SIZE;
        const side = Math.min(iw, ih);
        ctx.drawImage(
          img,
          (iw - side) / 2,
          (ih - side) / 2,
          side,
          side,
          0,
          0,
          THUMB_SIZE,
          THUMB_SIZE,
        );
        const { data } = ctx.getImageData(0, 0, THUMB_SIZE, THUMB_SIZE);
        void api
          .setTaskbarCover(THUMB_SIZE, THUMB_SIZE, rgbaToBase64(data))
          .catch(() => {});
      } catch {
        // Tainted canvas (no proxy yet) — leave the previous thumbnail in place.
      }
    };
    img.onerror = () => {};
    img.src = buildProxiedCoverUrl(picUrl, proxyPort, THUMB_SIZE);

    return () => {
      cancelled = true;
    };
  }, [picUrl, proxyPort]);
}
