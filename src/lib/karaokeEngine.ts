import {
  acquireSharedAudioContext,
  setKaraokeAudioPlaying,
  suspendSharedAudioContextIfIdle,
} from "./audioTempo";

const START_LEAD_SEC = 0.012;
const GAIN_SMOOTH_TAU = 0.015;
const MAX_CACHED_STEMS = 2;

interface DecodedStemPair {
  inst: AudioBuffer;
  vocal: AudioBuffer;
  duration: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Fast-path zero-IPC decoder for standard 16-bit stereo PCM WAV files written by Encore.
 * Avoids Chromium's `decodeAudioData` IPC copy and slow synchronous 44.1kHz -> 48kHz
 * offline resampling, decoding a 50 MB stereo WAV in ~15 ms instead of ~500 ms.
 * Returns `null` if the buffer is not a standard 16-bit stereo PCM WAV (caller falls back
 * to `ctx.decodeAudioData`).
 */
function decodePcm16WavFast(
  ctx: AudioContext,
  buf: ArrayBuffer,
): AudioBuffer | null {
  if (buf.byteLength < 44) return null;
  const view = new DataView(buf);
  // "RIFF" (0x52494646) and "WAVE" (0x57415645)
  if (view.getUint32(0, false) !== 0x52494646) return null;
  if (view.getUint32(8, false) !== 0x57415645) return null;

  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.byteLength) {
    const chunkId = view.getUint32(offset, false);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (bodyStart + chunkSize > buf.byteLength) break;

    if (chunkId === 0x666d7420 && chunkSize >= 16) {
      // "fmt "
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === 0x64617461) {
      // "data"
      dataOffset = bodyStart;
      dataSize = chunkSize;
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize & 1);
  }

  if (
    audioFormat !== 1 ||
    numChannels !== 2 ||
    bitsPerSample !== 16 ||
    sampleRate < 8000 ||
    sampleRate > 192000 ||
    dataOffset < 0 ||
    (dataOffset & 1) !== 0 ||
    dataSize < 4
  ) {
    return null;
  }

  const frames = Math.floor(dataSize / 4);
  const pcm = new Int16Array(buf, dataOffset, frames * 2);
  const audioBuf = ctx.createBuffer(2, frames, sampleRate);
  const ch0 = audioBuf.getChannelData(0);
  const ch1 = audioBuf.getChannelData(1);
  const scale = 1 / 32768;

  for (let i = 0, j = 0; i < frames; i++, j += 2) {
    ch0[i] = pcm[j] * scale;
    ch1[i] = pcm[j + 1] * scale;
  }
  return audioBuf;
}

async function decodeWavBuffer(
  ctx: AudioContext,
  buf: ArrayBuffer,
): Promise<AudioBuffer> {
  const fast = decodePcm16WavFast(ctx, buf);
  if (fast) return fast;
  return ctx.decodeAudioData(buf);
}

/**
 * Sample-accurate Web Audio dual-stem mixer for Apple Music Sing-style karaoke.
 *
 * Plays two aligned AudioBuffers (`instrumental` + `vocal`) off the single shared
 * `AudioContext` clock created/reused with `audioTempo.ts`, routing through the
 * shared `AnalyserNode` so dynamic background BPM sync stays alive while karaoke
 * is active. Completely idle and holds zero AudioBuffers when karaoke is turned off.
 */
