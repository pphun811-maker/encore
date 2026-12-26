use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use num_bigint::BigUint;
use rand::Rng;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT_LANGUAGE, CONTENT_TYPE, COOKIE, REFERER, USER_AGENT};
use serde_json::{json, Map, Value};

use crate::ncm::models::Track;
use crate::ncm::{
    CLIENT_APPVER, CLIENT_CHANNEL, CLIENT_OS, CLIENT_OSVER, DESKTOP_UA,
};

pub const UPLOAD_ENDPOINTS: &[&str] = &[
    "https://clientlog3.music.163.com/api/clientlog/encrypt/upload?multiupload=true",
    "https://interface3.music.163.com/api/clientlog/encrypt/upload?multiupload=true",
    "https://music.163.com/api/clientlog/encrypt/upload?multiupload=true",
];

const NCBL_MAGIC: &[u8; 4] = b"NCBL";
const NCBL_VERSION: u32 = 3;
const HEADER_FIXED_LEN: usize = 70;
const META_BLOCK_TYPE: u16 = 0x4343;
const DEFAULT_MAX_FRAME: usize = 0x8000;
const ZSTD_MAX_RAW_BLOCK: usize = 131_072;

const RSA_E: u32 = 65_537;
const RSA_N_HEX: &str = "fd90bd466ff9bc8a3fec2fbcf263b90d5c564879fa5d7aab89b31c1d5cb4139d";

const CHACHA20_SIGMA: [u32; 4] = [0x6170_7865, 0x3320_646e, 0x7962_2d32, 0x6b20_6574];

const NCBL_REFERER: &str = "https://music.163.com/di";

