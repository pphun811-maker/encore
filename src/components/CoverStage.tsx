import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Disc3 } from "lucide-react";
import { useI18n } from "../i18n";
import { resizeCover } from "../lib/format";
import {
  createSpring,
  reducedMotion,
  type SpringController,
} from "../lib/liquid-glass.js";
import { usePlayerStore } from "../store/usePlayerStore";

interface CoverStageProps {
  coverUrl?: string;
  trackId: number;
  trackName: string;
  previousCoverUrl?: string;
  nextCoverUrl?: string;
  isPlaying: boolean;
  sizeClass: string;
  /** "halo" is the immersive stage's blurred squircle backdrop; "ambient"
   *  reuses the original Personal FM glow (blur-xl, rounded 20px, translate-y-4,
   *  scale-0.92) while keeping the play/pause depth change. */
  backdrop?: "halo" | "ambient";
  onPrevious?: () => void;
  onNext?: () => void;
  onTogglePlay?: () => void;
}

type Side = "previous" | "next" | null;

// Peek covers and the promoted main cover must request the exact same URL
// (same resize size) so the artwork already shown peeking is served from cache
// the instant a click promotes it — otherwise the main cover starts a new
// request and flashes blank while loading.
const COVER_PX = 640;
const HALO_PX = 64;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * 1:1 port of AMLL `react-full/Cover` 3D artwork stage:
 * - Continuous-curvature Squircle corners + 1px specular hairline
 * - Full-size paused cover with a slight 1.02 hover lift while playing
 * - Magnetic cursor follow (±6px / ±4px) via damped springs
 * - Left/right 25% prev/next artwork peek with 6% opposite shift & ±2deg rotateY
 * - 3D directional swap with 0.16s exit opacity delay (eliminating 75% alpha flash-through)
 * - Decoupled stationary shadow layer (zero drop-shadow on animated 3D layers)
 */
