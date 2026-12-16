# HANDOFF-1
Phase: 1
Status: done
Updated: 2026-12-11 02:35 +08:00
Updated-by: Codex (GPT-5)

## 项目一句话
面向 Windows 个人日常使用的轻量网易云音乐客户端（Music Lite），接入用户自己的网易云 SVIP 账号，采用 Apple Music（macOS / Web 版）视觉风格，解决官方客户端内存与性能占用过高的问题。

## 当前阶段目标
完成 Music Lite V1 全栈开发（Tauri v2 + Rust 精简网易云协议层 + 本地 HTTP Range 流代理/LRU 缓存 + Apple Music 风格 React 前端），进入真实网易云 SVIP 账号登录联调、UI 视觉打磨与发版打包阶段。

## 本轮完成
- **Git 与项目骨架**：
  - 初始化 Git 仓库（`main` 分支）与 `.gitignore`，搭建 `Tauri v2 + Vite 6 + React 19 + TypeScript + Tailwind CSS v4 + Zustand` 工程骨架，生成 Apple Music 玫瑰红风格应用图标（`src-tauri/icons/`）。
  - 配置 `pnpm-workspace.yaml`（允许 `esbuild` 构建脚本）并固定 `@vitejs/plugin-react@^4.5.0` 匹配 Vite 6。
- **Rust 后端实现（单进程，零 Node 子进程）**：
  - `src-tauri/src/ncm/crypto.rs`、`models.rs`、`mod.rs`：实现 `weapi`（双层 AES-128-CBC + 1024-bit 原始 RSA）与 `eapi`（AES-128-ECB + MD5 盐摘要 + PC Header）协议封装，覆盖二维码登录/轮询、Cookie 导入/持久化、账号信息、个人歌单/歌单详情（批量分页拉取完整曲目）、每日推荐歌曲/推荐歌单、私人 FM/不喜欢、红心列表与点赞写回、收藏到歌单、`eapi` 云搜索（`/api/cloudsearch/pc`）、逐行+翻译歌词与 `/api/song/enhance/player/url/v1` 多音质音源。
  - `src-tauri/src/audio_proxy/mod.rs`、`cache.rs`：本地 Axum HTTP 流代理（`127.0.0.1:<port>/stream/{song_id}?level=...`），完整支持 HTTP `Range` / `206 Partial Content`，缓存命中直接从磁盘流式返回并刷新 mtime，缓存未命中透传 CDN 流同时后台异步全文件落盘，超限时按 LRU 自动淘汰（默认 2GB，可在设置调整或一键清空）。
  - `src-tauri/src/storage.rs`、`state.rs`、`tray.rs`、`lib.rs`：实现 Cookie、设置与播放队列/进度本地 JSON 持久化；实现系统托盘图标、左键唤起、右键菜单（播放/暂停、上一首、下一首、显示、退出）及点右上角关闭最小化到托盘继续播放。
- **Apple Music（macOS / Web 版）风格前端**：
  - 调研 Apple Music macOS / Web 设计规范，基于 `light-dark()` + CSS 变量实现浅色/深色/跟随系统双主题（`#FFFFFF/#F5F5F7` 与 `#1F1F1F/#252527` 中性画布 + `#FA243C/#FA2D48` 玫瑰红点缀），遵循 Modern Web Guidance 采用原生 `<dialog>`、标准 `scrollbar-color` 与显式 CSS 过渡。
  - 完成全部核心界面：无边框标题栏（`TitleBar`）、左侧 Apple Music 侧边栏（`Sidebar`）、底部毛玻璃播放栏（`PlayerBar`）、曲目列表（`TrackList`）、右侧待播抽屉（`QueueDrawer`）、全屏专辑封面高斯模糊沉浸歌词页（`LyricsOverlay`，含暂停封面缩放、滚动高亮与景深微模糊、翻译歌词、点击跳进度）、原生登录/收藏到歌单/设置弹窗，以及「现在就听」「每日推荐」「歌单详情」「私人 FM」「搜索」五大视图。
  - `src/hooks/useAudioEngine.ts`：对接 Rust 音频流代理，集成 `navigator.mediaSession`（Windows SMTC 锁屏/耳机媒体控制）、托盘控制事件、无版权灰歌自动跳过与播放状态定时持久化。
