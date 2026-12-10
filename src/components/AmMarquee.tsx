import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

interface AmMarqueeProps {
  text: string;
  className?: string;
  style?: CSSProperties;
  /** Center text when it fits without overflowing (Apple Music LCD style) */
  centered?: boolean;
}

/**
 * Apple Music-authentic edge-faded marquee for overflowing track titles.
 * Renders plain static text with zero animation overhead whenever text fits.
 */
export function AmMarquee({
  text,
  className = "",
  style,
  centered = false,
}: AmMarqueeProps) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLSpanElement | null>(null);
  const [overflowPx, setOverflowPx] = useState(0);

  const measure = () => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const diff = Math.ceil(inner.scrollWidth - outer.clientWidth);
    setOverflowPx(diff > 2 ? diff : 0);
  };

  useLayoutEffect(() => {
    measure();
  }, [text]);

  useEffect(() => {
    const outer = outerRef.current;
    if (!outer) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(outer);
    return () => ro.disconnect();
  }, [text]);

  const isOverflowing = overflowPx > 0;
  // Calm Apple reading speed (~26 px/s) plus start/end rest dwell
  const durationSec = isOverflowing
    ? Math.max(7.5, Math.min(22, overflowPx / 26 + 5.2))
    : 0;

  return (
    <div
      ref={outerRef}
      className={`relative overflow-hidden whitespace-nowrap ${
        isOverflowing
          ? "am-marquee-mask"
          : centered
            ? "text-center"
            : "text-left"
      } ${className}`}
      style={style}
    >
      <span
        ref={innerRef}
        key={`${text}-${overflowPx}`}
        className={`inline-block whitespace-nowrap ${
          isOverflowing ? "am-marquee-run" : ""
        }`}
        style={
          isOverflowing
            ? ({
                "--am-marquee-shift": `-${overflowPx + 14}px`,
                "--am-marquee-dur": `${durationSec.toFixed(2)}s`,
              } as CSSProperties)
            : undefined
        }
      >
        {text}
      </span>
    </div>
  );
}