#[derive(Debug, Clone)]
pub struct PlayMetadata {
    pub bitrate_bps_or_kbps: Option<u64>,
    pub bitrate_level: Option<String>,
    pub vip_type: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct NcblPacket {
    pub file_name: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct UploadOutcome {
    pub code: i64,
    pub accepted: bool,
    pub file_name: String,
    pub endpoint: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct EncodedMetaAndCookie {
    pub meta_json: String,
    pub cookie_header: String,
}

pub fn generate_file_name() -> String {
    let mut rng = rand::thread_rng();
    let pid = 10_000u32 + (rng.gen::<u32>() % 90_000u32);
    let rand_val = rng.gen::<u32>().max(1);
    format!("op_{pid}_0_{rand_val}")
}

pub fn generate_wnmcid() -> String {
    let mut rng = rand::thread_rng();
    let prefix: u32 = rng.gen();
    let now_ms = current_unix_ms();
    format!("{:06x}.{now_ms}.01.0", prefix & 0xff_ffff)
}

pub fn generate_ntes_nuid() -> String {
    let mut rng = rand::thread_rng();
    let bytes: [u8; 16] = rng.gen();
    hex::encode(bytes)
}

pub fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn current_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn normalize_source(source: &str) -> &'static str {
    match source {
        "album" => "album",
        "artist" => "artist",
        "fm" | "userfm" => "fm",
        _ => "list",
    }
}

pub fn normalize_end_reason(reason: &str) -> &'static str {
    match reason {
        "playend" => "playend",
        _ => "interrupt",
    }
}

pub fn resolve_source_and_id(track: &Track, source: &str, source_id: u64) -> (&'static str, String) {
    let norm = normalize_source(source);
    let resolved_id = match norm {
        "album" => {
            if source_id > 0 {
                source_id.to_string()
            } else if track.album.id > 0 {
                track.album.id.to_string()
            } else {
                track.id.to_string()
            }
        }
        _ => {
            if source_id > 0 {
                source_id.to_string()
            } else {
                track.id.to_string()
            }
        }
    };
    (norm, resolved_id)
}

fn normalize_bitrate_kbps(raw: u64) -> u64 {
    if raw > 10_000 {
        raw / 1_000
    } else {
        raw
    }
}

fn normalize_bitrate_level(level: &str) -> Option<String> {
    let lower = level.trim().to_ascii_lowercase();
    match lower.as_str() {
        "standard" | "higher" | "exhigh" | "lossless" | "hires" => Some(lower),
        _ => None,
    }
}

fn resolved_total_seconds(track: &Track, total_seconds: u64) -> u64 {
    if total_seconds > 0 {
        total_seconds
    } else if track.duration_ms > 0 {
        track.duration_ms.div_ceil(1_000).max(1)
    } else {
        0
    }
}

fn build_common_play_json(
    track: &Track,
    source: &str,
    source_id: u64,
    total_seconds: u64,
    meta: &PlayMetadata,
) -> Map<String, Value> {
    let (norm_source, norm_source_id) = resolve_source_and_id(track, source, source_id);
    let resource_time = resolved_total_seconds(track, total_seconds);

    let mut obj = Map::new();
    obj.insert("mode".to_string(), json!("circulation"));
    obj.insert("download".to_string(), json!(0));
    obj.insert("alg".to_string(), json!(""));
    obj.insert("status".to_string(), json!("front"));
    obj.insert("id".to_string(), json!(track.id.to_string()));
    obj.insert("type".to_string(), json!("song"));
    obj.insert("is_listentogether".to_string(), json!(0));
    obj.insert("is_heart".to_string(), json!(0));
    obj.insert("resource_ratio".to_string(), json!(""));
    obj.insert("resource_time".to_string(), json!(resource_time));
    obj.insert("musiceffect_id".to_string(), json!(""));
    obj.insert("file".to_string(), json!(4));
    obj.insert("rightSource".to_string(), json!(0));
    obj.insert("libra_abt".to_string(), json!(""));
    obj.insert("channel".to_string(), json!(CLIENT_CHANNEL));
    obj.insert("curStartChannel".to_string(), json!(""));
    obj.insert("source".to_string(), json!(norm_source));
    obj.insert("sourceId".to_string(), json!(norm_source_id));
    obj.insert("sourcetype".to_string(), json!("track"));

    if let Some(br) = meta.bitrate_bps_or_kbps.filter(|&v| v > 0) {
        obj.insert("bitrate".to_string(), json!(normalize_bitrate_kbps(br)));
    }
    if let Some(level) = meta
        .bitrate_level
        .as_deref()
        .and_then(normalize_bitrate_level)
    {
        obj.insert("bitrate_level".to_string(), json!(level));
    }
    if matches!(track.fee, 0 | 1 | 4 | 8) {
        obj.insert("fee".to_string(), json!(track.fee));
    }
    if let Some(vip) = meta.vip_type {
        obj.insert("vipType".to_string(), json!(vip.to_string()));
    }

    obj
}

pub fn build_plv_payload(
    track: &Track,
    source: &str,
    source_id: u64,
    total_seconds: u64,
    meta: &PlayMetadata,
) -> Value {
    let mut obj = build_common_play_json(track, source, source_id, total_seconds, meta);
    obj.insert("app_mode".to_string(), json!(2));
    Value::Object(obj)
}

pub fn build_pld_payload(
    track: &Track,
    played_seconds: u64,
    total_seconds: u64,
    source: &str,
    source_id: u64,
    end_reason: &str,
    meta: &PlayMetadata,
) -> Value {
    let resource_time = resolved_total_seconds(track, total_seconds);
    let clamped_played = if resource_time > 0 {
        played_seconds.min(resource_time)
    } else {
        played_seconds
    };
    let end = normalize_end_reason(end_reason);

    let mut obj = build_common_play_json(track, source, source_id, resource_time, meta);
    obj.insert("app_mode".to_string(), json!(1));
    obj.insert("time".to_string(), json!(clamped_played));
    obj.insert("realtime".to_string(), json!(clamped_played));
    obj.insert("end".to_string(), json!(end));
    Value::Object(obj)
}

pub fn format_record(unix_sec: u64, event: &str, payload: &Value) -> Vec<u8> {
    let json_str = serde_json::to_string(payload).expect("serializable NCBL payload");
    format!("{unix_sec}\x01{event}\x01{json_str}").into_bytes()
}

fn non_empty_cookie(cookies: &HashMap<String, String>, key: &str, default: &str) -> String {
    cookies
        .get(key)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(default)
        .to_string()
}

fn sanitize_cookie_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for &b in value.as_bytes() {
        if b <= 0x20 || b == 0x7f || b == b';' || b >= 0x80 {
            const HEX: &[u8; 16] = b"0123456789ABCDEF";
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        } else {
            out.push(b as char);
        }
    }
    out
}

