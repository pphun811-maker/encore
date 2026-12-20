import { Search, X } from "lucide-react";
import { useI18n } from "../i18n";

interface ListSearchBoxProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  /** Override the default 300px width when a row needs a narrower box. */
  className?: string;
}

/** The shared playlist/artist/local list search field: a left-ruled inline input. */
export function ListSearchBox({
  value,
  onChange,
  placeholder,
  ariaLabel,
  className = "w-[300px]",
}: ListSearchBoxProps) {
  const { t } = useI18n();
  return (
    <div
      className={`relative flex items-center h-[34px] px-3 ${className}`}
      style={{ borderLeft: "1px solid var(--lg-inset-border)" }}
    >
      <Search
        className="w-3.5 h-3.5 shrink-0 mr-2"
        style={{ color: "var(--text-tertiary)" }}
      />
      <input
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onChange("");
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="am-no-focus-ring w-full bg-transparent border-0 outline-none text-[13px] placeholder:text-[var(--text-tertiary)] select-text"
        style={{ color: "var(--text-primary)" }}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label={t("nav.clearSearch")}
          data-tooltip={t("nav.clearSearch")}
          className="p-0.5 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-colors duration-150"
          style={{ color: "var(--text-tertiary)" }}
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </div>
  );
}
