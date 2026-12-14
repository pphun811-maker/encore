import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  MOTION_EASE,
  MOTION_MS,
  prefersReducedMotion,
} from "../lib/motion";

interface ReorderableItem {
  key: string;
  index: number;
}

interface UseLongPressReorderOptions {
  items: ReorderableItem[];
  containerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onReorder: (fromIndex: number, toIndex: number) => void;
}

interface PendingGesture {
  pointerId: number;
  pointerType: string;
  key: string;
  startX: number;
  startY: number;
  rowEl: HTMLElement;
  timer: number | null;
}

interface ActiveGesture {
  pointerId: number;
  key: string;
  startY: number;
  startScrollTop: number;
  startCenterContent: number;
  startLeft: number;
  startTop: number;
  lastClientX: number;
  lastClientY: number;
  rowEl: HTMLElement;
  ghostEl: HTMLElement;
  ghostAnimation: Animation | null;
  cleanupTimer: number | null;
  scroller: HTMLElement;
  centers: Map<string, number>;
  originKeys: string[];
  itemIndexByKey: Map<string, number>;
  targetPosition: number;
  autoScrollRaf: number | null;
  detachScrollerScroll: (() => void) | null;
  cleanedUp: boolean;
  cancelled: boolean;
}

const DRAG_START_DISTANCE = 4;
const TOUCH_LONG_PRESS_MS = 320;
const TOUCH_MOVE_CANCEL_DISTANCE = 7;
const AUTO_SCROLL_EDGE = 48;
const AUTO_SCROLL_MAX_PX = 12;
const SETTLE_MS = MOTION_MS.quick;

const GHOST_SHADOW =
  "0 18px 42px -12px rgba(0, 0, 0, 0.46), 0 4px 12px -4px rgba(0, 0, 0, 0.22)";

/** One frosted sheet for both queue surfaces.
 *
 *  The copy is painted with the row's own *hover* — a faint veil over whatever sits behind the
 *  list — and then blurs that backdrop. The blur is what keeps the rows underneath from reading
 *  through the copy as doubled text while still letting the artwork show through, which is why the
 *  drawer and the immersive queue share one declaration instead of each inventing a plate. The tint
 *  is `light-dark()` so it stays correct in both themes; mixing own colours here would have the two
 *  surfaces drift apart again the moment either is retouched. */
const GHOST_FROST_TINT = "light-dark(rgba(0, 0, 0, 0.05), rgba(255, 255, 255, 0.1))";
const GHOST_FROST_FILTER = "blur(18px) saturate(150%)";
const GHOST_SETTLED_SHADOW =
  "0 6px 18px -8px rgba(0, 0, 0, 0.28)";

function isIgnoredTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("[data-reorder-ignore]") !== null
  );
}

function findReorderRow(
  container: HTMLElement,
  key: string,
): HTMLElement | null {
  return (
    Array.from(
      container.querySelectorAll<HTMLElement>("[data-reorder-key]"),
    ).find((row) => row.dataset.reorderKey === key) ?? null
  );
}

