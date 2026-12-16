import { buildProxiedCoverUrl } from "./format";

export type Rgb = [number, number, number];

export interface CoverPalette {
  /** Most representative color in the cover (original, unadjusted) */
  dominant: Rgb;
  /** Darkened tone for large hero washes & ambient backgrounds (keeps white text readable) */
  deep: Rgb;
  /** Card surface color preserving cover lightness [0.30, 0.82] */
  card: Rgb;
  /** High-contrast foreground color on `card` */
  onCard: "#0b0b0d" | "#ffffff";
  /** True when extracted from actual pixels; false on neutral fallback */
  fromImage: boolean;
}

const FALLBACK_PALETTE: CoverPalette = {
  dominant: [36, 36, 40],
  deep: [28, 28, 32],
  card: [36, 36, 40],
  onCard: "#ffffff",
  fromImage: false,
};

const paletteCache = new Map<string, CoverPalette>();

export function rgbToCss([r, g, b]: Rgb, alpha = 1): string {
  return alpha >= 1
    ? `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`
    : `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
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
  return [h * 60, s, l];
}

function hslToRgb(hDeg: number, s: number, l: number): Rgb {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  if (s <= 0) {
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

function relativeLuminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * Derive semantic tones from a single dominant color (YesPlayMusic `CoverPalette.fromColor`).
 * Grayscale/low-chroma covers stay neutral (`S = 0`) instead of inventing a false tint.
 */
export function buildPaletteFromColor(dominant: Rgb, fromImage = true): CoverPalette {
  const [h, sat, light] = rgbToHsl(dominant[0], dominant[1], dominant[2]);
  const chromatic = sat > 0.12;
  const s = chromatic ? Math.min(sat, 0.72) : 0;
  const deep = hslToRgb(h, s, chromatic ? 0.3 : 0.2);
  const card = hslToRgb(h, s, Math.max(0.3, Math.min(0.82, light)));
  const onCard = relativeLuminance(card) > 0.42 ? "#0b0b0d" : "#ffffff";
  return { dominant, deep, card, onCard, fromImage };
}

/**
 * YesPlayMusic 4096-bucket `chroma²` dominant color extractor:
 * 1. Quantize each RGB channel to 4 bits (4096 buckets).
 * 2. Score each bucket by `count * (0.01 + chroma²)` (down-weighting L < 0.12 or L > 0.92 by 0.15).
 * 3. If chromatic pixels (< 4%), treat as grayscale and return overall average.
 * 4. Average saturated pixels within ±18° hue of winning bucket for stability.
 */
export function extractDominantFromPixels(rgba: Uint8ClampedArray): Rgb {
  const count = new Int32Array(4096);
  const sumR = new Int32Array(4096);
  const sumG = new Int32Array(4096);
  const sumB = new Int32Array(4096);

  let total = 0;
  let ar = 0;
  let ag = 0;
  let ab = 0;

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    count[k]++;
    sumR[k] += r;
    sumG[k] += g;
    sumB[k] += b;
    total++;
    ar += r;
    ag += g;
    ab += b;
  }

  if (total === 0) return FALLBACK_PALETTE.dominant;
  const average: Rgb = [
    Math.floor(ar / total),
    Math.floor(ag / total),
    Math.floor(ab / total),
  ];

  let best = -1;
  let bestScore = 0;
  let chromaticPixels = 0;

  for (let k = 0; k < 4096; k++) {
    const n = count[k];
    if (n === 0) continue;
    const r = sumR[k] / n / 255;
    const g = sumG[k] / n / 255;
    const b = sumB[k] / n / 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const chroma = mx - mn;
    const l = (mx + mn) / 2;
    if (chroma > 0.16) chromaticPixels += n;

    let w = 0.01 + chroma * chroma;
    if (l < 0.12 || l > 0.92) w *= 0.15;
    const score = n * w;
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }

  if (best < 0 || chromaticPixels < total * 0.04) {
    return average;
  }

  const seedRgb: Rgb = [
    Math.floor(sumR[best] / count[best]),
    Math.floor(sumG[best] / count[best]),
    Math.floor(sumB[best] / count[best]),
  ];
  const [seedHue] = rgbToHsl(seedRgb[0], seedRgb[1], seedRgb[2]);

  let n = 0;
  let r = 0;
  let g = 0;
  let b = 0;

  for (let k = 0; k < 4096; k++) {
    const c = count[k];
    if (c === 0) continue;
    const cr = Math.floor(sumR[k] / c);
    const cg = Math.floor(sumG[k] / c);
    const cb = Math.floor(sumB[k] / c);
    const [h, s, l] = rgbToHsl(cr, cg, cb);
    if (s < 0.2 || l < 0.12 || l > 0.92) continue;
    const dh = Math.abs(h - seedHue);
    if (Math.min(dh, 360 - dh) > 18) continue;
    n += c;
    r += sumR[k];
    g += sumG[k];
    b += sumB[k];
  }

  if (n === 0) return seedRgb;
  return [Math.floor(r / n), Math.floor(g / n), Math.floor(b / n)];
}

/**
 * YesPlayMusic `glass(solid, ground)` minimum-opacity solver (`theme.dart` L111-125):
 * Computes the lowest alpha RGBA that visually equals `solid` when composited over `ground`,
 * letting colored album artwork show through naturally instead of looking like an opaque gray sheet.
 */
export function solveGlassColor(solid: Rgb, ground: Rgb): string {
  const gs = [ground[0] / 255, ground[1] / 255, ground[2] / 255];
  const ts = [solid[0] / 255, solid[1] / 255, solid[2] / 255];
  const up = ts[0] + ts[1] + ts[2] >= gs[0] + gs[1] + gs[2];

  let a = 0;
  for (let i = 0; i < 3; i++) {
    const room = up ? 1 - gs[i] : gs[i];
    const need = Math.abs(ts[i] - gs[i]);
    if (room > 0 && need / room > a) a = need / room;
  }

  if (a <= 0.001) return `rgba(${solid[0]}, ${solid[1]}, ${solid[2]}, 0)`;
  const ch = (i: number) =>
    Math.round(Math.max(0, Math.min(1, gs[i] + (ts[i] - gs[i]) / a)) * 255);
  return `rgba(${ch(0)}, ${ch(1)}, ${ch(2)}, ${a.toFixed(3)})`;
}

/**
 * Extract a YesPlayMusic semantic CoverPalette from artwork via local `/cover` CORS proxy.
 */
export async function extractCoverPalette(
  picUrl: string | undefined,
  proxyPort: number | null,
): Promise<CoverPalette> {
  if (!picUrl) return FALLBACK_PALETTE;
  const cached = paletteCache.get(picUrl);
  if (cached) return cached;

  const src = buildProxiedCoverUrl(picUrl, proxyPort, 64);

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

    const timer = window.setTimeout(() => finish(FALLBACK_PALETTE), 2000);

    img.onload = () => {
      try {
        const size = 48;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          finish(FALLBACK_PALETTE);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        const dominant = extractDominantFromPixels(data);
        finish(buildPaletteFromColor(dominant, true));
      } catch {
        finish(FALLBACK_PALETTE);
      }
    };

    img.onerror = () => finish(FALLBACK_PALETTE);
    img.src = src;
  });

  if (result.fromImage) {
    if (paletteCache.size >= 80) {
      const oldest = paletteCache.keys().next().value;
      if (oldest !== undefined) paletteCache.delete(oldest);
    }
    paletteCache.set(picUrl, result);
  }
  return result;
}

export interface CoverColorSortData {
  hue: number | null;
  lightness: number;
  saturation: number;
}

/**
 * Extract compact HSL color sort metadata for the Album Wall rainbow mode.
 * Low-saturation or extreme-lightness covers are classified as achromatic (`hue: null`)
 * so black/white/gray artwork groups smoothly at the end of the spectrum.
 */
export async function extractCoverColorSort(
  picUrl: string | undefined,
  proxyPort: number | null,
): Promise<CoverColorSortData | null> {
  if (!picUrl) return null;
  const pal = await extractCoverPalette(picUrl, proxyPort);
  if (!pal.fromImage) return null;
  const [h, s, l] = rgbToHsl(pal.dominant[0], pal.dominant[1], pal.dominant[2]);
  const chromatic = s > 0.14 && l > 0.08 && l < 0.93;
  return {
    hue: chromatic ? Math.round(h * 10) / 10 : null,
    lightness: Math.round(l * 1000) / 1000,
    saturation: Math.round(s * 1000) / 1000,
  };
}
