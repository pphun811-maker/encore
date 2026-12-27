pub mod player;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine as _;
use futures_util::StreamExt as _;
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, ORIGIN, REFERER, USER_AGENT};
use reqwest::Method;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, RwLock};

use crate::ncm::models::{
    AlbumBrief, AlbumDetail, AlbumSummary, AmAccountInfo, ArtistAlbumsPage, ArtistBrief,
    ArtistDetail, ArtistSummary, LyricData, PlaylistDetail, PlaylistSummary, SearchResult,
    SearchSuggestAlbum, SearchSuggestArtist, SearchSuggestPlaylist, SearchSuggestResult,
    SearchSuggestSong, Track, UserProfile,
};
use crate::storage::{AmSessionData, Storage};

const AM_WEB_ORIGIN: &str = "https://music.apple.com";
const AM_REFERER: &str = "https://music.apple.com/";
const AM_API_BASE: &str = "https://amp-api.music.apple.com";
const AM_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const DEFAULT_STOREFRONT: &str = "us";
const DEV_TOKEN_MAX_AGE_SECS: u64 = 12 * 3600;
const DEV_TOKEN_EXP_MARGIN_SECS: u64 = 3600;
const MAX_PLAYLIST_PAGES: usize = 10;
const MAX_PLAYLIST_TRACKS: usize = 1000;
const MAX_SEARCH_LIMIT: u32 = 25;
const AM_ARTWORK_SIZE: u32 = 600;
const JS_SAFE_MAX_U64: u64 = 0x001F_FFFF_FFFF_FFFF; // 2^53 - 1
const AM_HASH_NAMESPACE_BIT: u64 = 0x0010_0000_0000_0000; // Disjoint from typical numeric catalog IDs

#[derive(Clone)]
pub struct AmClient {
    http: reqwest::Client,
    storage: Arc<Storage>,
    session: Arc<RwLock<AmSessionData>>,
    dev_token_lock: Arc<Mutex<()>>,
}

#[derive(Debug)]
enum AmpError {
    Unauthorized(String),
    Forbidden(String),
    NotFound(String),
    Http(u16, String),
    Other(String),
}

impl std::fmt::Display for AmpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AmpError::Unauthorized(s)
            | AmpError::Forbidden(s)
            | AmpError::NotFound(s)
            | AmpError::Other(s) => f.write_str(s),
            AmpError::Http(code, s) => write!(f, "Apple Music HTTP {code}: {s}"),
        }
    }
}

