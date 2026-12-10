# Apple Music 高仿实现参考手册（基于标杆开源真源码）

> 本文档面向后续改造 `music-lite` 前端质感、动效与核心交互的 Agent，所有方案均直接提取自以下 4 个已克隆验证的开源仓库真实源码（本地临时目录：`%TEMP%\ref-repos\`，未放入项目目录）。
>
> **目标原则**：优先直接引入或 1:1 移植开源界已经验证过的成熟实现，不再手写近似替代品。

## 1. 参考仓库清单

| 仓库 | 定位 | 关键可照搬资产 |
| :--- | :--- | :--- |
| **`amll-dev/applemusic-like-lyrics`**（`amll`） | Apple Music 歌词与流体背景事实标准（含 React 19 绑定与 `react-full` 完整组件库） | WebGL `MeshGradientRenderer` / `TitaniumRenderer`、DOM 弹簧物理 `LyricPlayer`、`WebMaskAnimator`、`InterludeDots`、YRC 解析器、`BouncingSlider`、`Cover`、`MediaButton` 图标变形动画 |
| **`imsyy/SPlayer`**（`splayer`） | 网易云生态集成 AMLL 最成熟的桌面客户端 | AMLL 生产级集成避坑（`cloneDeep`、500ms 延迟销毁、`isSeek` 跳转、`isolation: isolate`）、`alignLyrics` 双指针翻译对齐、`AnalyserNode` 低频能量提取、网易云动态封面 `/song/dynamic/cover` |
| **`qier222/YesPlayMusic`**（`yesplaymusic`，v2 架构） | 极简苹果美学音乐客户端 | `glass()` 反向求解最小透明色、`RoundedSuperellipse` 连续曲率圆角、4096 桶 `chroma²` 封面主色提取 + 灰度封面降级 |
| **`ciderapp/Cider`**（`cider`，v1） | Apple Music 桌面版高还原第三方客户端 | 封面 `::after` 统一内描边阴影体系、曲目行与待播队列交互态、歌单/专辑/艺人页布局礼仪 |

> **开源协议提示**：`@applemusic-like-lyrics/{core,react,lyric}` 为 `AGPL-3.0-only`。`music-lite` 当前为个人私有自用桌面端，直接 `pnpm add` 引入使用完全合规；若未来转为开源分发，需遵守 AGPL-3.0 或切换独立实现。

---

## 2. 现状差距总览（`music-lite` vs 标杆源码）

| 模块 | 当前 `music-lite` 现状 | 差距与痛点 | 照搬来源与落地方案 | 优先级 |
| :--- | :--- | :--- | :--- | :---: |
| **1. 沉浸页流体背景** | `FluidMeshBackdrop.tsx` 用 `96×96` 2D Canvas 画 4 个径向圆 + CSS `blur(36px)` 封面兜底 | 色彩过渡生硬、缺乏真实 Apple Music Hermite 曲面流动感与鼓点律动，易受网易云 CDN CORS 限制 | 直接接入 AMLL `MeshGradientRenderer`（+ 本地 Rust Axum `/cover` 同源代理彻底消除 CORS）+ SPlayer 低频 FFT 驱动 | **P0** |
| **2. 逐字歌词与弹簧瀑布流** | `LyricsOverlay.tsx` 用 rAF 每帧改写 `--w-pos`、`Math.sin` 假上浮、`scrollTop` 跳变 + 手写欧拉积分补偿 | 主线程高频样式重算、快拖/切歌/缩放易错位、缺少背景人声 (`isBG`)、对唱左右对齐 (`isDuet`)、双层亮暗合成与 `plus-lighter` 通透感 | 直接接入 `@applemusic-like-lyrics/react` + `@applemusic-like-lyrics/core` + `@applemusic-like-lyrics/lyric`，照搬 SPlayer 生产避坑配置 | **P0** |
| **3. 进度条 & 音量条手感** | `AmSlider.tsx` 用普通 CSS `height` 切换（`4px -> 6px/7px`），无越界回弹、无切歌淡出、无缓冲高光 | 缺少 Apple Music 标志性的拉过头弹性回弹、平滑 `clip-path` 胶囊膨胀、切歌归零淡出与喇叭端点击撞动画 | 照搬 AMLL `react-full` 的 `BouncingSlider` + `VolumeControlSlider`（保留本项目「无圆点纯胶囊」硬约束） | **P1** |
| **4. 沉浸页大封面舞台** | `LyricsOverlay.tsx` 仅静态 `scale(0.89)` + 简单淡入 | 切歌无 3D 方向翻页、双图透明叠化闪黑、无暂停悬停复原、无左右预窥上一首/下一首、普通圆角非 Squircle | 照搬 AMLL `react-full` 的 `Cover`（Squircle 连续圆角、磁吸跟随、左右 25% 预窥、3D 切歌防闪透、独立静止阴影层） | **P1** |
| **5. 播控切歌微动效** | `PlayerBar.tsx` / `LyricsOverlay.tsx` 仅 `scale(0.93)` 按压反馈 | 切歌双三角无滑动变形、暂停播放无弹性回弹 | 照搬 AMLL `react-full` 的 `icon-animations.css` + `MediaButton` 弹性关键帧 | **P1** |
| **6. 封面取色与玻璃融色** | `coverPalette.ts` 简单 4 色采样；玻璃面板固定 tint | 黑白/低饱和封面易抽出脏色；大色块覆盖区显得像灰蒙层 | 移植 YesPlayMusic `cover_color.dart`（4096 桶 `chroma²` + ±18° 色相二次均值）与 `glass()` 最小透明度求解 | **P2** |
| **7. 歌单/专辑/顶栏外壳细节** | `TrackList.tsx` / `AlbumView.tsx` / `TitleBar.tsx` 专辑页仍带重复小封面、顶栏滚动标题无封面快捷播 | 专辑页与歌单页礼仪未区分、卡片封面缺少统一 1px 内描边与左下角直播按钮 | 参照 Cider `elements.less` / `pages.less` 与 Apple Music macOS 规范补齐第二批精修 | **P2** |

---

## 3. 核心模块“可直接照搬”实现细则

### 模块 A：WebGL 流体网格背景 + 低频律动 + CORS 免疫代理（P0）

**参考源码路径**（均在 `%TEMP%\ref-repos\` 下）：
- `amll/packages/core/src/bg-render/mesh-renderer/index.ts`（核心 Hermite 网格与 `setAlbum` 色彩管线）
- `amll/packages/core/src/bg-render/mesh-renderer/mesh.frag.glsl`（片元着色器、IGN 抖动去色带、暗角）
- `amll/packages/core/src/bg-render/titanium/index.ts` & `titanium.frag.glsl`（可选第二套「流沙金属」零纹理背景）
- `amll/packages/react/src/bg-render.tsx`（官方 React 封装）
- `splayer/src/components/AMLL/BackgroundRender.vue`（默认参数 & 500ms 延迟销毁避坑）
- `splayer/src/core/audio-player/AudioEffectManager.ts`（L252–L281，低频能量 FFT 算法）

**为什么必须照搬 AMLL 而不是手写 2D Canvas**：
1. **Apple Music 级封面预处理管线**（`mesh-renderer/index.ts` L1206–L1269）：异步 `createImageBitmap(..., { resizeQuality: "low" })` 避免主线程解码卡顿，单循环完成 4 步色彩分级——`contrast 0.4`（压缩极端明暗）→ `saturate 3.0`（大幅提纯色相）→ `contrast 1.7`（拉回纵深对比）→ `brightness 0.75`（保障白字 7:1 对比度），再执行 `blurImage(imageData, 2, 4)` 上传 GPU 纹理。
2. **片元级抗色带与暗角**（`mesh.frag.glsl` L17–L48）：内置 Jorge Jimenez Interleaved Gradient Noise 抖动（`1/255 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5/255`）彻底消除 8-bit 暗部断层；内置径向暗角 `mask = 0.6 + smoothstep(0.8, 0.3, distance(v_uv, vec2(0.5))) * 0.4`。
3. **关键避坑 1（CORS 必踩陷阱）**：`MeshGradientRenderer.setAlbum()` 内部直接 `fetch(albumSource)` 并 `ctx.getImageData()`。网易云 CDN（`p1/p2/p3/p4.music.126.net`）经常不返回 `Access-Control-Allow-Origin`，直接传外链会重试 5 次后黑屏。
   - **落地方案**：在已有 Rust 本地代理 `src-tauri/src/audio_proxy/mod.rs` 新增 `/cover?url=<encoded>` 路由（白名单校验仅允许 `*.music.126.net` / `*.126.net`），拉取 `resizeCover(url, 256)` 字节流并附带 `Access-Control-Allow-Origin: *` 和 `Cache-Control: public, max-age=86400`。前端将 `http://127.0.0.1:${proxyPort}/cover?url=...` 传给 AMLL `BackgroundRender`。
