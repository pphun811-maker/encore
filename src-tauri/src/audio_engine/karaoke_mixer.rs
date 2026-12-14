use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use crate::audio_engine::types::EngineError;

pub const KARAOKE_SAMPLE_RATE: u32 = 44_100;
pub const DEFAULT_CROSSFADE_MS: f32 = 25.0;
pub const VOCAL_GAIN_RAMP_MS: f32 = 15.0;

const WAV_BYTES_PER_FRAME: u64 = 4;
const WAV_STREAM_BUFFER_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy)]
struct WavDataInfo {
    sample_rate: u32,
    data_offset: u64,
    data_bytes: u64,
}

fn read_wav_info(path: &Path) -> Result<(File, WavDataInfo), EngineError> {
    let mut file = File::open(path)
        .map_err(|err| EngineError::Io(format!("无法打开伴奏 WAV {}: {err}", path.display())))?;
    let file_len = file
        .metadata()
        .map_err(|err| {
            EngineError::Io(format!("无法读取伴奏 WAV 元数据 {}: {err}", path.display()))
        })?
        .len();

    let mut header = [0u8; 12];
    file.read_exact(&mut header).map_err(|err| {
        EngineError::UnsupportedFormat(format!("读取 WAV RIFF 头失败 {}: {err}", path.display()))
    })?;
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" {
        return Err(EngineError::UnsupportedFormat(format!(
            "伴奏文件不是 RIFF/WAVE 格式: {}",
            path.display()
        )));
    }

    let mut sample_rate = None;
    let mut data_info = None;
    let mut cursor = 12u64;

    while cursor.checked_add(8).is_some_and(|end| end <= file_len) {
        file.seek(SeekFrom::Start(cursor))
            .map_err(|err| EngineError::Io(format!("定位 WAV chunk 失败: {err}")))?;

        let mut chunk_header = [0u8; 8];
        file.read_exact(&mut chunk_header).map_err(|err| {
            EngineError::UnsupportedFormat(format!(
                "读取 WAV chunk 头失败 {}: {err}",
                path.display()
            ))
        })?;
        let chunk_size = u32::from_le_bytes([
            chunk_header[4],
            chunk_header[5],
            chunk_header[6],
            chunk_header[7],
        ]) as u64;
        let payload_offset = cursor + 8;
        let payload_end = payload_offset.checked_add(chunk_size).ok_or_else(|| {
            EngineError::UnsupportedFormat(format!("WAV chunk 大小溢出: {}", path.display()))
        })?;
        if payload_end > file_len {
            return Err(EngineError::UnsupportedFormat(format!(
                "WAV chunk 越过文件末尾: {}",
                path.display()
            )));
        }

        if &chunk_header[0..4] == b"fmt " {
            if chunk_size < 16 {
                return Err(EngineError::UnsupportedFormat(format!(
                    "WAV fmt chunk 过短: {}",
                    path.display()
                )));
            }
            let mut fmt = [0u8; 16];
            file.seek(SeekFrom::Start(payload_offset))
                .map_err(|err| EngineError::Io(format!("定位 WAV fmt 数据失败: {err}")))?;
            file.read_exact(&mut fmt).map_err(|err| {
                EngineError::UnsupportedFormat(format!(
                    "读取 WAV fmt chunk 失败 {}: {err}",
                    path.display()
                ))
            })?;

            let audio_format = u16::from_le_bytes([fmt[0], fmt[1]]);
            let channels = u16::from_le_bytes([fmt[2], fmt[3]]);
            let rate = u32::from_le_bytes([fmt[4], fmt[5], fmt[6], fmt[7]]);
            let block_align = u16::from_le_bytes([fmt[12], fmt[13]]);
            let bits_per_sample = u16::from_le_bytes([fmt[14], fmt[15]]);
            if audio_format != 1
                || channels != 2
                || bits_per_sample != 16
                || block_align != WAV_BYTES_PER_FRAME as u16
                || rate == 0
            {
                return Err(EngineError::UnsupportedFormat(format!(
                    "仅支持 16-bit 立体声 PCM WAV，得到 format={audio_format}, channels={channels}, bits={bits_per_sample}, block_align={block_align}, sample_rate={rate}: {}",
                    path.display()
                )));
            }
            sample_rate = Some(rate);
        } else if &chunk_header[0..4] == b"data" {
            let usable_bytes = chunk_size - (chunk_size % WAV_BYTES_PER_FRAME);
            data_info = Some((payload_offset, usable_bytes));
        }

        if sample_rate.is_some() && data_info.is_some() {
            break;
        }

        let padded_size = chunk_size + (chunk_size & 1);
        cursor = payload_offset.checked_add(padded_size).ok_or_else(|| {
            EngineError::UnsupportedFormat(format!("WAV chunk 下一位置溢出: {}", path.display()))
        })?;
    }

    let sample_rate = sample_rate.ok_or_else(|| {
        EngineError::UnsupportedFormat(format!("WAV 缺少 fmt chunk: {}", path.display()))
    })?;
    let (data_offset, data_bytes) = data_info.ok_or_else(|| {
        EngineError::UnsupportedFormat(format!("WAV 缺少 data chunk: {}", path.display()))
    })?;

    Ok((
        file,
        WavDataInfo {
            sample_rate,
            data_offset,
            data_bytes,
        },
    ))
}

