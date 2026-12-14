# HANDOFF-3
Phase: 3
Status: in-progress
Updated: 2026-12-15 06:06 +08:00
Updated-by: Antigravity (Gemini 4)

## 项目一句话
**Encore**（原 Music Lite）是面向 Windows 个人日常使用的轻量桌面音乐播放器：Tauri 2 + React 19 + TypeScript + Tailwind 4 + Rust，支持本地无损音乐库与网易云在线播放，视觉走 Apple Music 液态玻璃风格，并要求低资源占用（待机 GPU/CPU 归零、千首歌单滚动不掉帧）。

## 当前阶段目标
Phase 3 以「收尾 + 守护栏」为主：完成高斯模糊玻璃模式的实机验收，补齐加固批次剩余的三项验证，不再对玻璃引擎做结构性大改；所有改动必须先过本文件「护栏」章节，再动代码。

## 文档与代码地图
- **护栏总纲（先读）**：`docs/encore finale.md` —— Backdrop Root 七禁令、P0/P1/P2 加固方案、验收清单、已证伪死胡同。本文件的「护栏」章节是它的可执行摘要。
- **真无缝原生音频引擎指导文档**：`docs/gapless_native_audio_guide_finale.md` —— 采样级真无缝播放（Gapless Playback）修订版完整选型、架构协议与 Phase A–E 分阶段实施/验收计划。
- **原生 Rust 音频引擎（Phase A & B 已完成）**：`src-tauri/src/audio_engine/{types,spsc,mp4_gapless,decoder,resampler,source,wasapi_out,mod}.rs`、`src-tauri/examples/gapless_smoke.rs`。
- 视觉参考：`docs/apple-music-reference-guide.md`。
- 历史交接：`HANDOFF-1.md`（Phase 1，未修改）、`HANDOFF-2-archived.md`（Phase 2 全文归档，125KB）。
- 玻璃引擎：`src/components/LiquidGlass.tsx`、`src/lib/liquid-glass.js`、`src/lib/liquid-glass.d.ts`、`src/index.css`。
- 玻璃护栏与同步：`src/lib/devGlassGuard.ts`（DEV-only 巡检）、`src/lib/glassResync.ts`（`am:glass-resync` 事件）。
- 动效系统：`src/lib/motion.ts`、`src/hooks/useAnimatedPresence.ts`、`src/hooks/useDialogTransition.ts`、`src/hooks/useFlipReorder.ts`。
- 主界面：`src/App.tsx`、`src/components/{Sidebar,TitleBar,PlayerBar,QueueDrawer,TrackContextMenu,CoverStage,LyricsOverlay,Toast,ConfirmPrompt,SettingsDialog}.tsx`、`src/components/views/*`。
- 动态背景与 BPM：`src/components/FluidMeshBackdrop.tsx`、`src/components/DynamicBgPopover.tsx`、`src/lib/customBgRenderers.ts`、`src/lib/audioTempo.ts`、`src-tauri/src/bpm.rs`。
- 状态与持久化：`src/store/useUiStore.ts`、`src/types/music.ts`、`src-tauri/src/storage.rs`。
- 本地音乐：`src-tauri/src/local/mod.rs`、`src-tauri/src/audio_proxy/mod.rs`（`/local/{track_id}`、`/local-cover/{track_id}`）。
- 播放与上报：`src/hooks/useAudioEngine.ts`、`src/hooks/useWindowActivity.ts`、`src-tauri/src/ncm/mod.rs`、`src-tauri/src/lib.rs`。

## 护栏（不可违背，改代码前逐条对照）
### 1. Backdrop Root 七禁令
`.lg-body-glass` 的**任意祖先**（含 `.lg-host`、动画包装层、弹窗外壳）在静止态或动画的任意一帧，都不得满足以下任一条，否则 `backdrop-filter` 静默失效（玻璃消失/闪帧）：
1. `opacity < 1`（含 `@keyframes from { opacity: 0 }`、`transition: opacity`、`will-change: opacity`）
2. `clip-path` 不为 `none`
3. `mask` / `mask-image` 不为 `none`
4. `filter` 不为 `none`
5. `backdrop-filter` 不为 `none`（严禁玻璃嵌套玻璃）
6. `mix-blend-mode` 不为 `normal`
7. `isolation: isolate`

正确做法：玻璃表面进出场只做 `transform`（位移/缩放）；透明度只加在 `.lg-body-tint` / `.lg-content` 上；收起类裁切动画只作用在 `.lg-content` 上，**`.lg-body-glass` / `.lg-body-shadow` / `.lg-body-tint` 都不许用 `clip-path`**，要收就收它们自己的盒子（`bottom: calc(100% - 60px)`，`top` 保持 0，继承的 20px `border-radius` 负责圆角），见 `QueueDrawer` 的 `am-drawer-rolled`。三个原因各不相同：玻璃层是因为 Chromium 只用 `clip-path` 裁绘制结果、`backdrop-filter` 仍按元素矩形合成（表现为「动画期间模糊不收、结束后突然消失」）；阴影层是因为 `box-shadow` 按 border-box + `border-radius` 生成，`inset()` 里的 `round` 只圆裁剪矩形自身的四角（矩形比元素大 80px 时对不上），平切会同时削掉底角圆角和整条底部 elevation；tint 层是因为 `.lg-frosted-rim` 的四条方向发丝边是画在**元素自身边缘**上的 `inset` box-shadow（底部是 `inset 0 -1px`），裁切会把它连同整块面板一起切掉，收起后就没有底边了。

### 2. 材质、圆角与性能底线
- Tier-1（`dock` / `pill` / `menu`，单 Pass SVG 折射 + 硬件模糊）与 Tier-2（`sidebar` / `drawer`，原生 GPU `backdrop-filter` + `.lg-frosted-rim`）分级不得改动，不得把 Tier-1 换成纯 CSS 毛玻璃。
- 圆角体系不得改：侧栏 `20px`、待播抽屉 `20px`、右键菜单 `16px`、底栏 `24px`、窗口外壳 `28px`（最大化/真全屏 `0px`）。
- `MAP_AREA_BUDGET = 74_000` 与 `selfClipped` 优化必须保留（6 步滤镜）。
- 禁止给 `.lg-body-glass` 加 `will-change: backdrop-filter`；禁止给静止组件长期挂 `will-change: transform`。
- 所有玻璃变体的 CSS 首帧 `backdrop-filter` 兜底必须带 `:not([data-lg-reduced="true"])` 守卫。
- **滚动期间不得做任何肉眼可见的降级**：玻璃不能消失、不能变样，也不能「滚动降级、停下恢复」。

### 3. LiquidGlass 生命周期红线
- 生命周期 Effect 只依赖 `activeSvg`（= `useSvgRefraction && !reducedTransparency && !suspendRefraction && !gaussianGlass`）、`reducedTransparency`、`selfClipped`；`radius` / `optics` / `prefix` / `fallback` 一律走「增量 Effect」的 `glass.update()` 原地更新。
- 任何参数变化都不得 `destroy()` 后重建 `createGlass`：会重生成位移贴图并闪回 CSS fallback，这是历史「玻璃静默失效/闪帧」的根因。
- 侧栏折叠/展开必须透传 `suspendRefraction`；变形结束靠 `<aside>` 自身 `transitionend` + `SIDEBAR_MORPH_MS + 60ms` 兜底。
- 尺寸对比用 `Math.round` + 精确相等（不要 `< 2px` 永久丢弃）；`W/H < 2` 时重置 `lastW` / `lastH`。

### 4. 高斯模糊玻璃模式（性能模式，`gaussianGlass`）红线
1. **性能模式已真正降级为纯 `backdrop-filter`**：`activeSvg` 包含 `&& !gaussianGlass`，开启后走 `!activeSvg` 分支并使用更短的 `preset.gaussianFilter`，不再建滤镜图或解码位移图。
2. **禁止复用 `data-lg-reduced` 通道**：那条规则会 `backdrop-filter: none !important`，连模糊一起关掉。性能模式必须用独立的 `data-lg-gaussian`。
- 持久化走 localStorage（键 `encore:gaussian-glass`，与 `encore:reduced-transparency` 同通道），**不进 `AppSettings` / Rust**：走 `settings.json` 会在 `loadSettings()` 完成前先渲染液态材质再消失。
- 边缘强度只调 token，不改规则：**浅色**只剩一条分离线（`--lg-gaussian-edge-bright-light: transparent`，`--lg-gaussian-edge-dark-light` 0.15），**深色**仍是双色（0.62 + 0.26）。浅色当年是有亮线的，但白面板上那条亮线是白压白、只剩下"很粗的白框"观感，用户 2026-12-14 明确要求浅色去掉、深色保留；`transparent` 是唯一正确写法（删掉规则会让深色也变单线，深色单线会溶进色纱里看不见）。
- 性能模式**浅色**的 tint 直接**整个去掉**（不是调小）：`@media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) … .lg-body-tint }` + `:root[data-theme="light"] …` 两段都置 `background-color: transparent`；深色不动。原因：白色 veil 只要存在就是"白纸"，缩 alpha 治不了（45% 的白还是白）；浅色只剩模糊 + 中性色纱（`--lg-gaussian` 那条 `linear-gradient`，浅 0.07 / 深 0.05）。所以浅色性能模式**没有**可调的 tint 值，要更实只能在 `lg-tint-*` 之外另开机制——先别开。
- 该模式只覆盖 `LiquidGlass` 体系：`dialog.am-dialog::backdrop` 的 `blur(10px)` 与侧栏环境光晕的 `filter: blur(28px)` 不受影响。

### 5. DEV 护栏（`devGlassGuard.ts`）
- 每次改动玻璃相关代码后，DEV 下必须 `[LiquidGlass Guard]` **0 条告警**。
- 读计算样式只能用 `cs.getPropertyValue()` 并同时读无前缀与 `-webkit-` 前缀；**绝不要直接读 `cs.<camelCase>`**（WebView2 下读回 `undefined`，会刷 15 条误报）。
- 窗口外壳（`App.tsx` 根节点）带 `isolate` 是有意的层叠上下文，用 `data-lg-root="true"` 豁免；不要因为「看起来违规」就删掉它。
- 沉浸页内没有任何 `LiquidGlass` 宿主（Dock 是纯 CSS 胶囊），`LyricsOverlay` 的内联 `isolation: isolate` 不影响护栏。

