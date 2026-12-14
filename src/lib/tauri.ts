import { invoke } from "@tauri-apps/api/core";
import type {
  AlbumDetail,
  AppSettings,
  ArtistDetail,
  CacheStats,
  KaraokeRuntimeStatus,
  KaraokeStartResult,
  ListenStats,
  LocalLibrarySnapshot,
  LyricData,
  PersistedPlaybackState,
  PlayReportResult,
  PlaylistDetail,
  PlaylistSummary,
  QrCheckResponse,
  QrKeyResponse,
  SearchResult,
  SongUrlData,
  Track,
  UserProfile,
} from "../types/music";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export const api = {
  getProxyPort: () => invoke<number>("get_proxy_port"),
  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<AppSettings>("save_settings", { settings }),
  getPlaybackState: () => invoke<PersistedPlaybackState>("get_playback_state"),
  savePlaybackState: (playback: PersistedPlaybackState) =>
    invoke<void>("save_playback_state", { playback }),
  setTaskbarPlaying: (playing: boolean) =>
    invoke<void>("set_taskbar_playing", { playing }),
  setLocale: (locale: string) => invoke<void>("set_locale", { locale }),
  getCacheStats: () => invoke<CacheStats>("get_cache_stats"),
  clearAudioCache: () => invoke<CacheStats>("clear_audio_cache"),
  karaokeStatus: (quality?: string) =>
    invoke<KaraokeRuntimeStatus>("karaoke_status", {
      quality: quality ?? null,
    }),
  karaokeStart: (
    trackId: number,
    isLocal: boolean,
    level?: string,
    quality?: string,
  ) =>
    invoke<KaraokeStartResult>("karaoke_start", {
      trackId,
      isLocal,
      level: level ?? null,
      quality: quality ?? null,
    }),
  karaokeCancel: () => invoke<void>("karaoke_cancel"),
  karaokeReleaseSession: () => invoke<void>("karaoke_release_session"),
  getLocalLibrary: () => invoke<LocalLibrarySnapshot>("get_local_library"),
  pickLocalMusicFolder: () =>
    invoke<string | null>("pick_local_music_folder"),
  scanLocalMusic: (folder?: string) =>
    invoke<LocalLibrarySnapshot>("scan_local_music", { folder: folder ?? null }),
  localLyric: (trackId: number) =>
    invoke<LyricData>("local_lyric", { trackId }),
  getTrackBpm: (trackId: number, isLocal: boolean, level?: string) =>
    invoke<number | null>("get_track_bpm", {
      trackId,
      isLocal,
      level: level ?? null,
    }),

  ncmQrKey: () => invoke<QrKeyResponse>("ncm_qr_key"),
  ncmQrCheck: (key: string) => invoke<QrCheckResponse>("ncm_qr_check", { key }),
  ncmOpenWebLogin: () => invoke<void>("ncm_open_web_login"),
  ncmCheckWebLogin: () => invoke<UserProfile | null>("ncm_check_web_login"),
  ncmCloseWebLogin: () => invoke<void>("ncm_close_web_login"),
  ncmLoginCookie: (rawCookie: string) =>
    invoke<UserProfile>("ncm_login_cookie", { rawCookie }),
  ncmLogout: () => invoke<void>("ncm_logout"),
  ncmAccountInfo: () => invoke<UserProfile | null>("ncm_account_info"),
  ncmUserPlaylists: (uid: number) =>
    invoke<PlaylistSummary[]>("ncm_user_playlists", { uid }),
  ncmPlaylistDetail: (id: number) =>
    invoke<PlaylistDetail>("ncm_playlist_detail", { id }),
  ncmDailySongs: () => invoke<Track[]>("ncm_daily_songs"),
  ncmRecommendPlaylists: () =>
    invoke<PlaylistSummary[]>("ncm_recommend_playlists"),
  ncmPersonalFm: () => invoke<Track[]>("ncm_personal_fm"),
  ncmFmTrash: (songId: number) => invoke<void>("ncm_fm_trash", { songId }),
  ncmLikedIds: (uid: number) => invoke<number[]>("ncm_liked_ids", { uid }),
  ncmLikeSong: (songId: number, like: boolean) =>
    invoke<void>("ncm_like_song", { songId, like }),
  ncmPlaylistAddTrack: (playlistId: number, songId: number) =>
    invoke<void>("ncm_playlist_add_track", { playlistId, songId }),
  ncmPlaylistRemoveTrack: (playlistId: number, songId: number) =>
    invoke<void>("ncm_playlist_remove_track", { playlistId, songId }),
  ncmPlaylistReorderTracks: (playlistId: number, trackIds: number[]) =>
    invoke<void>("ncm_playlist_reorder_tracks", { playlistId, trackIds }),
  ncmSearch: (keyword: string, limit = 40, offset = 0) =>
    invoke<SearchResult>("ncm_search", { keyword, limit, offset }),
  ncmLyric: (songId: number) => invoke<LyricData>("ncm_lyric", { songId }),
  ncmSongUrl: (songId: number, level: string) =>
    invoke<SongUrlData>("ncm_song_url", { songId, level }),
  ncmArtistDetail: (id: number) => invoke<ArtistDetail>("ncm_artist_detail", { id }),
  ncmAlbumDetail: (id: number) => invoke<AlbumDetail>("ncm_album_detail", { id }),
  ncmReportPlay: (payload: {
    track: Track;
    playedSeconds: number;
    totalSeconds: number;
    source: string;
    sourceId: number;
    endReason: "playend" | "ui" | "interrupt" | "exception";
  }) => invoke<PlayReportResult>("ncm_report_play", payload),
  ncmListenStats: () => invoke<ListenStats>("ncm_listen_stats"),
};
