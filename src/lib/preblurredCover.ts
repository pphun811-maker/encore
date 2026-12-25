import { useEffect, useState } from "react";
import { usePlayerStore } from "../store/usePlayerStore";
import { buildProxiedCoverUrl } from "./format";

const CANVAS_SIZE = 128;
const CACHE_LIMIT = 40;

interface CacheEntry {
  url: string;
}

const blurCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();

function cacheKey(coverUrl: string, blurPx: number, brightness = 1): string {
  return brightness === 1
    ? `${blurPx}|${coverUrl}`
    : `${blurPx}|b${brightness}|${coverUrl}`;
}

function setCached(key: string, url: string): void {
  if (blurCache.has(key)) {
    blurCache.delete(key);
  } else if (blurCache.size >= CACHE_LIMIT) {
    const oldestKey = blurCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = blurCache.get(oldestKey);
      blurCache.delete(oldestKey);
      if (oldest?.url.startsWith("blob:")) {
        // Defer revocation slightly so any in-flight CSS crossfade finishes cleanly.
        const staleUrl = oldest.url;
        window.setTimeout(() => URL.revokeObjectURL(staleUrl), 4000);
      }
    }
  }
  blurCache.set(key, { url });
}

export function getCachedPreblurredCover(
  coverUrl: string | undefined,
  blurPx: number,
  brightness = 1,
): string | null {
  if (!coverUrl) return null;
  const key = cacheKey(coverUrl, blurPx, brightness);
  const hit = blurCache.get(key);
  if (!hit) return null;
  // Refresh LRU order
  blurCache.delete(key);
  blurCache.set(key, hit);
  return hit.url;
}

/**
 * Bake `blur() + saturate(180%)` once into a tiny 128x128 offscreen texture per
 * cover so full-window ambient layers (RouteAmbient, SidebarAura) scale on the
 * GPU as plain bitmaps instead of running multi-million-pixel live Gaussian
 * blur passes on every resize or compositor frame.
 */
export function loadPreblurredCover(
  coverUrl: string | undefined,
  proxyPort: number | null,
  blurPx: number,
  brightness = 1,
): Promise<string | null> {
  if (!coverUrl) return Promise.resolve(null);
  const cached = getCachedPreblurredCover(coverUrl, blurPx, brightness);
  if (cached) return Promise.resolve(cached);

  const key = cacheKey(coverUrl, blurPx, brightness);
  const existing = inflight.get(key);
  if (existing) return existing;

  const src = buildProxiedCoverUrl(coverUrl, proxyPort, 64);
  const task = new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    let settled = false;
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(null), 3000);

    img.onload = () => {
      try {
        // Use a dedicated 128x128 canvas per cover so concurrent async `toBlob`
        // encodes can never overwrite each other's pixels.
        const canvas = document.createElement("canvas");
        canvas.width = CANVAS_SIZE;
        canvas.height = CANVAS_SIZE;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          finish(null);
          return;
        }
        // Overscan draw bounds so the blur kernel never samples transparent canvas edges.
        const pad = Math.ceil(blurPx * 3) + 6;
        ctx.save();
        ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        ctx.filter =
          brightness === 1
            ? `blur(${blurPx}px) saturate(180%)`
            : `blur(${blurPx}px) saturate(185%) brightness(${brightness})`;
        ctx.drawImage(
          img,
          -pad,
          -pad,
          CANVAS_SIZE + pad * 2,
          CANVAS_SIZE + pad * 2,
        );
        ctx.restore();

        if (
          typeof canvas.toBlob === "function" &&
          typeof URL !== "undefined" &&
          typeof URL.createObjectURL === "function"
        ) {
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                finish(null);
                return;
              }
              const objectUrl = URL.createObjectURL(blob);
              setCached(key, objectUrl);
              finish(objectUrl);
            },
            "image/jpeg",
            0.9,
          );
          return;
        }
        const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
        setCached(key, dataUrl);
        finish(dataUrl);
      } catch {
        // Tainted canvas (e.g. non-Tauri browser preview without CORS proxy) -> CSS fallback.
        finish(null);
      }
    };

    img.onerror = () => finish(null);
    img.src = src;
  }).finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, task);
  return task;
}

export function usePreblurredCover(
  coverUrl: string | undefined,
  blurPx: number,
  brightness = 1,
): string | null {
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const syncCached = getCachedPreblurredCover(coverUrl, blurPx, brightness);
  const [resolved, setResolved] = useState<{
    key: string;
    url: string | null;
  }>(() => ({
    key: coverUrl ? cacheKey(coverUrl, blurPx, brightness) : "",
    url: syncCached,
  }));

  useEffect(() => {
    if (!coverUrl) return;
    const key = cacheKey(coverUrl, blurPx, brightness);
    const cached = getCachedPreblurredCover(coverUrl, blurPx, brightness);
    if (cached) {
      setResolved((prev) =>
        prev.key === key && prev.url === cached ? prev : { key, url: cached },
      );
      return;
    }
    let cancelled = false;
    void loadPreblurredCover(coverUrl, proxyPort, blurPx, brightness).then(
      (url) => {
        if (cancelled || !url) return;
        setResolved({ key, url });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [coverUrl, proxyPort, blurPx, brightness]);

  if (!coverUrl) return null;
  if (syncCached) return syncCached;
  const key = cacheKey(coverUrl, blurPx, brightness);
  return resolved.key === key ? resolved.url : null;
}