4. **关键避坑 2（退场闪黑）**：照搬 SPlayer `BackgroundRender.vue` L95–L106——组件收起时先 `renderer.pause()`，延迟 **500ms**（大于 300ms 退场过渡）再调用 `renderer.dispose()`，避免 WebGL 上下文提前释放导致收起动画闪黑帧。
5. **推荐运行参数**（来自 SPlayer & AMLL）：
   - `renderer={MeshGradientRenderer}`、`fps={30}`、`renderScale={0.5}`、`flowSpeed={isPlaying ? 2 : 0.3}`（或暂停时 `playing={false}` 冻结 GPU 0% 占用）。
   - 关闭额外 CSS `backdrop-filter` 遮罩层（`PlayerBackground.vue` L124–L128），由 WebGL 全权负责渲染。
6. **低频律动接入**（照搬 `AudioEffectManager.ts` L252–L281）：
   - 我们的 `<audio>` 走本地 `127.0.0.1:<port>/stream/...`，补上 `Access-Control-Allow-Origin: *` 与 `<audio crossOrigin="anonymous">` 即可挂载 `AudioContext` + `AnalyserNode(fftSize = 512)`。
   - 仅在沉浸歌词页打开且播放中启动 rAF，取前 3 个 bin（约 `0–280Hz`）均值：
     ```ts
     const avg = (data[0] + data[1] + data[2]) / 3;
     const normalized = Math.max(0, (avg - 180) / (255 - 180));
     const raw = normalized * normalized; // 平方扩展鼓点动态范围
     smoothed += 0.28 * (raw - smoothed); // EMA 平滑
     ```
   - 传入 `bgRender.setLowFreqVolume(smoothed)`（AMLL 内部自动 `/ 10` 映射为轻微的鼓点缩放呼吸）。

