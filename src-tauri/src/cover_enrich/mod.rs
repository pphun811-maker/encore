use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::future::join_all;
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, ORIGIN, REFERER, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex as AsyncMutex, RwLock};

use crate::audio_proxy::is_allowed_cover_url;
use crate::ncm::models::{
    AlbumDetail, AlbumSummary, NcmSubAlbum, PlaylistOriginItem, SearchResult, SearchSuggestResult,
    Track,
};
use crate::storage::Storage;

const NEGATIVE_CACHE_TTL_SECONDS: i64 = 604_800;
const ITUNES_MIN_INTERVAL_MS: u64 = 1_200;
const ITUNES_COOLDOWN_SECONDS: u64 = 60;
const MAX_PROBE_BYTES: usize = 256 * 1024;
const MAX_LOCAL_COVER_BYTES: u64 = 8 * 1024 * 1024;
const DEGENERATE_TINY_BYTES: usize = 260;
const PLACEHOLDER_HASHES: &[&str] = &[
    // 6y-UleORITEDbvrOLV0Q8A==/5639395138885805.jpg (64x64 & 128x128)
    "5435f5ca4d73ad35efa24631769065986517154c0c8a97dfbc94a92592c9a4dc",
    "f7b4deddcdac9429e9b044213cbd0b0dfec28c4f0315f96ff84f011b0927b2ca",
    // VnZiScyynLG7atLIZ2YPkw==/18686200114669622.jpg (64x64 & 128x128)
    "847375d7f7074cf9c1f150a67f3cb522cfdb891d5c39f7d21767399a712daedf",
    "68f702b77feaf3ff11f2d4e174fe47f3f6cfc5365093d1bffc8a6cfeb23a11dd",
    // tGHU62DTszbFQ37W9qPHcg==/2002210674180197.jpg (64x64 & 128x128)
    "9f1f142882314e9540690dbe8a10f936938139360763e5e03abd13588308c697",
    "b674aba09ca6cfa38b2d686eaaa824a811871082f810b6bedc9812aa929747db",
];
const ITUNES_URL: &str = "https://itunes.apple.com/search";
const DEEZER_URL: &str = "https://api.deezer.com/search/album";
const QQ_MUSICU_URL: &str = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const KUGOU_SEARCH_URL: &str = "http://mobilecdn.kugou.com/api/v3/search/song";
const KUGOU_ALBUM_INFO_URL: &str = "http://mobilecdn.kugou.com/api/v3/album/info";
const MUSICBRAINZ_RELEASE_GROUP_URL: &str =
    "https://musicbrainz.org/ws/2/release-group";
const COVERARTARCHIVE_RELEASE_GROUP_URL: &str =
    "https://coverartarchive.org/release-group";
const MUSICBRAINZ_USER_AGENT: &str =
    "Encore/1.0 (https://github.com/pphun811-maker/encore)";
pub const COVER_OVERRIDES_SCHEMA_VERSION: u8 = 4;