impl AmClient {
    pub fn new(initial: AmSessionData, storage: Arc<Storage>) -> Self {
        let mut default_headers = HeaderMap::new();
        default_headers.insert(USER_AGENT, HeaderValue::from_static(AM_USER_AGENT));
        default_headers.insert(ORIGIN, HeaderValue::from_static(AM_WEB_ORIGIN));
        default_headers.insert(REFERER, HeaderValue::from_static(AM_REFERER));

        let http = reqwest::Client::builder()
            .default_headers(default_headers)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .expect("failed to build Apple Music HTTP client");

        Self {
            http,
            storage,
            session: Arc::new(RwLock::new(initial)),
            dev_token_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn http_client(&self) -> &reqwest::Client {
        &self.http
    }

    pub async fn media_user_token(&self) -> Option<String> {
        let guard = self.session.read().await;
        let trimmed = guard.media_user_token.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }

    pub async fn storefront(&self) -> String {
        let guard = self.session.read().await;
        normalize_storefront(&guard.storefront)
    }

    /// Ensure a valid Apple Music web developer token (cached in memory + `am-session.json`).
    /// Auto-scrapes `music.apple.com` when missing, expired, or older than 12 hours.
    pub async fn ensure_dev_token(&self) -> Result<String, String> {
        let now = now_unix_secs();
        {
            let guard = self.session.read().await;
            if is_dev_token_fresh(&guard.dev_token, guard.dev_token_fetched_at, now) {
                return Ok(guard.dev_token.clone());
            }
        }

        let _refresh_guard = self.dev_token_lock.lock().await;
        let now = now_unix_secs();
        {
            let guard = self.session.read().await;
            if is_dev_token_fresh(&guard.dev_token, guard.dev_token_fetched_at, now) {
                return Ok(guard.dev_token.clone());
            }
        }

        self.scrape_and_store_dev_token().await
    }

    pub async fn refresh_dev_token(&self) -> Result<String, String> {
        let _refresh_guard = self.dev_token_lock.lock().await;
        self.scrape_and_store_dev_token().await
    }

    async fn scrape_and_store_dev_token(&self) -> Result<String, String> {
        let token = fetch_web_dev_token(&self.http).await?;
        let snapshot = {
            let mut guard = self.session.write().await;
            guard.dev_token = token.clone();
            guard.dev_token_fetched_at = now_unix_secs();
            guard.clone()
        };
        let _ = self.storage.save_am_session(&snapshot);
        Ok(token)
    }

    /// Parse and store a bare `media-user-token` or a semicolon-delimited Cookie header.
    pub async fn import_token(&self, raw: &str) -> Result<String, String> {
        let token = extract_media_user_token(raw)
            .ok_or_else(|| "未识别到有效的 media-user-token，请粘贴令牌值或包含 media-user-token= 的 Cookie".to_string())?;
        let snapshot = {
            let mut guard = self.session.write().await;
            guard.media_user_token = token.clone();
            guard.clone()
        };
        self.storage.save_am_session(&snapshot)?;
        Ok(token)
    }

    pub async fn clear_session(&self) -> Result<(), String> {
        {
            let mut guard = self.session.write().await;
            *guard = AmSessionData::default();
        }
        self.storage.clear_am_session()
    }

    async fn set_storefront(&self, storefront: &str) {
        let sf = normalize_storefront(storefront);
        let snapshot = {
            let mut guard = self.session.write().await;
            if guard.storefront == sf {
                return;
            }
            guard.storefront = sf;
            guard.clone()
        };
        let _ = self.storage.save_am_session(&snapshot);
    }

    async fn amp_request(
        &self,
        method: Method,
        path_or_url: &str,
        query: Option<&[(&str, String)]>,
        body: Option<&Value>,
        require_user_token: bool,
    ) -> Result<Value, AmpError> {
        let url = resolve_amp_url(path_or_url)?;
        let user_token = self.media_user_token().await;
        if require_user_token && user_token.is_none() {
            return Err(AmpError::Unauthorized("请先登录 Apple Music".to_string()));
        }

        let mut dev_token = self.ensure_dev_token().await.map_err(AmpError::Other)?;
        for attempt in 0..2 {
            let mut req = self
                .http
                .request(method.clone(), &url)
                .header(AUTHORIZATION, format!("Bearer {dev_token}"))
                .header(ORIGIN, AM_WEB_ORIGIN)
                .header(REFERER, AM_REFERER);
            if let Some(ref mut_tok) = user_token {
                req = req.header("Music-User-Token", mut_tok);
            }
            if let Some(q) = query {
                req = req.query(q);
            }
            if let Some(b) = body {
                req = req.json(b);
            }

            let resp = req
                .send()
                .await
                .map_err(|e| AmpError::Other(format!("Apple Music 网络请求失败: {e}")))?;
            let status = resp.status();

            if status == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 {
                // Developer token may have rotated; force-refresh once and retry.
                if let Ok(fresh) = self.refresh_dev_token().await {
                    dev_token = fresh;
                    continue;
                }
            }

            if status == reqwest::StatusCode::NO_CONTENT {
                return Ok(Value::Null);
            }

            let text = resp
                .text()
                .await
                .map_err(|e| AmpError::Other(format!("读取 Apple Music 响应失败: {e}")))?;

            if status.is_success() {
                if text.trim().is_empty() {
                    return Ok(Value::Null);
                }
                return serde_json::from_str(&text)
                    .map_err(|e| AmpError::Other(format!("解析 Apple Music 响应失败: {e}")));
            }

            let detail = extract_amp_error_detail(&text);
            return Err(match status.as_u16() {
                401 => AmpError::Unauthorized(if detail.is_empty() {
                    "Apple Music 登录已过期".to_string()
                } else {
                    detail
                }),
                403 => AmpError::Forbidden(if detail.is_empty() {
                    "Apple Music 拒绝访问，请检查令牌或订阅状态".to_string()
                } else {
                    detail
                }),
                404 => AmpError::NotFound(if detail.is_empty() {
                    "未找到对应的 Apple Music 内容".to_string()
                } else {
                    detail
                }),
                code => AmpError::Http(code, detail),
            });
        }

        Err(AmpError::Unauthorized("Apple Music 认证失败".to_string()))
    }

    /// Validate current `media-user-token` via `/v1/me/storefront` and probe subscription status.
    /// Returns `Ok(None)` when signed out or token expired/rejected.
    pub async fn account_info(&self) -> Result<Option<AmAccountInfo>, String> {
        if self.media_user_token().await.is_none() {
            return Ok(None);
        }

        let sf_json = match self
            .amp_request(Method::GET, "/v1/me/storefront", None, None, true)
            .await
        {
            Ok(v) => v,
            Err(AmpError::Unauthorized(_)) | Err(AmpError::Forbidden(_)) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };

        let first = sf_json
            .get("data")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first());
        let sf = first
            .and_then(|d| d.get("id"))
            .and_then(Value::as_str)
            .map(normalize_storefront)
            .unwrap_or_else(|| DEFAULT_STOREFRONT.to_string());
        let region_name = first
            .and_then(|d| d.pointer("/attributes/name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        self.set_storefront(&sf).await;

        let mut has_subscription = false;
        if let Ok(acct_json) = self
            .amp_request(
                Method::GET,
                "/v1/me/account",
                Some(&[("meta", "subscription".to_string())]),
                None,
                true,
            )
            .await
        {
            has_subscription = acct_json
                .pointer("/meta/subscription/active")
                .and_then(Value::as_bool)
                .unwrap_or(false);
        }

        let sf_upper = sf.to_ascii_uppercase();
        let profile = UserProfile {
            user_id: stable_am_id(&format!("user:{sf}")),
            nickname: format!("Apple Music ({sf_upper})"),
            avatar_url: String::new(),
            vip_type: if has_subscription { 1 } else { 0 },
            signature: region_name,
        };

        Ok(Some(AmAccountInfo {
            profile,
            storefront: sf,
            has_subscription,
        }))
    }

    async fn fetch_library_playlist_items(&self) -> Result<Vec<Value>, String> {
        let mut items_out = Vec::new();
        let mut next_path = Some("/v1/me/library/playlists?limit=100".to_string());

        for _ in 0..MAX_PLAYLIST_PAGES {
            let Some(path) = next_path.take() else {
                break;
            };
            let json = self
                .amp_request(Method::GET, &path, None, None, true)
                .await
                .map_err(|e| e.to_string())?;
            if let Some(items) = json.get("data").and_then(Value::as_array) {
                items_out.extend(items.iter().cloned());
            }
            next_path = next_page_path(&json);
        }

        Ok(items_out)
    }

    /// Library playlist list responses omit `trackCount`, so read `meta.total`
    /// from the tracks endpoint with the smallest possible page.
    async fn library_playlist_track_count(&self, playlist_id: &str) -> Result<u64, String> {
        let path = format!("/v1/me/library/playlists/{playlist_id}/tracks?limit=1");
        let json = self
            .amp_request(Method::GET, &path, None, None, true)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(total) = json.pointer("/meta/total").and_then(Value::as_u64) {
            return Ok(total);
        }
        Ok(json
            .get("data")
            .and_then(Value::as_array)
            .map(|arr| arr.len() as u64)
            .unwrap_or(0))
    }

    /// Find the library-playlist id (`p.…`) of a saved catalog playlist (`pl.…`).
    async fn library_playlist_id_for_catalog(
        &self,
        catalog_id: &str,
    ) -> Result<Option<String>, String> {
        let target = catalog_id.trim();
        if target.is_empty() {
            return Ok(None);
        }
        for item in self.fetch_library_playlist_items().await? {
            let global_id = item
                .pointer("/attributes/playParams/globalId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !global_id.is_empty() && global_id.eq_ignore_ascii_case(target) {
                if let Some(id) = item.get("id").and_then(Value::as_str) {
                    return Ok(Some(id.to_string()));
                }
            }
        }
        Ok(None)
    }

    pub async fn user_playlists(&self) -> Result<Vec<PlaylistSummary>, String> {
        let mut playlists = Vec::new();
        let mut seen = HashSet::new();
        for item in self.fetch_library_playlist_items().await? {
            if let Some(summary) = parse_am_playlist_summary(&item, true) {
                let key = summary.mid.clone().unwrap_or_else(|| summary.id.to_string());
                if seen.insert(key) {
                    playlists.push(summary);
                }
            }
        }

        // Library playlist responses never include `trackCount`; fill counts from
        // the tracks endpoint's `meta.total` (small bounded concurrency).
        let pending: Vec<(usize, String)> = playlists
            .iter()
            .enumerate()
            .filter(|(_, p)| p.track_count == 0)
            .filter_map(|(idx, p)| p.mid.clone().map(|mid| (idx, mid)))
            .collect();
        if !pending.is_empty() {
            let updates: Vec<(usize, u64)> =
                futures_util::stream::iter(pending.into_iter().map(|(idx, mid)| {
                    let client = self.clone();
                    async move {
                        let count = client
                            .library_playlist_track_count(&mid)
                            .await
                            .unwrap_or(0);
                        (idx, count)
                    }
                }))
                .buffer_unordered(4)
                .collect()
                .await;
            for (idx, count) in updates {
                if let Some(playlist) = playlists.get_mut(idx) {
                    playlist.track_count = count;
                }
            }
        }

        // Keep favorite songs playlist pinned first if present.
        if let Some(pos) = playlists.iter().position(|p| p.special_type == 5) {
            if pos > 0 {
                let fav = playlists.remove(pos);
                playlists.insert(0, fav);
            }
        }

        Ok(playlists)
    }

    pub async fn playlist_detail(&self, playlist_id: &str) -> Result<PlaylistDetail, String> {
        let id = playlist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        }

        let is_library = is_library_playlist_id(id);
        let sf = self.storefront().await;
        let meta_path = if is_library {
            format!("/v1/me/library/playlists/{id}")
        } else {
            format!("/v1/catalog/{sf}/playlists/{id}")
        };
        let meta_json = if is_library {
            self.amp_request(Method::GET, &meta_path, None, None, true)
                .await
                .map_err(|e| e.to_string())?
        } else {
            let query = [("extend", "inFavorites".to_string())];
            self.amp_request(Method::GET, &meta_path, Some(&query), None, false)
                .await
                .map_err(|e| e.to_string())?
        };
        let item = meta_json
            .get("data")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .ok_or_else(|| "未找到 Apple Music 歌单".to_string())?;

        let mut detail = parse_am_playlist_detail_header(item, id, is_library);
        detail.favorited = Some(if !is_library {
            item.pointer("/attributes/inFavorites")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        } else {
            let global_id = item
                .pointer("/attributes/playParams/globalId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if global_id.starts_with("pl.") {
                let path = format!("/v1/catalog/{sf}/playlists/{global_id}");
                let query = [("extend", "inFavorites".to_string())];
                self.amp_request(Method::GET, &path, Some(&query), None, true)
                    .await
                    .ok()
                    .and_then(|json| {
                        json.pointer("/data/0/attributes/inFavorites")
                            .and_then(Value::as_bool)
                    })
                    .unwrap_or(false)
            } else {
                false
            }
        });

        // Catalog playlists don't carry a local subscription flag; check whether the
        // user's library already holds a saved copy (library `playParams.globalId`).
        if !is_library && self.media_user_token().await.is_some() {
            if let Ok(Some(_)) = self.library_playlist_id_for_catalog(id).await {
                detail.subscribed = true;
            }
        }

        // Fetch paginated tracks with catalog relationships so catalogId/artist/album mids survive.
        let mut tracks = Vec::new();
        let initial_tracks_path = if is_library {
            format!("/v1/me/library/playlists/{id}/tracks?include=catalog&limit=100")
        } else {
            format!("/v1/catalog/{sf}/playlists/{id}/tracks?limit=100")
        };
        let mut next_path = Some(initial_tracks_path);
        let mut tried_fallback = false;

        while tracks.len() < MAX_PLAYLIST_TRACKS {
            let Some(path) = next_path.take() else {
                break;
            };
            let res = self
                .amp_request(Method::GET, &path, None, None, is_library)
                .await;
            let page_json = match res {
                Ok(v) => v,
                Err(AmpError::NotFound(_)) => break,
                Err(_) if is_library && !tried_fallback && path.contains("include=catalog") => {
                    tried_fallback = true;
                    next_path = Some(format!("/v1/me/library/playlists/{id}/tracks?limit=100"));
                    continue;
                }
                Err(e) => return Err(e.to_string()),
            };
            if let Some(arr) = page_json.get("data").and_then(Value::as_array) {
                for raw_track in arr {
                    if tracks.len() >= MAX_PLAYLIST_TRACKS {
                        break;
                    }
                    if let Some(track) = parse_am_track(raw_track) {
                        tracks.push(track);
                    }
                }
            }
            next_path = next_page_path(&page_json);
        }

        self.enrich_tracks_with_catalog_relations(&sf, &mut tracks)
            .await;
        if detail.track_count == 0 {
            detail.track_count = tracks.len() as u64;
        }
        detail.tracks = tracks;
        Ok(detail)
    }

    /// Library-playlist tracks (and catalog playlist tracks fetched without
    /// relationship includes) carry no artist/album relationships, so artist and
    /// album links cannot be opened. Resolve catalog song relationships in
    /// batches of 100 ids and fill the missing mids.
    async fn enrich_tracks_with_catalog_relations(&self, sf: &str, tracks: &mut [Track]) {
        let mut ids: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        for track in tracks.iter() {
            if let Some(cid) = track
                .catalog_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if seen.insert(cid.to_string()) {
                    ids.push(cid.to_string());
                }
            }
        }
        if ids.is_empty() {
            return;
        }

        let chunks: Vec<Vec<String>> = ids.chunks(100).map(|chunk| chunk.to_vec()).collect();
        let mut payloads: Vec<Value> = Vec::new();
        let mut stream = futures_util::stream::iter(chunks.into_iter().map(|chunk| {
            let client = self.clone();
            let sf = sf.to_string();
            async move {
                let query = [
                    ("ids", chunk.join(",")),
                    ("include", "artists,albums".to_string()),
                ];
                client
                    .amp_request(
                        Method::GET,
                        &format!("/v1/catalog/{sf}/songs"),
                        Some(&query),
                        None,
                        false,
                    )
                    .await
                    .ok()
            }
        }))
        .buffer_unordered(4);
        while let Some(payload) = stream.next().await {
            if let Some(value) = payload {
                payloads.push(value);
            }
        }

        let mut relations: HashMap<
            String,
            (Vec<ArtistBrief>, Option<(String, String, String)>),
        > = HashMap::new();
        for payload in payloads {
            let Some(items) = payload.get("data").and_then(Value::as_array) else {
                continue;
            };
            for item in items {
                let Some(id) = item
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let artists: Vec<ArtistBrief> = item
                    .pointer("/relationships/artists/data")
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().filter_map(parse_am_artist_brief).collect())
                    .unwrap_or_default();
                let album = item
                    .pointer("/relationships/albums/data")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|al| {
                        let mid = al.get("id").and_then(Value::as_str)?.trim().to_string();
                        if mid.is_empty() {
                            return None;
                        }
                        let name = al
                            .pointer("/attributes/name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        let pic = extract_artwork_url(
                            al.get("attributes").unwrap_or(&Value::Null),
                            AM_ARTWORK_SIZE,
                        )
                        .unwrap_or_default();
                        Some((mid, name, pic))
                    });
                relations.insert(id.to_string(), (artists, album));
            }
        }

