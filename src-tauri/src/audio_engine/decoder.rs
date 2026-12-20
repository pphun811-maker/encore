use std::io::SeekFrom;

use symphonia::core::codecs::audio::well_known::CODEC_ID_AAC;
use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::{Time, TimeBase, Timestamp};

use crate::audio_engine::mp4_gapless::{probe_mp4_gapless, Mp4GaplessInfo};
use crate::audio_engine::types::{DecodedTrackInfo, EngineError};

/// Empirically verified intrinsic pipeline delay of `symphonia-codec-aac 0.6.1`:
/// `AacDecoder::synth` directly performs standard IMDCT overlap-add outputting 1024 samples per
/// packet (0 extra delay frames beyond the encoder delay signalled in `iTunSMPB` / `elst`).
const AAC_DECODER_PIPELINE_OFFSET: u64 = 0;

struct AacTrimState {
    total_head_delay: u64,
    skip_head_remaining: u64,
    max_valid_frames: Option<u64>,
    emitted_valid_frames: u64,
    reached_limit: bool,
}

/// Streaming sample-accurate gapless decoder built on Symphonia 0.6.1.
///
/// - Enables `AudioDecoderOptions { gapless: true, verify: false }` (native gapless for MP3 LAME
///   Xing/Info tags and OGG Vorbis granule positions; frame-exact for FLAC, WAV, ALAC).
/// - Supplements Symphonia's missing MP4/M4A AAC gapless trimming using `mp4_gapless` (`iTunSMPB`
///   preferred, `edts/elst` fallback) with consistent Seek timeline alignment.
pub struct GaplessDecoder {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track_id: u32,
    time_base: TimeBase,
    sample_rate: u32,
    channels: usize,
    duration_sec: f64,
    total_valid_frames: Option<u64>,
    position_frames: u64,
    seek_discard_frames: u64,
    aac_trim: Option<AacTrimState>,
    mp4_gapless_info: Option<Mp4GaplessInfo>,
    interleaved_scratch: Vec<f32>,
}

impl GaplessDecoder {
    pub fn open(
        mut source: Box<dyn MediaSource>,
        ext_hint: Option<&str>,
    ) -> Result<Self, EngineError> {
        let normalized_ext = ext_hint
            .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|e| !e.is_empty());

        if normalized_ext.as_deref() == Some("opus") {
            return Err(EngineError::UnsupportedFormat(
                "暂不支持 Opus 格式，当前支持 FLAC / WAV / ALAC / MP3 / AAC / OGG Vorbis"
                    .to_string(),
            ));
        }

        // Probe MP4 gapless atoms (`iTunSMPB` / `edts/elst`) before transferring ownership to
        // Symphonia. Only touches small box headers & `moov`, skipping `mdat` completely.
        let mp4_gapless_raw = if source.is_seekable() {
            let looks_mp4 = matches!(
                normalized_ext.as_deref(),
                Some("m4a" | "mp4" | "m4b" | "aac")
            ) || peek_is_mp4(&mut *source);
            if looks_mp4 {
                probe_mp4_gapless(&mut *source)
            } else {
                None
            }
        } else {
            None
        };

        let mut hint = Hint::new();
        if let Some(ref ext) = normalized_ext {
            hint.with_extension(ext);
        }

        let mss = MediaSourceStream::new(source, Default::default());
        let format = symphonia::default::get_probe()
            .probe(
                &hint,
                mss,
                FormatOptions::default(),
                MetadataOptions::default(),
            )
            .map_err(|err| EngineError::Decode(format!("无法解析音频容器: {err}")))?;

        let track = format
            .default_track(TrackType::Audio)
            .ok_or_else(|| EngineError::Decode("文件中没有可解码的音频轨道".to_string()))?;

        let audio_params = track
            .codec_params
            .as_ref()
            .and_then(|p| p.audio())
            .ok_or_else(|| EngineError::Decode("缺少音频编解码参数".to_string()))?
            .clone();