### 6. 视觉与交互硬约束
- UI 文案禁止出现中点 `·`（歌曲/艺人/专辑等接口原始数据除外）。
- 进度条/音量条不显示圆点滑块（thumb dot），保持纯填充胶囊；链接悬停只高亮、不加下划线。
- 艺人页不做 MV 与相似歌手；空白区屏蔽浏览器默认右键菜单。

### 7. 工程、发布与进程安全
- 包管理只用 **pnpm**（不要引入 `package-lock.json`）。
- 构建只跑 `pnpm tauri build --no-bundle`；**不生成 NSIS/MSI，不创建 GitHub Release**；代码正常推送。
- 不要同时运行两个 Encore 实例：Debug 与 Release 共用 `%APPDATA%\com.encore.app` 与同一个 WebView2 用户数据目录，会互相覆盖播放状态、抢占数据目录。
- 构建时若 `encore.exe` 锁住目标文件，直接关闭该进程后重建。
- **禁止按进程名批量杀浏览器**：曾用 `Get-Process chrome | Stop-Process -Force` 杀光用户全部 Chrome 标签页与登录态，无法恢复。需要自动化浏览器必须用独立 `--user-data-dir` 起隔离实例，并先征得用户同意；也不要杀 `msedgewebview2.exe`。
- 本机 `127.0.0.1:9334` 是用户自己的 `token-bar` CDP 端口，与 Encore 无关，不要关。Encore 的 CDP 约定用 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`。

### 8. 性能与后台占用约束
- 动态背景：前台播放帧率上限 31 FPS、`RENDER_SCALE = 0.28`；暂停/失焦/`prefers-reduced-motion` 切 `staticMode`；最小化/托盘隐藏立即 `pause()`。
- 歌词：窗口隐藏或暂停静止 1.8s 后给 AMLL `LyricPlayer` 传 `disabled=true`，交互时自动唤醒。
- 窗口失焦/隐藏时用 `data-animations-paused` 暂停全部无限装饰动画；沉浸页完全展开后主工作区 `visibility: hidden`（`lyricsCovering`），跳过底层玻璃合成。
- 不得回退 `.am-track-row` 的 `content-visibility: auto`（实测去掉会把 jank 从 5% 劣化到 23%）。

### 9. 已证伪的死胡同（不要重复试）
- 把 `MAP_AREA_BUDGET` 压到 `40_000` 以下（高光边沿可见漂移）或调回 `110_000` 以上（掉帧回潮）。
- 位移贴图切 2–4 个 tile、缩窄 Dock 折射矩形、或只给播放栏部分区域加滤镜（只要挂着 SVG 滤镜就走完整流程）。
- 给滚动容器加 `isolation: isolate` / `contain: strict`（无效）。
- 原地改 `<filter>` 节点属性却不换新 filter ID，或用 `innerHTML` 重建 SVG 滤镜（会得到 XHTML 命名空间节点，折射静默失效，但滚动看起来「变流畅」）。
- 移除滤镜里的中性底色 `feFlood`（1.7 万边缘像素变化），或把高光 `feComposite arithmetic` 换成 `feBlend plus`（2930 像素变化）。
- 滚动时降级/关闭 Dock 折射；给 `.lg-body-glass` 加 `will-change`。

## 本轮完成（Phase 3 起点，最新在前）
- **补齐 Windows 11 SMTC 应用身份解析（开始菜单 AUMID 快捷方式 + 窗口 PropertyStore，2026-12-15，未提交）**：实机复测确认设备热切已丝滑生效，但仅写 `HKCU\Software\Classes\AppUserModelId` 仍被 Win11 快速设置 SMTC 显示为「未知应用」（Win11 SMTC 只从 `shell:AppsFolder` 索引的开始菜单 `.lnk` 读取 `PKEY_AppUserModel_ID`）。现已在 `src-tauri/Cargo.toml` 补充 `Win32_UI_Shell_PropertiesSystem`，并在 `smtc.rs` 通过 `IShellLinkW` + `IPropertyStore` + `IPersistFile` + `SHChangeNotify` 自动维护 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Encore.lnk`（写入 `System.AppUserModel.ID = com.encore.app` 与图标），同时经 `SHGetPropertyStoreForWindow` 绑定主窗口 AUMID；重建 Release `encore.exe`（9,012,736 字节，SHA256 `24C3D2F302087C63A9CBB7BC7050346B959F47FAC9358FF4F93EE2567211402B`）。
- **修复 Phase E 实机验收两项问题（SMTC「未知应用」+ 默认音频输出设备热切，2026-12-15，未提交）**：① **SMTC 应用标识**：`src-tauri/Cargo.toml` 为已有 `windows 0.62` 补充 `Win32_System_Registry` 并直接暴露已锁定的 `windows-core 0.62`（零新增外部 crate）；`smtc.rs` 与 `lib.rs` 在建窗/SMTC 前注册用户态 `HKCU\Software\Classes\AppUserModelId\com.encore.app`（`DisplayName = "Encore"`、`IconUri = %APPDATA%\com.encore.app\app-icon.ico`）并调用 `SetCurrentProcessExplicitAppUserModelID`，消除便携版「未知应用」显示；② **默认音频设备热切**：`wasapi_out.rs` 通过 `#[implement(IMMNotificationClient)]` 监听 `OnDefaultDeviceChanged(eRender, eConsole)` 并对比当前打开的 `endpoint_id`，用户切换系统默认扬声器/DAC 时立刻停播并释放旧设备句柄，通知 `audio_engine/mod.rs` 的 `clock_thread_main` 打开新默认设备、按新采样率重建/同步 SPSC、精确定位解码器与伴奏并自动续播（无可用设备时优雅暂停提示）。重建 Release `encore.exe`（9,007,104 字节，SHA256 `D4456485B791B61FAD96E58D3FDE319FCF29488451A3FD016DB40B2B27AD8AB3`）。
- **修复未缓存在线曲首次无缝切歌报 `读取音频包失败: cancelled`（2026-12-15，未提交）**：根因是 `audio_engine/mod.rs` 在曲目 A 到达 EOF 从 `NextSlot` 晋升曲目 B 时，未剥离 `NextSlotState.cancel_flag` 且未将其所有权移交至 `ActiveDecoderState` / `current_load_cancel`，导致切歌后前端立刻下发 `audio_set_next(曲目 C)` 时误将仍在渐进下载中的曲目 B 的 `cancel_flag` 置 `true`。现已让 `PreloadedTrack`、`DecoderCommand::Load` 与 `ActiveDecoderState` 持有各自 `cancel_flag`，晋升瞬间原地替换为全新的未触发 `slot.cancel_flag` 并把曲目 B 的 `cancel_flag` 移交至当前播放态；补加回归单测 `test_gapless_promotion_detaches_next_slot_cancel_flag` 并重建 Release `encore.exe`（8,873,984 字节，SHA256 `1A4F1FC6B5B8E865B78211C00A87CEA39D2B858507A3ABA8FFBF08A9721FC892`）。
- **原生音频引擎 Phase D 全量落地与 Release 构建通过（2026-12-15，未提交）**：复核通过 D1/D2 后完成前端播放主链路切换与 Release 构建：① `src/store/usePlayerStore.ts` 改用单调递增 `trackNonce` 分配器，新增 `resolveNextTrackSpec`（按 `(trackNonce, nextIndex, trackId, playMode, fmMode, audioLevel)` 幂等分配稳定 `nextTrackNonce`，覆盖 `loop-one` 自循环与 FM 倒数第 2 首提前续杯）、`peekNextTrackForNonce`、防重入 `commitEngineTransition(toTrackNonce, durationSec)` 及 24 首内存歌词预取缓存 `prefetchLyricsForTrack`；② `src/hooks/useAudioEngine.ts` 在 `isTauriRuntime()` 下完整切到 Rust 原生引擎（`audio_load_track` / `audio_set_next` / `audio_play` / `audio_pause` / `audio_seek` / `audio_set_volume` / `audio_stop` / `audio_set_karaoke` / `audio_set_karaoke_vocal_level` / `smtc_set_metadata`），实现 60fps 硬件时钟锚点本地外推 `getLiveAudioTime()`（`<15ms` 轻纠偏、`>=15ms` 与 Seek/切歌硬对齐）、`engineLoadedKeyRef` 防重入跳过无缝重加载、`settledNonceRef` 杜绝自然播完与 `trackNonce` cleanup 重复上报、原生伴奏等待当前加载完成后零内存搬运接管，并彻底停用 Tauri 下 `navigator.mediaSession` 与 `KaraokeMixerEngine`；`!isTauriRuntime()` 浏览器预览回退路径保持完整；③ `src/App.tsx` 改为 `{!isTauriRuntime() && <audio ... />}` 条件挂载，彻底消除 WebView2 媒体焦点与双 SMTC 卡片冲突；零触碰 `LiquidGlass` / CSS 护栏文件。
- **原生音频前端协议与按需频谱桥接（2026-12-15，D1/D2 双代理交付，未提交）**：`src/lib/tauri.ts` 补齐原生音频与 SMTC 的 7 个导出类型及 11 个 invoke 封装，保留全部既有导出和 `api` 方法；`src/lib/audioTempo.ts` 新增独立峰值自适应归一化的 `pushNativeSpectrum` 与 `idle`，保留原 `sample()`/`BpmEstimator`；`src/components/FluidMeshBackdrop.tsx` 在 Tauri 下改为 `audio:spectrum` 30Hz 事件驱动，仅在 `shouldFlow && bpmSync` 时开启 DSP 订阅并停用额外 rAF，关闭条件/卸载会立即 `unlisten` 并调用 `audioSetVisualizerActive(false)`；浏览器预览、Web Audio 回退与离线 `getTrackBpm` 权威锁定路径保持不变，并补上 `prefers-reduced-motion` 实时监听。
- **原生音频引擎 Phase C 全量集成完成（2026-12-15，纯 Rust 后端，未提交）**：复核通过 C1/C2/C3 后，将 `DspMeter` 与 `DualStemWavReader` + `KaraokeMixer` 完整接入 `audio_engine/mod.rs` 与 `lib.rs`：① `EngineEventSink` 新增 `emit_spectrum` 推送 `audio:spectrum`（仅实际写入 SPSC 且 `visualizer_active == true` 时运行，prefill/暂停/关闭态 0 计算 0 推送）；② 解码线程 `ActiveDecoderState` 新增 `ActiveKaraokeState`，自动区分 44.1kHz 同采样率（重采样前 0 样本相位对齐混音）与 48/96kHz 跨采样率（独立重采样器 + 设备率 25ms 交叉淡化），支持伴奏进入/退出 25ms 淡入淡出、标准↔高精度策略切换 25ms 平滑过渡、Seek/恢复精确对齐、以及曲尾 EOF 自动回落原曲并无缝衔接 `NextSlot`；③ 在 `lib.rs` 注册 `audio_set_karaoke`、`audio_set_karaoke_vocal_level`、`audio_set_visualizer_active` 三个命令，并补充同/跨采样率伴奏淡入淡出与 DSP 门控集成单测 `phase_c_tests`。
- **原生音频引擎 Phase C1–C3 模块落地并审阅通过（2026-12-15，纯 Rust 后端，未提交）**：C1 `audio_engine/dsp_meter.rs` 实现按需 3 频段 1-pole IIR 能量/通量探针（关闭态 O(1) 零计算）；C2 `audio_engine/karaoke_mixer.rs` 实现健壮 RIFF/WAVE chunk 解析、双轨精确 Seek/同步读取、25ms 交叉淡化与 15ms 人声增益斜坡；C3 `karaoke/mdx.rs::decode_audio_to_stereo_44100` 改用 `GaplessDecoder`，保留取消语义与 44.1kHz 重采样并补零样本对齐单测。三项仅修改各自边界文件。
- **原生音频引擎 Phase C 启动：WinRT SMTC 模块落地与并行桩位就绪（2026-12-15，纯 Rust 后端，未提交）**：按 `docs/gapless_native_audio_guide_finale.md` 新建 `src-tauri/src/smtc.rs` 并接入 `state.rs`、`lib.rs`、`audio_engine/mod.rs`：① 通过 `ISystemMediaTransportControlsInterop::GetForWindow(hwnd)` 绑定主窗口 SMTC，注册 `ButtonPressed` 与 `PlaybackPositionChangeRequested` 轻量事件转发至 `smtc:control`；② 实现两段式元数据/封面更新（切歌先同步清旧缩略图并更新歌名/艺人/专辑与时间线，再按递增版本号在 MTA 后台线程异步加载本地或允许域名的在线 300×300 封面写入 `InMemoryRandomAccessStream` 更新）；③ 在 `lib.rs` 注册 `smtc_set_metadata` 并让 `audio_play`/`audio_pause`/`audio_stop`/`set_taskbar_playing` 与 `TauriEventSink::emit_clock` 自动同步 SMTC 状态与时间线（节流 2s，Seek/切歌即时更新，0 轮询线程）。同时在 `audio_engine/mod.rs` 预留 `dsp_meter` 与 `karaoke_mixer` 空白桩位，便于外部 Agent 并行实现 C1/C2/C3 零文件冲突。
- **原生 Rust 真无缝音频引擎 Phase A 与 Phase B 落地（2026-12-15，纯 Rust 后端，未切前端主链路、未构建打包）**：按 `docs/gapless_native_audio_guide_finale.md` 零新增外部 crate 完成 Phase A/B 全部模块并挂入 `AppState` / `lib.rs`（`audio_load_track` / `audio_set_next` / `audio_play` / `audio_pause` / `audio_seek` / `audio_set_volume` / `audio_stop`；前端仍保持旧链路直到 Phase D）：
  - **Cargo 特性增量**：`src-tauri/Cargo.toml` 为 `symphonia` 启用 `opt-simd`，为 `windows 0.62` 补充 WASAPI / MMCSS / WinRT SMTC 所需特性（其中 `CreateEventW` 在 `windows 0.62` 需显式加 `Win32_Security`）。
  - **Phase A（核心解码、裁剪、重采样、SPSC）**：新建 `audio_engine/{types,spsc,mp4_gapless,decoder,resampler}.rs`：① 自实现缓存行对齐 `Acquire/Release` 无锁 `AudioRingBuffer` 与容量 16 的 `BoundaryRing`；② 32-tap / 256-phase Kaiser（`beta=8.0`）流式 sinc 重采样器，采用精确有理数相位累加（零漂移、同采样率跨曲不 `reset`/`flush`、跨采样率 `flush` 后重建）；③ `mp4_gapless.rs` 轻量跳过 `mdat` 解析 `moov`（优先 `iTunSMPB`，回退 `edts/elst` 并显式保护 `media_time < 0` 空编辑段不下溢）；④ `GaplessDecoder` 开启 Symphonia 0.6.1 `gapless: true`（原生 MP3/OGG/FLAC/WAV/ALAC）+ AAC 样本级头尾裁切与热重叠加 Seek（经真实 `ffmpeg` AAC `.m4a` 实测校准确认 `symphonia-codec-aac` 固有管线偏移为 0 样本），对 Opus / 非 AAC-LC 返回清晰中文错误。
  - **Phase B（WASAPI 输出、渐进缓存音源、引擎状态机）**：新建 `audio_engine/{wasapi_out,source,mod}.rs` 与 `examples/gapless_smoke.rs`，并在 `audio_proxy/{cache,mod}.rs` 共享 `InFlightDownloads` 与唯一后缀临时文件 `.tmp_{song_id}_{level}_{nonce}`：① `wasapi_out.rs` 基于 Shared Mode + `AUDCLNT_STREAMFLAGS_EVENTCALLBACK` + MMCSS `"Pro Audio"`（无 `AUTOCONVERTPCM`），严格按 `GetMixFormat()` 适配 `F32`/`I16`/`I24Packed`/`I32` 与 1/2/多声道映射，12ms 平滑增益斜坡仅作用于启停/Seek/音量（曲目边界零淡入淡出），硬件 `GetCurrentPadding` 精确时钟触发 `BoundaryMarker`，连续暂停 >5s 释放设备句柄供 USB DAC 休眠（保留精确 `paused_source_sec` 供恢复续播），遇 `AUDCLNT_E_DEVICE_INVALIDATED` 优雅暂停并上报提示；② `ProgressiveCacheSource` 采用 Windows `FILE_SHARE_READ|WRITE|DELETE` 支持边读边写与完成后原子 `rename` 进 `audio-cache`，支持远距 HTTP `Range` 直读（兼容非 fast-start M4A 尾部 `moov`）、CDN `403`/`410` 自动刷新 `song_url()` 断点续传，以及 `tokio::sync::Notify` + `select!` 毫秒级取消断流与临时文件清理；③ `AudioEngine` 实现 `load_gen`/`next_gen` 代际守卫、剩 ≤15s（或 <25s 立即）异步预解 ~0.5s 进 `NextSlot`、SPSC ~220ms 低水位与暂停/待机 Condvar 0% CPU 休眠。