export function CoverStage({
  coverUrl,
  trackId,
  trackName,
  previousCoverUrl,
  nextCoverUrl,
  isPlaying,
  sizeClass,
  backdrop = "halo",
  onPrevious,
  onNext,
  onTogglePlay,
}: CoverStageProps) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const assemblyRef = useRef<HTMLDivElement | null>(null);
  const mainCoverRef = useRef<HTMLDivElement | null>(null);

  const [hovered, setHovered] = useState(false);
  const [side, setSide] = useState<Side>(null);
  const [frameWidth, setFrameWidth] = useState(336);
  // Last known pointer position (client coordinates). A track swap re-renders
  // this stage without firing pointermove, so hover side/peek has to be
  // re-derived from the last known point instead of being dropped.
  const pointerRef = useRef<{ x: number; y: number } | null>(null);

  // Track swap state: keep outgoing cover alive for 340ms with delayed opacity fade
  const [swapState, setSwapState] = useState<{
    current: { id: number; src: string; name: string };
    exiting: { id: number; src: string } | null;
    dir: 1 | -1;
    seq: number;
  }>(() => ({
    current: { id: trackId, src: resizeCover(coverUrl, COVER_PX), name: trackName },
    exiting: null,
    dir: 1,
    seq: 0,
  }));
  const [failedCoverSrc, setFailedCoverSrc] = useState<string | null>(null);

  useEffect(() => {
    setFailedCoverSrc(null);
  }, [swapState.current.src]);
  const currentCoverFailed =
    Boolean(swapState.current.src) &&
    failedCoverSrc === swapState.current.src;

  const { t } = useI18n();

  // Warm the browser image cache (and decoded bitmaps) for the current and
  // adjacent covers + their ambient halos so a left/right switch paints the
  // new cover on its first frame instead of fetching/decoding mid-animation.
  const preloadedRef = useRef<Map<string, HTMLImageElement>>(new Map());
  useEffect(() => {
    const urls = new Set<string>();
    for (const url of [coverUrl, previousCoverUrl, nextCoverUrl]) {
      if (!url) continue;
      urls.add(resizeCover(url, COVER_PX));
      urls.add(resizeCover(url, HALO_PX));
    }
    const cache = preloadedRef.current;
    for (const src of urls) {
      if (cache.has(src)) continue;
      const img = new Image();
      img.decoding = "async";
      img.src = src;
      if (typeof img.decode === "function") {
        void img.decode().catch(() => {});
      }
      cache.set(src, img);
    }
    if (cache.size > 24) {
      const keep = new Set(urls);
      for (const key of cache.keys()) {
        if (cache.size <= 24) break;
        if (keep.has(key)) continue;
        cache.delete(key);
      }
    }
  }, [coverUrl, previousCoverUrl, nextCoverUrl]);

  // The store records the direction of the last navigation, so the dock / media keys / tray
  // (not only these click zones) slide the artwork in from the right side.
  const lastNavDirection = usePlayerStore((s) => s.lastNavDirection);

  // Spring refs for assembly (x, y, scale) and mainCover (edgeShift, edgeRotateY)
  const asmStateRef = useRef({ x: 0, y: 0, scale: 1 });
  const edgeStateRef = useRef({ shift: 0, rotate: 0 });
  const springsRef = useRef<{
    x: SpringController;
    y: SpringController;
    scale: SpringController;
    shift: SpringController;
    rotate: SpringController;
  } | null>(null);

  // Observe frame width for proportional peek shift & squircle corner radius
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    let raf = 0;
    const apply = () => {
      raf = 0;
      const width = Math.round(el.clientWidth);
      if (width > 0) setFrameWidth((prev) => (prev === width ? prev : width));
    };
    // ResizeObserver fires per frame while the stage animates; batching into one rAF and
    // de-duplicating whole pixels keeps React from re-rendering (and rebuilding the squircle path)
    // on every intermediate width.
    const update = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  // Initialize AMLL-tuned spring controllers
  useEffect(() => {
    const setPromoted = (promoted: boolean) => {
      const assembly = assemblyRef.current;
      const mainCover = mainCoverRef.current;
      if (assembly) assembly.style.willChange = promoted ? "transform" : "";
      if (mainCover) mainCover.style.willChange = promoted ? "transform" : "";
    };

    // Promote the layers only while a spring is actually in flight. `createSpring` reports
    // velocity 0 on its final frame and never reports while idle, so a per-spring "running" flag
    // (rather than a shared counter) is what stays correct across overlapping springs.
    const running = { x: false, y: false, scale: false, shift: false, rotate: false };
    const track =
      (key: keyof typeof running, apply: (value: number) => void) =>
      (value: number, velocity: number) => {
        const active = velocity !== 0;
        if (active !== running[key]) {
          running[key] = active;
          setPromoted(Object.values(running).some(Boolean));
        }
        apply(value);
      };

    const paintAssembly = () => {
      const el = assemblyRef.current;
      if (!el) return;
      const { x, y, scale } = asmStateRef.current;
      el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
    };

    const paintMainCover = () => {
      const el = mainCoverRef.current;
      if (!el) return;
      const { shift, rotate } = edgeStateRef.current;
      el.style.transform =
        Math.abs(shift) < 0.05 && Math.abs(rotate) < 0.02
          ? ""
          : `translate3d(${shift.toFixed(2)}px, 0, 0) rotateY(${rotate.toFixed(2)}deg)`;
    };

    const sX = createSpring(
      0,
      track("x", (v) => {
        asmStateRef.current.x = v;
        paintAssembly();
      }),
      { stiffness: 320, damping: 28, mass: 0.4 },
    );
    const sY = createSpring(
      0,
      track("y", (v) => {
        asmStateRef.current.y = v;
        paintAssembly();
      }),
      { stiffness: 320, damping: 28, mass: 0.4 },
    );
    const sScale = createSpring(
      1,
      track("scale", (v) => {
        asmStateRef.current.scale = v;
        paintAssembly();
      }),
      { stiffness: 280, damping: 24, mass: 0.6 },
    );
    const sShift = createSpring(
      0,
      track("shift", (v) => {
        edgeStateRef.current.shift = v;
        paintMainCover();
      }),
      { stiffness: 260, damping: 26, mass: 0.6 },
    );
    const sRotate = createSpring(
      0,
      track("rotate", (v) => {
        edgeStateRef.current.rotate = v;
        paintMainCover();
      }),
      { stiffness: 260, damping: 26, mass: 0.6 },
    );

    springsRef.current = {
      x: sX,
      y: sY,
      scale: sScale,
      shift: sShift,
      rotate: sRotate,
    };
    paintAssembly();

    return () => {
      sX.stop();
      sY.stop();
      sScale.stop();
      sShift.stop();
      sRotate.stop();
      springsRef.current = null;
      setPromoted(false);
    };
    // Mount once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the cover full-size while paused; only lift it slightly on hover during playback.
  useEffect(() => {
    const targetScale = hovered && isPlaying ? 1.02 : 1;
    const s = springsRef.current?.scale;
    if (!s) return;
    if (reducedMotion.matches) {
      s.set(targetScale, { immediate: true });
    } else {
      s.set(targetScale);
    }
  }, [hovered, isPlaying]);

  // Opposite 6% shift + ±2deg rotateY when peeking prev/next cover
  useEffect(() => {
    const springs = springsRef.current;
    if (!springs) return;
    if (reducedMotion.matches) {
      springs.shift.set(0, { immediate: true });
      springs.rotate.set(0, { immediate: true });
      return;
    }
    const shiftPx = frameWidth * 0.06;
    const canPrev = Boolean(previousCoverUrl);
    const canNext = Boolean(nextCoverUrl);
    const activeSide =
      side === "previous" && canPrev
        ? "previous"
        : side === "next" && canNext
          ? "next"
          : null;
    springs.shift.set(
      activeSide === "previous" ? shiftPx : activeSide === "next" ? -shiftPx : 0,
    );
    springs.rotate.set(
      activeSide === "previous" ? -2 : activeSide === "next" ? 2 : 0,
    );
  }, [side, frameWidth, previousCoverUrl, nextCoverUrl]);

  // Trigger 3D directional swap when track changes
  useEffect(() => {
    const nextSrc = resizeCover(coverUrl, COVER_PX);
    // Keep the hover peek alive at the same cursor position after switching:
    // re-evaluate the side from the stored point (pointers don't emit a move
    // while resting over the hotzone).
    const pointer = pointerRef.current;
    const frame = frameRef.current;
    if (pointer && frame) {
      const rect = frame.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nx = (pointer.x - rect.left) / rect.width;
        const ny = (pointer.y - rect.top) / rect.height;
        const inside = nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1;
        setSide(
          inside ? (nx < 0.25 ? "previous" : nx > 0.75 ? "next" : null) : null,
        );
      } else {
        setSide(null);
      }
    } else {
      setSide(null);
    }
    setSwapState((prev) => {
      if (prev.current.id === trackId && prev.current.src === nextSrc) {
        return prev;
      }
      return {
        current: { id: trackId, src: nextSrc, name: trackName },
        exiting: prev.current.src
          ? { id: prev.current.id, src: prev.current.src }
          : null,
        dir: lastNavDirection,
        seq: prev.seq + 1,
      };
    });
  }, [trackId, coverUrl, trackName, lastNavDirection]);

  // Clean up exiting layer after exit animation finishes (340ms)
  useEffect(() => {
    if (!swapState.exiting) return;
    const timer = window.setTimeout(() => {
      setSwapState((prev) => (prev.exiting ? { ...prev, exiting: null } : prev));
    }, 360);
    return () => window.clearTimeout(timer);
  }, [swapState.seq, swapState.exiting]);

  const handlePointerMove = (evt: ReactPointerEvent<HTMLDivElement>) => {
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointerRef.current = { x: evt.clientX, y: evt.clientY };
    const nx = (evt.clientX - rect.left) / rect.width;
    const ny = (evt.clientY - rect.top) / rect.height;

    if (!reducedMotion.matches && springsRef.current) {
      springsRef.current.x.set(clamp((nx - 0.5) * 12, -6, 6));
      springsRef.current.y.set(clamp((ny - 0.5) * 8, -4, 4));
    }

    const nextSide: Side = nx < 0.25 ? "previous" : nx > 0.75 ? "next" : null;
    setSide((cur) => (cur === nextSide ? cur : nextSide));
  };

  const resetPointer = () => {
    pointerRef.current = null;
    setHovered(false);
    setSide(null);
    springsRef.current?.x.set(0);
    springsRef.current?.y.set(0);
  };

  const prevSrc = previousCoverUrl ? resizeCover(previousCoverUrl, COVER_PX) : "";
  const nextSrc = nextCoverUrl ? resizeCover(nextCoverUrl, COVER_PX) : "";
  const haloSrc = coverUrl ? resizeCover(coverUrl, HALO_PX) : "";
  // Continuous curvature reads much tighter than a circular arc at the same radius — the corner
  // flattens out and the curve only starts to bite later — so the number has to sit well above the
  // plain `rounded-[16px]` it replaced, and a bump of a few px is barely visible at all.
  // Keep the width-proportional base and the 28px floor together: below ~280px the cover stops
  // shrinking, and a fixed ratio alone would let the corner collapse with it. This ratio is the
  // single knob for how round the artwork is — every layer derives from it.
  const cornerRatio = clamp(Math.max(0.1, 28 / Math.max(frameWidth, 240)), 0.09, 0.13);
  // `corner-shape: squircle` (the `.am-squircle` utility) draws the continuous
  // curvature itself, so there is no path to generate any more — only the radius,
  // in pixels. Every layer below reads this one number, which is what keeps the
  // artwork, its specular rim and the shadow on literally the same geometry.
  const cornerRadius = Math.round(frameWidth * cornerRatio);

  const showPrevPeek = side === "previous" && Boolean(prevSrc);
  const showNextPeek = side === "next" && Boolean(nextSrc);

  return (
    <div
      ref={frameRef}
      onPointerEnter={(evt) => {
        setHovered(true);
        handlePointerMove(evt);
      }}
      onPointerMove={handlePointerMove}
      onPointerLeave={resetPointer}
      className={`relative select-none ${sizeClass}`}
    >
      {/* Breathing colored ambient cover backdrop behind the assembly.
          The fade uses --ease-fade (no fast attack) so pausing reads as a
          smooth dimming instead of a sudden drop. */}
      {haloSrc &&
        (backdrop === "ambient" ? (
          <img
            src={haloSrc}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 w-full h-full object-cover rounded-[20px] blur-xl pointer-events-none transition-opacity"
            style={{
              transform: "translateY(16px) scale(0.92)",
              opacity: isPlaying ? 0.48 : 0.2,
              transitionDuration: "var(--dur-slower)",
              transitionTimingFunction: "var(--ease-fade)",
            }}
          />
        ) : (
          <img
            src={haloSrc}
            alt=""
            aria-hidden="true"
            className="am-squircle absolute inset-0 w-full h-full object-cover blur-3xl pointer-events-none transition-[transform,opacity]"
            style={{
              borderRadius: `${cornerRadius}px`,
              transform: isPlaying
                ? "translateY(18px) scale(0.96)"
                : "translateY(8px) scale(0.76)",
              opacity: isPlaying ? 0.52 : 0.2,
              transitionDuration: "var(--dur-slower)",
              transitionTimingFunction: "var(--ease-fade)",
            }}
          />
        ))}

      {/* Stationary shadow layers. Kept outside the spring/3D assembly and
          cross-faded with opacity instead of tweening box-shadow geometry:
          repainting a 76px blur every frame (and re-rasterising when the
          promoted layer toggled) made the pause dark→light change snap. */}
      {backdrop === "ambient" ? (
        <div
          aria-hidden="true"
          className="am-squircle absolute inset-0 z-[1] pointer-events-none"
          style={{
            borderRadius: `${Math.round(cornerRadius * 1.15)}px`,
            boxShadow: "0 14px 34px -12px rgba(0,0,0,0.42)",
          }}
        />
      ) : (
        <>
          <div
            aria-hidden="true"
            className="am-squircle absolute inset-0 z-[1] pointer-events-none transition-opacity"
            style={{
              borderRadius: `${Math.round(cornerRadius * 1.15)}px`,
              boxShadow: "0 26px 56px -16px rgba(0,0,0,0.56)",
              opacity: isPlaying ? 1 : 0,
              transitionDuration: "var(--dur-slower)",
              transitionTimingFunction: "var(--ease-fade)",
            }}
          />
          <div
            aria-hidden="true"
            className="am-squircle absolute inset-0 z-[1] pointer-events-none transition-opacity"
            style={{
              borderRadius: `${Math.round(cornerRadius * 1.15)}px`,
              boxShadow: "0 12px 28px -12px rgba(0,0,0,0.36)",
              opacity: isPlaying ? 0 : 1,
              transitionDuration: "var(--dur-slower)",
              transitionTimingFunction: "var(--ease-fade)",
            }}
          />
        </>
      )}

      {/* Spring-driven assembly: magnetic follow + pause shrink + hover wake */}
      <div
        ref={assemblyRef}
        className="absolute inset-0 z-[2]"
        style={{ perspective: "1200px" }}
      >
        {/* Previous Track Peek Cover (slides out left when cursor enters left 25%) */}
        {prevSrc && (
          <div
            aria-hidden="true"
            className="am-squircle absolute inset-0 z-[1] bg-black bg-cover bg-center pointer-events-none shadow-[0_14px_34px_rgba(0,0,0,0.38)] transition-[transform,opacity]"
            style={{
              backgroundImage: `url(${prevSrc})`,
              borderRadius: `${cornerRadius}px`,
              transformOrigin: "center right",
              opacity: showPrevPeek ? 0.92 : 0,
              transform: showPrevPeek
                ? "translate3d(-14%, 0, 0) rotateY(-3deg) scale(0.96)"
                : "translate3d(-6%, 0, 0) rotateY(0deg) scale(0.94)",
              transitionDuration: "var(--dur-base)",
              transitionTimingFunction: "var(--ease-standard)",
            }}
          />
        )}

        {/* Next Track Peek Cover (slides out right when cursor enters right 25%) */}
        {nextSrc && (
          <div
            aria-hidden="true"
            className="am-squircle absolute inset-0 z-[1] bg-black bg-cover bg-center pointer-events-none shadow-[0_14px_34px_rgba(0,0,0,0.38)] transition-[transform,opacity]"
            style={{
              backgroundImage: `url(${nextSrc})`,
              borderRadius: `${cornerRadius}px`,
              transformOrigin: "center left",
              opacity: showNextPeek ? 0.92 : 0,
              transform: showNextPeek
                ? "translate3d(14%, 0, 0) rotateY(3deg) scale(0.96)"
                : "translate3d(6%, 0, 0) rotateY(0deg) scale(0.94)",
              transitionDuration: "var(--dur-base)",
              transitionTimingFunction: "var(--ease-standard)",
            }}
          />
        )}

        {/* Main Cover Layer (shifts opposite during edge peek) */}
        <div
          ref={mainCoverRef}
          className="absolute inset-0 z-[2]"
          style={{ perspective: "1200px" }}
        >
          {/* Outgoing Cover (underneath incoming, opacity delayed 0.16s to eliminate alpha flash) */}
          {swapState.exiting && (
            <div
              key={`exit-${swapState.seq}-${swapState.exiting.id}`}
              aria-hidden="true"
              className={`absolute inset-0 z-[1] pointer-events-none ${
                swapState.dir === 1 ? "am-cover-exit-next" : "am-cover-exit-prev"
              }`}
            >
              <div
                className="am-squircle w-full h-full bg-black bg-cover bg-center"
                style={{
                  backgroundImage: `url(${swapState.exiting.src})`,
                  borderRadius: `${cornerRadius}px`,
                }}
              />
            </div>
          )}

          {/* Incoming / Active Cover */}
          <div
            key={`cur-${swapState.seq}-${swapState.current.id}`}
            className={`absolute inset-0 z-[2] ${
              swapState.seq > 0
                ? swapState.dir === 1
                  ? "am-cover-enter-next"
                  : "am-cover-enter-prev"
                : ""
            }`}
          >
            <div
              className="am-squircle relative w-full h-full overflow-hidden bg-black/50"
              style={{ borderRadius: `${cornerRadius}px` }}
            >
              {swapState.current.src && !currentCoverFailed ? (
                <img
                  src={swapState.current.src}
                  alt={swapState.current.name}
                  className="w-full h-full object-cover"
                  decoding="async"
                  draggable={false}
                  onError={() => setFailedCoverSrc(swapState.current.src)}
                />
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center"
                  style={{ backgroundColor: "#171719" }}
                  aria-hidden="true"
                >
                  <Disc3
                    className="w-1/3 h-1/3"
                    style={{ color: "rgba(255,255,255,0.42)" }}
                  />
                </div>
              )}
              {/* Specular hairline. It used to be an SVG stroke drawn along the same
                  spline that clipped this box, i.e. a second rasterisation of one
                  curve: where the two antialiased edges drifted apart — always at
                  the corners, where curvature peaks — the seam showed the backdrop
                  through. An inset ring on the very same `border-radius` +
                  `corner-shape` can't drift: it is one shape with one rasteriser. */}
              <div
                aria-hidden="true"
                className="am-squircle pointer-events-none absolute inset-0 z-[2]"
                style={{
                  borderRadius: `${cornerRadius}px`,
                  boxShadow: "inset 0 0 0 0.75px rgba(255,255,255,0.16)",
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Three invisible accessible click zones: Previous / Toggle Play / Next */}
      <button
        type="button"
        aria-label={t("common.previous")}
        data-tooltip={t("common.previous")}
        data-tooltip-anchor="cursor"
        onClick={() => onPrevious?.()}
        className="absolute top-0 bottom-0 left-0 w-1/3 z-[3] bg-transparent border-0 p-0 cursor-w-resize focus-visible:outline-2 focus-visible:outline-white/80 rounded-l-[16px]"
      />
      <button
        type="button"
        aria-label={isPlaying ? t("common.pause") : t("common.play")}
        data-tooltip={isPlaying ? t("common.pause") : t("common.play")}
        data-tooltip-anchor="cursor"
        onClick={() => onTogglePlay?.()}
        className="absolute top-0 bottom-0 left-1/3 w-1/3 z-[3] bg-transparent border-0 p-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-white/80"
      />
      <button
        type="button"
        aria-label={t("common.next")}
        data-tooltip={t("common.next")}
        data-tooltip-anchor="cursor"
        onClick={() => onNext?.()}
        className="absolute top-0 bottom-0 right-0 w-1/3 z-[3] bg-transparent border-0 p-0 cursor-e-resize focus-visible:outline-2 focus-visible:outline-white/80 rounded-r-[16px]"
      />
    </div>
  );
}
