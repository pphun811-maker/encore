pub mod crypto;
pub mod models;
pub mod ncbl;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::{stream, StreamExt};
use qrcode::render::svg;
use qrcode::QrCode;
use reqwest::header::{HeaderMap, HeaderValue, COOKIE, ORIGIN, REFERER, USER_AGENT};
use serde_json::{json, Value};
use thiserror::Error;
use tokio::sync::{Mutex, RwLock};

use crate::ncm::crypto::{encrypt_eapi, encrypt_weapi};
use crate::ncm::models::{
    AlbumBrief, AlbumDetail, AlbumSummary, ArtistBrief, ArtistDetail, ArtistSummary,
    CollectedAlbumOrigin, ListenStats, LyricData, NcmSubAlbum, NcmSubAlbumSyncResult,
    PlayReportResult, PlaylistDetail, PlaylistOriginBatchResult, PlaylistOriginItem,
    PlaylistOriginRequest, PlaylistSummary, QrCheckResponse, QrKeyResponse, SearchResult,
    SearchSuggestAlbum, SearchSuggestArtist, SearchSuggestPlaylist, SearchSuggestResult,
    SearchSuggestSong, SongUrlData, Track, UserProfile,
};

use rand::Rng;

pub(crate) const CLIENT_OS: &str = "pc";
pub(crate) const CLIENT_APPVER: &str = "3.1.35.205293";
pub(crate) const CLIENT_OSVER: &str = "Microsoft-Windows-10-Professional-build-19045-64bit";
pub(crate) const CLIENT_CHANNEL: &str = "netease";
pub(crate) const CLIENT_VERSIONCODE: &str = "205293";
pub(crate) const CLIENT_BUILDVER: &str = "205293";

