import { X } from "lucide-react";

interface GlassCloseButtonProps {
  onClick: () => void;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Shared top-right close control for glass panels and secondary dialogs.
 * Matches the lyrics / queue drawer X exactly: bare icon, no solid background,
 * inset-glass hover tint only.
 */
export function GlassCloseButton({
  onClick,
  ariaLabel,
  title,
  disabled = false,
  className = "",
}: GlassCloseButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      data-tooltip={title ?? ariaLabel}
      className={`am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0 disabled:opacity-50 ${className}`}
      style={{ color: "var(--text-secondary)" }}
    >
      <X className="w-4 h-4" />
    </button>
  );
}
