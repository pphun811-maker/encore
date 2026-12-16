#### 任务 C1：按需 3 频段 DSP 能量与通量探针（dsp_meter.rs）
你是 Encore 项目的 Rust 开发助手。请仅实现单个模块文件 `src-tauri/src/audio_engine/dsp_meter.rs`（当前为占位文件，已在 `audio_engine/mod.rs` 声明 `pub mod dsp_meter;`）。

【绝对约束】
1. 只允许修改 `src-tauri/src/audio_engine/dsp_meter.rs`，严禁修改 `Cargo.toml`、`AGENTS.md`、`HANDOFF*.md`、`audio_engine/mod.rs` 或任何其他文件。
2. 零新增外部 crate，零 `unsafe`，不得引入后台线程或锁。
3. `active == false` 时 `push_frames` 必须立即返回（O(1)，零滤波/零开方/零回调），满足待机 0% CPU 护栏。

【需求与精确公共接口】
参考 `src-tauri/src/bpm.rs`（L118–204 的 3 频段 1-pole IIR 分频与 `power^0.25` 感知幅度通量思路）和 `src/lib/audioTempo.ts`（`BpmEstimator::push(nowMs, flux, rawEnergy)` 的消费约定，其中 `rawEnergy` 在 `[0, 1]`，`flux >= 0`），实现以下公共 API：

```rust
use serde::{Deserialize, Serialize};

/// 30Hz 频谱能量与通量帧，用于前端 `audio:spectrum` 事件。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumFrame {
    pub energy: f32, // 归一化低频能量，严格落在 [0.0, 1.0] 且有限
    pub flux: f32,   // 非负半波整流多频段通量 (>= 0.0) 且有限
}

pub struct DspMeter { /* 私有字段 */ }

impl DspMeter {
    pub fn new(sample_rate: u32) -> Self;
    /// 更新采样率（按 clamp 保护有效范围，重算 IIR 系数与 ~33.3ms hop 帧数，重置内部状态）
    pub fn set_sample_rate(&mut self, sample_rate: u32);
    /// 开关探针；从开切关或关切开时清空滤波器与累加器状态，避免重启瞬间的假尖峰
    pub fn set_active(&mut self, active: bool);
    pub fn is_active(&self) -> bool;
    /// 切歌或 Seek 时重置滤波状态、前帧频段记忆与当前窗口累加器
    pub fn reset(&mut self);
    /// 推入立体声 f32 PCM 帧；若 `!self.active` 立即返回；
    /// 每累积满一个 ~33.3ms（30Hz）窗口调用一次 `on_frame(SpectrumFrame)`。
    pub fn push_frames<F: FnMut(SpectrumFrame)>(&mut self, frames: &[[f32; 2]], on_frame: F);
}
```

【算法细节】
- 单声道混合：`mono = (frame[0] + frame[1]) * 0.5`（对非有限输入视为 0.0）。
- 3 频段 1-pole IIR 分频与 `bpm.rs` 一致：低频 `< 180Hz`，中频 `180..1600Hz`，高频 `> 1600Hz`：
  - `alpha_low = 1.0 - (-2.0 * PI * 180.0 / sr).exp()`
  - `alpha_mid = 1.0 - (-2.0 * PI * 1600.0 / sr).exp()`
  - `lp_low += alpha_low * (mono - lp_low)`，`lp_mid += alpha_mid * (mono - lp_mid)`
  - `low = lp_low`，`mid = lp_mid - lp_low`，`high = mono - lp_mid`
- 窗口大小：`hop_frames = (sample_rate as f64 / 30.0).round().max(1.0) as usize`（约 33.3ms，~30Hz）。
- 窗口结算：
  - `cur_low = (acc_low / count).powf(0.25)`，同理 `cur_mid`、`cur_high`。
  - 首次窗口（`!has_prev`）记下 `prev_*` 后可输出 `flux = 0.0`；后续窗口按正差加权：`flux = ((df_low * 2.1 + df_mid * 1.3 + df_high * 0.65) / 4.05) as f32`（取 `.max(0.0)` 且非有限归 0）。
  - `energy = (cur_low * 1.15).clamp(0.0, 1.0) as f32`（静默为 0，低频强鼓点显著抬升）。