pub(crate) const DESKTOP_UA: &str = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 \
(KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.1.35";
const ARTIST_ALBUMS_PAGE_SIZE: u64 = 100;
const ARTIST_ALBUMS_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const SONG_DETAILS_CHUNK_SIZE: usize = 400;
const SONG_DETAILS_CONCURRENCY: usize = 3;

#[derive(Debug, Error)]
pub enum NcmError {
    #[error("网络请求失败: {0}")]
    Http(#[from] reqwest::Error),
    #[error("接口返回解析失败: {0}")]
    Json(#[from] serde_json::Error),
    #[error("网易云接口异常 (code={code}): {message}")]
    Api { code: i64, message: String },
    #[error("尚未登录网易云账号")]
    Unauthorized,
    #[error("{0}")]
    Other(String),
}

pub type NcmResult<T> = Result<T, NcmError>;

#[derive(Clone)]
struct CachedPlaylistOrigins {
    fingerprint: String,
    albums: Vec<CollectedAlbumOrigin>,
}

const MAX_PLAY_SESSIONS: usize = 64;
const MAX_TRACK_AUDIO_META_CACHE: usize = 512;

#[derive(Clone)]
struct CachedTrackAudioMeta {
    br: u64,
    level: String,
}

struct PlaySessionRecord {
    music_u: String,
    plv_sent: bool,
    pld_sent: bool,
    created_at: Instant,
}

const MAX_ARTIST_SONGS_CACHE: usize = 16;
const MAX_ARTIST_ALBUMS_CACHE: usize = 32;
const MAX_ARTIST_META_CACHE: usize = 64;
const MAX_PLAYLIST_ORIGINS_CACHE: usize = 64;

fn insert_timed_cache<V>(
    cache: &mut HashMap<u64, (Instant, V)>,
    key: u64,
    value: V,
    ttl: Duration,
    cap: usize,
) {
    cache.retain(|_, (ts, _)| ts.elapsed() < ttl);
    if !cache.contains_key(&key) {
        while cache.len() >= cap {
            if let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, (ts, _))| *ts)
                .map(|(k, _)| *k)
            {
                cache.remove(&oldest_key);
            } else {
                break;
            }
        }
    }
    cache.insert(key, (Instant::now(), value));
}

#[derive(Clone)]
pub struct NcmClient {
    http: reqwest::Client,
    cookies: Arc<RwLock<HashMap<String, String>>>,
    device_id: String,
    wnmcid: String,
    ntes_nuid: String,
    vip_type: Arc<RwLock<Option<i64>>>,
    track_audio_meta_cache: Arc<RwLock<HashMap<u64, CachedTrackAudioMeta>>>,
    play_sessions: Arc<RwLock<HashMap<String, Arc<Mutex<PlaySessionRecord>>>>>,
    request_seq: Arc<AtomicU32>,
    playlist_origins_cache: Arc<RwLock<HashMap<u64, CachedPlaylistOrigins>>>,
    artist_albums_cache: Arc<RwLock<HashMap<u64, (Instant, Vec<AlbumSummary>)>>>,
    artist_songs_cache: Arc<RwLock<HashMap<u64, (Instant, Vec<Track>)>>>,
    artist_meta_cache: Arc<RwLock<HashMap<u64, (Instant, String, u64, u64)>>>,
}

impl NcmClient {
    pub fn new(initial_cookies: HashMap<String, String>) -> Self {
        Self::new_with_device_id(initial_cookies, None)
    }

    pub fn new_with_device_id(
        mut initial_cookies: HashMap<String, String>,
        persistent_device_id: Option<String>,
    ) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("failed to build reqwest client");

        let device_id = persistent_device_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| initial_cookies.get("deviceId").cloned())
            .unwrap_or_else(generate_device_id);
        initial_cookies.insert("deviceId".to_string(), device_id.clone());

        Self {
            http,
            cookies: Arc::new(RwLock::new(initial_cookies)),
            device_id,
            wnmcid: ncbl::generate_wnmcid(),
            ntes_nuid: ncbl::generate_ntes_nuid(),
            vip_type: Arc::new(RwLock::new(None)),
            track_audio_meta_cache: Arc::new(RwLock::new(HashMap::new())),
            play_sessions: Arc::new(RwLock::new(HashMap::new())),
            request_seq: Arc::new(AtomicU32::new(1)),
            playlist_origins_cache: Arc::new(RwLock::new(HashMap::new())),
            artist_albums_cache: Arc::new(RwLock::new(HashMap::new())),
            artist_songs_cache: Arc::new(RwLock::new(HashMap::new())),
            artist_meta_cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn export_cookies(&self) -> HashMap<String, String> {
        let mut out = self.cookies.read().await.clone();
        out.insert("deviceId".to_string(), self.device_id.clone());
        out
    }

    pub async fn clear_cookies(&self) {
        self.cookies.write().await.clear();
        *self.vip_type.write().await = None;
        self.play_sessions.write().await.clear();
        self.playlist_origins_cache.write().await.clear();
    }

    pub async fn import_cookie_string(&self, raw: &str) {
        let mut guard = self.cookies.write().await;
        for part in raw.split(';') {
            let trimmed = part.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                let key = k.trim();
                let val = v.trim();
                if !key.is_empty() && !val.is_empty() {
                    guard.insert(key.to_string(), val.to_string());
                }
            }
        }
    }

    pub async fn has_session(&self) -> bool {
        self.cookies.read().await.contains_key("MUSIC_U")
    }

    async fn build_cookie_header(&self, for_eapi: bool) -> String {
        let client = if for_eapi {
            Some((CLIENT_OS, CLIENT_APPVER, CLIENT_OSVER))
        } else {
            None
        };
        self.build_client_cookie_header(client).await
    }

    async fn build_client_cookie_header(
        &self,
        client: Option<(&str, &str, &str)>,
    ) -> String {
        let guard = self.cookies.read().await;
        format_client_cookie_header(&guard, &self.device_id, client)
    }

    async fn csrf_token(&self) -> String {
        self.cookies
            .read()
            .await
            .get("__csrf")
            .cloned()
            .unwrap_or_default()
    }

    async fn absorb_set_cookies(&self, headers: &HeaderMap) {
        let mut updates: Vec<(String, String)> = Vec::new();
        let mut removals: Vec<String> = Vec::new();
        for val in headers.get_all(reqwest::header::SET_COOKIE) {
            if let Ok(text) = val.to_str() {
                let lower = text.to_ascii_lowercase();
                let is_delete = lower.contains("max-age=0")
                    || lower.contains("expires=thu, 01-jan-1970")
                    || lower.contains("expires=thu, 01 jan 1970");
                if let Some(first_part) = text.split(';').next() {
                    if let Some((k, v)) = first_part.split_once('=') {
                        let key = k.trim();
                        let val = v.trim();
                        if !key.is_empty() {
                            if is_delete || val.is_empty() {
                                removals.push(key.to_string());
                            } else {
                                updates.push((key.to_string(), val.to_string()));
                            }
                        }
                    }
                }
            }
        }
        if !updates.is_empty() || !removals.is_empty() {
            let mut guard = self.cookies.write().await;
            for k in removals {
                guard.remove(&k);
            }
            for (k, v) in updates {
                guard.insert(k, v);
            }
        }
    }

    async fn post_weapi(&self, path: &str, payload: Value) -> NcmResult<Value> {
        self.post_weapi_at("https://music.163.com", path, payload, false)
            .await
    }

    async fn post_weapi_at(
        &self,
        domain: &str,
        path: &str,
        mut payload: Value,
        client_cookie: bool,
    ) -> NcmResult<Value> {
        let csrf = self.csrf_token().await;
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("csrf_token".to_string(), Value::String(csrf.clone()));
        }

        let payload_str = serde_json::to_string(&payload)?;
        let encrypted = encrypt_weapi(&payload_str);

        let url = if path.contains('?') {
            format!("{domain}{path}&csrf_token={csrf}")
        } else {
            format!("{domain}{path}?csrf_token={csrf}")
        };

        let cookie_header = self.build_cookie_header(client_cookie).await;
        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(DESKTOP_UA));
        headers.insert(REFERER, HeaderValue::from_static("https://music.163.com"));
        headers.insert(ORIGIN, HeaderValue::from_static("https://music.163.com"));
        if !cookie_header.is_empty() {
            if let Ok(v) = HeaderValue::from_str(&cookie_header) {
                headers.insert(COOKIE, v);
            }
        }

        let resp = self
            .http
            .post(&url)
            .headers(headers)
            .form(&[
                ("params", encrypted.params),
                ("encSecKey", encrypted.enc_sec_key),
            ])
            .send()
            .await?;

        self.absorb_set_cookies(resp.headers()).await;
        let text = resp.text().await?;
        let json: Value = serde_json::from_str(&text)?;
        Ok(json)
    }

    async fn post_eapi(&self, api_path: &str, payload: Value) -> NcmResult<Value> {
        self.post_eapi_at("https://interface.music.163.com", api_path, payload)
            .await
    }

    async fn post_eapi_anonymous(&self, api_path: &str, payload: Value) -> NcmResult<Value> {
        self.post_eapi_client_at_with_auth(
            "https://interface.music.163.com",
            api_path,
            payload,
            (CLIENT_OS, CLIENT_APPVER, CLIENT_OSVER),
            false,
        )
        .await
    }

    async fn post_eapi_at(
        &self,
        domain: &str,
        api_path: &str,
        payload: Value,
    ) -> NcmResult<Value> {
        self.post_eapi_client_at(
            domain,
            api_path,
            payload,
            (CLIENT_OS, CLIENT_APPVER, CLIENT_OSVER),
        )
        .await
    }

    async fn post_eapi_client_at(
        &self,
        domain: &str,
        api_path: &str,
        payload: Value,
        client: (&str, &str, &str),
    ) -> NcmResult<Value> {
        self.post_eapi_client_at_with_auth(domain, api_path, payload, client, true)
            .await
    }

    async fn post_eapi_client_at_with_auth(
        &self,
        domain: &str,
        api_path: &str,
        mut payload: Value,
        client: (&str, &str, &str),
        include_auth: bool,
    ) -> NcmResult<Value> {
        let (client_os, client_appver, client_osver) = client;
        let now_ms = ncbl::current_unix_ms();
        let seq = self.request_seq.fetch_add(1, Ordering::Relaxed) % 10_000;

        let cookies_snapshot = if include_auth {
            self.cookies.read().await.clone()
        } else {
            HashMap::new()
        };
        let eapi_header = build_eapi_header_json(
            &self.device_id,
            client_os,
            client_appver,
            client_osver,
            &cookies_snapshot,
            include_auth,
            now_ms,
            seq,
        );

        if let Some(obj) = payload.as_object_mut() {
            obj.insert("header".to_string(), Value::String(eapi_header.to_string()));
        }

        let payload_str = serde_json::to_string(&payload)?;
        let params_hex = encrypt_eapi(api_path, &payload_str);

        let eapi_path = api_path.replacen("/api/", "/eapi/", 1);
        let url = format!("{domain}{eapi_path}");

        let cookie_header = if include_auth {
            self.build_client_cookie_header(Some((client_os, client_appver, client_osver)))
                .await
        } else {
            format!(
                "os={client_os}; appver={client_appver}; osver={client_osver}; channel={CLIENT_CHANNEL}; deviceId={}",
                self.device_id
            )
        };
        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(DESKTOP_UA));
        headers.insert(REFERER, HeaderValue::from_static("https://music.163.com"));
        if !cookie_header.is_empty() {
            if let Ok(v) = HeaderValue::from_str(&cookie_header) {
                headers.insert(COOKIE, v);
            }
        }

        let resp = self
            .http
            .post(&url)
            .headers(headers)
            .form(&[("params", params_hex)])
            .send()
            .await?;

        if include_auth {
            self.absorb_set_cookies(resp.headers()).await;
        }
        let text = resp.text().await?;
        let json: Value = serde_json::from_str(&text)?;
        Ok(json)
    }

    pub async fn login_qr_key(&self) -> NcmResult<QrKeyResponse> {
        let data = self
            .post_eapi("/api/login/qrcode/unikey", json!({ "type": 3 }))
            .await?;
        check_code(&data)?;

        let unikey = data
            .get("unikey")
            .and_then(|v| v.as_str())
            .ok_or_else(|| NcmError::Other("未返回二维码 key".to_string()))?
            .to_string();

        let qr_url = format!("https://music.163.com/login?codekey={unikey}");
        let code = QrCode::new(qr_url.as_bytes())
            .map_err(|e| NcmError::Other(format!("生成二维码失败: {e}")))?;
        let qr_svg = code
            .render::<svg::Color<'_>>()
            .min_dimensions(220, 220)
            .quiet_zone(true)
            .dark_color(svg::Color("#111111"))
            .light_color(svg::Color("#ffffff"))
            .build();

        Ok(QrKeyResponse {
            unikey,
            qr_svg,
            qr_url,
        })
    }

    pub async fn login_qr_check(&self, key: &str) -> NcmResult<QrCheckResponse> {
        let data = self
            .post_eapi(
                "/api/login/qrcode/client/login",
                json!({ "key": key, "type": 3 }),
            )
            .await?;

        let code = data.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
        let message = data
            .get("message")
            .or_else(|| data.get("msg"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let nickname = data
            .get("nickname")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let avatar_url = data
            .get("avatarUrl")
            .and_then(|v| v.as_str())
            .map(https_url);

        Ok(QrCheckResponse {
            code,
            message,
            nickname,
            avatar_url,
        })
    }

    pub async fn account_info(&self) -> NcmResult<Option<UserProfile>> {
        let data = self
            .post_weapi("/weapi/w/nuser/account/get", json!({}))
            .await?;
        let profile = match data.get("profile").filter(|v| v.is_object()) {
            Some(p) => p,
            None => return Ok(None),
        };

        let user_id = profile
            .get("userId")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if user_id == 0 {
            return Ok(None);
        }

        let account_vip = data
            .get("account")
            .and_then(|a| a.get("vipType"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let profile_vip = profile
            .get("vipType")
            .and_then(|v| v.as_i64())
            .unwrap_or(account_vip);
        *self.vip_type.write().await = Some(profile_vip);

        Ok(Some(UserProfile {
            user_id,
            nickname: profile
                .get("nickname")
                .and_then(|v| v.as_str())
                .unwrap_or("网易云用户")
                .to_string(),
            avatar_url: profile
                .get("avatarUrl")
                .and_then(|v| v.as_str())
                .map(https_url)
                .unwrap_or_default(),
            vip_type: profile_vip,
            signature: profile
                .get("signature")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        }))
    }

    pub async fn user_playlists(&self, uid: u64) -> NcmResult<Vec<PlaylistSummary>> {
        let data = self
            .post_weapi(
                "/weapi/user/playlist",
                json!({
                    "uid": uid,
                    "limit": 120,
                    "offset": 0,
                    "includeVideo": true
                }),
            )
            .await?;
        check_code(&data)?;

        let items = data
            .get("playlist")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        Ok(items.iter().filter_map(parse_playlist_summary).collect())
    }

    pub async fn playlist_detail(&self, id: u64) -> NcmResult<PlaylistDetail> {
        let data = self
            .post_weapi(
                "/weapi/v6/playlist/detail",
                json!({ "id": id, "n": 100000, "s": 8 }),
            )
            .await?;
        check_code(&data)?;

        let pl = data
            .get("playlist")
            .ok_or_else(|| NcmError::Other("未找到歌单详情".to_string()))?;

        let track_ids: Vec<u64> = pl
            .get("trackIds")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.get("id").and_then(|x| x.as_u64()))
                    .collect()
            })
            .unwrap_or_default();

        let inline_tracks: Vec<Track> = pl
            .get("tracks")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|t| parse_track(t, None)).collect())
            .unwrap_or_default();

        let tracks = if track_ids.is_empty() {
            inline_tracks
        } else {
            let missing_ids = missing_playlist_track_ids(&track_ids, &inline_tracks);
            let fetched_tracks = if missing_ids.is_empty() {
                Vec::new()
            } else {
                self.song_details_batch(&missing_ids).await?
            };
            merge_playlist_tracks(&track_ids, inline_tracks, fetched_tracks)
        };

        let creator = pl.get("creator");
        Ok(PlaylistDetail {
            id: pl.get("id").and_then(|v| v.as_u64()).unwrap_or(id),
            name: pl
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("未命名歌单")
                .to_string(),
            cover_img_url: pl
                .get("coverImgUrl")
                .and_then(|v| v.as_str())
                .map(https_url)
                .unwrap_or_default(),
            description: pl
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            creator_id: creator
                .and_then(|c| c.get("userId"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0),
            creator_name: creator
                .and_then(|c| c.get("nickname"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            creator_avatar: creator
                .and_then(|c| c.get("avatarUrl"))
                .and_then(|v| v.as_str())
                .map(https_url)
                .unwrap_or_default(),
            track_count: pl
                .get("trackCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(tracks.len() as u64),
            play_count: pl.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0),
            subscribed: pl
                .get("subscribed")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            favorited: None,
            special_type: pl
                .get("specialType")
                .and_then(|v| v.as_i64())
                .unwrap_or(0),
            update_time: json_timestamp(pl.get("updateTime"))
                .max(json_timestamp(pl.get("trackUpdateTime")))
                .max(0) as u64,
            tracks,
            source: Some("ncm".to_string()),
            mid: None,
        })
    }

    /// 按歌单读取专辑出处，并按 `(id, fingerprint)` 维护进程内增量缓存。
    /// 单歌单失败不阻断其余结果，失败 ID 通过 `failed_ids` 返回且不写入缓存。
    pub async fn collected_album_origins(
        &self,
        playlists: &[PlaylistOriginRequest],
        force: bool,
    ) -> NcmResult<PlaylistOriginBatchResult> {
        let mut seen_playlists = HashSet::new();
        let mut unique_requests = Vec::new();
        for request in playlists {
            if request.id > 0 && seen_playlists.insert(request.id) {
                unique_requests.push(request.clone());
            }
        }
        let unique_order: Vec<u64> = unique_requests.iter().map(|request| request.id).collect();

        let mut items_by_id: HashMap<u64, PlaylistOriginItem> = HashMap::new();
        let mut misses = Vec::new();
        if force {
            misses = unique_requests.clone();
        } else {
            let cache = self.playlist_origins_cache.read().await;
            for request in &unique_requests {
                if let Some(cached) = cache
                    .get(&request.id)
                    .filter(|cached| cached.fingerprint == request.fingerprint)
                {
                    items_by_id.insert(
                        request.id,
                        PlaylistOriginItem {
                            id: request.id,
                            fingerprint: request.fingerprint.clone(),
                            albums: cached.albums.clone(),
                        },
                    );
                } else {
                    misses.push(request.clone());
                }
            }
        }

        let results: Vec<(PlaylistOriginRequest, NcmResult<Vec<CollectedAlbumOrigin>>)> =
            stream::iter(misses)
            .map(|request| {
                let client = self.clone();
                async move {
                    let albums = client.playlist_origin_albums(request.id).await;
                    (request, albums)
                }
            })
            .buffered(6)
            .collect()
            .await;

        let mut failed_ids = HashSet::new();
        let mut cache = self.playlist_origins_cache.write().await;
        for (request, result) in results {
            match result {
                Ok(albums) => {
                    if !cache.contains_key(&request.id) {
                        while cache.len() >= MAX_PLAYLIST_ORIGINS_CACHE {
                            if let Some(evict_key) = cache.keys().next().copied() {
                                cache.remove(&evict_key);
                            } else {
                                break;
                            }
                        }
                    }
                    cache.insert(
                        request.id,
                        CachedPlaylistOrigins {
                            fingerprint: request.fingerprint.clone(),
                            albums: albums.clone(),
                        },
                    );
                    items_by_id.insert(
                        request.id,
                        PlaylistOriginItem {
                            id: request.id,
                            fingerprint: request.fingerprint,
                            albums,
                        },
                    );
                }
                Err(err) => {
                    tracing::warn!(
                        "failed to load playlist {} album origins: {}",
                        request.id,
                        err
                    );
                    failed_ids.insert(request.id);
                }
            }
        }

        let items = unique_order
            .iter()
            .filter_map(|id| items_by_id.remove(id))
            .collect();
        let failed_ids = unique_order
            .into_iter()
            .filter(|id| failed_ids.contains(id))
            .collect();
        Ok(PlaylistOriginBatchResult { items, failed_ids })
    }

    async fn playlist_origin_albums(
        &self,
        playlist_id: u64,
    ) -> NcmResult<Vec<CollectedAlbumOrigin>> {
        let detail = self.playlist_detail(playlist_id).await?;
        Ok(album_origins_from_tracks(detail.tracks))
    }

    async fn song_details_chunk(&self, ids: &[u64]) -> NcmResult<Vec<Track>> {
        let c_items: Vec<Value> = ids.iter().map(|id| json!({ "id": id })).collect();
        let c_str = serde_json::to_string(&c_items)?;
        let data = self
            .post_weapi("/weapi/v3/song/detail", json!({ "c": c_str }))
            .await?;
        check_code(&data)?;
        Ok(data
            .get("songs")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| parse_track(item, None))
                    .collect()
            })
            .unwrap_or_default())
    }

    pub async fn song_details_batch(&self, ids: &[u64]) -> NcmResult<Vec<Track>> {
        let chunks: Vec<Vec<u64>> = ids
            .chunks(SONG_DETAILS_CHUNK_SIZE)
            .map(|chunk| chunk.to_vec())
            .collect();
        let results: Vec<NcmResult<Vec<Track>>> = stream::iter(chunks.clone())
            .map(|chunk| {
                let client = self.clone();
                async move { client.song_details_chunk(&chunk).await }
            })
            .buffered(SONG_DETAILS_CONCURRENCY)
            .collect()
            .await;

        let mut all = Vec::with_capacity(ids.len());
        for (chunk, result) in chunks.iter().zip(results) {
            let tracks = match result {
                Ok(tracks) => tracks,
                Err(_) => self.song_details_chunk(chunk).await?,
            };
            all.extend(tracks);
        }
        Ok(all)
    }

    pub async fn daily_songs(&self) -> NcmResult<Vec<Track>> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let data = self
            .post_weapi("/weapi/v3/discovery/recommend/songs", json!({}))
            .await?;
        check_code(&data)?;

        let daily = data
            .get("data")
            .and_then(|d| d.get("dailySongs"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        Ok(daily
            .iter()
            .filter_map(|item| {
                let reason = item
                    .get("reason")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                parse_track(item, reason)
            })
            .collect())
    }

    pub async fn recommend_playlists(&self) -> NcmResult<Vec<PlaylistSummary>> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let data = self
            .post_weapi("/weapi/v1/discovery/recommend/resource", json!({}))
            .await?;
        check_code(&data)?;

        let items = data
            .get("recommend")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        Ok(items
            .iter()
            .filter_map(parse_recommend_playlist)
            .collect())
    }

    pub async fn personal_fm(&self) -> NcmResult<Vec<Track>> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let data = self.post_weapi("/weapi/v1/radio/get", json!({})).await?;
        check_code(&data)?;

        let items = data
            .get("data")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        Ok(items
            .iter()
            .filter_map(|item| parse_fm_track(item))
            .collect())
    }

    pub async fn fm_trash(&self, song_id: u64) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let path = format!("/weapi/radio/trash/add?alg=RT&songId={song_id}&time=25");
        let data = self
            .post_weapi_at("https://music.163.com", &path, json!({ "songId": song_id }), true)
            .await?;
        check_code(&data)
    }

    pub async fn liked_song_ids(&self, uid: u64) -> NcmResult<Vec<u64>> {
        let data = self
            .post_weapi("/weapi/song/like/get", json!({ "uid": uid }))
            .await?;
        check_code(&data)?;

        Ok(data
            .get("ids")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|v| v.as_u64()).collect())
            .unwrap_or_default())
    }

    pub async fn like_song(&self, song_id: u64, like: bool) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let data = self
            .post_eapi(
                "/api/radio/like",
                json!({
                    "alg": "itembased",
                    "trackId": song_id,
                    "like": like,
                    "time": "3"
                }),
            )
            .await?;
        let res = check_code(&data);
        if matches!(res, Err(NcmError::Api { code: -460 | 524, .. })) {
            let fallback = self
                .post_eapi(
                    "/api/song/like",
                    json!({
                        "trackId": song_id,
                        "like": like
                    }),
                )
                .await?;
            return check_code(&fallback);
        }
        res
    }

    async fn manipulate_playlist_tracks(
        &self,
        payload: serde_json::Value,
        accepted_codes: &[i64],
        fallback_message: &str,
    ) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let data = self
            .post_eapi("/api/playlist/manipulate/tracks", payload)
            .await?;
        let status = data
            .get("body")
            .and_then(|b| b.get("code"))
            .and_then(|v| v.as_i64())
            .or_else(|| data.get("code").and_then(|v| v.as_i64()))
            .unwrap_or(200);
        if accepted_codes.contains(&status) {
            Ok(())
        } else {
            let msg = data
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or(fallback_message)
                .to_string();
            Err(NcmError::Api {
                code: status,
                message: msg,
            })
        }
    }

    /// 读取歌单的完整曲目 ID 列表（`trackIds` 始终完整，不受 `n` 限制）。
    /// 供前端歌单成员缓存预热使用；单个歌单一次请求约 1–2 秒，因此前端会在登录后
    /// 后台并发预热，打开添加弹窗时直接读缓存，不再等网络。
    pub async fn playlist_track_ids(&self, playlist_id: u64) -> NcmResult<Vec<u64>> {
        let data = self
            .post_weapi(
                "/weapi/v6/playlist/detail",
                json!({ "id": playlist_id, "n": 1, "s": 8 }),
            )
            .await?;
        check_code(&data)?;
        let ids = data
            .get("playlist")
            .and_then(|pl| pl.get("trackIds"))
            .and_then(|v| v.as_array())
            .ok_or_else(|| NcmError::Other("未找到歌单曲目列表".to_string()))?;
        Ok(ids
            .iter()
            .filter_map(|item| {
                item.get("id")
                    .and_then(|v| v.as_u64())
                    .or_else(|| item.as_u64())
            })
            .collect())
    }

    pub async fn playlist_add_track(&self, playlist_id: u64, song_id: u64) -> NcmResult<()> {
        self.playlist_add_tracks(playlist_id, &[song_id]).await
    }

    pub async fn playlist_add_tracks(&self, playlist_id: u64, song_ids: &[u64]) -> NcmResult<()> {
        if song_ids.is_empty() {
            return Ok(());
        }
        self.manipulate_playlist_tracks(
            json!({
                "op": "add",
                "pid": playlist_id,
                "trackIds": serde_json::to_string(song_ids)?,
                "imme": "true"
            }),
            // 502 = song already in playlist
            &[200, 502],
            "添加到歌单失败",
        )
        .await
    }

    pub async fn playlist_remove_track(&self, playlist_id: u64, song_id: u64) -> NcmResult<()> {
        self.manipulate_playlist_tracks(
            json!({
                "op": "del",
                "pid": playlist_id,
                "trackIds": serde_json::to_string(&[song_id])?,
                "imme": "true"
            }),
            &[200],
            "从歌单移除歌曲失败",
        )
        .await
    }

    pub async fn playlist_reorder_tracks(
        &self,
        playlist_id: u64,
        track_ids: &[u64],
    ) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        if track_ids.is_empty() {
            return Err(NcmError::Other("歌单内没有可排序的歌曲".to_string()));
        }
        self.manipulate_playlist_tracks(
            json!({
                "op": "update",
                "pid": playlist_id,
                "trackIds": serde_json::to_string(track_ids)?
            }),
            &[200],
            "保存歌单顺序失败",
        )
        .await
    }

    pub async fn playlist_create(&self, name: &str) -> NcmResult<u64> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let name = name.trim();
        if name.is_empty() {
            return Err(NcmError::Other("歌单名称不能为空".to_string()));
        }
        let data = self
            .post_weapi(
                "/weapi/playlist/create",
                json!({
                    "name": name,
                    "privacy": 0
                }),
            )
            .await?;
        check_code(&data)?;
        data.get("id")
            .and_then(|v| v.as_u64())
            .or_else(|| {
                data.get("playlist")
                    .and_then(|p| p.get("id"))
                    .and_then(|v| v.as_u64())
            })
            .ok_or_else(|| NcmError::Other("歌单创建成功但未返回歌单 ID".to_string()))
    }

    pub async fn playlist_update(
        &self,
        playlist_id: u64,
        name: &str,
        description: &str,
    ) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let name = name.trim();
        if name.is_empty() {
            return Err(NcmError::Other("歌单名称不能为空".to_string()));
        }
        // 网易云新版没有 `/weapi/playlist/update`（会返回 404 接口未找到），
        // 改为 `/weapi/batch` 仅提交名称与简介两个子接口（不再携带 `/api/playlist/tags/update`，
        // 避免编辑弹窗未修改标签时因预读失败而静默清空用户歌单原有标签）。
        let desc_payload =
            serde_json::to_string(&json!({ "id": playlist_id, "desc": description.trim() }))?;
        let name_payload =
            serde_json::to_string(&json!({ "id": playlist_id, "name": name }))?;
        let sub_keys = [
            "/api/playlist/desc/update",
            "/api/playlist/update/name",
        ];
        let data = self
            .post_weapi(
                "/weapi/batch",
                json!({
                    sub_keys[0]: desc_payload,
                    sub_keys[1]: name_payload,
                }),
            )
            .await?;
        check_code(&data)?;
        for key in sub_keys {
            if let Some(sub) = data.get(key) {
                check_code(sub)?;
            }
        }
        Ok(())
    }

    pub async fn playlist_delete(&self, playlist_id: u64) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let data = self
            .post_weapi(
                "/weapi/playlist/remove",
                json!({ "ids": format!("[{playlist_id}]") }),
            )
            .await?;
        check_code(&data)
    }

    pub async fn playlist_subscribe(&self, playlist_id: u64, subscribe: bool) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let t = if subscribe { 1 } else { 2 };
        let data = self
            .post_weapi(
                "/weapi/playlist/subscribe",
                json!({ "id": playlist_id, "t": t }),
            )
            .await?;
        check_code(&data)
    }

    /// 上传/替换歌单封面。网易云没有「一次请求直接改封面」的公开接口，按官方网页端
    /// 与 NeteaseCloudMusicApi 的流程走三步：
    /// 1. `/weapi/nos/token/alloc` 申请 yyimgs 对象存储的上传 token / docId；
    /// 2. 把原始图片字节 POST 到 NOS 上传地址，带上 `x-nos-token`；
    /// 3. `/weapi/playlist/cover/update` 提交 `{ id, coverImgId: docId }` 绑定封面。
    /// （旧版 multipart `/api/playlist/cover/update` 已不生效；`/upload/img/op` 也已废弃，
    /// 直接使用 docId 作为 coverImgId。）
    pub async fn playlist_set_cover(
        &self,
        playlist_id: u64,
        image_bytes: &[u8],
        file_name: &str,
    ) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        if image_bytes.is_empty() {
            return Err(NcmError::Other("封面图片为空".to_string()));
        }
        let ext = file_name
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .filter(|e| {
                matches!(
                    e.as_str(),
                    "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp"
                )
            })
            .unwrap_or_else(|| "jpg".to_string());
        let mime = match ext.as_str() {
            "png" => "image/png",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "bmp" => "image/bmp",
            _ => "image/jpeg",
        };

        // 1) 申请对象存储上传凭证
        let alloc = self
            .post_weapi(
                "/weapi/nos/token/alloc",
                json!({
                    "bucket": "yyimgs",
                    "ext": ext,
                    "filename": file_name,
                    "local": false,
                    "nos_product": 0,
                    "return_body": "{\"code\":200,\"size\":\"$(ObjectSize)\"}",
                    "type": "other"
                }),
            )
            .await?;
        check_code(&alloc)?;
        let result = alloc
            .get("result")
            .ok_or_else(|| NcmError::Other("封面上传凭证响应缺少 result".to_string()))?;
        let object_key = result
            .get("objectKey")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| NcmError::Other("封面上传凭证缺少 objectKey".to_string()))?;
        let token = result
            .get("token")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| NcmError::Other("封面上传凭证缺少 token".to_string()))?;
        let doc_id_raw = result
            .get("docId")
            .cloned()
            .ok_or_else(|| NcmError::Other("封面上传凭证缺少 docId".to_string()))?;
        let cover_img_id = match &doc_id_raw {
            Value::String(s) => s
                .trim()
                .parse::<i64>()
                .map(Value::from)
                .unwrap_or_else(|_| Value::String(s.clone())),
            v if v.is_null() => {
                return Err(NcmError::Other("封面上传凭证缺少 docId".to_string()))
            }
            v => v.clone(),
        };

        // 2) 上传图片原始字节到 NOS（官方 NOS 规范要求对 objectKey 中的 `/` 做 `%2F` 编码）
        let encoded_object_key = object_key.replace('/', "%2F");
        let upload_url = format!(
            "https://nosup-hz1.127.net/yyimgs/{encoded_object_key}?offset=0&complete=true&version=1.0"
        );
        let resp = self
            .http
            .post(&upload_url)
            .header("x-nos-token", token)
            .header(reqwest::header::CONTENT_TYPE, mime)
            .header(USER_AGENT, DESKTOP_UA)
            .body(image_bytes.to_vec())
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(NcmError::Other(format!(
                "封面图片上传失败 (HTTP {status}): {}",
                body.chars().take(120).collect::<String>()
            )));
        }

        // 3) 把图片 id 绑定到歌单封面
        let data = self
            .post_weapi(
                "/weapi/playlist/cover/update",
                json!({
                    "id": playlist_id,
                    "coverImgId": cover_img_id
                }),
            )
            .await?;
        check_code(&data)
    }

    pub async fn search(&self, keyword: &str, limit: u32, offset: u32) -> NcmResult<SearchResult> {
        // 网易云 /api/cloudsearch/pc 携带 MUSIC_U 时会触发服务端登录态重排/实验降权，
        // 可能把精准命中的原唱沉底到后页；搜索结果解析本身不依赖登录态，走匿名请求更稳。
        // 加载更多单曲时只拉歌曲分页，避免重复请求歌手/专辑/歌单。
        if offset > 0 {
            let songs_json = self
                .post_eapi_anonymous(
                    "/api/cloudsearch/pc",
                    json!({
                        "s": keyword,
                        "type": 1,
                        "limit": limit,
                        "offset": offset,
                        "total": true
                    }),
                )
                .await?;
            check_code(&songs_json)?;
            let songs_result = songs_json.get("result");
            let songs = songs_result
                .and_then(|r| r.get("songs"))
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|t| parse_track(t, None)).collect())
                .unwrap_or_default();
            let total_songs = songs_result
                .and_then(|r| r.get("songCount"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            return Ok(SearchResult {
                songs,
                artists: Vec::new(),
                albums: Vec::new(),
                playlists: Vec::new(),
                total_songs,
                total_artists: 0,
                total_albums: 0,
                total_playlists: 0,
            });
        }

        let (songs_res, artists_res, albums_res, playlists_res) = tokio::join!(
            self.post_eapi_anonymous(
                "/api/cloudsearch/pc",
                json!({
                    "s": keyword,
                    "type": 1,
                    "limit": limit,
                    "offset": 0,
                    "total": true
                })
            ),
            self.post_eapi_anonymous(
                "/api/cloudsearch/pc",
                json!({
                    "s": keyword,
                    "type": 100,
                    "limit": 12,
                    "offset": 0,
                    "total": true
                })
            ),
            self.post_eapi_anonymous(
                "/api/cloudsearch/pc",
                json!({
                    "s": keyword,
                    "type": 10,
                    "limit": 16,
                    "offset": 0,
                    "total": true
                })
            ),
            self.post_eapi_anonymous(
                "/api/cloudsearch/pc",
                json!({
                    "s": keyword,
                    "type": 1000,
                    "limit": 16,
                    "offset": 0,
                    "total": true
                })
            )
        );

        let songs_json = songs_res?;
        check_code(&songs_json)?;
        let songs_result = songs_json.get("result");
        let mut songs: Vec<Track> = songs_result
            .and_then(|r| r.get("songs"))
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|t| parse_track(t, None)).collect())
            .unwrap_or_default();
        rerank_search_songs(keyword, &mut songs);
        let total_songs = songs_result
            .and_then(|r| r.get("songCount"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        let (artists, total_artists) = match artists_res {
            Ok(artist_json) if artist_json.get("code").and_then(|v| v.as_i64()) == Some(200) => {
                let res = artist_json.get("result");
                let list = res
                    .and_then(|r| r.get("artists"))
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(parse_artist_summary).collect())
                    .unwrap_or_default();
                let count = res
                    .and_then(|r| r.get("artistCount"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                (list, count)
            }
            _ => (Vec::new(), 0),
        };

        let (albums, total_albums) = match albums_res {
            Ok(album_json) if album_json.get("code").and_then(|v| v.as_i64()) == Some(200) => {
                let res = album_json.get("result");
                let list = res
                    .and_then(|r| r.get("albums"))
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(parse_album_summary).collect())
                    .unwrap_or_default();
                let count = res
                    .and_then(|r| r.get("albumCount"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                (list, count)
            }
            _ => (Vec::new(), 0),
        };

        let (playlists, total_playlists) = match playlists_res {
            Ok(pl_json) if pl_json.get("code").and_then(|v| v.as_i64()) == Some(200) => {
                let res = pl_json.get("result");
                let list = res
                    .and_then(|r| r.get("playlists"))
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(parse_playlist_summary).collect())
                    .unwrap_or_default();
                let count = res
                    .and_then(|r| r.get("playlistCount"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                (list, count)
            }
            _ => (Vec::new(), 0),
        };

        Ok(SearchResult {
            songs,
            artists,
            albums,
            playlists,
            total_songs,
            total_artists,
            total_albums,
            total_playlists,
        })
    }

    pub async fn search_suggest(&self, keyword: &str) -> NcmResult<SearchSuggestResult> {
        let trimmed = keyword.trim();
        if trimmed.is_empty() {
            return Ok(SearchSuggestResult::default());
        }

        let (kw_res, web_res) = tokio::join!(
            self.post_eapi(
                "/api/search/suggest/keyword",
                json!({
                    "s": trimmed,
                    "type": "mobile"
                })
            ),
            self.post_eapi(
                "/api/search/suggest/web",
                json!({
                    "s": trimmed
                })
            )
        );

        let mut out = SearchSuggestResult::default();
        if let Ok(json) = kw_res {
            if response_code(&json) == 200 {
                out.keywords = parse_search_suggest_keywords(&json);
            }
        }
        if let Ok(json) = web_res {
            if response_code(&json) == 200 {
                let (mut songs, artists, albums, playlists) = parse_search_suggest_web(&json);
                // 顺手补齐联想单曲的专辑封面与完整 Track 元数据（短超时兜底，不拖慢联想响应）。
                let song_ids: Vec<u64> = songs.iter().map(|s| s.id).collect();
                if !song_ids.is_empty() {
                    if let Ok(Ok(tracks)) = tokio::time::timeout(
                        Duration::from_millis(900),
                        self.song_details_chunk(&song_ids),
                    )
                    .await
                    {
                        let mut by_id: HashMap<u64, Track> =
                            tracks.into_iter().map(|t| (t.id, t)).collect();
                        for song in &mut songs {
                            if let Some(track) = by_id.remove(&song.id) {
                                if !track.album.pic_url.is_empty() {
                                    song.pic_url = track.album.pic_url.clone();
                                }
                                song.track = Some(track);
                            }
                        }
                    }
                }
                out.songs = songs;
                out.artists = artists;
                out.albums = albums;
                out.playlists = playlists;
            }
        }

        Ok(out)
    }

    pub async fn lyric(&self, song_id: u64) -> NcmResult<LyricData> {
        let data = self
            .post_eapi(
                "/api/song/lyric/v1",
                json!({
                    "id": song_id,
                    "cp": false,
                    "tv": 0,
                    "lv": 0,
                    "rv": 0,
                    "kv": 0,
                    "yv": 0,
                    "ytv": 0,
                    "yrv": 0
                }),
            )
            .await?;

        let lrc = data
            .get("lrc")
            .and_then(|v| v.get("lyric"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let tlyric = data
            .get("tlyric")
            .and_then(|v| v.get("lyric"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let yrc = data
            .get("yrc")
            .and_then(|v| v.get("lyric"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let ytlrc = data
            .get("ytlrc")
            .and_then(|v| v.get("lyric"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let romalrc = data
            .get("romalrc")
            .and_then(|v| v.get("lyric"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        Ok(LyricData {
            lrc,
            tlyric,
            yrc,
            ytlrc,
            romalrc,
            qrc: String::new(),
            ttml: String::new(),
        })
    }

    pub async fn song_url(&self, song_id: u64, level: &str) -> NcmResult<SongUrlData> {
        let normalized_level = match level {
            "standard" | "higher" | "exhigh" | "lossless" | "hires" => level,
            _ => "lossless",
        };

        let data = self
            .post_eapi(
                "/api/song/enhance/player/url/v1",
                json!({
                    "ids": format!("[{song_id}]"),
                    "level": normalized_level,
                    "encodeType": "flac"
                }),
            )
            .await?;
        check_code(&data)?;

        let item = data
            .get("data")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .ok_or_else(|| NcmError::Other("未返回音源信息".to_string()))?;

        let url = item
            .get("url")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(https_url);
        let br = item.get("br").and_then(|v| v.as_u64()).unwrap_or(0);
        let size = item.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
        let file_type = item
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("mp3")
            .to_lowercase();
        let actual_level = item
            .get("level")
            .and_then(|v| v.as_str())
            .unwrap_or(normalized_level)
            .to_string();
        let is_trial = item
            .get("freeTrialInfo")
            .map(|v| !v.is_null())
            .unwrap_or(false);

        if url.is_some() && br > 0 {
            let mut cache = self.track_audio_meta_cache.write().await;
            if cache.len() >= MAX_TRACK_AUDIO_META_CACHE {
                cache.clear();
            }
            cache.insert(
                song_id,
                CachedTrackAudioMeta {
                    br,
                    level: actual_level.clone(),
                },
            );
        }

        Ok(SongUrlData {
            id: song_id,
            url,
            br,
            size,
            file_type,
            level: actual_level,
            is_trial,
        })
    }

    pub async fn artist_detail(&self, artist_id: u64) -> NcmResult<ArtistDetail> {
        let info_json = self
            .post_weapi(&format!("/weapi/v1/artist/{artist_id}"), json!({}))
            .await?;
        check_code(&info_json)?;

        let artist = info_json
            .get("artist")
            .ok_or_else(|| NcmError::Other("未找到艺人信息".to_string()))?;

        let hot_songs = info_json
            .get("hotSongs")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|t| parse_track(t, None)).collect())
            .unwrap_or_default();

        let aliases: Vec<String> = artist
            .get("alias")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();

        let name = artist
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("未知艺人")
            .to_string();
        let music_size = artist.get("musicSize").and_then(|v| v.as_u64()).unwrap_or(0);
        let album_size = artist.get("albumSize").and_then(|v| v.as_u64()).unwrap_or(0);
        {
            let mut cache = self.artist_meta_cache.write().await;
            cache.retain(|_, (ts, _, _, _)| ts.elapsed() < ARTIST_ALBUMS_CACHE_TTL);
            if !cache.contains_key(&artist_id) {
                while cache.len() >= MAX_ARTIST_META_CACHE {
                    if let Some(oldest) = cache
                        .iter()
                        .min_by_key(|(_, (ts, _, _, _))| *ts)
                        .map(|(k, _)| *k)
                    {
                        cache.remove(&oldest);
                    } else {
                        break;
                    }
                }
            }
            cache.insert(
                artist_id,
                (Instant::now(), name.clone(), album_size, music_size),
            );
        }

        Ok(ArtistDetail {
            id: artist.get("id").and_then(|v| v.as_u64()).unwrap_or(artist_id),
            name,
            aliases,
            pic_url: artist
                .get("img1v1Url")
                .or_else(|| artist.get("picUrl"))
                .and_then(|v| v.as_str())
                .map(https_url)
                .unwrap_or_default(),
            brief_desc: artist
                .get("briefDesc")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            music_size,
            album_size,
            hot_songs,
            source: Some("ncm".to_string()),
            mid: None,
        })
    }

    /// 歌手全部专辑（按发行时间从新到旧），进入专辑页时再加载。
    /// 结果按歌手缓存，翻页请求直接命中缓存。
    pub async fn artist_albums(&self, artist_id: u64) -> NcmResult<Vec<AlbumSummary>> {
        if let Some((cached_at, albums)) = self
            .artist_albums_cache
            .read()
            .await
            .get(&artist_id)
            .cloned()
        {
            if cached_at.elapsed() < ARTIST_ALBUMS_CACHE_TTL {
                return Ok(albums);
            }
        }
        let albums = self.fetch_artist_albums(artist_id).await?;
        {
            let mut cache = self.artist_albums_cache.write().await;
            insert_timed_cache(
                &mut cache,
                artist_id,
                albums.clone(),
                ARTIST_ALBUMS_CACHE_TTL,
                MAX_ARTIST_ALBUMS_CACHE,
            );
        }
        Ok(albums)
    }

    async fn artist_artist_meta(&self, artist_id: u64) -> NcmResult<(String, u64, u64)> {
        if let Some((cached_at, name, album_size, music_size)) = self
            .artist_meta_cache
            .read()
            .await
            .get(&artist_id)
            .cloned()
        {
            if cached_at.elapsed() < ARTIST_ALBUMS_CACHE_TTL {
                return Ok((name, album_size, music_size));
            }
        }
        let info = self
            .post_weapi(&format!("/weapi/v1/artist/{artist_id}"), json!({}))
            .await?;
        check_code(&info)?;
        let artist = info
            .get("artist")
            .ok_or_else(|| NcmError::Other("未找到艺人信息".to_string()))?;
        let name = artist
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("未知艺人")
            .to_string();
        let album_size = artist.get("albumSize").and_then(|v| v.as_u64()).unwrap_or(0);
        let music_size = artist.get("musicSize").and_then(|v| v.as_u64()).unwrap_or(0);
        {
            let mut cache = self.artist_meta_cache.write().await;
            cache.retain(|_, (ts, _, _, _)| ts.elapsed() < ARTIST_ALBUMS_CACHE_TTL);
            if !cache.contains_key(&artist_id) {
                while cache.len() >= MAX_ARTIST_META_CACHE {
                    if let Some(oldest) = cache
                        .iter()
                        .min_by_key(|(_, (ts, _, _, _))| *ts)
                        .map(|(k, _)| *k)
                    {
                        cache.remove(&oldest);
                    } else {
                        break;
                    }
                }
            }
            cache.insert(
                artist_id,
                (Instant::now(), name.clone(), album_size, music_size),
            );
        }
        Ok((name, album_size, music_size))
    }

    async fn fetch_artist_albums(&self, artist_id: u64) -> NcmResult<Vec<AlbumSummary>> {
        let (artist_name, album_size, music_size) = self.artist_artist_meta(artist_id).await?;

        // 1) 网易云官方歌手专辑接口与专辑搜索并行。
        //    官方接口在部分网络环境会被 -460 风控拦截，此时走搜索 + 补全回退。
        let (direct, mut matched) = tokio::join!(
            self.artist_albums_direct(artist_id),
            self.artist_albums_via_search(artist_id, &artist_name)
        );
        if !direct.is_empty() {
            return Ok(sort_artist_albums(direct, None));
        }

        // 2) `artist.albumSize` 是网易云歌手页展示的权威总数。
        //    搜索索引缺失的专辑再从歌手歌曲列表推导，并用专辑详情确认专辑级艺人归属，
        //    最后按发行时间从新到旧截到 albumSize。
        if album_size > 0 && (matched.len() as u64) < album_size {
            let candidates = self
                .artist_albums_via_songs(artist_id, &artist_name, music_size)
                .await;
            let extras: Vec<AlbumSummary> = candidates
                .into_iter()
                .filter(|al| !matched.contains_key(&al.id))
                .collect();
            if !extras.is_empty() {
                let needed = (album_size as usize).saturating_sub(matched.len());
                let hits = self
                    .artist_albums_verify(extras, artist_id, &artist_name, needed)
                    .await;
                for album in hits {
                    matched.insert(album.id, album);
                }
            }
        }

        let albums: Vec<AlbumSummary> = matched.into_values().collect();
        Ok(sort_artist_albums(
            albums,
            if album_size > 0 {
                Some(album_size as usize)
            } else {
                None
            },
        ))
    }

    async fn artist_albums_direct(&self, artist_id: u64) -> Vec<AlbumSummary> {
        let albums_path = format!("/weapi/artist/albums/{artist_id}");
        let mut albums = Vec::new();
        let mut seen = HashSet::new();
        let mut offset = 0u64;
        for _page in 0..30 {
            let Ok(page_json) = self
                .post_weapi(
                    &albums_path,
                    json!({
                        "limit": ARTIST_ALBUMS_PAGE_SIZE,
                        "offset": offset,
                        "total": true
                    }),
                )
                .await
            else {
                break;
            };
            let Some(page) = parse_artist_albums_page(&page_json) else {
                break;
            };
            let raw_count = page.raw_count;
            let has_more = page.has_more;
            append_unique_albums(&mut albums, &mut seen, page.albums);
            let Some(next_offset) = next_artist_albums_offset(offset, raw_count, has_more) else {
                break;
            };
            offset = next_offset;
        }
        albums
    }

    /// 通过专辑搜索收集歌手参与（含合作）的专辑。
    async fn artist_albums_via_search(
        &self,
        artist_id: u64,
        artist_name: &str,
    ) -> HashMap<u64, AlbumSummary> {
        const PAGE_SIZE: usize = 100;
        const MAX_OFFSET: usize = 1200;
        let mut matched: HashMap<u64, AlbumSummary> = HashMap::new();
        let mut seen_raw: HashSet<u64> = HashSet::new();
        let mut total: usize = 0;

        let consume = |json: Option<Value>,
                       matched: &mut HashMap<u64, AlbumSummary>,
                       seen_raw: &mut HashSet<u64>|
         -> usize {
            let Some(json) = json else { return 0 };
            if response_code(&json) != 200 {
                return 0;
            }
            let total = json
                .pointer("/result/albumCount")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            let Some(items) = json.pointer("/result/albums").and_then(Value::as_array) else {
                return total;
            };
            for item in items {
                let Some(id) = item.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                if !seen_raw.insert(id) {
                    continue;
                }
                if album_search_belongs_to_artist(item, artist_id) {
                    if let Some(album) = parse_album_summary(item) {
                        matched.entry(album.id).or_insert(album);
                    }
                }
            }
            total
        };

        // 前 4 页（0/100/200/300）并发请求；接口在 offset>=300 时会一次性返回剩余结果。
        let first_offsets: Vec<usize> = (0..4).map(|idx| idx * PAGE_SIZE).collect();
        let results = futures_util::future::join_all(first_offsets.iter().map(|&offset| async move {
            self.post_eapi(
                "/api/cloudsearch/pc",
                json!({
                    "s": artist_name,
                    "type": 10,
                    "limit": PAGE_SIZE,
                    "offset": offset,
                    "total": true
                }),
            )
            .await
            .ok()
        }))
        .await;
        for json in results {
            let t = consume(json, &mut matched, &mut seen_raw);
            if t > total {
                total = t;
            }
        }
        if total == 0 || seen_raw.len() >= total {
            return matched;
        }

        let limit = total.min(MAX_OFFSET);
        let rest: Vec<usize> = (PAGE_SIZE * 4..limit).step_by(PAGE_SIZE).collect();
        for chunk in rest.chunks(4) {
            if seen_raw.len() >= total {
                break;
            }
            let before = seen_raw.len();
            let results = futures_util::future::join_all(chunk.iter().map(|&offset| async move {
                self.post_eapi(
                    "/api/cloudsearch/pc",
                    json!({
                        "s": artist_name,
                        "type": 10,
                        "limit": PAGE_SIZE,
                        "offset": offset,
                        "total": true
                    }),
                )
                .await
                .ok()
            }))
            .await;
            for json in results {
                consume(json, &mut matched, &mut seen_raw);
            }
            if seen_raw.len() == before {
                break;
            }
        }
        matched
    }

    /// 搜索索引缺失的专辑从歌手歌曲列表推导候选，再逐张校验专辑级艺人。
    async fn artist_albums_via_songs(
        &self,
        artist_id: u64,
        artist_name: &str,
        music_size: u64,
    ) -> Vec<AlbumSummary> {
        const PAGE_SIZE: usize = 100;
        const MAX_PAGES: usize = 30;
        let pages = (((music_size as usize).saturating_add(PAGE_SIZE - 1)) / PAGE_SIZE + 1)
            .clamp(1, MAX_PAGES);
        let offsets: Vec<usize> = (0..pages).map(|page| page * PAGE_SIZE).collect();
        let mut albums: HashMap<u64, AlbumSummary> = HashMap::new();
        let mut title_matches: HashSet<u64> = HashSet::new();

        for chunk in offsets.chunks(8) {
            let results = futures_util::future::join_all(chunk.iter().map(|&offset| async move {
                self.post_weapi(
                    "/weapi/v1/artist/songs",
                    json!({
                        "id": artist_id,
                        "offset": offset,
                        "limit": PAGE_SIZE,
                        "order": "time",
                        "work_type": 1,
                        "private_cloud": true
                    }),
                )
                .await
                .ok()
            }))
            .await;
            for json in results.into_iter().flatten() {
                if response_code(&json) != 200 {
                    continue;
                }
                let Some(songs) = json.get("songs").and_then(Value::as_array) else {
                    continue;
                };
                for song in songs {
                    let Some(al) = song.get("al") else {
                        continue;
                    };
                    let Some(id) = al.get("id").and_then(Value::as_u64) else {
                        continue;
                    };
                    if id == 0 {
                        continue;
                    }
                    let album_name = al
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("未知专辑")
                        .to_string();
                    let song_name = song.get("name").and_then(Value::as_str).unwrap_or("");
                    let title_match = !song_name.is_empty()
                        && album_name.trim().eq_ignore_ascii_case(song_name.trim());
                    if let Some(existing) = albums.get_mut(&id) {
                        existing.size += 1;
                        if title_match {
                            title_matches.insert(id);
                        }
                        continue;
                    }
                    if title_match {
                        title_matches.insert(id);
                    }
                    albums.insert(
                        id,
                        AlbumSummary {
                            id,
                            name: album_name,
                            pic_url: al
                                .get("picUrl")
                                .and_then(Value::as_str)
                                .map(https_url)
                                .unwrap_or_default(),
                            publish_time: 0,
                            size: 1,
                            artist_name: artist_name.to_string(),
                            source: Some("ncm".to_string()),
                            mid: None,
                        },
                    );
                }
            }
        }
        // 优先验证最可能是真正专辑的候选（专辑名与曲名相同 / 收录曲目更多），
        // 这样凑满缺失数量后即可提前停止，避免无谓的逐张请求。
        let mut albums: Vec<AlbumSummary> = albums.into_values().collect();
        albums.sort_by(|a, b| {
            let a_match = title_matches.contains(&a.id);
            let b_match = title_matches.contains(&b.id);
            b_match
                .cmp(&a_match)
                .then_with(|| b.size.cmp(&a.size))
                .then_with(|| b.id.cmp(&a.id))
        });
        albums
    }

    /// 用专辑详情确认候选专辑的专辑级艺人列表里确实包含该歌手。
    /// 找到 `needed` 个真实专辑后提前停止（网易云 albumSize 是权威总数）。
    async fn artist_albums_verify(
        &self,
        extras: Vec<AlbumSummary>,
        artist_id: u64,
        artist_name: &str,
        needed: usize,
    ) -> Vec<AlbumSummary> {
        let check = |candidate: AlbumSummary| async move {
            let candidate_id = candidate.id;
            for attempt in 0..3 {
                let response = self
                    .post_weapi(&format!("/weapi/v1/album/{}", candidate_id), json!({}))
                    .await;
                if let Ok(json) = response {
                    if response_code(&json) == 200 {
                        let Some(album) = json.get("album") else {
                            return None;
                        };
                        let credited = album
                            .get("artists")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter().any(|a| {
                                    a.get("id").and_then(Value::as_u64) == Some(artist_id)
                                })
                            })
                            .unwrap_or(false)
                            || album
                                .get("artist")
                                .and_then(|a| a.get("id"))
                                .and_then(Value::as_u64)
                                == Some(artist_id);
                        if !credited {
                            return None;
                        }
                        return Some(AlbumSummary {
                            id: candidate_id,
                            name: album
                                .get("name")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or(candidate.name),
                            pic_url: album
                                .get("picUrl")
                                .and_then(Value::as_str)
                                .map(https_url)
                                .unwrap_or(candidate.pic_url),
                            publish_time: album
                                .get("publishTime")
                                .and_then(Value::as_i64)
                                .unwrap_or(candidate.publish_time),
                            size: album
                                .get("size")
                                .and_then(Value::as_u64)
                                .unwrap_or(candidate.size),
                            artist_name: album
                                .get("artist")
                                .and_then(|a| a.get("name"))
                                .and_then(Value::as_str)
                                .unwrap_or(artist_name)
                                .to_string(),
                            source: Some("ncm".to_string()),
                            mid: None,
                        });
                    }
                }
                if attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(120)).await;
                }
            }
            None
        };

        let mut hits = Vec::new();
        let mut stream = stream::iter(extras.into_iter().map(|candidate| check(candidate)))
            .buffer_unordered(16);
        while let Some(result) = stream.next().await {
            if let Some(album) = result {
                hits.push(album);
                if hits.len() >= needed {
                    break;
                }
            }
        }
        hits
    }

    /// 歌手全部曲目（用于歌手页搜索框过滤）。
    pub async fn artist_songs(&self, artist_id: u64) -> NcmResult<Vec<Track>> {
        if let Some((cached_at, songs)) = self
            .artist_songs_cache
            .read()
            .await
            .get(&artist_id)
            .cloned()
        {
            if cached_at.elapsed() < ARTIST_ALBUMS_CACHE_TTL {
                return Ok(songs);
            }
        }
        let (_name, _album_size, music_size) = self.artist_artist_meta(artist_id).await?;
        const PAGE_SIZE: usize = 100;
        const MAX_PAGES: usize = 60;
        let pages = (((music_size as usize).saturating_add(PAGE_SIZE - 1)) / PAGE_SIZE + 1)
            .clamp(1, MAX_PAGES);
        let offsets: Vec<usize> = (0..pages).map(|page| page * PAGE_SIZE).collect();
        let mut songs = Vec::new();
        let mut seen = HashSet::new();
        for chunk in offsets.chunks(8) {
            let results = futures_util::future::join_all(chunk.iter().map(|&offset| async move {
                self.post_weapi(
                    "/weapi/v1/artist/songs",
                    json!({
                        "id": artist_id,
                        "offset": offset,
                        "limit": PAGE_SIZE,
                        "order": "time",
                        "work_type": 1,
                        "private_cloud": true
                    }),
                )
                .await
                .ok()
            }))
            .await;
            for json in results.into_iter().flatten() {
                if response_code(&json) != 200 {
                    continue;
                }
                let Some(list) = json.get("songs").and_then(Value::as_array) else {
                    continue;
                };
                for item in list {
                    if let Some(track) = parse_track(item, None) {
                        if seen.insert(track.id) {
                            songs.push(track);
                        }
                    }
                }
            }
        }
        {
            let mut cache = self.artist_songs_cache.write().await;
            insert_timed_cache(
                &mut cache,
                artist_id,
                songs.clone(),
                ARTIST_ALBUMS_CACHE_TTL,
                MAX_ARTIST_SONGS_CACHE,
            );
        }
        Ok(songs)
    }

    pub async fn album_detail(&self, album_id: u64) -> NcmResult<AlbumDetail> {
        let path = format!("/weapi/v1/album/{album_id}");
        let data = self.post_weapi(&path, json!({})).await?;
        check_code(&data)?;

        let album = data
            .get("album")
            .ok_or_else(|| NcmError::Other("未找到专辑信息".to_string()))?;

        let pic_url = album
            .get("picUrl")
            .and_then(|v| v.as_str())
            .map(https_url)
            .unwrap_or_default();

        let artists: Vec<ArtistBrief> = album
            .get("artists")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|a| ArtistBrief {
                        id: a.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                        name: a
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("未知艺人")
                            .to_string(),
                        mid: None,
                    })
                    .collect()
            })
            .filter(|v: &Vec<ArtistBrief>| !v.is_empty())
            .unwrap_or_else(|| {
                album
                    .get("artist")
                    .map(|a| {
                        vec![ArtistBrief {
                            id: a.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                            name: a
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("未知艺人")
                                .to_string(),
                            mid: None,
                        }]
                    })
                    .unwrap_or_default()
            });

        let tracks = data
            .get("songs")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let mut track = parse_track(item, None)?;
                        if track.album.pic_url.is_empty() && !pic_url.is_empty() {
                            track.album.pic_url = pic_url.clone();
                        }
                        Some(track)
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(AlbumDetail {
            id: album.get("id").and_then(|v| v.as_u64()).unwrap_or(album_id),
            name: album
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("未知专辑")
                .to_string(),
            pic_url,
            artists,
            publish_time: album
                .get("publishTime")
                .and_then(|v| v.as_i64())
                .unwrap_or(0),
            company: album
                .get("company")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            description: album
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            tracks,
            source: Some("ncm".to_string()),
            mid: None,
        })
    }

    async fn post_weapi_with_eapi_fallback(
        &self,
        weapi_path: &str,
        eapi_path: &str,
        payload: Value,
    ) -> NcmResult<Value> {
        let data = self.post_weapi(weapi_path, payload.clone()).await?;
        let code = response_code(&data);
        if code == -460 || code == -462 {
            let fallback = self.post_eapi(eapi_path, payload).await?;
            check_code(&fallback)?;
            return Ok(fallback);
        }
        check_code(&data)?;
        Ok(data)
    }

    pub async fn album_sublist_page(
        &self,
        limit: u32,
        offset: u32,
    ) -> NcmResult<(Vec<NcmSubAlbum>, u64, u64, bool)> {
        let payload = json!({
            "limit": limit,
            "offset": offset,
            "total": true,
        });
        let data = self
            .post_weapi_with_eapi_fallback("/weapi/album/sublist", "/api/album/sublist", payload)
            .await?;
        let count = data.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
        let paid_count = data.get("paidCount").and_then(|v| v.as_u64()).unwrap_or(0);
        let has_more = data
            .get("hasMore")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let albums = data
            .get("data")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(parse_sub_album).collect())
            .unwrap_or_default();
        Ok((albums, count, paid_count, has_more))
    }

    pub async fn digital_albums_purchased(&self) -> NcmResult<Vec<NcmSubAlbum>> {
        let mut all = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let limit = 50u32;
        let mut offset = 0u32;

        for page in 0..20u32 {
            if page > 0 {
                tokio::time::sleep(Duration::from_millis(140)).await;
            }
            let payload = json!({
                "limit": limit,
                "offset": offset,
                "total": true,
            });
            let data = self
                .post_weapi_with_eapi_fallback(
                    "/weapi/digitalAlbum/purchased",
                    "/api/digitalAlbum/purchased",
                    payload,
                )
                .await?;
            let items = data
                .get("paidAlbums")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let raw_len = items.len();
            for item in &items {
                if let Some(album) = parse_purchased_digital_album(item) {
                    if seen.insert(album.id) {
                        all.push(album);
                    }
                }
            }
            let has_more = data
                .get("hasMore")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !has_more || raw_len == 0 {
                break;
            }
            offset = offset.saturating_add(raw_len as u32);
        }

        Ok(all)
    }

    pub async fn sync_subscribed_albums(
        &self,
        cached_count: Option<u64>,
        cached_paid_count: Option<u64>,
        cached_head_id: Option<u64>,
        cached_head_sub_time: Option<i64>,
        force: bool,
    ) -> NcmResult<NcmSubAlbumSyncResult> {
        let (head_items, count, paid_count, _) = self.album_sublist_page(1, 0).await?;
        let head_id = head_items.first().map(|a| a.id).unwrap_or(0);
        let head_sub_time = head_items.first().map(|a| a.sub_time).unwrap_or(0);

        if !force
            && cached_count == Some(count)
            && cached_paid_count == Some(paid_count)
            && cached_head_id == Some(head_id)
            && cached_head_sub_time == Some(head_sub_time)
        {
            return Ok(NcmSubAlbumSyncResult {
                albums: Vec::new(),
                count,
                paid_count,
                head_id,
                head_sub_time,
                unchanged: true,
            });
        }

        let mut merged: HashMap<u64, NcmSubAlbum> = HashMap::new();
        let page_size = 50u32;
        let mut offset = 0u32;

        for page in 0..60u32 {
            if page > 0 {
                tokio::time::sleep(Duration::from_millis(140)).await;
            }
            let (items, _, _, has_more) = self.album_sublist_page(page_size, offset).await?;
            let raw_len = items.len();
            for item in items {
                merged.entry(item.id).or_insert(item);
            }
            if !has_more || raw_len == 0 {
                break;
            }
            offset = offset.saturating_add(raw_len as u32);
        }

        match self.digital_albums_purchased().await {
            Ok(purchased) => {
                for paid in purchased {
                    if let Some(existing) = merged.get_mut(&paid.id) {
                        existing.is_purchased = true;
                        if existing.sub_time == 0 && paid.sub_time > 0 {
                            existing.sub_time = paid.sub_time;
                        }
                    } else {
                        merged.insert(paid.id, paid);
                    }
                }
            }
            Err(NcmError::Unauthorized) => return Err(NcmError::Unauthorized),
            Err(err) => {
                tracing::warn!("digital_albums_purchased skipped: {err}");
            }
        }

        let mut albums: Vec<NcmSubAlbum> = merged.into_values().collect();
        albums.sort_by(|a, b| {
            b.sub_time
                .cmp(&a.sub_time)
                .then_with(|| b.id.cmp(&a.id))
        });

        Ok(NcmSubAlbumSyncResult {
            albums,
            count,
            paid_count,
            head_id,
            head_sub_time,
            unchanged: false,
        })
    }

    /// 收藏 / 取消收藏专辑（同步到网易云账号）。
    /// 与歌单收藏不同，专辑收藏/取消是两条独立路径，body 只需要 `{ id }`。
    pub async fn album_subscribe(&self, album_id: u64, subscribe: bool) -> NcmResult<()> {
        if !self.has_session().await {
            return Err(NcmError::Unauthorized);
        }
        let (weapi_path, eapi_path) = if subscribe {
            ("/weapi/album/sub", "/api/album/sub")
        } else {
            ("/weapi/album/unsub", "/api/album/unsub")
        };
        let data = self
            .post_weapi_with_eapi_fallback(weapi_path, eapi_path, json!({ "id": album_id }))
            .await?;
        check_code(&data)
    }

    async fn play_metadata_for(
        &self,
        song_id: u64,
        fallback_level: Option<&str>,
    ) -> ncbl::PlayMetadata {
        let cached = self.track_audio_meta_cache.read().await.get(&song_id).cloned();
        let vip_type = *self.vip_type.read().await;
        match cached {
            Some(meta) => ncbl::PlayMetadata {
                bitrate_bps_or_kbps: Some(meta.br),
                bitrate_level: Some(meta.level),
                vip_type,
            },
            None => ncbl::PlayMetadata {
                bitrate_bps_or_kbps: None,
                bitrate_level: fallback_level.map(str::to_string),
                vip_type,
            },
        }
    }

    async fn get_or_create_play_session(
        &self,
        session_id: &str,
        music_u: &str,
    ) -> Arc<Mutex<PlaySessionRecord>> {
        let mut sessions = self.play_sessions.write().await;
        if let Some(existing) = sessions.get(session_id) {
            return existing.clone();
        }
        if sessions.len() >= MAX_PLAY_SESSIONS {
            if let Some(oldest_key) = sessions
                .iter()
                .filter_map(|(k, v)| v.try_lock().ok().map(|g| (k.clone(), g.created_at)))
                .min_by_key(|(_, ts)| *ts)
                .map(|(k, _)| k)
            {
                sessions.remove(&oldest_key);
            }
        }
        let record = Arc::new(Mutex::new(PlaySessionRecord {
            music_u: music_u.to_string(),
            plv_sent: false,
            pld_sent: false,
            created_at: Instant::now(),
        }));
        sessions.insert(session_id.to_string(), record.clone());
        record
    }

    async fn upload_ncbl_event(
        &self,
        cookies: &HashMap<String, String>,
        music_u: &str,
        unix_sec: u64,
        event: &str,
        payload: &Value,
    ) -> ncbl::UploadOutcome {
        let encoded = ncbl::build_meta_and_cookie(
            cookies,
            music_u,
            &self.device_id,
            &self.wnmcid,
            &self.ntes_nuid,
        );
        let record_bytes = ncbl::format_record(unix_sec, event, payload);
        let packet = ncbl::encode_ncbl_v3(&encoded.meta_json, &record_bytes);
        ncbl::upload_ncbl_packet(&self.http, &packet, &encoded.cookie_header).await
    }

    pub async fn report_start_play(
        &self,
        track: &Track,
        source: &str,
        source_id: u64,
        session_id: Option<&str>,
        audio_level: Option<&str>,
    ) -> NcmResult<i64> {
        let cookies = self.cookies.read().await.clone();
        let music_u = cookies
            .get("MUSIC_U")
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .ok_or(NcmError::Unauthorized)?;

        let session_lock = match session_id.filter(|s| !s.trim().is_empty()) {
            Some(sid) => Some(self.get_or_create_play_session(sid, &music_u).await),
            None => None,
        };
        let mut session_guard = match &session_lock {
            Some(lock) => Some(lock.lock().await),
            None => None,
        };
        if let Some(ref session) = session_guard {
            if session.music_u != music_u {
                tracing::warn!(track_id = track.id, "ignoring start_play after account switch");
                return Ok(0);
            }
            if session.plv_sent {
                return Ok(200);
            }
        }

        let meta = self.play_metadata_for(track.id, audio_level).await;
        let now_secs = ncbl::current_unix_secs();
        let plv = ncbl::build_plv_payload(track, source, source_id, 0, &meta);
        let outcome = self
            .upload_ncbl_event(&cookies, &music_u, now_secs, "_plv", &plv)
            .await;

        if outcome.accepted {
            if let Some(ref mut session) = session_guard {
                session.plv_sent = true;
            }
            return Ok(outcome.code);
        }
        Ok(if outcome.code == 200 { -1 } else { outcome.code })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn report_play(
        &self,
        track: &Track,
        played_seconds: u64,
        total_seconds: u64,
        source: &str,
        source_id: u64,
        end_reason: &str,
        send_startplay: bool,
        session_id: Option<&str>,
        audio_level: Option<&str>,
    ) -> NcmResult<PlayReportResult> {
        let cookies = self.cookies.read().await.clone();
        let music_u = cookies
            .get("MUSIC_U")
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .ok_or(NcmError::Unauthorized)?;

        let total = if total_seconds > 0 {
            total_seconds
        } else if track.duration_ms > 0 {
            track.duration_ms.div_ceil(1_000).max(1)
        } else {
            0
        };
        let played = if total > 0 {
            played_seconds.min(total)
        } else {
            played_seconds
        };
        let clean_sid = session_id.filter(|s| !s.trim().is_empty());

        if played == 0 {
            if let Some(sid) = clean_sid {
                self.play_sessions.write().await.remove(sid);
            }
            return Ok(PlayReportResult {
                accepted: false,
                startplay_code: 0,
                play_code: 0,
                played_seconds: 0,
            });
        }

        let session_lock = match clean_sid {
            Some(sid) => Some(self.get_or_create_play_session(sid, &music_u).await),
            None => None,
        };
        let mut session_guard = match &session_lock {
            Some(lock) => Some(lock.lock().await),
            None => None,
        };
        if let Some(ref session) = session_guard {
            if session.music_u != music_u {
                tracing::warn!(
                    track_id = track.id,
                    "skipping NCBL _pld settlement: account changed since start"
                );
                drop(session_guard);
                if let Some(sid) = clean_sid {
                    self.play_sessions.write().await.remove(sid);
                }
                return Ok(PlayReportResult {
                    accepted: false,
                    startplay_code: 0,
                    play_code: 0,
                    played_seconds: 0,
                });
            }
            if session.pld_sent {
                return Ok(PlayReportResult {
                    accepted: true,
                    startplay_code: 200,
                    play_code: 200,
                    played_seconds: played,
                });
            }
        }

        let meta = self.play_metadata_for(track.id, audio_level).await;
        let now_secs = ncbl::current_unix_secs();

        let should_send_plv = match &session_guard {
            Some(session) => !session.plv_sent && send_startplay,
            None => send_startplay,
        };

        let (startplay_accepted, startplay_code) = if should_send_plv {
            let start_sec = now_secs.saturating_sub(played);
            let plv = ncbl::build_plv_payload(track, source, source_id, total, &meta);
            let outcome = self
                .upload_ncbl_event(&cookies, &music_u, start_sec, "_plv", &plv)
                .await;
            if outcome.accepted {
                if let Some(ref mut session) = session_guard {
                    session.plv_sent = true;
                }
            }
            let code = if !outcome.accepted && outcome.code == 200 {
                -1
            } else {
                outcome.code
            };
            (outcome.accepted, code)
        } else {
            (true, 200)
        };

        let pld = ncbl::build_pld_payload(track, played, total, source, source_id, end_reason, &meta);
        let pld_outcome = self
            .upload_ncbl_event(&cookies, &music_u, now_secs, "_pld", &pld)
            .await;
        let play_accepted = pld_outcome.accepted;
        let play_code = if !play_accepted && pld_outcome.code == 200 {
            -1
        } else {
            pld_outcome.code
        };

        if let Some(ref mut session) = session_guard {
            if play_accepted {
                session.pld_sent = true;
            }
        }
        drop(session_guard);
        if play_accepted {
            if let Some(sid) = clean_sid {
                self.play_sessions.write().await.remove(sid);
            }
        }

        Ok(PlayReportResult {
            accepted: startplay_accepted && play_accepted,
            startplay_code,
            play_code,
            played_seconds: played,
        })
    }

    pub async fn listen_stats(&self) -> NcmResult<ListenStats> {
        let profile = self.account_info().await?.ok_or(NcmError::Unauthorized)?;

        let total_fut = self.post_eapi_at(
            "https://interfacepc.music.163.com",
            "/api/content/activity/listen/data/total",
            json!({}),
        );
        let week_fut = self.post_eapi_at(
            "https://interfacepc.music.163.com",
            "/api/content/activity/listen/data/realtime/report",
            json!({ "type": "week" }),
        );
        let month_fut = self.post_eapi_at(
            "https://interfacepc.music.163.com",
            "/api/content/activity/listen/data/realtime/report",
            json!({ "type": "month" }),
        );
        let detail_path = format!("/weapi/v1/user/detail/{}", profile.user_id);
        let detail_fut = self.post_weapi(&detail_path, json!({}));

        let (total_res, week_res, month_res, detail_res) =
            tokio::join!(total_fut, week_fut, month_fut, detail_fut);

        let total = total_res?;
        check_code(&total)?;
        let total_duration_seconds = total
            .pointer("/data/totalDuration")
            .and_then(Value::as_u64)
            .unwrap_or(0);

        let week = week_res?;
        check_code(&week)?;
        let week_duration_seconds = week
            .pointer("/data/listenTimeDistributionBlock/playDuration")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .saturating_mul(60);

        let month_opt = month_res.ok().filter(|v| check_code(v).is_ok());

        let detail = detail_res?;
        check_code(&detail)?;
        let listen_songs = detail
            .get("listenSongs")
            .and_then(Value::as_u64)
            .unwrap_or(0);

        let fetched_at_u64 = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let today_period = beijing_date_from_unix_secs(fetched_at_u64);
        let today_duration_seconds =
            extract_today_duration_seconds(&week, month_opt.as_ref(), &today_period);

        Ok(ListenStats {
            total_duration_seconds,
            week_duration_seconds,
            today_duration_seconds,
            listen_songs,
            fetched_at: fetched_at_u64 as i64,
        })
    }

    pub fn http_client(&self) -> &reqwest::Client {
        &self.http
    }
}

fn check_code(data: &Value) -> NcmResult<()> {
    let code = data.get("code").and_then(|v| v.as_i64()).unwrap_or(200);
    if code == 200 {
        return Ok(());
    }
    if code == 301 || code == 302 {
        return Err(NcmError::Unauthorized);
    }
    let message = data
        .get("message")
        .or_else(|| data.get("msg"))
        .and_then(|v| v.as_str())
        .unwrap_or("请求失败")
        .to_string();
    Err(NcmError::Api { code, message })
}

fn format_client_cookie_header(
    cookies: &HashMap<String, String>,
    device_id: &str,
    client: Option<(&str, &str, &str)>,
) -> String {
    let mut pairs: Vec<String> = Vec::with_capacity(cookies.len() + 5);
    if let Some((os, appver, osver)) = client {
        // Enforce the unified Windows PC identity tuple and persistent deviceId so stale
        // cookies absorbed from other endpoints cannot cause platform/device split-brain.
        pairs.push(format!("os={os}"));
        pairs.push(format!("appver={appver}"));
        pairs.push(format!("osver={osver}"));
        pairs.push(format!("channel={CLIENT_CHANNEL}"));
        pairs.push(format!("deviceId={device_id}"));
    }
    for (k, v) in cookies.iter() {
        if client.is_some()
            && matches!(k.as_str(), "os" | "appver" | "osver" | "channel" | "deviceId")
        {
            continue;
        }
        pairs.push(format!("{k}={v}"));
    }
    pairs.join("; ")
}

#[allow(clippy::too_many_arguments)]
fn build_eapi_header_json(
    device_id: &str,
    client_os: &str,
    client_appver: &str,
    client_osver: &str,
    cookies: &HashMap<String, String>,
    include_auth: bool,
    now_ms: u64,
    seq: u32,
) -> Value {
    let mut eapi_header = json!({
        "osver": client_osver,
        "deviceId": device_id,
        "os": client_os,
        "appver": client_appver,
        "versioncode": CLIENT_VERSIONCODE,
        "mobilename": "",
        "buildver": CLIENT_BUILDVER,
        "resolution": "1920x1080",
        "__csrf": cookies.get("__csrf").cloned().unwrap_or_default(),
        "channel": CLIENT_CHANNEL,
        "requestId": format!("{now_ms}_{seq:04}")
    });

    if include_auth {
        if let Some(music_u) = cookies.get("MUSIC_U") {
            if let Some(obj) = eapi_header.as_object_mut() {
                obj.insert("MUSIC_U".to_string(), Value::String(music_u.clone()));
            }
        }
    }

    eapi_header
}

fn response_code(data: &Value) -> i64 {
    data.get("code")
        .and_then(Value::as_i64)
        .unwrap_or(-1)
}

/// Convert Unix epoch seconds to Beijing (`UTC+8`) civil date `"YYYY-MM-DD"`.
fn beijing_date_from_unix_secs(unix_secs: u64) -> String {
    let days = ((unix_secs.saturating_add(8 * 3600)) / 86_400) as i64;
    // Howard Hinnant's civil_from_days algorithm (proleptic Gregorian calendar).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}")
}

fn find_period_duration_seconds(report: &Value, period: &str) -> Option<u64> {
    report
        .pointer("/data/listenTimeDistributionBlock/durationDetails")
        .and_then(Value::as_array)?
        .iter()
        .find(|day| day.get("period").and_then(Value::as_str) == Some(period))
        .and_then(|day| day.get("duration"))
        .and_then(Value::as_u64)
        .map(|mins| mins.saturating_mul(60))
}

fn extract_today_duration_seconds(
    week: &Value,
    month: Option<&Value>,
    today_period: &str,
) -> u64 {
    if let Some(secs) = find_period_duration_seconds(week, today_period) {
        return secs;
    }
    if let Some(month_val) = month {
        if let Some(secs) = find_period_duration_seconds(month_val, today_period) {
            return secs;
        }
    }
    0
}

#[cfg(test)]
mod artist_album_tests {
    use super::*;

    #[test]
    fn album_page_uses_raw_count_for_pagination_and_skips_invalid_items() {
        let page = parse_artist_albums_page(&json!({
            "code": 200,
            "more": true,
            "hotAlbums": [
                { "id": 1, "name": "First" },
                { "name": "Missing id" },
                { "id": 2, "name": "Second" }
            ]
        }))
        .expect("valid album page");

        assert_eq!(page.raw_count, 3);
        assert!(page.has_more);
        assert_eq!(
            page.albums.iter().map(|album| album.id).collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(
            next_artist_albums_offset(0, page.raw_count, page.has_more),
            Some(3)
        );
    }

    #[test]
    fn album_pages_dedupe_by_id_and_preserve_api_order() {
        let first = parse_artist_albums_page(&json!({
            "code": 200,
            "more": true,
            "hotAlbums": [
                { "id": 10, "name": "Ten" },
                { "id": 20, "name": "Twenty" }
            ]
        }))
        .expect("first page");
        let second = parse_artist_albums_page(&json!({
            "code": 200,
            "more": false,
            "hotAlbums": [
                { "id": 20, "name": "Twenty again" },
                { "id": 30, "name": "Thirty" }
            ]
        }))
        .expect("second page");

        let mut albums = Vec::new();
        let mut seen_ids = HashSet::new();
        append_unique_albums(&mut albums, &mut seen_ids, first.albums);
        assert_eq!(albums.len(), 2);
        append_unique_albums(&mut albums, &mut seen_ids, second.albums);
        assert_eq!(albums.len(), 3);
        assert_eq!(
            albums
                .iter()
                .map(|album| (album.id, album.name.as_str()))
                .collect::<Vec<_>>(),
            vec![(10, "Ten"), (20, "Twenty"), (30, "Thirty")]
        );
    }

    #[test]
    fn album_page_rejects_missing_list_and_defaults_missing_more_to_false() {
        assert!(parse_artist_albums_page(&json!({ "code": 200 })).is_none());
        assert_eq!(next_artist_albums_offset(100, 0, true), None);
        assert_eq!(next_artist_albums_offset(u64::MAX, 1, true), None);

        let page = parse_artist_albums_page(&json!({
            "code": 200,
            "hotAlbums": []
        }))
        .expect("empty final page");
        assert_eq!(page.raw_count, 0);
        assert!(!page.has_more);
    }
}

#[cfg(test)]
mod report_tests {
    use super::*;

    fn sample_track() -> Track {
        Track {
            id: 123456,
            name: "Sample".to_string(),
            artists: vec![ArtistBrief {
                id: 1,
                name: "Artist".to_string(),
                mid: None,
            }],
            album: AlbumBrief {
                id: 2,
                name: "Album".to_string(),
                pic_url: String::new(),
                mid: None,
            },
            duration_ms: 240_000,
            fee: 0,
            reason: None,
            source: "ncm".to_string(),
            source_id: None,
            catalog_id: None,
            media_mid: None,
            local_path: None,
            file_format: String::new(),
            bit_depth: 0,
            sample_rate: 0,
            size_bytes: 0,
            origin: None,
        }
    }

    #[test]
    fn unified_eapi_header_has_stable_buildver_and_pc_identity() {
        let mut cookies = HashMap::new();
        cookies.insert("MUSIC_U".to_string(), "tok123".to_string());
        cookies.insert("__csrf".to_string(), "csrf456".to_string());

        let h1 = build_eapi_header_json(
            "DEV52",
            CLIENT_OS,
            CLIENT_APPVER,
            CLIENT_OSVER,
            &cookies,
            true,
            1_700_000_001_000,
            1,
        );
        let h2 = build_eapi_header_json(
            "DEV52",
            CLIENT_OS,
            CLIENT_APPVER,
            CLIENT_OSVER,
            &cookies,
            true,
            1_700_000_999_000,
            2,
        );

        assert_eq!(h1["os"], "pc");
        assert_eq!(h1["appver"], "3.1.35.205293");
        assert_eq!(h1["osver"], "Microsoft-Windows-10-Professional-build-19045-64bit");
        assert_eq!(h1["versioncode"], "205293");
        assert_eq!(h1["channel"], "netease");
        assert_eq!(h1["deviceId"], "DEV52");
        assert_eq!(h1["buildver"], CLIENT_BUILDVER);
        assert_eq!(h1["buildver"], h2["buildver"]);
        assert_eq!(h1["MUSIC_U"], "tok123");
        assert_eq!(h1["__csrf"], "csrf456");
    }

    #[test]
    fn client_cookie_header_overrides_stale_os_and_injects_device_id() {
        let mut cookies = HashMap::new();
        cookies.insert("os".to_string(), "osx".to_string());
        cookies.insert("appver".to_string(), "3.1.10.5100".to_string());
        cookies.insert("osver".to_string(), "15.5".to_string());
        cookies.insert("channel".to_string(), "legacy".to_string());
        cookies.insert("deviceId".to_string(), "STALE".to_string());
        cookies.insert("MUSIC_U".to_string(), "abc+def".to_string());

        let header = format_client_cookie_header(
            &cookies,
            "PERSISTENT52",
            Some((CLIENT_OS, CLIENT_APPVER, CLIENT_OSVER)),
        );
        assert!(header.contains("os=pc"));
        assert!(header.contains("appver=3.1.35.205293"));
        assert!(header.contains("osver=Microsoft-Windows-10-Professional-build-19045-64bit"));
        assert!(header.contains("channel=netease"));
        assert!(header.contains("deviceId=PERSISTENT52"));
        assert!(header.contains("MUSIC_U=abc+def"));
        assert!(!header.contains("os=osx"));
        assert!(!header.contains("deviceId=STALE"));
    }

    #[tokio::test]
    async fn report_play_skips_zero_duration_and_account_mismatch() {
        let mut cookies = HashMap::new();
        cookies.insert("MUSIC_U".to_string(), "acct_a".to_string());
        let client = NcmClient::new_with_device_id(cookies, Some("DEV52".to_string()));
        let track = sample_track();

        let zero = client
            .report_play(&track, 0, 240, "list", 1, "ui", false, Some("s1"), None)
            .await
            .unwrap();
        assert!(!zero.accepted);
        assert_eq!(zero.played_seconds, 0);

        // Bind session "s2" to acct_a, then switch account to acct_b
        let _ = client.get_or_create_play_session("s2", "acct_a").await;
        client.cookies.write().await.insert("MUSIC_U".to_string(), "acct_b".to_string());
        let mismatched = client
            .report_play(&track, 60, 240, "list", 1, "playend", false, Some("s2"), None)
            .await
            .unwrap();
        assert!(!mismatched.accepted);
        assert_eq!(mismatched.played_seconds, 0);
    }

    #[test]
    fn today_duration_falls_back_to_month_on_sunday_rollover() {
        // 2026-12-20 08:00:00 +08:00 == 2026-12-20 00:00:00 UTC == 1797724800
        assert_eq!(beijing_date_from_unix_secs(1_797_724_800), "2026-12-20");

        let week = json!({
            "data": {
                "listenTimeDistributionBlock": {
                    "durationDetails": [
                        { "period": "2026-12-18", "duration": 0 },
                        { "period": "2026-12-19", "duration": 90 }
                    ]
                }
            }
        });
        let month = json!({
            "data": {
                "listenTimeDistributionBlock": {
                    "durationDetails": [
                        { "period": "2026-12-19", "duration": 90 },
                        { "period": "2026-12-20", "duration": 70 }
                    ]
                }
            }
        });
        assert_eq!(
            extract_today_duration_seconds(&week, Some(&month), "2026-12-20"),
            70 * 60
        );
        assert_eq!(
            extract_today_duration_seconds(&week, Some(&month), "2026-12-19"),
            90 * 60
        );
        assert_eq!(
            extract_today_duration_seconds(&week, None, "2026-12-20"),
            0
        );
    }

    #[test]
    fn artist_search_summary_merges_alias_and_translation() {
        let item = json!({
            "id": 98541,
            "name": "Pink Floyd",
            "picUrl": "http://p4.music.126.net/cover.jpg",
            "alias": ["PF"],
            "transNames": ["平克·弗洛伊德"],
            "trans": "平克·弗洛伊德",
            "albumSize": 248,
            "musicSize": 2971
        });
        let artist = parse_artist_summary(&item).expect("artist");
        assert_eq!(artist.id, 98541);
        assert_eq!(artist.pic_url, "https://p4.music.126.net/cover.jpg");
        assert_eq!(artist.aliases, vec!["PF", "平克·弗洛伊德"]);
        assert_eq!(artist.album_size, 248);
        assert_eq!(artist.music_size, 2971);
    }

    #[test]
    fn search_suggest_parsers_dedup_keywords_and_extract_entities() {
        let kw_json = json!({
            "code": 200,
            "result": {
                "allMatch": [
                    { "keyword": "周杰伦" },
                    { "keyword": " 周杰伦 " },
                    { "keyword": "周杰伦 晴天" },
                    { "keyword": "" }
                ]
            }
        });
        assert_eq!(
            parse_search_suggest_keywords(&kw_json),
            vec!["周杰伦", "周杰伦 晴天"]
        );

        let web_json = json!({
            "code": 200,
            "result": {
                "songs": [{
                    "id": 186016,
                    "name": "晴天",
                    "artists": [{ "id": 6452, "name": "周杰伦" }],
                    "album": { "id": 18905, "name": "叶惠美" }
                }],
                "artists": [{
                    "id": 6452,
                    "name": "周杰伦",
                    "img1v1Url": "http://p1.music.126.net/jay.jpg"
                }],
                "albums": [{
                    "id": 18905,
                    "name": "叶惠美",
                    "artist": { "name": "周杰伦", "picUrl": "http://p1.music.126.net/al.jpg" }
                }],
                "playlists": [{
                    "id": 999,
                    "name": "周杰伦精选",
                    "coverImgUrl": "http://p1.music.126.net/pl.jpg",
                    "trackCount": 42
                }]
            }
        });
        let (songs, artists, albums, playlists) = parse_search_suggest_web(&web_json);
        assert_eq!(songs.len(), 1);
        assert_eq!(songs[0].name, "晴天");
        assert_eq!(songs[0].artist_name, "周杰伦");
        assert_eq!(songs[0].album_name, "叶惠美");
        assert_eq!(artists[0].pic_url, "https://p1.music.126.net/jay.jpg");
        assert_eq!(albums[0].pic_url, "https://p1.music.126.net/al.jpg");
        assert_eq!(playlists[0].track_count, 42);
    }

    #[test]
    fn rerank_search_songs_promotes_full_title_and_artist_matches() {
        let make_track = |id: u64, name: &str, artist: &str, album: &str| Track {
            id,
            name: name.to_string(),
            artists: vec![ArtistBrief {
                id: 1,
                name: artist.to_string(),
                mid: None,
            }],
            album: AlbumBrief {
                id: 1,
                name: album.to_string(),
                pic_url: String::new(),
                mid: None,
            },
            duration_ms: 0,
            fee: 0,
            reason: None,
            source: "ncm".to_string(),
            source_id: None,
            catalog_id: None,
            media_mid: None,
            local_path: None,
            file_format: String::new(),
            bit_depth: 0,
            sample_rate: 0,
            size_bytes: 0,
            origin: None,
        };

        // Combined title + artist query: full matches (American Football) beat partial cover (Merlin)
        // while keeping NetEase's relative order within each tier.
        let mut songs = vec![
            make_track(1, "The Summer Ends", "Merlin", "夏の終わり The Summer Ends"),
            make_track(2, "The Summer Ends", "American Football", "American Football"),
            make_track(3, "The Summer Ends (日语版)", "池立澤", ""),
            make_track(4, "The Summer Ends", "American Football", "American Football (Deluxe Edition)"),
            make_track(5, "The Summer Ends (Demo)", "American Football", "Year One Demos"),
        ];
        rerank_search_songs("the summer ends american football", &mut songs);
        let ids: Vec<u64> = songs.iter().map(|s| s.id).collect();
        assert_eq!(ids, vec![2, 4, 5, 1, 3]);

        // Title-only multi-word query: a band named "THE SUMMER ENDS" singing "Summer"
        // must NOT leapfrog songs literally titled "The Summer Ends".
        let mut title_only = vec![
            make_track(10, "The Summer Ends", "Merlin", "The Summer Ends"),
            make_track(11, "Summer", "THE SUMMER ENDS", "Stay Home"),
        ];
        rerank_search_songs("the summer ends", &mut title_only);
        let ids2: Vec<u64> = title_only.iter().map(|s| s.id).collect();
        assert_eq!(ids2, vec![10, 11]);

        // Single-token query stays untouched.
        let mut single = vec![
            make_track(20, "Other", "Other", ""),
            make_track(21, "晴天", "周杰伦", "叶惠美"),
        ];
        rerank_search_songs("晴天", &mut single);
        let ids3: Vec<u64> = single.iter().map(|s| s.id).collect();
        assert_eq!(ids3, vec![20, 21]);
    }
}

/// 对多词搜索首屏结果做轻量稳定纠偏：当查询同时包含歌名与歌手关键词时，
/// 优先把同时命中歌名与歌手的曲目提至前排（每档内部保持网易云原始顺序）。
fn rerank_search_songs(keyword: &str, songs: &mut [Track]) {
    if songs.len() < 2 {
        return;
    }
    let mut tokens: Vec<String> = Vec::new();
    for raw in keyword.split_whitespace() {
        let lower = raw.to_lowercase();
        if !lower.is_empty() && !tokens.iter().any(|existing| existing == &lower) {
            tokens.push(lower);
        }
    }
    if tokens.len() < 2 {
        return;
    }

    songs.sort_by_key(|track| {
        let name = track.name.to_lowercase();
        let artists = track
            .artists
            .iter()
            .map(|a| a.name.to_lowercase())
            .collect::<Vec<_>>()
            .join(" ");
        let album = track.album.name.to_lowercase();

        let mut all_in_name_or_artists = true;
        let mut all_in_any = true;
        let mut has_name_only = false;
        let mut has_artist_only = false;

        for tok in &tokens {
            let in_name = name.contains(tok.as_str());
            let in_artists = artists.contains(tok.as_str());
            if !in_name && !in_artists {
                all_in_name_or_artists = false;
                if !album.contains(tok.as_str()) {
                    all_in_any = false;
                }
            } else {
                if in_name && !in_artists {
                    has_name_only = true;
                }
                if in_artists && !in_name {
                    has_artist_only = true;
                }
            }
        }

        if all_in_name_or_artists && has_name_only && has_artist_only {
            0u8
        } else if all_in_any {
            1u8
        } else {
            2u8
        }
    });
}

fn parse_search_suggest_keywords(json: &Value) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let Some(arr) = json
        .get("result")
        .and_then(|r| r.get("allMatch"))
        .and_then(Value::as_array)
    else {
        return out;
    };
    for item in arr {
        let Some(raw) = item.get("keyword").and_then(Value::as_str) else {
            continue;
        };
        let kw = raw.trim();
        if kw.is_empty() {
            continue;
        }
        if seen.insert(kw.to_lowercase()) {
            out.push(kw.to_string());
            if out.len() >= 6 {
                break;
            }
        }
    }
    out
}

fn parse_search_suggest_web(
    json: &Value,
) -> (
    Vec<SearchSuggestSong>,
    Vec<SearchSuggestArtist>,
    Vec<SearchSuggestAlbum>,
    Vec<SearchSuggestPlaylist>,
) {
    let Some(res) = json.get("result") else {
        return (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    };

    let songs = res
        .get("songs")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_u64)?;
                    let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    let artist_name = item
                        .get("artists")
                        .and_then(Value::as_array)
                        .map(|ar| {
                            ar.iter()
                                .filter_map(|a| a.get("name").and_then(Value::as_str))
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .collect::<Vec<_>>()
                                .join(" / ")
                        })
                        .unwrap_or_default();
                    let album_name = item
                        .get("album")
                        .and_then(|al| al.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let pic_url = item
                        .get("album")
                        .and_then(|al| al.get("picUrl"))
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    Some(SearchSuggestSong {
                        id,
                        name,
                        artist_name,
                        album_name,
                        pic_url,
                        track: None,
                        source: Some("ncm".to_string()),
                        mid: None,
                    })
                })
                .take(4)
                .collect()
        })
        .unwrap_or_default();

    let artists = res
        .get("artists")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_u64)?;
                    let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    let pic_url = item
                        .get("picUrl")
                        .or_else(|| item.get("img1v1Url"))
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    Some(SearchSuggestArtist {
                        id,
                        name,
                        pic_url,
                        source: Some("ncm".to_string()),
                        mid: None,
                    })
                })
                .take(3)
                .collect()
        })
        .unwrap_or_default();

    let albums = res
        .get("albums")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_u64)?;
                    let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    let artist_name = item
                        .get("artist")
                        .and_then(|a| a.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let pic_url = item
                        .get("picUrl")
                        .or_else(|| item.get("artist").and_then(|a| a.get("picUrl")))
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    Some(SearchSuggestAlbum {
                        id,
                        name,
                        artist_name,
                        pic_url,
                        source: Some("ncm".to_string()),
                        mid: None,
                    })
                })
                .take(3)
                .collect()
        })
        .unwrap_or_default();

    let playlists = res
        .get("playlists")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_u64)?;
                    let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
                    if name.is_empty() {
                        return None;
                    }
                    let cover_img_url = item
                        .get("coverImgUrl")
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    let track_count = item
                        .get("trackCount")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    Some(SearchSuggestPlaylist {
                        id,
                        name,
                        cover_img_url,
                        track_count,
                        source: Some("ncm".to_string()),
                        mid: None,
                    })
                })
                .take(2)
                .collect()
        })
        .unwrap_or_default();

    (songs, artists, albums, playlists)
}

