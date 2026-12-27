import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { getLiveAudioTime } from "../hooks/useAudioEngine";
import { useWindowVisible } from "../hooks/useWindowActivity";
import { prefersReducedMotion } from "../lib/motion";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { LyricLine } from "../types/music";

const INTRO_DELAY_MS = 2000;
const CHAR_IN_MS = 5000;
// Overlap: the next character starts when the current one is 35% through.
const CHAR_IN_STAGGER_MS = Math.round(CHAR_IN_MS * 0.35);
// Exit is slower and tighter: next character starts at 10% of the previous one.
const EXIT_MS = 7000;
const EXIT_STAGGER_MS = Math.round(EXIT_MS * 0.1);
const HOLD_MS = 30000;
const LOOP_GAP_MS = 900;
const LYRIC_EXIT_MS = 480;
const LYRIC_POLL_CAP_MS = 220;

interface HeroLyricWord {
  word: string;
  startTime: number;
  endTime: number;
}

interface NormalizedHeroLyric {
  startTime: number;
  endTime: number;
  text: string;
  words: HeroLyricWord[];
  hasWordTiming: boolean;
}

function extractHeroLyrics(lines: readonly LyricLine[]): NormalizedHeroLyric[] {
  const primary = lines.filter((line) => !line.isBG);
  const source = primary.length > 0 ? primary : lines;
  const result: NormalizedHeroLyric[] = [];
  for (let i = 0; i < source.length; i += 1) {
    const line = source[i];
    const text = line.words
      .map((w) => w.word)
      .join("")
      .trim();
    if (!text) continue;

    const words: HeroLyricWord[] = [];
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
    result.push({ startTime, endTime, text, words, hasWordTiming });
  }
  result.sort((a, b) => a.startTime - b.startTime);
  return result;
}

/**
 * Resolve the single currently singing lyric line at `nowMs`.
 * Returns `index = -1` during intros, interludes, or outros so upcoming
 * (not-yet-playing) lines are never shown prematurely.
 */
function findActiveLyric(
  lines: readonly NormalizedHeroLyric[],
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

function getHeroLyricFontSize(text: string): string {
  // Count CJK characters as ~1.8 Latin units so both Chinese and English lines
  // scale comfortably to a single centered visual focal line.
  let visualUnits = 0;
  for (const ch of text) {
    visualUnits += /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch)
      ? 1.8
      : 1;
  }
  if (visualUnits <= 22) return "clamp(30px, 4.3vw, 54px)";
  if (visualUnits <= 40) return "clamp(25px, 3.4vw, 44px)";
  return "clamp(21px, 2.7vw, 36px)";
}

/**
 * Centered playlist / artist name shown while a full-bleed hero is fully open.
 * When `showLiveLyric` is enabled (playlist hero) and audio is actively playing,
 * swaps to a single-line live lyric display showing only the currently singing
 * line with smooth enter/exit transitions, falling back to the playlist title
 * when paused or when the playing track has no synced lyrics.
 */
type TitleStage = "hidden" | "visible" | "leaving";

/**
 * Keeps the overlay mounted briefly when leaving fullscreen so a mid-animation
 * exit fades out smoothly, then restarts cleanly on the next fullscreen entry.
 */
export function HeroCenterTitle({
  text,
  active,
  showLiveLyric = false,
  showName = false,
}: {
  text: string;
  active: boolean;
  showLiveLyric?: boolean;
  /** Force the playlist / artist name layer while the live-lyric mode is available. */
  showName?: boolean;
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
      {showLiveLyric ? (
        <HeroPlaylistCenterContent runId={runId} text={text} showName={showName} />
      ) : (
        <HeroCenterTitleRun key={runId} text={text} />
      )}
    </div>
  );
}

