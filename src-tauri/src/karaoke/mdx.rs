use std::f32::consts::PI;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use ort::session::Session;
use ort::value::TensorRef;
use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};

use crate::audio_engine::decoder::GaplessDecoder;

pub const TARGET_SAMPLE_RATE: u32 = 44_100;
const NORM_MAX_PEAK: f32 = 0.9;
const OUTPUT_MAX_PEAK: f32 = 0.995;
const ZERO_LOW_BINS: usize = 3; // UVR5 mdx_separator: zero bins 0..3 (DC & sub-20Hz) before inference

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimaryStem {
    Vocals,
    Instrumental,
}

#[derive(Debug, Clone, Copy)]
pub struct MdxModelSpec {
    pub n_fft: usize,
    pub hop_length: usize,
    pub dim_f: usize,
    pub dim_t: usize,
    pub compensate: f32,
    pub primary_stem: PrimaryStem,
}

impl MdxModelSpec {
    pub const fn chunk_size(&self) -> usize {
        self.hop_length * (self.dim_t - 1)
    }

    pub const fn trim(&self) -> usize {
        self.n_fft / 2
    }

    pub const fn padded_chunk_len(&self) -> usize {
        self.chunk_size() + self.n_fft
    }

    pub const fn chunk_spec_len(&self) -> usize {
        4 * self.dim_f * self.dim_t
    }

    /// 25% Hann overlap step size (1.48s raised-cosine blend between adjacent chunks)
    pub const fn overlap_step_size(&self) -> usize {
        (self.chunk_size() * 3) / 4
    }
}

/// Kim_Vocal_2.onnx exact architecture parameters
/// (verified by UVR5 last-10MB MD5 `970b3f9492014d18fefeedfe4773cb42` against official UVR5
/// `model_data.json`: `mdx_dim_f_set=3072`, `mdx_dim_t_set=8`, `mdx_n_fft_scale_set=7680`,
/// `compensate=1.009`, `primary_stem="Vocals"`).
pub const KIM_VOCAL_2_SPEC: MdxModelSpec = MdxModelSpec {
    n_fft: 7680,
    hop_length: 1024,
    dim_f: 3072,
    dim_t: 256,
    compensate: 1.009,
    primary_stem: PrimaryStem::Vocals,
};

/// UVR-MDX-NET-Inst_HQ_4.onnx exact architecture parameters
/// (verified by UVR5 last-10MB MD5 `0f2a6bc5b49d87d64728ee40e23bceb1` against official UVR5
/// `model_data_new.json`: `mdx_dim_f_set=2560`, `mdx_dim_t_set=8`, `mdx_n_fft_scale_set=5120`,
/// `compensate=1.019`, `primary_stem="Instrumental"`, full 22.05 kHz Nyquist, highest Inst_SDR 15.51 dB).
pub const INST_HQ_4_SPEC: MdxModelSpec = MdxModelSpec {
    n_fft: 5120,
    hop_length: 1024,
    dim_f: 2560,
    dim_t: 256,
    compensate: 1.019,
    primary_stem: PrimaryStem::Instrumental,
};

/// Decodes any Symphonia-supported audio file to 44.1 kHz stereo f32 frames.
pub fn decode_audio_to_stereo_44100(
    path: &Path,
    cancel: &AtomicBool,
) -> Result<Vec<[f32; 2]>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let ext = path.extension().and_then(|e| e.to_str());
    let mut decoder = GaplessDecoder::open(Box::new(file), ext).map_err(|e| e.to_string())?;
    let sample_rate = decoder.sample_rate();
    let initial_capacity = decoder
        .info()
        .total_valid_frames
        .unwrap_or(sample_rate as u64 * 180)
        .min(TARGET_SAMPLE_RATE as u64 * 180) as usize;
    let mut stereo = Vec::with_capacity(initial_capacity);

    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        match decoder.decode_next_packet(&mut stereo) {
            Ok(0) => break,
            Ok(_) => {}
            Err(err) => return Err(err.to_string()),
        }
    }

    if stereo.is_empty() {
        return Err("音频解码结果为空".to_string());
    }

    if sample_rate != TARGET_SAMPLE_RATE {
        resample_stereo_sinc(&stereo, sample_rate, TARGET_SAMPLE_RATE, cancel)
    } else {
        Ok(stereo)
    }
}

