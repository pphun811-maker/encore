interface CapsuleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  size?: "sm" | "md";
  disabled?: boolean;
}

const SIZE_STYLES = {
  sm: {
    track: "w-[38px] h-[22px]",
    knob: "w-[18px] h-[18px]",
    travel: 16,
  },
  md: {
    track: "w-[42px] h-[24px]",
    knob: "w-[20px] h-[20px]",
    travel: 18,
  },
} as const;

export function CapsuleSwitch({
  checked,
  onChange,
  label,
  size = "sm",
  disabled = false,
}: CapsuleSwitchProps) {
  const dimensions = SIZE_STYLES[size];

  return (
    <button
      type="button"
      role="switch"
      disabled={disabled}
      aria-checked={checked}
      aria-label={label}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex items-center p-[2px] border-0 rounded-full shrink-0 transition-colors duration-200 ${
        disabled ? "cursor-not-allowed" : "cursor-pointer"
      } ${dimensions.track}`}
      style={{
        backgroundColor: checked ? "var(--accent)" : "var(--lg-inset-bg-hover)",
        boxShadow: checked
          ? "inset 0 1px 1px rgba(0,0,0,0.12)"
          : "inset 0 0 0 1px var(--border-subtle)",
      }}
    >
      <span
        aria-hidden="true"
        className={`block shrink-0 rounded-full bg-white shadow-[0_0_2px_rgba(0,0,0,0.32)] transition-transform duration-[var(--dur-base)] ${dimensions.knob}`}
        style={{
          transform: `translateX(${checked ? dimensions.travel : 0}px)`,
          transitionTimingFunction: "var(--ease-emphasized)",
        }}
      />
    </button>
  );
}
