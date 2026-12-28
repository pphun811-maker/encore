import { invoke } from "@tauri-apps/api/core";
import type {
  AlbumDetail,
  AlbumWallState,
  AmAccountInfo,
  AmDrmStatus,
  AppSettings,
  ArtistAlbumsPage,
  ArtistDetail,
  AudioLevel,
  CacheStats,
  CoverCandidate,
  CoverEnrichResult,
  CoverOverrideEntry,
  ExportCoverResult,
  KaraokeRuntimeStatus,
  KaraokeStartResult,
  ListenStats,
  LocalLibrarySnapshot,
  LyricData,
  NcmSubAlbumSyncResult,
  PersistedPlaybackState,
  PlayReportResult,
  PlaylistDetail,
  PlaylistOriginBatchResult,
  PlaylistOriginRequest,
  PlaylistSummary,
  QrCheckResponse,
  QrKeyResponse,
  SearchResult,
  SearchSuggestResult,
  SongUrlData,
  Track,
  UserProfile,
} from "../types/music";

export interface AudioTrackSpec {
  trackId: number;
  trackNonce: number;
  isLocal: boolean;
  audioLevel: AudioLevel;
  durationMs: number;
  source?: "ncm" | "local" | "qq" | "am";
  sourceId?: string | null;
  mediaMid?: string | null;
}

export interface SmtcMetadataPayload {
  trackId: number;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  isLocal: boolean;
  durationMs: number;
}

export interface AudioClockEvent {
  trackNonce: number;
  positionSec: number;
  durationSec: number;
  isPlaying: boolean;
}

export interface AudioTrackTransitionEvent {
  fromTrackNonce: number;
  toTrackNonce: number;
  reason: "gapless" | "ended";
  durationSec: number;
}

export interface AudioStateEvent {
  trackNonce: number;
  buffering: boolean;
  error?: string;
}

export interface AudioSpectrumEvent {
  energy: number;
  flux: number;
}

