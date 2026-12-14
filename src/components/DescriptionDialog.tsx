import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";

interface DescriptionDialogProps {
  open: boolean;
  /** Full, untruncated text. Rendered as-is, line breaks preserved. */
  text: string;
  onClose: () => void;
}

/**
 * Full-text reader for album / single descriptions. Same native modal sheet as
 * the settings window (shared `am-dialog` styling, same fade in / fade out
 * timing) but with nothing in it except the text: no header, no close button —
 * clicking the scrim or pressing Esc dismisses it.
 */
export function DescriptionDialog({ open, text, onClose }: DescriptionDialogProps) {
  const { t } = useI18n();
  const { dialogProps } = useDialogTransition(open, onClose);

  return (
    <dialog
      aria-label={t("common.fullDescription")}
      {...dialogProps}
    >
      <div
        className="px-6 py-5 max-h-[72vh] overflow-y-auto am-scroll am-scroll-compact select-text whitespace-pre-line text-[13.5px] leading-relaxed"
        style={{ color: "var(--text-secondary)" }}
      >
        {text}
      </div>
    </dialog>
  );
}