        for track in tracks.iter_mut() {
            let Some(cid) = track
                .catalog_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let Some((artists, album)) = relations.get(cid) else {
                continue;
            };
            if !artists.is_empty() {
                track.artists = artists.clone();
            }
            if let Some((album_mid, album_name, album_pic)) = album {
                track.album.id = stable_am_id(album_mid);
                track.album.mid = Some(album_mid.clone());
                if !album_name.is_empty() {
                    track.album.name = album_name.clone();
                }
                if !album_pic.is_empty() {
                    track.album.pic_url = album_pic.clone();
                }
            }
        }
    }

    pub async fn liked_ids(&self) -> Result<Vec<String>, String> {
        if self.media_user_token().await.is_none() {
            return Ok(Vec::new());
        }

        let mut ids = Vec::new();
        let mut seen = HashSet::new();

        // Primary attempt: ratings endpoint (graceful on 400/404 when Apple requires explicit ids).
        if let Ok(json) = self
            .amp_request(
                Method::GET,
                "/v1/me/ratings/songs",
                Some(&[("limit", "100".to_string())]),
                None,
                true,
            )
            .await
        {
            if let Some(arr) = json.get("data").and_then(Value::as_array) {
                for item in arr {
                    let val = item
                        .pointer("/attributes/value")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    if val == 1 {
                        if let Some(id) = item.get("id").and_then(Value::as_str) {
                            let clean = id.trim();
                            if !clean.is_empty() && seen.insert(clean.to_string()) {
                                ids.push(clean.to_string());
                            }
                        }
                    }
                }
            }
        }

        if !ids.is_empty() {
            return Ok(ids);
        }

        // Fallback: inspect user's Favorite Songs library playlist if present.
        if let Ok(items) = self.fetch_library_playlist_items().await {
            let fav_mid = items.iter().find_map(|item| {
                let attrs = item.get("attributes")?;
                if !is_favorite_songs_playlist(attrs) {
                    return None;
                }
                item.get("id").and_then(Value::as_str).map(String::from)
            });
            if let Some(mid) = fav_mid {
                if let Ok(detail) = self.playlist_detail(&mid).await {
                    for track in detail.tracks {
                        if let Some(cid) = track.catalog_id.or(track.source_id) {
                            if !cid.is_empty() && seen.insert(cid.clone()) {
                                ids.push(cid);
                            }
                        }
                    }
                }
            }
        }

        Ok(ids)
    }

    pub async fn like_song(&self, song_id: &str, like: bool) -> Result<(), String> {
        let id = song_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌曲 ID".to_string());
        }
        let path = format!("/v1/me/ratings/songs/{id}");
        if like {
            let body = json!({
                "type": "ratings",
                "attributes": { "value": 1 }
            });
            self.amp_request(Method::PUT, &path, None, Some(&body), true)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        } else {
            self.amp_request(Method::DELETE, &path, None, None, true)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
    }

    /// Save/remove a playlist in the user's Apple Music library.
    /// Catalog playlists (`pl.…`) are added through `POST /v1/me/library?ids[playlists]=…`
    /// and removed via their library copy (`p.…`) using the web player's DELETE route.
    pub async fn set_playlist_subscribed(
        &self,
        playlist_id: &str,
        subscribe: bool,
    ) -> Result<(), String> {
        let id = playlist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        }
        if self.media_user_token().await.is_none() {
            return Err("请先登录 Apple Music".to_string());
        }
        if subscribe {
            if is_library_playlist_id(id) {
                return Ok(());
            }
            self.amp_request(
                Method::POST,
                "/v1/me/library",
                Some(&[("ids[playlists]", id.to_string())]),
                None,
                true,
            )
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
        } else {
            let library_id = if is_library_playlist_id(id) {
                id.to_string()
            } else {
                self.library_playlist_id_for_catalog(id)
                    .await?
                    .ok_or_else(|| "未在 Apple Music 资料库中找到该歌单".to_string())?
            };
            let path = format!("/v1/me/library/playlists/{library_id}");
            self.amp_request(Method::DELETE, &path, None, None, true)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
    }

    /// Toggle Apple Music's own "Favorite" state (`inFavorites`) for a playlist.
    /// Library playlists use `ids[library-playlists]`; catalog playlists use `ids[playlists]`.
    pub async fn set_playlist_favorite(
        &self,
        playlist_id: &str,
        favorite: bool,
    ) -> Result<(), String> {
        let id = playlist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        }
        if self.media_user_token().await.is_none() {
            return Err("请先登录 Apple Music".to_string());
        }
        let key = if is_library_playlist_id(id) {
            "ids[library-playlists]"
        } else if id.starts_with("pl.") {
            "ids[playlists]"
        } else {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        };
        let method = if favorite { Method::POST } else { Method::DELETE };
        let query = [(key, id.to_string())];
        self.amp_request(method, "/v1/me/favorites", Some(&query), None, true)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Remove one song from an editable Apple Music library playlist.
    pub async fn remove_playlist_track(
        &self,
        playlist_id: &str,
        track_id: &str,
    ) -> Result<(), String> {
        let id = playlist_id.trim();
        let tid = track_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        }
        if !is_library_playlist_id(id) {
            return Err("只能从 Apple Music 资料库自建歌单移除歌曲".to_string());
        }
        if tid.is_empty() {
            return Err("无效的 Apple Music 歌曲 ID".to_string());
        }
        if self.media_user_token().await.is_none() {
            return Err("请先登录 Apple Music".to_string());
        }
        let meta_path = format!("/v1/me/library/playlists/{id}");
        let meta = self
            .amp_request(Method::GET, &meta_path, None, None, true)
            .await
            .map_err(|e| e.to_string())?;
        let can_edit = meta
            .pointer("/data/0/attributes/canEdit")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !can_edit {
            return Err("该 Apple Music 歌单不支持移除歌曲".to_string());
        }
        let path = format!("/v1/me/library/playlists/{id}/tracks");
        let query = [
            ("ids[library-songs]", tid.to_string()),
            ("mode", "all".to_string()),
        ];
        self.amp_request(Method::DELETE, &path, Some(&query), None, true)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Update name/description of an editable Apple Music library playlist
    /// (`PATCH /v1/me/library/playlists/{id}` on the web player API).
    pub async fn update_playlist(
        &self,
        playlist_id: &str,
        name: &str,
        description: &str,
    ) -> Result<(), String> {
        let id = playlist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        }
        if !is_library_playlist_id(id) {
            return Err("只能编辑 Apple Music 资料库中的自建歌单".to_string());
        }
        if self.media_user_token().await.is_none() {
            return Err("请先登录 Apple Music".to_string());
        }
        let trimmed_name = name.trim();
        if trimmed_name.is_empty() {
            return Err("歌单名称不能为空".to_string());
        }
        let trimmed_desc = description.trim();
        let meta_path = format!("/v1/me/library/playlists/{id}");
        let meta = self
            .amp_request(Method::GET, &meta_path, None, None, true)
            .await
            .map_err(|e| e.to_string())?;
        let can_edit = meta
            .get("data")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|d| d.pointer("/attributes/canEdit"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !can_edit {
            return Err("该 Apple Music 歌单不支持编辑".to_string());
        }
        let body = json!({
            "attributes": {
                "name": trimmed_name,
                "description": trimmed_desc
            }
        });
        self.amp_request(Method::PATCH, &meta_path, None, Some(&body), true)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Replace the track order of an editable Apple Music library playlist.
    /// The web API's PUT endpoint replaces the whole list, so verify the
    /// submitted order is a full permutation of the current tracks first.
    pub async fn reorder_playlist(
        &self,
        playlist_id: &str,
        ordered_track_ids: &[String],
    ) -> Result<(), String> {
        let id = playlist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        }
        if !is_library_playlist_id(id) {
            return Err("只能调整 Apple Music 资料库自建歌单的歌曲顺序".to_string());
        }
        if self.media_user_token().await.is_none() {
            return Err("请先登录 Apple Music".to_string());
        }
        let meta_path = format!("/v1/me/library/playlists/{id}");
        let meta = self
            .amp_request(Method::GET, &meta_path, None, None, true)
            .await
            .map_err(|e| e.to_string())?;
        let can_edit = meta
            .pointer("/data/0/attributes/canEdit")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !can_edit {
            return Err("该 Apple Music 歌单不支持调整顺序".to_string());
        }

        let mut existing: Vec<String> = Vec::new();
        let mut next_path = Some(format!(
            "/v1/me/library/playlists/{id}/tracks?limit=100"
        ));
        for _ in 0..MAX_PLAYLIST_PAGES {
            let Some(path) = next_path.take() else {
                break;
            };
            let json = self
                .amp_request(Method::GET, &path, None, None, true)
                .await
                .map_err(|e| e.to_string())?;
            if let Some(arr) = json.get("data").and_then(Value::as_array) {
                for item in arr {
                    if let Some(tid) = item.get("id").and_then(Value::as_str) {
                        existing.push(tid.to_string());
                    }
                }
            }
            next_path = next_page_path(&json);
        }

        if next_path.is_some() {
            return Err("歌单歌曲数量过多，暂不支持调整顺序".to_string());
        }
        if existing.len() != ordered_track_ids.len() {
            return Err("歌单歌曲列表已变化，请刷新后重试".to_string());
        }
        let mut pool = existing;
        let mut data = Vec::with_capacity(ordered_track_ids.len());
        for tid in ordered_track_ids {
            let Some(pos) = pool.iter().position(|x| x == tid) else {
                return Err("歌单歌曲列表已变化，请刷新后重试".to_string());
            };
            pool.remove(pos);
            data.push(json!({ "id": tid, "type": "library-songs" }));
        }
        if !pool.is_empty() {
            return Err("歌单歌曲列表已变化，请刷新后重试".to_string());
        }
        if data.is_empty() {
            return Ok(());
        }
        let tracks_path = format!("/v1/me/library/playlists/{id}/tracks");
        let body = json!({ "data": data });
        self.amp_request(Method::PUT, &tracks_path, None, Some(&body), true)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// Delete an editable Apple Music library playlist.
    pub async fn delete_playlist(&self, playlist_id: &str) -> Result<(), String> {
        let id = playlist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌单 ID".to_string());
        }
        if !is_library_playlist_id(id) {
            return Err("只能删除 Apple Music 资料库中的自建歌单".to_string());
        }
        if self.media_user_token().await.is_none() {
            return Err("请先登录 Apple Music".to_string());
        }
        let meta_path = format!("/v1/me/library/playlists/{id}");
        let meta = self
            .amp_request(Method::GET, &meta_path, None, None, true)
            .await
            .map_err(|e| e.to_string())?;
        let can_edit = meta
            .pointer("/data/0/attributes/canEdit")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let can_delete = meta
            .pointer("/data/0/attributes/canDelete")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !can_edit || !can_delete {
            return Err("该 Apple Music 歌单不支持删除".to_string());
        }
        self.amp_request(Method::DELETE, &meta_path, None, None, true)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub async fn search(
        &self,
        keywords: &str,
        limit: u32,
        offset: u32,
    ) -> Result<SearchResult, String> {
        let term = keywords.trim();
        if term.is_empty() {
            return Ok(SearchResult {
                songs: Vec::new(),
                artists: Vec::new(),
                albums: Vec::new(),
                playlists: Vec::new(),
                total_songs: 0,
                total_artists: 0,
                total_albums: 0,
                total_playlists: 0,
            });
        }

        let sf = self.storefront().await;
        let clamped_limit = limit.clamp(1, MAX_SEARCH_LIMIT);
        let types = if offset > 0 {
            "songs"
        } else {
            "songs,artists,albums,playlists"
        };
        let query = [
            ("types", types.to_string()),
            ("limit", clamped_limit.to_string()),
            ("offset", offset.to_string()),
            ("term", term.to_string()),
        ];

        let json = self
            .amp_request(
                Method::GET,
                &format!("/v1/catalog/{sf}/search"),
                Some(&query),
                None,
                false,
            )
            .await
            .map_err(|e| e.to_string())?;

        let results = json.get("results").unwrap_or(&Value::Null);

        let songs_node = results.get("songs");
        let songs: Vec<Track> = songs_node
            .and_then(|n| n.get("data"))
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(parse_am_track).collect())
            .unwrap_or_default();
        let total_songs = parse_search_total(songs_node, offset, songs.len());

        let (artists, total_artists) = if offset > 0 {
            (Vec::new(), 0)
        } else {
            let node = results.get("artists");
            let list: Vec<ArtistSummary> = node
                .and_then(|n| n.get("data"))
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(parse_am_artist_summary).collect())
                .unwrap_or_default();
            let total = parse_search_total(node, 0, list.len());
            (list, total)
        };

        let (albums, total_albums) = if offset > 0 {
            (Vec::new(), 0)
        } else {
            let node = results.get("albums");
            let list: Vec<AlbumSummary> = node
                .and_then(|n| n.get("data"))
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(parse_am_album_summary).collect())
                .unwrap_or_default();
            let total = parse_search_total(node, 0, list.len());
            (list, total)
        };

        let (playlists, total_playlists) = if offset > 0 {
            (Vec::new(), 0)
        } else {
            let node = results.get("playlists");
            let list: Vec<PlaylistSummary> = node
                .and_then(|n| n.get("data"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| parse_am_playlist_summary(v, false))
                        .collect()
                })
                .unwrap_or_default();
            let total = parse_search_total(node, 0, list.len());
            (list, total)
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

    pub async fn search_suggest(&self, keywords: &str) -> Result<SearchSuggestResult, String> {
        let term = keywords.trim();
        if term.is_empty() {
            return Ok(SearchSuggestResult::default());
        }

        let sf = self.storefront().await;
        let query = [
            ("kinds", "terms,topResults".to_string()),
            ("types", "songs,artists,albums,playlists".to_string()),
            ("term", term.to_string()),
        ];

        let json = self
            .amp_request(
                Method::GET,
                &format!("/v1/catalog/{sf}/search/suggestions"),
                Some(&query),
                None,
                false,
            )
            .await
            .map_err(|e| e.to_string())?;

        let mut out = SearchSuggestResult::default();
        let mut seen_kw = HashSet::new();

        if let Some(suggestions) = json
            .pointer("/results/suggestions")
            .and_then(Value::as_array)
        {
            for item in suggestions {
                match item.get("kind").and_then(Value::as_str).unwrap_or("") {
                    "terms" => {
                        let kw = item
                            .get("displayTerm")
                            .or_else(|| item.get("searchTerm"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim();
                        if !kw.is_empty() && seen_kw.insert(kw.to_lowercase()) {
                            out.keywords.push(kw.to_string());
                        }
                    }
                    "topResults" => {
                        let Some(content) = item.get("content") else {
                            continue;
                        };
                        match content.get("type").and_then(Value::as_str).unwrap_or("") {
                            "songs" => {
                                if let Some(track) = parse_am_track(content) {
                                    let artist_name = track
                                        .artists
                                        .iter()
                                        .map(|a| a.name.as_str())
                                        .collect::<Vec<_>>()
                                        .join(" / ");
                                    out.songs.push(SearchSuggestSong {
                                        id: track.id,
                                        name: track.name.clone(),
                                        artist_name,
                                        album_name: track.album.name.clone(),
                                        pic_url: track.album.pic_url.clone(),
                                        source: Some("am".to_string()),
                                        mid: track.catalog_id.clone().or_else(|| track.source_id.clone()),
                                        track: Some(track),
                                    });
                                }
                            }
                            "artists" => {
                                if let Some(a) = parse_am_artist_summary(content) {
                                    out.artists.push(SearchSuggestArtist {
                                        id: a.id,
                                        name: a.name,
                                        pic_url: a.pic_url,
                                        source: Some("am".to_string()),
                                        mid: a.mid,
                                    });
                                }
                            }
                            "albums" => {
                                if let Some(a) = parse_am_album_summary(content) {
                                    out.albums.push(SearchSuggestAlbum {
                                        id: a.id,
                                        name: a.name,
                                        artist_name: a.artist_name,
                                        pic_url: a.pic_url,
                                        source: Some("am".to_string()),
                                        mid: a.mid,
                                    });
                                }
                            }
                            "playlists" => {
                                if let Some(p) = parse_am_playlist_summary(content, false) {
                                    out.playlists.push(SearchSuggestPlaylist {
                                        id: p.id,
                                        name: p.name,
                                        cover_img_url: p.cover_img_url,
                                        track_count: p.track_count,
                                        source: Some("am".to_string()),
                                        mid: p.mid,
                                    });
                                }
                            }
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
        }

        Ok(out)
    }

    pub async fn album_detail(&self, album_id: &str) -> Result<AlbumDetail, String> {
        let id = album_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 专辑 ID".to_string());
        }

        let is_library = is_library_album_id(id);
        let sf = self.storefront().await;
        let path = if is_library {
            format!("/v1/me/library/albums/{id}?include=catalog,tracks")
        } else {
            format!("/v1/catalog/{sf}/albums/{id}?include=artists,tracks")
        };

        let json = self
            .amp_request(Method::GET, &path, None, None, is_library)
            .await
            .map_err(|e| e.to_string())?;
        let item = json
            .get("data")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .ok_or_else(|| "未找到 Apple Music 专辑".to_string())?;

        let attrs = item.get("attributes").unwrap_or(&Value::Null);
        let catalog_item = item
            .pointer("/relationships/catalog/data")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first());
        let catalog_attrs = catalog_item.and_then(|c| c.get("attributes"));

        let name = attrs
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let pic_url = extract_artwork_url(attrs, AM_ARTWORK_SIZE)
            .or_else(|| catalog_attrs.and_then(|ca| extract_artwork_url(ca, AM_ARTWORK_SIZE)))
            .unwrap_or_default();

        let mut artists: Vec<ArtistBrief> = item
            .pointer("/relationships/artists/data")
            .or_else(|| catalog_item.and_then(|c| c.pointer("/relationships/artists/data")))
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(parse_am_artist_brief).collect())
            .unwrap_or_default();
        if artists.is_empty() {
            let fallback_name = attrs
                .get("artistName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !fallback_name.is_empty() {
                artists.push(ArtistBrief {
                    id: stable_am_id(&format!("artist:{fallback_name}")),
                    name: fallback_name.to_string(),
                    mid: None,
                });
            }
        }

        let publish_str = attrs
            .get("releaseDate")
            .or_else(|| catalog_attrs.and_then(|ca| ca.get("releaseDate")))
            .and_then(Value::as_str)
            .unwrap_or("");
        let company = attrs
            .get("recordLabel")
            .or_else(|| catalog_attrs.and_then(|ca| ca.get("recordLabel")))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let description = extract_editorial_notes(attrs)
            .or_else(|| catalog_attrs.and_then(extract_editorial_notes))
            .unwrap_or_default();

        let mut tracks: Vec<Track> = item
            .pointer("/relationships/tracks/data")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| parse_am_track_with_album(t, id, &name, &pic_url))
                    .collect()
            })
            .unwrap_or_default();

        if let Some(mut next_path) = item
            .pointer("/relationships/tracks/next")
            .and_then(Value::as_str)
            .map(String::from)
        {
            while tracks.len() < MAX_PLAYLIST_TRACKS {
                let Ok(page) = self
                    .amp_request(Method::GET, &next_path, None, None, is_library)
                    .await
                else {
                    break;
                };
                if let Some(arr) = page.get("data").and_then(Value::as_array) {
                    for t in arr {
                        if let Some(track) = parse_am_track_with_album(t, id, &name, &pic_url) {
                            tracks.push(track);
                        }
                    }
                }
                let Some(np) = next_page_path(&page) else {
                    break;
                };
                next_path = np;
            }
        }

        Ok(AlbumDetail {
            id: stable_am_id(id),
            name,
            pic_url,
            artists,
            publish_time: parse_am_date_ms(publish_str),
            company,
            description,
            tracks,
            source: Some("am".to_string()),
            mid: Some(id.to_string()),
        })
    }

    pub async fn artist_detail(&self, artist_id: &str) -> Result<ArtistDetail, String> {
        let id = artist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌手 ID".to_string());
        }

        let sf = self.storefront().await;
        let path = format!(
            "/v1/catalog/{sf}/artists/{id}?views=top-songs,full-albums,singles&include=albums"
        );
        let json = self
            .amp_request(Method::GET, &path, None, None, false)
            .await
            .map_err(|e| e.to_string())?;
        let item = json
            .get("data")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .ok_or_else(|| "未找到 Apple Music 歌手".to_string())?;

        let attrs = item.get("attributes").unwrap_or(&Value::Null);
        let name = attrs
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let pic_url = extract_artwork_url(attrs, AM_ARTWORK_SIZE).unwrap_or_default();
        let brief_desc = extract_editorial_notes(attrs).unwrap_or_default();
        let hot_songs: Vec<Track> = item
            .pointer("/views/top-songs/data")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(parse_am_track).collect())
            .unwrap_or_default();

        let full_count = item
            .pointer("/views/full-albums/data")
            .and_then(Value::as_array)
            .map(|a| a.len() as u64)
            .unwrap_or(0);
        let singles_count = item
            .pointer("/views/singles/data")
            .and_then(Value::as_array)
            .map(|a| a.len() as u64)
            .unwrap_or(0);
        let rel_count = item
            .pointer("/relationships/albums/data")
            .and_then(Value::as_array)
            .map(|a| a.len() as u64)
            .unwrap_or(0);
        let album_size = rel_count.max(full_count + singles_count);

        Ok(ArtistDetail {
            id: stable_am_id(id),
            name,
            aliases: Vec::new(),
            pic_url,
            brief_desc,
            music_size: hot_songs.len() as u64,
            album_size,
            hot_songs,
            source: Some("am".to_string()),
            mid: Some(id.to_string()),
        })
    }

    pub async fn artist_albums(
        &self,
        artist_id: &str,
        limit: u32,
        offset: u32,
    ) -> Result<ArtistAlbumsPage, String> {
        let id = artist_id.trim();
        if id.is_empty() {
            return Err("无效的 Apple Music 歌手 ID".to_string());
        }
        let sf = self.storefront().await;
        let clamped_limit = limit.clamp(1, 100);
        let query = [
            ("limit", clamped_limit.to_string()),
            ("offset", offset.to_string()),
        ];
        let json = self
            .amp_request(
                Method::GET,
                &format!("/v1/catalog/{sf}/artists/{id}/albums"),
                Some(&query),
                None,
                false,
            )
            .await
            .map_err(|e| e.to_string())?;

        Ok(parse_albums_page(&json, offset))
    }

    pub async fn library_albums(
        &self,
        limit: u32,
        offset: u32,
    ) -> Result<ArtistAlbumsPage, String> {
        let clamped_limit = limit.clamp(1, 100);
        let query = [
            ("include", "catalog".to_string()),
            ("limit", clamped_limit.to_string()),
            ("offset", offset.to_string()),
        ];
        let json = self
            .amp_request(
                Method::GET,
                "/v1/me/library/albums",
                Some(&query),
                None,
                true,
            )
            .await
            .map_err(|e| e.to_string())?;

        Ok(parse_albums_page(&json, offset))
    }

    pub async fn lyrics(&self, song_id: &str) -> Result<LyricData, String> {
        let id = song_id.trim();
        if id.is_empty() {
            return Ok(empty_lyrics());
        }
        let sf = self.storefront().await;
        // Apple Music only returns synced romanization (Japanese `ja-Latn` etc.)
        // when `l[script]` + `extend=ttmlLocalizations` are requested; the merged
        // TTML then lives in `attributes.ttmlLocalizations`.
        let syllable_query = [
            ("l[script]", "ja-Latn".to_string()),
            ("extend", "ttmlLocalizations".to_string()),
        ];

        for suffix in ["syllable-lyrics", "lyrics"] {
            let path = format!("/v1/catalog/{sf}/songs/{id}/{suffix}");
            let query = if suffix == "syllable-lyrics" {
                Some(syllable_query.as_slice())
            } else {
                None
            };
            match self
                .amp_request(Method::GET, &path, query, None, false)
                .await
            {
                Ok(json) => {
                    let attrs = json
                        .get("data")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                        .and_then(|d| d.get("attributes"));
                    let ttml = attrs
                        .and_then(|a| {
                            a.get("ttmlLocalizations")
                                .and_then(Value::as_str)
                                .filter(|s| !s.trim().is_empty())
                                .or_else(|| a.get("ttml").and_then(Value::as_str))
                        })
                        .unwrap_or("")
                        .trim();
                    if !ttml.is_empty() {
                        return Ok(LyricData {
                            lrc: String::new(),
                            tlyric: String::new(),
                            yrc: String::new(),
                            ytlrc: String::new(),
                            romalrc: String::new(),
                            qrc: String::new(),
                            ttml: ttml.to_string(),
                        });
                    }
                }
                Err(AmpError::NotFound(_)) => continue,
                Err(_) if suffix == "syllable-lyrics" => continue,
                Err(e) => {
                    tracing::debug!("am lyrics ({suffix}) unavailable for {id}: {e}");
                    break;
                }
            }
        }

        Ok(empty_lyrics())
    }
}

