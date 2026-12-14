# Encore 采样级真无缝播放（Gapless Playback）原生 Rust 音频引擎实施指导文档（修订版）

> **文档定位**：本文档沉淀了基于 `main` 分支（`a069ba2`）与本机 Windows 环境的完整二次调研结论、外部审阅补全后的硬约束、已由用户拍板的技术选型、详细架构协议以及 Phase A–E 分阶段实施与验收标准。供后续执行 Agent 直接按阶段落地，**无需重复调研**。
>
> **总验收目标**：以 Pink Floyd《The Dark Side of the Moon》（月之暗面）等连续概念专辑 / 现场专辑为核心验收场景，在 **FLAC / WAV / ALAC / MP3 / AAC / OGG Vorbis** 六大格式下实现曲目自然衔接处 **0ms 采样级硬拼接、无静音断层、无爆音、无重叠**，同时 100% 兼容现有 60fps 逐字歌词、动态背景 BPM/低频律动、本地 AI 伴奏、Windows SMTC/任务栏/托盘、网易云听歌上报与待机归零护栏。

## 一、已拍板的关键决策（直接执行，不再反复）

| 决策项 | 已确认结论 |
| :--- | :--- |
| **播放主链路** | **Rust 原生音频引擎**取代 Tauri 运行时 WebView2 单 `<audio>` 主链路；`src/App.tsx` 按 `!isTauriRuntime()` 条件渲染 `<audio>`（仅浏览器 `pnpm dev` / `devPreview` 保留轻量回退），彻底杜绝 WebView2 媒体焦点干扰 |
| **音频输出层** | **基于现有 `windows 0.62.2` 直连 Windows WASAPI**（Shared Mode + Event-Driven `AUDCLNT_STREAMFLAGS_EVENTCALLBACK` + MMCSS `"Pro Audio"`），**不引入 `cpal` / `rodio` / `wasapi` crate** |
| **设备切换范围** | **本轮不做播放中无缝热切（不实现 `IMMNotificationClient` 实时监听）**；仅在初始化/恢复播放重建 `IAudioClient` 时取当前默认设备，播放中若设备意外失效（`AUDCLNT_E_DEVICE_INVALIDATED`）则优雅暂停并通知前端提示，避免崩溃 |
| **跨线程环形缓冲** | **零新增外部 crate**，在 Rust 内自实现 ~100 行标准 `Acquire/Release` 无锁 SPSC 环形缓冲（~220ms 深度） |
| **流式重采样** | 基于 `src-tauri/src/karaoke/mdx.rs` 现有 256 相位 LUT 思路演进为 **流式 32-tap Kaiser/Blackman-sinc 重采样器**，零新增外部 crate |
| **本地 AI 伴奏** | 在 **Phase C 直接下沉到 Rust 原生音频引擎内双轨流式混音**，不再使用双引擎共存，退役前端 Web Audio 搬运 100MB `AudioBuffer`；且 `karaoke/mdx.rs` 源解码统一复用新解码器以保证 0 样本对齐 |
| **Windows SMTC** | 基于现有 `windows 0.62.2` 原生调用 WinRT `ISystemMediaTransportControlsInterop::GetForWindow(hwnd)`，**不引入 `souvlaki`**，前端停用 `navigator.mediaSession` |
| **支持格式范围** | 本轮聚焦 **FLAC / WAV / ALAC / MP3 / AAC / OGG Vorbis** 六大主流格式；**Opus 暂不做**（`symphonia 0.6.1` 无内置 Opus 解码器，后续按需再评估） |
| **新增外部 crate 总数** | **0 个**（仅调整 `Cargo.toml` 中已有 `symphonia` 与 `windows` 的 feature 列表） |

## 二、本机环境、代码地图与已实证坑点

### 1. 本机实测环境
- **OS**：Windows 11（`NT 10.0.26300.0`）
- **工具链**：`rustc 1.100.1` / `cargo 1.100.1`
- **本机声卡拓扑**：同时存在 `XMOS USB Audio`（独立 USB DAC）、`Senary Audio`（板载）、`NVIDIA High Definition Audio`（HDMI 多声道）、`适用于 USB 音频的英特尔智音技术` 及虚拟声卡共 6 个设备。虽然本轮不做播放中热切，但不同默认设备的混音格式差异大（可能是 `WAVE_FORMAT_EXTENSIBLE` + 24/32-bit PCM 或 5.1/7.1ch），**必须严格按 `GetMixFormat()` 适配输出格式与声道数**。
- **已锁版本（`src-tauri/Cargo.lock`）**：`symphonia = "0.6.1"`、`windows = "0.62.2"`、`lofty = "0.26"`、`rustfft = "6.4"`、`ort = "2.0.0-rc.15"`、`reqwest = "0.12"`、`axum = "0.8"`、`tokio = "1"`。
- **Release 配置**：`opt-level = "s"`、`lto = true`、`codegen-units = 1`、`strip = true`（当前 `encore.exe` 约 8.68 MB）。

### 2. 已直接实查 `symphonia 0.6.1` 源码确认的坑点与事实
1. **Gapless 开关位置变更（0.5 → 0.6.1）**：
   - 旧版 `FormatOptions::enable_gapless` 已移除；在 `0.6.1` 中位于 `symphonia::core::codecs::audio::AudioDecoderOptions { gapless: true, verify: false }`（默认即为 `true`）。
