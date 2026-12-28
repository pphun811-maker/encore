use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, COOKIE, ORIGIN, REFERER, USER_AGENT};
use serde_json::{json, Value};
use tokio::sync::RwLock;

use crate::ncm::models::{
    AlbumBrief, AlbumDetail, AlbumSummary, ArtistAlbumsPage, ArtistBrief, ArtistDetail,
    ArtistSummary, LyricData, PlaylistDetail, PlaylistSummary, SearchResult, SearchSuggestAlbum,
    SearchSuggestArtist, SearchSuggestResult, SearchSuggestSong, SongUrlData, Track, UserProfile,
};

const QQ_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const QQ_REFERER: &str = "https://y.qq.com/";
const QQ_ORIGIN: &str = "https://y.qq.com";
const QQ_MUSICU_URL: &str = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const QQ_MUSICS_URL: &str = "https://u.y.qq.com/cgi-bin/musics.fcg";
const QQ_MOBILE_USER_AGENT: &str = "QQMusic 14090508(android 12)";
const QQ_FALLBACK_CDN: &str = "https://ws.stream.qqmusic.qq.com/";
/// Sub-request keys sent by `QqClient::search` to `DoSearchForQQMusicDesktop`.
const QQ_SEARCH_BLOCK_KEYS: [&str; 4] = ["songs", "artists", "albums", "playlists"];
/// Anonymous QQ search is IP rate-limited and intermittently rejects blocks with
/// code 2001 (or a risk-filtered empty page); retry the rejected blocks briefly.
const QQ_SEARCH_RETRY_ATTEMPTS: u32 = 2;
const QQ_SEARCH_RETRY_DELAY_MS: u64 = 350;
/// Signed mobile search (musics.fcg) occasionally answers code 2000/2001 under
/// load; retry the signed request before falling back to the desktop endpoint.
const QQ_MOBILE_SEARCH_ATTEMPTS: u32 = 4;
const QQ_MOBILE_SEARCH_RETRY_DELAY_MS: u64 = 400;

#[derive(Clone)]
pub struct QqClient {
    http: reqwest::Client,
    cookies: Arc<RwLock<HashMap<String, String>>>,
    guid: String,
}

impl QqClient {
    pub fn new(initial_cookies: HashMap<String, String>) -> Self {
        let mut default_headers = HeaderMap::new();
        default_headers.insert(USER_AGENT, HeaderValue::from_static(QQ_USER_AGENT));
        default_headers.insert(REFERER, HeaderValue::from_static(QQ_REFERER));
        default_headers.insert(ORIGIN, HeaderValue::from_static(QQ_ORIGIN));

        let http = reqwest::Client::builder()
            .default_headers(default_headers)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .expect("failed to build QQ Music HTTP client");

        let guid = initial_cookies
            .get("pgv_pvid")
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(generate_guid);

        Self {
            http,
            cookies: Arc::new(RwLock::new(initial_cookies)),
            guid,
        }
    }

    pub fn http_client(&self) -> &reqwest::Client {
        &self.http
    }

    pub async fn export_cookies(&self) -> HashMap<String, String> {
        self.cookies.read().await.clone()
    }

    pub async fn clear_cookies(&self) {
        self.cookies.write().await.clear();
    }

