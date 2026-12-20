export interface CapsuleTabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
}

interface CapsuleTabsProps<T extends string> {
  items: CapsuleTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Global segmented capsule tabs shared by Search, Artist and Album Wall.
 * The selected state uses a translucent version of the original window pill color.
 */
export function CapsuleTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  className = "",
}: CapsuleTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex items-center p-1 rounded-full ${className}`}
      style={{ backgroundColor: "var(--bg-input)" }}
    >
      {items.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className="inline-flex items-center justify-center gap-1.5 px-5 h-[30px] text-[13px] font-semibold rounded-full transition-colors duration-150 cursor-pointer"
            style={{
              backgroundColor: active
                ? "color-mix(in srgb, var(--bg-window) 60%, transparent)"
                : "transparent",
              color: active ? "var(--text-primary)" : "var(--text-secondary)",
              boxShadow: active ? "0 1px 2px rgba(0, 0, 0, 0.14)" : "none",
            }}
          >
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 && (
              <span
                className="text-[11px] font-medium tabular-nums leading-none"
                style={{
                  color: active
                    ? "var(--text-secondary)"
                    : "var(--text-tertiary)",
                }}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
