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

/** Apple Music SF Symbol: backward.fill with AMLL 3-triangle sliding morph */
export function AmBackwardIcon({
  className = "w-5 h-5",
  animKey = 0,
  ...props
}: IconProps & { animKey?: number }) {
  const animate = animKey > 0;
  return (
    <svg
      viewBox="0 0 28 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <g key={animKey}>
        <path
          d="M13.6 5.82c0-1.02-1.12-1.64-1.99-1.11L2.27 10.4c-.83.5-.83 1.7 0 2.2l9.34 5.69c.87.53 1.99-.09 1.99-1.11V5.82Z"
          className={animate ? "am-rewind-left-arrow" : undefined}
        />
        <path
          d="M25.6 5.82c0-1.02-1.12-1.64-1.99-1.11l-9.34 5.69c-.83.5-.83 1.7 0 2.2l9.34 5.69c.87.53 1.99-.09 1.99-1.11V5.82Z"
          className={animate ? "am-rewind-right-arrow" : undefined}
        />
        {animate && (
          <path
            d="M25.6 5.82c0-1.02-1.12-1.64-1.99-1.11l-9.34 5.69c-.83.5-.83 1.7 0 2.2l9.34 5.69c.87.53 1.99-.09 1.99-1.11V5.82Z"
            className="am-rewind-right-standby"
          />
        )}
      </g>
    </svg>
  );
}

/** Apple Music SF Symbol: forward.fill with AMLL 3-triangle sliding morph */
export function AmForwardIcon({
  className = "w-5 h-5",
  animKey = 0,
  ...props
}: IconProps & { animKey?: number }) {
  const animate = animKey > 0;
  return (
    <svg
      viewBox="0 0 28 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <g key={animKey}>
        {animate && (
          <path
            d="M2.4 5.82c0-1.02 1.12-1.64 1.99-1.11l9.34 5.69c.83.5.83 1.7 0 2.2l-9.34 5.69c-.87.53-1.99-.09-1.99-1.11V5.82Z"
            className="am-forward-left-standby"
          />
        )}
        <path
          d="M2.4 5.82c0-1.02 1.12-1.64 1.99-1.11l9.34 5.69c.83.5.83 1.7 0 2.2l-9.34 5.69c-.87.53-1.99-.09-1.99-1.11V5.82Z"
          className={animate ? "am-forward-left-arrow" : undefined}
        />
        <path
          d="M14.4 5.82c0-1.02 1.12-1.64 1.99-1.11l9.34 5.69c.83.5.83 1.7 0 2.2l-9.34 5.69c-.87.53-1.99-.09-1.99-1.11V5.82Z"
          className={animate ? "am-forward-right-arrow" : undefined}
        />
      </g>
    </svg>
  );
}

/** Apple Music SF Symbol: quote.bubble / quote.bubble.fill (iconic lyrics speech bubble) */
export function AmLyricsIcon({
  className = "w-4 h-4",
  filled = false,
  ...props
}: IconProps & { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      {filled ? (
        <path
          fill="currentColor"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M6.4 3.5h11.2A3.9 3.9 0 0 1 21.5 7.4v7.7a3.9 3.9 0 0 1-3.9 3.9h-4.7l-3.6 2.85c-.65.52-1.6.05-1.6-.78V19H6.4a3.9 3.9 0 0 1-3.9-3.9V7.4a3.9 3.9 0 0 1 3.9-3.9Zm2.3 5.25c-.86 0-1.55.7-1.55 1.56 0 .74.52 1.36 1.22 1.51-.08.76-.5 1.32-1.14 1.65a.65.65 0 0 0 .58 1.16c1.56-.78 2.44-2.06 2.44-3.78 0-1.26-.69-2.1-1.55-2.1Zm5.55 0c-.86 0-1.55.7-1.55 1.56 0 .74.52 1.36 1.22 1.51-.08.76-.5 1.32-1.14 1.65a.65.65 0 0 0 .58 1.16c1.56-.78 2.44-2.06 2.44-3.78 0-1.26-.69-2.1-1.55-2.1Z"
        />
      ) : (
        <>
          <path
            d="M6.5 4.25h11A3.25 3.25 0 0 1 20.75 7.5v7.5a3.25 3.25 0 0 1-3.25 3.25h-4.6l-3.45 2.7c-.45.35-1.1.03-1.1-.54v-2.16H6.5a3.25 3.25 0 0 1-3.25-3.25V7.5A3.25 3.25 0 0 1 6.5 4.25Z"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <path
            fill="currentColor"
            d="M8.85 8.55c-.78 0-1.4.63-1.4 1.4 0 .68.48 1.24 1.12 1.36-.08.66-.46 1.15-1.02 1.44a.58.58 0 0 0 .52 1.04c1.38-.7 2.15-1.85 2.15-3.4 0-1.12-.6-1.84-1.37-1.84Zm5.25 0c-.78 0-1.4.63-1.4 1.4 0 .68.48 1.24 1.12 1.36-.08.66-.46 1.15-1.02 1.44a.58.58 0 0 0 .52 1.04c1.38-.7 2.15-1.85 2.15-3.4 0-1.12-.6-1.84-1.37-1.84Z"
          />
        </>
      )}
    </svg>
  );
}