/// 双轨 16-bit 立体声 WAV 流式对齐读取器（inst.wav + vocal.wav）。
pub struct DualStemWavReader {
    inst_reader: BufReader<File>,
    vocal_reader: BufReader<File>,
    inst_data_offset: u64,
    vocal_data_offset: u64,
    inst_bytes: Vec<u8>,
    vocal_bytes: Vec<u8>,
    sample_rate: u32,
    total_frames: u64,
    position_frames: u64,
}

impl DualStemWavReader {
    /// 打开配对的 `inst_path` 与 `vocal_path`。
    pub fn open(inst_path: &Path, vocal_path: &Path) -> Result<Self, EngineError> {
        let (inst_file, inst_info) = read_wav_info(inst_path)?;
        let (vocal_file, vocal_info) = read_wav_info(vocal_path)?;

        if inst_info.sample_rate != vocal_info.sample_rate {
            return Err(EngineError::UnsupportedFormat(format!(
                "伴奏双轨采样率不一致: inst={} Hz, vocal={} Hz",
                inst_info.sample_rate, vocal_info.sample_rate
            )));
        }

        let mut inst_reader = BufReader::with_capacity(WAV_STREAM_BUFFER_BYTES, inst_file);
        let mut vocal_reader = BufReader::with_capacity(WAV_STREAM_BUFFER_BYTES, vocal_file);
        inst_reader
            .seek(SeekFrom::Start(inst_info.data_offset))
            .map_err(|err| EngineError::Seek(format!("定位 inst WAV 数据失败: {err}")))?;
        vocal_reader
            .seek(SeekFrom::Start(vocal_info.data_offset))
            .map_err(|err| EngineError::Seek(format!("定位 vocal WAV 数据失败: {err}")))?;

        let total_frames = (inst_info.data_bytes / WAV_BYTES_PER_FRAME)
            .min(vocal_info.data_bytes / WAV_BYTES_PER_FRAME);

        Ok(Self {
            inst_reader,
            vocal_reader,
            inst_data_offset: inst_info.data_offset,
            vocal_data_offset: vocal_info.data_offset,
            inst_bytes: Vec::with_capacity(WAV_STREAM_BUFFER_BYTES),
            vocal_bytes: Vec::with_capacity(WAV_STREAM_BUFFER_BYTES),
            sample_rate: inst_info.sample_rate,
            total_frames,
            position_frames: 0,
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn total_frames(&self) -> u64 {
        self.total_frames
    }

    pub fn position_frames(&self) -> u64 {
        self.position_frames
    }

    pub fn position_sec(&self) -> f64 {
        self.position_frames as f64 / self.sample_rate as f64
    }

    /// 将两文件同时精确定位到 `frame_index`（超出 `total_frames` 时 clamp 到 `total_frames`）。
    pub fn seek_frame(&mut self, frame_index: u64) -> Result<(), EngineError> {
        let target = frame_index.min(self.total_frames);
        let byte_offset = target
            .checked_mul(WAV_BYTES_PER_FRAME)
            .ok_or_else(|| EngineError::Seek("WAV 帧偏移溢出".to_string()))?;
        let inst_offset = self
            .inst_data_offset
            .checked_add(byte_offset)
            .ok_or_else(|| EngineError::Seek("inst WAV 偏移溢出".to_string()))?;
        let vocal_offset = self
            .vocal_data_offset
            .checked_add(byte_offset)
            .ok_or_else(|| EngineError::Seek("vocal WAV 偏移溢出".to_string()))?;

        self.inst_reader
            .seek(SeekFrom::Start(inst_offset))
            .map_err(|err| EngineError::Seek(format!("定位 inst WAV 失败: {err}")))?;
        self.vocal_reader
            .seek(SeekFrom::Start(vocal_offset))
            .map_err(|err| EngineError::Seek(format!("定位 vocal WAV 失败: {err}")))?;
        self.position_frames = target;
        Ok(())
    }

    /// 按秒定位（`frame = (time_sec.max(0.0) * sample_rate as f64).round() as u64`）。
    pub fn seek_sec(&mut self, time_sec: f64) -> Result<(), EngineError> {
        let frame = (time_sec.max(0.0) * self.sample_rate as f64).round() as u64;
        self.seek_frame(frame)
    }

    /// 同步读取最多 `max_frames` 帧到 `inst_out` 和 `vocal_out`。
    pub fn read_frames(
        &mut self,
        max_frames: usize,
        inst_out: &mut Vec<[f32; 2]>,
        vocal_out: &mut Vec<[f32; 2]>,
    ) -> Result<usize, EngineError> {
        inst_out.clear();
        vocal_out.clear();

        let remaining = self.total_frames.saturating_sub(self.position_frames);
        let frames_to_read = (max_frames as u64).min(remaining) as usize;
        if frames_to_read == 0 {
            return Ok(0);
        }

        let byte_count = frames_to_read
            .checked_mul(WAV_BYTES_PER_FRAME as usize)
            .ok_or_else(|| EngineError::Decode("伴奏读取字节数溢出".to_string()))?;
        self.inst_bytes.resize(byte_count, 0);
        self.vocal_bytes.resize(byte_count, 0);

        let start_frame = self.position_frames;
        let read_result = self
            .inst_reader
            .read_exact(&mut self.inst_bytes)
            .and_then(|_| self.vocal_reader.read_exact(&mut self.vocal_bytes));
        if let Err(err) = read_result {
            let _ = self.seek_frame(start_frame);
            return Err(EngineError::Io(format!("读取伴奏双轨 WAV 失败: {err}")));
        }

        inst_out.reserve(frames_to_read);
        vocal_out.reserve(frames_to_read);
        for (inst_frame, vocal_frame) in self
            .inst_bytes
            .chunks_exact(WAV_BYTES_PER_FRAME as usize)
            .zip(self.vocal_bytes.chunks_exact(WAV_BYTES_PER_FRAME as usize))
        {
            let inst_l = i16::from_le_bytes([inst_frame[0], inst_frame[1]]) as f32 / 32_768.0;
            let inst_r = i16::from_le_bytes([inst_frame[2], inst_frame[3]]) as f32 / 32_768.0;
            let vocal_l = i16::from_le_bytes([vocal_frame[0], vocal_frame[1]]) as f32 / 32_768.0;
            let vocal_r = i16::from_le_bytes([vocal_frame[2], vocal_frame[3]]) as f32 / 32_768.0;
            inst_out.push([inst_l, inst_r]);
            vocal_out.push([vocal_l, vocal_r]);
        }

        self.position_frames += frames_to_read as u64;
        Ok(frames_to_read)
    }
}

fn normalize_sample_rate(sample_rate: u32) -> u32 {
    if sample_rate == 0 {
        KARAOKE_SAMPLE_RATE
    } else {
        sample_rate
    }
}

fn normalize_level(level: f32) -> f32 {
    if level.is_finite() {
        level.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn finite_or_zero(sample: f32) -> f32 {
    if sample.is_finite() {
        sample
    } else {
        0.0
    }
}

fn ms_to_frames(sample_rate: u32, milliseconds: f32) -> usize {
    ((sample_rate as f64 * milliseconds as f64) / 1000.0)
        .round()
        .max(1.0) as usize
}

/// 带 25ms 线性交叉淡化与 15ms 人声增益平滑斜坡的伴奏混音器。
pub struct KaraokeMixer {
    sample_rate: u32,
    vocal_target: f32,
    vocal_current: f32,
    vocal_ramp_start: f32,
    vocal_ramp_total: usize,
    vocal_ramp_remaining: usize,
    wet_target: f32,
    wet_current: f32,
    wet_ramp_start: f32,
    wet_ramp_total: usize,
    wet_ramp_remaining: usize,
}

impl KaraokeMixer {
    pub fn new(sample_rate: u32, initial_vocal_level: f32) -> Self {
        let initial_vocal_level = normalize_level(initial_vocal_level);
        Self {
            sample_rate: normalize_sample_rate(sample_rate),
            vocal_target: initial_vocal_level,
            vocal_current: initial_vocal_level,
            vocal_ramp_start: initial_vocal_level,
            vocal_ramp_total: 0,
            vocal_ramp_remaining: 0,
            wet_target: 0.0,
            wet_current: 0.0,
            wet_ramp_start: 0.0,
            wet_ramp_total: 0,
            wet_ramp_remaining: 0,
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        let sample_rate = normalize_sample_rate(sample_rate);
        if sample_rate == self.sample_rate {
            return;
        }
        self.sample_rate = sample_rate;

        if (self.wet_current - self.wet_target).abs() > 1e-7 {
            self.wet_ramp_start = self.wet_current;
            self.wet_ramp_total = ms_to_frames(sample_rate, DEFAULT_CROSSFADE_MS);
            self.wet_ramp_remaining = self.wet_ramp_total;
        } else {
            self.wet_current = self.wet_target;
            self.wet_ramp_remaining = 0;
        }

        if (self.vocal_current - self.vocal_target).abs() > 1e-7 {
            self.vocal_ramp_start = self.vocal_current;
            self.vocal_ramp_total = ms_to_frames(sample_rate, VOCAL_GAIN_RAMP_MS);
            self.vocal_ramp_remaining = self.vocal_ramp_total;
        } else {
            self.vocal_current = self.vocal_target;
            self.vocal_ramp_remaining = 0;
        }
    }

    pub fn vocal_level(&self) -> f32 {
        self.vocal_target
    }

    /// 平滑调整目标人声比例（clamp 到 `[0.0, 1.0]`）。
    pub fn set_vocal_level(&mut self, level: f32) {
        let level = normalize_level(level);
        if level == self.vocal_target {
            return;
        }
        self.vocal_target = level;
        if (level - self.vocal_current).abs() <= 1e-7 {
            self.vocal_current = level;
            self.vocal_ramp_remaining = 0;
        } else {
            self.vocal_ramp_start = self.vocal_current;
            self.vocal_ramp_total = ms_to_frames(self.sample_rate, VOCAL_GAIN_RAMP_MS);
            self.vocal_ramp_remaining = self.vocal_ramp_total;
        }
    }

    /// 开始 25ms 线性交叉淡化切入伴奏。
    pub fn fade_in(&mut self) {
        self.start_wet_ramp(1.0);
    }

    /// 开始 25ms 线性交叉淡化切回原曲。
    pub fn fade_out(&mut self) {
        self.start_wet_ramp(0.0);
    }

    fn start_wet_ramp(&mut self, target: f32) {
        if target == self.wet_target && (self.wet_current == target || self.wet_ramp_remaining > 0)
        {
            return;
        }
        self.wet_target = target;
        if (target - self.wet_current).abs() <= 1e-7 {
            self.wet_current = target;
            self.wet_ramp_remaining = 0;
        } else {
            self.wet_ramp_start = self.wet_current;
            self.wet_ramp_total = ms_to_frames(self.sample_rate, DEFAULT_CROSSFADE_MS);
            self.wet_ramp_remaining = self.wet_ramp_total;
        }
    }

    /// 立即对齐 wet_mix 为 1.0 或 0.0。
    pub fn snap_wet(&mut self, enabled: bool) {
        let wet = if enabled { 1.0 } else { 0.0 };
        self.wet_target = wet;
        self.wet_current = wet;
        self.wet_ramp_start = wet;
        self.wet_ramp_total = 0;
        self.wet_ramp_remaining = 0;
    }

    /// 是否已完全回到原曲。
    pub fn is_fully_dry(&self) -> bool {
        self.wet_target == 0.0 && self.wet_current <= 1e-6
    }

    /// 是否正在淡出回原曲。
    pub fn is_fading_out(&self) -> bool {
        self.wet_target == 0.0 && self.wet_current > 1e-6
    }

    /// 将可选原曲帧 `dry` 与伴奏双轨 `inst` / `vocal` 混音并 append 到 `out`。
    pub fn mix_block(
        &mut self,
        dry: Option<&[[f32; 2]]>,
        inst: &[[f32; 2]],
        vocal: &[[f32; 2]],
        out: &mut Vec<[f32; 2]>,
    ) {
        let mut frames = inst.len().min(vocal.len());
        if let Some(dry_frames) = dry {
            frames = frames.min(dry_frames.len());
        }
        out.reserve(frames);

        for index in 0..frames {
            let wet_gain = self.wet_current;
            let dry_gain = 1.0 - wet_gain;
            let vocal_gain = self.vocal_current;
            let wet_frame = inst[index];
            let vocal_frame = vocal[index];
            let dry_frame = dry.map_or([0.0; 2], |dry_frames| dry_frames[index]);

            let mut mixed = [0.0; 2];
            for channel in 0..2 {
                let wet_sample = (finite_or_zero(wet_frame[channel])
                    + finite_or_zero(vocal_frame[channel]) * vocal_gain)
                    .clamp(-1.0, 1.0);
                let dry_sample = finite_or_zero(dry_frame[channel]);
                mixed[channel] = (dry_sample * dry_gain + wet_sample * wet_gain).clamp(-1.0, 1.0);
            }
            out.push(mixed);

            self.advance_wet_ramp();
            self.advance_vocal_ramp();
        }
    }

    fn advance_wet_ramp(&mut self) {
        if self.wet_ramp_remaining == 0 {
            return;
        }
        self.wet_ramp_remaining -= 1;
        if self.wet_ramp_remaining == 0 {
            self.wet_current = self.wet_target;
        } else {
            let progress =
                (self.wet_ramp_total - self.wet_ramp_remaining) as f32 / self.wet_ramp_total as f32;
            self.wet_current =
                self.wet_ramp_start + (self.wet_target - self.wet_ramp_start) * progress;
        }
    }

    fn advance_vocal_ramp(&mut self) {
        if self.vocal_ramp_remaining == 0 {
            return;
        }
        self.vocal_ramp_remaining -= 1;
        if self.vocal_ramp_remaining == 0 {
            self.vocal_current = self.vocal_target;
        } else {
            let progress = (self.vocal_ramp_total - self.vocal_ramp_remaining) as f32
                / self.vocal_ramp_total as f32;
            self.vocal_current =
                self.vocal_ramp_start + (self.vocal_target - self.vocal_ramp_start) * progress;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempWavFile(PathBuf);

    impl TempWavFile {
        fn new(label: &str) -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0);
            let counter = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "encore_karaoke_mixer_{}_{}_{}_{}.wav",
                label,
                std::process::id(),
                nonce,
                counter
            ));
            Self(path)
        }
    }

    impl Drop for TempWavFile {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn make_known_stems(frame_count: usize) -> (Vec<[f32; 2]>, Vec<[f32; 2]>) {
        let mut inst = Vec::with_capacity(frame_count);
        let mut vocal = Vec::with_capacity(frame_count);
        for index in 0..frame_count {
            let t = index as f32 / KARAOKE_SAMPLE_RATE as f32;
            let inst_l = 0.27 * (2.0 * std::f32::consts::PI * 220.0 * t).sin();
            let inst_r = 0.19 * (2.0 * std::f32::consts::PI * 330.0 * t).cos();
            let vocal_l = 0.31 * (2.0 * std::f32::consts::PI * 550.0 * t).sin();
            let vocal_r = 0.23 * (2.0 * std::f32::consts::PI * 770.0 * t).cos();
            inst.push([inst_l, inst_r]);
            vocal.push([vocal_l, vocal_r]);
        }
        (inst, vocal)
    }

    fn assert_stem_sum_close(
        actual_inst: &[[f32; 2]],
        actual_vocal: &[[f32; 2]],
        expected_inst: &[[f32; 2]],
        expected_vocal: &[[f32; 2]],
        expected_start: usize,
    ) {
        for (offset, (inst_frame, vocal_frame)) in
            actual_inst.iter().zip(actual_vocal.iter()).enumerate()
        {
            let source_index = expected_start + offset;
            for channel in 0..2 {
                let actual_sum = inst_frame[channel] + vocal_frame[channel];
                let expected_sum =
                    expected_inst[source_index][channel] + expected_vocal[source_index][channel];
                assert!(
                    (actual_sum - expected_sum).abs() < 1e-4,
                    "frame {source_index} channel {channel}: {actual_sum} vs {expected_sum}"
                );
            }
        }
    }

    #[test]
    fn test_dual_stem_wav_reader_exact_seek_and_alignment() {
        let inst_file = TempWavFile::new("inst");
        let vocal_file = TempWavFile::new("vocal");
        let expected_frames = 44_100usize;
        let (expected_inst, expected_vocal) = make_known_stems(expected_frames);
        crate::karaoke::mdx::write_stereo_wav_16(&inst_file.0, &expected_inst)
            .expect("写入 inst WAV");
        crate::karaoke::mdx::write_stereo_wav_16(&vocal_file.0, &expected_vocal)
            .expect("写入 vocal WAV");

        let mut reader =
            DualStemWavReader::open(&inst_file.0, &vocal_file.0).expect("打开配对伴奏 WAV");
        assert_eq!(reader.sample_rate(), KARAOKE_SAMPLE_RATE);
        assert_eq!(reader.total_frames(), expected_frames as u64);
        assert_eq!(reader.position_frames(), 0);

        let mut inst_out = Vec::new();
        let mut vocal_out = Vec::new();
        let mut consumed = 0usize;
        while consumed < expected_frames {
            let chunk_start = consumed;
            let count = reader
                .read_frames(257, &mut inst_out, &mut vocal_out)
                .expect("顺序读取");
            assert!(count > 0);
            assert_eq!(inst_out.len(), count);
            assert_eq!(vocal_out.len(), count);
            assert_stem_sum_close(
                &inst_out,
                &vocal_out,
                &expected_inst,
                &expected_vocal,
                chunk_start,
            );
            consumed += count;
        }
        assert_eq!(consumed, expected_frames);
        assert_eq!(reader.position_frames(), expected_frames as u64);
        assert_eq!(
            reader
                .read_frames(16, &mut inst_out, &mut vocal_out)
                .expect("EOF 读取"),
            0
        );

        for target in [0u64, 22_055, expected_frames as u64] {
            reader.seek_frame(target).expect("按帧定位");
            assert_eq!(reader.position_frames(), target);
            if target < expected_frames as u64 {
                let count = reader
                    .read_frames(1, &mut inst_out, &mut vocal_out)
                    .expect("定位后读取");
                assert_eq!(count, 1);
                assert_stem_sum_close(
                    &inst_out,
                    &vocal_out,
                    &expected_inst,
                    &expected_vocal,
                    target as usize,
                );
            } else {
                assert_eq!(
                    reader
                        .read_frames(1, &mut inst_out, &mut vocal_out)
                        .expect("末尾读取"),
                    0
                );
            }
        }

        reader
            .seek_frame(expected_frames as u64 + 10_000)
            .expect("越界定位应 clamp");
        assert_eq!(reader.position_frames(), expected_frames as u64);

        reader.seek_sec(0.5).expect("按秒定位");
        assert_eq!(reader.position_frames(), 22_050);
        let count = reader
            .read_frames(4, &mut inst_out, &mut vocal_out)
            .expect("按秒定位后读取");
        assert_eq!(count, 4);
        assert_stem_sum_close(
            &inst_out,
            &vocal_out,
            &expected_inst,
            &expected_vocal,
            22_050,
        );
        reader
            .seek_sec(f64::INFINITY)
            .expect("正无穷按秒定位应 clamp 到末尾");
        assert_eq!(reader.position_frames(), expected_frames as u64);
        reader.seek_frame(22_050).expect("复位");
    }

    #[test]
    fn test_karaoke_mixer_25ms_crossfade_smooth() {
        let mut mixer = KaraokeMixer::new(KARAOKE_SAMPLE_RATE, 0.0);
        let ramp_frames = 1_103usize;
        let dry = vec![[0.25f32, -0.2f32]; ramp_frames * 2];
        let inst = vec![[0.75f32, 0.4f32]; ramp_frames * 2];
        let vocal = vec![[0.0f32, 0.0f32]; ramp_frames * 2];
        let mut out = Vec::new();

        mixer.fade_in();
        mixer.mix_block(
            Some(&dry[..ramp_frames - 1]),
            &inst[..ramp_frames - 1],
            &vocal[..ramp_frames - 1],
            &mut out,
        );
        assert_eq!(mixer.wet_ramp_remaining, 1);
        assert!(mixer.wet_current < 1.0);
        mixer.mix_block(
            Some(&dry[ramp_frames - 1..ramp_frames]),
            &inst[ramp_frames - 1..ramp_frames],
            &vocal[ramp_frames - 1..ramp_frames],
            &mut out,
        );
        assert_eq!(out.len(), ramp_frames);
        assert_eq!(mixer.wet_ramp_remaining, 0);
        assert_eq!(mixer.wet_current, 1.0);

        mixer.fade_out();
        assert!(mixer.is_fading_out());
        mixer.mix_block(
            Some(&dry[ramp_frames..ramp_frames * 2 - 1]),
            &inst[ramp_frames..ramp_frames * 2 - 1],
            &vocal[ramp_frames..ramp_frames * 2 - 1],
            &mut out,
        );
        assert_eq!(mixer.wet_ramp_remaining, 1);
        assert!(mixer.is_fading_out());
        mixer.mix_block(
            Some(&dry[ramp_frames * 2 - 1..ramp_frames * 2]),
            &inst[ramp_frames * 2 - 1..ramp_frames * 2],
            &vocal[ramp_frames * 2 - 1..ramp_frames * 2],
            &mut out,
        );
        assert_eq!(out.len(), ramp_frames * 2);
        assert_eq!(mixer.wet_ramp_remaining, 0);
        assert_eq!(mixer.wet_current, 0.0);
        assert!(mixer.is_fully_dry());
        assert!(!mixer.is_fading_out());

        for pair in out.windows(2) {
            let jump = (pair[1][0] - pair[0][0]).abs();
            assert!(jump < 0.01, "crossfade jump too large: {jump}");
        }
    }

    #[test]
    fn test_karaoke_mixer_vocal_level_ramp_and_headroom() {
        let mut mixer = KaraokeMixer::new(KARAOKE_SAMPLE_RATE, 0.0);
        mixer.snap_wet(true);
        mixer.set_vocal_level(1.0);
        assert_eq!(mixer.vocal_level(), 1.0);

        let ramp_frames = 662usize;
        let inst = vec![[0.0f32, 0.0f32]; ramp_frames];
        let vocal = vec![[0.4f32, -0.4f32]; ramp_frames];
        let mut out = Vec::new();
        mixer.mix_block(
            None,
            &inst[..ramp_frames - 1],
            &vocal[..ramp_frames - 1],
            &mut out,
        );
        assert_eq!(mixer.vocal_ramp_remaining, 1);
        assert!(mixer.vocal_current < 1.0);
        mixer.mix_block(
            None,
            &inst[ramp_frames - 1..ramp_frames],
            &vocal[ramp_frames - 1..ramp_frames],
            &mut out,
        );
        assert_eq!(out.len(), ramp_frames);
        assert_eq!(mixer.vocal_ramp_remaining, 0);
        assert_eq!(mixer.vocal_current, 1.0);
        for pair in out.windows(2) {
            let jump = (pair[1][0] - pair[0][0]).abs();
            assert!(jump < 0.001, "vocal gain ramp jump too large: {jump}");
        }

        let mut headroom_mixer = KaraokeMixer::new(KARAOKE_SAMPLE_RATE, 1.0);
        headroom_mixer.snap_wet(true);
        let mut mixed = Vec::new();
        headroom_mixer.mix_block(
            None,
            &[[0.8, 0.8], [-0.8, -0.8]],
            &[[0.8, 0.8], [-0.8, -0.8]],
            &mut mixed,
        );
        assert_eq!(mixed, vec![[1.0, 1.0], [-1.0, -1.0]]);
        for sample in mixed.iter().flatten() {
            assert!(sample.is_finite());
            assert!((-1.0..=1.0).contains(sample));
        }
    }
}
