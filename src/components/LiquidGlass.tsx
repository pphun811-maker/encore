import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

export type LiquidGlassVariant = "sidebar" | "dock" | "pill" | "drawer" | "menu";

interface LiquidGlassProps extends HTMLAttributes<HTMLDivElement> {
  variant?: LiquidGlassVariant;
  /** Corner radius in CSS px (999 or Infinity for full capsule pill) */
  radius?: number;
  /** Enable GPU-only press-squish feedback */
  pressSquish?: boolean;
  /** Disable blur and use solid high-contrast tint */
  reducedTransparency?: boolean;
  children: ReactNode;
}

interface VariantPreset {
  /**
   * Both tiers are pure GPU compositing (native CSS backdrop-filter only):
   * - "refract": compact chrome over scrolling content. Light frost plus a bright, saturated
   *   edge-lens band and a strong specular rim (dock / pills / menus).
   * - "frosted": large panels. Deep frost and a soft directional rim (sidebar / drawer).
   */
  tier: "refract" | "frosted";
  radius: number;
  /** Interior frost */
  blur: string;
  /** Edge-lens band drawn over the frost; null for frosted panels */
  lens: string | null;
  /** Width of the edge-lens band in px before it fades out */
  lensWidth: number;
  /** Specular rim strength, 0..1 */
  specular: number;
}

/**
 * Liquid Glass presets for Chromium/WebView2.
 *
 * No SVG filters here on purpose: `backdrop-filter: url(#…)` with feDisplacementMap has no GPU
 * implementation in Chromium, so every frame with changing content behind the glass forces a
 * GPU→CPU readback per element (measured: scrolling dropped to ~35 FPS with three such filters,
 * versus a 6 ms median frame with native filters only).
 */
const VARIANT_PRESETS: Record<LiquidGlassVariant, VariantPreset> = {
  sidebar: {
    tier: "frosted",
    radius: 24,
    blur: "blur(22px) saturate(185%)",
    lens: null,
    lensWidth: 0,
    specular: 0.3,
  },
  dock: {
    tier: "refract",
    radius: 28,
    blur: "blur(3px) saturate(1.55)",
    lens: "saturate(1.5) brightness(1.12)",
    lensWidth: 9,
    specular: 0.82,
  },
  pill: {
    tier: "refract",
    radius: 999,
    blur: "blur(1.5px) saturate(1.45)",
    lens: "saturate(1.45) brightness(1.1)",
    lensWidth: 7,
    specular: 0.86,
  },
  drawer: {
    tier: "frosted",
    radius: 24,
    blur: "blur(28px) saturate(190%)",
    lens: null,
    lensWidth: 0,
    specular: 0.26,
  },
  menu: {
    tier: "refract",
    radius: 18,
    blur: "blur(10px) saturate(1.65)",
    lens: "saturate(1.4) brightness(1.08)",
    lensWidth: 8,
    specular: 0.72,
  },
};

export function LiquidGlass({
  variant = "dock",
  radius,
  pressSquish = false,
  reducedTransparency = false,
  className = "",
  style,
  children,
  ...rest
}: LiquidGlassProps) {
  const preset = VARIANT_PRESETS[variant];
  const targetRadius = radius ?? preset.radius;
  const isPill = targetRadius >= 999;
  const showLens = preset.lens !== null && !reducedTransparency;

  const mergedStyle = {
    "--lg-blur": reducedTransparency ? "none" : preset.blur,
    "--lg-lens": preset.lens ?? "none",
    "--lg-lens-width": `${preset.lensWidth}px`,
    "--lg-specular": reducedTransparency ? 0.3 : preset.specular,
    borderRadius: isPill ? "9999px" : `${targetRadius}px`,
    ...style,
  } as CSSProperties;

  return (
    <div
      data-lg-variant={variant}
      data-lg-tier={preset.tier}
      data-lg-reduced={reducedTransparency ? "true" : undefined}
      className={`lg-host lg-host-${variant} ${isPill ? "am-shape-round" : ""} ${
        pressSquish ? "lg-press-squish" : ""
      } ${className}`}
      style={mergedStyle}
      {...rest}
    >
      {/* Dedicated decorative glass stack behind interactive children */}
      <span aria-hidden="true" className="lg-body-stack">
        {/* Unclipped ambient elevation shadow */}
        <span className={`lg-body-shadow lg-shadow-${variant}`} />

        {/* Frost layer (native GPU backdrop-filter) */}
        <span className="lg-body-glass" />

        {/* Edge-lens band: brightens and saturates the backdrop near the rim, fading inward */}
        {showLens && <span className="lg-body-lens" />}

        {/* Sheer readability tint + directional -120° specular rim */}
        <span className={`lg-body-tint lg-tint-${variant}`} />
      </span>

      {/* Crisp foreground content layer */}
      <div className="relative z-10 h-full w-full flex flex-col min-h-0">
        {children}
      </div>
    </div>
  );
}
