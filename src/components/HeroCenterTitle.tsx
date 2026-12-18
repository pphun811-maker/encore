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
const WORD_SWEEP_FRAME_MS = 15;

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
}: {
  text: string;
  active: boolean;
  showLiveLyric?: boolean;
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
        <HeroPlaylistCenterContent runId={runId} text={text} />
      ) : (
        <HeroCenterTitleRun key={runId} text={text} />
      )}
    </div>
  );
}

function HeroPlaylistCenterContent({
  runId,
  text,
}: {
  runId: number;
  text: string;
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
  const showTitle = !liveLyricActive;
  const titlePresence = useAnimatedPresence(showTitle, 340);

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
          <HeroCenterTitleRun key={`${runId}-${titleRunId}`} text={text} />
        </div>
      )}

      <div
        className={`am-hero-center-mode-layer${
          liveLyricActive ? " is-visible" : " is-hidden"
        }`}
      >
        <HeroLiveLyric
          active={liveLyricActive}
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

/**
 * Renders the single active hero lyric line. For word-timed (YRC) lines, drives
 * each word's left-to-right sweep progress and subtle lift directly on DOM refs
 * at ~60fps (zero React re-renders, touching only the 1-2 actively singing words).
 */
function HeroActiveLyricLine({
  entry,
  paused,
}: {
  entry: LyricEntry;
  paused: boolean;
}) {
  const { line, delayedEnter } = entry;
  const wordRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const lastStateRef = useRef<Array<number>>([]);

  useLayoutEffect(() => {
    if (!line.hasWordTiming || paused) return;

    const words = line.words;
    const reduced = prefersReducedMotion();
    let rafId = 0;
    let lastFrameMs = 0;

    const applyAt = (nowMs: number): boolean => {
      let allDone = true;
      for (let i = 0; i < words.length; i += 1) {
        const el = wordRefs.current[i];
        if (!el) continue;
        const w = words[i];
        const dur = Math.max(1, w.endTime - w.startTime);
        let p: number;
        if (nowMs <= w.startTime) {
          p = 0;
          allDone = false;
        } else if (nowMs >= w.endTime) {
          p = 1;
        } else {
          p = (nowMs - w.startTime) / dur;
          allDone = false;
        }

        // Quantize to 0.5% steps so idle words before/after their window do
        // zero DOM writes.
        const quantized = Math.round(p * 200);
        if (lastStateRef.current[i] === quantized) continue;
        lastStateRef.current[i] = quantized;

        const sweepPct = -16 + p * 132;
        el.style.setProperty("--hero-word-p", `${sweepPct.toFixed(1)}%`);
        const singing = p > 0 && p < 1;
        if (!reduced) {
          const lift = singing ? -Math.sin(p * Math.PI) * 2.2 : 0;
          el.style.setProperty("--hero-word-y", `${lift.toFixed(2)}px`);
        }
        el.dataset.active = singing ? "true" : "false";
      }
      return allDone;
    };

    if (applyAt(Math.max(0, Math.round(getLiveAudioTime() * 1000)))) {
      return;
    }

    const tick = (now: number) => {
      if (lastFrameMs === 0 || now - lastFrameMs >= WORD_SWEEP_FRAME_MS) {
        lastFrameMs = now;
        if (applyAt(Math.max(0, Math.round(getLiveAudioTime() * 1000)))) {
          rafId = 0;
          return;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [line, paused]);

  return (
    <div
      className={`am-hero-lyric-line am-hero-lyric-line--enter${
        delayedEnter ? " am-hero-lyric-line--enter-delayed" : ""
      }`}
      style={{ fontSize: getHeroLyricFontSize(line.text) }}
    >
      {line.hasWordTiming
        ? line.words.map((w, idx) =>
            /^\s+$/.test(w.word) ? (
              w.word
            ) : (
              <span
                key={idx}
                ref={(node) => {
                  wordRefs.current[idx] = node;
                }}
                className="am-hero-lyric-word"
              >
                {w.word}
              </span>
            ),
          )
        : line.text}
    </div>
  );
}

function HeroCenterTitleRun({ text }: { text: string }) {
  const windowVisible = useWindowVisible();
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const paused = !windowVisible || lyricsOpen;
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
