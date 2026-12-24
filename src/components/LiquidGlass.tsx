import {
  useEffect,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { useIsDarkTheme } from "../hooks/useIsDarkTheme";
import { subscribeGlassResync } from "../lib/glassResync";
import { useUiStore } from "../store/useUiStore";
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
  /**
   * Low-cost mode: the whole liquid *material* goes away — refraction (no SVG graph is built at
   * all), specular rim, Fresnel edge, sheen. Only transparency and a plain compositor
   * `backdrop-filter` blur remain, i.e. the same rendering path Tier-2 panels use.
   * It also switches to the preset's `gaussianFilter`, a deliberately shorter blur than the normal
   * frosted value: the pasted-overlook of a plain blur reads as much denser than the same radius
   * under refraction, and a shorter radius is cheaper to raster for exactly the mode that exists to
   * cut cost.
   * Independent from `reducedTransparency` (which drops the blur too): here the blur stays, so the
   * panel still reads as glass, it just stops paying for a displacement map per frame.
   */
  gaussianGlass?: boolean;
  /**
   * Hold the SVG refraction off (native GPU frosted blur only) while the host is mid-morph.
   * Resizing a refracting lens regenerates a displacement map on every frame, and a tier switch
   * tears the filter graph down mid-flight; suspending keeps the morph at full frame rate and
   * re-initializes the refraction at the final, stable size.
   */
  suspendRefraction?: boolean;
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
  /**
   * Backdrop blur for the performance mode (`gaussianGlass`). Shorter than `frostedFilter` on
   * purpose: without edge refraction the surface no longer gives the eye a sharp rim to read
   * against, so the same radius looks noticeably mushier, and a plain blur has no `blur(3px)` lens
   * prefix to sit behind — it is the only thing left between the panel and the page.
   */
  gaussianFilter: string;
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
  > & { rimModel?: "lifelike" | "classic" };
  lightSpecular: number;
}

