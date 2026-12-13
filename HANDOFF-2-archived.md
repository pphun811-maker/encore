# HANDOFF-2
Phase: 2
Status: in-progress
Updated: 2026-12-13 17:26 +08:00
Updated-by: Codex

## 项目一句话
面向 Windows 个人日常使用的轻量桌面音乐播放器 **Encore**（原 Music Lite），支持本地无损音乐库与网易云在线播放，保持 Apple Music 液态玻璃风格与低资源占用。

## 当前阶段目标
完成本地音乐播放能力：递归扫描本地目录、读取标签与封面、关联同名 lrc、支持 m4a（含 Apple Music 下载的 ALAC）播放与进度拖动，并让本地歌曲复用现有队列、歌词页和播放器交互。

## 本轮完成
- **高斯模式边缘对比度加强（2026-12-13 17:12，用户反馈「单纯高斯模糊边界感太轻」，未构建 exe、未提交未推送）**：上一版把 `.lg-body-tint` 的 `box-shadow` 直接置 `none`，面板边界会溶进背后滚动的内容里。现在改成**双层高对比边界**：外圈暗线（与背景分离）+ 内圈亮线（立体感），都是解析式 inset box-shadow，圆角干净、不用 `mask-composite`、不用 SVG、不引入任何 Backdrop Root 因素。
  - **新增主题变量（`src/index.css`）**：`--lg-gaussian-edge-dark` / `--lg-gaussian-edge-bright`，按既有三处主题层（`:root` 映射、`prefers-color-scheme: dark`、`@supports light-dark()`）补齐。浅色 `rgba(0,0,0,0.26)` + `rgba(255,255,255,0.78)`；深色 `rgba(0,0,0,0.62)` + `rgba(255,255,255,0.26)`。线宽跟随 `--am-hairline`（≥2dppx 自动变 0.5px）。
  - **规则（`src/index.css`）**：`.lg-host[data-lg-gaussian="true"] .lg-body-tint { box-shadow: inset 0 0 0 var(--am-hairline) var(--lg-gaussian-edge-dark), inset 0 0 0 calc(var(--am-hairline) * 2) var(--lg-gaussian-edge-bright) }`。仍然只动 `.lg-body-tint`，**不碰 `.lg-body-glass`、不碰滤镜图、不加任何 `!important`**。
  - **未改动**：引擎 `material` 开关、组件 `gaussianGlass` prop、`data-lg-gaussian` 属性、状态与设置面板全部保持上一版；折射/模糊/透明/环境阴影一律不动。
- **全局「高斯模糊玻璃」模式（2026-12-13 16:49，未构建 exe、未提交未推送）**：新增设置项「高斯模糊玻璃」，开启后全站玻璃组件的**液态玻璃材质消失**，但**透明、折射、模糊全部保留**。
  - **语义划分**：把「材质」定义为三样东西并全部关掉——Tier-1 的 SVG 镜面高光（位移贴图蓝通道）、Tier-2 的 `.lg-frosted-rim` 方向性 Fresnel 描边 + 斜向 sheen、通用 `.lg-body-tint` 内缘发丝线。**透明**（`--lg-*-tint` 背景）、**折射**（`feDisplacementMap` + 位移贴图）、**模糊**（`backdrop-filter` 前缀/首帧兜底）一律不动。
  - **引擎层（`src/lib/liquid-glass.js` / `.d.ts`）**：新增 `material?: boolean`（默认 `true`）。`buildGraph` 现在把高光叠加节点 `feComposite(rim + refracted)` 记为 `graph.rimAdd`；`flush()` 里按 `material` 只改这个节点的 `k2` 属性（`1` → `0`，算术合成退化为原样透传 `refracted`）。**关键取舍：绝不改 `structure` key、绝不改 `specular`、绝不重建滤镜图**——否则会重生成位移贴图并闪回 CSS fallback，这正是历史「玻璃静默失效/闪帧」的根因。`update()` 增加 `material` 的 no-op 判定，避免无谓换 filter id 重绘。
  - **组件层（`src/components/LiquidGlass.tsx`）**：新增 `gaussianGlass?: boolean` prop，宿主多挂 `data-lg-gaussian="true"`，并在 `!useSvgRefraction` 时不再挂 `.lg-frosted-rim`。**关键取舍：`gaussianGlass` 不进生命周期 Effect 的依赖数组**（护栏 P0-5 明令禁止破坏性销毁重建），只进「增量 Effect」走 `glass.update({ material })` 原地生效；生命周期 Effect 用 `gaussianGlassRef` 读取当前值，保证切换不销毁 `createGlass` 实例。
  - **CSS（`src/index.css`）**：新增 `.lg-host[data-lg-gaussian="true"] .lg-body-tint` 规则（首版为 `box-shadow: none`，**已在同日 17:12 的「边缘对比度加强」条目中改为双层高对比边界，以该条为准**）。只动 `.lg-body-tint`，**不碰 `.lg-body-glass`，不引入任何 Backdrop Root 七禁令属性**；`.lg-body-shadow`（环境阴影 + 外圈发丝线）有意保留——它属于层级深度而非材质，且承载各主题调好的 Dock 发丝线配色。
  - **状态（`src/store/useUiStore.ts`）**：新增 `gaussianGlass` + `setGaussianGlass`，走与 `reducedTransparency` 相同的同步 localStorage 通道（键 `encore:gaussian-glass`）。**关键取舍：不进 `AppSettings` / Rust**——走 `AppSettings` 会在 `loadSettings()` 完成前有短暂窗口先渲染液态材质再消失；同步读 localStorage 首帧即生效，且零后端改动、零 Rust 单测风险。
  - **设置面板（`src/components/SettingsDialog.tsx`）**：在「外观与玻璃质感」组内、「降低液态玻璃透明度」正下方新增开关「高斯模糊玻璃」，描述「去掉液态玻璃的高光与边缘质感，只保留透明、折射与模糊」。
  - **透传范围**：`Sidebar` / `TitleBar`（3 处）/ `PlayerBar` / `QueueDrawer` / `TrackContextMenu` / `Toast` / `ConfirmPrompt` 共 9 处 `<LiquidGlass>` 全部透传，零遗漏。
  - **明确不做**：不新增任何 `!important` 模糊规则（避免与 `[data-glass-morph]` 变形期规则打架）；不碰 `MAP_AREA_BUDGET = 74_000` 与 `selfClipped`；不碰 `devGlassGuard.ts`（高斯模式保留模糊，护栏检查天然适用，无需豁免）。
- **沉浸页窗口状态修正（2026-12-13 16:26，已构建）**：`App.tsx` 不再在窗口最大化时进入沉浸页就调用 `setFullscreen(true)`（此前会连任务栏一起吞掉）；现在进入沉浸页只记录当前最大化状态，窗口保持普通最大化。新增 `windowFullscreen` 状态，除 `isMaximized` 外同步监听 `isFullscreen` 与 `onResized`；F11 真全屏时根容器同步 `rounded-none` 并隐藏 1px 窗口描边，退出 F11 恢复 28px 圆角。全屏期间按 Esc 收起沉浸页仍会按进入前的最大化状态恢复窗口。
- **精选卡片视觉修正与独立构建（2026-12-13 16:13，已构建并推送）**：`DiscoverView.tsx` 去掉每日歌曲推荐封面上的红色渐变，改为统一的底部黑色压暗层；私人 FM 去掉封面的 35% 不透明度、重模糊与 110% 放大，改为清晰全幅封面并使用同款压暗层，两张卡片补白色内描边。已用 `?preview=1` 在 1700×1050 双列布局下目视确认裁切与文字可读性；`pnpm exec tsc --noEmit` 通过。用户确认观感后执行 `pnpm tauri build --no-bundle`，产物 `src-tauri/target/release/encore.exe` 为 7,523,840 字节，SHA256 `9E5CC1751165F40B4B03D42139F7FF286E456489FB4879F1EEB5956C6FCBB04F`；未生成安装包，按用户要求推送代码。
- **液态玻璃/动效/性能三批加固（2026-12-13 15:40，按 `docs/encore finale.md` 全量施工并实机验收，已提交）**：P0→P1→P2 全部落地，静态门禁与 Dev WebView2 实机验收均通过（详见「已验证」）。
  - **P0 玻璃核心与引擎**：
    - 删除 `.lg-host { isolation: isolate }`（Backdrop Root 七禁令第 7 条）；五个变体全部补齐 CSS 首帧 `backdrop-filter` 并统一加 `:not([data-lg-reduced="true"])` 守卫；新增 `.lg-host[data-lg-reduced="true"] .lg-body-glass { backdrop-filter: none !important }` 兜底；`data-glass-morph` 规则改为 `[data-glass-morph="true"] .lg-host:not(...)`。
    - `TitleBar` 标题胶囊由 `am-menu-pop` 换成只缩放的 `am-glass-menu-pop`；`Toast`/`ConfirmPrompt` 由 `am-toast-in` 换成新增的 `.am-glass-toast-in`（只位移缩放，外层不再有 `opacity < 1`）。
    - `LiquidGlass.tsx` 拆成「生命周期 Effect（仅 tier/reduced/selfClipped 变化才 create/destroy）」+「增量 Effect（radius/optics/prefix/fallback 走 `glass.update()` 原地更新）」，新增 `suspendRefraction` prop；尺寸对比改用 `Math.round` + 精确相等检查（取消 `< 2px` 永久丢弃），`W/H < 2` 时重置 `lastW/lastH`。
    - `liquid-glass.js` 新增 `observeResize`（React 侧设 `false`，只留一个 Observer）、`setBox()`、解码失败剔除缓存（不再把失败项标成 `decoded`）、`flush()` 开头 SVG 断连自愈、`devicePixelRatio` 变化监听（递归单次 matchMedia）。
    - 新增 `src/lib/glassResync.ts`（`am:glass-resync` 事件，`App.tsx` 在退出沉浸覆盖/窗口恢复可见时触发）与 `src/lib/devGlassGuard.ts`（DEV-only 祖先 Backdrop Root 巡检 + 玻璃塌缩/滤镜丢失告警，`import.meta.env.DEV` 动态 import，生产构建自动摇树）。
    - `Sidebar.tsx`：`glassMorphing` 改为渲染期置位（避免变形第 0 帧建出旧尺寸折射实例）并透传 `suspendRefraction`；结束条件改为 `<aside>` 自身 `transitionend`（过滤 `target`/`propertyName`）+ `SIDEBAR_MORPH_MS + 60ms` 兜底。
    - 清理死类 `.am-glass`（全仓零引用）。
  - **P1 动效竞态**：
    - 新增 `src/lib/motion.ts`（`MOTION_MS` / `MOTION_EASE` / `MOTION_EXIT_BUFFER_MS` / `prefersReducedMotion`，与 `index.css` `--dur-*` 一一对应）、`src/hooks/useAnimatedPresence.ts`（完整追踪 `raf1/raf2/exitTimer/cancelled`）、`src/hooks/useDialogTransition.ts`（重开时立即清退场定时器）。`QueueDrawer`/`LyricsOverlay` 接入 presence，4 个原生 `<dialog>` 全部接入统一状态机（`LoginDialog`/`AddToPlaylistDialog` 补齐退场动画）。
    - `LyricsOverlay` FLIP 改 WAAPI（`el.animate` + `prevAnim.cancel()`，不再受子元素 `transitionend` 冒泡打断）；移除 `LyricsOverlay` 的 `transition-[width]` 与 `CoverStage` 的 `transition-[width,height] duration-400`，尺寸变化全交外层 FLIP。
    - `useFlipReorder` 依赖收敛为 `[containerRef, nonce, enabled, signature]`（新增 `signature` 形参，两处调用方传 `queue.length`），用 `Map<Element, Animation>` 记录并在重排/卸载时 `cancel()`；仅「nonce 变化且 signature 未变」才动画，避免面板刚可测时误播一次位移。
  - **P2 布局与合成层**：
    - `Sidebar` 过渡补上 `left`/`top`（消除折叠首帧 3–4px 跳位）；`Toast` 读取 `sidebarCollapsed`，与 `ConfirmPrompt` 折叠态统一用 `left-1/2`。
    - `CoverStage` 的 `ResizeObserver` 改为 rAF 合批 + 整数像素去重；新增 `usePlayerStore.lastNavDirection`（`nextTrack` 写 `1`，`prevTrack` 仅在实际换曲分支写 `-1`，3.5s 回退分支不写），`CoverStage` 改读 store，底栏/沉浸页/托盘/自动切歌方向全部正确。
    - 清理两处缓动冲突（`SettingsDialog`/`DynamicBgPopover` 滑块统一用 `--ease-emphasized`）；移除常驻 `will-change`（`QueueDrawer` 外壳、`CoverStage` 两个 3D 层改为弹簧运行期才提升、`AmSlider`、`LyricsOverlay` Dock、`PlaylistView` Hero 封面、`.am-auto-scrollbar-thumb`）；删除零引用死类 `.am-lyrics-backdrop`/`.am-lyric-line`/`.am-lyric-word`/`.am-interlude-dot`/`.am-toast-in` 及其选择器引用；`prefers-reduced-motion` 改为通用降级（`0.01ms` 保留 `transitionend` 触发）+ 无限装饰动画单独 `animation: none`。
