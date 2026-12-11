# HANDOFF-2
Phase: 2
Status: done
Updated: 2026-12-12 07:28 +11:00
Updated-by: Codex (GPT-6 Luna)

## 项目一句话
面向 Windows 个人日常使用的轻量桌面音乐播放器 **Encore**（原 Music Lite），支持本地无损音乐库与网易云在线播放，保持 Apple Music 液态玻璃风格与低资源占用。

## 当前阶段目标
完成本地音乐播放能力：递归扫描本地目录、读取标签与封面、关联同名 lrc、支持 m4a（含 Apple Music 下载的 ALAC）播放与进度拖动，并让本地歌曲复用现有队列、歌词页和播放器交互。

## 本轮完成
- **本地音乐库后端**：新增 `src-tauri/src/local/mod.rs`，递归扫描 `m4a/mp4/mp3/flac/wav/aac/ogg/opus`；使用 Lofty 读取标题、艺人、专辑、时长、采样率、位深和内嵌封面；同名 `.lrc` 优先作为同步歌词；内嵌 `©lyr` 无时间轴文本不作为歌词。封面写入应用数据的 `local-covers/`，库索引写入 `local-library.json`。本地 ID 使用规范化路径的稳定 FNV 哈希并保持在 JS 安全整数范围内。
- **m4a / ALAC 播放**：WebView2 实测不支持直接播放 ALAC，新增按需 Symphonia 解码为 PCM WAV，再复用现有 HTTP Range 文件服务。优先保留 Lofty 报告的 24-bit 位深，96 kHz 样本保持原采样率；转码输出进入现有 LRU 音频缓存，首次播放等待、第二次立即命中。加密 MP4（`drms`/`enca`/`sinf+schm` 等）在扫描时跳过。
- **本地流接口**：`audio_proxy/mod.rs` 新增：
  - `/local/{track_id}`：原始格式 Range 直出，m4a 自动转 WAV 后 Range 输出；
  - `/local-cover/{track_id}`：内嵌或随目录封面，缺失时返回动态 SVG 占位封面；
  - 两条路由均带 CORS 头，供 WebView2、色板提取和 WebGL 背景直接读取。
- **Tauri 命令与状态**：`lib.rs`/`state.rs` 接入 `get_local_library`、`pick_local_music_folder`（rfd 原生文件夹选择器）、`scan_local_music`、`local_lyric`；`AppState` 持有共享 `LocalLibrary`，启动时从磁盘恢复索引。
- **前端本地音乐页**：新增 `LocalMusicView.tsx`、`useLocalStore.ts` 与侧栏“本地音乐”入口。支持选择/刷新目录、歌曲数量/总时长/总大小、筛选、播放全部、随机播放、四宫格封面 Hero；空库和扫描中均有独立状态。
- **播放器接入**：`Track` 新增 `source/localPath/fileFormat/bitDepth/sampleRate/sizeBytes`；本地歌曲复用现有队列、待播清单、沉浸歌词页、封面取色与动态背景。新增本地格式徽标（ALAC/FLAC/MP3 等），隐藏网易云“喜欢/收藏到歌单/艺人/专辑跳转”等不适用操作，并跳过网易云听歌上报。
- **歌词与持久化**：`loadLyricsForTrack` 改为按歌曲来源分流；本地歌曲读取同名 lrc，缺失时正常显示“暂无同步歌词”；播放队列、进度和音量继续写入 `playback.json`，重启后可恢复本地队列。
- **开发预览**：`devPreview.ts` 增加 `?preview=local` 本地音乐视觉夹具，仅开发环境生效。
- **打包与推送范围**：按用户要求只构建本地独立 exe，不生成 NSIS/MSI；旧 `bundle/msi`、`bundle/nsis` 目录仍是历史产物，未重新生成。
- **一次性分发便携包**：应本次请求，将当前 Release 产物、中文使用说明与 SHA256 校验文件打包为 `src-tauri/target/portable/Encore-0.1.0-win64-portable.zip`；未改构建脚本、Tauri bundle 配置或日常产物约定，后续仍只运行 `pnpm tauri build --no-bundle`。包内 exe 与 2026-12-11 07:47 已实机验收的同源 Release 完全一致（SHA256 `658F1E59EC75847D6D0112669935C23FB0033F5DA6A2C887A996D0A2D3265EE0`）。
- **项目正式更名为 Encore**：统一替换包名、产品名、窗口/HTML 标题、托盘菜单与提示、本地占位封面水印、欢迎页文案、开发预览、能力描述、临时文件名、烟测环境变量与参考文档中的 `Music Lite` / `music-lite`（`package.json`、`index.html`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`/`Cargo.lock`、`encore_lib`、`src-tauri/capabilities/default.json`、`src-tauri/src/{main,lib,tray,taskbar,audio_proxy/mod,local/mod}.rs`、`src/components/views/DiscoverView.tsx`、`src/lib/devPreview.ts`、`src/store/useUiStore.ts`、`docs/apple-music-reference-guide.md`）。应用标识改为 `com.encore.app`，`storage.rs` 新增首次启动自动迁移逻辑（当 `com.encore.app` 尚无状态时，从同级 `com.musiclite.app` 复制 `cookies/settings/playback/local-library.json` 与 `local-covers/`，并原地重命名迁移 `audio-cache/`），`useUiStore.ts` 同步兼容读取旧 `music-lite:reduced-transparency` 键。历史交接 `HANDOFF-1.md` 按规则未修改。
- **工作区目录与远程仓库迁名收尾**：本地目录已重命名为 `E:\encore`，GitHub 远端 `origin` 已更新为 `https://github.com/pphun811-maker/encore.git`，更名提交 `38e87f6` 已推送至 `origin/main`；用户实测新版正常后，已清理遗留的 `src-tauri/target/release/music-lite.exe`、`%APPDATA%\com.musiclite.app` 与 `%LOCALAPPDATA%\com.musiclite.app`（约 227 MiB 旧 WebView2 缓存）。
- **听歌上报时机调整**：`useAudioEngine.ts` 改为切歌、播完或暂停满 60 秒时，实际有效播放 ≥10 秒即上报；长暂停上报后若恢复播放，会新建会话重新计时，避免重复上报。
- **沉浸播放页重新排版**：删除左上角专辑名；取消 1220px 内容宽度限制，左侧留白改为随窗口高度缩放（`8.5vh`，48–76px）；封面与播放控件按窗口高度放大，歌词区固定最宽 660px 并水平居中于播放器右侧剩余空白。
- **修复歌词翻译切换跳动**：不再因翻译开关重建 AMLL `lyricLines` 数组，改为保持数组引用稳定、仅用 CSS 淡入/淡出翻译行；切换时歌词行位置和高度保持不变。
- **二轮沉浸播放微调**：左侧留白增至随窗口高度缩放的 `10.5vh`（64–92px），播放器整体右移；歌词区从 660px 收窄至 600px；主歌词与翻译行之间增加 `0.45em` 间距。
- **待机与后台 GPU/CPU 满载排查与优化**：
  - 窗口活跃度追踪：新增 `src/hooks/useWindowActivity.ts`（统一订阅 `visibilitychange`、窗口焦点与 Tauri 事件），并在 `src-tauri/src/lib.rs` / `tray.rs` 补充 `window:visibility` 事件（覆盖关闭到托盘、最小化与恢复）。
  - WebGL 动态背景降载（`src/components/FluidMeshBackdrop.tsx`）：暂停播放、窗口失焦或启用 `prefers-reduced-motion` 时切入 `staticMode`（封面对切完成后 1.4s 强制 `pause()` 兜底，规避 AMLL 无封面时 `canBeStatic=false` 死循环）；最小化/托盘隐藏时立即 `pause()`；前台播放时的帧率上限由 75 FPS 降至 31 FPS、`RENDER_SCALE` 由 0.45 降至 0.28（视觉平滑度不变，显著降低 ANGLE/iGPU 压力）。
  - 歌词渲染循环按需启停（`src/components/LyricsOverlay.tsx`）：窗口隐藏或暂停静止 1.8s 后向 AMLL `LyricPlayer` 传入 `disabled=true` 停止空转 `requestAnimationFrame`（滚轮/点击/切歌/拖动进度/缩放窗口时自动唤醒 1.5–2.5s 保证弹簧动画顺滑）。
  - 静止态动画与遮挡层暂停（`src/components/AmMarquee.tsx`、`PlayerBar.tsx`、`TitleBar.tsx`、`App.tsx`、`src/index.css`）：跑马灯仅在播放且窗口前台可见时运行；窗口失焦/隐藏时通过 `data-animations-paused` 暂停所有无限装饰动画（`am-eq-bar`、`am-marquee-run` 等）；沉浸页完全展开后隐藏底层主工作区（跳过底层 `LiquidGlass` SVG 滤镜与模糊合成）；顶部滚动胶囊仅在显现时挂载，并移除 `.lg-body-glass` 的 `will-change: backdrop-filter`。