function HeroPlaylistCenterContent({
  runId,
  text,
  showName,
}: {
  runId: number;
  text: string;
  showName: boolean;
}) {
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTrack = usePlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsTrackId = usePlayerStore((s) => s.lyricsTrackId);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const loadLyricsForTrack = usePlayerStore((s) => s.loadLyricsForTrack);
  const trackNonce = usePlayerStore((s) => s.trackNonce);
  const seekNonce = usePlayerStore((s) => s.seekNonce);

  // Safeguard: ensure lyrics are loaded for the active track if somehow missed.
  useEffect(() => {
    if (!isPlaying || !currentTrack || lyricsLoading) return;
    if (lyricsTrackId === currentTrack.id) return;
    void loadLyricsForTrack(currentTrack);
  }, [isPlaying, currentTrack, lyricsTrackId, lyricsLoading, loadLyricsForTrack]);

  const normalizedLines = useMemo(() => extractHeroLyrics(lyrics), [lyrics]);
  const liveLyricActive =
    isPlaying &&
    Boolean(currentTrack) &&
    (normalizedLines.length > 0 || lyricsLoading);
  const lyricActive = liveLyricActive && !showName;
  const showTitle = !lyricActive;
  const titlePresence = useAnimatedPresence(showTitle, 340);

  // `instant` controls the per-character intro animation of the title. Letting
  // it flip to false at the moment we switch back to lyrics restarts that
  // animation (the glyphs start at opacity 0), so the name disappears in one
  // frame instead of fading out with the layer. Freeze it until the exit
  // presence has fully unmounted.
  const [titleInstant, setTitleInstant] = useState(showName);
  useEffect(() => {
    if (showName) setTitleInstant(true);
    else if (!titlePresence.mounted) setTitleInstant(false);
  }, [showName, titlePresence.mounted]);

  // Keep a clean title cycle whenever returning from lyric mode to paused state.
  const [titleRunId, setTitleRunId] = useState(runId);
  const prevShowTitleRef = useRef(showTitle);
  useEffect(() => {
    if (showTitle && !prevShowTitleRef.current) {
      setTitleRunId((v) => v + 1);
    }
    prevShowTitleRef.current = showTitle;
  }, [showTitle]);

  return (
    <div className="relative w-full h-full flex items-center justify-center">
      {titlePresence.mounted && (
        <div
          className={`am-hero-center-mode-layer${
            titlePresence.visible ? " is-visible" : " is-hidden"
          }`}
        >
          <HeroCenterTitleRun
            key={`${runId}-${titleRunId}`}
            text={text}
            instant={titleInstant}
          />
        </div>
      )}

      <div
        className={`am-hero-center-mode-layer${
          lyricActive ? " is-visible" : " is-hidden"
        }`}
      >
        <HeroLiveLyric
          active={lyricActive}
          lines={normalizedLines}
          trackNonce={trackNonce}
          seekNonce={seekNonce}
        />
      </div>
    </div>
  );
}

interface LyricEntry {
  id: number;
  line: NormalizedHeroLyric;
  delayedEnter: boolean;
}

