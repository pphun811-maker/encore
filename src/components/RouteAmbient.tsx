import { rgbToCss } from "../lib/coverPalette";
import { resizeCover } from "../lib/format";
import { usePreblurredCover } from "../lib/preblurredCover";
import { useUiStore } from "../store/useUiStore";

const AMBIENT_BLUR_PX = 3.5;

/**
 * One continuous ambient wash for the whole window.
 *
 * Detail views used to render their cover glow inside the main workspace only,
 * which left a hard vertical color seam beside the floating glass sidebar.
 * Lifting it to the app shell keeps the sidebar, the gutter, and the scrolling
 * canvas on the same backing canvas.
 */
export function RouteAmbient() {
  const ambient = useUiStore((s) => s.routeAmbient);
  const preblurred = usePreblurredCover(ambient?.coverUrl, AMBIENT_BLUR_PX);
  if (!ambient) return null;

  const thumb = resizeCover(ambient.coverUrl, 64);

  return (
    <div key={ambient.coverUrl} aria-hidden="true" className="am-route-ambient">
      {preblurred ? (
        <div
          className="am-route-ambient-blur absolute inset-0 bg-cover bg-center opacity-20"
          style={{
            backgroundImage: `url(${preblurred})`,
            contain: "strict",
          }}
        />
      ) : (
        thumb && (
          <div
            className="am-route-ambient-blur absolute -inset-24 bg-cover bg-center opacity-20"
            style={{
              backgroundImage: `url(${thumb})`,
              filter: "blur(30px) saturate(180%)",
              transform: "translateZ(0) scale(1.12)",
              contain: "strict",
            }}
          />
        )
      )}
      {ambient.tint && (
        <div
          className="absolute inset-0"
          style={{
            background: `radial-gradient(ellipse 68% 62% at 38% 0%, ${rgbToCss(ambient.tint, 0.32)} 0%, transparent 74%)`,
          }}
        />
      )}
    </div>
  );
}