const CLASSIC_VARIANT_PRESETS: Record<LiquidGlassVariant, VariantPreset> = {
  sidebar: {
    tier: "frosted",
    radius: 20,
    backdropPrefix: "",
    frostedFilter: "blur(22px) saturate(185%)",
    gaussianFilter: "blur(14px) saturate(180%)",
    fallback: "blur(22px) saturate(185%)",
    lightSpecular: 0.62,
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
      rimModel: "classic",
      mapScale: 0,
    },
  },
  dock: {
    tier: "refract",
    radius: 24,
    backdropPrefix: "blur(3px) saturate(1.55)",
    frostedFilter: "blur(18px) saturate(185%)",
    gaussianFilter: "blur(10px) saturate(175%)",
    fallback: "blur(18px) saturate(185%)",
    lightSpecular: 0.82,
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
      rimModel: "classic",
      mapScale: 0,
    },
  },
  pill: {
    tier: "refract",
    radius: 999,
    backdropPrefix: "blur(1.5px) saturate(1.45)",
    frostedFilter: "blur(14px) saturate(180%)",
    gaussianFilter: "blur(8px) saturate(175%)",
    fallback: "blur(14px) saturate(180%)",
    lightSpecular: 0.86,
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
      rimModel: "classic",
      mapScale: 0,
    },
  },
  drawer: {
    tier: "frosted",
    radius: 20,
    backdropPrefix: "",
    frostedFilter: "blur(28px) saturate(190%)",
    gaussianFilter: "blur(16px) saturate(180%)",
    fallback: "blur(28px) saturate(190%)",
    lightSpecular: 0.65,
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
      rimModel: "classic",
      mapScale: 0,
    },
  },
  menu: {
    tier: "refract",
    radius: 16,
    backdropPrefix: "blur(10px) saturate(1.65)",
    frostedFilter: "blur(18px) saturate(185%)",
    gaussianFilter: "blur(10px) saturate(175%)",
    fallback: "blur(18px) saturate(185%)",
    lightSpecular: 0.72,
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
      rimModel: "classic",
      mapScale: 0,
    },
  },
};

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
    frostedFilter: "blur(10px) saturate(165%)",
    gaussianFilter: "blur(14px) saturate(180%)",
    fallback: "blur(10px) saturate(165%)",
    lightSpecular: 0.24,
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
      mapScale: 0,
    },
  },
  dock: {
    tier: "refract",
    radius: 24,
    backdropPrefix: "blur(1.8px) saturate(1.45)",
    frostedFilter: "blur(5px) saturate(1.5)",
    gaussianFilter: "blur(10px) saturate(175%)",
    fallback: "blur(5px) saturate(1.5)",
    lightSpecular: 0.54,
    optics: {
      refraction: 18,
      bezel: 0.56,
      curvature: 3.2,
      ior: 1.52,
      chroma: 0,
      blur: 0,
      specular: 0.62,
      specularWidth: 1.35,
      lightAngle: -120,
      mapScale: 0,
    },
  },
  pill: {
    tier: "refract",
    radius: 999,
    backdropPrefix: "blur(1.2px) saturate(1.42)",
    frostedFilter: "blur(4px) saturate(1.45)",
    gaussianFilter: "blur(8px) saturate(175%)",
    fallback: "blur(4px) saturate(1.45)",
    lightSpecular: 0.56,
    optics: {
      refraction: 14,
      bezel: 0.72,
      curvature: 2.7,
      ior: 1.52,
      chroma: 0,
      blur: 0,
      specular: 0.64,
      specularWidth: 1.25,
      lightAngle: -120,
      mapScale: 0,
    },
  },
  drawer: {
    tier: "frosted",
    radius: 20,
    backdropPrefix: "",
    frostedFilter: "blur(14px) saturate(175%)",
    gaussianFilter: "blur(16px) saturate(180%)",
    fallback: "blur(14px) saturate(175%)",
    lightSpecular: 0.26,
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
      mapScale: 0,
    },
  },
  menu: {
    tier: "refract",
    radius: 16,
    backdropPrefix: "blur(4.5px) saturate(1.5)",
    frostedFilter: "blur(6px) saturate(1.5)",
    gaussianFilter: "blur(10px) saturate(175%)",
    fallback: "blur(6px) saturate(1.5)",
    lightSpecular: 0.50,
    optics: {
      refraction: 16,
      bezel: 0.36,
      curvature: 3.2,
      ior: 1.52,
      chroma: 0,
      blur: 0,
      specular: 0.58,
      specularWidth: 1.3,
      lightAngle: -120,
      mapScale: 0,
    },
  },
};

