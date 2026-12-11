use std::fs::File;
use std::io::Cursor;
use std::path::Path;

use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use lofty::tag::ItemKey;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::Time;

const GRID_HZ: f64 = 50.0;
const MIN_BPM: f64 = 60.0;
const MAX_BPM: f64 = 182.0;
const PRIOR_CENTER_BPM: f64 = 112.0;
const PRIOR_SIGMA_OCTAVES: f64 = 0.72;
const MAX_ANALYZE_SECONDS: f64 = 18.0;
const LOCAL_MEAN_RADIUS: usize = 9; // ±180ms at 50 Hz

/// Try reading an embedded BPM tag (`TBPM` / `tmpo` / `BPM`) via Lofty (<1ms).
pub fn read_embedded_bpm_tag(path: &Path) -> Option<u16> {
    let tagged = Probe::open(path).ok()?.read().ok()?;
    for tag in tagged.tags() {
        if let Some(raw) = tag.get_string(ItemKey::Bpm) {
            if let Ok(val) = raw.trim().parse::<f64>() {
                if val.is_finite() && (50.0..=220.0).contains(&val) {
                    return Some(fold_bpm_to_musical_range(val).round() as u16);
                }
            }
        }
    }
    None
}

/// Analyze a local or cached audio file on disk using Symphonia (<150ms typical).
pub fn analyze_file_bpm(path: &Path) -> Option<u16> {
    if let Some(tag_bpm) = read_embedded_bpm_tag(path) {
        return Some(tag_bpm);
    }
    let file = File::open(path).ok()?;
    let ext = path.extension().and_then(|e| e.to_str());
    analyze_source_bpm(Box::new(file), ext, true)
}

/// Analyze an in-memory audio byte buffer (e.g. a fast ~900KB NetEase stream slice).
pub fn analyze_bytes_bpm(bytes: Vec<u8>, ext: Option<&str>) -> Option<u16> {
    if bytes.len() < 4096 {
        return None;
    }
    analyze_source_bpm(Box::new(Cursor::new(bytes)), ext, false)
}

fn analyze_source_bpm(
    source: Box<dyn MediaSource>,
    ext_hint: Option<&str>,
    allow_mid_seek: bool,
) -> Option<u16> {
    let mss = MediaSourceStream::new(source, Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = ext_hint {
        let clean = ext.trim().trim_start_matches('.').to_ascii_lowercase();
        if !clean.is_empty() {
            hint.with_extension(&clean);
        }
    }

    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .ok()?;

    let track = format.default_track(TrackType::Audio)?;
    let audio_params = track.codec_params.as_ref()?.audio()?;
    let track_id = track.id;
    let sample_rate = audio_params.sample_rate? as f64;
    if sample_rate < 8000.0 || sample_rate > 384_000.0 {
        return None;
    }

    let n_frames = track.num_frames;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(audio_params, &AudioDecoderOptions::default())
        .ok()?;

    // For full files on disk, seek past quiet ambient intros (~22% in, clamped to 12..45s)
    if allow_mid_seek {
        if let Some(total_frames) = n_frames {
            let total_secs = total_frames as f64 / sample_rate;
            if total_secs > 52.0 {
                let target_sec = (total_secs * 0.22).clamp(12.0, 45.0);
                if let Some(seek_time) = Time::try_from_secs_f64(target_sec) {
                    let _ = format.seek(
                        SeekMode::Coarse,
                        SeekTo::Time {
                            time: seek_time,
                            track_id: Some(track_id),
                        },
                    );
                }
            }
        }
    }

    // Downsample high-rate audio (e.g. 88.2/96/192 kHz Hi-Res) by integer stride for 2-4x faster decoding
    let stride = ((sample_rate / 48_000.0).floor() as usize).max(1);
    let eff_rate = sample_rate / stride as f64;
    let hop_samples = (eff_rate / GRID_HZ).round().max(1.0) as usize;
    let max_frames = (MAX_ANALYZE_SECONDS * GRID_HZ) as usize;

    // Fast 1-pole IIR crossover coefficients (low < 180Hz, mid 180..1600Hz, high > 1600Hz)
    let alpha_low = 1.0 - (-2.0 * std::f64::consts::PI * 180.0 / eff_rate).exp();
    let alpha_mid = 1.0 - (-2.0 * std::f64::consts::PI * 1600.0 / eff_rate).exp();
    let alpha_low = alpha_low as f32;
    let alpha_mid = alpha_mid as f32;

    let mut lp_low = 0.0f32;
    let mut lp_mid = 0.0f32;

    let mut acc_low = 0.0f64;
    let mut acc_mid = 0.0f64;
    let mut acc_high = 0.0f64;
    let mut acc_count = 0usize;

    let mut prev_low = 0.0f64;
    let mut prev_mid = 0.0f64;
    let mut prev_high = 0.0f64;
    let mut has_prev = false;

    let mut flux_frames = Vec::<f64>::with_capacity(max_frames);
    let mut samples: Vec<f32> = Vec::new();

    while flux_frames.len() < max_frames {
        let packet = match format.next_packet() {
            Ok(Some(pkt)) => pkt,
            Ok(None) => break,
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };

        if packet.track_id != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(buf) => buf,
            Err(SymphoniaError::DecodeError(_)) | Err(SymphoniaError::IoError(_)) => continue,
            Err(_) => break,
        };

        let channels = decoded.spec().channels().count().max(1);
        let interleaved_len = decoded.samples_interleaved();
        if interleaved_len == 0 {
            continue;
        }

        samples.resize(interleaved_len, 0.0);
        decoded.copy_to_slice_interleaved(&mut samples);

        for ch_frame in samples.chunks_exact(channels * stride) {
            let mut mono = 0.0f32;
            for &s in &ch_frame[..channels] {
                mono += s;
            }
            mono /= channels as f32;

            lp_low += alpha_low * (mono - lp_low);
            lp_mid += alpha_mid * (mono - lp_mid);

            let low = lp_low as f64;
            let mid = (lp_mid - lp_low) as f64;
            let high = (mono - lp_mid) as f64;

            acc_low += low * low;
            acc_mid += mid * mid;
            acc_high += high * high;
            acc_count += 1;

            if acc_count >= hop_samples {
                let inv = 1.0 / acc_count as f64;
                // Scale-invariant perceptual band amplitude (RMS^0.5 = power^0.25)
                let cur_low = (acc_low * inv).powf(0.25);
                let cur_mid = (acc_mid * inv).powf(0.25);
                let cur_high = (acc_high * inv).powf(0.25);

                if has_prev {
                    let df_low = (cur_low - prev_low).max(0.0);
                    let df_mid = (cur_mid - prev_mid).max(0.0);
                    let df_high = (cur_high - prev_high).max(0.0);
                    flux_frames.push(df_low * 2.1 + df_mid * 1.3 + df_high * 0.65);
                } else {
                    has_prev = true;
                }

                prev_low = cur_low;
                prev_mid = cur_mid;
                prev_high = cur_high;
                acc_low = 0.0;
                acc_mid = 0.0;
                acc_high = 0.0;
                acc_count = 0;

                if flux_frames.len() >= max_frames {
                    break;
                }
            }
        }
    }

    estimate_bpm_from_flux(&flux_frames)
}