- **修复抽屉收回/材质与顶部收回（2026-12-13 06:16，已构建提交）**：`QueueDrawer` 的 Dock 打开与关闭统一改为从右侧滑入/滑出（320ms，轻微缩小，340ms 后卸载），不再复用顶部收起；顶部按钮的上下动画只在点击顶栏时通过固定高度 + `clip-path` 裁切执行。**关键根因：`clip-path` 挂在抽屉外壳/宿主上会让 WebView2 把其当成 backdrop root，静默关闭 `backdrop-filter`。** 现在裁切改到玻璃、tint、阴影和内容层各自执行，外壳不再裁切；`LiquidGlass` 内容层新增 `lg-content` 类供抽屉选择。展开/收起全程保留毛玻璃与外层阴影；“清空”按钮收起时淡出但保留占位，当前歌名和分隔线也做淡入淡出，避免收起时按钮跳位。
- **右键菜单改为 Dock 同款液态玻璃 + 删除歌词抽屉标题（2026-12-13 05:42）**：`TrackContextMenu.tsx` 的菜单由 `variant="menu"` 改为 `variant="dock"`、保留 16px 圆角并移除额外的 `optics={{ blur: 4 }}`；入场动画从带 `opacity: 0` 的 `am-menu-pop` 改为只做缩放的 `am-glass-menu-pop`，避免半透明合成组压掉 `backdrop-filter`。`index.css` 为 `.lg-host-dock .lg-body-glass` 增加首帧 `blur(3px) saturate(1.55)` 兜底。`QueueDrawer.tsx` 删除歌词视图顶部的“歌词”标题，改为单行显示当前歌曲名；待播清单视图保持原标题与剩余数量。已随本次 Release 构建一并提交。
- **右侧滚动条去重**：`App.tsx` 主页面移除 `am-scroll` 原生滚动条样式，只保留 `NativeAutoHideScrollbar` 悬浮条；`index.css` 对 `am-hide-native-scrollbar` 的 `scrollbar-width` 与 `::-webkit-scrollbar` 加 `!important` 并保持 0 宽。实机确认真实滚动容器的 `::-webkit-scrollbar` 宽度为 `0px`、DOM 中只有一条“页面滚动条”。
- **歌单拖动排序**：`TrackList` 在歌单模式下为行号位置增加拖动把手、目标插入线和拖动态，`PlaylistView` 仅对当前用户创建且 `specialType === 0` 的歌单开放，搜索或保存期间禁用；`src-tauri` 新增 `ncm_playlist_reorder_tracks`，调用 `/api/playlist/manipulate/tracks` 的 `op=update` 全量提交歌曲顺序，失败回滚并提示。`PlaylistDetail` 增加 `specialType`。
- **Dock 歌词按钮改为抽屉**：播放栏气泡按钮不再打开沉浸播放页，而是打开右侧歌词面板；它与待播清单共用同一个 `QueueDrawer` 面板，气泡/列表按钮分别切换“歌词/待播”视图，重复点击当前视图关闭。抽屉内复用 AMLL 歌词、翻译/罗马音开关、点击歌词跳转和歌词滚动条；封面/曲名仍可进入沉浸播放页。
- **修复待播/歌词面板拉起瞬间透明（二轮）**：根因是抽屉外壳做 `opacity: 0 → 1` 过渡，`backdrop-filter` 祖先处于半透明合成组时会短暂失去玻璃模糊，只剩低透明度 tint。已移除抽屉整体 opacity 入场，只保留位移/缩放；`pointer-events` 跟随可见状态。CSS 仍保留 drawer 的首帧默认 `blur(28px) saturate(190%)` 兜底。真实 WebView2 的 `Page.startScreencast` 连续 13 帧中，首帧起 opacity 均为 1、`backdrop-filter` 均为 `blur(28px) saturate(1.9)`，未再出现透明帧。
- **合并最新 `origin/moment` 分支（2026-12-13）**：远端最新提交 `8034664`（`very medium update`）先放入独立 worktree `E:\encore\moment-preview` 构建 Debug，用户实机预览确认无问题后合入 `main`。带入待播最近播放历史/剩余计数/边缘渐隐与 FLIP 换位、随机播放真正重排并可恢复原顺序、沉浸页真全屏与 F11、进入沉浸时的 Dock 悬停守卫、右键菜单按住拖动选单与「最后一首」、手动下一首列表清理确认、专辑简介「全部」弹窗（`ClampedText`/`DescriptionDialog`）及配套动效/间距/布局调整。合并时保留本交接文件不覆盖；未纳入对方 `.workbuddy` 代理记忆目录。
- **新增“界面布局”设置**：`immersiveMarginMode`（默认 `balanced`，等距边距）与 `playlistHeroStyle`（默认 `full`，全屏封面）已贯通 `types/music.ts`、`useUiStore.ts`、`storage.rs` 与 `SettingsDialog.tsx`；旧 `settings.json` 缺失字段时自动补默认值。
- **沉浸播放页双模式**：`LyricsOverlay.tsx` 保留朋友版的 `wide` 双列布局；`balanced` 改为左列 `auto`、右列 `1fr`，并将舞台上、下、左、右 padding 统一为 `clamp(48px, 8.5vh, 76px)`。顶部拖拽条改为覆盖层，不再额外占用上边距；纯唱片与窄窗口堆叠逻辑不变。
- **歌单 Hero 双模式**：`PlaylistView.tsx` 保留当前全屏封面；新增 `classic` 普通封面，完整恢复 `6d0f5c6^` 的 228px 方形封面、环境阴影与右侧信息布局。播放/随机播放按钮抽成共用节点，避免两套模式逻辑漂移。
- **顶部栏三组件提升到侧栏同图层**：`App.tsx` 把 `<TitleBar />` 移出 `z-10` workspace、放到 app shell 层并置于 `<Sidebar />` 之前（折叠侧栏仍可点）；`TitleBar.tsx` header 由 `z-20` 改 `z-30`，用 `left: 264/0` 动态定位替代 workspace 的 margin 偏移，保持三个胶囊位置不变、不再被 `z-15` header scrim 压住。
- **歌单名阴影改为逐字贴合**：`PlaylistView.tsx` 的 `<h1>` 用 `textShadow: 0 1px 3px rgba(0,0,0,0.6)`，小模糊让阴影紧贴每个字、字间不再连成片。关键认知：`text-shadow` 本就逐字形渲染，12px 模糊半径大于字间距才糊成一整块；一旦要逐字可辨，就必须减小模糊，不能靠拆 `<span>`，也无法与创建人/播放量行（仍为 12px）保持同值。已用同字号/背景截图对比验证。
- **歌单 Hero 文字微调**：歌单描述 `<p>` 移除深色 textShadow 背景光晕，仅保留半透明白字（歌单名阴影最终做法见上一条）。
- **全页面右侧滚动条统一为歌单同款自动隐藏悬浮条**：`App.tsx` 中 `<main>` 现在始终带 `am-hide-native-scrollbar`（不再仅 playlist 路由），并把 `NativeAutoHideScrollbar` 改为无条件挂载、以 `key={routeKey}` 在切路由时重置并重新观察新页面内容；滚动条沿用歌单同一套 `top-[58px] bottom-[104px]` 定位与样式，不再单独占位。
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
- **唱片模式改为左右分栏**：`src/components/LyricsOverlay.tsx` 的纯唱片舞台由封面与播控纵向居中，改为左侧封面、右侧曲名/艺人/进度/播控/音量的双栏布局；两栏按视口宽高自适应并整体居中，唱片区曲名与艺人字号略微放大。歌词与待播模式保持原布局。
- **修复唱片模式文字下缘裁切**：`LyricsOverlay.tsx` 将唱片区曲名行高由 `1.08` 提至 `1.2` 并增加 `0.1em` 下内边距，艺人行高改为 `1.35`，避免 `g/y/p` 等下伸字母被 `overflow-hidden` 截断。
- **歌单页与歌词页新增自动隐藏滚动条**：新增 `src/components/AutoHideScrollbar.tsx`。歌单页使用自定义原生滚动条并隐藏原 WebKit 滚动条；歌词页通过 AMLL 内部滚动范围驱动同一套滑块。两者平时透明，滚轮或指针接近右侧滑轨时淡入，支持轨道点击、拖动与滚轮，轨道线仅在悬停/拖动时出现。`App.tsx` 仅在 playlist 路由挂载歌单滚动条。
- **沉浸页底部 Dock 自动收起**：Dock 打开播放页后短暂显示，随后下滑隐藏；鼠标进入胶囊附近（左右各 32px、上方 8px，向下延伸到窗口底）时重新拉起，离开即收起。`DynamicBgPopover.tsx` 新增 `onOpenChange`，动态背景面板打开时锁定 Dock，面板关闭后立即按鼠标位置收起。
- **修复底部 Dock 离开后仍常驻**：此前 96px 热区内只 `revealDock()` 后直接 `return`，且胶囊在鼠标下凭空出现时浏览器不会补发 `pointerenter`，导致鼠标离开后没有 `pointerleave` 可触发。现在 `LyricsOverlay.tsx` 的 `handleImmersivePointerMove` 按 `clientY >= innerHeight - 62` 且横向位于胶囊中心 ±（胶囊半宽 + 32px）内判断是否在 Dock 区域，离开即 `scheduleDockHide(0)`，并用坐标同步 `dockHoveredRef`；动态背景面板打开期间保持，关闭后立即收起。
- **歌单滚动卡顿排查与修复**：
  - 第 1 轮：在 `src/index.css` 新增 `.am-track-row .am-cover-hairline { transform: none; }`，让歌单/专辑等列表行里的封面不再各自占一个合成层（其它位置的封面描边不变）。**实测证明这一项只是小头**，见下方「已知问题与坑」。原计划的「列表窗口化」经实测判定收益有限，暂不做。
  - 第 2 轮（主修复）：`src/lib/liquid-glass.js` 新增 `MAP_AREA_BUDGET = 110_000`，给折射贴图（`feImage` 的位移图）的像素总数设上限；超过时自动降低超采样倍数。底部播放栏的贴图由 1848×160 降到约 1127×98，顶部胶囊、收起态导航胶囊等小玻璃仍在 2 倍超采样、不受影响。**未改变任何观感**：像素对比显示差异明显的像素只有 47 个、全部在四个圆角弧线上，直线边缘与折射区域无差异，圆角放大 8 倍对比无可见锯齿。
  - 第 3 轮（实机主修复，2026-12-12）：**在真实 WebView2 中定位到剩余卡顿仍来自播放栏玻璃，不是列表**。给 `createGlass` 新增 `selfClipped` 选项（`src/lib/liquid-glass.js` 的 `buildGraph`、`src/lib/liquid-glass.d.ts`），开启后滤镜不再生成「玻璃内 / 玻璃外 / 叠回」这三步 `feComposite`——玻璃层自身继承了宿主的 `border-radius`，玻璃外的部分本来就被圆角裁掉，这三步只处理看不见的像素。`LiquidGlass.tsx` 在宿主实际带圆角时启用它（调用方若通过 `style.borderRadius` 传 0 会自动回退到完整滤镜）。`mode: "content"` 与非 Blink 引擎不受影响。
  - 第 4 轮：`MAP_AREA_BUDGET` 由 `110_000` 调到 `74_000`（实机验证过的下限，见「已知问题与坑」）。播放栏贴图由 1127×98 变为 924×80；小玻璃面积远低于上限，仍是 2 倍超采样，不受影响。
- **修复歌单滚动后顶栏下方的「隔断」**：用户反馈歌单往下滚时，侧栏右侧会出现一条明暗分界。实测原因：滚动后出现的顶栏渐隐遮罩（`am-header-scrim`）位于 `<header>` 内，只能覆盖右侧主内容区（从 `x=264` 起），**不覆盖侧栏和它右侧 8px 的间隙**，于是 `x=263` 与 `x=264` 两侧亮度差约 13 级，形成纵向分界；同时遮罩只有 76px 高、58% 处仍有 42% 不透明度，内容在胶囊下方缺少过渡。修复：把遮罩从 `TitleBar.tsx` 移到 `App.tsx` 的全窗口层（`inset-x-0`、`z-[15]`、124px 高），`src/index.css` 中改为缓出的多段渐变。修复后同位置两侧亮度差降到 1 级以内，分界消失；未滚动时遮罩透明度为 0，不影响歌单头图。侧栏、胶囊、播放栏的液态玻璃均未改动。