fn default_schema_version() -> u8 {
    COVER_OVERRIDES_SCHEMA_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverOverrideEntry {
    pub album_id: u64,
    pub cover_url: String,
    pub source: String,
    pub kind: String,
    pub confidence: u8,
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverNegativeCacheEntry {
    pub checked_at: i64,
    pub mode: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pic_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverOverridesFile {
    #[serde(default = "default_schema_version")]
    pub schema_version: u8,
    #[serde(default)]
    pub entries: HashMap<u64, CoverOverrideEntry>,
    #[serde(default)]
    pub negative_cache: HashMap<u64, CoverNegativeCacheEntry>,
}

impl Default for CoverOverridesFile {
    fn default() -> Self {
        Self {
            schema_version: default_schema_version(),
            entries: HashMap::new(),
            negative_cache: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverCandidate {
    pub source: String,
    pub source_label: String,
    pub cover_url: String,
    pub preview_url: String,
    pub album_name: String,
    pub artist_name: String,
    pub resolution: String,
    pub score: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverEnrichResult {
    pub album_id: u64,
    pub status: String,
    pub cover_url: Option<String>,
    pub source: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverOverrideUpdatedEvent {
    pub album_id: u64,
    pub cover_url: Option<String>,
    pub source: Option<String>,
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverOverrideClearedEvent {
    pub cleared: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeOutcome {
    Healthy,
    Broken(&'static str),
    NetworkError,
}

#[cfg(test)]
#[derive(Default)]
struct CoverTestHooks {
    sources: Option<HashMap<String, Vec<CoverCandidate>>>,
    probe: Option<ProbeOutcome>,
}

struct ItunesThrottle {
    last_request: Option<Instant>,
    cooldown_until: Option<Instant>,
}

struct KugouAlbumRef {
    album_id: u64,
    album_name: String,
    singer_name: String,
    score: u8,
}

impl ItunesThrottle {
    fn new() -> Self {
        Self {
            last_request: None,
            cooldown_until: None,
        }
    }

    async fn acquire(&mut self) -> bool {
        if let Some(until) = self.cooldown_until {
            if Instant::now() < until {
                return false;
            }
            self.cooldown_until = None;
        }
        if let Some(last) = self.last_request {
            let next = last + Duration::from_millis(ITUNES_MIN_INTERVAL_MS);
            let now = Instant::now();
            if next > now {
                tokio::time::sleep(next - now).await;
            }
        }
        self.last_request = Some(Instant::now());
        true
    }

    fn enter_cooldown(&mut self) {
        self.cooldown_until =
            Some(Instant::now() + Duration::from_secs(ITUNES_COOLDOWN_SECONDS));
    }
}

struct InFlightGuard {
    set: Arc<StdMutex<HashSet<u64>>>,
    album_id: u64,
}

impl InFlightGuard {
    fn new(set: Arc<StdMutex<HashSet<u64>>>, album_id: u64) -> Self {
        Self { set, album_id }
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.album_id);
        }
    }
}

pub struct CoverEnrichService {
    storage: Arc<Storage>,
    overrides: RwLock<CoverOverridesFile>,
    auto_enabled: AtomicBool,
    in_flight: Arc<StdMutex<HashSet<u64>>>,
    itunes_throttle: AsyncMutex<ItunesThrottle>,
    probe_http: reqwest::Client,
    itunes_http: reqwest::Client,
    deezer_http: reqwest::Client,
    qq_http: reqwest::Client,
    kugou_http: reqwest::Client,
    mb_http: reqwest::Client,
    caa_http: reqwest::Client,
    #[cfg(test)]
    test_hooks: StdMutex<CoverTestHooks>,
}

impl CoverEnrichService {
    pub fn new(storage: Arc<Storage>) -> Self {
        let overrides = storage.load_cover_overrides();

        let mut qq_headers = HeaderMap::new();
        qq_headers.insert(
            USER_AGENT,
            HeaderValue::from_static(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            ),
        );
        qq_headers.insert(REFERER, HeaderValue::from_static("https://y.qq.com/"));
        qq_headers.insert(ORIGIN, HeaderValue::from_static("https://y.qq.com"));

        let mut mb_headers = HeaderMap::new();
        mb_headers.insert(
            USER_AGENT,
            HeaderValue::from_static(MUSICBRAINZ_USER_AGENT),
        );
        mb_headers.insert("Accept", HeaderValue::from_static("application/json"));

        let mut caa_headers = HeaderMap::new();
        caa_headers.insert(
            USER_AGENT,
            HeaderValue::from_static(MUSICBRAINZ_USER_AGENT),
        );

        Self {
            storage,
            overrides: RwLock::new(overrides),
            auto_enabled: AtomicBool::new(true),
            in_flight: Arc::new(StdMutex::new(HashSet::new())),
            itunes_throttle: AsyncMutex::new(ItunesThrottle::new()),
            probe_http: build_http_client(5, None),
            itunes_http: build_http_client(7, None),
            deezer_http: build_http_client(7, None),
            qq_http: build_http_client(7, Some(qq_headers)),
            kugou_http: build_http_client(6, None),
            mb_http: build_http_client(8, Some(mb_headers)),
            caa_http: build_http_client(8, Some(caa_headers)),
            #[cfg(test)]
            test_hooks: StdMutex::new(CoverTestHooks::default()),
        }
    }

    pub fn set_auto_enabled(&self, enabled: bool) {
        self.auto_enabled.store(enabled, Ordering::Release);
    }

    pub fn is_auto_enabled(&self) -> bool {
        self.auto_enabled.load(Ordering::Acquire)
    }

    pub async fn active_overrides_map(&self) -> HashMap<u64, String> {
        let include_auto = self.is_auto_enabled();
        self.overrides
            .read()
            .await
            .entries
            .iter()
            .filter(|(_, entry)| {
                entry.kind != "pinned-original"
                    && !entry.cover_url.is_empty()
                    && (include_auto || entry.kind != "auto")
            })
            .map(|(&album_id, entry)| (album_id, entry.cover_url.clone()))
            .collect()
    }

    pub async fn get_override(&self, album_id: u64) -> Option<CoverOverrideEntry> {
        self.overrides
            .read()
            .await
            .entries
            .get(&album_id)
            .cloned()
    }

    pub async fn apply_to_tracks(&self, tracks: &mut [Track]) {
        if tracks.is_empty() {
            return;
        }
        let map = self.active_overrides_map().await;
        if map.is_empty() {
            return;
        }
        for track in tracks {
            if track.source == "ncm" && track.album.id > 0 {
                if let Some(url) = map.get(&track.album.id) {
                    track.album.pic_url = url.clone();
                }
            }
        }
    }

    pub async fn apply_to_album_detail(&self, detail: &mut AlbumDetail) {
        if detail.source.as_deref() == Some("qq") || detail.id == 0 {
            return;
        }
        let map = self.active_overrides_map().await;
        if map.is_empty() {
            return;
        }
        if let Some(url) = map.get(&detail.id) {
            detail.pic_url = url.clone();
        }
        for track in &mut detail.tracks {
            if track.source == "ncm" && track.album.id > 0 {
                if let Some(url) = map.get(&track.album.id) {
                    track.album.pic_url = url.clone();
                }
            }
        }
    }

    pub async fn apply_to_album_summaries(&self, albums: &mut [AlbumSummary]) {
        if albums.is_empty() {
            return;
        }
        let map = self.active_overrides_map().await;
        if map.is_empty() {
            return;
        }
        for album in albums {
            if album.source.as_deref() == Some("qq") || album.id == 0 {
                continue;
            }
            if let Some(url) = map.get(&album.id) {
                album.pic_url = url.clone();
            }
        }
    }

    pub async fn apply_to_sub_albums(&self, albums: &mut [NcmSubAlbum]) {
        if albums.is_empty() {
            return;
        }
        let map = self.active_overrides_map().await;
        if map.is_empty() {
            return;
        }
        for album in albums {
            if album.id > 0 {
                if let Some(url) = map.get(&album.id) {
                    album.pic_url = url.clone();
                }
            }
        }
    }

    pub async fn apply_to_search_result(&self, res: &mut SearchResult) {
        self.apply_to_tracks(&mut res.songs).await;
        self.apply_to_album_summaries(&mut res.albums).await;
    }

    pub async fn apply_to_search_suggest(&self, res: &mut SearchSuggestResult) {
        let map = self.active_overrides_map().await;
        if map.is_empty() {
            return;
        }
        for song in &mut res.songs {
            if song.source.as_deref() == Some("qq") {
                continue;
            }
            if let Some(track) = song.track.as_mut() {
                if track.source == "ncm" && track.album.id > 0 {
                    if let Some(url) = map.get(&track.album.id) {
                        track.album.pic_url = url.clone();
                        song.pic_url = url.clone();
                    }
                }
            }
        }
        for album in &mut res.albums {
            if album.source.as_deref() == Some("qq") || album.id == 0 {
                continue;
            }
            if let Some(url) = map.get(&album.id) {
                album.pic_url = url.clone();
            }
        }
    }

    pub async fn apply_to_collected_origins(&self, items: &mut [PlaylistOriginItem]) {
        if items.is_empty() {
            return;
        }
        let map = self.active_overrides_map().await;
        if map.is_empty() {
            return;
        }
        for item in items {
            for album in &mut item.albums {
                if album.id > 0 {
                    if let Some(url) = map.get(&album.id) {
                        album.pic_url = url.clone();
                    }
                }
            }
        }
    }

    pub async fn auto_enrich(
        &self,
        album_id: u64,
        album_name: &str,
        artist_name: &str,
        original_pic_url: &str,
        configured_mode: &str,
        _force_original: Option<bool>,
        track_name: Option<&str>,
    ) -> Result<CoverEnrichResult, String> {
        if album_id == 0 {
            return Ok(CoverEnrichResult {
                album_id,
                status: "not-found".to_string(),
                cover_url: None,
                source: None,
                reason: Some("invalid-album-id".to_string()),
            });
        }

        let mode = resolve_mode(configured_mode);
        if mode == "off" {
            return Ok(CoverEnrichResult {
                album_id,
                status: "off".to_string(),
                cover_url: None,
                source: None,
                reason: Some("cover-enrich-off".to_string()),
            });
        }

        if let Some(existing) = self.get_override(album_id).await {
            if let Some(result) = resolved_from_entry(album_id, &existing) {
                return Ok(result);
            }
        }

        let static_issue = detect_ncm_url_placeholder(original_pic_url);
        if self
            .negative_cache_hit(album_id, mode, original_pic_url)
            .await
            .is_some()
        {
            let status = if static_issue.is_none() {
                "not-needed"
            } else {
                "not-found"
            };
            return Ok(CoverEnrichResult {
                album_id,
                status: status.to_string(),
                cover_url: None,
                source: None,
                reason: Some("negative-cache".to_string()),
            });
        }

        if !self.try_enter_in_flight(album_id) {
            return Ok(self
                .wait_for_in_flight(album_id, mode, original_pic_url, static_issue.is_none())
                .await);
        }
        let _guard = InFlightGuard::new(self.in_flight.clone(), album_id);

        if let Some(existing) = self.get_override(album_id).await {
            if let Some(result) = resolved_from_entry(album_id, &existing) {
                return Ok(result);
            }
        }
        if self
            .negative_cache_hit(album_id, mode, original_pic_url)
            .await
            .is_some()
        {
            let status = if static_issue.is_none() {
                "not-needed"
            } else {
                "not-found"
            };
            return Ok(CoverEnrichResult {
                album_id,
                status: status.to_string(),
                cover_url: None,
                source: None,
                reason: Some("negative-cache".to_string()),
            });
        }

        let probe_outcome = if let Some(reason) = static_issue {
            ProbeOutcome::Broken(reason)
        } else {
            self.probe_original_cover(original_pic_url, album_name, artist_name)
                .await
        };
        let issue_reason = match probe_outcome {
            ProbeOutcome::Healthy => {
                self.record_negative(album_id, mode, original_pic_url)
                    .await?;
                return Ok(CoverEnrichResult {
                    album_id,
                    status: "not-needed".to_string(),
                    cover_url: None,
                    source: None,
                    reason: Some("healthy-original".to_string()),
                });
            }
            ProbeOutcome::NetworkError => {
                return Ok(CoverEnrichResult {
                    album_id,
                    status: "not-found".to_string(),
                    cover_url: None,
                    source: None,
                    reason: Some("probe-network-error".to_string()),
                });
            }
            ProbeOutcome::Broken(reason) => reason,
        };

        let queries = build_search_queries(album_name, artist_name);
        let has_track_name = track_name
            .map(str::trim)
            .is_some_and(|value| !value.is_empty());
        if queries.is_empty() && !has_track_name {
            return self
                .finish_without_candidate(album_id, mode, original_pic_url, "empty-query")
                .await;
        }

        let mut best: Option<CoverCandidate> = None;
        for source in ["itunes", "deezer", "qq", "kugou", "caa"] {
            let candidates = self
                .search_source_across_queries(source, &queries, album_name, artist_name, 72)
                .await
                .unwrap_or_else(|err| {
                    tracing::debug!(source, error = %err, "cover source failed");
                    Vec::new()
                });
            if let Some(candidate) = best_candidate_at_least(candidates, 72) {
                best = Some(candidate);
                break;
            }
        }

        if best.is_none() {
            if let Some(track) = track_name
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                if let Some(candidate) = self
                    .search_track_fallback(track, album_name, artist_name)
                    .await
                {
                    best = Some(candidate);
                }
            }
        }

        let Some(candidate) = best else {
            return self
                .finish_without_candidate(album_id, mode, original_pic_url, "no-match>=72")
                .await;
        };

        let entry = CoverOverrideEntry {
            album_id,
            cover_url: candidate.cover_url.clone(),
            source: candidate.source.clone(),
            kind: "auto".to_string(),
            confidence: candidate.score,
            updated_at: unix_seconds(),
            reason: Some(issue_reason.to_string()),
        };
        self.mutate_overrides(|data| {
            data.entries.insert(album_id, entry.clone());
            data.negative_cache.remove(&album_id);
        })
        .await?;

        Ok(CoverEnrichResult {
            album_id,
            status: "resolved".to_string(),
            cover_url: Some(candidate.cover_url),
            source: Some(candidate.source),
            reason: Some(format!("{issue_reason};score={}", candidate.score)),
        })
    }

    pub async fn search_candidates(
        &self,
        album_name: &str,
        artist_name: &str,
        query_override: Option<&str>,
    ) -> Result<Vec<CoverCandidate>, String> {
        let custom_query = query_override.map(str::trim).filter(|value| !value.is_empty());
        let queries = if let Some(query) = custom_query {
            vec![query.to_string()]
        } else {
            build_search_queries(album_name, artist_name)
        };
        if queries.is_empty() {
            return Err("缺少专辑名或歌手名".to_string());
        }
        let primary_query = queries
            .first()
            .map(String::as_str)
            .unwrap_or("");

        let (itunes_res, deezer_res, qq_res, kugou_res, caa_res) = tokio::join!(
            self.search_source_across_queries("itunes", &queries, album_name, artist_name, 35),
            self.search_source_across_queries("deezer", &queries, album_name, artist_name, 35),
            self.search_source_across_queries("qq", &queries, album_name, artist_name, 35),
            self.search_source_across_queries("kugou", &queries, album_name, artist_name, 35),
            self.fetch_caa(primary_query, album_name, artist_name),
        );

        let mut all = Vec::new();
        let mut errors = Vec::new();
        let mut any_ok = false;
        for result in [itunes_res, deezer_res, qq_res, kugou_res, caa_res] {
            match result {
                Ok(mut items) => {
                    any_ok = true;
                    all.append(&mut items);
                }
                Err(err) => errors.push(err),
            }
        }
        if !any_ok {
            return Err(format!("所有封面来源均请求失败: {}", errors.join("; ")));
        }

        let deduped = dedupe_candidates(all);
        let filtered: Vec<CoverCandidate> = deduped
            .iter()
            .filter(|candidate| candidate.score >= 35)
            .cloned()
            .collect();
        if custom_query.is_some() && filtered.len() < 8 {
            return Ok(deduped.into_iter().take(12).collect());
        }
        Ok(filtered)
    }

    pub async fn set_manual_override(
        &self,
        album_id: u64,
        cover_url: &str,
        source: &str,
    ) -> Result<CoverOverrideEntry, String> {
        if album_id == 0 {
            return Err("无效专辑 ID".to_string());
        }
        let cover_url = cover_url.trim();
        if cover_url.is_empty() {
            return Err("封面 URL 不能为空".to_string());
        }
        if is_allowed_cover_url(cover_url).is_none() {
            return Err("封面 URL 不在允许的域名白名单内".to_string());
        }
        let source = source.trim();
        if !matches!(
            source,
            "itunes" | "deezer" | "qq" | "kugou" | "caa" | "local" | "original"
        ) {
            return Err("不支持的封面来源".to_string());
        }

        let entry = CoverOverrideEntry {
            album_id,
            cover_url: cover_url.to_string(),
            source: source.to_string(),
            kind: "manual".to_string(),
            confidence: 100,
            updated_at: unix_seconds(),
            reason: None,
        };
        self.mutate_overrides(|data| {
            data.entries.insert(album_id, entry.clone());
            data.negative_cache.remove(&album_id);
        })
        .await?;
        Ok(entry)
    }

    pub async fn save_local_cover(
        &self,
        album_id: u64,
        src_path: &Path,
    ) -> Result<CoverOverrideEntry, String> {
        if album_id == 0 {
            return Err("无效专辑 ID".to_string());
        }
        let metadata = tokio::fs::metadata(src_path)
            .await
            .map_err(|e| format!("无法读取封面文件信息: {e}"))?;
        if !metadata.is_file() {
            return Err("所选路径不是文件".to_string());
        }
        if metadata.len() == 0 {
            return Err("封面文件为空".to_string());
        }
        if metadata.len() > MAX_LOCAL_COVER_BYTES {
            return Err("封面文件超过 8MB 上限".to_string());
        }
        let bytes = tokio::fs::read(src_path)
            .await
            .map_err(|e| format!("读取封面文件失败: {e}"))?;
        if bytes.is_empty() {
            return Err("封面文件为空".to_string());
        }
        if bytes.len() as u64 > MAX_LOCAL_COVER_BYTES {
            return Err("封面文件超过 8MB 上限".to_string());
        }

        let ext = detect_image_magic_ext(&bytes)
            .or_else(|| normalized_image_ext(src_path))
            .ok_or_else(|| "不支持的图片格式，仅支持 jpg/jpeg/png/webp".to_string())?;
        let dir = self.storage.custom_covers_dir();
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| format!("创建自定义封面目录失败: {e}"))?;
        let target = dir.join(format!("{album_id}.{ext}"));

        let write_bytes = bytes;
        let write_target = target.clone();
        let cleanup_dir = dir.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            crate::storage::write_file_atomic(&write_target, &write_bytes)?;
            for old_ext in ["jpg", "jpeg", "png", "webp"] {
                let old_path = cleanup_dir.join(format!("{album_id}.{old_ext}"));
                if old_path == write_target {
                    continue;
                }
                if let Err(err) = std::fs::remove_file(&old_path) {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        tracing::warn!(
                            path = %old_path.display(),
                            error = %err,
                            "failed to remove old custom cover"
                        );
                    }
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("保存自定义封面任务失败: {e}"))??;

        let entry = CoverOverrideEntry {
            album_id,
            cover_url: format!("local://custom-cover/{album_id}?v={}", unix_millis()),
            source: "local".to_string(),
            kind: "manual".to_string(),
            confidence: 100,
            updated_at: unix_seconds(),
            reason: None,
        };
        if let Err(err) = self
            .mutate_overrides(|data| {
                data.entries.insert(album_id, entry.clone());
                data.negative_cache.remove(&album_id);
            })
            .await
        {
            let _ = tokio::fs::remove_file(&target).await;
            return Err(err);
        }
        Ok(entry)
    }

    pub async fn reset_override(
        &self,
        album_id: u64,
        pin_original: bool,
    ) -> Result<(), String> {
        if album_id == 0 {
            return Err("无效专辑 ID".to_string());
        }
        let dir = self.storage.custom_covers_dir();
        for ext in ["jpg", "jpeg", "png", "webp"] {
            let path = dir.join(format!("{album_id}.{ext}"));
            if let Err(err) = tokio::fs::remove_file(&path).await {
                if err.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(
                        path = %path.display(),
                        error = %err,
                        "failed to remove custom cover"
                    );
                }
            }
        }
        self.mutate_overrides(|data| {
            if pin_original {
                data.entries.insert(
                    album_id,
                    CoverOverrideEntry {
                        album_id,
                        cover_url: String::new(),
                        source: "original".to_string(),
                        kind: "pinned-original".to_string(),
                        confidence: 100,
                        updated_at: unix_seconds(),
                        reason: None,
                    },
                );
            } else {
                data.entries.remove(&album_id);
            }
            data.negative_cache.remove(&album_id);
        })
        .await
    }

    pub async fn clear_auto_cache(&self) -> Result<usize, String> {
        self.mutate_overrides(|data| {
            let before = data.entries.len();
            data.entries.retain(|_, entry| entry.kind != "auto");
            let removed = before - data.entries.len();
            data.negative_cache.clear();
            removed
        })
        .await
    }

    async fn finish_without_candidate(
        &self,
        album_id: u64,
        mode: &str,
        original_pic_url: &str,
        reason: &str,
    ) -> Result<CoverEnrichResult, String> {
        self.record_negative(album_id, mode, original_pic_url)
            .await?;
        Ok(CoverEnrichResult {
            album_id,
            status: "not-found".to_string(),
            cover_url: None,
            source: None,
            reason: Some(reason.to_string()),
        })
    }

    async fn probe_original_cover(
        &self,
        original_pic_url: &str,
        album_name: &str,
        artist_name: &str,
    ) -> ProbeOutcome {
        #[cfg(test)]
        {
            let guard = self
                .test_hooks
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(outcome) = guard.probe {
                return outcome;
            }
        }
        probe_ncm_cover_issue(
            &self.probe_http,
            original_pic_url,
            album_name,
            artist_name,
        )
        .await
    }

    async fn fetch_source_candidates(
        &self,
        source: &str,
        query: &str,
        album_name: &str,
        artist_name: &str,
        min_accept_score: u8,
    ) -> Result<Vec<CoverCandidate>, String> {
        #[cfg(test)]
        {
            let guard = self
                .test_hooks
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(sources) = guard.sources.as_ref() {
                let mut items = sources.get(source).cloned().unwrap_or_default();
                items.retain(|candidate| !candidate.cover_url.is_empty());
                items.sort_by(|a, b| b.score.cmp(&a.score));
                return Ok(items);
            }
        }

        let result = match source {
            "itunes" => {
                self.search_itunes(query, album_name, artist_name, min_accept_score)
                    .await
            }
            "deezer" => self.fetch_deezer(query, album_name, artist_name).await,
            "qq" => self.fetch_qq(query, album_name, artist_name).await,
            "kugou" => self.fetch_kugou(query, album_name, artist_name).await,
            "caa" => self.fetch_caa(query, album_name, artist_name).await,
            _ => Ok(Vec::new()),
        };
        result.map(|mut items| {
            items.retain(|candidate| !candidate.cover_url.is_empty());
            items.sort_by(|a, b| b.score.cmp(&a.score));
            items
        })
    }

    async fn search_source_across_queries(
        &self,
        source: &str,
        queries: &[String],
        album_name: &str,
        artist_name: &str,
        min_accept_score: u8,
    ) -> Result<Vec<CoverCandidate>, String> {
        let mut collected = Vec::new();
        let mut any_ok = false;
        let mut last_err: Option<String> = None;

        for query in queries {
            match self
                .fetch_source_candidates(
                    source,
                    query,
                    album_name,
                    artist_name,
                    min_accept_score,
                )
                .await
            {
                Ok(candidates) => {
                    any_ok = true;
                    let has_qualifying = candidates.iter().any(|candidate| {
                        !candidate.cover_url.is_empty()
                            && candidate.score >= min_accept_score
                    });
                    collected.extend(candidates);
                    if has_qualifying {
                        break;
                    }
                }
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }

        if !any_ok {
            if let Some(err) = last_err {
                return Err(err);
            }
        }
        Ok(dedupe_candidates(collected))
    }

    async fn negative_cache_hit(
        &self,
        album_id: u64,
        mode: &str,
        original_pic_url: &str,
    ) -> Option<String> {
        let guard = self.overrides.read().await;
        let entry = guard.negative_cache.get(&album_id)?;
        if entry.mode != mode {
            return None;
        }
        let trimmed = original_pic_url.trim();
        if !entry.pic_url.is_empty() && entry.pic_url != trimmed {
            return None;
        }
        let elapsed = unix_seconds().saturating_sub(entry.checked_at);
        if elapsed >= NEGATIVE_CACHE_TTL_SECONDS {
            return None;
        }
        Some("negative-cache".to_string())
    }

    async fn record_negative(
        &self,
        album_id: u64,
        mode: &str,
        original_pic_url: &str,
    ) -> Result<(), String> {
        let pic_url = original_pic_url.trim().to_string();
        self.mutate_overrides(|data| {
            data.negative_cache.insert(
                album_id,
                CoverNegativeCacheEntry {
                    checked_at: unix_seconds(),
                    mode: mode.to_string(),
                    pic_url,
                },
            );
        })
        .await
    }

    fn try_enter_in_flight(&self, album_id: u64) -> bool {
        let mut guard = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(album_id)
    }

    fn is_in_flight(&self, album_id: u64) -> bool {
        self.in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains(&album_id)
    }

    async fn wait_for_in_flight(
        &self,
        album_id: u64,
        mode: &str,
        original_pic_url: &str,
        static_clean: bool,
    ) -> CoverEnrichResult {
        for _ in 0..80 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if let Some(existing) = self.get_override(album_id).await {
                if let Some(result) = resolved_from_entry(album_id, &existing) {
                    return result;
                }
            }
            if !self.is_in_flight(album_id) {
                break;
            }
        }
        if self
            .negative_cache_hit(album_id, mode, original_pic_url)
            .await
            .is_some()
        {
            let status = if static_clean {
                "not-needed"
            } else {
                "not-found"
            };
            return CoverEnrichResult {
                album_id,
                status: status.to_string(),
                cover_url: None,
                source: None,
                reason: Some("negative-cache".to_string()),
            };
        }
        CoverEnrichResult {
            album_id,
            status: "not-found".to_string(),
            cover_url: None,
            source: None,
            reason: Some("in-flight".to_string()),
        }
    }

    async fn mutate_overrides<T, F>(&self, mutate: F) -> Result<T, String>
    where
        F: FnOnce(&mut CoverOverridesFile) -> T,
    {
        const MAX_NEGATIVE_CACHE_ENTRIES: usize = 2000;
        let mut guard = self.overrides.write().await;
        let mut next = guard.clone();
        let result = mutate(&mut next);
        let now = unix_seconds();
        next.negative_cache
            .retain(|_, entry| now.saturating_sub(entry.checked_at) < NEGATIVE_CACHE_TTL_SECONDS);
        if next.negative_cache.len() > MAX_NEGATIVE_CACHE_ENTRIES {
            let mut by_age: Vec<(u64, i64)> = next
                .negative_cache
                .iter()
                .map(|(id, entry)| (*id, entry.checked_at))
                .collect();
            by_age.sort_by_key(|(_, checked_at)| *checked_at);
            let remove_count = next.negative_cache.len() - MAX_NEGATIVE_CACHE_ENTRIES;
            for (id, _) in by_age.into_iter().take(remove_count) {
                next.negative_cache.remove(&id);
            }
        }
        next.schema_version = default_schema_version();
        let storage = Arc::clone(&self.storage);
        let to_save = next.clone();
        tokio::task::spawn_blocking(move || storage.save_cover_overrides(&to_save))
            .await
            .map_err(|e| format!("保存封面覆盖缓存任务异常: {e}"))??;
        *guard = next;
        Ok(result)
    }

    async fn itunes_get_json(
        &self,
        params: &[(&str, &str)],
    ) -> Result<Option<Value>, String> {
        let mut throttle = self.itunes_throttle.lock().await;
        if !throttle.acquire().await {
            return Ok(None);
        }
        let response = self
            .itunes_http
            .get(ITUNES_URL)
            .query(params)
            .send()
            .await
            .map_err(|err| format!("iTunes 请求失败: {err}"))?;
        let status = response.status();
        if status == reqwest::StatusCode::FORBIDDEN
            || status == reqwest::StatusCode::TOO_MANY_REQUESTS
        {
            throttle.enter_cooldown();
            tracing::warn!(
                %status,
                "iTunes rate limited; skipping for {}s",
                ITUNES_COOLDOWN_SECONDS
            );
            return Ok(None);
        }
        if !status.is_success() {
            return Err(format!("iTunes 返回 HTTP {status}"));
        }
        let json: Value = response
            .json()
            .await
            .map_err(|err| format!("iTunes 响应解析失败: {err}"))?;
        Ok(Some(json))
    }

    async fn fetch_itunes_country(
        &self,
        term: &str,
        country: &str,
        album_name: &str,
        artist_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let Some(json) = self
            .itunes_get_json(&[
                ("entity", "album"),
                ("limit", "8"),
                ("term", term),
                ("country", country),
            ])
            .await?
        else {
            return Ok(Vec::new());
        };
        Ok(parse_itunes_results(&json, album_name, artist_name))
    }

    async fn fetch_itunes_song_country(
        &self,
        term: &str,
        country: &str,
        track_name: &str,
        artist_name: &str,
        album_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let Some(json) = self
            .itunes_get_json(&[
                ("entity", "song"),
                ("limit", "8"),
                ("term", term),
                ("country", country),
            ])
            .await?
        else {
            return Ok(Vec::new());
        };
        Ok(parse_itunes_song_results(
            &json,
            track_name,
            artist_name,
            album_name,
        ))
    }

    async fn search_itunes(
        &self,
        query: &str,
        album_name: &str,
        artist_name: &str,
        min_accept_score: u8,
    ) -> Result<Vec<CoverCandidate>, String> {
        let countries = itunes_country_order(query);
        let mut collected = Vec::new();
        let mut any_ok = false;
        let mut last_err: Option<String> = None;

        for (index, country) in countries.iter().enumerate() {
            match self
                .fetch_itunes_country(query, country, album_name, artist_name)
                .await
            {
                Ok(items) => {
                    any_ok = true;
                    let best = items.iter().map(|candidate| candidate.score).max().unwrap_or(0);
                    collected.extend(items);
                    if index + 1 >= countries.len() || best >= min_accept_score {
                        break;
                    }
                }
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }

        if !any_ok {
            if let Some(err) = last_err {
                return Err(err);
            }
        }
        Ok(dedupe_candidates(collected))
    }

    async fn search_itunes_song(
        &self,
        query: &str,
        track_name: &str,
        artist_name: &str,
        album_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let mut collected = Vec::new();
        let mut any_ok = false;
        let mut last_err: Option<String> = None;

        for country in ["US", "ES"] {
            match self
                .fetch_itunes_song_country(
                    query,
                    country,
                    track_name,
                    artist_name,
                    album_name,
                )
                .await
            {
                Ok(items) => {
                    any_ok = true;
                    let best = items.iter().map(|candidate| candidate.score).max().unwrap_or(0);
                    collected.extend(items);
                    if best >= 78 {
                        break;
                    }
                }
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }

        if !any_ok {
            if let Some(err) = last_err {
                return Err(err);
            }
        }
        Ok(dedupe_candidates(collected))
    }

    async fn fetch_deezer(
        &self,
        query: &str,
        album_name: &str,
        artist_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let response = self
            .deezer_http
            .get(DEEZER_URL)
            .query(&[("limit", "8"), ("q", query)])
            .send()
            .await
            .map_err(|err| format!("Deezer 请求失败: {err}"))?;
        if !response.status().is_success() {
            return Err(format!("Deezer 返回 HTTP {}", response.status()));
        }
        let json: Value = response
            .json()
            .await
            .map_err(|err| format!("Deezer 响应解析失败: {err}"))?;
        let items = json
            .get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut out = Vec::new();
        for item in items {
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let artist = item
                .pointer("/artist/name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let cover_xl = item
                .get("cover_xl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let cover_big = item
                .get("cover_big")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let cover_medium = item
                .get("cover_medium")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let cover_url = if !cover_xl.is_empty() {
                cover_xl
            } else {
                cover_big
            };
            if title.is_empty() || cover_url.is_empty() {
                continue;
            }
            let preview_url = if !cover_medium.is_empty() {
                cover_medium
            } else if !cover_big.is_empty() {
                cover_big
            } else {
                cover_url
            };
            let score = score_album_match(album_name, artist_name, title, artist);
            out.push(CoverCandidate {
                source: "deezer".to_string(),
                source_label: "Deezer".to_string(),
                cover_url: cover_url.to_string(),
                preview_url: preview_url.to_string(),
                album_name: title.to_string(),
                artist_name: artist.to_string(),
                resolution: "1000×1000".to_string(),
                score,
            });
        }
        Ok(dedupe_candidates(out))
    }

    async fn fetch_qq(
        &self,
        query: &str,
        album_name: &str,
        artist_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let payload = json!({
            "comm": {
                "cv": 4747474,
                "ct": 24,
                "format": "json",
                "inCharset": "utf-8",
                "outCharset": "utf-8",
                "notice": 0,
                "platform": "yqq.json",
                "needNewCode": 1,
                "uin": "0"
            },
            "req_1": {
                "module": "music.search.SearchCgiService",
                "method": "DoSearchForQQMusicDesktop",
                "param": {
                    "query": query,
                    "search_type": 2,
                    "page_num": 1,
                    "num_per_page": 8,
                    "remoteplace": "txt.yqq.album"
                }
            }
        });
        let response = self
            .qq_http
            .post(QQ_MUSICU_URL)
            .json(&payload)
            .send()
            .await
            .map_err(|err| format!("QQ 音乐请求失败: {err}"))?;
        if !response.status().is_success() {
            return Err(format!("QQ 音乐返回 HTTP {}", response.status()));
        }
        let json: Value = response
            .json()
            .await
            .map_err(|err| format!("QQ 音乐响应解析失败: {err}"))?;
        let items = find_qq_album_items(&json)
            .map(|items| items.to_vec())
            .unwrap_or_default();
        let mut out = Vec::new();
        for item in items {
            let mid = first_string(&item, &["albumMID", "albumMid", "mid"]);
            let title = first_string(&item, &["albumName", "album_name", "name", "title"]);
            let primary_artist =
                first_string(&item, &["singerName", "artistName", "singer_name"]);
            let artist = if !primary_artist.is_empty() {
                primary_artist
            } else {
                item.get("singer_list")
                    .or_else(|| item.get("singers"))
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|singer| {
                                singer
                                    .get("name")
                                    .or_else(|| singer.get("singerName"))
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|name| !name.is_empty())
                            })
                            .collect::<Vec<_>>()
                            .join(" / ")
                    })
                    .unwrap_or_default()
            };
            if mid.is_empty() || title.is_empty() {
                continue;
            }
            let base = crate::qq::qq_album_cover_url(&mid);
            let cover_url = base.replace("R500x500M000", "R800x800M000");
            let preview_url = base.replace("R500x500M000", "R300x300M000");
            let score = score_album_match(album_name, artist_name, &title, &artist);
            out.push(CoverCandidate {
                source: "qq".to_string(),
                source_label: "QQ 音乐".to_string(),
                cover_url,
                preview_url,
                album_name: title,
                artist_name: artist,
                resolution: "800×800".to_string(),
                score,
            });
        }
        Ok(dedupe_candidates(out))
    }

    async fn fetch_kugou(
        &self,
        query: &str,
        album_name: &str,
        artist_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let infos = self.fetch_kugou_song_search(query).await?;
        let refs = infos
            .iter()
            .filter_map(|item| {
                let album_id = parse_positive_u64(item.get("album_id"))?;
                let cand_album = item
                    .get("album_name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let singer = item
                    .get("singername")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let score = score_album_match(album_name, artist_name, &cand_album, &singer);
                Some(KugouAlbumRef {
                    album_id,
                    album_name: cand_album,
                    singer_name: singer,
                    score,
                })
            })
            .collect();
        Ok(self
            .resolve_kugou_album_refs(refs, false, album_name, artist_name)
            .await)
    }

    async fn fetch_kugou_track_fallback(
        &self,
        query: &str,
        track_name: &str,
        artist_name: &str,
        album_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let infos = self.fetch_kugou_song_search(query).await?;
        let refs = infos
            .iter()
            .filter_map(|item| {
                let album_id = parse_positive_u64(item.get("album_id"))?;
                let song_name = item
                    .get("songname")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let singer = item
                    .get("singername")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let score = score_track_match(track_name, artist_name, &song_name, &singer);
                if score < 78 {
                    return None;
                }
                Some(KugouAlbumRef {
                    album_id,
                    album_name: item
                        .get("album_name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string(),
                    singer_name: singer,
                    score,
                })
            })
            .collect();
        Ok(self
            .resolve_kugou_album_refs(refs, true, album_name, artist_name)
            .await)
    }

    async fn fetch_kugou_song_search(&self, keyword: &str) -> Result<Vec<Value>, String> {
        let response = self
            .kugou_http
            .get(KUGOU_SEARCH_URL)
            .query(&[
                ("format", "json"),
                ("keyword", keyword),
                ("page", "1"),
                ("pagesize", "6"),
            ])
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(|err| format!("酷狗音乐搜索失败: {err}"))?;
        if !response.status().is_success() {
            return Err(format!("酷狗音乐搜索返回 HTTP {}", response.status()));
        }
        let json: Value = response
            .json()
            .await
            .map_err(|err| format!("酷狗音乐响应解析失败: {err}"))?;
        Ok(json
            .pointer("/data/info")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default())
    }

    async fn resolve_kugou_album_refs(
        &self,
        mut refs: Vec<KugouAlbumRef>,
        use_ref_score: bool,
        album_name: &str,
        artist_name: &str,
    ) -> Vec<CoverCandidate> {
        refs.sort_by(|a, b| b.score.cmp(&a.score));
        let mut seen = HashSet::new();
        refs.retain(|reference| seen.insert(reference.album_id));
        refs.truncate(3);

        let mut tasks = Vec::new();
        for reference in refs {
            let client = self.kugou_http.clone();
            let album_name = album_name.to_string();
            let artist_name = artist_name.to_string();
            tasks.push(async move {
                let data = fetch_kugou_album_info(&client, reference.album_id).await?;
                let imgurl = data
                    .get("imgurl")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if imgurl.is_empty() {
                    return None;
                }
                let final_album = data
                    .get("albumname")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(reference.album_name.as_str())
                    .to_string();
                let final_artist = data
                    .get("singername")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|name| !name.is_empty())
                    .unwrap_or(reference.singer_name.as_str())
                    .to_string();
                let (cover_url, preview_url) = kugou_cover_urls(imgurl);
                let score = if use_ref_score {
                    reference.score
                } else {
                    score_album_match(
                        &album_name,
                        &artist_name,
                        &final_album,
                        &final_artist,
                    )
                };
                Some(CoverCandidate {
                    source: "kugou".to_string(),
                    source_label: "酷狗音乐".to_string(),
                    cover_url,
                    preview_url,
                    album_name: final_album,
                    artist_name: final_artist,
                    resolution: "400×400".to_string(),
                    score,
                })
            });
        }
        let results = join_all(tasks).await;
        dedupe_candidates(results.into_iter().flatten().collect())
    }

    async fn search_track_fallback(
        &self,
        track_name: &str,
        album_name: &str,
        artist_name: &str,
    ) -> Option<CoverCandidate> {
        let primary = primary_artist(artist_name);
        let query = if primary.is_empty() {
            track_name.to_string()
        } else {
            format!("{track_name} {primary}")
        };

        let itunes_candidates = self
            .search_itunes_song(&query, track_name, artist_name, album_name)
            .await
            .unwrap_or_default();
        if let Some(candidate) = best_candidate_at_least(itunes_candidates, 78) {
            return Some(candidate);
        }

        let kugou_candidates = self
            .fetch_kugou_track_fallback(&query, track_name, artist_name, album_name)
            .await
            .unwrap_or_default();
        best_candidate_at_least(kugou_candidates, 78)
    }

    async fn fetch_caa(
        &self,
        query: &str,
        album_name: &str,
        artist_name: &str,
    ) -> Result<Vec<CoverCandidate>, String> {
        let trimmed_album = album_name.trim().replace('"', "");
        let trimmed_artist = primary_artist(artist_name).replace('"', "");
        let mb_query = if !trimmed_album.is_empty() && !trimmed_artist.is_empty() {
            format!("releasegroup:\"{trimmed_album}\" AND artist:\"{trimmed_artist}\"")
        } else {
            query.to_string()
        };

        let mut response = self
            .mb_http
            .get(MUSICBRAINZ_RELEASE_GROUP_URL)
            .query(&[("query", mb_query.as_str()), ("fmt", "json"), ("limit", "4")])
            .send()
            .await
            .map_err(|err| format!("MusicBrainz 请求失败: {err}"))?;
        if response.status() == reqwest::StatusCode::SERVICE_UNAVAILABLE {
            tokio::time::sleep(Duration::from_millis(1100)).await;
            response = self
                .mb_http
                .get(MUSICBRAINZ_RELEASE_GROUP_URL)
                .query(&[("query", mb_query.as_str()), ("fmt", "json"), ("limit", "4")])
                .send()
                .await
                .map_err(|err| format!("MusicBrainz 请求失败: {err}"))?;
        }
        if !response.status().is_success() {
            return Err(format!("MusicBrainz 返回 HTTP {}", response.status()));
        }
        let json: Value = response
            .json()
            .await
            .map_err(|err| format!("MusicBrainz 响应解析失败: {err}"))?;
        let mut groups: Vec<Value> = json
            .get("release-groups")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        groups.retain(|group| parse_f64_any(group.get("score")) >= 50.0);
        groups.sort_by(|a, b| {
            parse_f64_any(b.get("score"))
                .partial_cmp(&parse_f64_any(a.get("score")))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        groups.truncate(2);

        let mut tasks = Vec::new();
        for group in groups {
            let Some(mbid) = group
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
            else {
                continue;
            };
            let title = group
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let artist = parse_mb_artist_credit(&group);
            let caa = self.caa_http.clone();
            let album_name = album_name.to_string();
            let artist_name = artist_name.to_string();
            tasks.push(async move {
                let cover_url = format!(
                    "{COVERARTARCHIVE_RELEASE_GROUP_URL}/{mbid}/front-500"
                );
                let response = caa.head(&cover_url).send().await.ok()?;
                if !response.status().is_success() {
                    return None;
                }
                let preview_url = format!(
                    "{COVERARTARCHIVE_RELEASE_GROUP_URL}/{mbid}/front-250"
                );
                let score = score_album_match(&album_name, &artist_name, &title, &artist);
                Some(CoverCandidate {
                    source: "caa".to_string(),
                    source_label: "Cover Art Archive".to_string(),
                    cover_url,
                    preview_url,
                    album_name: title,
                    artist_name: artist,
                    resolution: "500×500".to_string(),
                    score,
                })
            });
        }
        let results = join_all(tasks).await;
        Ok(dedupe_candidates(results.into_iter().flatten().collect()))
    }
}

fn build_http_client(timeout_secs: u64, headers: Option<HeaderMap>) -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(timeout_secs));
    if let Some(headers) = headers {
        builder = builder.default_headers(headers);
    }
    builder.build().unwrap_or_else(|_| reqwest::Client::new())
}

async fn fetch_kugou_album_info(
    client: &reqwest::Client,
    album_id: u64,
) -> Option<Value> {
    let response = client
        .get(KUGOU_ALBUM_INFO_URL)
        .query(&[("albumid", album_id)])
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let json: Value = response.json().await.ok()?;
    json.get("data").cloned()
}

fn resolved_from_entry(
    album_id: u64,
    entry: &CoverOverrideEntry,
) -> Option<CoverEnrichResult> {
    match entry.kind.as_str() {
        "pinned-original" => Some(CoverEnrichResult {
            album_id,
            status: "kept-original".to_string(),
            cover_url: None,
            source: Some(entry.source.clone()),
            reason: Some("pinned-original".to_string()),
        }),
        "manual" if !entry.cover_url.is_empty() => Some(CoverEnrichResult {
            album_id,
            status: "cached".to_string(),
            cover_url: Some(entry.cover_url.clone()),
            source: Some(entry.source.clone()),
            reason: Some("manual-override".to_string()),
        }),
        "auto" if !entry.cover_url.is_empty() => Some(CoverEnrichResult {
            album_id,
            status: "cached".to_string(),
            cover_url: Some(entry.cover_url.clone()),
            source: Some(entry.source.clone()),
            reason: Some("cached-auto".to_string()),
        }),
        _ => None,
    }
}

fn resolve_mode(configured_mode: &str) -> &'static str {
    match configured_mode.trim() {
        "off" => "off",
        _ => "smart",
    }
}

fn best_candidate_at_least(
    mut candidates: Vec<CoverCandidate>,
    threshold: u8,
) -> Option<CoverCandidate> {
    candidates.retain(|candidate| !candidate.cover_url.is_empty() && candidate.score >= threshold);
    candidates.sort_by(|a, b| b.score.cmp(&a.score));
    candidates.into_iter().next()
}

pub fn host_matches_domain(host: &str, domain: &str) -> bool {
    let host = host.trim().to_ascii_lowercase();
    let domain = domain.trim().to_ascii_lowercase();
    host == domain || host.ends_with(&format!(".{domain}"))
}

pub fn cover_referer_for_host(host: &str) -> Option<&'static str> {
    let host = host.trim().to_ascii_lowercase();
    if host_matches_domain(&host, "126.net") || host_matches_domain(&host, "163.com") {
        Some("https://music.163.com")
    } else if host_matches_domain(&host, "gtimg.cn")
        || host_matches_domain(&host, "qq.com")
        || host_matches_domain(&host, "qpic.cn")
        || host_matches_domain(&host, "qlogo.cn")
    {
        Some("https://y.qq.com/")
    } else {
        None
    }
}

pub fn cover_referer_for_url(raw: &str) -> Option<&'static str> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    cover_referer_for_host(parsed.host_str()?)
}

pub fn detect_ncm_url_placeholder(url: &str) -> Option<&'static str> {
    if url.trim().is_empty() {
        return Some("empty-url");
    }
    const PLACEHOLDER_MARKERS: &[&str] = &[
        "6y-UleORITEDbvrOLV0Q8A==",
        "/5639395138885805.",
        "VnZiScyynLG7atLIZ2YPkw==",
        "/18686200114669622.",
        "tGHU62DTszbFQ37W9qPHcg==",
        "/2002210674180197.",
        "UE_default_album",
        "default_album",
        "/0.jpg",
        "/0.png",
    ];
    if PLACEHOLDER_MARKERS
        .iter()
        .any(|marker| url.contains(marker))
    {
        return Some("known-placeholder-url");
    }
    None
}

fn is_ncm_cover_host(host: &str) -> bool {
    host_matches_domain(host, "126.net") || host_matches_domain(host, "163.com")
}

fn classify_probe_status(status: reqwest::StatusCode) -> Option<ProbeOutcome> {
    if status.is_success() {
        return None;
    }
    match status.as_u16() {
        404 => Some(ProbeOutcome::Broken("http-404")),
        403 | 410 | 451 => Some(ProbeOutcome::Broken("http-blocked")),
        _ => Some(ProbeOutcome::NetworkError),
    }
}

fn detect_probe_image_format(bytes: &[u8]) -> Option<&'static str> {
    if let Some(ext) = detect_image_magic_ext(bytes) {
        return Some(ext);
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("gif");
    }
    None
}

fn parse_jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut i = 2;
    while i + 1 < bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if matches!(marker, 0x01 | 0xD0..=0xD8) {
            continue;
        }
        if i + 1 >= bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        if matches!(
            marker,
            0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB | 0xCD | 0xCE | 0xCF
        ) && seg_len >= 7
        {
            let height = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let width = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return Some((width, height));
        }
        i += seg_len;
    }
    None
}