export interface SmtcControlEvent {
  action: "play" | "pause" | "toggle" | "next" | "prev" | "seek";
  positionSec?: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// Coalesce identical in-flight search requests. React StrictMode double-runs the
// SearchView effect in dev, and double-firing QQ Music search burns through its
// tight anonymous IP quota (code 2001 throttling).
const inflightSearches = new Map<string, Promise<SearchResult>>();

function dedupeSearch(
  key: string,
  run: () => Promise<SearchResult>,
): Promise<SearchResult> {
  const existing = inflightSearches.get(key);
  if (existing) return existing;
  let pending: Promise<SearchResult>;
  pending = run().finally(() => {
    if (inflightSearches.get(key) === pending) {
      inflightSearches.delete(key);
    }
  });
  inflightSearches.set(key, pending);
  return pending;
}

export const api = {
  getProxyPort: () => invoke<number>("get_proxy_port"),
  getProxyToken: () => invoke<string>("get_proxy_token"),
  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<AppSettings>("save_settings", { settings }),
  getCoverOverrides: () =>
    invoke<Record<string, string>>("get_cover_overrides"),
  getAlbumCoverOverrideInfo: (albumId: number) =>
    invoke<CoverOverrideEntry | null>("get_album_cover_override_info", {
      albumId,
    }),
  autoEnrichNcmAlbum: (params: {
    albumId: number;
    albumName: string;
    artistName: string;
    originalPicUrl: string;
    trackName?: string;
  }) => invoke<CoverEnrichResult>("auto_enrich_ncm_album", params),
  searchAlbumCoverCandidates: (params: {
    albumName: string;
    artistName: string;
    queryOverride?: string | null;
  }) =>
    invoke<CoverCandidate[]>("search_album_cover_candidates", params),
  setAlbumCoverOverride: (params: {
    albumId: number;
    coverUrl: string;
    source: string;
  }) => invoke<CoverOverrideEntry>("set_album_cover_override", params),
  pickAndSetLocalAlbumCover: (albumId: number) =>
    invoke<CoverOverrideEntry | null>("pick_and_set_local_album_cover", {
      albumId,
    }),
  resetAlbumCoverOverride: (albumId: number, pinOriginal: boolean) =>
    invoke<void>("reset_album_cover_override", { albumId, pinOriginal }),
  clearAutoCoverCache: () => invoke<number>("clear_auto_cover_cache"),
  getPlaybackState: () => invoke<PersistedPlaybackState>("get_playback_state"),
  savePlaybackState: (playback: PersistedPlaybackState) =>
    invoke<void>("save_playback_state", { playback }),
  setTaskbarPlaying: (playing: boolean) =>
    invoke<void>("set_taskbar_playing", { playing }),
  setTaskbarCover: (
    width: number,
    height: number,
    rgbaBase64: string | null,
  ) =>
    invoke<void>("set_taskbar_cover", { width, height, rgbaBase64 }),
  setLocale: (locale: string) => invoke<void>("set_locale", { locale }),
  getCacheStats: () => invoke<CacheStats>("get_cache_stats"),
  clearAudioCache: () => invoke<CacheStats>("clear_audio_cache"),
  audioLoadTrack: (
    spec: AudioTrackSpec,
    startSec: number,
    autoPlay: boolean,
  ) => invoke<void>("audio_load_track", { spec, startSec, autoPlay }),
  audioSetNext: (spec: AudioTrackSpec | null) =>
    invoke<void>("audio_set_next", { spec }),
  audioPlay: () => invoke<void>("audio_play"),
  audioPause: () => invoke<void>("audio_pause"),
  audioSeek: (seconds: number) =>
    invoke<void>("audio_seek", { seconds }),
  audioSetVolume: (volume: number, muted: boolean) =>
    invoke<void>("audio_set_volume", { volume, muted }),
  audioStop: () => invoke<void>("audio_stop"),
  audioSetKaraoke: (stemKey: string | null, vocalLevel: number) =>
    invoke<void>("audio_set_karaoke", { stemKey, vocalLevel }),
  audioSetKaraokeVocalLevel: (vocalLevel: number) =>
    invoke<void>("audio_set_karaoke_vocal_level", { vocalLevel }),
  audioSetVisualizerActive: (active: boolean) =>
    invoke<void>("audio_set_visualizer_active", { active }),
  smtcSetMetadata: (meta: SmtcMetadataPayload | null) =>
    invoke<void>("smtc_set_metadata", { meta }),
  karaokeStatus: (quality?: string) =>
    invoke<KaraokeRuntimeStatus>("karaoke_status", {
      quality: quality ?? null,
    }),
  karaokeStart: (
    trackId: number,
    isLocal: boolean,
    level?: string,
    quality?: string,
    source?: string,
    sourceId?: string | null,
    mediaMid?: string | null,
  ) =>
    invoke<KaraokeStartResult>("karaoke_start", {
      trackId,
      isLocal,
      level: level ?? null,
      quality: quality ?? null,
      source: source ?? null,
      sourceId: sourceId ?? null,
      mediaMid: mediaMid ?? null,
    }),
  karaokeCancel: (jobId?: number | null) =>
    invoke<void>("karaoke_cancel", { jobId: jobId ?? null }),
  karaokeReleaseSession: () => invoke<void>("karaoke_release_session"),
  getLocalLibrary: () => invoke<LocalLibrarySnapshot>("get_local_library"),
  pickFolder: (title?: string) =>
    invoke<string | null>("pick_folder", { title: title ?? null }),
  pickLocalMusicFolder: () =>
    invoke<string | null>("pick_local_music_folder"),
  scanLocalMusic: (folder?: string) =>
    invoke<LocalLibrarySnapshot>("scan_local_music", { folder: folder ?? null }),
  localLyric: (trackId: number) =>
    invoke<LyricData>("local_lyric", { trackId }),
  getTrackBpm: (
    trackId: number,
    isLocal: boolean,
    level?: string,
    source?: string,
    sourceId?: string | null,
    mediaMid?: string | null,
  ) =>
    invoke<number | null>("get_track_bpm", {
      trackId,
      isLocal,
      level: level ?? null,
      source: source ?? null,
      sourceId: sourceId ?? null,
      mediaMid: mediaMid ?? null,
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
  ncmCollectedAlbumOrigins: (
    playlists: PlaylistOriginRequest[],
    force = false,
  ) =>
    invoke<PlaylistOriginBatchResult>("ncm_collected_album_origins", {
      playlists,
      force,
    }),
  ncmDailySongs: () => invoke<Track[]>("ncm_daily_songs"),
  ncmRecommendPlaylists: () =>
    invoke<PlaylistSummary[]>("ncm_recommend_playlists"),
  ncmPersonalFm: () => invoke<Track[]>("ncm_personal_fm"),
  ncmFmTrash: (songId: number) => invoke<void>("ncm_fm_trash", { songId }),
  ncmLikedIds: (uid: number) => invoke<number[]>("ncm_liked_ids", { uid }),
  ncmLikeSong: (songId: number, like: boolean) =>
    invoke<void>("ncm_like_song", { songId, like }),
  ncmPlaylistTrackIds: (playlistId: number) =>
    invoke<number[]>("ncm_playlist_track_ids", { playlistId }),
  ncmPlaylistAddTrack: (playlistId: number, songId: number) =>
    invoke<void>("ncm_playlist_add_track", { playlistId, songId }),
  ncmPlaylistAddTracks: (playlistId: number, songIds: number[]) =>
    invoke<void>("ncm_playlist_add_tracks", { playlistId, songIds }),
  ncmPlaylistRemoveTrack: (playlistId: number, songId: number) =>
    invoke<void>("ncm_playlist_remove_track", { playlistId, songId }),
  ncmPlaylistReorderTracks: (playlistId: number, trackIds: number[]) =>
    invoke<void>("ncm_playlist_reorder_tracks", { playlistId, trackIds }),
  ncmPlaylistCreate: (name: string) =>
    invoke<number>("ncm_playlist_create", { name }),
  ncmPlaylistUpdate: (
    playlistId: number,
    name: string,
    description: string,
  ) =>
    invoke<void>("ncm_playlist_update", {
      playlistId,
      name,
      description,
    }),
  ncmPlaylistDelete: (playlistId: number) =>
    invoke<void>("ncm_playlist_delete", { playlistId }),
  ncmPlaylistSubscribe: (playlistId: number, subscribe: boolean) =>
    invoke<void>("ncm_playlist_subscribe", { playlistId, subscribe }),
  ncmPlaylistSetCover: (
    playlistId: number,
    imageBase64: string,
    fileName: string,
  ) =>
    invoke<void>("ncm_playlist_set_cover", {
      playlistId,
      imageBase64,
      fileName,
    }),
  ncmSearch: (keyword: string, limit = 40, offset = 0) =>
    dedupeSearch(`ncm:${keyword}:${limit}:${offset}`, () =>
      invoke<SearchResult>("ncm_search", { keyword, limit, offset }),
    ),
  ncmSearchSuggest: (keyword: string) =>
    invoke<SearchSuggestResult>("ncm_search_suggest", { keyword }),
  ncmLyric: (songId: number) => invoke<LyricData>("ncm_lyric", { songId }),
  ncmSongUrl: (songId: number, level: string) =>
    invoke<SongUrlData>("ncm_song_url", { songId, level }),
  ncmArtistDetail: (id: number) => invoke<ArtistDetail>("ncm_artist_detail", { id }),
  ncmArtistAlbums: (id: number, offset = 0, limit = 12) =>
    invoke<ArtistAlbumsPage>("ncm_artist_albums", { id, offset, limit }),
  ncmArtistSongs: (id: number) => invoke<Track[]>("ncm_artist_songs", { id }),
  ncmAlbumDetail: (id: number) => invoke<AlbumDetail>("ncm_album_detail", { id }),
  ncmAlbumSubscribe: (albumId: number, subscribe: boolean) =>
    invoke<void>("ncm_album_subscribe", { albumId, subscribe }),
  ncmSyncSubAlbums: (params: {
    cachedCount?: number | null;
    cachedPaidCount?: number | null;
    cachedHeadId?: number | null;
    cachedHeadSubTime?: number | null;
    force?: boolean;
  }) =>
    invoke<NcmSubAlbumSyncResult>("ncm_sync_sub_albums", {
      cachedCount: params.cachedCount ?? null,
      cachedPaidCount: params.cachedPaidCount ?? null,
      cachedHeadId: params.cachedHeadId ?? null,
      cachedHeadSubTime: params.cachedHeadSubTime ?? null,
      force: params.force ?? false,
    }),
  getAlbumWallState: () => invoke<AlbumWallState>("get_album_wall_state"),
  saveAlbumWallState: (wall: AlbumWallState) =>
    invoke<void>("save_album_wall_state", { wall }),
  exportAlbumCover: (params: {
    coverUrl: string;
    albumName: string;
    artistName?: string | null;
    dialogTitle?: string | null;
  }) =>
    invoke<ExportCoverResult | null>("export_album_cover", {
      coverUrl: params.coverUrl,
      albumName: params.albumName,
      artistName: params.artistName ?? null,
      dialogTitle: params.dialogTitle ?? null,
    }),
  openExportedCoversDir: () => invoke<string>("open_exported_covers_dir"),
  revealInExplorer: (path: string) =>
    invoke<void>("reveal_in_explorer", { path }),
  ncmReportStartPlay: (payload: {
    track: Track;
    source: string;
    sourceId: number;
    sessionId?: string;
    audioLevel?: AudioLevel;
  }) => invoke<number>("ncm_report_start_play", payload),
  ncmReportPlay: (payload: {
    track: Track;
    playedSeconds: number;
    totalSeconds: number;
    source: string;
    sourceId: number;
    endReason: "playend" | "ui" | "interrupt" | "exception";
    sendStartplay?: boolean;
    sessionId?: string;
    audioLevel?: AudioLevel;
  }) => invoke<PlayReportResult>("ncm_report_play", payload),
  ncmListenStats: () => invoke<ListenStats>("ncm_listen_stats"),
  qqOpenWebLogin: () => invoke<void>("qq_open_web_login"),
  qqCheckWebLogin: () => invoke<UserProfile | null>("qq_check_web_login"),
  qqCloseWebLogin: () => invoke<void>("qq_close_web_login"),
  qqLoginCookie: (rawCookie: string) =>
    invoke<UserProfile>("qq_login_cookie", { rawCookie }),
  qqLogout: () => invoke<void>("qq_logout"),
  qqAccountInfo: () => invoke<UserProfile | null>("qq_account_info"),
  qqUserPlaylists: () => invoke<PlaylistSummary[]>("qq_user_playlists"),
  qqPlaylistDetail: (id: number) =>
    invoke<PlaylistDetail>("qq_playlist_detail", { id }),
  qqPlaylistSubscribe: (playlistId: number, subscribe: boolean) =>
    invoke<void>("qq_playlist_subscribe", { playlistId, subscribe }),
  qqPlaylistUpdate: (
    playlistId: number,
    name: string,
    description: string,
    coverDataUrl?: string | null,
  ) =>
    invoke<string | null>("qq_playlist_update", {
      playlistId,
      name,
      description,
      coverDataUrl: coverDataUrl ?? null,
    }),
  qqPlaylistReorderTracks: (playlistId: number, songIds: number[]) =>
    invoke<void>("qq_playlist_reorder_tracks", { playlistId, songIds }),
  qqPlaylistRemoveTrack: (playlistId: number, songId: number) =>
    invoke<void>("qq_playlist_remove_track", { playlistId, songId }),
  qqPlaylistDelete: (playlistId: number) =>
    invoke<void>("qq_playlist_delete", { playlistId }),
  qqLikedMids: () => invoke<string[]>("qq_liked_mids"),
  qqLikeSong: (songId: number, songMid: string, like: boolean) =>
    invoke<void>("qq_like_song", { songId, songMid, like }),
  qqSearch: (keyword: string, limit = 40, offset = 0) =>
    dedupeSearch(`qq:${keyword}:${limit}:${offset}`, () =>
      invoke<SearchResult>("qq_search", { keyword, limit, offset }),
    ),
  qqSearchSuggest: (keyword: string) =>
    invoke<SearchSuggestResult>("qq_search_suggest", { keyword }),
  qqLyric: (songId: number, songMid: string) =>
    invoke<LyricData>("qq_lyric", { songId, songMid }),
  qqSongUrl: (
    songId: number,
    songMid: string,
    level: string,
    mediaMid?: string | null,
  ) =>
    invoke<SongUrlData>("qq_song_url", {
      songId,
      songMid,
      mediaMid: mediaMid ?? null,
      level,
    }),
  qqArtistDetail: (mid: string) =>
    invoke<ArtistDetail>("qq_artist_detail", { mid }),
  qqArtistAlbums: (mid: string, offset = 0, limit = 12) =>
    invoke<ArtistAlbumsPage>("qq_artist_albums", { mid, offset, limit }),
  qqArtistSongs: (mid: string) => invoke<Track[]>("qq_artist_songs", { mid }),
  qqAlbumDetail: (mid: string) =>
    invoke<AlbumDetail>("qq_album_detail", { mid }),
  amOpenWebLogin: () => invoke<void>("am_open_web_login"),
  amCheckWebLogin: () => invoke<AmAccountInfo | null>("am_check_web_login"),
  amCloseWebLogin: () => invoke<void>("am_close_web_login"),
  amImportToken: (token: string) =>
    invoke<AmAccountInfo>("am_import_token", { token }),
  amLogout: () => invoke<void>("am_logout"),
  amAccountInfo: () => invoke<AmAccountInfo | null>("am_account_info"),
  amUserPlaylists: () => invoke<PlaylistSummary[]>("am_user_playlists"),
  amPlaylistDetail: (playlistId: string) =>
    invoke<PlaylistDetail>("am_playlist_detail", { playlistId }),
  amPlaylistSubscribe: (playlistId: string, subscribe: boolean) =>
    invoke<void>("am_playlist_subscribe", { playlistId, subscribe }),
  amPlaylistFavorite: (playlistId: string, favorite: boolean) =>
    invoke<void>("am_playlist_favorite", { playlistId, favorite }),
  amPlaylistUpdate: (playlistId: string, name: string, description: string) =>
    invoke<void>("am_playlist_update", { playlistId, name, description }),
  amPlaylistReorderTracks: (playlistId: string, trackIds: string[]) =>
    invoke<void>("am_playlist_reorder_tracks", { playlistId, trackIds }),
  amPlaylistRemoveTrack: (playlistId: string, trackId: string) =>
    invoke<void>("am_playlist_remove_track", { playlistId, trackId }),
  amPlaylistDelete: (playlistId: string) =>
    invoke<void>("am_playlist_delete", { playlistId }),
  amLikedIds: () => invoke<string[]>("am_liked_ids"),
  amLikeSong: (songId: string, like: boolean) =>
    invoke<void>("am_like_song", { songId, like }),
  amSearch: (keywords: string, limit = 25, offset = 0) =>
    dedupeSearch(`am:${keywords}:${limit}:${offset}`, () =>
      invoke<SearchResult>("am_search", { keywords, limit, offset }),
    ),
  amSearchSuggest: (keywords: string) =>
    invoke<SearchSuggestResult>("am_search_suggest", { keywords }),
  amAlbumDetail: (albumId: string) =>
    invoke<AlbumDetail>("am_album_detail", { albumId }),
  amArtistDetail: (artistId: string) =>
    invoke<ArtistDetail>("am_artist_detail", { artistId }),
  amArtistAlbums: (artistId: string, limit = 25, offset = 0) =>
    invoke<ArtistAlbumsPage>("am_artist_albums", { artistId, limit, offset }),
  amLibraryAlbums: (limit = 25, offset = 0) =>
    invoke<ArtistAlbumsPage>("am_library_albums", { limit, offset }),
  amLyrics: (songId: string) => invoke<LyricData>("am_lyrics", { songId }),
  smtcSyncPlayback: (
    positionSec: number,
    durationSec: number,
    isPlaying: boolean,
  ) =>
    invoke<void>("smtc_sync_playback", {
      positionSec,
      durationSec,
      isPlaying,
    }),
  amPlayerProbeDrm: () => invoke<AmDrmStatus>("am_player_probe_drm"),
  amPlayerInit: () => invoke<AmDrmStatus>("am_player_init"),
  amPlayerLoad: (
    trackNonce: number,
    songId: string,
    catalogId: string | null | undefined,
    startSec: number,
    autoPlay: boolean,
  ) =>
    invoke<void>("am_player_load", {
      trackNonce,
      songId,
      catalogId: catalogId ?? null,
      startSec,
      autoPlay,
    }),
  amPlayerPlay: () => invoke<void>("am_player_play"),
  amPlayerPause: () => invoke<void>("am_player_pause"),
  amPlayerSeek: (positionSec: number) =>
    invoke<void>("am_player_seek", { positionSec }),
  amPlayerSetVolume: (volume: number, muted: boolean) =>
    invoke<void>("am_player_set_volume", { volume, muted }),
  amPlayerStop: () => invoke<void>("am_player_stop"),
  amPlayerDestroy: () => invoke<void>("am_player_destroy"),
  updaterIsConfigured: () => invoke<boolean>("updater_is_configured"),
  appReadyToQuit: () => invoke<void>("app_ready_to_quit"),
};
