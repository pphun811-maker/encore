/// Streaming 32-tap, 256-phase Kaiser-windowed polyphase sinc resampler for stereo `f32` audio.
///
/// Key gapless invariants:
/// - `src_rate == dst_rate`: zero-copy passthrough.
/// - Same source sample rate across consecutive tracks (`Track A.sr == Track B.sr != dst_rate`):
///   do NOT call `reset()` or `flush()` — feed Track B immediately into the same instance so the
///   32-tap kernel and exact rational phase span the track boundary seamlessly.
/// - Cross-sample-rate transition (`Track A.sr != Track B.sr`): call `flush(&mut out)` to drain
///   Track A's group delay, then instantiate a new resampler for Track B.
pub struct StreamingSincResampler {
    src_rate: u32,
    dst_rate: u32,
    passthrough: bool,
    /// Exact rational step = `step_num / step_den` = `src_rate / dst_rate` (zero phase drift).
    step_num: u64,
    step_den: u64,
    /// Fractional numerator in `0..step_den`.
    rem_num: u64,
    /// Integer start index in `history` for the next 32-tap window.
    base_idx: usize,
    /// Precomputed normalized polyphase LUT: `(NUM_PHASES + 1) * TAPS` floats (~32 KB).
    lut: Vec<f32>,
    /// Sliding stereo input history (starts with `HALF_TAPS - 1` zero frames for zero-phase alignment).
    history: Vec<[f32; 2]>,
    flushed: bool,
}

const HALF_TAPS: usize = 16;
const TAPS: usize = HALF_TAPS * 2; // 32
const NUM_PHASES: usize = 256;
/// Kaiser beta = 8.0 yields >80 dB stopband attenuation with clean passband response.
const KAISER_BETA: f64 = 8.0;

impl StreamingSincResampler {
    pub fn new(src_rate: u32, dst_rate: u32) -> Self {
        let src_rate = src_rate.max(1);
        let dst_rate = dst_rate.max(1);
        let passthrough = src_rate == dst_rate;

        let g = gcd_u64(src_rate as u64, dst_rate as u64);
        let step_num = src_rate as u64 / g;
        let step_den = dst_rate as u64 / g;

        let lut = if passthrough {
            Vec::new()
        } else {
            build_kaiser_sinc_lut(src_rate, dst_rate)
        };

        let history = if passthrough {
            Vec::new()
        } else {
            let mut h = Vec::with_capacity(4096);
            h.resize(HALF_TAPS - 1, [0.0f32; 2]);
            h
        };

        Self {
            src_rate,
            dst_rate,
            passthrough,
            step_num,
            step_den,
            rem_num: 0,
            base_idx: 0,
            lut,
            history,
            flushed: false,
        }
    }

    #[inline]
    pub fn src_rate(&self) -> u32 {
        self.src_rate
    }

    #[inline]
    pub fn dst_rate(&self) -> u32 {
        self.dst_rate
    }

    #[inline]
    pub fn is_passthrough(&self) -> bool {
        self.passthrough
    }

    /// Estimates how many output frames remain buffered in the resampler's lookahead history
    /// for samples already fed into `process()`. Used to place same-rate gapless boundary
    /// markers accurately without flushing the filter.
    #[inline]
    pub fn pending_output_frames(&self) -> u64 {
        if self.passthrough {
            return 0;
        }
        let rem_src = self
            .history
            .len()
            .saturating_sub(self.base_idx)
            .saturating_sub(HALF_TAPS - 1) as u64;
        if rem_src == 0 {
            0
        } else {
            ((rem_src * self.step_den) + (self.step_num / 2)) / self.step_num
        }
    }

    /// Resets filter history and phase for a discontinuous operation (e.g., manual Seek).
    /// Do NOT call this on gapless same-rate track boundaries.
    pub fn reset(&mut self) {
        self.rem_num = 0;
        self.base_idx = 0;
        self.flushed = false;
        if !self.passthrough {
            self.history.clear();
            self.history.resize(HALF_TAPS - 1, [0.0f32; 2]);
        }
    }

    /// Feeds input stereo frames at `src_rate` and appends all currently computable output frames
    /// at `dst_rate` to `out`.
    pub fn process(&mut self, input: &[[f32; 2]], out: &mut Vec<[f32; 2]>) {
        if input.is_empty() {
            return;
        }
        if self.passthrough {
            out.extend_from_slice(input);
            return;
        }

        if self.flushed {
            self.reset();
        }

        self.history.extend_from_slice(input);
        self.drain_computable(out);
    }

