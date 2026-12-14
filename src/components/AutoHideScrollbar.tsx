import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { useI18n } from "../i18n";

type ScrollbarTone = "app" | "overlay";

interface ScrollbarRailProps {
  railRef: RefObject<HTMLDivElement | null>;
  className?: string;
  tone: ScrollbarTone;
  ariaLabel: string;
  visible: boolean;
  dragging: boolean;
  thumbTop: number;
  thumbHeight: number;
  progress: number;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

function ScrollbarRail({
  railRef,
  className = "",
  tone,
  ariaLabel,
  visible,
  dragging,
  thumbTop,
  thumbHeight,
  progress,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: ScrollbarRailProps) {
  const hasThumb = thumbHeight > 0;

  return (
    <div
      ref={railRef}
      role="scrollbar"
      aria-label={ariaLabel}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      className={`am-auto-scrollbar am-auto-scrollbar--${tone} ${
        visible ? "is-visible" : ""
      } ${dragging ? "is-dragging" : ""} ${className}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {hasThumb && (
        <span
          aria-hidden="true"
          className="am-auto-scrollbar-thumb"
          style={{
            height: `${thumbHeight}px`,
            // Right-anchored in CSS (the rail widens leftwards on hover), so no
            // horizontal offset here — only the scroll position.
            transform: `translate3d(0, ${thumbTop}px, 0)`,
          }}
        />
      )}
    </div>
  );
}

function useScrollbarReveal() {
  const [visible, setVisible] = useState(false);
  const [dragging, setDragging] = useState(false);
  const hoverRef = useRef(false);
  const draggingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const show = useCallback(
    (hideAfterMs = 1100) => {
      setVisible(true);
      clearHideTimer();
      if (hideAfterMs <= 0) return;
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        if (!hoverRef.current && !draggingRef.current) {
          setVisible(false);
        }
      }, hideAfterMs);
    },
    [clearHideTimer],
  );

  const hold = useCallback(() => {
    hoverRef.current = true;
    show(0);
  }, [show]);

  const release = useCallback(() => {
    hoverRef.current = false;
    if (!draggingRef.current) show(420);
  }, [show]);

  const beginDrag = useCallback(() => {
    draggingRef.current = true;
    setDragging(true);
    show(0);
  }, [show]);

  const endDrag = useCallback(() => {
    draggingRef.current = false;
    setDragging(false);
    show(720);
  }, [show]);

  useEffect(() => {
    return () => clearHideTimer();
  }, [clearHideTimer]);

  return {
    visible,
    dragging,
    draggingRef,
    show,
    hold,
    release,
    beginDrag,
    endDrag,
  };
}

interface NativeAutoHideScrollbarProps {
  scrollRef: RefObject<HTMLElement | null>;
  className?: string;
  tone?: ScrollbarTone;
  ariaLabel?: string;
}

export function NativeAutoHideScrollbar({
  scrollRef,
  className,
  tone = "app",
  ariaLabel,
}: NativeAutoHideScrollbarProps) {
  const { t } = useI18n();
  const resolvedAriaLabel = ariaLabel ?? t("common.pageScrollbar");
  const railRef = useRef<HTMLDivElement | null>(null);
  const geometryRef = useRef({
    range: 0,
    trackHeight: 0,
    thumbHeight: 0,
    maxTop: 0,
  });
  const thumbPositionRef = useRef({ top: 0, height: 0 });
  const dragOffsetRef = useRef(0);
  const updateRafRef = useRef<number | null>(null);
  const [thumb, setThumb] = useState({
    top: 0,
    height: 0,
    progress: 0,
  });

  const reveal = useScrollbarReveal();
  const { show, hold, release, beginDrag, endDrag, draggingRef } = reveal;

  const update = useCallback(() => {
    const element = scrollRef.current;
    const rail = railRef.current;
    if (!element || !rail) return;

    const trackHeight = rail.clientHeight;
    const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
    const ratio =
      element.scrollHeight > 0
        ? Math.min(1, element.clientHeight / element.scrollHeight)
        : 1;
    const thumbHeight =
      maxScroll > 1 && trackHeight > 0
        ? Math.max(36, Math.min(trackHeight, trackHeight * ratio))
        : 0;
    const maxTop = Math.max(0, trackHeight - thumbHeight);
    const progress =
      maxScroll > 0
        ? Math.min(1, Math.max(0, element.scrollTop / maxScroll))
        : 0;
    const top = maxTop * progress;
    const nextThumb = {
      top: Math.round(top * 10) / 10,
      height: Math.round(thumbHeight * 10) / 10,
      progress,
    };

    geometryRef.current = {
      range: maxScroll,
      trackHeight,
      thumbHeight,
      maxTop,
    };
    thumbPositionRef.current = { top, height: thumbHeight };
    setThumb((previous) =>
      previous.top === nextThumb.top &&
      previous.height === nextThumb.height &&
      previous.progress === nextThumb.progress
        ? previous
        : nextThumb,
    );
  }, [scrollRef]);

  const scheduleUpdate = useCallback(() => {
    if (updateRafRef.current !== null) return;
    updateRafRef.current = requestAnimationFrame(() => {
      updateRafRef.current = null;
      update();
    });
  }, [update]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    const onScroll = () => {
      show(1050);
      scheduleUpdate();
    };
    const onWheel = () => {
      show(950);
    };

    element.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener("wheel", onWheel, { passive: true });

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(element);
    if (railRef.current) resizeObserver.observe(railRef.current);
    if (element.firstElementChild) {
      resizeObserver.observe(element.firstElementChild);
    }
    scheduleUpdate();

    return () => {
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("wheel", onWheel);
      resizeObserver.disconnect();
      if (updateRafRef.current !== null) {
        cancelAnimationFrame(updateRafRef.current);
        updateRafRef.current = null;
      }
    };
  }, [scrollRef, scheduleUpdate, show]);

  useEffect(() => {
    const rail = railRef.current;
    const element = scrollRef.current;
    if (!rail || !element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? element.clientHeight
            : 1;
      element.scrollTop += event.deltaY * unit;
      show(950);
    };
    rail.addEventListener("wheel", onWheel, { passive: false });
    return () => rail.removeEventListener("wheel", onWheel);
  }, [scrollRef, show]);

  const applyPointer = (clientY: number) => {
    const element = scrollRef.current;
    const rail = railRef.current;
    if (!element || !rail) return;

    const geometry = geometryRef.current;
    const rect = rail.getBoundingClientRect();
    const top = Math.min(
      geometry.maxTop,
      Math.max(0, clientY - rect.top - dragOffsetRef.current),
    );
    const progress = geometry.maxTop > 0 ? top / geometry.maxTop : 0;
    element.scrollTop = progress * geometry.range;
    scheduleUpdate();
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rail = railRef.current;
    const geometry = geometryRef.current;
    if (!rail || geometry.range <= 1 || geometry.thumbHeight <= 0) return;

    event.preventDefault();
    event.stopPropagation();
    const target = event.target as HTMLElement;
    const onThumb = Boolean(target.closest(".am-auto-scrollbar-thumb"));
    dragOffsetRef.current = onThumb
      ? event.clientY -
        rail.getBoundingClientRect().top -
        thumbPositionRef.current.top
      : geometry.thumbHeight / 2;
    rail.setPointerCapture(event.pointerId);
    beginDrag();
    applyPointer(event.clientY);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    applyPointer(event.clientY);
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const rail = railRef.current;
    if (rail?.hasPointerCapture(event.pointerId)) {
      rail.releasePointerCapture(event.pointerId);
    }
    endDrag();
  };

  return (
    <ScrollbarRail
      railRef={railRef}
      className={className}
      tone={tone}
      ariaLabel={resolvedAriaLabel}
      visible={reveal.visible && thumb.height > 0}
      dragging={reveal.dragging}
      thumbTop={thumb.top}
      thumbHeight={thumb.height}
      progress={thumb.progress}
      onPointerEnter={hold}
      onPointerLeave={release}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    />
  );
}