- **修复网易云点红心 `-460` 风控报错（`src-tauri/src/ncm/mod.rs`）**：`like_song` 原调用不带 PC 客户端 Cookie 的 `/weapi/radio/like` 被网易云返回 `-460`（网络环境存在风险），已改为 EAPI `post_eapi("/api/radio/like", ...)` 并在遇到 `-460`/`524` 时自动兜底 `/api/song/like`；同步将 `playlist_add_track` 切至 `post_eapi("/api/playlist/manipulate/tracks", ...)`，为 `fm_trash` 补齐登录态检查并携带 PC 客户端 Cookie（`post_weapi_at(..., true)`）。
- **歌单内搜索（`src/components/views/PlaylistView.tsx`）**：在歌单曲目列表上方新增常驻搜索框，按歌曲名、艺人、专辑实时过滤；右侧显示结果数，输入内容后出现清空按钮，Esc 也可清空，无匹配时显示独立空状态。搜索期间播放、下一首播放和右键菜单都基于过滤后的结果集；未搜索时右侧标注“按歌单顺序排列”，避免与超大歌单的 hero 总数口径冲突。
- **动态歌词尾词高亮超时**：`src/lib/lyrics.ts` 在 YRC 归一化时把行尾标点的高亮限制为 250ms，并给尾部实际单词增加 3s 上限，避免器乐间奏期间最后一个词持续高亮十几秒。
- **搜索结果单曲插播**：`TrackList` 增加 `playbackMode="insert-next"`，搜索页点击或右键“立即播放”时由 `playTrackAfterCurrent` 把歌曲插到当前歌曲之后并立即播放，不再用全部搜索结果替换原队列；其他歌单/专辑页面仍保持整列播放语义。
- **大歌单加载优化**：`song_details_batch` 的 400 首分块由严格串行改为最多 3 路有限并发、按原顺序合并，失败分块自动串行重试；`TrackList` 增加 `memo` 与 `content-visibility`，并移除 `ArtistLinks` 每行一份的 Zustand 订阅，降低千行列表挂载和调色盘更新后的重复渲染。
- **移除歌单 1000 首截断**：`song_details_batch` 不再使用 `ids[..1000]`，会按全部 `trackIds` 分块取详情并保持原顺序；超过 1000 首的歌单现在能完整载入、播放和参与歌单内搜索。
- **动态背景多样式、速度档位与实时 BPM 律动**：
  - 扩展设置持久化（`src-tauri/src/storage.rs`、`src/types/music.ts`、`src/store/useUiStore.ts`）：新增 `dynamicBgStyle`（`1–5`，默认 `1`）、`dynamicBgSpeed`（`1–3`，默认 `2`）、`dynamicBgBpmSync`（默认 `true`），向后兼容旧 `settings.json`。
  - 新增 2 套自定义低功耗 WebGL1 着色器渲染器（`src/lib/customBgRenderers.ts`）：`AuroraCurtainRenderer`（样式 4，多层丝绸极光光幕）与 `LiquidOrbsRenderer`（样式 5，液态浮光球与焦散光晕），继承 AMLL `BaseRenderer`、复用 `createPaletteFromImage` + OkLab 平滑过渡、IGN 抖动与歌词压暗。
  - 重构 `src/components/FluidMeshBackdrop.tsx` 支持 5 套样式热切换（样式 1 `MeshGradientRenderer`、样式 2 `IsolationRenderer` + 护眼暗角、样式 3 `TitaniumRenderer`、样式 4/5 自定义着色器），按样式标定基础流速与 `RENDER_SCALE`，保留 31 FPS 上限及失焦/暂停/后台零占用停帧机制。
  - 新增实时音频 BPM 与节拍能量追踪器（`src/lib/audioTempo.ts`，复用 `useAudioEngine.ts` 的 `crossOrigin="anonymous"` `<audio>`）：延迟挂载单份 `AnalyserNode`，通过 50 Hz 频谱通量 + 谐波增强/次谐波抑制自相关与感知先验实时识别 64–178 BPM，平滑调制背景 `flowSpeed` 与低频律动（仅前台播放且开启 BPM 律动时采样）。
  - 沉浸页底部 Dock 新增浮动设置面板（`src/components/DynamicBgPopover.tsx`，接入 `LyricsOverlay.tsx`），并在 `SettingsDialog.tsx` 同步提供「样式 1–5」「速度 1–3」「随歌曲 BPM 变化」与实时 BPM 状态显示。
