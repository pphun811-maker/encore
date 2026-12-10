import type { LyricData, LyricLine } from "../types/music";

const TIME_TAG_RE = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

function parseRawLrc(raw: string): Array<{ time: number; text: string }> {
  if (!raw.trim()) return [];
  const entries: Array<{ time: number; text: string }> = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const times: number[] = [];
    let match: RegExpExecArray | null;
    TIME_TAG_RE.lastIndex = 0;

    while ((match = TIME_TAG_RE.exec(trimmed)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const msPart = match[3] || "0";
      const fraction =
        msPart.length === 3
          ? Number(msPart) / 1000
          : msPart.length === 2
            ? Number(msPart) / 100
            : Number(msPart) / 10;
      times.push(minutes * 60 + seconds + fraction);
    }

    if (times.length === 0) continue;
    const text = trimmed.replace(TIME_TAG_RE, "").trim();
    if (!text) continue;

    for (const time of times) {
      entries.push({ time, text });
    }
  }

  entries.sort((a, b) => a.time - b.time);
  return entries;
}

export function parseLyrics(data: LyricData | null): LyricLine[] {
  if (!data || !data.lrc) return [];
  const primary = parseRawLrc(data.lrc);
  if (primary.length === 0) return [];

  const translations = parseRawLrc(data.tlyric || "");
  if (translations.length === 0) {
    return primary;
  }

  // Merge translations by closest timestamp within 0.35s
  return primary.map((line) => {
    let best: string | undefined;
    let bestDiff = 0.35;
    for (const t of translations) {
      const diff = Math.abs(t.time - line.time);
      if (diff <= bestDiff) {
        bestDiff = diff;
        best = t.text;
      }
    }
    return best ? { ...line, translation: best } : line;
  });
}

export function findActiveLyricIndex(lines: LyricLine[], currentTime: number): number {
  if (lines.length === 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= currentTime + 0.15) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
