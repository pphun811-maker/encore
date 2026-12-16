# HANDOFF-4
Phase: 4
Status: in-progress
Updated: 2026-12-17 03:25 +08:00
Updated-by: Codex (GPT-5.2)

> **本文件是压缩版**：`HANDOFF-3-archived.md`（Phase 3 全文，117KB/270 行）已按用户要求归档，内容逐字节未改。
> 「护栏」章节从归档文件**逐字复制**，未做任何删改；其余章节为压缩重写，只保留当前有效结论。
> 细节（逐条改动记录、完整实测数据、已证伪的完整推导）请回查归档文件对应日期条目。

## 项目一句话
**Encore**（原 Music Lite）是面向 Windows 个人日常使用的轻量桌面音乐播放器：Tauri 2 + React 19 + TypeScript + Tailwind 4 + Rust，支持本地无损音乐库与网易云在线播放，视觉走 Apple Music 液态玻璃风格，并要求低资源占用（待机 GPU/CPU 归零、千首歌单滚动不掉帧）。

## 当前阶段目标
Phase 4 = Phase 3 的**压缩续作**，目标不变：以「收尾 + 守护栏」为主，不再对玻璃引擎做结构性大改；所有改动必须先过本文件「护栏」章节，再动代码。
本阶段额外目标：把交接文档本身压到可读体积（<300 行 / 远小于 50KB），历史细节改走索引查阅。

## 文档与代码地图
- **护栏总纲（先读）**：`docs/2026-12-14/encore finale.md` —— Backdrop Root 七禁令、P0/P1/P2 加固方案、验收清单、已证伪死胡同。本文件「护栏」章节是它的可执行摘要。
- **真无缝原生音频引擎指导**：`docs/2026-12-15/gapless_native_audio_guide_finale.md`（选型、架构协议、Phase A–E 实施与验收计划）。
- **视觉参考**：`docs/2026-12-11/apple-music-reference-guide.md`。
- **专题研究**：`docs/2026-12-15/phase-c1-c3-prompts.md`、`docs/2026-12-17/album-wall-design-research.md`、`docs/2026-12-17/ncm-album-sync-research.md`。
- **玻璃引擎**：`src/components/LiquidGlass.tsx`、`src/lib/liquid-glass.js`、`src/lib/liquid-glass.d.ts`、`src/index.css`。
- **玻璃护栏与同步**：`src/lib/devGlassGuard.ts`（DEV-only 巡检）、`src/lib/glassResync.ts`（`am:glass-resync` 事件）。
- **动效系统**：`src/lib/motion.ts`、`src/hooks/useAnimatedPresence.ts`、`src/hooks/useDialogTransition.ts`、`src/lib/useFlipReorder.ts`、`src/hooks/useLongPressReorder.ts`。
- **主界面**：`src/App.tsx`、`src/components/{Sidebar,TitleBar,PlayerBar,QueueDrawer,TrackContextMenu,AmContextMenu,CoverStage,LyricsOverlay,Toast,ConfirmPrompt,SettingsDialog,GlassCloseButton,PlaylistInfoDialog,AddToPlaylistDialog}.tsx`、`src/components/views/*`。
- **动态背景与 BPM**：`src/components/FluidMeshBackdrop.tsx`、`src/components/DynamicBgPopover.tsx`、`src/lib/customBgRenderers.ts`、`src/lib/audioTempo.ts`、`src-tauri/src/bpm.rs`。
- **状态与持久化**：`src/store/useUiStore.ts`、`src/store/useAlbumWallStore.ts`、`src/types/music.ts`、`src-tauri/src/storage.rs`。
- **本地音乐**：`src-tauri/src/local/mod.rs`、`src-tauri/src/audio_proxy/mod.rs`（`/local/{track_id}`、`/local-cover/{track_id}`）。
- **原生音频引擎**：`src-tauri/src/audio_engine/{mod,types,spsc,mp4_gapless,decoder,resampler,source,wasapi_out,dsp_meter,karaoke_mixer}.rs`、`src-tauri/src/smtc.rs`、`src-tauri/examples/gapless_smoke.rs`。
- **AI 伴奏**：`src-tauri/src/karaoke/{mod,runtime,mdx}.rs`、`src/lib/karaokeEngine.ts`。
- **播放与上报**：`src/hooks/useAudioEngine.ts`、`src/hooks/useWindowActivity.ts`、`src/hooks/useAmllLyricDriver.ts`、`src-tauri/src/ncm/mod.rs`、`src-tauri/src/lib.rs`。
- **专辑墙**：`src/components/views/AlbumWallView.tsx`、`src/components/{AlbumContextMenu,ManageNcmAlbumsDialog,RenameAlbumDialog}.tsx`、`src/lib/albumWall.ts`、`src/store/useAlbumWallStore.ts`。
- **国际化**：`src/i18n/index.ts`、`src/i18n/locales/{zh-CN,en}.ts`。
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