【必写单测与验收】
在 `dsp_meter.rs` 末尾 `#[cfg(test)] mod tests` 编写至少 3 项单测：
1. `test_dsp_meter_inactive_zero_output`：`active = false` 推入 48000 帧强信号，回调次数为 0 且不污染内部状态。
2. `test_dsp_meter_drum_pulse_envelope`：合成 48kHz、120 BPM（每 0.5s 一次 80Hz 衰减低频鼓点）持续 4 秒立体声信号，开启 `active = true` 推入，验证：① 输出帧数符合 ~30Hz（约 115–125 帧）；② 鼓点时刻 `energy` 与 `flux` 显著高于鼓点间静音段，且全部值有限、`energy in [0.0, 1.0]`、`flux >= 0.0`；③ 静音段 `energy` 趋近 0。
3. `test_dsp_meter_sample_rate_and_reset`：验证 `set_sample_rate(96_000)`、`reset()` 与 `SpectrumFrame` 的 camelCase JSON 序列化。

完成后运行以下两项命令确认零错误零告警：
- `cargo test --manifest-path src-tauri/Cargo.toml --lib dsp_meter`
- `cargo check --manifest-path src-tauri/Cargo.toml --all-targets`

#### 任务 C2：双轨 WAV 伴奏流式读取与 25ms 交叉淡化混音器（karaoke_mixer.rs）
你是 Encore 项目的 Rust 开发助手。请仅实现单个模块文件 `src-tauri/src/audio_engine/karaoke_mixer.rs`（当前为占位文件，已在 `audio_engine/mod.rs` 声明 `pub mod karaoke_mixer;`）。

【绝对约束】
1. 只允许修改 `src-tauri/src/audio_engine/karaoke_mixer.rs`，严禁修改 `Cargo.toml`、`AGENTS.md`、`HANDOFF*.md`、`audio_engine/mod.rs` 或任何其他文件。
2. 零新增外部 crate，零 `unsafe`。复用已有 `crate::audio_engine::types::EngineError`。
3. 参考 `src-tauri/src/karaoke/mdx.rs` 的 `write_stereo_wav_16`（L1032–1080）：磁盘上的伴奏双轨文件是 44.1 kHz、16-bit signed little-endian PCM、2 声道（每帧 4 字节 `[L_i16_le, R_i16_le]`）标准 RIFF/WAVE 文件。

【需求与精确公共接口】
实现以下两个核心类型及全部公共方法：

