# HANDOFF-1
Phase: 1
Status: in-progress
Updated: 2026-12-10 17:10 +08:00
Updated-by: Antigravity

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

## 已验证
- `pnpm build`（`tsc && vite build`）：零 TypeScript 错误通过，生产包仅 `38.8 kB` CSS（`7.8 kB` gzip）+ `334.4 kB` JS（`96.3 kB` gzip）。
- `cargo test`（`src-tauri`）：3/3 单元测试通过（`weapi`、`eapi`、`parse_byte_range`），零警告。
- `cargo test --lib -- --ignored live_qr_and_search`：针对真实 `music.163.com` 线上实测通过（0.68s），确认 `weapi` 二维码生成、`eapi` 搜索（`/api/cloudsearch/pc`）与 `eapi` 歌词拉取均正常工作。
- `cargo build`（`src-tauri`）：完成 Windows 桌面可执行文件 `music-lite.exe` 完整编译链接。
- Rust 工具链（`rustc 1.100.1` / `cargo 1.100.1` + VS 2022 MSVC + WebView2 `158.0.4370.61`）已在本机完整跑通 Tauri v2 编译。

## 未验证 / 待确认
- 需使用用户本人的网易云 SVIP 账号启动 `pnpm tauri dev` 实测完整交互链路：扫码/Cookie 登录、个人歌单与日推拉取、无损（FLAC）/ Hi-Res 音频通过本地 Range 代理播放与进度拖拽、二次播放磁盘缓存命中、红心/收藏歌单写回、点 X 缩托盘与托盘右键切歌，以及实际内存占用表现。
- 若遇到登录后的部分接口（如 `daily_songs` / `personal_fm` / `like_song`）返回非 200 风控码，需按实际返回码微调对应接口的 `eapi`/`weapi` 路由或 header 参数。

## 已知问题与坑
- **搜索风控坑（已修复）**：网易云匿名调用旧版 `/weapi/cloudsearch/get/web` 会返回错误码 `50000005`，已改为 `/api/cloudsearch/pc`（`eapi` 加密）并通过实测。
- **pnpm v12 配置**：pnpm v12 不再读取 `package.json` 中的 `pnpm.onlyBuiltDependencies`，须使用根目录 `pnpm-workspace.yaml` 的 `allowBuilds: { esbuild: true }`。
- **已配置国内 Cargo/Rustup 镜像**（USTC，`C:\Users\uu03\.cargo\config.toml` 与用户环境变量 `RUSTUP_DIST_SERVER` / `RUSTUP_UPDATE_ROOT`），C 盘如吃紧可设 `CARGO_TARGET_DIR` 到 E 盘。

## 下一步
1. 在 `e:\music-lite` 运行 `pnpm tauri dev` 启动桌面窗口，用真实网易云 SVIP 账号扫码登录，验证日推、歌单、私人 FM、无损/Hi-Res 播放、歌词同步、红心/收藏写回、缓存统计与托盘控制。
2. 观察任务管理器中的实际内存与 CPU 占用，按实际体验微调 Apple Music UI 细节（间距、暗色对比度、长歌单滚动性能等）。
3. 验收无误后运行 `pnpm tauri build` 打出 Windows 安装包（NSIS / MSI）或单文件分发版。