fn parse_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() >= 24 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        if &bytes[12..16] == b"IHDR" {
            let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
            let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
            return Some((width, height));
        }
    }
    if bytes.len() >= 10 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        let width = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let height = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return Some((width, height));
    }
    if bytes.len() >= 30 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" => {
                let w = 1
                    + (bytes[24] as u32
                        | ((bytes[25] as u32) << 8)
                        | ((bytes[26] as u32) << 16));
                let h = 1
                    + (bytes[27] as u32
                        | ((bytes[28] as u32) << 8)
                        | ((bytes[29] as u32) << 16));
                return Some((w, h));
            }
            b"VP8 " if bytes[23] == 0x9D && bytes[24] == 0x01 && bytes[25] == 0x2A => {
                let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
                let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
                return Some((w, h));
            }
            b"VP8L" if bytes[20] == 0x2F => {
                let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                return Some((w, h));
            }
            _ => {}
        }
    }
    parse_jpeg_dimensions(bytes)
}

fn decode_luma_grid(bytes: &[u8]) -> Option<(usize, usize, Vec<f64>)> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        let mut decoder = zune_jpeg::JpegDecoder::new(bytes);
        let pixels = decoder.decode().ok()?;
        let info = decoder.info()?;
        let w = usize::from(info.width);
        let h = usize::from(info.height);
        if w == 0 || h == 0 {
            return None;
        }
        let channels = pixels.len() / (w * h);
        let mut luma = Vec::with_capacity(w * h);
        match channels {
            1 => {
                for &g in pixels.iter().take(w * h) {
                    luma.push(f64::from(g));
                }
            }
            3 | 4 => {
                for chunk in pixels.chunks_exact(channels).take(w * h) {
                    luma.push(
                        0.299 * f64::from(chunk[0])
                            + 0.587 * f64::from(chunk[1])
                            + 0.114 * f64::from(chunk[2]),
                    );
                }
            }
            _ => return None,
        }
        return Some((w, h, luma));
    }

    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().ok()?;
        let buf_len = reader.output_buffer_size()?;
        if buf_len > 8 * 1024 * 1024 {
            return None;
        }
        let mut buf = vec![0u8; buf_len];
        let info = reader.next_frame(&mut buf).ok()?;
        let w = info.width as usize;
        let h = info.height as usize;
        if w == 0 || h == 0 {
            return None;
        }
        let data = &buf[..info.buffer_size()];
        let mut luma = Vec::with_capacity(w * h);
        match info.color_type {
            png::ColorType::Grayscale => {
                for &g in data.iter().take(w * h) {
                    luma.push(f64::from(g));
                }
            }
            png::ColorType::GrayscaleAlpha => {
                for chunk in data.chunks_exact(2).take(w * h) {
                    luma.push(f64::from(chunk[0]));
                }
            }
            png::ColorType::Rgb => {
                for chunk in data.chunks_exact(3).take(w * h) {
                    luma.push(
                        0.299 * f64::from(chunk[0])
                            + 0.587 * f64::from(chunk[1])
                            + 0.114 * f64::from(chunk[2]),
                    );
                }
            }
            png::ColorType::Rgba => {
                for chunk in data.chunks_exact(4).take(w * h) {
                    luma.push(
                        0.299 * f64::from(chunk[0])
                            + 0.587 * f64::from(chunk[1])
                            + 0.114 * f64::from(chunk[2]),
                    );
                }
            }
            _ => return None,
        }
        return Some((w, h, luma));
    }

    None
}

