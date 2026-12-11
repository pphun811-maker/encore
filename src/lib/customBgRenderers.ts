import {
  BaseRenderer,
  createPaletteFromImage,
  srgbToOkLab,
  type HistogramSource,
} from "@applemusic-like-lyrics/core";

const COLOR_COUNT = 4;
const PALETTE_TRANSITION_MS = 1200;
const DEFAULT_MAX_FPS = 30;
const TAU = Math.PI * 2;

const DEFAULT_OKLAB_COLORS = new Float32Array(
  [
    [0.14, 0.16, 0.24],
    [0.18, 0.12, 0.22],
    [0.09, 0.14, 0.2],
    [0.12, 0.11, 0.16],
  ].flatMap((rgb) => srgbToOkLab([rgb[0], rgb[1], rgb[2]])),
);

const FULLSCREEN_VERT_GLSL = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const SHARED_GLSL_HELPERS = `
precision highp float;

uniform vec2 u_resolution;
uniform float u_aspect;
uniform float u_time;
uniform vec3 u_colors[4];
uniform vec4 u_seed;
uniform float u_lowFreq;
uniform float u_lyricScrim;

float encodeSrgb(float c) {
  return c <= 0.0031308
    ? 12.92 * c
    : 1.055 * pow(max(c, 0.0), 1.0 / 2.4) - 0.055;
}

vec3 okLabToSrgb(vec3 color) {
  float lRoot = color.x + 0.3963377774 * color.y + 0.2158037573 * color.z;
  float mRoot = color.x - 0.1055613458 * color.y - 0.0638541728 * color.z;
  float sRoot = color.x - 0.0894841775 * color.y - 1.2914855480 * color.z;
  float l = lRoot * lRoot * lRoot;
  float m = mRoot * mRoot * mRoot;
  float s = sRoot * sRoot * sRoot;
  vec3 lin = vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
  return vec3(
    encodeSrgb(clamp(lin.r, 0.0, 1.0)),
    encodeSrgb(clamp(lin.g, 0.0, 1.0)),
    encodeSrgb(clamp(lin.b, 0.0, 1.0))
  );
}

float ign(vec2 pos) {
  return fract(52.9829189 * fract(dot(pos, vec2(0.06711056, 0.00583715))));
}

vec2 rot2(vec2 p, float a) {
  float s = sin(a);
  float c = cos(a);
  return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
}
`;

/**
 * Custom Style 4: Multi-layered Aurora Silk Curtains
 * Sweeping luminous curtains with vertical silk fold striations and gentle beat lift.
 */
