import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

/** Apple Music SF Symbol: play.fill (standalone solid rounded triangle, no circle wrapper) */
export function AmPlayIcon({ className = "w-5 h-5", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M6.35 4.44c0-1.18 1.28-1.91 2.3-1.31l11.9 7.06c.99.59.99 2.03 0 2.62l-11.9 7.06c-1.02.6-2.3-.13-2.3-1.31V4.44Z" />
    </svg>
  );
}

/** Apple Music SF Symbol: pause.fill (two crisp solid rounded vertical bars) */
export function AmPauseIcon({ className = "w-5 h-5", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect x="5.2" y="3.5" width="4.8" height="17" rx="1.65" />
      <rect x="14" y="3.5" width="4.8" height="17" rx="1.65" />
    </svg>
  );
}

/** Apple Music SF Symbol: backward.fill (two solid rounded left-pointing triangles, no vertical bar) */
export function AmBackwardIcon({ className = "w-5 h-5", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 28 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M13.6 5.82c0-1.02-1.12-1.64-1.99-1.11L2.27 10.4c-.83.5-.83 1.7 0 2.2l9.34 5.69c.87.53 1.99-.09 1.99-1.11V5.82Z" />
      <path d="M25.6 5.82c0-1.02-1.12-1.64-1.99-1.11l-9.34 5.69c-.83.5-.83 1.7 0 2.2l9.34 5.69c.87.53 1.99-.09 1.99-1.11V5.82Z" />
    </svg>
  );
}

/** Apple Music SF Symbol: forward.fill (two solid rounded right-pointing triangles, no vertical bar) */
export function AmForwardIcon({ className = "w-5 h-5", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 28 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M2.4 5.82c0-1.02 1.12-1.64 1.99-1.11l9.34 5.69c.83.5.83 1.7 0 2.2l-9.34 5.69c-.87.53-1.99-.09-1.99-1.11V5.82Z" />
      <path d="M14.4 5.82c0-1.02 1.12-1.64 1.99-1.11l9.34 5.69c.83.5.83 1.7 0 2.2l-9.34 5.69c-.87.53-1.99-.09-1.99-1.11V5.82Z" />
    </svg>
  );
}
