import { prefersReducedMotion } from "./motion";

const TRIGGER_SELECTOR = "[data-tooltip]";
const TOOLTIP_ID = "am-global-tooltip";
// Match Chromium/WebView2's native title tooltip delay (`kDefaultShowTooltipDelay`).
const SHOW_DELAY_MS = 500;
const VIEWPORT_MARGIN = 12;
const TRIGGER_GAP = 8;

type TooltipPlacement = "top" | "bottom" | "left" | "right";
type TooltipAnchor = "element" | "cursor";

const OPPOSITE_PLACEMENT: Record<TooltipPlacement, TooltipPlacement> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

function getTrigger(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const trigger = target.closest<HTMLElement>(TRIGGER_SELECTOR);
  if (!trigger) return null;
  return trigger.dataset.tooltip?.trim() ? trigger : null;
}

function getPreferredPlacement(
  value: string | undefined,
): TooltipPlacement | "auto" {
  if (
    value === "top" ||
    value === "bottom" ||
    value === "left" ||
    value === "right"
  ) {
    return value;
  }
  return "auto";
}

function getAnchor(value: string | undefined): TooltipAnchor {
  return value === "cursor" ? "cursor" : "element";
}

function isRelatedInside(
  trigger: HTMLElement,
  relatedTarget: EventTarget | null,
): boolean {
  return relatedTarget instanceof Node && trigger.contains(relatedTarget);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function isTriggerVisible(trigger: HTMLElement): boolean {
  if (!trigger.isConnected) return false;
  const style = window.getComputedStyle(trigger);
  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    style.pointerEvents !== "none" &&
    trigger.getClientRects().length > 0
  );
}

/**
 * Installs the global custom Tooltip controller around `[data-tooltip]` triggers.
 *
 * The tooltip is one lazily-created, absolutely positioned Popover node. It never
 * wraps a trigger (so it cannot become a Backdrop Root ancestor for LiquidGlass)
 * and enters the top layer above native dialogs.
 */
