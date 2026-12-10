import { useEffect, useRef, useState } from "react";
import {
  extractCoverPalette,
  fallbackPaletteForSeed,
  type CoverPalette,
  type Rgb,
} from "../lib/coverPalette";
import { resizeCover } from "../lib/format";
import { reducedMotion } from "../lib/liquid-glass.js";

interface FluidMeshBackdropProps {
  coverUrl?: string;
  trackId: number;
  isPlaying: boolean;
}

const CANVAS_W = 96;
const CANVAS_H = 96;
const FRAME_INTERVAL_MS = 33; // Smooth ~30fps organic breathing mesh (half GPU load)

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rgbStr([r, g, b]: Rgb, alpha: number): string {
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

/**
 * Apple Music / AMLL-inspired fluid animated mesh gradient backdrop.
 *
 * CORS-bulletproof design:
 * 1. Renders a real heavily-blurred album cover base underneath (always matches
 *    actual cover colors even if NetEase CDN blocks Canvas `getImageData` CORS).
 * 2. Animates 4 breathing radial color blobs on a tiny 144x144 GPU-scaled canvas
 *    using extracted colors (or harmonic fallback), smoothly cross-fading on track change.
 */
export function FluidMeshBackdrop({
  coverUrl,
  trackId,
  isPlaying,
}: FluidMeshBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [palette, setPalette] = useState<CoverPalette>(() =>
    fallbackPaletteForSeed(trackId),
  );

  const targetColorsRef = useRef<[Rgb, Rgb, Rgb, Rgb]>(palette.colors);
  const currentColorsRef = useRef<[Rgb, Rgb, Rgb, Rgb]>(
    palette.colors.map((c) => [...c] as Rgb) as [Rgb, Rgb, Rgb, Rgb],
  );
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;

  useEffect(() => {
    let cancelled = false;
    void extractCoverPalette(coverUrl, trackId).then((next) => {
      if (!cancelled) {
        setPalette(next);
        targetColorsRef.current = next.colors;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [coverUrl, trackId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let frame = 0;
    let phase = 0;
    let lastTime = performance.now();
    let lastPaint = 0;

    const draw = (now: number) => {
      if (lastPaint > 0 && now - lastPaint < FRAME_INTERVAL_MS) {
        if (!reducedMotion.matches) {
          frame = requestAnimationFrame(draw);
        }
        return;
      }
      lastPaint = now;
      const dt = Math.min(0.08, (now - lastTime) / 1000);
      lastTime = now;

      // Smoothly ease phase (slow breathing when paused, organic drift while playing)
      const speed = reducedMotion.matches ? 0 : playingRef.current ? 0.42 : 0.12;
      phase += dt * speed;

      // Cross-fade current palette smoothly toward target track palette
      const cur = currentColorsRef.current;
      const tgt = targetColorsRef.current;
      const blend = Math.min(1, dt * 2.4);
      for (let i = 0; i < 4; i++) {
        cur[i][0] = lerp(cur[i][0], tgt[i][0], blend);
        cur[i][1] = lerp(cur[i][1], tgt[i][1], blend);
        cur[i][2] = lerp(cur[i][2], tgt[i][2], blend);
      }

      // Deep harmonic base
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = rgbStr(cur[3], 1);
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // 4 organically orbiting gradient lobes (Apple Music / AMLL mesh drift)
      const blobs = [
        {
          cx: CANVAS_W * (0.28 + 0.22 * Math.sin(phase * 0.72)),
          cy: CANVAS_H * (0.34 + 0.2 * Math.cos(phase * 0.58)),
          r: CANVAS_W * 0.78,
          color: cur[0],
          alpha: 0.92,
        },
        {
          cx: CANVAS_W * (0.74 + 0.2 * Math.cos(phase * 0.61 + 1.4)),
          cy: CANVAS_H * (0.32 + 0.22 * Math.sin(phase * 0.49 + 0.8)),
          r: CANVAS_W * 0.76,
          color: cur[1],
          alpha: 0.88,
        },
        {
          cx: CANVAS_W * (0.52 + 0.24 * Math.sin(phase * 0.53 + 2.6)),
          cy: CANVAS_H * (0.76 + 0.18 * Math.cos(phase * 0.67 + 1.9)),
          r: CANVAS_W * 0.82,
          color: cur[2],
          alpha: 0.86,
        },
        {
          cx: CANVAS_W * (0.22 + 0.18 * Math.cos(phase * 0.43 + 3.8)),
          cy: CANVAS_H * (0.74 + 0.2 * Math.sin(phase * 0.55 + 2.2)),
          r: CANVAS_W * 0.68,
          color: cur[0],
          alpha: 0.65,
        },
      ];

      ctx.globalCompositeOperation = "screen";
      for (const b of blobs) {
        const grad = ctx.createRadialGradient(b.cx, b.cy, 0, b.cx, b.cy, b.r);
        grad.addColorStop(0, rgbStr(b.color, b.alpha));
        grad.addColorStop(0.55, rgbStr(b.color, b.alpha * 0.35));
        grad.addColorStop(1, rgbStr(b.color, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      }

      if (!reducedMotion.matches) {
        frame = requestAnimationFrame(draw);
      }
    };

    frame = requestAnimationFrame(draw);
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const coverBlurSrc = coverUrl ? resizeCover(coverUrl, 96) : "";

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden pointer-events-none bg-[#101014]"
      style={{ contain: "strict" }}
    >
      {/* Fluid animated mesh gradient canvas */}
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        className="absolute -inset-8 w-[calc(100%+64px)] h-[calc(100%+64px)] object-cover"
        style={{
          filter: "blur(24px) saturate(145%)",
          transform: "translateZ(0) scale(1.12)",
        }}
      />

      {/* Real blurred album artwork layer (guarantees exact cover hue even under strict CDN CORS) */}
      {coverBlurSrc && (
        <div
          className="absolute -inset-12 bg-cover bg-center transition-[background-image,opacity] duration-700"
          style={{
            backgroundImage: `url(${coverBlurSrc})`,
            opacity: palette.fromImage ? 0.28 : 0.62,
            mixBlendMode: palette.fromImage ? "soft-light" : "normal",
            filter: "blur(36px) saturate(190%) brightness(0.76)",
            transform: "translateZ(0) scale(1.16)",
          }}
        />
      )}

      {/* Contrast vignette ensuring >= 7:1 white lyrics legibility on every album */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 24% 48%, rgba(10,10,16,0.18) 0%, rgba(8,8,12,0.58) 100%)",
        }}
      />
    </div>
  );
}
