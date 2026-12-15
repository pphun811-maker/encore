import type {
  LyricLine as AmllLyricLine,
  LyricWord as AmllLyricWord,
} from "@applemusic-like-lyrics/core";

export type ThemeMode = "system" | "light" | "dark";
export type AudioLevel = "standard" | "exhigh" | "lossless" | "hires";
export type PlayMode = "order" | "shuffle" | "loop-one";
export type DynamicBgStyle = 1 | 2 | 3 | 4 | 5;
export type DynamicBgSpeed = 1 | 2 | 3;
export type ImmersiveMarginMode = "balanced" | "wide";
export type ImmersiveDockMode = "always-text" | "dynamic" | "icon-only";
export type PlaylistHeroStyle = "full" | "classic";
export type PlaylistSortMode = "netease" | "create-time" | "update-time";
export type KaraokeQuality = "standard" | "high";

export interface UserProfile {
  userId: number;
  nickname: string;
  avatarUrl: string;
  vipType: number;
  signature: string;
}

export interface QrKeyResponse {
  unikey: string;
  qrSvg: string;
  qrUrl: string;
}

export interface QrCheckResponse {
  code: number;
  message: string;
  nickname?: string | null;
  avatarUrl?: string | null;
}

export interface ArtistBrief {
  id: number;
  name: string;
}

export interface ArtistSummary {
  id: number;
  name: string;
  picUrl: string;
  aliases: string[];
  albumSize: number;
  musicSize: number;
}

export interface AlbumBrief {
  id: number;
  name: string;
  picUrl: string;
}

export interface Track {
  id: number;
  name: string;
  artists: ArtistBrief[];
  album: AlbumBrief;
  durationMs: number;
  fee: number;
  reason?: string | null;
  source?: "ncm" | "local";
  localPath?: string | null;
  fileFormat?: string;
  bitDepth?: number;
  sampleRate?: number;
  sizeBytes?: number;
}

export interface PlaylistSummary {
  id: number;
  name: string;
  coverImgUrl: string;
  trackCount: number;
  playCount: number;
  creatorId: number;
  creatorName: string;
  subscribed: boolean;
  description?: string | null;
  specialType: number;
  createTime: number;
  updateTime: number;
}

export interface PlaylistDetail {
  id: number;
  name: string;
  coverImgUrl: string;
  description: string;
  creatorId: number;
  creatorName: string;
  creatorAvatar: string;
  trackCount: number;
  playCount: number;
  subscribed: boolean;
  specialType: number;
  tracks: Track[];
}

export interface SongUrlData {
  id: number;
  url?: string | null;
  br: number;
  size: number;
  fileType: string;
  level: string;
  isTrial: boolean;
}

export interface LyricData {
  lrc: string;
  tlyric: string;
  yrc?: string;
  ytlrc?: string;
  /** 逐行罗马音（LRC 时间轴，对应 `lrc`） */
  romalrc?: string;
}

export type LyricWord = AmllLyricWord;
export type LyricLine = AmllLyricLine;

export interface SearchResult {
  songs: Track[];
  artists: ArtistSummary[];
  playlists: PlaylistSummary[];
  totalSongs: number;
  totalArtists: number;
  totalPlaylists: number;
}

export interface AlbumSummary {
  id: number;
  name: string;
  picUrl: string;
  publishTime: number;
  size: number;
  artistName: string;
}

export interface ArtistDetail {
  id: number;
  name: string;
  aliases: string[];
  picUrl: string;
  briefDesc: string;
  musicSize: number;
  albumSize: number;
  hotSongs: Track[];
  albums: AlbumSummary[];
}

export interface AlbumDetail {
  id: number;
  name: string;
  picUrl: string;
  artists: ArtistBrief[];
  publishTime: number;
  company: string;
  description: string;
  tracks: Track[];
}

export interface AppSettings {
  theme: ThemeMode;
  audioLevel: AudioLevel;
  maxCacheMb: number;
  closeToTray: boolean;
  keyboardMode: boolean;
  showLyricTranslation: boolean;
  showLyricRomaji: boolean;
  dynamicBackground: boolean;
  dynamicBgStyle: DynamicBgStyle;
  dynamicBgSpeed: DynamicBgSpeed;
  dynamicBgBpmSync: boolean;
  immersiveMarginMode: ImmersiveMarginMode;
  immersiveDockMode: ImmersiveDockMode;
  playlistHeroStyle: PlaylistHeroStyle;
  playlistSortMode: PlaylistSortMode;
  karaokeQuality: KaraokeQuality;
  karaokePreRenderNext: boolean;
  karaokeModelDir: string;
}

export interface TrackContextMenuState {
  x: number;
  y: number;
  track: Track;
  tracks?: Track[];
  trackIndex?: number;
  queueIndex?: number;
  playbackMode?: "replace" | "insert-next";
  onRemoveFromPlaylist?: () => void | Promise<void>;
  /**
   * True when the menu was opened by holding the right button down (press-hold
   * gesture) rather than a normal click, so releasing the button over an item
   * should activate it.
   */
  hold?: boolean;
}

export interface PersistedPlaybackState {
  queue: Track[];
  orderedQueue?: Track[];
  history?: Track[];
  currentIndex: number;
  currentTime: number;
  volume: number;
  playMode: PlayMode;
  fmMode: boolean;
}

export interface CacheStats {
  usedBytes: number;
  fileCount: number;
  maxBytes: number;
  cacheDir: string;
  audioUsedBytes: number;
  audioFileCount: number;
  karaokeUsedBytes: number;
  karaokeFileCount: number;
}

export interface LocalLibrarySnapshot {
  root: string | null;
  scannedAt: number;
  tracks: Track[];
  totalBytes: number;
  skippedFiles: number;
}

export interface ListenStats {
  totalDurationSeconds: number;
  weekDurationSeconds: number;
  todayDurationSeconds: number;
  listenSongs: number;
  fetchedAt: number;
}

export interface PlayReportResult {
  accepted: boolean;
  startplayCode: number;
  playCode: number;
  playedSeconds: number;
}

export type KaraokePhase =
  | "idle"
  | "downloading"
  | "loading"
  | "separating"
  | "decoding"
  | "active"
  | "error";

export interface KaraokeRuntimeStatus {
  ready: boolean;
  hasOrt: boolean;
  hasDml: boolean;
  hasModel: boolean;
  hasHighModel: boolean;
  runtimeDir: string;
  provider: string | null;
}

export interface KaraokeStartResult {
  jobId: number;
  stemKey: string;
  ready: boolean;
  cached: boolean;
  provider: string | null;
}

export interface KaraokeProgressEvent {
  jobId: number;
  stemKey: string;
  phase: "downloading" | "loading" | "separating" | "ready" | "cancelled" | "error";
  progress: number;
  message: string;
  provider: string | null;
}

export type ActiveRoute =
  | { kind: "discover" }
  | { kind: "daily" }
  | { kind: "fm" }
  | { kind: "local" }
  | { kind: "playlist"; id: number }
  | { kind: "artist"; id: number }
  | { kind: "album"; id: number }
  | { kind: "search"; keyword: string };