- **修复实时 BPM 识别趋近 150 BPM 的混叠 Bug（`src/lib/audioTempo.ts`、`src/components/FluidMeshBackdrop.tsx`）**：
  - 根因：原实现按 ~32ms 节流采样却往 20ms（50 Hz）网格写入 `[flux, flux * 0.25]`，叠加连续音乐底噪制造出 `LCM(33.3ms, 20ms) = 100ms` 伪周期锯齿，再加上 `lagMin` 处的非对称次谐波惩罚，把大量歌曲拉向 400ms（150 BPM）或 500ms（120 BPM）。
  - 修复：改为原生 rAF 采样（内部按 `16ms` 步进计算对数压缩多频段频谱通量）+ 连续时间线性插值重采样到 50 Hz 网格（彻底消除锯齿混叠），自相关前加 ±180ms 局部均值白化去底噪/副歌坡度，使用归一化自相关 `R[lag]/R[0]`、对称 `1x/2x/3x` 梳状打分与真实周期性门限（白噪声/无鼓点段落返回 `null` 不瞎猜），并改用对称的峰值后倍频/半频消歧。
- **优化 BPM 锁定速度与防回退「识别中」（`src/lib/audioTempo.ts`、`src/components/FluidMeshBackdrop.tsx`）**：最小评估窗口由 3.5s 缩至 2.2s（未锁定时每 320ms 评估一次）、白化后加 3-tap 高斯平滑 `[0.25, 0.5, 0.25]` 容忍真人演奏 ±20ms 抖动，并引入 Bartlett 样本量自适应门限 + 歌曲级粘性锁定与 `trackBpmCache` 缓存；一旦同曲锁定 BPM，遇鼓花/间奏/收起再打开沉浸页均不再闪回「识别中」。
- **修复现代响度曲目 `-30 dB` 削顶与开发热更新失效（`src/lib/audioTempo.ts`）**：
  - `getByteFrequencyData()` 默认在 `-30 dB` 削顶且本身已是对数 dB，现代响度曲目（如 Hi-Res/独立摇滚）低中频大量顶满 `255` 且被二次 `log1p` 压扁导致长时间卡在「识别中」；已改用不削顶的 `getFloatFrequencyData()` + 6 频段尺度不变 `power^0.25` 能量通量（`computeSixBandFlux`），不受音量与响度影响。
  - 将 `MediaElementAudioSourceNode` / `AnalyserNode` 缓存提升至 `globalThis`（`__encoreAudioTempoNodes__`），避免 Vite HMR 重载模块后重复调用 `createMediaElementSource` 触发 `InvalidStateError` 导致 BPM 静默失效。
- **「随 BPM 变化」改为完全接管流速（`src/lib/audioTempo.ts`、`src/components/FluidMeshBackdrop.tsx`、`src/components/DynamicBgPopover.tsx`、`src/components/SettingsDialog.tsx`）**：开启 BPM 同步后不再叠加手动 `速度 1–3`，Dock 面板与设置页中的手动速度项同步置灰禁用并提示「已由 BPM 接管」；同时拉大 BPM 映射曲线（以 100 BPM 为基准 `^1.45`，叠加 `0.78–1.40x` 能量起伏，总范围 `0.35x–2.9x`），让快慢歌与主副歌的速度反差更直观。
- **Rust 原生离线 BPM 极速识别 + 未检出默认速度 1 兜底**：
  - 后端新增 `src-tauri/src/bpm.rs`（开启 Symphonia `flac/mp3/ogg/vorbis/wav` 解码），暴露 `get_track_bpm` 命令并在 `storage.rs`/`state.rs` 持久化 `bpm-cache.json`：优先 0ms 读缓存、再 0.5ms 读内嵌 BPM 标签；本地与已缓存曲目直接跳至中段解码 18s（高采样率自动 stride 降采样），未缓存网易云曲目拉取 `standard` 128kbps 约 960KB 切片在内存解码，绕过实时播放等待与慢核/前奏无鼓点卡「识别中」问题。
  - 前端 `useAudioEngine.ts` 切歌即后台预取 BPM，`FluidMeshBackdrop.tsx` 立即接入权威 BPM；在 BPM 尚未检出前强制以 `速度 1` 平滑流动（绝不静止），`DynamicBgPopover.tsx` 在暂停态也保持显示已识别的 BPM 数值。