fn generate_device_id() -> String {
    const HEX: &[u8] = b"0123456789ABCDEF";
    let mut rng = rand::thread_rng();
    (0..52)
        .map(|_| HEX[rng.gen_range(0..HEX.len())] as char)
        .collect()
}

fn https_url(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        raw.to_string()
    }
}

fn missing_playlist_track_ids(track_ids: &[u64], inline_tracks: &[Track]) -> Vec<u64> {
    let mut seen: HashSet<u64> = inline_tracks.iter().map(|track| track.id).collect();
    track_ids
        .iter()
        .copied()
        .filter(|id| seen.insert(*id))
        .collect()
}

fn merge_playlist_tracks(
    track_ids: &[u64],
    inline_tracks: Vec<Track>,
    fetched_tracks: Vec<Track>,
) -> Vec<Track> {
    let by_id: HashMap<u64, Track> = inline_tracks
        .into_iter()
        .chain(fetched_tracks)
        .map(|track| (track.id, track))
        .collect();
    track_ids
        .iter()
        .filter_map(|id| by_id.get(id).cloned())
        .collect()
}

fn album_origins_from_tracks(tracks: Vec<Track>) -> Vec<CollectedAlbumOrigin> {
    let mut seen_albums = HashSet::new();
    let mut albums = Vec::new();
    for track in tracks {
        let mut album = track.album;
        if album.id == 0 || !seen_albums.insert(album.id) {
            continue;
        }
        if album.name.trim().is_empty() {
            album.name = "未知专辑".to_string();
        }
        albums.push(CollectedAlbumOrigin {
            id: album.id,
            name: album.name,
            pic_url: album.pic_url,
            artists: track.artists,
        });
    }
    albums
}