export function installGlobalTooltip(): () => void {
  let tooltipElement: HTMLDivElement | null = null;
  let activeTrigger: HTMLElement | null = null;
  let activeAnchor: TooltipAnchor = "element";
  let pendingTrigger: HTMLElement | null = null;
  let pendingAnchor: TooltipAnchor = "element";
  let previousDescribedBy: string | null = null;
  let describedByChanged = false;
  let showTimer = 0;
  let showFrame = 0;
  let suppressHover = false;
  let pointerX = 0;
  let pointerY = 0;
  let pointerMoveListening = false;

  const supportsPopover =
    typeof HTMLElement !== "undefined" &&
    typeof HTMLElement.prototype.showPopover === "function";

  const onPointerMove = (event: PointerEvent) => {
    if (pendingTrigger && pendingAnchor === "cursor") {
      pointerX = event.clientX;
      pointerY = event.clientY;
    } else if (activeTrigger && activeAnchor === "cursor") {
      pointerX = event.clientX;
      pointerY = event.clientY;
    }
  };

  const syncPointerMoveListener = () => {
    const shouldListen = Boolean(
      (pendingTrigger && pendingAnchor === "cursor") ||
        (activeTrigger && activeAnchor === "cursor"),
    );
    if (shouldListen === pointerMoveListening) return;
    if (shouldListen) {
      document.addEventListener("pointermove", onPointerMove, {
        capture: true,
        passive: true,
      });
    } else {
      document.removeEventListener("pointermove", onPointerMove, true);
    }
    pointerMoveListening = shouldListen;
  };

  const showPopoverSafe = (element: HTMLElement) => {
    if (!supportsPopover || !element.hasAttribute("popover")) return;
    try {
      if (!element.matches(":popover-open")) element.showPopover();
    } catch {
      // The element may have been detached between scheduling and presentation.
    }
  };

  const hidePopoverSafe = (element: HTMLElement) => {
    if (!supportsPopover || !element.hasAttribute("popover")) return;
    try {
      if (element.matches(":popover-open")) element.hidePopover();
    } catch {
      // Ignore a popover that was already closed or detached.
    }
  };

  const clearPendingTimers = () => {
    if (showTimer) window.clearTimeout(showTimer);
    if (showFrame) cancelAnimationFrame(showFrame);
    showTimer = 0;
    showFrame = 0;
    pendingTrigger = null;
    syncPointerMoveListener();
  };

  const restoreDescribedBy = () => {
    if (!describedByChanged) return;
    if (activeTrigger?.isConnected) {
      if (previousDescribedBy === null) {
        activeTrigger.removeAttribute("aria-describedby");
      } else {
        activeTrigger.setAttribute("aria-describedby", previousDescribedBy);
      }
    }
    previousDescribedBy = null;
    describedByChanged = false;
  };

  const attachDescribedBy = (trigger: HTMLElement) => {
    previousDescribedBy = trigger.getAttribute("aria-describedby");
    const tokens = (previousDescribedBy ?? "").split(/\s+/).filter(Boolean);
    if (!tokens.includes(TOOLTIP_ID)) tokens.push(TOOLTIP_ID);
    trigger.setAttribute("aria-describedby", tokens.join(" "));
    describedByChanged = true;
  };

  const createTooltipElement = (
    trigger: HTMLElement,
    text: string,
  ): HTMLDivElement => {
    const element = document.createElement("div");
    element.id = TOOLTIP_ID;
    element.className = "am-global-tooltip";
    element.setAttribute("role", "tooltip");
    element.dataset.show = "false";
    element.textContent = text;
    if (supportsPopover) element.setAttribute("popover", "manual");

    const host =
      trigger.closest<HTMLDialogElement>("dialog[open]") ?? document.body;
    host.append(element);
    showPopoverSafe(element);
    return element;
  };

  const positionTooltip = (
    trigger: HTMLElement,
    element: HTMLDivElement,
    anchor: TooltipAnchor,
  ) => {
    const triggerRect = trigger.getBoundingClientRect();
    const rect =
      anchor === "cursor"
        ? {
            left: pointerX,
            right: pointerX,
            top: pointerY,
            bottom: pointerY,
            width: 0,
            height: 0,
          }
        : triggerRect;
    const tipRect = element.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const preferred = getPreferredPlacement(
      trigger.dataset.tooltipPlacement,
    );

    const available: Record<TooltipPlacement, number> = {
      top: rect.top - VIEWPORT_MARGIN,
      bottom: viewportHeight - VIEWPORT_MARGIN - rect.bottom,
      left: rect.left - VIEWPORT_MARGIN,
      right: viewportWidth - VIEWPORT_MARGIN - rect.right,
    };
    const needed: Record<TooltipPlacement, number> = {
      top: tipRect.height + TRIGGER_GAP,
      bottom: tipRect.height + TRIGGER_GAP,
      left: tipRect.width + TRIGGER_GAP,
      right: tipRect.width + TRIGGER_GAP,
    };
    const fits = (placement: TooltipPlacement) =>
      available[placement] >= needed[placement];

    let placement: TooltipPlacement;
    if (preferred === "auto") {
      placement = fits("top")
        ? "top"
        : fits("bottom")
          ? "bottom"
          : available.bottom > available.top
            ? "bottom"
            : "top";
    } else if (fits(preferred)) {
      placement = preferred;
    } else {
      const opposite = OPPOSITE_PLACEMENT[preferred];
      if (fits(opposite)) {
        placement = opposite;
      } else if (preferred === "left" || preferred === "right") {
        placement = fits("top")
          ? "top"
          : fits("bottom")
            ? "bottom"
            : available.bottom > available.top
              ? "bottom"
              : "top";
      } else {
        placement = available.bottom > available.top ? "bottom" : "top";
      }
    }

    let left: number;
    let top: number;
    if (placement === "top" || placement === "bottom") {
      left = rect.left + rect.width / 2 - tipRect.width / 2;
      top =
        placement === "top"
          ? rect.top - tipRect.height - TRIGGER_GAP
          : rect.bottom + TRIGGER_GAP;
    } else {
      top = rect.top + rect.height / 2 - tipRect.height / 2;
      left =
        placement === "left"
          ? rect.left - tipRect.width - TRIGGER_GAP
          : rect.right + TRIGGER_GAP;
    }

    element.dataset.placement = placement;
    element.style.left = `${Math.round(
      clamp(
        left,
        VIEWPORT_MARGIN,
        viewportWidth - tipRect.width - VIEWPORT_MARGIN,
      ),
    )}px`;
    element.style.top = `${Math.round(
      clamp(
        top,
        VIEWPORT_MARGIN,
        viewportHeight - tipRect.height - VIEWPORT_MARGIN,
      ),
    )}px`;
  };

  const hideTooltip = () => {
    clearPendingTimers();
    restoreDescribedBy();
    activeTrigger = null;
    activeAnchor = "element";
    syncPointerMoveListener();

    const element = tooltipElement;
    tooltipElement = null;
    if (!element) return;
    hidePopoverSafe(element);
    element.remove();
  };

  const showTooltip = (
    trigger: HTMLElement,
    anchor: TooltipAnchor,
  ) => {
    const text = trigger.dataset.tooltip?.trim();
    if (!text || !isTriggerVisible(trigger)) return;

    clearPendingTimers();
    if (activeTrigger === trigger && tooltipElement) return;
    if (tooltipElement) hideTooltip();

    const element = createTooltipElement(trigger, text);
    tooltipElement = element;
    restoreDescribedBy();
    activeTrigger = trigger;
    activeAnchor = anchor;
    attachDescribedBy(trigger);
    syncPointerMoveListener();

    positionTooltip(trigger, element, activeAnchor);

    if (prefersReducedMotion()) {
      element.dataset.show = "true";
      return;
    }

    showFrame = requestAnimationFrame(() => {
      showFrame = 0;
      if (tooltipElement !== element || activeTrigger !== trigger) return;
      element.dataset.show = "true";
    });
  };

  const scheduleShow = (trigger: HTMLElement, anchor: TooltipAnchor) => {
    if (activeTrigger === trigger) return;
    if (pendingTrigger === trigger) return;
    if (activeTrigger) hideTooltip();
    clearPendingTimers();

    pendingTrigger = trigger;
    pendingAnchor = anchor;
    syncPointerMoveListener();

    showTimer = window.setTimeout(() => {
      showTimer = 0;
      if (pendingTrigger !== trigger) return;
      pendingTrigger = null;
      const anchor = pendingAnchor;
      pendingAnchor = "element";
      syncPointerMoveListener();
      showTooltip(trigger, anchor);
    }, SHOW_DELAY_MS);
  };

  const cancelPendingShow = () => {
    if (showTimer) window.clearTimeout(showTimer);
    showTimer = 0;
    pendingTrigger = null;
    syncPointerMoveListener();
  };

  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    if (suppressHover || event.buttons !== 0) return;
    const trigger = getTrigger(event.target);
    if (!trigger) return;

    pointerX = event.clientX;
    pointerY = event.clientY;
    if (activeTrigger === trigger) return;
    if (pendingTrigger === trigger) return;
    scheduleShow(trigger, getAnchor(trigger.dataset.tooltipAnchor));
  };

  const onPointerOut = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const trigger = getTrigger(event.target);
    if (!trigger) return;
    if (isRelatedInside(trigger, event.relatedTarget)) return;

    if (pendingTrigger === trigger) cancelPendingShow();
    if (activeTrigger === trigger) hideTooltip();
  };

  const onFocusIn = (event: FocusEvent) => {
    const trigger = getTrigger(event.target);
    if (!trigger || !trigger.matches(":focus-visible")) return;
    if (activeTrigger === trigger || pendingTrigger === trigger) return;
    scheduleShow(trigger, "element");
  };

  const onFocusOut = (event: FocusEvent) => {
    const trigger = getTrigger(event.target);
    if (!trigger) return;
    if (isRelatedInside(trigger, event.relatedTarget)) return;
    if (pendingTrigger === trigger) cancelPendingShow();
    if (activeTrigger === trigger) hideTooltip();
  };

  const onPointerDown = (event: PointerEvent) => {
    suppressHover = true;
    if (event.pointerType !== "touch") {
      pointerX = event.clientX;
      pointerY = event.clientY;
    }
    hideTooltip();
  };

  const onPointerUp = () => {
    suppressHover = false;
  };

  const onScroll = () => {
    if (activeTrigger || pendingTrigger) hideTooltip();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "Tab") {
      hideTooltip();
    }
  };

  const onResize = () => {
    if (activeTrigger || pendingTrigger) hideTooltip();
  };

  const onWindowBlur = () => {
    suppressHover = false;
    hideTooltip();
  };

  const onVisibilityChange = () => {
    if (document.hidden) hideTooltip();
  };

  const onImmediateDismiss = () => {
    if (activeTrigger || pendingTrigger) hideTooltip();
  };

  const onContextMenu = () => {
    hideTooltip();
  };

  document.addEventListener("pointerover", onPointerOver, true);
  document.addEventListener("pointerout", onPointerOut, true);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", onPointerUp, true);
  document.addEventListener("click", onImmediateDismiss, true);
  document.addEventListener("scroll", onScroll, {
    capture: true,
    passive: true,
  });
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("contextmenu", onContextMenu, true);
  document.addEventListener("close", onImmediateDismiss, true);
  document.addEventListener("cancel", onImmediateDismiss, true);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("resize", onResize, { passive: true });
  window.addEventListener("blur", onWindowBlur);

  return () => {
    document.removeEventListener("pointerover", onPointerOver, true);
    document.removeEventListener("pointerout", onPointerOut, true);
    if (pointerMoveListening) {
      document.removeEventListener("pointermove", onPointerMove, true);
      pointerMoveListening = false;
    }
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("focusout", onFocusOut, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("pointercancel", onPointerUp, true);
    document.removeEventListener("click", onImmediateDismiss, true);
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("close", onImmediateDismiss, true);
    document.removeEventListener("cancel", onImmediateDismiss, true);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("blur", onWindowBlur);
    clearPendingTimers();
    restoreDescribedBy();
    activeTrigger = null;
    const element = tooltipElement;
    tooltipElement = null;
    if (element) {
      hidePopoverSafe(element);
      element.remove();
    }
  };
}
