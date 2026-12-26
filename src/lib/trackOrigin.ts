import type {
  ActiveRoute,
  PlaySourceContext,
  Track,
  TrackOrigin,
} from "../types/music";

/**
 * Convert legacy queue-level `PlaySourceContext` (used before per-track origins
 * were introduced) into a fallback `TrackOrigin`.
 */
export function playSourceToTrackOrigin(
  playSource?: PlaySourceContext | null,
  fmMode?: boolean,
): TrackOrigin | null {
  if (fmMode) return { kind: "fm" };
  if (!playSource) return null;
  switch (playSource.type) {
    case "userfm":
      return { kind: "fm" };
    case "dailySongRecommend":
      return { kind: "daily" };
    case "list":
      return playSource.id > 0
        ? { kind: "playlist", id: playSource.id, source: "ncm" }
        : null;
    case "album":
      return playSource.id > 0
        ? { kind: "album", id: playSource.id, source: "ncm" }
        : null;
    case "artist":
      return playSource.id > 0
        ? { kind: "artist", id: playSource.id, source: "ncm" }
        : null;
    default:
      return null;
  }
}

/**
 * Return a shallow clone of `track` tagged with `origin`. Never mutates the
 * original object so shared track references across caches and multiple copies
 * of the same song in the queue stay completely isolated.
 */
export function withTrackOrigin(
  track: Track,
  origin?: TrackOrigin | null,
): Track {
  if (!origin) return track;
  return { ...track, origin: { ...origin } };
}

export function withTracksOrigin(
  tracks: Track[],
  origin?: TrackOrigin | null,
): Track[] {
  if (!origin) return tracks;
  return tracks.map((track) => ({ ...track, origin: { ...origin } }));
}

export function isValidTrackOrigin(
  origin: TrackOrigin | null | undefined,
): origin is TrackOrigin {
  if (!origin || typeof origin !== "object" || typeof origin.kind !== "string") {
    return false;
  }
  switch (origin.kind) {
    case "playlist":
      if (origin.source === "am") {
        return Boolean(origin.mid?.trim()) || (typeof origin.id === "number" && origin.id > 0);
      }
      return typeof origin.id === "number" && Number.isFinite(origin.id) && origin.id > 0;
    case "album":
      if (origin.source === "qq" || origin.source === "am") {
        return Boolean(origin.mid?.trim());
      }
      return typeof origin.id === "number" && Number.isFinite(origin.id) && origin.id > 0;
    case "local-album":
      return typeof origin.key === "string" && origin.key.trim().length > 0;
    case "artist":
      if (origin.source === "qq" || origin.source === "am") {
        return Boolean(origin.mid?.trim());
      }
      return typeof origin.id === "number" && Number.isFinite(origin.id) && origin.id > 0;
    case "daily":
    case "local":
    case "fm":
      return true;
    case "search":
      return typeof origin.keyword === "string" && origin.keyword.trim().length > 0;
    default:
      return false;
  }
}

export function originToRoute(origin: TrackOrigin): ActiveRoute {
  switch (origin.kind) {
    case "playlist":
      return {
        kind: "playlist",
        id: origin.id,
        ...(origin.source ? { source: origin.source } : {}),
        ...(origin.mid ? { mid: origin.mid } : {}),
      };
    case "album":
      return {
        kind: "album",
        id: origin.id,
        ...(origin.source ? { source: origin.source } : {}),
        ...(origin.mid ? { mid: origin.mid } : {}),
      };
    case "local-album":
      return { kind: "local-album", key: origin.key };
    case "artist":
      return {
        kind: "artist",
        id: origin.id,
        ...(origin.source ? { source: origin.source } : {}),
        ...(origin.mid ? { mid: origin.mid } : {}),
      };
    case "daily":
      return { kind: "daily" };
    case "local":
      return { kind: "local" };
    case "fm":
      return { kind: "fm" };
    case "search":
      return { kind: "search", keyword: origin.keyword.trim() };
  }
}

export function routeToKey(route: ActiveRoute): string {
  if (route.kind === "playlist") {
    return `playlist-${route.source ?? "ncm"}-${route.mid || route.id}`;
  }
  if (route.kind === "artist") {
    return `artist-${route.source ?? "ncm"}-${route.mid || route.id}`;
  }
  if (route.kind === "album") {
    return `album-${route.source ?? "ncm"}-${route.mid || route.id}`;
  }
  if (route.kind === "local-album") {
    return `local-album-${route.key}`;
  }
  if (route.kind === "search") {
    return `search-${route.keyword}`;
  }
  return route.kind;
}

export function originToRouteKey(origin: TrackOrigin): string {
  return routeToKey(originToRoute(origin));
}

/**
 * Scroll `scroller` to `top` and resolve only after the programmatic scroll
 * completes. Uses the native Promise returned by `scrollTo()` when available
 * (Chromium/Edge 150+), falling back to `scrollend` + idle-scroll timer on
 * older WebView2 runtimes.
 */
export function scrollToTopAsync(
  scroller: HTMLElement,
  top: number,
  behavior: ScrollBehavior,
): Promise<void> {
  if (
    Math.abs(scroller.scrollTop - top) <= 1 ||
    behavior === "auto" ||
    behavior === "instant"
  ) {
    scroller.scrollTop = top;
    return Promise.resolve();
  }

  const result = scroller.scrollTo({ top, behavior }) as unknown;
  if (result instanceof Promise) {
    return result;
  }

  return new Promise<void>((resolve) => {
    let idleTimer: number | null = null;
    let maxTimer: number | null = null;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      if (maxTimer !== null) window.clearTimeout(maxTimer);
      scroller.removeEventListener("scrollend", finish);
      scroller.removeEventListener("scroll", onScroll);
      resolve();
    };

    const onScroll = () => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(finish, 120);
    };

    scroller.addEventListener("scrollend", finish, { once: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    idleTimer = window.setTimeout(finish, 120);
    maxTimer = window.setTimeout(finish, 1600);
  });
}