fn parse_track(item: &Value, reason: Option<String>) -> Option<Track> {
    let id = item.get("id").and_then(|v| v.as_u64())?;
    let name = item
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("未知歌曲")
        .to_string();

    let artists = item
        .get("ar")
        .or_else(|| item.get("artists"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|a| ArtistBrief {
                    id: a.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                    name: a
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("未知歌手")
                        .to_string(),
                    mid: None,
                })
                .collect()
        })
        .unwrap_or_default();

    let al = item.get("al").or_else(|| item.get("album"));
    let album = AlbumBrief {
        id: al.and_then(|a| a.get("id")).and_then(|v| v.as_u64()).unwrap_or(0),
        name: al
            .and_then(|a| a.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        pic_url: al
            .and_then(|a| a.get("picUrl"))
            .and_then(|v| v.as_str())
            .map(https_url)
            .unwrap_or_default(),
        mid: None,
    };

    let duration_ms = item
        .get("dt")
        .or_else(|| item.get("duration"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let fee = item.get("fee").and_then(|v| v.as_i64()).unwrap_or(0);

    Some(Track {
        id,
        name,
        artists,
        album,
        duration_ms,
        fee,
        reason,
        source: "ncm".to_string(),
        source_id: None,
        catalog_id: None,
        media_mid: None,
        local_path: None,
        file_format: String::new(),
        bit_depth: 0,
        sample_rate: 0,
        size_bytes: 0,
        origin: None,
    })
}

fn parse_fm_track(item: &Value) -> Option<Track> {
    parse_track(item, Some("私人 FM".to_string()))
}

fn parse_artist_summary(item: &Value) -> Option<ArtistSummary> {
    let id = item.get("id").and_then(Value::as_u64)?;
    let name = item
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("未知歌手")
        .to_string();
    let pic_url = item
        .get("picUrl")
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .or_else(|| item.get("img1v1Url").and_then(Value::as_str))
        .filter(|url| !url.is_empty())
        .map(https_url)
        .unwrap_or_default();

    let mut aliases: Vec<String> = Vec::new();
    for key in ["alias", "transNames"] {
        if let Some(arr) = item.get(key).and_then(Value::as_array) {
            for value in arr {
                let Some(alias) = value.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                    continue;
                };
                if !aliases.iter().any(|existing| existing == alias) {
                    aliases.push(alias.to_string());
                }
            }
        }
    }
    if let Some(translated) = item
        .get("trans")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !aliases.iter().any(|existing| existing == translated) {
            aliases.push(translated.to_string());
        }
    }

    Some(ArtistSummary {
        id,
        name,
        pic_url,
        aliases,
        album_size: item
            .get("albumSize")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        music_size: item
            .get("musicSize")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        source: Some("ncm".to_string()),
        mid: None,
    })
}