---

### 模块 B：AMLL 真物理弹簧逐字歌词引擎 + 间奏三点 + 翻译/背景人声（P0）

**参考源码路径**：
- `amll/packages/react/src/lyric-player.tsx`（官方 React 19 组件）
- `amll/packages/core/src/lyric-player/base/spring.ts`（动态刚度策略 `getPosYSpringPolicy`）
- `amll/packages/core/src/utils/spring.ts`（解析闭式弹簧 ODE 求解器）
- `amll/packages/core/src/lyric-player/base/index.ts`（L965–L1087，阶梯延迟 `0.05s` 衰减 `1/1.05` 与景深模糊公式）
- `amll/packages/core/src/lyric-player/dom/animation/mask/animator-web.ts`（Web Animations API 连续遮罩扫光）
- `amll/packages/core/src/lyric-player/dom/animation/emphasize/index.ts`（长音逐字符缩放、互推偏移与末词 `1.6×` 强辉光）
- `amll/packages/core/src/lyric-player/dom/line-brightness.ts`（亮/暗双副本合成器零重绘交叉淡入）
- `amll/packages/core/src/lyric-player/base/interlude-dots.ts`（Apple Music 5 条贝塞尔曲线间奏三点状态机）
- `amll/packages/core/src/styles/index.css` & `lyric-player.module.css`（`mix-blend-mode: plus-lighter` 等核心样式）
- `amll/packages/lyric/src/formats/yrc.ts`（YRC 解析含 `isBG` 括号人声剥离，修复括号正则截断 Bug）
- `splayer/src/components/Player/PlayerLyric/AMLyric.vue` & `splayer/src/utils/lyric/lyricParser.ts`（L265–L296 双指针 `O(N)` 翻译对齐）