fn empty_lyrics() -> LyricData {
    LyricData {
        lrc: String::new(),
        tlyric: String::new(),
        yrc: String::new(),
        ytlrc: String::new(),
        romalrc: String::new(),
        qrc: String::new(),
        ttml: String::new(),
    }
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn normalize_storefront(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-')
        .collect::<String>();
    if cleaned.is_empty() {
        DEFAULT_STOREFRONT.to_string()
    } else {
        cleaned
    }
}

fn resolve_amp_url(path_or_url: &str) -> Result<String, AmpError> {
    if path_or_url.starts_with("https://amp-api.music.apple.com/") {
        Ok(path_or_url.to_string())
    } else if path_or_url.starts_with('/') {
        Ok(format!("{AM_API_BASE}{path_or_url}"))
    } else {
        Err(AmpError::Other(format!("无效的 Apple Music 接口地址: {path_or_url}")))
    }
}

fn next_page_path(json: &Value) -> Option<String> {
    json.get("next")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with('/') || s.starts_with("https://amp-api.music.apple.com/"))
        .map(String::from)
}

fn extract_amp_error_detail(text: &str) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(text) {
        if let Some(err) = json
            .get("errors")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
        {
            if let Some(detail) = err
                .get("detail")
                .or_else(|| err.get("title"))
                .and_then(Value::as_str)
            {
                return detail.trim().to_string();
            }
        }
    }
    text.chars().take(180).collect()
}