- **采样级真无缝原生 Rust 音频引擎调研与落地指导文档定稿（2026-12-15，未改业务代码）**：完成全链路代码与本机环境/crate 源码实查，并输出可执行指导文档 [docs/gapless-native-audio-guide.md](docs/gapless-native-audio-guide.md) 交接后续执行。核心拍板决策：① 零新增外部 crate，直接基于已有 `windows 0.62.2` 实现事件驱动 WASAPI（MMCSS `"Pro Audio"` + `IMMNotificationClient` 设备热切 + `GetCurrentPadding` 硬件时钟）与 WinRT 原生 SMTC；② 自实现 ~100 行 `Acquire/Release` 无锁 SPSC 环形缓冲与基于 `mdx.rs` 演进的流式 32-tap sinc 重采样器（同源采样率跨曲不断流）；③ 实查 `symphonia 0.6.1` 源码确认 MP3/OGG 原生支持 gapless、FLAC/WAV/ALAC 帧精确（同时顺手消除本地 ALAC 首播转 WAV 痛点），但 **M4A/MP4 AAC 未实现 `elst`/`iTunSMPB` 裁剪**，方案已纳入自研 `mp4_gapless.rs` 补齐并顺手开启 `symphonia/opt-simd`；④ AI 伴奏双轨混音在 Phase C 直接下沉至 Rust 原生引擎，本轮聚焦 FLAC/WAV/ALAC/MP3/AAC/OGG Vorbis 六大格式（暂不做 Opus）。
- **最新 `moment` 直接合并到 `main` 并修正拖动浮层（2026-12-15）**：已撤回本轮误落在 `autumnlake` 上的未推送提交，使其保持 `origin/autumnlake` 的 `f5ad145`；本地 `moment` 更新到 `origin/moment` `24ffb8b`。`main` 吸收本地 Dock 三模式与红心歌单排序后，以合并提交 `ad196be` 并入对方的沉浸页待播删除键、专辑行横排、浮层次级修正、去除拖拽提示与三份交接记录。`PlaylistView` 冲突保留 `canReorderPlaylist` / `canRemoveFromPlaylist` 拆分并采纳无提示状态位。合并后修复三处细节（`7f86767`）：`TrackList.liftRow` 浮层 `z-index:30 → 20`，避免与底栏同级压住 Dock；`LyricsOverlay` 将拖动 `onPointerDown` 移到行包装层，使克隆按完整行盒量取；`createGhost` 继承源行 `color-scheme`，修正浅色主题下被挂到 `body` 的沉浸页 `light-dark()` 浮层 tint 解析错误。
- **沉浸播放页 Dock 三模式（2026-12-15）**：新增可持久化设置 `immersiveDockMode`（默认 `dynamic`，兼容旧 `settings.json`），贯通 `src/types/music.ts`、`src/store/useUiStore.ts`、`src-tauri/src/storage.rs`、`src/components/SettingsDialog.tsx` 与中英文 i18n；在「界面布局」中提供「文字常显 / 动态收放 / 纯图标」三选一。用户已审阅认可，提交 `b4c5443` 已推送 `origin/autumnlake`。
- **Dock 三态复用既有框架（2026-12-15）**：`LyricsOverlay.tsx` 把模式透传为 `.am-dock-row[data-dock-mode]`；`src/index.css` 基于现有 `.am-dock-btn` / `.am-dock-btn-label` / `.am-dock-cw-slot` 扩展三态，`always-text` 始终展开、`dynamic` 保留悬停/键盘焦点向左展开与右锚点配重、`icon-only` 悬停也不展开；翻译「译」、罗马音「音」、伴奏进度与滑块不属于可展开标签，保持原功能徽标。
- **红心歌单支持拖动排序（2026-12-15，`autumnlake` 分支，已实机验收并推送 `origin/autumnlake`）**：`src/components/views/PlaylistView.tsx` 将原 `canEditPlaylist` 拆分为 `canReorderPlaylist`（允许本人创建的普通歌单 `specialType === 0` 与红心歌单 `specialType === 5`）与 `canRemoveFromPlaylist`（保持仅限 `specialType === 0`，避免右键移除绕过红心取消喜欢链路导致 `likedIds` 不同步）；同步修正乐观更新时的歌单 ID 守卫，复用现有 `TrackList` 指针拖拽与 `api.ncmPlaylistReorderTracks` 提交流程及失败回滚。
- **安全合并本地 `moment`（`714be3e` / `a03c7fc`）至 `main`（2026-12-15，提交 `89ec550`，已推送 `origin/main`）**：先建立只读备份分支 `backup/main-20261215`（`f590bce`）与 `backup/moment-20261215`（`714be3e`），再执行 `git merge --no-ff moment` 合入协作者 `a03c7fc` 全部 UI/DWM/性能模式/动效改动与今日 `main` 的 4 个功能提交（AI 伴奏、歌单删歌、待播列表 4px 即时拖动、i18n、沉浸页 Dock 动画）。逐一解决 11 个冲突文件并复核 10 个自动合并文件；中文文案统一采用 `a03c7fc` 新版定稿（`性能模式`、`降低UI透明度`、`待播列表`、`喜欢`、`艺人：`/`专辑：`、`下一首`、`剩 N 首`）并同步更新 `src/i18n/locales/{zh-CN,en}.ts`（新增 `queue.clearQueue`、`queue.resizeAria`、`queue.resizeTitle`、`menu.playNextShort`），确保 `src/components` 无残留硬编码中文。
- **沉浸页待播补删除键 + 歌单浮层层级真正修好（2026-12-15，未构建）**：① **沉浸页待播删除键**：`LyricsOverlay.renderQueueRow` 原来是「整行就是 `<button>`」，无法再塞一个删除键（按钮不能嵌套）。改为外层 `<div>` 承载 `data-flip-key` / `data-reorder-key` / `data-reordering` / `am-queue-drag-placeholder`（浮层克隆与 FLIP 都按这个盒子量，尺寸与按钮一致），里面并排放「行按钮」（封面 + 歌名/作者 + 正在播放标签）和右侧 `X` 按钮（`data-reorder-ignore`、`removeFromQueue(idx)`、`group-hover/queue` 才显形）；行底色 hover 从 `hover:bg-white/10` 改成 `group-hover/queue:bg-white/10`，否则指针移到 X 上时整行底色会闪掉；正在播放那行被 X 盖住的「正在播放」标签改为 `group-hover/queue:opacity-0`。实测：悬停显形、点 X 后 9 行→8 行、播放曲目不变、无报错。② **层级 bug 的真因**：`App` 根节点带 Tailwind `isolate`（`isolation: isolate`）= 一个堆叠上下文，而歌单浮层挂在 `document.body` 上，是那个上下文的**兄弟**，任何正 `z-index` 都会压过整个 App——上一轮把 80 改成 30 完全无效，抽屉 `z-40`、沉浸页 `z-50` 都被困在里层。现在 `TrackList.liftRow` 改成挂到 `[data-app-workspace]`（`App` 右侧内容区，本轮新增该属性，`z-10` 上下文）下，`closest('[data-app-workspace]') ?? document.body` 兜底，于是浮层和面板回到同一个上下文里，`z-index:30` 才真正生效。实测（同一浮层分别挂 workspace / body 各截一张对比）：挂 workspace 时浮层在抽屉左沿被整齐裁掉，挂 body 时会横穿抽屉盖住里面的行。③ **性能问题本轮只做分析，未改代码**，结论见 `docs`/memory：浏览器里可驱动的路径（25 次切歌、24 次路由往返）DOM 节点/监听器/SVG 滤镜/帧时长全部持平（frame avg 6.06ms 不变），只有「沉浸页反复开关」有约 11 个游离节点 + 约 40KB/次的缓慢滞留；真正的长期卡顿嫌疑集中在 GPU/合成层（玻璃 + backdrop + WebGL 背景）与原生侧，JS 侧不是主因。
- **专辑行横向排版 + 待播浮层统一磨砂 + 歌单浮层层级修正（2026-12-15，未构建）**：① **专辑页行排版**：`TrackList` 的 `variant="album"` 分支（专辑页唯一入口，`hideAlbum` + 48px 高、无封面无专辑列）把歌名/作者从上下两行改为同一行——歌名 `flex-1 truncate` 钉在左边，作者 `max-w-[46%] shrink-0 truncate` 停靠在右侧操作区左沿（即红心左侧），改的是同一处 JSX 的三元类名，`playlist` 变体仍保持「封面 + 歌名/作者两行」不变。② **两处待播拖动浮层统一磨砂**：删掉 `useLongPressReorder` 里的 `variant` 分支（`variantRef` 和 options 的 `variant: "drawer" | "immersive"` 一并删除，`QueueDrawer` / `LyricsOverlay` 两个调用点同步去掉该 prop，`tsc` 的 `noUnusedLocals` 才不会报错），新增模块常量 `GHOST_FROST_TINT = light-dark(rgba(0,0,0,.05), rgba(255,255,255,.1))` 与 `GHOST_FROST_FILTER = blur(18px) saturate(150%)`，抽屉与沉浸页现在**完全同一块浮层**：半透明 tint 打底 + `backdrop-filter` 高斯模糊背景，正在播放那行保留 `--lg-sidebar-active-border` 细边，两侧都不再有 `--bg-window` 不透明底板。③ **修正上一轮的错结论**：此前记的「Chromium 在拖动中的元素上不渲染 `backdrop-filter`」是**测量假阴性**——当时的 headless Chrome 带了 `--disable-gpu`。本轮去掉该参数复测：同一浮层开/关模糊的截图逐像素差异 `mean 17/9/12`、`rms 35/21/23`，无模糊时下面两行文字会叠印成重影、有模糊时糊成一片柔和色块，确认生效。**不要再按旧结论把模糊删掉**。④ **浮层层级**：`TrackList.liftRow` 的浮层 `z-index` 由 `80` 降到 `30`（低于待播抽屉 `z-40`、沉浸页 `z-50`，高于内容区 `z-10` 与其内部 Dock `z-30`）。此前 `z-index:80` 是挂在 `<body>` 下的，和抽屉的 `z-40` 同处根堆叠上下文，拖歌单歌曲时浮层会盖在右侧歌词/待播面板之上。⑤ **验证**（headless Chrome 无 `--disable-gpu` + CDP 真指针；临时把 `DailySongsView` 的 `TrackList` 分别改成 `variant="album"` 和 `reorderable`、`devPreview` 加 `?preview=album` 路由，验完已还原）：专辑行 grid `40px 866px 148px`、歌名贴左、`Luna Park`/`Mira Chen` 右沿对齐停在红心左侧；抽屉开着拖歌单歌曲时浮层 `z=30` 在抽屉左沿被裁掉（不再压住面板）；抽屉内拖动浮层 `backdrop-filter: blur(18px) saturate(1.5)` + `rgba(255,255,255,0.1)`；沉浸页队列浮层同款，松手后浮层清空、无 console 报错。`tsc --noEmit`、`git diff --check` 通过。
- **去掉拖拽提示 + 拖动浮层改用「悬停色」（2026-12-15，未构建）**：① **提示删除**：歌单页右上状态位不再显示「拖动歌曲可调整顺序」（`PlaylistView` 该分支直接 `null`，保存中/移除中/「按歌单顺序排列」保留），沉浸页待播标题右侧删掉「按住拖动排序」`<span>`；三条只服务于该提示的 i18n 键（`playlist.dragToReorder`、`queue.dragHint`、`queue.remainingDragHint`，后者本来已无引用）从 `zh-CN.ts`/`en.ts` 同步删除。② **浮层配色**：两处拖动**不是同一套实现**（歌单是 `TrackList` 的指针手势 + 克隆浮层，待播是 `useLongPressReorder`），但都要「和悬停同色」。歌单（`TrackList.liftRow`，新增 `isCurrent` 入参）：原来写死 `--bg-card`（一块和悬停无关的卡片色），改为 `background-color: var(--bg-window)` + `background-image: linear-gradient(<tint>,<tint>)`，`tint` 就是该行悬停用的 `--bg-hover`，正在播放的那一行用 `--bg-active`（它的悬停本来就不变色，底色就是这个）。待播抽屉（`useLongPressReorder.createGhost`）：`--lg-inset-bg` 是半透明，直接铺在浮层上会让下面几行透出来，所以同样先压 `--bg-window` 再叠 tint；沉浸页：悬停就是「白 10%（当前曲 6%）压在动态背景上」，浮层直接 `rgba(255,255,255,0.1)` / `0.06`，去掉原来的 `rgba(30,30,36,0.97)` 近黑底板和那圈 1px 白边。③ **已证伪**：给浮层（或它在 body 上另开的兄弟层）加 `backdrop-filter` 想顺手糊掉下面几行的文字——**Chromium 不渲染**：同样样式的临时探针静止时能糊，拖动中的浮层（transform 每帧变、will-change、按钮宿主、兄弟层用 left/top 移动，四种都试过）一律无效，只在浮层自己的子内容范围内生效。所以放弃模糊；代价是沉浸页浮层后面那行的白字会隐约透出来（10% 白压不住），要更实只需调 alpha 或再加一层压暗，别再加 `backdrop-filter`。④ **验证**（headless Chrome + CDP 真指针拖拽，临时把 `DailySongsView` 的 `TrackList` 打开 `reorderable`、`devPreview` 默认路由指到 `daily`，验完已还原）：歌单浮层 `rgb(20,20,22)` + `linear-gradient(rgba(250,45,72,0.19))`（拖的是正在播放那行）、抽屉浮层 `rgb(20,20,22)` + 7.5% 白、沉浸页浮层 `rgba(255,255,255,0.1)` 边框 0；松手后浮层与 `am-queue-dragging` 均清空、无 console 报错、沉浸页全文已不含 `Press & drag`。`tsc --noEmit`、`git diff --check` 通过。
- **待播列表拖动触发提速（2026-12-15）**：`useLongPressReorder` 删除鼠标/笔的 320ms 长按等待，改为按下后 `pointermove` 累计移动达到 4px 即激活拖动，并在同一事件内立即定位 ghost、更新换位目标；原先 7px 移动取消逻辑仅保留给触屏，配合 320ms 长按避免抢占列表竖向滚动。小于 4px 的普通点击仍走原 `onClick`，激活拖动后继续抑制误点击。同步将中英文提示改为「按住拖动排序」/「Press & drag to reorder」，并更新 CSS 注释。
- **沉浸播放页 Dock 按钮悬停向左展开交互（2026-12-14）**：在 `src/index.css` 新增 `.am-dock-row` / `.am-dock-btn` / `.am-dock-cw-slot` 样式，采用 `interpolate-size: allow-keywords` + `inline-size: 2rem → max-content`（展开 `--dur-slow` 320ms / `--ease-emphasized`，收回放缓至 460ms / `--ease-fade`）与文字不换行裁切渐显（展开 220ms 延迟 40ms、收回 260ms），并在居中容器右侧放置零高度 `:has()` 镜像配重块（展开/收回曲线与按钮 1:1 同步），使外框同步变宽/收窄的同时保持 Dock 右侧锚点严格不动、按钮以右侧为锚点向左平滑伸展并向右收拢，避免快速划过或相邻切换抖动。同步改造 `LyricsOverlay.tsx`（「歌词」「待播」按钮、伴奏激活无进度时恢复 `w-8` 正圆，以及 `handleImmersivePointerMove` 改为读取 `dockPillRef.getBoundingClientRect()` 覆盖向左伸展后的左侧热区）与 `DynamicBgPopover.tsx`（「动态」按钮），保留原有图标、文案与点击逻辑；`prefers-reduced-motion` 自动沿用全局降级。
- **国际化 i18n 基础架构与英语支持（2026-12-14）**：新增零依赖强类型国际化模块 `src/i18n/{index.ts,locales/zh-CN.ts,locales/en.ts}`（`en` 以 `Record<MessageKey, string>` 静态校验 100% 键对齐，后续扩展其他语言只需新增词典并注册 `SUPPORTED_LOCALES`）。语言偏好同步持久化至 `localStorage`（键 `encore:locale`，首帧无闪烁，首次自动按 `navigator.language` 匹配 `zh-CN` / `en`）并同步 `document.documentElement.lang`；在 `SettingsDialog.tsx`「外观与玻璃质感」顶部新增「界面语言 / Language」切换控件。全量迁移 `App.tsx`、全部 8 个视图、侧栏/标题栏/播放栏/抽屉/沉浸页/右键菜单/全部弹窗、全部 Zustand store 与 `useAudioEngine.ts` 的 UI 文案与 `format.ts` 播放量/时长/音质格式化（保持 UI 零中点 `·` 约束）。Rust 端新增 `set_locale` 命令同步更新 `tray.rs` 托盘菜单与 `taskbar.rs` Windows 任务栏缩略图按钮提示。
- **歌单右键删歌 + 两个待播列表长按拖动换位（2026-12-14，未构建）**：`TrackList` / `TrackContextMenu` / `PlaylistView` 复用现有全局菜单与乐观更新链路，仅对本人创建且 `specialType === 0` 的歌单提供「从歌单中移除」，失败回滚并 Toast；`ncm/mod.rs` 将 add/del/update 共用 EAPI 歌单操作收口到 `manipulate_playlist_tracks`，新增 `playlist_remove_track`、`ncm_playlist_remove_track` 与 `api.ncmPlaylistRemoveTrack`。`QueueDrawer` 与沉浸页 `LyricsOverlay` 共用新增 `useLongPressReorder`（320ms 长按、7px 取消阈值、body 克隆浮层跟手、上下边缘自动滚动、Escape/失焦取消、点击抑制、`prefers-reduced-motion` 降级），并扩展既有 `useFlipReorder` 支持预览顺序、忽略拖动行、当前位移连续插值；`usePlayerStore.reorderQueue` 只移动当前曲之后的待播歌曲、持久化并在随机播放时同步 `orderedQueue`，使手动排序与「下一首播放」标记状态保持一致。新增 `manualNextBlockLength` 按出现次数计算手动队列连续块，修复相邻重复歌曲导致的分隔线/标记错位。
- **伴奏高精度防误杀合成器策略（可选项，2026-12-14）**：针对单模型 `Kim_Vocal_2` 偶发将高频合成器/电音主音误判为人声的问题，新增可持久化设置项 `karaokeQuality: "standard" | "high"`（默认 `"standard"`，贯通 [storage.rs](src-tauri/src/storage.rs)、[types/music.ts](src/types/music.ts)、[useUiStore.ts](src/store/useUiStore.ts)、[SettingsDialog.tsx](src/components/SettingsDialog.tsx)「播放与默认音质 → 伴奏分离策略」、[useAudioEngine.ts](src/hooks/useAudioEngine.ts)、[LyricsOverlay.tsx](src/components/LyricsOverlay.tsx)）。① **标准模式（`standard`）**：单遍 `Kim_Vocal_2.onnx`（63.7 MB + UVR5 完整 DSP + 25% Hann 重叠，3 分半曲目 ~5.5 秒极速分离）。② **高精度模式（`high`）**：[mdx.rs](src-tauri/src/karaoke/mdx.rs) 参数化 `MdxModelSpec` 并新增 4096 点 75% 重叠频域 `fuse_vocals_min_spec`（双通道并行），[runtime.rs](src-tauri/src/karaoke/runtime.rs) 与 [karaoke/mod.rs](src-tauri/src/karaoke/mod.rs) 按需下载官方 `UVR-MDX-NET-Inst_HQ_4.onnx`（56.3 MB，全 22.05 kHz 频宽，`N_FFT=5120`/`DIM_F=2560`/`compensate=1.019`，UVR5 MD5 `0f2a6bc5...`，SHA-256 `3c4b5b9b...`，MUSDB18 伴奏 SDR 15.51 dB 居 MDX-Net 第一），与 `Kim_Vocal_2` 做双模型频域 `Min-Spec` 保守融合（任一模型判为乐器的频点自动保底保留，双方同相认定的人声取相干相位+最小幅值消除），大幅减少误杀合成器与单模型伪影；高精度缓存键带 `_hq` 后缀与标准缓存独立隔离，播放中切换策略无缝对齐当前 Web Audio 播放时刻交接，会话池按需双缓存并在关闭伴奏 60s 后统一释放显存。③ **已实测淘汰的候选**：`audiojs/mel-roformer.fp16.onnx`（442.6 MB）在 DirectML 上因权重 FP16 但算子走 FP32，实测单块 8 秒耗时 6.4s（整曲 >5 分钟）；第三方 `diarizeapp/scnet-xl-vocal-onnx` 实测输出张量幅值畸变（`w_peak=257`、相关性 `0.0008`），均已证伪放弃。
- **人声消除准度与抗失真升级（2026-12-14）**：排查确认旧版模糊失真与人声残留源于五大因素：① `UVR_MDXNET_KARA_2.onnx` 本身 `Inst_SIR` 仅 17.35 dB、`Voc_SDR` 仅 5.43 dB，且主输出伴奏会截断 `>17.64kHz` 高频空气感；② 推理前未按 UVR5 归零低频 `0..3` bin；③ 分块仅 0.4% 线性渐变而非 Hann 重叠相加；④ 未做峰值归一化导致响度大的流行歌在 16-bit WAV 削波；⑤ 未启用反相去噪。本轮 [runtime.rs](src-tauri/src/karaoke/runtime.rs) 升级默认模型至 **`Kim_Vocal_2.onnx`**（63.7 MB，`primary_stem="Vocals"`，`N_FFT=7680`、`DIM_F=3072`、`compensate=1.009`，SHA-256 `ce74ef3b...`，UVR5 MD5 `970b3f94...`，官方 MUSDB18 `Inst_SIR=25.46 dB` 相比 KARA_2 提升 +8.1 dB、`Voc_SDR=10.18 dB` 提升 +4.75 dB，且 `inst = 原曲 - vocal` 完整无损保留 `>17.64kHz` 高频与纯乐器段），下载完成后自动清理旧模型；[mdx.rs](src-tauri/src/karaoke/mdx.rs) 与 [karaoke/mod.rs](src-tauri/src/karaoke/mod.rs) 补齐低频 `0..3` bin 归零、输入峰值归一化 `0.9` + 双轨等比防削波护栏（`<=0.995`）、25% Hann 窗重叠相加（1.48s 平滑过渡）以及 DirectML 端反相去噪 `(model(+x)-model(-x))/2`（CPU 回退保持单遍兼顾耗时）；[cache.rs](src-tauri/src/audio_proxy/cache.rs) 将缓存后缀升至 `_kara3_` 避免命中旧模糊缓存。明确不采用 439–909 MB 的 Mel-Band RoFormer ONNX（显存 >2GB 且 DirectML/CPU 耗时过长）。
- **伴奏加载加速与缓存秒切优化（2026-12-14）**：① [mdx.rs](src-tauri/src/karaoke/mdx.rs) 重采样改为多线程 256 相位×16-tap Blackman-sinc 查找表（96kHz 解码+重采样 `8.6s → 0.52s`，16.5× 提速）；推理改为静态 `[1, 4, 2048, 256]` + 三路 CPU/GPU 并行流水线（GPU 推理同时并行跑下一块 STFT 与上一块 ISTFT，复用零分配 scratch），实测避开了 DirectML 动态 `batch=4` 尾批重编译陷阱并提速 34–40%；双轨 WAV 改为双线程大缓冲直写。② [karaoke/mod.rs](src-tauri/src/karaoke/mod.rs) 伴奏开启期间保持 ONNX 会话常驻（切歌 0ms 复用，关闭伴奏 60s 后自动释放显存/内存）；未缓存的 Hi-Res 歌曲优先拉 44.1kHz `lossless` 避免苦等百兆 FLAC。③ [karaokeEngine.ts](src/lib/karaokeEngine.ts) + [useAudioEngine.ts](src/hooks/useAudioEngine.ts) + [audio_proxy/mod.rs](src-tauri/src/audio_proxy/mod.rs)：本地流缓冲升至 512KB，前端跳过 `decodeAudioData`（避免 Chromium 44.1→48kHz 离线重采样）直接 `Int16Array` 解交织填 `AudioBuffer`；命中磁盘缓存不闪“准备中”直接秒切；伴奏开启期间保留最近 2 首内存 LRU（关闭伴奏即清零释放）。
- **本地 AI 伴奏模式（双轨缓存 + Web Audio 混音，2026-12-14）**：新增 `src-tauri/src/karaoke/{runtime,mdx,mod}.rs` 与 `src/lib/karaokeEngine.ts`。Rust 端采用 `ort =2.0.0-rc.15`（`load-dynamic` + `directml` + `preload-dylibs` + `api-22`），首次开启伴奏按需下载 NuGet `onnxruntime.dll`（1.22.1）、`DirectML.dll`（1.15.4）与 `UVR_MDXNET_KARA_2.onnx`（多源回退 + SHA-256 `bf32e151...` 校验）至 `%APPDATA%\com.encore.app\karaoke-runtime\`，不打进可执行文件；DirectML 初始化失败自动回退 CPU，Session 空闲 60s 自动释放显存/内存。分离管线以 Symphonia 全格式解码 + 48-tap 窗函数 sinc 重采样至 44.1kHz + `rustfft` STFT/ISTFT（经官方 UVR5 `model_data.json` 哈希 `1d64a6d2c30f709b8c9b4ce1366d96ee` 实查确认：`n_fft=5120`、`hop=1024`、`dim_f=2048`、`dim_t=256`、`compensate=1.065`、`primary_stem="Instrumental"`，伴奏为模型主输出、`vocal = 原曲 - inst`）分块推理并支持切歌立即取消，产物 `{stem_key}_kara2_{inst,vocal}.wav` 复用 `audio-cache` LRU 清理（`evict_if_needed_protecting` 双轨联合保护）并通过 `/karaoke/{stem_key}/{stem}` 提供 Range 访问。前端将 `audioTempo.ts` 升级为共享 `AudioContext` + `AnalyserNode` 单例，由 `KaraokeMixerEngine` 在同一时钟同步混音双轨（默认人声 `0.2`，0–1，切歌保持伴奏开启并在后台自动分离下一首）；关闭伴奏 100% 回到原生 `<audio>` 直通并释放 `AudioBuffer` 与空闲上下文。仅在沉浸歌词页底部纯 CSS 控制栏增加麦克风开关、下载/分离进度与无圆点胶囊人声滑块（不触碰 `LiquidGlass`）。
- **协作者 `moment`（`a03c7fc` / `714be3e`）已合入核心改动（2026-12-13~14）**：① **DWM 透明态重建**：新增 `src-tauri/src/window_backdrop.rs` 修复 F11/最大化后圆角变黑直角。② **性能模式真降级**：`activeSvg` 增加 `&& !gaussianGlass`（纯 `backdrop-filter` + 更短 `gaussianFilter`），浅色去白边去 tint，设置改名「性能模式」。③ **侧栏与顶栏**：收起形变重做（`radius=20`、目标树当帧挂载 + 120ms `.am-sidebar-exit` 交叉淡化）、封面氛围同步收起、搜索/收起互换、去侧栏滚动条、顶部胶囊统一 8px 内缩、全局滚动条去轨道线缩 4px thumb、统一 `.am-glass-fade` 进出场。④ **抽屉与歌词**：待播/歌词抽屉去分割线、底部拖拽调高（`DRAWER_MIN_HEIGHT=235`）、收起改收盒子（`glass/shadow/tint` 不再用 `clip-path`）、新增 `src/lib/lyricAutoAlign.ts` 换句自动归位、删掉 `LyricAutoHideScrollbar`、抽屉「译/音」改纯文字浮底、历史播放改纯日志（不 splice 队列）且清空同步清历史、移除沉浸页清空按钮。⑤ **歌单/播放栏/沉浸页/搜索**：歌单拖动从 HTML5 改为指针手势整行跟手 + 180ms 吸附动画；全屏歌单 Hero 改双层嵌套 mask；底栏左右 8px 对齐 + 歌名/作者横向排版 + 跑马灯 2% 相位左渐隐；进度条悬停胶囊微磨砂；沉浸页封面改原生 `.am-squircle`（`cornerRatio=0.10`）+ 唱片模式歌名 ×1.25；搜索回车恒重查（`searchNonce`）+ `nurupo`/`ぬるぽ` 彩蛋 + 去歌手卡统计行；全站中文文案收口与 `.gitignore` 补入 `.WorkBuddy/`。
- **高斯模糊玻璃 + 边缘对比度（2026-12-13，提交 `dc77914` 已推送）**：新增设置项「高斯模糊玻璃」，开启后去掉液态材质（Tier-1 SVG 镜面高光、Tier-2 `.lg-frosted-rim`、`.lg-body-tint` 内缘发丝线），保留透明/折射/模糊；边缘改为双层高对比 inset `box-shadow`（外圈暗线 + 内圈亮线），线宽跟随 `--am-hairline`。全部 `<LiquidGlass>` 调用点均已透传。
- **沉浸页窗口状态修正（`98a76a3`）**：进入沉浸页不再 `setFullscreen(true)` 吞掉任务栏，只记录最大化状态；新增 `windowFullscreen` 同步监听 `isFullscreen` / `onResized`，F11 时根容器 `rounded-none` 并隐藏窗口描边。
- **精选卡片（`a0cee1f`）**：每日推荐/私人 FM 卡片统一底部黑色压暗层 + 白色内描边，去掉红色渐变与 35% 透明度重模糊。
- **液态玻璃/动效/性能三批加固（`8f16c42`，按 `docs/encore finale.md` 全量落地）**：P0 玻璃核心与引擎（删 `.lg-host` 的 `isolation`、首帧兜底、Effect 拆分、`suspendRefraction`、单一 Observer、解码失败剔缓存、SVG 断连自愈、DPR 监听、`glassResync`、`devGlassGuard`）；P1 动效竞态（`motion.ts`、`useAnimatedPresence`、`useDialogTransition`、4 个 `<dialog>` 统一状态机、WAAPI FLIP、`useFlipReorder` 依赖收敛）；P2 布局与合成层（侧栏过渡补 `left/top`、Toast 折叠态居中、`CoverStage` rAF 合批、`lastNavDirection`、清常驻 `will-change`、通用 `prefers-reduced-motion` 降级）。
- **抽屉/右键/滚动条**：`QueueDrawer` 的 Dock 开合统一为右侧滑入滑出（320ms，340ms 后卸载），裁切下沉到四层；右键菜单改 `variant="dock"` + 只缩放入场；全页面统一 `NativeAutoHideScrollbar`。
- **歌单拖动排序**：`TrackList` 拖动把手/插入线，仅本人创建且 `specialType === 0` 的歌单开放；后端 `ncm_playlist_reorder_tracks` 全量提交，失败回滚。（**输入层已于 2026-12-14 从 HTML5 拖拽改为指针手势，见上方 `moment` 合入条目**：HTML5 拖拽在 Windows/WebView2 下不触发。）
- **Dock 歌词按钮改为抽屉**：与待播共用 `QueueDrawer`，重复点击当前视图收起。
- **合并 `origin/moment`（`8034664`）**：逐文件取用而非 `git merge`（对方把玻璃换成纯 CSS、方向相反）；明确不采用其 CSS 玻璃方案、`package-lock.json`、Dock 细横条、删「唱片」按钮等做法。
- **界面布局双模式**：`immersiveMarginMode`（默认 `balanced`）与 `playlistHeroStyle`（默认 `full`）贯通 `types/music.ts` / `useUiStore.ts` / `storage.rs` / `SettingsDialog.tsx`，旧 `settings.json` 自动补默认值。
- **本地音乐库**：`src-tauri/src/local/mod.rs` 递归扫描、Lofty 读标签与封面、同名 lrc 优先；`/local/{track_id}` 与 `/local-cover/{track_id}`；m4a 一律经 Symphonia 转 PCM WAV（WebView2 不支持 ALAC 直解），进 LRU 缓存；加密 MP4 跳过。
- **更名 Encore**：`com.encore.app`，首次启动自动从 `com.musiclite.app` 迁移 cookies / settings / playback / local-library / `local-covers` / `audio-cache`；远端 `https://github.com/pphun811-maker/encore.git`。
- **听歌上报**：切歌/播完/暂停满 60s 时，有效播放 ≥10s 上报；恢复播放新建会话。`MIN_REPORT_SECONDS = 10`、`PAUSE_REPORT_DELAY_MS = 60_000`。
- **动态背景 + BPM**：5 套样式（含 2 套自定义 WebGL1 着色器）、速度 1–3、BPM 律动；`audioTempo.ts` 实时识别 + `bpm.rs` 离线权威 BPM + `bpm-cache.json`，未检出前强制速度 1 平滑流动。
- **玻璃修复**：`.lg-body-glass` 塌缩为 0×0 的根因修复（改由 CSS 统一 `inset: 0`）、圆角抗锯齿与同心圆角统一、`--am-hairline` DPI 自适应、Tier-1 `mapScale = 0` + 2× 超采样。
- **歌词**：罗马音 `romalrc` 接入（不用 `yromalrc`）、`showLyricRomaji` 独立开关、翻译/罗马音固定透明度 **0.35**（当前代码值；`HANDOFF-2` 后期记录的 0.24 已过时）、句间距 `0.56em`、关闭用 `display: none`。
- **歌单 Hero 最终态**：全幅封面 + 底部/左缘 smoothstep 蒙版渐隐（70% 起、11 段采样）、信息块左下角；`classic` 模式保留 228px 方形封面。
- **大歌单与搜索**：`song_details_batch` 3 路并发、去掉 1000 首截断、`TrackList` `memo` + `content-visibility`、搜索结果 `insert-next` 插播、歌单内搜索框。
- **红心 `-460` 风控**：`like_song` 改为 EAPI `/api/radio/like`，`-460` / `524` 时兜底 `/api/song/like`。
- **待机归零**：`useWindowActivity` + Tauri `window:visibility` 事件驱动「护栏 8」的机制，实测 WebView2 GPU/Renderer 空闲降到 0.00%。
- **便携包（一次性）**：`src-tauri/target/portable/Encore-0.1.0-win64-portable.zip`；未改构建脚本，日常仍只跑 `--no-bundle`。