/** Apple Music SF Symbol: list.bullet with play indicator (Up Next Queue) */
export function AmQueueIcon({ className = "w-4 h-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        fill="currentColor"
        d="M4.2 5.3c0-.58.64-.93 1.14-.63l3.65 2.2c.48.29.48.98 0 1.27l-3.65 2.2c-.5.3-1.14-.06-1.14-.64V5.3Z"
      />
      <rect x="11.4" y="6.35" width="9.1" height="2.2" rx="1.1" fill="currentColor" />
      <rect x="3.8" y="12.2" width="16.7" height="2.2" rx="1.1" fill="currentColor" />
      <rect x="3.8" y="17.4" width="16.7" height="2.2" rx="1.1" fill="currentColor" />
    </svg>
  );
}

/** Apple Music iconic twin intersecting audio-wave Lossless emblem */
export function AmLosslessIcon({
  className = "w-4 h-3",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 28 16"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M2.2 8.2C4.2 3.4 6.6 2.2 9.4 7.8c2.8 5.6 5.2 4.6 7.6 0 2.3-4.6 4.7-4.6 8.8.4"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.2 8.2c2.8 5 5.4 5 8.1-.1 2.7-5.1 5.1-5.1 7.6-.1 2.5 5 5.1 4.8 7.9.2"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.72"
      />
    </svg>
  );
}