- **明确本期不做**：桌面悬浮歌词、我的音乐云盘、自定义全局快捷键、社交/直播/播客模块。
- **登录链路修复（本轮追加）**：将扫码登录切换至 PC 端 `eapi`（`type: 3`）+ 52 位十六进制 `deviceId`，修复 `Set-Cookie` 误删 `MUSIC_U` 与 React StrictMode 双发竞态，界面透出全部真实状态码/风控码；同时基于 Tauri v2 `WebviewWindow::cookies_for_url` 新增「官方网页登录」免风控自动提取 `MUSIC_U` 登录方式。
- **播放器交互与艺人/专辑页修复（本轮追加）**：
  - 新增 `src/components/AmSlider.tsx` 替换掉因 `background` 简写导致变粗方块的原生 range 滑块；并将 `usePlayerStore.ts` 中 `setVolume` 的磁盘写入改为 900ms 防抖（`schedulePersist`），消除拖动音量条时的同步 IPC/写盘卡顿；歌词模糊背景层加入 `contain: strict` 独立合成层。
  - 新增 `src/components/AppleMusicIcons.tsx`，将底栏、沉浸歌词页、私人 FM 的播放/暂停/切歌键改为 Apple Music 原生 SF Symbols 造型（无外圈实心 `play.fill`/`pause.fill`、双三角无竖线 `backward.fill`/`forward.fill`）。
  - 后端新增 `ncm_artist_detail`（`/weapi/v1/artist/{id}` + `/weapi/artist/albums/{id}`）与 `ncm_album_detail`（`/weapi/v1/album/{id}`）；前端新增 `ArtistView`、`AlbumView` 与 `ArtistLinks`，实现曲目列表、底栏、歌词页、私人 FM、待播队列中全部艺人名与专辑名点击跳转。
  - 全面清理前端所有 UI 模板中的 `·` 分隔符（仅豁免歌曲名、艺人名、专辑名等原始接口数据）。
- **交互细节补齐（本轮追加）**：
  - 歌词翻译开关：前后端 `AppSettings` 新增 `showLyricTranslation` 字段持久化到 `settings.json`，在 `LyricsOverlay` 播放控制行增加「译」按钮并在 `SettingsDialog` 同步联动，重启与切歌始终记住用户上次开关状态。
  - 滑块与悬浮反馈：`AmSlider` 移除悬浮/拖动圆点，改为纯细胶囊展开；全站移除所有链接 `hover:underline`，统一改为纯颜色高亮反馈。
  - 艺人页重构：`ArtistView` 改为顶部「歌曲 / 专辑（带数量）/ 歌手详情」标签切换（后端同步解析 `artist.alias` 并拉取 60 张专辑），明确不做 MV 和相似歌手页。
  - 右键菜单体系：`App.tsx` 全局屏蔽空白区浏览器默认右键菜单（保留输入框原生复制粘贴）；新增 `TrackContextMenu.tsx` 为 `TrackList` 和 `QueueDrawer` 歌曲行提供自定义右键菜单（立即播放、下一首播放、喜欢/取消喜欢、收藏到歌单、查看艺人/专辑、复制歌名与艺人、从队列移除）。
- **Apple Music macOS 26 液态玻璃重构 · 第 1、2 步（壳层与底层原语）**：
  - 安装 `liquid-glass-web`（`gentpan/liquidglass`）Skill，将官方零依赖引擎直接集成至 `src/lib/liquid-glass.js` + `src/lib/liquid-glass.d.ts`（替换手写位移贴图）；基于 `createGlass` + `createSpring` 重写 `src/components/LiquidGlass.tsx`，采用官方 3 层架构（独立阴影层 + `mode: 'backdrop'` / `clip: true` SVG `objectBoundingBox` 折射层 + 低不透明度透光 tint 层），低模糊（`1.5–4px`）保留真实边缘透镜弯折、三通道微色散（`chroma`）与 SVG 蓝通道 `-120°` 方向性 Fresnel 高光边，顶部导航/窗口控制胶囊支持按压弹性压扁（`pressSquish`），零嵌套 `backdrop-filter`。
  - 重构 `src/index.css` 浅/深双主题 Apple Music macOS 26 透光 tint、阴影、弹簧动效与渐进遮罩；`useUiStore.ts` 新增导航历史栈（`goBack` / `goForward`，支持 `Alt+←/→`、鼠标侧键与 `Ctrl+K` 聚焦搜索）及「降低液态玻璃透明度」开关（同步接入 `SettingsDialog.tsx`）。
  - 重构核心壳层：`Sidebar.tsx` 改为离边 `10px`、`22px` 圆角悬浮液态玻璃面板（歌单项显示迷你封面缩略图）；`TitleBar.tsx` 去硬分割线，改为透明吸顶顶栏 + 独立按压弹性液态玻璃导航/标题/窗口控制胶囊，并将顶栏滚轮事件透传至 `<main>`；`PlayerBar.tsx` 改为以右侧主内容区居中的底部悬浮液态玻璃播放岛（`24px` 圆角），`AmSlider.tsx` 升级为拖动松手提交 + 悬浮时间预览气泡（保留无圆点胶囊约束），`<main>` 统一留出顶部 `58px` / 底部 `118px` 安全留白；`QueueDrawer.tsx` 同步对齐悬浮液态玻璃几何位置；另新增开发态专用 `?preview=1` 预览夹具（`src/lib/devPreview.ts`，生产构建自动剔除）并修复 `resizeCover` 对 `data:`/`blob:` URL 误拼参数的问题。