    /// Flushes remaining group delay (`HALF_TAPS` frames) when ending a stream or switching to
    /// a different source sample rate.
    pub fn flush(&mut self, out: &mut Vec<[f32; 2]>) {
        if self.passthrough || self.flushed {
            return;
        }
        self.flushed = true;
        self.history
            .resize(self.history.len() + HALF_TAPS, [0.0f32; 2]);
        self.drain_computable(out);
    }

    fn drain_computable(&mut self, out: &mut Vec<[f32; 2]>) {
        let hist_len = self.history.len();
        if self.base_idx + TAPS > hist_len {
            return;
        }

        let avail_src = hist_len - TAPS - self.base_idx + 1;
        let est_out = ((avail_src as u64 * self.step_den) / self.step_num + 2) as usize;
        out.reserve(est_out);

        let inv_step_den = 1.0f64 / self.step_den as f64;
        let lut = &self.lut;
        let history = &self.history;

        let mut base = self.base_idx;
        let mut rem = self.rem_num;

        while base + TAPS <= hist_len {
            let frac = rem as f64 * inv_step_den;
            let scaled = frac * NUM_PHASES as f64;
            let p0 = (scaled as usize).min(NUM_PHASES - 1);
            let alpha = (scaled - p0 as f64) as f32;

            let row0 = &lut[p0 * TAPS..(p0 + 1) * TAPS];
            let row1 = &lut[(p0 + 1) * TAPS..(p0 + 2) * TAPS];
            let window = &history[base..base + TAPS];

            let mut acc_l = 0.0f32;
            let mut acc_r = 0.0f32;

            if alpha == 0.0 {
                for j in 0..TAPS {
                    let w = row0[j];
                    let s = window[j];
                    acc_l += s[0] * w;
                    acc_r += s[1] * w;
                }
            } else {
                for j in 0..TAPS {
                    let w = row0[j] + (row1[j] - row0[j]) * alpha;
                    let s = window[j];
                    acc_l += s[0] * w;
                    acc_r += s[1] * w;
                }
            }

            out.push([acc_l, acc_r]);

            let next_num = rem + self.step_num;
            base += (next_num / self.step_den) as usize;
            rem = next_num % self.step_den;
        }

        // Discard fully consumed prefix so `history` stays bounded to `< TAPS` tail frames.
        let consume = base.min(self.history.len());
        if consume > 0 {
            self.history.drain(..consume);
            base -= consume;
        }

        self.base_idx = base;
        self.rem_num = rem;
    }
}

fn build_kaiser_sinc_lut(src_rate: u32, dst_rate: u32) -> Vec<f32> {
    let ratio = dst_rate as f64 / src_rate as f64;
    // Anti-aliasing low-pass cutoff when downsampling; gentle margin below Nyquist when upsampling.
    let cutoff = ratio.min(1.0) * 0.94;
    let half_taps_f = HALF_TAPS as f64;
    let inv_i0_beta = 1.0 / bessel_i0(KAISER_BETA);

    let mut lut = vec![0.0f32; (NUM_PHASES + 1) * TAPS];
    for p in 0..=NUM_PHASES {
        let frac = p as f64 / NUM_PHASES as f64;
        let row = &mut lut[p * TAPS..(p + 1) * TAPS];
        let mut tmp = [0.0f64; TAPS];
        let mut sum = 0.0f64;

        for (j, slot) in tmp.iter_mut().enumerate() {
            let k = j as isize - (HALF_TAPS as isize - 1);
            let x = frac - k as f64;
            let norm = x / half_taps_f;
            if norm.abs() >= 1.0 {
                *slot = 0.0;
                continue;
            }
            let arg = KAISER_BETA * (1.0 - norm * norm).max(0.0).sqrt();
            let win = bessel_i0(arg) * inv_i0_beta;
            let sx = std::f64::consts::PI * cutoff * x;
            let sinc = if sx.abs() < 1e-12 {
                cutoff
            } else {
                sx.sin() / (std::f64::consts::PI * x)
            };
            let w = sinc * win;
            *slot = w;
            sum += w;
        }

        let inv_sum = if sum.abs() > 1e-12 { 1.0 / sum } else { 1.0 };
        for (dst, &src) in row.iter_mut().zip(tmp.iter()) {
            *dst = (src * inv_sum) as f32;
        }
    }
    lut
}

fn bessel_i0(x: f64) -> f64 {
    let half_x_sq = 0.25 * x * x;
    let mut sum = 1.0f64;
    let mut term = 1.0f64;
    for k in 1..40 {
        term *= half_x_sq / ((k * k) as f64);
        sum += term;
        if term < 1e-16 * sum {
            break;
        }
    }
    sum
}