**直接落地方案（强烈建议直接安装官方包，零重复造轮子）**：
1. 安装：`pnpm add @applemusic-like-lyrics/core @applemusic-like-lyrics/react @applemusic-like-lyrics/lyric`。
2. **歌词解析层替换 `src/lib/lyrics.ts`**：
   - YRC 优先用 `@applemusic-like-lyrics/lyric` 的 `parseYrc(data.yrc)`（自动识别 `（...）`/`(...)` 背景人声并设置 `isBG: true`，且支持词内含括号不截断）；普通 LRC 用 `parseLrc(data.lrc)`，单行 LRC 自动构造整行 word 供 AMLL 识别为非逐字模式。
   - 翻译对齐照搬 SPlayer `alignLyrics`（`lyricParser.ts` L265–L296）：`O(N)` 双指针，容差 `ALIGN_TOLERANCE_MS = 300ms`（优先用 `ytlrc`，无则回退 `tlyric`），并过滤包含 `"//"` 或 `"作品的著作权"` 的无效翻译行。
   - **必踩坑提醒（来自 SPlayer `AMLyric.vue` L94）**：切换「译」开关时，**必须深拷贝 `LyricLine[]` 生成新数组引用**（`structuredClone`）再修改 `translatedLyric = ""` 传给 `<LyricPlayer>`，严禁就地修改已传入 AMLL 的数组，否则内部状态机异常。
3. **高精度时钟同步（零 React 重渲染）**：
   - 不要把 Zustand 的低频 `currentTime` 直接作为 `<LyricPlayer currentTime={...} />` prop（Web `<audio>` `timeupdate` 只有 4Hz）。
   - 照搬 AMLL React 推荐用法：通过 `ref.current?.lyricPlayer?.setCurrentTime(Math.round(getLiveAudioTime() * 1000))` 在 rAF 中直接推入整数毫秒，暂停时停止推流。
   - **点击某行跳转**（照搬 SPlayer `AMLyric.vue` L121–L138）：先调用 `lyricPlayer.setCurrentTime(targetMs, true)`（`isSeek = true` 触发平滑重排与间奏重置），再 `seekTo(targetMs / 1000)`。
4. **关键样式与视觉秘诀**：
   - 外层容器加 `isolation: isolate`（`AMLyric.vue` L185），确保 AMLL 默认的 `mix-blend-mode: plus-lighter` 在流体背景上叠加出通透发光质感而不穿底。
   - 推荐配置：`alignPosition={0.35}`、`alignAnchor="center"`、`wordFadeWidth={0.5}`（iPad/macOS 观感；Android 为 `1.0`）、`enableSpring={true}`、`enableBlur={true}`、`enableScale={true}`。
   - AMLL 内置的弹簧参数可保持默认（已自动按行间隔 `100–800ms` 动态调刚度 `170–220`，Seek/间奏自动切慢速 `stiffness: 90, damping: 15`；缩放弹簧 `mass: 2, damping: 25, stiffness: 100`，非激活行缩至 `0.97`，背景人声非激活缩至 `0.75`）。

---

### 模块 C：Apple Music 弹性胶囊滑块与音量条（P1）

**参考源码路径**：
- `amll/packages/react-full/src/components/BouncingSlider/index.tsx` & `index.module.css`
- `amll/packages/react-full/src/components/VolumeControlSlider/index.tsx`

**直接照搬的核心机制（升级 `src/components/AmSlider.tsx`）**：
1. **零布局抖动胶囊膨胀**：不再修改元素 `height` 触发布局，而是固定外盒高度（例如 `16px` / `20px`），通过 `clip-path: inset(${inset}px 0px round 100px)` 裁剪轨道：
   - 静息态 `inset = (MAX_HEIGHT - MIN_HEIGHT) / 2`（底栏可取 `4px -> 8px`，沉浸页取 `6px -> 14px`）；
   - 悬停/拖动时 `inset -> 0`（`280ms ease-out`）；松手/离开时弹簧回弹（`stiffness: 200, damping: 12`）。
2. **越界拖拽弹性拉伸（Apple Music 灵魂手感）**：
   - 当指针拖出轨道左边界（`relPos < 0`）或右边界（`relPos > 1`）时，用双曲正切阻尼计算整条滑块水平位移：
     ```ts
     const overscroll = relPos < 0 ? relPos : relPos > 1 ? relPos - 1 : 0;
     const bounceX = Math.tanh(overscroll * 2) * 12; // 最大 12px
     ```
   - 通过弹簧（`stiffness: 300, damping: 12`）驱动 `translate3d(bounceX, 0, 0)`，松手自动弹回 `0`。