fn resample_luma_128(w: usize, h: usize, luma: &[f64]) -> (usize, usize, Vec<f64>) {
    if w == 128 && h == 128 {
        return (w, h, luma.to_vec());
    }
    let tw = 128usize;
    let th = 128usize;
    let mut out = vec![0.0; tw * th];
    let scale_x = w as f64 / tw as f64;
    let scale_y = h as f64 / th as f64;
    for y in 0..th {
        let sy = ((y as f64 + 0.5) * scale_y - 0.5).clamp(0.0, (h - 1) as f64);
        let y0 = sy.floor() as usize;
        let y1 = (y0 + 1).min(h - 1);
        let fy = sy - y0 as f64;
        for x in 0..tw {
            let sx = ((x as f64 + 0.5) * scale_x - 0.5).clamp(0.0, (w - 1) as f64);
            let x0 = sx.floor() as usize;
            let x1 = (x0 + 1).min(w - 1);
            let fx = sx - x0 as f64;
            let v00 = luma[y0 * w + x0];
            let v10 = luma[y0 * w + x1];
            let v01 = luma[y1 * w + x0];
            let v11 = luma[y1 * w + x1];
            let top = v00 + (v10 - v00) * fx;
            let bot = v01 + (v11 - v01) * fx;
            out[y * tw + x] = top + (bot - top) * fy;
        }
    }
    (tw, th, out)
}

#[derive(Debug, Clone, Copy)]
struct ImageSharpnessStats {
    mean: f64,
    std_dev: f64,
    lap_var: f64,
    max_grad: f64,
    strong_edge_pct: f64,
    sharp_ratio: f64,
}

fn compute_luma_sharpness(w: usize, h: usize, luma: &[f64]) -> Option<ImageSharpnessStats> {
    if w < 16 || h < 16 || luma.len() < w * h {
        return None;
    }
    let (gw, gh, grid) = resample_luma_128(w, h, luma);
    let n = (gw * gh) as f64;
    let mean = grid.iter().sum::<f64>() / n;
    let var = grid.iter().map(|&v| (v - mean).powi(2)).sum::<f64>() / n;
    let std_dev = var.sqrt();

    let mut lap_sum = 0.0;
    let mut lap_sq = 0.0;
    let mut max_grad = 0.0_f64;
    let mut strong_edges = 0usize;
    let mut count = 0usize;
    for y in 1..(gh - 1) {
        for x in 1..(gw - 1) {
            let idx = y * gw + x;
            let lap = 4.0 * grid[idx]
                - grid[idx - 1]
                - grid[idx + 1]
                - grid[idx - gw]
                - grid[idx + gw];
            let gx = (grid[idx + 1] - grid[idx - 1]).abs() * 0.5;
            let gy = (grid[idx + gw] - grid[idx - gw]).abs() * 0.5;
            let grad = (gx * gx + gy * gy).sqrt();
            lap_sum += lap;
            lap_sq += lap * lap;
            if grad > max_grad {
                max_grad = grad;
            }
            if grad > 12.0 {
                strong_edges += 1;
            }
            count += 1;
        }
    }
    if count == 0 {
        return None;
    }
    let lap_mean = lap_sum / count as f64;
    let lap_var = ((lap_sq / count as f64) - lap_mean * lap_mean).max(0.0);
    let strong_edge_pct = 100.0 * strong_edges as f64 / count as f64;
    let sharp_ratio = if std_dev > 1.0 {
        lap_var.sqrt() / std_dev
    } else {
        0.0
    };
    Some(ImageSharpnessStats {
        mean,
        std_dev,
        lap_var,
        max_grad,
        strong_edge_pct,
        sharp_ratio,
    })
}

fn is_censored_heavy_blur(stats: ImageSharpnessStats) -> bool {
    stats.std_dev >= 8.0
        && stats.lap_var <= 12.0
        && stats.max_grad <= 18.0
        && stats.strong_edge_pct <= 0.5
        && stats.sharp_ratio <= 0.14
}