- **Apple Music macOS 26 液态玻璃重构 · 第 3、4 步（主视图、沉浸歌词与浮层交互）**：
  - `src/vite-env.d.ts` 补齐 Vite 客户端类型定义；`TrackList.tsx` 改用 Apple Music 柔和斑马纹（`--bg-zebra`）去密分割线，悬停直接在 `42px` 圆角封面上展示播放/暂停罩（播放态展示跳动声波），右侧新增 `...` 快捷按钮直连右键菜单，并在专辑页自动隐藏冗余专辑列（`hideAlbum`）。
  - 重构全套主视图：`DiscoverView.tsx` 升级为 Apple Music 编辑精选双卡画廊 + 带左右翻页圆钮的横向滑动歌单货架；`PlaylistView.tsx`、`AlbumView.tsx`、`DailySongsView.tsx`、`ArtistView.tsx`（保留「歌曲 / 专辑 / 歌手详情」标签，不做 MV 与相似歌手）统一改为顶边无缝渐隐环境光 + 封面同色系漫反射投影 + 胶囊圆角操作按钮；`PersonalFmView.tsx` 升级为居中大封面漫反射舞台；`SearchView.tsx` 升级为胶囊分段切换与统一卡片样式。
  - 重构沉浸歌词页：`src/lib/coverPalette.ts` 实现 `crossOrigin="anonymous"` 封面 4 色提取并内置 CORS 拦截静默降级调色板；`src/components/FluidMeshBackdrop.tsx` 以低分 `<canvas>` 动态流光网格叠加真实模糊专辑底图，确保即使 CDN 拦截 CORS 仍呈现真实封面色相、永不黑屏；`LyricsOverlay.tsx` 接入 `liquid-glass.js` 的固定步长 `createSpring` 驱动物理弹簧滚动、距离阶梯景深模糊、手动滚轮即时接管与「回到当前句」胶囊、翻译开关/窗口缩放无抖动重对齐，以及平滑展开/收起过渡。
  - 浮层体验统一：`TrackContextMenu.tsx` 升级为带迷你封面头信息、方向键导航与弹性弹出动效的液态玻璃菜单；`QueueDrawer.tsx` 增加平滑滑入/滑出并区隔「正在播放 / 接下来播放 / 历史队列」；`Toast.tsx` 改为悬浮于播放岛正上方的液态玻璃胶囊提示。
- **Liquid Glass 帧率深度优化**：
  - 实查 Chromium `backdrop-filter: url(#svg)` 性能瓶颈并拆解 `@ybouane/liquidglass` 源码（确认其基于 `html-to-image` 截屏 + WebGL，对外部跨域网易云封面与动态高频列表存在截屏开销与跨域风险，因此优先优化原生实时 SVG 分层渲染）。
  - `LiquidGlass.tsx` 与 `liquid-glass.js` 实施**分层降载**：① 仅对真正压在滚动内容上方的紧凑浮层（底部播放岛、顶部胶囊、右键菜单）启用单通道 SVG 折射（关闭 `chroma` 将 12 节点滤镜图砍至单次 `feDisplacementMap` + 方向性高光；关闭 SVG 内软件 `feGaussianBlur`，改走 Chromium 硬件 `backdropPrefix` 前置微模糊；`mapScale` 降至 `0.75–1`；Blink 下跳过 WebKit 专用 `settle` 二次重绘；胶囊按压改用纯 GPU `transform` 不再每帧重建 PNG 位移贴图）；② 占像素最大且背后无滚动内容的 `Sidebar`（`248×900`）与 `QueueDrawer`（`346×700`）切至 Tier-2 原生 GPU 硬件毛玻璃 + 同源 `-120°` CSS Fresnel 方向高光边（`.lg-frosted-rim`）。
  - 辅助渲染减负：`PlayerBar.tsx` 抽离独立 `PlayerScrubber` 隔离播放进度高频重渲染；各视图 Hero 顶部环境光与封面投影改用 `64px` 缩略图 + 轻量 `blur(24px)` + `contain: strict`；`FluidMeshBackdrop.tsx` 降至 `96×96` 画布并限帧 `30fps`。
  - **细节精修**：移除 `LyricsOverlay.tsx` 右上角收起按钮，改由顶部居中白条承担点击收起（加大热区与悬停展开反馈）；开放歌单名/创建者/简介、专辑名/简介、艺人名/别名/简介、沉浸播放页及私人 FM 歌曲名的 `select-text` 选中复制，并在 `App.tsx` 放行文本选区时的原生右键复制；将 `src-tauri/tauri.conf.json` 切为 `"transparent": true` + `"shadow": false`，`App.tsx` 外壳改用 `28px` 大圆角（最大化时自动切回 `0px`），与 `Sidebar`（`20px` 圆角 + `8px` 边距 = 严格 `28px` 同心弧）、`TitleBar` 胶囊（`999px` 全圆角 + `11px` 边距 = `28px` 同心弧）、`PlayerBar`（`24px` 圆角）及 `QueueDrawer`（`20px`）保持 macOS 26 大圆角同心对齐。
  - **GitHub 私有仓库**：新建私有仓库 `https://github.com/pphun811-maker/music-lite` 并绑定 `origin` 推送 `main` 分支。