    pub async fn import_cookie_string(&self, raw: &str) {
        let mut map = self.cookies.write().await;
        for part in raw.split(';') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some((k, v)) = trimmed.split_once('=') {
                let key = k.trim();
                let val = v.trim();
                if !key.is_empty() && !val.is_empty() {
                    map.insert(key.to_string(), val.to_string());
                }
            }
        }
    }

    async fn cookie_header(&self) -> String {
        let guard = self.cookies.read().await;
        guard
            .iter()
            .filter(|(_, v)| !v.is_empty())
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    async fn has_auth_key(&self) -> bool {
        let guard = self.cookies.read().await;
        has_qq_auth_cookies(&guard)
    }

    async fn auth_context(&self) -> QqAuthContext {
        let guard = self.cookies.read().await;
        extract_auth_context(&guard, &self.guid)
    }

    async fn musicu_post(&self, payload: Value) -> Result<Value, String> {
        let cookie_str = self.cookie_header().await;
        let mut req = self
            .http
            .post(QQ_MUSICU_URL)
            .header(REFERER, QQ_REFERER)
            .header(ORIGIN, QQ_ORIGIN)
            .json(&payload);
        if !cookie_str.is_empty() {
            req = req.header(COOKIE, cookie_str);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("QQ 音乐网络请求失败: {e}"))?;
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取 QQ 音乐响应失败: {e}"))?;
        parse_json_or_jsonp(&text)
    }

    async fn c_get(&self, url: &str, query: &[(&str, String)]) -> Result<Value, String> {
        let cookie_str = self.cookie_header().await;
        let mut req = self
            .http
            .get(url)
            .header(REFERER, QQ_REFERER)
            .header(ORIGIN, QQ_ORIGIN)
            .query(query);
        if !cookie_str.is_empty() {
            req = req.header(COOKIE, cookie_str);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("QQ 音乐网络请求失败: {e}"))?;
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取 QQ 音乐响应失败: {e}"))?;
        parse_json_or_jsonp(&text)
    }

    fn build_comm(&self, ctx: &QqAuthContext) -> Value {
        let mut comm = json!({
            "cv": 4747474,
            "ct": 24,
            "format": "json",
            "inCharset": "utf-8",
            "outCharset": "utf-8",
            "notice": 0,
            "platform": "yqq.json",
            "needNewCode": 1,
            "uin": ctx.uin_str,
            "g_tk": ctx.g_tk,
            "g_tk_new_20200303": ctx.g_tk,
            "guid": ctx.guid,
        });
        if !ctx.authst.is_empty() {
            comm["authst"] = Value::String(ctx.authst.clone());
        }
        if !ctx.login_type.is_empty() {
            comm["tmeLoginType"] = Value::String(ctx.login_type.clone());
        }
        comm
    }

    /// Fetch logged-in user profile; returns `Ok(None)` when not signed in or cookies expired.
    pub async fn account_info(&self) -> Result<Option<UserProfile>, String> {
        if !self.has_auth_key().await {
            return Ok(None);
        }
        let ctx = self.auth_context().await;

        // Primary: classic profile homepage (returns nickname, avatar, vip info, euin).
        let homepage_query = vec![
            ("cid", "205360838".to_string()),
            ("ct", "20".to_string()),
            ("userid", ctx.userid_param()),
            ("reqfrom", "1".to_string()),
            ("reqtype", "0".to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("g_tk", ctx.g_tk.to_string()),
        ];

        if let Ok(json) = self
            .c_get(
                "https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
                &homepage_query,
            )
            .await
        {
            if json.get("code").and_then(Value::as_i64) == Some(0) {
                if let Some(creator) = json.pointer("/data/creator") {
                    let nickname = creator
                        .get("nick")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let avatar = normalize_qq_url(
                        creator
                            .get("headpic")
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    );
                    let encrypt_uin = creator
                        .get("encrypt_uin")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !encrypt_uin.is_empty() {
                        let mut guard = self.cookies.write().await;
                        guard
                            .entry("euin".to_string())
                            .or_insert_with(|| encrypt_uin.clone());
                    }
                    let signature = creator
                        .pointer("/cfinfo/title")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let vip_type = json
                        .pointer("/data/creator/lvinfo")
                        .and_then(Value::as_array)
                        .map(|arr| if arr.is_empty() { 0 } else { 11 })
                        .unwrap_or(0);
                    let uid = if ctx.uin_num > 0 {
                        ctx.uin_num
                    } else {
                        stable_qq_id(&encrypt_uin)
                    };
                    if !nickname.is_empty() || !avatar.is_empty() {
                        return Ok(Some(UserProfile {
                            user_id: uid,
                            nickname: if nickname.is_empty() {
                                "QQ 音乐用户".to_string()
                            } else {
                                nickname
                            },
                            avatar_url: avatar,
                            vip_type,
                            signature,
                        }));
                    }
                }
            }
        }

        // Fallback: musicu userInfoServer (works for WeChat / openid sessions where homepage cid fails).
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.UserInfo.userInfoServer",
                "method": "GetLoginUserInfoUin",
                "param": {}
            }
        });
        if let Ok(json) = self.musicu_post(payload).await {
            if let Some(data) = json.pointer("/req_0/data") {
                let code = json
                    .pointer("/req_0/code")
                    .and_then(Value::as_i64)
                    .unwrap_or(-1);
                if code == 0 {
                    let nickname = data
                        .get("nick")
                        .or_else(|| data.get("nickname"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let avatar = normalize_qq_url(
                        data.get("headurl")
                            .or_else(|| data.get("headpic"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    );
                    let uid = parse_u64_any(data.get("uin"))
                        .filter(|&v| v > 0)
                        .unwrap_or_else(|| {
                            if ctx.uin_num > 0 {
                                ctx.uin_num
                            } else {
                                stable_qq_id(&ctx.uin_str)
                            }
                        });
                    if !nickname.is_empty() || uid > 0 {
                        return Ok(Some(UserProfile {
                            user_id: uid,
                            nickname: if nickname.is_empty() {
                                "QQ 音乐用户".to_string()
                            } else {
                                nickname
                            },
                            avatar_url: avatar,
                            vip_type: 0,
                            signature: String::new(),
                        }));
                    }
                }
            }
        }

        // Last resort: if cookies contain a valid-looking key + uin/euin, verify via GetDiss(201).
        if let Ok(Some(liked_id)) = self.resolve_liked_disstid().await {
            if liked_id > 0 {
                let uid = if ctx.uin_num > 0 {
                    ctx.uin_num
                } else {
                    stable_qq_id(&ctx.userid_param())
                };
                return Ok(Some(UserProfile {
                    user_id: uid,
                    nickname: "QQ 音乐用户".to_string(),
                    avatar_url: String::new(),
                    vip_type: 0,
                    signature: String::new(),
                }));
            }
        }

        Ok(None)
    }

    async fn resolve_liked_disstid(&self) -> Result<Option<u64>, String> {
        let ctx = self.auth_context().await;
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.srfDissInfo.DissInfo",
                "method": "CgiGetDiss",
                "param": {
                    "dirid": 201,
                    "song_begin": 0,
                    "song_num": 1,
                    "onlysonglist": 0,
                    "userinfo": 1
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        if code != 0 {
            return Ok(None);
        }
        let disstid = json
            .pointer("/req_0/data/dirinfo/id")
            .and_then(|v| parse_u64_any(Some(v)))
            .filter(|&id| id > 0);
        Ok(disstid)
    }

    /// Fetch user's "我喜欢", created playlists, and collected playlists.
    pub async fn user_playlists(&self) -> Result<Vec<PlaylistSummary>, String> {
        if !self.has_auth_key().await {
            return Ok(Vec::new());
        }
        let ctx = self.auth_context().await;
        let userid = ctx.userid_param();
        let owner_uid = if ctx.uin_num > 0 {
            ctx.uin_num
        } else {
            stable_qq_id(&userid)
        };

        let mut result: Vec<PlaylistSummary> = Vec::new();
        let mut seen_ids: HashSet<u64> = HashSet::new();
        let mut creator_nick = String::new();

        // 1. Homepage gives "我喜欢" (`mymusic`) + created playlists (`mydiss`).
        let homepage_query = vec![
            ("cid", "205360838".to_string()),
            ("ct", "20".to_string()),
            ("userid", userid.clone()),
            ("reqfrom", "1".to_string()),
            ("reqtype", "0".to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("g_tk", ctx.g_tk.to_string()),
        ];

        if let Ok(json) = self
            .c_get(
                "https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
                &homepage_query,
            )
            .await
        {
            if json.get("code").and_then(Value::as_i64) == Some(0) {
                creator_nick = json
                    .pointer("/data/creator/nick")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();

                if let Some(mymusic) = json.pointer("/data/mymusic").and_then(Value::as_array) {
                    for item in mymusic {
                        let id = parse_u64_any(item.get("id")).unwrap_or(0);
                        let title = item.get("title").and_then(Value::as_str).unwrap_or("");
                        if id > 0
                            && (item.get("type").and_then(Value::as_i64) == Some(1)
                                || title.contains("喜欢"))
                            && seen_ids.insert(id)
                        {
                            result.push(PlaylistSummary {
                                id,
                                name: if title.is_empty() {
                                    "我喜欢".to_string()
                                } else {
                                    title.to_string()
                                },
                                cover_img_url: normalize_qq_url(
                                    item.get("laypic")
                                        .or_else(|| item.get("picurl"))
                                        .and_then(Value::as_str)
                                        .unwrap_or(""),
                                ),
                                track_count: parse_u64_any(item.get("num0")).unwrap_or(0),
                                play_count: 0,
                                creator_id: owner_uid,
                                creator_name: creator_nick.clone(),
                                subscribed: false,
                                description: None,
                                special_type: 5,
                                create_time: 0,
                                update_time: 0,
                                stable_update_time: 0,
                                source: Some("qq".to_string()),
                                mid: None,
                            });
                            break;
                        }
                    }
                }

                if let Some(list) = json.pointer("/data/mydiss/list").and_then(Value::as_array) {
                    for item in list {
                        let id = parse_u64_any(item.get("dissid")).unwrap_or(0);
                        if id == 0 || !seen_ids.insert(id) {
                            continue;
                        }
                        let name = item
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if name.is_empty() {
                            continue;
                        }
                        let subtitle = item
                            .get("subtitle")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let track_count = parse_u64_any(item.get("song_cnt"))
                            .unwrap_or_else(|| extract_first_number(subtitle));
                        result.push(PlaylistSummary {
                            id,
                            name,
                            cover_img_url: normalize_qq_url(
                                item.get("picurl").and_then(Value::as_str).unwrap_or(""),
                            ),
                            track_count,
                            play_count: parse_u64_any(item.get("listennum")).unwrap_or(0),
                            creator_id: owner_uid,
                            creator_name: creator_nick.clone(),
                            subscribed: false,
                            description: None,
                            special_type: 0,
                            create_time: 0,
                            update_time: 0,
                            stable_update_time: 0,
                            source: Some("qq".to_string()),
                            mid: None,
                        });
                    }
                }
            }
        }

        // 2. Fallback: explicitly fetch user created playlists if homepage omitted some.
        let created_query = vec![
            ("hostuin", userid.clone()),
            ("sin", "0".to_string()),
            ("size", "200".to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("g_tk", ctx.g_tk.to_string()),
        ];
        if let Ok(json) = self
            .c_get(
                "https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss",
                &created_query,
            )
            .await
        {
            if let Some(list) = json.pointer("/data/disslist").and_then(Value::as_array) {
                for item in list {
                    let id = parse_u64_any(item.get("tid")).unwrap_or(0);
                    let dirid = item.get("dirid").and_then(Value::as_i64).unwrap_or(0);
                    if id == 0 || !seen_ids.insert(id) {
                        continue;
                    }
                    let name = item
                        .get("diss_name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if name.is_empty() || name == "QZone背景音乐" {
                        continue;
                    }
                    result.push(PlaylistSummary {
                        id,
                        name,
                        cover_img_url: normalize_qq_url(
                            item.get("diss_cover").and_then(Value::as_str).unwrap_or(""),
                        ),
                        track_count: parse_u64_any(item.get("song_cnt")).unwrap_or(0),
                        play_count: parse_u64_any(item.get("listen_num")).unwrap_or(0),
                        creator_id: owner_uid,
                        creator_name: creator_nick.clone(),
                        subscribed: false,
                        description: None,
                        special_type: if dirid == 201 { 5 } else { 0 },
                        create_time: parse_i64_any(item.get("create_time")) * 1000,
                        update_time: parse_i64_any(item.get("modify_time")) * 1000,
                        stable_update_time: parse_i64_any(item.get("modify_time")) * 1000,
                        source: Some("qq".to_string()),
                        mid: None,
                    });
                }
            }
        }

        // Ensure liked playlist is always present if we can resolve dirid=201.
        if !result.iter().any(|p| p.special_type == 5) {
            if let Ok(Some(liked_id)) = self.resolve_liked_disstid().await {
                if seen_ids.insert(liked_id) {
                    result.insert(
                        0,
                        PlaylistSummary {
                            id: liked_id,
                            name: "我喜欢".to_string(),
                            cover_img_url: String::new(),
                            track_count: 0,
                            play_count: 0,
                            creator_id: owner_uid,
                            creator_name: creator_nick.clone(),
                            subscribed: false,
                            description: None,
                            special_type: 5,
                            create_time: 0,
                            update_time: 0,
                            stable_update_time: 0,
                            source: Some("qq".to_string()),
                            mid: None,
                        },
                    );
                }
            }
        }

        // 3. Collected (subscribed) playlists. The legacy profile-order endpoint can
        // answer `privacy` for private profiles, so use the musicu fav list instead.
        let fav_owner = if !ctx.euin.is_empty() {
            ctx.euin.clone()
        } else {
            userid.clone()
        };
        let mut fav_offset: u64 = 0;
        for _ in 0..10 {
            let payload = json!({
                "comm": self.build_comm(&ctx),
                "req_0": {
                    "module": "music.musicasset.PlaylistFavRead",
                    "method": "CgiGetPlaylistFavInfo",
                    "param": {
                        "uin": fav_owner.clone(),
                        "offset": fav_offset,
                        "size": 100
                    }
                }
            });
            let Ok(json) = self.musicu_post(payload).await else {
                break;
            };
            let code = json
                .pointer("/req_0/code")
                .and_then(Value::as_i64)
                .unwrap_or(-1);
            if code != 0 {
                break;
            }
            let Some(list) = json
                .pointer("/req_0/data/v_list")
                .and_then(Value::as_array)
            else {
                break;
            };
            if list.is_empty() {
                break;
            }
            for item in list {
                let id = parse_u64_any(item.get("tid")).unwrap_or(0);
                if id == 0 || !seen_ids.insert(id) {
                    continue;
                }
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if name.is_empty() {
                    continue;
                }
                let faved_at = parse_i64_any(item.get("orderTime"));
                let updated_at = parse_i64_any(item.get("updateTime")).max(faved_at);
                result.push(PlaylistSummary {
                    id,
                    name,
                    cover_img_url: normalize_qq_url(
                        item.get("logo").and_then(Value::as_str).unwrap_or(""),
                    ),
                    track_count: parse_u64_any(item.get("songnum")).unwrap_or(0),
                    play_count: 0,
                    creator_id: parse_u64_any(item.get("uin")).unwrap_or(0),
                    creator_name: item
                        .get("nickname")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    subscribed: true,
                    description: None,
                    special_type: 0,
                    create_time: faved_at * 1000,
                    update_time: updated_at * 1000,
                    stable_update_time: updated_at * 1000,
                    source: Some("qq".to_string()),
                    mid: None,
                });
            }
            fav_offset += list.len() as u64;
            let has_more = json
                .pointer("/req_0/data/hasmore")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                != 0;
            if !has_more {
                break;
            }
        }

        Ok(result)
    }

    pub async fn playlist_detail(&self, disstid: u64) -> Result<PlaylistDetail, String> {
        let mut detail = self.playlist_detail_raw(disstid).await?;
        if let Ok(fan) = self.is_playlist_fan(disstid).await {
            detail.subscribed = fan;
        }
        Ok(detail)
    }

    async fn playlist_detail_raw(&self, disstid: u64) -> Result<PlaylistDetail, String> {
        let ctx = self.auth_context().await;

        // Primary: classic cdinfo endpoint with `new_format=1` (fast & complete for public + own playlists).
        let query = vec![
            ("type", "1".to_string()),
            ("json", "1".to_string()),
            ("utf8", "1".to_string()),
            ("onlysong", "0".to_string()),
            ("new_format", "1".to_string()),
            ("disstid", disstid.to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("g_tk", ctx.g_tk.to_string()),
        ];

        if let Ok(json) = self
            .c_get(
                "https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg",
                &query,
            )
            .await
        {
            if let Some(cd) = json
                .get("cdlist")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
            {
                let mut detail = parse_cdlist_entry(cd, disstid);
                // cdinfo exposes the creator uin encrypted (`encrypt_uin` / `uin`), so
                // recognize own playlists by matching it against the signed-in euin.
                if detail.creator_id == 0 && ctx.uin_num > 0 && !ctx.euin.is_empty() {
                    let cd_euin = cd
                        .get("encrypt_uin")
                        .or_else(|| cd.get("uin"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if !cd_euin.is_empty() && cd_euin == ctx.euin {
                        detail.creator_id = ctx.uin_num;
                    }
                }
                if !detail.tracks.is_empty() || !detail.name.is_empty() {
                    return Ok(detail);
                }
            }
        }

        // Fallback: musicu `uniform_get_Dissinfo`.
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.srfDissInfo.aiDissInfo",
                "method": "uniform_get_Dissinfo",
                "param": {
                    "disstid": disstid,
                    "song_begin": 0,
                    "song_num": 1000,
                    "onlysonglist": 0,
                    "tag": 1,
                    "userinfo": 1,
                    "orderlist": 1
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let data = json
            .pointer("/req_0/data")
            .ok_or_else(|| "获取 QQ 音乐歌单详情失败".to_string())?;
        let dirinfo = data.get("dirinfo").unwrap_or(data);
        let tracks = data
            .get("songlist")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(parse_qq_track).collect::<Vec<_>>())
            .unwrap_or_default();
        let track_count = parse_u64_any(dirinfo.get("songnum")).unwrap_or(tracks.len() as u64);
        let dirid = dirinfo.get("dirid").and_then(Value::as_i64).unwrap_or(0);
        let creator_id = parse_u64_any(dirinfo.pointer("/creator/uin"))
            .filter(|&v| v > 0)
            .or_else(|| parse_u64_any(dirinfo.pointer("/creator/musicid")).filter(|&v| v > 0))
            .or_else(|| {
                let enc = dirinfo
                    .get("encrypt_uin")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if !enc.is_empty() && !ctx.euin.is_empty() && enc == ctx.euin && ctx.uin_num > 0 {
                    Some(ctx.uin_num)
                } else {
                    parse_u64_any(dirinfo.get("host_uin")).filter(|&v| v > 0)
                }
            })
            .unwrap_or(0);

        Ok(PlaylistDetail {
            id: disstid,
            name: dirinfo
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("QQ 音乐歌单")
                .to_string(),
            cover_img_url: normalize_qq_url(
                dirinfo.get("picurl").and_then(Value::as_str).unwrap_or(""),
            ),
            description: strip_html_entities(
                dirinfo.get("desc").and_then(Value::as_str).unwrap_or(""),
            ),
            creator_id,
            creator_name: dirinfo
                .pointer("/creator/nick")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            creator_avatar: normalize_qq_url(
                dirinfo
                    .pointer("/creator/headurl")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            ),
            track_count,
            play_count: parse_u64_any(dirinfo.get("listennum")).unwrap_or(0),
            subscribed: false,
            favorited: None,
            special_type: if dirid == 201 { 5 } else { 0 },
            update_time: parse_u64_any(dirinfo.get("mtime")).unwrap_or(0) * 1000,
            tracks,
            source: Some("qq".to_string()),
            mid: None,
        })
    }

    pub async fn liked_song_mids(&self) -> Result<Vec<String>, String> {
        if !self.has_auth_key().await {
            return Ok(Vec::new());
        }
        let playlists = self.user_playlists().await.unwrap_or_default();
        let liked_id = playlists
            .iter()
            .find(|p| p.special_type == 5)
            .map(|p| p.id);
        let liked_id = match liked_id {
            Some(id) => id,
            None => match self.resolve_liked_disstid().await? {
                Some(id) => id,
                None => return Ok(Vec::new()),
            },
        };
        let detail = self.playlist_detail(liked_id).await?;
        let mids = detail
            .tracks
            .into_iter()
            .filter_map(|t| t.source_id.filter(|s| !s.is_empty()))
            .collect();
        Ok(mids)
    }

    pub async fn is_playlist_fan(&self, disstid: u64) -> Result<bool, String> {
        if disstid == 0 || !self.has_auth_key().await {
            return Ok(false);
        }
        let ctx = self.auth_context().await;
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musicasset.PlaylistFavRead",
                "method": "IsPlaylistFan",
                "param": { "v_tid": [disstid] }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        if code != 0 {
            return Err(format!("检查 QQ 音乐歌单收藏状态失败 (code={code})"));
        }
        let key = disstid.to_string();
        let fan = json
            .pointer("/req_0/data/m_fan")
            .and_then(|m| m.get(key.as_str()))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Ok(fan)
    }

    pub async fn set_playlist_subscribed(
        &self,
        disstid: u64,
        subscribe: bool,
    ) -> Result<(), String> {
        if disstid == 0 {
            return Err("无效的 QQ 音乐歌单 ID".to_string());
        }
        if !self.has_auth_key().await {
            return Err("请先登录 QQ 音乐".to_string());
        }
        let ctx = self.auth_context().await;
        let method = if subscribe {
            "FavPlaylist"
        } else {
            "CancelFavPlaylist"
        };
        // Some QQ web builds expect `encrypt_uin` here while others accept the
        // numeric uin; try the encrypted form first and fall back.
        let mut candidates: Vec<String> = Vec::new();
        if !ctx.euin.is_empty() {
            candidates.push(ctx.euin.clone());
        }
        let numeric_uin = if ctx.uin_num > 0 {
            ctx.uin_num.to_string()
        } else {
            ctx.uin_str.clone()
        };
        if !numeric_uin.is_empty() && !candidates.contains(&numeric_uin) {
            candidates.push(numeric_uin);
        }

        let mut last_error = String::from("QQ 音乐歌单收藏操作失败");
        for uin in candidates {
            let payload = json!({
                "comm": self.build_comm(&ctx),
                "req_0": {
                    "module": "music.musicasset.PlaylistFavWrite",
                    "method": method,
                    "param": {
                        "uin": uin,
                        "v_playlistId": [disstid]
                    }
                }
            });
            let json = self.musicu_post(payload).await?;
            let code = json
                .pointer("/req_0/code")
                .and_then(Value::as_i64)
                .unwrap_or(-1);
            let data = json.pointer("/req_0/data").unwrap_or(&Value::Null);
            let failed = data
                .get("v_failedPlaylistId")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .any(|v| parse_u64_any(Some(v)) == Some(disstid))
                })
                .unwrap_or(false);
            let result_code = data.get("result").and_then(Value::as_i64);
            if code == 0 && !failed && result_code.map(|r| r == 0).unwrap_or(true) {
                return Ok(());
            }
            let msg = data
                .get("msg")
                .or_else(|| data.get("ErrMsg"))
                .or_else(|| json.pointer("/req_0/message"))
                .and_then(Value::as_str)
                .unwrap_or("操作失败，请检查 QQ 音乐登录状态");
            last_error = format!("QQ 音乐歌单收藏操作失败 (code={code}): {msg}");
        }
        Err(last_error)
    }

    async fn fetch_playlist_edit_meta(
        &self,
        ctx: &QqAuthContext,
        disstid: u64,
    ) -> Result<Value, String> {
        let payload = json!({
            "comm": self.build_comm(ctx),
            "req_0": {
                "module": "music.srfDissInfo.aiDissInfo",
                "method": "uniform_get_Dissinfo",
                "param": {
                    "disstid": disstid,
                    "optype": 3,
                    "tag": 1,
                    "userinfo": 0,
                    "pic_dpi": 300
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        if code != 0 {
            return Err(format!("读取 QQ 音乐歌单信息失败 (code={code})"));
        }
        json.pointer("/req_0/data/dirinfo")
            .cloned()
            .ok_or_else(|| "读取 QQ 音乐歌单信息失败".to_string())
    }

    async fn upload_playlist_cover(
        &self,
        ctx: &QqAuthContext,
        data_url: &str,
    ) -> Result<String, String> {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let uin = if ctx.uin_num > 0 {
            ctx.uin_num.to_string()
        } else {
            ctx.uin_str.clone()
        };
        let file_name = format!("{uin}_{now_ms}.jpg");
        let payload = json!({
            "comm": self.build_comm(ctx),
            "req_0": {
                "module": "music.filesys.FileSystem",
                "method": "PutImage",
                "param": {
                    "BusID": "songlist",
                    "FileName": file_name,
                    "Data": data_url
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        let data = json.pointer("/req_0/data").unwrap_or(&Value::Null);
        let upload_err = parse_i64_any(data.get("ErrCode"));
        if code != 0 || upload_err != 0 {
            let msg = data
                .get("ErrMsg")
                .or_else(|| json.pointer("/req_0/message"))
                .and_then(Value::as_str)
                .unwrap_or("上传封面失败");
            return Err(format!(
                "QQ 音乐封面上传失败 (code={code}, err={upload_err}): {msg}"
            ));
        }
        let url = data
            .get("URL")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if url.is_empty() {
            return Err("QQ 音乐封面上传未返回地址".to_string());
        }
        Ok(normalize_qq_url(url))
    }

    pub async fn update_playlist(
        &self,
        disstid: u64,
        name: &str,
        description: &str,
        cover_data_url: Option<&str>,
    ) -> Result<Option<String>, String> {
        if disstid == 0 {
            return Err("无效的 QQ 音乐歌单 ID".to_string());
        }
        if !self.has_auth_key().await {
            return Err("请先登录 QQ 音乐".to_string());
        }
        let trimmed_name = name.trim();
        if trimmed_name.is_empty() {
            return Err("歌单名称不能为空".to_string());
        }
        if trimmed_name.chars().count() > 20 {
            return Err("QQ 音乐歌单名称不能超过 20 个字符".to_string());
        }
        let trimmed_desc = description.trim();
        if trimmed_desc.chars().count() > 2000 {
            return Err("歌单简介不能超过 2000 个字符".to_string());
        }
        let ctx = self.auth_context().await;
        let info = self.fetch_playlist_edit_meta(&ctx, disstid).await?;
        let dirid = parse_u64_any(info.get("dirid"))
            .filter(|&v| v > 0)
            .ok_or_else(|| "该 QQ 音乐歌单不支持编辑".to_string())?;
        if (201..=206).contains(&dirid) {
            return Err("该 QQ 音乐歌单不支持编辑".to_string());
        }
        if !ctx.euin.is_empty() {
            let info_euin = info
                .get("encrypt_uin")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !info_euin.is_empty() && info_euin != ctx.euin {
                return Err("只能编辑自己的 QQ 音乐歌单".to_string());
            }
        }

        let existing_pic = info
            .get("picurl")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let existing_pic2 = info
            .get("picurl2")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let tags = {
            let from_tag = info
                .get("tag")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|t| {
                            t.get("id")
                                .or_else(|| t.get("tagid"))
                                .and_then(|v| parse_u64_any(Some(v)))
                        })
                        .map(|id| id.to_string())
                        .collect::<Vec<_>>()
                })
                .filter(|list| !list.is_empty());
            from_tag
                .or_else(|| {
                    info.get("vec_tagid")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| parse_u64_any(Some(v)))
                                .map(|id| id.to_string())
                                .collect::<Vec<_>>()
                        })
                })
                .unwrap_or_default()
                .join(",")
        };
        let dir_show = if parse_i64_any(info.get("dir_show")) == 2 {
            2
        } else {
            1
        };

        let uploaded_cover = match cover_data_url.map(str::trim).filter(|s| !s.is_empty()) {
            Some(data_url) => Some(self.upload_playlist_cover(&ctx, data_url).await?),
            None => None,
        };
        let new_pic = uploaded_cover
            .clone()
            .unwrap_or_else(|| existing_pic.clone());

        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musicasset.PlaylistBaseWrite",
                "method": "EditPlaylist",
                "param": {
                    "dirId": dirid,
                    "mask": 95,
                    "dirNewName": trimmed_name,
                    "dirNewDesc": trimmed_desc,
                    "dirNewPicUrl": new_pic,
                    "dirNewPicUrl2": existing_pic2,
                    "dirNewtaglist": tags,
                    "dirShow": dir_show
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        if code != 0 {
            let msg = json
                .pointer("/req_0/data/msg")
                .or_else(|| json.pointer("/req_0/message"))
                .and_then(Value::as_str)
                .unwrap_or("操作失败，请检查 QQ 音乐登录状态");
            return Err(format!("QQ 音乐编辑歌单失败 (code={code}): {msg}"));
        }
        Ok(uploaded_cover)
    }

    async fn fetch_playlist_song_pairs(
        &self,
        ctx: &QqAuthContext,
        disstid: u64,
    ) -> Result<Vec<(u64, i64)>, String> {
        let query = vec![
            ("type", "1".to_string()),
            ("json", "1".to_string()),
            ("utf8", "1".to_string()),
            ("onlysong", "0".to_string()),
            ("new_format", "1".to_string()),
            ("disstid", disstid.to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("g_tk", ctx.g_tk.to_string()),
        ];
        let json = self
            .c_get(
                "https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg",
                &query,
            )
            .await?;
        let songs = json
            .pointer("/cdlist/0/songlist")
            .and_then(Value::as_array)
            .ok_or_else(|| "读取 QQ 音乐歌单歌曲列表失败".to_string())?;
        let mut pairs = Vec::with_capacity(songs.len());
        for song in songs {
            let Some(id) = parse_u64_any(song.get("id")).filter(|&v| v > 0) else {
                return Err("QQ 音乐歌单包含无法识别的歌曲条目".to_string());
            };
            let raw_type = song
                .get("type")
                .and_then(Value::as_i64)
                .unwrap_or_else(|| parse_i64_any(song.get("type")));
            // Playlist read APIs expose ordinary songs as type 1 while write APIs
            // expect 0 (other song types pass through unchanged).
            let song_type = if raw_type == 1 { 0 } else { raw_type };
            pairs.push((id, song_type));
        }
        Ok(pairs)
    }

    pub async fn reorder_playlist(
        &self,
        disstid: u64,
        ordered_song_ids: &[u64],
    ) -> Result<(), String> {
        if disstid == 0 {
            return Err("无效的 QQ 音乐歌单 ID".to_string());
        }
        if !self.has_auth_key().await {
            return Err("请先登录 QQ 音乐".to_string());
        }
        if ordered_song_ids.is_empty() {
            return Err("歌单为空，无法排序".to_string());
        }
        let ctx = self.auth_context().await;
        let info = self.fetch_playlist_edit_meta(&ctx, disstid).await?;
        let dirid = parse_u64_any(info.get("dirid"))
            .filter(|&v| v > 0)
            .ok_or_else(|| "该 QQ 音乐歌单不支持调整顺序".to_string())?;
        if !ctx.euin.is_empty() {
            let info_euin = info
                .get("encrypt_uin")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !info_euin.is_empty() && info_euin != ctx.euin {
                return Err("只能调整自己的 QQ 音乐歌单歌曲顺序".to_string());
            }
        }
        let mut available = self.fetch_playlist_song_pairs(&ctx, disstid).await?;
        if available.len() != ordered_song_ids.len() {
            return Err("歌单歌曲列表已变化，请刷新后重试".to_string());
        }
        let mut pairs = Vec::with_capacity(ordered_song_ids.len());
        for song_id in ordered_song_ids {
            let Some(pos) = available.iter().position(|(id, _)| id == song_id) else {
                return Err("歌单歌曲列表已变化，请刷新后重试".to_string());
            };
            let (id, song_type) = available.remove(pos);
            pairs.push(json!({ "songId": id, "songType": song_type }));
        }
        if !available.is_empty() {
            return Err("歌单歌曲列表已变化，请刷新后重试".to_string());
        }
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musicasset.PlaylistDetailWrite",
                "method": "SeqSonglist",
                "param": {
                    "dirId": dirid,
                    "tid": disstid,
                    "v_songPair": pairs
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        let ret_code = json
            .pointer("/req_0/data/retCode")
            .and_then(Value::as_i64);
        if code != 0 || ret_code.map(|v| v != 0).unwrap_or(false) {
            let msg = json
                .pointer("/req_0/data/msg")
                .or_else(|| json.pointer("/req_0/message"))
                .and_then(Value::as_str)
                .unwrap_or("操作失败，请检查 QQ 音乐登录状态");
            return Err(format!("QQ 音乐歌单排序失败 (code={code}): {msg}"));
        }
        Ok(())
    }

    pub async fn delete_playlist(&self, disstid: u64) -> Result<(), String> {
        if disstid == 0 {
            return Err("无效的 QQ 音乐歌单 ID".to_string());
        }
        if !self.has_auth_key().await {
            return Err("请先登录 QQ 音乐".to_string());
        }
        let ctx = self.auth_context().await;
        let info = self.fetch_playlist_edit_meta(&ctx, disstid).await?;
        let dirid = parse_u64_any(info.get("dirid"))
            .filter(|&v| v > 0)
            .ok_or_else(|| "该 QQ 音乐歌单不支持删除".to_string())?;
        if (201..=206).contains(&dirid) {
            return Err("该 QQ 音乐歌单不支持删除".to_string());
        }
        if !ctx.euin.is_empty() {
            let info_euin = info
                .get("encrypt_uin")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !info_euin.is_empty() && info_euin != ctx.euin {
                return Err("只能删除自己的 QQ 音乐歌单".to_string());
            }
        }
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musicasset.PlaylistBaseWrite",
                "method": "DelPlaylist",
                "param": { "dirId": dirid }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        if code != 0 {
            let msg = json
                .pointer("/req_0/data/msg")
                .or_else(|| json.pointer("/req_0/message"))
                .and_then(Value::as_str)
                .unwrap_or("操作失败，请检查 QQ 音乐登录状态");
            return Err(format!("QQ 音乐删除歌单失败 (code={code}): {msg}"));
        }
        Ok(())
    }

    pub async fn remove_playlist_track(
        &self,
        disstid: u64,
        song_id: u64,
    ) -> Result<(), String> {
        if disstid == 0 || song_id == 0 {
            return Err("无效的 QQ 音乐歌单或歌曲 ID".to_string());
        }
        if !self.has_auth_key().await {
            return Err("请先登录 QQ 音乐".to_string());
        }
        let ctx = self.auth_context().await;
        let info = self.fetch_playlist_edit_meta(&ctx, disstid).await?;
        let dirid = parse_u64_any(info.get("dirid"))
            .filter(|&v| v > 0)
            .ok_or_else(|| "该 QQ 音乐歌单不支持移除歌曲".to_string())?;
        if (201..=206).contains(&dirid) {
            return Err("该 QQ 音乐歌单不支持移除歌曲".to_string());
        }
        if !ctx.euin.is_empty() {
            let info_euin = info
                .get("encrypt_uin")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !info_euin.is_empty() && info_euin != ctx.euin {
                return Err("只能从自己的 QQ 音乐歌单移除歌曲".to_string());
            }
        }
        let mut pairs = self.fetch_playlist_song_pairs(&ctx, disstid).await?;
        let Some(pos) = pairs.iter().position(|(id, _)| *id == song_id) else {
            return Err("歌曲不在该 QQ 音乐歌单中".to_string());
        };
        let (_, song_type) = pairs.remove(pos);
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musicasset.PlaylistDetailWrite",
                "method": "DelSonglist",
                "param": {
                    "dirId": dirid,
                    "v_songInfo": [{
                        "songType": song_type,
                        "songId": song_id
                    }]
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        let ret_code = json
            .pointer("/req_0/data/retCode")
            .and_then(Value::as_i64);
        let removed = parse_u64_any(json.pointer("/req_0/data/result/dirId")).unwrap_or(0);
        if code != 0 || ret_code.map(|v| v != 0).unwrap_or(false) || removed == 0 {
            let msg = json
                .pointer("/req_0/data/msg")
                .or_else(|| json.pointer("/req_0/message"))
                .and_then(Value::as_str)
                .unwrap_or("操作失败，请检查 QQ 音乐登录状态");
            return Err(format!(
                "QQ 音乐从歌单移除歌曲失败 (code={code}): {msg}"
            ));
        }
        Ok(())
    }

    pub async fn like_song(&self, song_id: u64, song_mid: &str, like: bool) -> Result<(), String> {
        if !self.has_auth_key().await {
            return Err("请先登录 QQ 音乐".to_string());
        }
        let ctx = self.auth_context().await;
        let method = if like { "AddSonglist" } else { "DelSonglist" };
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musicasset.PlaylistDetailWrite",
                "method": method,
                "param": {
                    "dirId": 201,
                    "v_songInfo": [{
                        "songType": 0,
                        "songId": song_id,
                        "mid": song_mid
                    }]
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let code = json
            .pointer("/req_0/code")
            .and_then(Value::as_i64)
            .unwrap_or(-1);
        if code != 0 {
            let msg = json
                .pointer("/req_0/data/msg")
                .or_else(|| json.pointer("/req_0/message"))
                .and_then(Value::as_str)
                .unwrap_or("操作失败，请检查 QQ 音乐登录状态");
            return Err(format!("QQ 音乐收藏操作失败 (code={code}): {msg}"));
        }
        Ok(())
    }

    async fn qq_signed_request(&self, payload: &Value) -> Result<Value, String> {
        let body = serde_json::to_string(payload).map_err(|e| e.to_string())?;
        let sign = zzc_sign(&body);
        let resp = self
            .http
            .post(format!("{QQ_MUSICS_URL}?sign={sign}"))
            .header(USER_AGENT, QQ_MOBILE_USER_AGENT)
            .header(REFERER, QQ_REFERER)
            .header(ORIGIN, QQ_ORIGIN)
            .header(CONTENT_TYPE, "application/json")
            .body(body)
            .send()
            .await
            .map_err(|e| format!("QQ 音乐搜索请求失败: {e}"))?;
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取 QQ 音乐搜索响应失败: {e}"))?;
        parse_json_or_jsonp(&text)
    }

    fn signed_search_payload(
        query: &str,
        per_page: u32,
        page_num: u32,
        include_facets: bool,
    ) -> Value {
        let searchid = qq_searchid_digits();
        let mut payload = json!({
            "comm": qq_mobile_comm(),
            "req": qq_mobile_search_block(0, per_page, page_num, query, &searchid),
        });
        if include_facets {
            payload["req_1"] = qq_mobile_search_block(1, 16, 1, query, &searchid);
            payload["req_2"] = qq_mobile_search_block(2, 20, 1, query, &searchid);
            // Playlists are not served by DoSearchForQQMusicMobile (code 2000),
            // but the desktop method's playlist bucket is accepted on the signed
            // gateway and stays open when the anonymous desktop search is
            // throttled.
            payload["req_3"] = qq_desktop_search_block(3, 20, 1, query);
        }
        payload
    }

    /// Signed QQ Music mobile search (`musics.fcg` with `zzc` sign). Unlike the
    /// anonymous desktop/web endpoint — which QQ rate-limits per IP with code
    /// 2001 / filtered empty pages for songs, artists and albums — the signed
    /// app request stays usable; playlists still ride along in `req_3`.
    async fn search_mobile(
        &self,
        query: &str,
        per_page: u32,
        page_num: u32,
        include_facets: bool,
    ) -> Result<SearchResult, String> {
        let keys: &[&str] = if include_facets {
            &["req", "req_1", "req_2", "req_3"]
        } else {
            &["req"]
        };
        let mut json = Value::Null;
        for attempt in 0..QQ_MOBILE_SEARCH_ATTEMPTS {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(
                    QQ_MOBILE_SEARCH_RETRY_DELAY_MS * attempt as u64,
                ))
                .await;
            }
            let payload = Self::signed_search_payload(query, per_page, page_num, include_facets);
            let Ok(next) = self.qq_signed_request(&payload).await else {
                continue;
            };
            json = next;
            let top_ok = json.get("code").and_then(Value::as_i64).unwrap_or(0) == 0;
            let blocks_ok = keys.iter().all(|key| {
                json.get(*key)
                    .and_then(|block| block.get("code"))
                    .and_then(Value::as_i64)
                    == Some(0)
            });
            if top_ok && blocks_ok {
                break;
            }
        }

        let songs_ok = json.get("code").and_then(Value::as_i64).unwrap_or(-1) == 0
            && json
                .get("req")
                .and_then(|block| block.get("code"))
                .and_then(Value::as_i64)
                == Some(0);
        if !songs_ok {
            return Err("QQ 音乐搜索暂不可用".to_string());
        }

        let songs = json
            .pointer("/req/data/body/item_song")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(parse_qq_track).collect::<Vec<_>>())
            .unwrap_or_default();
        let total_songs = json
            .pointer("/req/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(songs.len() as u64);

        let artists = if include_facets {
            json.pointer("/req_1/data/body/singer")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(parse_qq_artist_summary)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let total_artists = json
            .pointer("/req_1/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(artists.len() as u64);

        let albums = if include_facets {
            json.pointer("/req_2/data/body/item_album")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(parse_qq_album_summary)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let total_albums = json
            .pointer("/req_2/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(albums.len() as u64);

        let mut playlists = if include_facets {
            json.pointer("/req_3/data/body/songlist/list")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(parse_qq_search_playlist)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let mut total_playlists = json
            .pointer("/req_3/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(playlists.len() as u64);
        if include_facets
            && json
                .get("req_3")
                .and_then(|block| block.get("code"))
                .and_then(Value::as_i64)
                != Some(0)
        {
            let (fallback_playlists, fallback_total) = self.qq_desktop_playlists(query).await;
            playlists = fallback_playlists;
            total_playlists = fallback_total;
        }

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

    async fn qq_desktop_playlists(&self, query: &str) -> (Vec<PlaylistSummary>, u64) {
        let payload = json!({
            "comm": { "ct": "19", "cv": "1859", "uin": "0" },
            "playlists": qq_desktop_search_block(3, 20, 1, query),
        });
        for attempt in 0..=QQ_SEARCH_RETRY_ATTEMPTS {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(
                    QQ_SEARCH_RETRY_DELAY_MS * attempt as u64,
                ))
                .await;
            }
            let Ok(json) = self.qq_search_request(&payload).await else {
                continue;
            };
            if json
                .get("playlists")
                .map(|block| qq_search_block_failed(block))
                .unwrap_or(true)
            {
                continue;
            }
            let playlists = json
                .pointer("/playlists/data/body/songlist/list")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(parse_qq_search_playlist)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let total = json
                .pointer("/playlists/data/meta/sum")
                .and_then(|v| parse_u64_any(Some(v)))
                .unwrap_or(playlists.len() as u64);
            return (playlists, total);
        }
        (Vec::new(), 0)
    }

    async fn qq_search_request(&self, payload: &Value) -> Result<Value, String> {
        let data_param = serde_json::to_string(payload).map_err(|e| e.to_string())?;
        let resp = self
            .http
            .get(QQ_MUSICU_URL)
            .header(REFERER, QQ_REFERER)
            .header(ORIGIN, QQ_ORIGIN)
            .query(&[("data", data_param)])
            .send()
            .await
            .map_err(|e| format!("QQ 音乐搜索请求失败: {e}"))?;
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取 QQ 音乐搜索响应失败: {e}"))?;
        parse_json_or_jsonp(&text)
    }

    pub async fn search(
        &self,
        keyword: &str,
        limit: u32,
        offset: u32,
    ) -> Result<SearchResult, String> {
        let trimmed = keyword.trim();
        if trimmed.is_empty() {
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

        let per_page = limit.clamp(10, 60);
        let page_num = (offset / per_page) + 1;

        // Primary: signed mobile app search (`musics.fcg`). The anonymous desktop
        // endpoint is IP rate-limited by QQ and answers songs/artists/albums with
        // code 2001 or filtered empty pages while playlists still succeed, which
        // left the search page showing only playlists or nothing at all.
        if let Ok(result) = self
            .search_mobile(trimmed, per_page, page_num, offset == 0)
            .await
        {
            return Ok(result);
        }

        // Fallback: anonymous desktop endpoint (kept as a safety net). It filters
        // requests that carry an expired auth comm or `remoteplace`/`searchid`/
        // tiny page sizes; use the official anonymous comm and the GET `data=`
        // form with `grp: 1`; `num_per_page` must be >= 10.
        let search_block = |search_type: u32, num_per_page: u32, page: u32| {
            qq_desktop_search_block(search_type, num_per_page, page, trimmed)
        };

        let mut payload = json!({
            "comm": { "ct": "19", "cv": "1859", "uin": "0" },
            "songs": search_block(0, per_page, page_num)
        });

        if offset == 0 {
            payload["artists"] = search_block(1, 16, 1);
            payload["albums"] = search_block(2, 20, 1);
            payload["playlists"] = search_block(3, 20, 1);
        }

        let mut json = self.qq_search_request(&payload).await?;

        // QQ answers anonymous search with per-block risk-control rejections
        // (code 2001 / filtered empty page). Retry only the rejected blocks with
        // a short backoff and merge any that recover, so a transient rejection
        // never silently strips songs/artists/albums from the page.
        for attempt in 0..QQ_SEARCH_RETRY_ATTEMPTS {
            let failed: Vec<&str> = QQ_SEARCH_BLOCK_KEYS
                .iter()
                .copied()
                .filter(|key| payload.get(*key).is_some())
                .filter(|key| {
                    json.get(*key)
                        .map(qq_search_block_failed)
                        .unwrap_or(true)
                })
                .collect();
            if failed.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(
                QQ_SEARCH_RETRY_DELAY_MS * (attempt as u64 + 1),
            ))
            .await;
            let mut retry_payload = json!({ "comm": payload["comm"].clone() });
            for key in &failed {
                if let Some(block) = payload.get(*key) {
                    retry_payload[*key] = block.clone();
                }
            }
            if let Ok(retry_json) = self.qq_search_request(&retry_payload).await {
                for key in &failed {
                    if let Some(block) = retry_json.get(*key) {
                        if !qq_search_block_failed(block) {
                            json[*key] = block.clone();
                        }
                    }
                }
            }
        }

        // Songs are the primary result set: when they are still throttled after
        // retries, surface an explicit error (the Search page shows it with a
        // retry button) instead of silently rendering only playlists or nothing.
        if payload.get("songs").is_some()
            && json
                .get("songs")
                .map(qq_search_block_failed)
                .unwrap_or(true)
        {
            let code = json.get("songs").map(qq_search_block_code).unwrap_or(-1);
            return Err(if code == 0 || code == 2001 {
                "QQ 音乐搜索触发限流，请稍后重试".to_string()
            } else {
                format!("QQ 音乐搜索失败 (code={code})，请稍后重试")
            });
        }

        let song_body = json.pointer("/songs/data/body/song");
        let songs = song_body
            .and_then(|s| s.get("list"))
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(parse_qq_track).collect::<Vec<_>>())
            .unwrap_or_default();
        let total_songs = json
            .pointer("/songs/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(songs.len() as u64);

        let artists = if offset == 0 {
            json.pointer("/artists/data/body/singer/list")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(parse_qq_artist_summary)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let total_artists = json
            .pointer("/artists/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(artists.len() as u64);

        let albums = if offset == 0 {
            json.pointer("/albums/data/body/album/list")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(parse_qq_album_summary)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let total_albums = json
            .pointer("/albums/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(albums.len() as u64);

        let playlists = if offset == 0 {
            json.pointer("/playlists/data/body/songlist/list")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(parse_qq_search_playlist)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let total_playlists = json
            .pointer("/playlists/data/meta/sum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(playlists.len() as u64);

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

    pub async fn search_suggest(&self, keyword: &str) -> Result<SearchSuggestResult, String> {
        let trimmed = keyword.trim();
        if trimmed.is_empty() {
            return Ok(SearchSuggestResult::default());
        }

        let query = vec![
            ("is_xml", "0".to_string()),
            ("format", "json".to_string()),
            ("key", trimmed.to_string()),
            ("platform", "yqq.json".to_string()),
            ("inCharset", "utf8".to_string()),
            ("outCharset", "utf-8".to_string()),
        ];

        let json = self
            .c_get("https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg", &query)
            .await?;

        let mut out = SearchSuggestResult::default();
        let mut kw_seen: HashSet<String> = HashSet::new();

        if let Some(items) = json
            .pointer("/data/singer/itemlist")
            .and_then(Value::as_array)
        {
            for item in items.iter().take(4) {
                let mid = item
                    .get("mid")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if mid.is_empty() || name.is_empty() {
                    continue;
                }
                let id = parse_u64_any(item.get("id"))
                    .filter(|&v| v > 0)
                    .unwrap_or_else(|| stable_qq_id(&mid));
                let pic = normalize_qq_url(
                    item.get("pic").and_then(Value::as_str).unwrap_or(""),
                );
                let pic_url = if pic.is_empty() {
                    qq_singer_cover_url(&mid)
                } else {
                    pic
                };
                if kw_seen.insert(name.to_lowercase()) {
                    out.keywords.push(name.clone());
                }
                out.artists.push(SearchSuggestArtist {
                    id,
                    name,
                    pic_url,
                    source: Some("qq".to_string()),
                    mid: Some(mid),
                });
            }
        }

        if let Some(items) = json
            .pointer("/data/album/itemlist")
            .and_then(Value::as_array)
        {
            for item in items.iter().take(4) {
                let mid = item
                    .get("mid")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if mid.is_empty() || name.is_empty() {
                    continue;
                }
                let id = parse_u64_any(item.get("id"))
                    .filter(|&v| v > 0)
                    .unwrap_or_else(|| stable_qq_id(&mid));
                let pic = normalize_qq_url(
                    item.get("pic").and_then(Value::as_str).unwrap_or(""),
                );
                let pic_url = if pic.is_empty() {
                    qq_album_cover_url(&mid)
                } else {
                    pic
                };
                out.albums.push(SearchSuggestAlbum {
                    id,
                    name,
                    artist_name: item
                        .get("singer")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    pic_url,
                    source: Some("qq".to_string()),
                    mid: Some(mid),
                });
            }
        }

        if let Some(items) = json
            .pointer("/data/song/itemlist")
            .and_then(Value::as_array)
        {
            for item in items.iter().take(6) {
                let mid = item
                    .get("mid")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if mid.is_empty() || name.is_empty() {
                    continue;
                }
                let id = parse_u64_any(item.get("id"))
                    .filter(|&v| v > 0)
                    .unwrap_or_else(|| stable_qq_id(&mid));
                let artist_name = item
                    .get("singer")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if kw_seen.insert(name.to_lowercase()) && out.keywords.len() < 6 {
                    out.keywords.push(name.clone());
                }
                let track = Track {
                    id,
                    name: name.clone(),
                    artists: if artist_name.is_empty() {
                        Vec::new()
                    } else {
                        vec![ArtistBrief {
                            id: 0,
                            name: artist_name.clone(),
                            mid: None,
                        }]
                    },
                    album: AlbumBrief {
                        id: 0,
                        name: String::new(),
                        pic_url: String::new(),
                        mid: None,
                    },
                    duration_ms: 0,
                    fee: 0,
                    reason: None,
                    source: "qq".to_string(),
                    source_id: Some(mid.clone()),
                    catalog_id: None,
                    media_mid: Some(mid.clone()),
                    local_path: None,
                    file_format: String::new(),
                    bit_depth: 0,
                    sample_rate: 0,
                    size_bytes: 0,
                    origin: None,
                };
                out.songs.push(SearchSuggestSong {
                    id,
                    name,
                    artist_name,
                    album_name: String::new(),
                    pic_url: String::new(),
                    track: Some(track),
                    source: Some("qq".to_string()),
                    mid: Some(mid),
                });
            }
        }

        Ok(out)
    }

    pub async fn song_url(
        &self,
        song_id: u64,
        song_mid: &str,
        media_mid: Option<&str>,
        level: &str,
    ) -> Result<SongUrlData, String> {
        let mid = song_mid.trim();
        if mid.is_empty() {
            return Err("缺少 QQ 音乐歌曲标识 (songmid)".to_string());
        }
        let media = media_mid
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(mid);

        let ctx = self.auth_context().await;
        let candidates = quality_candidates(level);

        // Build a single batched `CgiGetVkey` request across the ordered quality fallback chain.
        let mut filenames: Vec<String> = Vec::with_capacity(candidates.len());
        let mut songmids: Vec<String> = Vec::with_capacity(candidates.len());
        let mut songtypes: Vec<u32> = Vec::with_capacity(candidates.len());
        for cand in candidates {
            filenames.push(format!("{}{}.{}", cand.prefix, media, cand.ext));
            songmids.push(mid.to_string());
            songtypes.push(0);
        }

        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "vkey.GetVkeyServer",
                "method": "CgiGetVkey",
                "param": {
                    "guid": ctx.guid,
                    "songmid": songmids,
                    "songtype": songtypes,
                    "filename": filenames,
                    "uin": ctx.uin_str,
                    "loginflag": 1,
                    "platform": "20"
                }
            }
        });

        let json = self.musicu_post(payload).await?;
        let data = json.pointer("/req_0/data");
        let sip = data
            .and_then(|d| d.get("sip"))
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .find(|s| s.starts_with("https://"))
                    .or_else(|| arr.iter().filter_map(Value::as_str).find(|s| !s.is_empty()))
            })
            .unwrap_or(QQ_FALLBACK_CDN);
        let sip = if sip.starts_with("http://") {
            format!("https://{}", &sip[7..])
        } else {
            sip.to_string()
        };

        if let Some(infos) = data
            .and_then(|d| d.get("midurlinfo"))
            .and_then(Value::as_array)
        {
            for (idx, info) in infos.iter().enumerate() {
                let purl = info
                    .get("purl")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if purl.is_empty() {
                    continue;
                }
                let full_url = if purl.starts_with("http://") || purl.starts_with("https://") {
                    purl.to_string()
                } else {
                    format!("{sip}{purl}")
                };
                let cand = candidates.get(idx).copied().unwrap_or(candidates[0]);
                let filename_returned = info
                    .get("filename")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let actual_ext = detect_ext_from_filename(filename_returned, cand.ext);
                let is_trial = purl.contains("RS02")
                    || filename_returned.starts_with("RS02")
                    || info.get("subcode").and_then(Value::as_i64) == Some(104003);
                return Ok(SongUrlData {
                    id: song_id,
                    url: Some(full_url),
                    br: cand.bitrate,
                    size: 0,
                    file_type: actual_ext.to_string(),
                    level: cand.level_name.to_string(),
                    is_trial,
                });
            }
        }

        // Fallback: ask CgiGetVkey without explicit filename so QQ returns its default stream (e.g. C400).
        let fallback_payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "vkey.GetVkeyServer",
                "method": "CgiGetVkey",
                "param": {
                    "guid": ctx.guid,
                    "songmid": [mid],
                    "songtype": [0],
                    "uin": ctx.uin_str,
                    "loginflag": 1,
                    "platform": "20"
                }
            }
        });
        let fb_json = self.musicu_post(fallback_payload).await?;
        let fb_data = fb_json.pointer("/req_0/data");
        let fb_sip = fb_data
            .and_then(|d| d.get("sip"))
            .and_then(Value::as_array)
            .and_then(|arr| arr.iter().filter_map(Value::as_str).find(|s| !s.is_empty()))
            .unwrap_or(QQ_FALLBACK_CDN);
        let fb_sip = if fb_sip.starts_with("http://") {
            format!("https://{}", &fb_sip[7..])
        } else {
            fb_sip.to_string()
        };
        if let Some(info) = fb_data
            .and_then(|d| d.get("midurlinfo"))
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
        {
            let purl = info
                .get("purl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !purl.is_empty() {
                let full_url = if purl.starts_with("http://") || purl.starts_with("https://") {
                    purl.to_string()
                } else {
                    format!("{fb_sip}{purl}")
                };
                let filename_returned = info
                    .get("filename")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let ext = detect_ext_from_filename(filename_returned, "m4a");
                return Ok(SongUrlData {
                    id: song_id,
                    url: Some(full_url),
                    br: 128_000,
                    size: 0,
                    file_type: ext.to_string(),
                    level: "standard".to_string(),
                    is_trial: false,
                });
            }
        }

        Ok(SongUrlData {
            id: song_id,
            url: None,
            br: 0,
            size: 0,
            file_type: String::new(),
            level: level.to_string(),
            is_trial: false,
        })
    }

    pub async fn lyric(&self, song_id: u64, song_mid: &str) -> Result<LyricData, String> {
        let mid = song_mid.trim();
        let ctx = self.auth_context().await;

        let mut lrc = String::new();
        let mut tlyric = String::new();
        let mut qrc = String::new();
        let mut romalrc = String::new();

        // Primary: `GetPlayLyricInfo` with QRC + trans + roma (returns hex-encrypted QRC or base64 LRC).
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musichallSong.PlayLyricInfo",
                "method": "GetPlayLyricInfo",
                "param": {
                    "songMID": mid,
                    "songID": song_id,
                    "qrc": 1,
                    "trans": 1,
                    "roma": 1,
                    "lrc_t": 0,
                    "qrc_t": 0,
                    "trans_t": 0,
                    "roma_t": 0,
                    "crypt": 1
                }
            }
        });

        if let Ok(json) = self.musicu_post(payload).await {
            if let Some(data) = json.pointer("/req_0/data") {
                let raw_lyric = data.get("lyric").and_then(Value::as_str).unwrap_or("").trim();
                let raw_trans = data.get("trans").and_then(Value::as_str).unwrap_or("").trim();
                let raw_roma = data.get("roma").and_then(Value::as_str).unwrap_or("").trim();

                if !raw_lyric.is_empty() {
                    if looks_like_hex_qrc(raw_lyric) {
                        qrc = raw_lyric.to_string();
                    } else {
                        let decoded = decode_maybe_base64(raw_lyric);
                        if decoded.contains("<QrcInfos") || decoded.contains("<Lyric_1") {
                            qrc = decoded;
                        } else {
                            lrc = decoded;
                        }
                    }
                }
                if !raw_trans.is_empty() {
                    if looks_like_hex_qrc(raw_trans) {
                        // Frontend `lyrics.ts` decrypts hex QRC or LRC transparently when needed;
                        // mark with `eqrc:` prefix so it knows to decrypt translation too.
                        tlyric = format!("eqrc:{raw_trans}");
                    } else {
                        tlyric = decode_maybe_base64(raw_trans);
                    }
                }
                if !raw_roma.is_empty() {
                    if looks_like_hex_qrc(raw_roma) {
                        romalrc = format!("eqrc:{raw_roma}");
                    } else {
                        romalrc = decode_maybe_base64(raw_roma);
                    }
                }
            }
        }

        // Fallback to classic base64 LRC endpoint when QRC/LRC is missing.
        if lrc.is_empty() && qrc.is_empty() && !mid.is_empty() {
            let query = vec![
                ("songmid", mid.to_string()),
                ("format", "json".to_string()),
                ("inCharset", "utf8".to_string()),
                ("outCharset", "utf-8".to_string()),
                ("nobase64", "0".to_string()),
                ("g_tk", ctx.g_tk.to_string()),
            ];
            if let Ok(json) = self
                .c_get(
                    "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg",
                    &query,
                )
                .await
            {
                if let Some(raw) = json.get("lyric").and_then(Value::as_str) {
                    lrc = decode_maybe_base64(raw);
                }
                if tlyric.is_empty() {
                    if let Some(raw) = json.get("trans").and_then(Value::as_str) {
                        tlyric = decode_maybe_base64(raw);
                    }
                }
            }
        }

        Ok(LyricData {
            lrc,
            tlyric,
            yrc: String::new(),
            ytlrc: String::new(),
            romalrc,
            qrc,
            ttml: String::new(),
        })
    }

    pub async fn album_detail(&self, album_mid: &str) -> Result<AlbumDetail, String> {
        let mid = album_mid.trim();
        if mid.is_empty() {
            return Err("缺少 QQ 音乐专辑标识 (albummid)".to_string());
        }
        let ctx = self.auth_context().await;

        let payload = json!({
            "comm": self.build_comm(&ctx),
            "albumInfo": {
                "module": "music.musichallAlbum.AlbumInfoServer",
                "method": "GetAlbumDetail",
                "param": {
                    "albumMid": mid
                }
            },
            "albumSongs": {
                "module": "music.musichallAlbum.AlbumSongList",
                "method": "GetAlbumSongList",
                "param": {
                    "albumMid": mid,
                    "begin": 0,
                    "num": 200,
                    "order": 2
                }
            }
        });

        let json = self.musicu_post(payload).await?;
        let basic = json.pointer("/albumInfo/data/basicInfo");
        let company = json
            .pointer("/albumInfo/data/company/name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let singer_list = json
            .pointer("/albumInfo/data/singer/singerList")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(parse_qq_artist_brief).collect::<Vec<_>>())
            .unwrap_or_default();

        let album_id = basic
            .and_then(|b| parse_u64_any(b.get("albumID")))
            .filter(|&v| v > 0)
            .unwrap_or_else(|| stable_qq_id(mid));
        let album_name = basic
            .and_then(|b| b.get("albumName").and_then(Value::as_str))
            .unwrap_or("")
            .to_string();
        let description = strip_html_entities(
            basic
                .and_then(|b| b.get("desc").and_then(Value::as_str))
                .unwrap_or(""),
        );
        let publish_time = parse_qq_date_ms(
            basic
                .and_then(|b| b.get("publishDate").and_then(Value::as_str))
                .unwrap_or(""),
        );
        let pic_url = qq_album_cover_url(mid);

        let mut tracks = json
            .pointer("/albumSongs/data/songList")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| {
                        let song_obj = entry.get("songInfo").unwrap_or(entry);
                        let mut tr = parse_qq_track(song_obj)?;
                        if tr.album.pic_url.is_empty() {
                            tr.album.pic_url = pic_url.clone();
                        }
                        if tr.album.mid.is_none() {
                            tr.album.mid = Some(mid.to_string());
                        }
                        if tr.album.name.is_empty() {
                            tr.album.name = album_name.clone();
                        }
                        Some(tr)
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        // Fallback to classic album info endpoint if musicu returned empty tracks.
        if tracks.is_empty() && album_name.is_empty() {
            let query = vec![
                ("albummid", mid.to_string()),
                ("format", "json".to_string()),
                ("inCharset", "utf8".to_string()),
                ("outCharset", "utf-8".to_string()),
            ];
            if let Ok(fb) = self
                .c_get(
                    "https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg",
                    &query,
                )
                .await
            {
                if let Some(d) = fb.get("data") {
                    let fb_name = d
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let fb_id = parse_u64_any(d.get("id"))
                        .filter(|&v| v > 0)
                        .unwrap_or(album_id);
                    let fb_artists = d
                        .get("singername")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(|n| {
                            vec![ArtistBrief {
                                id: parse_u64_any(d.get("singerid")).unwrap_or(0),
                                name: n.to_string(),
                                mid: d
                                    .get("singermid")
                                    .and_then(Value::as_str)
                                    .map(|s| s.to_string()),
                            }]
                        })
                        .unwrap_or_default();
                    tracks = d
                        .get("list")
                        .and_then(Value::as_array)
                        .map(|arr| arr.iter().filter_map(parse_qq_track).collect())
                        .unwrap_or_default();
                    return Ok(AlbumDetail {
                        id: fb_id,
                        name: fb_name,
                        pic_url,
                        artists: fb_artists,
                        publish_time: parse_qq_date_ms(
                            d.get("aDate").and_then(Value::as_str).unwrap_or(""),
                        ),
                        company: d
                            .get("company")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        description: strip_html_entities(
                            d.get("desc").and_then(Value::as_str).unwrap_or(""),
                        ),
                        tracks,
                        source: Some("qq".to_string()),
                        mid: Some(mid.to_string()),
                    });
                }
            }
        }

        let artists = if !singer_list.is_empty() {
            singer_list
        } else {
            tracks
                .first()
                .map(|t| t.artists.clone())
                .unwrap_or_default()
        };

        Ok(AlbumDetail {
            id: album_id,
            name: album_name,
            pic_url,
            artists,
            publish_time,
            company,
            description,
            tracks,
            source: Some("qq".to_string()),
            mid: Some(mid.to_string()),
        })
    }

    pub async fn artist_detail(&self, singer_mid: &str) -> Result<ArtistDetail, String> {
        let mid = singer_mid.trim();
        if mid.is_empty() {
            return Err("缺少 QQ 音乐歌手标识 (singermid)".to_string());
        }
        let ctx = self.auth_context().await;

        let payload = json!({
            "comm": self.build_comm(&ctx),
            "info": {
                "module": "music.musichallSinger.SingerInfoInter",
                "method": "GetSingerDetail",
                "param": {
                    "singer_mids": [mid],
                    "pic": 1,
                    "group_singer": 1,
                    "wiki_singer": 1,
                    "ex_singer": 1
                }
            },
            "songs": {
                "module": "music.musichallSong.SongListInter",
                "method": "GetSingerSongList",
                "param": {
                    "singerMid": mid,
                    "begin": 0,
                    "num": 50,
                    "order": 1
                }
            }
        });

        let json = self.musicu_post(payload).await?;
        let singer = json
            .pointer("/info/data/singer_list")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first());

        let basic = singer.and_then(|s| s.get("basic_info"));
        let ex_info = singer.and_then(|s| s.get("ex_info"));
        let pic_obj = singer.and_then(|s| s.get("pic"));

        let id = basic
            .and_then(|b| parse_u64_any(b.get("singer_id")))
            .filter(|&v| v > 0)
            .unwrap_or_else(|| stable_qq_id(mid));
        let name = basic
            .and_then(|b| b.get("name").and_then(Value::as_str))
            .unwrap_or("")
            .to_string();
        let pic_url = pic_obj
            .and_then(|p| p.get("pic").and_then(Value::as_str))
            .map(normalize_qq_url)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| qq_singer_cover_url(mid));
        let brief_desc = strip_html_entities(
            ex_info
                .and_then(|e| e.get("desc").and_then(Value::as_str))
                .unwrap_or(""),
        );

        let hot_songs = json
            .pointer("/songs/data/songList")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| parse_qq_track(entry.get("songInfo").unwrap_or(entry)))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        let music_size = json
            .pointer("/songs/data/totalNum")
            .and_then(|v| parse_u64_any(Some(v)))
            .unwrap_or(hot_songs.len() as u64);

        let aliases: Vec<String> = ex_info
            .and_then(|e| e.get("foreign_name").and_then(Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != name)
            .map(|s| vec![s.to_string()])
            .unwrap_or_default();

        Ok(ArtistDetail {
            id,
            name,
            aliases,
            pic_url,
            brief_desc,
            music_size,
            album_size: 0,
            hot_songs,
            source: Some("qq".to_string()),
            mid: Some(mid.to_string()),
        })
    }

    pub async fn artist_albums(
        &self,
        singer_mid: &str,
        offset: u32,
        limit: u32,
    ) -> Result<ArtistAlbumsPage, String> {
        let mid = singer_mid.trim();
        if mid.is_empty() {
            return Ok(ArtistAlbumsPage {
                total: 0,
                albums: Vec::new(),
                has_more: false,
            });
        }
        let ctx = self.auth_context().await;
        let num = limit.clamp(1, 50);

        let payload = json!({
            "comm": self.build_comm(&ctx),
            "req_0": {
                "module": "music.musichallAlbum.AlbumListServer",
                "method": "GetAlbumList",
                "param": {
                    "singerMid": mid,
                    "order": 0,
                    "begin": offset,
                    "num": num,
                    "songNumTag": 0,
                    "singerID": 0
                }
            }
        });

        let json = self.musicu_post(payload).await?;
        let data = json.pointer("/req_0/data");
        let total = data
            .and_then(|d| parse_u64_any(d.get("total")))
            .unwrap_or(0);
        let albums = data
            .and_then(|d| d.get("albumList"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(parse_qq_album_summary)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let has_more = (offset as u64 + albums.len() as u64) < total && !albums.is_empty();

        Ok(ArtistAlbumsPage {
            total,
            albums,
            has_more,
        })
    }

    pub async fn artist_songs(&self, singer_mid: &str) -> Result<Vec<Track>, String> {
        let mid = singer_mid.trim();
        if mid.is_empty() {
            return Ok(Vec::new());
        }
        let ctx = self.auth_context().await;
        let payload = json!({
            "comm": self.build_comm(&ctx),
            "songs": {
                "module": "music.musichallSong.SongListInter",
                "method": "GetSingerSongList",
                "param": {
                    "singerMid": mid,
                    "begin": 0,
                    "num": 100,
                    "order": 1
                }
            }
        });
        let json = self.musicu_post(payload).await?;
        let tracks = json
            .pointer("/songs/data/songList")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| parse_qq_track(entry.get("songInfo").unwrap_or(entry)))
                    .collect()
            })
            .unwrap_or_default();
        Ok(tracks)
    }
}

#[derive(Debug, Clone)]
struct QqAuthContext {
    uin_str: String,
    uin_num: u64,
    euin: String,
    authst: String,
    g_tk: u32,
    guid: String,
    login_type: String,
}

impl QqAuthContext {
    fn userid_param(&self) -> String {
        if !self.euin.is_empty() {
            self.euin.clone()
        } else if self.uin_num > 0 {
            self.uin_num.to_string()
        } else {
            self.uin_str.clone()
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct QualityCandidate {
    prefix: &'static str,
    ext: &'static str,
    bitrate: u64,
    level_name: &'static str,
}

const CAND_HIRES: QualityCandidate = QualityCandidate {
    prefix: "RS01",
    ext: "flac",
    bitrate: 1_920_000,
    level_name: "hires",
};
const CAND_FLAC: QualityCandidate = QualityCandidate {
    prefix: "F000",
    ext: "flac",
    bitrate: 999_000,
    level_name: "lossless",
};
const CAND_MP3_320: QualityCandidate = QualityCandidate {
    prefix: "M800",
    ext: "mp3",
    bitrate: 320_000,
    level_name: "exhigh",
};
const CAND_MP3_128: QualityCandidate = QualityCandidate {
    prefix: "M500",
    ext: "mp3",
    bitrate: 128_000,
    level_name: "standard",
};
const CAND_AAC_96: QualityCandidate = QualityCandidate {
    prefix: "C400",
    ext: "m4a",
    bitrate: 96_000,
    level_name: "standard",
};

fn quality_candidates(level: &str) -> &'static [QualityCandidate] {
    match level {
        "hires" => &[CAND_HIRES, CAND_FLAC, CAND_MP3_320, CAND_MP3_128, CAND_AAC_96],
        "lossless" => &[CAND_FLAC, CAND_MP3_320, CAND_MP3_128, CAND_AAC_96],
        "exhigh" => &[CAND_MP3_320, CAND_MP3_128, CAND_AAC_96],
        _ => &[CAND_MP3_128, CAND_AAC_96],
    }
}

fn detect_ext_from_filename<'a>(filename: &str, fallback: &'a str) -> &'a str {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".flac") {
        "flac"
    } else if lower.ends_with(".mp3") {
        "mp3"
    } else if lower.ends_with(".m4a") {
        "m4a"
    } else if lower.ends_with(".ogg") {
        "ogg"
    } else if lower.ends_with(".wav") {
        "wav"
    } else {
        fallback
    }
}

pub fn has_qq_auth_cookies(cookies: &HashMap<String, String>) -> bool {
    let has_key = cookies
        .get("qqmusic_key")
        .or_else(|| cookies.get("qm_keyst"))
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_user = cookies
        .get("uin")
        .or_else(|| cookies.get("wxuin"))
        .or_else(|| cookies.get("euin"))
        .or_else(|| cookies.get("p_uin"))
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    has_key && has_user
}

fn extract_auth_context(cookies: &HashMap<String, String>, guid: &str) -> QqAuthContext {
    let raw_uin = cookies
        .get("uin")
        .or_else(|| cookies.get("p_uin"))
        .or_else(|| cookies.get("wxuin"))
        .map(String::as_str)
        .unwrap_or("0");
    let clean_uin = clean_uin_string(raw_uin);
    let uin_num = clean_uin.parse::<u64>().unwrap_or(0);
    let euin = cookies
        .get("euin")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let authst = cookies
        .get("qqmusic_key")
        .or_else(|| cookies.get("qm_keyst"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let gtk_key = cookies
        .get("qm_keyst")
        .or_else(|| cookies.get("qqmusic_key"))
        .or_else(|| cookies.get("p_skey"))
        .or_else(|| cookies.get("skey"))
        .map(String::as_str)
        .unwrap_or("");
    let g_tk = compute_gtk(gtk_key);
    let login_type = cookies
        .get("login_type")
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| {
            if cookies.contains_key("wxuin") || authst.starts_with("W_X_") {
                "1".to_string()
            } else {
                "2".to_string()
            }
        });

    QqAuthContext {
        uin_str: if clean_uin.is_empty() {
            "0".to_string()
        } else {
            clean_uin
        },
        uin_num,
        euin,
        authst,
        g_tk,
        guid: guid.to_string(),
        login_type,
    }
}

pub fn clean_uin_string(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('o')
        .or_else(|| trimmed.strip_prefix('O'))
        .unwrap_or(trimmed);
    let no_leading_zeros = stripped.trim_start_matches('0');
    if no_leading_zeros.is_empty() {
        if stripped.chars().all(|c| c.is_ascii_digit()) && !stripped.is_empty() {
            "0".to_string()
        } else {
            trimmed.to_string()
        }
    } else {
        no_leading_zeros.to_string()
    }
}

pub fn compute_gtk(key: &str) -> u32 {
    let mut hash: u32 = 5381;
    for b in key.bytes() {
        hash = hash.wrapping_add(hash << 5).wrapping_add(b as u32);
    }
    hash & 0x7fff_ffff
}

fn generate_guid() -> String {
    use rand::Rng as _;
    let mut rng = rand::thread_rng();
    let val: u64 = rng.gen_range(1_000_000_000..9_999_999_999);
    val.to_string()
}

/// Deterministic 53-bit positive integer ID fallback for JS-safe number compatibility.
pub fn stable_qq_id(key: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in key.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    // Keep within JS safe integer (53 bits) and non-zero.
    let safe = hash & ((1u64 << 52) - 1);
    if safe == 0 {
        1
    } else {
        safe
    }
}

pub fn qq_album_cover_url(album_mid: &str) -> String {
    let mid = album_mid.trim();
    if mid.is_empty() {
        String::new()
    } else {
        format!("https://y.gtimg.cn/music/photo_new/T002R500x500M000{mid}.jpg")
    }
}

pub fn qq_singer_cover_url(singer_mid: &str) -> String {
    let mid = singer_mid.trim();
    if mid.is_empty() {
        String::new()
    } else {
        format!("https://y.gtimg.cn/music/photo_new/T001R500x500M000{mid}.jpg")
    }
}

fn normalize_qq_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(rest) = trimmed.strip_prefix("//") {
        format!("https://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    }
}

fn parse_json_or_jsonp(raw: &str) -> Result<Value, String> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Ok(v);
    }
    // Strip JSONP wrapper like `callback({...})` if QQ ignores `format=json`.
    if let (Some(start), Some(end)) = (trimmed.find('('), trimmed.rfind(')')) {
        if end > start + 1 {
            let inner = &trimmed[start + 1..end];
            if let Ok(v) = serde_json::from_str::<Value>(inner) {
                return Ok(v);
            }
        }
    }
    Err("解析 QQ 音乐接口响应失败".to_string())
}

fn qq_desktop_search_block(search_type: u32, num_per_page: u32, page: u32, query: &str) -> Value {
    json!({
        "module": "music.search.SearchCgiService",
        "method": "DoSearchForQQMusicDesktop",
        "param": {
            "query": query,
            "search_type": search_type,
            "page_num": page,
            "num_per_page": num_per_page,
            "grp": 1
        }
    })
}

fn qq_mobile_comm() -> Value {
    json!({
        "ct": "11",
        "cv": "14090508",
        "v": "14090508",
        "tmeAppID": "qqmusic",
        "phonetype": "EBG-AN10",
        "deviceScore": "553.47",
        "devicelevel": "50",
        "newdevicelevel": "20",
        "rom": "HuaWei/EMOTION/EmotionUI_14.2.0",
        "os_ver": "12",
        "OpenUDID": "0",
        "OpenUDID2": "0",
        "QIMEI36": "0",
        "udid": "0",
        "chid": "0",
        "aid": "0",
        "oaid": "0",
        "taid": "0",
        "tid": "0",
        "wid": "0",
        "uid": "0",
        "sid": "0",
        "modeSwitch": "6",
        "teenMode": "0",
        "ui_mode": "2",
        "nettype": "1020",
        "v4ip": ""
    })
}

fn qq_mobile_search_block(
    search_type: u32,
    num_per_page: u32,
    page: u32,
    query: &str,
    searchid: &str,
) -> Value {
    json!({
        "module": "music.search.SearchCgiService",
        "method": "DoSearchForQQMusicMobile",
        "param": {
            "search_type": search_type,
            "searchid": searchid,
            "query": query,
            "page_num": page,
            "num_per_page": num_per_page,
            "highlight": 0,
            "nqc_flag": 0,
            "multi_zhida": 0,
            "cat": 2,
            "grp": 1,
            "sin": 0,
            "sem": 0
        }
    })
}

fn qq_searchid_digits() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}", nanos % 1_000_000_000_000)
}

/// Minimal SHA-1 (hex) for QQ Music's `zzc` request signature.
fn sha1_hex(data: &[u8]) -> String {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for (i, word) in w.iter_mut().take(16).enumerate() {
            let base = i * 4;
            *word = u32::from_be_bytes([
                chunk[base],
                chunk[base + 1],
                chunk[base + 2],
                chunk[base + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h[0], h[1], h[2], h[3], h[4]);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

/// QQ Music's signed-request digest (`musics.fcg?sign=zzc...`).
fn zzc_sign(body: &str) -> String {
    const PART_1_INDEXES: [usize; 8] = [23, 14, 6, 36, 16, 40, 7, 19];
    const PART_2_INDEXES: [usize; 8] = [16, 1, 32, 12, 19, 27, 8, 5];
    const SCRAMBLE_VALUES: [u8; 20] = [
        89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121,
        179,
    ];
    let hash = sha1_hex(body.as_bytes());
    let bytes = hash.as_bytes();
    let part1: String = PART_1_INDEXES
        .iter()
        .filter_map(|&i| bytes.get(i).map(|&b| b as char))
        .collect();
    let part2: String = PART_2_INDEXES
        .iter()
        .filter_map(|&i| bytes.get(i).map(|&b| b as char))
        .collect();
    let scrambled: Vec<u8> = SCRAMBLE_VALUES
        .iter()
        .enumerate()
        .map(|(i, &value)| {
            let byte = u8::from_str_radix(&hash[i * 2..i * 2 + 2], 16).unwrap_or(0);
            value ^ byte
        })
        .collect();
    let b64: String = BASE64_STANDARD
        .encode(&scrambled)
        .chars()
        .filter(|c| !matches!(c, '/' | '+' | '='))
        .collect();
    format!("zzc{part1}{b64}{part2}").to_lowercase()
}

fn qq_search_block_code(block: &Value) -> i64 {
    block.get("code").and_then(Value::as_i64).unwrap_or(0)
}

/// True when a `DoSearchForQQMusicDesktop` sub-request was rejected by QQ's risk
/// control instead of returning a real result set: either a non-zero business
/// code (2001 = anonymous IP rate limit), or code 0 with a negative `is_filter`
/// and no rows (the "fake empty" page QQ serves while throttling). A genuine
/// no-match search comes back with code 0 and `is_filter: 0`.
fn qq_search_block_failed(block: &Value) -> bool {
    if qq_search_block_code(block) != 0 {
        return true;
    }
    let is_filter = block
        .pointer("/data/meta/is_filter")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    if is_filter >= 0 {
        return false;
    }
    let has_rows = block
        .pointer("/data/body")
        .and_then(Value::as_object)
        .map(|body| {
            body.values().any(|entry| {
                entry
                    .get("list")
                    .and_then(Value::as_array)
                    .map(|list| !list.is_empty())
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);
    !has_rows
}

fn parse_u64_any(v: Option<&Value>) -> Option<u64> {
    let v = v?;
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    if let Some(n) = v.as_i64() {
        return (n >= 0).then_some(n as u64);
    }
    v.as_str().and_then(|s| s.trim().parse::<u64>().ok())
}

fn parse_i64_any(v: Option<&Value>) -> i64 {
    let Some(v) = v else { return 0 };
    if let Some(n) = v.as_i64() {
        return n;
    }
    v.as_str()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(0)
}

fn extract_first_number(s: &str) -> u64 {
    let mut digits = String::new();
    for ch in s.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if !digits.is_empty() {
            break;
        }
    }
    digits.parse::<u64>().unwrap_or(0)
}

fn parse_qq_date_ms(date: &str) -> i64 {
    let trimmed = date.trim();
    let parts: Vec<&str> = trimmed.split('-').collect();
    if parts.len() != 3 {
        return 0;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        parts[0].parse::<i64>(),
        parts[1].parse::<i64>(),
        parts[2].parse::<i64>(),
    ) else {
        return 0;
    };
    if year < 1900 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return 0;
    }
    // Approximate UTC epoch ms using Gregorian days calculation (Howard Hinnant algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    days * 86_400_000
}

fn strip_html_entities(raw: &str) -> String {
    raw.replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .trim()
        .to_string()
}

fn looks_like_hex_qrc(s: &str) -> bool {
    s.len() >= 32 && s.len() % 2 == 0 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn decode_maybe_base64(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with('[') || trimmed.starts_with('<') {
        return trimmed.to_string();
    }
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if let Ok(bytes) = BASE64_STANDARD.decode(&compact) {
        if let Ok(text) = String::from_utf8(bytes) {
            return text;
        }
    }
    trimmed.to_string()
}

fn parse_qq_artist_brief(v: &Value) -> Option<ArtistBrief> {
    let name = v
        .get("name")
        .or_else(|| v.get("singerName"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }
    let mid = v
        .get("mid")
        .or_else(|| v.get("singerMid"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let id = parse_u64_any(v.get("id").or_else(|| v.get("singerID")))
        .filter(|&n| n > 0)
        .unwrap_or_else(|| mid.as_deref().map(stable_qq_id).unwrap_or(0));
    Some(ArtistBrief { id, name, mid })
}

fn parse_qq_track(v: &Value) -> Option<Track> {
    let song_mid = v
        .get("mid")
        .or_else(|| v.get("songmid"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if song_mid.is_empty() {
        return None;
    }
    let name = v
        .get("name")
        .or_else(|| v.get("title"))
        .or_else(|| v.get("songname"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if name.is_empty() {
        return None;
    }

    let id = parse_u64_any(v.get("id").or_else(|| v.get("songid")))
        .filter(|&n| n > 0)
        .unwrap_or_else(|| stable_qq_id(&song_mid));

    let media_mid = v
        .pointer("/file/media_mid")
        .or_else(|| v.get("strMediaMid"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| song_mid.clone());

    let artists = v
        .get("singer")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_qq_artist_brief).collect::<Vec<_>>())
        .unwrap_or_default();

    let (album_id, album_name, album_mid) = if let Some(alb) = v.get("album").and_then(Value::as_object) {
        let a_mid = alb
            .get("mid")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let a_name = alb
            .get("name")
            .or_else(|| alb.get("title"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let a_id = parse_u64_any(alb.get("id"))
            .filter(|&n| n > 0)
            .unwrap_or_else(|| a_mid.as_deref().map(stable_qq_id).unwrap_or(0));
        (a_id, a_name, a_mid)
    } else {
        let a_mid = v
            .get("albummid")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let a_name = v
            .get("albumname")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let a_id = parse_u64_any(v.get("albumid"))
            .filter(|&n| n > 0)
            .unwrap_or_else(|| a_mid.as_deref().map(stable_qq_id).unwrap_or(0));
        (a_id, a_name, a_mid)
    };

    let pic_url = album_mid
        .as_deref()
        .map(qq_album_cover_url)
        .unwrap_or_default();

    let duration_sec = parse_u64_any(v.get("interval")).unwrap_or(0);
    let pay_play = parse_i64_any(v.pointer("/pay/pay_play").or_else(|| v.pointer("/pay/payplay")));
    let fee = if pay_play > 0 { 1 } else { 0 };

    Some(Track {
        id,
        name,
        artists,
        album: AlbumBrief {
            id: album_id,
            name: album_name,
            pic_url,
            mid: album_mid,
        },
        duration_ms: duration_sec * 1000,
        fee,
        reason: None,
        source: "qq".to_string(),
        source_id: Some(song_mid),
        catalog_id: None,
        media_mid: Some(media_mid),
        local_path: None,
        file_format: String::new(),
        bit_depth: 0,
        sample_rate: 0,
        size_bytes: 0,
        origin: None,
    })
}

fn parse_qq_artist_summary(v: &Value) -> Option<ArtistSummary> {
    let mid = v
        .get("singerMID")
        .or_else(|| v.get("singerMid"))
        .or_else(|| v.get("mid"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    let name = v
        .get("singerName")
        .or_else(|| v.get("name"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    if mid.is_empty() || name.is_empty() {
        return None;
    }
    let id = parse_u64_any(v.get("singerID").or_else(|| v.get("id")))
        .filter(|&n| n > 0)
        .unwrap_or_else(|| stable_qq_id(&mid));
    let pic = normalize_qq_url(
        v.get("singerPic")
            .or_else(|| v.get("pic"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    Some(ArtistSummary {
        id,
        name,
        pic_url: if pic.is_empty() {
            qq_singer_cover_url(&mid)
        } else {
            pic
        },
        aliases: Vec::new(),
        album_size: parse_u64_any(v.get("albumNum")).unwrap_or(0),
        music_size: parse_u64_any(v.get("songNum")).unwrap_or(0),
        source: Some("qq".to_string()),
        mid: Some(mid),
    })
}

fn parse_qq_album_summary(v: &Value) -> Option<AlbumSummary> {
    let mid = v
        .get("albumMID")
        .or_else(|| v.get("albumMid"))
        .or_else(|| v.get("albummid"))
        .or_else(|| v.get("mid"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    let name = v
        .get("albumName")
        .or_else(|| v.get("name"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    if mid.is_empty() || name.is_empty() {
        return None;
    }
    let id = parse_u64_any(v.get("albumID").or_else(|| v.get("id")))
        .filter(|&n| n > 0)
        .unwrap_or_else(|| stable_qq_id(&mid));
    let pic = normalize_qq_url(
        v.get("albumPic")
            .or_else(|| v.get("pic"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let artist_name = v
        .get("singerName")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(String::from)
        .or_else(|| {
            v.get("singer_list")
                .or_else(|| v.get("singers"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|s| {
                            s.get("name")
                                .or_else(|| s.get("singer_name"))
                                .and_then(Value::as_str)
                        })
                        .collect::<Vec<_>>()
                        .join(" / ")
                })
        })
        .unwrap_or_default();

    let publish_str = v
        .get("publicTime")
        .or_else(|| v.get("publishDate"))
        .or_else(|| v.get("publish_date"))
        .and_then(Value::as_str)
        .unwrap_or("");

    Some(AlbumSummary {
        id,
        name,
        pic_url: if pic.is_empty() {
            qq_album_cover_url(&mid)
        } else {
            pic
        },
        publish_time: parse_qq_date_ms(publish_str),
        size: parse_u64_any(
            v.get("song_count")
                .or_else(|| v.get("song_num"))
                .or_else(|| v.get("totalNum")),
        )
        .unwrap_or(0),
        artist_name,
        source: Some("qq".to_string()),
        mid: Some(mid),
    })
}

fn parse_qq_search_playlist(v: &Value) -> Option<PlaylistSummary> {
    let id = parse_u64_any(v.get("dissid")).filter(|&n| n > 0)?;
    let name = strip_html_entities(v.get("dissname").and_then(Value::as_str).unwrap_or(""));
    if name.is_empty() {
        return None;
    }
    Some(PlaylistSummary {
        id,
        name,
        cover_img_url: normalize_qq_url(
            v.get("imgurl").and_then(Value::as_str).unwrap_or(""),
        ),
        track_count: parse_u64_any(v.get("song_count")).unwrap_or(0),
        play_count: parse_u64_any(v.get("listennum")).unwrap_or(0),
        creator_id: parse_u64_any(v.pointer("/creator/qq")).unwrap_or(0),
        creator_name: v
            .pointer("/creator/name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        subscribed: false,
        description: v
            .get("introduction")
            .and_then(Value::as_str)
            .map(strip_html_entities),
        special_type: 0,
        create_time: 0,
        update_time: 0,
        stable_update_time: 0,
        source: Some("qq".to_string()),
        mid: None,
    })
}

fn parse_cdlist_entry(cd: &Value, disstid: u64) -> PlaylistDetail {
    let tracks = cd
        .get("songlist")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_qq_track).collect::<Vec<_>>())
        .unwrap_or_default();
    let track_count = parse_u64_any(cd.get("songnum")).unwrap_or(tracks.len() as u64);
    let dirid = cd.get("dirid").and_then(Value::as_i64).unwrap_or(0);
    PlaylistDetail {
        id: disstid,
        name: strip_html_entities(cd.get("dissname").and_then(Value::as_str).unwrap_or("")),
        cover_img_url: normalize_qq_url(
            cd.get("logo").and_then(Value::as_str).unwrap_or(""),
        ),
        description: strip_html_entities(cd.get("desc").and_then(Value::as_str).unwrap_or("")),
        creator_id: parse_u64_any(cd.get("uin")).unwrap_or(0),
        creator_name: cd
            .get("nickname")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        creator_avatar: normalize_qq_url(
            cd.get("headurl").and_then(Value::as_str).unwrap_or(""),
        ),
        track_count,
        play_count: parse_u64_any(cd.get("visitnum")).unwrap_or(0),
        subscribed: false,
        favorited: None,
        special_type: if dirid == 201 { 5 } else { 0 },
        update_time: parse_u64_any(cd.get("ctime")).unwrap_or(0) * 1000,
        tracks,
        source: Some("qq".to_string()),
        mid: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_uin_and_computes_gtk() {
        assert_eq!(clean_uin_string("o012345678"), "12345678");
        assert_eq!(clean_uin_string("O000999"), "999");
        assert_eq!(clean_uin_string("10001"), "10001");
        assert_eq!(compute_gtk(""), 5381);
        assert_eq!(compute_gtk("testkey"), compute_gtk("testkey"));
        assert!(compute_gtk("Q_H_L_5abc123") <= 0x7fff_ffff);
    }

    #[test]
    fn parses_qq_track_both_formats() {
        let new_fmt = json!({
            "id": 97773,
            "mid": "0039MnYb0qxYhV",
            "name": "晴天",
            "interval": 269,
            "file": { "media_mid": "0039MnYb0qxYhV" },
            "singer": [{ "id": 4558, "mid": "0025NhlN2yWrP4", "name": "周杰伦" }],
            "album": { "id": 8220, "mid": "000MkMni19ClKG", "name": "叶惠美" },
            "pay": { "pay_play": 1 }
        });
        let tr = parse_qq_track(&new_fmt).expect("should parse new format");
        assert_eq!(tr.id, 97773);
        assert_eq!(tr.source, "qq");
        assert_eq!(tr.source_id.as_deref(), Some("0039MnYb0qxYhV"));
        assert_eq!(tr.media_mid.as_deref(), Some("0039MnYb0qxYhV"));
        assert_eq!(tr.duration_ms, 269_000);
        assert_eq!(tr.fee, 1);
        assert_eq!(tr.album.mid.as_deref(), Some("000MkMni19ClKG"));
        assert!(tr.album.pic_url.contains("000MkMni19ClKG"));

        let legacy_fmt = json!({
            "songid": 97773,
            "songmid": "0039MnYb0qxYhV",
            "strMediaMid": "0039MnYb0qxYhV",
            "songname": "晴天",
            "interval": 269,
            "albummid": "000MkMni19ClKG",
            "albumname": "叶惠美",
            "albumid": 8220,
            "singer": [{ "id": 4558, "mid": "0025NhlN2yWrP4", "name": "周杰伦" }]
        });
        let tr2 = parse_qq_track(&legacy_fmt).expect("should parse legacy format");
        assert_eq!(tr2.name, "晴天");
        assert_eq!(tr2.album.name, "叶惠美");
    }

    #[test]
    fn parses_qq_date_to_ms() {
        assert_eq!(parse_qq_date_ms("2003-07-31"), 1_059_609_600_000);
        assert_eq!(parse_qq_date_ms("invalid"), 0);
    }

    #[test]
    fn computes_sha1_and_zzc_signature() {
        assert_eq!(
            sha1_hex(b"abc"),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            zzc_sign("abc"),
            "zzc163db6e8l6noj1uu5ylcp8kabaw6rnxos4b998e04e"
        );
        assert_eq!(
            zzc_sign(r#"{"comm":{"ct":"11"},"req":{"method":"DoSearchForQQMusicMobile"}}"#),
            "zzcbaf3b320bnkzfpizfopjjkwdzywskvas9wb8cf2627"
        );
    }

    #[test]
    fn parses_mobile_album_summary() {
        let item = json!({
            "id": 87495226,
            "albummid": "0041WVfh2vtlJE",
            "name": "太阳之子",
            "pic": "http://y.gtimg.cn/music/photo_new/T002R180x180M0000041WVfh2vtlJE_1.jpg",
            "singer": "周杰伦",
            "singer_list": [{ "id": 4558, "mid": "", "name": "周杰伦" }],
            "publish_date": "2026-03-25",
            "song_num": 13
        });
        let album = parse_qq_album_summary(&item).expect("mobile album should parse");
        assert_eq!(album.id, 87495226);
        assert_eq!(album.mid.as_deref(), Some("0041WVfh2vtlJE"));
        assert_eq!(album.name, "太阳之子");
        assert_eq!(album.artist_name, "周杰伦");
        assert_eq!(album.size, 13);
        assert!(album.publish_time > 0);
    }

    #[test]
    fn detects_risk_controlled_search_blocks() {
        let throttled = json!({
            "code": 2001,
            "data": {
                "body": { "song": { "list": [] } },
                "meta": { "is_filter": -12, "sum": 0 }
            }
        });
        assert!(qq_search_block_failed(&throttled));

        let fake_empty = json!({
            "code": 0,
            "data": {
                "body": { "song": { "list": [] } },
                "meta": { "is_filter": -2, "sum": 0 }
            }
        });
        assert!(qq_search_block_failed(&fake_empty));

        let genuine_empty = json!({
            "code": 0,
            "data": {
                "body": { "song": { "list": [] } },
                "meta": { "is_filter": 0, "sum": 0 }
            }
        });
        assert!(!qq_search_block_failed(&genuine_empty));

        let ok = json!({
            "code": 0,
            "data": {
                "body": { "song": { "list": [{ "id": 1 }] } },
                "meta": { "is_filter": -2, "sum": 10 }
            }
        });
        assert!(!qq_search_block_failed(&ok));
    }

    #[test]
    fn checks_auth_cookie_presence() {
        let mut m = HashMap::new();
        assert!(!has_qq_auth_cookies(&m));
        m.insert("uin".to_string(), "o123456".to_string());
        assert!(!has_qq_auth_cookies(&m));
        m.insert("qqmusic_key".to_string(), "Q_H_L_xxx".to_string());
        assert!(has_qq_auth_cookies(&m));
    }
}