export class KaraokeMixerEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private instBuffer: AudioBuffer | null = null;
  private vocalBuffer: AudioBuffer | null = null;
  private instSource: AudioBufferSourceNode | null = null;
  private vocalSource: AudioBufferSourceNode | null = null;
  private instGain: GainNode | null = null;
  private vocalGain: GainNode | null = null;
  private masterGain: GainNode | null = null;

  /** Small 2-track in-memory LRU kept ONLY while karaoke mode stays enabled */
  private stemCache = new Map<string, DecodedStemPair>();

  private loadedStemKey: string | null = null;
  private durationSec = 0;
  private playing = false;
  private anchorCtxTime = 0;
  private anchorOffset = 0;
  private pausedOffset = 0;
  private playbackToken = 0;

  private vocalLevel = 0.2;
  private masterVolume = 1;
  private masterMuted = false;

  get stemKey(): string | null {
    return this.loadedStemKey;
  }

  get duration(): number {
    return this.durationSec;
  }

  isLoaded(stemKey?: string): boolean {
    if (!this.instBuffer || !this.vocalBuffer || !this.ctx) return false;
    return stemKey === undefined ? true : this.loadedStemKey === stemKey;
  }

  hasCached(stemKey: string): boolean {
    return this.isLoaded(stemKey) || this.stemCache.has(stemKey);
  }

  isPlaying(): boolean {
    return this.playing;
  }

  async load(
    stemKey: string,
    instUrl: string,
    vocalUrl: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.isLoaded(stemKey)) return;

    const shared = acquireSharedAudioContext();
    if (!shared) {
      throw new Error("当前环境不支持 Web Audio 混音");
    }

    // Instant in-memory LRU hit (<1ms) when switching back to a recently sung track
    const cached = this.stemCache.get(stemKey);
    if (cached) {
      this.stemCache.delete(stemKey);
      this.stemCache.set(stemKey, cached);
      this.bindPair(stemKey, cached, shared.ctx, shared.analyser);
      return;
    }

    const [instResp, vocalResp] = await Promise.all([
      fetch(instUrl, { signal }),
      fetch(vocalUrl, { signal }),
    ]);

    if (!instResp.ok || !vocalResp.ok) {
      throw new Error("读取双轨伴奏缓存失败");
    }

    const [instBytes, vocalBytes] = await Promise.all([
      instResp.arrayBuffer(),
      vocalResp.arrayBuffer(),
    ]);
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const [instBuf, vocalBuf] = await Promise.all([
      decodeWavBuffer(shared.ctx, instBytes),
      decodeWavBuffer(shared.ctx, vocalBytes),
    ]);
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const pair: DecodedStemPair = {
      inst: instBuf,
      vocal: vocalBuf,
      duration: Math.min(instBuf.duration, vocalBuf.duration),
    };
    this.rememberStemPair(stemKey, pair);
    this.bindPair(stemKey, pair, shared.ctx, shared.analyser);
  }

  private rememberStemPair(stemKey: string, pair: DecodedStemPair): void {
    this.stemCache.delete(stemKey);
    this.stemCache.set(stemKey, pair);
    while (this.stemCache.size > MAX_CACHED_STEMS) {
      const oldest = this.stemCache.keys().next().value;
      if (oldest === undefined) break;
      this.stemCache.delete(oldest);
    }
  }

  private bindPair(
    stemKey: string,
    pair: DecodedStemPair,
    ctx: AudioContext,
    analyser: AnalyserNode,
  ): void {
    this.stopSourcesImmediate();
    this.ctx = ctx;
    this.analyser = analyser;
    this.instBuffer = pair.inst;
    this.vocalBuffer = pair.vocal;
    this.loadedStemKey = stemKey;
    this.durationSec = pair.duration;
    this.pausedOffset = 0;
    this.anchorOffset = 0;
    this.playing = false;
    this.ensureGainGraph();
  }

  private ensureGainGraph(): void {
    if (!this.ctx || !this.analyser) return;
    if (!this.masterGain) {
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.effectiveMasterGain();
      this.masterGain.connect(this.analyser);
    }
    if (!this.instGain) {
      this.instGain = this.ctx.createGain();
      this.instGain.gain.value = 1.0;
      this.instGain.connect(this.masterGain);
    }
    if (!this.vocalGain) {
      this.vocalGain = this.ctx.createGain();
      this.vocalGain.gain.value = this.vocalLevel;
      this.vocalGain.connect(this.masterGain);
    }
  }

  private effectiveMasterGain(): number {
    return this.masterMuted ? 0 : clamp(this.masterVolume, 0, 1);
  }

  private stopSourcesImmediate(): void {
    this.playbackToken += 1;
    if (this.instSource) {
      this.instSource.onended = null;
      try {
        this.instSource.stop();
      } catch {
        // Ignore already-stopped source
      }
      try {
        this.instSource.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.instSource = null;
    }
    if (this.vocalSource) {
      this.vocalSource.onended = null;
      try {
        this.vocalSource.stop();
      } catch {
        // Ignore already-stopped source
      }
      try {
        this.vocalSource.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.vocalSource = null;
    }
  }

  private stopSourcesWithFade(fadeSec: number): void {
    const oldInst = this.instSource;
    const oldVocal = this.vocalSource;
    this.instSource = null;
    this.vocalSource = null;
    this.playbackToken += 1;

    if (!oldInst && !oldVocal) return;
    if (oldInst) oldInst.onended = null;
    if (oldVocal) oldVocal.onended = null;

    const ctx = this.ctx;
    if (!ctx || fadeSec <= 0) {
      for (const node of [oldInst, oldVocal]) {
        if (!node) continue;
        try {
          node.stop();
        } catch {
          // Ignore
        }
        try {
          node.disconnect();
        } catch {
          // Ignore
        }
      }
      return;
    }

    const stopAt = ctx.currentTime + fadeSec + 0.005;
    for (const node of [oldInst, oldVocal]) {
      if (!node) continue;
      try {
        node.stop(stopAt);
      } catch {
        // Ignore
      }
    }
  }

  playFrom(
    offsetSec: number,
    fadeInSec = 0.025,
    onEnded?: () => void,
  ): void {
    if (!this.ctx || !this.instBuffer || !this.vocalBuffer) return;
    this.ensureGainGraph();
    if (!this.instGain || !this.vocalGain || !this.masterGain) return;

    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }

    this.stopSourcesImmediate();

    const maxStart = Math.max(0, this.durationSec - 0.02);
    const offset = clamp(Number.isFinite(offsetSec) ? offsetSec : 0, 0, maxStart);
    const t0 = this.ctx.currentTime + START_LEAD_SEC;
    const token = this.playbackToken;

    const inst = this.ctx.createBufferSource();
    const vocal = this.ctx.createBufferSource();
    inst.buffer = this.instBuffer;
    vocal.buffer = this.vocalBuffer;
    inst.connect(this.instGain);
    vocal.connect(this.vocalGain);

    // Smooth click-free entry ramp on masterGain
    const targetMaster = this.effectiveMasterGain();
    const g = this.masterGain.gain;
    g.cancelScheduledValues(this.ctx.currentTime);
    if (fadeInSec > 0 && targetMaster > 0) {
      g.setValueAtTime(0, this.ctx.currentTime);
      g.setValueAtTime(0, t0);
      g.linearRampToValueAtTime(targetMaster, t0 + fadeInSec);
    } else {
      g.setValueAtTime(targetMaster, t0);
    }

    this.vocalGain.gain.cancelScheduledValues(this.ctx.currentTime);
    this.vocalGain.gain.setValueAtTime(this.vocalLevel, this.ctx.currentTime);

    // Start both stems on the exact same AudioContext timestamp for 0-sample offset
    inst.start(t0, offset);
    vocal.start(t0, offset);

    inst.onended = () => {
      if (token !== this.playbackToken || !this.playing) return;
      this.playing = false;
      this.pausedOffset = this.durationSec;
      this.instSource = null;
      this.vocalSource = null;
      setKaraokeAudioPlaying(false);
      onEnded?.();
    };

    this.instSource = inst;
    this.vocalSource = vocal;
    this.anchorCtxTime = t0;
    this.anchorOffset = offset;
    this.pausedOffset = offset;
    this.playing = true;
    setKaraokeAudioPlaying(true);
  }

  pause(fadeOutSec = 0.015): void {
    if (!this.playing) return;
    const current = this.getCurrentTime();
    if (current !== null) {
      this.pausedOffset = current;
    }
    this.playing = false;
    setKaraokeAudioPlaying(false);

    if (this.ctx && this.masterGain && fadeOutSec > 0) {
      const now = this.ctx.currentTime;
      const g = this.masterGain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + fadeOutSec);
      this.stopSourcesWithFade(fadeOutSec);
    } else {
      this.stopSourcesImmediate();
    }
    suspendSharedAudioContextIfIdle();
  }

  seek(offsetSec: number, isPlaying: boolean, onEnded?: () => void): void {
    if (!this.isLoaded()) return;
    const clamped = clamp(
      Number.isFinite(offsetSec) ? offsetSec : 0,
      0,
      this.durationSec,
    );
    this.pausedOffset = clamped;
    if (isPlaying) {
      this.playFrom(clamped, 0.015, onEnded);
    } else {
      this.stopSourcesImmediate();
      this.playing = false;
      setKaraokeAudioPlaying(false);
    }
  }

  setVocalLevel(level: number): void {
    this.vocalLevel = clamp(level, 0, 1);
    if (this.ctx && this.vocalGain) {
      this.vocalGain.gain.setTargetAtTime(
        this.vocalLevel,
        this.ctx.currentTime,
        GAIN_SMOOTH_TAU,
      );
    }
  }

  setMasterVolume(volume: number, muted: boolean): void {
    this.masterVolume = clamp(volume, 0, 1);
    this.masterMuted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        this.effectiveMasterGain(),
        this.ctx.currentTime,
        GAIN_SMOOTH_TAU,
      );
    }
  }

  getCurrentTime(): number | null {
    if (!this.isLoaded() || !this.ctx) return null;
    if (!this.playing) {
      return this.pausedOffset;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.anchorCtxTime);
    return clamp(this.anchorOffset + elapsed, 0, this.durationSec);
  }

  /** Stop active playback on track change while keeping the 2-track karaoke LRU warm */
  detachCurrent(): void {
    this.stopSourcesImmediate();
    this.playing = false;
    setKaraokeAudioPlaying(false);
    this.instBuffer = null;
    this.vocalBuffer = null;
    this.loadedStemKey = null;
    this.durationSec = 0;
    this.anchorOffset = 0;
    this.pausedOffset = 0;
  }

  /** Full teardown when karaoke is turned off: releases all AudioBuffers and suspends idle ctx */
  unload(clearCache = true): void {
    this.detachCurrent();
    for (const gain of [this.instGain, this.vocalGain, this.masterGain]) {
      if (!gain) continue;
      try {
        gain.disconnect();
      } catch {
        // Ignore
      }
    }
    this.instGain = null;
    this.vocalGain = null;
    this.masterGain = null;
    if (clearCache) {
      this.stemCache.clear();
    }
    suspendSharedAudioContextIfIdle();
  }
}
