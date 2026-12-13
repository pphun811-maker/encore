import { useCallback, useEffect, useRef, useState } from "react";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS, prefersReducedMotion } from "../lib/motion";

/**
 * Open / close plumbing for a native `<dialog>`.
 *
 * - `open` -> `showModal()`; `open` false -> `close()`.
 * - `requestClose()` plays the exit animation (`is-closing`) and only then flips the open flag,
 *   so the dialog never vanishes mid-transition.
 * - Reopening cancels a pending close timer.
 *
 * Why the reopen path is explicit: during the exit fade the caller's `open` flag is still `true`
 * (it is only cleared when the timer fires), so a caller that re-triggers by setting `open` to
 * `true` again performs a no-op and the stale timer shuts the dialog the user just reopened. The
 * hook therefore also returns `closing` and `cancelClose()`: a trigger that sees `closing` must
 * call `cancelClose()` instead of re-setting its own flag.
 */
export function useDialogTransition(
  open: boolean,
  onClose: () => void,
  options: { closedby?: "any" | "closerequest" | "none" } = {},
) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [closing, setClosing] = useState(false);
  const { closedby = "closerequest" } = options;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Cancel a pending exit as soon as the dialog is asked to open again.
  useEffect(() => {
    if (!open) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setClosing(false);
  }, [open]);

  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    },
    [],
  );

  const requestClose = useCallback(() => {
    if (closeTimerRef.current !== null) return;
    if (prefersReducedMotion()) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, MOTION_MS.quick + MOTION_EXIT_BUFFER_MS);
  }, [onClose]);

  /**
   * Abort a pending exit and keep the dialog open. Returns true when an exit was actually
   * cancelled, so a trigger can skip re-setting its own open flag (which would be a no-op).
   */
  const cancelClose = useCallback(() => {
    if (closeTimerRef.current === null) return false;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
    setClosing(false);
    return true;
  }, []);

  const dialogProps = {
    ref: dialogRef,
    className: `am-dialog${closing ? " is-closing" : ""}`,
    onCancel: (e: React.SyntheticEvent) => {
      e.preventDefault();
      requestClose();
    },
    onClose: () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      setClosing(false);
      onClose();
    },
    onClick: (e: React.MouseEvent<HTMLDialogElement>) => {
      if (e.target === e.currentTarget) requestClose();
    },
    closedby,
  } as const;

  return { dialogRef, closing, requestClose, cancelClose, dialogProps };
}