## 已验证
- **原生音频引擎 Phase E 实机全量验收通过（2026-12-15，Release `encore.exe` 9,012,736 字节，SHA256 `24C3D2F302087C63A9CBB7BC7050346B959F47FAC9358FF4F93EE2567211402B`）**：用户实机完整验收 P0–P2 全部 12 项均通过：① 在线未缓存/缓存流（《月之暗面》*Brain Damage → Eclipse* 等）与本地 ALAC `.m4a`（*Formentera Lady → Sailor's Tale*）首次自然切歌均 0ms 真无缝；② 本地 `.m4a` 秒开零转码；③ 曲尾 5s 插播/拖动/删歌/单曲循环/随机切换均正常；④ 启停/Seek/点击歌词/音量/音质切换/暂停 >5s 释放续播均通过；⑤ Windows 11 SMTC 卡片正常显示 `Encore` 名称与图标、单卡片播控与封面同步正常；⑥ 默认音频输出设备（外置音响 ↔ 系统扬声器）热切丝滑；⑦ 原生 AI 伴奏混音零跳拍且 WebView2 内存不飙升；⑧ 动态背景 BPM/律动、60fps 逐字歌词、网易云听歌上报、待机 CPU/GPU 归零与液态玻璃护栏全部通过。
- **原生音频引擎 Phase D 全量门禁与 Release 构建（2026-12-15）**：`pnpm exec tsc --noEmit`、`pnpm build`、`cargo test --lib`（39 passed / 0 failed / 6 ignored）、`git diff --check` 与 `pnpm tauri build --no-bundle` 全部通过；独立产物 `src-tauri/target/release/encore.exe` 体积 **8,873,472 字节**（较切换前 8,687,104 字节仅增 +186 KB / +2.1%），SHA256 `0C428D133C7AC4F66CCB6D4917DE59FB7A12606663DC7C46EF24871AB28FCA86`；未生成 NSIS/MSI，未建 GitHub Release。
- **原生音频前端桥接与频谱消费验收（2026-12-15）**：根代理独立复核三个 TS/TSX 改动，`pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check` 均通过（构建仅有既有 chunk 体积提示）；Node 直接驱动 `LiveAudioTempoMonitor.pushNativeSpectrum` 的 120 BPM 脉冲序列识别为 120、置信度 0.915，`idle` 能量正常衰减、切歌后状态重置且不串曲缓存。
- **原生音频引擎 Phase C 全量验收（2026-12-15）**：`cargo check --all-targets` 零告警；`cargo test --lib` 39 passed / 0 failed / 6 ignored（新增 `phase_c_tests::test_decoder_state_karaoke_crossfade_and_dsp_meter_gate` 验证 44.1kHz 同率与 48kHz 跨率伴奏淡入淡出及 DSP 开关门控）；`git diff --check` 通过。
- **原生音频引擎 Phase C1–C3 单测与编译门禁（2026-12-15）**：`dsp_meter` 3 passed、`karaoke_mixer` 3 passed、`karaoke::mdx` 5 passed；将 WinGet 内置 FFmpeg 9.0.2 加入 PATH 后，C3 的 WAV、LAME MP3、AAC `.m4a` 零帧偏移与取消分支均实际执行通过；`cargo test --lib` 38 passed / 6 ignored，`cargo check --all-targets` 零告警，`git diff --check` 通过。
- **原生音频引擎 Phase C（WinRT SMTC 部分，2026-12-15）**：`cargo check --all-targets` 零告警通过；`cargo test --lib` 31 passed / 0 failed / 6 ignored（新增 3 项 `smtc::tests` 全绿：100ns tick 换算、封面域名白名单与 `?param=300y300` 规范化、`SmtcMetadata`/`SmtcControlEvent` camelCase 序列化）。
- **原生音频引擎 Phase A & B 自动化与实机硬件验收（2026-12-15）**：`cargo test --lib` 28 passed / 0 failed / 6 ignored（新增 11 项测试全绿，含 SPSC 回绕、32-tap sinc 跨曲误差 `<1e-6` 与 44.1→96kHz 切换、WAV/真实 `ffmpeg` FLAC 0 样本无损拼接、真实 MP3/OGG 原生 gapless 裁剪、MP4 `iTunSMPB`/`elst`/`media_time=-1` 及真实 `ffmpeg` AAC `.m4a` 延迟校准、模拟 CDN 403 自动刷新+Range+原子落盘缓存、取消毫秒级断流清 `.tmp_`、WASAPI 多格式/5.1 声道映射）；`cargo check --all-targets` 零告警；`git diff --check` 通过。实跑 `cargo run --example gapless_smoke -- --self-test --muted`（本机默认 192 kHz / 2ch / 32-bit F32 WASAPI 设备）：33ms 开播、暂停 >5.6s 实证 `is_device_open() == false`、恢复精确续播并完成两段 `Gapless` + `Ended`、`underrun_count = 0`、`boundary_gap_samples = 0`、`audio-cache` 0 新增；实跑本机真实 24-bit/96kHz ALAC `.m4a`（`1-01 Intro.m4a` → `1-02 Chaos Space Marine.m4a`，`--seek-tail 3 --muted`）：48ms 秒开零转码零缓存、精确触发 `Gapless` 过渡、`underrun_count = 0`、`boundary_gap_samples = 0`。
- **最新 `moment` 合并、修正与打包（2026-12-15）**：`pnpm exec tsc --noEmit`、`pnpm build`、`cargo test --lib`（17 passed / 6 ignored）、`git diff --check` 与 `pnpm tauri build --no-bundle` 通过；合并提交 `ad196be`、修正提交 `7f86767` 均落在 `main` 并推送 `origin/main`，独立产物 `src-tauri/target/release/encore.exe` 8,687,104 字节，SHA256 `568120B8B5B5764D356BD53B43DA9106CA86C98F7F7EFDDB3389F388F3729EBD`；未生成 NSIS/MSI，未建 GitHub Release。
- **沉浸 Dock 三模式（2026-12-15，Debug WebView2 实机 + Release 构建）**：`pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check`、`cargo test --lib`（17 passed / 6 ignored）与 `pnpm tauri build --no-bundle` 通过；Debug 实测三模式宽度/透明度/悬停行为与 `dynamic` 右边缘严格锚定（`707.2px → 707.2px`），设置写入 `settings.json` 并跨页面 reload 保持，中英文选项无溢出，`[LiquidGlass Guard]` 0 告警；用户已审阅认可。Release 独立产物 `src-tauri/target/release/encore.exe` 8,687,104 字节，SHA256 `A45C50B760FA75FE397F3878D7B9597CA023197BBF734609515FA3A8850C5D02`，未生成安装包、未建 GitHub Release。
- **红心歌单拖动排序构建与实机验收（2026-12-15，`autumnlake`）**：`pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check` 与 `pnpm tauri build --no-bundle` 全部通过（独立产物 `src-tauri/target/release/encore.exe` 8,685,568 字节，SHA256 `4BBC2BBCA1FC6F6B39D3FDC0832FCA133540901BBED08208F89E4EBBDA3C56F2`，未生成安装包、未建 GitHub Release）；用户已在 Release 实机验证红心歌单（`specialType === 5`）拖动排序与保存正常。
- **合并 `moment` 后验证、推送与打包（2026-12-15）**：`pnpm exec tsc --noEmit`、`pnpm build`、`cargo check`、`cargo test --lib`（17 passed / 6 ignored）与 `git diff --check` 全部通过；合并提交 `89ec550` 已推送至 `origin/main`，并完成 `pnpm tauri build --no-bundle`，独立产物 `src-tauri/target/release/encore.exe` 为 8,685,568 字节，SHA256 `05780CAC736355252BF0ED115C6BE28EB007C68CA468246E6A4CE2C2573CEEAB`；未生成安装包、未建 GitHub Release。
- **待播拖动提速构建（2026-12-15）**：`pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check`、`pnpm tauri build --no-bundle` 通过；产物 `src-tauri/target/release/encore.exe` 8,679,424 字节，SHA256 `4963BD175389E0F400EE25ABEA6C1950DA37FDDF72BE8334EFF7E2D0C607AD44`；未生成安装包、未建 GitHub Release。
- **最新构建与实机审阅（2026-12-14）**：Debug 版实机审阅沉浸页 Dock 悬停展开与收回节奏通过；`pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check`、`pnpm tauri build --no-bundle` 通过，产物 `src-tauri/target/release/encore.exe` 8,679,424 字节，SHA256 `8B868F6F4AB59D15F06C69F23E7546E516675C089D9E31166471E936695F709E`；未生成安装包、未建 GitHub Release。
- **伴奏双策略 Release 实测基准（RTX 4070 DirectML，`bench_real_karaoke_pipeline`）**：会话加载 `Kim_Vocal_2` 466ms / `Inst_HQ_4` 144ms；`1394402692_hires.flac`（3分29秒 96kHz）标准单遍 5.50s / 高精度双模型 `Min-Spec` 融合 9.86s（`kim 4.76s + hq4 4.09s + fuse 0.50s`，伴奏 RMS 由 `-12.16 dB` 提升至 `-11.63 dB` 保住 `+0.53 dB` 乐器/合成器能量，峰值 `0.9950` 零削波）；`22050541_hires.flac`（5分08秒 44.1kHz）标准单遍 7.97s / 高精度双模型融合 14.14s（误吸进人声轨的乐器能量再降 `-0.40 dB`）；二次播放命中磁盘缓存均约 50ms 秒切。
- **静态门禁与单测**：`pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check` 通过；`cargo test --lib` 17 passed / 6 ignored（含 `N_FFT=7680` & `5120` STFT/ISTFT 往返 `<1e-5`、25% Hann 重叠相加单位增益 `<1e-5`、`test_min_spec_fusion_rescues_false_positive_synth` 合成器误杀挽救 `<2e-3` 与 48kHz→44.1kHz sinc 重采样单测）。
- **伴奏端到端冒烟测试**：实跑 `live_download_and_directml_smoke` 通过——从 NuGet 下载并解压 `onnxruntime.dll`（16.5 MB）与 `DirectML.dll`（18.5 MB），下载并校验 `UVR_MDXNET_KARA_2.onnx`（52,786,726 字节），确认 `provider=DirectML` 显卡会话加载成功并完成真实 ONNX 分离（双轨采样对齐误差 `<1e-5`）。
- **高斯模式（浏览器预览）**：开关往返 5 次滤镜恒为 6 步、`k2` 正确翻转；像素 A/B 显示差异全部落在底栏边缘 0–6px，内部折射/模糊逐像素一致；与「降低透明度」互不污染；护栏 0 告警、控制台 0 报错。
- **边缘加强量化**：无边缘时边界亮度差 2.4，加强后外圈 16.0、内圈 46.0；差异像素全部在 0–2px 内。
- **滚动性能（真实 WebView2 / 150% / 165Hz / 1237 行）**：播放栏绘制 451ms → 210ms（-53%），合成器忙碌 36% → 21%，滚轮输入到上屏 P95 33ms → 18ms，掉帧 5% → 0%；加固后复测 P95 6.2ms、165Hz 满帧。
- **加固批次实机验收**：4 个宿主 Backdrop Root 违规 0；抽屉展开与 60px 收起全程 `blur(28px) saturate(1.9)`；侧栏连按 `Ctrl+B` 10 次稳定；随机播放连点 5 次、每行最多 1 个动画；最小化/托盘唤起后玻璃贴合正常、待机 GPU 回落 0%。
- **本地音乐**：真实样本 35 首（19 ALAC / 14 FLAC / 2 MP3）扫描与标签正常；首次 ALAC 转码 3.6–25s，二次命中约 171ms；`/local/{id}` 返回 `206` + `audio/wav`。
- **BPM**：`bpm.rs` 真实样本 8/8 检出（167 / 130 / 95 / 71 BPM 等），Debug 单曲约 1.0–1.1s，缓存命中 0ms。
- **听歌上报**：真实账号今日时长增长、最近播放新增两条 `osx` 记录，确认 weblog 被网易云接受。