/// Fast multi-threaded 16-tap polyphase Blackman-windowed sinc resampler.
/// Precomputes a 256-phase L1-cache-resident f32 LUT (zero trig in hot loop),
/// resampling 96 kHz Hi-Res stereo tracks to 44.1 kHz in ~20–40 ms.
pub fn resample_stereo_sinc(
    input: &[[f32; 2]],
    src_rate: u32,
    dst_rate: u32,
    cancel: &AtomicBool,
) -> Result<Vec<[f32; 2]>, String> {
    if input.is_empty() || src_rate == dst_rate {
        return Ok(input.to_vec());
    }

    const HALF_TAPS: usize = 8;
    const TAPS: usize = HALF_TAPS * 2; // 16
    const NUM_PHASES: usize = 256;

    let ratio = dst_rate as f64 / src_rate as f64;
    let inv_ratio = src_rate as f64 / dst_rate as f64;
    let out_len = ((input.len() as f64) * ratio).round().max(1.0) as usize;
    let cutoff = ratio.min(1.0) * 0.94;
    let half_taps_f = HALF_TAPS as f64;

    // Precompute normalized polyphase kernel LUT: (NUM_PHASES + 1) x TAPS floats (~16 KB)
    let mut lut = vec![0.0f32; (NUM_PHASES + 1) * TAPS];
    for p in 0..=NUM_PHASES {
        let frac = p as f64 / NUM_PHASES as f64;
        let row = &mut lut[p * TAPS..(p + 1) * TAPS];
        let mut sum = 0.0f64;
        let mut tmp = [0.0f64; TAPS];
        for (j, slot) in tmp.iter_mut().enumerate() {
            let k = j as isize - (HALF_TAPS as isize - 1);
            let x = frac - k as f64;
            let ax = x.abs();
            if ax >= half_taps_f {
                *slot = 0.0;
                continue;
            }
            let u = (x + half_taps_f) / (2.0 * half_taps_f);
            let win = 0.42 - 0.5 * (2.0 * std::f64::consts::PI * u).cos()
                + 0.08 * (4.0 * std::f64::consts::PI * u).cos();
            let sx = std::f64::consts::PI * cutoff * x;
            let sinc = if sx.abs() < 1e-9 {
                cutoff
            } else {
                sx.sin() / (std::f64::consts::PI * x)
            };
            let w = sinc * win;
            *slot = w;
            sum += w;
        }
        let inv_sum = if sum.abs() > 1e-12 { 1.0 / sum } else { 1.0 };
        for j in 0..TAPS {
            row[j] = (tmp[j] * inv_sum) as f32;
        }
    }

    let in_len = input.len();
    let in_len_isize = in_len as isize;
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(1, 8))
        .unwrap_or(4);
    let chunk_size = out_len.div_ceil(threads).max(16_384);

    let mut out = vec![[0.0f32; 2]; out_len];
    let aborted = AtomicBool::new(false);

    std::thread::scope(|scope| {
        for (block_idx, out_chunk) in out.chunks_mut(chunk_size).enumerate() {
            let start_i = block_idx * chunk_size;
            let lut_ref = &lut;
            let aborted_ref = &aborted;
            scope.spawn(move || {
                for (local_i, out_frame) in out_chunk.iter_mut().enumerate() {
                    if local_i & 8191 == 0 && cancel.load(Ordering::Relaxed) {
                        aborted_ref.store(true, Ordering::Relaxed);
                        return;
                    }
                    let src_pos = (start_i + local_i) as f64 * inv_ratio;
                    let center = src_pos.floor() as isize;
                    let frac = src_pos - center as f64;
                    let phase = ((frac * NUM_PHASES as f64).round() as usize).min(NUM_PHASES);
                    let coeffs = &lut_ref[phase * TAPS..(phase + 1) * TAPS];

                    let base = center - (HALF_TAPS as isize - 1);
                    let mut acc_l = 0.0f32;
                    let mut acc_r = 0.0f32;

                    if base >= 0 && (base as usize) + TAPS <= in_len {
                        let slice = &input[base as usize..(base as usize) + TAPS];
                        for j in 0..TAPS {
                            let w = coeffs[j];
                            acc_l += slice[j][0] * w;
                            acc_r += slice[j][1] * w;
                        }
                    } else {
                        for j in 0..TAPS {
                            let idx = (base + j as isize).clamp(0, in_len_isize - 1) as usize;
                            let w = coeffs[j];
                            acc_l += input[idx][0] * w;
                            acc_r += input[idx][1] * w;
                        }
                    }

                    out_frame[0] = acc_l;
                    out_frame[1] = acc_r;
                }
            });
        }
    });

    if aborted.load(Ordering::Relaxed) || cancel.load(Ordering::SeqCst) {
        return Err("cancelled".to_string());
    }

    Ok(out)
}

/// Reusable per-thread scratch buffers for zero-allocation STFT / ISTFT.
pub struct StftScratch {
    padded: Vec<f32>,
    accum: Vec<f32>,
    fft_buf: Vec<Complex<f32>>,
    fwd_scratch: Vec<Complex<f32>>,
    inv_scratch: Vec<Complex<f32>>,
}

impl StftScratch {
    pub fn new(stft: &MdxStft) -> Self {
        Self {
            padded: vec![0.0f32; stft.spec.padded_chunk_len()],
            accum: vec![0.0f32; stft.spec.padded_chunk_len()],
            fft_buf: vec![Complex::new(0.0f32, 0.0f32); stft.spec.n_fft],
            fwd_scratch: vec![
                Complex::new(0.0f32, 0.0f32);
                stft.fft_fwd.get_inplace_scratch_len()
            ],
            inv_scratch: vec![
                Complex::new(0.0f32, 0.0f32);
                stft.fft_inv.get_inplace_scratch_len()
            ],
        }
    }
}

/// Reusable STFT/ISTFT engine matching PyTorch's `torch.stft` / `torch.istft`
/// (periodic Hann window, `center=True`, `pad_mode="reflect"`), parameterized by `MdxModelSpec`.
pub struct MdxStft {
    spec: MdxModelSpec,
    fft_fwd: Arc<dyn Fft<f32>>,
    fft_inv: Arc<dyn Fft<f32>>,
    hann: Vec<f32>,
    inv_win_sq: Vec<f32>,
}

impl MdxStft {
    pub fn new(spec: MdxModelSpec) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft_fwd = planner.plan_fft_forward(spec.n_fft);
        let fft_inv = planner.plan_fft_inverse(spec.n_fft);

        let mut hann = vec![0.0f32; spec.n_fft];
        for (i, w) in hann.iter_mut().enumerate() {
            *w = 0.5 * (1.0 - (2.0 * PI * i as f32 / spec.n_fft as f32).cos());
        }

        // Precompute exact overlap-add window-squared normalization across a padded chunk
        let mut win_sq = vec![0.0f32; spec.padded_chunk_len()];
        for t in 0..spec.dim_t {
            let base = t * spec.hop_length;
            for n in 0..spec.n_fft {
                let w = hann[n];
                win_sq[base + n] += w * w;
            }
        }
        let inv_win_sq: Vec<f32> = win_sq
            .into_iter()
            .map(|v| if v > 1e-8 { 1.0 / v } else { 0.0 })
            .collect();

