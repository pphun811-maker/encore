import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";

interface ClampedTextProps {
  text: string;
  /** How many lines the collapsed preview may occupy. */
  lines?: number;
  moreLabel?: string;
  onMore: () => void;
  /** Wrapper classes — keep the width here so the probe measures the same box. */
  className?: string;
  /** Typography classes shared by the real paragraph and the measuring probe. */
  textClassName?: string;
  color?: string;
}

/**
 * Two-line preview with an inline “全部” link stuck to the end of the text.
 *
 * CSS alone cannot do this: `line-clamp` always cuts at the content edge, and
 * reserving space with padding-right shortens *every* line, which parks the link
 * outside the column instead of right after the ellipsis. So the cut point is
 * measured: a hidden clone of the paragraph (same classes, same width, clamp
 * stripped) is binary-searched for the longest prefix that still fits the line
 * budget once the ellipsis and the link are appended. The result renders as
 * plain inline flow — text, “…” then the link — so it sits inside line two.
 */
export function ClampedText({
  text,
  lines = 2,
  moreLabel,
  onMore,
  className = "",
  textClassName = "",
  color,
}: ClampedTextProps) {
  const { t } = useI18n();
  const resolvedMoreLabel = moreLabel ?? t("common.all");
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const lastWidthRef = useRef(-1);
  const lastCutRef = useRef<number | null>(null);
  /** `null` when the whole blurb already fits — no link, no ellipsis. */
  const [cut, setCut] = useState<number | null>(null);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const target = textRef.current;
    if (!wrap || !target) return;
    lastWidthRef.current = -1;
    let cancelled = false;
    let rafId = 0;

    const measure = () => {
      if (cancelled) return;
      const width = target.clientWidth;
      const prevWidth = lastWidthRef.current;
      if (width <= 0 || width === prevWidth) return;
      lastWidthRef.current = width;

      const style = getComputedStyle(target);
      const fontSize = parseFloat(style.fontSize) || 13.5;
      const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.5;
      // Line heights are fractional (13.5px × 1.625 = 21.94), so compare with a
      // 1px tolerance: a second line measures ~43.88 and must still count as
      // "two lines fit". A whole extra line is ~22px away, so the tolerance can
      // never let a third line through.
      const budget = lineHeight * lines + 1;

      // Hard-clip the paragraph to the same line budget we measure against so it
      // can never spill onto a third line during drag-resize.
      target.style.overflow = "hidden";
      target.style.maxHeight = `${budget}px`;

      // Fast paths for already-fitting text: widening can never cause overflow,
      // and narrowing that still fits within `budget` needs zero probe DOM work.
      if (lastCutRef.current === null && prevWidth > 0) {
        if (width > prevWidth || target.scrollHeight <= budget) {
          return;
        }
      }

      const probe = target.cloneNode(false) as HTMLParagraphElement;
      probe.style.position = "absolute";
      probe.style.visibility = "hidden";
      probe.style.pointerEvents = "none";
      probe.style.left = "0";
      probe.style.top = "0";
      probe.style.width = "100%";
      probe.style.display = "block";
      probe.style.overflow = "visible";
      probe.style.maxHeight = "none";
      probe.style.setProperty("-webkit-line-clamp", "unset");
      wrap.appendChild(probe);

      const link = document.createElement("span");
      link.textContent = resolvedMoreLabel;
      link.style.fontWeight = "600";
      link.style.marginLeft = "2px";
      // Reserve a few extra pixels: an inline-block that misses the last line by
      // 1px would wrap to a clipped third line, so the probe must measure the
      // label slightly wider than the real button.
      link.style.marginRight = "4px";

      const heightOf = (candidate: string, withLink: boolean) => {
        probe.replaceChildren(document.createTextNode(candidate));
        if (withLink) probe.appendChild(link);
        return probe.getBoundingClientRect().height;
      };

      let next: number | null = null;
      if (heightOf(text, false) > budget) {
        let lo = 0;
        let hi = text.length;
        // Exponentially bracket around the previous cut point during continuous
        // resize so convergence takes ~3 probes instead of log2(text.length).
        const prevCut = lastCutRef.current;
        if (prevCut !== null && prevCut > 0 && prevCut < text.length) {
          const fitsPrev = heightOf(`${text.slice(0, prevCut)}…`, true) <= budget;
          if (fitsPrev) {
            lo = prevCut;
            let step = 8;
            while (lo + step < text.length) {
              const cand = lo + step;
              if (heightOf(`${text.slice(0, cand)}…`, true) <= budget) {
                lo = cand;
                step *= 2;
              } else {
                hi = cand - 1;
                break;
              }
            }
          } else {
            hi = prevCut - 1;
            let step = 8;
            while (hi - step > 0) {
              const cand = hi - step;
              if (heightOf(`${text.slice(0, cand)}…`, true) > budget) {
                hi = cand - 1;
                step *= 2;
              } else {
                lo = cand;
                break;
              }
            }
          }
        }
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (heightOf(`${text.slice(0, mid)}…`, true) <= budget) lo = mid;
          else hi = mid - 1;
        }
        next = lo >= text.length ? null : lo;
      }
      probe.remove();
      if (cancelled) return;
      lastCutRef.current = next;
      setCut((prev) => (prev === next ? prev : next));
    };

    const scheduleMeasure = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    };

    measure();
    // Web fonts can arrive after the first paint and change the wrap points;
    // drop the width cache so the re-run is not skipped by the guard above.
    void document.fonts?.ready.then(() => {
      lastWidthRef.current = -1;
      measure();
    });
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(wrap);
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [text, lines, resolvedMoreLabel]);

  const preview = cut === null ? text : text.slice(0, cut).trimEnd();

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <p
        ref={textRef}
        className={textClassName}
        style={color ? { color } : undefined}
      >
        {preview}
        {cut !== null && (
          <>
            …
            <button
              type="button"
              onClick={onMore}
              className="am-pressable ml-0.5 align-baseline leading-none font-semibold cursor-pointer hover:underline"
              style={{ color: "var(--accent)" }}
            >
              {resolvedMoreLabel}
            </button>
          </>
        )}
      </p>
    </div>
  );
}