```rust
use std::path::Path;
use crate::audio_engine::types::EngineError;

pub const KARAOKE_SAMPLE_RATE: u32 = 44_100;
pub const DEFAULT_CROSSFADE_MS: f32 = 25.0;
pub const VOCAL_GAIN_RAMP_MS: f32 = 15.0;

/// 双轨 16-bit 立体声 WAV 流式对齐读取器（inst.wav + vocal.wav）。
pub struct DualStemWavReader { /* 私有字段，内部使用 BufReader<File> + 复用字节缓冲，避免热路径频繁分配 */ }

impl DualStemWavReader {
    /// 打开配对的 `inst_path` 与 `vocal_path`。
    /// 健壮解析 RIFF/WAVE 头（遍历 chunk 定位 `fmt ` 和 `data`，不硬编码 44 字节偏移，兼容扩展 chunk），
    /// 校验 audio_format == 1 (PCM)、channels == 2、bits_per_sample == 16，以及两文件采样率一致；
    /// `total_frames` 取两文件 `data` 帧数的最小值保证严格配对。
    pub fn open(inst_path: &Path, vocal_path: &Path) -> Result<Self, EngineError>;
    pub fn sample_rate(&self) -> u32;
    pub fn total_frames(&self) -> u64;
    pub fn position_frames(&self) -> u64;
    pub fn position_sec(&self) -> f64;
    /// 将两文件同时精确定位到 `frame_index`（超出 `total_frames` 时 clamp 到 `total_frames`）。
    pub fn seek_frame(&mut self, frame_index: u64) -> Result<(), EngineError>;
    /// 按秒定位（`frame = (time_sec.max(0.0) * sample_rate as f64).round() as u64`）。
    pub fn seek_sec(&mut self, time_sec: f64) -> Result<(), EngineError>;
    /// 同步读取最多 `max_frames` 帧到 `inst_out` 和 `vocal_out`（调用前先 clear 两 Vec）。
    /// i16 转换规则：`sample as f32 / 32_768.0`（或与 `write_stereo_wav_16` 的 `32_767.0` 对称且 clamp 到 `[-1.0, 1.0]`）。
    /// 返回实际读取帧数（到达 EOF 返回 `Ok(0)`）。
    pub fn read_frames(
        &mut self,
        max_frames: usize,
        inst_out: &mut Vec<[f32; 2]>,
        vocal_out: &mut Vec<[f32; 2]>,
    ) -> Result<usize, EngineError>;
}

/// 带 25ms 线性交叉淡化与 15ms 人声增益平滑斜坡的伴奏混音器。
pub struct KaraokeMixer { /* 私有字段 */ }

impl KaraokeMixer {
    pub fn new(sample_rate: u32, initial_vocal_level: f32) -> Self;
    pub fn set_sample_rate(&mut self, sample_rate: u32);
    pub fn vocal_level(&self) -> f32;
    /// 平滑调整目标人声比例（clamp 到 `[0.0, 1.0]`），逐样本在 ~15ms 内线性斜坡过渡，避免拉链噪。
    pub fn set_vocal_level(&mut self, level: f32);
    /// 开始 25ms 线性交叉淡化切入伴奏（wet_mix 从当前值平滑过渡到 1.0）。
    pub fn fade_in(&mut self);
    /// 开始 25ms 线性交叉淡化切回原曲（wet_mix 从当前值平滑过渡到 0.0）。
    pub fn fade_out(&mut self);
    /// 立即对齐 wet_mix 为 1.0 或 0.0（不走斜坡，用于硬 Seek 或刚加载时）。
    pub fn snap_wet(&mut self, enabled: bool);
    /// 是否已完全回到原曲（target_wet == 0.0 且 current_wet <= 1e-6）。
    pub fn is_fully_dry(&self) -> bool;
    /// 是否正在淡出回原曲（target_wet == 0.0 且 current_wet > 1e-6）。
    pub fn is_fading_out(&self) -> bool;
    /// 将可选原曲帧 `dry` 与伴奏双轨 `inst` / `vocal` 混音并 **append** 到 `out`。
    /// - 帧数取 `inst.len().min(vocal.len())`（若 `dry` 为 `Some(d)` 则再与 `d.len()` 取 min）。
    /// - 每声道公式：
    ///   `wet = (inst_s + vocal_s * current_vocal_gain).clamp(-1.0, 1.0)`
    ///   `dry_s = dry frame 或 0.0`
    ///   `mixed = (dry_s * (1.0 - current_wet) + wet * current_wet).clamp(-1.0, 1.0)`
    /// - 逐帧推进 `current_wet` 和 `current_vocal_gain` 斜坡。
    pub fn mix_block(
        &mut self,
        dry: Option<&[[f32; 2]]>,
        inst: &[[f32; 2]],
        vocal: &[[f32; 2]],
        out: &mut Vec<[f32; 2]>,
    );
}
```

【必写单测与验收】
在 `karaoke_mixer.rs` 末尾 `#[cfg(test)] mod tests` 编写至少 3 项单测（临时文件放在 `std::env::temp_dir()` 并在测试末尾清理）：
1. `test_dual_stem_wav_reader_exact_seek_and_alignment`：调用 `crate::karaoke::mdx::write_stereo_wav_16` 写出已知波形的 `inst.wav` 与 `vocal.wav`（如 44100 帧），验证顺序读取、任意帧 `seek_frame`（0、中间、末尾）、`seek_sec` 的 0 样本对齐精度（`inst + vocal` 误差 `< 1e-4`）。
2. `test_karaoke_mixer_25ms_crossfade_smooth`：验证 44.1kHz 下 `fade_in()` 和 `fade_out()` 精确在约 1103 帧（25ms）完成平滑过渡，逐样本最大跳变 `|out[i][0] - out[i-1][0]| < 0.01`，且 `fade_out()` 完成后 `is_fully_dry() == true`。
3. `test_karaoke_mixer_vocal_level_ramp_and_headroom`：验证 `set_vocal_level(0.0 -> 1.0)` 在 ~15ms 内平滑变化无阶跃，以及 `inst = [0.8, 0.8]` + `vocal = [0.8, 0.8]` + `vocal_level = 1.0` 时严格限幅在 `[-1.0, 1.0]` 且无 NaN/Inf。

完成后运行以下两项命令确认零错误零告警：
- `cargo test --manifest-path src-tauri/Cargo.toml --lib karaoke_mixer`
- `cargo check --manifest-path src-tauri/Cargo.toml --all-targets`