## 未验证 / 待确认
- **D2 原生频谱实机端到端未验证**：当前原生音频引擎尚未切入前端主播放链路，真实 Tauri 窗口中 `audio:spectrum` 30Hz 事件、DSP 启停归零与动态背景响应的整链路仍需在 Phase D 联调后验收；本轮仅覆盖编译、构建与纯监视器逻辑。
- **Phase C1–C3 尚未接入主引擎播放链路**：当前只完成独立模块与单测；DSP 事件消费、伴奏双轨实时混切及真实 MP3/AAC 分离双轨的端到端听感仍待后续接入与 Phase E 实机验证。
- **本次合并后实机验收**：`main` 已合并 `origin/moment` 并打包，但尚未在真实 WebView2 / Release exe 中联调验收（重点确认：性能模式浅/深色、侧栏形变、抽屉调高 + 待播列表 4px 拖动 + 纯日志历史、沉浸页 Dock 悬停展开 + 伴奏控制 + 歌词自动归位 + X 删待播、专辑行横排、歌单浮层位于 Dock 下方、浅色主题下沉浸页拖动浮层配色、歌单指针拖拽 + 右键删歌、中英文切换后全部文案）。
- **本轮新功能未实机验收**：两个待播列表的拖动排序（鼠标/笔 4px 即时激活、触屏 320ms 长按、长列表动画、自动滚动、Escape/失焦、减弱动态效果）与歌单右键删歌的真实网易云账号回包和失败回滚均未在 Release/WebView2 实跑；`op=del` 服务端响应待确认。
- **伴奏模式实机听感与交互验收**：尚未在真实 Release 窗口中实测真实流行歌曲的分离听感（含 MP3/AAC 编码头延迟与歌词逐字对齐）、拖动进度/点击歌词/单曲循环/切歌衔接、以及无 DX12 显卡环境下的 CPU 回退耗时。
- **高斯模式（含边缘加强）未在真实 WebView2 / Release exe 验收**：滚动性能未做 `Tracing.start` + 真实 `mouseWheel` A/B；右键菜单 / Toast / ConfirmPrompt / 登录与收藏弹窗未逐个打开；沉浸页未实机确认。
- **加固批次还缺三项**：跨屏 DPI 切换、系统「减弱动态效果」实跑、滚动性能加固前后 A/B（只测了当前绝对值，不能断言无回归）。
- `devGlassGuard` 只在「首页 + 708 行歌单 + 抽屉/菜单/Toast/降低透明度」路径验证过；沉浸页 / 登录弹窗 / 收藏弹窗 / 本地音乐页是否会误报未走查。
- `useFlipReorder` 的 `signature`（`queue.length`）分支只验证了随机播放，队列增删未单独构造用例。
- 新分层裁切未做逐帧性能量化；歌单拖动排序只实测过 2 首的歌单。
- Release 抽屉透明修复、moment 新增交互（随机重排/FLIP、右键按住拖动、待播历史、简介「全部」弹窗）未逐项验收。
- 首次 ALAC 转码等待、多声道 m4a、复杂加密 MP4、网络盘断连后重扫、`beforeunload` 异步上报是否来得及，均未验证。
- 「10 秒切歌 / 暂停 60 秒」上报时机未在真实 UI 验证；便携包未在另一台 Windows 上实测。
- 滚动性能只在 150% 缩放 / 165Hz / RTX 4070 / 开发版窗口上测过；125%、200%、60Hz、集显未验证；2408 首超大歌单未在实机重测。
- `MAP_AREA_BUDGET = 74_000` 是 150% 缩放下的下限，200% 缩放下是否仍不可见未验证。

