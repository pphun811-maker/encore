/**
 * Real-time Web Audio BPM & rhythm envelope tracker.
 *
 * Uses a single lazily-attached AnalyserNode tapped onto the active `<audio>` element
 * (which already uses `crossOrigin="anonymous"` over our CORS-enabled local proxy),
 * reading unclipped float dB spectra (`getFloatFrequencyData`, avoiding Web Audio's
 * `-30 dB` byte-data clipping on modern mastered tracks) into a 6-band scale-invariant
 * `power^0.25` spectral-flux onset detector, linearly resampled onto a uniform 50 Hz
 * grid, locally whitened, lightly smoothed for human micro-timing jitter, and analyzed
 * via normalized harmonic comb autocorrelation with sticky per-track BPM latching.
 *
 * Zero CPU cost when paused, hidden, or BPM sync is turned off.
 */

export interface TempoTelemetry {
  /** Locked BPM rounded to integer, or `null` while still detecting / beatless / silent */
  bpm: number | null;
  /** Estimator lock confidence in [0, 1] */
  confidence: number;
  /** Smoothed beat/bass energy envelope in [0, 1] */
  energy: number;
  /** Multiplicative flow-speed modulation centered near 1.0 (~0.52x .. 2.2x) */
  speedMultiplier: number;
}

const NEUTRAL_BPM = 100;
const MIN_BPM = 62;
const MAX_BPM = 180;
const GRID_HZ = 50;
const GRID_STEP_MS = 1000 / GRID_HZ; // 20ms uniform onset grid
const WINDOW_SECONDS = 9;
const BUFFER_SIZE = GRID_HZ * WINDOW_SECONDS; // 450 samples
const MIN_SAMPLES_FOR_ESTIMATE = Math.round(GRID_HZ * 2.2); // fast ~2.2s first check
const ESTIMATE_INTERVAL_UNLOCKED_MS = 320;
const ESTIMATE_INTERVAL_LOCKED_MS = 650;
const LOCAL_MEAN_RADIUS = 9; // ±180ms (360ms local baseline window)
const PRIOR_CENTER_BPM = 112;
const PRIOR_SIGMA_OCTAVES = 0.72;
// Consistent spectral-flux delta window (~16-20ms) across 60/120/144/240Hz monitors
const FLUX_STEP_MS = 16;