        Self {
            spec,
            fft_fwd,
            fft_inv,
            hann,
            inv_win_sq,
        }
    }

    pub fn stft_chunk(&self, chunk: &[[f32; 2]], out_tensor: &mut [f32]) {
        let mut scratch = StftScratch::new(self);
        self.stft_chunk_with_scratch(chunk, out_tensor, &mut scratch, false);
    }

    pub fn istft_chunk(&self, spec_buf: &[f32], out_chunk: &mut [[f32; 2]]) {
        let mut scratch = StftScratch::new(self);
        self.istft_chunk_with_scratch(spec_buf, out_chunk, &mut scratch);
    }

    /// Forward STFT on one stereo chunk (`spec.chunk_size()` frames) into `[4, dim_f, dim_t]`.
    /// When `zero_low_bins` is true, zeros bins `0..ZERO_LOW_BINS` (DC & sub-20Hz) to match
    /// UVR5 `mdx_separator.py` (`spek[:, :, :3, :] *= 0`).
    pub fn stft_chunk_with_scratch(
        &self,
        chunk: &[[f32; 2]],
        out_tensor: &mut [f32],
        scratch: &mut StftScratch,
        zero_low_bins: bool,
    ) {
        let chunk_size = self.spec.chunk_size();
        let trim = self.spec.trim();
        let dim_f = self.spec.dim_f;
        let dim_t = self.spec.dim_t;
        let hop = self.spec.hop_length;
        let n_fft = self.spec.n_fft;

        debug_assert_eq!(chunk.len(), chunk_size);
        debug_assert_eq!(out_tensor.len(), self.spec.chunk_spec_len());

        let padded = &mut scratch.padded;
        let fft_buf = &mut scratch.fft_buf;
        let fwd_scratch = &mut scratch.fwd_scratch;
        let f_start = if zero_low_bins { ZERO_LOW_BINS } else { 0 };

        for ch in 0..2 {
            // Reflect-pad trim samples on both ends (matches torch.stft center=True, pad_mode="reflect")
            for i in 0..trim {
                padded[i] = chunk[trim - i][ch];
            }
            for i in 0..chunk_size {
                padded[trim + i] = chunk[i][ch];
            }
            for i in 0..trim {
                padded[trim + chunk_size + i] = chunk[chunk_size - 2 - i][ch];
            }

            let re_plane = (ch * 2) * dim_f * dim_t;
            let im_plane = (ch * 2 + 1) * dim_f * dim_t;

            if zero_low_bins {
                out_tensor[re_plane..re_plane + ZERO_LOW_BINS * dim_t].fill(0.0);
                out_tensor[im_plane..im_plane + ZERO_LOW_BINS * dim_t].fill(0.0);
            }

            for t in 0..dim_t {
                let base = t * hop;
                for n in 0..n_fft {
                    fft_buf[n] = Complex::new(padded[base + n] * self.hann[n], 0.0);
                }
                self.fft_fwd.process_with_scratch(fft_buf, fwd_scratch);

                for f in f_start..dim_f {
                    let c = fft_buf[f];
                    let idx = f * dim_t + t;
                    out_tensor[re_plane + idx] = c.re;
                    out_tensor[im_plane + idx] = c.im;
                }
            }
        }
    }

    /// Inverse STFT from `[4, dim_f, dim_t]` spectrogram back to `chunk_size` stereo frames.
    pub fn istft_chunk_with_scratch(
        &self,
        spec_buf: &[f32],
        out_chunk: &mut [[f32; 2]],
        scratch: &mut StftScratch,
    ) {
        let chunk_size = self.spec.chunk_size();
        let trim = self.spec.trim();
        let dim_f = self.spec.dim_f;
        let dim_t = self.spec.dim_t;
        let hop = self.spec.hop_length;
        let n_fft = self.spec.n_fft;

        debug_assert_eq!(spec_buf.len(), self.spec.chunk_spec_len());
        debug_assert_eq!(out_chunk.len(), chunk_size);

        let accum = &mut scratch.accum;
        let fft_buf = &mut scratch.fft_buf;
        let inv_scratch = &mut scratch.inv_scratch;
        let inv_n = 1.0f32 / (n_fft as f32);

        for ch in 0..2 {
            accum.fill(0.0);
            let re_plane = (ch * 2) * dim_f * dim_t;
            let im_plane = (ch * 2 + 1) * dim_f * dim_t;

            for t in 0..dim_t {
                fft_buf.fill(Complex::new(0.0, 0.0));

                // DC bin (f = 0)
                fft_buf[0] = Complex::new(spec_buf[re_plane + t], 0.0);
                // Positive frequencies 1..dim_f and conjugate-symmetric negative bins
                for f in 1..dim_f {
                    let idx = f * dim_t + t;
                    let c = Complex::new(spec_buf[re_plane + idx], spec_buf[im_plane + idx]);
                    fft_buf[f] = c;
                    fft_buf[n_fft - f] = c.conj();
                }

                self.fft_inv.process_with_scratch(fft_buf, inv_scratch);

                let base = t * hop;
                for n in 0..n_fft {
                    accum[base + n] += fft_buf[n].re * inv_n * self.hann[n];
                }
            }

            for i in 0..chunk_size {
                let p = trim + i;
                out_chunk[i][ch] = accum[p] * self.inv_win_sq[p];
            }
        }
    }
}

fn run_session_batch(
    session: &mut Session,
    spec: &MdxModelSpec,
    input: &[f32],
    batch_len: usize,
    output: &mut Vec<f32>,
) -> Result<(), String> {
    let expected = batch_len * spec.chunk_spec_len();
    let input_tensor = TensorRef::from_array_view((
        [batch_len, 4, spec.dim_f, spec.dim_t],
        &input[..expected],
    ))
    .map_err(|e| format!("构造模型输入张量失败: {e}"))?;

    let outputs = session
        .run(ort::inputs![input_tensor])
        .map_err(|e| format!("ONNX 推理失败: {e}"))?;

    let (_, out_slice) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("读取模型输出张量失败: {e}"))?;

    if out_slice.len() != expected {
        return Err(format!(
            "模型输出维度异常（收到 {}，期望 {}）",
            out_slice.len(),
            expected
        ));
    }

    output.resize(expected, 0.0);
    output.copy_from_slice(out_slice);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn run_chunk_inference(
    session: &mut Session,
    spec: &MdxModelSpec,
    spec_in: &[f32],
    neg_buf: &mut [f32],
    neg_out: &mut Vec<f32>,
    out: &mut Vec<f32>,
    enable_denoise: bool,
    cancel: &AtomicBool,
) -> Result<(), String> {
    run_session_batch(session, spec, spec_in, 1, out)?;
    if !enable_denoise {
        return Ok(());
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".to_string());
    }
    // UVR5 polarity-inversion denoise: (model(+spec) - model(-spec)) * 0.5
    // Mathematically cancels even-order Conv2D bias/ringing distortion and halves artifact noise.
    for (dst, &src) in neg_buf.iter_mut().zip(spec_in.iter()) {
        *dst = -src;
    }
    run_session_batch(session, spec, neg_buf, 1, neg_out)?;
    for (p, &n) in out.iter_mut().zip(neg_out.iter()) {
        *p = 0.5 * (*p - n);
    }
    Ok(())
}