pub fn build_meta_and_cookie(
    cookies: &HashMap<String, String>,
    music_u: &str,
    device_id: &str,
    fallback_wnmcid: &str,
    fallback_ntes_nuid: &str,
) -> EncodedMetaAndCookie {
    let entries: [(&str, String); 17] = [
        ("JSESSIONID-WYYY", non_empty_cookie(cookies, "JSESSIONID-WYYY", "")),
        ("MUSIC_U", music_u.to_string()),
        ("NMTID", non_empty_cookie(cookies, "NMTID", "")),
        ("WEVNSM", non_empty_cookie(cookies, "WEVNSM", "1.0.0")),
        ("WNMCID", non_empty_cookie(cookies, "WNMCID", fallback_wnmcid)),
        ("__csrf", non_empty_cookie(cookies, "__csrf", "")),
        ("_iuqxldmzr_", non_empty_cookie(cookies, "_iuqxldmzr_", "33")),
        ("_ntes_nnid", non_empty_cookie(cookies, "_ntes_nnid", ",")),
        ("_ntes_nuid", non_empty_cookie(cookies, "_ntes_nuid", fallback_ntes_nuid)),
        ("appver", CLIENT_APPVER.to_string()),
        ("channel", CLIENT_CHANNEL.to_string()),
        ("clientSign", non_empty_cookie(cookies, "clientSign", "")),
        ("deviceId", device_id.to_string()),
        ("mode", String::new()),
        ("ntes_kaola_ad", non_empty_cookie(cookies, "ntes_kaola_ad", "1")),
        ("os", CLIENT_OS.to_string()),
        ("osver", CLIENT_OSVER.to_string()),
    ];

    let mut meta_map = Map::new();
    let mut cookie_parts = Vec::with_capacity(entries.len() + 1);
    for (key, value) in &entries {
        meta_map.insert((*key).to_string(), Value::String(value.clone()));
        cookie_parts.push(format!("{key}={}", sanitize_cookie_value(value)));
    }
    cookie_parts.push("__remember_me=true".to_string());

    let meta_json = serde_json::to_string(&Value::Object(meta_map))
        .expect("serializable NCBL metadata");
    EncodedMetaAndCookie {
        meta_json,
        cookie_header: cookie_parts.join("; "),
    }
}

pub fn rsa_wrap(key_a: &[u8; 32]) -> [u8; 32] {
    let n = BigUint::parse_bytes(RSA_N_HEX.as_bytes(), 16).expect("valid NCBL RSA modulus");
    let a = BigUint::from_bytes_be(key_a);
    let e = BigUint::from(RSA_E);
    let b = a.modpow(&e, &n);
    let raw = b.to_bytes_be();
    let mut out = [0u8; 32];
    debug_assert!(raw.len() <= 32);
    let start = 32usize.saturating_sub(raw.len());
    out[start..].copy_from_slice(&raw);
    out
}

#[inline]
fn quarter_round(state: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(16);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(12);

    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(8);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(7);
}

fn chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
    let mut initial = [0u32; 16];
    initial[0..4].copy_from_slice(&CHACHA20_SIGMA);
    for i in 0..8 {
        initial[4 + i] = u32::from_le_bytes([
            key[i * 4],
            key[i * 4 + 1],
            key[i * 4 + 2],
            key[i * 4 + 3],
        ]);
    }
    initial[12] = counter;
    for i in 0..3 {
        initial[13 + i] = u32::from_le_bytes([
            nonce[i * 4],
            nonce[i * 4 + 1],
            nonce[i * 4 + 2],
            nonce[i * 4 + 3],
        ]);
    }

    let mut working = initial;
    for _ in 0..10 {
        // Column rounds
        quarter_round(&mut working, 0, 4, 8, 12);
        quarter_round(&mut working, 1, 5, 9, 13);
        quarter_round(&mut working, 2, 6, 10, 14);
        quarter_round(&mut working, 3, 7, 11, 15);
        // Diagonal rounds
        quarter_round(&mut working, 0, 5, 10, 15);
        quarter_round(&mut working, 1, 6, 11, 12);
        quarter_round(&mut working, 2, 7, 8, 13);
        quarter_round(&mut working, 3, 4, 9, 14);
    }

    let mut out = [0u8; 64];
    for i in 0..16 {
        let word = working[i].wrapping_add(initial[i]).to_le_bytes();
        out[i * 4..i * 4 + 4].copy_from_slice(&word);
    }
    out
}

pub fn chacha20_apply(key: &[u8; 32], counter: u32, nonce: &[u8; 12], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    for (block_idx, chunk) in data.chunks(64).enumerate() {
        let keystream = chacha20_block(key, counter.wrapping_add(block_idx as u32), nonce);
        for (&b, &k) in chunk.iter().zip(keystream.iter()) {
            out.push(b ^ k);
        }
    }
    out
}

