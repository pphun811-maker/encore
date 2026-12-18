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
import {
  DRAG_GHOST_DRAG_SCALE,
  DRAG_GHOST_SETTLED_SHADOW,
  DRAG_GHOST_SHADOW,
  createDragGhost,
} from "../lib/dragGhost";

interface ReorderableItem {
  key: string;
  index: number;
}

export interface VirtualReorderLayout {
  listRef: RefObject<HTMLElement | null>;
  rowHeight: number;
  rowStride: number;
  dividerAfterCount: number;
  dividerOffset: number;
}

interface UseLongPressReorderOptions {
  items: ReorderableItem[];
  containerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onReorder: (fromIndex: number, toIndex: number) => void;
  /** Optional fixed-pitch layout for virtualized lists (avoids scanning thousands of DOM nodes). */
  virtualLayout?: VirtualReorderLayout;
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

interface VirtualGestureMetrics {
  listOffsetInScroller: number;
  rowHeight: number;
  rowStride: number;
  dividerAfterCount: number;
  dividerOffset: number;
  originPosition: number;
  scale: number;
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
  centers: Map<string, number> | null;
  virtualMetrics: VirtualGestureMetrics | null;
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
  virtualLayout,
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
  const virtualLayoutRef = useRef(virtualLayout);
  virtualLayoutRef.current = virtualLayout;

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
    const scale = gesture.virtualMetrics?.scale ?? 1;
    const desiredCenter =
      gesture.startCenterContent +
      (gesture.lastClientY - gesture.startY) / (scale > 0 ? scale : 1) +
      scrollDelta;
    let targetPosition = 0;
    if (gesture.virtualMetrics) {
      const v = gesture.virtualMetrics;
      const n = gesture.originKeys.length;
      const hasDivider = v.dividerAfterCount > 0 && v.dividerAfterCount < n;
      const slotCenter = (pos: number) =>
        v.listOffsetInScroller +
        pos * v.rowStride +
        (hasDivider && pos >= v.dividerAfterCount ? v.dividerOffset : 0) +
        v.rowHeight / 2;
      // Binary search for the exact count of slots whose center is < desiredCenter.
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (slotCenter(mid) < desiredCenter) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      targetPosition = v.originPosition < lo ? lo - 1 : lo;
    } else if (gesture.centers) {
      for (const [key, center] of gesture.centers) {
        if (key === gesture.key) continue;
        if (desiredCenter > center) targetPosition += 1;
      }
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
    }px, 0) scale(${DRAG_GHOST_DRAG_SCALE})`;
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
    if (prefersReducedMotion()) {
      cleanupGesture(gesture);
      return;
    }

    let dx = 0;
    let dy = 0;
    if (landedRow) {
      const targetRect = landedRow.getBoundingClientRect();
      dx = targetRect.left - gesture.startLeft;
      dy = targetRect.top - gesture.startTop;
    } else if (gesture.virtualMetrics && virtualLayoutRef.current?.listRef.current) {
      const v = gesture.virtualMetrics;
      const listRect = virtualLayoutRef.current.listRef.current.getBoundingClientRect();
      const n = gesture.originKeys.length;
      const hasDivider = v.dividerAfterCount > 0 && v.dividerAfterCount < n;
      const slotTop =
        gesture.targetPosition * v.rowStride +
        (hasDivider && gesture.targetPosition >= v.dividerAfterCount
          ? v.dividerOffset
          : 0);
      dx = listRect.left - gesture.startLeft;
      dy = listRect.top + slotTop * v.scale - gesture.startTop;
    } else {
      cleanupGesture(gesture);
      return;
    }
    const fromTransform =
      gesture.ghostEl.style.transform ||
      `translate3d(0, 0, 0) scale(${DRAG_GHOST_DRAG_SCALE})`;
    gesture.ghostEl.style.transition = "none";
    const animation = gesture.ghostEl.animate(
      [
        {
          transform: fromTransform,
          boxShadow: DRAG_GHOST_SHADOW,
          opacity: 0.98,
          offset: 0,
          easing: MOTION_EASE.emphasized,
        },
        {
          transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
          boxShadow: DRAG_GHOST_SETTLED_SHADOW,
          opacity: 0.98,
          offset: 0.72,
          easing: "linear",
        },
        {
          transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
          boxShadow: DRAG_GHOST_SETTLED_SHADOW,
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

  const createGhost = (row: HTMLElement, rect: DOMRect): HTMLElement => {
    // `aria-current` is set on the playing row by both queue surfaces. Read it from the source row
    // (the copy drops its own inside `createDragGhost`): that row's resting paint is not a hover paint.
    const isCurrent =
      row.getAttribute("aria-current") === "true" ||
      row.querySelector('[aria-current="true"]') !== null;
    return createDragGhost(row, rect, {
      isCurrent,
      host: document.body,
      zIndex: 1000,
    });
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

    const originKeys = itemsNow.map((item) => item.key);
    const originPosition = originKeys.indexOf(pending.key);
    if (originPosition < 0) {
      cancelPending();
      return null;
    }

    const containerRect = container.getBoundingClientRect();
    const scrollTop = container.scrollTop;
    const rowRect = pending.rowEl.getBoundingClientRect();
    const vLayout = virtualLayoutRef.current;
    const vListEl = vLayout?.listRef.current ?? null;

    let centers: Map<string, number> | null = null;
    let virtualMetrics: VirtualGestureMetrics | null = null;
    let startCenterContent =
      rowRect.top - containerRect.top + scrollTop + rowRect.height / 2;

    if (vLayout && vListEl) {
      const scale =
        container.clientHeight > 0 && containerRect.height > 0
          ? containerRect.height / container.clientHeight
          : 1;
      const safeScale = scale > 0 ? scale : 1;
      const listRect = vListEl.getBoundingClientRect();
      virtualMetrics = {
        listOffsetInScroller:
          (listRect.top - containerRect.top) / safeScale + scrollTop,
        rowHeight: vLayout.rowHeight,
        rowStride: vLayout.rowStride,
        dividerAfterCount: vLayout.dividerAfterCount,
        dividerOffset: vLayout.dividerOffset,
        originPosition,
        scale: safeScale,
      };
      startCenterContent =
        (rowRect.top - containerRect.top) / safeScale +
        scrollTop +
        rowRect.height / (2 * safeScale);
    } else {
      const rows = Array.from(
        container.querySelectorAll<HTMLElement>("[data-reorder-key]"),
      );
      centers = new Map<string, number>();
      for (const row of rows) {
        const key = row.dataset.reorderKey;
        if (!key) continue;
        const rect = row.getBoundingClientRect();
        centers.set(
          key,
          rect.top - containerRect.top + scrollTop + rect.height / 2,
        );
      }
      if (!centers.has(pending.key) || centers.size < 2) {
        cancelPending();
        return null;
      }
    }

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
      startCenterContent,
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
      virtualMetrics,
      originKeys,
      itemIndexByKey: new Map(
        itemsNow.map((item) => [item.key, item.index]),
      ),
      targetPosition: originPosition,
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

  // Only build the membership signature while a drag is actively in flight so
  // idle renders on a 2,000-track queue do not join thousands of strings.
  const itemsSignature = activeKey
    ? items.map((item) => `${item.key}\u0000${item.index}`).join("\u0001")
    : "";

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
    orderedKeys: activeKeyRef.current ? orderedKeys : null,
    previewNonce,
    activeKey,
    onPointerDown,
    cancelDrag: cancelGesture,
  };
}