/// Runs CPU/GPU-overlapped UVR5-grade MDX-Net separation on 44.1 kHz stereo audio for any `MdxModelSpec`.
///
/// Quality pipeline (aligned with official UVR5 / `python-audio-separator`):
/// 1. Peak normalization (`max_peak = 0.9`) before inference + exact rescaling after.
/// 2. Zeroing DC & sub-20Hz bins (`0..3`) before ONNX inference (`spek[:, :, :3, :] = 0`).
/// 3. 25% Hann-windowed overlap-add (1.48s raised-cosine blend) so chunk edges get ~0 weight.
/// 4. Optional polarity-inversion denoise (`(model(+x) - model(-x)) / 2`).
/// 5. Exact stem derivation (`Vocals`-primary or `Instrumental`-primary) + optional shared headroom guard.
///
/// Returns sample-aligned `(instrumental, vocals)` vectors of exact length `audio.len()`.
pub fn separate_stereo_44100_with_spec<F>(
    session: &mut Session,
    spec: MdxModelSpec,
    audio: &[[f32; 2]],
    enable_denoise: bool,
    apply_headroom: bool,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<(Vec<[f32; 2]>, Vec<[f32; 2]>), String>
where
    F: FnMut(f32),
{
    let n_samples = audio.len();
    if n_samples == 0 {
        return Err("空音频无法分离".to_string());
    }

    let chunk_size = spec.chunk_size();
    let trim = spec.trim();
    let step_size = spec.overlap_step_size();
    let chunk_spec_len = spec.chunk_spec_len();

    let stft = MdxStft::new(spec);
    let needed_end = trim + n_samples + trim;
    let total_chunks = if needed_end <= chunk_size {
        1
    } else {
        1 + (needed_end - chunk_size).div_ceil(step_size)
    };

    // Peak-normalize to 0.9 before MDX inference so brickwall-mastered tracks stay in training range
    let in_peak = audio
        .iter()
        .fold(0.0f32, |m, f| m.max(f[0].abs()).max(f[1].abs()));
    let norm_scale = if in_peak > NORM_MAX_PEAK {
        NORM_MAX_PEAK / in_peak
    } else {
        1.0
    };
    let inv_norm = 1.0 / norm_scale;

    // Padded input buffer: trim zeros on left, normalized audio, trailing zeros to last chunk end
    let padded_len = (total_chunks - 1) * step_size + chunk_size;
    let mut padded_in = vec![[0.0f32; 2]; padded_len];
    for i in 0..n_samples {
        padded_in[trim + i] = [audio[i][0] * norm_scale, audio[i][1] * norm_scale];
    }

    // Hann window across each full chunk (matches UVR5 np.hanning(chunk_size))
    let chunk_hann = build_chunk_hann(chunk_size);
    let mut accum_primary = vec![[0.0f32; 2]; padded_len];
    let mut divider = vec![0.0f32; padded_len];

    let mut cur_in = vec![0.0f32; chunk_spec_len];
    let mut next_in = vec![0.0f32; chunk_spec_len];
    let mut neg_in = if enable_denoise {
        vec![0.0f32; chunk_spec_len]
    } else {
        Vec::new()
    };
    let mut cur_out = vec![0.0f32; chunk_spec_len];
    let mut neg_out = Vec::new();
    let mut prev_out = vec![0.0f32; chunk_spec_len];

    let mut stft_scratch = StftScratch::new(&stft);
    let mut istft_scratch = StftScratch::new(&stft);
    let mut chunk_wave = vec![[0.0f32; 2]; chunk_size];

    // Precompute STFT of chunk 0
    stft.stft_chunk_with_scratch(
        &padded_in[..chunk_size],
        &mut cur_in,
        &mut stft_scratch,
        true,
    );

    for chunk_idx in 0..total_chunks {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }

        let has_prev = chunk_idx > 0;
        let has_next = chunk_idx + 1 < total_chunks;
        let prev_start = chunk_idx.saturating_sub(1) * step_size;
        let next_start = (chunk_idx + 1) * step_size;

        let mut gpu_res: Result<(), String> = Ok(());

        // Overlap DirectML GPU inference (chunk_idx) with CPU STFT (chunk_idx + 1)
        // and CPU ISTFT + Hann overlap-add (chunk_idx - 1) on separate threads!
        std::thread::scope(|scope| {
            let stft_ref = &stft;
            let padded_ref = &padded_in;
            let prev_out_ref = &prev_out;
            let next_in_ref = &mut next_in;
            let accum_ref = &mut accum_primary;
            let div_ref = &mut divider;
            let hann_ref = &chunk_hann;
            let stft_sc = &mut stft_scratch;
            let istft_sc = &mut istft_scratch;
            let wave_buf = &mut chunk_wave;

            let next_stft_handle = has_next.then(|| {
                scope.spawn(move || {
                    stft_ref.stft_chunk_with_scratch(
                        &padded_ref[next_start..next_start + chunk_size],
                        next_in_ref,
                        stft_sc,
                        true,
                    );
                })
            });

            let prev_istft_handle = has_prev.then(|| {
                scope.spawn(move || {
                    stft_ref.istft_chunk_with_scratch(prev_out_ref, wave_buf, istft_sc);
                    accumulate_hann_chunk(accum_ref, div_ref, wave_buf, hann_ref, prev_start);
                })
            });

            gpu_res = run_chunk_inference(
                session,
                &spec,
                &cur_in,
                &mut neg_in,
                &mut neg_out,
                &mut cur_out,
                enable_denoise,
                cancel,
            );

            if let Some(h) = next_stft_handle {
                let _ = h.join();
            }
            if let Some(h) = prev_istft_handle {
                let _ = h.join();
            }
        });

        gpu_res?;

        on_progress((chunk_idx + 1) as f32 / total_chunks as f32);

        std::mem::swap(&mut prev_out, &mut cur_out);
        if has_next {
            std::mem::swap(&mut cur_in, &mut next_in);
        }
    }

    if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".to_string());
    }

    // Final chunk ISTFT + Hann overlap-add
    let last_start = (total_chunks - 1) * step_size;
    stft.istft_chunk_with_scratch(&prev_out, &mut chunk_wave, &mut istft_scratch);
    accumulate_hann_chunk(
        &mut accum_primary,
        &mut divider,
        &chunk_wave,
        &chunk_hann,
        last_start,
    );

    let mut inst = vec![[0.0f32; 2]; n_samples];
    let mut vocals = vec![[0.0f32; 2]; n_samples];
    let scale = inv_norm * spec.compensate;

    match spec.primary_stem {
        PrimaryStem::Vocals => {
            for i in 0..n_samples {
                let p = trim + i;
                let div = divider[p];
                let (vl, vr) = if div > 1e-6 {
                    let inv_div = scale / div;
                    (accum_primary[p][0] * inv_div, accum_primary[p][1] * inv_div)
                } else {
                    (0.0, 0.0)
                };
                vocals[i] = [vl, vr];
                inst[i] = [audio[i][0] - vl, audio[i][1] - vr];
            }
        }
        PrimaryStem::Instrumental => {
            for i in 0..n_samples {
                let p = trim + i;
                let div = divider[p];
                let (il, ir) = if div > 1e-6 {
                    let inv_div = scale / div;
                    (accum_primary[p][0] * inv_div, accum_primary[p][1] * inv_div)
                } else {
                    (0.0, 0.0)
                };
                inst[i] = [il, ir];
                vocals[i] = [audio[i][0] - il, audio[i][1] - ir];
            }
        }
    }

    if apply_headroom {
        apply_shared_headroom_guard(&mut inst, &mut vocals);
    }

    Ok((inst, vocals))
}