## 历史信息索引（查细节从这里进，不要凭记忆改）
Phase 3 的逐条改动记录、完整实测数据、已证伪推导**都在归档文件里**，本文件只留当前有效结论。需要细节时按下面的索引定位，不要通读归档全文：

| 想查什么 | 去哪里查 |
|---|---|
| Phase 3 全文（117KB/270 行，2026-12-10~12-17 逐条记录） | `HANDOFF-3-archived.md` |
| Phase 2 全文（123KB） | `HANDOFF-2-archived.md` |
| Phase 1（32KB） | `HANDOFF-1.md` |
| 玻璃护栏总纲、验收清单、已证伪死胡同 | `docs/2026-12-14/encore finale.md` |
| 原生音频引擎 Phase A–E 设计与验收标准 | `docs/2026-12-15/gapless_native_audio_guide_finale.md` |
| 专辑墙设计与网易云专辑同步调研 | `docs/2026-12-17/album-wall-design-research.md`、`docs/2026-12-17/ncm-album-sync-research.md` |

**按主题定位归档条目**（`HANDOFF-3-archived.md` 的「本轮完成」按日期倒序排列，最新在最前）：
- 专辑墙（4 条，2026-12-17）→ 归档「本轮完成」最前面 4 条；对应提交 `aaefb42` / `8ef9d59` / `b929767`。
- 歌词/GPU 优化（2 条，2026-12-15）→ `useAmllLyricDriver.ts` 相关；提交 `a80497e`。
- 原生音频引擎 Phase A–E（多条，2026-12-15）→ 归档内按 Phase A/B/C/C1–C3/D/E 顺序的条目。
- 伴奏/AI 分离（多条，2026-12-14~15）→ 模型选型、缓存目录、双策略、胶囊形态。
- 歌单弹窗/收藏/封面/右键/排序（多条，2026-12-15）→ 归档中间段落，含**真实接口未联调**的说明。
- 拖动浮层/层级/待播列表（多条，2026-12-15）→ 含两条**互相矛盾的 `backdrop-filter` 结论**，以本文件「已知问题与坑」为准。
- 玻璃三批加固、性能模式、Dock/i18n/布局（2026-12-13~14）→ 提交 `8f16c42` / `dc77914` / `89ec550` / `ad196be`。

**关键提交索引**（均已核验可达）：`aaefb42` `8ef9d59` `b929767`（专辑墙）、`a80497e`（歌词 GPU）、`0613151`（伴奏与歌单排序）、`810f46a`（原生音频引擎）、`8f16c42`（玻璃加固）、`dc77914`（性能模式）、`89ec550` `ad196be`（moment 合并）、`0cc854a`（抽屉玻璃修复，滚动性能 A/B 的对照基线）。
**分支与远端**：远端 `origin` = `https://github.com/pphun811-maker/encore.git`；`main` 已与 `origin/main` 一致（HEAD `b929767`）；协作者分支 `moment`；备份分支 `backup/{main,moment,autumnlake}-20261215`。

