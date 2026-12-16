# Encore 液态玻璃材质、动效与渲染性能加固指南（终版）

> **文档定位**：本指南面向接手 Encore 仓库的编码 Agent，基于全仓库源码以及 `HANDOFF-1.md`、`HANDOFF-2.md` 全部历史修复记录的静态审计整理而成。
> **核心目标**：根治“液态玻璃材质在某些场景/动画/多屏/恢复下莫名消失或闪烁”、消除高频动效竞态与回流 Bug、在首阶段建立开发态防回归护栏，同时严格守住此前四轮大修换来的 WebView2 60fps 滚动流畅度与待机 0% GPU 成果。

---

## 一、历史故障与大修复盘（来自 HANDOFF-1 / HANDOFF-2）

在动任何代码之前，必须先理解本项目过去踩过的坑，避免把已经修好的问题重新引回来。

### 1.1 历史玻璃材质故障表

| 历史故障 | 根因 | 当时的修复方式 | 留下的经验 |
| :--- | :--- | :--- | :--- |
| 玻璃塌缩为 `0×0`、切换「降低透明度」后玻璃永久消失（`HANDOFF-2`） | `!useSvgRefraction` 分支清除了内联 `left`/`top`，而 CSS 缺 `inset: 0`；关闭降低透明度时残留 `-webkit-backdrop-filter: none` | 在 `src/index.css` 中给 `.lg-body-stack/.lg-body-shadow/.lg-body-glass/.lg-body-tint` 补齐 `inset: 0; border-radius: inherit;`，并在 `LiquidGlass.tsx` 同步清理双前缀与预置 `fallback` | 内联样式切换必须成对维护 `backdropFilter` 与 `-webkit-backdrop-filter`，布局尺寸永远由 CSS 控制 |
| 侧栏折叠/展开出现幽灵胶囊残留（`HANDOFF-1`） | 切换 `variant` 时 `.lg-body-glass` 上残留了旧的内联尺寸/裁剪样式 | 改为由 CSS `inset: 0` 贴合容器并清理旧状态 | `variant` 切换不能把旧 tier 的内联样式带入新 tier |
| 待播/歌词抽屉与右键菜单拉起首帧透明、无毛玻璃（`HANDOFF-2`） | 外壳容器做了 `opacity: 0 → 1` 过渡/动画，在 Chromium/WebView2 中触发了 **Backdrop Root**，整个动画期间 `backdrop-filter` 被静默关闭，只剩低透明 tint | 移除 `QueueDrawer` 外壳 `opacity` 过渡（仅保留位移/缩放）；`TrackContextMenu` 改用仅缩放的 `am-glass-menu-pop` 并切到 `variant="dock"`；CSS 为 `drawer`/`dock` 增加首帧默认 `backdrop-filter` 兜底 | **绝对禁止在 `LiquidGlass` 外壳或其任意祖先节点上做 `opacity < 1` 过渡/动画** |
| 抽屉顶部收起（roll-up）瞬间毛玻璃消失（`HANDOFF-2`） | `clip-path` 挂在抽屉外壳/宿主上，同样会创建 **Backdrop Root**，静默杀死内部的 `backdrop-filter` | 宿主不再裁切，改由 `.lg-body-glass`、`.lg-body-tint`、`.lg-body-shadow` 与 `.lg-content` 四层各自同步做 `clip-path` 过渡 | **绝对禁止在 `.lg-body-glass` 的任何祖先上使用 `clip-path` / `mask-image`** |
| 滤镜热更新/实验后玻璃静默失效（`HANDOFF-2`） | 直接修改已有 `<filter>` 属性 Blink 不重编译；用 `innerHTML` 重建 SVG 会落入 XHTML 命名空间 | 每次更新生成新 `filter.id`；严格使用 `document.createElementNS` 构建 SVG 节点 | **严禁用 `innerHTML` 操作 SVG 滤镜**，更新必须通过控制器 `flush()` / 刷新 `id` |
| 圆角缺口、低分屏发丝线偏粗（`HANDOFF-2`） | Tier-1 重复启用了 `clip: true`（`clip-path` 与 `border-radius` 二次裁切咬角）；Tier-2 使用 `mask-composite: exclude` 抗锯齿发虚 | Tier-1 固定 `clip: false`；Tier-2 `.lg-frosted-rim` 改用解析式内嵌 `box-shadow` + `::after` 柔光；引入 DPI 感知的 `--am-hairline`（`<2dppx` 为 `1px`，`≥2dppx` 为 `0.5px`） | 不要重新开启 `createGlass` 的 `clip: true` |

### 1.2 历史滚动卡顿与待机 GPU 大修复盘