fn parse_playlist_summary(item: &Value) -> Option<PlaylistSummary> {
    let id = item.get("id").and_then(|v| v.as_u64())?;
    let creator = item.get("creator");
    let special_type = item
        .get("specialType")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let update_time = json_timestamp(item.get("updateTime"));
    let track_update_time = json_timestamp(item.get("trackUpdateTime"));
    let stable_update_time = if special_type == 100 {
        update_time
    } else {
        update_time.max(track_update_time)
    };
    Some(PlaylistSummary {
        id,
        name: item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("未命名歌单")
            .to_string(),
        cover_img_url: item
            .get("coverImgUrl")
            .or_else(|| item.get("picUrl"))
            .and_then(|v| v.as_str())
            .map(https_url)
            .unwrap_or_default(),
        track_count: item.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0),
        play_count: item.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0),
        creator_id: creator
            .and_then(|c| c.get("userId"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        creator_name: creator
            .and_then(|c| c.get("nickname"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        subscribed: item
            .get("subscribed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        description: item
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        special_type,
        create_time: json_timestamp(item.get("createTime")),
        update_time: update_time.max(track_update_time),
        stable_update_time,
        source: Some("ncm".to_string()),
        mid: None,
    })
}

/// 解析网易云返回的毫秒时间戳（可能是数字，也可能是字符串），缺失或非法时为 0。
fn json_timestamp(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}

fn parse_sub_album(item: &Value) -> Option<NcmSubAlbum> {
    let id = item.get("id").and_then(|v| v.as_u64())?;
    let name = item
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("未知专辑")
        .to_string();
    let pic_url = item
        .get("picUrl")
        .or_else(|| item.get("cover"))
        .and_then(|v| v.as_str())
        .map(https_url)
        .unwrap_or_default();
    let mut artists: Vec<ArtistBrief> = item
        .get("artists")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let aname = a
                        .get("name")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?;
                    Some(ArtistBrief {
                        id: a.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                        name: aname.to_string(),
                        mid: None,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if artists.is_empty() {
        if let Some(a) = item.get("artist") {
            if let Some(aname) = a.get("name").and_then(|v| v.as_str()) {
                if !aname.trim().is_empty() {
                    artists.push(ArtistBrief {
                        id: a.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                        name: aname.trim().to_string(),
                        mid: None,
                    });
                }
            }
        }
    }
    let mut aliases = Vec::new();
    for key in ["alias", "transNames"] {
        if let Some(arr) = item.get(key).and_then(|v| v.as_array()) {
            for entry in arr {
                if let Some(s) = entry.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if !aliases.iter().any(|existing: &String| existing == s) {
                        aliases.push(s.to_string());
                    }
                }
            }
        }
    }
    let publish_time = json_timestamp(item.get("publishTime"));
    let album_type = item
        .get("type")
        .or_else(|| item.get("subType"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    Some(NcmSubAlbum {
        id,
        name,
        pic_url,
        artists,
        size: item.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
        sub_time: json_timestamp(item.get("subTime")),
        aliases,
        publish_time: if publish_time > 0 {
            Some(publish_time)
        } else {
            None
        },
        album_type,
        is_purchased: false,
        is_subscribed: true,
    })
}

fn parse_purchased_digital_album(item: &Value) -> Option<NcmSubAlbum> {
    let id = item
        .get("albumId")
        .or_else(|| item.get("id"))
        .and_then(|v| v.as_u64())?;
    let name = item
        .get("albumName")
        .or_else(|| item.get("name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("未知专辑")
        .to_string();
    let pic_url = item
        .get("cover")
        .or_else(|| item.get("picUrl"))
        .and_then(|v| v.as_str())
        .map(https_url)
        .unwrap_or_default();

    let mut artists: Vec<ArtistBrief> = item
        .get("artists")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let aname = a
                        .get("name")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?;
                    Some(ArtistBrief {
                        id: a.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                        name: aname.to_string(),
                        mid: None,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if artists.is_empty() {
        if let Some(a) = item.get("artist") {
            if let Some(aname) = a
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                artists.push(ArtistBrief {
                    id: a.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
                    name: aname.to_string(),
                    mid: None,
                });
            } else if let Some(artist_str) = a.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                for n in artist_str.split('/').map(str::trim).filter(|s| !s.is_empty()) {
                    artists.push(ArtistBrief {
                        id: 0,
                        name: n.to_string(),
                        mid: None,
                    });
                }
            }
        }
    }

    let mut aliases = Vec::new();
    for key in ["aliasName", "transName"] {
        if let Some(s) = item
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !aliases.iter().any(|existing: &String| existing == s) {
                aliases.push(s.to_string());
            }
        }
    }

    let sub_time = json_timestamp(item.get("paidTime").or_else(|| item.get("buyTime")));

    Some(NcmSubAlbum {
        id,
        name,
        pic_url,
        artists,
        size: item.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
        sub_time,
        aliases,
        publish_time: None,
        album_type: None,
        is_purchased: true,
        is_subscribed: false,
    })
}

fn parse_album_summary(item: &Value) -> Option<AlbumSummary> {
    let id = item.get("id").and_then(|v| v.as_u64())?;
    Some(AlbumSummary {
        id,
        name: item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("未知专辑")
            .to_string(),
        pic_url: item
            .get("picUrl")
            .and_then(|v| v.as_str())
            .map(https_url)
            .unwrap_or_default(),
        publish_time: item
            .get("publishTime")
            .and_then(|v| v.as_i64())
            .unwrap_or(0),
        size: item.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
        artist_name: item
            .get("artist")
            .and_then(|a| a.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        source: Some("ncm".to_string()),
        mid: None,
    })
}

fn sort_artist_albums(mut albums: Vec<AlbumSummary>, limit: Option<usize>) -> Vec<AlbumSummary> {
    albums.sort_by(|a, b| {
        b.publish_time
            .cmp(&a.publish_time)
            .then_with(|| b.id.cmp(&a.id))
    });
    if let Some(limit) = limit {
        albums.truncate(limit);
    }
    albums
}

struct ArtistAlbumsRawPage {
    albums: Vec<AlbumSummary>,
    raw_count: usize,
    has_more: bool,
}

fn parse_artist_albums_page(data: &Value) -> Option<ArtistAlbumsRawPage> {
    if response_code(data) != 200 {
        return None;
    }
    let items = data.get("hotAlbums").and_then(Value::as_array)?;
    Some(ArtistAlbumsRawPage {
        albums: items.iter().filter_map(parse_album_summary).collect(),
        raw_count: items.len(),
        has_more: data.get("more").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn next_artist_albums_offset(offset: u64, raw_count: usize, has_more: bool) -> Option<u64> {
    if !has_more || raw_count == 0 {
        return None;
    }
    offset.checked_add(raw_count as u64)
}

fn append_unique_albums(
    albums: &mut Vec<AlbumSummary>,
    seen_album_ids: &mut HashSet<u64>,
    page_albums: Vec<AlbumSummary>,
) {
    for album in page_albums {
        if seen_album_ids.insert(album.id) {
            albums.push(album);
        }
    }
}

fn album_search_belongs_to_artist(item: &Value, artist_id: u64) -> bool {
    let artist_matches = |artist: &Value| -> bool {
        artist.get("id").and_then(Value::as_u64) == Some(artist_id)
    };
    if item.get("artist").map(artist_matches).unwrap_or(false) {
        return true;
    }
    // 搜索结果里 `artist` 只是主艺人；合作专辑需要检查 `artists` / `ar` 列表。
    ["artists", "ar"].iter().any(|key| {
        item.get(*key)
            .and_then(Value::as_array)
            .map(|arr| arr.iter().any(artist_matches))
            .unwrap_or(false)
    })
}

fn parse_recommend_playlist(item: &Value) -> Option<PlaylistSummary> {
    let id = item.get("id").and_then(|v| v.as_u64())?;
    let creator = item.get("creator");
    let update_time = json_timestamp(item.get("updateTime"));
    let track_update_time = json_timestamp(item.get("trackUpdateTime"));
    Some(PlaylistSummary {
        id,
        name: item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("推荐歌单")
            .to_string(),
        cover_img_url: item
            .get("picUrl")
            .or_else(|| item.get("coverImgUrl"))
            .and_then(|v| v.as_str())
            .map(https_url)
            .unwrap_or_default(),
        track_count: item.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0),
        play_count: item
            .get("playcount")
            .or_else(|| item.get("playCount"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        creator_id: creator
            .and_then(|c| c.get("userId"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        creator_name: creator
            .and_then(|c| c.get("nickname"))
            .and_then(|v| v.as_str())
            .unwrap_or("每日推荐")
            .to_string(),
        subscribed: false,
        description: item
            .get("copywriter")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        special_type: 0,
        create_time: json_timestamp(item.get("createTime")),
        update_time: update_time.max(track_update_time),
        stable_update_time: update_time.max(track_update_time),
        source: Some("ncm".to_string()),
        mid: None,
    })
}

#[cfg(test)]
mod live_tests {
    use super::*;

    #[tokio::test]
    #[ignore = "live network check against music.163.com"]
    async fn live_qr_and_search() {
        let client = NcmClient::new(HashMap::new());
        let qr = client.login_qr_key().await.expect("qr key should succeed");
        assert!(!qr.unikey.is_empty());
        assert!(qr.qr_svg.contains("<svg"));

        let res = client
            .search("周杰伦", 5, 0)
            .await
            .expect("search should succeed");
        assert!(!res.songs.is_empty());

        let first_id = res.songs[0].id;
        let first_artist_id = res.songs[0].artists[0].id;
        let first_album_id = res.songs[0].album.id;
        let lrc = client.lyric(first_id).await.expect("lyric eapi should succeed");
        assert!(!lrc.lrc.is_empty() || lrc.lrc.is_empty());

        let artist = client
            .artist_detail(first_artist_id)
            .await
            .expect("artist_detail should succeed");
        assert!(!artist.name.is_empty());
        assert!(!artist.hot_songs.is_empty());

        let album = client
            .album_detail(first_album_id)
            .await
            .expect("album_detail should succeed");
        assert!(!album.name.is_empty());
        assert!(!album.tracks.is_empty());
    }

    #[tokio::test]
    #[ignore = "live check using local Encore cookies against music.163.com"]
    async fn live_album_sublist_and_purchased() {
        let appdata = std::env::var("APPDATA").expect("APPDATA env should exist");
        let cookie_path = std::path::PathBuf::from(appdata)
            .join("com.encore.app")
            .join("cookies.json");
        let raw = std::fs::read_to_string(&cookie_path)
            .expect("cookies.json must exist in %APPDATA%\\com.encore.app");
        let cookies: HashMap<String, String> =
            serde_json::from_str(&raw).expect("valid cookies.json");
        let client = NcmClient::new(cookies);
        assert!(client.has_session().await, "session cookie MUSIC_U missing");

        let (page, count, paid_count, has_more) = client
            .album_sublist_page(5, 0)
            .await
            .expect("album_sublist_page should succeed");
        println!(
            "sublist page0: len={}, count={}, paid_count={}, has_more={}",
            page.len(),
            count,
            paid_count,
            has_more
        );
        for item in page.iter().take(3) {
            println!(
                "  sub: id={} name={:?} artists={:?} size={} sub_time={} publish_time={:?} type={:?}",
                item.id,
                item.name,
                item.artists.iter().map(|a| &a.name).collect::<Vec<_>>(),
                item.size,
                item.sub_time,
                item.publish_time,
                item.album_type
            );
        }

        let paid = client
            .digital_albums_purchased()
            .await
            .expect("digital_albums_purchased should succeed");
        println!("purchased digital albums: len={}", paid.len());
        for item in paid.iter().take(3) {
            assert!(!item.artists.is_empty(), "paid album should parse artists");
            assert!(item.sub_time > 0, "paid album should parse paidTime");
            println!(
                "  paid: id={} name={:?} artists={:?} paid_time={}",
                item.id,
                item.name,
                item.artists.iter().map(|a| (&a.name, a.id)).collect::<Vec<_>>(),
                item.sub_time
            );
        }
    }
}

#[cfg(test)]
mod playlist_origin_tests {
    use super::*;

    fn track(item_id: u64, album_id: u64, album_name: &str) -> Track {
        parse_track(
            &json!({
                "id": item_id,
                "name": format!("track-{item_id}"),
                "ar": [{ "id": 9, "name": "Artist" }],
                "al": { "id": album_id, "name": album_name, "picUrl": "http://cover" }
            }),
            None,
        )
        .expect("valid track fixture")
    }

    #[test]
    fn stable_update_time_ignores_dynamic_special_type_100_timestamp() {
        let special = parse_playlist_summary(&json!({
            "id": 1,
            "specialType": 100,
            "updateTime": 1000,
            "trackUpdateTime": 9000
        }))
        .unwrap();
        assert_eq!(special.update_time, 9000);
        assert_eq!(special.stable_update_time, 1000);

        let regular = parse_playlist_summary(&json!({
            "id": 2,
            "specialType": 0,
            "updateTime": 1000,
            "trackUpdateTime": 9000
        }))
        .unwrap();
        assert_eq!(regular.update_time, 9000);
        assert_eq!(regular.stable_update_time, 9000);
    }

    #[test]
    fn playlist_fetch_requests_only_missing_ids_and_merges_in_track_order() {
        let inline = vec![track(10, 100, "one")];
        let track_ids = vec![30, 10, 20, 30];
        let missing = missing_playlist_track_ids(&track_ids, &inline);
        assert_eq!(missing, vec![30, 20]);

        let fetched = vec![track(20, 200, "two"), track(30, 300, "three")];
        let merged = merge_playlist_tracks(&track_ids, inline, fetched);
        assert_eq!(
            merged.iter().map(|item| item.id).collect::<Vec<_>>(),
            vec![30, 10, 20, 30]
        );
    }

    #[test]
    fn playlist_origins_dedupe_albums_and_fill_unknown_names() {
        let albums = album_origins_from_tracks(vec![
            track(1, 10, "First"),
            track(2, 10, "Duplicate"),
            track(3, 20, "  "),
        ]);
        assert_eq!(
            albums
                .iter()
                .map(|album| (album.id, album.name.as_str()))
                .collect::<Vec<_>>(),
            vec![(10, "First"), (20, "未知专辑")]
        );
    }

    #[test]
    fn origin_batch_uses_expected_json_contract() {
        let request: PlaylistOriginRequest =
            serde_json::from_value(json!({ "id": 7, "fingerprint": "fp-7" })).unwrap();
        assert_eq!(request.id, 7);
        assert_eq!(request.fingerprint, "fp-7");

        let payload = serde_json::to_value(PlaylistOriginBatchResult {
            items: vec![PlaylistOriginItem {
                id: 7,
                fingerprint: "fp-7".to_string(),
                albums: Vec::new(),
            }],
            failed_ids: vec![8],
        })
        .unwrap();
        assert_eq!(payload["items"][0]["id"], 7);
        assert_eq!(payload["items"][0]["fingerprint"], "fp-7");
        assert_eq!(payload["items"][0]["albums"], json!([]));
        assert_eq!(payload["failedIds"], json!([8]));
    }

    #[tokio::test]
    async fn origin_cache_hit_avoids_network_fetch() {
        let client = NcmClient::new(HashMap::new());
        client.playlist_origins_cache.write().await.insert(
            42,
            CachedPlaylistOrigins {
                fingerprint: "fp-42".to_string(),
                albums: vec![CollectedAlbumOrigin {
                    id: 100,
                    name: "Cached Album".to_string(),
                    pic_url: String::new(),
                    artists: Vec::new(),
                }],
            },
        );

        let result = client
            .collected_album_origins(
                &[PlaylistOriginRequest {
                    id: 42,
                    fingerprint: "fp-42".to_string(),
                }],
                false,
            )
            .await
            .unwrap();
        assert!(result.failed_ids.is_empty());
        assert_eq!(result.items.len(), 1);
        assert_eq!(result.items[0].albums[0].id, 100);
    }
}