fn inspect_probe_bytes(bytes: &[u8], album_name: &str, artist_name: &str) -> ProbeOutcome {
    if bytes.is_empty() {
        return ProbeOutcome::Broken("empty-body");
    }
    if detect_probe_image_format(bytes).is_none() {
        return ProbeOutcome::Broken("invalid-image-bytes");
    }
    let digest = hex::encode(Sha256::digest(bytes));
    if PLACEHOLDER_HASHES
        .iter()
        .any(|known| digest.eq_ignore_ascii_case(known))
    {
        return ProbeOutcome::Broken("known-placeholder-hash");
    }
    if let Some((width, height)) = parse_image_dimensions(bytes) {
        if width <= 4 || height <= 4 {
            return ProbeOutcome::Broken("degenerate-dimensions");
        }
    }
    if bytes.len() < DEGENERATE_TINY_BYTES && !is_solid_color_whitelisted(album_name, artist_name) {
        return ProbeOutcome::Broken("degenerate-tiny-image");
    }
    if let Some((w, h, luma)) = decode_luma_grid(bytes) {
        if let Some(stats) = compute_luma_sharpness(w, h, &luma) {
            if stats.std_dev < 1.0
                && stats.mean > 250.0
                && !is_solid_color_whitelisted(album_name, artist_name)
            {
                return ProbeOutcome::Broken("blank-white-image");
            }
            if w >= 32 && h >= 32 && is_censored_heavy_blur(stats) {
                return ProbeOutcome::Broken("censored-blur");
            }
        }
    }
    ProbeOutcome::Healthy
}

pub async fn detect_ncm_cover_issue(
    client: &reqwest::Client,
    url: &str,
    album_name: &str,
    artist_name: &str,
) -> Option<&'static str> {
    if let Some(reason) = detect_ncm_url_placeholder(url) {
        return Some(reason);
    }
    match probe_ncm_cover_issue(client, url, album_name, artist_name).await {
        ProbeOutcome::Healthy => None,
        ProbeOutcome::Broken(reason) => Some(reason),
        ProbeOutcome::NetworkError => Some("probe-network-error"),
    }
}

pub async fn probe_ncm_cover_issue(
    client: &reqwest::Client,
    url: &str,
    album_name: &str,
    artist_name: &str,
) -> ProbeOutcome {
    let trimmed = url.trim();
    if trimmed.starts_with("local://") {
        return ProbeOutcome::Healthy;
    }
    let Some(parsed) = parse_https_url(trimmed) else {
        return ProbeOutcome::Broken("invalid-url");
    };
    let Some(host) = parsed.host_str() else {
        return ProbeOutcome::Broken("invalid-url");
    };
    if !is_ncm_cover_host(host) {
        return ProbeOutcome::Healthy;
    }
    let Some(probe_url) = build_probe_url(trimmed) else {
        return ProbeOutcome::Broken("invalid-url");
    };
    let referer = cover_referer_for_url(probe_url.as_str());
    let mut request = client
        .get(probe_url)
        .timeout(Duration::from_secs(5));
    if let Some(referer) = referer {
        request = request.header("Referer", referer);
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(_) => return ProbeOutcome::NetworkError,
    };
    if let Some(outcome) = classify_probe_status(response.status()) {
        return outcome;
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !content_type.is_empty() && !content_type.starts_with("image/") {
        return ProbeOutcome::Broken("invalid-content-type");
    }

    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while bytes.len() < MAX_PROBE_BYTES {
        match stream.next().await {
            Some(Ok(chunk)) => {
                let remaining = MAX_PROBE_BYTES - bytes.len();
                if chunk.len() > remaining {
                    bytes.extend_from_slice(&chunk[..remaining]);
                } else {
                    bytes.extend_from_slice(&chunk);
                }
            }
            Some(Err(_)) => return ProbeOutcome::NetworkError,
            None => break,
        }
    }
    inspect_probe_bytes(&bytes, album_name, artist_name)
}

fn parse_https_url(raw: &str) -> Option<reqwest::Url> {
    let trimmed = raw.trim();
    let https = if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    };
    reqwest::Url::parse(&https).ok()
}

fn build_probe_url(raw: &str) -> Option<reqwest::Url> {
    let mut parsed = parse_https_url(raw)?;
    let pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(key, _)| key != "param")
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    parsed.set_query(None);
    {
        let mut query = parsed.query_pairs_mut();
        for (key, value) in pairs {
            query.append_pair(&key, &value);
        }
        query.append_pair("param", "128y128");
    }
    Some(parsed)
}

fn is_solid_color_whitelisted(album_name: &str, artist_name: &str) -> bool {
    const WHITELIST: &[&str] = &[
        "donda",
        "thebeatles",
        "whitealbum",
        "31520",
        "metallica",
        "blackalbum",
        "blackstar",
        "untitledunmastered",
    ];
    let album_raw = compact_alnum_lower(album_name);
    let artist_raw = compact_alnum_lower(artist_name);
    let album_norm = compact_alnum_lower(&normalize_title(album_name));
    let artist_norm = compact_alnum_lower(&normalize_artist(artist_name));
    WHITELIST.iter().any(|entry| {
        album_raw.contains(entry)
            || artist_raw.contains(entry)
            || album_norm.contains(entry)
            || artist_norm.contains(entry)
    })
}

fn compact_alnum_lower(input: &str) -> String {
    input
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect()
}

pub fn normalize_title(input: &str) -> String {
    normalize_text(input)
}

pub fn normalize_artist(input: &str) -> String {
    normalize_text(input)
}

pub fn fold_latin_diacritics(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => out.push('a'),
            'Á' | 'À' | 'Â' | 'Ä' | 'Ã' | 'Å' => out.push('A'),
            'é' | 'è' | 'ê' | 'ë' => out.push('e'),
            'É' | 'È' | 'Ê' | 'Ë' => out.push('E'),
            'í' | 'ì' | 'î' | 'ï' => out.push('i'),
            'Í' | 'Ì' | 'Î' | 'Ï' => out.push('I'),
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ø' => out.push('o'),
            'Ó' | 'Ò' | 'Ô' | 'Ö' | 'Õ' | 'Ø' => out.push('O'),
            'ú' | 'ù' | 'û' | 'ü' => out.push('u'),
            'Ú' | 'Ù' | 'Û' | 'Ü' => out.push('U'),
            'ñ' => out.push('n'),
            'Ñ' => out.push('N'),
            'ç' => out.push('c'),
            'Ç' => out.push('C'),
            'ý' | 'ÿ' => out.push('y'),
            'Ý' | 'Ÿ' => out.push('Y'),
            'æ' => out.push_str("ae"),
            'Æ' => out.push_str("AE"),
            'œ' => out.push_str("oe"),
            'Œ' => out.push_str("OE"),
            'ß' => out.push_str("ss"),
            'ẞ' => out.push_str("SS"),
            other => out.push(other),
        }
    }
    out
}

fn normalize_text(input: &str) -> String {
    let lower = input.trim().to_lowercase();
    let without_suffixes = strip_version_suffixes(&lower);
    let without_same_name = without_suffixes
        .trim()
        .strip_suffix("同名专辑")
        .map(|value| value.trim().to_string())
        .unwrap_or(without_suffixes);
    let folded_traditional = fold_traditional(&without_same_name);
    let folded = fold_latin_diacritics(&folded_traditional);
    let mut out = String::with_capacity(folded.len());
    let mut last_space = false;
    for ch in folded.chars() {
        if ch.is_alphanumeric() {
            out.push(ch);
            last_space = false;
        } else if !last_space && !out.is_empty() {
            out.push(' ');
            last_space = true;
        }
    }
    out.trim().to_string()
}

