import { MOTION_EASE, MOTION_MS, prefersReducedMotion } from "./motion";

/** Shared floating-row treatment for every reorder surface (playlist list and both queue views). */
export const DRAG_GHOST_SHADOW =
  "0 18px 42px -12px rgba(0, 0, 0, 0.46), 0 4px 12px -4px rgba(0, 0, 0, 0.22)";
export const DRAG_GHOST_SETTLED_SHADOW =
  "0 6px 18px -8px rgba(0, 0, 0, 0.28)";
export const DRAG_GHOST_DRAG_SCALE = 1.018;
/** Duration of the drop glide before the clone fades into its slot (`MOTION_MS.quick`). */
export const DRAG_GHOST_SETTLE_MS = MOTION_MS.quick;

/** One frosted sheet for every reorder surface.
 *
 *  The copy is painted with the row's own *hover* — a faint veil over whatever sits behind the
 *  list — and then blurs that backdrop. The blur is what keeps the rows underneath from reading
 *  through the copy as doubled text while still letting the artwork show through. The tint is
 *  `light-dark()` so it stays correct in both themes. */
const GHOST_FROST_TINT = "light-dark(rgba(255, 255, 255, 0.78), rgba(255, 255, 255, 0.1))";
const GHOST_FROST_FILTER = "blur(18px) saturate(150%)";

export interface CreateDragGhostOptions {
  host?: HTMLElement;
  zIndex?: number;
  isCurrent: boolean;
  /** Extra data/aria attributes on the source row that must not be cloned onto the copy. */
  stripAttributes?: string[];
}

/** Clone `row` into a fixed, frosted copy that follows the pointer above the app. */
export function createDragGhost(
  row: HTMLElement,
  rect: DOMRect,
  options: CreateDragGhostOptions,
): HTMLElement {
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost.classList.add("am-queue-drag-ghost");
  ghost.removeAttribute("id");
  ghost.removeAttribute("data-flip-key");
  ghost.removeAttribute("data-reorder-key");
  ghost.removeAttribute("data-reordering");
  ghost.removeAttribute("aria-current");
  ghost.removeAttribute("data-dragging");
  for (const attribute of options.stripAttributes ?? []) {
    ghost.removeAttribute(attribute);
  }
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("inert", "");
  ghost.tabIndex = -1;
  ghost
    .querySelectorAll("[id]")
    .forEach((node) => node.removeAttribute("id"));
  ghost
    .querySelectorAll<HTMLElement>("[tabindex], button, a, input")
    .forEach((node) => node.setAttribute("tabindex", "-1"));

  const computed = window.getComputedStyle(row);
  Object.assign(ghost.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    right: "auto",
    bottom: "auto",
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: "0",
    zIndex: String(options.zIndex ?? 1000),
    pointerEvents: "none",
    willChange: "transform",
    transformOrigin: "center center",
    transform: "translate3d(0, 0, 0) scale(1)",
    boxSizing: "border-box",
    color: computed.color,
    fontFamily: computed.fontFamily,
    fontSize: computed.fontSize,
    lineHeight: computed.lineHeight,
    borderRadius: computed.borderRadius,
    colorScheme: computed.colorScheme,
    backgroundColor: GHOST_FROST_TINT,
    border: options.isCurrent
      ? "1px solid var(--lg-sidebar-active-border)"
      : "0",
    boxShadow: "0 0 0 rgba(0, 0, 0, 0)",
  });
  ghost.style.setProperty("backdrop-filter", GHOST_FROST_FILTER);
  ghost.style.setProperty("-webkit-backdrop-filter", GHOST_FROST_FILTER);

  (options.host ?? document.body).appendChild(ghost);

  if (!prefersReducedMotion()) {
    void ghost.offsetWidth;
    ghost.style.transition = `transform ${MOTION_MS.instant}ms ${MOTION_EASE.emphasized}, box-shadow ${MOTION_MS.instant}ms ${MOTION_EASE.emphasized}`;
    ghost.style.transform = `translate3d(0, 0, 0) scale(${DRAG_GHOST_DRAG_SCALE})`;
    ghost.style.boxShadow = DRAG_GHOST_SHADOW;
  } else {
    ghost.style.transform = "translate3d(0, 0, 0) scale(1.012)";
    ghost.style.boxShadow = DRAG_GHOST_SHADOW;
  }
  return ghost;
}
