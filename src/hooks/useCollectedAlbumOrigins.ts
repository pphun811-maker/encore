import { useCallback, useEffect, useMemo, useState } from "react";
import {
  EMPTY_COLLECTED_ORIGINS,
  clearCachedCollectedAlbums,
  fetchCollectedAlbumOrigins,
  filterOriginPlaylists,
  getCachedCollectedAlbums,
  playlistOriginsSignature,
  pruneLegacyCollectedAlbumOriginsCaches,
  type PlaylistOriginsLookup,
} from "../lib/collectedAlbumOrigins";
import { useAuthStore } from "../store/useAuthStore";
import type { CollectedAlbumOrigin } from "../types/music";

const EMPTY_LOOKUP: PlaylistOriginsLookup = {
  albums: EMPTY_COLLECTED_ORIGINS,
  dirty: [],
  signature: "",
};

/**
 * Shared hook for "all albums referenced by playlist tracks" (used by both the
 * album wall and the manage dialog). Cached playlist entries are returned
 * synchronously; only missing or changed playlists are refreshed in background.
 */
export function useCollectedAlbumOrigins(enabled: boolean) {
  const user = useAuthStore((s) => s.user);
  const playlists = useAuthStore((s) => s.playlists);
  const originPlaylists = useMemo(
    () => filterOriginPlaylists(playlists),
    [playlists],
  );
  const signature = useMemo(
    () => playlistOriginsSignature(playlists),
    [playlists],
  );
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [forceRefresh, setForceRefresh] = useState(false);
  const [fetched, setFetched] = useState<{
    userId: number;
    signature: string;
    albums: CollectedAlbumOrigin[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    pruneLegacyCollectedAlbumOriginsCaches();
  }, []);

  const lookup = useMemo<PlaylistOriginsLookup>(() => {
    if (!enabled || !user || originPlaylists.length === 0) return EMPTY_LOOKUP;
    return getCachedCollectedAlbums(user.userId, originPlaylists);
  }, [enabled, user?.userId, originPlaylists, signature, refreshNonce]);

  useEffect(() => {
    if (!enabled || !user || originPlaylists.length === 0) {
      setLoading(false);
      setError(null);
      return;
    }
    if (lookup.dirty.length === 0) {
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setFetched(null);
    setLoading(true);
    setError(null);
    void fetchCollectedAlbumOrigins(
      user.userId,
      originPlaylists,
      lookup.dirty,
      forceRefresh,
    )
      .then((albums) => {
        if (!cancelled) {
          setFetched({ userId: user.userId, signature, albums });
        }
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    user?.userId,
    originPlaylists,
    signature,
    lookup,
    forceRefresh,
  ]);

  const active = Boolean(enabled && user && originPlaylists.length > 0);
  const fetchedMatches =
    fetched &&
    fetched.userId === user?.userId &&
    fetched.signature === signature;
  const albums = !active
    ? EMPTY_COLLECTED_ORIGINS
    : fetchedMatches
      ? fetched.albums
      : lookup.albums;

  const refresh = useCallback(() => {
    if (user) clearCachedCollectedAlbums(user.userId);
    setFetched(null);
    setForceRefresh(true);
    setRefreshNonce((n) => n + 1);
  }, [user?.userId]);

  return {
    albums,
    loading: active && loading,
    error,
    refresh,
  };
}
