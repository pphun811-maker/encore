import { Loader2 } from "lucide-react";
import { useUiStore } from "../store/useUiStore";
import { AmPlayIcon } from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

interface AlbumWallPlayButtonProps {
  ariaLabel: string;
  tooltip: string;
  loading?: boolean;
  sizeClassName?: string;
  iconClassName?: string;
  onClick: () => void;
}

export function AlbumWallPlayButton({
  ariaLabel,
  tooltip,
  loading = false,
  sizeClassName = "w-9 h-9",
  iconClassName = "w-4 h-4",
  onClick,
}: AlbumWallPlayButtonProps) {
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      aria-label={ariaLabel}
      data-tooltip={tooltip}
      className={`am-pressable group/ctrl ${sizeClassName} relative rounded-full flex items-center justify-center text-white cursor-pointer z-10`}
    >
      <LiquidGlass
        variant="dock"
        radius={999}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="am-album-wall-control-glass pointer-events-none"
        style={{ position: "absolute", inset: 0 }}
      >
        <span className="flex h-full w-full items-center justify-center">
          {loading ? (
            <Loader2 className={`${iconClassName} animate-spin`} />
          ) : (
            <AmPlayIcon className={iconClassName} />
          )}
        </span>
      </LiquidGlass>
      <span
        aria-hidden="true"
        className="am-album-wall-control-highlight pointer-events-none absolute inset-0 z-20 rounded-full bg-white/0 group-hover/ctrl:bg-white/15"
      />
    </button>
  );
}