// 6 perceptual rhythmic frequency bands (Hz) & weights (sub-kick through acoustic strums/snare)
const BAND_EDGES_HZ: ReadonlyArray<readonly [number, number, number]> = [
  [35, 90, 2.2],
  [90, 180, 2.0],
  [180, 400, 1.5],
  [400, 1000, 1.1],
  [1000, 2500, 0.85],
  [2500, 6000, 0.6],
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function median(values: number[]): number {
  if (values.length === 0) return NEUTRAL_BPM;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function tempoPrior(bpm: number): number {
  const logDist = Math.log2(bpm / PRIOR_CENTER_BPM) / PRIOR_SIGMA_OCTAVES;
  return Math.exp(-0.5 * logDist * logDist);
}

interface CandidateReading {
  timeMs: number;
  bpm: number;
}

/**
 * Pure onset-autocorrelation BPM estimator (decoupled from Web Audio for deterministic testing).
 */
export class BpmEstimator {
  private readonly ring = new Float32Array(BUFFER_SIZE);
  private writeIndex = 0;
  private filled = 0;

  // Continuous-time linear interpolation state for alias-free 50 Hz resampling
  private prevInputTimeMs = Number.NaN;
  private prevInputFlux = 0;
  private nextGridTimeMs = Number.NaN;
  private lastEstimateMs = 0;

  private recentReadings: CandidateReading[] = [];
  private smoothedBpm = NEUTRAL_BPM;
  private locked = false;
  private confidence = 0;
  private smoothedEnergy = 0;
  private lastEnergyTimeMs = Number.NaN;

  reset(cachedBpm?: number): void {
    this.ring.fill(0);
    this.writeIndex = 0;
    this.filled = 0;
    this.prevInputTimeMs = Number.NaN;
    this.prevInputFlux = 0;
    this.nextGridTimeMs = Number.NaN;
    this.lastEstimateMs = 0;
    this.recentReadings = cachedBpm ? [{ timeMs: 0, bpm: cachedBpm }] : [];
    this.smoothedBpm = cachedBpm ?? NEUTRAL_BPM;
    this.locked = Boolean(cachedBpm);
    this.confidence = cachedBpm ? 0.6 : 0;
    this.smoothedEnergy = 0;
    this.lastEnergyTimeMs = Number.NaN;
  }

  /**
   * Push an onset strength sample (`flux >= 0`) and normalized low-band energy (`[0, 1]`)
   * at wall-clock timestamp `nowMs`.
   */
  push(nowMs: number, flux: number, rawEnergy: number): TempoTelemetry {
    // Smooth energy envelope with fast attack (~110ms) and gentle decay (~420ms)
    const dt = Number.isNaN(this.lastEnergyTimeMs)
      ? 16
      : clamp(nowMs - this.lastEnergyTimeMs, 1, 250);
    this.lastEnergyTimeMs = nowMs;
    const clampedEnergy = clamp(rawEnergy, 0, 1);
    const tau = clampedEnergy > this.smoothedEnergy ? 110 : 420;
    const alpha = 1 - Math.exp(-dt / tau);
    this.smoothedEnergy += (clampedEnergy - this.smoothedEnergy) * alpha;

    const cleanFlux = Math.max(0, flux);

    // Linearly resample incoming flux onto an exact 50 Hz grid (zero sawtooth aliasing)
    if (
      Number.isNaN(this.prevInputTimeMs) ||
      nowMs <= this.prevInputTimeMs ||
      nowMs - this.prevInputTimeMs > 600
    ) {
      this.prevInputTimeMs = nowMs;
      this.prevInputFlux = cleanFlux;
      this.nextGridTimeMs = nowMs + GRID_STEP_MS;
      this.writeSample(cleanFlux);
    } else {
      const span = nowMs - this.prevInputTimeMs;
      let emitted = 0;
      while (this.nextGridTimeMs <= nowMs && emitted < 10) {
        const frac = clamp((this.nextGridTimeMs - this.prevInputTimeMs) / span, 0, 1);
        const interp = this.prevInputFlux + (cleanFlux - this.prevInputFlux) * frac;
        this.writeSample(interp);
        this.nextGridTimeMs += GRID_STEP_MS;
        emitted += 1;
      }
      if (this.nextGridTimeMs <= nowMs) {
        this.nextGridTimeMs = nowMs + GRID_STEP_MS;
      }
      this.prevInputTimeMs = nowMs;
      this.prevInputFlux = cleanFlux;
    }

    const estimateInterval = this.locked
      ? ESTIMATE_INTERVAL_LOCKED_MS
      : ESTIMATE_INTERVAL_UNLOCKED_MS;
    if (
      this.filled >= MIN_SAMPLES_FOR_ESTIMATE &&
      nowMs - this.lastEstimateMs >= estimateInterval
    ) {
      this.lastEstimateMs = nowMs;
      this.runAutocorrelation(nowMs);
    }

    return this.getTelemetry();
  }

  /** Decay energy gently when audio is paused/silent while preserving a track's locked BPM */
  idle(nowMs: number): TempoTelemetry {
    const dt = Number.isNaN(this.lastEnergyTimeMs)
      ? 33
      : clamp(nowMs - this.lastEnergyTimeMs, 1, 250);
    this.lastEnergyTimeMs = nowMs;
    const alpha = 1 - Math.exp(-dt / 320);
    this.smoothedEnergy *= 1 - alpha;
    if (!this.locked) {
      this.confidence *= 1 - Math.min(1, dt / 4000);
    }
    return this.getTelemetry();
  }

  getTelemetry(): TempoTelemetry {
    if (!this.locked) {
      // Until BPM is detected, report neutral speedMultiplier=1 so the backdrop can cleanly
      // default to Speed 1 while still supplying smooth live energy.
      return {
        bpm: null,
        confidence: this.confidence,
        energy: this.smoothedEnergy,
        speedMultiplier: 1.0,
      };
    }
    const effectiveBpm = this.smoothedBpm;
    // Expressive musical speed curve: ~0.57x on 68 BPM ballads -> ~1.0x at 100 BPM -> ~2.0x+ on 155+ BPM tracks
    const bpmFactor = clamp(Math.pow(effectiveBpm / NEUTRAL_BPM, 1.45), 0.38, 2.45);
    // Quiet verses breathe calmly (~0.80x) while loud drum/chorus sections surge smoothly (~1.38x);
    // when live audio energy is 0 (e.g. before Web Audio attaches), blend softly around 0.95x.
    const energyMod =
      this.smoothedEnergy > 0.01 ? 0.80 + 0.58 * this.smoothedEnergy : 0.96;
    return {
      bpm: Math.round(this.smoothedBpm),
      confidence: this.confidence,
      energy: this.smoothedEnergy,
      speedMultiplier: clamp(bpmFactor * energyMod, 0.35, 2.9),
    };
  }

  /** Lock BPM immediately from an authoritative source (e.g. Rust Symphonia offline analysis) */
  setAuthoritativeBpm(bpm: number): void {
    const clean = clamp(Math.round(bpm), MIN_BPM, MAX_BPM);
    this.smoothedBpm = clean;
    this.locked = true;
    this.confidence = 1.0;
    this.recentReadings = [{ timeMs: performance.now(), bpm: clean }];
  }

  private writeSample(value: number): void {
    this.ring[this.writeIndex] = Math.max(0, value);
    this.writeIndex = (this.writeIndex + 1) % BUFFER_SIZE;
    if (this.filled < BUFFER_SIZE) {
      this.filled += 1;
    }
  }

  private runAutocorrelation(nowMs: number): void {
    const n = this.filled;
    const raw = new Float32Array(n);
    const start = (this.writeIndex - n + BUFFER_SIZE) % BUFFER_SIZE;
    for (let i = 0; i < n; i++) {
      raw[i] = this.ring[(start + i) % BUFFER_SIZE];
    }

    // 1. Local moving-average whitening: removes steady vocal/synth noise floors
    //    and verse/chorus loudness ramps, leaving clean rhythmic onset impulses.
    const prefix = new Float32Array(n + 1);
    for (let i = 0; i < n; i++) {
      prefix[i + 1] = prefix[i] + raw[i];
    }

    const whitened = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - LOCAL_MEAN_RADIUS);
      const hi = Math.min(n, i + LOCAL_MEAN_RADIUS + 1);
      const localMean = (prefix[hi] - prefix[lo]) / (hi - lo);
      whitened[i] = Math.max(0, raw[i] - localMean * 1.03);
    }

    // 2. Light 3-tap Gaussian smoothing [0.25, 0.5, 0.25] (±20ms) so real human-played
    //    drumming jitter aligns cleanly in autocorrelation without smearing beat spacing.
    const onset = new Float32Array(n);
    let onsetMean = 0;
    for (let i = 0; i < n; i++) {
      const prev = i > 0 ? whitened[i - 1] : whitened[i];
      const next = i + 1 < n ? whitened[i + 1] : whitened[i];
      const smoothed = 0.25 * prev + 0.5 * whitened[i] + 0.25 * next;
      onset[i] = smoothed;
      onsetMean += smoothed;
    }
    onsetMean /= n;

    // 3. Zero-mean & compute lag-0 energy for normalized Pearson autocorrelation
    let zeroLagEnergy = 0;
    for (let i = 0; i < n; i++) {
      const v = onset[i] - onsetMean;
      onset[i] = v;
      zeroLagEnergy += v * v;
    }
    const r0 = zeroLagEnergy / n;
    if (r0 < 1e-6) {
      if (!this.locked) this.confidence *= 0.85;
      return;
    }

    const lagMin = Math.max(6, Math.floor((GRID_HZ * 60) / MAX_BPM));
    const lagMax = Math.min(Math.floor(n / 2) - 2, Math.ceil((GRID_HZ * 60) / MIN_BPM));
    if (lagMax <= lagMin + 3) return;

    // 4. Normalized autocorrelation R[lag] / R[0] across 1x..3x lags
    const maxNeededLag = Math.min(n - 3, lagMax * 3 + 2);
    const acf = new Float32Array(maxNeededLag + 1);
    const acfStart = Math.max(4, Math.floor(lagMin * 0.5) - 1);
    for (let lag = acfStart; lag <= maxNeededLag; lag++) {
      let acc = 0;
      const limit = n - lag;
      for (let i = 0; i < limit; i++) {
        acc += onset[i] * onset[i + lag];
      }
      acf[lag] = acc / (limit * r0);
    }

    const peakNear = (center: number): number => {
      let best = 0;
      const lo = Math.max(acfStart, Math.floor(center) - 1);
      const hi = Math.min(maxNeededLag, Math.ceil(center) + 1);
      for (let k = lo; k <= hi; k++) {
        if (acf[k] > best) best = acf[k];
      }
      return best;
    };

    // 5. Symmetric 1x + 2x + 3x harmonic comb scoring (zero lagMin asymmetry)
    const scores = new Float32Array(lagMax + 1);
    let bestLag = lagMin;
    let bestScore = -Infinity;
    let scoreSum = 0;
    let scoreCount = 0;

    for (let lag = lagMin; lag <= lagMax; lag++) {
      const bpm = (GRID_HZ * 60) / lag;
      const r1 = Math.max(0, acf[lag]);
      const r2 = lag * 2 <= maxNeededLag ? peakNear(lag * 2) : 0;
      const r3 = lag * 3 <= maxNeededLag ? peakNear(lag * 3) : 0;
      const comb = 0.56 * r1 + 0.30 * r2 + 0.14 * r3;
      const score = comb * tempoPrior(bpm);
      scores[lag] = score;
      scoreSum += score;
      scoreCount += 1;

      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }

    if (scoreCount === 0 || bestScore <= 0) {
      if (!this.locked) this.confidence *= 0.85;
      return;
    }

    // 6. Periodicity check calibrated for real indie/acoustic/rock recordings
    const peakNormAcf = Math.max(0, acf[bestLag]);
    const scoreMean = scoreSum / scoreCount;
    let varSum = 0;
    for (let lag = lagMin; lag <= lagMax; lag++) {
      const d = scores[lag] - scoreMean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / scoreCount);
    const zScore = std > 1e-6 ? (bestScore - scoreMean) / std : 0;

    const bartlettFloor = Math.max(
      0.11,
      2.0 / Math.sqrt(Math.max(40, n - bestLag)),
    );
    const acfConf = clamp((peakNormAcf - bartlettFloor) / 0.25, 0, 1);
    const zConf = clamp((zScore - 1.95) / 1.85, 0, 1);
    const instantConfidence = Math.min(acfConf, zConf);

    if (instantConfidence < 0.16) {
      if (!this.locked) {
        this.confidence = this.confidence * 0.82 + instantConfidence * 0.18;
      }
      // Once locked for a track, quiet bridges/fills hold the locked BPM instead of blinking to "识别中"
      return;
    }

    // 7. Clean post-peak octave disambiguation
    let chosenLag = bestLag;
    const rawBpm = (GRID_HZ * 60) / chosenLag;

    if (rawBpm * 0.5 >= 65 && chosenLag * 2 <= lagMax) {
      const doubleAcf = peakNear(chosenLag * 2);
      if (doubleAcf > peakNormAcf * 1.5) {
        let bestDouble = chosenLag * 2;
        for (
          let k = Math.max(lagMin, chosenLag * 2 - 1);
          k <= Math.min(lagMax, chosenLag * 2 + 1);
          k++
        ) {
          if (acf[k] > acf[bestDouble]) bestDouble = k;
        }
        chosenLag = bestDouble;
      }
    } else if (rawBpm < 88 && rawBpm * 2 <= 176 && Math.round(chosenLag * 0.5) >= lagMin) {
      const halfCenter = chosenLag * 0.5;
      const halfAcf = peakNear(halfCenter);
      if (
        halfAcf >= peakNormAcf * 0.72 &&
        tempoPrior(rawBpm * 2) >= tempoPrior(rawBpm) * 0.85
      ) {
        let bestHalf = Math.round(halfCenter);
        for (
          let k = Math.max(lagMin, Math.floor(halfCenter) - 1);
          k <= Math.min(lagMax, Math.ceil(halfCenter) + 1);
          k++
        ) {
          if (acf[k] > acf[bestHalf]) bestHalf = k;
        }
        chosenLag = bestHalf;
      }
    }

    // 8. Parabolic interpolation around chosenLag on raw acf for sub-sample precision
    let refinedLag = chosenLag;
    if (chosenLag > lagMin && chosenLag < lagMax) {
      const yL = acf[chosenLag - 1];
      const yC = acf[chosenLag];
      const yR = acf[chosenLag + 1];
      const denom = yL - 2 * yC + yR;
      if (Math.abs(denom) > 1e-6) {
        const delta = clamp((0.5 * (yL - yR)) / denom, -0.5, 0.5);
        refinedLag = chosenLag + delta;
      }
    }

    let candidateBpm = clamp((GRID_HZ * 60) / refinedLag, MIN_BPM, MAX_BPM);

    // Gentle octave-continuity guard once locked
    if (this.locked) {
      const ratio = candidateBpm / this.smoothedBpm;
      if (ratio > 1.88 && ratio < 2.12 && candidateBpm * 0.5 >= MIN_BPM) {
        candidateBpm *= 0.5;
      } else if (ratio > 0.47 && ratio < 0.53 && candidateBpm * 2 <= MAX_BPM) {
        candidateBpm *= 2;
      }
    }

    this.recentReadings.push({ timeMs: nowMs, bpm: candidateBpm });
    if (this.recentReadings.length > 9) {
      this.recentReadings.shift();
    }

    const medBpm = median(this.recentReadings.map((r) => r.bpm));
    if (!this.locked) {
      this.smoothedBpm = medBpm;
      this.confidence = Math.max(this.confidence, instantConfidence);

      // Lock immediately on strong clear beats (>=0.48), OR as soon as two readings >=900ms apart agree within ±6%
      const hasTimedAgreement = this.recentReadings.some(
        (prev) =>
          nowMs - prev.timeMs >= 900 &&
          Math.abs(candidateBpm - prev.bpm) / Math.max(1, prev.bpm) <= 0.06,
      );
      if (instantConfidence >= 0.48 || hasTimedAgreement) {
        this.locked = true;
      }
    } else {
      // Calm, jitter-free refinement once locked
      this.smoothedBpm += (medBpm - this.smoothedBpm) * 0.25;
      this.confidence = this.confidence * 0.7 + instantConfidence * 0.3;
    }
  }
}