fn is_library_playlist_id(id: &str) -> bool {
    id.starts_with("p.")
}

fn is_library_album_id(id: &str) -> bool {
    id.starts_with("l.")
}

/// Deterministic JS-safe (`<= 2^53 - 1`) positive `u64` for Apple Music IDs.
/// Pure numeric catalog IDs that fit in 53 bits are preserved directly; non-numeric IDs
/// (`p.xxx`, `pl.xxx`, `i.xxx`, `l.xxx`) are SHA-256 hashed into a disjoint high 53-bit band.
pub fn stable_am_id(raw: &str) -> u64 {
    let clean = raw.trim();
    if !clean.is_empty() && clean.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(num) = clean.parse::<u64>() {
            if num > 0 && num <= JS_SAFE_MAX_U64 {
                return num;
            }
        }
    }
    let mut hasher = Sha256::new();
    hasher.update(b"am:");
    hasher.update(clean.as_bytes());
    let digest = hasher.finalize();
    let raw_u64 = u64::from_be_bytes([
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
    ]);
    let hashed = AM_HASH_NAMESPACE_BIT | (raw_u64 & 0x000F_FFFF_FFFF_FFFF);
    if hashed == 0 {
        AM_HASH_NAMESPACE_BIT | 1
    } else {
        hashed
    }
}

/// Normalize Apple Music artwork template URLs (`{w}x{h}` / `{f}` / `{c}`) to a fixed square size.
pub fn format_artwork_url(template: &str, size: u32) -> String {
    let trimmed = template.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let size_str = size.to_string();
    let mut out = trimmed
        .replace("{w}", &size_str)
        .replace("{h}", &size_str)
        .replace("{f}", "jpg")
        .replace("{c}", "bb");
    if let Some(rest) = out.strip_prefix("http://") {
        if rest.contains("mzstatic.com") {
            out = format!("https://{rest}");
        }
    }
    out
}

fn extract_artwork_url(attrs: &Value, size: u32) -> Option<String> {
    let raw = attrs.pointer("/artwork/url").and_then(Value::as_str)?;
    let formatted = format_artwork_url(raw, size);
    if formatted.is_empty() {
        None
    } else {
        Some(formatted)
    }
}

fn extract_editorial_notes(attrs: &Value) -> Option<String> {
    let raw = attrs
        .pointer("/editorialNotes/standard")
        .or_else(|| attrs.pointer("/editorialNotes/short"))
        .and_then(Value::as_str)?;
    let cleaned = strip_basic_html(raw);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn strip_basic_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .trim()
        .to_string()
}

