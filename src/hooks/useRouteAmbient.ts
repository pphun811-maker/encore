import { useEffect } from "react";
import type { Rgb } from "../lib/coverPalette";
import { useUiStore } from "../store/useUiStore";

export function useRouteAmbient(
  coverUrl?: string,
  tint?: Rgb | null,
): void {
  const setRouteAmbient = useUiStore((s) => s.setRouteAmbient);

  useEffect(() => {
    if (!coverUrl) return;
    setRouteAmbient({ coverUrl, tint: tint ?? null });
  }, [coverUrl, tint, setRouteAmbient]);

  useEffect(() => () => setRouteAmbient(null), [setRouteAmbient]);
}