2. **各格式原生 Gapless 现状（已核查 `symphonia-*-0.6.1/src`）**：
   - **FLAC / WAV / ALAC**：无损帧精确，零编码器延迟；本地 ALAC `.m4a` 直接由 `symphonia-codec-alac` 实时解码，**彻底消除当前 `audio_proxy/mod.rs` 首次 3.6–25s 转 WAV 等待与磁盘缓存膨胀**。
   - **MP3**：`symphonia-bundle-mp3 0.6.1` 原生解析 Xing/LAME Tag（`enc_delay` 已加 `528 + 1` 解码延迟补偿、`enc_padding`）并自动 `buf.trim(packet.trim_start, packet.trim_end)`。
   - **OGG Vorbis**：`symphonia-format-ogg` + `symphonia-codec-vorbis` 原生依据 Ogg granule position 自动 `trim_start` / `trim_end`。
   - **致命坑点 — M4A/MP4 中的 AAC 完全未实现 Gapless 裁剪**：
     - `symphonia-format-isomp4-0.6.1/src/demuxer.rs:309` 明确注释：`// Since edits are not currently supported ... TODO: Support edits`，不解析 `edts/elst` 或 `iTunSMPB`；
     - `symphonia-codec-aac-0.6.1/src/aac/mod.rs:53` 直接忽略 `_opts: &AudioDecoderOptions`，不调用 `buf.trim()`；
     - **必做措施**：必须在解码包装层自研 `mp4_gapless.rs`，解析 M4A/MP4 的 `iTunSMPB`（优先）与 `edts/elst`（回退），在解码输出 PCM 侧执行精确到样本的头尾裁切，并**用真实编码器生成的 `.m4a` 样本实测校准解码器自身帧延迟**。
3. **两项已知边界与优化**：
   - `Cargo.toml` 当前 `symphonia` 禁用了默认 feature，漏了 **`"opt-simd"`**，务必补上以启用 x86_64 SIMD 加速；
   - `symphonia-codec-aac` 仅支持 AAC-LC ≤2ch（不支持 HE-AAC/SBR 或 >2ch），遇到不支持的 AAC profile 需返回清晰可读错误提示；
   - `src-tauri/src/local/mod.rs` 的 `AUDIO_EXTENSIONS` 含 `"opus"`，本轮不新增 Opus 解码器，遇到本地 `.opus` 给出明确暂不支持提示。

### 3. 现有代码关键耦合点地图

| 文件 | 当前职责 | 改造要点 |
| :--- | :--- | :--- |
| `src/App.tsx` | 挂载 `<audio>` 元素 | 改为仅在 `!isTauriRuntime()` 时条件挂载 `<audio>`，确保 Tauri 模式下不与原生 `smtc.rs` 抢媒体焦点或冒出双 SMTC 卡片 |
| `src/hooks/useAudioEngine.ts` | 驱动 `<audio>`、`KaraokeMixerEngine`、`getLiveAudioTime()`、SMTC `navigator.mediaSession`、听歌上报 `flushPlaySession`、托盘事件监听 | Tauri 环境下切到 Rust 原生引擎命令/事件；`getLiveAudioTime()` 改为锚点本地外推；Tauri 下屏蔽 `navigator.mediaSession`；`flushPlaySession` 精确对接 `audio:track-transition` 避免重复上报 |
| `src/store/usePlayerStore.ts` | 队列唯一事实来源（顺序/随机/单曲循环/插播 `insertedNextIds`/拖动排序/私人 FM/历史日志/持久化） | 新增防重入 action `commitEngineTransition(toTrackNonce)`（明确覆盖 `loop-one`）；私人 FM 在倒数第 2 首即提前 `loadMoreFm()`；提供纯函数 `resolveNextTrackSpec(state)` 驱动 `audio_set_next` |
| `src/components/FluidMeshBackdrop.tsx` & `src/lib/audioTempo.ts` | 动态背景 WebGL 渲染 + `AnalyserNode` 低频能量/BPM 兜底 | 仅在 `shouldFlow && bpmSync` 时通知 Rust `audio_set_visualizer_active(true)`，保留 `BpmEstimator` 算法改消费 Rust 推送的 30Hz `{ energy, flux }`；离线 `bpm.rs` 权威锁定路径完全保留 |
| `src/lib/karaokeEngine.ts` | Web Audio 双轨 WAV 混音 | Phase C 下沉至 Rust 后在 Tauri 运行时退役（仅 `!isTauriRuntime()` 保留或清理） |
| `src-tauri/src/audio_proxy/mod.rs` & `cache.rs` | 本地 HTTP Range 代理、后台缓存下载、ALAC→WAV 转码、封面代理 `/cover` & `/local-cover` | **保留 `/cover` 与 `/local-cover/{track_id}`**（供前端和 WebGL 跨域读封面）；主播放不再走 `/stream` 与 `/local`；`audio-cache` 文件命名 `{song_id}_{level}.{ext}` 与 LRU 100% 兼容，临时文件改为带唯一后缀并共享 `in_flight` 防锁冲突 |
| `src-tauri/src/karaoke/mod.rs` & `mdx.rs` | ONNX DirectML/CPU 分离双轨 WAV 至 `audio-cache` | 保持分离管线不动；**源音频读取改为复用 `audio_engine::decoder`（开启 `gapless: true` + `mp4_gapless`）**，避免 MP3/AAC 切入伴奏时出现 20–50ms 时间轴错位；就绪后通知 `AudioEngine` 加载磁盘 `inst.wav` + `vocal.wav` |
| `src-tauri/src/taskbar.rs` & `tray.rs` | Windows 任务栏缩略图按钮与系统托盘菜单 | 保留事件机制，让 `smtc.rs` 与 `taskbar.rs` 共享播放状态同步 |
| `src-tauri/src/lib.rs` & `state.rs` | Tauri 命令注册、窗口可见性 `window:visibility`、全局 `AppState` | `AppState` 挂载 `Arc<AudioEngine>`、`Arc<SmtcController>` 与共享下载去重状态，注册音频与 SMTC 命令 |

