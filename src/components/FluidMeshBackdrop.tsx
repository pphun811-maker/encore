import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  BackgroundRender,
  IsolationRenderer,
  MeshGradientRenderer,
  TitaniumRenderer,
  type AbstractBaseRenderer,
} from "@applemusic-like-lyrics/core";
import { getActiveAudioElement } from "../hooks/useAudioEngine";
import {
  getCachedTrackBpm,
  LiveAudioTempoMonitor,
  setCachedTrackBpm,
} from "../lib/audioTempo";
import {
  AuroraCurtainRenderer,
  LiquidOrbsRenderer,
} from "../lib/customBgRenderers";
import { buildProxiedCoverUrl, resizeCover } from "../lib/format";
import { reducedMotion } from "../lib/liquid-glass.js";
import { api, isTauriRuntime, type AudioSpectrumEvent } from "../lib/tauri";
import { usePlayerStore } from "../store/usePlayerStore";
import type { AudioLevel, DynamicBgSpeed, DynamicBgStyle } from "../types/music";

interface FluidMeshBackdropProps {
  coverUrl?: string;
  trackId: number;
  isLocal?: boolean;
  audioLevel?: AudioLevel;
  isPlaying: boolean;
  hasLyric?: boolean;
  active?: boolean;
  dynamicBackground?: boolean;
  style?: DynamicBgStyle;
  speed?: DynamicBgSpeed;
  bpmSync?: boolean;
  windowVisible?: boolean;
  /** True when the immersive overlay itself is visible (false while warming behind a closed overlay). */
  overlayVisible?: boolean;
  onBpmChange?: (bpm: number | null) => void;
}

interface StyleConfig {
  baseFlowSpeed: number;
  renderScale: number;
  supportsLowFreq: boolean;
  needsReadabilityScrim: boolean;
}

const STYLE_CONFIG: Record<DynamicBgStyle, StyleConfig> = {
  // Style 1: AMLL MeshGradientRenderer (fluid warped cover mesh)
  // The mesh warps the cover into broad curved colour fields; at 0.28 those curves were
  // upscaled ~3.6x and showed a stair-stepped edge, so keep it closer to the renderers below.
  1: {
    baseFlowSpeed: 3.2,
    renderScale: 0.6,
    supportsLowFreq: false,
    needsReadabilityScrim: false,
  },
  // Style 2: AMLL IsolationRenderer (4-color OkLab wavy gradient + lightWave)
  2: {
    baseFlowSpeed: 1.15,
    renderScale: 0.34,
    supportsLowFreq: false,
    needsReadabilityScrim: true,
  },
  // Style 3: AMLL TitaniumRenderer (metallic flowing sand + luminous crest)
  3: {
    baseFlowSpeed: 1.0,
    renderScale: 0.58,
    supportsLowFreq: true,
    needsReadabilityScrim: false,
  },
  // Style 4: Custom AuroraCurtainRenderer (layered silk aurora curtains)
  4: {
    baseFlowSpeed: 1.0,
    renderScale: 0.42,
    supportsLowFreq: true,
    needsReadabilityScrim: false,
  },
  // Style 5: Custom LiquidOrbsRenderer (floating liquid bokeh orbs & caustic halos)
  5: {
    baseFlowSpeed: 1.0,
    renderScale: 0.38,
    supportsLowFreq: true,
    needsReadabilityScrim: false,
  },
};

const SPEED_MULTIPLIER: Record<DynamicBgSpeed, number> = {
  1: 0.55,
  2: 1.0,
  3: 1.85,
};

// ~31 FPS (32.26ms interval) cuts GPU/ANGLE submissions by ~2.4x vs 75 FPS while
// avoiding AMLL's 60Hz modulo frame-drop judder on 60/120/144Hz displays.
const RENDER_FPS_CAP = 31;
// Safety settle timeout so static mode is guaranteed to stop WebGL rAF even if a cover fails to load.
const STATIC_SETTLE_MS = 1400;
const TEMPO_APPLY_INTERVAL_MS = 32;
// Debounce background warm-up cover swaps when the overlay is closed on desktop so rapid skipping
// never spins WebGL or queues redundant textures behind the home screen.
const HIDDEN_WARM_COVER_DEBOUNCE_MS = 500;

