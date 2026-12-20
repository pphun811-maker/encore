import { useEffect, useRef, useState } from "react";
import {
  analyzeFullscreenCoverPalette,
  DEFAULT_FULLSCREEN_PALETTE,
  type FullscreenCoverPalette,
} from "../lib/fullscreenCoverPalette";
import { buildProxiedCoverUrl, resizeCover } from "../lib/format";
import { createCoverPanController } from "../lib/coverPan";
import { MOTION_EASE, MOTION_MS, prefersReducedMotion } from "../lib/motion";
import { reducedMotion } from "../lib/liquid-glass.js";
import { usePreblurredCover } from "../lib/preblurredCover";
import {
  resolveStaticBgAlbumEffect,
  STATIC_BG_SHARED_KEY,
} from "../lib/staticBgAlbum";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { StaticBgStyle } from "../types/music";

const BLUR_SCALE_PER_PX = 0.004;
// Corner Controls / Corner Lyrics re-run the (async) palette analysis with their
// own sampling zones, so the cushions are shown as settled snapshots — a palette
// plus the layout it was analysed for — cross-faded into one another.
const CUSHION_FADE_MS = MOTION_MS.slower + 80;

// The outgoing snapshot fades out beneath the incoming one (which fades in), so
// the two darkenings blend instead of the old one being cut off under the new.
// Stable module-level callback: the animation only starts when a group mounts.
function fadeOutOnMount(element: HTMLDivElement | null) {
  if (!element || prefersReducedMotion()) return;
  element.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: MOTION_MS.slower,
    easing: MOTION_EASE.fade,
    fill: "both",
  });
}

interface CushionSnapshot {
  palette: FullscreenCoverPalette;
  compactControls: boolean;
  cornerLyrics: boolean;
}

function cornerCushion(deep: string, alpha: number, at: string) {
  return `radial-gradient(ellipse 48% 42% at ${at}, rgba(${deep}, ${Math.min(0.44, alpha * 1.12).toFixed(3)}) 0%, rgba(${deep}, ${(alpha * 0.44).toFixed(3)}) 58%, rgba(${deep}, 0) 100%)`;
}

function leftStageCushion(deep: string, alpha: number) {
  return `radial-gradient(ellipse 56% 78% at 25% 54%, rgba(${deep}, ${alpha.toFixed(3)}) 0%, rgba(${deep}, ${(alpha * 0.42).toFixed(3)}) 58%, rgba(${deep}, 0) 100%)`;
}

function rightStageCushion(deep: string, alpha: number) {
  return `radial-gradient(ellipse 62% 84% at 72% 50%, rgba(${deep}, ${alpha.toFixed(3)}) 0%, rgba(${deep}, ${(alpha * 0.44).toFixed(3)}) 60%, rgba(${deep}, 0) 100%)`;
}

function CushionLayers({ snapshot }: { snapshot: CushionSnapshot }) {
  const { palette, compactControls, cornerLyrics } = snapshot;
  const deep = palette.deepToneRgb;
  const left = palette.controls.cushionAlpha;
  const right = palette.lyrics.cushionAlpha;
  return (
    <>
      {left > 0.01 && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            background: compactControls
              ? cornerCushion(deep, left, "16% 88%")
              : leftStageCushion(deep, left),
          }}
        />
      )}
      {right > 0.01 && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            background: cornerLyrics
              ? cornerCushion(deep, right, "84% 88%")
              : rightStageCushion(deep, right),
          }}
        />
      )}
    </>
  );
}

interface StaticCoverBackdropProps {
  coverUrl?: string;
  albumKey?: string;
  styleMode: StaticBgStyle;
  isPlaying: boolean;
  scroll: boolean;
  blurFallback: boolean;
  /** 1 = untouched artwork, down to 0.45 = dimmed (never fully black). */
  brightness?: number;
  /** Anchor palette sampling & left reading cushion to the bottom-left corner. */
  compactControls?: boolean;
  /** Anchor lyrics palette sampling & right cushion to the bottom-right corner. */
  cornerLyrics?: boolean;
  active?: boolean;
  windowVisible?: boolean;
  onPaletteChange?: (palette: FullscreenCoverPalette) => void;
}

/**
 * Static playback backdrop for the immersive player overlay.
 * - `normal`: classic ultra-blurred album cover wash (zero WebGL, zero rAF,
 *   standard white foreground typography).
 * - `fullscreen`: full-bleed album cover with per-album blur/vertical
 *   position, optional smooth pan, and automatic foreground ink detection.
 */