- **合并朋友分支 `origin/moment` 的可用部分（2026-12-12）**：朋友的分支从旧提交 `66644d1` 分出，直接合并会有 4 个文件冲突，且他在 `LiquidGlass.tsx` / `index.css` / `LyricsOverlay.tsx` / `PlayerBar.tsx` 里把液态玻璃换成了纯 CSS 方案、重写了沉浸页 Dock 与播放栏布局，与本仓库之后的滚动性能优化和 Dock 收起修复方向相反。用户决定：**保留本仓库的 SVG 液态玻璃与全部优化成果，玻璃面板本身（侧栏 / 待播抽屉 / 右键菜单 / 播放栏）的圆角不改**。因此不使用 `git merge`，改为逐文件取用，共 17 个文件：15 个文件只取圆角数值（`AddToPlaylistDialog`、`AudioQualityPopover`、`LoginDialog`、`QueueDrawer`、`SettingsDialog`、`TrackContextMenu`、`TrackList`、`Sidebar` 及 `views/` 下 8 个视图），另取 `CoverStage.tsx` 的「暂停时封面不再缩小到 0.78，仅播放中悬停放大到 1.02」。**明确不采用**：CSS 玻璃方案、`package-lock.json`（项目用 pnpm）、Dock 细横条悬停展开、删除「唱片」按钮、歌词字号固定 27px、沉浸页留白调整、播放栏 66px 重排、`CoverStage` 阴影层圆角系数 1.15→1.6、`HANDOFF-2.md` 中 `Status: done` 的改动。
- **接入歌词罗马音（2026-12-12，用户要求，因为朋友也要用这个软件）**：此前的结论是「本仓库没有罗马音，所以行距问题不存在」；用户随后要求把罗马音接进来并保证行距正确。实现：后端 `ncm/mod.rs` 的 `lyric()` 从 `/api/song/lyric/v1` 的返回里多读取 `romalrc`（接口路径与请求参数原本就带 `rv=0`，无需改动），`ncm/models.rs` 的 `LyricData` 新增 `romalrc`（带 `#[serde(default)]`，本地歌曲返回空串）；前端 `types/music.ts` 与 `lib/lyrics.ts` 把 `romalrc` 用 `parseLrc` 解析后按时间对齐到主歌词行（逐字歌词与逐行歌词两条路径都接上），`index.css` 让罗马音行与翻译行遵守同一套规则：开启时显示、关闭时透明但保留占位、内容为空时高度为 0。
  - **只接入逐行罗马音 `romalrc`，不使用逐字罗马音 `yromalrc`**：实测 5 首日语歌，`romalrc` 全部有时间轴且与 `lrc` 逐行一致；`yromalrc` 只有 1 首返回，且行数（53 对 44）与时间戳都对不上，不可用。
  - **行距验证（浏览器开发预览，带罗马音的日文歌词夹具）**：四行分别为「翻译+罗马音」「翻译+罗马音」「仅罗马音」「仅翻译」。翻译开关开启与关闭两种状态下，各行高度与行距完全一致（行高 104.51 / 101.38 / 72.93 / 75.11px，行距 118.17 / 116.06 / 87.23px），关闭后翻译与罗马音均变为透明（`opacity: 0`），行高不变，即既不会出现「关闭翻译后间距不恢复」，也保留了「切换翻译歌词不跳动」。
  - **未采用朋友重写行距的做法**：他把翻译改成 `display: none` 并让行盒按内容定高，这与「切换时行高不变」的既有要求互斥，因此没有带入。

- **播放栏中央「歌曲信息 + 进度条」去掉第二层玻璃底（用户要求）**：`PlayerBar.tsx` 中央 LCD 胶囊移除 `backgroundColor: var(--lg-inset-bg)` 与 `border: var(--lg-inset-border)`（连带去掉不再需要的 `rounded-[16px]`），内容直接落在外层 Dock 液态玻璃上，不再叠两层；保留 `overflow-hidden` 供跑马灯裁切。空状态的小图标底（`--lg-inset-bg-hover`）、封面占位底与按钮悬停底未动。
- **播放栏高度缩至原来的 90%（用户要求）**：`PlayerBar.tsx` Dock 内容层 `h-[80px]`→`h-[72px]`、中央胶囊 `h-[64px]`→`h-[58px]` 同步等比缩小，其余布局与控件尺寸未动。
- **播放栏边框颜色透明度再降低（液态玻璃本体未动）**：`src/index.css` 新增 `--lg-hairline-dock-light: rgba(0,0,0,0.045)`（原 0.065）与 `--lg-hairline-dock-dark: rgba(0,0,0,0.3)`（原 0.42），仅 `--lg-shadow-dock-*` 的外圈发丝线改用这两个值；侧栏/胶囊发丝线、`--lg-hairline-*`、SVG 折射、tint 与 shadow 全部保持原样。
- **歌词罗马音独立开关（用户要求，日语歌罗马音无法关闭）**：
  - 设置新增 `showLyricRomaji`（默认 `true`，与旧行为一致）：`src/types/music.ts`、`src/store/useUiStore.ts`（默认值 + `normalizeSettings` 兜底 true）、`src-tauri/src/storage.rs`（`show_lyric_romaji`，`#[serde(default = "default_true")]`，老 settings.json 兼容）。
  - `LyricsOverlay.tsx`：新增 `hasRomaji`（`lyrics.some(l => Boolean(l.romanLyric))`）；歌词遮罩新增 `data-show-romaji` 属性；沉浸页 Dock 在「译」按钮旁新增「音」按钮，**仅当当前歌曲解析出罗马音时显示**，切换 `showLyricRomaji`。
  - `src/index.css`：罗马音行的显隐规则由跟随翻译开关（`data-show-translation`）改为独立跟随 `data-show-romaji`；关闭时使用 `display: none`，让 AMLL 重新测量句高，翻译/罗马音不再占空行。
- **歌词句间距调整（用户要求）**：`src/index.css` 将 AMLL 歌词句行容器上下 padding 调为 `0.56em`，即原默认上下 `0.4em` 的 140%；当该句显示非空翻译或罗马音时，底部 padding 调为 `0.08em`，与下一句的顶部 `0.56em` 合计为原总句间距 `0.8em` 的 80%；翻译行 `margin-top: 0.45em` 与罗马音行 `margin-top: 0.3em` 未改。
- **翻译/罗马音打开渐入**：新增 `am-lyrics-subline-fade-in` 透明度动画，打开且内容非空时对翻译和罗马音各自执行 180ms 渐入；关闭仍使用 `display: none`，不保留空高度。
- **沉浸播放底部引导横条（用户要求）**：`src/components/LyricsOverlay.tsx` 在现有 Dock 外部新增独立绝对定位按钮，复用顶部横条的 `w-12 h-[5px]` 视觉样式并使用 `bottom-2.5` 保持 10px 间隔；Dock 显示时淡出并禁用指针事件，隐藏时可悬停或聚焦并复用 `revealDock()` 唤起，不改 Dock 热区、收起状态机或液态玻璃。
- **主页歌曲右键菜单背景模糊（用户要求）**：`src/components/TrackContextMenu.tsx` 仅为 `LiquidGlass variant="menu"` 增加 `optics={{ blur: 4 }}`，让菜单的液态玻璃背景增加轻量 Gaussian blur；其它液态玻璃预设保持不变。
- **沉浸页左侧播放器横向 margin 对称（用户要求）**：`src/components/LyricsOverlay.tsx` 新增共享的 `IMMERSIVE_PLAYER_SIDE_MARGIN = "clamp(48px, 8.5vh, 76px)"`，同时用于舞台左右 padding 与播放器到歌词/待播区域的 `columnGap`；播放器宽度、内部控件间距、纯唱片模式居中和液态玻璃均保持不变。
- **修正沉浸页播放器中心定位（用户澄清）**：不再通过增大舞台左 padding 推动整列布局；`LyricsOverlay.tsx` 抽出 `IMMERSIVE_PLAYER_WIDTH`，仅在歌词/待播模式给左播放器外层增加不参与 flex 重排的 `relative left` 偏移，按舞台内容盒、播放器宽度和单侧 margin 计算，使播放器中心位于舞台左边界与右侧歌词内容盒中心的中点；右侧歌词宽度/中心、gap、纯唱片模式和液态玻璃保持不变。
- **沉浸舞台改为 moment 分支的两列 grid 排版（用户要求直接照抄，2026-12-12 13:13）**：上一版「播放器中心对齐歌词内容盒中心」被用户判定不对。现按 `moment` 分支的全屏排版重写舞台：`LyricsOverlay.tsx` 舞台由 flex 改为 `grid-cols-2`（纯唱片仍 `grid-cols-1`），左右边距统一 `clamp(32px, 5vw, 96px)`（最小 32px、随窗口宽度增大），列间距 `clamp(24px, 3vw, 56px)`；播放器列用 `justify-self-center` 居中（即位于左边距与歌词列之间的中心），宽度为 `min(clamp(344px, 44vh, 404px), calc(100vw - 64px))`；歌词/待播面板改为 `w-full` 网格项，待播加 `justify-self-center`；窗口窄于 760px 时上下堆叠（`max-[760px]:grid-cols-1`）。额外加了 `grid-rows-[minmax(0,1fr)]`，保证歌词/待播面板的高度百分比仍能解析到确定高度（moment 原文件无此行）。**本轮按用户要求未构建、未提交、未推送**；上一版错误方案 `8177f09` 在用户新指令到达前已推送，尚未回退。
- **去掉「唱片」按钮，歌词/待播改为再点收起（用户要求，2026-12-12 14:24）**：`LyricsOverlay.tsx` 删除 Dock 里的「纯唱片舞台」按钮及其 `AmCoverStageIcon` 引用；歌词与待播按钮改为 `toggleStageMode("lyrics"/"queue")`——点击未激活的按钮进入对应模式，再次点击已激活的按钮则回到纯唱片舞台（此时两个按钮均未按下），标题提示「再次点击收起」；打开歌词时补一次 `wakeLyrics(2000)`。
- **播放器位置切换动画（FLIP）**：新增 `playerStageRef`/`stageFlipFromRef`，切换模式前记录播放器容器的旧 `getBoundingClientRect()`，`useLayoutEffect` 在 `stageMode` 变化后按新旧矩形差值施加 `translate3d` 位移，再用 `transform 400ms var(--ease-apple)` 过渡回原位并监听 `transitionend` 清理内联样式；`prefers-reduced-motion` 时跳过。歌词↔待播之间播放器位置不变，位移差小于 0.5px 时自动不做动画。
- **动画细化到封面块与标题/进度条块（用户要求，2026-12-12 14:28）**：`LyricsOverlay.tsx` 将上述容器级 FLIP 替换为双元素 FLIP——`coverFlipRef`（封面包装层）与 `detailsFlipRef`（标题/进度条/播控/音量整块）各自记录旧矩形，切换模式后按 `translate3d + scale` 从旧位置旧尺寸过渡到新位置新尺寸（`transform-origin: top left`，400ms `var(--ease-apple)`），结束后清理内联 `transition/transform/transformOrigin`；位移或缩放差过小（<0.5px、<0.005）的块自动跳过。这样标题、进度条等随详情块一起滑动，尺寸变化（如详情块 404px↔约 500px）不再瞬间跳变。
- **翻译/罗马音透明度跟随所在句原歌词（用户要求，2026-12-12 14:33）**：AMLL 核心样式把子行固定为 `opacity: .3`（`.FmKaba_lyricSubLine`），比未激活原歌词更透。`src/index.css` 给 `.am-amll-lyrics [data-amll-role="translation"/"romanization"]` 加 `opacity: 1`，让子行继承所在行容器（`line-wrapper`）由播放器动态写入的整句透明度——未激活句变暗、激活句变亮时翻译/罗马音与原歌词完全一致。渐入动画（0→1）不受影响。
- **翻译/罗马音改为固定 0.2 透明度（用户澄清，2026-12-12 14:36）**：上一版「跟随所在句」被用户否定。现在 `src/index.css` 把翻译/罗马音固定为 `opacity: 0.2`——即未激活原歌词的暗度（AMLL 未激活句 `--dark-mask-alpha` 为 0.2），颜色不变，当前句再亮翻译/罗马音也不变亮；同时把渐入关键帧 `am-lyrics-subline-fade-in` 的终点从 `1` 改为 `0.2`，避免动画填满模式把子行钉在 1 上。
- **翻译/罗马音透明度上调至 120%（用户要求，2026-12-12 14:38）**：`src/index.css` 把上一条的 `0.2`（固定透明度与渐入关键帧终点两处）改为 `0.24`，即 0.2×120%；其余全部未动。
- **歌单页全幅封面 Hero 实验（用户要求，2026-12-12 14:51，未定稿）**：`src/components/views/PlaylistView.tsx` 把歌单 Hero 从「左侧 228px 封面 + 右侧信息」改为：封面图（1080px）铺满整个介绍区背景（`object-cover`）；底部叠加三层——暗色可读性渐变（`rgba(14,14,18)` 从 0.95 到 0）+ 84px 高、`backdrop-filter: blur(14px)` 且用 `mask-image` 向上渐隐的渐变模糊条；歌单名/创建者/描述/按钮保持原排版并整体左移（`px-8` 对齐左侧），文字改白色 + 投影保证可读性。旧 `ambientThumb` 变量已删。**回档方式**：该文件改动前与 HEAD 一致，`git checkout -- src/components/views/PlaylistView.tsx` 即可精确还原；另有临时备份 `/tmp/PlaylistView.tsx.hero-experiment.bak`。未提交未推送。
- **歌单 Hero 细改 + 侧栏贴齐（用户要求，2026-12-12 14:59）**：
  - `src/components/Sidebar.tsx`：展开态侧栏宽度 `248px`→`256px`（左/上/下 margin 仍 8px），右缘从 256px 延伸到 264px，与主内容区（`ml-[264px]`）之间 8px 空隙归零，专辑/歌单等页面左侧不再露底；收起态胶囊不变。
  - `src/components/views/PlaylistView.tsx`：Hero 外层加 `-mt-[58px] h-[380px]`，封面背景直接顶到 app 屏幕最上（顶部 58px 顶栏区域之下仍可见封面）；信息容器由「流式居中」改为 `absolute inset-x-0 bottom-0 px-8 pb-8`，歌单名/创建者/描述/按钮整体落到封面左下角，左右下边距同为 32px；底部渐变模糊条保留。