3. **切歌进度条淡出归零**：传入 `resetKey={track.id}`，切歌时先 `120ms` 淡出已播放填充层 `opacity: 0` → 不可见状态下归零 → `delay 40ms` 后 `300ms` 淡入，消除进度条猛地往回抽的生硬感。
4. **缓冲流动高光**：`buffering === true` 时在轨道内叠加 `100deg` 斜向半透明高光（`linear-gradient(100deg, transparent 20%, rgba(255,255,255,0.34) 50%, transparent 80%)`，`1.25s linear infinite`）。
5. **音量极值喇叭回弹**：照搬 `VolumeControlSlider`，拖动音量触及 `0` 或 `1` 边界时给左/右喇叭图标触发一次弹性缩放动画。
6. **兼容本项目约束**：继续保持 **零圆点纯胶囊** + **悬浮时间预览气泡** + **`commitOnRelease`**（不引入圆点 thumb）。（可直接复用现有 `createSpring` 实现弹簧，无需强依赖 `framer-motion`，也可按需评估是否引入 `framer-motion`）。

---

### 模块 D：沉浸页 3D 专辑封面舞台（Squircle + 暂停缩放 + 邻曲预窥 + 防闪透切歌）（P1）

**参考源码路径**：
- `amll/packages/react-full/src/components/Cover/index.tsx` & `index.module.css`
- `splayer/src/components/Player/PlayerMeta/PlayerCover.vue` & `splayer/src/api/song.ts`（L165 动态视频封面 `/song/dynamic/cover`）

**直接照搬的核心细节（升级 `LyricsOverlay.tsx` 左侧封面区）**：
1. **连续曲率圆角（Squircle）**：使用 `corner-smoothing` 的 `<Squircle>`（或 CSS `clip-path` 超椭圆），圆角半径按容器动态算 `Math.max(size * 0.02, window.innerHeight * 0.007)`（大舞台约 `14–18px`），配合 `1px` 内嵌高光描边（`.am-cover-hairline`）。
2. **暂停缩放 + 悬停唤醒**（`Cover/index.tsx` L206–L213）：
   - 暂停静息态缩至 `0.78`（AMLL 默认 `0.75`，当前项目 `0.89` 对比度偏弱）；
   - 暂停时鼠标悬停封面弹回 `1.0`（暗示点击中间即可继续播放）；播放时悬停微放大至 `1.02`。
3. **光标磁吸 + 左右 25% 预窥上一首/下一首**（`Cover/index.tsx` L165–L195）：
   - 悬停时整组封面轻微磁吸跟随光标 `X ∈ [-6, 6]px, Y ∈ [-4, 4]px`（弹簧 `stiffness: 320, damping: 28, mass: 0.4`）；
   - 光标进入左 `25%` / 右 `25%` 区域时，主封面向反方向避让 `width * 0.06` 并绕 Y 轴微转 `±2deg`，露出背后叠放的上一首/下一首封面；封面分左/中/右三个隐形点击热区（上一首 / 播放暂停 / 下一首）。
4. **切歌 3D 翻页防闪透技巧**（`Cover/index.tsx` L218–L244，极易踩坑）：
   - 新封面置于旧封面之上，从 `x: ±14%, rotateY: ∓7deg, scale: 0.99, opacity: 0` 弹簧进入（`stiffness: 220, damping: 26, mass: 0.9`）；
   - **关键**：退场旧封面的 `opacity` 必须延迟 `0.16s` 再用 `0.14s` 淡出！如果新旧两图同时半透明，叠出透明度只有约 75%，背景会瞬间透出形成“闪一下透明”。
5. **阴影层与 3D 动画解耦**（`Cover/index.module.css` L40–L61）：
   - 阴影放在独立不参与切歌动画的 `.coverShadow` 静止层（`z-index: 0`），严禁在 3D `transform` 动画节点上叠 `drop-shadow` 或 `backface-visibility`，防止高 DPI 屏幕光栅化缩放异常。
6. **可选进阶（网易云动态视频封面）**：参考 SPlayer `PlayerCover.vue` L143–L160，后续可在 Rust 后端封装 `/api/song/dynamic/cover`（或对应 `eapi` 路由），有 `videoPlayUrl` 时在大封面上淡入循环播放静音 `<video>`，并支持直接传给 AMLL `BackgroundRender` 的 `albumIsVideo`。