### 4. 不可违背的既有护栏（摘自 `HANDOFF-3.md` / `docs/encore finale.md`）
- **零触碰视觉与玻璃层**：不改 `LiquidGlass.tsx`、`liquid-glass.js`、`index.css`、玻璃圆角/折射/性能模式、动效状态机与 `devGlassGuard.ts`；DEV 下 `[LiquidGlass Guard]` 保持 0 告警。
- **待机归零原则**：暂停、最小化或托盘隐藏时，音频渲染线程、解码线程、DSP 能量探针必须 0 轮询休眠（WebView2 GPU `0.00%`，整进程 CPU ≈ `0.00%`）。
- **构建与进程安全**：只用 `pnpm`；只跑 `pnpm tauri build --no-bundle`（不生成安装包，不建 GitHub Release）；禁止同时运行两个 Encore 实例；禁止按进程名批量杀 Chrome / `msedgewebview2.exe`；勿碰 `127.0.0.1:9334`。

## 三、Cargo.toml Feature 变更（0 新增外部 Crate）

在 `src-tauri/Cargo.toml` 中仅做两处 feature 增量（已在本机 `Cargo.lock` 对应的 crate 源码中验证存在）：

```toml
symphonia = { version = "0.6", default-features = false, features = [
    "aac", "alac", "flac", "isomp4", "mp3", "ogg", "pcm", "vorbis", "wav",
    "opt-simd",
] }

[target.'cfg(windows)'.dependencies]
windows = { version = "0.62", features = [
    # 既有 features
    "Win32_Foundation",
    "Win32_Graphics_Dwm",
    "Win32_Graphics_Gdi",
    "Win32_System_Com",
    "Win32_UI_Controls",
    "Win32_UI_Shell",
    "Win32_UI_WindowsAndMessaging",
    # 新增：WASAPI + MMCSS + COM 属性
    "Win32_Media_Audio",
    "Win32_Media_Multimedia",
    "Win32_System_Com_StructuredStorage",
    "Win32_System_Threading",
    # 新增：WinRT SMTC + 内存封面流
    "Foundation",
    "Media",
    "Media_Control",
    "Storage_Streams",
    "Win32_System_WinRT",
] }
```

## 四、整体架构与模块详细设计

### 1. 建议目录结构
```text
src-tauri/src/
├── smtc.rs                        # WinRT SMTC (ISystemMediaTransportControlsInterop) + 两段式封面更新
└── audio_engine/
    ├── mod.rs                     # 对外控制面 AudioEngine、状态机、代际守卫、Tauri 事件桥接
    ├── types.rs                   # TrackSpec、ClockSnapshot、TransitionEvent、EngineError
    ├── spsc.rs                    # 自实现 ~100 行 Acquire/Release 无锁 SPSC 环形缓冲 + 边界标记队列
    ├── mp4_gapless.rs             # MP4/M4A iTunSMPB & edts/elst 解析器（补齐 Symphonia AAC 缺口）
    ├── decoder.rs                 # Symphonia 0.6.1 流式解码器 + AAC 头尾样本精确裁剪 + 声道规范化
    ├── resampler.rs               # 流式 32-tap 256-phase Kaiser/Blackman-sinc 重采样器
    ├── source.rs                  # 统一音源：LocalFile / CachedFile / ProgressiveCacheSource (单路边下边存)
    ├── karaoke_mixer.rs           # Phase C: 双轨 WAV (inst + vocal) 流式对齐读取与 25ms 交叉淡化混音
    ├── dsp_meter.rs               # Phase C: 按需开关 3 频段 1-pole IIR 低频能量与通量探针
    └── wasapi_out.rs              # WASAPI Shared Event-Driven 渲染线程 + MMCSS + GetMixFormat 全格式适配
```