        let track_id = track.id;
        let codec_id = audio_params.codec;
        let track_num_frames = track.num_frames;
        let track_duration = track.duration;
        let track_time_base = track.time_base;

        let mut decoder_opts = AudioDecoderOptions::default();
        decoder_opts.gapless = true;
        decoder_opts.verify = false;

        let decoder = symphonia::default::get_codecs()
            .make_audio_decoder(&audio_params, &decoder_opts)
            .map_err(|err| {
                if codec_id == CODEC_ID_AAC {
                    EngineError::UnsupportedFormat(format!(
                        "暂不支持该 AAC 规格（仅支持单声道/立体声 AAC-LC，不支持 HE-AAC/SBR 或多声道）: {err}"
                    ))
                } else {
                    EngineError::Decode(format!("创建音频解码器失败: {err}"))
                }
            })?;

        let resolved_params = decoder.codec_params();
        let sample_rate = resolved_params
            .sample_rate
            .or(audio_params.sample_rate)
            .unwrap_or(44_100)
            .max(1);
        let channels = resolved_params
            .channels
            .as_ref()
            .or(audio_params.channels.as_ref())
            .map(|c| c.count())
            .unwrap_or(2)
            .max(1);

        let time_base = track_time_base
            .or_else(|| TimeBase::try_from_recip(sample_rate))
            .unwrap_or_else(|| TimeBase::try_from_recip(44_100).unwrap());

