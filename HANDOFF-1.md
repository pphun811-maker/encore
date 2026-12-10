# HANDOFF-1
Phase: 1
Status: in-progress
Updated: 2026-12-10 19:36 +08:00
Updated-by: Antigravity (Gemini 4 Neon)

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

## 已验证
- `pnpm build`（`tsc && vite build`）：Liquid Glass 帧率深度优化后零错误通过（2.56s）；全站正则检查确认 0 处 UI `·` 分隔符、0 处 `hover:underline`、0 处 `transition-all`、0 处嵌套 `backdrop-blur`。
- `cargo test`（`src-tauri`）：3/3 单元测试通过（`weapi`、`eapi`、`parse_byte_range`），零警告。
- `cargo test --lib -- --ignored live_qr_and_search`：针对真实 `music.163.com` 线上实测通过（0.75s），确认 `eapi` 二维码生成、`eapi` 搜索（`/api/cloudsearch/pc`）、`eapi` 歌词拉取、`artist_detail`（艺人详情+热门歌曲+专辑列表）与 `album_detail`（专辑详情+曲目）均正常工作。
- `cargo build`（`src-tauri`）：完成 Windows 桌面可执行文件 `music-lite.exe` 完整编译链接。
- Rust 工具链（`rustc 1.100.1` / `cargo 1.100.1` + VS 2022 MSVC + WebView2 `158.0.4370.61`）已在本机完整跑通 Tauri v2 编译。

## 未验证 / 待确认
- 需使用用户本人的网易云 SVIP 账号启动 `pnpm tauri dev` 实测完整交互链路：扫码/Cookie 登录、个人歌单与日推拉取、无损（FLAC）/ Hi-Res 音频通过本地 Range 代理播放与进度拖拽、二次播放磁盘缓存命中、红心/收藏歌单写回、点 X 缩托盘与托盘右键切歌，以及实际内存占用表现。
- 若遇到登录后的部分接口（如 `daily_songs` / `personal_fm` / `like_song`）返回非 200 风控码，需按实际返回码微调对应接口的 `eapi`/`weapi` 路由或 header 参数。

## 已知问题与坑
- **界面文案与交互硬约束**：界面 UI 中**禁止出现任何 `·` 符号**（歌曲名称、歌手名、专辑名等原始数据豁免）；进度条/音量条不显示小圆点；艺人/专辑等链接悬浮仅高亮不加下划线；艺人页不做 MV 与相似歌手；空白区屏蔽浏览器默认右键菜单。后续 UI 大改时请继续遵守。
- **搜索风控坑（已修复）**：网易云匿名调用旧版 `/weapi/cloudsearch/get/web` 会返回错误码 `50000005`，已改为 `/api/cloudsearch/pc`（`eapi` 加密）并通过实测。
- **pnpm v12 配置**：pnpm v12 不再读取 `package.json` 中的 `pnpm.onlyBuiltDependencies`，须使用根目录 `pnpm-workspace.yaml` 的 `allowBuilds: { esbuild: true }`。
- **已配置国内 Cargo/Rustup 镜像**（USTC，`C:\Users\uu03\.cargo\config.toml` 与用户环境变量 `RUSTUP_DIST_SERVER` / `RUSTUP_UPDATE_ROOT`），C 盘如吃紧可设 `CARGO_TARGET_DIR` 到 E 盘。

## 下一步
1. 在 Tauri 客户端（`pnpm tauri dev`）实机验收第 3、4 步全部视觉与交互：横向歌单货架、歌单/专辑/艺人/日推/私人 FM/搜索页、斑马纹 `TrackList` 封面悬停播放、沉浸歌词流光背景（含网易云真实封面 CORS 表现）与弹簧滚动/翻译切换/手动滚轮、液态玻璃右键菜单与待播抽屉；如有细节微调需求再做定向精修。
2. 在 `e:\music-lite` 运行 `pnpm tauri dev` 实测新修复的滑块流畅度、Apple Music 原生按键、点击艺人/专辑跳转，以及任务管理器内存与 CPU 占用。
3. 验收无误后运行 `pnpm tauri build` 打出 Windows 安装包（NSIS / MSI）或单文件分发版。