1. **双层玻璃分级（Tier-1 vs Tier-2）**：
   - **Tier-1（`dock` / `pill` / `menu`）**：紧凑悬浮控件，采用单 Pass SVG `feDisplacementMap` 折射（`chroma: 0`、`blur: 0`，硬件 CSS `backdropPrefix` 负责轻微磨砂），保留液态玻璃边沿折射与蓝通道方向性高光。
   - **Tier-2（`sidebar` / `drawer`）**：大面积面板，采用原生 GPU CSS `backdrop-filter` + `-120°` 方向性 Fresnel CSS 描边（`.lg-frosted-rim`），省去每帧 50 万+像素的 SVG 滤镜光栅化。
2. **滚动卡顿四轮实机排查的真实根因**：
   - WebView2 真实 Tracing 证明：千首列表滚动掉帧的罪魁祸首不是曲目列表，而是**底部 `PlayerBar` 的 SVG 滤镜每帧重算成本**（与 `feImage` 位移贴图像素数及多步 `feComposite` 成正比）。
   - 核心修复在 `src/lib/liquid-glass.js` 与 `src/components/LiquidGlass.tsx`：
     - `MAP_AREA_BUDGET = 74_000`（150% DPI 下实测视觉无损下界，不得调高回 `110_000+` 导致掉帧回潮，也不得压低到 `40_000` 以下导致高光边沿可见漂移）；
     - `selfClipped: true`（当宿主自带圆角 `border-radius > 0` 时，跳过 SVG 滤镜图里 3 个内外拼接 `feComposite` 节点，维持 6 步滤镜）。
   - 效果：GPU 绘制耗时 `451ms → 321ms → 210ms`（-53%），滚动 jank `5% → 0%`，P95 输入到出帧 `33ms → 18ms`。
   - 列表侧配套保留：`.am-track-row` 保留 `content-visibility: auto`，`.am-track-row .am-cover-hairline { transform: none; }` 防止生成上千个合成层。
3. **待机与后台 GPU 归零机制**：
   - `useWindowActivity.ts` + Tauri `window:visibility` 统一追踪窗口隐藏/失焦；
   - `FluidMeshBackdrop.tsx` 帧率上限 31 FPS、`RENDER_SCALE = 0.28`、暂停/失焦切 `staticMode`（加 1.4s 兜底 `pause()`）；
   - `LyricsOverlay.tsx` 静止 1.8s 后给 AMLL 传 `disabled=true`；
   - `App.tsx` 在沉浸页完全展开后对底层主工作区加 `visibility: hidden`（`lyricsCovering`，跳过底层玻璃滤镜合成）；
   - `data-animations-paused="true"` 暂停全部无限装饰动画。

### 1.3 已被证伪的“死胡同”（禁止重复尝试）

以下方案已在真实 WebView2 环境下实测证明**无效、破坏画质或反向劣化性能**，加固过程中禁止再试：

- ❌ 把 `MAP_AREA_BUDGET` 压到 `40_000` 以下（会导致 Dock 高光边沿可见偏移）或调高回 `110_000` 以上（滚动掉帧回潮）；
- ❌ 将位移贴图切分为 2–4 个 tile 拼接、或缩窄 Dock 折射矩形；
- ❌ 在 `<main>` 滚动容器上加 `isolation: isolate` 或 `contain: strict`；
- ❌ 原地修改已存在 `<filter>` 节点属性而不换新 filter ID，或使用 `innerHTML` 操作 SVG 滤镜；
- ❌ 移除 SVG 滤镜里的中性底色 `feFlood`（会改变 17,000+ 边缘像素）或把高光 `feComposite arithmetic` 换成 `feBlend plus`（改变 2,930 像素）；
- ❌ 移除 `.am-track-row` 上的 `content-visibility: auto`（实测会把 jank 从 5% 劣化到 23%）；
- ❌ 滚动时降级/关闭 Dock 液态玻璃折射（用户明确禁止任何肉眼可见的滚动降级，也不允许“滚动降级、停下恢复”）。

---

## 二、不可违背的架构红线（Invariants）

所有加固修改及未来新增 UI，都必须满足以下硬约束：

### 红线 1：Chromium / WebView2 Backdrop Root 七禁令

根据 CSS Filter Effects Level 2 规范，当 `.lg-body-glass` 的**任意祖先元素**（含 `LiquidGlass` 自身 `.lg-host`、包裹它的动画包装层、弹窗外壳等）在**静止态或动画任意一帧**满足以下任一条件时，就会创建新的 **Backdrop Root**，导致 `backdrop-filter` 无法采样背景而**静默失效（玻璃消失）**：

1. `opacity < 1`（包括 `@keyframes` 的 `from { opacity: 0 }`、`transition: opacity`、或 `will-change: opacity`）
2. `clip-path` 不为 `none`
3. `mask` / `mask-image` 不为 `none`
4. `filter` 不为 `none`
5. `backdrop-filter` 不为 `none`（**严禁玻璃嵌套玻璃**）
6. `mix-blend-mode` 不为 `normal`
7. `isolation: isolate`