/** Apple Music SF Symbol: shuffle */
export function AmShuffleIcon({ className = "w-4 h-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M3.5 7.5h3.2c1.4 0 2.4.65 3.3 1.9l4 5.2c.9 1.25 1.9 1.9 3.3 1.9H20"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17.3 13.8 20.4 16.5l-3.1 2.7"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.5 16.5h3.2c1.25 0 2.18-.5 3.02-1.52M14.28 9.02c.84-1.02 1.77-1.52 3.02-1.52H20"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17.3 4.8 20.4 7.5l-3.1 2.7"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Apple Music SF Symbol: repeat */
export function AmRepeatIcon({ className = "w-4 h-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M16.8 4.4 20 7.2 16.8 10"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4.2 11.4v-.7A3.5 3.5 0 0 1 7.7 7.2h12"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M7.2 19.6 4 16.8 7.2 14"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M19.8 12.6v.7a3.5 3.5 0 0 1-3.5 3.5h-12"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Apple Music SF Symbol: repeat.1 */
export function AmRepeatOneIcon({
  className = "w-4 h-4",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M16.8 4.4 20 7.2 16.8 10"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4.2 11.4v-.7A3.5 3.5 0 0 1 7.7 7.2h12"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M7.2 19.6 4 16.8 7.2 14"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M19.8 12.6v.7a3.5 3.5 0 0 1-3.5 3.5h-12"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M11.15 10.65 12.4 9.7v4.75"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Apple Music SF Symbol: heart / heart.fill (fuller rounded proportion) */
export function AmHeartIcon({
  className = "w-4 h-4",
  filled = false,
  ...props
}: IconProps & { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M12 20.2c-.35 0-.7-.13-1.01-.36C7.05 16.95 3.5 13.78 3.5 9.55 3.5 6.68 5.68 4.5 8.42 4.5c1.56 0 2.91.77 3.58 1.98.67-1.21 2.02-1.98 3.58-1.98 2.74 0 4.92 2.18 4.92 5.05 0 4.23-3.55 7.4-7.49 10.29-.31.23-.66.36-1.01.36Z"
        stroke="currentColor"
        strokeWidth={filled ? "1.2" : "1.95"}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Apple Music SF Symbol: speaker.wave.{0,1,2,3}.fill / speaker.slash.fill */
export function AmVolumeIcon({
  level,
  className = "w-4 h-4",
  ...props
}: IconProps & { level: "muted" | "low" | "mid" | "high" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        fill="currentColor"
        d="M4.2 9.2h3.15l4.15-3.45c.62-.52 1.55-.08 1.55.73v11.04c0 .81-.93 1.25-1.55.73L7.35 14.8H4.2A1.45 1.45 0 0 1 2.75 13.35v-2.7A1.45 1.45 0 0 1 4.2 9.2Z"
      />
      {level === "muted" ? (
        <path
          d="M16.2 9.4 21 14.2M21 9.4l-4.8 4.8"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      ) : (
        <>
          <path
            d="M15.65 9.65a3.4 3.4 0 0 1 0 4.7"
            stroke="currentColor"
            strokeWidth="1.95"
            strokeLinecap="round"
            opacity={level === "low" ? 0.95 : 1}
          />
          {(level === "mid" || level === "high") && (
            <path
              d="M18.1 7.4a6.4 6.4 0 0 1 0 9.2"
              stroke="currentColor"
              strokeWidth="1.95"
              strokeLinecap="round"
            />
          )}
          {level === "high" && (
            <path
              d="M20.5 5.25a9.4 9.4 0 0 1 0 13.5"
              stroke="currentColor"
              strokeWidth="1.95"
              strokeLinecap="round"
            />
          )}
        </>
      )}
    </svg>
  );
}

/** Apple Music SF Symbol: play.circle.fill (Sidebar: Listen Now / Home) */
export function AmListenNowIcon({
  className = "w-[18px] h-[18px]",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.9" />
      <path
        fill="currentColor"
        d="M10.1 8.55c0-.66.72-1.07 1.29-.73l5.28 3.13c.55.33.55 1.13 0 1.46l-5.28 3.13c-.57.34-1.29-.07-1.29-.73V8.55Z"
      />
    </svg>
  );
}

/** Apple Music SF Symbol: dot.radiowaves.left.and.right (Sidebar: Radio / FM) */
export function AmRadioIcon({
  className = "w-[18px] h-[18px]",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <circle cx="12" cy="12" r="2.1" fill="currentColor" />
      <path
        d="M8.75 8.75a4.6 4.6 0 0 0 0 6.5M15.25 8.75a4.6 4.6 0 0 1 0 6.5"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <path
        d="M5.75 5.85a8.7 8.7 0 0 0 0 12.3M18.25 5.85a8.7 8.7 0 0 1 0 12.3"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Apple Music SF Symbol: square.grid.2x2 / star editorial for Daily Picks */
export function AmDailyIcon({
  className = "w-[18px] h-[18px]",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        fill="currentColor"
        d="M12 2.8c.35 0 .66.22.77.55l1.62 4.78 4.78 1.62c.33.11.55.42.55.77s-.22.66-.55.77l-4.78 1.62-1.62 4.78a.82.82 0 0 1-1.54 0l-1.62-4.78-4.78-1.62a.82.82 0 0 1 0-1.54l4.78-1.62 1.62-4.78c.11-.33.42-.55.77-.55Z"
      />
      <circle cx="18.6" cy="18.2" r="1.45" fill="currentColor" opacity="0.82" />
    </svg>
  );
}

/** Apple Music SF Symbol: music.note.list */
export function AmPlaylistIcon({
  className = "w-4 h-4",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M3.8 6.5h11.4M3.8 11.5h11.4M3.8 16.5h7.2"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M17.5 16.8V8.4l3.5-.95"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="15.7" cy="17.2" r="2.1" fill="currentColor" />
    </svg>
  );
}

/** Apple Music SF Symbol: ellipsis */
export function AmMoreIcon({ className = "w-4 h-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <circle cx="5.5" cy="12" r="1.85" />
      <circle cx="12" cy="12" r="1.85" />
      <circle cx="18.5" cy="12" r="1.85" />
    </svg>
  );
}

/** Pure Artwork Stage toggle icon for Fullscreen Now Playing */
export function AmCoverStageIcon({
  className = "w-4 h-4",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect
        x="3.75"
        y="3.75"
        width="16.5"
        height="16.5"
        rx="4"
        stroke="currentColor"
        strokeWidth="1.9"
      />
      <path
        d="M10.8 14.3V9.1l4.4-1.15v5.25"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="9.6" cy="14.7" r="1.5" fill="currentColor" />
      <circle cx="14" cy="13.55" r="1.5" fill="currentColor" />
    </svg>
  );
}

/** Apple Music SF Symbol style flowing waves icon for Dynamic Background toggle */
export function AmDynamicBgIcon({
  className = "w-4 h-4",
  ...props
}: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path
        d="M3.5 9.2c2.2-2.2 4.6-2.2 6.8 0s4.6 2.2 6.8 0c1.1-1.1 2.2-1.65 3.4-1.65"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.5 14.8c2.2-2.2 4.6-2.2 6.8 0s4.6 2.2 6.8 0c1.1-1.1 2.2-1.65 3.4-1.65"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.72"
      />
    </svg>
  );
}

/** Apple Music Sing style microphone with subtle vocal sparkle icon */
export function AmSingIcon({
  className = "w-4 h-4",
  filled = false,
  ...props
}: IconProps & { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect
        x="8.2"
        y="3.4"
        width="6.4"
        height="10.4"
        rx="3.2"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.85"
      />
      <path
        d="M5.6 11.2a5.8 5.8 0 0 0 11.6 0M11.4 17v3.4M8.5 20.4h5.8"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        fill="currentColor"
        d="M19.2 3.4c.14 0 .27.09.32.23l.52 1.52 1.52.52c.14.05.23.18.23.32s-.09.27-.23.32l-1.52.52-.52 1.52a.34.34 0 0 1-.64 0l-.52-1.52-1.52-.52a.34.34 0 0 1 0-.64l1.52-.52.52-1.52c.05-.14.18-.23.32-.23Z"
        opacity={filled ? 1 : 0.78}
      />
    </svg>
  );
}
