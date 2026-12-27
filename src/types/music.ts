import type {
  LyricLine as AmllLyricLine,
  LyricWord as AmllLyricWord,
} from "@applemusic-like-lyrics/core";

export type ThemeMode = "system" | "light" | "dark";
export type AccentColor =
  | "red"
  | "orange"
  | "green"
  | "teal"
  | "blue"
  | "indigo"
  | "purple"
  | "pink"
  | "silver";
export type AudioLevel = "standard" | "exhigh" | "lossless" | "hires";
export type CoverEnrichMode = "off" | "smart";
export type PlayMode = "order" | "shuffle" | "loop-one";
export type PlaySourceType =
  | "list"
  | "album"
  | "artist"
  | "dailySongRecommend"
  | "userfm";
export interface PlaySourceContext {
  type: PlaySourceType;
  id: number;
}
export type DynamicBgStyle = 1 | 2 | 3 | 4 | 5;
export type DynamicBgSpeed = 1 | 2 | 3;
export type StaticBgStyle = "normal" | "fullscreen";
export interface StaticBgAlbumOverride {
  /** 0..60 px blur; omitted means inherit the legacy global default. */
  blur?: number;
  /** 0..100 vertical crop position; omitted means centered (50). */
  positionY?: number;
}
export type ImmersiveMarginMode = "balanced" | "wide";
export type ImmersiveDockMode = "always-text" | "dynamic" | "icon-only";
export type PlaylistHeroStyle = "full" | "classic";
export type ArtistHeroStyle = "full" | "classic";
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
  mid?: string;
  source?: "ncm" | "qq" | "am";
}