---

### 模块 E：Apple Music 播控按钮微动效（双三角滑动切歌 + 弹性按压）（P1）

**参考源码路径**：
- `amll/packages/react-full/src/components/PrebuiltLyricPlayer/icon-animations.css`
- `amll/packages/react-full/src/components/MediaButton/index.tsx` & `index.module.css`

**直接照搬的实现**：
1. **切歌双三角滑动变形**（升级 `AppleMusicIcons.tsx` 的 `AmForwardIcon` / `AmBackwardIcon`）：
   - 在 SVG 内放入 **3 个三角形**（左待命三角 `opacity: 0; scale(0); translateX(-15px)`、中左三角、右三角）。
   - 点击「下一首」触发一轮动画：中左三角 `0.6s cubic-bezier(0.4, 1.51, 0.4, 1)` 向右滑至右三角位置；右三角 `0.2s ease-out` 缩至 `scale(0)` 消失（`transform-origin: 81% 50%`）；左待命三角 `0.6s cubic-bezier(0.4, 1.51, 0.4, 1)` 弹出补位（`transform-origin: 22% 50%`）。「上一首」镜像对称。
2. **播放/暂停弹性回弹**（`MediaButton/index.module.css`）：
   - 点击触发 `pressed-animation 0.7s`（`0%: 1 → 20%: 0.85 → 50%: 1.1 → 100%: 1`，`animation-composition: accumulate`），按住期间清除旧动画，松手后自然过冲回弹。

---

### 模块 F：高保真封面取色 & 玻璃融色公式（P2）

**参考源码路径**：
- `yesplaymusic/lib/cover_color.dart`（L60–L157，`CoverPalette` 与 `_dominant`）
- `yesplaymusic/lib/theme.dart`（L108–L125，`glass()` 最小透明度反解）
- `amll/packages/core/src/bg-render/palette/auto.ts`（K-Means vs OctTree 自动择优）

**直接照搬的算法（替换 `src/lib/coverPalette.ts`）**：
1. **4096 桶 `chroma²` 主色提取**（零第三方依赖，~1ms 完成）：
   - 将通过本地 `/cover` 代理加载的 `64×64` 封面像素按 RGB 高 4 位量化到 `4096` 个桶；
   - 桶权重 `w = 0.01 + chroma²`（过暗 `L < 0.12` 或过亮 `L > 0.92` 乘以 `0.15` 降权），使小面积鲜艳主色（如红大衣）能胜过大面积灰棕背景；
   - 彩色像素占比 `< 4%`（黑白封面）直接退回全图均值并置 `S = 0`，避免凭空捏造假色相；
   - 以胜出桶色相为中心，二次平均 `±18°` 色相内、饱和度 `≥ 0.2` 的像素得出稳定主色；
   - 派生 4 个语义色：`dominant`（原色）、`deep`（`L = 0.30` / 黑白 `0.20`，用于歌单/专辑 Hero 环境光和纯色兜底）、`card`（`L ∈ [0.30, 0.82]`）、`onCard`（按相对亮度 `> 0.42` 决定深/浅文字）。
2. **`glass(solid, ground)` 最小透明度公式**（优化深浅双主题浮层融色）：
   - 已知目标实色 `solid` 和窗口底色 `ground`，求解最小 `alpha` 使叠加在 `ground` 上时视觉完全等同 `solid`，而当彩色封面滚到玻璃下方时能自然透出底下色相而非灰一块。

---

### 模块 G：主界面外壳与列表 Apple Music 礼仪补齐（P2）

**参考源码路径**：
- `cider/src/renderer/less/elements.less`（L245–L318 `.mediaitem-artwork`、L463–L600 `.cd-mediaitem-list-item`）
- `cider/src/renderer/less/pages.less`（L715+ `.playlist-page`、L1235+ `.artist-page`）
- `amll/packages/react-full/src/components/TextMarquee/index.tsx`（悬停触发往返跑马灯，避免未悬停时画面分心）