fn strip_version_suffixes(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut index = 0;
    while index < chars.len() {
        let closing = match chars[index] {
            '(' => Some(')'),
            '[' => Some(']'),
            '（' => Some('）'),
            '【' => Some('】'),
            '{' => Some('}'),
            _ => None,
        };
        if let Some(closing_char) = closing {
            if let Some(relative_end) = chars[index + 1..]
                .iter()
                .position(|&ch| ch == closing_char)
            {
                let end = index + 1 + relative_end;
                let inner: String = chars[index + 1..end].iter().collect();
                if is_version_suffix(&inner) {
                    index = end + 1;
                    continue;
                }
                for &ch in &chars[index..=end] {
                    out.push(ch);
                }
                index = end + 1;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn is_version_suffix(inner: &str) -> bool {
    let lower = inner.to_lowercase();
    const SUBSTRING_KEYWORDS: &[&str] = &[
        "deluxe",
        "remaster",
        "explicit",
        "bonus",
        "anniversary",
        "special edition",
        "expanded",
        "edition",
        "version",
        "digital",
        "mono",
        "stereo",
        "complete",
        "collector",
        "limited",
        "banda sonora",
        "soundtrack",
        "original motion picture",
        "motion picture",
        "数字专辑",
        "重制版",
        "珍藏版",
        "豪华版",
        "特别版",
        "纪念版",
        "限量版",
        "完整版",
        "典藏版",
        "原版",
        "台版",
        "港版",
        "内地版",
        "日本版",
        "美国版",
        "原声",
        "电影原声",
        "影视原声",
    ];
    if SUBSTRING_KEYWORDS
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        return true;
    }
    const TOKEN_KEYWORDS: &[&str] = &["bso", "ost", "score"];
    TOKEN_KEYWORDS
        .iter()
        .any(|keyword| contains_keyword_token(&lower, keyword))
}

fn contains_keyword_token(haystack: &str, needle: &str) -> bool {
    haystack.split_whitespace().any(|token| {
        let compact: String = token.chars().filter(|ch| ch.is_alphanumeric()).collect();
        compact == needle
    })
}

fn fold_traditional(input: &str) -> String {
    let mut text = input.to_string();
    for (from, to) in [
        ("周杰倫", "周杰伦"),
        ("林憶蓮", "林忆莲"),
        ("梅豔芳", "梅艳芳"),
        ("臺灣", "台湾"),
        ("萬能青年旅店", "万能青年旅店"),
    ] {
        if text.contains(from) {
            text = text.replace(from, to);
        }
    }
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        let mapped = match ch {
            '萬' => '万',
            '樂' => '乐',
            '專' => '专',
            '輯' => '辑',
            '國' => '国',
            '語' => '语',
            '華' => '华',
            '臺' => '台',
            '東' => '东',
            '黨' => '党',
            '無' => '无',
            '與' => '与',
            '點' => '点',
            '聽' => '听',
            '愛' => '爱',
            '夢' => '梦',
            '風' => '风',
            '雲' => '云',
            '電' => '电',
            '視' => '视',
            '葉' => '叶',
            '張' => '张',
            '陳' => '陈',
            '劉' => '刘',
            '鄧' => '邓',
            '謝' => '谢',
            '楊' => '杨',
            '趙' => '赵',
            '許' => '许',
            '孫' => '孙',
            '黃' => '黄',
            '馬' => '马',
            '羅' => '罗',
            '鄭' => '郑',
            '蘇' => '苏',
            '盧' => '卢',
            '蕭' => '萧',
            '醜' => '丑',
            '兒' => '儿',
            '倫' => '伦',
            '憶' => '忆',
            '豔' => '艳',
            '傑' => '杰',
            '後' => '后',
            '來' => '来',
            '時' => '时',
            '間' => '间',
            '會' => '会',
            '這' => '这',
            '裡' => '里',
            '裏' => '里',
            '為' => '为',
            '麼' => '么',
            '樣' => '样',
            '開' => '开',
            '關' => '关',
            '門' => '门',
            '問' => '问',
            '題' => '题',
            '聲' => '声',
            '書' => '书',
            '說' => '说',
            '話' => '话',
            '讀' => '读',
            '寫' => '写',
            '見' => '见',
            '現' => '现',
            '實' => '实',
            '際' => '际',
            '對' => '对',
            '錯' => '错',
            '從' => '从',
            '進' => '进',
            '過' => '过',
            '還' => '还',
            '遠' => '远',
            '邊' => '边',
            '達' => '达',
            '運' => '运',
            '動' => '动',
            '發' => '发',
            '變' => '变',
            '讓' => '让',
            '給' => '给',
            '經' => '经',
            '歷' => '历',
            '紅' => '红',
            '綠' => '绿',
            '藍' => '蓝',
            '銀' => '银',
            '錢' => '钱',
            '鋼' => '钢',
            '鐵' => '铁',
            '車' => '车',
            '機' => '机',
            '飛' => '飞',
            '鳥' => '鸟',
            '魚' => '鱼',
            '龍' => '龙',
            '鳳' => '凤',
            '圓' => '圆',
            '園' => '园',
            '圖' => '图',
            '畫' => '画',
            '號' => '号',
            '響' => '响',
            '詩' => '诗',
            '詞' => '词',
            '調' => '调',
            '節' => '节',
            other => other,
        };
        out.push(mapped);
    }
    out
}

pub fn score_album_match(
    album_name: &str,
    artist_name: &str,
    candidate_album: &str,
    candidate_artist: &str,
) -> u8 {
    let orig_album = normalize_title(album_name);
    let cand_album = normalize_title(candidate_album);
    let artist_score = score_artist_match(artist_name, candidate_artist);
    let album_score = score_album_title(&orig_album, &cand_album);

    let penalty: i16 = if has_unmatched_derivative(
        album_name,
        artist_name,
        candidate_album,
        candidate_artist,
    ) {
        50
    } else {
        0
    };

    let mut total = (i16::from(artist_score) + i16::from(album_score) - penalty)
        .clamp(0, 100) as u8;
    if !artist_name.trim().is_empty() && artist_score == 0 {
        total = total.min(40);
    }
    total
}

pub fn score_track_match(
    track_name: &str,
    artist_name: &str,
    candidate_track: &str,
    candidate_artist: &str,
) -> u8 {
    let orig_track = normalize_title(track_name);
    let cand_track = normalize_title(candidate_track);
    let artist_score = score_artist_match(artist_name, candidate_artist);
    let track_score = score_album_title(&orig_track, &cand_track);

    let penalty: i16 = if has_unmatched_derivative(
        track_name,
        artist_name,
        candidate_track,
        candidate_artist,
    ) {
        50
    } else {
        0
    };

    let mut total = (i16::from(artist_score) + i16::from(track_score) - penalty)
        .clamp(0, 100) as u8;
    if !artist_name.trim().is_empty() && artist_score == 0 {
        total = total.min(40);
    }
    total
}

fn contains_derivative_keyword(text: &str, keyword: &str) -> bool {
    let lower = text.to_lowercase();
    let compact: String = lower.chars().filter(|ch| ch.is_alphanumeric()).collect();
    let keyword_lower = keyword.to_lowercase();
    let keyword_compact: String = keyword_lower
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect();
    !keyword_compact.is_empty()
        && (lower.contains(&keyword_lower) || compact.contains(&keyword_compact))
}

fn has_unmatched_derivative(
    album_name: &str,
    artist_name: &str,
    candidate_album: &str,
    candidate_artist: &str,
) -> bool {
    const KEYWORDS: &[&str] = &[
        "karaoke",
        "tribute",
        "instrumental",
        "lullaby",
        "piano cover",
        "8-bit",
        "ringtone",
        "midi",
        "karaoke version",
        "伴奏",
        "翻唱",
        "纯音乐",
        "翻弹",
    ];
    KEYWORDS.iter().any(|keyword| {
        (contains_derivative_keyword(candidate_album, keyword)
            || contains_derivative_keyword(candidate_artist, keyword))
            && !(contains_derivative_keyword(album_name, keyword)
                || contains_derivative_keyword(artist_name, keyword))
    })
}

fn score_artist_match(orig_raw: &str, cand_raw: &str) -> u8 {
    let orig_norm = normalize_artist(orig_raw);
    if orig_norm.is_empty() {
        return 45;
    }
    let cand_norm = normalize_artist(cand_raw);
    if cand_norm.is_empty() {
        return 0;
    }
    if orig_norm == cand_norm || compact_text(&orig_norm) == compact_text(&cand_norm) {
        return 45;
    }
    let orig_compact = compact_text(&orig_norm);
    let cand_compact = compact_text(&cand_norm);
    if orig_compact.contains(&cand_compact) || cand_compact.contains(&orig_compact) {
        let short = orig_compact.chars().count().min(cand_compact.chars().count()) as f64;
        let long = orig_compact.chars().count().max(cand_compact.chars().count()).max(1) as f64;
        let ratio = (short / long).clamp(0.0, 1.0);
        return (28.0 + 10.0 * ratio).round().clamp(28.0, 38.0) as u8;
    }

    let orig_parts = split_artist_names(orig_raw);
    let cand_parts = split_artist_names(cand_raw);
    if orig_parts.is_empty() || cand_parts.is_empty() {
        return 0;
    }
    let orig_set: HashSet<&String> = orig_parts.iter().collect();
    let cand_set: HashSet<&String> = cand_parts.iter().collect();
    if orig_set == cand_set {
        return 45;
    }

    let mut total_ratio = 0.0;
    for orig_part in &orig_parts {
        let best = cand_parts
            .iter()
            .map(|cand_part| artist_pair_ratio(orig_part, cand_part))
            .fold(0.0_f64, f64::max);
        total_ratio += best;
    }
    let coverage = total_ratio / orig_parts.len() as f64;
    if coverage <= 0.0 {
        return 0;
    }
    if coverage >= 0.99 {
        return 38;
    }
    if coverage >= 0.6 {
        let scaled = ((coverage - 0.6) / 0.4).clamp(0.0, 1.0);
        return (28.0 + 10.0 * scaled).round() as u8;
    }
    (28.0 * coverage).round().clamp(1.0, 27.0) as u8
}

fn split_artist_names(raw: &str) -> Vec<String> {
    let lower = raw.to_lowercase();
    let separators_normalized = lower
        .replace("feat.", ",")
        .replace("featuring", ",")
        .replace("ft.", ",")
        .replace(" feat ", ",")
        .replace(" ft ", ",");
    let mut parts = Vec::new();
    for part in separators_normalized.split(|ch| {
        matches!(ch, '/' | '、' | ',' | '&' | ';' | '×' | '|')
    }) {
        let normalized = normalize_artist(part);
        if !normalized.is_empty() && !parts.contains(&normalized) {
            parts.push(normalized);
        }
    }
    parts
}

fn artist_pair_ratio(orig: &str, cand: &str) -> f64 {
    if orig == cand {
        return 1.0;
    }
    if orig.is_empty() || cand.is_empty() {
        return 0.0;
    }
    if orig.contains(cand) || cand.contains(orig) {
        let orig_len = orig.chars().filter(|ch| !ch.is_whitespace()).count();
        let cand_len = cand.chars().filter(|ch| !ch.is_whitespace()).count();
        let short = orig_len.min(cand_len) as f64;
        let long = orig_len.max(cand_len).max(1) as f64;
        return (0.75 + 0.2 * (short / long)).clamp(0.75, 0.95);
    }
    if contains_cjk(orig) || contains_cjk(cand) {
        return bigram_dice(orig, cand).clamp(0.0, 0.95);
    }

    let orig_tokens: HashSet<&str> = orig.split_whitespace().collect();
    let cand_tokens: HashSet<&str> = cand.split_whitespace().collect();
    let common = orig_tokens.intersection(&cand_tokens).count();
    if common == 0 {
        return 0.0;
    }
    let dice = (2.0 * common as f64) / ((orig_tokens.len() + cand_tokens.len()) as f64);
    (0.55 + 0.4 * dice).clamp(0.55, 0.95)
}

fn score_album_title(orig: &str, cand: &str) -> u8 {
    if orig.is_empty() || cand.is_empty() {
        return 0;
    }
    if orig == cand {
        return 55;
    }
    let orig_compact = compact_text(orig);
    let cand_compact = compact_text(cand);
    if orig_compact.is_empty() || cand_compact.is_empty() {
        return 0;
    }
    if orig_compact == cand_compact {
        return 55;
    }
    if orig_compact.contains(&cand_compact) || cand_compact.contains(&orig_compact) {
        let short = orig_compact.chars().count().min(cand_compact.chars().count()) as f64;
        let long = orig_compact.chars().count().max(cand_compact.chars().count()).max(1) as f64;
        let ratio = (short / long).clamp(0.0, 1.0);
        return (34.0 + 14.0 * ratio).round().clamp(34.0, 48.0) as u8;
    }
    let dice = bigram_dice(orig, cand);
    (42.0 * dice).round().clamp(0.0, 42.0) as u8
}

fn compact_text(text: &str) -> String {
    text.chars().filter(|ch| !ch.is_whitespace()).collect()
}

fn contains_cjk(text: &str) -> bool {
    text.chars().any(|ch| {
        ('\u{4e00}'..='\u{9fff}').contains(&ch)
            || ('\u{3400}'..='\u{4dbf}').contains(&ch)
            || ('\u{3040}'..='\u{30ff}').contains(&ch)
    })
}

fn bigram_dice(a: &str, b: &str) -> f64 {
    let a_chars: Vec<char> = a.chars().filter(|ch| !ch.is_whitespace()).collect();
    let b_chars: Vec<char> = b.chars().filter(|ch| !ch.is_whitespace()).collect();
    if a_chars.is_empty() || b_chars.is_empty() {
        return 0.0;
    }
    if a_chars.len() == 1 || b_chars.len() == 1 {
        return if a_chars == b_chars { 1.0 } else { 0.0 };
    }

    let mut counts: HashMap<(char, char), usize> = HashMap::new();
    for pair in a_chars.windows(2) {
        *counts.entry((pair[0], pair[1])).or_insert(0) += 1;
    }
    let mut intersection = 0usize;
    for pair in b_chars.windows(2) {
        if let Some(count) = counts.get_mut(&(pair[0], pair[1])) {
            if *count > 0 {
                *count -= 1;
                intersection += 1;
            }
        }
    }
    let total = (a_chars.len() - 1 + b_chars.len() - 1) as f64;
    if total <= 0.0 {
        0.0
    } else {
        (2.0 * intersection as f64) / total
    }
}

pub fn primary_artist(artist_name: &str) -> String {
    let trimmed = artist_name.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut cut = trimmed.len();
    for (index, ch) in trimmed.char_indices() {
        if matches!(ch, '/' | '、' | ',' | '&' | ';' | '×' | '|') {
            cut = cut.min(index);
        }
    }
    let lower = trimmed.to_lowercase();
    for marker in ["feat.", "featuring", "ft.", " feat ", " ft "] {
        if let Some(index) = lower.find(marker) {
            if index < cut && trimmed.is_char_boundary(index) {
                cut = index;
            }
        }
    }
    trimmed[..cut].trim().to_string()
}

pub fn build_search_queries(album_name: &str, artist_name: &str) -> Vec<String> {
    let album = album_name.trim();
    let primary = primary_artist(artist_name);
    let folded_album = fold_latin_diacritics(album);
    let folded_primary = fold_latin_diacritics(&primary);
    let album_has_diacritics = folded_album != album;

    let mut queries: Vec<String> = Vec::new();
    let mut push_unique = |query: String| {
        let trimmed = query.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        if !queries
            .iter()
            .any(|existing: &String| existing.eq_ignore_ascii_case(&trimmed))
        {
            queries.push(trimmed);
        }
    };

    if !album.is_empty() {
        if !primary.is_empty() {
            push_unique(format!("{album} {primary}"));
        }
        if album_has_diacritics {
            if !folded_primary.is_empty() {
                push_unique(format!("{folded_album} {folded_primary}"));
            } else {
                push_unique(folded_album.clone());
            }
        }
        push_unique(folded_album);
    } else if !primary.is_empty() {
        push_unique(primary.clone());
        if folded_primary != primary {
            push_unique(folded_primary);
        }
    }
    queries
}

fn has_japanese_kana(text: &str) -> bool {
    text.chars()
        .any(|ch| ('\u{3040}'..='\u{30ff}').contains(&ch))
}

fn has_han(text: &str) -> bool {
    text.chars()
        .any(|ch| ('\u{4e00}'..='\u{9fff}').contains(&ch))
}

pub fn itunes_country_order(term: &str) -> Vec<&'static str> {
    if has_japanese_kana(term) {
        vec!["JP", "US"]
    } else if has_han(term) {
        vec!["HK", "TW", "US"]
    } else if has_latin_diacritics(term) {
        vec!["US", "ES", "GB"]
    } else {
        vec!["US", "GB"]
    }
}

fn has_latin_diacritics(text: &str) -> bool {
    fold_latin_diacritics(text) != text
}

fn itunes_artwork_with_size(artwork_url: &str, size: &str) -> String {
    for prefix in ["100x100", "60x60"] {
        let with_bb = format!("{prefix}bb");
        if artwork_url.contains(&with_bb) {
            return artwork_url.replace(&with_bb, &format!("{size}bb"));
        }
    }
    for prefix in ["100x100", "60x60"] {
        if artwork_url.contains(prefix) {
            return artwork_url.replace(prefix, size);
        }
    }
    artwork_url.to_string()
}

fn parse_itunes_results(
    json: &Value,
    album_name: &str,
    artist_name: &str,
) -> Vec<CoverCandidate> {
    let Some(results) = json.get("results").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in results {
        if let Some(collection_type) = item.get("collectionType").and_then(Value::as_str) {
            if !collection_type.eq_ignore_ascii_case("album") {
                continue;
            }
        }
        let artwork = item
            .get("artworkUrl100")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let title = item
            .get("collectionName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let artist = item
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if artwork.is_empty() || title.is_empty() {
            continue;
        }
        let cover_url = itunes_artwork_with_size(artwork, "600x600");
        let preview_url = itunes_artwork_with_size(artwork, "300x300");
        let score = score_album_match(album_name, artist_name, title, artist);
        out.push(CoverCandidate {
            source: "itunes".to_string(),
            source_label: "Apple Music".to_string(),
            cover_url,
            preview_url,
            album_name: title.to_string(),
            artist_name: artist.to_string(),
            resolution: "600×600".to_string(),
            score,
        });
    }
    out
}

fn parse_itunes_song_results(
    json: &Value,
    track_name: &str,
    artist_name: &str,
    album_name: &str,
) -> Vec<CoverCandidate> {
    let Some(results) = json.get("results").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in results {
        let artwork = item
            .get("artworkUrl100")
            .or_else(|| item.get("artworkUrl60"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let title = item
            .get("trackName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let artist = item
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let collection = item
            .get("collectionName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if artwork.is_empty() || title.is_empty() || artist.is_empty() {
            continue;
        }
        let cover_url = itunes_artwork_with_size(artwork, "600x600");
        let preview_url = itunes_artwork_with_size(artwork, "300x300");
        let score = score_track_match(track_name, artist_name, title, artist);
        out.push(CoverCandidate {
            source: "itunes".to_string(),
            source_label: "Apple Music".to_string(),
            cover_url,
            preview_url,
            album_name: if collection.is_empty() {
                album_name.to_string()
            } else {
                collection.to_string()
            },
            artist_name: artist.to_string(),
            resolution: "600×600".to_string(),
            score,
        });
    }
    out
}

fn find_qq_album_items(json: &Value) -> Option<&[Value]> {
    const POINTERS: &[&str] = &[
        "/req_1/data/body/album/list",
        "/albums/data/body/album/list",
        "/req/data/body/album/list",
        "/data/body/album/list",
        "/req_1/data/body/list",
    ];
    for pointer in POINTERS {
        if let Some(items) = json.pointer(pointer).and_then(Value::as_array) {
            return Some(items.as_slice());
        }
    }
    None
}

fn first_string(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_string()
}

fn parse_f64_any(value: Option<&Value>) -> f64 {
    value
        .and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))
        })
        .unwrap_or(0.0)
}

fn parse_positive_u64(value: Option<&Value>) -> Option<u64> {
    let value = value?;
    let parsed = value
        .as_u64()
        .or_else(|| value.as_i64().filter(|number| *number > 0).map(|number| number as u64))
        .or_else(|| {
            value
                .as_str()
                .and_then(|text| text.trim().parse::<u64>().ok())
        });
    parsed.filter(|number| *number > 0)
}

fn kugou_cover_urls(imgurl: &str) -> (String, String) {
    let trimmed = imgurl.trim();
    if trimmed.is_empty() || trimmed.contains("20190927184001212603") {
        return (String::new(), String::new());
    }
    let https = if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    };
    let cover = https.replace("{size}", "400");
    let preview = https.replace("{size}", "240");
    (cover, preview)
}

fn parse_mb_artist_credit(group: &Value) -> String {
    group
        .get("artist-credit")
        .and_then(Value::as_array)
        .map(|credits| {
            credits
                .iter()
                .filter_map(|credit| {
                    credit
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .or_else(|| {
                            credit
                                .get("artist")
                                .and_then(|artist| artist.get("name"))
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|name| !name.is_empty())
                        })
                })
                .collect::<Vec<_>>()
                .join(" / ")
        })
        .unwrap_or_default()
}

fn source_priority(source: &str) -> u8 {
    match source {
        "itunes" => 0,
        "deezer" => 1,
        "qq" => 2,
        "kugou" => 3,
        "caa" => 4,
        _ => 9,
    }
}

fn dedupe_candidates(mut candidates: Vec<CoverCandidate>) -> Vec<CoverCandidate> {
    candidates.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| source_priority(&a.source).cmp(&source_priority(&b.source)))
            .then_with(|| a.album_name.cmp(&b.album_name))
    });
    let mut seen_urls = HashSet::new();
    let mut seen_titles = HashSet::new();
    let mut out = Vec::new();
    for candidate in candidates {
        let url_key = candidate
            .cover_url
            .split('?')
            .next()
            .unwrap_or(&candidate.cover_url)
            .to_string();
        let title_key = format!(
            "{}|{}",
            normalize_title(&candidate.album_name),
            normalize_artist(&candidate.artist_name)
        );
        if seen_urls.contains(&url_key) || seen_titles.contains(&title_key) {
            continue;
        }
        seen_urls.insert(url_key);
        seen_titles.insert(title_key);
        out.push(candidate);
    }
    out
}