> **正确做法**：玻璃表面进出场只做 `transform`（位移/缩放），或只对 `.lg-body-tint` 与 `.lg-content` 单独做透明度过渡；裁切动画必须像 `QueueDrawer` 一样分别作用在 `.lg-body-glass` / `.lg-body-tint` / `.lg-body-shadow` / `.lg-content` 四层上。

### 红线 2：玻璃材质、圆角与性能底线

- 保持 Tier-1 / Tier-2 分级不变；严禁将 Tier-1（`dock`、`pill`、右键菜单）替换为纯 CSS 毛玻璃，滚动过程不做可见降级。
- 严禁修改已验证的玻璃外层圆角体系：侧栏 `20px`、待播抽屉 `20px`、右键菜单 `16px`、底栏 `24px`、窗口外壳 `28px`（最大化 `0px`）。
- 保留 `MAP_AREA_BUDGET = 74_000` 与 `selfClipped` 优化。
- 禁止给 `.lg-body-glass` 加 `will-change: backdrop-filter`，也禁止给静止组件长期挂 `will-change: transform`。
- 所有玻璃变体都必须在 CSS 中声明首帧默认 `backdrop-filter`，且严格加上 `:not([data-lg-reduced="true"])` 守卫，避免开启「降低透明度」时出现模糊闪现。

### 红线 3：项目视觉与工程硬约束（来自 `AGENTS.md` / `HANDOFF-1` / `HANDOFF-2`）

- UI 文案分隔符禁用中点 `·`（接口原始歌曲/艺人/专辑名除外，改用间距或斜杠/无分隔）。
- 进度条与音量条禁用圆点滑块（thumb dot），保持苹果风纯填充胶囊条；链接悬停禁用 `hover:underline`；保留空白区屏蔽默认右键菜单。
- Windows 打包仅运行 `pnpm tauri build --no-bundle`，**禁止生成 NSIS/MSI 安装包或创建 GitHub Release**。
- 遵守根目录 `AGENTS.md`：严禁修改、移动、删除 `AGENTS.md` 或 `HANDOFF-1.md`，完成实质工作后更新最高编号交接文件（当前为 `HANDOFF-3.md`）。

---

## 三、当前代码库隐患审计与分批加固方案

以下是对当前仓库全量扫描后发现的**实存隐患**，按风险等级拆分为 **P0 → P1 → P2** 三个独立批次（开发态自检护栏已前置到 P0 末尾，以便后续改造全程受护栏保护）。**建议按批次顺序施工，每批单独验收并提交。**

---

### P0：液态玻璃核心机制、引擎底层加固与开发态护栏（根治“玻璃莫名消失”）

#### [P0-1] 移除 `.lg-host` 上的 `isolation: isolate`
- **位置**：`src/index.css:560-563`
- **问题**：`.lg-host { position: relative; isolation: isolate; }` 直接违反 Backdrop Root 七禁令第 7 条。一旦宿主触发层合成或 Chromium 内核升级，会把 `.lg-host` 隔离成独立 Backdrop Root，抹掉内部 `.lg-body-glass` 的背景采样。
- **修复**：
  1. 删除 `.lg-host` 上的 `isolation: isolate`。
  2. 层叠顺序已由 `.lg-body-stack { z-index: 0 }` 与 `.lg-content { position: relative; z-index: 10 }` 明确保证；检查所有玻璃组件内是否使用负 `z-index`（如有，改为正整数层叠即可）。

#### [P0-2] 消除残余的 `opacity: 0 → 1` 玻璃包裹层（与 QueueDrawer/TrackContextMenu 同源 Bug）
- **位置**：
  - `src/components/TitleBar.tsx:140`：`<div className="am-menu-pop">` 包裹 `<LiquidGlass variant="pill">`
  - `src/components/Toast.tsx:19`：`<div className="am-toast-in">` 包裹 `<LiquidGlass variant="pill">`
  - `src/components/ConfirmPrompt.tsx:47`：`<div className="am-toast-in">` 包裹 `<LiquidGlass variant="pill">`
- **问题**：`am-menu-pop` 和 `am-toast-in` 均在外层做 `opacity: 0 → 1`，动画期间触发 Backdrop Root，导致玻璃胶囊进场瞬间透明、结束后突然闪出模糊。
- **修复**：
  1. `TitleBar.tsx:140` 将 `.am-menu-pop` 替换为仅缩放的 `.am-glass-menu-pop`。
  2. 在 `src/index.css` 新增 `.am-glass-toast-in`（仅 `transform: translateY(10px) scale(0.97) → translateY(0) scale(1)`，不碰外层 `opacity`），并在 `Toast.tsx:19` 与 `ConfirmPrompt.tsx:47` 替换 `.am-toast-in`。如需内容淡入，仅作用于 `.lg-content` 内部元素。

