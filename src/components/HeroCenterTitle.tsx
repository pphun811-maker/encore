import { useEffect, useLayoutEffect, useRef, useState } from "react";

const INTRO_DELAY_MS = 2000;
const CHAR_IN_MS = 5000;
// Overlap: the next character starts when the current one is 35% through.
const CHAR_IN_STAGGER_MS = Math.round(CHAR_IN_MS * 0.35);
// Exit is slower and tighter: next character starts at 10% of the previous one.
const EXIT_MS = 7000;
const EXIT_STAGGER_MS = Math.round(EXIT_MS * 0.1);
const HOLD_MS = 30000;
const LOOP_GAP_MS = 900;

/**
 * Centered playlist / artist name shown while a full-bleed hero is fully open.
 *
 * Font size shrinks so any title fits inside 85% of the cover width, capped for
 * short names. Characters enter one by one (blur + opacity, then a slight scale
 * pulse with glow), breathe gently for ~30s, then fade out left to right.
 */
type TitleStage = "hidden" | "visible" | "leaving";

/**
 * Keeps the title mounted briefly when leaving fullscreen so a mid-animation
 * exit fades out smoothly, then restarts cleanly on the next fullscreen entry.
 */
export function HeroCenterTitle({
  text,
  active,
}: {
  text: string;
  active: boolean;
}) {
  const [stage, setStage] = useState<TitleStage>(active ? "visible" : "hidden");
  const [runId, setRunId] = useState(active ? 1 : 0);
  const wasActiveRef = useRef(active);

  useEffect(() => {
    if (active) {
      if (!wasActiveRef.current) {
        setRunId((value) => value + 1);
        setStage("visible");
      }
      wasActiveRef.current = true;
      return;
    }
    wasActiveRef.current = false;
    setStage((previous) => (previous === "visible" ? "leaving" : previous));
  }, [active]);

  useEffect(() => {
    if (stage !== "leaving") return;
    const timer = window.setTimeout(() => setStage("hidden"), 420);
    return () => window.clearTimeout(timer);
  }, [stage]);

  if (stage === "hidden") return null;

  return (
    <div
      className={`am-hero-center-title-stage${
        stage === "leaving" ? " am-hero-center-title-stage--leaving" : ""
      }`}
      aria-hidden="true"
    >
      <HeroCenterTitleRun key={runId} text={text} />
    </div>
  );
}

function HeroCenterTitleRun({ text }: { text: string }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const [fontSize, setFontSize] = useState(64);
  const [cycle, setCycle] = useState(0);
  const chars = Array.from(text);
  const introDelayMs = cycle === 0 ? INTRO_DELAY_MS : 0;
  const enterEndMs =
    Math.max(0, chars.length - 1) * CHAR_IN_STAGGER_MS + CHAR_IN_MS;
  const exitStartMs = enterEndMs + HOLD_MS;
  const breathDelayMs = introDelayMs + enterEndMs;
  const cycleMs =
    introDelayMs +
    exitStartMs +
    Math.max(0, chars.length - 1) * EXIT_STAGGER_MS +
    EXIT_MS +
    LOOP_GAP_MS;

  useEffect(() => {
    setCycle(0);
  }, [text]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setCycle((value) => value + 1);
    }, cycleMs);
    return () => window.clearTimeout(timer);
  }, [cycle, cycleMs]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const measure = measureRef.current;
    if (!wrap || !measure) return;

    const update = () => {
      const wrapWidth = wrap.clientWidth || 600;
      const coverWidth = wrapWidth / 0.85;
      const cap = Math.min(128, coverWidth * 0.12);
      measure.style.fontSize = "100px";
      const measured = measure.getBoundingClientRect().width;
      if (measured <= 0) {
        setFontSize(cap);
        return;
      }
      const fitted = (wrapWidth / measured) * 100;
      setFontSize(Math.max(12, Math.min(cap, fitted)));
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [text]);

  return (
    <div
      ref={wrapRef}
      className="am-hero-center-title-wrap"
      style={{ width: "85%" }}
    >
        <span ref={measureRef} className="am-hero-center-title-measure">
          {text}
        </span>
        <div
          key={cycle}
          className="am-hero-center-title"
          style={{
            fontSize: `${fontSize}px`,
            animationDelay: `${breathDelayMs}ms`,
          }}
        >
          {chars.map((char, index) => (
            <span
              key={`${index}-${char}`}
              className="am-hero-title-char"
              style={{
                animationDelay: `${
                  introDelayMs + index * CHAR_IN_STAGGER_MS
                }ms, ${
                  introDelayMs + exitStartMs + index * EXIT_STAGGER_MS
                }ms`,
              }}
            >
              {char === " " ? "\u00A0" : char}
            </span>
          ))}
        </div>
    </div>
  );
}
