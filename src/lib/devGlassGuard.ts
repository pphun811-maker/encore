/**
 * Development-only self-check for the Liquid Glass rendering preconditions.
 *
 * Chromium/WebView2 silently disables `backdrop-filter` when any ancestor of the glass layer forms a
 * Backdrop Root (CSS Filter Effects Level 2). Nothing throws and nothing looks broken in the DOM, so
 * these mistakes only show up as "the glass vanished" on the user's machine. This guard walks the
 * ancestor chain and warns the moment a violating property is found, plus warns when a visible
 * glass layer collapses to 0x0 or loses its filter entirely.
 *
 * Only imported behind `import.meta.env.DEV`, so production builds tree-shake it away.
 */

type Check = { reason: string; test: (cs: CSSStyleDeclaration) => boolean };

/**
 * The app shell (the rounded window root) carries Tailwind's `isolate` on purpose: it is the
 * stacking context that keeps the floating glass pills above the scrolling workspace, and it is
 * above every LiquidGlass host so it does not sit between a glass layer and its backdrop.
 * Chromium already treats the window root as an isolated group, so skipping it changes nothing
 * except keeping the guard free of false positives.
 */
function isIntentionalGroupRoot(el: Element): boolean {
  return (
    el === document.body ||
    el === document.documentElement ||
    (el instanceof HTMLElement && el.dataset.lgRoot === "true")
  );
}

const NONE = "none";

/**
 * `CSSStyleDeclaration.backdropFilter` and `maskImage` are NOT reliably exposed as own properties
 * on WebView2's computed style object (they read back as `undefined`, or the value lands in the
 * unprefixed property while the prefixed one reads empty). Reading through `getPropertyValue`
 * with both prefixes is the only comparison that matches what the engine actually applies.
 */
function cssValue(cs: CSSStyleDeclaration, ...names: string[]): string {
  for (const name of names) {
    const value = cs.getPropertyValue(name).trim();
    if (value && value !== NONE) return value;
  }
  return NONE;
}

const BACKDROP_ROOT_CHECKS: Check[] = [
  { reason: "opacity < 1", test: (cs) => parseFloat(cs.opacity) < 1 },
  { reason: "clip-path", test: (cs) => cssValue(cs, "clip-path") !== NONE },
  {
    reason: "mask-image",
    test: (cs) => cssValue(cs, "mask-image", "-webkit-mask-image") !== NONE,
  },
  { reason: "filter", test: (cs) => cssValue(cs, "filter") !== NONE },
  {
    reason: "backdrop-filter (nested glass)",
    test: (cs) =>
      cssValue(cs, "backdrop-filter", "-webkit-backdrop-filter") !== NONE,
  },
  { reason: "mix-blend-mode", test: (cs) => cs.mixBlendMode !== "normal" },
  { reason: "isolation: isolate", test: (cs) => cs.isolation === "isolate" },
];

function isHidden(el: Element | null): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (window.getComputedStyle(node).visibility === "hidden") return true;
  }
  return false;
}

export interface GlassGuardOptions {
  variant: string;
  reducedTransparency: boolean;
}

/**
 * Inspect `host` (the `.lg-host` element) and its glass layer. Returns the number of warnings.
 * Callers are expected to debounce; walking the chain reads computed styles and forces style
 * resolution, which is fine off the hot path but must never run per frame.
 */
export function inspectGlassHost(
  host: HTMLElement,
  glassLayer: HTMLElement | null,
  { variant, reducedTransparency }: GlassGuardOptions,
): number {
  if (isHidden(host)) return 0;

  let warnings = 0;
  for (let node: Element | null = host; node; node = node.parentElement) {
    if (isIntentionalGroupRoot(node)) break;
    const cs = window.getComputedStyle(node);
    for (const check of BACKDROP_ROOT_CHECKS) {
      if (!check.test(cs)) continue;
      warnings += 1;
      console.warn(
        "[LiquidGlass Guard] 检测到节点触发 Backdrop Root，将导致玻璃失效：",
        { variant, reason: check.reason, node },
      );
    }
  }

  if (!reducedTransparency && host.offsetWidth > 0 && host.offsetHeight > 0) {
    if (glassLayer) {
      const rect = glassLayer.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        warnings += 1;
        console.warn("[LiquidGlass Guard] 玻璃层塌缩为 0×0：", {
          variant,
          host: [host.offsetWidth, host.offsetHeight],
          glass: [rect.width, rect.height],
        });
      }
      const cs = window.getComputedStyle(glassLayer);
      if (cssValue(cs, "backdrop-filter", "-webkit-backdrop-filter") === NONE) {
        warnings += 1;
        console.warn("[LiquidGlass Guard] 玻璃层 backdrop-filter 丢失：", {
          variant,
          node: glassLayer,
        });
      }
    }
  }

  return warnings;
}