fn gcd_u64(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a.max(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    fn generate_sine(sr: u32, freq: f64, frames: usize, start_frame: usize) -> Vec<[f32; 2]> {
        (0..frames)
            .map(|i| {
                let t = (start_frame + i) as f64 / sr as f64;
                let s = (TAU * freq * t).sin() as f32 * 0.8;
                [s, (TAU * (freq * 1.5) * t).cos() as f32 * 0.6]
            })
            .collect()
    }

    #[test]
    fn test_streaming_resampler_continuous_across_tracks() {
        let src_sr = 44_100;
        let dst_sr = 48_000;
        let total = 44_100; // 1.0 s
        let split_at = 21_317; // Non-zero-crossing, non-power-of-two cut point

        let full = generate_sine(src_sr, 440.0, total, 0);

        // Reference: resample the entire unsplit sine in one go.
        let mut ref_rs = StreamingSincResampler::new(src_sr, dst_sr);
        let mut ref_out = Vec::new();
        ref_rs.process(&full, &mut ref_out);
        ref_rs.flush(&mut ref_out);

        // Gapless split: feed Track A in irregular chunks, then immediately feed Track B
        // into the SAME resampler without calling reset() or flush().
        let mut split_rs = StreamingSincResampler::new(src_sr, dst_sr);
        let mut split_out = Vec::new();
        for chunk in full[..split_at].chunks(1024) {
            split_rs.process(chunk, &mut split_out);
        }
        for chunk in full[split_at..].chunks(777) {
            split_rs.process(chunk, &mut split_out);
        }
        split_rs.flush(&mut split_out);

        assert_eq!(
            ref_out.len(),
            split_out.len(),
            "output frame count must match exactly"
        );

        let mut max_err = 0.0f32;
        for (i, (a, b)) in ref_out.iter().zip(split_out.iter()).enumerate() {
            let err_l = (a[0] - b[0]).abs();
            let err_r = (a[1] - b[1]).abs();
            max_err = max_err.max(err_l).max(err_r);
            assert!(
                err_l < 1e-6 && err_r < 1e-6,
                "sample mismatch at {i}: ref={a:?} split={b:?}"
            );
        }
        assert!(max_err < 1e-6, "max_err={max_err}");
    }

    #[test]
    fn test_streaming_resampler_cross_rate_transition() {
        let dst_sr = 48_000;
        // Track A: 0.5s at 44.1 kHz; Track B: 0.5s at 96 kHz, phase-continuous at t = 0.5s.
        let frames_a = 22_050;
        let frames_b = 48_000;
        let freq = 440.0;

        let track_a: Vec<[f32; 2]> = (0..frames_a)
            .map(|i| {
                let t = i as f64 / 44_100.0;
                let s = (TAU * freq * t).sin() as f32 * 0.7;
                [s, s]
            })
            .collect();
        let track_b: Vec<[f32; 2]> = (0..frames_b)
            .map(|i| {
                let t = 0.5 + i as f64 / 96_000.0;
                let s = (TAU * freq * t).sin() as f32 * 0.7;
                [s, s]
            })
            .collect();

        let mut out = Vec::new();
        let mut rs_a = StreamingSincResampler::new(44_100, dst_sr);
        for chunk in track_a.chunks(1152) {
            rs_a.process(chunk, &mut out);
        }
        rs_a.flush(&mut out);
        let boundary_idx = out.len();
        assert!(
            (boundary_idx as isize - 24_000).abs() <= 1,
            "Track A flushed frames expected ~24000, got {boundary_idx}"
        );

        let mut rs_b = StreamingSincResampler::new(96_000, dst_sr);
        for chunk in track_b.chunks(4096) {
            rs_b.process(chunk, &mut out);
        }
        rs_b.flush(&mut out);
        let b_len = out.len() - boundary_idx;
        assert!(
            (b_len as isize - 24_000).abs() <= 1,
            "Track B flushed frames expected ~24000, got {b_len}"
        );

        // Verify no NaN/Inf and no wild spike/click anywhere (including right across the boundary).
        for (i, frame) in out.iter().enumerate() {
            assert!(
                frame[0].is_finite() && frame[1].is_finite(),
                "non-finite sample at {i}"
            );
            assert!(
                frame[0].abs() <= 0.85 && frame[1].abs() <= 0.85,
                "unexpected amplitude spike at {i}: {frame:?}"
            );
        }
        // Check smoothness around boundary: first difference must stay bounded (no hard click).
        let max_step_440 = (TAU * freq / dst_sr as f64) as f32 * 0.7;
        for i in (boundary_idx.saturating_sub(32))..(boundary_idx + 32).min(out.len()) {
            if i > 0 {
                let diff = (out[i][0] - out[i - 1][0]).abs();
                assert!(
                    diff < max_step_440 * 4.0 + 0.15,
                    "click/discontinuity at frame {i} (boundary {boundary_idx}): diff={diff}"
                );
            }
        }
    }
}