pub fn separate_stereo_44100<F>(
    session: &mut Session,
    audio: &[[f32; 2]],
    enable_denoise: bool,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<(Vec<[f32; 2]>, Vec<[f32; 2]>), String>
where
    F: FnMut(f32),
{
    separate_stereo_44100_with_spec(
        session,
        KIM_VOCAL_2_SPEC,
        audio,
        enable_denoise,
        true,
        cancel,
        on_progress,
    )
}

/// Shared zero-clipping headroom guard: preserves exact linear phase & sum (`inst + vocal == g * mix`)
/// while preventing hard-clipping distortion in 16-bit PCM WAV on brickwall-mastered songs.
pub fn apply_shared_headroom_guard(inst: &mut [[f32; 2]], vocals: &mut [[f32; 2]]) {
    let mut out_peak = 0.0f32;
    for (i_f, v_f) in inst.iter().zip(vocals.iter()) {
        out_peak = out_peak
            .max(i_f[0].abs())
            .max(i_f[1].abs())
            .max(v_f[0].abs())
            .max(v_f[1].abs());
    }
    if out_peak > OUTPUT_MAX_PEAK {
        let g = OUTPUT_MAX_PEAK / out_peak;
        for (i_f, v_f) in inst.iter_mut().zip(vocals.iter_mut()) {
            i_f[0] *= g;
            i_f[1] *= g;
            v_f[0] *= g;
            v_f[1] *= g;
        }
    }
}

/// UVR5-style frequency-domain conservative `Min-Spec` vocal fusion for Dual-Model Ensemble
/// (`Kim_Vocal_2` vocals + `UVR-MDX-NET-Inst_HQ_4` residual vocals).
///
/// For every `(channel, freq_bin, time_frame)` in a 4096-pt 75%-overlap Hann STFT (full 22.05 kHz):
/// - If either model classifies a component as an instrument (e.g. synth lead, pad, guitar, or
///   >17.64 kHz cymbal shimmer), its vocal magnitude is ~0 and wins `min`, keeping that instrument
///   100% untouched in `inst = mix - vocal_fused`.
/// - When both models agree on a real human vocal (`dot(v1, v2) > 0`), takes the coherent sum phase
///   scaled to `min(|v1|, |v2|)` for zero frame-to-frame phase chatter and cleaner transient detail.
pub fn fuse_vocals_min_spec(
    audio: &[[f32; 2]],
    vocal_a: &[[f32; 2]],
    vocal_b: &[[f32; 2]],
) -> (Vec<[f32; 2]>, Vec<[f32; 2]>) {
    const N_FFT: usize = 4096;
    const HOP: usize = 1024;
    const HALF: usize = N_FFT / 2;
    const BINS: usize = N_FFT / 2 + 1; // 2049 (full Nyquist)

    let n = audio.len();
    debug_assert_eq!(vocal_a.len(), n);
    debug_assert_eq!(vocal_b.len(), n);
    if n == 0 {
        return (Vec::new(), Vec::new());
    }

    let mut planner = FftPlanner::<f32>::new();
    let fft_fwd = planner.plan_fft_forward(N_FFT);
    let fft_inv = planner.plan_fft_inverse(N_FFT);

    let hann: Vec<f32> = (0..N_FFT)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / N_FFT as f32).cos()))
        .collect();

    let n_frames = 1 + (n + N_FFT).div_ceil(HOP);
    let padded_len = (n_frames - 1) * HOP + N_FFT;
    let inv_n = 1.0f32 / (N_FFT as f32);

    // Precompute exact window-squared COLA envelope once (shared by L and R)
    let mut win_sq = vec![0.0f32; padded_len];
    for t in 0..n_frames {
        let base = t * HOP;
        for i in 0..N_FFT {
            let w = hann[i];
            win_sq[base + i] += w * w;
        }
    }

    // Run Left & Right channels in parallel (~40ms for a 4-minute song)
    let process_channel = |ch: usize| -> Vec<f32> {
        let mut buf_a = vec![Complex::new(0.0f32, 0.0f32); N_FFT];
        let mut buf_b = vec![Complex::new(0.0f32, 0.0f32); N_FFT];
        let mut fwd_sc = vec![Complex::new(0.0f32, 0.0f32); fft_fwd.get_inplace_scratch_len()];
        let mut inv_sc = vec![Complex::new(0.0f32, 0.0f32); fft_inv.get_inplace_scratch_len()];
        let mut accum = vec![0.0f32; padded_len];

        for t in 0..n_frames {
            let base = t * HOP;
            for i in 0..N_FFT {
                let p = base + i;
                let w = hann[i];
                if p >= HALF && p < HALF + n {
                    let idx = p - HALF;
                    buf_a[i] = Complex::new(vocal_a[idx][ch] * w, 0.0);
                    buf_b[i] = Complex::new(vocal_b[idx][ch] * w, 0.0);
                } else {
                    buf_a[i] = Complex::new(0.0, 0.0);
                    buf_b[i] = Complex::new(0.0, 0.0);
                }
            }

            fft_fwd.process_with_scratch(&mut buf_a, &mut fwd_sc);
            fft_fwd.process_with_scratch(&mut buf_b, &mut fwd_sc);

            // DC bin (f = 0)
            let dc = if buf_a[0].re.abs() <= buf_b[0].re.abs() {
                buf_a[0].re
            } else {
                buf_b[0].re
            };
            buf_a[0] = Complex::new(dc, 0.0);

            // Interior bins 1..(BINS - 1) with conjugate symmetry
            for f in 1..(BINS - 1) {
                let v1 = buf_a[f];
                let v2 = buf_b[f];
                let m1_sq = v1.norm_sqr();
                let m2_sq = v2.norm_sqr();
                let dot = v1.re * v2.re + v1.im * v2.im;

                let fused = if m1_sq <= m2_sq {
                    if dot > 0.0 {
                        let sum = v1 + v2;
                        let sm = sum.norm();
                        if sm > 1e-9 {
                            sum * (m1_sq.sqrt() / sm)
                        } else {
                            v1
                        }
                    } else {
                        v1
                    }
                } else if dot > 0.0 {
                    let sum = v1 + v2;
                    let sm = sum.norm();
                    if sm > 1e-9 {
                        sum * (m2_sq.sqrt() / sm)
                    } else {
                        v2
                    }
                } else {
                    v2
                };

                buf_a[f] = fused;
                buf_a[N_FFT - f] = fused.conj();
            }

            // Nyquist bin (f = N_FFT / 2)
            let nyq = if buf_a[HALF].re.abs() <= buf_b[HALF].re.abs() {
                buf_a[HALF].re
            } else {
                buf_b[HALF].re
            };
            buf_a[HALF] = Complex::new(nyq, 0.0);

            fft_inv.process_with_scratch(&mut buf_a, &mut inv_sc);

            for i in 0..N_FFT {
                accum[base + i] += buf_a[i].re * inv_n * hann[i];
            }
        }

        let mut out = vec![0.0f32; n];
        for i in 0..n {
            let p = HALF + i;
            let d = win_sq[p];
            out[i] = if d > 1e-8 { accum[p] / d } else { 0.0 };
        }
        out
    };

    let (voc_l, voc_r) = std::thread::scope(|s| {
        let h_l = s.spawn(|| process_channel(0));
        let h_r = s.spawn(|| process_channel(1));
        (h_l.join().unwrap(), h_r.join().unwrap())
    });

    let mut inst = vec![[0.0f32; 2]; n];
    let mut vocals = vec![[0.0f32; 2]; n];
    for i in 0..n {
        let vl = voc_l[i];
        let vr = voc_r[i];
        vocals[i] = [vl, vr];
        inst[i] = [audio[i][0] - vl, audio[i][1] - vr];
    }

    apply_shared_headroom_guard(&mut inst, &mut vocals);
    (inst, vocals)
}

