import { useEffect, useRef, useState } from "react";
import {
  BackgroundRender,
  MeshGradientRenderer,
  type AbstractBaseRenderer,
} from "@applemusic-like-lyrics/core";
import { buildProxiedCoverUrl, resizeCover } from "../lib/format";
import { reducedMotion } from "../lib/liquid-glass.js";
import { usePlayerStore } from "../store/usePlayerStore";

interface FluidMeshBackdropProps {
  coverUrl?: string;
  trackId: number;
  isPlaying: boolean;
  hasLyric?: boolean;
  active?: boolean;
  dynamicBackground?: boolean;
  windowVisible?: boolean;
  windowFocused?: boolean;
}

const FLOW_SPEED_PLAYING = 3.2;
// ~31 FPS (32.26ms interval) cuts GPU/ANGLE submissions by ~2.4x vs 75 FPS while
// avoiding AMLL's 60Hz modulo frame-drop judder on 60/120/144Hz displays.
const RENDER_FPS_CAP = 31;
// Soft blurred ambient gradient looks identical at 0.28 scale while cutting FBO pixel fill ~2.6x.
const RENDER_SCALE = 0.28;
// Safety settle timeout so static mode is guaranteed to stop WebGL rAF even if a cover fails to load.
const STATIC_SETTLE_MS = 1400;

/**
 * Apple Music fluid WebGL mesh gradient backdrop powered by AMLL `MeshGradientRenderer`.
 *
 * Stability & performance safeguards:
 * 1. Routes NetEase CDN artwork through local Rust Axum `/cover` CORS proxy.
 * 2. Keeps `lowFreqVolume` pinned at 0 — AMLL's MeshGradientRenderer passes raw unsmoothed
 *    `volume` into `(uTime + volume) * 2`, `1 - volume * 2`, and `alpha`, which caused
 *    back-and-forth rotational jerking, UV zoom thrashing, and alpha strobing on bass hits.
 * 3. Only animates continuously when actively playing AND the window is visible & focused;
 *    switches to static mode (0% GPU/CPU once cover crossfade completes) when paused,
 *    unfocused, `dynamicBackground=false`, or `prefers-reduced-motion` is enabled.
 * 4. Hard-pauses WebGL immediately when hidden/minimized/closed to tray, and uses a safety
 *    settle timer in static mode so missing/failed covers can never spin rAF indefinitely.
 * 5. Pauses immediately on close and delays WebGL `dispose()` by 500ms on unmount to
 *    eliminate black-frame flashes during the 300ms exit transition.
 */
export function FluidMeshBackdrop({
  coverUrl,
  isPlaying,
  hasLyric = true,
  active = true,
  dynamicBackground = true,
  windowVisible = true,
  windowFocused = true,
}: FluidMeshBackdropProps) {
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const bgRef = useRef<AbstractBaseRenderer | null>(null);
  const staticSettleTimerRef = useRef<number | null>(null);
  const [webglReady, setWebglReady] = useState(true);
  const [albumReady, setAlbumReady] = useState(false);

  const canRender = active && windowVisible;
  const shouldFlow =
    canRender &&
    dynamicBackground &&
    isPlaying &&
    windowFocused &&
    !reducedMotion.matches;
  const isStatic = !shouldFlow;
  const targetFlowSpeed = shouldFlow ? FLOW_SPEED_PLAYING : 0;

  const proxiedCover = buildProxiedCoverUrl(coverUrl, proxyPort, 256);
  const fallbackCover = coverUrl ? resizeCover(coverUrl, 128) : "";

  const canRenderRef = useRef(canRender);
  const isStaticRef = useRef(isStatic);
  const flowSpeedRef = useRef(targetFlowSpeed);
  const hasCoverRef = useRef(Boolean(proxiedCover));
  canRenderRef.current = canRender;
  isStaticRef.current = isStatic;
  flowSpeedRef.current = targetFlowSpeed;
  hasCoverRef.current = Boolean(proxiedCover);

  const clearStaticSettleTimer = () => {
    if (staticSettleTimerRef.current !== null) {
      window.clearTimeout(staticSettleTimerRef.current);
      staticSettleTimerRef.current = null;
    }
  };

  const scheduleStaticSettlePause = (bg: AbstractBaseRenderer) => {
    clearStaticSettleTimer();
    staticSettleTimerRef.current = window.setTimeout(() => {
      staticSettleTimerRef.current = null;
      if (isStaticRef.current && bgRef.current === bg) {
        try {
          bg.pause();
        } catch {
          // Ignore if already disposed
        }
      }
    }, STATIC_SETTLE_MS);
  };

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

    if (!canRenderRef.current || document.hidden || (isStaticRef.current && !hasCoverRef.current)) {
      bg.pause();
    } else {
      bg.resume();
      if (isStaticRef.current) {
        scheduleStaticSettlePause(bg);
      }
    }

    host.appendChild(el);
    bgRef.current = bg;
    setWebglReady(true);

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearStaticSettleTimer();
        bg.pause();
      } else if (canRenderRef.current) {
        bg.setLowFreqVolume(0);
        bg.setFlowSpeed(flowSpeedRef.current);
        bg.setStaticMode(isStaticRef.current);
        if (isStaticRef.current && !hasCoverRef.current) {
          bg.pause();
        } else {
          bg.resume();
          if (isStaticRef.current) {
            scheduleStaticSettlePause(bg);
          } else {
            clearStaticSettleTimer();
          }
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearStaticSettleTimer();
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

    if (canRenderRef.current && !document.hidden) {
      bg.setStaticMode(isStaticRef.current);
      bg.resume();
    }

    void bg
      .setAlbum(proxiedCover, false)
      .then(() => {
        if (cancelled) return;
        setAlbumReady(true);
        if (canRenderRef.current && !document.hidden) {
          bg.setStaticMode(isStaticRef.current);
          bg.resume();
          if (isStaticRef.current) {
            scheduleStaticSettlePause(bg);
          }
        } else {
          bg.pause();
        }
      })
      .catch(() => {
        if (!cancelled && isStaticRef.current) {
          bg.pause();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [proxiedCover]);

  // Sync playback flow speed, static mode, visibility, and focus state
  useEffect(() => {
    const bg = bgRef.current;
    if (!bg) return;
    bg.setHasLyric(hasLyric);
    bg.setLowFreqVolume(0);
    bg.setFlowSpeed(targetFlowSpeed);

    if (!canRender || document.hidden) {
      clearStaticSettleTimer();
      bg.pause();
      return;
    }

    if (isStatic) {
      if (!proxiedCover) {
        clearStaticSettleTimer();
        bg.pause();
        return;
      }
      bg.setStaticMode(true);
      bg.resume();
      scheduleStaticSettlePause(bg);
      return;
    }

    // Calling setStaticMode resets lastFrameTime = performance.now() inside MeshGradientRenderer
    // so resuming from pause/hidden never jumps frameTime forward.
    clearStaticSettleTimer();
    bg.setStaticMode(false);
    bg.resume();
  }, [canRender, hasLyric, isStatic, proxiedCover, targetFlowSpeed]);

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
