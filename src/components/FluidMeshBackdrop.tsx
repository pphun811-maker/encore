import { useEffect, useRef, useState } from "react";
import {
  BackgroundRender,
  MeshGradientRenderer,
  type AbstractBaseRenderer,
} from "@applemusic-like-lyrics/core";
import { buildProxiedCoverUrl, resizeCover } from "../lib/format";
import { usePlayerStore } from "../store/usePlayerStore";

interface FluidMeshBackdropProps {
  coverUrl?: string;
  trackId: number;
  isPlaying: boolean;
  hasLyric?: boolean;
  active?: boolean;
  dynamicBackground?: boolean;
}

const FLOW_SPEED_PLAYING = 3.2;
const FLOW_SPEED_PAUSED = 0.8;
// 75 FPS cap (13.33ms interval) aligns cleanly to 60/120/144/240Hz VSync divisors
// without AMLL's modulo frame-drop judder that occurs at 30 or 60 FPS.
const RENDER_FPS_CAP = 75;
const RENDER_SCALE = 0.45;

/**
 * Apple Music fluid WebGL mesh gradient backdrop powered by AMLL `MeshGradientRenderer`.
 *
 * Stability & performance safeguards:
 * 1. Routes NetEase CDN artwork through local Rust Axum `/cover` CORS proxy.
 * 2. Keeps `lowFreqVolume` pinned at 0 — AMLL's MeshGradientRenderer passes raw unsmoothed
 *    `volume` into `(uTime + volume) * 2`, `1 - volume * 2`, and `alpha`, which caused
 *    back-and-forth rotational jerking, UV zoom thrashing, and alpha strobing on bass hits.
 * 3. Uses calm monotonic Apple Music drift speeds (0.55 playing / 0.12 paused) and resets
 *    AMLL's frame clock via `setStaticMode(...)` on resume / visibility restore to avoid
 *    unclamped `frameDelta` jumps.
 * 4. In static mode (`dynamicBackground=false` or `prefers-reduced-motion`), keeps the
 *    renderer unpaused while `active` so album crossfades complete smoothly and AMLL
 *    auto-halts rAF at 0% GPU afterward.
 * 5. Pauses immediately on close and delays WebGL `dispose()` by 500ms on unmount to
 *    eliminate black-frame flashes during the 300ms exit transition.
 */
export function FluidMeshBackdrop({
  coverUrl,
  isPlaying,
  hasLyric = true,
  active = true,
  dynamicBackground = true,
}: FluidMeshBackdropProps) {
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const bgRef = useRef<AbstractBaseRenderer | null>(null);
  const [webglReady, setWebglReady] = useState(true);
  const [albumReady, setAlbumReady] = useState(false);

  const isStatic = !dynamicBackground;
  const targetFlowSpeed = isStatic
    ? 0
    : isPlaying
      ? FLOW_SPEED_PLAYING
      : FLOW_SPEED_PAUSED;

  const activeRef = useRef(active);
  const isStaticRef = useRef(isStatic);
  const flowSpeedRef = useRef(targetFlowSpeed);
  activeRef.current = active;
  isStaticRef.current = isStatic;
  flowSpeedRef.current = targetFlowSpeed;

  const proxiedCover = buildProxiedCoverUrl(coverUrl, proxyPort, 256);
  const fallbackCover = coverUrl ? resizeCover(coverUrl, 128) : "";

  // Mount AMLL MeshGradientRenderer once for overlay lifetime
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!MeshGradientRenderer.isSupported()) {
      setWebglReady(false);
      return;
    }

    let bg: AbstractBaseRenderer;
    try {
      bg = BackgroundRender.new(MeshGradientRenderer);
    } catch {
      setWebglReady(false);
      return;
    }

    const el = bg.getElement();
    el.style.width = "100%";
    el.style.height = "100%";
    el.style.minWidth = "0";
    el.style.minHeight = "0";
    el.style.display = "block";
    el.style.overflow = "hidden";
    el.style.position = "relative";
    el.style.zIndex = "0";

    bg.setFPS(RENDER_FPS_CAP);
    bg.setRenderScale(RENDER_SCALE);
    bg.setLowFreqVolume(0);
    bg.setFlowSpeed(flowSpeedRef.current);
    bg.setHasLyric(hasLyric);
    bg.setStaticMode(isStaticRef.current);

    if (!activeRef.current || document.hidden) {
      bg.pause();
    } else {
      bg.resume();
    }

    host.appendChild(el);
    bgRef.current = bg;
    setWebglReady(true);

    const handleVisibilityChange = () => {
      if (document.hidden) {
        bg.pause();
      } else if (activeRef.current) {
        bg.setLowFreqVolume(0);
        bg.setFlowSpeed(flowSpeedRef.current);
        // Reset AMLL's internal lastFrameTime before resuming to prevent frameDelta spikes
        bg.setStaticMode(isStaticRef.current);
        bg.resume();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      bgRef.current = null;
      // Freeze last frame immediately; release WebGL context after the 300ms exit transition
      try {
        bg.pause();
      } catch {
        // Ignore if already disposed
      }
      window.setTimeout(() => {
        try {
          bg.dispose();
        } catch {
          // Ignore duplicate dispose
        }
      }, 500);
    };
    // Intentionally mount once per overlay lifecycle; reactive props synced in dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync album artwork through CORS-safe local proxy
  useEffect(() => {
    const bg = bgRef.current;
    if (!bg || !proxiedCover) return;
    let cancelled = false;
    void bg
      .setAlbum(proxiedCover, false)
      .then(() => {
        if (!cancelled) setAlbumReady(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [proxiedCover]);

  // Sync playback flow speed, static mode, and active state
  useEffect(() => {
    const bg = bgRef.current;
    if (!bg) return;
    bg.setHasLyric(hasLyric);
    bg.setLowFreqVolume(0);
    bg.setFlowSpeed(targetFlowSpeed);

    if (!active || document.hidden) {
      bg.pause();
      return;
    }

    // Calling setStaticMode resets lastFrameTime = performance.now() inside MeshGradientRenderer
    // so resuming from pause/hidden never jumps frameTime forward.
    bg.setStaticMode(isStatic);
    bg.resume();
  }, [active, hasLyric, isStatic, targetFlowSpeed]);

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden pointer-events-none bg-[#101014]"
      style={{ contain: "strict" }}
    >
      {/* Static blurred cover base visible before WebGL first frame or when WebGL is unavailable */}
      {fallbackCover && (
        <div
          className="absolute -inset-12 bg-cover bg-center transition-opacity duration-500"
          style={{
            backgroundImage: `url(${fallbackCover})`,
            opacity: webglReady && albumReady ? 0 : 0.72,
            filter: "blur(42px) saturate(185%) brightness(0.66)",
            transform: "translateZ(0) scale(1.16)",
          }}
        />
      )}

      {/* AMLL WebGL Hermite MeshGradientRenderer (includes built-in IGN dithering & vignette) */}
      <div ref={hostRef} className="absolute inset-0 w-full h-full" />
    </div>
  );
}