## 本轮完成（Phase 4 起点）
- **交接文档压缩与归档（2026-12-17，仅文档）**：
  ① 按用户要求将 `HANDOFF-3.md` 改名为 `HANDOFF-3-archived.md`（内容逐字节未改，SHA256 `B8C95C65…DF08A`，119,764 字节）。AGENTS.md §1 规定文件名含 `archive` 的不参与「最高编号」竞争，因此 `HANDOFF-4.md` 成为唯一现行交接。
  ② 新建 `HANDOFF-4.md`：「护栏」章节（归档文件第 28–94 行）用脚本**逐字注入并校验一致**，其余章节压缩重写。
  ③ 压缩过程中核验并修正了 HANDOFF-3 中已过期的信息（见下方「已知问题与坑」的「归档前的过期信息」）。
  ④ 未改动任何业务代码、未构建、已推送。

## 已验证
- **交接归档一致性**：改名后 `HANDOFF-3-archived.md` 与原文件哈希一致（内容未改）；HANDOFF-4 的护栏段与归档第 28–94 行逐字相同（脚本比对 `True`）。
- **现状核验（本轮只读核对，未改代码）**：
  - `main` 与 `origin/main` 同为 `b929767`，工作区干净。
  - 文档地图所列 61 个源码路径全部存在。
  - 关键提交 24 个全部可达。
  - 现行常量与归档记载一致：`MAP_AREA_BUDGET = 74_000`、`AudioLevel = standard|exhigh|lossless|hires`、`--app-window-radius: 28px`、`--bg-segment-active`、性能模式 localStorage 键 `encore:gaussian-glass`、侧栏展开 `256px`/收起 `112px`、译/音透明度 `0.35`。
- **沿用自 Phase 3 的已验证结论（未在本轮重测）**：
  - 原生音频引擎 Phase A–E 已实机全量验收通过（12 项），Release 产物曾验收 `encore.exe` 9,012,736 字节。
  - 后台待机 GPU/CPU 归零；前台沉浸歌词优化后 GPU 3D 均值 7.0%、renderer CPU 均值 15.1%（较优化前 -74%）。
  - 滚动性能（150%/165Hz/1237 行）：播放栏绘制 451ms → 210ms，掉帧 5% → 0%。
  - 本地音乐 35 首样本扫描/标签正常；BPM 8/8 检出；听歌上报被网易云接受（本地歌曲跳过）。
  - 伴奏双策略基准（RTX 4070 DirectML）：标准 5.5s / 高精度 9.86s（3 分 29 秒曲目），命中缓存约 50ms 秒切。
- **当前 Release 产物（本轮只读查看，未重跑构建）**：`src-tauri/target/release/encore.exe` 9,284,608 字节，mtime 2026-12-17 03:11，SHA256 `7F73545C…70C59`。
- **User**：本轮修改已推送。

## 未验证 / 待确认
- **专辑墙未做 Release 实机验收**：4 条改动（专辑墙本体、细节迭代、二次迭代、拖动排序）记录为「Debug 运行中/未打包」；提交虽已推送，但**未在 Release exe 上验收**，也未在 Tauri 实机确认拖拽 60FPS、12 档密度缩放与本地/网易云勾选持久化。
- **歌单写操作真实接口仍未联调**：创建/改名/删除/收藏/封面上传（`/weapi/playlist/create|update|remove|subscribe`、`/weapi/batch`、`/weapi/playlist/cover/update`）均未在真实登录态下调用过；需确认返回 code、`remove` 的 `ids` 格式、封面 `imgSize` 字段，以及上传后 `ncmUserPlaylists` 是否立即返回新 `coverImgUrl`。
- **拖动浮层模糊结论矛盾**：归档里 2026-12-15 有两条相反记录（一条称拖动中 `backdrop-filter` **不渲染**、一条称是 `--disable-gpu` 造成的**假阴性**）。当前代码 `useLongPressReorder.ts` 仍挂 `blur(18px) saturate(150%)`，`TrackList.liftRow` 则是纯色底无模糊。**真机 WebView2 下未复核**，改动前先实机确认。
- **性能模式（高斯模糊玻璃）未在真实 WebView2/Release 验收**：仅浏览器预览通过；滚动未做 `Tracing.start` + 真实 `mouseWheel` A/B；右键菜单/Toast/ConfirmPrompt/登录/收藏弹窗未逐个打开；沉浸页未实机确认。
- **加固批次还缺三项**：跨屏 DPI 切换、系统「减弱动态效果」实跑、滚动性能与加固前（`0cc854a`）同页交替 A/B。
- **待播/歌单拖动卡顿只分析未改**：400 行压力预览实测跨行时整表重渲染 + 同步布局是主因（每次 50–100ms 长任务）；优化方向（拖动期间不重渲染、`placeSlot` 只改变化行）**待用户批准**。
- **其它长尾**：上报时机（切歌/暂停 60s）未在真实 UI 验证；ALAC 首播转码等待、多声道 m4a、加密 MP4、网络盘断连重扫未验证；滚动性能只在 150%/165Hz/RTX 4070 测过，2408 首超大歌单未重测；`MAP_AREA_BUDGET` 在 200% 缩放是否仍不可见未验证；`devGlassGuard` 在沉浸页/登录弹窗/本地音乐页是否误报未走查；`useFlipReorder` 的队列增删分支未单独构造用例。

