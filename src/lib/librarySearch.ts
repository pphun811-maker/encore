import { useAlbumWallStore } from "../store/useAlbumWallStore";
import { useAuthStore } from "../store/useAuthStore";
import { useLocalStore } from "../store/useLocalStore";
import type {
  LocalAlbumSummary,
  NcmSubAlbum,
  PlaylistSummary,
  Track,
} from "../types/music";

export type LibrarySuggestMatch =
  | { kind: "local-track"; score: number; track: Track }
  | { kind: "local-album"; score: number; album: LocalAlbumSummary }
  | { kind: "my-playlist"; score: number; playlist: PlaylistSummary }
  | { kind: "collected-album"; score: number; album: NcmSubAlbum };

export interface LocalLibrarySearchHits {
  tracks: Track[];
  albums: LocalAlbumSummary[];
}

function normalize(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * Fast, zero-dependency relevance scorer supporting full phrase matches and
 * multi-token AND queries (e.g. "周杰伦 晴天" matching title + artist).
 */
function scoreFields(fields: string[], query: string): number {
  const q = normalize(query);
  if (!q) return 0;

  let best = 0;
  for (let i = 0; i < fields.length; i++) {
    const raw = fields[i];
    if (!raw) continue;
    const text = raw.toLowerCase();
    // Primary field (index 0, e.g. title/name) gets a slight priority boost.
    const weight = i === 0 ? 12 : 0;
    if (text === q) {
      best = Math.max(best, 100 + weight);
    } else if (text.startsWith(q)) {
      best = Math.max(best, 80 + weight);
    } else if (text.includes(q)) {
      best = Math.max(best, 52 + weight);
    }
  }
  if (best > 0) return best;

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return 0;

  const combined = fields.filter(Boolean).join(" ").toLowerCase();
  if (tokens.every((tok) => combined.includes(tok))) {
    return 60;
  }
  return 0;
}

/**
 * 0ms instant matcher over the user's already-loaded personal library:
 * local tracks, local albums, NetEase playlists, and collected wall albums.
 */
export function matchLibrarySuggestions(
  query: string,
  maxItems = 5,
): LibrarySuggestMatch[] {
  const q = query.trim();
  if (!q) return [];

  const candidates: LibrarySuggestMatch[] = [];
  const localSnap = useLocalStore.getState().snapshot;
  const playlists = useAuthStore.getState().playlists;
  const collectedAlbums = useAlbumWallStore.getState().wall.ncmSyncedAlbums;

  if (localSnap) {
    for (const album of localSnap.albums ?? []) {
      const score = scoreFields(
        [
          album.name,
          album.albumArtist,
          album.artists.map((a) => a.name).join(" "),
        ],
        q,
      );
      if (score > 0) {
        candidates.push({ kind: "local-album", score: score + 4, album });
      }
    }

    for (const track of localSnap.tracks) {
      const score = scoreFields(
        [
          track.name,
          track.artists.map((a) => a.name).join(" "),
          track.album.name,
        ],
        q,
      );
      if (score > 0) {
        candidates.push({ kind: "local-track", score: score + 2, track });
      }
    }
  }

  for (const playlist of playlists) {
    const score = scoreFields([playlist.name, playlist.creatorName], q);
    if (score > 0) {
      candidates.push({ kind: "my-playlist", score, playlist });
    }
  }

  for (const album of collectedAlbums) {
    const score = scoreFields(
      [
        album.name,
        album.artists.map((a) => a.name).join(" "),
        album.aliases.join(" "),
      ],
      q,
    );
    if (score > 0) {
      candidates.push({ kind: "collected-album", score, album });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Keep a balanced mix so one category does not crowd out everything else.
  const out: LibrarySuggestMatch[] = [];
  let localTracks = 0;
  let localAlbums = 0;
  let myPlaylists = 0;
  let wallAlbums = 0;

  for (const item of candidates) {
    if (out.length >= maxItems) break;
    if (item.kind === "local-track") {
      if (localTracks >= 3) continue;
      localTracks++;
    } else if (item.kind === "local-album") {
      if (localAlbums >= 2) continue;
      localAlbums++;
    } else if (item.kind === "my-playlist") {
      if (myPlaylists >= 2) continue;
      myPlaylists++;
    } else if (item.kind === "collected-album") {
      if (wallAlbums >= 2) continue;
      wallAlbums++;
    }
    out.push(item);
  }

  return out;
}

/**
 * Full local-library search for SearchView (tracks + local albums), sorted by relevance.
 */
export function searchLocalLibrary(
  query: string,
  snapshot: ReturnType<typeof useLocalStore.getState>["snapshot"],
): LocalLibrarySearchHits {
  const q = query.trim();
  if (!q || !snapshot) return { tracks: [], albums: [] };

  const scoredTracks: Array<{ score: number; track: Track }> = [];
  for (const track of snapshot.tracks) {
    const score = scoreFields(
      [
        track.name,
        track.artists.map((a) => a.name).join(" "),
        track.album.name,
      ],
      q,
    );
    if (score > 0) {
      scoredTracks.push({ score, track });
    }
  }
  scoredTracks.sort((a, b) => b.score - a.score);

  const scoredAlbums: Array<{ score: number; album: LocalAlbumSummary }> = [];
  for (const album of snapshot.albums ?? []) {
    const score = scoreFields(
      [
        album.name,
        album.albumArtist,
        album.artists.map((a) => a.name).join(" "),
      ],
      q,
    );
    if (score > 0) {
      scoredAlbums.push({ score, album });
    }
  }
  scoredAlbums.sort((a, b) => b.score - a.score);

  return {
    tracks: scoredTracks.map((x) => x.track),
    albums: scoredAlbums.map((x) => x.album),
  };
}