### 2. 四层线程与数据流模型
```text
[Tokio Async Pool: Prefetch / Source Loader]
   • 携带单调递增的 load_gen / next_gen 代际号，旧异步任务晚到时直接丢弃，防止串台
   • 当前曲剩余 ≤15s (或总长 <25s 立即) 异步打开下一首音源、探测元数据、预解首 ~0.5s PCM 放入 NextSlot
   • 单路 HTTP 下载 ProgressiveCacheSource：顺序写 .tmp_{id}_{level}_{nonce} 并推进 downloaded_bytes 水位，完成后原子 rename 进 audio-cache
   • audio_set_next 发现下一首指纹变化 → 立即置 AtomicBool 取消旧下载/解码并丢弃 NextSlot
         │ (准备好的 DecodedPreload / NextSlot)
         ▼
[Decoder & Stitcher Thread (高优先级普通线程，Condvar 休眠)]
   • 持有 CurrentDecoder + StreamingSincResampler + 可选 DualStemSource(伴奏)
   • 维持固定设备输出采样率 (device_sr, stereo f32)
   • 核心无缝拼接规则：
       - SPSC 缓冲深度仅 ~220ms；在 CurrentDecoder 真正返回 EOF 之前，绝不把 NextSlot 写入 SPSC（保留最大队列改写窗口）
       - 到达 EOF 时：
           * 若 NextSlot 就绪且 sample_rate 相同 → 不 reset 重采样器，NextSlot 第 0 帧紧接当前末帧输入同一滤波器
           * 若 NextSlot 就绪且 sample_rate 不同 → flush 当前重采样器群延迟后切新重采样器，紧接写入 NextSlot
           * 向边界标记队列投递 BoundaryMarker { device_frame_index, from_nonce, to_nonce, to_duration_sec }
   • SPSC 满或暂停时阻塞在 Condvar → 0% CPU
         │
         ▼ Lock-Free SPSC Ring (~220ms stereo f32, 0 Mutex, 0 Alloc)
[WASAPI Render Thread (MMCSS "Pro Audio", WaitForMultipleObjects 事件驱动)]
   • 绝不分配堆内存、绝不拿 Mutex、绝不执行 I/O 或日志打印
   • 严格按 GetMixFormat() 识别 SubFormat (IEEE_FLOAT / PCM)、位深 (16/24/32) 与声道数 (2/5.1/7.1)，出口做轻量转换与声道映射（不使用 AUTOCONVERTPCM）
   • 响应 WASAPI Event Handle：读 SPSC → 应用平滑 master_gain（5–15ms 斜坡仅用于手动启停/Seek/音量变化，曲目自然边界严禁淡入淡出）→ 写入 IAudioRenderClient 缓冲
   • 硬件级精确时钟：
       dac_played_frames = total_written_frames.saturating_sub(current_padding_frames)
   • 当 dac_played_frames 越过队首 BoundaryMarker.device_frame_index → 原子更新当前轨道锚点并触发通知线程发射 `audio:track-transition`
   • 暂停与设备释放/重建一致性：
       - 暂停流程：先 15ms 线性淡出 → 调用 IAudioClient::Stop() → 线程阻塞等待唤醒事件（0% CPU）
       - 连续暂停 >5s 释放 IAudioClient 句柄让 USB DAC 正常休眠；**释放前记录当前精确源轨播放位置 `paused_source_sec` 并清空 SPSC 与 `BoundaryRing`**；恢复播放时重建 IAudioClient（自动取当前系统默认设备，并按新采样率初始化重采样器），从 `paused_source_sec` 精确续播并恢复下一首预热，彻底避免 `total_written_frames` 归零导致边界标记错乱
   • 设备异常兜底：遇到 `AUDCLNT_E_DEVICE_INVALIDATED` 等错误时优雅暂停、释放句柄并向前端发送 `audio:state` 提示（不实现播放中自动热切）
```

### 3. 关键模块技术细节与不变量

#### (1) `spsc.rs` — 零依赖无锁环形缓冲
- 固定 2 的幂容量（例如 48kHz 下 16384 stereo frames ≈ 341ms，高低水位控制在 ~220ms，96kHz 下按 `next_power_of_two(device_sr / 4)` 动态分配一次）。
- 仅两个 `CachePadded<AtomicUsize>`：`write_idx`（解码线程写、渲染线程 `Acquire` 读）与 `read_idx`（渲染线程写、解码线程 `Acquire` 读），数据区用 `Box<[UnsafeCell<[f32; 2]>]>`，单生产者单消费者严格无数据竞争。
- 配套小型 `BoundaryRing`（容量 8 足够），传递曲目边界的 `device_frame_index`、`from_track_nonce`、`to_track_nonce`、`to_duration_sec` 与 `to_sample_rate`。

#### (2) `wasapi_out.rs` — `GetMixFormat` 全格式适配与事件驱动
- `IAudioClient::GetMixFormat()` 返回的 `WAVEFORMATEX` 可能是 `WAVE_FORMAT_EXTENSIBLE`（`wFormatTag == 0xFFFE`），必须解析 `WAVEFORMATEXTENSIBLE::SubFormat`：
  - `KSDATAFORMAT_SUBTYPE_IEEE_FLOAT`（32-bit float）：直接拷贝并映射声道；
  - `KSDATAFORMAT_SUBTYPE_PCM`（16-bit / 24-bit / 32-bit int，含 `wValidBitsPerSample == 24` 容器 32-bit 情况）：将 `[-1.0, 1.0]` `f32` 限幅量化写入对应整型布局；
  - 多声道设备（如 HDMI 5.1/7.1 或多路 DAC）：立体声 L/R 写入前两声道（FL/FR），其余声道填 `0`，绝不按 2ch 硬 `memcpy`。
