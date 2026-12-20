/**
 * Perceptual cover-art palette & multi-zone legibility analyzer for the
 * Full-Bleed Cover (Experimental) immersive backdrop.
 *
 * Design synthesis drawn from production open-source music players:
 * - CIE L* & OkLab/OkLCH perceptual color math (inspired by AMLL's color-utilities)
 * - 12-bin chroma-weighted dominant hue extraction that keeps greyscale covers
 *   truly neutral without inventing fake hues (inspired by Aura's PageTint)
 * - Cover-derived tonal color roles instead of flat #000/#fff (inspired by
 *   SPlayer's Material HCT palette)
 * - Independent zone sampling (controls, lyrics, dock, top grabber) plus local
 *   luminance variance ("clutter") so busy high-contrast covers receive a gentle
 *   cover-tinted reading cushion while clean bright and dark covers remain pure.
 */

export type ZoneInk = "light" | "dark";

export interface ZoneAnalysis {
  ink: ZoneInk;
  meanL: number;
  stdDev: number;
  brightRatio: number;
  darkRatio: number;
  /** 0..0.38: cover-tinted atmospheric cushion alpha ONLY for chaotic/mid-tone zones. */
  cushionAlpha: number;
}

export interface FullscreenCoverPalette {
  controls: ZoneAnalysis;
  lyrics: ZoneAnalysis;
  dock: ZoneAnalysis;
  top: ZoneAnalysis;
  /** Rich deep pigment from the cover's own hue (never flat #000). */
  inkDarkRgb: string;
  /** Slightly airier secondary cover pigment for upcoming lyrics & metadata. */
  inkDarkMutedRgb: string;
  /** Luminous cover-kissed white for dark zones. */
  inkLightRgb: string;
  /** Soft paper-tinted halo that protects dark pigment across shadow edges. */
  lightHaloRgb: string;
  /** Pearlescent cover-tinted frosted glass surface for bright zones. */
  glassLightRgb: string;
  /** Deep cover shadow tone for smoky glass, colored shadows, & clutter cushions. */
  deepToneRgb: string;
  /** Subtle cover saturation lift (1..1.08) when a clutter cushion is active. */
  coverSaturation: number;
}

const DEFAULT_ZONE_LIGHT: ZoneAnalysis = {
  ink: "light",
  meanL: 24,
  stdDev: 12,
  brightRatio: 0,
  darkRatio: 0.85,
  cushionAlpha: 0,
};

export const DEFAULT_FULLSCREEN_PALETTE: FullscreenCoverPalette = {
  controls: DEFAULT_ZONE_LIGHT,
  lyrics: DEFAULT_ZONE_LIGHT,
  dock: DEFAULT_ZONE_LIGHT,
  top: DEFAULT_ZONE_LIGHT,
  inkDarkRgb: "52, 56, 66",
  inkDarkMutedRgb: "74, 80, 94",
  inkLightRgb: "252, 252, 254",
  lightHaloRgb: "248, 249, 252",
  glassLightRgb: "244, 246, 250",
  deepToneRgb: "24, 26, 34",
  coverSaturation: 1,
};

const PALETTE_CACHE_MAX = 64;
const paletteCache = new Map<string, FullscreenCoverPalette>();
let sharedSampleCanvas: HTMLCanvasElement | null = null;

function rememberPalette(key: string, palette: FullscreenCoverPalette) {
  if (paletteCache.size >= PALETTE_CACHE_MAX) {
    const oldest = paletteCache.keys().next().value;
    if (oldest !== undefined) paletteCache.delete(oldest);
  }
  paletteCache.set(key, palette);
}