/// RFC 8878 Zstd frame using raw uncompressed blocks (`Single_Segment=1`, 4-byte FCS).
pub fn zstd_wrap_raw(body: &[u8]) -> Vec<u8> {
    let block_count = if body.is_empty() {
        1
    } else {
        body.len().div_ceil(ZSTD_MAX_RAW_BLOCK)
    };
    let mut out = Vec::with_capacity(9 + body.len() + block_count * 3);
    out.extend_from_slice(&[0x28, 0xb5, 0x2f, 0xfd, 0xa0]);
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());

    if body.is_empty() {
        out.extend_from_slice(&[0x01, 0x00, 0x00]);
        return out;
    }

    let mut offset = 0usize;
    while offset < body.len() {
        let end = (offset + ZSTD_MAX_RAW_BLOCK).min(body.len());
        let chunk = &body[offset..end];
        let is_last = end == body.len();
        let header = ((chunk.len() as u32) << 3) | u32::from(is_last);
        let hb = header.to_le_bytes();
        out.extend_from_slice(&hb[0..3]);
        out.extend_from_slice(chunk);
        offset = end;
    }

    out
}

pub fn encode_ncbl_v3_with_params(
    meta_json: &str,
    body: &[u8],
    raw_key_a: [u8; 32],
    raw_uuid: [u8; 16],
    base_seq: u16,
    max_frame: usize,
) -> Vec<u8> {
    let mut key_a = raw_key_a;
    if key_a[0] >= 0xa3 {
        key_a[0] = 0xa2;
    }
    let key_b = rsa_wrap(&key_a);

    let mut uuid = raw_uuid;
    uuid[6] = (uuid[6] & 0x0f) | 0x40;
    uuid[8] = (uuid[8] & 0x3f) | 0x80;

    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&uuid[0..12]);
    let counter = u32::from_le_bytes([uuid[12], uuid[13], uuid[14], uuid[15]]) >> 2;

    let compressed = zstd_wrap_raw(body);

    let meta_cipher = chacha20_apply(&key_b, counter, &nonce, meta_json.as_bytes());
    let mut meta_block = Vec::with_capacity(4 + meta_cipher.len());
    meta_block.extend_from_slice(&META_BLOCK_TYPE.to_le_bytes());
    meta_block.extend_from_slice(&(meta_cipher.len() as u16).to_le_bytes());
    meta_block.extend_from_slice(&meta_cipher);
    let header_len = (HEADER_FIXED_LEN + meta_block.len()) as u16;

    let frame_cap = max_frame.max(1);
    let mut frames_buf = Vec::with_capacity(compressed.len() + 64);
    let frame_count = if compressed.is_empty() {
        1usize
    } else {
        compressed.len().div_ceil(frame_cap)
    };
    for i in 0..frame_count {
        let start = i * frame_cap;
        let end = (start + frame_cap).min(compressed.len());
        let plain = &compressed[start..end];
        let cipher = chacha20_apply(&key_a, counter, &nonce, plain);
        let seq = (base_seq as u32).wrapping_add(i as u32);
        frames_buf.extend_from_slice(&(cipher.len() as u16).to_le_bytes());
        frames_buf.extend_from_slice(&seq.to_le_bytes());
        frames_buf.extend_from_slice(&cipher);
    }

    let last_seq = (base_seq as u32).wrapping_add((frame_count - 1) as u32);
    let trailing_len = frames_buf.len() as u32;

    let mut out = Vec::with_capacity(HEADER_FIXED_LEN + meta_block.len() + frames_buf.len());
    out.extend_from_slice(NCBL_MAGIC);
    out.extend_from_slice(&NCBL_VERSION.to_le_bytes());
    out.extend_from_slice(&header_len.to_le_bytes());
    out.extend_from_slice(&uuid);
    out.extend_from_slice(&key_b);
    out.extend_from_slice(&(base_seq as u32).to_le_bytes());
    out.extend_from_slice(&last_seq.to_le_bytes());
    out.extend_from_slice(&trailing_len.to_le_bytes());
    debug_assert_eq!(out.len(), HEADER_FIXED_LEN);
    out.extend_from_slice(&meta_block);
    out.extend_from_slice(&frames_buf);
    out
}

pub fn encode_ncbl_v3(meta_json: &str, body: &[u8]) -> NcblPacket {
    let mut rng = rand::thread_rng();
    let raw_key_a: [u8; 32] = rng.gen();
    let raw_uuid: [u8; 16] = rng.gen();
    let base_seq: u16 = rng.gen();
    let bytes = encode_ncbl_v3_with_params(
        meta_json,
        body,
        raw_key_a,
        raw_uuid,
        base_seq,
        DEFAULT_MAX_FRAME,
    );
    NcblPacket {
        file_name: generate_file_name(),
        bytes,
    }
}

