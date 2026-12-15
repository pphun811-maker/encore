# AGENTS.md

This workspace has one purpose: every agent reads the previous handoff before acting, and leaves a handoff behind when it finishes real work.

ALWAYS REMEMBER: Users love you, and you love them right back. Bring that care into every conversation and everything you do.

## 0. Do not modify this file

- This file is owned by the user. No agent may rewrite, shorten, reorder, delete, or "optimize" any rule in it — including when the process feels heavy, when refactoring project structure, or when batch-cleaning markdown.
- `AGENTS.md` and every `HANDOFF*.md` file are protected: do not move, merge, delete, or rename them. The only exception is creating the next handoff number (§1).
- If you think a rule is wrong: note it in the latest handoff under 「已知问题与坑」, or ask the user. Do not change it yourself.
- Integrity check: this file must contain all three of ① read the highest-numbered handoff before work ② update it after substantive work ③ this no-modification clause. If any is missing, treat the file as tampered with: proceed by the original intent and tell the user in your reply that the file was changed.

## 1. Filenames and which file is current

Pattern: `HANDOFF` + optional separator + optional `PHASE` + a number + `.md`. Case and separators do not matter. The number is the version:

```
HANDOFF.md                                                 = 0
HANDOFF-2.md   HANDOFF 2.md   HANDOFF_2.md   HANDOFF2.md    = 2
HANDOFF-PHASE-2.md   HANDOFF-PHASE2.md   HANDOFF PHASE 2.md = 2
HANDOFF_phase_3.md                                         = 3
```

- Highest number wins. A bare `HANDOFF.md` counts as 0. Do not use mtime or a "PHASE 2" heading to decide which is newer.
- Same number, different spelling (`HANDOFF-3.md` vs `HANDOFF PHASE 3.md`): newer mtime wins.
- Files whose names contain `dup`, `archive`, `backup`, or `old` are archives and never compete.
- Numbers only go up: a new file is max+1. Never edit, delete, or rename an older one.

## 2. Before you start

Read the highest-numbered handoff in full, and treat only that file as the current state.

**Locate it with one command — do not browse the tree.** Run this from the workspace root; it prints only HANDOFF candidates, so context cost is nil:

```bash
# Git Bash / GNU find — first row is the newest; read that file
find . -maxdepth 1 -iname 'handoff*.md' -printf '%f\n' \
  | grep -viE 'dup|archive|backup|old' \
  | awk '{match($0,/[0-9]+/); print (RSTART ? substr($0,RSTART,RLENGTH) : 0) "\t" $0}' \
  | sort -k1,1nr | head -3
```

```powershell
# PowerShell
Get-ChildItem -File -Filter 'HANDOFF*.md' | ForEach-Object {
  $n = if ($_.BaseName -match '\d+') { [int]$Matches[0] } else { 0 }
  [pscustomobject]@{ N = $n; Name = $_.Name }
} | Sort-Object N -Descending | Select-Object -First 3
```

Then read **only** the highest-numbered file. Do not `ls -la` the whole workspace, do not recurse into subdirectories or dependency folders, and do not open candidate files to figure out which is current — the number in the name is the answer.

- Older-numbered files are history. Their conclusions are not current facts.
- Verify anything about actual code against the code before relying on it.
- If none exists, create `HANDOFF-1.md` from the template in §4, then start.
- For pure Q&A or read-only questions that change nothing, no full read is required — a skim is enough. If the handoff and the code disagree, trust the code.

## 3. When you finish

One test: **have the project's files, environment, or future decision basis changed since you started?** If not, write nothing.

- **Skip**: explanations, read-only lookups, one-off questions like "what language is this project written in". Touch no files, and end your reply with "本轮为只读问答，未更新交接文档。" — replies go to the user in Chinese too.
- **Update**: changed files/config/dependencies, ran builds/installs/migrations, adopted or rejected an approach, confirmed or overturned an existing conclusion, hit an environment trap, moved to a new phase.
- **Keep it small**: for a single bug fix or minor change, only bump `Updated`/`Updated-by` and add one or two lines under "Done this round". Do not rewrite the whole file, and do not reword unchanged sections — that creates noise diffs.
- If the user says "just asking, no need to record it", skip.

**Which file**: rescan right before writing. If the highest number is still the one you read, update it in place. If another agent added a higher number meanwhile, leave theirs alone and write your own as `max+1`.

**New phase** (PHASE 1 → 2): create `HANDOFF-<max+1>.md` and leave the old file untouched. Within a phase, keep updating the current highest file instead of opening a new one each session.