        // Apply MP4 gapless trimming strictly for AAC streams (ALAC is lossless & frame-exact).
        let (mp4_gapless_info, aac_trim) = if codec_id == CODEC_ID_AAC {
            if let Some(info) = mp4_gapless_raw.map(|raw| raw.resolve(sample_rate)) {
                let total_head_delay = info
                    .encoder_delay
                    .saturating_add(AAC_DECODER_PIPELINE_OFFSET);
                (
                    Some(info),
                    Some(AacTrimState {
                        total_head_delay,
                        skip_head_remaining: total_head_delay,
                        max_valid_frames: info.valid_samples,
                        emitted_valid_frames: 0,
                        reached_limit: false,
                    }),
                )
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        let total_valid_frames = aac_trim
            .as_ref()
            .and_then(|t| t.max_valid_frames)
            .or(track_num_frames);

        let duration_sec = if let Some(frames) = total_valid_frames {
            if frames > 0 {
                frames as f64 / sample_rate as f64
            } else {
                duration_from_track(track_duration, time_base)
            }
        } else {
            duration_from_track(track_duration, time_base)
        };

        Ok(Self {
            format,
            decoder,
            track_id,
            time_base,
            sample_rate,
            channels,
            duration_sec,
            total_valid_frames,
            position_frames: 0,
            seek_discard_frames: 0,
            aac_trim,
            mp4_gapless_info,
            interleaved_scratch: Vec::with_capacity(8192),
        })
    }

    #[inline]
    pub fn info(&self) -> DecodedTrackInfo {
        DecodedTrackInfo {
            sample_rate: self.sample_rate,
            channels: self.channels,
            duration_sec: self.duration_sec,
            total_valid_frames: self.total_valid_frames,
        }
    }

    #[inline]
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    #[inline]
    pub fn duration_sec(&self) -> f64 {
        self.duration_sec
    }

    #[inline]
    pub fn position_frames(&self) -> u64 {
        self.position_frames
    }

    #[inline]
    pub fn position_sec(&self) -> f64 {
        self.position_frames as f64 / self.sample_rate as f64
    }

    #[inline]
    pub fn mp4_gapless_info(&self) -> Option<Mp4GaplessInfo> {
        self.mp4_gapless_info
    }

    /// Decodes the next non-empty packet of stereo `f32` frames into `out`.
    /// Returns `Ok(0)` on clean EOF, or `Ok(n)` for `n` appended stereo frames.
    pub fn decode_next_packet(&mut self, out: &mut Vec<[f32; 2]>) -> Result<usize, EngineError> {
        loop {
            if let Some(ref trim) = self.aac_trim {
                if trim.reached_limit {
                    return Ok(0);
                }
            }

            let packet = match self.format.next_packet() {
                Ok(Some(pkt)) => pkt,
                Ok(None) => return Ok(0),
                Err(SymphoniaError::ResetRequired) => {
                    self.decoder.reset();
                    continue;
                }
                Err(SymphoniaError::IoError(err))
                    if err.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    return Ok(0);
                }
                Err(err) => {
                    return Err(EngineError::Decode(format!("读取音频包失败: {err}")));
                }
            };

            if packet.track_id != self.track_id {
                continue;
            }

            let audio_buf = match self.decoder.decode(&packet) {
                Ok(buf) => buf,
                Err(SymphoniaError::DecodeError(_)) => continue,
                Err(SymphoniaError::IoError(err))
                    if err.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    return Ok(0);
                }
                Err(err) => {
                    return Err(EngineError::Decode(format!("解码音频帧失败: {err}")));
                }
            };

            let spec = audio_buf.spec();
            let ch = spec.channels().count();
            if ch == 0 {
                continue;
            }
            let total_samples = audio_buf.samples_interleaved();
            if total_samples == 0 {
                continue;
            }
            let decoded_frames = total_samples / ch;
            if decoded_frames == 0 {
                continue;
            }

            // Compute exact slice `[start_frame .. end_frame)` to keep after seek/AAC trimming.
            let mut start_frame = 0usize;
            let mut end_frame = decoded_frames;

            if self.seek_discard_frames > 0 {
                let skip = (self.seek_discard_frames as usize).min(end_frame - start_frame);
                start_frame += skip;
                self.seek_discard_frames -= skip as u64;
            }

            if let Some(ref mut trim) = self.aac_trim {
                if trim.skip_head_remaining > 0 && start_frame < end_frame {
                    let skip = (trim.skip_head_remaining as usize).min(end_frame - start_frame);
                    start_frame += skip;
                    trim.skip_head_remaining -= skip as u64;
                }
                if let Some(max_valid) = trim.max_valid_frames {
                    let remaining_valid = max_valid.saturating_sub(trim.emitted_valid_frames);
                    if remaining_valid == 0 {
                        trim.reached_limit = true;
                        return Ok(0);
                    }
                    let available = end_frame - start_frame;
                    if (available as u64) >= remaining_valid {
                        end_frame = start_frame + remaining_valid as usize;
                        trim.reached_limit = true;
                    }
                }
            }

            let keep_frames = end_frame.saturating_sub(start_frame);
            if keep_frames == 0 {
                continue;
            }

            self.interleaved_scratch.resize(total_samples, 0.0);
            audio_buf.copy_to_slice_interleaved(&mut self.interleaved_scratch);

            let slice = &self.interleaved_scratch[start_frame * ch..end_frame * ch];
            out.reserve(keep_frames);

            match ch {
                1 => {
                    for &s in slice {
                        out.push([s, s]);
                    }
                }
                2 => {
                    for frame in slice.chunks_exact(2) {
                        out.push([frame[0], frame[1]]);
                    }
                }
                _ => {
                    // Clean stereo downmix for multichannel sources (e.g. 5.1/7.1 FLAC/WAV).
                    for frame in slice.chunks_exact(ch) {
                        let l = frame[0];
                        let r = frame[1];
                        let c = frame[2] * 0.707_106_77;
                        let (sl, sr) = if ch >= 6 {
                            (frame[4] * 0.5, frame[5] * 0.5)
                        } else {
                            (0.0, 0.0)
                        };
                        out.push([
                            (l + c + sl).clamp(-1.0, 1.0),
                            (r + c + sr).clamp(-1.0, 1.0),
                        ]);
                    }
                }
            }

            if let Some(ref mut trim) = self.aac_trim {
                trim.emitted_valid_frames = trim.emitted_valid_frames.saturating_add(keep_frames as u64);
            }
            self.position_frames = self.position_frames.saturating_add(keep_frames as u64);
            return Ok(keep_frames);
        }
    }

    /// Decodes the entire remaining stream into `out` (useful for tests & offline verification).
    pub fn decode_all(&mut self, out: &mut Vec<[f32; 2]>) -> Result<usize, EngineError> {
        let start = out.len();
        while self.decode_next_packet(out)? > 0 {}
        Ok(out.len() - start)
    }

    /// Sample-accurate Seek in valid playback seconds (aligned with gapless head-trimming).
    pub fn seek(&mut self, target_sec: f64) -> Result<f64, EngineError> {
        let clamped_sec = if self.duration_sec > 0.0 {
            target_sec.clamp(0.0, self.duration_sec)
        } else {
            target_sec.max(0.0)
        };
        let mut target_valid_frame = (clamped_sec * self.sample_rate as f64).round() as u64;
        if let Some(total) = self.total_valid_frames {
            target_valid_frame = target_valid_frame.min(total);
        }

        if let Some(ref mut trim) = self.aac_trim {
            let container_target = target_valid_frame.saturating_add(trim.total_head_delay);
            // Prime one AAC packet (1024 frames) before the target so IMDCT overlap-add is warm.
            let prime_frame = container_target.saturating_sub(1024);
            let prime_time = Time::try_from_secs_f64(prime_frame as f64 / self.sample_rate as f64)
                .unwrap_or(Time::ZERO);
            let seek_ts = self
                .time_base
                .calc_timestamp(prime_time)
                .unwrap_or_else(|| Timestamp::new(prime_frame as i64));

            let seeked = self
                .format
                .seek(
                    SeekMode::Accurate,
                    SeekTo::Timestamp {
                        ts: seek_ts,
                        track_id: self.track_id,
                    },
                )
                .map_err(|err| EngineError::Seek(format!("AAC Seek 失败: {err}")))?;

            self.decoder.reset();
            let actual_frame = ts_to_frames(seeked.actual_ts, self.time_base, self.sample_rate);
            trim.skip_head_remaining = container_target.saturating_sub(actual_frame);
            trim.emitted_valid_frames = target_valid_frame;
            trim.reached_limit = trim
                .max_valid_frames
                .is_some_and(|max| target_valid_frame >= max);
            self.seek_discard_frames = 0;
            self.position_frames = target_valid_frame;
            return Ok(self.position_sec());
        }

        let time = Time::try_from_secs_f64(clamped_sec).unwrap_or(Time::ZERO);
        let seeked = self
            .format
            .seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time,
                    track_id: Some(self.track_id),
                },
            )
            .map_err(|err| EngineError::Seek(format!("Seek 失败: {err}")))?;

        self.decoder.reset();
        let req_frame = ts_to_frames(seeked.required_ts, self.time_base, self.sample_rate);
        let act_frame = ts_to_frames(seeked.actual_ts, self.time_base, self.sample_rate);
        self.seek_discard_frames = req_frame.saturating_sub(act_frame);
        self.position_frames = req_frame;
        Ok(self.position_sec())
    }
}

