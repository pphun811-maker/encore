import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import {
  createSpring,
  reducedMotion,
  type SpringController,
} from "../lib/liquid-glass.js";

interface AmSliderProps {
  value: number;
  min?: number;
  max: number;
  step?: number;
  disabled?: boolean;
  ariaLabel: string;
  /** "overlay" renders translucent white Apple Music lyrics-style bar; "theme" uses app theme tokens */
  variant?: "theme" | "overlay";
  /** Slimmer 4px -> 10px capsule track for compact pills (even in overlay variant). */
  compact?: boolean;
  /** Show a round thumb for settings sliders; transport bars stay pure capsules. */
  showThumb?: boolean;
  /** Use accent fill (progress bar in light/dark shell) vs neutral fill (volume bar) */
  tone?: "accent" | "neutral";
  /** Multiplies the fill's resting opacity (e.g. 0.8 dims it by 20%) without changing its hue */
  fillOpacityScale?: number;
  /** When true, drag updates preview smoothly and fires onChange only on pointer release */
  commitOnRelease?: boolean;
  /** Track change key: fades fill out for 120ms, resets invisibly, then fades back in */
  resetKey?: string | number;
  /** Renders AMLL 100deg animated buffering sheen along track */
  buffering?: boolean;
  /** Optional hover/drag tooltip formatter (e.g. timestamp preview) */
  formatTooltip?: (value: number) => string;
  onPreviewChange?: (value: number | null) => void;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  /** Fired once when dragging hits min (0) or max (1) boundary (for speaker icon bounce) */
  onEdgeHit?: (edge: "min" | "max") => void;
  className?: string;
}

const MAX_BOUNCE_DISTANCE = 12;
const SLIDER_TOOLTIP_FADE_MS = 120;

/**
 * Apple Music pure-capsule elastic slider (zero circular thumb dot),
 * porting AMLL `BouncingSlider`:
 * - Zero-reflow `clip-path: inset(Ypx 0px round 100px)` capsule expansion + spring collapse
 * - Hyperbolic tangent (`Math.tanh(overscroll * 2) * 12`) rubber-band bounce past track bounds
 * - Smooth fade-out -> invisible reset -> fade-in on track `resetKey` change
 * - 100deg buffering sheen overlay
 */