export function LiquidGlass({
  variant = "dock",
  radius,
  optics,
  pressSquish = false,
  reducedTransparency = false,
  gaussianGlass = false,
  suspendRefraction = false,
  className = "",
  style,
  children,
  ...rest
}: LiquidGlassProps) {
  const isClassic = useUiStore((s) => s.liquidGlassStyle === "classic");
  const preset = isClassic
    ? CLASSIC_VARIANT_PRESETS[variant]
    : VARIANT_PRESETS[variant];
  const isDark = useIsDarkTheme();
  const defaultSpecular = isDark ? preset.optics.specular : preset.lightSpecular;
  const targetRadius = radius ?? preset.radius;
  const useSvgRefraction = preset.tier === "refract";
  // Gaussian-glass mode is the low-cost path: it must not build the SVG graph at all. Previously it
  // still ran the full feImage + feDisplacementMap pass and only dropped the specular rim inside the
  // filter, which is why turning it on saved nothing — the displacement map is the expensive part,
  // not the rim. Keeping `activeSvg` false lands it on the same plain `backdrop-filter` branch that
  // Tier-2 panels already use, so no filter graph, no map decode, no per-resize flush.
  const activeSvg =
    useSvgRefraction &&
    !reducedTransparency &&
    !suspendRefraction &&
    !gaussianGlass;

  // The performance mode swaps in the shorter `gaussianFilter`: with no refracting edge, the normal
  // frosted radius over a plain blur reads far denser than the same radius under the lens.
  const frostedFilter = gaussianGlass
    ? preset.gaussianFilter
    : preset.frostedFilter;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const glassLayerRef = useRef<HTMLSpanElement | null>(null);
  const glassRef = useRef<GlassController | null>(null);

  const opticsKey = optics ? JSON.stringify(optics) : "";

  // The glass layer inherits the host's border-radius, which already clips everything outside the
  // lens, so the filter can skip its own inside/outside stitch. That only holds while the host is
  // actually rounded: a caller may override borderRadius through `style`, in which case the full
  // graph is kept.
  const styleRadius = style?.borderRadius;
  const selfClipped =
    styleRadius === undefined ||
    (typeof styleRadius === "number" && styleRadius > 0) ||
    (typeof styleRadius === "string" && parseFloat(styleRadius) > 0);

  const mergedOptics = (): GlassOptics => ({
    rimModel: "lifelike",
    ...preset.optics,
    specular: defaultSpecular,
    ...(opticsKey ? (JSON.parse(opticsKey) as Partial<GlassOptics>) : {}),
  });

  // Shared by the lifecycle effect and the resync listeners below.
  const syncRef = useRef<((force: boolean) => void) | null>(null);
  const scheduleResizeSyncRef = useRef<(() => void) | null>(null);
  // The lifecycle effect must not re-run when only the radius / optics change, so both the
  // geometry sync and the controller read the current values from refs instead of closing over
  // the render they were created in.
  const targetRadiusRef = useRef(targetRadius);
  targetRadiusRef.current = targetRadius;
  const mergedOpticsRef = useRef<GlassOptics>(mergedOptics());
  mergedOpticsRef.current = mergedOptics();

  // Lifecycle: the refraction controller is only created / destroyed when the tier itself changes.
  // Radius and optics changes are applied in place by the incremental effect below, so tweaking a
  // lens never tears the filter down and re-blurs the surface from scratch.
  useEffect(() => {
    const host = hostRef.current;
    const glassLayer = glassLayerRef.current;
    if (!host || !glassLayer) return;

    let resizeTimer: number | null = null;
    let lastW = 0;
    let lastH = 0;

    const syncGeometry = (force: boolean) => {
      const W = Math.round(host.offsetWidth);
      const H = Math.round(host.offsetHeight);
      if (W < 2 || H < 2) {
        // Hidden / zero-sized: forget the last box so coming back always re-flushes.
        lastW = 0;
        lastH = 0;
        return;
      }
      if (!force && W === lastW && H === lastH) return;
      lastW = W;
      lastH = H;

      const r = Math.min(targetRadiusRef.current, W / 2, H / 2);
      const glass = glassRef.current;
      if (!glass) return;
      glass.update({
        x: 0,
        y: 0,
        width: W,
        height: H,
        radius: r,
        hidden: false,
      });
      glass.setBox(W, H);
      if (force) glass.flush();
    };

    if (!activeSvg) {
      glassLayer.style.clipPath = "";
      glassLayer.style.filter = "";
      if (reducedTransparency) {
        glassLayer.style.backdropFilter = "none";
        glassLayer.style.setProperty("-webkit-backdrop-filter", "none");
      } else {
        glassLayer.style.backdropFilter = frostedFilter;
        glassLayer.style.setProperty("-webkit-backdrop-filter", frostedFilter);
      }
      syncRef.current = null;
      scheduleResizeSyncRef.current = null;
      return () => {
        glassLayer.style.backdropFilter = "";
        glassLayer.style.removeProperty("-webkit-backdrop-filter");
      };
    }

    // Clear stale reduced/frosted inline rules and show native blur immediately until SVG map decodes
    glassLayer.style.clipPath = "";
    glassLayer.style.filter = "";
    glassLayer.style.backdropFilter = preset.fallback;
    glassLayer.style.setProperty("-webkit-backdrop-filter", preset.fallback);

    glassRef.current = createGlass(glassLayer, {
      ...mergedOpticsRef.current,
      mode: "backdrop",
      clip: false,
      selfClipped,
      // React owns the only ResizeObserver; a second observer inside the engine fought it over the
      // same box and left the map one pixel off.
      observeResize: false,
      backdropPrefix: preset.backdropPrefix,
      fallback: preset.fallback,
    });
    syncRef.current = syncGeometry;
    // Coalesce both ResizeObserver and window.resize into one trailing settle
    // timer: while dragging the window, the existing objectBoundingBox SVG map
    // stretches cleanly in GPU hardware without mid-drag regeneration churn.
    const scheduleResizeSync = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        syncGeometry(false);
      }, 180);
    };
    scheduleResizeSyncRef.current = scheduleResizeSync;

    const observer = new ResizeObserver(scheduleResizeSync);
    observer.observe(host, { box: "border-box" });
    syncGeometry(true);

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      observer.disconnect();
      glassRef.current?.destroy();
      glassRef.current = null;
      syncRef.current = null;
      scheduleResizeSyncRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeSvg,
    reducedTransparency,
    frostedFilter,
    preset.fallback,
    preset.backdropPrefix,
    selfClipped,
  ]);

  // Incremental optics: re-points the existing controller instead of rebuilding it.
  useEffect(() => {
    const glass = glassRef.current;
    if (!glass) return;
    glass.update({
      ...mergedOpticsRef.current,
      backdropPrefix: preset.backdropPrefix,
      fallback: preset.fallback,
    });
    syncRef.current?.(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetRadius, opticsKey, preset.backdropPrefix, preset.fallback, defaultSpecular, isClassic]);

  // Re-verify geometry after hidden round trips (minimize, tray, immersive cover) and after a
  // window resize settles: an element can return from a hidden state at a new size without the
  // ResizeObserver firing.
  //
  // Only active SVG refraction instances need these listeners, and window resize is trailing-
  // debounced with `force = false` so dragging the window never forces `glass.flush()` / filter ID
  // churn on lenses whose own box did not change.
  useEffect(() => {
    if (!activeSvg) return;
    const resync = () => {
      if (document.visibilityState !== "visible") return;
      syncRef.current?.(true);
    };
    const unsubscribe = subscribeGlassResync(resync);
    const onVisibility = () => {
      if (document.visibilityState === "visible") syncRef.current?.(true);
    };
    const onWindowResize = () => {
      scheduleResizeSyncRef.current?.();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onWindowResize);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onWindowResize);
    };
  }, [activeSvg]);

  // Development-only guard: warns the moment an ancestor creates a Backdrop Root, or the glass
  // layer collapses / loses its filter. Tree-shaken out of production builds.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const host = hostRef.current;
    if (!host) return;
    let timer: number | null = null;
    const run = () => {
      timer = null;
      void import("../lib/devGlassGuard").then(({ inspectGlassHost }) => {
        inspectGlassHost(host, glassLayerRef.current, {
          variant,
          reducedTransparency,
        });
      });
    };
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(run, 240);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(host);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [variant, reducedTransparency, activeSvg]);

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
      data-lg-gaussian={gaussianGlass ? "true" : undefined}
      className={`lg-host lg-host-${variant} ${pressSquish ? "lg-press-squish" : ""} ${className}`}
      style={mergedStyle}
      {...rest}
    >
      {/* Dedicated decorative glass stack behind interactive children */}
      <span aria-hidden="true" className="lg-body-stack">
        {/* Unclipped ambient elevation shadow */}
        <span className={`lg-body-shadow lg-shadow-${variant}`} />

        {/* Glass layer (Tier-1 single-pass SVG refraction OR Tier-2 GPU frosted blur) */}
        <span ref={glassLayerRef} className="lg-body-glass" />

        {/* Sheer readability tint (+ directional -120° Fresnel CSS rim for Tier-2 panels) */}
        <span
          className={`lg-body-tint lg-tint-${variant} ${
            !useSvgRefraction && !reducedTransparency && !gaussianGlass
              ? "lg-frosted-rim"
              : ""
          }`}
        />
      </span>

      {/* Crisp foreground content layer */}
      <div className="lg-content relative z-10 h-full w-full flex flex-col min-h-0">
        {children}
      </div>
    </div>
  );
}