- 初始化 `IAudioClient::Initialize` 时传 `AUDCLNT_SHAREMODE_SHARED` + `AUDCLNT_STREAMFLAGS_EVENTCALLBACK`，缓冲时长不低于 `GetDevicePeriod` 返回的 `DefaultDevicePeriod`，**不开启 `AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM`**，避免 Windows 额外重采样劣化音质。

#### (3) `mp4_gapless.rs` — MP4/M4A AAC Gapless 精确裁剪规格
- **优先级 1：`iTunSMPB` 自由格式原子**（位于 `moov/udta/meta/ilst/----`，`mean="com.apple.iTunes"`，`name="iTunSMPB"`）：
  - 内容为 12 组空白分隔十六进制数，前 4 组格式：`00000000 <enc_delay_hex> <enc_padding_hex> <total_valid_samples_hex>`。
  - 示例：`00000000 00000840 000001C0 00000000009A1234` → `delay = 2112`、`padding = 448`、`valid_samples = 0x9A1234`。
  - 直接轻量扫描 `moov` 字节切片，兼顾网络流与本地文件，不强依赖文件路径。
- **优先级 2：`edts/elst` Edit List 原子**（无 `iTunSMPB` 时回退）：
  - 读取音频 `trak` 的 `mdia/mdhd` timescale、`mvhd` movie timescale 及 `edts/elst` 条目：
    - **负值保护**：`media_time` 为有符号整数（`-1` 表示合法的 empty edit / 前置静音），**必须显式判断 `media_time < 0` 并跳过或单独处理**，严禁直接转 `u64` 导致下溢；
    - 当 `media_time > 0` 时：`delay_samples = media_time * sample_rate / mdhd_timescale`；
    - `valid_samples = segment_duration * sample_rate / mvhd_timescale`。
- **解码器裁剪执行与实测校准**：
  - 维护 `skip_head_remaining: u64`（初始 = `delay` + 实测校准后的解码器固有管线偏移）和 `emitted_valid_frames: u64`（上限 = `valid_samples`）；
  - **必做实测校准**：在 Phase A 编码阶段，使用真实编码器（`ffmpeg` / Apple AAC）将已知精确样本长度的连续正弦波切分为两段 `.m4a`，实测 `symphonia-codec-aac` 解码后首峰相对偏移，确认固有管线延迟是 `0` 还是 `1024` 样本，不可仅依赖构造假 metadata 的单测；
  - 每包解码后，先丢弃头部 `min(buf_frames, skip_head_remaining)` 帧，再截断超出 `valid_samples - emitted_valid_frames` 的尾部填充帧；
  - Seek 时需将目标时刻加上 `delay` 换算到容器帧号，并重置 `emitted_valid_frames` 与丢弃 Seek 落点前的多余帧，确保 Seek 与从头播放时间轴 100% 一致。

#### (4) `resampler.rs` — 流式 32-tap Sinc 重采样器
- 沿用 `mdx.rs` 的 256 相位归一化查找表思路，升级为 `HALF_TAPS = 16`（`TAPS = 32`）Kaiser（`beta ≈ 6.0`）或 Blackman-Harris 窗 sinc 核（表大小仅 `257 * 32 * 4B ≈ 32KB`，阻带衰减 >80dB，无明显高频滚降与混叠）。
- 维护环形/滑动输入历史缓冲区 + `f64` 相位累加器 `src_pos`；每次 `process(&[[f32; 2]], &mut out)` 吐出所有当前可计算输出帧并保留尾部 `TAPS - 1` 帧作为下一次调用的跨块历史。
- **黄金不变量**：
  - `src_rate == dst_rate`：零拷贝直通；
  - `Track A.sr == Track B.sr != dst_rate`：切歌时**不调用 `reset()`、不调用 `flush()`**，直接续喂 Track B 样本；
  - `Track A.sr != Track B.sr`：对 Track A 调用 `flush(&mut out)`（补 `HALF_TAPS` 帧零冲出滤波器残余群延迟）后，再为 Track B 构建新重采样器。

#### (5) `source.rs` — 统一音源与 `ProgressiveCacheSource`
- 本地文件：`LocalEntry.audio_path` 直接 `std::fs::File`（含 ALAC `.m4a`）。
- 缓存命中：`AudioCache::lookup(song_id, level)` 命中直接 `std::fs::File`。
- 在线未缓存：`ProgressiveCacheSource` 包装共享 `Arc<DownloadState>`：
  - **临时文件隔离与防锁冲突**：写入带唯一任务后缀的临时文件 `.tmp_{song_id}_{level}_{nonce}`（并在 `AppState` 维护跨模块共享的 `in_flight` 去重表，避免与 `audio_proxy`、`bpm.rs`、`karaoke` 同时写同一首歌触发 Windows `ERROR_SHARING_VIOLATION`）；下载完成后原子 `rename` 到 `{song_id}_{level}.{ext}` 并执行 `evict_if_needed`，取消时先关闭句柄再删临时文件；
  - **Hint 与无版权容错**：将 `SongUrlData.file_type` 显式传给 Symphonia `Hint`；若 `song_url` 返回 `url: None`（无版权/灰歌）或失败，及时向前端发 `audio:state { error }`，不静默卡死在 `NextSlot = None`；
  - **非 fast-start M4A、远端 Seek 与 CDN 403 续传**：已知 `Content-Length` 时返回 `is_seekable() = true`；若读偏移远超当前下载水位（如 `offset > downloaded + 2MB` 或 `probe` 读文件末尾 `moov`），发起轻量 HTTP `Range` 请求直读（尾部探测缓存在内存小块中）；**若主下载或 Range 请求遇到网易云 CDN 链接过期（`403 Forbidden`），自动重新调用 `ncm.song_url()` 刷新 URL 后从断点续传**；
  - `MediaSource::read()` 超过 `downloaded_bytes` 时阻塞在 `Condvar` 等待（监听 `cancel: AtomicBool`，切歌 0ms 唤醒）。

