use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub user_id: u64,
    pub nickname: String,
    pub avatar_url: String,
    pub vip_type: i64,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrKeyResponse {
    pub unikey: String,
    pub qr_svg: String,
    pub qr_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrCheckResponse {
    pub code: i64,
    pub message: String,
    pub nickname: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistBrief {
    pub id: u64,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumBrief {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: u64,
    pub name: String,
    pub artists: Vec<ArtistBrief>,
    pub album: AlbumBrief,
    pub duration_ms: u64,
    pub fee: i64,
    pub reason: Option<String>,
    #[serde(default = "default_track_source")]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_mid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_path: Option<String>,
    #[serde(default)]
    pub file_format: String,
    #[serde(default)]
    pub bit_depth: u32,
    #[serde(default)]
    pub sample_rate: u32,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<serde_json::Value>,
}

fn default_track_source() -> String {
    "ncm".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSummary {
    pub id: u64,
    pub name: String,
    pub cover_img_url: String,
    pub track_count: u64,
    pub play_count: u64,
    pub creator_id: u64,
    pub creator_name: String,
    pub subscribed: bool,
    pub description: Option<String>,
    pub special_type: i64,
    /// 创建时间（毫秒时间戳），前端用于歌单排序的兜底。
    #[serde(default)]
    pub create_time: i64,
    /// 最近更新时间（毫秒时间戳）：取 updateTime 与 trackUpdateTime 的较大值。
    #[serde(default)]
    pub update_time: i64,
    /// 用于增量缓存的稳定更新时间：specialType=100 的动态 trackUpdateTime
    /// 每次都变化，因此这类歌单只使用 updateTime。
    #[serde(default)]
    pub stable_update_time: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistDetail {
    pub id: u64,
    pub name: String,
    pub cover_img_url: String,
    pub description: String,
    pub creator_id: u64,
    pub creator_name: String,
    pub creator_avatar: String,
    pub track_count: u64,
    pub play_count: u64,
    pub subscribed: bool,
    /// Apple Music 独立“收藏”状态（与加入资料库区分）；其他平台为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorited: Option<bool>,
    #[serde(default)]
    pub special_type: i64,
    #[serde(default)]
    pub update_time: u64,
    pub tracks: Vec<Track>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongUrlData {
    pub id: u64,
    pub url: Option<String>,
    pub br: u64,
    pub size: u64,
    pub file_type: String,
    pub level: String,
    pub is_trial: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricData {
    pub lrc: String,
    pub tlyric: String,
    #[serde(default)]
    pub yrc: String,
    #[serde(default)]
    pub ytlrc: String,
    /// 逐行罗马音（与 `lrc` 时间轴对应的 LRC 文本）
    #[serde(default)]
    pub romalrc: String,
    /// QQ 音乐 QRC 逐字歌词（可能是十六进制加密串或明文 XML）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub qrc: String,
    /// Apple Music TTML 歌词（逐字或逐行 XML）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ttml: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub songs: Vec<Track>,
    pub artists: Vec<ArtistSummary>,
    #[serde(default)]
    pub albums: Vec<AlbumSummary>,
    pub playlists: Vec<PlaylistSummary>,
    pub total_songs: u64,
    pub total_artists: u64,
    #[serde(default)]
    pub total_albums: u64,
    pub total_playlists: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestSong {
    pub id: u64,
    pub name: String,
    pub artist_name: String,
    pub album_name: String,
    #[serde(default)]
    pub pic_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track: Option<Track>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestArtist {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestAlbum {
    pub id: u64,
    pub name: String,
    pub artist_name: String,
    pub pic_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestPlaylist {
    pub id: u64,
    pub name: String,
    pub cover_img_url: String,
    pub track_count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestResult {
    pub keywords: Vec<String>,
    pub songs: Vec<SearchSuggestSong>,
    pub artists: Vec<SearchSuggestArtist>,
    pub albums: Vec<SearchSuggestAlbum>,
    pub playlists: Vec<SearchSuggestPlaylist>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistSummary {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    pub aliases: Vec<String>,
    pub album_size: u64,
    pub music_size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSummary {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    pub publish_time: i64,
    pub size: u64,
    pub artist_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistDetail {
    pub id: u64,
    pub name: String,
    pub aliases: Vec<String>,
    pub pic_url: String,
    pub brief_desc: String,
    pub music_size: u64,
    pub album_size: u64,
    pub hot_songs: Vec<Track>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistAlbumsPage {
    pub total: u64,
    pub albums: Vec<AlbumSummary>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumDetail {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    pub artists: Vec<ArtistBrief>,
    pub publish_time: i64,
    pub company: String,
    pub description: String,
    pub tracks: Vec<Track>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayReportResult {
    pub accepted: bool,
    pub startplay_code: i64,
    pub play_code: i64,
    pub played_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenStats {
    pub total_duration_seconds: u64,
    pub week_duration_seconds: u64,
    pub today_duration_seconds: u64,
    pub listen_songs: u64,
    pub fetched_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NcmSubAlbum {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    pub artists: Vec<ArtistBrief>,
    pub size: u64,
    pub sub_time: i64,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub publish_time: Option<i64>,
    #[serde(default)]
    pub album_type: Option<String>,
    #[serde(default)]
    pub is_purchased: bool,
    #[serde(default)]
    pub is_subscribed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectedAlbumOrigin {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    pub artists: Vec<ArtistBrief>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistOriginRequest {
    pub id: u64,
    #[serde(default)]
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistOriginItem {
    pub id: u64,
    pub fingerprint: String,
    pub albums: Vec<CollectedAlbumOrigin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistOriginBatchResult {
    pub items: Vec<PlaylistOriginItem>,
    pub failed_ids: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NcmSubAlbumSyncResult {
    pub albums: Vec<NcmSubAlbum>,
    pub count: u64,
    pub paid_count: u64,
    pub head_id: u64,
    pub head_sub_time: i64,
    pub unchanged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmAccountInfo {
    pub profile: UserProfile,
    pub storefront: String,
    pub has_subscription: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmDrmStatus {
    pub supported: bool,
    pub key_system: String,
    pub widevine: bool,
    pub playready: bool,
    pub authorized: bool,
    pub storefront: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
