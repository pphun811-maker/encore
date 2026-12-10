import { resizeCover } from "./format";

export type Rgb = [number, number, number];

export interface CoverPalette {
  colors: [Rgb, Rgb, Rgb, Rgb];
  /** True when colors came from Canvas pixels; false when CORS fell back to deterministic hues */
  fromImage: boolean;
}

const paletteCache = new Map<string, CoverPalette>();

// Curated lush dark-stage Apple Music fallback palettes (never black, never muddy)
const FALLBACK_PALETTES: Array<[Rgb, Rgb, Rgb, Rgb]> = [
  [
    [186, 48, 86],
    [76, 46, 134],
    [224, 108, 72],
    [32, 34, 62],
  ],
  [
    [42, 118, 198],
    [104, 52, 168],
    [38, 156, 148],
    [24, 34, 60],
  ],
  [
    [196, 92, 48],
    [142, 42, 76],
    [74, 58, 128],
    [34, 24, 38],
  ],
  [
    [48, 138, 114],
    [36, 96, 152],
    [136, 68, 148],
    [22, 34, 44],
  ],
  [
    [154, 62, 168],
    [206, 54, 96],
    [54, 86, 172],
    [28, 24, 46],
  ],
];

export function fallbackPaletteForSeed(seed: number): CoverPalette {
  const idx = Math.abs(seed) % FALLBACK_PALETTES.length;
  return { colors: FALLBACK_PALETTES[idx], fromImage: false };
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

/**
 * Normalize an extracted color into a rich Apple Music lyrics-stage tone:
 * vibrant enough to glow behind white lyrics, never blown-out white or pitch black.
 */
function tuneStageColor([r, g, b]: Rgb, darkBase = false): Rgb {
  const [h, s, l] = rgbToHsl(r, g, b);
  const nextS = Math.min(0.82, Math.max(0.28, s * 1.18));
  const nextL = darkBase
    ? Math.min(0.24, Math.max(0.12, l * 0.55))
    : Math.min(0.52, Math.max(0.26, l));
  return hslToRgb(h, nextS, nextL);
}

function colorDistanceSq(a: Rgb, b: Rgb): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

/**
 * Safely extract a 4-color palette from album cover artwork.
 * Handles Canvas CORS restrictions gracefully (zero uncaught errors, never black screen).
 */
export async function extractCoverPalette(
  picUrl: string | undefined,
  seed: number,
): Promise<CoverPalette> {
  const fallback = fallbackPaletteForSeed(seed);
  if (!picUrl) return fallback;

  const key = `${picUrl}|${seed}`;
  const cached = paletteCache.get(key);
  if (cached) return cached;

  const thumbUrl = resizeCover(picUrl, 64);

  const result = await new Promise<CoverPalette>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    let settled = false;
    const finish = (pal: CoverPalette) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(pal);
    };

    const timer = window.setTimeout(() => finish(fallback), 1800);

    img.onload = () => {
      try {
        const size = 24;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          finish(fallback);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        // Throws SecurityError immediately if CDN lacks Access-Control-Allow-Origin
        const { data } = ctx.getImageData(0, 0, size, size);

        const candidates: Array<{ rgb: Rgb; score: number }> = [];
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 200) continue;
          const rgb: Rgb = [data[i], data[i + 1], data[i + 2]];
          const [, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
          if (l < 0.08 || l > 0.92) continue;
          const score = s * 1.6 + (1 - Math.abs(l - 0.45));
          candidates.push({ rgb, score });
        }

        if (candidates.length < 4) {
          finish(fallback);
          return;
        }

        candidates.sort((a, b) => b.score - a.score);
        const picked: Rgb[] = [];
        for (const c of candidates) {
          if (picked.every((p) => colorDistanceSq(p, c.rgb) > 2600)) {
            picked.push(c.rgb);
            if (picked.length === 4) break;
          }
        }
        while (picked.length < 4) {
          picked.push(candidates[picked.length % candidates.length].rgb);
        }

        finish({
          colors: [
            tuneStageColor(picked[0], false),
            tuneStageColor(picked[1], false),
            tuneStageColor(picked[2], false),
            tuneStageColor(picked[3], true),
          ],
          fromImage: true,
        });
      } catch {
        // CORS tainted canvas or decode error -> fall back cleanly
        finish(fallback);
      }
    };

    img.onerror = () => finish(fallback);
    img.src = thumbUrl;
  });

  if (paletteCache.size >= 40) {
    const oldest = paletteCache.keys().next().value;
    if (oldest !== undefined) paletteCache.delete(oldest);
  }
  paletteCache.set(key, result);
  return result;
}