- **修复液态玻璃透明度切换失效、待播清单毛玻璃缺失及圆角抗锯齿/弧度统一**：
  - 根因：`LiquidGlass.tsx` 在 `!useSvgRefraction` 分支（含 Tier-2 面板首次挂载与开启「降低液态玻璃透明度」）清空了 `.lg-body-glass` 的内联 `left`/`top`，而 CSS 中 `.lg-body-glass` 未声明 `inset: 0`，导致 `.lg-body-glass` 塌缩为 `0×0`；关闭「降低透明度」后 React 因 `style.inset` 未变化不会重设 `left`/`top`，且残留 `-webkit-backdrop-filter: none`，致使所有玻璃组件（含非播放器界面待播清单与关闭降透明后的 Dock/胶囊/侧栏）失去模糊与折射变成透明。
  - 修复（`src/components/LiquidGlass.tsx`、`src/lib/liquid-glass.js`、`src/index.css`）：由 CSS 统一为 `.lg-body-stack`/`.lg-body-shadow`/`.lg-body-glass`/`.lg-body-tint` 提供 `inset: 0; border-radius: inherit;`，移除破坏性内联尺寸清空；补齐 `!useSvgRefraction` cleanup 与 `webkitBackdropFilter` 同步，切回折射时先以 `fallback` 兜底避免瞬闪；待播清单（`drawer`）提升为 `blur(28px) saturate(190%)` 并微调深浅 tint 提升对比度。
  - 圆角抗锯齿与弧度统一（`src/App.tsx`、`src/index.css`、`src/components/LiquidGlass.tsx`、`src/lib/liquid-glass.js`、`src/components/CoverStage.tsx` 及各弹窗/面板/视图）：Tier-1 关闭冗余 `clip-path` 双重裁剪（消除 `-0.333px` 亚像素切角）、`mapScale` 改为 `0` 并 2× 超采样 + `smoothstep` 边缘 AA；Tier-2 `.lg-frosted-rim` 用原生 Skia 解析圆角多向 `inset box-shadow` + 斜向高光替代 `mask-composite: exclude`（消除 45° 圆角锯齿）；引入 DPI 自适应 `--am-hairline`（1×–1.75× 用 `1px`，≥2× 用 `0.5px`）；窗口 `1px` 描边提升为顶层 `z-[100]` 独立覆盖层并加 `background-clip: padding-box`；`CoverStage` 改用同路径 SVG squircle 描边消除圆形 `rounded-[16px]` 与超椭圆裁剪冲突；全站对齐同心圆角层级（侧栏 `20px→10px→6px`、底栏 `24px→16px→8px`、待播清单 `20px→10px`、右键/音质菜单 `16px→10px`、登录/收藏弹窗统一圆形关闭钮与胶囊主按钮、各页 Hero 封面统一 `14px`/`16px`）。
  - 收起态导航胶囊与顶栏滚动胶囊居中（`src/components/Sidebar.tsx`、`src/components/TitleBar.tsx`）：侧栏收起为 `112×34` 胶囊时切换 `LiquidGlass` 为 `variant="pill"`、`radius={999}`、`pressSquish`，与旁侧前进/后退与窗口控制胶囊统一为 Tier-1 液态玻璃折射；顶栏滚动显现的上下文胶囊改为外层 `absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2` 绝对居中（内层保留 `am-menu-pop` 并按收起/展开态限制最大宽度防碰撞），消除左右按钮区宽度不对称导致的偏移。

- **本轮播放器渲染与沉浸页交互修复**：`src/components/LiquidGlass.tsx` 移除 Chromium 无 GPU 加速的 SVG `feDisplacementMap` 折射，改为原生 `backdrop-filter` 模糊、边缘渐变透镜带与高光，玻璃滚动合成从多次 GPU↔CPU 同步改为纯 GPU；此前该文件未提交的 SVG 生命周期/几何同步优化被整体 GPU-only 实现取代。`src/index.css` 通过 `corner-shape: superellipse(2.5)` 统一全站连续曲率，胶囊/圆形控件保留圆形；AMLL 歌词字号定为 27px，翻译关闭时行盒为 64px、开启时为 80px，并缩小主歌词行间距。`LyricsOverlay.tsx` 移除“唱片”按钮；歌词与待播分别可开关，再次关闭两者时回到无右侧面板的居中封面舞台。
- **沉浸页布局、圆角与底部 Dock 微调**：`LyricsOverlay.tsx` 将主体改为对称 Grid 列布局，左侧播放器左右留白一致且随窗口增大；底部 Dock 默认收起为与顶部相同高度的细横条，悬停或键盘聚焦时展开并增高底栏，让主体随可用空间收缩，失焦/离开后收起；`src/index.css` 将连续曲率从视觉偏方的 `superellipse(4)` 调整为更圆润的 `superellipse(2.5)`；`PlayerBar.tsx` 增大主页底栏及内部控件圆角，弱化玻璃白边，`CoverStage.tsx` 暂停时保持封面原尺寸并减弱阴影。
- **第二轮播放器视觉与歌词布局修复**：`PlayerBar.tsx` 将主页播放器外圆角改为响应式 `40–46px`，内层胶囊按外层半径扣除垂直留白计算圆角；`LyricsOverlay.tsx` 保持底部占位恒为 56px，Dock 改为底部定点覆盖层，仅横条附近约 `72×24px` 区域触发，展开后替换横条并渐入，不再挤压主体；宽度不超过 760px 时改为上下排列并限制播放器宽度，避免播放器侵入歌词列；`src/index.css` 翻译关闭时将翻译节点设为不参与布局，行盒改为 `height:auto`/最小高度以容纳换行，歌词字号按视口缩放。
- **歌词间距最终方案（Apple Music 式）**：阅读 `@applemusic-like-lyrics/core`（哈希类名版）确认其按 ResizeObserver 实测每行高度做前缀和排版，因此移除行盒上的 `min-height: 64px/80px` 双档固定高度（正是翻译开关间距不恢复的根因），行盒完全按内容定高；上下内边距各 12px 构成恒定 24px 句间隙，翻译开关、换行都不改变该间隙；翻译关闭时 `display:none`、空翻译节点同样隐藏；`--amll-lp-font-size` 固定 27px（撤销上一轮按视口缩放的 clamp），窄屏只换行不缩字。
- **封面阴影角、句间隙与日文罗马音修复**：`CoverStage.tsx` 将底部阴影层圆角从 `cornerRatio×1.15`（约 20px，小于封面 squircle 角跨度约 26.8px）增大到 `×1.6` 并显式 `corner-shape: round`，避免全局 `superellipse(2.5)` 把阴影角拉方后从封面底部两角戳出（用户看到的“透明角”）；`src/index.css` 歌词行盒上下内边距增至 16px（句间隙 24→32px）；AMLL 每行除翻译子行外还有独立罗马音子行（`data-amll-role="romanization"`），关闭翻译时现在与翻译一起隐藏、空节点同样隐藏，修复日文歌关闭翻译后间距不恢复。
- **连续曲率尝试后按用户要求还原**：曾恢复全局 `corner-shape: superellipse(2.5)` 并把玻璃 crisp 描边从 box-shadow 环改为 tint 上的真实 border（border 跟随 corner-shape），用户看后决定改回。已完全还原：`src/index.css` 删除全局 corner-shape 块（全站默认圆弧）、恢复 `--lg-shadow-*` 六个令牌中的 `0 0 0 var(--am-hairline)` 描边分量、移除 tint 的 border 与 `--lg-hairline` 令牌。全站圆角数值（本轮加大的侧栏 24px、底栏 24px 等）保持不变。
- **此前一轮的圆角数值加大（仍生效）**：`LiquidGlass.tsx` 预设 sidebar 24、dock 28、drawer 24、menu 18，`Sidebar.tsx` 显式 radius 24；全站 tsx 小组件圆角统一加大（播放列表封面 10、导航行 14、卡片 18/20 等）。
- **主页播放器重新排版**：`PlayerBar.tsx` 去掉歌曲信息区的内层液态玻璃背景（Now Playing 胶囊），只保留外层一层玻璃；歌名+歌手作为一个整体垂直居中；底栏高度 88→66px（约原来的 75%），外圆角回归 24px 与其他玻璃表面一致（放弃整端胶囊形）；`App.tsx` 主内容底部留白同步 134→112px。最终布局：左侧封面放大到 50px（上下距玻璃边缘各 8px，接近顶边，圆角 10px）；封面右侧一列 = 歌名/歌手（+音质/喜欢/更多徽标）在上、进度条在其正下方（0:06/滑块/-3:08），右侧功能区只有音量+沉浸歌词+待播清单。