## 已知问题与坑
- **归档前的过期信息（Phase 4 已核验修正，勿回退）**：
  - docs 路径已移动：`docs/encore finale.md` → `docs/2026-12-14/encore finale.md`；`docs/gapless_native_audio_guide_finale.md` → `docs/2026-12-15/`；`docs/apple-music-reference-guide.md` → `docs/2026-12-11/`；`docs/gapless-native-audio-guide.md` **已不存在**。
  - `useFlipReorder` 实际在 `src/lib/useFlipReorder.ts`（不是 `src/hooks/`）。
  - 专辑墙三条提交**已推送**（`main` = `origin/main` = `b929767`），归档里「已提交未推送」的状态已过时。
  - 本地 m4a **不再全部转码**：`local/mod.rs::needs_transcode_for` 只对非 AAC 的 m4a/mp4（ALAC 等）走 Symphonia WAV 桥，AAC 直出；归档「当前所有 m4a 都转码」已过时。
  - 便携包 `src-tauri/target/portable/Encore-0.1.0-win64-portable.zip` 当前**不存在**（一次性产物，已清理）。
  - 伴奏缓存默认目录为**可执行文件旁的 `karaoke-cache`**（`karaoke::runtime::current_karaoke_cache_dir`），与模型目录、`%APPDATA%` 歌曲缓存解耦；归档中「伴奏缓存迁入模型目录」的中间态已被后续改动取代。
