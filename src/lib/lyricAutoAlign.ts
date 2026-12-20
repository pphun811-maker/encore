import { useCallback, useEffect, useRef, type RefObject } from "react";
import { LayoutReason } from "@applemusic-like-lyrics/core";
import type { LyricPlayerRef } from "@applemusic-like-lyrics/react";

/**
 * AMLL 在用户滚动（滚轮、触摸拖动）时立刻挂起自动对齐，
 * 所以歌词会停在用户拖到的位置、不再跟着播放进度走——这符合预期。
 *
 * 问题在「恢复」这一侧：它只在**新的**当前行已经落进渲染窗口时才会自动归位
 * （`syncTime` 里的 `isAutoAlignSuspended && canResumeAutoAlign && isInRenderRange`）。
 * 一旦用户滚得比较远，当前行被移出渲染窗口，这个条件永远不成立，挂起状态就再也解不开：
 * 鼠标移开、模糊回来了，歌词却停在那里不动。而它内部那条兜底分支（时间跳转）
 * 在正常播放时根本不会触发。
 *
 * 这里替播放器把这个死锁解开，规则只有一条：
 * **指针不在歌词上，且播放进度已经走到下一句时，才滑回当前句。**
 * - 指针停在歌词上（AMLL 悬停时也会去掉逐行模糊）＝ 用户正在读，保持他拖到的位置，
 *   哪怕换了几句也不动；
 * - 指针离开后也不立刻归位，否则用户刚滚完、下一句还没唱就被弹回去，等于白滚；
 *   要等歌曲自己换句才滑回去，和正常换句是同一条动画路径（`PlaybackTick` 走弹簧，不是瞬移）；
 * - `canResumeAutoAlign` 兜住手势未断的情况（滚轮连击、触摸惯性），
 *   这期间即使换句也先记着，等手停下来再补。
 */
type AutoAlignPlayer = {
  resetScroll?: () => void;
  calcLayout?: (reason: LayoutReason) => void;
  scrollState?: { isAutoAlignSuspended?: boolean };
  scrollEngine?: { canResumeAutoAlign?: boolean };
  // 非公开字段：`scrollToIndex` 是「自动滚动应该对齐到哪一行」，
  // 换句时才会变，正好拿来当「进行到下一句」的信号。
  timelineController?: {
    getSnapshot?: () => { scrollToIndex?: number } | undefined;
  };
};

export function useLyricAutoAlign(
  playerRef: RefObject<LyricPlayerRef | null>,
  containerRef: RefObject<HTMLElement | null>,
) {
  const hoveredRef = useRef(false);
  // 悬停监听绑在哪个元素上：歌词面板是条件渲染的（沉浸页关闭时整个返回 null，
  // 抽屉切到待播视图时歌词区也会卸载），effect 只跑一次，绑不上就永远是「没悬停」。
  const boundRef = useRef<HTMLElement | null>(null);
  // 用户开始滚动时播放到的那一句。`null` = 自动对齐正常运转，没有挂起。
  const originLineRef = useRef<number | null>(null);
  const suspendedRef = useRef(false);

  const handlersRef = useRef<{
    enter: () => void;
    leave: () => void;
  } | null>(null);
  if (!handlersRef.current) {
    handlersRef.current = {
      enter: () => {
        hoveredRef.current = true;
      },
      leave: () => {
        hoveredRef.current = false;
      },
    };
  }

  useEffect(() => {
    const handlers = handlersRef.current!;
    return () => {
      const el = boundRef.current;
      if (!el) return;
      el.removeEventListener("pointerenter", handlers.enter);
      el.removeEventListener("pointerleave", handlers.leave);
      boundRef.current = null;
    };
  }, []);

  // Called from the player's existing per-frame clock loop: a handful of
  // property reads, and the reset itself only ever runs once per gesture.
  return useCallback(() => {
    const handlers = handlersRef.current!;
    const host = containerRef.current;
    if (host !== boundRef.current) {
      const prev = boundRef.current;
      if (prev) {
        prev.removeEventListener("pointerenter", handlers.enter);
        prev.removeEventListener("pointerleave", handlers.leave);
      }
      boundRef.current = host;
      suspendedRef.current = false;
      originLineRef.current = null;
      // The pointer can already be resting on the panel when it mounts, which
      // never produces an enter event.
      hoveredRef.current = host ? host.matches(":hover") : false;
      if (host) {
        host.addEventListener("pointerenter", handlers.enter);
        host.addEventListener("pointerleave", handlers.leave);
      }
    }

    const player = playerRef.current?.lyricPlayer as
      | AutoAlignPlayer
      | undefined;
    if (!player?.scrollState) return;
    const line = player.timelineController?.getSnapshot?.()?.scrollToIndex ?? null;

    if (!player.scrollState.isAutoAlignSuspended) {
      suspendedRef.current = false;
      originLineRef.current = null;
      return;
    }
    if (!suspendedRef.current) {
      // First frame of this gesture: remember the line it started on.
      suspendedRef.current = true;
      originLineRef.current = line;
      return;
    }
    // Still reading: keep whatever offset the user dragged to. The flag is
    // re-asserted every frame because AMLL clears it on its own at a line
    // change (`syncTime` → `resetScroll`) whenever the new line happens to sit
    // inside the render window — a short scroll would otherwise snap back
    // under the reader's cursor. Pinning freezes the focus target instead.
    if (hoveredRef.current) {
      player.scrollState.isAutoAlignSuspended = true;
      return;
    }
    // The song has not moved on yet — wait for the next line instead of
    // yanking the view back on a timer.
    if (line !== null && line === originLineRef.current) return;
    if (!player.resetScroll || !player.calcLayout) return;
    // Wheel burst / touch fling / scrollbar drag still in flight.
    if (!player.scrollEngine?.canResumeAutoAlign) return;

    player.resetScroll();
    // `resetScroll` only clears the flags and the offset; AMLL normally lets the
    // next line change re-lay out. Relayout explicitly, and let the spring
    // carry it — `PlaybackTick` springs, `Seek` would snap.
    player.calcLayout(LayoutReason.PlaybackTick);
    suspendedRef.current = false;
    originLineRef.current = null;
  }, [containerRef, playerRef]);
}