- **还原侧栏右 margin + 封面底部透明度渐隐（用户要求，2026-12-12 15:03）**：`src/components/Sidebar.tsx` 展开宽度还原为 `248px`（贴齐方案被用户否掉，恢复原 8px 间隙）。`src/components/views/PlaylistView.tsx` 给封面 `<img>` 加 `mask-image: linear-gradient(to bottom, black 0%, black 70%, transparent 100%)`（含 `-webkit-` 前缀），封面底部约 114px 透明度渐隐到 0，融入页面背景，不再硬切断；暗色遮罩与 84px 模糊条保留。
- **移除底部深色遮罩（用户要求，2026-12-12 15:06）**：上一版的「底部渐变成黑」来自可读性遮罩（`rgba(14,14,18)` 0.95→0），已整层删除，封面只靠透明度蒙版自然淡出；84px 模糊条保留。为补偿可读性，歌单名文字投影加强为 `0 2px 24px rgba(0,0,0,0.65)`，创建者行与描述的投影加强为 `0 1px 12px rgba(0,0,0,0.55)`。
- **移除底部 84px 模糊带（用户要求，2026-12-12 15:08）**：封面底部仍可见一条横线，根因是 `backdrop-filter: blur(14px)` 模糊带自身的边界线。已整块删除该 div，Hero 现在只剩「封面 img（带 70%→100% 透明度渐隐蒙版）+ 信息容器」两层，封面一直淡到完全看不见、不留任何线。
- **封面加高至 150% 并扩大渐隐区（用户要求，2026-12-12 15:11）**：`PlaylistView.tsx` Hero 高度 `h-[380px]`→`h-[570px]`（150%）；渐隐蒙版 `black 70%→100%` 改为 `black 55%→100%`，底部渐变区域占高度比例由 30% 扩到 45%（150%）。信息块仍左下角、左右下边距 32px 不变。
- **渐隐改为提前的缓降曲线（用户澄清，2026-12-12 15:15）**：45% 的线性渐隐不是用户要的。现在蒙版保持约 30% 高度比例、起点提前到 65%，用多段 stop 近似「前段急降、后段缓平直到 0」的曲线：`linear-gradient(to bottom, black 0%, black 65%, rgba(0,0,0,0.5) 70%, rgba(0,0,0,0.2) 76%, rgba(0,0,0,0.07) 83%, rgba(0,0,0,0.02) 90%, transparent 95%)`，95% 以下完全透明。Hero 高度 570px 不变。
- **渐隐改平滑步进曲线 + 歌单名背景去渐变（用户要求，2026-12-12 15:19）**：上一版曲线在 65% 起点处的斜率突变产生肉眼可见条纹，且起点正压在歌单名背后（歌单名区域出现渐变）。现蒙版起点下移到 70%（歌单名下缘约 73% 处透明度仍 ≥0.97，背景接近纯净），用 smoothstep（`s(t)=t²(3-2t)`）曲线按每 3% 加密采样（11 个 stop，0.972/0.896/0.784/0.648/0.5/0.352/0.216/0.104/0.028→0）：开头力度小、中段最陡、尾端平缓到 0，首尾斜率均为 0，无条纹无边界线。Hero 高度 570px、信息块布局不变。
- **删除歌单名投影 + 封面左侧同曲线渐隐（用户澄清，2026-12-12 15:23）**：用户说的「歌单名背景」实为上一轮为可读性加强的 `text-shadow`（`0 2px 24px rgba(0,0,0,0.65)` 大暗晕），已删除，歌单名不再有任何背景/投影。封面蒙版改为双层交集：底层仍是底部 smoothstep 渐隐（70%→100%）；顶层为左缘镜像渐隐（`to right`，0%→15% 带宽，同样 11 段 smoothstep 采样，比底部更薄），用 `mask-composite: intersect`（WebKit 侧 `-webkit-mask-composite: source-in`）相乘。
- **三处小改（用户要求，2026-12-12 15:26）**：
  - `PlaylistView.tsx` 左缘渐隐带宽由 15% 减半到 7.5%（stop 位置全部 ×0.5，曲线不变）；
  - `TrackList.tsx` 表头数字列的 `#` 号删除（保留空列占位）；
  - `PlaylistView.tsx` 歌单搜索框去掉液态玻璃背景与圆角胶囊边框，改为透明无背景、仅左侧 1px 竖线（`borderLeft: 1px solid var(--lg-inset-border)`）。

## 已验证
- **高斯模式 Release 构建（2026-12-13 17:20–17:24）**：`pnpm tauri build --no-bundle` 成功（`pnpm build` 3.78s + Release 编译 1m53s），产物 `src-tauri/target/release/encore.exe` 为 **7,523,840 字节**，SHA256 `D1F768F1D16703541D2F6A8BE805EE524A4714A27FA5B9AC84702C7E50499595`。未生成 NSIS/MSI（`target/release/bundle/{msi,nsis}` 均不存在），未创建 GitHub Release。**该 exe 尚未实机目视验收**（本轮所有玻璃验证都在浏览器预览里完成）。
- **高斯模式边缘加强验证（2026-12-13 17:05–17:12，独立 Vite 预览 `http://localhost:1420/?preview=1` + 隔离浏览器实例，未构建 exe）**：`pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check` 通过。
  - **对比度量化（同一页面状态 A/B：临时把规则改回 `box-shadow: none` 截一张，再改回双层边缘截一张，逐像素比较）**：底栏上边界亮度——无边缘时边缘与外部仅差 `2.4`（几乎看不出边界）；加强后外圈暗线与外部差 `16.0`、内圈亮线与外圈差 `46.0`，边界清晰可辨。最大单通道差 `75`。
  - **影响范围严格受限**：明显差异 4,682 个像素**全部落在底栏表面内 0–2px**；深度 >2px 仅 46 个（圆角抗锯齿），折射与模糊区域不受影响。滤镜仍为 6 步、`k2=0`、位移贴图未重生成。
  - **全宿主覆盖**：5 个常驻宿主（3 胶囊 + 侧栏 + 底栏）全部套上新边缘，`backdrop-filter` 与折射引用未变，无玻璃层塌缩。
  - **双主题目视**：深色下边缘清晰且不压内容；浅色下（`rgba(0,0,0,0.26)` + `rgba(255,255,255,0.78)`）边界明确、不过重。已把预览主题改回「跟随系统」。
  - **护栏**：`[LiquidGlass Guard]` 告警 **0 条**、控制台 **0 报错**。
  - **方法说明**：浏览器自动化环境的 `evaluate` 是只读沙箱，**无法注入样式或改写 CSS 变量**；同状态 A/B 是靠「临时改源码 → 截图 → 改回 → 截图」完成的，改动已还原并经 `git diff` 复核。
- **高斯模糊玻璃模式验证（2026-12-13 16:40–16:48，独立 Vite 预览 `http://localhost:1420/?preview=1` + 隔离浏览器实例，未构建 exe）**：静态门禁 `pnpm exec tsc --noEmit`、`pnpm build`、`git diff --check`、`cargo test --lib`（13 passed / 4 ignored，Rust 侧无改动）全部通过。
  - **材质确实消失、其余三项确实保留**（4 个常驻宿主实测）：开启后 Tier-1 三处滤镜仍为 **6 步**（`feFlood/feImage/feComposite/feDisplacementMap/feColorMatrix/feComposite`），仅最后一个 `feComposite` 的 `k2` 由 `1` 变 `0`；`backdrop-filter` 仍是 `blur(…) saturate(…) url(#…)`（折射 + 模糊都在）；`.lg-body-tint` 的 `background-color` 与开启前逐值相同（透明保留）；`.lg-frosted-rim` 类被摘掉（Tier-2 材质消失）；`.lg-body-shadow` 未变。位移贴图 `feImage` 的 data URL 前缀两态一致，未重生成。**（本条测于 16:40，当时 `.lg-body-tint` 的 `box-shadow` 为 `none`；17:12 起已改为双层高对比边界，见上一条。）**
  - **像素级 A/B（底栏 990×92 静止画面，开/关各截一张逐像素比较）**：明显差异（通道差 > 12）共 7,311 个像素，**全部落在底栏圆角矩形表面内 0–6px 的边缘带**（0px:1071 / 1px:1988 / 2px:1955 / 3px:1361 / 4px:926 / 5px:9 / 6px:1），**深度超过 6px 的区域差异为 0**——即折射与模糊区域逐像素完全一致，只有边缘材质被摘掉。左下角 3× 放大对比图目视确认：关闭时边缘有明亮高光线，开启后高光消失而折射形变与模糊不变。
  - **稳定性**：开关往返 5 次，滤镜恒为 6 步、`k2` 正确翻转、无玻璃层塌缩、无模糊泄漏；侧栏收起（Tier-2 `sidebar` → Tier-1 `pill` 变形）后 `k2=0` 与 `data-lg-gaussian` 均正确；待播抽屉（Tier-2）开启后 `blur(28px) saturate(1.9)` 保留、`lg-frosted-rim` 已摘、`box-shadow: none`。
  - **与「降低透明度」互不污染**：两者同开时 `reduced` 正确优先（`backdrop-filter: none`、滤镜实例数 0、无塌缩、tint 变 0.96 纯色）；关闭 `reduced` 后高斯模式仍生效，4 个滤镜实例重建且折射/模糊完整恢复。
  - **护栏**：全程 `[LiquidGlass Guard]` 告警 **0 条**、控制台 **0 报错**、无其它警告。
  - **预览环境说明**：验证用独立 Vite（1420 端口，已关停）与隔离的 in-app 浏览器实例，未触碰正在运行的 Release `encore.exe` 与用户应用数据；验证产物（截图与对比脚本）留在未跟踪的 `agent-work/gaussian-glass-verify/`，`agent-work/` 未被 git 跟踪，可随时删除。
- **沉浸页最大化 / F11 修正实机验证（2026-12-13 16:26，Debug + Release）**：1707×1067、150% 缩放下，最大化窗口（`-7,-7,1714,1026`，任务栏保留）进入沉浸页后窗口矩形不变、未进入全屏；窗口化 1220×780 按 F11 后窗口矩形精确为 `0,0,1707,1067`、四角无圆角，再按 F11 回到 1220×780 且 28px 圆角恢复；最大化状态下 F11 → 全屏 → F11 / Esc 均回到最大化。`pnpm exec tsc --noEmit` 与 `pnpm tauri build --no-bundle` 通过，产物 7,523,840 字节，SHA256 `36D83411EE51D7A7B8B7D0C5231CE2BC43365DF5BC0767BABA94F4A2718E2E5B`，Release 复验通过并已启动。
- **加固批次提交与打包（2026-12-13 15:56）**：提交 `8f16c42` 已推送 `origin/main`（`0cc854a..8f16c42`）；`pnpm build`、`cargo test --lib`（13 passed / 4 ignored）通过后运行 `pnpm tauri build --no-bundle`（2m16s），产物 `src-tauri/target/release/encore.exe` 7,523,840 字节，SHA256 `7F06CC73694ED96EE3A1805C3F7E661BAF4A7FE2801F1C56489D9A5A6B1C7DA8`。未生成 NSIS/MSI，未创建 GitHub Release；工作树干净。**该 Release exe 尚未实机目视验收**（上一轮 07:25 的 exe 才有用户验收记录）。
- **加固批次实机验收（2026-12-13 15:20–15:40，真实 Dev WebView2 / Edge 158 / 150% 缩放 / 1220×780，通过 CDP 自动化驱动 + 用户手动确认）**：
  - **玻璃**：4 个宿主 Backdrop Root 违规 0；DEV 护栏重载后 0 条告警；待播抽屉展开与 60px 收起全程 `blur(28px) saturate(1.9)`、宿主自身 `clip-path: none`；右键菜单与 Toast 外层 `opacity` 均为 1、首帧即带 `url(#…)` 折射；降低透明度往返 5 次无模糊泄漏、关闭后 Tier-1 折射与 Tier-2 磨砂全恢复；侧栏连按 `Ctrl+B` 10 次状态稳定、变形期不闪模糊；Toast 在侧栏展开/折叠两种状态下相对主内容区偏差均为 0px。
  - **动效**：抽屉连点 5 次不卡死、状态与 DOM 一致；沉浸页连按 `Esc` 进出不卡死；上一首/下一首方向正确（下一首 `+1`、上一首 `-1`、>3.5s 仅回开头时方向不变）；随机播放连点 5 次（303 行）每行最多 1 个动画、无残留 transform；重新打开抽屉不触发误动画。
  - **滚动**：708 行歌单、真实 `Input.dispatchMouseEvent(mouseWheel)` 40 次 × 3 轮，rAF 帧间隔 P95 6.2ms（165Hz 满帧）、三轮一致；底栏滤镜全程保持 6 步 `selfClipped` 图（`feFlood/feImage/feComposite/feDisplacementMap/feColorMatrix/feComposite`），滚动期间无降级。
  - **用户手动确认**：最小化 / 托盘唤起后玻璃贴合正常，待机 GPU 占用回落到 0%。
  - **静态门禁**：`tsc --noEmit`、`pnpm build`、`cargo test --lib`（13 passed / 4 ignored）、`git diff --check` 全部通过。
