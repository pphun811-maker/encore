import type { LyricLine } from "@applemusic-like-lyrics/core";
import {
  decryptQrcHex,
  parseLrc,
  parseQrc,
  parseTTML,
  parseYrc,
} from "@applemusic-like-lyrics/lyric";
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

function hasWordLevelTiming(lines: readonly LyricLine[]): boolean {
  return lines.some(
    (line) =>
      line.words.length > 1 ||
      line.words.some(
        (w) =>
          w.startTime > 0 &&
          w.endTime > w.startTime &&
          (w.startTime > line.startTime + 20 || w.endTime < line.endTime - 20),
      ),
  );
}

function normalizeParsedLines(
  lines: LyricLine[],
  isWordLevel: boolean,
  preserveMissingLineTiming = false,
): LyricLine[] {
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

    const lineHasTimedWords =
      isWordLevel &&
      (!preserveMissingLineTiming ||
        line.words.some((w) => w.endTime > w.startTime && (w.startTime > 0 || w.endTime > 0)));

    const words = lineHasTimedWords
      ? clampTrailingWordTimings(line).map((w) => {
          // AMLL renders `word.romanWord` as an always-visible inline sub-line
          // under every word (unaffected by the translation/romaji toggle).
          // Romanization is supplied line-level via `romanLyric` instead, so
          // drop the word-level copy to avoid a duplicate line.
          const rest = { ...w };
          delete rest.romanWord;
          return {
            ...rest,
            endTime: Math.max(w.startTime + 30, w.endTime),
          };
        })
      : [
          {
            word: getLineText(line),
            startTime: 0,
            endTime: 0,
          },
        ];
    const normalizedEndTime =
      lineHasTimedWords && words.length > 0
        ? preserveMissingLineTiming
          ? Math.max(endTime, ...words.map((word) => word.endTime))
          : Math.max(...words.map((word) => word.endTime))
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

function decodeQrcXmlAttribute(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractQrcContent(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let text = trimmed;
  if (text.startsWith("eqrc:")) {
    try {
      text = decryptQrcHex(text.slice(5).trim());
    } catch {
      return "";
    }
  } else if (text.length >= 32 && text.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(text)) {
    try {
      text = decryptQrcHex(text);
    } catch {
      return "";
    }
  }
  const match = text.match(/LyricContent\s*=\s*"([^"]*)"/i);
  if (match && match[1]) {
    return decodeQrcXmlAttribute(match[1]);
  }
  return text;
}

function parseAuxLyricLines(raw: string | undefined): LyricLine[] {
  if (!raw || !raw.trim()) return [];
  const decoded = raw.trim().startsWith("eqrc:") ? extractQrcContent(raw) : raw;
  if (!decoded.trim()) return [];
  if (/\(\d+,\d+\)/.test(decoded)) {
    const qrcLines = parseQrc(stripJsonMetadataLines(decoded));
    if (qrcLines.length > 0) return qrcLines;
  }
  return parseLrc(stripJsonMetadataLines(decoded));
}

/**
 * Extract Apple Music TTML line keys (`<p itunes:key="L1">`) and its
 * `<transliterations>` sidecar (`<text for="L1">`). AMLL's parser attaches
 * transliteration text per word (`romanWord`) while leaving the line-level
 * `romanLyric` empty, so keep the original spaced text here.
 */
function parseAppleTtmlAux(ttml: string): {
  lineKeys: string[];
  romanizations: Map<string, string>;
} {
  const lineKeys: string[] = [];
  const romanizations = new Map<string, string>();
  if (typeof DOMParser === "undefined") return { lineKeys, romanizations };
  try {
    const doc = new DOMParser().parseFromString(ttml, "application/xml");
    const pNodes = Array.from(doc.getElementsByTagName("p"));
    for (const p of pNodes) {
      const key = (
        p.getAttribute("itunes:key") ??
        p.getAttributeNS("http://music.apple.com/lyric-ttml-internal", "key") ??
        ""
      ).trim();
      if (key) lineKeys.push(key);
    }
    const textNodes = Array.from(doc.getElementsByTagName("text"));
    for (const node of textNodes) {
      const parent = (node.parentElement ?? node.parentNode) as Element | null;
      if (!parent || parent.localName !== "transliteration") continue;
      const key = node.getAttribute("for")?.trim();
      if (!key) continue;
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const lang =
        parent.getAttribute("xml:lang") ||
        parent.getAttributeNS("http://www.w3.org/XML/1998/namespace", "lang") ||
        "";
      const existing = romanizations.get(key);
      if (!existing || /ja/i.test(lang)) {
        romanizations.set(key, text);
      }
    }
  } catch {
    // Malformed XML is ignored; AMLL's parser handles the base lyrics.
  }
  return { lineKeys, romanizations };
}

/**
 * Parse Apple Music (TTML), NetEase (YRC/LRC), and QQ Music (QRC/LRC) lyrics into AMLL `LyricLine[]`.
 * Prefers TTML and word-by-word QRC/YRC, falling back cleanly to line-by-line LRC.
 */
export function parseLyrics(data: LyricData | null): LyricLine[] {
  if (!data) return [];

  const appendRoman = (lines: LyricLine[], romanRaw: string | undefined): LyricLine[] => {
    const romanLines = parseAuxLyricLines(romanRaw);
    if (romanLines.length === 0) return lines;
    return alignLyrics(lines, romanLines, "romanLyric");
  };

  if (data.ttml && data.ttml.trim()) {
    try {
      const parsed = parseTTML(data.ttml);
      if (parsed.lines.length > 0) {
        const { lineKeys, romanizations } = parseAppleTtmlAux(data.ttml);
        if (lineKeys.length > 0 && romanizations.size > 0) {
          let keyIndex = 0;
          for (const line of parsed.lines) {
            if (line.isBG) continue;
            const key = lineKeys[keyIndex++];
            if (!key || line.romanLyric.trim()) continue;
            const roman = romanizations.get(key);
            if (roman) line.romanLyric = roman;
          }
        }
        const isWordLevel = hasWordLevelTiming(parsed.lines);
        let normalized = normalizeParsedLines(parsed.lines, isWordLevel, true);
        if (normalized.length > 0) {
          const hasNativeRoman = normalized.some((line) => line.romanLyric.trim().length > 0);
          const hasNativeTrans = normalized.some((line) => line.translatedLyric.trim().length > 0);
          if (!hasNativeRoman && data.romalrc?.trim()) {
            normalized = appendRoman(normalized, data.romalrc);
          }
          if (!hasNativeTrans && data.tlyric?.trim()) {
            const transLines = parseAuxLyricLines(data.tlyric);
            if (transLines.length > 0) {
              normalized = alignLyrics(normalized, transLines, "translatedLyric");
            }
          }
          return normalized;
        }
      }
    } catch (err) {
      console.warn("[lyrics] parseTTML failed, falling back:", err);
    }
  }

  if (data.qrc && data.qrc.trim()) {
    const qrcText = extractQrcContent(data.qrc);
    if (qrcText.trim()) {
      const hasWordTiming = /\(\d+,\d+\)/.test(qrcText);
      const rawParsed = hasWordTiming
        ? parseQrc(stripJsonMetadataLines(qrcText))
        : parseLrc(stripJsonMetadataLines(qrcText));
      const parsedQrc = normalizeParsedLines(rawParsed, hasWordTiming);
      if (parsedQrc.length > 0) {
        const withRoman = appendRoman(parsedQrc, data.romalrc);
        const transLines = parseAuxLyricLines(data.tlyric);
        if (transLines.length === 0) return withRoman;
        return alignLyrics(withRoman, transLines, "translatedLyric");
      }
    }
  }

  if (data.yrc && data.yrc.trim()) {
    const rawYrc = stripJsonMetadataLines(data.yrc);
    const parsedYrc = normalizeParsedLines(parseYrc(rawYrc), true);
    if (parsedYrc.length > 0) {
      const transRaw =
        data.ytlrc && data.ytlrc.trim() ? data.ytlrc : data.tlyric || "";
      const withRoman = appendRoman(parsedYrc, data.romalrc);
      if (!transRaw.trim()) return withRoman;
      const transLines = parseAuxLyricLines(transRaw);
      return alignLyrics(withRoman, transLines, "translatedLyric");
    }
  }

  if (!data.lrc || !data.lrc.trim()) return [];
  const rawLrc = stripJsonMetadataLines(data.lrc);
  const parsedLrc = normalizeParsedLines(parseLrc(rawLrc), false);
  if (parsedLrc.length === 0) return [];

  const withRoman = appendRoman(parsedLrc, data.romalrc);
  const transLines = parseAuxLyricLines(data.tlyric);
  if (transLines.length === 0) return withRoman;
  return alignLyrics(withRoman, transLines, "translatedLyric");
}
