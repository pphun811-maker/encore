export interface GlassOptics {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  radius?: number;
  refraction?: number;
  bezel?: number;
  curvature?: number;
  ior?: number;
  invert?: boolean;
  chroma?: number;
  blur?: number;
  specular?: number;
  specularWidth?: number;
  lightAngle?: number;
  rimModel?: "lifelike" | "classic";
  mapScale?: number;
}

export interface GlassOptions extends GlassOptics {
  mode?: "content" | "backdrop";
  fit?: boolean;
  clip?: boolean;
  fallback?: string;
  /** Optional native GPU CSS backdrop-filter prefix before url(#...) in Chromium */
  backdropPrefix?: string;
  /**
   * Keep the refraction but drop the specular rim material. Applied as an attribute change on the
   * existing filter graph: no rebuild and no displacement map regeneration.
   * Currently unused by the app: gaussian-glass mode skips the filter graph entirely instead
   * (`activeSvg` false), so it never reaches this option.
   */
  material?: boolean;
  /**
   * Attach the engine's own ResizeObserver (default true). Set false when the caller owns
   * measurement and reports the box through GlassController.setBox().
   */
  observeResize?: boolean;
  /**
   * Skip the filter's own inside/outside stitch. Only valid for backdrop glass whose element clips
   * itself (border-radius), where everything outside the lens is hidden anyway.
   */
  selfClipped?: boolean;
  sync?: boolean;
  hidden?: boolean;
}

export interface GlassController {
  update(
    next?: GlassOptics & {
      hidden?: boolean;
      backdropPrefix?: string;
      fallback?: string;
      material?: boolean;
    },
  ): void;
  /** Report the filtered element's border box in CSS px (used with observeResize: false). */
  setBox(width: number, height: number): void;
  flush(): void;
  readonly params: Required<GlassOptics>;
  readonly filterId: string;
  destroy(): void;
}

export interface SpringOptions {
  stiffness?: number;
  damping?: number;
  mass?: number;
}

export interface SpringController {
  set(next: number, opts?: { immediate?: boolean }): void;
  readonly value: number;
  readonly target: number;
  stop(): void;
}

export const DEFAULTS: Readonly<Required<GlassOptics>>;
export const engine: "blink" | "webkit" | "gecko" | "unknown";
export const reducedMotion: { readonly matches: boolean };

export function renderLensMap(
  options?: GlassOptics,
  scale?: number,
): { canvas: HTMLCanvasElement; width: number; height: number; scale: number };

export function createGlass(
  target: HTMLElement,
  options?: GlassOptions,
): GlassController;

export function createSpring(
  initial: number,
  onUpdate: (value: number, velocity: number) => void,
  options?: SpringOptions,
): SpringController;