- **护栏自身修 bug（2026-12-13 15:20）**：`devGlassGuard.ts` 最初用 `cs.backdropFilter` / `cs.maskImage` / `cs.clipPath` 读计算样式，这三个属性在 WebView2 的 `CSSStyleDeclaration` 上**读回来是 `undefined`**，与 `none` 比较恒为真，导致任何页面都刷 15 条误报、护栏完全不可用。已改为 `getPropertyValue` 读无前缀+`-webkit-` 双前缀并统一归一为 `none`。**后续任何新增检查项都不要直接读 `cs.<camelCase>` 属性。**
- **抽屉动画与材质 Dev 实机复查（2026-12-13 06:09，已随本次构建验收）**：在运行中的 Debug WebView2（Vite HMR）用高对比度黑白棋盘背景验证：修复前棋盘格在面板下仍完全清晰，确认毛玻璃确实失效；把裁切移到玻璃层后，棋盘格被稳定模糊，展开态和 60px 收起态都有毛玻璃。逐帧检查确认 Dock 打开从右侧滑入、再次点击或点关闭后向右滑出并在 340ms 后卸载；顶部收起仍为约 320ms 的平滑裁切。顶栏清空按钮收起时淡出但保留占位，chevron/X 不跳位。右键菜单实机打开时已有玻璃、圆角与缩放入场。
- **最终构建与 Release 实机验收（2026-12-13 06:16）**：`pnpm build` 通过；`cargo test --manifest-path src-tauri/Cargo.toml --lib` 13 passed、4 ignored；`git diff --check` 通过。`pnpm tauri build --no-bundle` 成功（1m51s），产物 `src-tauri/target/release/encore.exe` 7,523,840 字节，SHA256 `A99EBB6D86177A3D06B58D3C8A56DD6CEC2F21BDC3C905BAB36877DF39845358`，已启动。Release 实测：待播抽屉展开态与 60px 收起态毛玻璃正常，Dock 顶部收起/Dock 关闭滑出正常，右键菜单玻璃与圆角正常。未生成安装包或 GitHub Release。
- **本轮三项功能与抽屉透明复验（2026-12-13 05:39，Debug 实机 + Release 构建）**：`pnpm build`、`cargo test --manifest-path src-tauri/Cargo.toml --lib`（13 passed、4 ignored）与 `git diff --check` 通过。Debug WebView2 实测：Dock 气泡打开歌词抽屉，主界面不进入播放页；“歌词/待播”两个按钮可互相切换视图；真实 `BGM` 两首歌单拖动后顺序立即变化，重新进入歌单确认服务端持久化，再拖回原顺序并复核；“我喜欢的音乐”不显示拖动把手且提示“按歌单顺序排列”；抽屉打开前注入 MutationObserver/截帧，首帧已有 blur、13 帧 screencast 无透明帧。`pnpm tauri build --no-bundle` 成功（1m49s），`encore.exe` 7,523,840 字节，SHA256 `BF7B3DBF3331F5BE19FA2312B8129C04EBABE9AF2A9BCB325033EEF248CF241D`，已启动且进程响应正常。
- **moment 合并与打包复验（2026-12-13 04:56）**：`pnpm build` 与 `git diff --check` 通过；`cargo test --manifest-path src-tauri/Cargo.toml --lib` 13 项通过、4 项 ignored；`pnpm tauri build --debug --no-bundle` 构建成功并由用户实机预览确认；`pnpm tauri build --no-bundle` 成功（2m03s），产物 `src-tauri/target/release/encore.exe`，7,510,528 字节，SHA256 `9E6F29AB0E3FF663AC91406CDE96824B21D50D2F10156B2A1C43C30777211165`；已启动，窗口标题为 Encore。未生成安装包或 GitHub Release。
- **界面布局双模式复验（2026-12-12 18:53，Debug 版实机）**：
  - `pnpm build` 通过；`cargo test --manifest-path src-tauri/Cargo.toml --lib` 13 项通过、4 项 ignored；`git diff --check` 通过。
  - `pnpm tauri build --debug --no-bundle` 成功，产物 `src-tauri/target/debug/encore.exe`，已启动。
  - 设置面板新增“界面布局”分组，默认“等距边距 / 全屏封面”；实机切换“宽幅边距”“普通封面”均即时生效，`%APPDATA%\com.encore.app\settings.json` 已写入新字段，最后已恢复默认组合。
  - 修正后重新构建并启动 Debug 版；1220×780 实机截图中封面顶部约 `67px`、左侧约 `68px`，四周共用同一响应式边距；宽幅模式保持原布局。
  - `pnpm tauri build --no-bundle` 成功，Release exe 为 `src-tauri/target/release/encore.exe`（7,499,264 字节，SHA256 `CCA7E9540A59485D19D9102B072B7A9784A2F57FCDBBC5C9860065F88EB04C2C`）；未生成安装包或 GitHub Release。
- **三处小改复验（2026-12-12 15:26，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测左缘渐隐 stop 已缩到 0.75%–7.5%（曲线不变）；表头 `#` 号不再出现；搜索框 `background-color: rgba(0,0,0,0)`、仅 `borderLeft` 0.67px（1.5x DPI 下即 1px）无其它边框；无错误遮罩。截图已保存。未构建 exe、未提交、未推送。
- **歌单名投影删除与左侧渐隐像素级复验（2026-12-12 15:23，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测 `h1` 的 `text-shadow` 为 `none`、自身与附近祖先无背景层；蒙版计算样式为双层 + `mask-composite: source-in`。用 2×2 截图像素解码验证左缘渐隐：x=266（左缘起点）像素 ≈ 页面底色 `(33,26,21)`，x=330 中段 `(129,65,47)`，x=390 接近全亮 `(230,108,69)`，x=420 封面实心 `(236,114,70)`——左侧渐隐按曲线生效且封面未被交集复合清空。截图已保存。未构建 exe、未提交、未推送。
- **平滑曲线与歌单名背景复验（2026-12-12 15:19，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测蒙版为 70% 起、每 3% 一档的 11 段 smoothstep 采样（0.972→0.028→0），首尾平滑无斜率突变；歌单名下缘位于 Hero 73% 处（透明度 ≥0.97，背景无可见渐变）；无错误遮罩。截图已保存。未构建 exe、未提交、未推送。
- **曲线渐隐复验（2026-12-12 15:15，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测封面 `mask-image` 为七段曲线（65% 起、0.5/0.2/0.07/0.02 逐级下降、95% 全透明），无错误遮罩。截图已保存。未构建 exe、未提交、未推送。
- **封面加高与渐隐区扩大复验（2026-12-12 15:11，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测 Hero 高 `570px`、顶 `0`；`mask-image: linear-gradient(black 0%, black 55%, transparent 100%)` 生效（渐变区 45%）；按钮行距 Hero 底仍 `32px`；无错误遮罩。截图已保存。未构建 exe、未提交、未推送。
- **模糊带移除复验（2026-12-12 15:08，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测 Hero 只剩 2 个子元素（背景层 + 信息容器），Hero 内没有任何 `backdrop-filter` 元素；封面 `mask-image: linear-gradient(black 0%, black 70%, transparent 100%)` 生效；无错误遮罩。截图已保存。未构建 exe、未提交、未推送。
- **深色遮罩移除复验（2026-12-12 15:06，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测背景层只剩 1 个子元素（封面 `<img>`，无深色遮罩 div），`mask-image: linear-gradient(black 0%, black 70%, transparent 100%)` 生效，底部不再有黑色渐变；无错误遮罩。截图已保存。未构建 exe、未提交、未推送。
- **侧栏还原与封面渐隐复验（2026-12-12 15:03，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测展开态侧栏右缘回到 256px（与主内容区 264px 恢复 8px 间隙）；封面 `<img>` 计算样式 `mask-image: linear-gradient(black 0%, black 70%, transparent 100%)` 生效，底部 30%（约 114px）渐隐到 0；无错误遮罩。截图已保存。未构建 exe、未提交、未推送。
- **歌单 Hero 细改与侧栏贴齐复验（2026-12-12 14:59，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `invoke`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测展开态侧栏右缘 = 264px、主内容区左缘 = 264px，间隙为 `0`；Hero 背景层 `top: 0`（顶到屏幕最上）、高 380px、全宽；信息块 bottom 锚定，按钮行距 Hero 底 `32px`、内容距左 `32px`（左右下边距一致）；底部模糊条 84px 仍在。截图已保存。未构建 exe、未提交、未推送。**该贴齐方案随后被用户否掉，已还原，见下一条。**
- **歌单全幅封面 Hero 复验（2026-12-12 14:51，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，注入假 `window.__TAURI_INTERNALS__.invoke` 返回测试歌单，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测 Hero 外层与背景层同为内容区全宽（264–1203px）、高 286px，背景 `object-fit: cover`；底部模糊条 84px 高、`backdrop-filter: blur(14px)`、`mask-image` 向上渐隐；暗色渐变遮罩已生效；歌单名白色、位于内容区左缘 +32px 处；曲目列表与搜索框正常。截图已保存（`C:\Users\85106\.zcode\cli\artifacts\...\call_00_ET_...png`）。未构建 exe、未提交、未推送。
- **翻译/罗马音 120% 透明度复验（2026-12-12 14:38，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过；实测三行翻译子行计算透明度均为 `0.24`，渐入动画终点同步为 0.24，无错误遮罩。未构建 exe、未提交、未推送。
- **翻译/罗马音固定 0.2 透明度复验（2026-12-12 14:36，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测歌词三行的翻译子行计算透明度均为 `0.2` 且不再随句变化（激活句 `0.85`、未激活句 `1` 的 wrapper 透明度不影响子行）；未激活句主歌词的 `--dark-mask-alpha` 为 `0.2`，与翻译一致；渐入动画 `am-lyrics-subline-fade-in` 终点已改为 `0.2`，动画结束后仍保持 0.2。罗马音与翻译同规则（夹具无罗马音，未目视）。未构建 exe、未提交、未推送。
- **翻译/罗马音透明度复验（2026-12-12 14:33，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。实测歌词三行的翻译子行计算透明度均为 `1`（改动前核心样式为 `0.3`），与所在句主歌词透明度一致；句外层 `line-wrapper` 仍由播放器动态写入整句透明度（当前夹具下激活句 `0.85`、未激活句 `1`），翻译/罗马音随句一起变亮变暗。罗马音选择器与翻译同规则（夹具无罗马音，未目视）。未构建 exe、未提交、未推送。**该方案已被用户否定，随后改为固定 0.2，见下一条。**
- **封面与标题/进度条块动画复验（2026-12-12 14:28，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，未构建 exe）**：`pnpm build`（`tsc && vite build`）通过。点已激活的「歌词」切到唱片时，rAF 采样确认封面块与详情块（标题+进度条+播控+音量）分别以 `matrix(0.818/0.775, …, translate …)` 起步、约 400ms 缓动到 `transform: none`；详情块中心从左列下方滑到右侧（约 322→850px），尺寸随缩放平滑还原；反向切换同样走同一路径，结束后两个块的内联 `transition/transform/transformOrigin` 均被清空、`lyricsPressed` 状态正确，无 vite 错误遮罩、无横向溢出。未构建 exe、未提交、未推送。
- **唱片按钮移除与歌词/待播开关复验（2026-12-12 14:24，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。Dock 实测只剩「歌词 / 待播 / 动态 / 译」，无「唱片」按钮；点已激活的「歌词」按钮回到唱片模式（两按钮均未按下、无歌词面板），再点回到歌词模式；「待播」同样可开可收。位移动画用 rAF 采样确认：1920×1080 下播放器中心 884→960px（正向）与反向 960→514px，`transform` 由 `translate(-76px,-51.6px)` 缓动到 `none`、约 400ms 结束，结束后内联样式被清理、类 `transition` 恢复为 `width`；940×620 窄窗口下唱片（766px 横向）与歌词（播放器 79–423、歌词 484–893）均无横向溢出；无 vite 错误遮罩。未构建 exe、未提交、未推送。
- **沉浸页播放器中心定位复验（2026-12-12 13:00，当前工作区独立 Vite 预览 `http://localhost:1421/?preview=1`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。歌词内容盒中心与播放器中心的目标中点误差：1440×900 为 `0px`、1220×780 为约 `0.01px`、940×620 为约 `0.008px`、1920×1080 为 `0px`；四种尺寸均无横向溢出。右侧歌词盒在宽窗口保持 `600px`，窄窗口按剩余空间收缩。纯唱片模式播放器中心与舞台中心误差为 `0px`；待播模式显示 10 个队列按钮且无横向溢出。未构建 exe。
- **沉浸页左侧播放器 margin 对称复验（2026-12-12 12:41，浏览器开发预览 `?preview=1`，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。1440×900 时舞台左右 padding 与播放器到歌词区间距均为 `76px`；1220×780 时均为 `66.3px`；940×620 最小窗口时均为 `52.7px`，三种尺寸均无横向溢出。1920×1080 时均为 `76px`；纯唱片模式播放器中心与舞台中心误差为 `0px`。940×620 下左侧播放器内容高度超过舞台高度，属于原有低高度窗口的垂直空间限制，本轮未扩大范围处理。
- **沉浸底部引导横条与右键菜单模糊复验（2026-12-12 12:28，浏览器开发预览 `?preview=1`，1440×900，未构建 exe）**：`pnpm build`（`tsc && vite build`）与 `git diff --check` 通过。沉浸页中将指针移出底部热区后，底部引导按钮计算为距底 `10px`、`112×32px` 命中区、`opacity: 1` 且可接收指针；悬停其中心后引导条变为 `opacity: 0`/`pointer-events: none`，现有「歌词视图」Dock 按钮可见。主页对歌曲右键后，菜单 `LiquidGlass` 节点的 `backdrop-filter` 为 `blur(10px) saturate(1.65) url(#...)`，并检测到新增 `feGaussianBlur`（对应 `optics.blur: 4`）；预览截图确认菜单后的卡片内容已柔化。未构建 exe。
- **歌词句间距与渐入复验（2026-12-12 09:08，浏览器开发预览 `?preview=1`，1440×900，未构建 exe）**：`pnpm build`（`tsc && vite build`）通过；实际计算样式确认句行上下 `16.8px`（30px 字号下的 `0.56em`），有翻译句的底部 `2.4px`（`0.08em`），翻译内部间距 `6.75px`（`0.45em`），`am-lyrics-subline-fade-in` 已生效；罗马音使用同一选择器规则。未改液态玻璃。
- **上轮歌词句间距复验（2026-12-12 08:59，未构建 exe）**：`pnpm build`（`tsc && vite build`）通过；当时句行容器上下为 `padding-block: 0.44em`，翻译/罗马音的 `0.45em/0.3em` 内部间距保持不变，未改液态玻璃或其它布局；随后本轮已按新要求调整为 `0.56em`。
- **本轮三项改动复验（2026-12-12 08:28，浏览器开发预览 `?preview=1`，1440×900，未构建 exe）**：
  - `pnpm build`（`tsc && vite build`）与 `cargo check --manifest-path src-tauri/Cargo.toml` 通过；`cargo test --lib` 13 项通过、4 项 ignored（含 `loads_legacy_settings_with_dynamic_bg_defaults` 兼容路径）。
  - 播放栏：Dock 内容层实测 72px、中央胶囊 58px（原 80/64），胶囊背景仍为全透明；暗色下 Dock 发丝线计算样式已用 `rgba(0,0,0,0.3)`（原 0.42），亮色变量 `0.045`，`.lg-body-glass` 的 `blur(3px) saturate(1.55) url(#...)` 未变（液态玻璃保持）。
  - 罗马音开关：无罗马音的预览夹具下「音」按钮不出现；临时给夹具注入 `romalrc` 后按钮出现且紧挨「译」按钮，点击后 `data-show-romaji` 与 `aria-pressed` 翻转、罗马音行 `opacity` 变 0 但行高不变（占位保留），再点恢复显示。测试用夹具已还原，未保留在代码里。实机（真实日语歌曲 + Release 版）未验收。