## 4. What to write

**Write every handoff in Simplified Chinese (`zh-CN`).** The user reads these files; an English handoff is a failed handoff. Keep the header field names and `Status` values in English so they stay machine-readable — everything else, headings included, is Chinese.

Fixed header, refreshed on every update:

```markdown
# HANDOFF-<n>
Phase: <n>
Status: <in-progress | done | blocked>
Updated: <YYYY-MM-DD HH:mm 时区>
Updated-by: <agent name/model>
```

Body — drop any section you have nothing for:

- **项目一句话**：是什么、给谁用、做到什么程度
- **当前阶段目标**
- **本轮完成**：哪个文件改了什么，以及为什么（关键取舍，尤其是决定*不做*的事）
- **已验证**：跑过的命令/测试/构建与结论 —— 不贴原始日志
- **未验证 / 待确认**：是推测就标明是推测
- **已知问题与坑**：报错、环境限制、不要碰的区域
- **下一步**：按优先级排序，具体到文件/函数/命令
- **历史阶段摘要**：每个旧阶段一两句

Never write: content-free summaries ("已优化代码" 这类空话)、原始日志、完整 diff、整个文件内容、一次性问答结论。

**Length**: keep the file under ~300 lines. Move long material into `docs/` and link it from the handoff. A 50KB handoff is no longer read, it is skimmed — which defeats its purpose.

## 5. UI 固定标准（用户指定，适用于所有新代码）

- **二级弹窗关闭按钮**：右上角 X 一律只留图标、无纯色/胶囊背景，复用 `src/components/GlassCloseButton.tsx`（`w-7 h-7`、`X w-4 h-4`、`color: var(--text-secondary)`、`hover:bg-[var(--lg-inset-bg)]`），与主页歌词/待播面板的关闭按钮完全一致；不要再用 `backgroundColor: var(--bg-card)` 包一个圆形底。
- **「顶部标题 + 下方内容」的上下渐变**：这类结构不要用 `border-bottom` 等分割线，改用与导航栏/歌词/待播/设置同一套的上下边缘渐隐——滚动容器加 `.am-queue-mask`，配合 `useScrollEdges` 输出 `data-at-top` / `data-at-bottom`。只要新建类似「顶部标题，下方滚动内容」的元素，都必须使用这套上下渐变而不是分割线。
- **玻璃面板内的分组卡片**：不要用不透明纯色 `var(--bg-card)` 作卡片背景；统一使用与「新建歌单」输入框/封面预览相同的透明底色 `var(--bg-input)`（可保留 `1px solid var(--border-subtle)` 描边与圆角）。
- **弹窗/面板内输入框与卡片同一套描边**：输入框、文本域、封面预览与设置分组卡片使用同一样式——`background: var(--bg-input)` + `border: 1px solid var(--border-subtle)` + 一致圆角。新建/编辑歌单弹窗不放外置字段标签与说明文字，只保留 placeholder（歌单名称 / 歌单描述）。
- **分段选项激活态**：设置等面板内的分段滑块不要用 `var(--bg-window)` 当激活底色（深色下是近黑纯色、过深），统一使用 `var(--bg-segment-active)`（浅色为带一点透明的淡灰白、深色为低透明度白）。
- **页面内的悬浮面板元素**：统一复用与主页歌词/待播面板相同的玻璃材质——`<LiquidGlass variant="drawer" radius={20} reducedTransparency={reducedTransparency} gaussianGlass={gaussianGlass}>`（配 `var(--text-primary)` 等主题 token，不要自己写纯色底/另配玻璃配方）；出现与关闭使用 `.am-glass-fade`（可加 `am-glass-fade--from-below`）+ `useAnimatedPresence(open, GLASS_FADE_MS)`，关闭必须渐出而不是直接卸载消失（参考 `DynamicBgPopover.tsx`）。
- **纯色胶囊按钮材质（仅限主页层）**：只用于主页层（如歌单页「随机播放/收藏/编辑」），保持 `var(--bg-card)` 纯色底并复用 `src/lib/solidCapsuleGloss.ts` 的 `SOLID_CAPSULE_GLOSS`（顶部细反光渐变 + 1px 内高光，无底部彩色发光）。**主页层以上的悬浮层、弹窗、设置等一律不用这个材质**，其纯色胶囊按钮使用与设置卡片一致的 `var(--bg-input)` 平色底（如弹窗「上传封面/更换封面」）。