fn build_chunk_hann(len: usize) -> Vec<f32> {
    if len <= 1 {
        return vec![1.0; len];
    }
    let denom = (len - 1) as f32;
    (0..len)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / denom).cos()))
        .collect()
}

fn accumulate_hann_chunk(
    accum: &mut [[f32; 2]],
    divider: &mut [f32],
    chunk_wave: &[[f32; 2]],
    window: &[f32],
    start: usize,
) {
    for j in 0..chunk_wave.len() {
        let w = window[j];
        let idx = start + j;
        accum[idx][0] += chunk_wave[j][0] * w;
        accum[idx][1] += chunk_wave[j][1] * w;
        divider[idx] += w;
    }
}

/// Fast bulk-buffered 44.1 kHz 16-bit PCM stereo WAV writer (~10x faster than sample-by-sample hound).
pub fn write_stereo_wav_16(path: &Path, samples: &[[f32; 2]]) -> Result<(), String> {
    let file = File::create(path).map_err(|e| format!("创建 WAV 缓存失败: {e}"))?;
    let mut writer = BufWriter::with_capacity(256 * 1024, file);

    let data_bytes = (samples.len() as u64)
        .checked_mul(4)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| "音频过长，超出 WAV 格式上限".to_string())?;
    let riff_size = data_bytes.saturating_add(36);
    let byte_rate: u32 = TARGET_SAMPLE_RATE * 2 * 2;

    let mut header = [0u8; 44];
    header[0..4].copy_from_slice(b"RIFF");
    header[4..8].copy_from_slice(&riff_size.to_le_bytes());
    header[8..12].copy_from_slice(b"WAVE");
    header[12..16].copy_from_slice(b"fmt ");
    header[16..20].copy_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    header[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM format
    header[22..24].copy_from_slice(&2u16.to_le_bytes()); // 2 channels
    header[24..28].copy_from_slice(&TARGET_SAMPLE_RATE.to_le_bytes());
    header[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    header[32..34].copy_from_slice(&4u16.to_le_bytes()); // block align
    header[34..36].copy_from_slice(&16u16.to_le_bytes()); // bits per sample
    header[36..40].copy_from_slice(b"data");
    header[40..44].copy_from_slice(&data_bytes.to_le_bytes());

    writer
        .write_all(&header)
        .map_err(|e| format!("写入 WAV 头失败: {e}"))?;

    const BLOCK_FRAMES: usize = 16_384;
    let mut buf = Vec::with_capacity(BLOCK_FRAMES * 4);
    for chunk in samples.chunks(BLOCK_FRAMES) {
        buf.clear();
        for frame in chunk {
            let l = (frame[0].clamp(-1.0, 1.0) * 32_767.0).round() as i16;
            let r = (frame[1].clamp(-1.0, 1.0) * 32_767.0).round() as i16;
            buf.extend_from_slice(&l.to_le_bytes());
            buf.extend_from_slice(&r.to_le_bytes());
        }
        writer
            .write_all(&buf)
            .map_err(|e| format!("写入 WAV 样本失败: {e}"))?;
    }

    writer
        .flush()
        .map_err(|e| format!("完成 WAV 缓存写入失败: {e}"))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::process::{self, Command};

    use super::*;

    struct TempFiles(Vec<PathBuf>);

    impl Drop for TempFiles {
        fn drop(&mut self) {
            for path in &self.0 {
                let _ = fs::remove_file(path);
            }
        }
    }

    fn assert_matches_gapless_decoder(path: &Path) {
        let cancel = AtomicBool::new(false);
        let decoded = decode_audio_to_stereo_44100(path, &cancel).unwrap();

        let file = File::open(path).unwrap();
        let ext = path.extension().and_then(|e| e.to_str());
        let mut decoder = GaplessDecoder::open(Box::new(file), ext).unwrap();
        let mut reference = Vec::new();
        decoder.decode_all(&mut reference).unwrap();

        assert_eq!(
            decoded.len(),
            reference.len(),
            "frame count mismatch for {}",
            path.display()
        );
        for (index, (actual, expected)) in decoded.iter().zip(&reference).enumerate() {
            let err = (actual[0] - expected[0])
                .abs()
                .max((actual[1] - expected[1]).abs());
            assert!(
                err < 1e-6,
                "sample mismatch at frame {index} for {}: {err}",
                path.display()
            );
        }
    }

    fn ffmpeg_available() -> bool {
        match Command::new("ffmpeg")
            .arg("-version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
        {
            Ok(status) => status.success(),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => false,
            Err(err) => panic!("failed to probe ffmpeg: {err}"),
        }
    }

    fn encode_with_ffmpeg(input: &Path, output: &Path, codec_args: &[&str]) {
        let status = Command::new("ffmpeg")
            .arg("-y")
            .arg("-hide_banner")
            .arg("-loglevel")
            .arg("error")
            .arg("-i")
            .arg(input)
            .args(codec_args)
            .arg(output)
            .status()
            .expect("failed to run ffmpeg");
        assert!(
            status.success(),
            "ffmpeg failed to encode {}",
            output.display()
        );
        assert!(
            output.is_file(),
            "ffmpeg did not create {}",
            output.display()
        );
    }

    #[test]
    fn test_mdx_decode_matches_gapless_decoder_alignment() {
        let pid = process::id();
        let wav_path = std::env::temp_dir().join(format!("encore_mdx_decode_alignment_{pid}.wav"));
        let mp3_path = std::env::temp_dir().join(format!("encore_mdx_decode_alignment_{pid}.mp3"));
        let m4a_path = std::env::temp_dir().join(format!("encore_mdx_decode_alignment_{pid}.m4a"));
        let _cleanup = TempFiles(vec![wav_path.clone(), mp3_path.clone(), m4a_path.clone()]);

        let mut samples = Vec::with_capacity(TARGET_SAMPLE_RATE as usize);
        for i in 0..TARGET_SAMPLE_RATE as usize {
            let t = i as f64 / TARGET_SAMPLE_RATE as f64;
            let tau = 2.0 * std::f64::consts::PI * t;
            samples.push([
                (0.55 * (440.0 * tau).sin() + 0.12 * (1760.0 * tau).sin()) as f32,
                (0.45 * (660.0 * tau).sin()) as f32,
            ]);
        }
        write_stereo_wav_16(&wav_path, &samples).unwrap();
        assert_matches_gapless_decoder(&wav_path);

        if ffmpeg_available() {
            encode_with_ffmpeg(
                &wav_path,
                &mp3_path,
                &[
                    "-ar",
                    "44100",
                    "-ac",
                    "2",
                    "-c:a",
                    "libmp3lame",
                    "-q:a",
                    "2",
                ],
            );
            assert_matches_gapless_decoder(&mp3_path);

            encode_with_ffmpeg(
                &wav_path,
                &m4a_path,
                &["-ar", "44100", "-ac", "2", "-c:a", "aac", "-b:a", "192k"],
            );
            assert_matches_gapless_decoder(&m4a_path);
        }

        let cancelled = AtomicBool::new(true);
        let err = decode_audio_to_stereo_44100(&wav_path, &cancelled).unwrap_err();
        assert_eq!(err, "cancelled");
    }

    #[test]
    fn test_stft_istft_roundtrip_sub_nyquist() {
        for spec in [KIM_VOCAL_2_SPEC, INST_HQ_4_SPEC] {
            let stft = MdxStft::new(spec);
            let chunk_size = spec.chunk_size();
            let trim = spec.trim();
            let mut chunk = vec![[0.0f32; 2]; chunk_size];
            for (i, frame) in chunk.iter_mut().enumerate() {
                let t = i as f64 / TARGET_SAMPLE_RATE as f64;
                let tau = 2.0 * std::f64::consts::PI * t;
                frame[0] = (0.45 * (440.0 * tau).sin() + 0.25 * (2800.0 * tau).cos()) as f32;
                frame[1] = (0.40 * (880.0 * tau).sin() - 0.20 * (5200.0 * tau).sin()) as f32;
            }

            let mut spec_buf = vec![0.0f32; spec.chunk_spec_len()];
            let mut reconstructed = vec![[0.0f32; 2]; chunk_size];
            stft.stft_chunk(&chunk, &mut spec_buf);
            stft.istft_chunk(&spec_buf, &mut reconstructed);

            let mut interior_err = 0.0f32;
            for i in (2 * trim)..(chunk_size - 2 * trim) {
                interior_err = interior_err.max((chunk[i][0] - reconstructed[i][0]).abs());
                interior_err = interior_err.max((chunk[i][1] - reconstructed[i][1]).abs());
            }
            assert!(
                interior_err < 1e-5,
                "STFT/ISTFT interior roundtrip error too high (n_fft={}): {interior_err}",
                spec.n_fft
            );
        }
    }

    #[test]
    fn test_hann_overlap_add_unity_gain() {
        let spec = KIM_VOCAL_2_SPEC;
        let chunk_size = spec.chunk_size();
        let trim = spec.trim();
        let step_size = spec.overlap_step_size();
        let n_samples = chunk_size * 2 + 54_321;
        let needed_end = trim + n_samples + trim;
        let total_chunks = 1 + (needed_end - chunk_size).div_ceil(step_size);
        let padded_len = (total_chunks - 1) * step_size + chunk_size;

        let mut padded_in = vec![[0.0f32; 2]; padded_len];
        for i in 0..n_samples {
            let t = i as f64 / TARGET_SAMPLE_RATE as f64;
            padded_in[trim + i] = [
                (0.6 * (2.0 * std::f64::consts::PI * 330.0 * t).sin()) as f32,
                (0.5 * (2.0 * std::f64::consts::PI * 660.0 * t).cos()) as f32,
            ];
        }

        let hann = build_chunk_hann(chunk_size);
        let mut accum = vec![[0.0f32; 2]; padded_len];
        let mut div = vec![0.0f32; padded_len];

        for c in 0..total_chunks {
            let start = c * step_size;
            accumulate_hann_chunk(
                &mut accum,
                &mut div,
                &padded_in[start..start + chunk_size],
                &hann,
                start,
            );
        }

        let mut max_err = 0.0f32;
        for i in 0..n_samples {
            let p = trim + i;
            assert!(div[p] > 1e-3, "Hann divider too small at sample {i}: {}", div[p]);
            let rl = accum[p][0] / div[p];
            let rr = accum[p][1] / div[p];
            max_err = max_err.max((rl - padded_in[p][0]).abs());
            max_err = max_err.max((rr - padded_in[p][1]).abs());
        }
        assert!(
            max_err < 1e-5,
            "Hann overlap-add unity-gain error too high: {max_err}"
        );
    }

    #[test]
    fn test_min_spec_fusion_rescues_false_positive_synth() {
        // Synthetic test: mix = 440Hz vocal + 1800Hz synth lead
        // Model A (Kim_Vocal_2) extracts BOTH vocal + false-positive synth!
        // Model B (Inst_HQ_4) protects the synth, so its residual vocal has ONLY 440Hz vocal!
        // Min-spec fusion must preserve 440Hz vocal in vocals AND rescue 1800Hz synth into inst!
        let n = 44_100;
        let mut mix = vec![[0.0f32; 2]; n];
        let mut true_voc = vec![[0.0f32; 2]; n];
        let mut true_synth = vec![[0.0f32; 2]; n];
        let mut voc_a = vec![[0.0f32; 2]; n];
        let mut voc_b = vec![[0.0f32; 2]; n];

        for i in 0..n {
            let t = i as f64 / TARGET_SAMPLE_RATE as f64;
            let tau = 2.0 * std::f64::consts::PI * t;
            let v = (0.35 * (440.0 * tau).sin()) as f32;
            let s = (0.35 * (1800.0 * tau).cos()) as f32;
            true_voc[i] = [v, v];
            true_synth[i] = [s, -s];
            mix[i] = [v + s, v - s];
            voc_a[i] = [v + s, v - s]; // False positive: killed synth!
            voc_b[i] = [v, v]; // Protected synth!
        }

        let (inst_out, voc_out) = fuse_vocals_min_spec(&mix, &voc_a, &voc_b);

        let mut inst_err = 0.0f32;
        let mut voc_err = 0.0f32;
        for i in 4096..(n - 4096) {
            inst_err = inst_err.max((inst_out[i][0] - true_synth[i][0]).abs());
            inst_err = inst_err.max((inst_out[i][1] - true_synth[i][1]).abs());
            voc_err = voc_err.max((voc_out[i][0] - true_voc[i][0]).abs());
            voc_err = voc_err.max((voc_out[i][1] - true_voc[i][1]).abs());
        }
        assert!(
            inst_err < 2e-3,
            "Min-spec failed to rescue synth into instrumental: err={inst_err}"
        );
        assert!(
            voc_err < 2e-3,
            "Min-spec distorted true vocal: err={voc_err}"
        );
    }

    #[test]
    fn test_sinc_resample_48k_to_44k1() {
        let cancel = AtomicBool::new(false);
        let src_rate = 48_000u32;
        let len = src_rate as usize; // 1.0 second
        let mut input = vec![[0.0f32; 2]; len];
        for (i, frame) in input.iter_mut().enumerate() {
            let t = i as f64 / src_rate as f64;
            let s = (2.0 * std::f64::consts::PI * 440.0 * t).sin() as f32;
            frame[0] = s;
            frame[1] = -s;
        }
        let out = resample_stereo_sinc(&input, src_rate, TARGET_SAMPLE_RATE, &cancel).unwrap();
        assert_eq!(out.len(), TARGET_SAMPLE_RATE as usize);
        let mut max_err = 0.0f32;
        for (i, frame) in out.iter().enumerate().take(43_000).skip(1_000) {
            let t = i as f64 / TARGET_SAMPLE_RATE as f64;
            let expected = (2.0 * std::f64::consts::PI * 440.0 * t).sin() as f32;
            max_err = max_err.max((frame[0] - expected).abs());
            max_err = max_err.max((frame[1] + expected).abs());
        }
        assert!(max_err < 1e-3, "Resampler sine error too high: {max_err}");
    }
}