fn peek_is_mp4(source: &mut dyn MediaSource) -> bool {
    let Ok(orig) = source.stream_position() else {
        return false;
    };
    let mut buf = [0u8; 12];
    let ok = source.seek(SeekFrom::Start(0)).is_ok()
        && source.read_exact(&mut buf).is_ok()
        && matches!(&buf[4..8], b"ftyp" | b"moov" | b"free" | b"wide");
    let _ = source.seek(SeekFrom::Start(orig));
    ok
}

fn duration_from_track(duration: Option<symphonia::core::units::Duration>, tb: TimeBase) -> f64 {
    let Some(dur) = duration else {
        return 0.0;
    };
    let Some(t) = tb.calc_duration(dur) else {
        return 0.0;
    };
    t.as_secs_f64().max(0.0)
}

fn ts_to_frames(ts: Timestamp, tb: TimeBase, sample_rate: u32) -> u64 {
    if ts.get() <= 0 {
        return 0;
    }
    if let Some(t) = tb.calc_time(ts) {
        let secs = t.as_secs_f64().max(0.0);
        (secs * sample_rate as f64).round() as u64
    } else {
        ts.get().max(0) as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;
    use std::fs::File;
    use std::io::Cursor;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    fn generate_continuous_sine(sr: u32, freq: f64, frames: usize) -> Vec<[f32; 2]> {
        (0..frames)
            .map(|i| {
                let t = i as f64 / sr as f64;
                let l = (TAU * freq * t).sin() as f32 * 0.75;
                let r = (TAU * (freq * 1.25) * t).cos() as f32 * 0.65;
                [l, r]
            })
            .collect()
    }

    fn write_wav_f32_bytes(frames: &[[f32; 2]], sr: u32) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: sr,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        {
            let mut writer = hound::WavWriter::new(&mut cursor, spec).unwrap();
            for f in frames {
                writer.write_sample(f[0]).unwrap();
                writer.write_sample(f[1]).unwrap();
            }
            writer.finalize().unwrap();
        }
        cursor.into_inner()
    }

    fn write_wav_i16_file(path: &Path, frames: &[[f32; 2]], sr: u32) {
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: sr,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(path, spec).unwrap();
        for f in frames {
            writer
                .write_sample((f[0].clamp(-1.0, 1.0) * 32767.0).round() as i16)
                .unwrap();
            writer
                .write_sample((f[1].clamp(-1.0, 1.0) * 32767.0).round() as i16)
                .unwrap();
        }
        writer.finalize().unwrap();
    }

    fn find_ffmpeg() -> Option<PathBuf> {
        if Command::new("ffmpeg").arg("-version").output().is_ok() {
            return Some(PathBuf::from("ffmpeg"));
        }
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let winget_dir = PathBuf::from(local_app_data).join("Microsoft\\WinGet\\Packages");
            if winget_dir.exists() {
                for entry in walkdir::WalkDir::new(&winget_dir)
                    .max_depth(5)
                    .into_iter()
                    .flatten()
                {
                    if entry.file_name().eq_ignore_ascii_case("ffmpeg.exe") {
                        return Some(entry.into_path());
                    }
                }
            }
        }
        None
    }

    fn run_ffmpeg(ffmpeg: &Path, args: &[&str]) {
        let out = Command::new(ffmpeg)
            .args(args)
            .output()
            .expect("failed to execute ffmpeg");
        assert!(
            out.status.success(),
            "ffmpeg failed ({args:?}): {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn decode_file(path: &Path) -> (GaplessDecoder, Vec<[f32; 2]>) {
        let ext = path.extension().and_then(|e| e.to_str());
        let file = File::open(path).unwrap();
        let mut dec = GaplessDecoder::open(Box::new(file), ext).unwrap();
        let mut pcm = Vec::new();
        dec.decode_all(&mut pcm).unwrap();
        (dec, pcm)
    }

    #[test]
    fn test_lossless_gapless_sine_stitch() {
        let sr = 44_100;
        let total = 44_100; // 1.0 s
        let split_at = 21_317; // Non-zero-crossing cut point
        let full = generate_continuous_sine(sr, 440.0, total);

        // 1. In-memory 32-bit float WAV split & stitch: exact bit-level verification.
        let wav_a = write_wav_f32_bytes(&full[..split_at], sr);
        let wav_b = write_wav_f32_bytes(&full[split_at..], sr);

        let mut stitched = Vec::with_capacity(total);
        let mut dec_a = GaplessDecoder::open(Box::new(Cursor::new(wav_a)), Some("wav")).unwrap();
        dec_a.decode_all(&mut stitched).unwrap();
        let boundary = stitched.len();
        assert_eq!(boundary, split_at);

        let mut dec_b = GaplessDecoder::open(Box::new(Cursor::new(wav_b)), Some("wav")).unwrap();
        dec_b.decode_all(&mut stitched).unwrap();

        assert_eq!(stitched.len(), full.len(), "WAV total samples must match with 0 error");
        let mut max_err = 0.0f32;
        for (i, (got, expected)) in stitched.iter().zip(full.iter()).enumerate() {
            let e = (got[0] - expected[0]).abs().max((got[1] - expected[1]).abs());
            max_err = max_err.max(e);
            assert!(e < 1e-6, "WAV mismatch at {i}: got={got:?} expected={expected:?}");
        }
        assert!(max_err < 1e-6);

        // Check boundary first-difference continuity (must match original sine slope).
        let ref_diff = (full[boundary][0] - full[boundary - 1][0]).abs();
        let got_diff = (stitched[boundary][0] - stitched[boundary - 1][0]).abs();
        assert!((got_diff - ref_diff).abs() < 1e-6, "WAV boundary jump: {got_diff} vs {ref_diff}");

        // 2. Real FLAC encoded via ffmpeg (if available on machine): 0-sample error & exact lossless.
        if let Some(ffmpeg) = find_ffmpeg() {
            let tmp = std::env::temp_dir().join("encore_test_gapless_flac");
            let _ = std::fs::create_dir_all(&tmp);
            let wav_a_p = tmp.join("a.wav");
            let wav_b_p = tmp.join("b.wav");
            let flac_a_p = tmp.join("a.flac");
            let flac_b_p = tmp.join("b.flac");

            write_wav_i16_file(&wav_a_p, &full[..split_at], sr);
            write_wav_i16_file(&wav_b_p, &full[split_at..], sr);

            run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_a_p.to_str().unwrap(), flac_a_p.to_str().unwrap()]);
            run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_b_p.to_str().unwrap(), flac_b_p.to_str().unwrap()]);

            let (_, pcm_a) = decode_file(&flac_a_p);
            let (_, pcm_b) = decode_file(&flac_b_p);
            assert_eq!(pcm_a.len(), split_at, "FLAC part A frame count mismatch");
            assert_eq!(pcm_b.len(), total - split_at, "FLAC part B frame count mismatch");

            let (_, wav_ref_a) = decode_file(&wav_a_p);
            let (_, wav_ref_b) = decode_file(&wav_b_p);
            let mut flac_stitched = pcm_a;
            flac_stitched.extend_from_slice(&pcm_b);
            let mut wav_ref = wav_ref_a;
            wav_ref.extend_from_slice(&wav_ref_b);

            assert_eq!(flac_stitched.len(), wav_ref.len());
            let max_flac_err = flac_stitched
                .iter()
                .zip(wav_ref.iter())
                .map(|(a, b)| (a[0] - b[0]).abs().max((a[1] - b[1]).abs()))
                .fold(0.0f32, f32::max);
            assert!(max_flac_err < 1e-6, "FLAC lossless mismatch: {max_flac_err}");

            let _ = std::fs::remove_dir_all(&tmp);
        }
    }

    #[test]
    fn test_mp3_and_ogg_gapless_trim() {
        let Some(ffmpeg) = find_ffmpeg() else {
            eprintln!("ffmpeg not found; skipping real MP3/OGG gapless encoder test");
            return;
        };

        let sr = 44_100;
        let total = 88_200; // 2.0 s
        let split_at = 41_317; // Non-zero-crossing cut
        let full = generate_continuous_sine(sr, 440.0, total);

        let tmp = std::env::temp_dir().join("encore_test_gapless_mp3_ogg");
        let _ = std::fs::create_dir_all(&tmp);
        let wav_a = tmp.join("a.wav");
        let wav_b = tmp.join("b.wav");
        write_wav_i16_file(&wav_a, &full[..split_at], sr);
        write_wav_i16_file(&wav_b, &full[split_at..], sr);

        // --- MP3 (LAME Xing/Info gapless tag) ---
        let mp3_a = tmp.join("a.mp3");
        let mp3_b = tmp.join("b.mp3");
        run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_a.to_str().unwrap(), "-c:a", "libmp3lame", "-b:a", "320k", mp3_a.to_str().unwrap()]);
        run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_b.to_str().unwrap(), "-c:a", "libmp3lame", "-b:a", "320k", mp3_b.to_str().unwrap()]);

        let (_, mp3_pcm_a) = decode_file(&mp3_a);
        let (_, mp3_pcm_b) = decode_file(&mp3_b);
        assert_eq!(mp3_pcm_a.len(), split_at, "MP3 part A must be trimmed to exact source length");
        assert_eq!(mp3_pcm_b.len(), total - split_at, "MP3 part B must be trimmed to exact source length");

        // Verify no silence gap right around the splice (RMS in 64 frames before & after splice).
        let rms_before = rms_left(&mp3_pcm_a[mp3_pcm_a.len() - 64..]);
        let rms_after = rms_left(&mp3_pcm_b[..64]);
        assert!(rms_before > 0.35 && rms_after > 0.35, "MP3 splice silence detected: before={rms_before} after={rms_after}");

        // --- OGG Vorbis (granule position gapless trim) ---
        let ogg_a = tmp.join("a.ogg");
        let ogg_b = tmp.join("b.ogg");
        run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_a.to_str().unwrap(), "-c:a", "libvorbis", "-q:a", "6", ogg_a.to_str().unwrap()]);
        run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_b.to_str().unwrap(), "-c:a", "libvorbis", "-q:a", "6", ogg_b.to_str().unwrap()]);

        let (_, ogg_pcm_a) = decode_file(&ogg_a);
        let (_, ogg_pcm_b) = decode_file(&ogg_b);
        assert_eq!(ogg_pcm_a.len(), split_at, "OGG part A must be trimmed to exact source length");
        assert_eq!(ogg_pcm_b.len(), total - split_at, "OGG part B must be trimmed to exact source length");

        let ogg_rms_before = rms_left(&ogg_pcm_a[ogg_pcm_a.len() - 64..]);
        let ogg_rms_after = rms_left(&ogg_pcm_b[..64]);
        assert!(ogg_rms_before > 0.35 && ogg_rms_after > 0.35, "OGG splice silence detected: before={ogg_rms_before} after={ogg_rms_after}");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_mp4_aac_itunsmpb_and_elst_trim_real_encoder() {
        let Some(ffmpeg) = find_ffmpeg() else {
            eprintln!("ffmpeg not found; skipping real AAC encoder calibration test");
            return;
        };

        let sr = 44_100;
        let total = 88_200; // 2.0 s
        let split_at = 41_317; // Non-zero-crossing cut
        let full = generate_continuous_sine(sr, 440.0, total);

        let tmp = std::env::temp_dir().join("encore_test_gapless_aac_calib");
        let _ = std::fs::create_dir_all(&tmp);
        let wav_a = tmp.join("a.wav");
        let wav_b = tmp.join("b.wav");
        let m4a_a = tmp.join("a.m4a");
        let m4a_b = tmp.join("b.m4a");

        write_wav_i16_file(&wav_a, &full[..split_at], sr);
        write_wav_i16_file(&wav_b, &full[split_at..], sr);

        // Encode with ffmpeg's native AAC encoder into M4A (writes standard `edts/elst` atoms).
        run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_a.to_str().unwrap(), "-c:a", "aac", "-b:a", "256k", m4a_a.to_str().unwrap()]);
        run_ffmpeg(&ffmpeg, &["-y", "-loglevel", "error", "-i", wav_b.to_str().unwrap(), "-c:a", "aac", "-b:a", "256k", m4a_b.to_str().unwrap()]);

        let (dec_a, pcm_a) = decode_file(&m4a_a);
        let (dec_b, pcm_b) = decode_file(&m4a_b);

        let info_a = dec_a.mp4_gapless_info().expect("M4A part A must detect MP4 gapless metadata");
        let info_b = dec_b.mp4_gapless_info().expect("M4A part B must detect MP4 gapless metadata");
        assert!(info_a.encoder_delay > 0, "expected non-zero AAC encoder delay: {info_a:?}");
        assert!(info_b.encoder_delay > 0, "expected non-zero AAC encoder delay: {info_b:?}");

        // Verify trimmed sample counts match source within rounding tolerance (elst uses 1000Hz movie timescale => <= 44 samples, iTunSMPB => 0).
        let err_len_a = (pcm_a.len() as isize - split_at as isize).abs();
        let err_len_b = (pcm_b.len() as isize - (total - split_at) as isize).abs();
        assert!(err_len_a <= 45, "AAC part A length error too large: got={} expected={} info={info_a:?}", pcm_a.len(), split_at);
        assert!(err_len_b <= 45, "AAC part B length error too large: got={} expected={} info={info_b:?}", pcm_b.len(), total - split_at);

        // Measure exact cross-correlation lag of decoded part A vs reference sine to verify
        // `AAC_DECODER_PIPELINE_OFFSET` calibration (should be 0 samples, NOT ±1024!).
        let lag = best_correlation_lag(&pcm_a[2048..10240], &full, 2048, 1200);
        assert!(
            lag.abs() <= 2,
            "AAC decoder pipeline delay miscalibrated! Measured lag={lag} samples (info={info_a:?})"
        );

        // Verify no silence gap right at the start/end of the splice.
        let rms_end_a = rms_left(&pcm_a[pcm_a.len() - 64..]);
        let rms_start_b = rms_left(&pcm_b[..64]);
        assert!(
            rms_end_a > 0.35 && rms_start_b > 0.35,
            "AAC splice silence detected: end_a={rms_end_a} start_b={rms_start_b}"
        );

        // Also verify Seek aligns to the exact same timeline as sequential playback.
        let file = File::open(&m4a_a).unwrap();
        let mut seek_dec = GaplessDecoder::open(Box::new(file), Some("m4a")).unwrap();
        let seek_pos = seek_dec.seek(0.4).unwrap();
        assert!((seek_pos - 0.4).abs() < 0.005, "seek_pos={seek_pos}");
        let mut seek_pcm = Vec::new();
        seek_dec.decode_next_packet(&mut seek_pcm).unwrap();
        assert!(!seek_pcm.is_empty());
        let expected_idx = (seek_pos * sr as f64).round() as usize;
        let seek_lag = best_correlation_lag(&seek_pcm[..seek_pcm.len().min(512)], &pcm_a, expected_idx, 64);
        assert!(
            seek_lag.abs() <= 2,
            "AAC seek misaligned by {seek_lag} samples"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    fn rms_left(frames: &[[f32; 2]]) -> f32 {
        if frames.is_empty() {
            return 0.0;
        }
        let sum_sq: f32 = frames.iter().map(|f| f[0] * f[0]).sum();
        (sum_sq / frames.len() as f32).sqrt()
    }

    fn best_correlation_lag(
        probe: &[[f32; 2]],
        reference: &[[f32; 2]],
        ref_center: usize,
        max_lag: isize,
    ) -> isize {
        let mut best_lag = 0isize;
        let mut best_score = f64::NEG_INFINITY;
        for lag in -max_lag..=max_lag {
            let start = ref_center as isize + lag;
            if start < 0 || (start as usize + probe.len()) > reference.len() {
                continue;
            }
            let start = start as usize;
            let mut score = 0.0f64;
            for i in 0..probe.len() {
                score += (probe[i][0] as f64) * (reference[start + i][0] as f64);
            }
            if score > best_score {
                best_score = score;
                best_lag = lag;
            }
        }
        best_lag
    }
}