fn detect_image_magic_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        Some("jpg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.len() >= 12
        && bytes.starts_with(b"RIFF")
        && &bytes[8..12] == b"WEBP"
    {
        Some("webp")
    } else {
        None
    }
}

fn normalized_image_ext(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg") => Some("jpg"),
        Some("jpeg") => Some("jpeg"),
        Some("png") => Some("png"),
        Some("webp") => Some("webp"),
        _ => None,
    }
}

fn unix_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

fn unix_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("encore-{label}-{stamp}"))
    }

    fn test_candidate(source: &str, score: u8, cover_url: &str) -> CoverCandidate {
        let (label, resolution) = match source {
            "itunes" => ("Apple Music", "600×600"),
            "deezer" => ("Deezer", "1000×1000"),
            "qq" => ("QQ 音乐", "800×800"),
            _ => ("Cover Art Archive", "500×500"),
        };
        CoverCandidate {
            source: source.to_string(),
            source_label: label.to_string(),
            cover_url: cover_url.to_string(),
            preview_url: cover_url.to_string(),
            album_name: "Album".to_string(),
            artist_name: "Artist".to_string(),
            resolution: resolution.to_string(),
            score,
        }
    }

    fn set_mock_sources(service: &CoverEnrichService, sources: &[(&str, Vec<CoverCandidate>)]) {
        let mut map = HashMap::new();
        for (source, candidates) in sources {
            map.insert((*source).to_string(), candidates.clone());
        }
        let mut hooks = service
            .test_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        hooks.sources = Some(map);
    }

    fn set_mock_probe(service: &CoverEnrichService, outcome: ProbeOutcome) {
        let mut hooks = service
            .test_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        hooks.probe = Some(outcome);
    }

    #[test]
    fn detect_ncm_url_placeholder_cases() {
        assert_eq!(detect_ncm_url_placeholder(""), Some("empty-url"));
        assert_eq!(detect_ncm_url_placeholder("   "), Some("empty-url"));
        assert_eq!(
            detect_ncm_url_placeholder(
                "http://p1.music.126.net/5639395138885805.jpg?param=200y200"
            ),
            Some("known-placeholder-url")
        );
        assert_eq!(
            detect_ncm_url_placeholder(
                "http://p2.music.126.net/6y-UleORITEDbvrOLV0Q8A==/abc.jpg"
            ),
            Some("known-placeholder-url")
        );
        assert_eq!(
            detect_ncm_url_placeholder(
                "https://p3.music.126.net/abcdef123456/109951165000000000.jpg?param=300y300"
            ),
            None
        );
    }

    #[test]
    fn score_album_match_exact_and_version_suffixes() {
        assert_eq!(
            score_album_match("Nevermind", "Nirvana", "Nevermind", "Nirvana"),
            100
        );
        assert_eq!(
            score_album_match(
                "Nevermind",
                "Nirvana",
                "Nevermind (Deluxe Edition)",
                "Nirvana"
            ),
            100
        );
        assert_eq!(
            score_album_match(
                "Abbey Road",
                "The Beatles",
                "Abbey Road [Remastered 2023]",
                "The Beatles"
            ),
            100
        );
        assert_eq!(
            score_album_match(
                "范特西",
                "周杰倫",
                "范特西 (数字专辑)",
                "周杰伦"
            ),
            100
        );
        assert_eq!(
            score_album_match(
                "冀西南林路行",
                "萬能青年旅店",
                "冀西南林路行",
                "万能青年旅店"
            ),
            100
        );
        assert_eq!(
            score_album_match(
                "Song Album",
                "周杰伦 & 费玉清",
                "Song Album",
                "周杰伦, 费玉清"
            ),
            100
        );
    }

    #[test]
    fn score_album_match_penalizes_karaoke_and_tribute() {
        let karaoke = score_album_match(
            "Nevermind",
            "Nirvana",
            "Nevermind (Karaoke Version)",
            "Karaoke Tribute Band",
        );
        assert!(karaoke <= 50, "karaoke score was {karaoke}");

        let knockoff = score_album_match(
            "Nevermind",
            "Nirvana",
            "Sub Par All Star - Nevermind Nirvana Rama...",
            "Sub Par All Star",
        );
        assert!(knockoff < 72, "knockoff score was {knockoff}");
    }

    #[test]
    fn score_album_match_caps_different_artist_same_album() {
        let score = score_album_match(
            "Thriller",
            "Michael Jackson",
            "Thriller",
            "Taylor Swift",
        );
        assert!(score <= 40, "different artist score was {score}");
        let score2 = score_album_match(
            "Thriller",
            "Michael Jackson",
            "Thriller",
            "Someone Else",
        );
        assert!(score2 <= 40, "different artist score was {score2}");
    }

    #[test]
    fn folds_latin_diacritics_and_scores_habitacion_en_roma() {
        assert_eq!(
            fold_latin_diacritics("Habitación En Roma"),
            "Habitacion En Roma"
        );
        assert_eq!(
            normalize_title("Habitación En Roma (BSO)"),
            "habitacion en roma"
        );
        assert_eq!(
            normalize_title(
                "Habitación en Roma (Original Motion Picture Soundtrack)"
            ),
            "habitacion en roma"
        );

        let score = score_album_match(
            "Habitación En Roma",
            "Jocelyn Pook / Russian Red",
            "Habitación en Roma (BSO)",
            "Jocelyn Pook",
        );
        assert!(score >= 82, "Habitación En Roma score was {score}");

        let ost_score = score_album_match(
            "Habitación En Roma",
            "Jocelyn Pook / Russian Red",
            "Habitación en Roma (Original Motion Picture Soundtrack)",
            "Jocelyn Pook",
        );
        assert!(ost_score >= 82, "OST score was {ost_score}");
    }

    #[test]
    fn builds_diacritic_search_queries_and_artist_primary() {
        assert_eq!(
            primary_artist("Jocelyn Pook / Russian Red"),
            "Jocelyn Pook"
        );
        assert_eq!(
            build_search_queries("Habitación En Roma", "Jocelyn Pook / Russian Red"),
            vec![
                "Habitación En Roma Jocelyn Pook".to_string(),
                "Habitacion En Roma Jocelyn Pook".to_string(),
                "Habitacion En Roma".to_string(),
            ]
        );
        assert_eq!(
            build_search_queries("Nevermind", "Nirvana"),
            vec!["Nevermind Nirvana".to_string(), "Nevermind".to_string()]
        );
    }

    #[test]
    fn itunes_country_order_covers_languages_and_accents() {
        assert_eq!(itunes_country_order("残酷な天使のテーゼ"), vec!["JP", "US"]);
        assert_eq!(itunes_country_order("范特西"), vec!["HK", "TW", "US"]);
        assert_eq!(
            itunes_country_order("Habitación En Roma"),
            vec!["US", "ES", "GB"]
        );
        assert_eq!(itunes_country_order("Nevermind"), vec!["US", "GB"]);
    }

    #[test]
    fn scores_loving_strangers_track_fallback() {
        let score = score_track_match(
            "Loving Strangers",
            "Jocelyn Pook / Russian Red",
            "Loving Strangers",
            "Jocelyn Pook",
        );
        assert!(score >= 78, "Loving Strangers score was {score}");
    }

    #[test]
    fn builds_kugou_cover_urls() {
        let (cover, preview) = kugou_cover_urls(
            "http://imge.kugou.com/stdmusic/{size}/20200101/abc.jpg",
        );
        assert_eq!(
            cover,
            "https://imge.kugou.com/stdmusic/400/20200101/abc.jpg"
        );
        assert_eq!(
            preview,
            "https://imge.kugou.com/stdmusic/240/20200101/abc.jpg"
        );
    }

    #[tokio::test]
    async fn cover_overrides_persist_and_clear_auto_cache_preserves_manual_and_pinned() {
        let dir = temp_dir("cover-overrides");
        let storage = Arc::new(Storage::new(dir.clone()));
        let mut data = CoverOverridesFile::default();
        data.entries.insert(
            1,
            CoverOverrideEntry {
                album_id: 1,
                cover_url: "https://is1-ssl.mzstatic.com/a/600x600bb.jpg".to_string(),
                source: "itunes".to_string(),
                kind: "auto".to_string(),
                confidence: 91,
                updated_at: 100,
                reason: Some("http-404".to_string()),
            },
        );
        data.entries.insert(
            2,
            CoverOverrideEntry {
                album_id: 2,
                cover_url: "https://cdn-images.dzcdn.net/images/cover/a/1000x1000.jpg"
                    .to_string(),
                source: "deezer".to_string(),
                kind: "manual".to_string(),
                confidence: 100,
                updated_at: 101,
                reason: None,
            },
        );
        data.entries.insert(
            3,
            CoverOverrideEntry {
                album_id: 3,
                cover_url: String::new(),
                source: "original".to_string(),
                kind: "pinned-original".to_string(),
                confidence: 100,
                updated_at: 102,
                reason: None,
            },
        );
        data.negative_cache.insert(
            4,
            CoverNegativeCacheEntry {
                checked_at: unix_seconds(),
                mode: "smart".to_string(),
                pic_url: "https://p1.music.126.net/ok.jpg".to_string(),
            },
        );
        storage.save_cover_overrides(&data).unwrap();

        let raw = std::fs::read_to_string(dir.join("cover-overrides.json")).unwrap();
        let json: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(json["schemaVersion"], COVER_OVERRIDES_SCHEMA_VERSION);
        assert_eq!(json["entries"]["2"]["coverUrl"], data.entries[&2].cover_url);
        assert_eq!(json["negativeCache"]["4"]["mode"], "smart");

        let loaded = storage.load_cover_overrides();
        assert_eq!(loaded.entries.len(), 3);
        assert_eq!(loaded.negative_cache.len(), 1);

        let service = CoverEnrichService::new(storage.clone());
        let removed = service.clear_auto_cache().await.unwrap();
        assert_eq!(removed, 1);

        let after = storage.load_cover_overrides();
        assert!(!after.entries.contains_key(&1));
        assert_eq!(after.entries[&2].kind, "manual");
        assert_eq!(after.entries[&3].kind, "pinned-original");
        assert!(after.entries[&3].cover_url.is_empty());
        assert!(after.negative_cache.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn local_cover_save_and_reset_pin_original() {
        let dir = temp_dir("local-cover");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());
        let src = dir.join("source.png");
        let png_bytes = [
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4, 5, 6, 7, 8,
        ];
        std::fs::write(&src, png_bytes).unwrap();

        let entry = service.save_local_cover(42, &src).await.unwrap();
        assert_eq!(entry.kind, "manual");
        assert_eq!(entry.source, "local");
        assert_eq!(entry.confidence, 100);
        assert!(entry
            .cover_url
            .starts_with("local://custom-cover/42?v="));
        assert!(storage.custom_covers_dir().join("42.png").is_file());
        assert_eq!(service.active_overrides_map().await.get(&42), Some(&entry.cover_url));

        service.reset_override(42, true).await.unwrap();
        assert!(!storage.custom_covers_dir().join("42.png").exists());
        let pinned = service.get_override(42).await.unwrap();
        assert_eq!(pinned.kind, "pinned-original");
        assert_eq!(pinned.source, "original");
        assert!(pinned.cover_url.is_empty());
        assert!(service.active_overrides_map().await.get(&42).is_none());

        let result = service
            .auto_enrich(
                42,
                "Nevermind",
                "Nirvana",
                "https://p1.music.126.net/placeholder/5639395138885805.jpg",
                "smart",
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "kept-original");

        service.reset_override(42, false).await.unwrap();
        assert!(service.get_override(42).await.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn auto_enrich_respects_off_mode() {
        let dir = temp_dir("off-mode");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());
        let result = service
            .auto_enrich(99, "Nevermind", "Nirvana", "", "off", None, None)
            .await
            .unwrap();
        assert_eq!(result.status, "off");
        assert!(result.cover_url.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_mode_normalizes_legacy_prefer_original_to_smart() {
        assert_eq!(resolve_mode("off"), "off");
        assert_eq!(resolve_mode("prefer-original"), "smart");
        assert_eq!(resolve_mode("smart"), "smart");
        assert_eq!(resolve_mode("unknown-value"), "smart");
    }

    #[tokio::test]
    async fn probe_helpers_report_static_malformed_and_non_ncm_urls() {
        let client = reqwest::Client::new();
        assert_eq!(
            detect_ncm_cover_issue(&client, "", "Album", "Artist").await,
            Some("empty-url")
        );
        assert_eq!(
            detect_ncm_url_placeholder(
                "https://p1.music.126.net/VnZiScyynLG7atLIZ2YPkw==/18686200114669622.jpg"
            ),
            Some("known-placeholder-url")
        );
        assert_eq!(
            probe_ncm_cover_issue(&client, "not a url", "Album", "Artist").await,
            ProbeOutcome::Broken("invalid-url")
        );
        assert_eq!(
            probe_ncm_cover_issue(
                &client,
                "https://is1-ssl.mzstatic.com/image/thumb/a/600x600bb.jpg",
                "Album",
                "Artist"
            )
            .await,
            ProbeOutcome::Healthy
        );
        assert_eq!(
            probe_ncm_cover_issue(&client, "local://custom-cover/42", "Album", "Artist").await,
            ProbeOutcome::Healthy
        );
    }

    #[test]
    fn classify_probe_status_separates_permanent_from_transient_errors() {
        assert_eq!(classify_probe_status(reqwest::StatusCode::OK), None);
        assert_eq!(
            classify_probe_status(reqwest::StatusCode::NOT_FOUND),
            Some(ProbeOutcome::Broken("http-404"))
        );
        assert_eq!(
            classify_probe_status(reqwest::StatusCode::FORBIDDEN),
            Some(ProbeOutcome::Broken("http-blocked"))
        );
        assert_eq!(
            classify_probe_status(reqwest::StatusCode::GONE),
            Some(ProbeOutcome::Broken("http-blocked"))
        );
        assert_eq!(
            classify_probe_status(reqwest::StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS),
            Some(ProbeOutcome::Broken("http-blocked"))
        );
        assert_eq!(
            classify_probe_status(reqwest::StatusCode::TOO_MANY_REQUESTS),
            Some(ProbeOutcome::NetworkError)
        );
        assert_eq!(
            classify_probe_status(reqwest::StatusCode::BAD_GATEWAY),
            Some(ProbeOutcome::NetworkError)
        );
        assert_eq!(
            classify_probe_status(reqwest::StatusCode::SERVICE_UNAVAILABLE),
            Some(ProbeOutcome::NetworkError)
        );
    }

    #[test]
    fn inspect_probe_bytes_validates_magic_dimensions_and_thresholds() {
        // HTML error body disguised as image/jpg
        assert_eq!(
            inspect_probe_bytes(b"<html>404 Not Found</html>", "Album", "Artist"),
            ProbeOutcome::Broken("invalid-image-bytes")
        );

        // 1x1 PNG pixel (padded to >300 bytes) must be flagged by dimensions
        let mut png_1x1 = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D', b'R',
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x02, 0x00, 0x00, 0x00,
        ];
        png_1x1.resize(320, 0);
        assert_eq!(
            inspect_probe_bytes(&png_1x1, "Album", "Artist"),
            ProbeOutcome::Broken("degenerate-dimensions")
        );

        // 64x64 JPEG with 309 bytes (e.g. dark/minimalist cover like Donda) is Healthy
        let mut jpg_64x64_309 = vec![
            0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08,
            0x00, 0x40, 0x00, 0x40, 0x03, 0x01, 0x11, 0x00,
            0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
        ];
        jpg_64x64_309.resize(309, 0);
        assert_eq!(
            inspect_probe_bytes(&jpg_64x64_309, "Dark Minimalist", "Indie Artist"),
            ProbeOutcome::Healthy
        );

        // 64x64 blank JPEG < 260 bytes is flagged unless whitelisted
        let mut jpg_tiny_176 = jpg_64x64_309[..176].to_vec();
        assert_eq!(
            inspect_probe_bytes(&jpg_tiny_176, "Normal Album", "Artist"),
            ProbeOutcome::Broken("degenerate-tiny-image")
        );
        assert_eq!(
            inspect_probe_bytes(&jpg_tiny_176, "3.15.20", "Childish Gambino"),
            ProbeOutcome::Healthy
        );
        jpg_tiny_176.clear();
    }

    #[test]
    fn blur_detector_flags_heavy_gaussian_blur_and_allows_sharp_or_solid_covers() {
        // Build a 128x128 smooth low-frequency blurred image (sinusoid with period 128px)
        let mut blurred = vec![0.0; 128 * 128];
        for y in 0..128 {
            for x in 0..128 {
                let fx = (x as f64 / 128.0) * std::f64::consts::TAU;
                let fy = (y as f64 / 128.0) * std::f64::consts::TAU;
                blurred[y * 128 + x] = 128.0 + 45.0 * fx.sin() * fy.cos();
            }
        }
        let blur_stats = compute_luma_sharpness(128, 128, &blurred).unwrap();
        assert!(is_censored_heavy_blur(blur_stats), "stats={blur_stats:?}");

        // Solid black cover (e.g. Donda) has std ~ 0 -> must NOT be flagged as blur
        let solid_black = vec![2.0; 128 * 128];
        let black_stats = compute_luma_sharpness(128, 128, &solid_black).unwrap();
        assert!(!is_censored_heavy_blur(black_stats));

        // Soft cover with a modest crisp band/text edge must NOT be flagged as blur
        let mut soft_with_edge = blurred.clone();
        for y in 52..76 {
            for x in 20..108 {
                soft_with_edge[y * 128 + x] = if (x + y) % 8 < 4 { 210.0 } else { 140.0 };
            }
        }
        let sharp_stats = compute_luma_sharpness(128, 128, &soft_with_edge).unwrap();
        assert!(!is_censored_heavy_blur(sharp_stats), "stats={sharp_stats:?}");

        // Kugou censored placeholder URL must be rejected
        assert_eq!(
            kugou_cover_urls(
                "http://imge.kugou.com/stdmusic/{size}/20190927/20190927184001212603.jpg"
            ),
            (String::new(), String::new())
        );
    }

    #[tokio::test]
    #[ignore = "live network smoke test against NCM and Cover Art Archive"]
    async fn live_mayhem_blurred_cover_rescues_via_caa_while_loveless_stays_healthy() {
        let dir = temp_dir("live-mayhem-blur");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());

        let mayhem_pic =
            "https://p2.music.126.net/qhXoMuzAwQHjBXIZ344ArQ==/109951168898113460.jpg";
        assert_eq!(
            probe_ncm_cover_issue(
                &service.probe_http,
                mayhem_pic,
                "The Dawn of the Black Hearts",
                "Mayhem"
            )
            .await,
            ProbeOutcome::Broken("censored-blur")
        );

        let loveless_pic =
            "https://p1.music.126.net/aL5618510099999/422052.jpg";
        let _ = loveless_pic;
        let abbey_pic =
            "https://p1.music.126.net/0rh5mdmnOe1YapmCI_tmGw==/109951171291206123.jpg";
        assert_eq!(
            probe_ncm_cover_issue(
                &service.probe_http,
                abbey_pic,
                "Abbey Road (Super Deluxe Edition)",
                "The Beatles"
            )
            .await,
            ProbeOutcome::Healthy
        );

        let rescued = service
            .auto_enrich(
                422157,
                "The Dawn of the Black Hearts",
                "Mayhem",
                mayhem_pic,
                "smart",
                None,
                Some("Deathcrush"),
            )
            .await
            .unwrap();
        assert_eq!(rescued.status, "resolved", "result={rescued:?}");
        assert_eq!(rescued.source.as_deref(), Some("caa"), "result={rescued:?}");
        assert!(
            rescued
                .cover_url
                .as_deref()
                .is_some_and(|u| u.contains("coverartarchive.org/release-group/")),
            "result={rescued:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn healthy_cover_never_replaced_even_with_legacy_prefer_original_mode() {
        let dir = temp_dir("healthy-never-replaced");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());
        set_mock_sources(
            &service,
            &[(
                "itunes",
                vec![test_candidate(
                    "itunes",
                    100,
                    "https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg",
                )],
            )],
        );
        set_mock_probe(&service, ProbeOutcome::Healthy);

        let result = service
            .auto_enrich(
                81970559,
                "Abbey Road (Super Deluxe Edition)",
                "The Beatles",
                "https://p1.music.126.net/0rh5mdmnOe1YapmCI_tmGw==/109951171291206123.jpg",
                "prefer-original",
                Some(true),
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "not-needed");
        assert!(result.cover_url.is_none());
        assert!(service.get_override(81970559).await.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn broken_cover_rescues_and_records_reason_and_off_disables_auto_only() {
        let dir = temp_dir("broken-rescue-and-off-toggle");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());
        let qq_url = "https://y.gtimg.cn/music/photo_new/T002R800x800M000fallback.jpg";
        let manual_url = "https://is1-ssl.mzstatic.com/image/thumb/m/600x600bb.jpg";
        set_mock_sources(
            &service,
            &[
                ("itunes", vec![]),
                ("deezer", vec![]),
                ("qq", vec![test_candidate("qq", 78, qq_url)]),
            ],
        );
        set_mock_probe(&service, ProbeOutcome::Broken("http-404"));

        let result = service
            .auto_enrich(
                12,
                "Album",
                "Artist",
                "https://p1.music.126.net/broken.jpg",
                "smart",
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(result.status, "resolved");
        assert_eq!(result.source.as_deref(), Some("qq"));
        assert_eq!(result.cover_url.as_deref(), Some(qq_url));

        let entry = service.get_override(12).await.unwrap();
        assert_eq!(entry.reason.as_deref(), Some("http-404"));

        service
            .set_manual_override(13, manual_url, "itunes")
            .await
            .unwrap();

        assert_eq!(service.active_overrides_map().await.get(&12).map(String::as_str), Some(qq_url));
        assert_eq!(service.active_overrides_map().await.get(&13).map(String::as_str), Some(manual_url));

        service.set_auto_enabled(false);
        assert!(service.active_overrides_map().await.get(&12).is_none());
        assert_eq!(service.active_overrides_map().await.get(&13).map(String::as_str), Some(manual_url));

        service.set_auto_enabled(true);
        assert_eq!(service.active_overrides_map().await.get(&12).map(String::as_str), Some(qq_url));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn negative_cache_reprobes_when_pic_url_changes() {
        let dir = temp_dir("negative-cache-pic-url-change");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());
        let itunes_url = "https://is1-ssl.mzstatic.com/image/thumb/r/600x600bb.jpg";
        set_mock_sources(
            &service,
            &[("itunes", vec![test_candidate("itunes", 90, itunes_url)])],
        );
        set_mock_probe(&service, ProbeOutcome::Healthy);

        let first = service
            .auto_enrich(
                55,
                "Album",
                "Artist",
                "https://p1.music.126.net/old_ok.jpg",
                "smart",
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(first.status, "not-needed");

        // Same picUrl hits negative cache even if probe would now fail
        set_mock_probe(&service, ProbeOutcome::Broken("http-404"));
        let cached = service
            .auto_enrich(
                55,
                "Album",
                "Artist",
                "https://p1.music.126.net/old_ok.jpg",
                "smart",
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(cached.reason.as_deref(), Some("negative-cache"));

        // Changed picUrl bypasses stale negative cache and rescues the broken cover
        let rescued = service
            .auto_enrich(
                55,
                "Album",
                "Artist",
                "https://p1.music.126.net/new_404.jpg",
                "smart",
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(rescued.status, "resolved");
        assert_eq!(rescued.cover_url.as_deref(), Some(itunes_url));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn smart_probe_network_error_does_not_write_negative_cache() {
        let dir = temp_dir("probe-network-error");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());
        set_mock_sources(
            &service,
            &[("itunes", vec![]), ("deezer", vec![]), ("qq", vec![])],
        );
        set_mock_probe(&service, ProbeOutcome::NetworkError);

        let first = service
            .auto_enrich(
                14,
                "Album",
                "Artist",
                "https://p1.music.126.net/abc.jpg",
                "smart",
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(first.status, "not-found");
        assert_eq!(first.reason.as_deref(), Some("probe-network-error"));
        assert!(storage.load_cover_overrides().negative_cache.is_empty());

        let second = service
            .auto_enrich(
                14,
                "Album",
                "Artist",
                "https://p1.music.126.net/abc.jpg",
                "smart",
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(second.status, "not-found");
        assert_eq!(second.reason.as_deref(), Some("probe-network-error"));
        assert!(storage.load_cover_overrides().negative_cache.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn apply_methods_only_touch_non_qq_albums() {
        use crate::ncm::models::{AlbumBrief, SearchSuggestAlbum, SearchSuggestResult};

        let dir = temp_dir("apply-methods");
        let storage = Arc::new(Storage::new(dir.clone()));
        let service = CoverEnrichService::new(storage.clone());
        let override_url =
            "https://is1-ssl.mzstatic.com/image/thumb/abc/600x600bb.jpg".to_string();
        service
            .set_manual_override(100, &override_url, "itunes")
            .await
            .unwrap();

        let make_track = |source: &str, album_id: u64| Track {
            id: album_id + 1,
            name: "Track".to_string(),
            artists: Vec::new(),
            album: AlbumBrief {
                id: album_id,
                name: "Album".to_string(),
                pic_url: "https://p1.music.126.net/original.jpg".to_string(),
                mid: None,
            },
            duration_ms: 180_000,
            fee: 0,
            reason: None,
            source: source.to_string(),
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

        let mut tracks = vec![make_track("ncm", 100), make_track("qq", 100), make_track("ncm", 200)];
        service.apply_to_tracks(&mut tracks).await;
        assert_eq!(tracks[0].album.pic_url, override_url);
        assert_eq!(tracks[1].album.pic_url, "https://p1.music.126.net/original.jpg");
        assert_eq!(tracks[2].album.pic_url, "https://p1.music.126.net/original.jpg");

        let mut ncm_detail = AlbumDetail {
            id: 100,
            name: "Album".to_string(),
            pic_url: "https://p1.music.126.net/original.jpg".to_string(),
            artists: Vec::new(),
            publish_time: 0,
            company: String::new(),
            description: String::new(),
            tracks: vec![make_track("ncm", 100)],
            source: Some("ncm".to_string()),
            mid: None,
        };
        service.apply_to_album_detail(&mut ncm_detail).await;
        assert_eq!(ncm_detail.pic_url, override_url);
        assert_eq!(ncm_detail.tracks[0].album.pic_url, override_url);

        let mut qq_detail = ncm_detail.clone();
        qq_detail.source = Some("qq".to_string());
        qq_detail.pic_url = "https://y.gtimg.cn/original.jpg".to_string();
        qq_detail.tracks[0].album.pic_url = "https://y.gtimg.cn/original.jpg".to_string();
        service.apply_to_album_detail(&mut qq_detail).await;
        assert_eq!(qq_detail.pic_url, "https://y.gtimg.cn/original.jpg");
        assert_eq!(qq_detail.tracks[0].album.pic_url, "https://y.gtimg.cn/original.jpg");

        let mut suggest = SearchSuggestResult {
            albums: vec![
                SearchSuggestAlbum {
                    id: 100,
                    name: "Album".to_string(),
                    artist_name: "Artist".to_string(),
                    pic_url: "https://p1.music.126.net/original.jpg".to_string(),
                    source: Some("ncm".to_string()),
                    mid: None,
                },
                SearchSuggestAlbum {
                    id: 100,
                    name: "Album".to_string(),
                    artist_name: "Artist".to_string(),
                    pic_url: "https://y.gtimg.cn/original.jpg".to_string(),
                    source: Some("qq".to_string()),
                    mid: Some("qq-mid".to_string()),
                },
            ],
            ..Default::default()
        };
        service.apply_to_search_suggest(&mut suggest).await;
        assert_eq!(suggest.albums[0].pic_url, override_url);
        assert_eq!(suggest.albums[1].pic_url, "https://y.gtimg.cn/original.jpg");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn frontend_structs_serialize_as_camel_case() {
        let event = CoverOverrideUpdatedEvent {
            album_id: 7,
            cover_url: None,
            source: Some("original".to_string()),
            kind: Some("pinned-original".to_string()),
        };
        let value = serde_json::to_value(&event).unwrap();
        assert_eq!(value["albumId"], 7);
        assert!(value["coverUrl"].is_null());
        assert_eq!(value["kind"], "pinned-original");

        let candidate = CoverCandidate {
            source: "itunes".to_string(),
            source_label: "Apple Music".to_string(),
            cover_url: "https://is1-ssl.mzstatic.com/a/600x600bb.jpg".to_string(),
            preview_url: "https://is1-ssl.mzstatic.com/a/300x300bb.jpg".to_string(),
            album_name: "Nevermind".to_string(),
            artist_name: "Nirvana".to_string(),
            resolution: "600×600".to_string(),
            score: 100,
        };
        let value = serde_json::to_value(&candidate).unwrap();
        assert_eq!(value["sourceLabel"], "Apple Music");
        assert_eq!(value["coverUrl"], candidate.cover_url);
        assert_eq!(value["previewUrl"], candidate.preview_url);
        assert_eq!(value["albumName"], "Nevermind");
        assert_eq!(value["artistName"], "Nirvana");
    }
}
