import { useCallback, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

interface AmSliderProps {
  value: number;
  min?: number;
  max: number;
  step?: number;
  disabled?: boolean;
  ariaLabel: string;
  /** "overlay" renders translucent white Apple Music lyrics-style bar; "theme" uses app theme tokens */
  variant?: "theme" | "overlay";
  /** Use accent fill (progress bar in light/dark shell) vs neutral fill (volume bar) */
  tone?: "accent" | "neutral";
  /** When true, drag updates preview smoothly and fires onChange only on pointer release */
  commitOnRelease?: boolean;
  /** Optional hover/drag tooltip formatter (e.g. timestamp preview) */
  formatTooltip?: (value: number) => string;
  onPreviewChange?: (value: number | null) => void;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  className?: string;
}

export function AmSlider({
  value,
  min = 0,
  max,
  step = 0.01,
  disabled = false,
  ariaLabel,
  variant = "theme",
  tone = "accent",
  commitOnRelease = false,
  formatTooltip,
  onPreviewChange,
  onChange,
  onCommit,
  className = "",
}: AmSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [hoverState, setHoverState] = useState<{
    value: number;
    pct: number;
  } | null>(null);

  const safeMax = max > min ? max : min + 1;
  const activeValue = dragging && dragValue !== null ? dragValue : value;
  const clamped = Math.max(min, Math.min(safeMax, activeValue));
  const pct = ((clamped - min) / (safeMax - min)) * 100;

  const computeFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return { val: clamped, ratio: pct / 100 };
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return { val: clamped, ratio: pct / 100 };
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const raw = min + ratio * (safeMax - min);
      const snapped = step > 0 ? Math.round(raw / step) * step : raw;
      const val = Math.max(min, Math.min(safeMax, snapped));
      return { val, ratio };
    },
    [clamped, min, pct, safeMax, step],
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { val, ratio } = computeFromClientX(e.clientX);
    setDragging(true);
    setDragValue(val);
    if (formatTooltip) {
      setHoverState({ value: val, pct: ratio * 100 });
    }
    if (commitOnRelease) {
      onPreviewChange?.(val);
    } else {
      onChange(val);
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const { val, ratio } = computeFromClientX(e.clientX);
    if (formatTooltip) {
      setHoverState({ value: val, pct: ratio * 100 });
    }
    if (!dragging) return;
    setDragValue(val);
    if (commitOnRelease) {
      onPreviewChange?.(val);
    } else {
      onChange(val);
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const { val } = computeFromClientX(e.clientX);
    setDragging(false);
    setDragValue(null);
    if (commitOnRelease) {
      onPreviewChange?.(null);
      onChange(val);
    }
    onCommit?.(val);
  };

  const handlePointerLeave = () => {
    if (!dragging) {
      setHoverState(null);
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
      ? "rgba(255, 255, 255, 0.24)"
      : "var(--lg-inset-bg-hover)";

  const fillBg =
    variant === "overlay"
      ? dragging
        ? "rgba(255, 255, 255, 0.96)"
        : "rgba(255, 255, 255, 0.8)"
      : tone === "accent"
        ? "var(--accent)"
        : "var(--text-secondary)";

  const tooltipData =
    !disabled && formatTooltip && (dragging || hoverState)
      ? dragging
        ? { value: clamped, pct }
        : hoverState
      : null;

  return (
    <div
      ref={trackRef}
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
      onPointerLeave={handlePointerLeave}
      onKeyDown={handleKeyDown}
      className={`group relative h-5 flex items-center touch-none select-none rounded-full ${
        disabled ? "opacity-40 cursor-default" : "cursor-pointer"
      } ${className}`}
    >
      {/* Hover / Drag Floating Time Preview Pill (solid/high-contrast, zero nested backdrop-filter) */}
      {tooltipData && formatTooltip && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums whitespace-nowrap shadow-md transition-[opacity,transform] duration-120 z-30"
          style={{
            left: `clamp(22px, ${tooltipData.pct}%, calc(100% - 22px))`,
            backgroundColor:
              variant === "overlay"
                ? "rgba(24, 24, 28, 0.92)"
                : "var(--text-primary)",
            color:
              variant === "overlay" ? "#ffffff" : "var(--bg-window)",
          }}
        >
          {formatTooltip(tooltipData.value)}
        </div>
      )}

      {/* Pure Apple Music capsule track (zero thumb dot, expands gently on hover/drag) */}
      <div
        className={`relative w-full rounded-full overflow-hidden transition-[height] duration-160 ${
          dragging ? "h-[7px]" : "h-[4px] group-hover:h-[6px]"
        }`}
        style={{
          backgroundColor: trackBg,
          transitionTimingFunction: "var(--ease-apple)",
        }}
      >
        <div
          className="h-full rounded-full transition-[background-color,filter] duration-150 group-hover:brightness-110"
          style={{
            width: `${pct}%`,
            backgroundColor: fillBg,
          }}
        />
      </div>
    </div>
  );
}