## 已知问题与坑
- **`AudioLevel` 文档与代码有一处历史差异**：`docs/gapless_native_audio_guide_finale.md` 注释列出 `"higher"`，当前 `src/types/music.ts` 实际只有 `"standard" | "exhigh" | "lossless" | "hires"`；D1 按任务要求复用现有类型，Phase D 若需 `"higher"` 必须先统一类型、存储与后端契约。
- **`HANDOFF-2` 已归档**：2026-12-13 按用户要求改名为 `HANDOFF-2-archived.md`（内容未改），它是 Phase 2 的完整历史。本文件只保留当前有效结论；查历史细节再去读它，**不要把其中的旧数值当现状**（例：翻译/罗马音透明度现为 0.35、展开态侧栏现为 256px）。
- **代码与交接冲突时一律以当前代码为准**（`docs/encore finale.md` 第五条纪律）。
- **ALAC 转码缓存很大**：19 个样本全转 24-bit WAV 约 2.87GB，沿用 `audio-cache` 的 LRU 上限（用户当前设 5GB），清空后需重转。
- **Symphonia 不提供 ALAC 位深**：`bits_per_sample` 对 ALAC 常为 `None`，必须用 Lofty 索引的 `bitDepth` 决定 16/24-bit；不要把 MP4 `stsd` 的 `sample_size` 当有效位深。
- **内嵌 `©lyr` 无时间轴**：不能当同步歌词，必须优先 sidecar lrc。
- **当前所有 m4a 都转码**（为稳妥支持 ALAC）；若确认 AAC 可直解，只对 ALAC 转码以降低等待。
- **旧结论已过时**：网易云「完全不上报」不成立，当前 `ncm_report_play` → `/api/feedback/weblog` 正常工作，本地歌曲跳过上报。
- **`resolvePlaySource` 只区分私人 FM 与歌单**：专辑/艺人/每日推荐统一上报 `source="list"`，可能影响网易云来源归类。
- **滚动成本结论**：贵的是播放栏 SVG 滤镜的逐块像素合成与镜面高光（约占剩余绘制耗时一半），不是列表；`feDisplacementMap` 的 Skia 实现机制尚未确认，目前只有「成本与贴图像素数成正比」这一条可靠。
- **行内封面合成层**：`.am-track-row .am-cover-hairline { transform: none }` 已取消逐行合成层，其它位置保留。
- **AMLL 内部字段依赖**：`useLyricAutoAlign` 读取 `@applemusic-like-lyrics/core 0.7.2` 内部状态，升级 AMLL 后必须复验歌词自动归位。
- **测量方法坑**：同配置不同时间结果会漂移，必须把对照版本在同一页面交替测量；165Hz 下每帧预算约 6.06ms（不是 16.67ms）；按 trace 的 `thread_name` 识别 `CrRendererMain` / `Compositor` / `CrGpuMain`，不要按任务数量猜；热更新会换 filter id，脚本要从当前 `backdrop-filter` 里读；实验脚本收尾必须把原始 `backdrop-filter` 写回，否则玻璃静默失效、看起来像「变流畅了」。