#### [P0-3] 为所有玻璃变体补齐首帧 CSS 模糊兜底，并修正 `reducedTransparency` 优先级漏洞
- **位置**：`src/index.css:588-591, 625-628, 647-654`
- **问题**：
  1. 目前仅 `drawer` 和 `dock` 在 CSS 声明了默认 `backdrop-filter`，`pill`、`sidebar`、`menu` 在首帧挂载（`useEffect` / 异步 `img.decode()` 完成前）或 `variant` 切换瞬间无模糊兜底。
  2. 现有 `.lg-host-drawer`、`.lg-host-dock` 以及 `[data-glass-morph="true"]`（带 `!important`）均未守卫 `[data-lg-reduced="true"]`，开启「降低透明度」时会错误闪出毛玻璃。
- **修复**：
  1. 为全部变体在 `src/index.css` 中补齐首帧默认模糊并统一加 `:not([data-lg-reduced="true"])` 守卫（与 `VARIANT_PRESETS` 严格一致）：
     - `.lg-host-sidebar:not([data-lg-reduced="true"]) .lg-body-glass` → `blur(22px) saturate(185%)`
     - `.lg-host-drawer:not([data-lg-reduced="true"]) .lg-body-glass` → `blur(28px) saturate(190%)`
     - `.lg-host-dock:not([data-lg-reduced="true"]) .lg-body-glass` → `blur(3px) saturate(1.55)`
     - `.lg-host-pill:not([data-lg-reduced="true"]) .lg-body-glass` → `blur(1.5px) saturate(1.45)`
     - `.lg-host-menu:not([data-lg-reduced="true"]) .lg-body-glass` → `blur(10px) saturate(1.65)`
  2. 收紧变形期模糊规则（**先核对 `Sidebar.tsx` 中 `data-glass-morph` 实际挂载在 `<aside>` 还是 `.lg-host` 上，再选用对应的 `[data-glass-morph="true"] .lg-host:not([data-lg-reduced="true"]) .lg-body-glass` 或 `[data-glass-morph="true"]:not([data-lg-reduced="true"]) .lg-body-glass`**），并显式添加 `.lg-host[data-lg-reduced="true"] .lg-body-glass { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }` 兜底。

#### [P0-4] 统一双重 `ResizeObserver` 冲突，修复 `box` 与 `p.width/p.height` 几何脱节
- **位置**：`src/components/LiquidGlass.tsx:229-270` 与 `src/lib/liquid-glass.js:415-421`
- **问题**：`LiquidGlass.tsx` 在 `host` 上挂了 100ms 防抖 `ResizeObserver`（且 `< 2px` 直接丢弃），而 `createGlass()` 内部又在 `glassLayer` 上挂了第二个无防抖 `ResizeObserver`，导致两者互相踩踏，且重算贴图沿用旧 `p.width/p.height` 产生 1px 永久偏移或折射边沿错位。
- **修复**：
  1. 在 `liquid-glass.js` 为 `createGlass()` 增加 `observeResize?: boolean`（默认 `true`），在 `LiquidGlass.tsx` 中设为 `false`，由 React 侧单一 Observer 掌控节奏。
  2. 尺寸对比改用 `Math.round(rect.width)` / `Math.round(rect.height)`，防抖结束后做**精确相等检查 `W === lastW && H === lastH`**（取消 `< 2` 的永久丢弃，防止 1px 最终漂移）。

#### [P0-5] `LiquidGlass.tsx` 避免破坏性销毁重建、用 `suspendRefraction` 解耦侧栏变形
- **位置**：`src/components/LiquidGlass.tsx:194-287`、`src/components/Sidebar.tsx:56-80, 149-168`
- **问题**：
  1. 当前 `useEffect` 依赖了 `targetRadius`、`opticsKey` 等参数，任一变化都会先 `destroy()` 清空 `backdropFilter` 再重建，引发闪帧。
  2. `Sidebar.tsx` 折叠/展开第 0 帧即切换 `variant`，400ms 变形期间 Tier-1 不断生成废弃 PNG 贴图，若尾段变化 `< 2px` 还会带着畸变贴图定格。
