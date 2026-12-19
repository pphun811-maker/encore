import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getLiveAudioTime } from "../hooks/useAudioEngine";
import type { ZoneInk } from "../lib/fullscreenCoverPalette";
import { prefersReducedMotion } from "../lib/motion";
import type { LyricLine } from "../types/music";

const LYRIC_EXIT_MS = 480;
const LYRIC_POLL_CAP_MS = 220;
const EMPHASIS_FRAMES = 32;
const EMPHASIS_MID = 0.5;
const CJK_WORD_RE = /^[\p{Unified_Ideograph}\u0800-\u9FFC]+$/u;
const SPLIT_WHITESPACE_RE = /(\s+)/;

interface CornerLyricWord {
  word: string;
  startTime: number;
  endTime: number;
}

interface NormalizedCornerLyric {
  startTime: number;
  endTime: number;
  text: string;
  translatedLyric: string;
  romanLyric: string;
  words: CornerLyricWord[];
  hasWordTiming: boolean;
}

interface CornerLyricEntry {
  id: number;
  line: NormalizedCornerLyric;
  delayedEnter: boolean;
  /** Recorded on mount so exit fade stays at the exact same vertical anchor. */
  singleRow?: boolean;
}

function extractCornerLyrics(
  lines: readonly LyricLine[],
): NormalizedCornerLyric[] {
  const primary = lines.filter((line) => !line.isBG);
  const source = primary.length > 0 ? primary : lines;
  const result: NormalizedCornerLyric[] = [];
  for (let i = 0; i < source.length; i += 1) {
    const line = source[i];
    const text = line.words
      .map((w) => w.word)
      .join("")
      .trim();
    if (!text) continue;

    const words: CornerLyricWord[] = [];
    let hasWordTiming = false;
    let minWordStart = Number.POSITIVE_INFINITY;
    let maxWordEnd = 0;

    for (let j = 0; j < line.words.length; j += 1) {
      const rawWord = line.words[j];
      if (!rawWord.word) continue;
      const wStart = Number.isFinite(rawWord.startTime)
        ? Math.max(0, Math.round(rawWord.startTime))
        : 0;
      const wEnd = Number.isFinite(rawWord.endTime)
        ? Math.max(0, Math.round(rawWord.endTime))
        : 0;
      if (wEnd > wStart && wEnd > 0) {
        hasWordTiming = true;
        if (wStart < minWordStart) minWordStart = wStart;
        if (wEnd > maxWordEnd) maxWordEnd = wEnd;
      }
      words.push({
        word: rawWord.word,
        startTime: wStart,
        endTime: wEnd,
      });
    }

    const lineStart = Math.max(0, Math.round(line.startTime));
    const lineEnd = Math.max(lineStart + 100, Math.round(line.endTime));
    const startTime = hasWordTiming
      ? Math.min(lineStart, minWordStart)
      : lineStart;
    const endTime = hasWordTiming ? Math.max(lineEnd, maxWordEnd) : lineEnd;
    result.push({
      startTime,
      endTime,
      text,
      translatedLyric: (line.translatedLyric ?? "").trim(),
      romanLyric: (line.romanLyric ?? "").trim(),
      words,
      hasWordTiming,
    });
  }
  result.sort((a, b) => a.startTime - b.startTime);
  return result;
}

function findActiveLyric(
  lines: readonly NormalizedCornerLyric[],
  nowMs: number,
): { index: number; nextBoundaryMs: number | null } {
  let activeIndex = -1;
  let nextStartMs: number | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startTime <= nowMs) {
      if (nowMs < line.endTime) {
        activeIndex = i;
      }
    } else {
      nextStartMs = line.startTime;
      break;
    }
  }
  if (activeIndex >= 0) {
    const endTime = lines[activeIndex].endTime;
    const nextBoundaryMs =
      nextStartMs !== null ? Math.min(endTime, nextStartMs) : endTime;
    return { index: activeIndex, nextBoundaryMs };
  }
  return { index: -1, nextBoundaryMs: nextStartMs };
}

const CORNER_LYRIC_FONT_SIZE = "clamp(24px, 2.8vh, 27px)";

function isCjkWord(text: string): boolean {
  return CJK_WORD_RE.test(text);
}