- **播放栏去第二层玻璃复验（2026-12-12 08:14，浏览器开发预览 `?preview=1`，1440×900）**：`pnpm build`（`tsc && vite build`）通过；DOM 计算样式确认中央胶囊 `backgroundColor: rgba(0,0,0,0)`、`borderTopWidth: 0px`、`backdropFilter: none`；外层 Dock 的 `.lg-body-glass` 仍为 `blur(3px) saturate(1.55) url("#lg6-v1")` 且各层 960×80 全尺寸，液态玻璃未受影响。未重新构建 Release exe，实机观感待用户验收。
- **Release 独立 exe 打包（2026-12-12 05:33，对应提交 `70502bf`）**：`pnpm tauri build --no-bundle` 成功（1m51s），产物 `src-tauri/target/release/encore.exe`，7,492,096 字节，SHA256 `60CE3BDB42AA9E24570071F445E2554DEB3D9B9C33959C04D8831A9A0BB78623`；未生成 NSIS/MSI 安装包，未创建 GitHub Release。已启动新版（进程路径确认为该文件，窗口可见、未最小化、WebView2 子进程正常）。**界面内容未目视确认**：截图时软件窗口被前台浏览器窗口遮挡，只截到了浏览器；用户尚未对新 Release 版给出验收结论。
- **Debug 版实机确认（2026-12-12 05:28，用户验收通过）**：`pnpm tauri build --debug --no-bundle` 成功（31s），产物 `src-tauri/target/debug/encore.exe`（30,176,256 字节），已启动并由用户目视确认「可以了，不错」。启动后停在沉浸播放页（恢复上次关闭时的状态），封面、歌名、红心与歌词渲染正常，暂停时封面保持原大小。Release 版 exe 未重新构建，仍是 2026-12-12 04:29 的旧文件；用户未要求重新打包 Release。
- **罗马音接入复验（2026-12-12 05:20）**：`pnpm build`（`tsc && vite build`）通过；`cargo test --manifest-path src-tauri/Cargo.toml --lib` 13 项通过、4 项 ignored。用后端真实的 eapi 加密通道对《夜に駆ける》(1409311773) 做联网测试，`romalrc` 正确返回（首行为 `[by:K8SAY]`，其后为带时间轴的罗马音，含一条空时间行）；解析逻辑用脚本验证了「逐字歌词 + 罗马音」「逐行歌词 + 罗马音」「无罗马音 / 空字符串」「元数据行与空时间行」等情况，空行被过滤、无罗马音的行保持为空。**未验证**：未重新构建 Release exe，未在真实 WebView2 窗口中播放日语歌目视确认；逐字歌词下罗马音是按 300ms 容差对齐 `yrc` 行时间的，只抽查过 1 首歌，个别歌曲可能出现罗马音错行或不显示。
- **朋友分支合并复验（2026-12-12 05:15，浏览器开发预览，非 Release 实机）**：`pnpm build`（`tsc && vite build`）通过。逐文件比对确认 `LiquidGlass.tsx`、`lib/liquid-glass.js`、`liquid-glass.d.ts`、`LyricsOverlay.tsx`、`PlayerBar.tsx`、`DynamicBgPopover.tsx`、`App.tsx`、`index.css`、`TitleBar.tsx`、`AutoHideScrollbar.tsx` 与 `main` 完全一致；侧栏、待播抽屉、右键菜单、播放栏的外层玻璃圆角保持 20 / 20 / 16 / 24px。预览实测：沉浸页播放中主封面缩放 1（344px），暂停后仍为 344px、缩放 1（改动前会缩到 0.78）；设置弹窗分组 18px、分段选中块 12px、右键菜单项 14px 观感正常；歌单滚动后的顶栏渐隐、侧栏与播放栏玻璃均正常。未重新构建 Release exe；歌单页歌曲行圆角（14px）在浏览器预览中无法加载真实列表，未做截图确认。
- **底部 Dock 即时收起复验（2026-12-12 04:30，Release exe + DevTools 协议）**：`pnpm build` 与 `pnpm tauri build --no-bundle` 通过（2m08s），`encore.exe` 7,491,584 字节，SHA256 `997BEA8630618A1AAADB8548EB5C836BDBA636DD10C0B5E09D15DAD659E953C9`。真实鼠标轨迹验证：胶囊实际约 362×41px；在胶囊左侧 20px 仍保持，45px 时收起；胶囊上方 9px 收起；窗口底边胶囊正下方保持 2.5s；窗口左下角收起；回到胶囊立即出现。首屏 2.4s 自动展示保留，鼠标移出胶囊区域会提前收起。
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
- **唱片模式左右分栏复验（2026-12-11 20:30）**：
  - `pnpm build` 通过；
  - 开发预览（内容区约 1039×881）与 Release 窗口（1220×781）均实测唱片页为左封面、右信息/播控两栏，整体水平居中且无横向溢出；切回歌词、待播后布局保持原状；
  - `pnpm tauri build --no-bundle` 成功（1m46s），产物 `src-tauri/target/release/encore.exe`，7,491,584 字节，SHA256 `CCA9A102CABE9B0F6DD11C8EBA72070B014929D0FA297C68322CBF117CA84D75`；Release 窗口已启动并停留在唱片页。
- **文字裁切、自动滚动条与 Dock 复验（2026-12-11 20:55）**：
  - `pnpm build` 通过；Chrome 1220×800 开发预览确认曲名下伸字母完整显示。
  - 歌单页：滚动条默认隐藏，滚轮后淡入；真实 1236 首歌单中拖动滑块可从约第 5 首直接跳至第 724 首。
  - 歌词页：长歌词滚轮后滑块出现，拖动后歌词位置同步跳转；轨道线仅在指针靠近时显示。
  - Dock：实测自动下滑收起、底部接近重新拉起；动态背景面板打开 2.8 秒后 Dock 仍保持显示，关闭面板后恢复自动收起。
  - **本轮 Release 独立 exe 构建**：`pnpm tauri build --no-bundle` 成功（1m51s），产物 `src-tauri/target/release/encore.exe`，7,491,584 字节，SHA256 `2E0E7C05F42134EB1E6B075A3AA8AD9CA2E1D43F68714A265EE3274424BFF446`；最终版已启动（PID 42760）。
- **滚动卡顿修复复验（2026-12-12 01:42，全部在浏览器开发预览中，非实机）**：注意：下面的数字说明改动在预览环境里有效，但**不代表卡顿已解决**——用户随后在实机 debug 版上体验，反馈仍然卡（见「已知问题与坑」与「下一步」）。
  - `pnpm build`（`tsc && vite build`）通过；未运行 `pnpm tauri build --no-bundle`，未生成新的 Release exe。
  - 1238 行歌单、1220×800：修改前 25.9–28.2ms/帧、掉帧 31–38 帧；修改后 3 轮为 11.0 / 11.4 / 12.2ms、掉帧 0 / 1 / 0 帧。
  - 窗口 1600×900 与 1920×1080：修改后 11.0–11.7ms/帧、掉帧 0–2 帧；播放栏贴图被限制在约 11.0 万像素。
  - 2408 行歌单（滚动距离 6000px）：修改后 15.2–18.0ms/帧、掉帧 13–20 帧；同场景关闭全部玻璃为 10.9–12.5ms/帧。
  - 侧栏收起态：导航胶囊贴图 224×68（仍为 2 倍），截图确认圆角与折射正常；滚动 11.1–14.5ms/帧、掉帧 0–9 帧。
  - 观感对比（同一滚动位置截图逐像素比较）：整块播放栏 3.64% 的像素有细微差异，差异明显的 47 个像素全部位于四个圆角弧线，直线边缘、中间区域、折射区域无差异明显像素；圆角放大 8 倍目视无锯齿差异。
- **滚动卡顿实机定位与复验（2026-12-12 02:30–03:30，全部在真实 WebView2 中，通过 DevTools 协议录制真实滚轮）**：环境为 Edge 158 内核、窗口 1220×780、**系统缩放 150%（dpr 1.5，实际渲染 1830×1170）**、1237 行歌单、每轮 40 次滚轮事件间隔 25ms；下列数字均为同一页面内两种版本**交替测量**各 3 轮的均值，单位为一次滚动过程中的累计值。
  - **改动前（9 步滤镜 + 11 万像素贴图）**：合成器线程忙碌 36%，绘制耗时 451ms，滚动相关帧丢弃率 5%。
  - **第 3 轮后（6 步滤镜）**：合成器忙碌 28%，绘制耗时 321ms（↓29%），丢弃率 0%。
  - **最终（6 步滤镜 + 7.4 万像素贴图）**：合成器忙碌 21%，绘制耗时 210ms（相对最初 ↓53%），滚轮输入到上屏延迟 P95 由 33ms 降到 18ms，丢弃率 0%。用户实机主观反馈「已经流畅不少了」。
  - 观感：最终版与改动前同一位置截图逐像素比较，播放栏 16.6 万个像素中差异明显的只有 85 个（0.05%），全部位于上下边缘的抗锯齿过渡带；边缘放大 6 倍目视无瑕疵。顶部胶囊与侧栏胶囊同样做了截图放大对比，观感一致。
  - 本轮 `pnpm build`（`tsc && vite build`）通过；`pnpm tauri build --no-bundle` 成功（1m56s），产物 `src-tauri/target/release/encore.exe`，7,491,584 字节；未生成安装包。最终版 exe 已启动。
- **顶栏隔断修复复验（2026-12-12 04:05，正式版 exe 实机）**：滚动后遮罩矩形为 `[0,0,1220,124]`（覆盖全窗口）；`y=30` 处横向采样，侧栏右边缘两侧由修复前的 `24,40,51 → 22,28,34` 变为 `21,24,28 → 20,23,28`，连续无跳变；侧栏自身在遮罩底边 `y=124` 处亮度保持不变，没有引入新的横向台阶；回到列表顶部时遮罩 `opacity` 为 0。用户目视确认「没啥问题了」。`pnpm build` 与 `pnpm tauri build --no-bundle`（1m48s）均通过。

## 未验证 / 待确认
- **高斯模糊玻璃模式（含 17:12 的边缘加强）尚未在真实 WebView2 / Release exe 中验收**：本轮验证全部在浏览器内核的独立 Vite 预览（`?preview=1` 夹具）里完成，**未构建 exe、未在真实 WebView2 窗口与真实歌单滚动下实测**。以下三项待补：
  1. **滚动性能**：本模式理论上只少了一次算术合成（`k2=0`）而不改变滤镜步数与贴图像素数，绘制成本应与关闭时持平或略低；但**未用 `Tracing.start` + 真实 `mouseWheel` 实测**，不能下结论。
  2. **右键菜单 / Toast / ConfirmPrompt / 登录与收藏弹窗**：预览夹具下未逐个打开验证（右键菜单与 Toast 的宿主在验证时未挂载）。
  3. **沉浸页**：沉浸页内没有任何 `LiquidGlass` 宿主（其 Dock 是纯 CSS 胶囊），预期无变化，但未实机确认。