- **修复**：
  1. 为 `LiquidGlass` 新增 `suspendRefraction?: boolean`（默认 `false`），并用统一条件 `const activeSvg = useSvgRefraction && !reducedTransparency && !suspendRefraction` 驱动两个拆分的 Effect：
     - **生命周期 Effect**（仅依赖 `activeSvg`、`reducedTransparency`、`selfClipped`）：`activeSvg` 为 `true` 时按当前稳定尺寸创建 `createGlass` 实例；为 `false` 时（含变形暂停期）保持原生 GPU 轻量毛玻璃（且尊重 `reducedTransparency`）。当 `suspendRefraction` 切回 `false` 时，`activeSvg` 自动重新激活并以最终稳定尺寸完成初始化（若采取保留实例方案，则在切回 `false` 时立即执行无阈值 `syncGeometry(true)`）。
     - **增量更新 Effect**（依赖 `targetRadius`、`opticsKey`、`preset.backdropPrefix`、`preset.fallback`）：直接调用 `glassRef.current?.update(...)` 原地更新，不再销毁重建。
  2. `Sidebar.tsx` 将 `glassMorphing` 透传给 `suspendRefraction`，并优先监听 `<aside>` 自身 `transitionend`（过滤 `e.target === aside && (e.propertyName === "width" || e.propertyName === "height")`）+ `SIDEBAR_MORPH_MS + 60ms` 超时兜底来结束变形状态。
  3. 清理死代码：全仓库 grep 确认零引用后移除 `src/index.css:929-934` 遗留的 `.am-glass`；确认 `variant="menu"` 若无引用则收口清理（或保留并按 P0-3 补齐兜底）。

#### [P0-6] `liquid-glass.js` 引擎底层容错：修复解码缓存污染、SVG 断连、跨屏 DPI 与零尺寸恢复
- **位置**：`src/lib/liquid-glass.js:208-227, 472-505`、`src/components/LiquidGlass.tsx:233-270`、`src/App.tsx:375`
- **问题**：
  1. **解码失败污染缓存**：`liquid-glass.js:217-222` 中 `img.decode().catch(() => {}).then(() => { entry.decoded = true; })` 即使解码失败也会把 `entry.decoded` 标为 `true` 并留在 `mapCache`，导致后续永久渲染空图。
  2. **SVG `<defs>` 断连未恢复**：`filter` 节点仅初始化时 append 一次；若外部或 HMR 替换了 `svgRoot`，`filter.isConnected` 变 `false` 后 `url(#id)` 永久失效。
  3. **跨屏 DPI 变化不重算**：Windows 多屏（100%/125%/150%/200%）拖动窗口时未监听 `devicePixelRatio` 变化，贴图与 `snap()` 错位发糊。
  4. **零尺寸/隐藏恢复漏同步**：窗口最小化、托盘唤起或从沉浸页（`lyricsCovering` 隐藏底层期间改了窗口尺寸/全屏）返回时，若尺寸曾变 `0×0` 后回到相同宽高，旧缓存会跳过 `flush()`。
- **修复**：
  1. `lensMap()` 仅在 `decode()` resolve 时设 `entry.decoded = true`；catch 分支从 `mapCache` 剔除该失败项并保持 `fallback` 兜底。
  2. `flush()` 开头增加 `if (!filter.isConnected) defsNode().appendChild(filter);` 实现 SVG 滤镜自愈。
  3. 增加跨屏 DPI 监听（基于 `matchMedia(\`(resolution: ${window.devicePixelRatio}dppx)\`)` 递归单次监听），DPI 变更时触发 `flush()` 并纳入有效 `scale` 计算。
  4. `LiquidGlass.tsx` 在 `W < 2 || H < 2` 时重置 `lastW = 0; lastH = 0;`；并在 `document.visibilitychange` / `windowVisible` 恢复可见或 `lyricsCovering` 退出时触发一次 `syncGeometry(true)` + `flush()` 兜底校验。

#### [P0-7] 建立开发态「Backdrop Root 破坏检测器」（运行时自检护栏）
- **位置**：新增 `src/lib/devGlassGuard.ts`，仅在 `import.meta.env.DEV` 下由 `LiquidGlass.tsx` 调用（生产构建自动 tree-shake 零开销）。
- **设计目标**：在 P0 结束时立刻启用护栏，让后续 P1/P2 改造及未来任何 UI 修改一旦破坏玻璃渲染前提，就在控制台立刻暴露。
- **检测项**：
  1. **Backdrop Root 祖先巡检**：在 `LiquidGlass` 挂载与尺寸稳定后，**从 `hostRef.current`（即 `.lg-host` 自身）开始向上遍历直至 `document.body`**（排除正处于 `visibility: hidden` 的 `lyricsCovering` 隐藏态，避免进入沉浸页时刷屏误报），检查 `getComputedStyle(el)`：
     - `parseFloat(opacity) < 1`
     - `clipPath !== "none"`
     - `maskImage !== "none"`（含 `-webkit-mask-image`）
     - `filter !== "none"`
     - `backdropFilter !== "none"`（含 `-webkit-backdrop-filter`）
     - `mixBlendMode !== "normal"`
     - `isolation === "isolate"`
     命中任一条立刻 `console.warn("[LiquidGlass Guard] 检测到节点触发 Backdrop Root，将导致玻璃失效：", { variant, node: el, reason })`。
  2. **玻璃塌缩 / 滤镜丢失告警**：非 `reducedTransparency` 且宿主可见（`offsetWidth > 0 && offsetHeight > 0`）时，检测 `.lg-body-glass` 的计算尺寸是否为 `0×0`，以及最终生效的 `backdropFilter` 是否意外为 `"none"` 或 `""`。