- **AGENTS.md 与注入版本措辞不同**：磁盘上的 `AGENTS.md`（109 行）为英文正文 + 中文 §5 UI 标准；用户消息里的中文译本含「护栏要保留」等额外表述。**以磁盘文件为准**，且严禁修改它。
- **代码与交接冲突时一律以当前代码为准**（`docs/2026-12-14/encore finale.md` 第五条纪律）；旧交接里的旧数值不要当现状。
- **`AudioLevel` 文档与代码有历史差异**：`docs/2026-12-15/gapless_native_audio_guide_finale.md` 注释列了 `"higher"`，代码实际只有 `standard|exhigh|lossless|hires`；若要加必须先统一类型、存储与后端契约。
- **ALAC 转码缓存很大**：19 个样本全转 24-bit WAV 约 2.87GB，沿用 `audio-cache` 的 LRU 上限（用户当前设 5GB），清空后需重转。
- **Symphonia 不提供 ALAC 位深**：`bits_per_sample` 对 ALAC 常为 `None`，必须用 Lofty 索引的 `bitDepth` 决定 16/24-bit；不要把 MP4 `stsd` 的 `sample_size` 当有效位深。
- **内嵌 `©lyr` 无时间轴**：不能当同步歌词，必须优先 sidecar lrc。
- **`resolvePlaySource` 只区分私人 FM 与歌单**：专辑/艺人/每日推荐统一上报 `source="list"`，可能影响网易云来源归类。
- **滚动成本结论**：贵的是播放栏 SVG 滤镜的逐块像素合成与镜面高光（约占剩余绘制耗时一半），不是列表；`feDisplacementMap` 的 Skia 实现机制尚未确认，目前只有「成本与贴图像素数成正比」这一条可靠。
- **AMLL 内部字段依赖**：`useLyricAutoAlign` 读取 `@applemusic-like-lyrics/core 0.7.2` 内部状态，升级 AMLL 后必须复验歌词自动归位。
- **测量方法坑**：同配置不同时间结果会漂移，必须把对照版本在同一页面交替测量；165Hz 下每帧预算约 6.06ms（不是 16.67ms）；按 trace 的 `thread_name` 识别 `CrRendererMain` / `Compositor` / `CrGpuMain`；热更新会换 filter id，脚本要从当前 `backdrop-filter` 里读；实验脚本收尾必须把原始 `backdrop-filter` 写回，否则玻璃静默失效、看起来像「变流畅了」。
- **拖动浮层层级坑**：`App` 根节点带 Tailwind `isolate`，克隆浮层挂 `document.body` 会成为该堆叠上下文的**兄弟**、压过整个 App（抽屉 `z-40`、沉浸页 `z-50` 都被困在内层）。必须挂到 `[data-app-workspace]` 下（`closest(...) ?? document.body` 兜底），`z-index` 数值才有意义。

## 下一步
1. **专辑墙 Release 实机验收**（Phase 3 遗留的第一优先）：打包后实机确认拖拽重排、12 档密度 `Ctrl+滚轮`、本地/网易云勾选与自定义名称持久化、跨置顶区拖放。
2. **歌单写操作真实接口联调**：在真实登录态下逐个验证创建/改名/删除/收藏/封面上传的回包与权限错误。
3. **性能模式实机收尾**：用 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` 起 Release，在千首歌单上对开/关交替做 `Tracing.start` + 真实 `mouseWheel`，确认无回归；逐个打开右键菜单 / Toast / ConfirmPrompt / 登录 / 收藏弹窗。
4. **补齐加固三项验证**：滚动性能与加固前（`0cc854a`）同页交替 A/B、跨屏 DPI、系统「减弱动态效果」。
5. **拖动卡顿优化（需用户批准后再动）**：队列拖动期间不重渲染、只做 transform/FLIP 或拖动结束再提交；`placeSlot` 只改变化行并用 CSS 变量；起拖/松手避免整表重渲染。
6. **滚动性能剩余空间**：镜面高光是最贵一步（单独去掉可省约 122ms，但外观必须保留）；2408 首超大歌单需实机重测。
7. **实测上报时机**（切歌 / 暂停 60s），对照网易云最近播放与今日时长。
8. **ALAC 首播等待**：若仍嫌长，评估 16-bit 省空间模式。
9. 常规收尾：正常推送代码，只跑 `pnpm tauri build --no-bundle`，不生成安装包、不建 GitHub Release。

## 历史阶段摘要
- **Phase 1**（`HANDOFF-1.md`，未修改，32KB）：网易云登录/歌单/日推/FM/搜索、歌词、音频 Range 代理与 LRU 缓存、Apple Music 液态玻璃界面、托盘与任务栏播控。
- **Phase 2**（`HANDOFF-2-archived.md`，123KB 全文）：本地音乐库与 ALAC 播放、更名 Encore、动态背景与 BPM、玻璃修复与三批加固、moment 合并、界面布局双模式、歌单/歌词/沉浸页多轮打磨。
- **Phase 3**（`HANDOFF-3-archived.md`，117KB 全文）：原生 Rust 采样级真无缝音频引擎 Phase A–E（含 WinRT SMTC、设备热切、原生伴奏混音）、AI 伴奏双策略与缓存治理、歌词/GPU 后台归零优化、歌单弹窗/收藏/封面/排序与拖动浮层打磨、专辑墙功能与拖拽排序。护栏与全部有效结论已由本文件继承。
