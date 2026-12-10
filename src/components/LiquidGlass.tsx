import {
  useEffect,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import {
  createGlass,
  type GlassController,
  type GlassOptics,
} from "../lib/liquid-glass.js";

export type LiquidGlassVariant = "sidebar" | "dock" | "pill" | "drawer" | "menu";

interface LiquidGlassProps extends HTMLAttributes<HTMLDivElement> {
  variant?: LiquidGlassVariant;
  /** Corner radius in CSS px (999 or Infinity for full capsule pill) */
  radius?: number;
  /** Optional optics overrides passed directly to liquid-glass.js */
  optics?: Partial<GlassOptics>;
  /** Enable GPU-only press-squish feedback (no per-frame PNG map rebuilds) */
  pressSquish?: boolean;
  /** Disable refraction and use solid high-contrast tint */
  reducedTransparency?: boolean;
  children: ReactNode;
}

interface VariantPreset {
  /**
   * Performance tiering:
   * - "refract": Real single-pass SVG feDisplacementMap refraction (compact chrome over scrolling content)
   * - "frosted": Hardware-accelerated native CSS blur + directional -120° Fresnel rim (large panels like Sidebar/Drawer)
   */
  tier: "refract" | "frosted";
  radius: number;
  backdropPrefix: string;
  frostedFilter: string;
  fallback: string;
  optics: Required<
    Pick<
      GlassOptics,
      | "refraction"
      | "bezel"
      | "curvature"
      | "ior"
      | "chroma"
      | "blur"
      | "specular"
      | "specularWidth"
      | "lightAngle"
      | "mapScale"
    >
  >;
}

/**
 * Performance-calibrated Liquid Glass presets for Chromium/WebView2:
 * - chroma = 0 & SVG blur = 0 on backdrop mode -> reduces 12 SVG primitives down to 1 single
 *   feDisplacementMap pass + directional blue-channel Fresnel rim; light frost runs via native
 *   GPU CSS backdrop-filter prefix before url(#...).
 * - Large panels (sidebar/drawer) use Tier-2 GPU frosted glass + matching -120° Fresnel CSS rim,
 *   saving 500k+ pixels of SVG filter rasterization every scroll frame.
 */
const VARIANT_PRESETS: Record<LiquidGlassVariant, VariantPreset> = {
  sidebar: {
    tier: "frosted",
    radius: 20,
    backdropPrefix: "",
    frostedFilter: "blur(22px) saturate(185%)",
    fallback: "blur(22px) saturate(185%)",
    optics: {
      refraction: 20,
      bezel: 0.24,
      curvature: 4,
      ior: 1.5,
      chroma: 0,
      blur: 0,
      specular: 0.62,
      specularWidth: 2,
      lightAngle: -120,
      mapScale: 0.5,
    },
  },
  dock: {
    tier: "refract",
    radius: 24,
    backdropPrefix: "blur(3px) saturate(1.55)",
    frostedFilter: "blur(18px) saturate(185%)",
    fallback: "blur(18px) saturate(185%)",
    optics: {
      refraction: 22,
      bezel: 0.58,
      curvature: 3.2,
      ior: 1.52,
      chroma: 0,
      blur: 0,
      specular: 0.82,
      specularWidth: 2.2,
      lightAngle: -120,
      mapScale: 0.75,
    },
  },
  pill: {
    tier: "refract",
    radius: 999,
    backdropPrefix: "blur(1.5px) saturate(1.45)",
    frostedFilter: "blur(14px) saturate(180%)",
    fallback: "blur(14px) saturate(180%)",
    optics: {
      refraction: 18,
      bezel: 0.92,
      curvature: 2.6,
      ior: 1.52,
      chroma: 0,
      blur: 0,
      specular: 0.86,
      specularWidth: 2,
      lightAngle: -120,
      mapScale: 1,
    },
  },
  drawer: {
    tier: "frosted",
    radius: 20,
    backdropPrefix: "",
    frostedFilter: "blur(24px) saturate(185%)",
    fallback: "blur(24px) saturate(185%)",
    optics: {
      refraction: 20,
      bezel: 0.22,
      curvature: 4,
      ior: 1.5,
      chroma: 0,
      blur: 0,
      specular: 0.65,
      specularWidth: 2,
      lightAngle: -120,
      mapScale: 0.5,
    },
  },
  menu: {
    tier: "refract",
    radius: 16,
    backdropPrefix: "blur(10px) saturate(1.65)",
    frostedFilter: "blur(18px) saturate(185%)",
    fallback: "blur(18px) saturate(185%)",
    optics: {
      refraction: 16,
      bezel: 0.3,
      curvature: 4,
      ior: 1.5,
      chroma: 0,
      blur: 0,
      specular: 0.72,
      specularWidth: 1.8,
      lightAngle: -120,
      mapScale: 0.75,
    },
  },
};

function placeBox(el: HTMLElement | null, w: number, h: number, r: number) {
  if (!el) return;
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  el.style.borderRadius = `${r}px`;
}

export function LiquidGlass({
  variant = "dock",
  radius,
  optics,
  pressSquish = false,
  reducedTransparency = false,
  className = "",
  style,
  children,
  ...rest
}: LiquidGlassProps) {
  const preset = VARIANT_PRESETS[variant];
  const targetRadius = radius ?? preset.radius;
  const useSvgRefraction = preset.tier === "refract" && !reducedTransparency;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const shadowRef = useRef<HTMLSpanElement | null>(null);
  const glassLayerRef = useRef<HTMLSpanElement | null>(null);
  const tintRef = useRef<HTMLSpanElement | null>(null);
  const glassRef = useRef<GlassController | null>(null);

  const opticsKey = optics ? JSON.stringify(optics) : "";

  useEffect(() => {
    const host = hostRef.current;
    const glassLayer = glassLayerRef.current;
    if (!host || !glassLayer) return;

    if (!useSvgRefraction) {
      // Tier-2 frosted or reduced transparency: reset any leftover Tier-1 inline box dimensions
      for (const layer of [shadowRef.current, tintRef.current, glassLayer]) {
        if (!layer) continue;
        layer.style.width = "";
        layer.style.height = "";
        layer.style.left = "";
        layer.style.top = "";
        layer.style.transform = "";
      }
      glassLayer.style.clipPath = "";
      if (reducedTransparency) {
        glassLayer.style.backdropFilter = "none";
        glassLayer.style.setProperty("-webkit-backdrop-filter", "none");
      } else {
        glassLayer.style.backdropFilter = preset.frostedFilter;
        glassLayer.style.setProperty(
          "-webkit-backdrop-filter",
          preset.frostedFilter,
        );
      }
      return;
    }

    const mergedOptics: GlassOptics = {
      ...preset.optics,
      ...(opticsKey ? (JSON.parse(opticsKey) as Partial<GlassOptics>) : {}),
    };

    let resizeTimer: number | null = null;
    let lastW = 0;
    let lastH = 0;

    const syncGeometry = () => {
      const W = host.offsetWidth;
      const H = host.offsetHeight;
      if (W < 2 || H < 2) return;
      if (Math.abs(W - lastW) < 2 && Math.abs(H - lastH) < 2) return;
      lastW = W;
      lastH = H;

      const r = Math.min(targetRadius, W / 2, H / 2);
      placeBox(shadowRef.current, W, H, r);
      placeBox(tintRef.current, W, H, r);

      glassRef.current?.update({
        x: 0,
        y: 0,
        width: W,
        height: H,
        radius: r,
        hidden: false,
      });
    };

    glassRef.current = createGlass(glassLayer, {
      ...mergedOptics,
      mode: "backdrop",
      clip: true,
      backdropPrefix: preset.backdropPrefix,
      fallback: preset.fallback,
    });

    const observer = new ResizeObserver(() => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        syncGeometry();
      }, 100);
    });
    observer.observe(host, { box: "border-box" });
    syncGeometry();

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      observer.disconnect();
      glassRef.current?.destroy();
      glassRef.current = null;
    };
  }, [
    useSvgRefraction,
    reducedTransparency,
    targetRadius,
    opticsKey,
    preset.backdropPrefix,
    preset.fallback,
    preset.frostedFilter,
    preset.optics,
  ]);

  const radiusCss = targetRadius >= 999 ? "9999px" : `${targetRadius}px`;
  const mergedStyle: CSSProperties = {
    borderRadius: radiusCss,
    ...style,
  };

  return (
    <div
      ref={hostRef}
      data-lg-variant={variant}
      data-lg-tier={preset.tier}
      data-lg-reduced={reducedTransparency ? "true" : undefined}
      className={`lg-host lg-host-${variant} ${pressSquish ? "lg-press-squish" : ""} ${className}`}
      style={mergedStyle}
      {...rest}
    >
      {/* Dedicated decorative glass stack behind interactive children */}
      <span aria-hidden="true" className="lg-body-stack">
        {/* Unclipped ambient elevation shadow */}
        <span
          ref={shadowRef}
          className={`lg-body-shadow lg-shadow-${variant}`}
          style={
            !useSvgRefraction
              ? { inset: 0, borderRadius: radiusCss }
              : undefined
          }
        />

        {/* Glass layer (Tier-1 single-pass SVG refraction OR Tier-2 GPU frosted blur) */}
        <span
          ref={glassLayerRef}
          className="lg-body-glass"
          style={{
            inset: 0,
            borderRadius: radiusCss,
          }}
        />

        {/* Sheer readability tint (+ directional -120° Fresnel CSS rim for Tier-2 panels) */}
        <span
          ref={tintRef}
          className={`lg-body-tint lg-tint-${variant} ${
            !useSvgRefraction && !reducedTransparency ? "lg-frosted-rim" : ""
          }`}
          style={
            !useSvgRefraction
              ? { inset: 0, borderRadius: radiusCss }
              : undefined
          }
        />
      </span>

      {/* Crisp foreground content layer */}
      <div className="relative z-10 h-full w-full flex flex-col min-h-0">
        {children}
      </div>
    </div>
  );
}