#### 任务 C3：伴奏源解码复用 GaplessDecoder 实现 0 样本时间轴对齐（karaoke/mdx.rs）
你是 Encore 项目的 Rust 开发助手。请仅修改 `src-tauri/src/karaoke/mdx.rs` 中的 `decode_audio_to_stereo_44100` 函数（当前在 L90–201）及必要的 import / 单元测试，使其复用 `crate::audio_engine::decoder::GaplessDecoder`。

【背景与目的】
`docs/gapless_native_audio_guide_finale.md` 规定：AI 伴奏分离读取原曲生成 44.1kHz `inst.wav`/`vocal.wav` 时，必须改用 `audio_engine::decoder::GaplessDecoder`（开启 Symphonia 0.6.1 `gapless: true` + `mp4_gapless` AAC `iTunSMPB`/`elst` 裁剪），确保伴奏双轨与原生音频引擎直播从第 0 帧起严格 0 样本对齐，杜绝 MP3/AAC 切入伴奏时跳拍 20–50ms。

【绝对约束】
1. 只允许修改 `src-tauri/src/karaoke/mdx.rs`，严禁修改 `Cargo.toml`、`AGENTS.md`、`HANDOFF*.md`、`audio_engine/*` 或任何其他文件。
2. 保持函数签名完全不变：`pub fn decode_audio_to_stereo_44100(path: &Path, cancel: &AtomicBool) -> Result<Vec<[f32; 2]>, String>`。
3. 取消机制与错误字符串必须 100% 兼容现有调用方：检查 `cancel.load(Ordering::SeqCst)` 时返回 `Err("cancelled".to_string())`。
4. 不要改动 `MdxModelSpec`、`resample_stereo_sinc`、`MdxStft`、推理逻辑、`fuse_vocals_min_spec`、`write_stereo_wav_16` 和全部既有单元测试。

【实现要求】
1. 在 `decode_audio_to_stereo_44100` 中：
   - 打开 `File::open(path)`，提取扩展名 `let ext = path.extension().and_then(|e| e.to_str());`。
   - 调用 `crate::audio_engine::decoder::GaplessDecoder::open(Box::new(file), ext).map_err(|e| e.to_string())?`。
   - 读取 `let sample_rate = decoder.sample_rate();`，预估容量初始化 `let mut stereo: Vec<[f32; 2]>`（参考 `decoder.info().total_valid_frames` 合理 cap，避免超大分配）。
   - 循环调用 `decoder.decode_next_packet(&mut stereo)` 直到返回 `Ok(0)`；每轮循环前（或每 16 个包）检查 `cancel.load(Ordering::SeqCst)`，命中返回 `Err("cancelled".to_string())`；解码错误映射为 `Err(e.to_string())`。
   - 若 `stereo.is_empty()` 返回 `Err("音频解码结果为空".to_string())`。
   - 若 `sample_rate != TARGET_SAMPLE_RATE`，继续调用现有的 `resample_stereo_sinc(&stereo, sample_rate, TARGET_SAMPLE_RATE, cancel)`；否则直接 `Ok(stereo)`。
2. 清理 `mdx.rs` 顶部不再使用的 `symphonia::*` import，确保 `cargo check --all-targets` 零编译告警。
3. 在 `mdx.rs` 的 `#[cfg(test)] mod tests` 中新增单元测试 `test_mdx_decode_matches_gapless_decoder_alignment`：
   - 用 `write_stereo_wav_16` 生成一段 44.1kHz 正弦波 WAV 临时文件，验证 `decode_audio_to_stereo_44100` 与 `GaplessDecoder::decode_all` 输出长度完全一致、逐样本误差 `< 1e-6`。
   - 若本机 PATH 存在 `ffmpeg`（找不到则跳过该子分支，不报错），把该正弦波编码为 44.1kHz MP3（LAME）和/或 AAC `.m4a`，验证 `decode_audio_to_stereo_44100` 与 `GaplessDecoder::decode_all` 帧数 100% 相等且逐样本最大误差 `< 1e-6`（零帧偏移）。
   - 顺便测一次 `cancel` 置 `true` 返回 `Err("cancelled")`。测试结束清理临时文件。

完成后运行以下两项命令确认零错误零告警：
- `cargo test --manifest-path src-tauri/Cargo.toml --lib karaoke::mdx`
- `cargo check --manifest-path src-tauri/Cargo.toml --all-targets`