const AURORA_CURTAIN_FRAG_GLSL = `${SHARED_GLSL_HELPERS}

float curtainLayer(vec2 p, float t, float seed, float freq, float width, float lift) {
  float wave =
    0.24 * sin(p.x * freq + t * 0.65 + seed) +
    0.13 * sin(p.x * (freq * 1.92) - t * 0.48 + seed * 1.7) +
    0.06 * cos(p.x * (freq * 3.15) + t * 0.92 - seed * 0.8);

  float dist = p.y - (wave + lift);
  // Asymmetric vertical curtain profile: crisp luminous lower edge, soft fading upward trail
  float below = smoothstep(-0.34 * width, 0.04, dist);
  float above = exp(-max(dist, 0.0) * (3.1 / width));
  float core = exp(-dist * dist * (14.0 / (width * width)));

  // Delicate vertical silk fold striations drifting smoothly along the curtain
  float folds =
    0.62 +
    0.24 * sin(p.x * 7.5 + wave * 3.2 - t * 0.9 + seed) +
    0.14 * sin(p.x * 13.0 - t * 1.25 + seed * 2.3);

  return (below * above * 0.78 + core * 0.52) * folds;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 p = vec2((uv.x - 0.5) * u_aspect, uv.y - 0.5);

  // Subtle album-specific diagonal tilt
  float tilt = (u_seed.w - 0.5) * 0.42;
  vec2 rp = rot2(p, tilt);

  float t = u_time * 0.68;
  float pulse = u_lowFreq;

  // Deep atmospheric sky base derived from darkest cover tones
  vec3 baseOk = mix(u_colors[3], u_colors[2], smoothstep(-0.65, 0.75, uv.y + 0.15 * sin(uv.x * 2.2 + t * 0.25)));
  baseOk.x *= 0.44;
  vec3 col = okLabToSrgb(baseOk);

  // Three distinct silk aurora curtains with harmonic palette blending
  float c1 = curtainLayer(rp, t, u_seed.x, 1.45, 0.95, -0.14 + 0.04 * pulse);
  float c2 = curtainLayer(rp * vec2(1.06, 0.96), t * 0.84 + 1.4, u_seed.y, 1.85, 0.85, 0.04 + 0.03 * pulse);
  float c3 = curtainLayer(rp * vec2(0.92, 1.08), t * 1.12 + 2.9, u_seed.z, 2.25, 0.76, 0.20);

  vec3 ribbon1 = okLabToSrgb(mix(u_colors[0], u_colors[1], 0.5 + 0.5 * sin(rp.x * 1.3 + t * 0.35 + u_seed.x)));
  vec3 ribbon2 = okLabToSrgb(mix(u_colors[1], u_colors[2], 0.5 + 0.5 * cos(rp.x * 1.1 - t * 0.28 + u_seed.y)));
  vec3 ribbon3 = okLabToSrgb(mix(u_colors[2], u_colors[0], 0.5 + 0.5 * sin(rp.x * 1.6 + t * 0.42 + u_seed.z)));

  float energyGain = 1.0 + 0.26 * pulse;
  col += ribbon1 * c1 * (0.68 * energyGain);
  col += ribbon2 * c2 * (0.56 * energyGain);
  col += ribbon3 * c3 * (0.42 * energyGain);

  // Soft horizon atmospheric bloom
  float glow = exp(-dot(p * vec2(0.65, 1.2), p * vec2(0.65, 1.2)) * 1.5);
  col += okLabToSrgb(u_colors[0]) * glow * (0.14 + 0.06 * pulse);

  // Vignette + gentle lyric scrim + highlight roll-off for crisp white text contrast
  float vig = 1.0 - smoothstep(0.35, 1.25, length(uv - 0.5) * 1.45) * 0.34;
  col *= vig;
  col *= mix(1.0, 0.84, u_lyricScrim);
  col = col / (1.0 + max(col, 0.0) * (0.42 + 0.28 * u_lyricScrim));

  // Interleaved gradient noise dithering (eliminates 8-bit dark banding)
  col += vec3((ign(gl_FragCoord.xy) - 0.5) / 255.0);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

/**
 * Custom Style 5: Liquid Bokeh Orbs & Caustic Halos
 * Floating luminous spheres drifting on coupled Lissajous orbits with soft metaball merging
 * and delicate glass-like rim halos.
 */
const LIQUID_ORBS_FRAG_GLSL = `${SHARED_GLSL_HELPERS}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 p = vec2((uv.x - 0.5) * u_aspect, uv.y - 0.5);

  float t = u_time * 0.54;
  float pulse = u_lowFreq;
  float radBoost = 1.0 + 0.13 * pulse;
  float spreadX = min(0.54 * u_aspect, 0.72);

  // 5 coupled Lissajous orb centers (aspect-aware so orbs stay organically circular)
  vec2 c0 = vec2(
    sin(t * 0.71 + u_seed.x) * spreadX * 0.78,
    cos(t * 0.53 + u_seed.y) * 0.34
  );
  vec2 c1 = vec2(
    cos(t * 0.59 + u_seed.y * 1.3 + 1.2) * spreadX * 0.84,
    sin(t * 0.77 + u_seed.z) * 0.36
  );
  vec2 c2 = vec2(
    sin(t * 0.47 - u_seed.z * 0.9 + 2.5) * spreadX * 0.72,
    cos(t * 0.63 + u_seed.x * 1.4 + 0.8) * 0.38
  );
  vec2 c3 = vec2(
    cos(t * 0.83 + u_seed.w * 2.1 + 3.9) * spreadX * 0.64,
    sin(t * 0.43 - u_seed.x + 1.9) * 0.32
  );
  vec2 c4 = vec2(
    sin(t * 0.37 + u_seed.y * 1.9 + 5.1) * spreadX * 0.56,
    cos(t * 0.69 - u_seed.w * 1.7) * 0.30
  );

  float d0 = length(p - c0) / (0.44 * radBoost);
  float d1 = length(p - c1) / (0.40 * radBoost);
  float d2 = length(p - c2) / (0.37 * radBoost);
  float d3 = length(p - c3) / (0.33 * radBoost);
  float d4 = length(p - c4) / (0.30 * radBoost);

  // Soft bokeh core weights
  float w0 = exp(-d0 * d0 * 2.25);
  float w1 = exp(-d1 * d1 * 2.45);
  float w2 = exp(-d2 * d2 * 2.55);
  float w3 = exp(-d3 * d3 * 2.75);
  float w4 = exp(-d4 * d4 * 2.85);

  // Subtle liquid caustic halo rings around the larger orbs
  float ring0 = exp(-pow(d0 - 0.72, 2.0) * 18.0) * 0.22;
  float ring1 = exp(-pow(d1 - 0.70, 2.0) * 18.0) * 0.20;
  float ring2 = exp(-pow(d2 - 0.68, 2.0) * 18.0) * 0.17;
  float ring3 = exp(-pow(d3 - 0.66, 2.0) * 20.0) * 0.15;

  // Deep velvety cover-tinted backdrop
  vec3 bgOk = mix(u_colors[3], u_colors[2], smoothstep(-0.6, 0.6, p.y));
  bgOk.x *= 0.34;
  vec3 bgCol = okLabToSrgb(bgOk);

  // Perceptual OkLab orb palette (5th orb blends highlight of 0 & 1)
  vec3 o0 = okLabToSrgb(u_colors[0]);
  vec3 o1 = okLabToSrgb(u_colors[1]);
  vec3 o2 = okLabToSrgb(u_colors[2]);
  vec3 o3 = okLabToSrgb(u_colors[3]);
  vec3 o4 = okLabToSrgb(mix(u_colors[0], u_colors[1], 0.5) + vec3(0.08, 0.0, 0.0));

  float ringGain = 1.0 + 0.45 * pulse;
  vec3 orbLight =
    o0 * (w0 * 0.76 + ring0 * ringGain) +
    o1 * (w1 * 0.72 + ring1 * ringGain) +
    o2 * (w2 * 0.64 + ring2 * ringGain) +
    o3 * (w3 * 0.56 + ring3 * ringGain) +
    o4 * (w4 * 0.54);

  // Metaball smooth merge contour highlight where orbs overlap
  float field = w0 + w1 + w2 + w3 + w4;
  float mergeSheen = smoothstep(0.85, 1.75, field) * (0.08 + 0.05 * pulse);

  vec3 col = bgCol + orbLight * (0.86 + 0.14 * pulse) + o4 * mergeSheen;

  // Vignette + lyric contrast control + soft highlight compression
  float vig = 1.0 - smoothstep(0.32, 1.22, length(uv - 0.5) * 1.45) * 0.36;
  col *= vig;
  col *= mix(1.0, 0.84, u_lyricScrim);
  col = col / (1.0 + max(col, 0.0) * (0.48 + 0.28 * u_lyricScrim));

  col += vec3((ign(gl_FragCoord.xy) - 0.5) / 255.0);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function loadCoverImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load cover image: ${url}`));
    img.src = url;
  });
}

function isHighpWebGLSupported(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    if (!gl) return false;
    const fmt = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    const ok = Boolean(fmt && fmt.precision > 0);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Condition 4 OkLab colors for rich atmospheric dark-stage rendering behind white lyrics.
 * Preserves monochrome covers as neutral grayscale while ensuring vivid separation for colored covers.
 */
function conditionPaletteOkLab(
  palette: Array<[number, number, number]>,
  out: Float32Array,
): void {
  const lightnessTargets = [0.66, 0.56, 0.46, 0.36];
  for (let i = 0; i < COLOR_COUNT; i++) {
    const [r, g, b] = palette[i % palette.length];
    const [L, a, bk] = srgbToOkLab([r / 255, g / 255, b / 255]);
    const chroma = Math.hypot(a, bk);
    const chromatic = chroma > 0.025;

    // Pull extreme pure-white or crushed-black covers into a velvety luminous band
    const targetL = clamp(lerp(L, lightnessTargets[i], 0.32), 0.24, 0.72);
    const chromaBoost = chromatic ? clamp(1.18, 1.0, 0.24 / Math.max(chroma, 1e-4)) : 1.0;

    out[i * 3] = targetL;
    out[i * 3 + 1] = a * chromaBoost;
    out[i * 3 + 2] = bk * chromaBoost;
  }
}

interface UniformHandles {
  resolution: WebGLUniformLocation | null;
  aspect: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  colors: WebGLUniformLocation | null;
  seed: WebGLUniformLocation | null;
  lowFreq: WebGLUniformLocation | null;
  lyricScrim: WebGLUniformLocation | null;
}

abstract class CustomShaderBackdropRenderer extends BaseRenderer {
  static isSupported(): boolean {
    return isHighpWebGLSupported();
  }

  protected abstract readonly fragmentSource: string;

  private gl: WebGLRenderingContext;
  private program: WebGLProgram | null = null;
  private quadBuffer: WebGLBuffer | null = null;
  private uniforms: UniformHandles | null = null;
  private contextLost = false;
  private disposed = false;

  private tickHandle = 0;
  private lastTickTime = 0;
  private lastFrameTime = 0;
  private frameTime = 0;
  private maxFPS = DEFAULT_MAX_FPS;
  private paused = false;
  private staticMode = false;

  private targetWidth = 0;
  private targetHeight = 0;
  private currentWidth = 0;
  private currentHeight = 0;

  private albumRequestId = 0;
  private paletteTransitionElapsed = PALETTE_TRANSITION_MS;
  private readonly fromColors = new Float32Array(DEFAULT_OKLAB_COLORS);
  private readonly toColors = new Float32Array(DEFAULT_OKLAB_COLORS);
  private readonly colorBuffer = new Float32Array(DEFAULT_OKLAB_COLORS);
  private readonly nextColors = new Float32Array(COLOR_COUNT * 3);

  private readonly seed = new Float32Array(4);
  private volume = 0;
  private smoothedVolume = 0;
  private lyricScrim = 1;
  private lyricScrimTarget = 1;

  constructor(canvas: HTMLCanvasElement, fragmentSource: string) {
    super(canvas);
    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
    });
    if (!gl) {
      this.disconnectResizeObserver();
      throw new Error("WebGL not supported");
    }
    this.gl = gl;
    this.rollSeed();
    try {
      this.initGL(fragmentSource);
    } catch (err) {
      this.cleanupGL();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      this.disconnectResizeObserver();
      throw err;
    }

    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    this.resetFrameClock();
    this.requestTick();
  }

  private rollSeed(): void {
    this.seed[0] = Math.random() * TAU;
    this.seed[1] = Math.random() * TAU;
    this.seed[2] = Math.random() * TAU;
    this.seed[3] = Math.random();
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Failed to create shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader) || "unknown error";
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${info}`);
    }
    return shader;
  }

  private initGL(fragmentSource: string): void {
    const gl = this.gl;
    const vert = this.compileShader(gl.VERTEX_SHADER, FULLSCREEN_VERT_GLSL);
    const frag = this.compileShader(gl.FRAGMENT_SHADER, fragmentSource);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      throw new Error("Failed to create WebGL program");
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) || "unknown link error";
      gl.deleteProgram(program);
      throw new Error(`Shader link error: ${info}`);
    }

    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(program);
      throw new Error("Failed to create quad buffer");
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const aPos = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    this.program = program;
    this.quadBuffer = buffer;
    this.uniforms = {
      resolution: gl.getUniformLocation(program, "u_resolution"),
      aspect: gl.getUniformLocation(program, "u_aspect"),
      time: gl.getUniformLocation(program, "u_time"),
      colors: gl.getUniformLocation(program, "u_colors[0]"),
      seed: gl.getUniformLocation(program, "u_seed"),
      lowFreq: gl.getUniformLocation(program, "u_lowFreq"),
      lyricScrim: gl.getUniformLocation(program, "u_lyricScrim"),
    };
  }

  private cleanupGL(): void {
    const gl = this.gl;
    if (this.program) {
      gl.deleteProgram(this.program);
      this.program = null;
    }
    if (this.quadBuffer) {
      gl.deleteBuffer(this.quadBuffer);
      this.quadBuffer = null;
    }
    this.uniforms = null;
  }

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    if (this.tickHandle) {
      cancelAnimationFrame(this.tickHandle);
      this.tickHandle = 0;
    }
  };

  private readonly onContextRestored = () => {
    if (this.disposed) return;
    try {
      this.initGL(this.fragmentSource);
    } catch (err) {
      console.error("[custom-bg] Failed to restore WebGL context", err);
      return;
    }
    this.contextLost = false;
    this.currentWidth = 0;
    this.currentHeight = 0;
    this.resetFrameClock();
    this.requestTick();
  };

  private updateColorBuffer(): void {
    if (this.paletteTransitionElapsed >= PALETTE_TRANSITION_MS) {
      this.colorBuffer.set(this.toColors);
      return;
    }
    const p = clamp(this.paletteTransitionElapsed / PALETTE_TRANSITION_MS, 0, 1);
    const eased = p * p * (3 - 2 * p);
    for (let i = 0; i < this.colorBuffer.length; i++) {
      this.colorBuffer[i] = lerp(this.fromColors[i], this.toColors[i], eased);
    }
  }

  private transitionToColors(next: Float32Array): void {
    this.updateColorBuffer();
    this.fromColors.set(this.colorBuffer);
    this.toColors.set(next);
    this.paletteTransitionElapsed = 0;
  }

  private checkIfResize(): void {
    if (
      this.targetWidth === this.currentWidth &&
      this.targetHeight === this.currentHeight
    ) {
      return;
    }
    super.onResize(this.targetWidth, this.targetHeight);
    this.currentWidth = this.targetWidth;
    this.currentHeight = this.targetHeight;
    this.gl.viewport(0, 0, this.targetWidth, this.targetHeight);
  }

  private onRedraw(frameTime: number, frameDelta: number): boolean {
    this.checkIfResize();
    if (
      this.currentWidth <= 0 ||
      this.currentHeight <= 0 ||
      !this.program ||
      !this.uniforms
    ) {
      return false;
    }

    if (this.paletteTransitionElapsed < PALETTE_TRANSITION_MS) {
      this.paletteTransitionElapsed += frameDelta;
    }
    this.updateColorBuffer();

    const scrimStep = Math.min(1, frameDelta / 320);
    this.lyricScrim += (this.lyricScrimTarget - this.lyricScrim) * scrimStep;

    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniform2f(this.uniforms.resolution, this.currentWidth, this.currentHeight);
    gl.uniform1f(this.uniforms.aspect, this.currentWidth / this.currentHeight);
    gl.uniform1f(this.uniforms.time, frameTime / 1000);
    gl.uniform3fv(this.uniforms.colors, this.colorBuffer);
    gl.uniform4fv(this.uniforms.seed, this.seed);
    gl.uniform1f(this.uniforms.lowFreq, this.smoothedVolume);
    gl.uniform1f(this.uniforms.lyricScrim, this.lyricScrim);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    return (
      this.paletteTransitionElapsed >= PALETTE_TRANSITION_MS &&
      Math.abs(this.lyricScrimTarget - this.lyricScrim) < 0.001
    );
  }

  private readonly onTick = (tickTime: number) => {
    this.tickHandle = 0;
    if (this.paused || this.disposed || this.contextLost) return;

    const interval = 1000 / this.maxFPS;
    const delta = tickTime - this.lastTickTime;
    if (delta < interval) {
      this.requestTick();
      return;
    }

    if (Number.isNaN(this.lastFrameTime)) {
      this.lastFrameTime = tickTime;
    }
    const frameDelta = Math.min(tickTime - this.lastFrameTime, 250);
    this.lastFrameTime = tickTime;
    this.lastTickTime = tickTime - (delta % interval);

    this.frameTime += frameDelta * this.flowSpeed;
    const volStep = Math.min(1, frameDelta / 120);
    this.smoothedVolume += (this.volume - this.smoothedVolume) * volStep;

    const canBeStatic = this.onRedraw(this.frameTime, frameDelta);
    if (!(canBeStatic && this.staticMode)) {
      this.requestTick();
    } else {
      this.lastFrameTime = Number.NaN;
    }
  };

  private requestTick(): void {
    if (this.disposed || this.paused || this.contextLost) return;
    if (!(this.maxFPS > 0)) return;
    if (this.tickHandle === 0) {
      this.tickHandle = requestAnimationFrame(this.onTick);
    }
  }

  private resetFrameClock(): void {
    const now = performance.now();
    this.lastFrameTime = now;
    this.lastTickTime = now;
  }

  protected override onResize(width: number, height: number): void {
    this.targetWidth = Math.ceil(width);
    this.targetHeight = Math.ceil(height);
    this.requestTick();
  }

  override setStaticMode(enable: boolean): void {
    this.staticMode = enable;
    this.resetFrameClock();
    this.requestTick();
  }

  override setFPS(fps: number): void {
    this.maxFPS = fps;
    this.resetFrameClock();
    this.requestTick();
  }

  override pause(): void {
    if (this.tickHandle) {
      cancelAnimationFrame(this.tickHandle);
      this.tickHandle = 0;
    }
    this.paused = true;
  }

  override resume(): void {
    this.paused = false;
    this.resetFrameClock();
    this.requestTick();
  }

  override async setAlbum(
    albumSource?: string | HTMLImageElement | HTMLVideoElement,
  ): Promise<void> {
    const requestId = ++this.albumRequestId;
    if (
      albumSource === undefined ||
      (typeof albumSource === "string" && albumSource.trim().length === 0)
    ) {
      this.transitionToColors(DEFAULT_OKLAB_COLORS);
      this.requestTick();
      return;
    }

    let source: HistogramSource | null = null;
    if (typeof albumSource === "string") {
      try {
        source = await loadCoverImage(albumSource);
      } catch {
        return;
      }
    } else {
      source = albumSource;
    }

    if (this.disposed || requestId !== this.albumRequestId || !source) return;

    try {
      const { palette } = createPaletteFromImage(source, COLOR_COUNT, {
        algorithm: "auto",
        intent: "dominant",
      });
      conditionPaletteOkLab(palette, this.nextColors);
      this.transitionToColors(this.nextColors);
      this.requestTick();
    } catch (err) {
      console.warn("[custom-bg] palette extraction failed", err);
    }
  }

  override setLowFreqVolume(volume: number): void {
    this.volume = clamp(volume, 0, 1);
    if (!this.staticMode) {
      this.requestTick();
    }
  }

  override setHasLyric(hasLyric: boolean): void {
    this.lyricScrimTarget = hasLyric ? 1 : 0;
    this.requestTick();
  }

  override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.tickHandle) {
      cancelAnimationFrame(this.tickHandle);
      this.tickHandle = 0;
    }
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener(
      "webglcontextrestored",
      this.onContextRestored,
    );
    this.cleanupGL();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    super.dispose();
  }
}

/** Style 4: Multi-layered Aurora Silk Curtains */
export class AuroraCurtainRenderer extends CustomShaderBackdropRenderer {
  protected readonly fragmentSource = AURORA_CURTAIN_FRAG_GLSL;

  constructor(canvas: HTMLCanvasElement) {
    super(canvas, AURORA_CURTAIN_FRAG_GLSL);
  }
}

/** Style 5: Liquid Bokeh Orbs & Caustic Halos */
export class LiquidOrbsRenderer extends CustomShaderBackdropRenderer {
  protected readonly fragmentSource = LIQUID_ORBS_FRAG_GLSL;

  constructor(canvas: HTMLCanvasElement) {
    super(canvas, LIQUID_ORBS_FRAG_GLSL);
  }
}