#### (6) `karaoke_mixer.rs`（Phase C 下沉与时间轴对齐）
- **源解码时间轴对齐（硬约束）**：`src-tauri/src/karaoke/mdx.rs` 读取原曲生成 44.1kHz `inst.wav` / `vocal.wav` 时，必须改用 `audio_engine::decoder`（开启 `AudioDecoderOptions { gapless: true }` + `mp4_gapless`），确保分离双轨与原曲直播从第 0 帧起严格对齐，杜绝 MP3/AAC 切入伴奏时跳拍 20–50ms；
- 当 `karaoke:progress` 达到 `ready` 或磁盘缓存命中时，前端调用 `audio_set_karaoke(stem_key, vocal_level)`；
- Rust 直接打开 `AudioCache::lookup_karaoke_stems(&stem_key)` 的 `inst.wav` + `vocal.wav`（44.1kHz 16-bit 立体声 PCM），按当前引擎精确已播位置 `current_time_sec` 换算到 44.1kHz 帧偏移 `seek` 两文件；
- 在解码线程内同步读取两轨做 25ms 线性交叉淡化切入，实时按平滑 `vocal_gain` 计算 `mix = inst + vocal * vocal_gain`（过防削波限幅），送入同一重采样器与 SPSC → WASAPI 渲染线程；
- 关闭伴奏或切换策略时同样做 25ms 交叉淡化无缝切回原曲或新 `stem_key`，切歌时自动回落原曲直播并等待新曲分离就绪。

#### (7) `smtc.rs` — 原生 WinRT SMTC 与两段式封面更新
- 初始化时机：在 `lib.rs` `setup` 中取得主窗口 `HWND` 后，按兼容 STA 的 COM 模型通过 `windows::core::factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()` 调用 `GetForWindow(hwnd)`。
- 启用能力：`SetIsEnabled(true)`、`SetIsPlayEnabled(true)`、`SetIsPauseEnabled(true)`、`SetIsNextEnabled(true)`、`SetIsPreviousEnabled(true)`、`SetIsStopEnabled(true)`。
- 事件转发：`ButtonPressed` 与 `PlaybackPositionChangeRequested` 回调运行在 WinRT 线程池线程，**只做轻量发 channel / Tauri event（`smtc:control`），绝不阻塞或执行重 COM 调用**。
- **两段式元数据与封面更新**：
  1. 切歌时**先同步 `Update()` 歌名、艺人、专辑并清空旧缩略图**（立即可见新歌信息，绝不顶着上一首封面）；
  2. 再按递增版本号异步加载封面（本地读 `LocalLibrary` 封面路径，在线拉取缩略图字节）写入 WinRT `InMemoryRandomAccessStream` + `DataWriter` → `RandomAccessStreamReference::CreateFromStream`，校验版本号未过时后执行第二次 `Update()`；
  3. 状态变更 / Seek / 切歌时同步更新 `PlaybackStatus` 与 `SystemMediaTransportControlsTimelineProperties`。

## 五、前后端命令与事件协议设计

### 1. Tauri Invoke 命令（前端 → Rust）
```ts
interface AudioTrackSpec {
  trackId: number;
  trackNonce: number;      // 对应 usePlayerStore.trackNonce，支持队列中同曲堆叠与 loop-one 区分
  isLocal: boolean;
  audioLevel: AudioLevel;  // "standard" | "higher" | "exhigh" | "lossless" | "hires"
  durationMs: number;
}

// 立即加载并播放/定位当前曲（主动切歌、首次恢复播放状态、音质切换）；内部自增 load_gen 作废旧加载
audio_load_track(spec: AudioTrackSpec, startSec: number, autoPlay: boolean): Promise<void>

// 声明当前曲目结束后的下一首；null 表示无下一首。幂等，指纹变化自增 next_gen 作废旧预热
audio_set_next(spec: AudioTrackSpec | null): Promise<void>

// 播控与音量
audio_play(): Promise<void>
audio_pause(): Promise<void>
audio_seek(seconds: number): Promise<void>
audio_set_volume(volume: number, muted: boolean): Promise<void>
audio_stop(): Promise<void>

// Phase C: AI 伴奏原生混音控制
audio_set_karaoke(stemKey: string | null, vocalLevel: number): Promise<void>
audio_set_karaoke_vocal_level(vocalLevel: number): Promise<void>

// Phase C: 按需 DSP 能量流开关（离开沉浸页/失焦/暂停/关 BPM 同步必须置 false）
audio_set_visualizer_active(active: boolean): Promise<void>

// Phase C: 原生 SMTC 元数据更新
smtc_set_metadata(meta: {
  trackId: number;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  isLocal: boolean;
  durationMs: number;
} | null): Promise<void>
```