## 已验证
- `pnpm build`：`tsc && vite build` 通过。
- `cargo check --manifest-path src-tauri/Cargo.toml` 通过。
- `cargo test --manifest-path src-tauri/Cargo.toml --lib`：10 项通过，3 项 ignored（线上网络检查与两个真实样本烟测）。
- 真实样本扫描烟测：`E:\maybe i will use sometime` 扫描出 35 首；其中 19 个 m4a 全部识别为 ALAC，14 个 FLAC、2 个 MP3；标签时长、24-bit 位深、采样率、封面和 lrc 均能读取。
- 真实 ALAC 转码烟测：`1-02 Chaos Space Marine.m4a` 成功生成 24-bit WAV，样本有有效波形且未超出 24-bit 范围。
- 本地 HTTP 实测：`/local/5320048624845043` 首次转码后返回 `206 Partial Content`，`Content-Type: audio/wav`，`Content-Range: bytes 0-1023/124807748`；第二次请求缓存命中约 171 ms。`/local-cover/5320048624845043` 返回 493,916 字节 JPEG 与 CORS 头。
- 开发版实际启动：原生文件夹选择器成功选中示例目录，扫描后本地库持久化；播放器显示本地 FLAC 徽标，开发日志确认多首本地 m4a 自动转码成功。
- 桌面尺寸页面预览：侧栏入口、Hero 四宫格封面、筛选、曲目列表、本地格式徽标和播放岛布局均正常。
- **Encore 更名后复验**：
  - `pnpm build`（`tsc && vite build`）通过；
  - `cargo check --manifest-path src-tauri/Cargo.toml` 与 `cargo test --manifest-path src-tauri/Cargo.toml --lib` 通过（11 项通过，含 `storage::tests::migrates_legacy_musiclite_data_once`，3 项 ignored）；
  - `pnpm tauri build --no-bundle`：Release 独立 exe 构建成功，产物 `src-tauri/target/release/encore.exe`，7,031,296 字节，构建耗时 2m01s；
  - 用户实机启动 `E:\encore\src-tauri\target\release\encore.exe` 复核通过：`%APPDATA%\com.encore.app` 已自动迁移 `cookies/settings/playback/local-library.json`、`local-covers/` 与 `audio-cache/`，`%LOCALAPPDATA%\com.encore.app\EBWebView` 正常生成，播控与使用无异常。