export function AmSlider({
  value,
  min = 0,
  max,
  step = 0.01,
  disabled = false,
  ariaLabel,
  variant = "theme",
  compact = false,
  showThumb = false,
  tone = "accent",
  fillOpacityScale = 1,
  commitOnRelease = false,
  resetKey,
  buffering = false,
  formatTooltip,
  onPreviewChange,
  onChange,
  onCommit,
  onEdgeHit,
  className = "",
}: AmSliderProps) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const dragRectRef = useRef<DOMRect | null>(null);

  const maxH = variant === "overlay" && !compact ? 14 : 10;
  const minH = variant === "overlay" && !compact ? 6 : 4;
  const initialInset = (maxH - minH) / 2;

  const [dragging, setDragging] = useState(false);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [fillOpacity, setFillOpacity] = useState(1);
  const [frozenRatio, setFrozenRatio] = useState<number | null>(null);
  const [hoverState, setHoverState] = useState<{
    value: number;
    pct: number;
  } | null>(null);

  const hoveredRef = useRef(false);
  const draggingRef = useRef(false);
  const lastEdgeRef = useRef<"min" | "max" | null>(null);
  const prevResetKeyRef = useRef(resetKey);
  const insetSpringRef = useRef<SpringController | null>(null);
  const bounceSpringRef = useRef<SpringController | null>(null);

  const safeMax = max > min ? max : min + 1;
  const activeValue = dragging && dragValue !== null ? dragValue : value;
  const clamped = Math.max(min, Math.min(safeMax, activeValue));
  const ratio = (clamped - min) / (safeMax - min);
  const displayRatio = frozenRatio !== null ? frozenRatio : ratio;
  const pct = displayRatio * 100;

  // Keep latest display ratio accessible for track-change fade reset
  const latestRatioRef = useRef(ratio);
  latestRatioRef.current = ratio;

  // Initialize AMLL-tuned clip-path inset & overscroll springs
  useEffect(() => {
    const inner = innerRef.current;
    if (inner) {
      inner.style.clipPath = `inset(${initialInset}px 0px round 100px)`;
    }

    const insetSpring = createSpring(
      initialInset,
      (val) => {
        const el = innerRef.current;
        if (!el) return;
        const clampedInset = Math.max(0, Math.min(initialInset + 1.5, val));
        el.style.clipPath = `inset(${clampedInset.toFixed(2)}px 0px round 100px)`;
      },
      { stiffness: 200, damping: 12, mass: 1 },
    );

    const bounceSpring = createSpring(
      0,
      (val) => {
        const el = outerRef.current;
        if (!el) return;
        const idle = Math.abs(val) < 0.05;
        el.style.transform = idle
          ? ""
          : `translate3d(${val.toFixed(2)}px, 0, 0)`;
        // Promote only while the overscroll bounce is actually moving.
        el.style.willChange = idle ? "" : "transform";
      },
      { stiffness: 300, damping: 12, mass: 1 },
    );

    insetSpringRef.current = insetSpring;
    bounceSpringRef.current = bounceSpring;

    return () => {
      insetSpring.stop();
      bounceSpring.stop();
      insetSpringRef.current = null;
      bounceSpringRef.current = null;
    };
  }, [initialInset]);

  const setExpanded = useCallback(
    (expanded: boolean) => {
      const spring = insetSpringRef.current;
      if (!spring) return;
      const target = expanded ? 0 : initialInset;
      if (reducedMotion.matches) {
        spring.set(target, { immediate: true });
      } else {
        spring.set(target);
      }
    },
    [initialInset],
  );

  // Track-change smooth fade-out (120ms) -> invisible zero -> delay 40ms -> fade-in (300ms)
  useEffect(() => {
    if (resetKey === undefined || resetKey === prevResetKeyRef.current) return;
    prevResetKeyRef.current = resetKey;
    if (reducedMotion.matches) return;

    setFrozenRatio(latestRatioRef.current);
    setFillOpacity(0);

    let fadeInTimer = 0;
    const resetTimer = window.setTimeout(() => {
      setFrozenRatio(null);
      fadeInTimer = window.setTimeout(() => {
        setFillOpacity(1);
      }, 40);
    }, 120);

    return () => {
      window.clearTimeout(resetTimer);
      if (fadeInTimer) window.clearTimeout(fadeInTimer);
      setFrozenRatio(null);
      setFillOpacity(1);
    };
  }, [resetKey]);

  const computeFromClientX = useCallback(
    (clientX: number, rectOverride?: DOMRect | null) => {
      const rect = rectOverride ?? innerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) {
        return { val: clamped, clampedRatio: ratio, rawRatio: ratio };
      }
      const rawRatio = (clientX - rect.left) / rect.width;
      const clampedRatio = Math.max(0, Math.min(1, rawRatio));
      const raw = min + clampedRatio * (safeMax - min);
      const snapped = step > 0 ? Math.round(raw / step) * step : raw;
      const val = Math.max(min, Math.min(safeMax, snapped));
      return { val, clampedRatio, rawRatio };
    },
    [clamped, min, ratio, safeMax, step],
  );

  const updateOverscroll = useCallback(
    (rawRatio: number) => {
      if (reducedMotion.matches) return;
      const spring = bounceSpringRef.current;
      if (!spring) return;
      const overscroll =
        rawRatio < 0 ? rawRatio : rawRatio > 1 ? rawRatio - 1 : 0;
      const bounceX =
        overscroll === 0
          ? 0
          : Math.tanh(overscroll * 2) * MAX_BOUNCE_DISTANCE;
      spring.set(bounceX);

      if (rawRatio <= 0.002) {
        if (lastEdgeRef.current !== "min") {
          lastEdgeRef.current = "min";
          onEdgeHit?.("min");
        }
      } else if (rawRatio >= 0.998) {
        if (lastEdgeRef.current !== "max") {
          lastEdgeRef.current = "max";
          onEdgeHit?.("max");
        }
      } else {
        lastEdgeRef.current = null;
      }
    },
    [onEdgeHit],
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = innerRef.current?.getBoundingClientRect() ?? null;
    dragRectRef.current = rect;
    const { val, clampedRatio, rawRatio } = computeFromClientX(e.clientX, rect);

    draggingRef.current = true;
    lastEdgeRef.current = null;
    setDragging(true);
    setDragValue(val);
    setExpanded(true);
    updateOverscroll(rawRatio);

    if (formatTooltip) {
      setHoverState({ value: val, pct: clampedRatio * 100 });
    }
    if (commitOnRelease) {
      onPreviewChange?.(val);
    } else {
      onChange(val);
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const { val, clampedRatio, rawRatio } = computeFromClientX(
      e.clientX,
      draggingRef.current ? dragRectRef.current : null,
    );
    if (formatTooltip) {
      setHoverState({ value: val, pct: clampedRatio * 100 });
    }
    if (!draggingRef.current) return;
    setDragValue(val);
    updateOverscroll(rawRatio);
    if (commitOnRelease) {
      onPreviewChange?.(val);
    } else {
      onChange(val);
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const { val } = computeFromClientX(e.clientX, dragRectRef.current);
    draggingRef.current = false;
    dragRectRef.current = null;
    lastEdgeRef.current = null;
    setDragging(false);
    setDragValue(null);
    bounceSpringRef.current?.set(0);
    setExpanded(hoveredRef.current);

    if (!hoveredRef.current) {
      setHoverState(null);
    }
    if (commitOnRelease) {
      onPreviewChange?.(null);
      onChange(val);
    }
    onCommit?.(val);
  };

  const handlePointerEnter = () => {
    if (disabled) return;
    hoveredRef.current = true;
    setExpanded(true);
  };

  const handlePointerLeave = () => {
    hoveredRef.current = false;
    if (!draggingRef.current) {
      setHoverState(null);
      setExpanded(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const delta = (safeMax - min) * 0.05;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.min(safeMax, clamped + delta);
      onChange(next);
      onCommit?.(next);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = Math.max(min, clamped - delta);
      onChange(next);
      onCommit?.(next);
    }
  };

  const trackBg =
    variant === "overlay"
      ? "rgba(255, 255, 255, 0.22)"
      : "var(--lg-inset-bg-hover)";

  const fillBg =
    variant === "overlay"
      ? dragging
        ? "rgba(255, 255, 255, 0.96)"
        : "rgba(255, 255, 255, 0.78)"
      : tone === "accent"
        ? "var(--accent)"
        : "var(--text-secondary)";

  const tooltipData =
    !disabled && formatTooltip && (dragging || hoverState)
      ? dragging
        ? { value: clamped, pct }
        : hoverState
      : null;
  const tooltipPresence = useAnimatedPresence(
    Boolean(tooltipData),
    SLIDER_TOOLTIP_FADE_MS,
  );
  const tooltipDataRef = useRef<typeof tooltipData>(null);
  if (tooltipData) tooltipDataRef.current = tooltipData;
  const renderedTooltipData =
    tooltipData ?? (tooltipPresence.mounted ? tooltipDataRef.current : null);

  return (
    <div
      ref={outerRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={safeMax}
      aria-valuenow={Number(clamped.toFixed(2))}
      aria-disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onKeyDown={handleKeyDown}
      className={`group relative h-5 flex items-center touch-none select-none rounded-full ${
        disabled ? "opacity-40 cursor-default" : "cursor-pointer"
      } ${className}`}
    >
      {/* Hover / Drag Floating Time Preview Pill — plain frosted glass: a light
          tint plus a straight `backdrop-filter: blur()`, same fallback the perf
          mode uses for the panels. No SVG refraction, no nested glass layers. */}
      {tooltipPresence.mounted && renderedTooltipData && formatTooltip && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums whitespace-nowrap shadow-md z-30"
          style={{
            left: `clamp(22px, ${renderedTooltipData.pct}%, calc(100% - 22px))`,
            opacity: tooltipPresence.visible ? 1 : 0,
            transition: `opacity ${SLIDER_TOOLTIP_FADE_MS}ms var(--ease-fade)`,
            // Thin tint only — the blur does the separating, so the chip can be
            // far more transparent than a solid one and still hold the digits.
            // `color-mix` keeps the theme token's exact colour and just scales
            // its alpha, so light/dark both stay on-palette.
            backgroundColor:
              variant === "overlay"
                ? "rgba(24, 24, 28, 0.42)"
                : "color-mix(in oklab, var(--text-primary) 46%, transparent)",
            // The pill is only ~20px tall, so a panel-sized radius (10px+) reads
            // as smeared rather than frosted: it eats the whole height. 4px is
            // just enough to dissolve the digits behind it while the chip's own
            // edges stay crisp.
            backdropFilter: "blur(4px) saturate(140%)",
            WebkitBackdropFilter: "blur(4px) saturate(140%)",
            color:
              variant === "overlay" ? "#ffffff" : "var(--bg-window)",
          }}
        >
          {formatTooltip(renderedTooltipData.value)}
        </div>
      )}

      {/* Zero-reflow clip-path capsule track (zero circular thumb dot) */}
      <div
        ref={innerRef}
        className="am-slider-track relative w-full overflow-hidden"
        style={{
          height: `${maxH}px`,
          backgroundColor: trackBg,
          clipPath: `inset(${initialInset}px 0px round 100px)`,
        }}
      >
        <div
          ref={fillRef}
          className="am-slider-fill w-full h-full origin-left group-hover:brightness-110"
          style={{
            backgroundColor: fillBg,
            transform: `scaleX(${Math.max(0, Math.min(1, displayRatio))})`,
            opacity: fillOpacity * fillOpacityScale,
            transition:
              fillOpacity === 0
                ? "opacity 120ms ease-out, background-color 150ms ease"
                : "opacity 300ms ease-out, background-color 150ms ease",
          }}
        />
        {buffering && <div className="am-buffering-sheen" />}
      </div>
      {showThumb && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 z-20 rounded-full"
          style={{
            left: `clamp(6px, ${pct}%, calc(100% - 6px))`,
            width: 12,
            height: 12,
            transform: "translate(-50%, -50%)",
            backgroundColor: "rgba(255, 255, 255, 0.96)",
            boxShadow:
              "0 1px 4px rgba(0, 0, 0, 0.32), 0 0 0 0.5px rgba(0, 0, 0, 0.12)",
          }}
        />
      )}
    </div>
  );
}