export function StaticCoverBackdrop({
  coverUrl,
  albumKey = "",
  styleMode,
  isPlaying,
  scroll,
  blurFallback,
  brightness = 1,
  compactControls = false,
  cornerLyrics = false,
  active = true,
  windowVisible = true,
  onPaletteChange,
}: StaticCoverBackdropProps) {
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const perTrackStyle = useUiStore(
    (s) => s.settings.perTrackImmersiveStyle,
  );
  const albumOverride = useUiStore((s) =>
    perTrackStyle
      ? albumKey
        ? s.staticBgAlbumOverrides[albumKey]
        : undefined
      : s.staticBgAlbumOverrides[STATIC_BG_SHARED_KEY],
  );
  const { blurPx, positionY } = resolveStaticBgAlbumEffect(
    albumOverride,
    blurFallback,
  );
  const isFullscreen = styleMode === "fullscreen";
  // Always mounted so the dim fade animates in both directions (including the
  // last step back to full brightness). A black veil over the artwork is used
  // instead of `filter: brightness()` so the pre-baked Normal cover and the
  // live-blurred Full Cover behave identically.
  const dimOverlay = (
    <div
      aria-hidden="true"
      className="absolute inset-0 pointer-events-none"
      style={{
        backgroundColor: "#000",
        opacity: Math.min(0.55, Math.max(0, 1 - brightness)),
        transition: "opacity var(--dur-base) var(--ease-fade)",
      }}
    />
  );
  // Bake ultra-blurred Normal static cover once into a 128x128 offscreen bitmap
  // so WebView2 never runs a full-viewport live `blur(56px)` pass during resize
  // or AMLL lyrics animation.
  const preblurredNormal = usePreblurredCover(
    !isFullscreen ? coverUrl : undefined,
    22,
    0.62,
  );
  const targetCover = coverUrl
    ? isFullscreen
      ? resizeCover(coverUrl, 1080)
      : (preblurredNormal ?? resizeCover(coverUrl, 160))
    : "";
  const sampleCoverUrl = isFullscreen
    ? buildProxiedCoverUrl(coverUrl, proxyPort, 64)
    : "";

  const [palette, setPalette] = useState<FullscreenCoverPalette>(
    DEFAULT_FULLSCREEN_PALETTE,
  );
  const [palettePositionY, setPalettePositionY] =
    useState(positionY);
  const onPaletteChangeRef = useRef(onPaletteChange);
  onPaletteChangeRef.current = onPaletteChange;

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const positionYRef = useRef(positionY);
  positionYRef.current = positionY;
  const scrollRef = useRef(scroll);
  scrollRef.current = scroll;
  const panCanRef = useRef(false);
  const panMeasureRef = useRef<() => number | null>(() => null);
  const panApplyRef = useRef<(pct: number) => void>(() => {});
  const [panController] = useState(() =>
    createCoverPanController({
      measureExcess: () => panMeasureRef.current(),
      applyPct: (pct) => panApplyRef.current(pct),
      canPan: () => panCanRef.current,
      getOriginPct: () => positionYRef.current,
    }),
  );

  useEffect(() => {
    if (
      !isFullscreen ||
      scroll ||
      Math.abs(palettePositionY - positionY) < 0.5
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      setPalettePositionY(positionY);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [isFullscreen, palettePositionY, positionY, scroll]);

  useEffect(() => {
    if (!isFullscreen || !sampleCoverUrl) {
      setPalette(DEFAULT_FULLSCREEN_PALETTE);
      onPaletteChangeRef.current?.(DEFAULT_FULLSCREEN_PALETTE);
      return;
    }
    let cancelled = false;
    const stage = stageRef.current;
    const viewportAspect =
      stage && stage.clientHeight > 0
        ? stage.clientWidth / stage.clientHeight
        : typeof window !== "undefined" && window.innerHeight > 0
          ? window.innerWidth / window.innerHeight
          : 1.6;
    void analyzeFullscreenCoverPalette(sampleCoverUrl, {
      scroll,
      viewportAspect,
      positionY: palettePositionY,
      controlsLayout: compactControls ? "corner" : "default",
      lyricsLayout: cornerLyrics ? "corner" : "default",
    }).then((next) => {
      if (cancelled) return;
      setPalette(next);
      onPaletteChangeRef.current?.(next);
    });
    return () => {
      cancelled = true;
    };
  }, [
    isFullscreen,
    sampleCoverUrl,
    scroll,
    palettePositionY,
    compactControls,
    cornerLyrics,
  ]);

  // Cross-fade between tracks so switching artwork never flashes dark.
  const [shownCover, setShownCover] = useState(targetCover);
  const [prevCover, setPrevCover] = useState<string | null>(null);
  const [incomingReady, setIncomingReady] = useState(true);

  useEffect(() => {
    if (targetCover === shownCover) return;
    setPrevCover(shownCover || null);
    setShownCover(targetCover);
    setIncomingReady(!targetCover);
  }, [targetCover, shownCover]);

  useEffect(() => {
    if (!prevCover || !incomingReady) return;
    const timer = window.setTimeout(() => setPrevCover(null), 540);
    return () => window.clearTimeout(timer);
  }, [prevCover, incomingReady]);

  const [prefersReduced, setPrefersReduced] = useState(
    () => reducedMotion.matches,
  );
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setPrefersReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const canPan =
    isFullscreen &&
    scroll &&
    active &&
    windowVisible &&
    isPlaying &&
    !prefersReduced;
  panCanRef.current = canPan;

  useEffect(() => {
    panController.snapToOrigin();
  }, [shownCover, isFullscreen, panController]);

  useEffect(() => {
    if (!isFullscreen || scrollRef.current) return;
    panController.snapToOrigin();
  }, [isFullscreen, positionY, panController]);

  useEffect(() => () => panController.dispose(), [panController]);

  // Turning the vertical pan off animates the cover back to its starting
  // position (mirrors the full-bleed hero reset) instead of snapping mid-pan.
  const scrollWasOnRef = useRef(scroll);
  const resetOnDisableRef = useRef(false);
  useEffect(() => {
    resetOnDisableRef.current =
      isFullscreen && scrollWasOnRef.current && !scroll;
    scrollWasOnRef.current = scroll;
  }, [isFullscreen, scroll]);

  useEffect(() => {
    if (!isFullscreen) return;
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img || !shownCover) return;

    let resizeRaf = 0;
    let layout: {
      width: number;
      height: number;
      scaledWidth: number;
      scaledHeight: number;
      excess: number;
    } | null = null;

    const measure = () => {
      const cw = stage.clientWidth;
      const ch = stage.clientHeight;
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (cw <= 0 || ch <= 0 || nw <= 0 || nh <= 0) {
        layout = null;
        return null;
      }
      const scale = Math.max(cw / nw, ch / nh);
      const scaledWidth = nw * scale;
      const scaledHeight = nh * scale;
      layout = {
        width: cw,
        height: ch,
        scaledWidth,
        scaledHeight,
        excess: Math.max(0, scaledHeight - ch),
      };
      return layout;
    };

    const applyTransform = (pct: number) => {
      const box = layout ?? measure();
      if (!box) {
        img.style.width = "100%";
        img.style.height = "100%";
        img.style.left = "0px";
        img.style.top = "0px";
        img.style.objectFit = "cover";
        img.style.objectPosition = `center ${pct}%`;
        img.style.transform = "translateZ(0)";
        return;
      }
      img.style.width = `${box.scaledWidth}px`;
      img.style.height = `${box.scaledHeight}px`;
      img.style.left = "0px";
      img.style.top = "0px";
      img.style.objectFit = "fill";
      img.style.objectPosition = "center center";
      const x = ((box.width - box.scaledWidth) / 2).toFixed(3);
      const y = (-(box.excess * pct) / 100).toFixed(3);
      img.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };

    panMeasureRef.current = () => {
      const box = layout ?? measure();
      return box ? box.excess : null;
    };
    panApplyRef.current = applyTransform;
    applyTransform(panController.getPct());

    const onLoad = () => {
      layout = null;
      if (!panController.isResetting()) panController.start();
    };
    const observer = new ResizeObserver(() => {
      if (resizeRaf) return;
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        layout = null;
        if (!panController.isResetting()) panController.start();
      });
    });

    const shouldReset = resetOnDisableRef.current;
    resetOnDisableRef.current = false;

    observer.observe(stage);
    img.addEventListener("load", onLoad);
    if (shouldReset && !scroll) {
      panController.reset(
        !active || !windowVisible || prefersReduced,
      );
    } else {
      panController.start();
    }

    return () => {
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      img.removeEventListener("load", onLoad);
      observer.disconnect();
      panController.cancel();
      panMeasureRef.current = () => null;
      panApplyRef.current = () => {};
    };
  }, [
    isFullscreen,
    shownCover,
    scroll,
    canPan,
    active,
    windowVisible,
    prefersReduced,
    panController,
  ]);


  // A corner toggle changes the layout first and its re-analysed palette a few
  // frames later. Only the palette swap is applied here, together with the layout
  // it belongs to, so the whole change lands as one cross-fade instead of a cut.
  const layoutRef = useRef({ compactControls, cornerLyrics });
  layoutRef.current = { compactControls, cornerLyrics };
  const [cushion, setCushion] = useState<CushionSnapshot>(() => ({
    palette,
    compactControls,
    cornerLyrics,
  }));
  const cushionRef = useRef(cushion);
  const [outgoingCushion, setOutgoingCushion] =
    useState<CushionSnapshot | null>(null);
  const [cushionRevision, setCushionRevision] = useState(0);
  const cushionStartedRef = useRef(false);
  useEffect(() => {
    if (!cushionStartedRef.current) {
      cushionStartedRef.current = true;
      return;
    }
    setOutgoingCushion(cushionRef.current);
    cushionRef.current = { palette, ...layoutRef.current };
    setCushion(cushionRef.current);
    setCushionRevision((revision) => revision + 1);
  }, [palette]);
  useEffect(() => {
    if (!outgoingCushion) return;
    const timer = window.setTimeout(
      () => setOutgoingCushion(null),
      CUSHION_FADE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [outgoingCushion]);

  if (!isFullscreen) {
    // Classic ultra-blurred static cover wash (zero WebGL, zero rAF, zero live blur
    // once the 128x128 offscreen pre-blurred texture resolves). Check the actual
    // rendered URL prefix so `shownCover` never flashes unblurred for 1 frame.
    const isBakedUrl = (url: string) =>
      url.startsWith("blob:") || url.startsWith("data:");
    const normalFilter = isBakedUrl(shownCover)
      ? undefined
      : "blur(56px) saturate(185%) brightness(0.62)";
    return (
      <div
        aria-hidden="true"
        className="absolute inset-0 overflow-hidden pointer-events-none bg-[#101014]"
        style={{ contain: "strict" }}
      >
        {prevCover && (
          <div
            className="absolute -inset-16 bg-cover bg-center"
            style={{
              backgroundImage: `url(${prevCover})`,
              filter: isBakedUrl(prevCover)
                ? undefined
                : "blur(56px) saturate(185%) brightness(0.62)",
              transform: "translateZ(0) scale(1.12)",
            }}
          />
        )}
        {shownCover && (
          <img
            src={shownCover}
            alt=""
            draggable={false}
            onLoad={() => setIncomingReady(true)}
            onError={() => setIncomingReady(true)}
            className="absolute -inset-16 w-[calc(100%+8rem)] h-[calc(100%+8rem)] max-w-none object-cover object-center transition-opacity duration-500"
            style={{
              opacity: incomingReady ? 1 : 0,
              filter: normalFilter,
              transform: "translateZ(0) scale(1.12)",
            }}
          />
        )}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              "radial-gradient(ellipse 90% 85% at 50% 48%, rgba(10, 10, 14, 0.14) 0%, rgba(10, 10, 14, 0.42) 100%)",
          }}
        />
        {dimOverlay}
      </div>
    );
  }

  // Keep the same filter function list (blur + saturate) in both states so the
  // CSS filter transition interpolates smoothly instead of snapping.
  const blurFilter = `blur(${blurPx}px)`;
  const saturateAmount = palette.coverSaturation > 1 ? palette.coverSaturation : 1;
  const coverFilter = `${blurFilter} saturate(${saturateAmount})`;
  const coverScale = 1 + blurPx * BLUR_SCALE_PER_PX;

  return (
    <div
      ref={stageRef}
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden pointer-events-none bg-[#101014]"
      style={{ contain: "strict" }}
    >
      {prevCover && (
        <img
          src={prevCover}
          alt=""
          draggable={false}
          className="absolute inset-0 w-full h-full object-cover object-center"
          style={{
            filter: blurPx > 0 ? blurFilter : undefined,
            scale: coverScale,
          }}
        />
      )}

      {shownCover && (
        <img
          ref={imgRef}
          src={shownCover}
          alt=""
          draggable={false}
          onLoad={() => setIncomingReady(true)}
          onError={() => setIncomingReady(true)}
          className="absolute max-w-none transition-opacity duration-500"
          style={{
            opacity: incomingReady ? 1 : 0,
            filter: coverFilter,
            scale: coverScale,
            transition:
              "opacity 500ms ease, filter var(--dur-slower) var(--ease-standard), scale var(--dur-slower) var(--ease-standard)",
            willChange: canPan ? "transform" : undefined,
          }}
        />
      )}

      {/* Localized cover-tinted reading cushion: ONLY rendered on chaotic /
          mid-tone high-contrast covers where light ink crosses alternating
          bright & dark details; strictly absent on clean dark and bright covers. */}
      {outgoingCushion && (
        <div
          key={`out-${cushionRevision}`}
          ref={fadeOutOnMount}
          className="absolute inset-0 pointer-events-none"
        >
          <CushionLayers snapshot={outgoingCushion} />
        </div>
      )}
      <div
        key={cushionRevision}
        className="absolute inset-0 pointer-events-none"
        style={
          outgoingCushion && !prefersReducedMotion()
            ? {
                animation:
                  "am-stage-fade-in var(--dur-slower) var(--ease-fade) both",
              }
            : undefined
        }
      >
        <CushionLayers snapshot={cushion} />
      </div>
      {dimOverlay}
    </div>
  );
}
