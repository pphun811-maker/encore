import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { reducedMotion } from "../lib/liquid-glass.js";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { useUiStore } from "../store/useUiStore";

const LYRIC_SUBLINE_EXIT_MS = MOTION_MS.base + MOTION_EXIT_BUFFER_MS;
type SublineRole = "translation" | "romanization";

/**
 * Shared fade-out choreography for the translation / romanization sub-lines.
 * When a sub-line is switched off its row to zero height immediately while the
 * same DOM node stays pinned to its old visual spot and fades its opacity out,
 * so nearby lines collapse cleanly and wrapped rows stay aligned. Used by both
 * the immersive lyrics overlay and the home queue-drawer lyrics panel.
 */
export function useLyricSublineExit(
  containerRef: RefObject<HTMLElement | null>,
) {
  const timersRef = useRef<Map<HTMLElement, number>>(new Map());

  const finishExit = useCallback((element: HTMLElement) => {
    window.clearTimeout(timersRef.current.get(element));
    timersRef.current.delete(element);
    element.classList.remove("am-lyrics-subline-exit");
    delete element.dataset.amSublineExit;
    element.style.removeProperty("--am-lyrics-subline-exit-offset");
  }, []);

  const clearExits = useCallback(
    (role?: SublineRole) => {
      for (const element of Array.from(timersRef.current.keys())) {
        if (role && element.dataset.amSublineExit !== role) continue;
        finishExit(element);
      }
    },
    [finishExit],
  );

  const startExits = useCallback(
    (roles: ReadonlyArray<SublineRole>) => {
      const panel = containerRef.current;
      if (!panel || reducedMotion.matches || roles.length === 0) return;
      const selector = roles
        .map((role) => `.am-amll-lyrics [data-amll-role="${role}"]`)
        .join(", ");
      const nodes: Array<{
        el: HTMLElement;
        role: SublineRole;
        top: number;
      }> = [];
      panel.querySelectorAll<HTMLElement>(selector).forEach((el) => {
        const role = el.dataset.amllRole as SublineRole | undefined;
        if (!role || el.classList.contains("am-lyrics-subline-exit")) return;
        if (!(el.textContent ?? "").trim()) return;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        nodes.push({ el, role, top: rect.top });
      });
      if (nodes.length === 0) return;
      for (const { el, role } of nodes) {
        el.dataset.amSublineExit = role;
        el.classList.add("am-lyrics-subline-exit");
      }
      for (const { el, top } of nodes) {
        const collapsedTop = el.getBoundingClientRect().top;
        el.style.setProperty(
          "--am-lyrics-subline-exit-offset",
          `${(top - collapsedTop).toFixed(2)}px`,
        );
        const timer = window.setTimeout(
          () => finishExit(el),
          LYRIC_SUBLINE_EXIT_MS,
        );
        timersRef.current.set(el, timer);
      }
    },
    [containerRef, finishExit],
  );

  useEffect(
    () => () => {
      for (const element of Array.from(timersRef.current.keys())) {
        finishExit(element);
      }
      timersRef.current.clear();
    },
    [finishExit],
  );

  // The store notifies synchronously before React commits the new setting, so
  // capture the old layout here instead of mutating refs during render.
  useLayoutEffect(() => {
    return useUiStore.subscribe((state, previousState) => {
      const prev = previousState.settings;
      const next = state.settings;
      const leavingRoles: SublineRole[] = [];
      if (prev.showLyricTranslation && !next.showLyricTranslation) {
        leavingRoles.push("translation");
      }
      if (prev.showLyricRomaji && !next.showLyricRomaji) {
        leavingRoles.push("romanization");
      }
      if (leavingRoles.length > 0) {
        startExits(leavingRoles);
      }
      if (!prev.showLyricTranslation && next.showLyricTranslation) {
        clearExits("translation");
      }
      if (!prev.showLyricRomaji && next.showLyricRomaji) {
        clearExits("romanization");
      }
    });
  }, [startExits, clearExits]);
}