- **高斯模式只覆盖 `LiquidGlass` 体系**：`dialog.am-dialog::backdrop`（`src/index.css:972` 的 `backdrop-filter: blur(10px)`）不是玻璃组件，本模式不涉及；`App.tsx:411` 的侧栏环境光晕层（`filter: blur(28px)`）也不受本模式影响。若用户期望「所有看起来像玻璃的东西都变纯高斯」，这两处需要单独确认。
- **加固批次仍缺的三项（2026-12-13 15:40）**：① **跨屏 DPI 切换**未验证（需要不同缩放比的第二块屏）；② **系统「减弱动态效果」**下未实跑（CSS 通用降级 + `useAnimatedPresence`/`useDialogTransition` 的 reduced-motion 分支都只过了静态检查）；③ **滚动性能没有做加固前后的 A/B**——本轮只测了当前值（真实滚轮 P95 6.2ms、165Hz 满帧、底栏 6 步滤镜全程在），**不能断言相对加固前没有退化**，P0-4 单一 Observer、P0-5 不再销毁重建、P2-3 移除常驻 `will-change` 这三项对绘制耗时的影响仍未知，要下结论必须按 `docs/encore finale.md` 4.4 用 `Tracing.start` 与加固前基线交替测量。
- **DEV 护栏的误报/漏报边界**：`devGlassGuard.ts` 在本轮实跑中确认为 0 告警、0 违规，但只在「首页 + 708 行歌单 + 抽屉/菜单/Toast/降低透明度」这条路径上验证过；沉浸页、登录弹窗、收藏弹窗、本地音乐页等路由下是否会误报未逐一走查。
- **`useFlipReorder` 的 `signature` 语义只验证了随机播放**：队列增删（`queue.length` 变化）时只刷新基线不动画这一分支未单独构造用例。
- **护栏豁免规则（2026-12-13 07:40 追加）**：窗口外壳（`App.tsx` 根节点）带 Tailwind `isolate` 是有意的层叠上下文，且位于所有 `LiquidGlass` 宿主之上，不构成玻璃层与其背景之间的 Backdrop Root。护栏通过 `data-lg-root="true"` 豁免它，否则任何 DEV 运行都会刷一条误报。`LyricsOverlay.tsx:1083` 的内联 `isolation: isolate` 不影响护栏——沉浸页内没有任何 `LiquidGlass` 宿主，该节点永远不会出现在被巡检的祖先链上。
- **新分层裁切尚未做逐帧性能量化（2026-12-13 06:16）**：Release 中目视确认毛玻璃与 320ms 收起/滑出动画正常，但未用 Tracing 对新的玻璃层 `clip-path` 过渡做帧耗时统计；若后续实机感到收起掉帧，再补测。
- **歌单拖动排序只实测了 2 首的 `BGM` 歌单（2026-12-13）**：全量顺序提交对几十至上千首歌单的实际耗时、接口长度上限与失败提示仍需抽查；未订阅/非本人歌单已正确禁用拖动。
- **Release 版抽屉透明修复待用户目视验收（2026-12-13）**：13 帧 screencast 与首帧样式检查均在 Debug WebView2 完成；Release 已启动，最终观感仍需用户确认。
- **grid 排版未做逐项测量（2026-12-13 更新）**：本轮已随 moment 合并完成构建并启动 Debug/Release，用户确认预览无问题；但歌词/待播/纯唱片三种模式与窄窗口堆叠未逐项测量，`grid-rows-[minmax(0,1fr)]` 对 AMLL 高度的影响仍建议实际使用确认。
- **moment 新增交互未逐项实机验收（2026-12-13）**：随机重排/FLIP、右键按住拖动、待播历史点播、简介「全部」弹窗等只经过构建与主界面预览，未逐项操作验收；F11 真全屏已于 2026-12-13 16:26 补验。
- 首次 ALAC 转码在真实机器上约 3.6–25 秒（取决于文件长度/采样率），期间是缓冲状态；第二次同曲应立即开始。
- 未验证多声道 m4a、带复杂 MP4 加密的异常文件、网络盘/移动硬盘断连后的重新扫描行为。
- 退出或托盘退出时，`beforeunload` 的异步上报是否来得及完成，尚未验证。
- 新的“10 秒切歌 / 暂停 60 秒”上报时机尚未在真实 UI 验证；新版已启动，等待实测。
- 便携包未在另一台 Windows 电脑上实测 WebView2 运行时、SmartScreen 提示与解压目录启动。
- 搜索结果插播后的实际播放顺序、原队列续航，以及大歌单在真实 WebView2 中的首屏速度尚未实机验证。
- **实机测量的环境局限**：滚动卡顿的实机数字只在 150% 缩放、165Hz、RTX 4070 这一台机器上测过；测量用的是开发版窗口（WebView2 加载开发服务器页面，内核与正式版相同），不是 Release exe 本身。125% / 200% 缩放、60Hz 显示器、集显机器上的表现未验证。
- 2408 首的超大歌单没有在实机上重测（本轮只测了 1237 行）。
- **`MAP_AREA_BUDGET = 74_000` 是 150% 缩放下的下限**：再往下（约 4 万像素）播放栏上下边缘的高光线会出现可见偏移（2000 多个像素明显不同）。在 200% 缩放或曲率更大的玻璃上，7.4 万像素是否仍然不可见**尚未验证**，换屏幕缩放比例后需要重新截图对比。
- 新的 5 套动态背景样式、Rust `get_track_bpm` 在线切片分析（未缓存网易云曲目）与 Release `encore.exe` 实机观感待用户最终验收。
- 唱片模式右栏的超长曲名/多艺人极端文案仅沿用现有跑马灯与截断逻辑，未单独构造测试。
- 触摸板惯性、超高分屏缩放和 reduced-motion 下的滚动条手感未单独验收。

## 已知问题与坑
- **高斯模糊玻璃模式的三条实现红线（2026-12-13，违反任一条都会让玻璃静默失效或闪帧）**：
  1. **禁止用 `specular: 0` 实现「去材质」**：`specular` 参与 `liquid-glass.js` 的 `structure` key（`${chroma>0}|${blur>0}|${specular>0}`）与贴图 `mapKeyOf`，置 0 会重建滤镜图并重生成位移贴图，首帧落回 CSS fallback 闪一下。必须走新增的 `material: false`（只改 `graph.rimAdd` 的 `k2` 属性）。
  2. **禁止把 `gaussianGlass` 加进 `LiquidGlass.tsx` 生命周期 Effect 的依赖数组**：会导致 `createGlass` 被 `destroy()` 后重建，触发护栏 P0-5 明令禁止的破坏性重建。它只属于「增量 Effect」。
  3. **禁止复用 `data-lg-reduced` 通道**：`index.css` 的 `.lg-host[data-lg-reduced="true"] .lg-body-glass { backdrop-filter: none !important }` 会连模糊一起关掉，与「保留模糊」的需求互斥；新模式必须用独立的 `data-lg-gaussian`。
- **高斯模式的持久化位置与 `reducedTransparency` 一致（localStorage 而非 `settings.json`）**：键为 `encore:gaussian-glass`。若将来要随 `settings.json` 迁移/备份，需同时改 `types/music.ts`、`useUiStore.ts` 的 `normalizeSettings`、`src-tauri/src/storage.rs` 的结构体 + `Default` impl + legacy 兼容单测，并接受「首帧先用液态材质、`loadSettings()` 后才切换」的窗口。
- **禁止无差别杀浏览器进程（2026-12-13 事故）**：本轮 agent 两次执行 `Get-Process chrome | Stop-Process -Force`，把用户自己的全部 Chrome 窗口连同标签页/登录态一起杀掉，且无法恢复。根因是启动 Chrome 时没带 `--user-data-dir`，直接接进了用户真实 profile。**规则**：任何情况下都不要用进程名批量杀浏览器；需要自动化浏览器时必须用独立 `--user-data-dir` 起隔离实例，并且先征得用户同意。Encore 自带的 WebView2 同理——不要杀 `msedgewebview2.exe`。
- **本机 9334 端口不是调试遗留**：`127.0.0.1:9334` 由用户自己的 `C:\Users\uu03\.zcode\tools\token-bar\token_bar_cdp.js`（node，12/11 起）持有，与 Encore 无关，不要当成自己的进程关掉。要给 Encore 开 CDP 请用别的端口（历史约定是 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`）。
- **ALAC 转码缓存体积较大**：19 个样本全部转 24-bit WAV 约 2.87 GB；当前沿用现有 `audio-cache` 的 LRU 上限，用户当前设置为 5 GB。缓存清空后下次播放需要重新转码。
- **Symphonia 不提供 ALAC 位深**：`codec_params.bits_per_sample` 对 ALAC 常为 `None`，必须使用 Lofty 索引中的 `bitDepth` 决定输出 16/24-bit；不要把 MP4 `stsd` 的 `sample_size` 当作有效位深。
- **内嵌歌词不可同步**：样本中的 `©lyr` 是无时间轴纯文本，必须优先 sidecar lrc；没有 lrc 时宁可显示无同步歌词。
- **m4a 全量转码**：当前为稳妥支持 ALAC，所有 m4a 都走 WAV 转码；如果未来确认 AAC 可直接由 WebView2 播放，可仅对 ALAC 转码以降低等待。
- **开发版会占用同一应用数据**：`local-library.json`、`playback.json` 与 release 版共用 `%APPDATA%\com.encore.app`，同时启动两个版本可能互相覆盖播放状态。首次从旧版升级启动时会自动从 `%APPDATA%\com.musiclite.app` 迁移配置、登录态、本地库与缓存。
- **目录迁名后的首次编译提示**：本地目录由 `E:\music-lite` 改为 `E:\encore` 后，`src-tauri/target` 缓存中保留旧绝对路径，下次首次运行 `cargo` 或 `pnpm tauri build --no-bundle` 可能触发一次全量重编（约 2 分钟），之后恢复增量编译。
- **旧线程“网易云完全不上报”结论已过时**：当前代码已有 `ncm_report_play` → `/api/feedback/weblog` 的 `startplay`/`play` 日志（`src-tauri/src/lib.rs:410`、`src-tauri/src/ncm/mod.rs:1059`、`src/hooks/useAudioEngine.ts:64`），切歌、播完和 `beforeunload` 时按实际有效播放秒数上报，本地歌曲跳过。后续排查不要沿用 `E:\music-lite` 旧会话的旧结论。
- **上报来源字段未按页面类型传入**：`resolvePlaySource` 只区分私人 FM 与歌单；专辑、艺人、每日推荐等入口调用 `playTrackList` 时没有传来源，统一上报 `source="list"`、`sourceId=歌曲 ID`。后端虽支持 `album`/`dailySongRecommend`，前端从未发送，可能影响网易云的来源归类。
- **歌单滚轮掉帧：实机已定位，两项修复后明显改善（2026-12-12）**：剩余卡顿来自播放栏的 SVG 滤镜，不是列表。第 3、4 轮修复后，实机播放栏绘制耗时由 451ms 降到 210ms、滚动掉帧由 5% 降到 0%，用户反馈「已经流畅不少了」。**下面的「根因」「成本归属」「成本与贴图像素数成正比」等条目是浏览器预览环境下的结论，部分已被实机测量修正**：实机上贵的不是折射量，而是滤镜里逐块的像素合成步骤；去掉高光或铺底会改变观感，不可用。当前剩余的最大成本是镜面高光（约占剩余绘制耗时的一半），详见「下一步」。
  - **根因（实测）**：成本由播放栏 SVG 折射滤镜里那张位移贴图的**像素总数**决定，与贴图内容、宽高比例、播放栏面积、背后内容都无关。同一份 9 步滤镜，贴图 1848×160（约 30 万像素）时约 23–28ms/帧、掉帧 32–38 帧；924×80（约 7.4 万）时约 11.5ms；462×40 以下约 6–7ms、不掉帧。像素数超过约 20 万后成本明显上升。把贴图内容换成全透明或纯色，成本不变。
  - **成本归属**：修复前关闭播放栏的 `backdrop-filter` 可从约 28ms 降到 7.5–12ms，关闭全部玻璃降到 7.4–9.9ms；纯 CSS 模糊本身很便宜（只有 `blur(3px) saturate(1.55)` 时 6.8–7.0ms）。左侧栏与顶部胶囊单独影响很小（Gemini 提出的「侧栏陪跑」实测不成立，「标题胶囊反复挂载」方向正确但非主因）。修复后在 2408 行下关闭播放栏只能再省 3–4ms，关闭全部玻璃为 10.9–12.5ms，即超大歌单的残留成本主要来自列表本身。
  - **已验证走不通的路**（不要重复）：(1) 缩小播放栏折射范围——中间 LCD 胶囊底色仅 7.5% 不透明，靠玻璃模糊才不透明，收窄后背景文字透出。(2) 降低贴图分辨率到 0.5 倍——滚动最流畅，但播放栏最外沿一整圈像素会变（差异像素 1653 个，分布在上下直线边缘），观感有变化。(3) 把贴图沿宽度拆成 2–4 张——掉帧降到 3–7 帧，但拼接步骤有成本，不如直接限制像素数。(4) 给滚动容器加 `isolation: isolate` 或 `contain: strict`——无效。(5) 直接修改现有 `<filter>` 节点的属性（删折射步骤、改 scale、补 `x/y/width/height`）——测不出变化，浏览器很可能没有采用修改；要做滤镜对照实验必须新建节点并改引用。
  - **更正上一轮的源码结论**：上一轮写「`feDisplacementMap` 是 SkSL runtime shader、没有 CPU 回读」，这是第一个子代理的报告，**与本轮实测不符**。第二个子代理查到的是相反结论（Skia 的 displacement map 只有 CPU 实现），但它也无法解释实测现象（删掉折射步骤成本不变）。浏览器内部的确切机制**尚未确认**，目前只有「成本与贴图像素数成正比」这一条实测结论可靠，不要在此基础上继续推断源码行为。
  - **测试方法的坑**：测量脚本必须用 rAF 按真实经过时间驱动滚动（恒速）；用 `setInterval` 驱动会被慢帧拖累，得到混合节奏的失真数据。页面内单次 `evaluate` 上限 3 秒，长测量需后台运行后再取结果。测试浏览器刷新率约 165Hz、静止帧约 6ms，绝对值比 60Hz 实机更苛刻，只适合做组间相对比较；确认过是 RTX 4070 硬件渲染，不是软件渲染。偶发单轮平均 >100ms 属于测试故障，应剔除。在浏览器预览里加载歌单需要伪造 `window.__TAURI_INTERNALS__.invoke`（`PlaylistView` 在非 Tauri 环境会直接跳过数据加载）。**两个会制造「假修复」的坑**：用 `innerHTML` 重建 `<filter>` 会得到 XHTML 命名空间的节点，浏览器不再把它当 SVG 滤镜，折射静默失效但滚动变流畅；给构建器传占位符当贴图地址会让贴图加载失败，同样表现为「流畅」但实际没有折射。做滤镜对照实验后必须截图并做像素对比，确认折射还在。
- **Dock/顶部胶囊的 backdrop-filter 成本（2026-12-12 已更正）**：此前的判断是「列表滚动时每帧都要重新计算整块玻璃，`Layerize` 和合成线程耗时偏高是主因」，本轮实测不支持这个说法。滚动期间主线程没有长任务，`long-animation-frame` 也未记录到任何帧；真正的成本来自折射贴图的像素数（见上一条）。给贴图设上限后，同一场景下成本已从约 25–28ms/帧降到 11–12ms/帧，玻璃外观不变。
- **行内封面制造过多合成层**：`.am-cover-hairline` 带 `transform: translateZ(0)`，歌单每一行的 42px 封面都会单独合成。已在 `.am-track-row` 内取消该提升（其它位置保留）。实测它只是次要因素：2408 行歌单在所有玻璃都关闭时仍需 10.9–12.5ms/帧，超大歌单的残留掉帧主要来自列表本身。
- **content-visibility 在超大歌单上也有成本**：`.am-track-row` 使用 `content-visibility: auto`。本轮实测把行内容全部隐藏并取消逐行 `content-visibility` 后，滚动成本只从 25.9ms 降到 21.3ms（当时播放栏贴图尚未限缩），说明它不是主因；但在播放栏修复之后，它成了 2408 行歌单残留掉帧的可能来源之一，**这一点尚未单独验证**。
- **液态玻璃不能做可见降级**：Dock 的完整观感依赖 SVG 背景位移和镜面高光；仅保留 CSS 模糊、去掉 SVG 折射或简化图元，都会让底部播放栏肉眼可见地失去液态玻璃。用户明确不接受滚动时玻璃消失、停下再恢复，因此任何性能方案都不能改变滚动期间的外观。本轮的贴图像素上限满足这一约束（圆角弧线上有 47 个像素存在可测差异，正常尺寸下不可见）。
- **打包与发布约定**：每次收工后直接提交并推送至 GitHub，但用户不需要 NSIS/MSI，也不需要 GitHub Release；后续独立 exe 只运行 `pnpm tauri build --no-bundle`。
- **歌词滚动条依赖 AMLL 内部字段**：当前读取 `@applemusic-like-lyrics/core 0.7.2` 的 `scrollEngine.offset/minOffset/maxOffset`，拖拽通过合成 `wheel` 事件驱动；升级 AMLL 后必须复验这些运行时字段和拖动手感。

## 下一步

### 优先：高斯模糊玻璃模式收尾（2026-12-13 17:26，已构建独立 exe 并推送）

1. **用户实机验收**：确认「高斯模糊玻璃」开启后底栏/侧栏/抽屉/胶囊的观感是否符合预期（材质消失但透明、折射、模糊都在），以及与「降低液态玻璃透明度」同开时是否期望的行为。**17:12 已按用户反馈把边界从「无边缘」加强为双层高对比线条（外圈暗线 + 内圈亮线），用户已确认「效果不错」；若仍嫌重/嫌轻，只需改 `--lg-gaussian-edge-dark` / `--lg-gaussian-edge-bright` 两个变量（`src/index.css`，浅色/深色各一对），不要改规则本身。**
2. ~~**确认后构建 + 推送**~~：**已完成（2026-12-13 17:24）**。`pnpm tauri build --no-bundle` 产出独立 exe（7,523,840 字节，SHA256 `D1F768F1D16703541D2F6A8BE805EE524A4714A27FA5B9AC84702C7E50499595`），未生成 NSIS/MSI、未创建 GitHub Release，已按约定提交推送 `origin/main`。
3. **补真实 WebView2 验证**：用 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` 起 Release exe，在千首歌单上对「高斯开/关」交替用 `Tracing.start` + 真实 `mouseWheel` 测绘制耗时，确认 `k2=0` 没有带来意外回归（预期持平或略低）。
4. **补齐未走到的宿主**：右键菜单、Toast、ConfirmPrompt、登录/收藏弹窗各打开一次，确认材质同样消失且玻璃未失效。

