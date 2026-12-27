import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getLiveAudioTime } from "../hooks/useAudioEngine";
import type { ZoneInk } from "../lib/fullscreenCoverPalette";
import {
  MOTION_EASE,
  MOTION_EXIT_BUFFER_MS,
  MOTION_MS,
  prefersReducedMotion,
} from "../lib/motion";
import type { LyricLine } from "../types/music";

const LYRIC_EXIT_MS = 480;
const CORNER_SUB_EXIT_MS = MOTION_MS.base + MOTION_EXIT_BUFFER_MS;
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
}

type CornerSubRole = "translation" | "romanization";

interface CornerSubline {
  role: CornerSubRole;
  text: string;
}

interface CornerExitSubline extends CornerSubline {
  id: number;
}

function getCornerSublines(
  line: NormalizedCornerLyric,
  showTranslation: boolean,
  showRomaji: boolean,
): CornerSubline[] {
  const sublines: CornerSubline[] = [];
  if (showTranslation && line.translatedLyric) {
    sublines.push({ role: "translation", text: line.translatedLyric });
  }
  if (showRomaji && line.romanLyric) {
    sublines.push({ role: "romanization", text: line.romanLyric });
  }
  return sublines;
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
  sublines,
  exitingSublines,
  sublineKey,
  exiting,
}: {
  entry: CornerLyricEntry;
  running: boolean;
  glowRgb: string;
  scrubPreview: number | null;
  seekNonce: number;
  sublines: CornerSubline[];
  exitingSublines: CornerExitSubline[];
  sublineKey: string;
  exiting: boolean;
}) {
  const { line, delayedEnter } = entry;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const activeTopsRef = useRef<Map<CornerSubRole, number>>(new Map());
  const exitingTopsRef = useRef<Map<CornerSubRole, number>>(new Map());
  const mainTopRef = useRef<number | null>(null);
  const shiftAnimsRef = useRef<Animation[]>([]);
  const chunks = useMemo(() => buildCornerDisplayChunks(line), [line]);
  const renderedSublines = [
    ...sublines
      .filter((subline) => !exitingSublines.some((e) => e.role === subline.role && e.text === subline.text))
      .map((subline) => ({ ...subline, id: null as number | null, exiting: false })),
    ...exitingSublines
      .filter((e) => !sublines.some((subline) => subline.role === e.role && subline.text === e.text))
      .map((e) => ({ ...e, exiting: true })),
  ].sort(
    (a, b) =>
      (a.role === "translation" ? 0 : 1) - (b.role === "translation" ? 0 : 1),
  );
  const scrubPreviewRef = useRef(scrubPreview);
  scrubPreviewRef.current = scrubPreview;

  // The line stays anchored to the bottom-right corner; multi-line wrapping
  // and translation/romaji sublines grow the block upward. Glide the main
  // lyric (and any remaining sublines) from their previous layout spots so
  // neither the upward shift nor the downward return snaps. When a subline is
  // removed its layout height is gone at once, so remaining rows are held at
  // their old spots while the exiting row fades in place below its lyric, then
  // glide down to the new resting layout.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const main = mainRef.current;
    if (!root || !main) return;
    const prevActiveTops = activeTopsRef.current;
    const prevMainTop = mainTopRef.current;
    const exitingTops = exitingTopsRef.current;
    const rootTop = root.offsetTop;

    const currentTops = new Map<CornerSubRole, number>();
    const activeElements: Array<{
      el: HTMLElement;
      role: CornerSubRole;
      top: number;
    }> = [];
    root
      .querySelectorAll<HTMLElement>(
        ".am-corner-lyric-sub:not(.am-corner-lyric-sub--exit)",
      )
      .forEach((element) => {
        const role = element.dataset.cornerSubRole as
          | CornerSubRole
          | undefined;
        if (!role) return;
        const top = rootTop + element.offsetTop;
        currentTops.set(role, top);
        activeElements.push({ el: element, role, top });
      });
    const currentMainTop = rootTop + main.offsetTop;

    // Exiting rows lost layout height (height 0, margin 0); pin the real text
    // to its previous stage spot so only its opacity fades out.
    root
      .querySelectorAll<HTMLElement>(".am-corner-lyric-sub--exit")
      .forEach((element) => {
        const role = element.dataset.cornerSubRole as
          | CornerSubRole
          | undefined;
        if (!role) return;
        const originalTop = prevActiveTops.get(role) ?? exitingTops.get(role);
        if (originalTop === undefined) return;
        const collapsedTop = rootTop + element.offsetTop;
        element.style.setProperty(
          "--am-corner-sub-exit-offset",
          `${(originalTop - collapsedTop).toFixed(2)}px`,
        );
      });

    let removed = false;
    for (const [role, top] of prevActiveTops) {
      if (!currentTops.has(role)) {
        exitingTops.set(role, top);
        removed = true;
      }
    }
    for (const role of currentTops.keys()) exitingTops.delete(role);
    activeTopsRef.current = currentTops;
    mainTopRef.current = currentMainTop;

    if (prevMainTop === null) return;
    if (prefersReducedMotion()) {
      for (const animation of shiftAnimsRef.current) animation.cancel();
      shiftAnimsRef.current = [];
      return;
    }

    const mainDelta = prevMainTop - currentMainTop;
    const subDeltas = activeElements
      .map(({ el, role, top }) => ({
        el,
        delta: (prevActiveTops.get(role) ?? top) - top,
      }))
      .filter(({ delta }) => Math.abs(delta) >= 0.5);
    if (Math.abs(mainDelta) < 0.5 && subDeltas.length === 0) return;

    for (const animation of shiftAnimsRef.current) animation.cancel();
    shiftAnimsRef.current = [];
    const delay = removed ? MOTION_MS.quick : 0;
    const duration = removed ? MOTION_MS.base : MOTION_MS.slower;
    const animateShift = (element: HTMLElement, delta: number) => {
      if (Math.abs(delta) < 0.5) return;
      const animation = element.animate(
        [
          { transform: `translateY(${delta}px)` },
          { transform: "translateY(0px)" },
        ],
        {
          duration,
          delay,
          easing: MOTION_EASE.standard,
          fill: "both",
        },
      );
      shiftAnimsRef.current.push(animation);
      void animation.finished
        .catch(() => {})
        .then(() => {
          const index = shiftAnimsRef.current.indexOf(animation);
          if (index >= 0) {
            shiftAnimsRef.current.splice(index, 1);
            animation.cancel();
          }
        });
    };
    animateShift(main, mainDelta);
    for (const { el, delta } of subDeltas) animateShift(el, delta);
  }, [entry.line, sublineKey, exitingSublines]);

  useEffect(
    () => () => {
      for (const animation of shiftAnimsRef.current) animation.cancel();
      shiftAnimsRef.current = [];
    },
    [],
  );

  useLayoutEffect(() => {
    if (!line.hasWordTiming) return;
    const root = rootRef.current;
    if (!root) return;

    interface TrackedAnim {
      anim: Animation;
      activeStartMs: number;
      activeEndMs: number;
      lastAppliedMs: number;
    }
    const ANIM_WINDOW_PAD_MS = 24;
    const MIN_FRAME_INTERVAL_MS = 15;
    const animations: TrackedAnim[] = [];
    const trackAnim = (anim: Animation, delayMs: number, durationMs: number) => {
      const safeDelay = Number.isFinite(delayMs) ? delayMs : 0;
      const safeDur = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
      const activeStartMs = Math.max(0, safeDelay - ANIM_WINDOW_PAD_MS);
      const activeEndMs = Math.max(
        activeStartMs,
        safeDelay + safeDur + ANIM_WINDOW_PAD_MS,
      );
      animations.push({
        anim,
        activeStartMs,
        activeEndMs,
        lastAppliedMs: Number.NaN,
      });
    };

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
        trackAnim(glow, wordDe, params.animateDu);
        const floatDur = params.animateDu * 1.4;
        const float = el.animate(EMPHASIS_FLOAT_KEYFRAMES, {
          duration: floatDur,
          delay: wordDe,
          fill: "both",
          composite: "add",
        });
        float.pause();
        trackAnim(float, wordDe, floatDur);
      });
    }

    const floatWords = Array.from(
      root.querySelectorAll<HTMLElement>("[data-corner-float]"),
    );
    for (const el of floatWords) {
      const start = Number(el.dataset.start);
      const end = Number(el.dataset.end);
      const floatDur = Math.max(1000, end - start);
      const floatDelay = start - line.startTime;
      const float = el.animate(
        [
          { transform: "translateY(0px)" },
          { transform: "translateY(-0.05em)" },
        ],
        {
          duration: floatDur,
          delay: floatDelay,
          fill: "both",
          easing: "ease-out",
          composite: "add",
        },
      );
      float.pause();
      trackAnim(float, floatDelay, floatDur);
    }

    const fillEls = Array.from(
      root.querySelectorAll<HTMLElement>("[data-corner-fill]"),
    ).map((el) => ({
      el,
      start: Number(el.dataset.start),
      end: Number(el.dataset.end),
      charIndex: el.dataset.charIndex,
      charCount: el.dataset.charCount,
      lastValue: "",
    }));

    let rafId = 0;
    let lastFrameMs = 0;
    const readTimeMs = () => {
      const preview = scrubPreviewRef.current;
      const sec = preview !== null ? preview : getLiveAudioTime();
      return Math.max(0, Math.round(sec * 1000));
    };
    const applyAt = (nowMs: number, force = false) => {
      const relativeTime = Math.max(0, nowMs - line.startTime);
      for (const item of animations) {
        if (
          !force &&
          !Number.isNaN(item.lastAppliedMs) &&
          ((relativeTime < item.activeStartMs &&
            item.lastAppliedMs < item.activeStartMs) ||
            (relativeTime > item.activeEndMs &&
              item.lastAppliedMs > item.activeEndMs) ||
            relativeTime === item.lastAppliedMs)
        ) {
          continue;
        }
        item.anim.currentTime = relativeTime;
        item.lastAppliedMs = relativeTime;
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
        const nextValue = `${(-16 + localProgress * 132).toFixed(1)}%`;
        if (force || nextValue !== item.lastValue) {
          item.lastValue = nextValue;
          item.el.style.setProperty("--hero-word-p", nextValue);
        }
      }
    };

    applyAt(readTimeMs(), true);
    if (running) {
      const tick = (now: number) => {
        rafId = window.requestAnimationFrame(tick);
        if (lastFrameMs > 0 && now - lastFrameMs < MIN_FRAME_INTERVAL_MS) {
          return;
        }
        lastFrameMs = now;
        applyAt(readTimeMs());
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      for (const item of animations) item.anim.cancel();
    };
  }, [line, running, glowRgb, seekNonce, scrubPreview]);

  return (
    <div
      ref={rootRef}
      className={`am-corner-lyric-line ${
        exiting
          ? "am-corner-lyric-line--exit"
          : `am-corner-lyric-line--enter${
              delayedEnter ? " am-corner-lyric-line--enter-delayed" : ""
            }`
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
      {renderedSublines.map((subline) => (
        <div
          key={subline.exiting ? `exit-${subline.id}` : subline.role}
          className={`am-corner-lyric-sub ${
            subline.exiting
              ? "am-corner-lyric-sub--exit"
              : "am-corner-lyric-sub--enter"
          }`}
          data-amll-role={subline.role}
          data-corner-sub-role={subline.role}
        >
          {subline.text}
        </div>
      ))}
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
  closing?: boolean;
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
  closing = false,
}: CornerSingleLyricProps) {
  const normalized = useMemo(() => extractCornerLyrics(lyrics), [lyrics]);
  const running = visible && windowVisible && isPlaying && !closing;

  const entrySeqRef = useRef(0);
  const currentRef = useRef<CornerLyricEntry | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const exitTimersRef = useRef<Map<number, number>>(new Map());
  const subExitSeqRef = useRef(0);
  const subExitTimersRef = useRef<Map<number, number>>(new Map());
  const prevSubRef = useRef<{ lineId: number | null; subs: CornerSubline[] }>({
    lineId: null,
    subs: [],
  });

  const [current, setCurrent] = useState<CornerLyricEntry | null>(null);
  const [leaving, setLeaving] = useState<CornerLyricEntry[]>([]);
  const [exitingSubs, setExitingSubs] = useState<CornerExitSubline[]>([]);

  const activeSubLines = current
    ? getCornerSublines(current.line, showTranslation, showRomaji)
    : [];
  const activeSublineKey = activeSubLines
    .map((subline) => `${subline.role}:${subline.text}`)
    .join("\n");

  useEffect(() => {
    const timers = exitTimersRef.current;
    const subTimers = subExitTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      for (const timer of subTimers.values()) {
        window.clearTimeout(timer);
      }
      subTimers.clear();
    };
  }, []);

  // Toggling translation/romanization off keeps the removed rows in the active
  // line's flow for one exit animation: the real element fades out while its
  // height and margin collapse to zero, then it unmounts. The block stays
  // anchored at the bottom-right corner and the main lyric glides down with the
  // shrinking flow.
  useLayoutEffect(() => {
    const lineId = current?.id ?? null;
    const nextSubs = current
      ? getCornerSublines(current.line, showTranslation, showRomaji)
      : [];
    const prev = prevSubRef.current;
    prevSubRef.current = { lineId, subs: nextSubs };

    if (lineId === null || prev.lineId !== lineId) {
      for (const timer of subExitTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      subExitTimersRef.current.clear();
      setExitingSubs((list) => (list.length > 0 ? [] : list));
      return;
    }

    const removed = prefersReducedMotion()
      ? []
      : prev.subs.filter(
          (sub) =>
            !nextSubs.some(
              (next) => next.role === sub.role && next.text === sub.text,
            ),
        );
    const created = removed.map((sub) => {
      subExitSeqRef.current += 1;
      return { ...sub, id: subExitSeqRef.current };
    });
    setExitingSubs((list) => {
      const kept = list.filter(
        (item) => !nextSubs.some((next) => next.role === item.role),
      );
      if (kept.length === list.length && created.length === 0) return list;
      return [...kept, ...created];
    });
    for (const item of created) {
      const timer = window.setTimeout(() => {
        subExitTimersRef.current.delete(item.id);
        setExitingSubs((list) =>
          list.filter((entry) => entry.id !== item.id),
        );
      }, CORNER_SUB_EXIT_MS);
      subExitTimersRef.current.set(item.id, timer);
    }
  }, [current, activeSublineKey, showTranslation, showRomaji]);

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
      <div className="am-amll-lyrics" style={{ display: "contents" }}>
        {leaving.map((entry) => {
        const sublines = getCornerSublines(
          entry.line,
          showTranslation,
          showRomaji,
        );
        return (
          <div
            key={entry.id}
            className="am-corner-lyric-line am-corner-lyric-line--exit"
          >
            <div
              className="am-corner-lyric-main"
              style={{ fontSize: CORNER_LYRIC_FONT_SIZE }}
            >
              {entry.line.text}
            </div>
            {sublines.map((subline) => (
              <div
                key={subline.role}
                data-amll-role={subline.role}
                className="am-corner-lyric-sub"
              >
                {subline.text}
              </div>
            ))}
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
            sublines={activeSubLines}
            exitingSublines={exitingSubs}
            sublineKey={activeSublineKey}
            exiting={closing}
          />
        )}
      </div>
    </div>
  );
}