pub fn build_multipart_body(boundary: &str, file_name: &str, file_bytes: &[u8]) -> Vec<u8> {
    let prefix = format!(
        "--{boundary}\r\n\
         Content-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\n\
         Content-Type: multipart/form-data\r\n\
         \r\n"
    );
    let suffix = format!("\r\n--{boundary}--\r\n");
    let mut body = Vec::with_capacity(prefix.len() + file_bytes.len() + suffix.len());
    body.extend_from_slice(prefix.as_bytes());
    body.extend_from_slice(file_bytes);
    body.extend_from_slice(suffix.as_bytes());
    body
}

pub fn is_upload_accepted(resp: &Value, file_name: &str) -> bool {
    if resp.get("code").and_then(Value::as_i64) != Some(200) {
        return false;
    }
    resp.pointer("/data/successfiles")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|v| v.as_str() == Some(file_name)))
        .unwrap_or(false)
}

pub async fn upload_ncbl_packet(
    http: &reqwest::Client,
    packet: &NcblPacket,
    cookie_header: &str,
) -> UploadOutcome {
    let boundary_bytes: [u8; 16] = rand::thread_rng().gen();
    let boundary = hex::encode(boundary_bytes);
    let body = build_multipart_body(&boundary, &packet.file_name, &packet.bytes);
    let content_type = format!("multipart/form-data; boundary={boundary}");

    let mut headers = HeaderMap::new();
    headers.insert(REFERER, HeaderValue::from_static(NCBL_REFERER));
    headers.insert(USER_AGENT, HeaderValue::from_static(DESKTOP_UA));
    headers.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("zh-CN,zh;q=0.8"));
    if let Ok(v) = HeaderValue::from_str(&content_type) {
        headers.insert(CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(cookie_header) {
        headers.insert(COOKIE, v);
    }

    let mut last_outcome = UploadOutcome {
        code: -1,
        accepted: false,
        file_name: packet.file_name.clone(),
        endpoint: String::new(),
        message: "未尝试上传".to_string(),
    };

    for endpoint in UPLOAD_ENDPOINTS {
        let resp = match http
            .post(*endpoint)
            .headers(headers.clone())
            .body(body.clone())
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!(
                    endpoint = *endpoint,
                    file = %packet.file_name,
                    error = %e,
                    "NCBL v3 upload transport error, trying fallback"
                );
                last_outcome = UploadOutcome {
                    code: -1,
                    accepted: false,
                    file_name: packet.file_name.clone(),
                    endpoint: (*endpoint).to_string(),
                    message: e.to_string(),
                };
                continue;
            }
        };

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let json: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(
                    endpoint = *endpoint,
                    file = %packet.file_name,
                    status = %status,
                    error = %e,
                    "NCBL v3 upload non-JSON response, trying fallback"
                );
                last_outcome = UploadOutcome {
                    code: i64::from(status.as_u16()),
                    accepted: false,
                    file_name: packet.file_name.clone(),
                    endpoint: (*endpoint).to_string(),
                    message: format!("invalid JSON response (HTTP {status})"),
                };
                continue;
            }
        };

        let code = json.get("code").and_then(Value::as_i64).unwrap_or(-1);
        let accepted = is_upload_accepted(&json, &packet.file_name);
        if accepted {
            return UploadOutcome {
                code,
                accepted: true,
                file_name: packet.file_name.clone(),
                endpoint: (*endpoint).to_string(),
                message: String::new(),
            };
        }

        let message = json
            .get("message")
            .or_else(|| json.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("successfiles missing file_name")
            .to_string();
        tracing::warn!(
            endpoint = *endpoint,
            file = %packet.file_name,
            code,
            message = %message,
            "NCBL v3 upload not accepted"
        );
        last_outcome = UploadOutcome {
            code,
            accepted: false,
            file_name: packet.file_name.clone(),
            endpoint: (*endpoint).to_string(),
            message,
        };
        // If server returned HTTP 200 with a JSON response containing an explicit
        // business rejection (not a transport error), keep trying only when code != 200.
        if status.is_success() && code == 200 {
            break;
        }
    }

    last_outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ncm::models::{AlbumBrief, ArtistBrief};

    fn sample_track() -> Track {
        Track {
            id: 123_456,
            name: "Sample".to_string(),
            artists: vec![ArtistBrief {
                id: 1,
                name: "Artist".to_string(),
                mid: None,
            }],
            album: AlbumBrief {
                id: 789,
                name: "Album".to_string(),
                pic_url: String::new(),
                mid: None,
            },
            duration_ms: 240_000,
            fee: 8,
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

    fn zstd_decode_raw(frame: &[u8]) -> Vec<u8> {
        assert!(frame.len() >= 12);
        assert_eq!(&frame[0..5], &[0x28, 0xb5, 0x2f, 0xfd, 0xa0]);
        let expected_len = u32::from_le_bytes(frame[5..9].try_into().unwrap()) as usize;
        let mut pos = 9usize;
        let mut out = Vec::with_capacity(expected_len);
        loop {
            let bh = u32::from_le_bytes([frame[pos], frame[pos + 1], frame[pos + 2], 0]);
            pos += 3;
            let is_last = (bh & 1) != 0;
            let block_type = (bh >> 1) & 0b11;
            let block_size = (bh >> 3) as usize;
            assert_eq!(block_type, 0, "expected raw block");
            out.extend_from_slice(&frame[pos..pos + block_size]);
            pos += block_size;
            if is_last {
                break;
            }
        }
        assert_eq!(pos, frame.len());
        assert_eq!(out.len(), expected_len);
        out
    }

    #[test]
    fn rsa_wrap_matches_upstream_test_vectors() {
        let mut v1 = [0u8; 32];
        for (i, slot) in v1.iter_mut().enumerate() {
            *slot = (i + 1) as u8;
        }
        assert_eq!(
            hex::encode(rsa_wrap(&v1)),
            "6bbe1d33edab42781e9413abedb5d845a16ac5cbd798efc8f4bf5c57d8a11719"
        );

        let mut v2 = [0u8; 32];
        v2[31] = 2;
        assert_eq!(
            hex::encode(rsa_wrap(&v2)),
            "93bb0659db4c41a39870a67a3ddf90454e595382c067cdd99cac559fffc1e4a7"
        );
    }

    #[test]
    fn chacha20_matches_rfc8439_section_2_4_2_vector() {
        let key: [u8; 32] = core::array::from_fn(|i| i as u8);
        let nonce: [u8; 12] = [
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00,
        ];
        let plaintext = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
        let expected_hex = "\
            6e2e359a2568f98041ba0728dd0d6981\
            e97e7aec1d4360c20a27afccfd9fae0b\
            f91b65c5524733ab8f593dabcd62b357\
            1639d624e65152ab8f530c359f0861d8\
            07ca0dbf500d6a6156a38e088a22b65e\
            52bc514d16ccf806818ce91ab7793736\
            5af90bbf74a35be6b40b8eedf2785e42\
            874d";
        let actual = chacha20_apply(&key, 1, &nonce, plaintext);
        assert_eq!(hex::encode(actual), expected_hex);
    }

    #[test]
    fn zstd_raw_handles_empty_single_and_multi_block() {
        let empty = zstd_wrap_raw(&[]);
        assert_eq!(
            empty,
            vec![0x28, 0xb5, 0x2f, 0xfd, 0xa0, 0, 0, 0, 0, 0x01, 0x00, 0x00]
        );
        assert_eq!(zstd_decode_raw(&empty), Vec::<u8>::new());

        let small = b"hello ncbl v3";
        let small_frame = zstd_wrap_raw(small);
        assert_eq!(zstd_decode_raw(&small_frame), small);

        let large: Vec<u8> = (0..(ZSTD_MAX_RAW_BLOCK * 2 + 123))
            .map(|i| (i % 251) as u8)
            .collect();
        let large_frame = zstd_wrap_raw(&large);
        assert_eq!(zstd_decode_raw(&large_frame), large);
    }

    #[test]
    fn ncbl_v3_round_trip_decodes_meta_and_multi_frame_body() {
        let meta = r#"{"appver":"3.1.35.205293","os":"pc"}"#;
        let body: Vec<u8> = (0..70_000).map(|i| (i * 7 % 256) as u8).collect();
        let mut raw_key_a = [0x42u8; 32];
        raw_key_a[0] = 0xff; // Must be clamped to 0xa2
        let raw_uuid = [0x11u8; 16];
        let packet = encode_ncbl_v3_with_params(meta, &body, raw_key_a, raw_uuid, 100, DEFAULT_MAX_FRAME);

        assert_eq!(&packet[0..4], b"NCBL");
        assert_eq!(u32::from_le_bytes(packet[4..8].try_into().unwrap()), 3);
        let header_len = u16::from_le_bytes(packet[8..10].try_into().unwrap()) as usize;
        let uuid: [u8; 16] = packet[10..26].try_into().unwrap();
        assert_eq!(uuid[6] >> 4, 4);
        assert_eq!(uuid[8] >> 6, 0b10);

        let mut expected_key_a = raw_key_a;
        expected_key_a[0] = 0xa2;
        let key_b: [u8; 32] = packet[26..58].try_into().unwrap();
        assert_eq!(key_b, rsa_wrap(&expected_key_a));

        let base_seq = u32::from_le_bytes(packet[58..62].try_into().unwrap());
        let last_seq = u32::from_le_bytes(packet[62..66].try_into().unwrap());
        let trailing_len = u32::from_le_bytes(packet[66..70].try_into().unwrap()) as usize;
        assert_eq!(base_seq, 100);
        assert_eq!(trailing_len, packet.len() - header_len);

        let meta_type = u16::from_le_bytes(packet[70..72].try_into().unwrap());
        let meta_len = u16::from_le_bytes(packet[72..74].try_into().unwrap()) as usize;
        assert_eq!(meta_type, 0x4343);
        assert_eq!(header_len, 74 + meta_len);

        let nonce: [u8; 12] = uuid[0..12].try_into().unwrap();
        let counter = u32::from_le_bytes(uuid[12..16].try_into().unwrap()) >> 2;
        let meta_plain = chacha20_apply(&key_b, counter, &nonce, &packet[74..74 + meta_len]);
        assert_eq!(String::from_utf8(meta_plain).unwrap(), meta);

        let mut pos = header_len;
        let mut frame_idx = 0u32;
        let mut compressed = Vec::new();
        while pos < packet.len() {
            let flen = u16::from_le_bytes(packet[pos..pos + 2].try_into().unwrap()) as usize;
            let seq = u32::from_le_bytes(packet[pos + 2..pos + 6].try_into().unwrap());
            assert_eq!(seq, base_seq + frame_idx);
            let fplain = chacha20_apply(&expected_key_a, counter, &nonce, &packet[pos + 6..pos + 6 + flen]);
            compressed.extend_from_slice(&fplain);
            pos += 6 + flen;
            frame_idx += 1;
        }
        assert_eq!(last_seq, base_seq + frame_idx - 1);
        assert!(frame_idx >= 3);
        assert_eq!(zstd_decode_raw(&compressed), body);
    }

    #[test]
    fn plv_and_pld_schemas_match_verified_spec() {
        let track = sample_track();
        let meta = PlayMetadata {
            bitrate_bps_or_kbps: Some(999_000),
            bitrate_level: Some("LOSSLESS".to_string()),
            vip_type: Some(11),
        };

        let plv = build_plv_payload(&track, "userfm", 0, 240, &meta);
        assert_eq!(plv["app_mode"], 2);
        assert_eq!(plv["mode"], "circulation");
        assert_eq!(plv["id"], "123456");
        assert_eq!(plv["type"], "song");
        assert_eq!(plv["source"], "fm");
        assert_eq!(plv["sourceId"], "123456");
        assert_eq!(plv["sourcetype"], "track");
        assert_eq!(plv["resource_time"], 240);
        assert_eq!(plv["bitrate"], 999);
        assert_eq!(plv["bitrate_level"], "lossless");
        assert_eq!(plv["fee"], 8);
        assert_eq!(plv["vipType"], "11");
        assert!(plv.get("time").is_none());
        assert!(plv.get("realtime").is_none());
        assert!(plv.get("end").is_none());
        assert!(plv.get("mainsite").is_none());
        assert!(plv.get("mainsiteWeb").is_none());
        assert!(plv.get("_addrefer").is_none());
        assert!(plv.get("_multirefers").is_none());

        let pld_end = build_pld_payload(&track, 245, 240, "album", 0, "playend", &meta);
        assert_eq!(pld_end["app_mode"], 1);
        assert_eq!(pld_end["time"], 240);
        assert_eq!(pld_end["realtime"], 240);
        assert_eq!(pld_end["end"], "playend");
        assert_eq!(pld_end["source"], "album");
        assert_eq!(pld_end["sourceId"], "789");

        let pld_int = build_pld_payload(
            &track,
            45,
            240,
            "dailySongRecommend",
            0,
            "ui",
            &PlayMetadata {
                bitrate_bps_or_kbps: None,
                bitrate_level: Some("unknown".to_string()),
                vip_type: None,
            },
        );
        assert_eq!(pld_int["end"], "interrupt");
        assert_eq!(pld_int["source"], "list");
        assert_eq!(pld_int["sourceId"], "123456");
        assert!(pld_int.get("bitrate").is_none());
        assert!(pld_int.get("bitrate_level").is_none());
        assert!(pld_int.get("vipType").is_none());

        let rec = String::from_utf8(format_record(1_700_000_000, "_plv", &plv)).unwrap();
        assert!(rec.starts_with("1700000000\x01_plv\x01{"));
    }

    #[test]
    fn meta_and_cookie_preserve_special_chars_and_match_17_keys() {
        let mut cookies = HashMap::new();
        cookies.insert("NMTID".to_string(), "nmt;bad val".to_string());
        cookies.insert("_ntes_nnid".to_string(), "abc,123".to_string());
        let music_u = "abc+def/ghi=123";
        let out = build_meta_and_cookie(&cookies, music_u, "DEVID52", "wnm.1.01.0", "nuidhex");
        let meta: Value = serde_json::from_str(&out.meta_json).unwrap();
        let obj = meta.as_object().unwrap();
        assert_eq!(obj.len(), 17);
        assert_eq!(obj["os"], CLIENT_OS);
        assert_eq!(obj["appver"], CLIENT_APPVER);
        assert_eq!(obj["osver"], CLIENT_OSVER);
        assert_eq!(obj["channel"], CLIENT_CHANNEL);
        assert_eq!(obj["deviceId"], "DEVID52");
        assert_eq!(obj["MUSIC_U"], music_u);
        assert_eq!(obj["mode"], "");

        assert!(out.cookie_header.contains("MUSIC_U=abc+def/ghi=123"));
        assert!(out.cookie_header.contains("_ntes_nnid=abc,123"));
        assert!(out.cookie_header.contains("NMTID=nmt%3Bbad%20val"));
        assert!(out.cookie_header.contains("__remember_me=true"));
        assert_eq!(out.cookie_header.split("; ").count(), 18);
    }

    #[test]
    fn upload_acceptance_requires_code_200_and_exact_filename() {
        let fname = "op_12345_0_999";
        assert!(!is_upload_accepted(&json!({ "code": 200, "data": { "successfiles": [] } }), fname));
        assert!(!is_upload_accepted(&json!({ "code": 200, "data": { "successfiles": ["other"] } }), fname));
        assert!(!is_upload_accepted(&json!({ "code": 500, "data": { "successfiles": [fname] } }), fname));
        assert!(is_upload_accepted(&json!({ "code": 200, "data": { "successfiles": [fname] } }), fname));
    }

    #[test]
    fn multipart_body_contains_file_header_and_raw_bytes() {
        let payload = b"NCBL\x03\x00\x00\x00";
        let body = build_multipart_body("deadbeef", "op_10001_0_42", payload);
        let prefix = b"--deadbeef\r\nContent-Disposition: form-data; name=\"file\"; filename=\"op_10001_0_42\"\r\nContent-Type: multipart/form-data\r\n\r\n";
        let suffix = b"\r\n--deadbeef--\r\n";
        assert!(body.starts_with(prefix));
        assert!(body.ends_with(suffix));
        assert_eq!(&body[prefix.len()..body.len() - suffix.len()], payload);
    }

    #[test]
    fn source_and_end_reason_normalization() {
        let track = sample_track();
        assert_eq!(normalize_source("album"), "album");
        assert_eq!(normalize_source("artist"), "artist");
        assert_eq!(normalize_source("userfm"), "fm");
        assert_eq!(normalize_source("fm"), "fm");
        assert_eq!(normalize_source("dailySongRecommend"), "list");
        assert_eq!(normalize_source("playlist"), "list");
        assert_eq!(normalize_source("unknown"), "list");

        assert_eq!(resolve_source_and_id(&track, "list", 0), ("list", "123456".to_string()));
        assert_eq!(resolve_source_and_id(&track, "list", 555), ("list", "555".to_string()));
        assert_eq!(resolve_source_and_id(&track, "album", 0), ("album", "789".to_string()));
        assert_eq!(resolve_source_and_id(&track, "artist", 42), ("artist", "42".to_string()));
        assert_eq!(resolve_source_and_id(&track, "userfm", 0), ("fm", "123456".to_string()));

        assert_eq!(normalize_end_reason("playend"), "playend");
        assert_eq!(normalize_end_reason("ui"), "interrupt");
        assert_eq!(normalize_end_reason("interrupt"), "interrupt");
        assert_eq!(normalize_end_reason("exception"), "interrupt");
        assert_eq!(normalize_end_reason("other"), "interrupt");
    }
}