## 下一步
1. **原生 Rust 采样级真无缝音频引擎（Phase A–E）已完成并实机验收通过**，已合并提交推送至 `origin/main`（后续若遇无版权灰歌/本地 `.opus` 边界可按需补测）。
2. **合并后实机联调**：对已打包并推送的 `main` 合并版本实机验收合并后的全部交互（性能模式、侧栏/抽屉、待播拖动、伴奏模式、歌单指针拖拽与删歌、中英文切换）。
2. **高斯模式实机收尾**：用 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` 起 Release，在千首歌单上对开/关交替做 `Tracing.start` + 真实 `mouseWheel`，确认无回归；逐个打开右键菜单 / Toast / ConfirmPrompt / 登录 / 收藏弹窗。
3. **补齐加固三项验证**：滚动性能与加固前（`0cc854a`）同页交替 A/B、跨屏 DPI、系统「减弱动态效果」。
4. **滚动性能剩余空间**：镜面高光是最贵一步（单独去掉可省约 122ms，但外观必须保留）；折射强度本身无优化空间；2408 首超大歌单需实机重测列表残留成本。
5. **实测上报时机**（切歌 / 暂停 60s），对照网易云最近播放与今日时长。
6. **ALAC 首播等待**：若仍嫌长，评估只对 ALAC 转码或 16-bit 省空间模式。
7. 常规收尾：正常推送代码，不生成安装包、不建 GitHub Release。

## 历史阶段摘要
- **Phase 1**（`HANDOFF-1.md`，未修改）：网易云登录/歌单/日推/FM/搜索、歌词、音频 Range 代理与 LRU 缓存、Apple Music 液态玻璃界面、托盘与任务栏播控。
- **Phase 2**（`HANDOFF-2-archived.md`，125KB 全文）：本地音乐库与 ALAC 播放、更名 Encore、动态背景与 BPM、玻璃修复与三批加固、moment 合并、界面布局双模式、歌单/歌词/沉浸页多轮打磨。本文件为它的压缩版，护栏与有效结论已全部继承。