- **Apple Music 灵魂精修 · 第一批（逐字歌词 / 居中 LCD 播放岛 / SF Symbols 统一）**：
  - **逐字歌词全链路**：`src-tauri/src/ncm/models.rs` 与 `mod.rs` 从 `/api/song/lyric/v1` 透出网易云 `yrc`（逐字歌词）与 `ytlrc`（逐字翻译）；`src/lib/lyrics.ts` 新增 YRC 解析器（跳过 JSON 制作人头、提取音节起止毫秒、对齐翻译并自动回退标准 LRC）及前奏/长间奏检测（`findInterludeState`）；`src/hooks/useAudioEngine.ts` 暴露零重渲染 `getLiveAudioTime()` 供 60fps 逐字扫光直读 `<audio>` 时钟。
  - **沉浸歌词页升级**：`LyricsOverlay.tsx` 升级为 AMLL / Apple Music 风格——60fps 逐字渐变遮罩扫光 + 音节微浮/长音辉光（暂停且弹簧静止时自动停帧 0% CPU）、每行独立多米诺错峰弹簧瀑布流（`44ms` 阶梯延迟，不阻塞手动滚轮）、前奏/间奏三点呼吸倒计时（`InterludeDots`）、大封面暂停阴影收敛呼吸与 1px 内嵌高光描边、底部胶囊切换「歌词 / 嵌入式待播清单 / 纯唱片舞台」三视图；`FluidMeshBackdrop.tsx` 叠加极细电影噪点（`.am-film-grain`）消除暗部渐变色带；`devPreview.ts` 补齐 YRC 示例数据。
  - **居中 LCD 播放岛与图标语言统一**：新增 `src/components/AmMarquee.tsx`（超长歌名边缘渐隐平滑跑马灯）；扩充 `src/components/AppleMusicIcons.tsx` 补齐原生 SF Symbols 风格图标（`quote.bubble` 歌词气泡、带播放三角待播清单、双波浪 Lossless 无损图标、多档音量、随机/单曲循环、侧边栏探索/每日/电台/歌单等）；`usePlayerStore.ts` 新增 `toggleShuffle` / `toggleLoopOne`；`PlayerBar.tsx` 重构为 Apple Music macOS 26 标志性的「左 5 键播控 + 中居中 LCD 唱片信息舱（封面淡入/内嵌描边/跑马灯/Lossless 徽标/喜欢与更多菜单/贴底无圆点进度条）+ 右音量/歌词/待播」布局，并同步统一 `Sidebar.tsx`、`PersonalFmView.tsx` 图标。
- **按 `docs/apple-music-reference-guide.md` 完成 P0 → P1 → P2 全三阶段落地**：
  - **P0 · WebGL 流体背景 + CORS 代理 + AMLL 弹簧逐字歌词**：
    - `src-tauri/src/audio_proxy/mod.rs` 新增 `/cover?url=...` 封面同源代理（域名白名单校验 `*.music.126.net`/`*.126.net`、附 `Access-Control-Allow-Origin: *` 与 24h `Cache-Control`）并为 `/stream/{song_id}` 补 `Access-Control-Expose-Headers`；新增 `buildProxiedCoverUrl`（`src/lib/format.ts`）。
    - 安装 `@applemusic-like-lyrics/{core,react,lyric}`，在 `src/main.tsx` 引入 `@applemusic-like-lyrics/core/style.css`；`src/App.tsx` 给 `<audio>` 补 `crossOrigin="anonymous"`，`src/hooks/useAudioEngine.ts` 新增惰性 `AudioContext + AnalyserNode(fftSize=512)` 移植 SPlayer 低频鼓点能量算法（`readLowFreqVolume`）。
    - `src/components/FluidMeshBackdrop.tsx` 替换为 AMLL `MeshGradientRenderer`（`fps=30`、`renderScale=0.5`、30fps 低频律动驱动、关闭即 `pause()` 且卸载延迟 `500ms` 才 `dispose()` 防收起闪黑，保留无 WebGL 环境降级）。
    - `src/lib/lyrics.ts` 与 `src/types/music.ts` 接入 `@applemusic-like-lyrics/lyric` 的 `parseYrc`/`parseLrc`（自动识别 `isBG` 背景人声且不截断词内括号）并移植 SPlayer `O(N)` 双指针 `alignLyrics`（300ms 容差 + 过滤 `"//"`/`"作品的著作权"`）；`src/components/LyricsOverlay.tsx` 右侧替换为 AMLL `<LyricPlayer>`（`isolation: isolate`、切译前 `structuredClone`、60fps rAF 直推整数毫秒、点击歌词 `isSeek=true` 跳转、仅显式 seek/暂停时触发 `isSeek`）。
  - **P1 · 弹性胶囊滑块 + 3D 封面舞台 + 播控图标微动效**：
    - `src/components/AmSlider.tsx` 照搬 AMLL `BouncingSlider`：`clip-path: inset(...)` 零重排胶囊膨胀与弹簧回弹（保留零圆点纯胶囊约束）、`Math.tanh(overscroll * 2) * 12` 越界拖拽橡皮筋回弹、`resetKey` 切歌 120ms 淡出归零、`100deg` 缓冲高光（`.am-buffering-sheen`）及 `onEdgeHit` 音量极值喇叭回弹。
    - 新增 `src/components/CoverStage.tsx` 照搬 AMLL `Cover`：SVG 连续曲率 Squircle、暂停缩至 `0.78` + 悬停弹回 `1.0`/`1.02`、光标磁吸跟随（`±6px/±4px`）、左右 25% 预窥上一首/下一首封面与主封面 `6%` 反向避让+`±2deg` 旋转、3D 切歌翻页（旧封面延迟 `0.16s` 淡出防 75% 透明闪屏）、独立静止阴影层与左/中/右三热区。
    - `src/components/AppleMusicIcons.tsx` 与 `src/index.css` 移植 AMLL 3 三角滑动变形切歌动画与 `am-media-bounce` 弹性播放按压，全量接入 `PlayerBar.tsx` 与 `LyricsOverlay.tsx`。
  - **P2 · 封面取色 + 专辑列表礼仪 + 主界面打磨**：
    - `src/lib/coverPalette.ts` 移植 YesPlayMusic 4096 桶 `chroma²` 主色提取（含 `<4%` 黑白封面灰度降级与 `±18°` 色相二次均值）及 `solveGlassColor` 最小透明度求解，经本地 `/cover` 代理为 `AlbumView`/`PlaylistView`/`ArtistView` 提供真实封面色 Hero 环境光。
    - `src/components/TrackList.tsx` 新增 `variant="album"`（去每行重复小封面，左列静息序号/播放中玫瑰红音浪/悬停 Apple Music 播放三角）；`AlbumView.tsx` 接入专辑模式并补齐发行日期、总时长与版权落款（零 `·` 分隔符）。
    - `useUiStore.ts` + `TitleBar.tsx` + `App.tsx` + 三大详情页实现滚过 Hero 后顶栏液态玻璃胶囊动态展示「迷你封面 + 标题 + 一键播放」；`DiscoverView.tsx` 与 `ArtistView.tsx` 卡片封面统一套用 `.am-cover-hairline` 并改为左下角一键播放圆钮（直播不跳页）；`Sidebar.tsx` + `usePlayerStore.ts` 支持创建的歌单/收藏的歌单点击折叠与正在播放来源歌单迷你音浪指示；详情页补齐骨架屏。