---

### P1：高频动画 Bug 根治

#### [P1-1] 修复双 `requestAnimationFrame` 竞态（快速开关状态卡死）
- **位置**：`src/components/QueueDrawer.tsx:304-307`、`src/components/LyricsOverlay.tsx:342-350`
- **问题**：内层 `requestAnimationFrame(() => setVisible(true))` 的 ID 未保存，cleanup 无法取消。1 帧内快速连续点击开关时，旧的内层 rAF 会在关闭分支后反向把 `visible` 置回 `true`。
- **修复**：新增 `src/hooks/useAnimatedPresence.ts` 统一管理 `mounted` / `visible` / `closing` 状态机，完整追踪 `raf1`、`raf2`、`exitTimer` 与 `cancelled` 标记，状态变化或卸载时一并清理；`QueueDrawer` 与 `LyricsOverlay` 统一接入。

#### [P1-2] `LyricsOverlay` FLIP 改用 WAAPI 并消除布局过渡冲突
- **位置**：`src/components/LyricsOverlay.tsx:196-235, 723`、`src/components/CoverStage.tsx:312`
- **问题**：
  1. `onTransitionEnd` 未校验 `e.target === el && e.propertyName === "transform"`，子元素 hover/slider 的冒泡会提前掐断 400ms FLIP 导致瞬移；快速连切时旧监听未解绑且测到中间态坐标。
  2. `LyricsOverlay.tsx:723` 父容器的 `transition-[width]` 与 `CoverStage.tsx:312` 的 `transition-[width,height] duration-400` 均与外层 `coverFlipRef` 的 FLIP `transform` 同时运行，引发双重缩放抖动。
  3. 硬编码 `400ms var(--ease-apple)`，与全站 Token 脱节。
- **修复**：
  1. `LyricsOverlay.tsx` 的 FLIP `useLayoutEffect` 改用 **Web Animations API（`el.animate(...)`）**：开始新一轮前先 `prevAnim.cancel()` 清零再测 `First`/`Last`，然后 `el.animate([{ transform: \`translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})\` }, { transform: "none" }], { duration: MOTION_MS.slower, easing: MOTION_EASE.standard })`。WAAPI 天然免疫子元素 `transitionend` 冒泡、支持无缝打断且不残留行内样式。
  2. 移除 `LyricsOverlay.tsx:723` 的 `transition-[width]` 以及 `CoverStage.tsx:312` 的 `transition-[width,height] duration-400`，尺寸变化完全交由外层 FLIP `transform` 承载。
  3. 在 `prefers-reduced-motion: reduce` 时直接跳过 FLIP。

#### [P1-3] 修复 `useFlipReorder.ts` 缺失依赖数组导致的每帧全列表回流与动画叠加
- **位置**：`src/lib/useFlipReorder.ts:19-70`
- **问题**：`useLayoutEffect` 没有传依赖数组，导致 `currentTime` 刷新、歌词高亮、hover 等每次重渲染都遍历整列调用 `getBoundingClientRect()` 触发强制同步重排；快速连点随机播放时旧 `row.animate(...)` 未取消导致位移叠加。
- **修复**：
  1. 将 `useLayoutEffect` 依赖收敛为 `[nonce, enabled]`（或稳定的顺序签名 key），仅在队列顺序真实变化时执行。
  2. 使用 `WeakMap<Element, Animation>` 或 `activeAnimationsRef` 记录进行中的 WAAPI 动画，新一轮测量/触发前及组件卸载时先 `cancel()`。
  3. 检测 `prefers-reduced-motion: reduce` 时跳过动画。

#### [P1-4] 统一原生 `<dialog>` 动画状态机与全站动画时长常量
- **位置**：
  - `src/components/SettingsDialog.tsx:125-159`、`src/components/DescriptionDialog.tsx:24-48`、`src/components/LoginDialog.tsx:36-45`、`src/components/AddToPlaylistDialog.tsx:20-29`
  - `src/index.css:50-59`、`src/App.tsx:71`、`src/components/Sidebar.tsx:26`、`src/components/QueueDrawer.tsx:314`、`src/components/LyricsOverlay.tsx:356`
- **问题**：
  1. `SettingsDialog` 与 `DescriptionDialog` 在 200ms 关闭倒计时内若重新打开，`closeTimerRef` 未清理，旧定时器到点后会把刚打开的弹窗关掉；`LoginDialog` 和 `AddToPlaylistDialog` 缺少 `is-closing` 退场动画。
  2. JS 定时器（`200`、`300`、`340`、`400`、`620`）与 CSS `--dur-*` 各自硬编码，存在漂移。
