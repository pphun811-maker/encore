import { useEffect, useRef, useState } from "react";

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
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  // Same pattern as the settings sheet: fade out first, hand the close over to
  // the caller once the animation has played.
  const closeTimerRef = useRef<number | null>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, []);

  const requestClose = () => {
    if (closeTimerRef.current !== null) return;
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 200);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="完整简介"
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      onClose={() => {
        // The element is gone by now, so clearing the fade class cannot flash.
        setClosing(false);
      }}
      onClick={(e) => {
        // Light dismiss lives here (instead of `closedby="any"`) so the sheet
        // fades out like every other close.
        if (e.target === e.currentTarget) requestClose();
      }}
      className={`am-dialog${closing ? " is-closing" : ""}`}
      {...({ closedby: "closerequest" } as Record<string, string>)}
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