- **UI 实测细节修复（滚动条 / 播控间距 / 音质弹层 / 设置页 / 搜索框）**：
  - `src/index.css`、`App.tsx`、`Sidebar.tsx`、`QueueDrawer.tsx`：移除 Windows 原生带箭头 `scrollbar-width: thin`，改用无箭头按需悬停显现的圆润胶囊滚动条；主工作区轨道上下内缩至 `58px–104px`（严格避开顶栏与底部播放岛），侧边栏/抽屉/设置弹窗均内缩至滚动内容区内部。
  - `src/components/PlayerBar.tsx`：底栏高度微调至 `80px`、居中 LCD 舱 `64px`、封面 `48px`，移除 `PlayerScrubber` 负上边距，拉开歌手名与进度条间距。
  - 新增 `src/components/AudioQualityPopover.tsx`（Portal 锚定防裁剪），接入 `PlayerBar.tsx` 与 `LyricsOverlay.tsx` 音质徽标，点击直接弹出原地音质切换菜单不再跳转设置；重写 `src/components/SettingsDialog.tsx` 为固定顶栏 + Apple 胶囊开关（`AmSwitch`）+ 2×2 音质卡片 + 缓存进度条与分段胶囊上限。
  - `src/index.css` 将全局 `:focus-visible` 规则归入 `@layer base` 并为 `Sidebar.tsx` 搜索 `<input>` 添加 `.am-no-focus-ring`，消除聚焦时搜索胶囊内部出现的红色矩形框。
  - `src/components/QueueDrawer.tsx` 新增向上收起/展开交互；`src/components/views/DiscoverView.tsx` 移除「为你推荐的歌单」改为多列「为你推荐的歌曲」网格；`src/components/Sidebar.tsx` 放大歌单封面至 `36×36px`。
  - `src/components/Sidebar.tsx`、`src/store/useUiStore.ts`、`src/App.tsx`、`src/components/TitleBar.tsx`：移除左侧导航栏顶部的品牌图标与名称，新增向上收起/展开交互（点击搜索框右侧箭头或 `Ctrl+B` 平滑向上卷起为与顶栏齐平的 `34px` 液态玻璃胶囊，含展开与快捷搜索键；主内容区自动全宽展开，顶栏自动避让）。
  - `src/components/LiquidGlass.tsx` 与 `src/components/Sidebar.tsx`：修复侧边栏收起/展开切换 `variant` 时残留内联尺寸导致左上角胶囊残影的 Bug，并重新完成 Windows Release 正式打包（`pnpm tauri build`），生成 NSIS 安装包（`2.24 MiB`）、MSI 安装包（`2.93 MiB`）及独立可执行文件 `music-lite.exe`。