export interface ArtistSummary {
  id: number;
  name: string;
  picUrl: string;
  aliases: string[];
  albumSize: number;
  musicSize: number;
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface AlbumBrief {
  id: number;
  name: string;
  picUrl: string;
  mid?: string;
  source?: "ncm" | "qq" | "am";
}

export type TrackSource = "ncm" | "local" | "qq" | "am";

export type SearchOriginSource = "ncm" | "qq" | "am";
export type SearchOriginTab =
  | "all"
  | "local"
  | "songs"
  | "artists"
  | "albums"
  | "playlists";

/**
 * Per-queue-entry source context recording where this specific track copy was
 * played or added from, so "定位到来源" can jump back even when the same song
 * appears multiple times in the queue from different origins.
 */
export type TrackOrigin =
  | {
      kind: "playlist";
      id: number;
      source?: "ncm" | "qq" | "am";
      mid?: string;
    }
  | {
      kind: "album";
      id: number;
      source?: "ncm" | "qq" | "am";
      mid?: string;
    }
  | { kind: "local-album"; key: string }
  | {
      kind: "artist";
      id: number;
      source?: "ncm" | "qq" | "am";
      mid?: string;
      artistQuery?: string;
    }
  | { kind: "daily" }
  | { kind: "local" }
  | { kind: "fm" }
  | {
      kind: "search";
      keyword: string;
      searchSource?: SearchOriginSource;
      searchTab?: SearchOriginTab;
    };

export interface LocateTrackRequest {
  nonce: number;
  origin: TrackOrigin;
  trackUid: string;
  trackId: number;
  trackName: string;
  shouldCenter: boolean;
}

export interface Track {
  id: number;
  name: string;
  artists: ArtistBrief[];
  album: AlbumBrief;
  durationMs: number;
  fee: number;
  reason?: string | null;
  source?: TrackSource;
  sourceId?: string | null;
  catalogId?: string | null;
  mediaMid?: string | null;
  localPath?: string | null;
  fileFormat?: string;
  bitDepth?: number;
  sampleRate?: number;
  sizeBytes?: number;
  /** Source context attached when queued/played (per queue instance, never mutated in place). */
  origin?: TrackOrigin | null;
}

export interface AmAccountInfo {
  profile: UserProfile;
  storefront: string;
  hasSubscription: boolean;
}

export interface AmDrmStatus {
  supported: boolean;
  keySystem: string;
  widevine: boolean;
  playready: boolean;
  authorized: boolean;
  storefront: string;
  error?: string | null;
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
  /** 适合作为缓存键的稳定更新时间；部分网易云特殊歌单的 trackUpdateTime 每次请求都会变。 */
  stableUpdateTime?: number;
  source?: "ncm" | "qq" | "am";
  mid?: string;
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
  /** Apple Music 独立“收藏”状态（与加入资料库区分） */
  favorited?: boolean;
  specialType: number;
  updateTime: number;
  tracks: Track[];
  source?: "ncm" | "qq" | "am";
  mid?: string;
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
  /** QQ 音乐 QRC 逐字歌词 */
  qrc?: string;
  /** Apple Music TTML 逐字/逐行歌词 */
  ttml?: string;
}

export type LyricWord = AmllLyricWord;
export type LyricLine = AmllLyricLine;

export interface SearchResult {
  songs: Track[];
  artists: ArtistSummary[];
  albums: AlbumSummary[];
  playlists: PlaylistSummary[];
  totalSongs: number;
  totalArtists: number;
  totalAlbums: number;
  totalPlaylists: number;
}

export interface SearchSuggestSong {
  id: number;
  name: string;
  artistName: string;
  albumName: string;
  picUrl: string;
  track?: Track | null;
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface SearchSuggestArtist {
  id: number;
  name: string;
  picUrl: string;
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface SearchSuggestAlbum {
  id: number;
  name: string;
  artistName: string;
  picUrl: string;
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface SearchSuggestPlaylist {
  id: number;
  name: string;
  coverImgUrl: string;
  trackCount: number;
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface SearchSuggestResult {
  keywords: string[];
  songs: SearchSuggestSong[];
  artists: SearchSuggestArtist[];
  albums: SearchSuggestAlbum[];
  playlists: SearchSuggestPlaylist[];
}

export interface AlbumSummary {
  id: number;
  name: string;
  picUrl: string;
  publishTime: number;
  size: number;
  artistName: string;
  source?: "ncm" | "qq" | "am";
  mid?: string;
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
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface ArtistAlbumsPage {
  total: number;
  albums: AlbumSummary[];
  hasMore: boolean;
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
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface AppSettings {
  theme: ThemeMode;
  accentColor: AccentColor;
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
  staticBgStyle: StaticBgStyle;
  staticBgScroll: boolean;
  staticBgBlur: boolean;
  /** 1 = original artwork, lower = dimmed (never fully black); 0.45..1 */
  staticBgBrightness: number;
  /** Hide the foreground album cover in the immersive player — applies to both
      dynamic and static backgrounds. Key kept for settings-file compatibility. */
  staticBgHideCover: boolean;
  /** Full-bleed cover mode only: anchor frameless track info + auto-hiding
      control pill in the bottom-left corner without a foreground cover card. */
  staticBgCompactControls: boolean;
  /** Full-bleed cover mode only: render only the active lyric line in the
      bottom-right corner instead of the full right-side lyrics column. */
  staticBgCornerLyrics: boolean;
  /** Save the immersive page's static cover effects (blur, position) per album
      instead of one shared style for every track. */
  perTrackImmersiveStyle: boolean;
  immersiveMarginMode: ImmersiveMarginMode;
  immersiveDockMode: ImmersiveDockMode;
  playlistHeroStyle: PlaylistHeroStyle;
  artistHeroStyle: ArtistHeroStyle;
  playlistSortMode: PlaylistSortMode;
  karaokeQuality: KaraokeQuality;
  karaokePreRenderNext: boolean;
  karaokeModelDir: string;
  coverEnrichMode: CoverEnrichMode;
}

export interface CoverOverrideEntry {
  albumId: number;
  coverUrl: string;
  source: string;
  kind: string;
  confidence: number;
  reason?: string | null;
  updatedAt: number;
}

export interface CoverCandidate {
  source: string;
  sourceLabel: string;
  coverUrl: string;
  previewUrl: string;
  albumName: string;
  artistName: string;
  resolution: string;
  score: number;
}

export interface CoverEnrichResult {
  albumId: number;
  status: string;
  coverUrl?: string | null;
  source?: string | null;
  reason?: string | null;
}

export interface CoverOverrideUpdatedEvent {
  albumId: number;
  coverUrl?: string | null;
  source?: string | null;
  kind?: string | null;
}

export interface TrackContextMenuState {
  x: number;
  y: number;
  track: Track;
  tracks?: Track[];
  trackIndex?: number;
  queueIndex?: number;
  /** True when opened from a queue / history row so "定位到来源" is offered even for history rows. */
  fromQueue?: boolean;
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
  sourceType?: PlaySourceType | null;
  sourceId?: number | null;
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

export interface LocalAlbumSummary {
  key: string;
  name: string;
  albumArtist: string;
  artists: ArtistBrief[];
  picUrl: string;
  year?: number | null;
  addedAt: number;
  trackCount: number;
  totalDurationMs: number;
  trackIds: number[];
  folderPath?: string | null;
  fileFormat: string;
}

export interface LocalLibrarySnapshot {
  root: string | null;
  scannedAt: number;
  tracks: Track[];
  albums?: LocalAlbumSummary[];
  totalBytes: number;
  skippedFiles: number;
}

export interface CollectedAlbumOrigin {
  id: number;
  name: string;
  picUrl: string;
  artists: ArtistBrief[];
}

export interface PlaylistOriginRequest {
  id: number;
  fingerprint: string;
}

export interface PlaylistOriginContribution {
  id: number;
  fingerprint: string;
  albums: CollectedAlbumOrigin[];
}

export interface PlaylistOriginBatchResult {
  items: PlaylistOriginContribution[];
  failedIds: number[];
}

export interface NcmSubAlbum {
  id: number;
  name: string;
  picUrl: string;
  artists: ArtistBrief[];
  size: number;
  subTime: number;
  aliases: string[];
  publishTime?: number | null;
  albumType?: string | null;
  isPurchased: boolean;
  isSubscribed: boolean;
}

export interface NcmSubAlbumSyncResult {
  albums: NcmSubAlbum[];
  count: number;
  paidCount: number;
  headId: number;
  headSubTime: number;
  unchanged: boolean;
}

export interface ManualWallAlbum {
  id: number;
  name: string;
  picUrl: string;
  artists: ArtistBrief[];
  size: number;
  addedAt: number;
  publishTime?: number | null;
  source?: "ncm" | "qq" | "am";
  mid?: string;
}

export interface AlbumMetaCacheEntry {
  publishTime?: number | null;
  albumType?: string | null;
  size?: number | null;
}

export interface AlbumColorCacheEntry {
  hue?: number | null;
  lightness: number;
  saturation: number;
}

export type AlbumWallSortBy =
  | "custom"
  | "added"
  | "title"
  | "artist"
  | "year"
  | "tracks"
  | "color";

export type AlbumWallSortDir = "asc" | "desc";

export type AlbumWallSourceFilter = "all" | "ncm" | "qq" | "am" | "local";

export interface AlbumWallState {
  schemaVersion?: number;
  showLocalAlbums: boolean;
  pickedLocalKeys: string[];
  customTitles: Record<string, string>;
  manualAlbums: ManualWallAlbum[];
  ncmSyncedAlbums: NcmSubAlbum[];
  ncmSyncedUserId?: number | null;
  ncmSyncCount?: number | null;
  ncmSyncPaidCount?: number | null;
  ncmSyncHeadId?: number | null;
  ncmSyncHeadSubTime?: number | null;
  ncmSyncedAt: number;
  hiddenKeys: string[];
  pinnedKeys: string[];
  customOrder: string[];
  metaCache: Record<string, AlbumMetaCacheEntry>;
  colorCache: Record<string, AlbumColorCacheEntry>;
  density: number;
  coverOnly: boolean;
  sortBy: AlbumWallSortBy;
  sortDir: AlbumWallSortDir;
  onlyCollectedAlbums: boolean;
}

export interface WallAlbumItem {
  /** Stable unique key: "ncm:<id>", "qq:<mid>", "am:<mid>", or "local:<hash>" */
  key: string;
  source: "ncm" | "qq" | "am" | "local";
  ncmId?: number;
  qqMid?: string;
  amMid?: string;
  localKey?: string;
  name: string;
  originalName: string;
  artists: ArtistBrief[];
  artistText: string;
  picUrl: string;
  trackCount: number;
  addedAt: number;
  year: number | null;
  publishTime: number | null;
  aliases: string[];
  pinned: boolean;
  isManual: boolean;
  isNcmSubscribed: boolean;
  isPurchased: boolean;
  folderPath?: string | null;
  fileFormat?: string;
}

export interface ExportCoverResult {
  path: string;
  fileName: string;
}

export interface AlbumContextMenuState {
  x: number;
  y: number;
  key: string;
  source: "ncm" | "qq" | "am" | "local";
  ncmId?: number;
  qqMid?: string;
  amMid?: string;
  localKey?: string;
  name: string;
  originalName?: string;
  artists: ArtistBrief[];
  picUrl: string;
  size: number;
  publishTime?: number | null;
  folderPath?: string | null;
  /** Where the menu was triggered: on the wall, outside (e.g. ArtistView), or the album page cover */
  surface: "wall" | "catalog" | "cover";
  hold?: boolean;
  /** Optional trigger button element so clicking the same button again closes the menu. */
  triggerEl?: HTMLElement | null;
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
  | { kind: "albums" }
  | { kind: "local" }
  | { kind: "playlist"; id: number; source?: "ncm" | "qq" | "am"; mid?: string }
  | { kind: "artist"; id: number; source?: "ncm" | "qq" | "am"; mid?: string }
  | { kind: "album"; id: number; source?: "ncm" | "qq" | "am"; mid?: string }
  | { kind: "local-album"; key: string }
  | { kind: "search"; keyword: string };
