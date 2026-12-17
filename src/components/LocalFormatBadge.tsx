import { localFormatDetail, localFormatLabel } from "../lib/track";
import type { Track } from "../types/music";
import { AmLosslessIcon } from "./AppleMusicIcons";

interface LocalFormatBadgeProps {
  track: Track;
  variant?: "theme" | "overlay";
}

export function LocalFormatBadge({
  track,
  variant = "theme",
}: LocalFormatBadgeProps) {
  const label = localFormatLabel(track);
  const detail = localFormatDetail(track);
  const lossless = /ALAC|FLAC|WAV/i.test(label);
  const overlay = variant === "overlay";

  return (
    <span
      data-tooltip={detail}
      className={`inline-flex items-center gap-1 px-1.5 h-6 rounded-full shrink-0 ${
        overlay
          ? "bg-white/[0.08] text-white/78"
          : "text-[var(--text-secondary)]"
      }`}
    >
      {lossless && (
        <AmLosslessIcon className={overlay ? "w-4 h-2.5" : "w-[17px] h-[10px]"} />
      )}
      <span className="text-[9.5px] font-bold tracking-tight">{label}</span>
    </span>
  );
}