function HeroLiveLyric({
  active,
  lines,
  trackNonce,
  seekNonce,
}: {
  active: boolean;
  lines: readonly NormalizedHeroLyric[];
  trackNonce: number;
  seekNonce: number;
}) {
  const windowVisible = useWindowVisible();
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const paused = !windowVisible || lyricsOpen;

  const entrySeqRef = useRef(0);
  const currentRef = useRef<LyricEntry | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const exitTimersRef = useRef<Map<number, number>>(new Map());

  const [current, setCurrent] = useState<LyricEntry | null>(null);
  const [leaving, setLeaving] = useState<LyricEntry[]>([]);

  useEffect(() => {
    const timers = exitTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const commitLine = (
    nextKey: string | null,
    nextLine: NormalizedHeroLyric | null,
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
      const entry: LyricEntry = {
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

  useEffect(() => {
    if (!active || lines.length === 0) {
      commitLine(null, null);
      return;
    }
    if (paused) return;

    let timer = 0;
    const sync = () => {
      const nowMs = Math.max(0, Math.round(getLiveAudioTime() * 1000));
      const { index, nextBoundaryMs } = findActiveLyric(lines, nowMs);
      if (index >= 0) {
        const line = lines[index];
        commitLine(`${trackNonce}:${index}:${line.text}`, line);
      } else {
        commitLine(null, null);
      }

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
  }, [active, lines, paused, trackNonce, seekNonce]);

  return (
    <div className="am-hero-lyric-stage">
      {leaving.map((entry) => (
        <div
          key={entry.id}
          className="am-hero-lyric-line am-hero-lyric-line--exit"
          style={{ fontSize: getHeroLyricFontSize(entry.line.text) }}
        >
          {entry.line.text}
        </div>
      ))}
      {current && (
        <HeroActiveLyricLine
          key={current.id}
          entry={current}
          paused={paused || !active}
        />
      )}
    </div>
  );
}

const EMPHASIS_FRAMES = 32;
const EMPHASIS_MID = 0.5;
const CJK_WORD_RE = /^[\p{Unified_Ideograph}\u0800-\u9FFC]+$/u;
const SPLIT_WHITESPACE_RE = /(\s+)/;

function isCjkWord(text: string): boolean {
  return CJK_WORD_RE.test(text);
}

function shouldEmphasizeWord(word: HeroLyricWord): boolean {
  const duration = word.endTime - word.startTime;
  const trimmed = word.word.trim();
  if (isCjkWord(word.word)) return duration >= 1000;
  return duration >= 1000 && trimmed.length <= 7 && trimmed.length > 1;
}

/**
 * Mirrors AMLL's `chunkAndSplitLyricWords` grouping for plain timed words so
 * hero lyrics pick the exact same emphasized chunks as the immersive lyrics.
 */
function chunkHeroLyricWords(
  words: readonly HeroLyricWord[],
): Array<HeroLyricWord | HeroLyricWord[]> {
  const result: Array<HeroLyricWord | HeroLyricWord[]> = [];
  let currentGroup: HeroLyricWord[] = [];
  const flushGroup = () => {
    if (currentGroup.length > 0) {
      result.push(
        currentGroup.length === 1 ? currentGroup[0] : [...currentGroup],
      );
      currentGroup = [];
    }
  };
  const processAtom = (atom: HeroLyricWord) => {
    const isSpace = atom.word.trim().length === 0;
    if (!isSpace && !isCjkWord(atom.word)) {
      currentGroup.push(atom);
    } else {
      flushGroup();
      result.push(atom);
    }
  };
  for (const w of words) {
    const content = w.word.trim();
    if (!content.length) {
      processAtom({ ...w });
      continue;
    }
    const parts = w.word
      .split(SPLIT_WHITESPACE_RE)
      .filter((part) => part.length > 0);
    const totalLength = w.word.replace(/\s/g, "").length || 1;
    const timePerUnit = (w.endTime - w.startTime) / totalLength;
    let currentOffset = 0;
    for (const part of parts) {
      if (!part.trim()) {
        const startTime = w.startTime + currentOffset * timePerUnit;
        processAtom({ word: part, startTime, endTime: startTime });
        continue;
      }
      if (isCjkWord(part) && part.length > 1) {
        for (const char of part.split("")) {
          const startTime = w.startTime + currentOffset * timePerUnit;
          processAtom({
            word: char,
            startTime,
            endTime: startTime + timePerUnit,
          });
          currentOffset += 1;
        }
      } else {
        const startTime = w.startTime + currentOffset * timePerUnit;
        const duration = part.length * timePerUnit;
        processAtom({
          word: part,
          startTime,
          endTime: startTime + duration,
        });
        currentOffset += part.length;
      }
    }
  }
  flushGroup();
  return result;
}

function splitGraphemes(text: string): string[] {
  const SegmenterCtor = (
    Intl as unknown as {
      Segmenter?: new (
        locale?: undefined,
        options?: { granularity: "grapheme" },
      ) => { segment(input: string): Iterable<{ segment: string }> };
    }
  ).Segmenter;
  if (SegmenterCtor) {
    try {
      return Array.from(
        new SegmenterCtor(undefined, { granularity: "grapheme" }).segment(
          text,
        ),
        (part) => part.segment,
      );
    } catch {
      // Fall through to code-point splitting.
    }
  }
  return Array.from(text);
}

interface HeroEmphChunk {
  type: "emph";
  chars: string[];
  startTime: number;
  endTime: number;
  isLast: boolean;
}

interface HeroPlainWordChunk {
  type: "word";
  word: HeroLyricWord;
}

interface HeroSpaceChunk {
  type: "space";
  text: string;
}

type HeroDisplayChunk = HeroEmphChunk | HeroPlainWordChunk | HeroSpaceChunk;

function buildHeroDisplayChunks(line: NormalizedHeroLyric): HeroDisplayChunk[] {
  const lastLineWord = line.words[line.words.length - 1]?.word ?? "";
  const chunks: HeroDisplayChunk[] = [];
  for (const rawChunk of chunkHeroLyricWords(line.words)) {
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
      textShadow: `0 0 ${Math.min(0.3, blur * 0.3)}em rgba(255, 255, 255, ${glowLevel})`,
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

/**
 * Renders the single active hero lyric line. For word-timed (YRC) lines it
 * mirrors the immersive AMLL LyricPlayer animations exactly: words fill left
 * to right, every word floats up gently, and emphasized words (held ≥1s) get
 * AMLL's per-character glow + lift WAAPI keyframes driven from the audio clock.
 */
function HeroActiveLyricLine({
  entry,
  paused,
}: {
  entry: LyricEntry;
  paused: boolean;
}) {
  const { line, delayedEnter } = entry;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const chunks = useMemo(() => buildHeroDisplayChunks(line), [line]);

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
      root.querySelectorAll<HTMLElement>("[data-hero-emph-group]"),
    );
    for (const group of emphGroups) {
      const chars = Array.from(
        group.querySelectorAll<HTMLElement>("[data-hero-emph-char]"),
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
          params.de +
          (params.du / 2.5 / params.anchorCharCount) * charIndex;
        const glow = el.animate(
          generateGlowKeyframes(
            charIndex,
            chars.length,
            params.amount,
            params.blur,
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
      root.querySelectorAll<HTMLElement>("[data-hero-float]"),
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
      root.querySelectorAll<HTMLElement>("[data-hero-fill]"),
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

    applyAt(Math.max(0, Math.round(getLiveAudioTime() * 1000)), true);
    if (!paused) {
      const tick = (now: number) => {
        rafId = window.requestAnimationFrame(tick);
        if (lastFrameMs > 0 && now - lastFrameMs < MIN_FRAME_INTERVAL_MS) {
          return;
        }
        lastFrameMs = now;
        applyAt(Math.max(0, Math.round(getLiveAudioTime() * 1000)));
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      for (const item of animations) item.anim.cancel();
    };
  }, [line, paused]);

  return (
    <div
      ref={rootRef}
      className={`am-hero-lyric-line am-hero-lyric-line--enter${
        delayedEnter ? " am-hero-lyric-line--enter-delayed" : ""
      }`}
      style={{ fontSize: getHeroLyricFontSize(line.text) }}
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
                  className="am-hero-lyric-word"
                  data-hero-float="true"
                  data-hero-fill="true"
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
                data-hero-emph-group="true"
                data-start={chunk.startTime}
                data-end={chunk.endTime}
                data-is-last={chunk.isLast ? "1" : "0"}
              >
                {chunk.chars.map((char, charIndex) => (
                  <span
                    key={`c-${charIndex}`}
                    className="am-hero-lyric-char"
                    data-hero-emph-char="true"
                    data-hero-fill="true"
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
  );
}

function HeroCenterTitleRun({
  text,
  instant = false,
}: {
  text: string;
  instant?: boolean;
}) {
  const windowVisible = useWindowVisible();
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const paused = !windowVisible || lyricsOpen;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const [fontSize, setFontSize] = useState(64);
  const [cycle, setCycle] = useState(0);
  const chars = Array.from(text);
  const introDelayMs = cycle === 0 && !instant ? INTRO_DELAY_MS : 0;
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
    if (paused) return;
    const timer = window.setTimeout(() => {
      setCycle((value) => value + 1);
    }, cycleMs);
    return () => window.clearTimeout(timer);
  }, [cycle, cycleMs, paused]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const measure = measureRef.current;
    if (!wrap || !measure) return;

    let rafId = 0;
    const update = () => {
      rafId = 0;
      const wrapWidth = wrap.clientWidth || 600;
      const coverWidth = wrapWidth / 0.85;
      const cap = Math.min(128, coverWidth * 0.12);
      measure.style.fontSize = "100px";
      const measured = measure.getBoundingClientRect().width;
      const next =
        measured <= 0
          ? cap
          : Math.max(12, Math.min(cap, (wrapWidth / measured) * 100));
      setFontSize((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
    };
    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(update);
    };

    update();
    const observer = new ResizeObserver(schedule);
    observer.observe(wrap);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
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