interface SharedAudioHub {
  ctx: AudioContext;
  analyser: AnalyserNode;
  attachedElements: WeakSet<HTMLAudioElement>;
  mediaElementCount: number;
}

interface AudioTap {
  ctx: AudioContext;
  analyser: AnalyserNode;
  floatBins: Float32Array<ArrayBuffer>;
  prevBands: Float32Array;
  fluxPeak: number;
  bassPeak: number;
  lastFluxTimeMs: number;
}

// Store the single shared AudioContext + AnalyserNode on globalThis so Vite HMR never
// calls `createMediaElementSource(audio)` twice and karaoke dual-stem mixing reuses
// the exact same AudioContext & AnalyserNode (keeping BPM sync live in karaoke mode).
const SHARED_HUB_KEY = "__encoreSharedAudioHub__";
let karaokeAudioPlaying = false;

export function setKaraokeAudioPlaying(playing: boolean): void {
  karaokeAudioPlaying = playing;
}

function getExistingSharedHub(): SharedAudioHub | null {
  const g = globalThis as Record<string, unknown>;
  const hub = g[SHARED_HUB_KEY] as SharedAudioHub | undefined;
  return hub ?? null;
}

function ensureSharedAudioHub(): SharedAudioHub | null {
  const existing = getExistingSharedHub();
  if (existing) return existing;

  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) return null;

  try {
    const ctx = new AudioCtx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    analyser.connect(ctx.destination);

    const ensureRunning = () => {
      if (ctx.state === "suspended" && karaokeAudioPlaying) {
        void ctx.resume().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", ensureRunning, { passive: true });

    const hub: SharedAudioHub = {
      ctx,
      analyser,
      attachedElements: new WeakSet<HTMLAudioElement>(),
      mediaElementCount: 0,
    };
    (globalThis as Record<string, unknown>)[SHARED_HUB_KEY] = hub;
    return hub;
  } catch (err) {
    console.warn("[audio-tempo] Web Audio context unavailable:", err);
    return null;
  }
}

/**
 * Acquire the shared AudioContext + AnalyserNode without attaching `<audio>` to
 * Web Audio (so turning karaoke off returns to 100% native `<audio>` passthrough
 * whenever BPM sync hasn't tapped `<audio>`).
 */
export function acquireSharedAudioContext(): {
  ctx: AudioContext;
  analyser: AnalyserNode;
} | null {
  const hub = ensureSharedAudioHub();
  if (!hub) return null;
  return { ctx: hub.ctx, analyser: hub.analyser };
}

/**
 * Suspend the shared AudioContext when karaoke is inactive and no `<audio>` element
 * is routed through it, keeping idle Web Audio CPU at 0%.
 */
export function suspendSharedAudioContextIfIdle(): void {
  const hub = getExistingSharedHub();
  if (!hub || karaokeAudioPlaying || hub.mediaElementCount > 0) return;
  if (hub.ctx.state === "running") {
    void hub.ctx.suspend().catch(() => {});
  }
}

const audioTaps = new WeakMap<HTMLAudioElement, AudioTap>();
const trackBpmCache = new Map<number, number>();
const MAX_TRACK_BPM_CACHE = 120;

export function getCachedTrackBpm(trackId: number): number | null {
  return trackBpmCache.get(trackId) ?? null;
}

export function setCachedTrackBpm(trackId: number, bpm: number): void {
  rememberTrackBpm(trackId, Math.round(bpm));
}

function rememberTrackBpm(trackId: number, bpm: number): void {
  if (trackBpmCache.size >= MAX_TRACK_BPM_CACHE && !trackBpmCache.has(trackId)) {
    const oldest = trackBpmCache.keys().next().value;
    if (oldest !== undefined) trackBpmCache.delete(oldest);
  }
  trackBpmCache.set(trackId, bpm);
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  return ctor ?? null;
}

function attachAudioTap(audio: HTMLAudioElement): AudioTap | null {
  const existing = audioTaps.get(audio);
  if (existing) {
    if (existing.ctx.state === "suspended" && (!audio.paused || karaokeAudioPlaying)) {
      void existing.ctx.resume().catch(() => {});
    }
    return existing;
  }

  const hub = ensureSharedAudioHub();
  if (!hub) return null;

  if (!hub.attachedElements.has(audio)) {
    try {
      const source = hub.ctx.createMediaElementSource(audio);
      source.connect(hub.analyser);
      hub.attachedElements.add(audio);
      hub.mediaElementCount += 1;

      const ensureRunning = () => {
        if (hub.ctx.state === "suspended") {
          void hub.ctx.resume().catch(() => {});
        }
      };
      audio.addEventListener("play", ensureRunning);
      audio.addEventListener("playing", ensureRunning);
      window.addEventListener("pointerdown", ensureRunning, { passive: true });
      if (!audio.paused) {
        ensureRunning();
      }
    } catch (err) {
      console.warn("[audio-tempo] Web Audio tap unavailable:", err);
      return null;
    }
  } else if (hub.ctx.state === "suspended" && (!audio.paused || karaokeAudioPlaying)) {
    void hub.ctx.resume().catch(() => {});
  }

  const binCount = hub.analyser.frequencyBinCount;
  const tap: AudioTap = {
    ctx: hub.ctx,
    analyser: hub.analyser,
    floatBins: new Float32Array(new ArrayBuffer(binCount * 4)),
    prevBands: new Float32Array(BAND_EDGES_HZ.length),
    fluxPeak: 0.04,
    bassPeak: 0.08,
    lastFluxTimeMs: 0,
  };
  audioTaps.set(audio, tap);
  return tap;
}

/**
 * Compute scale-invariant 6-band `power^0.25` onset flux & low-band energy
 * from an unclipped `getFloatFrequencyData()` dB spectrum.
 */
export function computeSixBandFlux(
  floatBins: Float32Array,
  prevBands: Float32Array,
  sampleRate: number,
  fftSize: number,
): { rawFlux: number; rawBass: number; hasSignal: boolean } {
  const hzPerBin = sampleRate / fftSize;
  const maxBin = floatBins.length - 1;

  let weightedFlux = 0;
  let weightSum = 0;
  let bassEnergy = 0;
  let maxDb = -Infinity;

  for (let b = 0; b < BAND_EDGES_HZ.length; b++) {
    const [loHz, hiHz, weight] = BAND_EDGES_HZ[b];
    const i0 = Math.max(1, Math.floor(loHz / hzPerBin));
    const i1 = Math.min(maxBin, Math.ceil(hiHz / hzPerBin));
    if (i1 < i0) continue;

    let powerSum = 0;
    for (let i = i0; i <= i1; i++) {
      const db = floatBins[i];
      if (db > maxDb) maxDb = db;
      if (db > -92 && Number.isFinite(db)) {
        powerSum += Math.pow(10, db / 10);
      }
    }

    const meanPower = powerSum / (i1 - i0 + 1);
    // power^0.25 (= amplitude^0.5) is perceptually balanced AND scale-invariant to `<audio>.volume`
    const bandLevel = Math.pow(meanPower, 0.25);
    const diff = bandLevel - prevBands[b];
    prevBands[b] = bandLevel;

    if (diff > 0) {
      weightedFlux += diff * weight;
    }
    weightSum += weight;

    if (b <= 2) {
      bassEnergy += bandLevel * (b === 0 ? 0.45 : b === 1 ? 0.35 : 0.2);
    }
  }

  return {
    rawFlux: weightedFlux / Math.max(1, weightSum),
    rawBass: bassEnergy,
    hasSignal: maxDb > -82,
  };
}

/**
 * Live audio-element tempo monitor combining unclipped 6-band spectral flux
 * with `BpmEstimator`.
 */
export class LiveAudioTempoMonitor {
  private readonly estimator = new BpmEstimator();
  private lastTrackId: number | null = null;
  private nativeFluxPeak = 0.04;
  private nativeEnergyPeak = 0.08;

  reset(trackId?: number): void {
    const cached = trackId !== undefined ? trackBpmCache.get(trackId) : undefined;
    this.estimator.reset(cached);
    this.nativeFluxPeak = 0.04;
    this.nativeEnergyPeak = 0.08;
    if (trackId !== undefined) {
      this.lastTrackId = trackId;
    }
  }

  /** Inject an authoritative BPM from Rust offline analysis (locks instantaneously) */
  setKnownBpm(trackId: number, bpm: number): TempoTelemetry {
    if (this.lastTrackId !== trackId) {
      this.nativeFluxPeak = 0.04;
      this.nativeEnergyPeak = 0.08;
    }
    rememberTrackBpm(trackId, Math.round(bpm));
    this.lastTrackId = trackId;
    this.estimator.setAuthoritativeBpm(bpm);
    return this.estimator.getTelemetry();
  }

  /**
   * Consume a native engine spectrum frame without touching Web Audio.
   * Native energy is already normalized low-band RMS, while flux keeps the
   * raw scale emitted by `DspMeter`, so both peaks adapt independently.
   */
  pushNativeSpectrum(
    trackId: number,
    energy: number,
    flux: number,
    nowMs = performance.now(),
  ): TempoTelemetry {
    if (this.lastTrackId !== trackId) {
      this.lastTrackId = trackId;
      this.estimator.reset(trackBpmCache.get(trackId));
      this.nativeFluxPeak = 0.04;
      this.nativeEnergyPeak = 0.08;
    }

    const safeEnergy = Number.isFinite(energy) ? Math.max(0, energy) : 0;
    const safeFlux = Number.isFinite(flux) ? Math.max(0, flux) : 0;
    if (safeEnergy < 1e-4 && safeFlux < 1e-5) {
      return this.estimator.idle(nowMs);
    }

    this.nativeFluxPeak = Math.max(safeFlux, this.nativeFluxPeak * 0.996, 1e-5);
    this.nativeEnergyPeak = Math.max(
      safeEnergy,
      this.nativeEnergyPeak * 0.996,
      1e-4,
    );

    const normFlux = clamp(safeFlux / this.nativeFluxPeak, 0, 2.0);
    const normEnergy = clamp(
      (safeEnergy / this.nativeEnergyPeak) * 0.72 + normFlux * 0.28,
      0,
      1,
    );

    const telemetry = this.estimator.push(nowMs, normFlux, normEnergy);
    if (telemetry.bpm !== null) {
      rememberTrackBpm(trackId, telemetry.bpm);
    }
    return telemetry;
  }

  /** Decay energy while preserving any BPM already locked for the track. */
  idle(trackId: number, nowMs = performance.now()): TempoTelemetry {
    if (this.lastTrackId !== trackId) {
      this.lastTrackId = trackId;
      this.estimator.reset(trackBpmCache.get(trackId));
      this.nativeFluxPeak = 0.04;
      this.nativeEnergyPeak = 0.08;
    }
    return this.estimator.idle(nowMs);
  }

  sample(
    audio: HTMLAudioElement | null,
    trackId: number,
    nowMs = performance.now(),
  ): TempoTelemetry {
    if (this.lastTrackId !== trackId) {
      this.lastTrackId = trackId;
      this.estimator.reset(trackBpmCache.get(trackId));
    }

    if (
      !karaokeAudioPlaying &&
      (!audio ||
        audio.paused ||
        audio.muted ||
        audio.volume < 0.005 ||
        audio.readyState < 2)
    ) {
      return this.estimator.idle(nowMs);
    }

    const tap = audio ? attachAudioTap(audio) : null;
    if (!tap || tap.ctx.state !== "running") {
      return this.estimator.idle(nowMs);
    }

    // Keep flux frame spacing consistent (~16-20ms) on high-refresh-rate monitors
    if (tap.lastFluxTimeMs > 0 && nowMs - tap.lastFluxTimeMs < FLUX_STEP_MS) {
      return this.estimator.getTelemetry();
    }
    tap.lastFluxTimeMs = nowMs;

    tap.analyser.getFloatFrequencyData(tap.floatBins);
    const { rawFlux, rawBass, hasSignal } = computeSixBandFlux(
      tap.floatBins,
      tap.prevBands,
      tap.ctx.sampleRate || 48000,
      tap.analyser.fftSize,
    );

    if (!hasSignal) {
      return this.estimator.idle(nowMs);
    }

    // Gentle adaptive gain control so quiet acoustic tracks & loud mastered tracks normalize cleanly
    tap.fluxPeak = Math.max(rawFlux, tap.fluxPeak * 0.996, 1e-4);
    tap.bassPeak = Math.max(rawBass, tap.bassPeak * 0.996, 1e-4);

    const normFlux = clamp(rawFlux / tap.fluxPeak, 0, 2.0);
    const normEnergy = clamp((rawBass / tap.bassPeak) * 0.72 + normFlux * 0.28, 0, 1);

    const telemetry = this.estimator.push(nowMs, normFlux, normEnergy);
    if (telemetry.bpm !== null) {
      rememberTrackBpm(trackId, telemetry.bpm);
    }
    return telemetry;
  }
}