interface InternalMeshState {
  mesh?: { dispose?: () => void };
  texture?: { dispose?: () => void };
}

interface InternalWebGLRenderer {
  gl?: WebGLRenderingContext | null;
  meshStates?: InternalMeshState[];
}

function getInternalRenderer(bg: AbstractBaseRenderer): InternalWebGLRenderer | null {
  try {
    const wrapped = (bg as unknown as { getRenderer?: () => unknown }).getRenderer?.();
    return (wrapped ?? bg) as InternalWebGLRenderer;
  } catch {
    return null;
  }
}

/**
 * AMLL's `MeshGradientRenderer` appends a new 50x50 mesh + GL texture on every `setAlbum()`
 * and only disposes older entries inside `onRedraw()` once `latest.alpha >= 1.1`. If paused
 * mid-transition or while hidden, older entries would otherwise accumulate unboundedly in VRAM.
 */
function pruneMeshGradientStates(bg: AbstractBaseRenderer): void {
  const renderer = getInternalRenderer(bg);
  const states = renderer?.meshStates;
  if (!Array.isArray(states) || states.length <= 1) return;
  const stale = states.splice(0, states.length - 1);
  for (const state of stale) {
    try {
      state.mesh?.dispose?.();
      state.texture?.dispose?.();
    } catch {
      // Ignore already-disposed GL objects
    }
  }
}

/**
 * Dispose a backdrop renderer and ensure `WEBGL_lose_context` is invoked even on AMLL's
 * `MeshGradientRenderer` (whose own `dispose()` omits `loseContext()`).
 */
function disposeBackdropRenderer(bg: AbstractBaseRenderer): void {
  const gl = getInternalRenderer(bg)?.gl ?? null;
  try {
    bg.dispose();
  } catch {
    // Ignore duplicate dispose
  }
  try {
    if (gl && !gl.isContextLost()) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    // Ignore context loss errors
  }
}

function createRendererForStyle(style: DynamicBgStyle): AbstractBaseRenderer | null {
  try {
    if (style === 2 && IsolationRenderer.isSupported()) {
      const render = BackgroundRender.new(IsolationRenderer);
      render.getRenderer().setOptions({ lightWave: true, dithering: true });
      return render;
    }
    if (style === 3 && TitaniumRenderer.isSupported()) {
      return BackgroundRender.new(TitaniumRenderer);
    }
    if (style === 4 && AuroraCurtainRenderer.isSupported()) {
      return BackgroundRender.new(AuroraCurtainRenderer);
    }
    if (style === 5 && LiquidOrbsRenderer.isSupported()) {
      return BackgroundRender.new(LiquidOrbsRenderer);
    }
    if (MeshGradientRenderer.isSupported()) {
      return BackgroundRender.new(MeshGradientRenderer);
    }
    return null;
  } catch (err) {
    console.warn(`[dynamic-bg] style ${style} init failed, falling back`, err);
    try {
      if (style !== 1 && MeshGradientRenderer.isSupported()) {
        return BackgroundRender.new(MeshGradientRenderer);
      }
    } catch {
      // Ignore fallback error
    }
    return null;
  }
}

/**
 * Multi-style WebGL dynamic backdrop for the immersive player overlay.
 *
 * Styles 1–3 use AMLL's built-in renderers (MeshGradient / Isolation / Titanium);
 * Styles 4–5 use custom low-power WebGL1 procedural shaders (Aurora Curtains / Liquid Orbs).
 * Speed presets (1 / 2 / 3) can optionally combine with real-time Web Audio BPM & rhythm tracking.
 */