/// Parse `YYYY-MM-DD`, `YYYY-MM`, `YYYY`, or ISO-8601 timestamp into UTC epoch milliseconds.
pub fn parse_am_date_ms(raw: &str) -> i64 {
    let date_part = raw.trim().split('T').next().unwrap_or("");
    let mut parts = date_part.split('-');
    let Some(year) = parts.next().and_then(|s| s.parse::<i64>().ok()) else {
        return 0;
    };
    if !(1900..=2100).contains(&year) {
        return 0;
    }
    let month = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(1)
        .clamp(1, 12);
    let day = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(1)
        .clamp(1, 31);
    days_from_civil(year, month, day) * 86_400_000
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

/// Extract `media-user-token` from either a bare token string or a semicolon Cookie header.
/// Preserves literal `+` signs (does NOT convert `+` to space during percent decoding).
pub fn extract_media_user_token(raw: &str) -> Option<String> {
    let mut trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip optional "Cookie:" header prefix.
    if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("cookie:") {
        trimmed = trimmed[7..].trim();
    }

    // Check semicolon-delimited cookie pairs first.
    if trimmed.contains(';') || has_cookie_pair_prefix(trimmed) {
        for part in trimmed.split(';') {
            let entry = part.trim();
            if let Some((key, val)) = entry.split_once('=') {
                if key.trim().eq_ignore_ascii_case("media-user-token") {
                    let cleaned = clean_token_value(val);
                    if !cleaned.is_empty() {
                        return Some(cleaned);
                    }
                }
            }
        }
        return None;
    }

    // Bare token value.
    if trimmed.contains('\n') || trimmed.contains('\r') || trimmed.contains(' ') {
        return None;
    }
    let cleaned = clean_token_value(trimmed);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn has_cookie_pair_prefix(s: &str) -> bool {
    if let Some((key, _)) = s.split_once('=') {
        key.trim().eq_ignore_ascii_case("media-user-token")
    } else {
        false
    }
}

fn clean_token_value(raw: &str) -> String {
    let unquoted = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();
    if unquoted.contains('%') {
        percent_decode_strict(unquoted).trim().to_string()
    } else {
        unquoted.to_string()
    }
}

fn percent_decode_strict(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn decode_base64url_json(segment: &str) -> Option<Value> {
    let bytes = URL_SAFE_NO_PAD
        .decode(segment.trim_end_matches('='))
        .or_else(|_| URL_SAFE.decode(segment))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn decode_jwt_exp(token: &str) -> Option<u64> {
    let mut segs = token.split('.');
    let _header = segs.next()?;
    let payload_seg = segs.next()?;
    let _sig = segs.next()?;
    if segs.next().is_some() {
        return None;
    }
    let payload = decode_base64url_json(payload_seg)?;
    payload
        .get("exp")
        .and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f as u64)))
}

fn is_dev_token_fresh(token: &str, fetched_at: u64, now_secs: u64) -> bool {
    if token.trim().is_empty() || fetched_at == 0 {
        return false;
    }
    if now_secs.saturating_sub(fetched_at) >= DEV_TOKEN_MAX_AGE_SECS {
        return false;
    }
    match decode_jwt_exp(token) {
        Some(exp) => exp > now_secs.saturating_add(DEV_TOKEN_EXP_MARGIN_SECS),
        None => false,
    }
}

fn is_jwt_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.'
}

/// Extract the best valid ES256 Apple Music developer JWT from HTML or JS bundle text.
pub fn extract_dev_token_from_text(text: &str, now_secs: u64) -> Option<String> {
    // Fast path targets standard ES256 header prefix, then broadens to any `eyJ` token.
    if let Some(tok) = scan_jwt_candidates(text, "eyJhbGciOiJFUzI1NiIs", now_secs) {
        return Some(tok);
    }
    scan_jwt_candidates(text, "eyJ", now_secs)
}

fn scan_jwt_candidates(text: &str, prefix: &str, now_secs: u64) -> Option<String> {
    let bytes = text.as_bytes();
    let mut offset = 0usize;
    let mut best: Option<(bool, u64, String)> = None;

    while let Some(rel) = text[offset..].find(prefix) {
        let start = offset + rel;
        let mut end = start;
        while end < bytes.len() && is_jwt_char(bytes[end]) {
            end += 1;
        }
        offset = end.max(start + prefix.len());

        let candidate = &text[start..end];
        let mut parts = candidate.split('.');
        let (Some(h), Some(p), Some(s), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        if h.len() < 12 || p.len() < 16 || s.len() < 32 {
            continue;
        }

        let Some(header) = decode_base64url_json(h) else {
            continue;
        };
        if header.get("alg").and_then(Value::as_str) != Some("ES256") {
            continue;
        }
        let Some(payload) = decode_base64url_json(p) else {
            continue;
        };
        let Some(exp) = payload
            .get("exp")
            .and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f as u64)))
        else {
            continue;
        };
        if exp <= now_secs.saturating_add(60) {
            continue;
        }
        let iss = payload.get("iss").and_then(Value::as_str).unwrap_or("");
        let is_amp = iss.contains("AMP") || iss.contains("Apple") || iss.contains("Web");
        let replace = match &best {
            None => true,
            Some((best_amp, best_exp, _)) => {
                (is_amp && !*best_amp) || (is_amp == *best_amp && exp > *best_exp)
            }
        };
        if replace {
            best = Some((is_amp, exp, candidate.to_string()));
        }
    }

    best.map(|(_, _, tok)| tok)
}

/// Extract prioritized JS bundle URLs from `music.apple.com` HTML `<script>` and `modulepreload` tags.
pub fn extract_script_urls(html: &str) -> Vec<String> {
    let mut raw_urls = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;

    while let Some(rel) = lower[pos..].find('<') {
        let start = pos + rel;
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let end = start + end_rel;
        let tag_lower = &lower[start..end];
        let tag_raw = &html[start..end];
        pos = end + 1;

        if tag_lower.starts_with("<script") {
            if let Some(val) = extract_html_attr(tag_raw, tag_lower, "src") {
                raw_urls.push(val);
            }
        } else if tag_lower.starts_with("<link") && tag_lower.contains("modulepreload") {
            if let Some(val) = extract_html_attr(tag_raw, tag_lower, "href") {
                raw_urls.push(val);
            }
        }
    }

    let mut index_assets = Vec::new();
    let mut other_assets = Vec::new();
    let mut fallback_js = Vec::new();
    let mut seen = HashSet::new();

    for url in raw_urls {
        let Some(resolved) = resolve_apple_script_url(&url) else {
            continue;
        };
        let path_only = resolved
            .split(|ch| ch == '?' || ch == '#')
            .next()
            .unwrap_or(&resolved);
        if !path_only.ends_with(".js") && !path_only.ends_with(".mjs") {
            continue;
        }
        if !seen.insert(resolved.clone()) {
            continue;
        }
        let lower_url = path_only.to_ascii_lowercase();
        if lower_url.contains("/assets/index") || lower_url.contains("index~") || lower_url.contains("index-") {
            index_assets.push(resolved);
        } else if lower_url.contains("/assets/") {
            other_assets.push(resolved);
        } else {
            fallback_js.push(resolved);
        }
    }

    index_assets.extend(other_assets);
    index_assets.extend(fallback_js);
    index_assets
}

fn extract_html_attr(tag_raw: &str, tag_lower: &str, attr_name: &str) -> Option<String> {
    let mut search_from = 0;
    while let Some(rel) = tag_lower[search_from..].find(attr_name) {
        let idx = search_from + rel;
        let before_ok = idx == 0 || tag_lower.as_bytes()[idx - 1].is_ascii_whitespace();
        let after = idx + attr_name.len();
        search_from = after;
        if !before_ok {
            continue;
        }
        let rest = tag_raw[after..].trim_start();
        let Some(rest) = rest.strip_prefix('=') else {
            continue;
        };
        let rest = rest.trim_start();
        let Some(first) = rest.as_bytes().first().copied() else {
            return None;
        };
        if first == b'"' || first == b'\'' {
            let quote = first as char;
            let inner = &rest[1..];
            let end = inner.find(quote)?;
            return Some(inner[..end].trim().to_string());
        } else {
            let end = rest
                .find(|ch: char| ch.is_ascii_whitespace() || ch == '>')
                .unwrap_or(rest.len());
            return Some(rest[..end].trim().to_string());
        }
    }
    None
}

fn resolve_apple_script_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let resolved = if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else if trimmed.starts_with('/') {
        format!("{AM_WEB_ORIGIN}{trimmed}")
    } else if trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        return None;
    };
    let parsed = reqwest::Url::parse(&resolved).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host == "music.apple.com" || host.ends_with(".music.apple.com") {
        Some(resolved)
    } else {
        None
    }
}

async fn fetch_web_dev_token(http: &reqwest::Client) -> Result<String, String> {
    let now = now_unix_secs();
    let mut last_err = String::new();
    let mut candidate_scripts = Vec::new();
    let mut seen_scripts = HashSet::new();

    for page_url in ["https://music.apple.com/us/browse", "https://music.apple.com/"] {
        let resp = match http.get(page_url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = format!("请求 {page_url} 返回 HTTP {}", r.status().as_u16());
                continue;
            }
            Err(e) => {
                last_err = format!("请求 {page_url} 失败: {e}");
                continue;
            }
        };
        let html = match resp.text().await {
            Ok(t) => t,
            Err(e) => {
                last_err = format!("读取 {page_url} 失败: {e}");
                continue;
            }
        };
        if let Some(tok) = extract_dev_token_from_text(&html, now) {
            return Ok(tok);
        }
        for script_url in extract_script_urls(&html) {
            if seen_scripts.insert(script_url.clone()) {
                candidate_scripts.push(script_url);
            }
        }
        if !candidate_scripts.is_empty() {
            break;
        }
    }

    for script_url in candidate_scripts.into_iter().take(6) {
        let resp = match http.get(&script_url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = format!("请求脚本 {script_url} 返回 HTTP {}", r.status().as_u16());
                continue;
            }
            Err(e) => {
                last_err = format!("请求脚本 {script_url} 失败: {e}");
                continue;
            }
        };
        let body = match resp.text().await {
            Ok(t) => t,
            Err(e) => {
                last_err = format!("读取脚本 {script_url} 失败: {e}");
                continue;
            }
        };
        if let Some(tok) = extract_dev_token_from_text(&body, now) {
            return Ok(tok);
        }
    }

    if last_err.is_empty() {
        Err("未能从 music.apple.com 提取 Apple Music Developer Token".to_string())
    } else {
        Err(format!("未能提取 Apple Music Developer Token（{last_err}）"))
    }
}