- 听歌上报 payload 单测：`cargo test --manifest-path src-tauri/Cargo.toml report_tests` 3 项通过（覆盖实际秒数、来源、结束原因白名单）。
- 真实账号入账复核（2026-12-11 04:16）：网易云今日时长已到 11 分钟；最近播放新增 04:12、04:15 两条 `osx` 记录，时间与队列中的 `Between The Bars`、`Miss Misery` 切歌吻合，确认 weblog 上报已被网易云接受。
- `pnpm build` 通过；退出旧进程后 `pnpm tauri build --no-bundle` 成功，`encore.exe` 7,031,296 字节（2026-12-11 04:32），已启动，窗口标题为 Encore。
- 沉浸播放页微调（浏览器 1707×932）：播放器左缘 `x=92px`，封面约 404px，歌词区 600px，歌词区中心与右侧可用区域中心均为 1089.8px；翻译行与主歌词间距约 7.4px，`pnpm build` 通过。
- `pnpm tauri build --no-bundle` 成功（1m40s）：`encore.exe` 7,031,296 字节，SHA256 `1BE0103EF897B2CEA4D96B7EE991339011D0CD52F06ABBAB25C042E0BD6488BD`；已启动实机窗口（PID 27516），沉浸播放页排版、翻译显示与开关均正常。
- **待机性能优化复验（2026-12-11 07:47）**：
  - `pnpm build`（`tsc && vite build`）与 `cargo test --manifest-path src-tauri/Cargo.toml --lib`（11 passed, 0 failed, 3 ignored）通过；
  - `pnpm tauri build --no-bundle` 成功（1m46s），产物 `src-tauri/target/release/encore.exe`（7,032,832 字节）；
  - 新版窗口启动并保持前台可见后，连续 3 次 3 秒采样：WebView2 `gpu-process`（PID 35684）与 `renderer`（PID 52268）从首轮 0.52% 稳定降至 0.00%（`delta=0s`），对比修复前旧进程 `gpu-process` 累计 7,985.7s（持续 ~106% 单核）与 `renderer` 累计 1,055.5s 已彻底消除待机空转。