- **播控与队列交互修复（本轮追加）**：
  - 新增 `.am-transport-btn` 统一播控反馈：播放/暂停、上一首/下一首、随机/循环等按钮悬停与键盘聚焦时只做缩放提亮，移除圆形悬停底板和焦点 outline，不再出现任何外圈框。
  - 新增 `src-tauri/src/taskbar.rs` 与 `icons/taskbar/*.ico`：在 Windows 任务栏缩略图工具栏中加入「上一首 / 播放暂停 / 下一首」三个原生按钮，点击通过已有 `tray:*` 事件驱动播放器；播放状态变化时中间按钮图标与提示在播放/暂停之间同步，另有 2 秒兜底对齐，避免任务栏预览缓存旧图标。`Cargo.toml` 增加 Windows 版 `windows` crate 依赖。
  - `QueueDrawer.tsx` 与 `LyricsOverlay.tsx` 的待播清单改为一条完整队列：歌曲结束后只把当前高亮下标前移，上一首继续留在原位置；抽屉/歌词队列打开或切歌时自动把当前项滚到视野中央。
- **视觉收口（2026-12-10 追加）**：
  - `Sidebar.tsx` 移除搜索胶囊的 `focus-within` 玫瑰红 ring，点击搜索不再出现红框；`SettingsDialog.tsx` 与侧栏账号区删除 VIP/SVIP/普通用户文案，只保留昵称。
  - 侧栏选中态 token 改为中性灰填充 + 透明描边（保留红色文字），不再出现红色选中框。
  - 新增 `RouteAmbient.tsx`、`hooks/useRouteAmbient.ts` 与 `useUiStore.routeAmbient`：歌单/专辑/艺人/每日推荐把封面色环境光提升为整窗一层，侧栏、8px 间隙与主内容共用背景；存在 route ambient 时不再叠加当前歌曲的侧栏光晕，消除歌单页竖向色块割裂。
- **应用图标重绘与替换（2026-12-11 追加）**：
  - 彻底弃用旧版锯齿感 Apple Music 红底白音符图标，改用「银面黑箱 + 金属格栅吉他音箱」实体渲染母版；经像素轮廓精确去底（零白边、93% 任务栏占比、小尺寸轻锐化）替换 `src-tauri/icons/` 全套 `32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.png` 及 7 档分辨率 `icon.ico`（16/24/32/48/64/128/256px），保留 `icons/taskbar/*.ico` 播控小图标不变；同步在 `src-tauri/build.rs` 增加 `cargo:rerun-if-changed=icons`，修复仅替换图标时 Cargo 复用旧 `resource.lib` 导致 `.exe` 图标不更新的坑。
- **沉浸播放页动态背景防抽搐优化与开关（2026-12-11 追加）**：
  - 排查 AMLL `MeshGradientRenderer` 源码定位「抽搐」根因：`onRedraw` 未实际使用 `smoothedVolume`，直接把 `setLowFreqVolume` 传入 `(uTime + volume) * 2`、`1 - volume * 2` 和 `alpha`，导致每次低频鼓点都会触发来回旋转拉扯、20% UV 缩放抖动与透明度频闪；叠加 `flowSpeed = 2` 过快、`fps = 30` 跨刷新率取模跳帧以及恢复时 `frameDelta` 未限幅问题。
  - 优化 `src/components/FluidMeshBackdrop.tsx` 并移除 `src/hooks/useAudioEngine.ts` 不再需要的 `AudioContext`/`AnalyserNode` 低频采样链路：将 `lowFreqVolume` 固定为 `0`，流速调至平滑可见的 Apple Music 漂移（播放 `3.2` / 暂停 `0.8`），`fps = 75` + `renderScale = 0.45` 对齐 60/120/144/240Hz 整数分频消除掉帧抖动，显式设画布 `position: relative; z-index: 0` 并在首帧就绪后淡出兜底图，恢复/切回前台时通过 `setStaticMode(...)` 重置内部帧时钟避免跳帧；静态模式由用户「动态背景」开关直接控制，关闭时通过 `setStaticMode(true)` + `flowSpeed = 0` 完成 500ms 切歌淡入后自动停帧（0% GPU）。
  - 修复 `src/components/SettingsDialog.tsx` 中 `AmSwitch` 圆点因 `<button>` 默认垂直居中再叠加 `translate3d(..., 2px, 0)` 导致下沉贴底的偏移问题，改为 `absolute top-[2px] left-[2px]` + 纯水平 `translate3d(18px, 0, 0)`。
  - 新增 `dynamicBackground` 持久化设置（`src-tauri/src/storage.rs`、`src/types/music.ts`、`src/store/useUiStore.ts`，默认 `true`），在 `src/components/LyricsOverlay.tsx` 底部悬浮胶囊接入「动态」快捷开关（歌词/待播/唱片三视图常驻，配套 `AmDynamicBgIcon`），并在 `src/components/SettingsDialog.tsx`「外观与玻璃质感」区域同步接入「播放页动态背景」开关。