export function getCachedFullscreenPalette(
  key: string,
): FullscreenCoverPalette | undefined {
  return paletteCache.get(key);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const clamped = clamp(c, 0, 1);
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

/** CIE L* perceived lightness in [0, 100]. */
function linearYToLStar(y: number): number {
  if (y <= 216 / 24389) return y * (24389 / 27);
  return Math.cbrt(y) * 116 - 16;
}

/** Convert normalized sRGB [0..1] to OkLab (L in [0..1], a, b). */
function srgbToOkLab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Convert OkLCH (L in [0..1], C >= 0, H in radians) to sRGB triplet "r, g, b". */
function oklchToRgbString(L: number, C: number, hRad: number): string {
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  const r = Math.round(linearToSrgb(lr) * 255);
  const g = Math.round(linearToSrgb(lg) * 255);
  const bl = Math.round(linearToSrgb(lb) * 255);
  return `${r}, ${g}, ${bl}`;
}

interface Rect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function measureZone(
  lGrid: Float32Array,
  size: number,
  rect: Rect,
  isDockOrTop = false,
): ZoneAnalysis {
  const xStart = clamp(Math.floor(rect.x0 * size), 0, size - 1);
  const xEnd = clamp(Math.ceil(rect.x1 * size), xStart + 1, size);
  const yStart = clamp(Math.floor(rect.y0 * size), 0, size - 1);
  const yEnd = clamp(Math.ceil(rect.y1 * size), yStart + 1, size);

  let sum = 0;
  let sumSq = 0;
  let brightCount = 0;
  let darkCount = 0;
  let count = 0;

  for (let y = yStart; y < yEnd; y += 1) {
    const rowOffset = y * size;
    for (let x = xStart; x < xEnd; x += 1) {
      const L = lGrid[rowOffset + x];
      sum += L;
      sumSq += L * L;
      if (L >= 66) brightCount += 1;
      if (L <= 36) darkCount += 1;
      count += 1;
    }
  }

  if (count === 0) return DEFAULT_ZONE_LIGHT;

  const meanL = sum / count;
  const variance = Math.max(0, sumSq / count - meanL * meanL);
  const stdDev = Math.sqrt(variance);
  const brightRatio = brightCount / count;
  const darkRatio = darkCount / count;

  // Choose cover-pigment dark ink when the region is genuinely bright/pastel.
  const useDarkInk = isDockOrTop
    ? meanL >= 58 || brightRatio >= 0.54
    : (meanL >= 58 && darkRatio <= 0.38) ||
      (brightRatio >= 0.54 && darkRatio <= 0.28);

  let cushionAlpha = 0;
  if (!isDockOrTop && !useDarkInk) {
    // Subtle localized cover-tinted reading cushion ONLY when light ink crosses
    // a chaotic high-contrast or mid-tone zone. Kept airy (max 0.24) so the
    // artwork never develops a visible dark blotch.
    const midtonePressure = clamp((meanL - 38) / 26, 0, 1);
    const clutterPressure = clamp((stdDev - 20) / 18, 0, 1);
    const brightSpeckle = clamp((brightRatio - 0.18) / 0.38, 0, 1);
    const raw =
      midtonePressure * 0.16 +
      clutterPressure * 0.12 +
      brightSpeckle * 0.1;
    cushionAlpha = raw < 0.05 ? 0 : clamp(raw, 0, 0.24);
  }

  return {
    ink: useDarkInk ? "dark" : "light",
    meanL,
    stdDev,
    brightRatio,
    darkRatio,
    cushionAlpha,
  };
}

/**
 * Sample the cover image (cropped to match its visible viewport framing when
 * static, or full frame when vertical pan is active) and compute a harmonious
 * OkLCH tonal palette + per-zone legibility metrics.
 */
export function analyzeFullscreenCoverPalette(
  proxiedUrl: string,
  options: {
    scroll: boolean;
    viewportAspect?: number;
    positionY?: number;
    controlsLayout?: "default" | "corner";
    lyricsLayout?: "default" | "corner";
  },
): Promise<FullscreenCoverPalette> {
  const layoutKey = options.controlsLayout === "corner" ? "corner" : "default";
  const lyricsLayoutKey =
    options.lyricsLayout === "corner" ? "corner" : "default";
  const positionPct =
    Math.round(clamp(options.positionY ?? 50, 0, 100) / 5) * 5;
  const aspectBucket = options.scroll
    ? "full"
    : (Math.round(clamp(options.viewportAspect ?? 1.6, 1.0, 2.4) * 5) / 5).toFixed(1);
  const cacheKey = options.scroll
    ? `${proxiedUrl}::full::${layoutKey}::${lyricsLayoutKey}`
    : `${proxiedUrl}::${aspectBucket}::${positionPct}::${layoutKey}::${lyricsLayoutKey}`;
  const cached = paletteCache.get(cacheKey);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    let settled = false;
    const finish = (result: FullscreenCoverPalette) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(result);
    };
    const timeoutId = window.setTimeout(
      () => finish(DEFAULT_FULLSCREEN_PALETTE),
      3000,
    );
    img.onload = () => {
      try {
        const size = 32;
        if (!sharedSampleCanvas) {
          sharedSampleCanvas = document.createElement("canvas");
          sharedSampleCanvas.width = size;
          sharedSampleCanvas.height = size;
        }
        const ctx = sharedSampleCanvas.getContext("2d", {
          willReadFrequently: true,
        });
        if (!ctx) {
          finish(DEFAULT_FULLSCREEN_PALETTE);
          return;
        }
        ctx.clearRect(0, 0, size, size);

        // Match the visible `object-fit: cover` crop when static so we sample
        // the exact pixels sitting behind the controls, lyrics, and Dock.
        const nw = img.naturalWidth || size;
        const nh = img.naturalHeight || size;
        let sx = 0;
        let sy = 0;
        let sw = nw;
        let sh = nh;
        if (!options.scroll) {
          const targetAspect = clamp(options.viewportAspect ?? 1.6, 1.0, 2.4);
          const imgAspect = nw / nh;
          if (imgAspect > targetAspect) {
            sw = nh * targetAspect;
            sx = (nw - sw) / 2;
          } else if (imgAspect < targetAspect) {
            sh = nw / targetAspect;
            sy = (nh - sh) * (positionPct / 100);
          }
        }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        const lGrid = new Float32Array(size * size);

        // 12-bin OkLCH hue histogram weighted by chroma * midtone presence
        // (inspired by Aura's PageTint.swift, lifted into perceptual OkLab).
        const BIN_COUNT = 12;
        const binWeights = new Float64Array(BIN_COUNT);
        const binSumA = new Float64Array(BIN_COUNT);
        const binSumB = new Float64Array(BIN_COUNT);
        let totalChromaWeight = 0;

        for (let i = 0; i < size * size; i += 1) {
          const idx = i * 4;
          const r = data[idx] / 255;
          const g = data[idx + 1] / 255;
          const b = data[idx + 2] / 255;

          const y =
            0.2126 * srgbToLinear(r) +
            0.7152 * srgbToLinear(g) +
            0.0722 * srgbToLinear(b);
          lGrid[i] = linearYToLStar(y);

          const [okL, okA, okB] = srgbToOkLab(r, g, b);
          const chroma = Math.hypot(okA, okB);
          // Skip near-achromatic noise and crushed near-black / blown-out white
          if (chroma > 0.024 && okL > 0.14 && okL < 0.96) {
            const hueRad = Math.atan2(okB, okA);
            const normHue = ((hueRad / (Math.PI * 2)) % 1 + 1) % 1;
            const bin = Math.min(BIN_COUNT - 1, Math.floor(normHue * BIN_COUNT));
            // Prefer mid-to-bright chromatic colors that define the cover's mood
            const lightWeight = 1 - Math.abs(okL - 0.56) * 0.75;
            const w = chroma * Math.max(0.25, lightWeight);
            binWeights[bin] += w;
            binSumA[bin] += okA * w;
            binSumB[bin] += okB * w;
            totalChromaWeight += w;
          }
        }

        // Find dominant chromatic hue; keep greyscale/monochrome covers neutral
        let bestBin = 0;
        for (let b = 1; b < BIN_COUNT; b += 1) {
          if (binWeights[b] > binWeights[bestBin]) bestBin = b;
        }
        const bestW = binWeights[bestBin];
        const isNeutral =
          totalChromaWeight < size * size * 0.0025 || bestW <= 0.0001;

        let domHueRad = 0;
        let domChroma = 0;
        if (!isNeutral) {
          const avgA = binSumA[bestBin] / bestW;
          const avgB = binSumB[bestBin] / bestW;
          domHueRad = Math.atan2(avgB, avgA);
          domChroma = Math.hypot(avgA, avgB);
        }

        // Derive harmonious OkLCH tonal tokens from the cover's own hue:
        // Lift dark ink to L = 0.34 (and muted to L = 0.44) with expressive
        // cover chroma so bright covers get rich editorial pigment (deep slate
        // blue, warm bronze-ochre, forest, plum, soft graphite) — never dead black.
        const darkInkL = isNeutral ? 0.32 : 0.34;
        const darkMutedL = isNeutral ? 0.43 : 0.44;
        const darkInkC = isNeutral
          ? 0.008
          : clamp(domChroma * 0.88, 0.042, 0.095);
        const darkMutedC = isNeutral
          ? 0.007
          : clamp(domChroma * 0.72, 0.032, 0.075);
        const lightInkC = isNeutral ? 0 : Math.min(domChroma * 0.14, 0.013);
        const haloC = isNeutral ? 0 : Math.min(domChroma * 0.18, 0.017);
        const glassLightC = isNeutral ? 0 : Math.min(domChroma * 0.24, 0.026);
        const deepToneC = isNeutral
          ? 0.006
          : clamp(domChroma * 0.65, 0.026, 0.068);

        let controls = measureZone(
          lGrid,
          size,
          layoutKey === "corner"
            ? { x0: 0.02, x1: 0.38, y0: 0.72, y1: 0.97 }
            : { x0: 0.06, x1: 0.44, y0: 0.18, y1: 0.86 },
        );
        let lyrics = measureZone(
          lGrid,
          size,
          lyricsLayoutKey === "corner"
            ? { x0: 0.58, x1: 0.98, y0: 0.72, y1: 0.97 }
            : { x0: 0.46, x1: 0.94, y0: 0.12, y1: 0.88 },
        );
        const dock = measureZone(
          lGrid,
          size,
          { x0: 0.3, x1: 0.7, y0: 0.84, y1: 0.98 },
          true,
        );
        const top = measureZone(
          lGrid,
          size,
          { x0: 0.4, x1: 0.6, y0: 0.0, y1: 0.1 },
          true,
        );

        // Keep left controls & right lyrics visually unified unless the cover
        // is a true hard light/dark split (one side clearly dark < 36 and the
        // other clearly bright > 68 with >= 32 L* gap).
        if (controls.ink !== lyrics.ink) {
          const gap = Math.abs(controls.meanL - lyrics.meanL);
          const minL = Math.min(controls.meanL, lyrics.meanL);
          const maxL = Math.max(controls.meanL, lyrics.meanL);
          const isTrueSplit = gap >= 32 && minL < 36 && maxL > 68;
          if (!isTrueSplit) {
            const combinedMeanL = (controls.meanL + lyrics.meanL) * 0.5;
            const combinedDarkRatio =
              (controls.darkRatio + lyrics.darkRatio) * 0.5;
            const unifiedInk: ZoneInk =
              combinedMeanL >= 58 && combinedDarkRatio <= 0.36
                ? "dark"
                : "light";
            controls = {
              ...controls,
              ink: unifiedInk,
              cushionAlpha: unifiedInk === "dark" ? 0 : controls.cushionAlpha,
            };
            lyrics = {
              ...lyrics,
              ink: unifiedInk,
              cushionAlpha: unifiedInk === "dark" ? 0 : lyrics.cushionAlpha,
            };
          }
        }

        const maxCushion = Math.max(
          controls.cushionAlpha,
          lyrics.cushionAlpha,
        );
        // Aura's color-preservation insight: gently lift saturation when a
        // localized deep cushion is active so pastel tones never look dusty.
        const coverSaturation =
          maxCushion > 0 ? Number((1 + maxCushion * 0.25).toFixed(3)) : 1;

        const palette: FullscreenCoverPalette = {
          controls,
          lyrics,
          dock,
          top,
          inkDarkRgb: oklchToRgbString(darkInkL, darkInkC, domHueRad),
          inkDarkMutedRgb: oklchToRgbString(darkMutedL, darkMutedC, domHueRad),
          inkLightRgb: oklchToRgbString(0.975, lightInkC, domHueRad),
          lightHaloRgb: oklchToRgbString(0.965, haloC, domHueRad),
          glassLightRgb: oklchToRgbString(0.955, glassLightC, domHueRad),
          deepToneRgb: oklchToRgbString(0.22, deepToneC, domHueRad),
          coverSaturation,
        };

        rememberPalette(cacheKey, palette);
        finish(palette);
      } catch {
        finish(DEFAULT_FULLSCREEN_PALETTE);
      }
    };
    img.onerror = () => finish(DEFAULT_FULLSCREEN_PALETTE);
    img.src = proxiedUrl;
  });
}
