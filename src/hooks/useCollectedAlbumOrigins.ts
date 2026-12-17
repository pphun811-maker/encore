import { useCallback, useEffect, useMemo, useState } from "react";
import {
  EMPTY_COLLECTED_ORIGINS,
  clearCachedCollectedAlbums,
  fetchCollectedAlbumOrigins,
  filterOriginPlaylists,
  getCachedCollectedAlbums,
  playlistOriginsSignature,
} from "../lib/collectedAlbumOrigins";
import { useAuthStore } from "../store/useAuthStore";
import type { CollectedAlbumOrigin } from "../types/music";

/**
 * Shared hook for "all albums referenced by playlist tracks" (used by both the
 * album wall and the manage dialog). Reads from cache synchronously on render
 * and only fetches when the playlist signature changes or after refresh().
 */
export function useCollectedAlbumOrigins(enabled: boolean) {
  const user = useAuthStore((s) => s.user);
  const playlists = useAuthStore((s) => s.playlists);
  const [fetched, setFetched] = useState<{
    userId: number;
    albums: CollectedAlbumOrigin[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);

  const signature = useMemo(
    () => playlistOriginsSignature(playlists),
    [playlists],
  );
  const originPlaylists = useMemo(
    () => filterOriginPlaylists(playlists),
    [playlists],
  );

  useEffect(() => {
    if (!enabled || !user || originPlaylists.length === 0) {
      setLoading(false);
      return;
    }
    const cached = getCachedCollectedAlbums(user.userId);
    if (cached && cached.signature === signature) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void fetchCollectedAlbumOrigins(
      user.userId,
      signature,
      originPlaylists.map((p) => p.id),
    )
      .then((albums) => {
        if (!cancelled) setFetched({ userId: user.userId, albums });
      })
      .catch(() => {
        // 保留已有缓存/列表，等待下次重试
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, user?.userId, originPlaylists, signature, nonce]);

  const cached = user ? getCachedCollectedAlbums(user.userId) : null;
  const albums =
    !user || originPlaylists.length === 0
      ? EMPTY_COLLECTED_ORIGINS
      : fetched && fetched.userId === user.userId
        ? fetched.albums
        : (cached?.albums ?? EMPTY_COLLECTED_ORIGINS);

  const refresh = useCallback(() => {
    clearCachedCollectedAlbums();
    setFetched(null);
    setNonce((n) => n + 1);
  }, []);

  return { albums, loading, refresh };
}