### 优先：补齐加固批次剩下的三项验证

本轮加固已实机验收并提交，剩下三项按顺序补：
1. **滚动性能 A/B**（唯一可能藏回归的一项）：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` 启动，`Tracing.start` + 真实 `mouseWheel`，把加固后与加固前（`0cc854a`）**在同一页面交替测量**，比 jank / P95 / 绘制耗时。本轮只测了加固后的绝对值（真实滚轮 P95 6.2ms、165Hz 满帧），不足以证明没有退化。
2. **跨屏 DPI**：在不同缩放比的显示器之间拖动窗口，确认底栏与胶囊边缘不糊不错位（验证新增的 `devicePixelRatio` 监听）。
3. **系统「减弱动态效果」**：关闭 Windows 动画效果后走一遍抽屉/沉浸页/弹窗，确认瞬间完成且功能不受阻。

### 已确认无需再做的排查

- 「弹窗退场中途重开被旧定时器关掉」**不是真 bug**：`useDialogTransition` 的重开路径只在 `<dialog>` 仍可交互时才有意义，而模态遮罩会挡住外部触发按钮（实测 `elementFromPoint` 命中 `DIALOG`），真人鼠标不可达。2026-12-13 曾据此改过 `useUiStore`/`useDialogTransition`/`SettingsDialog`/`LoginDialog`，验证后已全部撤回，这四个文件现无该部分 diff。

### 滚动卡顿（实机已定位并修复一半以上，仍有空间）

**现状（2026-12-12）**：剩余卡顿已经在真实 WebView2 中定位——来源是底部播放栏的液态玻璃，不是歌曲列表。已落地两项改动（均已随 `39f0e6f` 提交，请保留、不要回退）：
- `src/lib/liquid-glass.js` / `src/lib/liquid-glass.d.ts` / `src/components/LiquidGlass.tsx`：`selfClipped` 选项，滤镜省掉三步多余的「玻璃内外拼接」；
- `src/lib/liquid-glass.js`：`MAP_AREA_BUDGET` 由 `110_000` 调到 `74_000`。

效果（同页面交替测量，1237 行歌单，150% 缩放，165Hz）：播放栏绘制耗时 451ms → 210ms，合成器忙碌 36% → 21%，滚轮延迟 P95 33ms → 18ms，滚动掉帧 5% → 0%。观感不变。用户实机反馈「已经流畅不少了」。

**约束（用户明确要求，不能违背）**：
- 不能降低液态玻璃的观感。滚动时玻璃不能消失、不能变样，也不能「滚动时降级、停下后恢复」。
- 用户不懂开发，汇报时用中文、先讲结论再讲细节，不要只堆术语和数字。
- 动手改之前先说明打算怎么改；改动前后都要给出可对比的数据。

**接下来还能做的（按预期收益排序，均未验证）**：
1. **镜面高光是现在最贵的一步**：在当前 6 步滤镜里单独去掉它，绘制耗时从 277ms 降到 155ms（省约 122ms，接近一半）。但它的外观必须保留。已知两种改法都会改变观感，不可用：把叠加步骤换成 `feBlend mode="plus"`（2930 个像素明显不同）；直接去掉（高光消失）。需要找一种不改变像素结果的实现方式，或者把高光烘焙进贴图的思路重新设计。
2. **折射本身没有优化空间**：把折射强度设为 0，成本不变（271ms 对 277ms），说明这一步的开销是固定的，与折射量无关。
3. 2408 首的超大歌单在实机上没有重测，需要补测一次，确认是否还有来自列表本身的残留成本。

**已经试过、确认走不通的路（不要重复）**：
- 去掉「中性灰铺底」（`feFlood` + 第一个 `feComposite`）：贴图上下边缘有抗锯齿过渡带，去掉后这一圈的折射会变（1.7 万个像素明显不同，最大色差 105）。
- 贴图降到约 4 万像素及以下：播放栏上下边缘的高光线出现可见偏移。
- 只给播放栏的一部分区域加滤镜（把滤镜范围缩到 50% / 25%）：成本几乎不变，因为只要元素还挂着 SVG 滤镜，每帧就要走完整流程。
- 去掉行级 `content-visibility: auto`：滚动掉帧率反而从 5% 升到 23%，滚动延迟 P95 从 32ms 升到 80ms。
- 缩小播放栏的折射范围：中间区域靠玻璃模糊才不透明，收窄后背景文字会透出来。
- 把贴图沿宽度拆成 2–4 张：比直接限制像素数更差。
- 给滚动容器加 `isolation: isolate` 或 `contain: strict`：无效。
- 直接修改现有 `<filter>` 节点的属性（删折射步骤、改偏移量、补范围）：浏览器不采用修改，测不出变化；要做滤镜对照实验必须新建节点并改引用。

**实机测量方法（可复用）**：
- 启动 debug 版 exe 时给进程设置环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`，再用 DevTools 协议连接 `http://127.0.0.1:9333/json/list` 里的页面。`pnpm exec vite` 需要保持运行，debug 版从 `http://localhost:1420` 加载页面。**不要同时运行两个实例**（共用同一个 WebView2 用户数据目录，第二个会创建失败）。
- 用 `Tracing.start` / `Tracing.end` 录制，滚动用 `Input.dispatchMouseEvent`（`type: "mouseWheel"`），这是真实滚轮事件，比脚本改 `scrollTop` 更接近实际。
- 帧的判定：按 `PipelineReporter` 的 `frame_sequence` 去重，取最后一步的状态作为该帧结论；**只统计 `scroll_state` 非 `SCROLL_NONE` 的帧**才是滚动相关帧，其余是主线程动画造成的，与滚动无关。
- **不要用「哪个线程任务最多」来找主线程**：合成器线程（`Compositor`）和页面主线程（`CrRendererMain`）的任务数非常接近，按数量猜会在两次运行之间来回选错，得到互相矛盾的结论。要从 trace 元数据的线程名（`thread_name`）精确识别 `CrRendererMain` / `Compositor` / `CrGpuMain`。
- **这台机器的 WebView2 是按 165Hz 出帧的**（Chrome 在 `ScrollJankV4` 中报告 `vsync_interval_us = 6060000`），每帧预算约 6.06ms，不是 60Hz 的 16.67ms。之前「实机是 60Hz」的假设是错的。
- 同一配置在不同时间点的测量结果会有明显波动（同样是改动后的代码，两次测到 283ms 和 187ms）。**必须把对照的两种版本在同一页面上交替测量**，不能拿不同时间的两次测量相减。
- 热更新会重建滤镜节点，滤镜 id 会变（`lg6-v1` → `lg9-v2` 等），脚本里不要写死 id，要从播放栏当前的 `backdrop-filter` 里读。
- 热更新或脚本移除内联样式后，播放栏的 `backdrop-filter` 会变成 `none`（组件不会自动写回）。实验脚本收尾必须把原始引用显式写回去，否则玻璃会静默失效，看起来像「变流畅了」。
- 在浏览器预览里加载歌单需要伪造 `window.__TAURI_INTERNALS__.invoke`，因为 `PlaylistView` 在非 Tauri 环境会跳过数据加载。
### 其它

1. 逐项体验 moment 新交互（待播历史、随机重排、F11 真全屏、右键按住拖动、简介弹窗），确认无回归。
2. 实测切歌与暂停 60 秒的上报行为，并对照网易云最近播放/今日时长是否增加。
3. 如 ALAC 首播等待过长，再评估仅对 ALAC 转码、16-bit 省空间模式或改用更小体积的无损转码格式。
4. 后续新增功能或体验打磨继续在当前 Phase 2 交接文件（或新阶段交接）上迭代；正常推送代码，但不生成安装包、不创建 GitHub Release。

## 历史阶段摘要
- **Phase 1**：完成网易云登录/歌单/日推/FM/搜索、歌词、音频 Range 代理与 LRU 缓存、Apple Music 液态玻璃界面、托盘与任务栏播控；Phase 1 交接保留在 `HANDOFF-1.md`，未修改。