- **修复**：
  1. 新增 `src/lib/motion.ts` 集中导出 `MOTION_MS`（与 `src/index.css` `--dur-*` 双向标明对应关系）与 `MOTION_EASE`，全站定时器与 WAAPI 统一引用（退场卸载统一加 `+20ms` 缓冲）。
  2. 新增 `src/hooks/useDialogTransition.ts`，在 `open` 变 `true` 时第一时间 `clearTimeout(closeTimerRef)` 并重置 `closing = false`（`reduced-motion` 下直接关闭）；将 4 个 `<dialog>` 全部迁移接入。

---

### P2：布局、合成层与细节性能加固

#### [P2-1] 修复侧栏折叠首帧跳位与 `Toast` 居中偏移
- **位置**：`src/components/Sidebar.tsx:152-160`、`src/components/Toast.tsx:17`
- **问题**：
  1. `Sidebar.tsx` 折叠时 `width`/`height` 有 400ms 过渡，但 `left`（`12px`↔`8px`）和 `top`（`11px`↔`8px`）无过渡，第 0 帧直接瞬移 3–4px。
  2. `Toast.tsx:17` 硬编码了 `left-[calc(264px+(100%-264px)/2)]`，未读取 `sidebarCollapsed`，侧栏折叠时偏右。
- **修复**：
  1. 统一 `Sidebar` 的 `left`/`top` 过渡（注意当前侧栏宽度为 `256px`，与 `App.tsx` `ml-[264px]` 严丝合缝，切勿误改回旧文档中的 `248px`）。
  2. `Toast.tsx` 读取 `sidebarCollapsed`，与 `ConfirmPrompt.tsx:41-45` 保持完全一致的水平居中逻辑。

#### [P2-2] `CoverStage.tsx` 尺寸监听降频与切歌方向修复
- **位置**：`src/components/CoverStage.tsx:113-123` 及切歌方向逻辑
- **问题**：
  1. `ResizeObserver` 在父容器宽度变化时每帧直接 `setFrameWidth`，导致 React 每帧重渲染并重新拼接 SVG squircle 路径字符串。
  2. `pendingDirRef` 仅在点击封面左右热区时记录 `-1`/`+1`，通过底栏或沉浸页按钮点「上一首」时，封面仍错误按「下一首」（`+1`）方向滑入。
- **修复**：
  1. 对 `ResizeObserver` 做 `requestAnimationFrame` 合批 + 整数像素去重（或改用标准化 `viewBox` + `preserveAspectRatio="none"`）。
  2. 在 `usePlayerStore` 中记录 `lastNavDirection: 1 | -1`（由 `next()` / `prev()` / `playTrack()` 写入），`CoverStage` 读取该方向驱动封面切换。

#### [P2-3] 缓动冲突、常驻 `will-change`、死 CSS 与全局 `prefers-reduced-motion` 加固
- **位置**：
  - `src/components/SettingsDialog.tsx:75-81` 与 `src/components/DynamicBgPopover.tsx:38-44`：统一清理同时写 Tailwind `ease-[var(--ease-standard)]` 与内联 `var(--ease-apple)` 的冲突。
  - `src/components/QueueDrawer.tsx:521`、`src/components/CoverStage.tsx:351,395`、`src/components/AmSlider.tsx:361`：移除静止态常驻 `will-change: transform`（仅在拖动/过渡激活态添加或直接交由浏览器自动提升）。
  - `src/index.css`：全仓库 grep 零引用后清理 AMLL 迁移前的遗留死类（`.am-glass`、`.am-lyrics-backdrop`、`.am-lyric-line`、`.am-lyric-word`、`.am-interlude-dot`）。
  - `src/index.css:1496-1529`：将手工维护的 `@media (prefers-reduced-motion: reduce)` 白名单改为**通用降级规则**（`*, *::before, *::after` 将 `animation-duration` / `transition-duration` 设为 `0.01ms !important`、`animation-iteration-count: 1 !important`，保证即时切换且不破坏 `transitionend` 触发；无限循环装饰动画单独设为 `animation: none !important`）。

---

## 四、实机验收与性能回归清单

**核心原则**：以**真实 Windows WebView2（Debug + Release）实机表现**作为唯一验收口径。