export function useLongPressReorder({
  items,
  containerRef,
  enabled,
  onReorder,
}: UseLongPressReorderOptions) {
  const [orderedKeys, setOrderedKeysState] = useState<string[]>(() =>
    items.map((item) => item.key),
  );
  const [previewNonce, setPreviewNonce] = useState(0);
  const [activeKey, setActiveKeyState] = useState<string | null>(null);
  const activeKeyRef = useRef<string | null>(null);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const phaseRef = useRef<"idle" | "pending" | "dragging" | "settling">(
    "idle",
  );
  const pendingRef = useRef<PendingGesture | null>(null);
  const gestureRef = useRef<ActiveGesture | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const suppressCleanupRef = useRef<(() => void) | null>(null);

  const setOrderedKeys = (keys: string[]) => {
    setOrderedKeysState(keys);
  };

  const setActiveKey = (key: string | null) => {
    activeKeyRef.current = key;
    setActiveKeyState(key);
  };

  const detachWindowListeners = () => {
    detachListenersRef.current?.();
    detachListenersRef.current = null;
  };

  const clearClickSuppression = () => {
    suppressCleanupRef.current?.();
    suppressCleanupRef.current = null;
    suppressClickRef.current = false;
  };

  const armClickSuppression = (pointerId: number) => {
    clearClickSuppression();
    suppressClickRef.current = true;
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      window.setTimeout(() => {
        if (suppressClickRef.current) clearClickSuppression();
      }, 0);
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) clearClickSuppression();
    };
    const onBlur = () => clearClickSuppression();
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("blur", onBlur);
    suppressCleanupRef.current = () => {
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("blur", onBlur);
    };
  };

  const stopAutoScroll = (gesture: ActiveGesture) => {
    if (gesture.autoScrollRaf !== null) {
      cancelAnimationFrame(gesture.autoScrollRaf);
      gesture.autoScrollRaf = null;
    }
  };

  const restorePointerCapture = (gesture: ActiveGesture) => {
    try {
      if (gesture.rowEl.hasPointerCapture(gesture.pointerId)) {
        gesture.rowEl.releasePointerCapture(gesture.pointerId);
      }
    } catch {
      // The pointer may already have been released by the browser.
    }
  };

  const cleanupGesture = (gesture: ActiveGesture) => {
    if (gesture.cleanedUp) return;
    gesture.cleanedUp = true;
    if (gesture.cleanupTimer !== null) {
      window.clearTimeout(gesture.cleanupTimer);
      gesture.cleanupTimer = null;
    }
    stopAutoScroll(gesture);
    gesture.detachScrollerScroll?.();
    gesture.detachScrollerScroll = null;
    const animation = gesture.ghostAnimation;
    gesture.ghostAnimation = null;
    animation?.cancel();
    restorePointerCapture(gesture);
    detachWindowListeners();
    gesture.ghostEl.remove();
    document.body.classList.remove("am-queue-dragging");
    if (!gesture.cancelled) {
      clearClickSuppression();
    }
    if (gestureRef.current === gesture) {
      gestureRef.current = null;
    }
    phaseRef.current = "idle";
    setActiveKey(null);
  };

  const updateTarget = (gesture: ActiveGesture) => {
    const scrollDelta =
      gesture.scroller.scrollTop - gesture.startScrollTop;
    const desiredCenter =
      gesture.startCenterContent +
      (gesture.lastClientY - gesture.startY) +
      scrollDelta;
    let targetPosition = 0;
    for (const [key, center] of gesture.centers) {
      if (key === gesture.key) continue;
      if (desiredCenter > center) targetPosition += 1;
    }
    targetPosition = Math.max(
      0,
      Math.min(gesture.originKeys.length - 1, targetPosition),
    );
    if (targetPosition === gesture.targetPosition) return;
    gesture.targetPosition = targetPosition;

    const nextKeys = [...gesture.originKeys];
    const currentPosition = nextKeys.indexOf(gesture.key);
    if (currentPosition >= 0) nextKeys.splice(currentPosition, 1);
    nextKeys.splice(targetPosition, 0, gesture.key);
    setOrderedKeys(nextKeys);
    setPreviewNonce((nonce) => nonce + 1);
  };

  const moveGestureTo = (
    gesture: ActiveGesture,
    clientX: number,
    clientY: number,
  ) => {
    gesture.lastClientX = clientX;
    gesture.lastClientY = clientY;
    gesture.ghostEl.style.transition = "none";
    gesture.ghostEl.style.transform = `translate3d(0, ${
      clientY - gesture.startY
    }px, 0) scale(1.018)`;
    updateTarget(gesture);
  };

  const scheduleAutoScroll = () => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    const tick = () => {
      const gesture = gestureRef.current;
      if (!gesture || phaseRef.current !== "dragging") {
        return;
      }
      const scroller = gesture.scroller;
      const rect = scroller.getBoundingClientRect();
      const withinX =
        gesture.lastClientX >= rect.left &&
        gesture.lastClientX <= rect.right;
      let speed = 0;
      if (withinX && gesture.lastClientY < rect.top + AUTO_SCROLL_EDGE) {
        const intensity = Math.max(
          0,
          Math.min(
            1,
            (rect.top + AUTO_SCROLL_EDGE - gesture.lastClientY) /
              AUTO_SCROLL_EDGE,
          ),
        );
        if (scroller.scrollTop > 0 && intensity > 0) {
          speed = -Math.max(2, Math.round(AUTO_SCROLL_MAX_PX * intensity));
        }
      } else if (
        withinX &&
        gesture.lastClientY > rect.bottom - AUTO_SCROLL_EDGE
      ) {
        const intensity = Math.max(
          0,
          Math.min(
            1,
            (gesture.lastClientY - (rect.bottom - AUTO_SCROLL_EDGE)) /
              AUTO_SCROLL_EDGE,
          ),
        );
        const remaining =
          scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
        if (remaining > 0.5 && intensity > 0) {
          speed = Math.max(2, Math.round(AUTO_SCROLL_MAX_PX * intensity));
        }
      }
      if (speed !== 0) {
        const previous = scroller.scrollTop;
        scroller.scrollTop += speed;
        if (scroller.scrollTop !== previous) updateTarget(gesture);
      }
      gesture.autoScrollRaf = requestAnimationFrame(tick);
    };
    gesture.autoScrollRaf = requestAnimationFrame(tick);
  };

  const scheduleSettle = (gesture: ActiveGesture) => {
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      settleGesture(gesture);
    };
    requestAnimationFrame(start);
    window.setTimeout(start, 60);
  };

  const settleGesture = (gesture: ActiveGesture) => {
    if (gesture.cleanedUp || gestureRef.current !== gesture) return;
    const container = containerRef.current;
    const landedRow =
      gesture.rowEl.isConnected && container
        ? gesture.rowEl
        : container
          ? findReorderRow(container, gesture.key)
          : null;
    if (!landedRow || prefersReducedMotion()) {
      cleanupGesture(gesture);
      return;
    }

    const targetRect = landedRow.getBoundingClientRect();
    const dx = targetRect.left - gesture.startLeft;
    const dy = targetRect.top - gesture.startTop;
    const fromTransform =
      gesture.ghostEl.style.transform ||
      "translate3d(0, 0, 0) scale(1.018)";
    gesture.ghostEl.style.transition = "none";
    const animation = gesture.ghostEl.animate(
      [
        {
          transform: fromTransform,
          boxShadow: GHOST_SHADOW,
          opacity: 0.98,
          offset: 0,
          easing: MOTION_EASE.emphasized,
        },
        {
          transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
          boxShadow: GHOST_SETTLED_SHADOW,
          opacity: 0.98,
          offset: 0.72,
          easing: "linear",
        },
        {
          transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
          boxShadow: GHOST_SETTLED_SHADOW,
          opacity: 0,
          offset: 1,
        },
      ],
      {
        duration: SETTLE_MS,
        easing: MOTION_EASE.emphasized,
      },
    );
    gesture.ghostAnimation = animation;
    let completed = false;
    const finish = () => {
      if (completed) return;
      completed = true;
      cleanupGesture(gesture);
    };
    animation.addEventListener("finish", finish, { once: true });
    animation.addEventListener("cancel", finish, { once: true });
    gesture.cleanupTimer = window.setTimeout(finish, SETTLE_MS + 80);
  };

  const finishCancel = (
    gesture: ActiveGesture,
    waitForPointerUp = true,
  ) => {
    gesture.cancelled = true;
    if (waitForPointerUp) {
      armClickSuppression(gesture.pointerId);
    } else {
      clearClickSuppression();
    }
    phaseRef.current = "settling";
    detachWindowListeners();
    restorePointerCapture(gesture);
    setOrderedKeys([...gesture.originKeys]);
    setPreviewNonce((nonce) => nonce + 1);
    scheduleSettle(gesture);
  };

  const cancelPending = () => {
    const pending = pendingRef.current;
    if (pending?.timer !== null && pending?.timer !== undefined) {
      window.clearTimeout(pending.timer);
    }
    pendingRef.current = null;
    detachWindowListeners();
    if (phaseRef.current === "pending") {
      phaseRef.current = "idle";
    }
  };

  const cancelGesture = () => {
    const phase = phaseRef.current;
    if (phase === "idle") return false;
    if (phase === "pending") {
      const pointerId = pendingRef.current?.pointerId;
      if (pointerId !== undefined) armClickSuppression(pointerId);
      cancelPending();
      return true;
    }
    if (phase === "dragging" && gestureRef.current) {
      finishCancel(gestureRef.current);
      return true;
    }
    return phase === "settling";
  };

  const attachWindowListeners = () => {
    detachWindowListeners();
    const onMove = (event: PointerEvent) => {
      const phase = phaseRef.current;
      if (phase === "pending") {
        const pending = pendingRef.current;
        if (!pending || event.pointerId !== pending.pointerId) return;
        const distance = Math.hypot(
          event.clientX - pending.startX,
          event.clientY - pending.startY,
        );
        if (pending.pointerType === "touch") {
          if (distance >= TOUCH_MOVE_CANCEL_DISTANCE) {
            cancelPending();
          }
          return;
        }
        if (distance < DRAG_START_DISTANCE) return;
        const gesture = activatePending(
          pending.pointerId,
          event.clientX,
          event.clientY,
        );
        if (!gesture) return;
        event.preventDefault();
        return;
      }
      if (phase !== "dragging") return;
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      event.preventDefault();
      moveGestureTo(gesture, event.clientX, event.clientY);
    };
    const onUp = (event: PointerEvent) => {
      const phase = phaseRef.current;
      if (phase === "pending") {
        const pending = pendingRef.current;
        if (pending && event.pointerId === pending.pointerId) {
          cancelPending();
        }
        return;
      }
      if (phase !== "dragging") return;
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      gesture.lastClientX = event.clientX;
      gesture.lastClientY = event.clientY;
      updateTarget(gesture);
      finishGesture(gesture);
    };
    const onCancel = (event: PointerEvent) => {
      const pending = pendingRef.current;
      if (
        pendingRef.current &&
        pending &&
        event.pointerId === pending.pointerId
      ) {
        cancelPending();
        return;
      }
      const gesture = gestureRef.current;
      if (
        gesture &&
        phaseRef.current === "dragging" &&
        event.pointerId === gesture.pointerId
      ) {
        finishCancel(gesture, false);
      }
    };
    const onBlur = () => {
      if (phaseRef.current === "pending") {
        cancelPending();
      } else if (phaseRef.current === "dragging" && gestureRef.current) {
        finishCancel(gestureRef.current, false);
      }
    };
    const onContextMenu = (event: Event) => {
      if (phaseRef.current === "pending" || phaseRef.current === "dragging") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("contextmenu", onContextMenu, true);
    detachListenersRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  };

  const finishGesture = (gesture: ActiveGesture) => {
    phaseRef.current = "settling";
    detachWindowListeners();
    restorePointerCapture(gesture);
    const originPosition = gesture.originKeys.indexOf(gesture.key);
    const fromIndex = gesture.itemIndexByKey.get(gesture.key);
    const targetKey = gesture.originKeys[gesture.targetPosition];
    const toIndex =
      targetKey !== undefined
        ? gesture.itemIndexByKey.get(targetKey)
        : undefined;
    try {
      if (
        originPosition >= 0 &&
        gesture.targetPosition !== originPosition &&
        fromIndex !== undefined &&
        toIndex !== undefined &&
        fromIndex !== toIndex
      ) {
        onReorderRef.current(fromIndex, toIndex);
      }
    } finally {
      scheduleSettle(gesture);
    }
  };

  const createGhost = (
    row: HTMLElement,
    rect: DOMRect,
  ): HTMLElement => {
    const ghost = row.cloneNode(true) as HTMLElement;
    ghost.classList.add("am-queue-drag-ghost");
    ghost.removeAttribute("id");
    ghost.removeAttribute("data-flip-key");
    ghost.removeAttribute("data-reorder-key");
    ghost.removeAttribute("data-reordering");
    ghost.removeAttribute("aria-current");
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
    // `aria-current` is set on the playing row by both queue surfaces. Read it from the source row
    // (the copy dropped its own above): that row's resting paint is not a hover paint.
    const isCurrent =
      row.getAttribute("aria-current") === "true" ||
      row.querySelector('[aria-current="true"]') !== null;
    // The copy is painted with the row's own *hover* plus a blur of what is behind it (see
    // `GHOST_FROST_TINT`): the old opaque near-black box in the immersive queue made the dragged row
    // look like a different object than the one the pointer was over, and both surfaces now lift the
    // row the same way instead of each keeping a plate of its own.
    Object.assign(ghost.style, {
      position: "fixed",
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: "0",
      zIndex: "1000",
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
      border: isCurrent
        ? "1px solid var(--lg-sidebar-active-border)"
        : "0",
      boxShadow: "0 0 0 rgba(0, 0, 0, 0)",
    });
    ghost.style.setProperty("backdrop-filter", GHOST_FROST_FILTER);
    ghost.style.setProperty("-webkit-backdrop-filter", GHOST_FROST_FILTER);

    document.body.appendChild(ghost);

    if (!prefersReducedMotion()) {
      void ghost.offsetWidth;
      ghost.style.transition = `transform ${MOTION_MS.instant}ms ${MOTION_EASE.emphasized}, box-shadow ${MOTION_MS.instant}ms ${MOTION_EASE.emphasized}`;
      ghost.style.transform = "translate3d(0, 0, 0) scale(1.018)";
      ghost.style.boxShadow = GHOST_SHADOW;
    } else {
      ghost.style.transform = "translate3d(0, 0, 0) scale(1.012)";
      ghost.style.boxShadow = GHOST_SHADOW;
    }
    return ghost;
  };

  const activatePending = (
    pointerId: number,
    clientX?: number,
    clientY?: number,
  ): ActiveGesture | null => {
    const pending = pendingRef.current;
    if (
      !pending ||
      pending.pointerId !== pointerId ||
      phaseRef.current !== "pending"
    ) {
      return null;
    }
    pending.timer = null;
    const container = containerRef.current;
    const itemsNow = itemsRef.current;
    if (
      !enabledRef.current ||
      !container ||
      !pending.rowEl.isConnected ||
      itemsNow.length < 2 ||
      !itemsNow.some((item) => item.key === pending.key)
    ) {
      cancelPending();
      return null;
    }

    const rows = Array.from(
      container.querySelectorAll<HTMLElement>("[data-reorder-key]"),
    );
    const containerRect = container.getBoundingClientRect();
    const scrollTop = container.scrollTop;
    const centers = new Map<string, number>();
    for (const row of rows) {
      const key = row.dataset.reorderKey;
      if (!key) continue;
      const rect = row.getBoundingClientRect();
      centers.set(
        key,
        rect.top - containerRect.top + scrollTop + rect.height / 2,
      );
    }
    const originKeys = itemsNow.map((item) => item.key);
    if (!centers.has(pending.key) || centers.size < 2) {
      cancelPending();
      return null;
    }

    const rowRect = pending.rowEl.getBoundingClientRect();
    const ghostEl = createGhost(pending.rowEl, rowRect);
    const handleScroll = () => {
      const active = gestureRef.current;
      if (active && phaseRef.current === "dragging") updateTarget(active);
    };
    container.addEventListener("scroll", handleScroll, { passive: true });
    try {
      pending.rowEl.setPointerCapture(pointerId);
    } catch {
      // Window-level listeners still carry the gesture if capture is unsupported.
    }
    const gesture: ActiveGesture = {
      pointerId,
      key: pending.key,
      startY: pending.startY,
      startScrollTop: scrollTop,
      startCenterContent:
        rowRect.top - containerRect.top + scrollTop + rowRect.height / 2,
      startLeft: rowRect.left,
      startTop: rowRect.top,
      lastClientX: clientX ?? pending.startX,
      lastClientY: clientY ?? pending.startY,
      rowEl: pending.rowEl,
      ghostEl,
      ghostAnimation: null,
      cleanupTimer: null,
      scroller: container,
      centers,
      originKeys,
      itemIndexByKey: new Map(
        itemsNow.map((item) => [item.key, item.index]),
      ),
      targetPosition: originKeys.indexOf(pending.key),
      autoScrollRaf: null,
      detachScrollerScroll: () =>
        container.removeEventListener("scroll", handleScroll),
      cleanedUp: false,
      cancelled: false,
    };
    pendingRef.current = null;
    gestureRef.current = gesture;
    phaseRef.current = "dragging";
    armClickSuppression(pointerId);
    document.body.classList.add("am-queue-dragging");
    setOrderedKeys(originKeys);
    setActiveKey(pending.key);
    if (clientX !== undefined && clientY !== undefined) {
      moveGestureTo(gesture, clientX, clientY);
    }
    scheduleAutoScroll();
    return gesture;
  };

  const onPointerDown = (
    key: string,
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    if (
      !enabledRef.current ||
      phaseRef.current !== "idle" ||
      event.button !== 0 ||
      !event.isPrimary ||
      isIgnoredTarget(event.target) ||
      !(event.currentTarget instanceof HTMLElement)
    ) {
      return;
    }
    const itemsNow = itemsRef.current;
    if (
      itemsNow.length < 2 ||
      !itemsNow.some((item) => item.key === key)
    ) {
      return;
    }
    clearClickSuppression();
    phaseRef.current = "pending";
    pendingRef.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      key,
      startX: event.clientX,
      startY: event.clientY,
      rowEl: event.currentTarget,
      timer: null,
    };
    attachWindowListeners();
    if (event.pointerType === "touch") {
      const timer = window.setTimeout(() => {
        activatePending(event.pointerId);
      }, TOUCH_LONG_PRESS_MS);
      if (pendingRef.current) pendingRef.current.timer = timer;
    }
  };

  useEffect(() => {
    const handleClickCapture = (event: MouseEvent) => {
      if (!suppressClickRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      clearClickSuppression();
    };
    window.addEventListener("click", handleClickCapture, true);
    return () => window.removeEventListener("click", handleClickCapture, true);
  }, []);

  const itemsSignature = items
    .map((item) => `${item.key}\u0000${item.index}`)
    .join("\u0001");

  useEffect(() => {
    if (!enabled) {
      cancelGesture();
      return;
    }
    if (phaseRef.current === "idle" || phaseRef.current === "pending") {
      return;
    }
    const gesture = gestureRef.current;
    if (!gesture) return;
    const nextKeys = new Set(itemsRef.current.map((item) => item.key));
    const sameMembers =
      nextKeys.size === gesture.originKeys.length &&
      gesture.originKeys.every((key) => nextKeys.has(key));
    if (!sameMembers) {
      cancelGesture();
    }
  }, [enabled, itemsSignature]);

  useEffect(
    () => () => {
      const pending = pendingRef.current;
      if (pending?.timer !== null && pending?.timer !== undefined) {
        window.clearTimeout(pending.timer);
      }
      pendingRef.current = null;
      const gesture = gestureRef.current;
      if (gesture) cleanupGesture(gesture);
      detachWindowListeners();
      document.body.classList.remove("am-queue-dragging");
      clearClickSuppression();
      phaseRef.current = "idle";
    },
    [],
  );

  return {
    orderedKeys: activeKeyRef.current
      ? orderedKeys
      : items.map((item) => item.key),
    previewNonce,
    activeKey,
    onPointerDown,
    cancelDrag: cancelGesture,
  };
}