fn tempo_prior(bpm: f64) -> f64 {
    let log_dist = (bpm / PRIOR_CENTER_BPM).log2() / PRIOR_SIGMA_OCTAVES;
    (-0.5 * log_dist * log_dist).exp()
}

fn fold_bpm_to_musical_range(mut bpm: f64) -> f64 {
    while bpm < MIN_BPM {
        bpm *= 2.0;
    }
    while bpm > MAX_BPM {
        bpm *= 0.5;
    }
    bpm.clamp(MIN_BPM, MAX_BPM)
}

/// Core 50 Hz onset-flux BPM estimator (normalized multi-harmonic comb autocorrelation).
pub fn estimate_bpm_from_flux(raw: &[f64]) -> Option<u16> {
    let n = raw.len();
    if n < 150 {
        // Less than 3 seconds of decoded audio
        return None;
    }

    // 1. Local moving-average whitening (±180ms)
    let mut prefix = vec![0.0f64; n + 1];
    for i in 0..n {
        prefix[i + 1] = prefix[i] + raw[i];
    }

    let mut whitened = vec![0.0f64; n];
    for i in 0..n {
        let lo = i.saturating_sub(LOCAL_MEAN_RADIUS);
        let hi = (i + LOCAL_MEAN_RADIUS + 1).min(n);
        let local_mean = (prefix[hi] - prefix[lo]) / (hi - lo) as f64;
        whitened[i] = (raw[i] - local_mean * 1.02).max(0.0);
    }

    // 2. 3-tap Gaussian smoothing [0.25, 0.5, 0.25] (±20ms) for natural human timing tolerance
    let mut onset = vec![0.0f64; n];
    let mut mean = 0.0;
    for i in 0..n {
        let prev = if i > 0 { whitened[i - 1] } else { whitened[i] };
        let next = if i + 1 < n {
            whitened[i + 1]
        } else {
            whitened[i]
        };
        let v = 0.25 * prev + 0.5 * whitened[i] + 0.25 * next;
        onset[i] = v;
        mean += v;
    }
    mean /= n as f64;

    let mut zero_lag = 0.0;
    for v in &mut onset {
        *v -= mean;
        zero_lag += *v * *v;
    }
    let r0 = zero_lag / n as f64;
    if r0 < 1e-10 {
        return None;
    }

    let lag_min = ((GRID_HZ * 60.0) / MAX_BPM).floor().max(6.0) as usize;
    let lag_max = (((GRID_HZ * 60.0) / MIN_BPM).ceil() as usize).min(n / 2 - 2);
    if lag_max <= lag_min + 3 {
        return None;
    }

    let max_needed_lag = (lag_max * 3 + 2).min(n - 3);
    let acf_start = (lag_min / 2).saturating_sub(1).max(4);
    let mut acf = vec![0.0f64; max_needed_lag + 1];

    for lag in acf_start..=max_needed_lag {
        let limit = n - lag;
        let mut acc = 0.0;
        for i in 0..limit {
            acc += onset[i] * onset[i + lag];
        }
        acf[lag] = acc / (limit as f64 * r0);
    }

    let peak_near = |center: f64| -> f64 {
        let lo = ((center.floor() as isize) - 1).max(acf_start as isize) as usize;
        let hi = ((center.ceil() as isize) + 1).min(max_needed_lag as isize) as usize;
        let mut best = 0.0f64;
        for k in lo..=hi {
            if acf[k] > best {
                best = acf[k];
            }
        }
        best
    };

    let mut best_lag = lag_min;
    let mut best_score = f64::NEG_INFINITY;
    for lag in lag_min..=lag_max {
        let bpm = (GRID_HZ * 60.0) / lag as f64;
        let r1 = acf[lag].max(0.0);
        let r2 = if lag * 2 <= max_needed_lag {
            peak_near((lag * 2) as f64)
        } else {
            0.0
        };
        let r3 = if lag * 3 <= max_needed_lag {
            peak_near((lag * 3) as f64)
        } else {
            0.0
        };
        let comb = 0.54 * r1 + 0.31 * r2 + 0.15 * r3;
        let score = comb * tempo_prior(bpm);
        if score > best_score {
            best_score = score;
            best_lag = lag;
        }
    }

    if best_score <= 0.0 {
        return None;
    }

    let peak_norm_acf = acf[best_lag].max(0.0);
    let mut chosen_lag = best_lag;
    let raw_bpm = (GRID_HZ * 60.0) / chosen_lag as f64;

    if raw_bpm * 0.5 >= 65.0 && chosen_lag * 2 <= lag_max {
        let double_acf = peak_near((chosen_lag * 2) as f64);
        if double_acf > peak_norm_acf * 1.48 {
            let mut best_double = chosen_lag * 2;
            let lo = (chosen_lag * 2).saturating_sub(1).max(lag_min);
            let hi = (chosen_lag * 2 + 1).min(lag_max);
            for k in lo..=hi {
                if acf[k] > acf[best_double] {
                    best_double = k;
                }
            }
            chosen_lag = best_double;
        }
    } else if raw_bpm < 88.0 && raw_bpm * 2.0 <= 176.0 && (chosen_lag / 2) >= lag_min {
        let half_center = chosen_lag as f64 * 0.5;
        let half_acf = peak_near(half_center);
        if half_acf >= peak_norm_acf * 0.72
            && tempo_prior(raw_bpm * 2.0) >= tempo_prior(raw_bpm) * 0.85
        {
            let mut best_half = half_center.round() as usize;
            let lo = (half_center.floor() as usize).saturating_sub(1).max(lag_min);
            let hi = (half_center.ceil() as usize + 1).min(lag_max);
            for k in lo..=hi {
                if acf[k] > acf[best_half] {
                    best_half = k;
                }
            }
            chosen_lag = best_half;
        }
    }

    // Parabolic interpolation for sub-sample precision
    let mut refined_lag = chosen_lag as f64;
    if chosen_lag > lag_min && chosen_lag < lag_max {
        let yl = acf[chosen_lag - 1];
        let yc = acf[chosen_lag];
        let yr = acf[chosen_lag + 1];
        let denom = yl - 2.0 * yc + yr;
        if denom.abs() > 1e-6 {
            let delta = (0.5 * (yl - yr) / denom).clamp(-0.5, 0.5);
            refined_lag += delta;
        }
    }

    let bpm = ((GRID_HZ * 60.0) / refined_lag).clamp(MIN_BPM, MAX_BPM);
    Some(bpm.round() as u16)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_synthetic_tempos_accurately() {
        for target in [72u16, 92, 118, 128, 152] {
            let beat_frames = (GRID_HZ * 60.0) / target as f64;
            let mut flux = vec![0.05f64; 1000];
            for (i, v) in flux.iter_mut().enumerate() {
                let phase = (i as f64 % beat_frames) / beat_frames;
                if phase < 0.12 {
                    *v += 0.8 * (-phase * 20.0).exp();
                }
            }
            let detected = estimate_bpm_from_flux(&flux).expect("should detect bpm");
            let diff = detected.abs_diff(target);
            assert!(
                diff <= 2,
                "target={target} detected={detected} diff={diff}"
            );
        }
    }

    #[test]
    #[ignore = "reads real sample audio folder when present"]
    fn real_sample_folder_bpm_speed_smoke() {
        let dir = Path::new(r"E:\maybe i will use sometime");
        if !dir.exists() {
            return;
        }
        let mut count = 0usize;
        for entry in walkdir::WalkDir::new(dir).into_iter().flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !matches!(ext.as_str(), "flac" | "mp3" | "m4a") {
                continue;
            }
            let t0 = std::time::Instant::now();
            let bpm = analyze_file_bpm(p);
            let ms = t0.elapsed().as_millis();
            println!(
                "{} -> {:?} BPM ({} ms)",
                p.file_name().unwrap_or_default().to_string_lossy(),
                bpm,
                ms
            );
            assert!(bpm.is_some(), "failed on {}", p.display());
            count += 1;
            if count >= 8 {
                break;
            }
        }
        assert!(count > 0);
    }
}