export function FluidMeshBackdrop({
  coverUrl,
  trackId,
  isLocal = false,
  audioLevel = "lossless",
  isPlaying,
  hasLyric = true,
  active = true,
  dynamicBackground = true,
  style = 1,
  speed = 2,
  bpmSync = true,
  windowVisible = true,
  overlayVisible = true,
  onBpmChange,
}: FluidMeshBackdropProps) {
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const bgRef = useRef<AbstractBaseRenderer | null>(null);
  const staticSettleTimerRef = useRef<number | null>(null);
  const coverDebounceTimerRef = useRef<number | null>(null);
  const appliedCoverRef = useRef<string>("");
  const pendingCoverRef = useRef<string>("");
  const coverLoadGenRef = useRef<number>(0);
  const tempoMonitorRef = useRef<LiveAudioTempoMonitor | null>(null);
  const lastReportedBpmRef = useRef<number | null>(null);
  const onBpmChangeRef = useRef(onBpmChange);
  onBpmChangeRef.current = onBpmChange;

  const [webglReady, setWebglReady] = useState(true);
  const [albumReady, setAlbumReady] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);
  // A new WebGL canvas is opaque black until its first album-textured frame.
  // Keep both signals required so the blurred cover fallback stays underneath
  // until there is actually something to reveal on the canvas.
  const showFallback = !(webglReady && albumReady && canvasReady);
  const [fallbackMounted, setFallbackMounted] = useState(showFallback);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(
    () => reducedMotion.matches,
  );

  // Unmount the full-screen blur(42px) fallback layer after its 500ms fade-out
  // completes so it does not keep a large blurred GPU texture resident.
  useEffect(() => {
    if (showFallback) {
      setFallbackMounted(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setFallbackMounted(false);
    }, 550);
    return () => window.clearTimeout(timer);
  }, [showFallback]);

  const styleConfig = STYLE_CONFIG[style] ?? STYLE_CONFIG[1];
  const speedMult = SPEED_MULTIPLIER[speed] ?? 1.0;

  const canRender = active && windowVisible;
  const shouldFlow =
    canRender && dynamicBackground && isPlaying && !prefersReducedMotion;
  const isStatic = !shouldFlow;

  // A style swap creates a brand-new canvas, so its readiness must be re-earned
  // instead of inheriting the previous renderer's painted frame.
  useEffect(() => {
    setAlbumReady(false);
    setCanvasReady(false);
  }, [style]);

  // Wait for the cover to load, the overlay to become visible, and one renderer
  // frame to land before fading the WebGL canvas in. The fallback stays at full
  // strength during this window, eliminating the black frame on first open.
  useEffect(() => {
    if (!webglReady || !albumReady || !canRender) return;
    let rafId = 0;
    let settleTimer = 0;
    let checks = 0;

    // AMLL resizes the canvas from its 300x150 default on the first renderer
    // frame; only then is there a non-black texture to reveal underneath.
    const waitForFirstFrame = () => {
      const canvas = hostRef.current?.querySelector("canvas");
      const painted =
        canvas instanceof HTMLCanvasElement &&
        (canvas.width > 300 || canvas.height > 150);
      if (painted) {
        settleTimer = window.setTimeout(() => {
          rafId = requestAnimationFrame(() => setCanvasReady(true));
        }, 64);
        return;
      }
      // Bounded poll (~2s at 60Hz) so a renderer that never resizes its canvas
      // still falls back to the loaded cover instead of staying blurred forever.
      if (++checks < 120) rafId = requestAnimationFrame(waitForFirstFrame);
    };

    rafId = requestAnimationFrame(waitForFirstFrame);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (settleTimer) window.clearTimeout(settleTimer);
    };
  }, [webglReady, albumReady, canRender, style]);

  // When BPM sync is enabled: default smoothly to Speed 1 while detecting, then let BPM
  // take full control once detected. When off, manual Speed 1/2/3 drives constant speed.
  const undetectedFallbackSpeed = styleConfig.baseFlowSpeed * SPEED_MULTIPLIER[1];
  const baseTargetFlowSpeed = shouldFlow
    ? bpmSync
      ? undetectedFallbackSpeed
      : styleConfig.baseFlowSpeed * speedMult
    : 0;

  const proxiedCover = buildProxiedCoverUrl(coverUrl, proxyPort, 256);
  const fallbackCover = coverUrl ? resizeCover(coverUrl, 128) : "";

  const canRenderRef = useRef(canRender);
  const isStaticRef = useRef(isStatic);
  const flowSpeedRef = useRef(baseTargetFlowSpeed);
  const hasCoverRef = useRef(Boolean(proxiedCover));
  const hasLyricRef = useRef(hasLyric);
  const proxiedCoverRef = useRef(proxiedCover);
  const overlayVisibleRef = useRef(overlayVisible);
  const isUnmountingRef = useRef(false);

  canRenderRef.current = canRender;
  isStaticRef.current = isStatic;
  flowSpeedRef.current = baseTargetFlowSpeed;
  hasCoverRef.current = Boolean(proxiedCover);
  hasLyricRef.current = hasLyric;
  proxiedCoverRef.current = proxiedCover;
  overlayVisibleRef.current = overlayVisible;

  useEffect(() => {
    isUnmountingRef.current = false;
    return () => {
      isUnmountingRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setPrefersReducedMotion(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  const clearStaticSettleTimer = () => {
    if (staticSettleTimerRef.current !== null) {
      window.clearTimeout(staticSettleTimerRef.current);
      staticSettleTimerRef.current = null;
    }
  };

  const clearCoverDebounceTimer = () => {
    if (coverDebounceTimerRef.current !== null) {
      window.clearTimeout(coverDebounceTimerRef.current);
      coverDebounceTimerRef.current = null;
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

  const applyCoverToRenderer = (bg: AbstractBaseRenderer, cover: string) => {
    if (!cover || bgRef.current !== bg) return;
    clearCoverDebounceTimer();
    const gen = ++coverLoadGenRef.current;
    appliedCoverRef.current = cover;
    pendingCoverRef.current = "";
    pruneMeshGradientStates(bg);

    if (canRenderRef.current) {
      bg.setStaticMode(isStaticRef.current);
      bg.resume();
    }

    void bg
      .setAlbum(cover, false)
      .then(() => {
        if (gen !== coverLoadGenRef.current || bgRef.current !== bg) return;
        setAlbumReady(true);
        if (canRenderRef.current) {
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
        if (gen === coverLoadGenRef.current && isStaticRef.current && bgRef.current === bg) {
          bg.pause();
        }
      });
  };

  // Mount (or hot-swap) the selected WebGL renderer when `style` changes
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const bg = createRendererForStyle(style);
    if (!bg) {
      setWebglReady(false);
      return;
    }

    const cfg = STYLE_CONFIG[style] ?? STYLE_CONFIG[1];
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
    bg.setRenderScale(cfg.renderScale);
    bg.setLowFreqVolume(0);
    bg.setFlowSpeed(flowSpeedRef.current);
    bg.setHasLyric(hasLyricRef.current);
    bg.setStaticMode(isStaticRef.current);

    if (
      !canRenderRef.current ||
      (isStaticRef.current && !hasCoverRef.current)
    ) {
      bg.pause();
    } else {
      bg.resume();
      if (isStaticRef.current) {
        scheduleStaticSettlePause(bg);
      }
    }

    host.appendChild(el);
    bgRef.current = bg;
    appliedCoverRef.current = "";
    pendingCoverRef.current = "";
    setWebglReady(true);

    // Feed current cover immediately when renderable; defer if hidden/minimized so
    // paused renderers never accumulate textures/meshes in VRAM.
    const currentCover = proxiedCoverRef.current;
    if (currentCover) {
      if (canRenderRef.current) {
        applyCoverToRenderer(bg, currentCover);
      } else {
        pendingCoverRef.current = currentCover;
      }
    }

    return () => {
      coverLoadGenRef.current += 1;
      clearCoverDebounceTimer();
      clearStaticSettleTimer();
      appliedCoverRef.current = "";
      pendingCoverRef.current = "";
      if (bgRef.current === bg) {
        bgRef.current = null;
      }
      try {
        bg.pause();
      } catch {
        // Ignore if already disposed
      }

      // On overlay exit unmount, keep the last frame visible for 500ms so the
      // 300ms exit animation never flashes black; on live style switch, swap immediately.
      if (isUnmountingRef.current) {
        window.setTimeout(() => {
          disposeBackdropRenderer(bg);
        }, 500);
      } else {
        disposeBackdropRenderer(bg);
      }
    };
  }, [style]);

  // Sync album artwork through CORS-safe local proxy when track cover changes.
  // Never invoke `setAlbum()` while paused/minimized (prevents MeshGradientRenderer
  // from piling up undisposed meshes/textures in VRAM); debounce closed-overlay
  // warm-ups so rapid skipping does not churn WebGL behind the home screen.
  useEffect(() => {
    const bg = bgRef.current;
    clearCoverDebounceTimer();
    if (!bg || !proxiedCover) return;
    if (appliedCoverRef.current === proxiedCover) {
      pendingCoverRef.current = "";
      return;
    }

    if (!canRenderRef.current) {
      pendingCoverRef.current = proxiedCover;
      return;
    }

    if (!overlayVisibleRef.current && appliedCoverRef.current !== "") {
      pendingCoverRef.current = proxiedCover;
      coverDebounceTimerRef.current = window.setTimeout(() => {
        coverDebounceTimerRef.current = null;
        if (bgRef.current === bg && canRenderRef.current && pendingCoverRef.current === proxiedCover) {
          applyCoverToRenderer(bg, proxiedCover);
        }
      }, HIDDEN_WARM_COVER_DEBOUNCE_MS);
      return () => {
        clearCoverDebounceTimer();
      };
    }

    applyCoverToRenderer(bg, proxiedCover);
  }, [proxiedCover]);

  // Sync playback flow speed, static mode, visibility, and focus state
  useEffect(() => {
    const bg = bgRef.current;
    if (!bg) return;
    bg.setHasLyric(hasLyric);
    if (!shouldFlow || !bpmSync || !styleConfig.supportsLowFreq) {
      bg.setLowFreqVolume(0);
    }
    bg.setFlowSpeed(baseTargetFlowSpeed);

    if (!canRender) {
      clearCoverDebounceTimer();
      clearStaticSettleTimer();
      bg.pause();
      return;
    }

    // Flush any single latest cover deferred while minimized or debounced while closed.
    const pendingCover = pendingCoverRef.current;
    if (pendingCover && pendingCover !== appliedCoverRef.current) {
      if (overlayVisible || appliedCoverRef.current === "") {
        applyCoverToRenderer(bg, pendingCover);
        return;
      }
      if (coverDebounceTimerRef.current === null) {
        coverDebounceTimerRef.current = window.setTimeout(() => {
          coverDebounceTimerRef.current = null;
          const latest = pendingCoverRef.current;
          if (bgRef.current === bg && canRenderRef.current && latest && latest !== appliedCoverRef.current) {
            applyCoverToRenderer(bg, latest);
          }
        }, HIDDEN_WARM_COVER_DEBOUNCE_MS);
      }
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

    // Calling setStaticMode resets lastFrameTime inside AMLL & custom renderers
    // so resuming from pause/hidden never jumps frameTime forward.
    clearStaticSettleTimer();
    bg.setStaticMode(false);
    bg.resume();
  }, [
    canRender,
    overlayVisible,
    hasLyric,
    isStatic,
    proxiedCover,
    baseTargetFlowSpeed,
    shouldFlow,
    bpmSync,
    styleConfig.supportsLowFreq,
  ]);

  // Reset tempo monitor cleanly on track change & immediately query fast Rust Symphonia BPM (~50-300ms)
  useEffect(() => {
    if (!tempoMonitorRef.current) {
      tempoMonitorRef.current = new LiveAudioTempoMonitor();
    }
    const monitor = tempoMonitorRef.current;
    monitor.reset(trackId);

    const cached = getCachedTrackBpm(trackId);
    lastReportedBpmRef.current = cached;
    onBpmChangeRef.current?.(cached);

    if (!bpmSync || cached !== null || !isTauriRuntime()) {
      return;
    }

    let cancelled = false;
    void api
      .getTrackBpm(trackId, isLocal, audioLevel)
      .then((bpm) => {
        if (cancelled || bpm === null || !Number.isFinite(bpm)) return;
        setCachedTrackBpm(trackId, bpm);
        const telemetry = monitor.setKnownBpm(trackId, bpm);
        if (lastReportedBpmRef.current !== telemetry.bpm) {
          lastReportedBpmRef.current = telemetry.bpm;
          onBpmChangeRef.current?.(telemetry.bpm);
        }
        const bg = bgRef.current;
        if (bg && !isStaticRef.current) {
          bg.setFlowSpeed(styleConfig.baseFlowSpeed * telemetry.speedMultiplier);
        }
      })
      .catch(() => {
        // Live Web Audio fallback continues seamlessly if offline analysis fails
      });

    return () => {
      cancelled = true;
    };
  }, [trackId, isLocal, audioLevel, bpmSync, styleConfig.baseFlowSpeed]);

  // Real-time BPM & rhythm modulation loop (only active when playing, visible, and bpmSync=true)
  useEffect(() => {
    if (isTauriRuntime()) {
      if (!shouldFlow || !bpmSync) {
        const bg = bgRef.current;
        if (bg) {
          bg.setLowFreqVolume(0);
          bg.setFlowSpeed(baseTargetFlowSpeed);
        }
        if (!bpmSync && lastReportedBpmRef.current !== null) {
          lastReportedBpmRef.current = null;
          onBpmChangeRef.current?.(null);
        }
        void api.audioSetVisualizerActive(false).catch(() => {});
        return;
      }

      if (!tempoMonitorRef.current) {
        tempoMonitorRef.current = new LiveAudioTempoMonitor();
      }
      const monitor = tempoMonitorRef.current;

      // Immediately apply cached/known BPM speed or Speed-1 fallback on frame 0
      const initialCached = getCachedTrackBpm(trackId);
      if (initialCached !== null) {
        const initTelemetry = monitor.setKnownBpm(trackId, initialCached);
        if (lastReportedBpmRef.current !== initTelemetry.bpm) {
          lastReportedBpmRef.current = initTelemetry.bpm;
          onBpmChangeRef.current?.(initTelemetry.bpm);
        }
        bgRef.current?.setFlowSpeed(
          styleConfig.baseFlowSpeed * initTelemetry.speedMultiplier,
        );
      } else {
        bgRef.current?.setFlowSpeed(undetectedFallbackSpeed);
      }

      let disposed = false;
      let unlisten: (() => void) | null = null;
      let lastApplyMs = 0;

      void api.audioSetVisualizerActive(true).catch(() => {});
      void listen<AudioSpectrumEvent>("audio:spectrum", (event) => {
        if (disposed) return;

        const now = performance.now();
        const telemetry = monitor.pushNativeSpectrum(
          trackId,
          event.payload.energy,
          event.payload.flux,
          now,
        );
        if (now - lastApplyMs < TEMPO_APPLY_INTERVAL_MS) return;
        lastApplyMs = now;

        const bg = bgRef.current;
        if (!bg) return;

        const dynamicSpeed =
          telemetry.bpm !== null
            ? styleConfig.baseFlowSpeed * telemetry.speedMultiplier
            : undetectedFallbackSpeed;
        bg.setFlowSpeed(dynamicSpeed);
        bg.setLowFreqVolume(
          styleConfig.supportsLowFreq ? telemetry.energy : 0,
        );

        if (telemetry.bpm !== lastReportedBpmRef.current) {
          lastReportedBpmRef.current = telemetry.bpm;
          onBpmChangeRef.current?.(telemetry.bpm);
        }
      })
        .then((stop) => {
          if (disposed) {
            stop();
            return;
          }
          unlisten = stop;
        })
        .catch(() => {});

      return () => {
        disposed = true;
        unlisten?.();
        unlisten = null;
        void api.audioSetVisualizerActive(false).catch(() => {});
      };
    }

    if (!shouldFlow || !bpmSync) {
      const bg = bgRef.current;
      if (bg) {
        bg.setLowFreqVolume(0);
        bg.setFlowSpeed(baseTargetFlowSpeed);
      }
      if (!bpmSync && lastReportedBpmRef.current !== null) {
        lastReportedBpmRef.current = null;
        onBpmChangeRef.current?.(null);
      }
      return;
    }

    if (!tempoMonitorRef.current) {
      tempoMonitorRef.current = new LiveAudioTempoMonitor();
    }
    const monitor = tempoMonitorRef.current;

    // Immediately apply cached/known BPM speed or Speed-1 fallback on frame 0
    const initialCached = getCachedTrackBpm(trackId);
    if (initialCached !== null) {
      const initTelemetry = monitor.setKnownBpm(trackId, initialCached);
      if (lastReportedBpmRef.current !== initTelemetry.bpm) {
        lastReportedBpmRef.current = initTelemetry.bpm;
        onBpmChangeRef.current?.(initTelemetry.bpm);
      }
      bgRef.current?.setFlowSpeed(
        styleConfig.baseFlowSpeed * initTelemetry.speedMultiplier,
      );
    } else {
      bgRef.current?.setFlowSpeed(undetectedFallbackSpeed);
    }

    let rafId = 0;
    let lastApplyMs = 0;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);

      // Sample audio at native rAF (~16ms floor inside LiveAudioTempoMonitor) to eliminate
      // grid resampling aliasing, while only pushing WebGL uniforms at ~31 Hz.
      const telemetry = monitor.sample(getActiveAudioElement(), trackId, now);
      if (now - lastApplyMs < TEMPO_APPLY_INTERVAL_MS) return;
      lastApplyMs = now;

      const bg = bgRef.current;
      if (!bg) return;

      // Default to Speed 1 while BPM is still undetected so background never freezes
      const dynamicSpeed =
        telemetry.bpm !== null
          ? styleConfig.baseFlowSpeed * telemetry.speedMultiplier
          : undetectedFallbackSpeed;
      bg.setFlowSpeed(dynamicSpeed);

      if (styleConfig.supportsLowFreq) {
        bg.setLowFreqVolume(telemetry.energy);
      } else {
        bg.setLowFreqVolume(0);
      }

      if (telemetry.bpm !== lastReportedBpmRef.current) {
        lastReportedBpmRef.current = telemetry.bpm;
        onBpmChangeRef.current?.(telemetry.bpm);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    shouldFlow,
    bpmSync,
    trackId,
    baseTargetFlowSpeed,
    undetectedFallbackSpeed,
    styleConfig.baseFlowSpeed,
    styleConfig.supportsLowFreq,
  ]);

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden pointer-events-none bg-[#101014]"
      style={{ contain: "strict" }}
    >
      {/* Static blurred cover base visible before WebGL first frame or when WebGL is unavailable */}
      {fallbackCover && fallbackMounted && (
        <div
          className="am-fluid-fallback-blur absolute -inset-12 bg-cover bg-center transition-opacity duration-500"
          style={{
            backgroundImage: `url(${fallbackCover})`,
            opacity: showFallback ? 0.72 : 0,
            filter: "blur(42px) saturate(185%) brightness(0.66)",
            transform: "translateZ(0) scale(1.16)",
          }}
        />
      )}

      {/* Active WebGL renderer canvas (AMLL styles 1-3 or custom shaders 4-5) */}
      <div ref={hostRef} className="absolute inset-0 w-full h-full" />

      {/* Subtle readability scrim for renderers that don't self-darken bright album covers */}
      {styleConfig.needsReadabilityScrim && (
        <div
          className="absolute inset-0 pointer-events-none transition-opacity duration-500"
          style={{
            opacity: hasLyric ? 1 : 0.55,
            background:
              "radial-gradient(ellipse 85% 80% at 50% 48%, rgba(10, 10, 14, 0.18) 0%, rgba(10, 10, 14, 0.48) 100%)",
          }}
        />
      )}
    </div>
  );
}