function shouldEmphasizeWord(word: CornerLyricWord): boolean {
  const duration = word.endTime - word.startTime;
  const trimmedLen = word.word.trim().length;
  return duration >= 1000 && trimmedLen <= 7 && trimmedLen > 1;
}

function chunkCornerLyricWords(
  words: readonly CornerLyricWord[],
): Array<CornerLyricWord | CornerLyricWord[]> {
  const splitted: CornerLyricWord[] = [];
  for (const word of words) {
    if (word.word.trim().length === 0) {
      splitted.push(word);
      continue;
    }
    const parts = word.word.split(SPLIT_WHITESPACE_RE).filter(Boolean);
    if (parts.length <= 1) {
      splitted.push(word);
      continue;
    }
    for (const part of parts) {
      splitted.push({
        word: part,
        startTime: word.startTime,
        endTime: word.endTime,
      });
    }
  }

  const out: Array<CornerLyricWord | CornerLyricWord[]> = [];
  let pending: CornerLyricWord[] = [];
  const flushPending = () => {
    if (pending.length === 1) {
      out.push(pending[0]);
    } else if (pending.length > 1) {
      out.push(pending);
    }
    pending = [];
  };

  for (const word of splitted) {
    if (word.word.trim().length === 0) {
      flushPending();
      out.push(word);
      continue;
    }
    if (isCjkWord(word.word)) {
      flushPending();
      const chars = Array.from(word.word);
      if (chars.length <= 1) {
        out.push(word);
      } else {
        const span = Math.max(1, word.endTime - word.startTime);
        const step = span / chars.length;
        chars.forEach((ch, idx) => {
          out.push({
            word: ch,
            startTime: Math.round(word.startTime + idx * step),
            endTime: Math.round(word.startTime + (idx + 1) * step),
          });
        });
      }
      continue;
    }
    pending.push(word);
  }
  flushPending();
  return out;
}

