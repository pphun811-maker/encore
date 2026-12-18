import { useCallback, useEffect, useRef, useState } from "react";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS, prefersReducedMotion } from "../lib/motion";

/**
 * Open / close plumbing for a native `<dialog>`.
 *
 * - `open` -> `showModal()`; `open` false -> `close()`.
 * - `requestClose()` plays the exit animation (`is-closing`) and only then flips the open flag,
 *   so the dialog never vanishes mid-transition.
 * - Reopening cancels a pending close.
 * - Closing leaves the top layer **immediately**: a modal dialog keeps the rest of the document
 *   inert until `close()`, so waiting out the fade with the dialog still modal made the page
 *   behind swallow clicks for ~200ms. `requestClose()` therefore calls `close()` right away and
 *   keeps the sheet fading as a plain fixed box (`dialog.am-dialog.is-closing`), with a sibling
 *   `.am-dialog-scrim` standing in for the native `::backdrop` (which only exists in the top
 *   layer). Modality — and with it clickability of the page behind — ends on the first frame,
 *   while the visual exit still runs its full duration.
 *
 * Why the reopen path is explicit: during the exit fade the caller's `open` flag is still `true`
 * (it is only cleared when the timer fires), so a caller that re-triggers by setting `open` to
 * `true` again performs a no-op and the stale timer shuts the dialog the user just reopened. The
 * hook therefore also returns `closing` and `cancelClose()`: a trigger that sees `closing` must
 * call `cancelClose()` instead of re-setting its own flag.
 */

/** Opacity the native `::backdrop` is showing right now (mid enter-fade when closing quickly). */
function readBackdropOpacity(dialog: HTMLDialogElement): number {
  try {
    const value = Number.parseFloat(
      window.getComputedStyle(dialog, "::backdrop").opacity,
    );
    if (Number.isFinite(value)) return Math.min(1, Math.max(0, value));
  } catch {
    // Some engines refuse computed styles for `::backdrop`; the settled value is 1.
  }
  return 1;
}

/**
 * Stand-in scrim for the exit half. Must be a sibling of the dialog (same parent, same stacking
 * context), inserted right before it so the dialog still paints above the dim + blur.
 */
function mountClosingScrim(
  dialog: HTMLDialogElement,
  fromOpacity: number,
): HTMLDivElement | null {
  const host = dialog.parentNode;
  if (!host) return null;
  const scrim = document.createElement("div");
  scrim.className = "am-dialog-scrim";
  scrim.setAttribute("aria-hidden", "true");
  scrim.style.setProperty("--am-scrim-from", String(fromOpacity));
  host.insertBefore(scrim, dialog);
  return scrim;
}

export function useDialogTransition(
  open: boolean,
  onClose: () => void,
  options: { closedby?: "any" | "closerequest" | "none" } = {},
) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const closingRef = useRef(false);
  const pointerDownOnBackdropRef = useRef(false);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [closing, setClosing] = useState(false);
  const { closedby = "closerequest" } = options;

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const teardownScrim = useCallback(() => {
    scrimRef.current?.remove();
    scrimRef.current = null;
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      closingRef.current = false;
      pointerDownOnBackdropRef.current = false;
      teardownScrim();
      setClosing(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
      if (
        document.documentElement.dataset.focusRing !== "on" &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body &&
        !document.activeElement.matches("input, textarea, select, [contenteditable]")
      ) {
        document.activeElement.blur();
      }
    }
  }, [open, teardownScrim]);

  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      scrimRef.current?.remove();
      scrimRef.current = null;
    },
    [],
  );

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) {
      onCloseRef.current();
      return;
    }
    if (prefersReducedMotion()) {
      onCloseRef.current();
      return;
    }
    // Read the scrim's current strength before leaving the top layer: `::backdrop` vanishes the
    // instant the dialog closes, and a quick close can catch it mid fade-in.
    const scrimFrom = readBackdropOpacity(dialog);
    setClosing(true);
    closingRef.current = true;
    // `close()` drops modality (the page behind is interactive again from this frame on);
    // the dialog keeps rendering through `.is-closing` until the timer below retires it.
    dialog.close();
    // Native `<dialog>.close()` restores focus to the trigger button that opened
    // the dialog; clear it when not in Tab navigation so a subsequent keypress
    // cannot flash a focus ring on that button.
    if (
      document.documentElement.dataset.focusRing !== "on" &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      !document.activeElement.matches("input, textarea, select, [contenteditable]")
    ) {
      document.activeElement.blur();
    }
    teardownScrim();
    scrimRef.current = mountClosingScrim(dialog, scrimFrom);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      closingRef.current = false;
      teardownScrim();
      setClosing(false);
      onCloseRef.current();
    }, MOTION_MS.quick + MOTION_EXIT_BUFFER_MS);
  }, [teardownScrim]);

  /**
   * Abort a pending exit and keep the dialog open. Returns true when an exit was actually
   * cancelled, so a trigger can skip re-setting its own open flag (which would be a no-op).
   */
  const cancelClose = useCallback(() => {
    if (!closingRef.current || closeTimerRef.current === null) return false;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
    closingRef.current = false;
    teardownScrim();
    setClosing(false);
    const dialog = dialogRef.current;
    // The exit already left the top layer, so reopening means going modal again.
    if (dialog && !dialog.open) dialog.showModal();
    return true;
  }, [teardownScrim]);

  const dialogProps = {
    ref: dialogRef,
    className: `am-dialog${closing ? " is-closing" : ""}`,
    // Out of the top layer a closed dialog still paints (`.is-closing`), so keep its controls
    // out of the tab order / hit testing while it fades.
    inert: closing || undefined,
    onCancel: (e: React.SyntheticEvent) => {
      // Native `<dialog>` cancel fires on the dialog itself when Esc closes it.
      // A nested `<input type="file">` also emits a bubbling `cancel` when the
      // OS file picker is dismissed; that must only abort the upload, never
      // close the sheet. All secondary dialogs share this shell, so guarding
      // here fixes every one of them at once.
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      requestClose();
    },
    onClose: () => {
      const dialog = dialogRef.current;
      // requestClose() calls close() only to release modality; its timer owns the hand-off to
      // the caller, so this native event must not end the exit early.
      if (closingRef.current) return;
      // Stale close event from a close that was cancelled and undone via cancelClose().
      if (dialog?.open) return;
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      setClosing(false);
      onCloseRef.current();
    },
    onPointerDown: (e: React.PointerEvent<HTMLDialogElement>) => {
      // Only treat a click as a backdrop dismissal when the pointer actually
      // pressed down on the backdrop itself. Dragging text selection out of an
      // input and releasing over the backdrop dispatches `click` on `<dialog>`
      // (their common ancestor) and must never close the dialog.
      pointerDownOnBackdropRef.current = e.target === e.currentTarget;
    },
    onClick: (e: React.MouseEvent<HTMLDialogElement>) => {
      const startedOnBackdrop = pointerDownOnBackdropRef.current;
      pointerDownOnBackdropRef.current = false;
      if (startedOnBackdrop && e.target === e.currentTarget) requestClose();
    },
    closedby,
  } as const;

  return { dialogRef, closing, requestClose, cancelClose, dialogProps };
}