fn parse_search_total(node: Option<&Value>, offset: u32, count: usize) -> u64 {
    if let Some(total) = node
        .and_then(|n| n.pointer("/meta/total"))
        .and_then(Value::as_u64)
    {
        return total;
    }
    let has_next = node.and_then(|n| n.get("next")).and_then(Value::as_str).is_some();
    offset as u64 + count as u64 + if has_next { 1 } else { 0 }
}

fn parse_am_artist_brief(v: &Value) -> Option<ArtistBrief> {
    let catalog_item = v
        .pointer("/relationships/catalog/data")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first());
    let raw_id = catalog_item
        .and_then(|c| c.get("id"))
        .and_then(Value::as_str)
        .or_else(|| v.get("id").and_then(Value::as_str))
        .unwrap_or("")
        .trim();
    let name = catalog_item
        .and_then(|c| c.pointer("/attributes/name"))
        .and_then(Value::as_str)
        .or_else(|| v.pointer("/attributes/name").and_then(Value::as_str))
        .unwrap_or("")
        .trim();
    if name.is_empty() {
        return None;
    }
    let (id, mid) = if !raw_id.is_empty() {
        (stable_am_id(raw_id), Some(raw_id.to_string()))
    } else {
        (stable_am_id(&format!("artist:{name}")), None)
    };
    Some(ArtistBrief {
        id,
        name: name.to_string(),
        mid,
    })
}

pub fn parse_am_track(v: &Value) -> Option<Track> {
    parse_am_track_inner(v, None)
}

fn parse_am_track_with_album(
    v: &Value,
    fallback_album_id: &str,
    fallback_album_name: &str,
    fallback_album_pic: &str,
) -> Option<Track> {
    parse_am_track_inner(
        v,
        Some((fallback_album_id, fallback_album_name, fallback_album_pic)),
    )
}

fn parse_am_track_inner(v: &Value, fallback_album: Option<(&str, &str, &str)>) -> Option<Track> {
    let track_id = v.get("id").and_then(Value::as_str).unwrap_or("").trim();
    if track_id.is_empty() {
        return None;
    }
    let item_type = v.get("type").and_then(Value::as_str).unwrap_or("");
    let attrs = v.get("attributes").unwrap_or(&Value::Null);
    let catalog_item = v
        .pointer("/relationships/catalog/data")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first());
    let catalog_attrs = catalog_item.and_then(|c| c.get("attributes"));

    let name = attrs
        .get("name")
        .or_else(|| catalog_attrs.and_then(|ca| ca.get("name")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }

    let play_params_catalog_id = attrs
        .pointer("/playParams/catalogId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let rel_catalog_id = catalog_item
        .and_then(|c| c.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let catalog_id = if item_type == "songs"
        || (item_type.is_empty() && !track_id.starts_with("i.") && track_id.bytes().all(|b| b.is_ascii_digit()))
    {
        Some(track_id.to_string())
    } else {
        play_params_catalog_id
            .or(rel_catalog_id)
            .map(String::from)
    };

    let mut artists: Vec<ArtistBrief> = v
        .pointer("/relationships/artists/data")
        .or_else(|| catalog_item.and_then(|c| c.pointer("/relationships/artists/data")))
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_am_artist_brief).collect())
        .unwrap_or_default();
    if artists.is_empty() {
        let artist_name = attrs
            .get("artistName")
            .or_else(|| catalog_attrs.and_then(|ca| ca.get("artistName")))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if !artist_name.is_empty() {
            artists.push(ArtistBrief {
                id: stable_am_id(&format!("artist:{artist_name}")),
                name: artist_name.to_string(),
                mid: None,
            });
        }
    }

    let album_rel = v
        .pointer("/relationships/albums/data")
        .or_else(|| catalog_item.and_then(|c| c.pointer("/relationships/albums/data")))
        .and_then(Value::as_array)
        .and_then(|arr| arr.first());

    let album_mid = album_rel
        .and_then(|a| a.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| fallback_album.map(|(id, _, _)| id.to_string()).filter(|s| !s.is_empty()));

    let album_name = attrs
        .get("albumName")
        .or_else(|| album_rel.and_then(|a| a.pointer("/attributes/name")))
        .or_else(|| catalog_attrs.and_then(|ca| ca.get("albumName")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| fallback_album.map(|(_, n, _)| n.to_string()))
        .unwrap_or_default();

    let pic_url = extract_artwork_url(attrs, AM_ARTWORK_SIZE)
        .or_else(|| catalog_attrs.and_then(|ca| extract_artwork_url(ca, AM_ARTWORK_SIZE)))
        .or_else(|| {
            album_rel
                .and_then(|a| a.get("attributes"))
                .and_then(|aa| extract_artwork_url(aa, AM_ARTWORK_SIZE))
        })
        .or_else(|| fallback_album.map(|(_, _, p)| p.to_string()))
        .unwrap_or_default();

    let album_id = album_mid
        .as_deref()
        .map(stable_am_id)
        .unwrap_or_else(|| stable_am_id(&format!("album:{album_name}")));

    let duration_ms = attrs
        .get("durationInMillis")
        .or_else(|| catalog_attrs.and_then(|ca| ca.get("durationInMillis")))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    let numeric_id = stable_am_id(catalog_id.as_deref().unwrap_or(track_id));

    Some(Track {
        id: numeric_id,
        name,
        artists,
        album: AlbumBrief {
            id: album_id,
            name: album_name,
            pic_url,
            mid: album_mid,
        },
        duration_ms,
        fee: 0,
        reason: None,
        source: "am".to_string(),
        source_id: Some(track_id.to_string()),
        catalog_id,
        media_mid: None,
        local_path: None,
        file_format: "aac".to_string(),
        bit_depth: 0,
        sample_rate: 44_100,
        size_bytes: 0,
        origin: None,
    })
}

fn is_favorite_songs_playlist(attrs: &Value) -> bool {
    if attrs
        .get("isFavoriteSongs")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return true;
    }
    let name = attrs.get("name").and_then(Value::as_str).unwrap_or("").trim();
    matches!(name, "Favorite Songs" | "Favourite Songs" | "喜爱的歌曲" | "喜愛歌曲")
}

fn parse_am_playlist_summary(v: &Value, is_library: bool) -> Option<PlaylistSummary> {
    let raw_id = v.get("id").and_then(Value::as_str).unwrap_or("").trim();
    if raw_id.is_empty() {
        return None;
    }
    let attrs = v.get("attributes").unwrap_or(&Value::Null);
    let name = attrs
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    let cover_img_url = extract_artwork_url(attrs, AM_ARTWORK_SIZE).unwrap_or_default();
    let description = attrs
        .pointer("/description/standard")
        .or_else(|| attrs.pointer("/description/short"))
        .and_then(Value::as_str)
        .map(strip_basic_html)
        .filter(|s| !s.is_empty());
    let creator_name = attrs
        .get("curatorName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Apple Music")
        .to_string();
    let can_edit = attrs.get("canEdit").and_then(Value::as_bool).unwrap_or(false);
    let subscribed = is_library && !can_edit;
    let special_type = if is_library && is_favorite_songs_playlist(attrs) {
        5
    } else {
        0
    };
    let track_count = attrs
        .get("trackCount")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let date_added = attrs
        .get("dateAdded")
        .and_then(Value::as_str)
        .map(parse_am_date_ms)
        .unwrap_or(0);
    let last_modified = attrs
        .get("lastModifiedDate")
        .and_then(Value::as_str)
        .map(parse_am_date_ms)
        .unwrap_or(date_added);

    Some(PlaylistSummary {
        id: stable_am_id(raw_id),
        name,
        cover_img_url,
        track_count,
        play_count: 0,
        creator_id: 0,
        creator_name,
        subscribed,
        description,
        special_type,
        create_time: date_added,
        update_time: last_modified,
        stable_update_time: last_modified,
        source: Some("am".to_string()),
        mid: Some(raw_id.to_string()),
    })
}

fn parse_am_playlist_detail_header(v: &Value, id: &str, is_library: bool) -> PlaylistDetail {
    let attrs = v.get("attributes").unwrap_or(&Value::Null);
    let name = attrs
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let cover_img_url = extract_artwork_url(attrs, AM_ARTWORK_SIZE).unwrap_or_default();
    let description = attrs
        .pointer("/description/standard")
        .or_else(|| attrs.pointer("/description/short"))
        .and_then(Value::as_str)
        .map(strip_basic_html)
        .unwrap_or_default();
    let creator_name = attrs
        .get("curatorName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Apple Music")
        .to_string();
    let can_edit = attrs.get("canEdit").and_then(Value::as_bool).unwrap_or(false);
    let special_type = if is_library && is_favorite_songs_playlist(attrs) {
        5
    } else {
        0
    };
    let update_time = attrs
        .get("lastModifiedDate")
        .and_then(Value::as_str)
        .map(parse_am_date_ms)
        .unwrap_or(0)
        .max(0) as u64;

    PlaylistDetail {
        id: stable_am_id(id),
        name,
        cover_img_url,
        description,
        creator_id: 0,
        creator_name,
        creator_avatar: String::new(),
        track_count: attrs
            .get("trackCount")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        play_count: 0,
        subscribed: is_library && !can_edit,
        favorited: None,
        special_type,
        update_time,
        tracks: Vec::new(),
        source: Some("am".to_string()),
        mid: Some(id.to_string()),
    }
}