### 2. Tauri Events（Rust → 前端）
- `audio:clock`（播放中 4Hz / 250ms 推送一次；Seek / 暂停 / 恢复 / 切歌瞬间立即推送一次；暂停时 0Hz）：
  `{ trackNonce: number, positionSec: number, durationSec: number, isPlaying: boolean }`
- `audio:track-transition`（WASAPI `dac_played_frames` 精确越过曲目边界瞬间发射）：
  `{ fromTrackNonce: number, toTrackNonce: number, reason: "gapless" | "ended", durationSec: number }`
- `audio:state`（缓冲/错误/设备异常暂停状态）：
  `{ trackNonce: number, buffering: boolean, error?: string }`
- `audio:spectrum`（仅 `visualizer_active == true && isPlaying` 时 ~30Hz 推送）：
  `{ energy: number, flux: number }`
- `smtc:control`：
  `{ action: "play" | "pause" | "toggle" | "next" | "prev" | "seek", positionSec?: number }`

### 3. 前端关键状态机契约（防重入、`loop-one` 与高精度时钟）
1. **60fps 锚点外推时钟（`getLiveAudioTime()`）**：
   - 模块级变量维护 `{ trackNonce, anchorPosSec, anchorPerfMs, durationSec, playing }`；
   - 收到 `audio:clock` 时：若 `playing` 且误差 `< 15ms`，做轻平滑纠偏防止歌词 1–2ms 回跳；若误差 `>= 15ms` 或发生 Seek / 切歌，硬对齐；
   - `getLiveAudioTime()` 同步返回 `playing ? clamp(anchorPosSec + (performance.now() - anchorPerfMs) / 1000, 0, durationSec) : anchorPosSec`（0 IPC、0 React 渲染）。
2. **`nextTrackNonce` 分配与无缝切歌防重入（含 `loop-one`）**：
   - `resolveNextTrackSpec(state)` 在队列/模式变化时为下一首分配稳定的 `nextTrackNonce`（维护单调递增计数器并绑定 `(nextIndex, nextTrack.id, playMode, audioLevel)`；当 `playMode === "loop-one"` 且 `!fmMode` 时，下一首指向当前曲自身并分配新的 `nextTrackNonce`）；
   - 在 `useAudioEngine.ts` 维护 `engineActiveNonceRef`：收到 `audio:track-transition (reason: "gapless")` 时：
     1. 立即写入 `engineActiveNonceRef.current = toTrackNonce`，确保后续 `useEffect` 看到 `trackNonce === engineActiveNonceRef.current` 时**跳过 `audio_load_track`**，不打断正在无缝播放的音频；
     2. 立即以 `"playend"` 结算上一首 `playSession` 并调用 `flushPlaySession("playend")`（标记 `fromTrackNonce` 已结算，避免 `trackId` effect 重复上报 `"ui"`）；
     3. 调用 `usePlayerStore.getState().commitEngineTransition(toTrackNonce)`：
        - 常规顺序/随机模式：推进 `currentIndex`、把 `trackNonce` 设为 `toTrackNonce`、更新 `history` / `insertedNextIds` / `lastNavDirection = 1`、加载新曲歌词（优先命中提前预取的歌词缓存）并持久化；
        - `loop-one` 模式：保持 `currentIndex` 不变、将 `trackNonce` 更新为 `toTrackNonce`、重置 `currentTime = 0` 与听歌上报会话，并自动触发下一轮 `audio_set_next` 指向自身的新 `nextTrackNonce`；
   - 收到 `reason: "ended"`（队列末尾无下一首或未预热完）：走原有 `nextTrack(true)` 逻辑兜底。

## 六、分阶段实施与验收清单（Phase A → Phase E）

> **执行纪律**：每个阶段完成后都必须跑通对应自动化测试 / 编译门禁，再进入下一阶段；Phase D/E 严守 `HANDOFF-3.md` 全部护栏。

### Phase A：核心解码、MP4 AAC 裁剪、流式重采样与无锁 SPSC（纯 Rust）
- **改动范围**：`src-tauri/Cargo.toml`（加 `opt-simd` 与 `windows` features）、新建 `src-tauri/src/audio_engine/{types,spsc,mp4_gapless,decoder,resampler}.rs`。
- **必过单测（`cargo test --lib`）**：
  1. `test_spsc_wraparound_and_order`：多轮回绕读写与边界标记严格有序；
  2. `test_lossless_gapless_sine_stitch`：将连续 440Hz 正弦波在非过零点硬切为两份 WAV / FLAC，经双轨无缝解码输出与原波逐样本比对：**最大误差 `< 1e-6`、总样本数 0 误差、边界一阶差分无跳变**；
  3. `test_mp3_and_ogg_gapless_trim`：验证 MP3 (LAME) 与 OGG Vorbis 解码开启 `gapless: true` 后头尾无填充残留；
  4. `test_mp4_aac_itunsmpb_and_elst_trim`：
     - 构造含 `iTunSMPB`、仅含 `elst`、以及含 `media_time == -1`（empty edit）的 MP4 元数据单测，验证无下溢与精确解析；
     - **真实编码器校准测试**：使用真实 AAC 编码生成的两段切分正弦波 `.m4a` 实测解码拼接，验证 `symphonia-codec-aac` 管线延迟校准准确、边界无静音缺口；
  5. `test_streaming_resampler_continuous_across_tracks`：两段 44.1kHz 切分正弦波连续送入 48kHz 流式重采样器（不 reset），与整段未切正弦波重采样输出对比 **误差 `< 1e-6`**；
  6. `test_streaming_resampler_cross_rate_transition`：44.1kHz → 96kHz 跨采样率 flush + 切换，无丢帧、无重叠、无 NaN/爆音。