function splitGraphemes(text: string): string[] {
  const IntlWithSegmenter = Intl as unknown as {
    Segmenter?: new (
      locales?: string,
      options?: { granularity?: "grapheme" },
    ) => { segment: (input: string) => Iterable<{ segment: string }> };
  };
  if (typeof IntlWithSegmenter.Segmenter === "function") {
    const segmenter = new IntlWithSegmenter.Segmenter(undefined, {
      granularity: "grapheme",
    });
    return Array.from(segmenter.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

interface CornerEmphChunk {
  type: "emph";
  chars: string[];
  startTime: number;
  endTime: number;
  isLast: boolean;
}

interface CornerPlainWordChunk {
  type: "word";
  word: CornerLyricWord;
}

interface CornerSpaceChunk {
  type: "space";
  text: string;
}

type CornerDisplayChunk =
  | CornerEmphChunk
  | CornerPlainWordChunk
  | CornerSpaceChunk;

function buildCornerDisplayChunks(
  line: NormalizedCornerLyric,
): CornerDisplayChunk[] {
  const lastLineWord = line.words[line.words.length - 1]?.word ?? "";
  const chunks: CornerDisplayChunk[] = [];
  for (const rawChunk of chunkCornerLyricWords(line.words)) {
    if (!Array.isArray(rawChunk) && rawChunk.word.trim().length === 0) {
      chunks.push({ type: "space", text: rawChunk.word });
      continue;
    }
    const group = Array.isArray(rawChunk) ? rawChunk : [rawChunk];
    const merged = group.reduce(
      (acc, word) => ({
        word: acc.word + word.word,
        startTime: Math.min(acc.startTime, word.startTime),
        endTime: Math.max(acc.endTime, word.endTime),
      }),
      {
        word: "",
        startTime: Number.POSITIVE_INFINITY,
        endTime: Number.NEGATIVE_INFINITY,
      },
    );
    const emphasize = isCjkWord(merged.word)
      ? group.some((word) => shouldEmphasizeWord(word))
      : shouldEmphasizeWord(merged);
    if (emphasize) {
      const chars = group.flatMap((word) =>
        splitGraphemes(word.word.trim()),
      );
      if (chars.length > 0) {
        chunks.push({
          type: "emph",
          chars,
          startTime: merged.startTime,
          endTime: merged.endTime,
          isLast:
            lastLineWord.length > 0 && merged.word.includes(lastLineWord),
        });
      }
      continue;
    }
    for (const word of group) {
      chunks.push({ type: "word", word });
    }
  }
  return chunks;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function createCubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): (x: number) => number {
  const a = (p: number, q: number) => 1 - 3 * q + 3 * p;
  const b = (p: number, q: number) => 3 * q - 6 * p;
  const c = (p: number) => 3 * p;
  const calc = (t: number, p: number, q: number) =>
    ((a(p, q) * t + b(p, q)) * t + c(p)) * t;
  const slope = (t: number, p: number, q: number) =>
    3 * a(p, q) * t * t + 2 * b(p, q) * t + c(p);
  return (x: number) => {
    if (x1 === y1 && x2 === y2) return x;
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const current = calc(t, x1, x2) - x;
      if (Math.abs(current) < 1e-6) break;
      const d = slope(t, x1, x2);
      if (Math.abs(d) < 1e-6) break;
      t -= current / d;
    }
    if (t < 0 || t > 1) {
      let lo = 0;
      let hi = 1;
      t = x;
      for (let i = 0; i < 20; i += 1) {
        const current = calc(t, x1, x2);
        if (Math.abs(current - x) < 1e-6) break;
        if (current < x) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
    }
    return calc(t, y1, y2);
  };
}

const emphBezIn = createCubicBezier(0.2, 0.4, 0.58, 1);
const emphBezOut = createCubicBezier(0.3, 0, 0.58, 1);
const emphBegin = (x: number) => clamp01(x / EMPHASIS_MID);
const emphEnd = (x: number) => clamp01((x - EMPHASIS_MID) / (1 - EMPHASIS_MID));
const emphEasing = (x: number) =>
  x < EMPHASIS_MID ? emphBezIn(emphBegin(x)) : 1 - emphBezOut(emphEnd(x));

interface EmphasizeParams {
  amount: number;
  blur: number;
  du: number;
  de: number;
  anchorCharCount: number;
  animateDu: number;
}

function calculateEmphasizeParams(
  charCount: number,
  duration: number,
  delay: number,
  isLastWord: boolean,
): EmphasizeParams {
  const de = Math.max(0, delay);
  let du = Math.max(1000, duration);
  const anchorCharCount = Math.max(1, charCount);
  let amount = du / 2000;
  amount = amount > 1 ? Math.sqrt(amount) : Math.pow(amount, 3);
  let blur = du / 3000;
  blur = blur > 1 ? Math.sqrt(blur) : Math.pow(blur, 3);
  amount *= 0.6;
  blur *= 0.5;
  if (isLastWord) {
    amount *= 1.6;
    blur *= 1.5;
    du *= 1.2;
  }
  amount = Math.min(1.2, amount);
  blur = Math.min(0.8, blur);
  return {
    amount,
    blur,
    du,
    de,
    anchorCharCount,
    animateDu: Number.isFinite(du) ? du : 0,
  };
}

function matrix4ToCss(values: number[]): string {
  return `matrix3d(${values.map((n) => n.toFixed(4)).join(", ")})`;
}

function generateGlowKeyframes(
  charIndex: number,
  totalChars: number,
  amount: number,
  blur: number,
  glowRgb: string,
): Keyframe[] {
  return Array.from({ length: EMPHASIS_FRAMES }, (_, j) => {
    const x = (j + 1) / EMPHASIS_FRAMES;
    const transX = emphEasing(x);
    const glowLevel = transX * blur;
    const scale = 1 + transX * 0.1 * amount;
    const mat = [
      scale, 0, 0, 0,
      0, scale, 0, 0,
      0, 0, scale, 0,
      0, 0, 0, 1,
    ];
    const offsetX = -transX * 0.03 * amount * (totalChars / 2 - charIndex);
    const offsetY = -transX * 0.025 * amount;
    return {
      offset: x,
      transform: `${matrix4ToCss(mat)} translate(${offsetX}em, ${offsetY}em)`,
      textShadow: `0 0 ${Math.min(0.3, blur * 0.3)}em rgba(${glowRgb}, ${glowLevel})`,
    };
  });
}

function generateFloatKeyframes(): Keyframe[] {
  return Array.from({ length: EMPHASIS_FRAMES }, (_, j) => {
    const x = (j + 1) / EMPHASIS_FRAMES;
    const y = Math.sin(x * Math.PI);
    const up = 0.05;
    return {
      offset: x,
      transform: `translateY(${-(y * 0.05 + x * up)}em)`,
    };
  });
}

const EMPHASIS_FLOAT_KEYFRAMES = generateFloatKeyframes();

function CornerActiveLyricLine({
  entry,
  running,
  glowRgb,
  scrubPreview,
  seekNonce,
  showTranslation,
  showRomaji,
}: {
  entry: CornerLyricEntry;
  running: boolean;
  glowRgb: string;
  scrubPreview: number | null;
  seekNonce: number;
  showTranslation: boolean;
  showRomaji: boolean;
}) {
  const { line, delayedEnter } = entry;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const chunks = useMemo(() => buildCornerDisplayChunks(line), [line]);
  const scrubPreviewRef = useRef(scrubPreview);
  scrubPreviewRef.current = scrubPreview;

  const subLine =
    (showTranslation && line.translatedLyric) ||
    (showRomaji && line.romanLyric) ||
    "";

  // Align single visual lines horizontally with the bottom-left song title
  // (bottom offset 26px above the artist/quality row); multi-line wrapped
  // sentences or lines with translation/romaji rest cleanly at the bottom.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const main = mainRef.current;
    if (!root || !main) return;
    const syncRowCount = () => {
      if (subLine) {
        entry.singleRow = false;
        root.dataset.singleRow = "false";
        return;
      }
      const lineHeight = Number.parseFloat(getComputedStyle(main).lineHeight);
      const rectHeight = main.getBoundingClientRect().height;
      const isSingle =
        Number.isFinite(lineHeight) && lineHeight > 0
          ? rectHeight <= lineHeight * 1.45
          : true;
      entry.singleRow = isSingle;
      root.dataset.singleRow = isSingle ? "true" : "false";
    };
    syncRowCount();
    const observer = new ResizeObserver(syncRowCount);
    observer.observe(main);
    return () => observer.disconnect();
  }, [entry, subLine]);

  useLayoutEffect(() => {
    if (!line.hasWordTiming) return;
    const root = rootRef.current;
    if (!root) return;

    const animations: Animation[] = [];

    const emphGroups = Array.from(
      root.querySelectorAll<HTMLElement>("[data-corner-emph-group]"),
    );
    for (const group of emphGroups) {
      const chars = Array.from(
        group.querySelectorAll<HTMLElement>("[data-corner-emph-char]"),
      );
      if (chars.length === 0) continue;
      const startTime = Number(group.dataset.start);
      const endTime = Number(group.dataset.end);
      const params = calculateEmphasizeParams(
        chars.length,
        endTime - startTime,
        Math.max(0, startTime - line.startTime),
        group.dataset.isLast === "1",
      );
      chars.forEach((el, charIndex) => {
        const wordDe =
          params.de + (params.du / 2.5 / params.anchorCharCount) * charIndex;
        const glow = el.animate(
          generateGlowKeyframes(
            charIndex,
            chars.length,
            params.amount,
            params.blur,
            glowRgb,
          ),
          {
            duration: params.animateDu,
            delay: wordDe,
            fill: "both",
            composite: "replace",
          },
        );
        glow.pause();
        animations.push(glow);
        const float = el.animate(EMPHASIS_FLOAT_KEYFRAMES, {
          duration: params.animateDu * 1.4,
          delay: wordDe,
          fill: "both",
          composite: "add",
        });
        float.pause();
        animations.push(float);
      });
    }

    const floatWords = Array.from(
      root.querySelectorAll<HTMLElement>("[data-corner-float]"),
    );
    for (const el of floatWords) {
      const start = Number(el.dataset.start);
      const end = Number(el.dataset.end);
      const float = el.animate(
        [
          { transform: "translateY(0px)" },
          { transform: "translateY(-0.05em)" },
        ],
        {
          duration: Math.max(1000, end - start),
          delay: start - line.startTime,
          fill: "both",
          easing: "ease-out",
          composite: "add",
        },
      );
      float.pause();
      animations.push(float);
    }

    const fillEls = Array.from(
      root.querySelectorAll<HTMLElement>("[data-corner-fill]"),
    ).map((el) => ({
      el,
      start: Number(el.dataset.start),
      end: Number(el.dataset.end),
      charIndex: el.dataset.charIndex,
      charCount: el.dataset.charCount,
    }));

    let rafId = 0;
    const readTimeMs = () => {
      const preview = scrubPreviewRef.current;
      const sec = preview !== null ? preview : getLiveAudioTime();
      return Math.max(0, Math.round(sec * 1000));
    };
    const applyAt = (nowMs: number) => {
      const relativeTime = Math.max(0, nowMs - line.startTime);
      for (const animation of animations) {
        animation.currentTime = relativeTime;
      }
      for (const item of fillEls) {
        const progress = clamp01(
          (nowMs - item.start) / Math.max(1, item.end - item.start),
        );
        let localProgress = progress;
        if (item.charIndex !== undefined && item.charCount !== undefined) {
          localProgress = clamp01(
            progress * Number(item.charCount) - Number(item.charIndex),
          );
        }
        item.el.style.setProperty(
          "--hero-word-p",
          `${(-16 + localProgress * 132).toFixed(1)}%`,
        );
      }
    };

    applyAt(readTimeMs());
    if (running) {
      const tick = () => {
        applyAt(readTimeMs());
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      for (const animation of animations) animation.cancel();
    };
  }, [line, running, glowRgb, seekNonce, scrubPreview]);

  return (
    <div
      ref={rootRef}
      data-single-row={subLine ? "false" : "true"}
      className={`am-corner-lyric-line am-corner-lyric-line--enter${
        delayedEnter ? " am-corner-lyric-line--enter-delayed" : ""
      }`}
    >
      <div
        ref={mainRef}
        className="am-corner-lyric-main"
        style={{ fontSize: CORNER_LYRIC_FONT_SIZE }}
      >
        {!line.hasWordTiming
          ? line.text
          : chunks.map((chunk, chunkIndex) => {
              if (chunk.type === "space") {
                return (
                  <span
                    key={`s-${chunkIndex}`}
                    className="am-hero-lyric-space"
                  >
                    {chunk.text}
                  </span>
                );
              }
              if (chunk.type === "word") {
                return (
                  <span
                    key={`w-${chunkIndex}`}
                    className="am-corner-lyric-word"
                    data-corner-float="true"
                    data-corner-fill="true"
                    data-start={chunk.word.startTime}
                    data-end={chunk.word.endTime}
                  >
                    {chunk.word.word}
                  </span>
                );
              }
              return (
                <span
                  key={`e-${chunkIndex}`}
                  className="am-hero-lyric-emph-group"
                  data-corner-emph-group="true"
                  data-start={chunk.startTime}
                  data-end={chunk.endTime}
                  data-is-last={chunk.isLast ? "1" : "0"}
                >
                  {chunk.chars.map((char, charIndex) => (
                    <span
                      key={`c-${charIndex}`}
                      className="am-corner-lyric-char"
                      data-corner-emph-char="true"
                      data-corner-fill="true"
                      data-start={chunk.startTime}
                      data-end={chunk.endTime}
                      data-char-index={String(charIndex)}
                      data-char-count={String(chunk.chars.length)}
                    >
                      {char}
                    </span>
                  ))}
                </span>
              );
            })}
      </div>
      {subLine && <div className="am-corner-lyric-sub">{subLine}</div>}
    </div>
  );
}

interface CornerSingleLyricProps {
  lyrics: readonly LyricLine[];
  zoneInk: ZoneInk;
  glowRgb: string;
  visible: boolean;
  windowVisible: boolean;
  isPlaying: boolean;
  trackNonce: number;
  seekNonce: number;
  scrubPreview: number | null;
  showTranslation: boolean;
  showRomaji: boolean;
}

/**
 * Full-bleed cover exclusive bottom-right single-line lyric:
 * Mirrors AMLL's word-by-word sweep, float, emphasis glow, and blur-dissolve
 * line transitions at a slightly smaller editorial scale, right-aligned in the
 * bottom-right corner without colliding with the bottom-center Dock.
 */
export function CornerSingleLyric({
  lyrics,
  zoneInk,
  glowRgb,
  visible,
  windowVisible,
  isPlaying,
  trackNonce,
  seekNonce,
  scrubPreview,
  showTranslation,
  showRomaji,
}: CornerSingleLyricProps) {
  const normalized = useMemo(() => extractCornerLyrics(lyrics), [lyrics]);
  const running = visible && windowVisible && isPlaying;

  const entrySeqRef = useRef(0);
  const currentRef = useRef<CornerLyricEntry | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const exitTimersRef = useRef<Map<number, number>>(new Map());

  const [current, setCurrent] = useState<CornerLyricEntry | null>(null);
  const [leaving, setLeaving] = useState<CornerLyricEntry[]>([]);

  useEffect(() => {
    const timers = exitTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  useEffect(() => {
    const commitLine = (
      nextKey: string | null,
      nextLine: NormalizedCornerLyric | null,
    ) => {
      if (activeKeyRef.current === nextKey) return;
      activeKeyRef.current = nextKey;

      const prev = currentRef.current;
      const reduced = prefersReducedMotion();

      if (prev && !reduced) {
        setLeaving((list) => [...list.slice(-2), prev]);
        const timer = window.setTimeout(() => {
          exitTimersRef.current.delete(prev.id);
          setLeaving((list) => list.filter((item) => item.id !== prev.id));
        }, LYRIC_EXIT_MS);
        exitTimersRef.current.set(prev.id, timer);
      }

      if (nextLine) {
        entrySeqRef.current += 1;
        const entry: CornerLyricEntry = {
          id: entrySeqRef.current,
          line: nextLine,
          delayedEnter: Boolean(prev) && !reduced,
        };
        currentRef.current = entry;
        setCurrent(entry);
      } else {
        currentRef.current = null;
        setCurrent(null);
      }
    };

    if (!visible || normalized.length === 0) {
      commitLine(null, null);
      return;
    }

    let timer = 0;
    const sync = () => {
      const sec = scrubPreview !== null ? scrubPreview : getLiveAudioTime();
      const nowMs = Math.max(0, Math.round(sec * 1000));
      const { index, nextBoundaryMs } = findActiveLyric(normalized, nowMs);
      if (index >= 0) {
        const line = normalized[index];
        commitLine(`${trackNonce}:${index}:${line.text}`, line);
      } else {
        commitLine(null, null);
      }

      if (!running || scrubPreview !== null) return;
      if (nextBoundaryMs !== null) {
        const waitMs = Math.min(
          LYRIC_POLL_CAP_MS,
          Math.max(24, nextBoundaryMs - nowMs + 8),
        );
        timer = window.setTimeout(sync, waitMs);
      } else {
        timer = window.setTimeout(sync, LYRIC_POLL_CAP_MS);
      }
    };

    sync();
    return () => {
      if (timer) window.clearTimeout(timer);
    };
  }, [visible, running, normalized, trackNonce, seekNonce, scrubPreview]);

  if (!current && leaving.length === 0) return null;

  return (
    <div
      aria-live="off"
      data-fc-zone-ink={zoneInk}
      className="pointer-events-none absolute z-10 am-corner-lyric-stage"
      style={{
        right: "clamp(20px, 2.5vw, 32px)",
        bottom: "16px",
        width: "min(460px, calc(50vw - 156px))",
      }}
    >
      {leaving.map((entry) => {
        const subLine =
          (showTranslation && entry.line.translatedLyric) ||
          (showRomaji && entry.line.romanLyric) ||
          "";
        return (
          <div
            key={entry.id}
            data-single-row={entry.singleRow ? "true" : "false"}
            className="am-corner-lyric-line am-corner-lyric-line--exit"
          >
            <div
              className="am-corner-lyric-main"
              style={{ fontSize: CORNER_LYRIC_FONT_SIZE }}
            >
              {entry.line.text}
            </div>
            {subLine && <div className="am-corner-lyric-sub">{subLine}</div>}
          </div>
        );
      })}
      {current && (
        <CornerActiveLyricLine
          key={current.id}
          entry={current}
          running={running}
          glowRgb={glowRgb}
          scrubPreview={scrubPreview}
          seekNonce={seekNonce}
          showTranslation={showTranslation}
          showRomaji={showRomaji}
        />
      )}
    </div>
  );
}