fn parse_am_artist_summary(v: &Value) -> Option<ArtistSummary> {
    let raw_id = v.get("id").and_then(Value::as_str).unwrap_or("").trim();
    if raw_id.is_empty() {
        return None;
    }
    let attrs = v.get("attributes").unwrap_or(&Value::Null);
    let name = attrs
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    let pic_url = extract_artwork_url(attrs, AM_ARTWORK_SIZE).unwrap_or_default();
    Some(ArtistSummary {
        id: stable_am_id(raw_id),
        name,
        pic_url,
        aliases: Vec::new(),
        album_size: 0,
        music_size: 0,
        source: Some("am".to_string()),
        mid: Some(raw_id.to_string()),
    })
}

fn parse_am_album_summary(v: &Value) -> Option<AlbumSummary> {
    let raw_id = v.get("id").and_then(Value::as_str).unwrap_or("").trim();
    if raw_id.is_empty() {
        return None;
    }
    let attrs = v.get("attributes").unwrap_or(&Value::Null);
    let catalog_item = v
        .pointer("/relationships/catalog/data")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first());
    let catalog_attrs = catalog_item.and_then(|c| c.get("attributes"));

    let preferred_mid = catalog_item
        .and_then(|c| c.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(raw_id);

    let name = attrs
        .get("name")
        .or_else(|| catalog_attrs.and_then(|ca| ca.get("name")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    let pic_url = extract_artwork_url(attrs, AM_ARTWORK_SIZE)
        .or_else(|| catalog_attrs.and_then(|ca| extract_artwork_url(ca, AM_ARTWORK_SIZE)))
        .unwrap_or_default();
    let publish_str = attrs
        .get("releaseDate")
        .or_else(|| catalog_attrs.and_then(|ca| ca.get("releaseDate")))
        .and_then(Value::as_str)
        .unwrap_or("");
    let size = attrs
        .get("trackCount")
        .or_else(|| catalog_attrs.and_then(|ca| ca.get("trackCount")))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let artist_name = attrs
        .get("artistName")
        .or_else(|| catalog_attrs.and_then(|ca| ca.get("artistName")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    Some(AlbumSummary {
        id: stable_am_id(preferred_mid),
        name,
        pic_url,
        publish_time: parse_am_date_ms(publish_str),
        size,
        artist_name,
        source: Some("am".to_string()),
        mid: Some(preferred_mid.to_string()),
    })
}

fn parse_albums_page(json: &Value, offset: u32) -> ArtistAlbumsPage {
    let albums: Vec<AlbumSummary> = json
        .get("data")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_am_album_summary).collect())
        .unwrap_or_default();
    let has_more = json.get("next").and_then(Value::as_str).is_some();
    let total = json
        .pointer("/meta/total")
        .and_then(Value::as_u64)
        .unwrap_or_else(|| offset as u64 + albums.len() as u64 + if has_more { 1 } else { 0 });
    ArtistAlbumsPage {
        total,
        albums,
        has_more,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_es256_jwt_from_bundle_text() {
        // Header: {"alg":"ES256","typ":"JWT"}
        let header = URL_SAFE_NO_PAD.encode(r#"{"alg":"ES256","typ":"JWT"}"#);
        // Payload with far-future exp and AMPWebPlay issuer.
        let payload = URL_SAFE_NO_PAD.encode(r#"{"iss":"AMPWebPlay","iat":1700000000,"exp":2500000000}"#);
        let sig = "a".repeat(64);
        let valid_jwt = format!("{header}.{payload}.{sig}");

        // Expired token should be ignored.
        let expired_payload = URL_SAFE_NO_PAD.encode(r#"{"iss":"AMPWebPlay","exp":1000}"#);
        let expired_jwt = format!("{header}.{expired_payload}.{sig}");

        let bundle = format!(
            r#"const old="{expired_jwt}";const prod="{valid_jwt}";export default prod;"#
        );
        let got = extract_dev_token_from_text(&bundle, 1_750_000_000).expect("should find JWT");
        assert_eq!(got, valid_jwt);
        assert_eq!(decode_jwt_exp(&got), Some(2_500_000_000));
        assert!(is_dev_token_fresh(&got, 1_750_000_000, 1_750_003_600));
        assert!(!is_dev_token_fresh(&got, 1_750_000_000, 1_750_000_000 + DEV_TOKEN_MAX_AGE_SECS));
    }

    #[test]
    fn extracts_prioritized_apple_script_urls() {
        let html = r#"
            <html><head>
            <link rel="modulepreload" href="/assets/vendor-123.js">
            <link rel="modulepreload" href="/assets/index~abc123.js">
            <script type="module" src="https://evil.example.com/assets/index.js"></script>
            <script type="module" src="/assets/index~abc123.js"></script>
            <script src="/other/boot.js?v=1"></script>
            </head></html>
        "#;
        let urls = extract_script_urls(html);
        assert_eq!(
            urls,
            vec![
                "https://music.apple.com/assets/index~abc123.js",
                "https://music.apple.com/assets/vendor-123.js",
                "https://music.apple.com/other/boot.js?v=1",
            ]
        );
    }

    #[test]
    fn normalizes_artwork_template_urls() {
        assert_eq!(
            format_artwork_url(
                "http://is1-ssl.mzstatic.com/image/thumb/Music125/{w}x{h}bb.{f}",
                600
            ),
            "https://is1-ssl.mzstatic.com/image/thumb/Music125/600x600bb.jpg"
        );
        assert_eq!(
            format_artwork_url(
                "https://is1-ssl.mzstatic.com/image/thumb/abc/{w}x{h}{c}.jpg",
                300
            ),
            "https://is1-ssl.mzstatic.com/image/thumb/abc/300x300bb.jpg"
        );
        assert_eq!(format_artwork_url("", 600), "");
    }

    #[test]
    fn parses_media_user_token_and_cookie_strings() {
        assert_eq!(
            extract_media_user_token("  Abc+Def/123==  "),
            Some("Abc+Def/123==".to_string())
        );
        assert_eq!(
            extract_media_user_token("a=1; media-user-token=Abc%2BDef%2F123%3D%3D; b=2"),
            Some("Abc+Def/123==".to_string())
        );
        assert_eq!(
            extract_media_user_token("Cookie: foo=bar; media-user-token=\"Raw+Tok==\""),
            Some("Raw+Tok==".to_string())
        );
        assert_eq!(
            extract_media_user_token("foo=bar; other=baz"),
            None
        );
        assert_eq!(extract_media_user_token("   "), None);
    }

    #[test]
    fn hashes_ids_deterministically_and_js_safely() {
        let cat = stable_am_id("1440857781");
        assert_eq!(cat, 1440857781);
        assert!(cat <= JS_SAFE_MAX_U64);

        let lib1 = stable_am_id("p.abcXYZ123");
        let lib2 = stable_am_id("p.abcXYZ123");
        let lib3 = stable_am_id("pl.u-other");
        assert_eq!(lib1, lib2);
        assert_ne!(lib1, lib3);
        assert!(lib1 >= AM_HASH_NAMESPACE_BIT);
        assert!(lib1 <= JS_SAFE_MAX_U64);
    }

    #[test]
    fn maps_catalog_and_library_tracks_cleanly() {
        let catalog_song = json!({
            "id": "1440857781",
            "type": "songs",
            "attributes": {
                "name": "Come Together",
                "artistName": "The Beatles",
                "albumName": "Abbey Road",
                "durationInMillis": 259947,
                "artwork": {
                    "url": "https://is1-ssl.mzstatic.com/image/thumb/Music/{w}x{h}bb.jpg"
                }
            },
            "relationships": {
                "artists": {
                    "data": [{ "id": "136975", "attributes": { "name": "The Beatles" } }]
                },
                "albums": {
                    "data": [{ "id": "1441164426", "attributes": { "name": "Abbey Road" } }]
                }
            }
        });
        let tr = parse_am_track(&catalog_song).expect("catalog track");
        assert_eq!(tr.id, 1440857781);
        assert_eq!(tr.source, "am");
        assert_eq!(tr.source_id.as_deref(), Some("1440857781"));
        assert_eq!(tr.catalog_id.as_deref(), Some("1440857781"));
        assert_eq!(tr.album.mid.as_deref(), Some("1441164426"));
        assert_eq!(tr.artists[0].mid.as_deref(), Some("136975"));
        assert_eq!(
            tr.album.pic_url,
            "https://is1-ssl.mzstatic.com/image/thumb/Music/600x600bb.jpg"
        );

        let library_song = json!({
            "id": "i.9rW8yL1C",
            "type": "library-songs",
            "attributes": {
                "name": "Something",
                "artistName": "The Beatles",
                "albumName": "Abbey Road",
                "durationInMillis": 182293,
                "playParams": { "id": "i.9rW8yL1C", "catalogId": "1441164495" },
                "artwork": {
                    "url": "https://is1-ssl.mzstatic.com/image/thumb/Music/{w}x{h}bb.jpg"
                }
            },
            "relationships": {
                "catalog": {
                    "data": [{
                        "id": "1441164495",
                        "type": "songs",
                        "relationships": {
                            "artists": { "data": [{ "id": "136975", "attributes": { "name": "The Beatles" } }] },
                            "albums": { "data": [{ "id": "1441164426", "attributes": { "name": "Abbey Road" } }] }
                        }
                    }]
                }
            }
        });
        let lt = parse_am_track(&library_song).expect("library track");
        assert_eq!(lt.id, 1441164495);
        assert_eq!(lt.source, "am");
        assert_eq!(lt.source_id.as_deref(), Some("i.9rW8yL1C"));
        assert_eq!(lt.catalog_id.as_deref(), Some("1441164495"));
        assert_eq!(lt.artists[0].mid.as_deref(), Some("136975"));
        assert_eq!(lt.album.mid.as_deref(), Some("1441164426"));
    }

    #[test]
    fn parses_am_dates_to_ms() {
        assert_eq!(parse_am_date_ms("2003-07-31"), 1_059_609_600_000);
        assert_eq!(parse_am_date_ms("2003-07-31T12:34:56Z"), 1_059_609_600_000);
        assert_eq!(parse_am_date_ms("invalid"), 0);
    }
}