### Phase B：WASAPI 事件驱动输出 + `ProgressiveCacheSource` + 引擎状态机
- **改动范围**：新建 `src-tauri/src/audio_engine/{wasapi_out,source,mod}.rs`。
- **验收**：
  1. 编写 `#[ignore]` 实机冒烟测试或 `src-tauri/examples/gapless_smoke.rs`，播放真实《The Dark Side of the Moon》（FLAC / ALAC / MP3 / AAC）：
     - 输出日志确认 `underrun_count == 0`、`boundary_gap_samples == 0`；
     - 人耳实听 *Speak to Me → Breathe*、*Time → The Great Gig in the Sky*、*Brain Damage → Eclipse* 0ms 真无缝；
  2. 本地 ALAC `.m4a` 直接秒播，确认不触发 WAV 转码、磁盘缓存零新增；
  3. 确认在 `XMOS USB Audio`、`Senary Audio` 等不同默认输出设备（不同采样率/位深/声道数）下启动播放均无爆音与变调；
  4. 暂停播放 >5 秒确认渲染/解码线程 CPU 归零且释放设备句柄，恢复播放后从精确位置续播且后续曲目边界触发正常；
  5. 验证 `ProgressiveCacheSource` 临时文件不与缓存冲突、切歌取消秒释放句柄、模拟 CDN `403` 可刷新 URL 续传。

### Phase C：原生 Windows SMTC + AI 伴奏下沉 + 按需 DSP 能量探针
- **改动范围**：新建 `src-tauri/src/smtc.rs`、`src-tauri/src/audio_engine/{karaoke_mixer,dsp_meter}.rs`；更新 `src-tauri/src/karaoke/mdx.rs` 复用新解码器；接入 `state.rs`、`lib.rs`、`taskbar.rs`。
- **验收**：
  1. 单测验证 `karaoke_mixer` 双轨 0 样本对齐（含 MP3/AAC 源曲与分离双轨时间轴一致）、25ms 交叉淡化无阶跃、`vocal_level` 0→1 平滑调节；
  2. 单测验证 `dsp_meter` 在 `active = false` 时 0 计算，`active = true` 时低频鼓点脉冲能量包络与 `bpm.rs` 一致；
  3. 确认 `smtc.rs` 初始化不阻塞主线程，切歌先同步更新文本再异步刷新封面，媒体键/锁屏/音量浮窗控制正常。

### Phase D：前端主链路切换与全能力对齐
- **改动范围**：`src/lib/tauri.ts`、`src/store/usePlayerStore.ts`、`src/hooks/useAudioEngine.ts`、`src/lib/audioTempo.ts`、`src/components/FluidMeshBackdrop.tsx`、`src/App.tsx`。
- **验收门禁**：
  - `pnpm exec tsc --noEmit` 通过；
  - `pnpm build` 通过；
  - `cargo test --lib` 全绿；
  - `git diff --check` 无空白错误；
  - `pnpm tauri build --no-bundle` 构建成功，核对 `encore.exe` 体积增量合理。

### Phase E：Release 实机全量验收与护栏回归
1. **《月之暗面》真无缝实机听测**：FLAC / ALAC / MP3 / AAC（含网易云在线流未缓存 & 命中缓存、本地文件）曲目衔接 0ms 无断层、无爆音、无重叠；
2. **动态队列与循环压测**：距曲尾 5 秒时执行「下一首播放」插播、待播列表拖动首位、删除下一首、切换单曲循环（验证无缝循环且不重复触发 `audio_load_track`）/随机、私人 FM 自动续杯，确认旧预热立即作废并无缝切到新目标；
3. **既有核心能力回归**：
   - 沉浸页 & 抽屉 60fps 逐字歌词对齐、Seek / 点击歌词跳转瞬时准确；
   - 动态背景 Styles 1–5 BPM 锁定与低频能量律动正常；
   - AI 伴奏标准/高精度模式分离就绪无缝切入（含 MP3/AAC 零跳拍）、人声滑块平滑、关闭伴奏 25ms 切回原曲、内存占用显著下降；
   - Windows 媒体键、锁屏、音量浮窗封面/进度拖拽、托盘右键、任务栏缩略图按钮全部正常且无重复 SMTC 卡片；
   - 网易云有效播放 ≥10s 切歌 / 自然播完 / 暂停 60s 听歌上报正常且无重复上报；
4. **护栏与待机归零回归**：
   - DEV 下 `[LiquidGlass Guard]` 0 告警；
   - 暂停与最小化/托盘隐藏后，任务管理器确认 WebView2 GPU `0.00%`、Encore 进程 CPU ≈ `0.00%`；
   - 完成后按 `AGENTS.md` 更新最新 `HANDOFF` 文档。