- **网易云听歌记录与听歌时长同步（2026-12-11 追加）**：
  - `src-tauri/src/ncm/mod.rs` 新增 `report_play`：用真实播放秒数向 `https://clientlog.music.163.com/eapi/feedback/weblog` 先发 `startplay`、再发 `play`，`time` 为实际收听秒数，`end` 按播完/切歌/退出分别传 `playend`/`ui`/`interrupt`；不复刻旧项目的 61 秒循环刷量。
  - `listen_stats` 读取 `listen_data_total`（累计秒）、`listen_data_realtime_report`（本周/今日分钟）与 `user_detail.listenSongs`；新增 `ncm_listen_stats` / `ncm_report_play` Tauri 命令。
  - `src/hooks/useAudioEngine.ts` 新增播放会话累计：仅在真实播放时按 `timeupdate` 增量累计，切歌、播完、窗口卸载时结算；有效阈值 `min(60s, max(20s, 时长 50%))`，过短或无效播放不上报。
  - `src/components/SettingsDialog.tsx` 新增「网易云听歌足迹」卡片，展示累计时长、本周时长、今日时长与累计听歌量，并支持手动刷新。
- **搜索补歌手结果（2026-12-11 追加）**：
  - `src-tauri/src/ncm/mod.rs` 的 `search` 从只查单曲/歌单扩展为并行查询 `type=1` 单曲、`type=100` 歌手、`type=1000` 歌单；`SearchResult` 新增 `artists`/`totalArtists`，解析歌手头像、别名/译名、专辑数与单曲数。
  - `src/components/views/SearchView.tsx` 顶部标签改为「单曲 / 歌手 / 歌单」，歌手以圆形头像卡片展示，点击直接进入 `ArtistView`；无头像时使用渐变首字母占位。

## 已验证
- `pnpm build`（`tsc && vite build`）：P0/P1/P2 全三阶段落地后零错误通过（3.58s）；全站检索确认 0 处 UI `·` 分隔符、0 处 `hover:underline`、0 处嵌套 `backdrop-blur`。
- `cargo test`（`src-tauri`）：新增 `/cover` 路由与域名白名单校验后 4/4 单元测试通过（含 `test_cover_url_allowlist`），零警告。
- `cargo test --lib -- --ignored live_qr_and_search`：针对真实 `music.163.com` 线上实测通过（0.75s），确认 `eapi` 二维码生成、`eapi` 搜索（`/api/cloudsearch/pc`）、`eapi` 歌词拉取、`artist_detail`（艺人详情+热门歌曲+专辑列表）与 `album_detail`（专辑详情+曲目）均正常工作。
- `pnpm tauri build`：完整编译 Release（LTO 优化）并成功产出 Windows 安装包与单文件程序：
  - `src-tauri/target/release/bundle/nsis/Music Lite_0.1.0_x64-setup.exe`（2.24 MiB）
  - `src-tauri/target/release/bundle/msi/Music Lite_0.1.0_x64_en-US.msi`（2.93 MiB）
  - `src-tauri/target/release/music-lite.exe`
- 本轮播控/队列/任务栏修复后：`pnpm build`、`cargo check`、`pnpm tauri build` 全部通过；真实账号窗口确认播控按钮悬停无外框且放大，待播清单切歌后上一首仍可见、当前高亮只前进一行。
- 本轮视觉收口后：`pnpm build` 通过；`?preview=1` 浏览器实测搜索聚焦 `box-shadow: none`、选中歌单为 `rgba(255,255,255,0.12)` 中性底且边框透明、账号区无会员文案，每日推荐页背景跨侧栏连续无竖向色块断层。
- 视觉收口后已执行 `pnpm tauri build --no-bundle`（Release，1m30s）并重启 `src-tauri/target/release/music-lite.exe`；真实账号打开 MINE 歌单确认选中项为中性灰、账号区仅昵称、背景从侧栏后方连续铺到主内容，无蓝棕竖向割裂。
- Windows 任务栏缩略图工具栏实测通过：悬停任务栏 Music Lite 图标可见三个播控按钮；点「下一首」使 `playback.json` 的 `currentIndex` 从 3 前进到 4，点「播放/暂停」在播放与暂停间切换且中间按钮图标同步变化；冷启动后从暂停点播放，图标也在 2 秒内切换为暂停。
- 本轮更换吉他音箱图标后：核验深/浅底板 16px–256px 抠图边缘零白边（边界亮度上限 100），补齐 `build.rs` 监听并清理旧 `resource.lib` 后重新跑通 `pnpm tauri build --no-bundle`（Release，1m29s）；实测直接从新版 `src-tauri/target/release/music-lite.exe`（`resource.lib` 126,812 B）提取 PE 内嵌图标确认为新吉他音箱，并已拉起运行。
- 本轮沉浸播放页动态背景修复与开关落地后：`pnpm build`（4.65s）、`cargo test --lib`（4/4 通过）及 `pnpm tauri build --no-bundle`（Release，2m00s）全部通过并已重启新版 `music-lite.exe`；`http://localhost:1420/?preview=1` 浏览器实测确认 WebGL 渐变平滑无抽搐/无黑屏，底栏「动态」按钮（三视图均对齐）与设置页「播放页动态背景」双向同步正常，零控制台报错。
- Rust 工具链（`rustc 1.100.1` / `cargo 1.100.1` + VS 2022 MSVC + WebView2 `158.0.4370.61`）已在本机完整跑通 Tauri v2 编译。
- 本轮听歌记录同步：`cargo test` 7 项通过（1 项线上测试忽略）、`pnpm build` 通过、`pnpm tauri build --no-bundle` Release 通过；真实账号实测 `report_play` 返回 `accepted=true`、`startplayCode=200`、`playCode=200`，`record_recent_song` 顶部出现目标歌曲且 `multiTerminalInfo.os=osx`；播放约 5 分半后网易云“今日收听”从 0 变为 5 分钟、本周时长同步增加，设置页卡片可读到累计/本周/今日/累计听歌量。
- 歌手搜索：真实账号调用 `search("Pink Floyd", 5, 0)` 返回 5 首单曲、12 个歌手卡片（`totalArtists=19`）和 12 个歌单；`Pink Floyd` 卡片显示中文译名“平克·弗洛伊德”、248 张专辑、2971 首单曲，点击进入 `ArtistView` 的路由已接好。