### 4.1 静态构建与门禁检查
- [ ] `pnpm build`（`tsc && vite build`，零报错）
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib`（全部通过）
- [ ] `git diff --check`（无空白符错误）
- [ ] 全局 grep 确认：任意 `<LiquidGlass>` 祖先不含 `am-menu-pop`、`am-toast-in`、`opacity-0`、`clip-path`；`src/index.css` 不再出现 `.lg-host { isolation: isolate }`；全仓库不再存在未取消内层 ID 的双层 `requestAnimationFrame`。
- [ ] 桌面独立包：`pnpm tauri build --no-bundle`

### 4.2 玻璃材质全矩阵巡检（高对比彩色内容在后方滚动）
- [ ] **DEV 护栏零告警**：在 `pnpm tauri dev`（及 `?preview=1`）下走完以下全部路径，控制台 `[LiquidGlass Guard]` 输出为 **0 条告警**。
- [ ] **首帧不透明闪透**：打开右键菜单、待播/歌词抽屉、滚过 Hero 触发顶栏居中胶囊、触发 Toast 与 ConfirmPrompt，从第 0 帧到静止态全程带玻璃，无透明闪帧。
- [ ] **Dock（`PlayerBar`）**：静止态、高速滚轮滚动中、切歌封面变色时，均有 SVG 折射边沿与高光，滚动无肉眼降级。
- [ ] **Sidebar 连续 10 次压测**：连续快速按 `Ctrl+B` 10 次（正常模式 & 降低透明度模式），无首帧跳位、无幽灵残影、无畸变贴图、不误显毛玻璃。
- [ ] **QueueDrawer（待播 & 歌词）**：右侧滑入/滑出、顶部收起（60px roll-up）与展开全程保留毛玻璃与阴影。
- [ ] **「降低透明度」反复往返 5 次**：开启后全站无模糊（折叠侧栏/弹出菜单也不闪出模糊）；关闭后 Tier-1 折射与 Tier-2 磨砂全部完整恢复。
- [ ] **最小化 / 托盘 / 沉浸页往返 + 全屏缩放**：最小化恢复、托盘唤起、进入沉浸页（等待 > 1s 触发 `lyricsCovering`）后按 F11 切换全屏或改窗口尺寸再退出，确认 Dock/Sidebar/TitleBar 玻璃贴图尺寸完全贴合。
- [ ] **跨屏 DPI 切换（如有双屏）**：在不同缩放比显示器间拖动窗口，底栏与胶囊边缘无模糊错位。

### 4.3 动画压力测试（专治竞态 Bug）
- [ ] **极速连点开关**：1 秒内连点 5 次待播/歌词按钮、双击封面进出沉浸页、连按 `Esc`，组件不卡死、不留透明拦截层。
- [ ] **沉浸页 FLIP 压测**：在「纯唱片 ↔ 歌词 ↔ 待播」间快速连切，同时鼠标滑过按钮触发 hover，封面与控件平滑过渡、不被子元素 `transitionend` 掐断、无双重缩放抖动。
- [ ] **随机播放 FLIP 压测**：待播清单打开状态下连点随机播放 5 次，无行位移叠加错乱；常规播放期间无多余布局抖动。
- [ ] **4 个原生弹窗 200ms 内重开**：`SettingsDialog` / `DescriptionDialog` / `LoginDialog` / `AddToPlaylistDialog` 均有平滑退场，且关闭后 < 200ms 立即重开不会被旧定时器关掉。
- [ ] **上一首 / 下一首方向 & Toast 居中**：底栏与沉浸页点「上一首」均反方向滑入；Toast 在侧栏展开/折叠两种状态下均相对主内容区严格水平居中。
- [ ] **系统「减弱动态效果」**：开启 `prefers-reduced-motion: reduce`，所有过渡瞬间完成，功能不受阻断。

### 4.4 WebView2 真实滚动性能与待机 GPU 回归
- [ ] 使用 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` 启动 Release exe，打开千首大歌单（1237+ 行），通过 CDP `Tracing.start` + `Input.dispatchMouseEvent(mouseWheel)` 与加固前基线交替 A/B 对比：
  - 确认位移贴图仍受限于 `MAP_AREA_BUDGET = 74_000`、滤镜仍为 6 步 `selfClipped`；
  - 滚动 jank 维持 `~0%`，P95 输入到出帧 `≤ 20ms`，绘制耗时不高于基线（`~210ms` 级别），且 `useFlipReorder` 依赖收敛后抽屉打开时的常规播放主线程开销进一步下降。
- [ ] 主页静止 5 秒、沉浸页暂停 3 秒、最小化到托盘后，确认 GPU 占用回落至接近 0%。

---

## 五、给执行 Agent 的施工纪律

1. **分批小步提交**：严格按 **P0 → P1 → P2** 分三批修改（P0 完成时即具备开发态玻璃护栏），每批完成后立即跑 `pnpm build` 并过一遍对应项自测，切勿一次性大改所有文件。
2. **先读再改，不凭记忆**：修改任一文件前先读最新源码；如代码与旧交接描述有出入（例如 `Sidebar` 现为 `256px` 而非早期记录的 `248px`），**一律以当前代码为准**。
3. **禁止“优化冲动”触碰红线**：不要擅自调整 `MAP_AREA_BUDGET = 74_000`、不要删掉 `.am-track-row` 的 `content-visibility: auto`、不要给 Dock 做滚动期降级。
4. **收尾更新交接**：所有加固批次完成并实机验证后，按根目录 `AGENTS.md` 规范更新最高编号交接文件（当前为 `HANDOFF-3.md`），记录实测数据、结论与剩余待确认项。
