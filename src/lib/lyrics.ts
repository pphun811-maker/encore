import type { LyricLine } from "@applemusic-like-lyrics/core";
import { parseLrc, parseYrc } from "@applemusic-like-lyrics/lyric";
import type { LyricData } from "../types/music";

const ALIGN_TOLERANCE_MS = 300;
const TRAILING_PUNCTUATION_HIGHLIGHT_MS = 250;
const MAX_TRAILING_WORD_HIGHLIGHT_MS = 3000;
const INVALID_TRANSLATION_PATTERNS = ["//", "作品的著作权"];
const PUNCTUATION_ONLY = /^[\s\p{P}]+$/u;

function stripJsonMetadataLines(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return !(trimmed.startsWith("{") && trimmed.endsWith("}"));
    })
    .join("\n");
}

function getLineText(line: LyricLine): string {
  return line.words
    .map((w) => w.word)
    .join("")
    .trim();
}

function isInvalidTranslation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return INVALID_TRANSLATION_PATTERNS.some((p) => trimmed.includes(p));
}

function clampTrailingWordTimings(line: LyricLine): LyricLine["words"] {
  const words = line.words.map((word) => ({ ...word }));
  if (words.length === 0) return words;

  let lastContentIndex = words.length - 1;
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const text = words[i].word.trim();
    if (text && !PUNCTUATION_ONLY.test(text)) {
      lastContentIndex = i;
      break;
    }
  }

  const lastContent = words[lastContentIndex];
  lastContent.endTime = Math.min(
    lastContent.endTime,
    lastContent.startTime + MAX_TRAILING_WORD_HIGHLIGHT_MS,
  );

  for (let i = lastContentIndex + 1; i < words.length; i += 1) {
    const word = words[i];
    word.endTime = Math.min(
      word.endTime,
      word.startTime + TRAILING_PUNCTUATION_HIGHLIGHT_MS,
    );
  }

  return words;
}

function normalizeParsedLines(lines: LyricLine[], isWordLevel: boolean): LyricLine[] {
  const valid = lines
    .filter((line) => getLineText(line).length > 0)
    .sort((a, b) => a.startTime - b.startTime);

  return valid.map((line, idx) => {
    const next = valid[idx + 1];
    let endTime = line.endTime;
    if (!Number.isFinite(endTime) || endTime <= line.startTime) {
      endTime = next
        ? Math.max(line.startTime + 500, next.startTime)
        : line.startTime + 6000;
    }

    const words = isWordLevel
      ? clampTrailingWordTimings(line).map((w) => ({
          ...w,
          endTime: Math.max(w.startTime + 30, w.endTime),
        }))
      : [
          {
            word: getLineText(line),
            startTime: 0,
            endTime: 0,
          },
        ];
    const normalizedEndTime =
      isWordLevel && words.length > 0
        ? Math.max(...words.map((word) => word.endTime))
        : endTime;

    return {
      ...line,
      startTime: Math.max(0, Math.round(line.startTime)),
      endTime: Math.max(
        Math.round(line.startTime) + 100,
        Math.round(normalizedEndTime),
      ),
      words,
      translatedLyric: line.translatedLyric ?? "",
      romanLyric: line.romanLyric ?? "",
      isBG: Boolean(line.isBG),
      isDuet: Boolean(line.isDuet),
    };
  });
}

/**
 * SPlayer O(N) two-pointer translation alignment with 300ms tolerance.
 * Always returns a freshly cloned array so AMLL's internal state is never mutated.
 */
export function alignLyrics(
  lyrics: readonly LyricLine[],
  translations: readonly LyricLine[],
  key: "translatedLyric" | "romanLyric" = "translatedLyric",
): LyricLine[] {
  const result = structuredClone(lyrics) as LyricLine[];
  if (result.length === 0 || translations.length === 0) return result;

  const sortedTrans = [...translations]
    .filter((t) => !isInvalidTranslation(getLineText(t)))
    .sort((a, b) => a.startTime - b.startTime);

  let i = 0;
  let j = 0;

  while (i < result.length && j < sortedTrans.length) {
    const line = result[i];
    const other = sortedTrans[j];
    const diff = line.startTime - other.startTime;

    if (Math.abs(diff) <= ALIGN_TOLERANCE_MS) {
      line[key] = getLineText(other);
      i++;
      j++;
    } else if (diff < 0) {
      i++;
    } else {
      j++;
    }
  }

  return result;
}

/**
 * Parse NetEase Cloud Music lyrics into AMLL `LyricLine[]`.
 * Prefers word-by-word YRC (with automatic `isBG` vocal stripping and safe literal parens),
 * falling back cleanly to line-by-line LRC.
 */
export function parseLyrics(data: LyricData | null): LyricLine[] {
  if (!data) return [];

  const appendRoman = (lines: LyricLine[], romanRaw: string | undefined): LyricLine[] => {
    if (!romanRaw || !romanRaw.trim()) return lines;
    const romanLines = parseLrc(stripJsonMetadataLines(romanRaw));
    return alignLyrics(lines, romanLines, "romanLyric");
  };

  if (data.yrc && data.yrc.trim()) {
    const rawYrc = stripJsonMetadataLines(data.yrc);
    const parsedYrc = normalizeParsedLines(parseYrc(rawYrc), true);
    if (parsedYrc.length > 0) {
      const transRaw =
        data.ytlrc && data.ytlrc.trim() ? data.ytlrc : data.tlyric || "";
      const withRoman = appendRoman(parsedYrc, data.romalrc);
      if (!transRaw.trim()) return withRoman;
      const transLines = parseLrc(stripJsonMetadataLines(transRaw));
      return alignLyrics(withRoman, transLines, "translatedLyric");
    }
  }

  if (!data.lrc || !data.lrc.trim()) return [];
  const rawLrc = stripJsonMetadataLines(data.lrc);
  const parsedLrc = normalizeParsedLines(parseLrc(rawLrc), false);
  if (parsedLrc.length === 0) return [];

  const withRoman = appendRoman(parsedLrc, data.romalrc);
  if (!data.tlyric || !data.tlyric.trim()) return withRoman;
  const transLines = parseLrc(stripJsonMetadataLines(data.tlyric));
  return alignLyrics(withRoman, transLines, "translatedLyric");
}