## 未验证 / 待确认
- 需使用用户本人的网易云 SVIP 账号启动 `pnpm tauri dev` 实测完整交互链路：扫码/Cookie 登录、个人歌单与日推拉取、无损（FLAC）/ Hi-Res 音频通过本地 Range 代理播放与进度拖拽、二次播放磁盘缓存命中、红心/收藏歌单写回、点 X 缩托盘与托盘右键切歌，以及实际内存占用表现。
- 若遇到登录后的部分接口（如 `daily_songs` / `personal_fm` / `like_song`）返回非 200 风控码，需按实际返回码微调对应接口的 `eapi`/`weapi` 路由或 header 参数。
- Windows Explorer 重启后任务栏缩略图按钮是否自动恢复尚未验证；当前实现依赖窗口子类与 `ITaskbarList3`，如遇到 Explorer 崩溃重启可能需要重启 Music Lite。
- 网易云 `listen_data_total.totalDuration` 的累计总时长存在聚合延迟：实测今日/本周时长已即时增加，但累计总时长暂未变化；需继续观察其刷新周期。
- 播放记录只在切歌、播完或窗口卸载时结算；暂停后直接通过托盘退出可能来不及上报最后一次会话，后续可考虑增加暂停阈值结算。
- 歌手搜索结果的接口与点击路由已接好并通过真实接口验证，但新版「歌手」标签的最终视觉效果未做真机截图复核。

## 已知问题与坑
- **界面文案与交互硬约束**：界面 UI 中**禁止出现任何 `·` 符号**（歌曲名称、歌手名、专辑名等原始数据豁免）；进度条/音量条不显示小圆点；艺人/专辑等链接悬浮仅高亮不加下划线；艺人页不做 MV 与相似歌手；空白区屏蔽浏览器默认右键菜单。后续 UI 大改时请继续遵守。
- **搜索风控坑（已修复）**：网易云匿名调用旧版 `/weapi/cloudsearch/get/web` 会返回错误码 `50000005`，已改为 `/api/cloudsearch/pc`（`eapi` 加密）并通过实测。
- **听歌上报路径坑**：`clientlogusf.music.163.com/weapi/feedback/weblog` 在当前账号上返回 200 但不写最近播放；有效路径是 `clientlog.music.163.com/eapi/feedback/weblog`（Cookie/Header 需 `os=osx`、`appver=3.1.10.5100`）。
- **时长单位坑**：`listen_data_total.data.totalDuration` 是秒；`listen_data_realtime_report.listenTimeDistributionBlock.playDuration` 与 `durationDetails[].duration` 是分钟，不能直接当秒显示。
- **pnpm v12 配置**：pnpm v12 不再读取 `package.json` 中的 `pnpm.onlyBuiltDependencies`，须使用根目录 `pnpm-workspace.yaml` 的 `allowBuilds: { esbuild: true }`。
- **已配置国内 Cargo/Rustup 镜像**（USTC，`C:\Users\uu03\.cargo\config.toml` 与用户环境变量 `RUSTUP_DIST_SERVER` / `RUSTUP_UPDATE_ROOT`），C 盘如吃紧可设 `CARGO_TARGET_DIR` 到 E 盘。

## 下一步
1. 后续只构建独立 exe：运行 `pnpm tauri build --no-bundle`，产物为 `src-tauri/target/release/music-lite.exe`；用户明确不需要 NSIS/MSI 安装包。
2. 如后续需要新增功能（如网易云动态视频封面、自定义全局快捷键），可开新阶段继续迭代。
3. 继续观察网易云累计总时长刷新周期；如需要更强的退出兜底，可在暂停超过阈值时补一次结算，但需避免同一首歌重复计数。
