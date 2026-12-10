import { useEffect, useRef, useState } from "react";
import {
  BackgroundRender,
  MeshGradientRenderer,
  type AbstractBaseRenderer,
} from "@applemusic-like-lyrics/core";
import { readLowFreqVolume } from "../hooks/useAudioEngine";
import { buildProxiedCoverUrl, resizeCover } from "../lib/format";
import { reducedMotion } from "../lib/liquid-glass.js";
import { usePlayerStore } from "../store/usePlayerStore";

interface FluidMeshBackdropProps {
  coverUrl?: string;
  trackId: number;
  isPlaying: boolean;
  hasLyric?: boolean;
  active?: boolean;
}

/**
 * Apple Music fluid WebGL mesh gradient backdrop powered by AMLL `MeshGradientRenderer`.
 *
 * Production safeguards (from AMLL + SPlayer):
 * 1. Routes NetEase CDN artwork through local Rust Axum `/cover` CORS proxy.
 * 2. Drives `setLowFreqVolume()` via Web Audio FFT bass analysis (0-280Hz).
 * 3. Pauses immediately on close and delays WebGL `dispose()` by 500ms on unmount
 *    to eliminate black-frame flashes during the 300ms exit transition.
 */
export function FluidMeshBackdrop({
  coverUrl,
  isPlaying,
  hasLyric = true,
  active = true,
}: FluidMeshBackdropProps) {
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const bgRef = useRef<AbstractBaseRenderer | null>(null);
  const [webglReady, setWebglReady] = useState(true);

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

    bg.setFPS(30);
    bg.setRenderScale(0.5);
    bg.setStaticMode(reducedMotion.matches);
    bg.setFlowSpeed(isPlaying ? 2 : 0.35);
    bg.setHasLyric(hasLyric);
    if (!active || reducedMotion.matches) {
      bg.pause();
    } else {
      bg.resume();
    }

    host.appendChild(el);
    bgRef.current = bg;
    setWebglReady(true);

    return () => {
      bgRef.current = null;
      // SPlayer safeguard: freeze last frame immediately, release WebGL context after exit transition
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
    void bg.setAlbum(proxiedCover, false).catch(() => {});
  }, [proxiedCover]);

  // Sync playback flow speed & pause state
  useEffect(() => {
    const bg = bgRef.current;
    if (!bg) return;
    bg.setHasLyric(hasLyric);
    if (!active || reducedMotion.matches) {
      bg.pause();
      return;
    }
    bg.setFlowSpeed(isPlaying ? 2 : 0.35);
    bg.resume();
  }, [active, isPlaying, hasLyric]);

  // Drive AMLL bass-reactive zoom pulse at ~30fps while playing
  useEffect(() => {
    const bg = bgRef.current;
    if (!bg) return;
    if (!active || !isPlaying || reducedMotion.matches) {
      bg.setLowFreqVolume(0);
      return;
    }

    let rafId = 0;
    let lastPush = 0;
    const tick = (now: number) => {
      if (now - lastPush >= 32) {
        lastPush = now;
        bg.setLowFreqVolume(readLowFreqVolume());
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [active, isPlaying]);

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden pointer-events-none bg-[#101014]"
      style={{ contain: "strict" }}
    >
      {/* Static blurred cover base visible before WebGL first frame or when WebGL is unavailable */}
      {fallbackCover && (
        <div
          className="absolute -inset-12 bg-cover bg-center transition-[background-image] duration-700"
          style={{
            backgroundImage: `url(${fallbackCover})`,
            opacity: webglReady ? 0.38 : 0.72,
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
