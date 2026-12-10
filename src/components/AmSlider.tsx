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
  onChange,
  onCommit,
  className = "",
}: AmSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const safeMax = max > min ? max : min + 1;
  const clamped = Math.max(min, Math.min(safeMax, value));
  const pct = ((clamped - min) / (safeMax - min)) * 100;

  const computeFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return clamped;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return clamped;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const raw = min + ratio * (safeMax - min);
      const snapped = step > 0 ? Math.round(raw / step) * step : raw;
      return Math.max(min, Math.min(safeMax, snapped));
    },
    [clamped, min, safeMax, step],
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    const next = computeFromClientX(e.clientX);
    onChange(next);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    const next = computeFromClientX(e.clientX);
    onChange(next);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
    const next = computeFromClientX(e.clientX);
    onCommit?.(next);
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
      : "var(--border-subtle)";

  const fillBg =
    variant === "overlay"
      ? dragging
        ? "rgba(255, 255, 255, 0.96)"
        : "rgba(255, 255, 255, 0.78)"
      : tone === "accent"
        ? "var(--accent)"
        : "var(--text-secondary)";

  const thumbBg =
    variant === "overlay" ? "#ffffff" : "var(--text-primary)";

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
      onKeyDown={handleKeyDown}
      className={`group relative h-5 flex items-center touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/50 rounded-full ${
        disabled ? "opacity-40 cursor-default" : "cursor-pointer"
      } ${className}`}
    >
      {/* Apple Music capsule track (expands smoothly on hover/drag) */}
      <div
        className={`relative w-full rounded-full overflow-hidden transition-[height] duration-150 ${
          dragging ? "h-[7px]" : "h-[4px] group-hover:h-[6px]"
        }`}
        style={{ backgroundColor: trackBg }}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            backgroundColor: fillBg,
          }}
        />
      </div>

      {/* Subtle Apple Music thumb (appears smoothly on hover/drag) */}
      {!disabled && (
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[11px] h-[11px] rounded-full shadow-[0_1px_4px_rgba(0,0,0,0.35)] transition-[opacity,transform] duration-150 ${
            dragging
              ? "opacity-100 scale-115"
              : "opacity-0 scale-75 group-hover:opacity-100 group-hover:scale-100"
          }`}
          style={{
            left: `${pct}%`,
            backgroundColor: thumbBg,
          }}
        />
      )}
    </div>
  );
}
