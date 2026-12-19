import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

interface AmMarqueeProps {
  text: string;
  /**
   * Rendered in place of `text` — for content that has to stay interactive (e.g. artist
   * links). `text` is still what keys the reset, so a new track remounts both layers in
   * one commit exactly as a plain title does.
   */
  content?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /**
   * Alignment while the text fits. An overflowing marquee always starts at the left
   * edge instead: a right-aligned overflow would clip the *start* of the name, and
   * the travel has to reveal the end, not hide the beginning.
   */
  align?: "left" | "center" | "right";
  /** Run continuous scroll animation only when actively playing & visible/focused */
  active?: boolean;
  /**
   * Let long text wrap onto as many lines as it needs instead of scrolling.
   * Keeps the same DOM nodes (only classes change) so CSS transitions on the
   * title still run when the immersive player switches into this mode.
   */
  wrap?: boolean;
}

/** Tailwind needs the class names in source, so they live here rather than in a template. */
const FIT_ALIGN = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
} as const;

/**
 * Apple Music-authentic edge-faded marquee for overflowing track titles.
 * Renders plain static text with zero animation overhead whenever text fits or is inactive.
 */
export function AmMarquee({
  text,
  content,
  className = "",
  style,
  align = "left",
  active = true,
  wrap = false,
}: AmMarqueeProps) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLSpanElement | null>(null);
  const [overflowPx, setOverflowPx] = useState(0);
  const overflowRef = useRef(0);
  overflowRef.current = overflowPx;

  const measureImmediate = () => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const diff = Math.ceil(inner.scrollWidth - outer.clientWidth);
    const next = diff > 2 ? diff : 0;
    setOverflowPx((prev) => (prev === next ? prev : next));
  };

  useLayoutEffect(() => {
    if (!wrap) measureImmediate();
  }, [text, wrap]);

  // Re-bind when `overflowPx` changes because the outer element's key includes
  // `overflowPx` (remounting the DOM node to keep mask and span animations in phase).
  // Coalesce resize measurements via rAF and debounce already-overflowing distance
  // tweaks so horizontal window drags do not remount the DOM node on every pixel.
  useEffect(() => {
    const outer = outerRef.current;
    if (!outer || wrap) return;
    let rafId = 0;
    let settleTimer: number | null = null;
    const check = () => {
      rafId = 0;
      const curOuter = outerRef.current;
      const curInner = innerRef.current;
      if (!curOuter || !curInner) return;
      const diff = Math.ceil(curInner.scrollWidth - curOuter.clientWidth);
      const next = diff > 2 ? diff : 0;
      if (next === overflowRef.current) return;
      // Crossing the fit ⇄ overflow boundary updates immediately; fine distance
      // changes while already overflowing settle after resize pauses.
      if (next === 0 || overflowRef.current === 0) {
        if (settleTimer !== null) {
          window.clearTimeout(settleTimer);
          settleTimer = null;
        }
        setOverflowPx(next);
        return;
      }
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        measureImmediate();
      }, 160);
    };
    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(check);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(outer);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      ro.disconnect();
    };
  }, [text, overflowPx, wrap]);

  const effectiveOverflow = wrap ? 0 : overflowPx;
  const isOverflowing = effectiveOverflow > 0;
  const shouldAnimate = isOverflowing && active;
  // Calm Apple reading speed (~26 px/s) plus start/end rest dwell
  const durationSec = shouldAnimate
    ? Math.max(7.5, Math.min(22, effectiveOverflow / 26 + 5.2))
    : 0;

  // The timing vars live on the *container*: the mask's own keyframes (see
  // `.am-marquee-fade-run`) have to share the travel's duration to stay in phase
  // with the span. The span inherits them, so it reads the same values.
  const motionVars = shouldAnimate
    ? ({
        "--am-marquee-shift": `-${effectiveOverflow + 14}px`,
        "--am-marquee-dur": `${durationSec.toFixed(2)}s`,
      } as CSSProperties)
    : undefined;

  return (
    <div
      // Keyed for the same reason the span is: the mask phase animation lives on
      // this element, so a new title (or a new overflow distance) has to remount
      // both in the same commit. Without it the span would restart at its rest
      // dwell while the mask kept running mid-phase — the left ramp would sit on
      // a parked title again for up to a second after every track change.
      key={`${text}-${effectiveOverflow}`}
      ref={outerRef}
      className={
        wrap
          ? `relative overflow-visible whitespace-normal break-words text-center ${className}`
          : `relative overflow-hidden whitespace-nowrap ${
              isOverflowing
                ? `am-marquee-mask${shouldAnimate ? " am-marquee-fade-run" : ""}`
                : FIT_ALIGN[align]
            } ${className}`
      }
      style={motionVars ? { ...style, ...motionVars } : style}
    >
      <span
        ref={innerRef}
        key={`${text}-${effectiveOverflow}`}
        className={`${
          wrap ? "block whitespace-normal" : "inline-block whitespace-nowrap"
        } ${shouldAnimate ? "am-marquee-run" : ""}`}
      >
        {content ?? text}
      </span>
    </div>
  );
}