- **便携包复核（2026-12-11 15:28）**：压缩包内仅含 `Encore.exe`、`使用说明.txt`、`SHA256SUMS.txt`；直接读取包内 exe 流计算 SHA256，与源 Release 一致；zip SHA256 为 `FFE33F373ED64EF0BD71AF9ACAC4315B3E3DA0B223D92EA2E0BC78C0244B6AFC`。
- **红心接口修复复验（2026-12-11 15:37）**：
  - 实网对比复现：原 `post_weapi("/weapi/radio/like")` 稳定返回 `code=-460`，改为 `post_eapi("/api/radio/like")` 后对普通 ID（`1881994013`）与超过 `i32::MAX` 的大 ID（`2729912194`）均完成加红心→核验入库→取消红心→核验移除全链路（收藏总数保持 1237 不变）；
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib`（11 passed, 0 failed, 3 ignored）与 `pnpm tauri build --no-bundle`（2m22s，产物 `src-tauri/target/release/encore.exe`，7,037,952 字节）通过，已拉起新版进程（PID 25496）。
- **歌单内搜索复验（2026-12-11 16:12）**：
  - `pnpm build`（`tsc && vite build`）通过；
  - `pnpm tauri build --no-bundle` 成功（1m43s），产物 `src-tauri/target/release/encore.exe`，7,037,952 字节；
  - Release 实机打开“我喜欢的音乐”（hero 显示 1235 首，接口实际载入 1000 首）：搜索 `oasis` 得到 11 个结果且艺人匹配正确；清空按钮与 Esc 均可恢复完整列表；搜索 `zzzzz` 正确显示无匹配提示；搜索框、结果数与列表布局正常。
- 动态歌词超时复验：`pnpm build` 通过；用 `Let Down` 的真实 YRC 跑解析，含 `around.` 的桥段行结束时间由 90.12s/195.93s 分别收至 79.39s/147.40s，器乐段不再处于末词高亮区间。
- 搜索插播与大歌单优化复验：`pnpm build`、`cargo check --manifest-path src-tauri/Cargo.toml`、`cargo test --manifest-path src-tauri/Cargo.toml --lib`（11 passed, 3 ignored）均通过；公开 1000 首歌单匿名接口近似测试中，歌单详情加三批歌曲详情总耗时由串行约 1.77s 降至并发约 1.01s。
- 1000 首以上歌单复验：公开 1366 首歌单返回 1366 个 `trackIds`、10 首内联曲目；按 400/400/400/166 分块请求共返回 1366 首，确认接口本身没有 1000 首上限。`cargo check` 与 `cargo test --lib` 通过。
- 本轮 Release 构建：`pnpm tauri build --no-bundle` 成功（2m11s），产物 `src-tauri/target/release/encore.exe`，7,044,096 字节，SHA256 `2457EBFBB60B5738A479908177196425B4C04DE9623A960614A8712B07C5FAE1`；未生成安装包，旧进程已关闭，新版未启动，等待用户实机验收。

- **动态背景升级复验（2026-12-11 18:26）**：
  - `pnpm build`（`tsc && vite build`）与 `cargo test --manifest-path src-tauri/Cargo.toml --lib`（12 passed, 0 failed, 3 ignored，含新增旧配置兼容单测 `loads_legacy_settings_with_dynamic_bg_defaults`）均通过；
  - `BpmEstimator` 算法验证：在 31 FPS 采样下对 72/76/92/100/118/124/140/152/168 BPM 共 9 组合成节拍序列全部锁定在 ±2 BPM 内（置信度 0.99），`speedMultiplier` 单调映射 `0.64x–1.42x`；
  - 浏览器开发预览（`?preview=1`，1440×900）实测：5 套样式（样式 1–5）均正常编译渲染、视觉差异清晰且白字歌词可读性良好，控制台零 WebGL/JS 报错；Dock 弹出面板、速度 1–3 切换、Esc 分级关闭（先关面板再关沉浸页）以及设置弹窗同步均正常。
- **BPM 混叠修复复验（2026-12-11 18:45）**：`pnpm build` 通过；重构后的 `BpmEstimator` 在 8.33/16.67/20.83/25.0/33.33/34.72/40.0ms 共 7 种帧间隔下对纯白噪声全部输出 `bpm: null`（零误锁），对含底鼓+军鼓+八分踩镲+连续底噪+1.45× 副歌音量跳变的 68/74/86/98/112/128/146/162 BPM 8 组多乐器模拟曲目（及 80 BPM 抒情民谣）跨刷新率全部准确锁定在目标 BPM ±2–3 内，不再向 150 BPM 收敛。
- **BPM 快速锁定与防掉锁复验（2026-12-11 18:52）**：`pnpm build` 通过；带 ±18ms 演奏抖动与 5 秒无鼓间奏的 72/86/102/120/138/156 BPM 6 组曲目均在 **2.18–2.52s** 内首次锁定，间奏期间掉锁次数均为 **0**，最终读数误差 ≤1 BPM。
- **浮点 6 频段通量复验（2026-12-11 18:58）**：`pnpm build` 通过；在模拟 -10 dBFS 现代响度独立摇滚曲目上，旧 `getByteFrequencyData` + 二次对数方案通量完全削顶为 `0.0000`，新 `getFloatFrequencyData` + 6 频段 `power^0.25` 方案峰值均值比达 `22.65`，68/92（软鼓与 -30 dB 低音量）/118/145 BPM 均准确锁定且掉锁 `0` 次。
- **BPM 完全接管复验（2026-12-11 19:02）**：`pnpm build`（`tsc && vite build`）通过。
- **Rust 原生 BPM 识别复验（2026-12-11 19:12）**：
  - `pnpm build` 与 `cargo test --manifest-path src-tauri/Cargo.toml --lib`（13 passed, 0 failed, 4 ignored）通过；
  - 真实样本烟测（`real_sample_folder_bpm_speed_smoke`，8 首真实 FLAC 与 96kHz 24-bit ALAC 曲目）：8/8 全部准确检出（如 `Chaos Space Marine` 167 BPM、`Concorde` 130 BPM、`Bread Song` 95 BPM、`The Boy With the Arab Strap` 71 BPM），Debug 未优化构建单曲耗时仅 ~1.0–1.1s（Release 下预计 <100ms，命中 `bpm-cache.json` 后 0ms）。
- **本轮 Release 独立 exe 构建（2026-12-11 19:14）**：`pnpm tauri build --no-bundle` 成功（2m06s），产物 `src-tauri/target/release/encore.exe`，7,487,488 字节，SHA256 `A53E830FCD8B47082CFADFF0C3AA972A8435E2BF450779F81D54AEA4D21B2CCC`；未生成安装包。
- **液态玻璃与圆角修复复验（2026-12-11 19:44）**：
  - `pnpm build`（`tsc && vite build`）通过；
  - 浏览器开发预览（`?preview=1`，1280×800）实测：待播清单在非播放器界面（发现页）展开后 `.lg-body-glass` 全尺寸生效，背后卡片与文字平滑毛玻璃虚化；设置内开启「降低液态玻璃透明度」再关闭后，侧栏、顶栏胶囊、底栏 Dock 与待播清单全部完整恢复液态玻璃折射/模糊与方向高光；收起侧栏后「导航」胶囊切至 Tier-1 折射液态玻璃并正常折射下方卡片；顶栏滚动胶囊在侧栏收起（中心 `640.00px` vs header `640px`）与展开（中心 `772.00px` vs header `772px`）下误差均 `<0.01px`、完全居中；控制台零报错。
  - **本轮 Release 独立 exe 构建**：`pnpm tauri build --no-bundle` 成功（2m17s），产物 `src-tauri/target/release/encore.exe`，7,491,584 字节，SHA256 `358C2E6D0E64FF2BA0AA75F01CB0D2CC6E6FBB4BC3A3609354C4C90951F6AD70`；未生成安装包。

- **本轮 UI 复验**：`pnpm build`（`tsc && vite build`）通过；Vite 报主 JS chunk 超过 500 kB 提示。`git diff --check` 通过。开发预览 1440×900 滚动采样 2.2s：旧 SVG 折射帧间隔中位数 24.4/30.2ms，改后 6.1/6.1ms、p90 6.2ms，`svg filter` 数量由 3 降至 0。1280×800、1440×900、1920×1080 歌词行盒均为 64px、字号均为 27px；沉浸页歌词开关/待播切换及再次关闭回封面舞台均正常；浏览器确认 `corner-shape: squircle` 支持。

- **Dock 与圆角复验**：本轮 `pnpm build`（`tsc && vite build`）通过；1440×900 预览中，底部横条悬停时 Dock 控件显示且可移动指针进入控件区，移开指针后 Dock 隐藏；键盘聚焦也会展开。隐藏时顶部与底部预留区各 56px，展开时底栏增至 96px 并压缩主体区域。截图确认隐藏态上下间距对称、底部横条与顶部样式协调；全站角形由指数 4 降至 2.5。Vite 仍提示主 JS chunk 超过 500 kB。
- **第二轮播放器与歌词修复复验**：`pnpm build` 与 `git diff --check` 通过（Vite 保留主 JS chunk 大于 500 kB 提示）；1440×900 预览确认外角加大、Dock 只在横条附近触发、展开 Dock 替换横条并保持主体位置；520×900 预览切为上下排列后不再横向重叠，歌词与翻译换行时行与行之间未重叠，关闭翻译后翻译文本从可访问树消失。
- **歌词间距复验**：`pnpm build` 通过。1026×830 预览实测：翻译开启时行盒 77px、关闭时恢复 56px，两种状态下句间隙均为 24px，关闭后可见翻译数为 0；340×900 极窄预览字号仍为 27px，换行后行盒增高至约 109px、句间隙仍为 24px。
- **封面阴影角与日文罗马音复验**：`pnpm build` 通过。阴影层圆角 28px、`corner-shape` 计算值为 `superellipse(1)`（即普通圆弧）；句间隙升至 32px（翻译开 85px/关 64px 行盒）。向罗马音子行注入文本模拟日文歌：翻译开时翻译与罗马音均显示（行盒 105px），关闭后两者 `display:none`、行盒恢复 64px。
- **圆角全站复验**：`pnpm build` 通过。预览实测：侧栏玻璃主机、阴影层、tint 层圆角全部 24px 且计算角形一致（`superellipse(1)`，即默认圆弧）——阴影描边与玻璃边缘不再错开；底栏玻璃 88px 高、圆角 44px（整端胶囊），Now Playing 胶囊 72px、圆角 36px；主内容底部留白 134px 与底栏增高同步；已截图存档（`call_00_…edd40f96.png`）。
- **主页播放器排版复验**：`pnpm build` 通过。预览实测：底栏 66px 高、圆角 24px；歌曲信息容器透明无边框；封面 50px，距玻璃上下缘各 8px（接近顶边）；进度条位于封面右侧、歌名/歌手正下方（x=592、y=795），音量控件在进度条右侧；截图存档 `call_00_…1ce879fe.png`。
- **连续曲率还原复验**：`pnpm build` 与 `git diff --check` 通过。预览实测：侧栏玻璃主机/tint/阴影层角形全部回到 `superellipse(1)`（默认圆弧）@ 24px，tint 无 border，阴影层 box-shadow 恢复含 crisp 描边环；圆角数值保持不变。

## 未验证 / 待确认
- 本轮的 ≤760px 上下重排与窄屏歌词只在开发预览中检查，尚未在真实小尺寸 Windows WebView2 窗口复测；未重新构建 Release exe，也未在独立 Encore 窗口复测不同 GPU/显示缩放下的帧率与圆角。
- 首次 ALAC 转码在真实机器上约 3.6–25 秒（取决于文件长度/采样率），期间是缓冲状态；第二次同曲应立即开始。
- 未验证多声道 m4a、带复杂 MP4 加密的异常文件、网络盘/移动硬盘断连后的重新扫描行为。
- 退出或托盘退出时，`beforeunload` 的异步上报是否来得及完成，尚未验证。
- 新的“10 秒切歌 / 暂停 60 秒”上报时机尚未在真实 UI 验证；新版已启动，等待实测。
- 便携包未在另一台 Windows 电脑上实测 WebView2 运行时、SmartScreen 提示与解压目录启动。
- 搜索结果插播后的实际播放顺序、原队列续航，以及大歌单在真实 WebView2 中的首屏速度/滚动表现尚未实机验证。
- 新的 5 套动态背景样式、Rust `get_track_bpm` 在线切片分析（未缓存网易云曲目）与 Release `encore.exe` 实机观感待用户最终验收。

## 已知问题与坑
- **ALAC 转码缓存体积较大**：19 个样本全部转 24-bit WAV 约 2.87 GB；当前沿用现有 `audio-cache` 的 LRU 上限，用户当前设置为 5 GB。缓存清空后下次播放需要重新转码。
- **Symphonia 不提供 ALAC 位深**：`codec_params.bits_per_sample` 对 ALAC 常为 `None`，必须使用 Lofty 索引中的 `bitDepth` 决定输出 16/24-bit；不要把 MP4 `stsd` 的 `sample_size` 当作有效位深。
- **内嵌歌词不可同步**：样本中的 `©lyr` 是无时间轴纯文本，必须优先 sidecar lrc；没有 lrc 时宁可显示无同步歌词。
- **m4a 全量转码**：当前为稳妥支持 ALAC，所有 m4a 都走 WAV 转码；如果未来确认 AAC 可直接由 WebView2 播放，可仅对 ALAC 转码以降低等待。
- **开发版会占用同一应用数据**：`local-library.json`、`playback.json` 与 release 版共用 `%APPDATA%\com.encore.app`，同时启动两个版本可能互相覆盖播放状态。首次从旧版升级启动时会自动从 `%APPDATA%\com.musiclite.app` 迁移配置、登录态、本地库与缓存。
- **目录迁名后的首次编译提示**：本地目录由 `E:\music-lite` 改为 `E:\encore` 后，`src-tauri/target` 缓存中保留旧绝对路径，下次首次运行 `cargo` 或 `pnpm tauri build --no-bundle` 可能触发一次全量重编（约 2 分钟），之后恢复增量编译。
- **旧线程“网易云完全不上报”结论已过时**：当前代码已有 `ncm_report_play` → `/api/feedback/weblog` 的 `startplay`/`play` 日志（`src-tauri/src/lib.rs:410`、`src-tauri/src/ncm/mod.rs:1059`、`src/hooks/useAudioEngine.ts:64`），切歌、播完和 `beforeunload` 时按实际有效播放秒数上报，本地歌曲跳过。后续排查不要沿用 `E:\music-lite` 旧会话的旧结论。
- **上报来源字段未按页面类型传入**：`resolvePlaySource` 只区分私人 FM 与歌单；专辑、艺人、每日推荐等入口调用 `playTrackList` 时没有传来源，统一上报 `source="list"`、`sourceId=歌曲 ID`。后端虽支持 `album`/`dailySongRecommend`，前端从未发送，可能影响网易云的来源归类。
- **不要再给玻璃描边用 box-shadow 环**：Chromium 的 box-shadow 按默认圆弧曲线绘制，不跟随 `corner-shape`；若未来再启用连续曲率，crisp 外描边必须用真实 border（border 跟随 corner-shape），否则描边会在角尖处与玻璃边缘错开约 1px，重现“透明角”件影（封面阴影角、侧栏顶部角都曾由此引起）。封面阴影层需要贴合 squircle 裁剪时，显式 `corner-shape: round` 且圆角半径不小于裁剪角跨度。当前全站为默认圆弧圆角（用户最终选择）。
- **打包与发布约定**：每次收工后直接提交并推送至 GitHub，但用户不需要 NSIS/MSI，也不需要 GitHub Release；后续独立 exe 只运行 `pnpm tauri build --no-bundle`。

## 下一步
1. 实测切歌与暂停 60 秒的上报行为，并对照网易云最近播放/今日时长是否增加。
2. 如 ALAC 首播等待过长，再评估仅对 ALAC 转码、16-bit 省空间模式或改用更小体积的无损转码格式。
3. 后续新增功能或体验打磨继续在当前 Phase 2 交接文件（或新阶段交接）上迭代；正常推送代码，但不生成安装包、不创建 GitHub Release。

## 历史阶段摘要
- **Phase 1**：完成网易云登录/歌单/日推/FM/搜索、歌词、音频 Range 代理与 LRU 缓存、Apple Music 液态玻璃界面、托盘与任务栏播控；Phase 1 交接保留在 `HANDOFF-1.md`，未修改。