**与 `HANDOFF-1.md` 第二批计划对齐的落地项**：
1. **全站封面统一内描边**：所有歌单/专辑/曲目卡片封面套用 `.am-cover-hairline`（照搬 Cider `.mediaitem-artwork::after` 思路），并给歌单/专辑卡片左下角增加悬浮毛玻璃一键播放圆钮（点击直接播放该歌单/专辑而不跳页）。
2. **专辑页 vs 歌单页曲目列表礼仪分离**：
   - `AlbumView` 的 `TrackList` 新增 `variant="album"`：去掉每行重复的专辑小封面，左侧直接展示对齐序号（悬停切换为 Apple Music 实心播放三角、正在播放展示玫瑰红动态音浪），底部追加 Apple Music 风格的专辑发行日期、总时长与版权/唱片公司落款。
3. **顶栏滚动胶囊上下文增强**：`TitleBar.tsx` 在歌单/专辑/艺人页向下滚动超过 Hero 后，居中液态玻璃胶囊动态展示「迷你封面 + 标题 + 一键播放圆钮」。
4. **侧边栏分组折叠 & 播放状态指示**：`Sidebar.tsx` 支持「创建的歌单 / 收藏的歌单」点击标题折叠，正在播放来源歌单右侧显示迷你音浪图标。
5. **TextMarquee 优化**：参考 AMLL `TextMarquee/index.tsx`（仅当 `innerWidth > outerWidth * 0.95` 时才激活边缘遮罩，Web Animations API `iterations: 2, direction: "alternate", duration: (distance * 2 / 64) * 1000`），可按需配置常驻慢滚或悬停触发。

---

## 4. 与本项目既有约束的兼容清单（修改代码时严禁破坏）

后续 Agent 按本文档落地代码时，**必须**同时满足以下项目硬约束（摘自 `HANDOFF-1.md`）：

1. **禁止出现 UI `·` 分隔符**：所有界面模板、落款、副标题禁用 `·`（仅歌名/艺人/专辑等原始接口数据豁免）。
2. **滑块零圆点**：照搬 `BouncingSlider` 时继续保持纯胶囊轨道，**严禁**添加圆形 thumb 滑块点。
3. **链接无下划线**：艺人/专辑等点击跳转统一纯颜色高亮，禁止 `hover:underline`。
4. **艺人页范围不变**：保留「歌曲 / 专辑 / 歌手详情」三标签，不做 MV 与相似歌手。
5. **液态玻璃性能分层不变**：保持 `LiquidGlass.tsx` Tier-1 / Tier-2 分层与 **零嵌套 `backdrop-filter`**；AMLL 沉浸歌词页为独立全屏顶层遮罩，与主壳层液态玻璃不叠加渲染。
6. **右键菜单规则不变**：保留空白区屏蔽浏览器默认右键菜单、文本选区与输入框放行原生复制粘贴。

---

## 5. 建议实施顺序（供拍板确认）

1. **阶段一（核心沉浸体验跃升 · P0）**：
   - Rust 后端 `audio_proxy` 补 `/cover` 同源代理路由 + `/stream` 补 CORS 头；
   - 引入 `@applemusic-like-lyrics/{core,react,lyric}`，替换 `FluidMeshBackdrop.tsx` 为 AMLL `MeshGradientRenderer` + `AudioContext` 低频律动；
   - 替换 `LyricsOverlay.tsx` 右侧歌词区为 AMLL `LyricPlayer` + `parseYrc` + SPlayer `alignLyrics` 双指针翻译对齐。
2. **阶段二（播控与大封面触感精修 · P1）**：
   - 升级 `AmSlider.tsx` 照搬 `BouncingSlider`（`clip-path` 膨胀 + `tanh` 越界回弹 + 切歌淡出 + 缓冲高光）与音量极值喇叭动画；
   - 升级 `LyricsOverlay.tsx` 左侧封面舞台照搬 AMLL `Cover`（Squircle、暂停缩放 `0.78`、磁吸跟随、左右 25% 预窥、3D 防闪透切歌、独立静止阴影层）；
   - 升级 `AppleMusicIcons.tsx` 补齐切歌双三角滑动变形与弹性播放按钮动画。
3. **阶段三（主外壳礼仪与视觉收口 · P2）**：
   - 升级 `coverPalette.ts` 为 YesPlayMusic 4096 桶 `chroma²` 算法；
   - 落地 `TrackList` 专辑模式、顶栏滚动上下文胶囊、卡片左下角直播按钮、侧边栏分组折叠与全站骨架屏。
