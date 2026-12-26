use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use encoding_rs::{GBK, UTF_16BE, UTF_16LE};
use lofty::picture::PictureType;
use lofty::prelude::{Accessor, AudioFile, ItemKey, TaggedFileExt};
use lofty::probe::Probe;
use serde::{Deserialize, Serialize};
use walkdir::{DirEntry, WalkDir};

use crate::ncm::models::{AlbumBrief, ArtistBrief, LyricData, Track};

const LOCAL_TRACK_ID_BASE: u64 = 1_000_000_000_000_000;
const LOCAL_TRACK_ID_SPACE: u64 = 8_000_000_000_000_000;
const MP4_INSPECT_BYTES: u64 = 2 * 1024 * 1024;

const AUDIO_EXTENSIONS: &[&str] = &["m4a", "mp4", "mp3", "flac", "wav", "aac", "ogg"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAlbumSummary {
    pub key: String,
    pub name: String,
    pub album_artist: String,
    pub artists: Vec<ArtistBrief>,
    pub pic_url: String,
    #[serde(default)]
    pub year: Option<u32>,
    #[serde(default)]
    pub added_at: i64,
    pub track_count: u64,
    pub total_duration_ms: u64,
    pub track_ids: Vec<u64>,
    #[serde(default)]
    pub folder_path: Option<String>,
    #[serde(default)]
    pub file_format: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLibrarySnapshot {
    pub root: Option<String>,
    pub scanned_at: u64,
    pub tracks: Vec<Track>,
    #[serde(default)]
    pub albums: Vec<LocalAlbumSummary>,
    pub total_bytes: u64,
    pub skipped_files: usize,
}

#[derive(Debug, Clone)]
pub struct LocalEntry {
    pub track: Track,
    pub audio_path: PathBuf,
    pub cover_path: Option<PathBuf>,
    pub cover_mime: String,
    pub lyrics_path: Option<PathBuf>,
    pub needs_transcode: bool,
}

struct LocalInner {
    snapshot: LocalLibrarySnapshot,
    entries: HashMap<u64, LocalEntry>,
}

pub struct LocalLibrary {
    cache_path: PathBuf,
    cover_dir: PathBuf,
    inner: RwLock<LocalInner>,
}

struct ScannedTrack {
    track: Track,
    entry: LocalEntry,
    sort_album_artist: String,
    sort_album: String,
    year: Option<u32>,
    modified_ms: i64,
    disc_no: u32,
    track_no: u32,
    sort_title: String,
}

impl LocalLibrary {
    pub fn new(cache_path: PathBuf, cover_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&cover_dir);
        let mut snapshot = fs::read_to_string(&cache_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<LocalLibrarySnapshot>(&raw).ok())
            .unwrap_or_default();

        // Local cover files are app cache, so their proxy URLs can safely keep the
        // persisted track IDs. Older caches may miss the newly added fields.
        let mut entries = HashMap::new();
        for track in &mut snapshot.tracks {
            if track.source != "local" {
                track.source = "local".to_string();
            }
            if let Some(entry) = entry_from_track(track, &cover_dir) {
                entries.insert(track.id, entry);
            }
        }
        if snapshot.albums.is_empty() && !snapshot.tracks.is_empty() {
            snapshot.albums = build_local_albums_from_tracks(&snapshot.tracks);
        }

        Self {
            cache_path,
            cover_dir,
            inner: RwLock::new(LocalInner { snapshot, entries }),
        }
    }

    pub fn snapshot(&self) -> LocalLibrarySnapshot {
        self.inner
            .read()
            .map(|inner| inner.snapshot.clone())
            .unwrap_or_default()
    }

    pub fn root(&self) -> Option<String> {
        self.inner
            .read()
            .ok()
            .and_then(|inner| inner.snapshot.root.clone())
    }

    pub fn resolve(&self, track_id: u64) -> Option<LocalEntry> {
        self.inner
            .read()
            .ok()
            .and_then(|inner| inner.entries.get(&track_id).cloned())
    }

    pub fn get_lyrics(&self, track_id: u64) -> Result<LyricData, String> {
        let Some(entry) = self.resolve(track_id) else {
            return Err("本地歌曲不存在，请重新扫描音乐文件夹".to_string());
        };
        let Some(path) = entry.lyrics_path else {
            return Ok(empty_lyrics());
        };
        let Some(text) = read_text_file(&path)? else {
            return Ok(empty_lyrics());
        };
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Ok(empty_lyrics());
        }
        Ok(LyricData {
            lrc: text,
            tlyric: String::new(),
            yrc: String::new(),
            ytlrc: String::new(),
            romalrc: String::new(),
            qrc: String::new(),
            ttml: String::new(),
        })
    }

    pub fn replace(
        &self,
        snapshot: LocalLibrarySnapshot,
        entries: HashMap<u64, LocalEntry>,
    ) -> Result<(), String> {
        fs::create_dir_all(&self.cover_dir).map_err(|e| e.to_string())?;
        if let Some(parent) = self.cache_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(&snapshot).map_err(|e| e.to_string())?;
        crate::storage::atomic_write_string(&self.cache_path, &json)?;
        let mut inner = self
            .inner
            .write()
            .map_err(|_| "本地音乐索引锁异常".to_string())?;
        inner.snapshot = snapshot;
        inner.entries = entries;
        Ok(())
    }
}

pub fn scan_library(
    root: &Path,
    cover_dir: &Path,
) -> Result<(LocalLibrarySnapshot, HashMap<u64, LocalEntry>), String> {
    let root = root
        .canonicalize()
        .map_err(|e| format!("无法访问音乐文件夹: {e}"))?;
    if !root.is_dir() {
        return Err("选择的路径不是文件夹".to_string());
    }
    fs::create_dir_all(cover_dir).map_err(|e| e.to_string())?;

    let mut scanned: Vec<ScannedTrack> = Vec::new();
    let mut skipped_files = 0usize;

    for item in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(should_descend)
    {
        let entry = match item {
            Ok(entry) => entry,
            Err(_) => {
                skipped_files += 1;
                continue;
            }
        };
        if !entry.file_type().is_file() {
            continue;
        }

        let path = entry.path();
        let Some(extension) = extension_lower(path) else {
            continue;
        };
        if !AUDIO_EXTENSIONS.contains(&extension.as_str()) {
            continue;
        }

        let mut file_format = extension.to_ascii_uppercase();
        if matches!(extension.as_str(), "m4a" | "mp4") {
            let (encrypted, codec) = inspect_mp4(path);
            if encrypted {
                skipped_files += 1;
                continue;
            }
            if let Some(codec) = codec {
                file_format = codec.to_string();
            }
        }

        match scan_file(path, &root, cover_dir, &file_format) {
            Ok(item) => scanned.push(item),
            Err(_) => skipped_files += 1,
        }
    }

    scanned.sort_by(|a, b| {
        a.sort_album_artist
            .to_lowercase()
            .cmp(&b.sort_album_artist.to_lowercase())
            .then_with(|| {
                a.sort_album
                    .to_lowercase()
                    .cmp(&b.sort_album.to_lowercase())
            })
            .then_with(|| a.disc_no.cmp(&b.disc_no))
            .then_with(|| a.track_no.cmp(&b.track_no))
            .then_with(|| {
                a.sort_title
                    .to_lowercase()
                    .cmp(&b.sort_title.to_lowercase())
            })
    });

    let total_bytes = scanned
        .iter()
        .map(|item| item.track.size_bytes)
        .sum::<u64>();
    let albums = build_local_albums_from_scanned(&scanned);
    let tracks = scanned.iter().map(|item| item.track.clone()).collect();
    let entries = scanned
        .into_iter()
        .map(|item| (item.track.id, item.entry))
        .collect();

    Ok((
        LocalLibrarySnapshot {
            root: Some(root.to_string_lossy().to_string()),
            scanned_at: unix_now(),
            tracks,
            albums,
            total_bytes,
            skipped_files,
        },
        entries,
    ))
}

fn scan_file(
    path: &Path,
    root: &Path,
    cover_dir: &Path,
    file_format: &str,
) -> Result<ScannedTrack, String> {
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err("empty audio file".to_string());
    }
    let modified = metadata.modified().unwrap_or(UNIX_EPOCH);
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let track_id = stable_track_id(&canonical);
    let version = modified
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);

    let (fallback_artist, fallback_album) = infer_from_path(path, root);
    let mut title = String::new();
    let mut artist = String::new();
    let mut album = String::new();
    let mut album_artist = String::new();
    let mut year: Option<u32> = None;
    let mut track_no = 0u32;
    let mut disc_no = 0u32;
    let mut duration_ms = 0u64;
    let mut bit_depth = 0u32;
    let mut sample_rate = 0u32;
    let mut embedded_cover: Option<(Vec<u8>, String)> = None;

    if let Ok(tagged) = Probe::open(path).and_then(|probe| probe.read()) {
        let properties = tagged.properties();
        duration_ms = properties
            .duration()
            .as_millis()
            .try_into()
            .unwrap_or(u64::MAX);
        bit_depth = properties.bit_depth().unwrap_or(0) as u32;
        sample_rate = properties.sample_rate().unwrap_or(0);

        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            title = tag
                .title()
                .map(|value| value.trim().to_string())
                .unwrap_or_default();
            artist = tag
                .artist()
                .map(|value| value.trim().to_string())
                .unwrap_or_default();
            album = tag
                .album()
                .map(|value| value.trim().to_string())
                .unwrap_or_default();
            album_artist = tag
                .get_string(ItemKey::AlbumArtist)
                .map(str::trim)
                .unwrap_or_default()
                .to_string();
            year = tag
                .date()
                .map(|d| u32::from(d.year))
                .filter(|y| (1900..=2100).contains(y))
                .or_else(|| {
                    tag.get_string(ItemKey::RecordingDate)
                        .or_else(|| tag.get_string(ItemKey::ReleaseDate))
                        .or_else(|| tag.get_string(ItemKey::Year))
                        .or_else(|| tag.get_string(ItemKey::OriginalReleaseDate))
                        .and_then(parse_four_digit_year)
                });
            track_no = tag.track().unwrap_or(0);
            disc_no = tag.disk().unwrap_or(0);

            if let Some(picture) = tag
                .pictures()
                .iter()
                .filter(|picture| !picture.data().is_empty())
                .max_by_key(|picture| {
                    (
                        picture.pic_type() == PictureType::CoverFront,
                        picture.data().len(),
                    )
                })
            {
                let mime = picture
                    .mime_type()
                    .map(|mime| mime.as_str().to_string())
                    .unwrap_or_else(|| "image/jpeg".to_string());
                embedded_cover = Some((picture.data().to_vec(), mime));
            }
        }
    }

    let stem_title = clean_file_stem(path);
    if title.is_empty() {
        title = stem_title.clone();
    }
    if artist.is_empty() {
        artist = fallback_artist;
    }
    if album.is_empty() {
        album = fallback_album;
    }
    if album_artist.is_empty() {
        album_artist = artist.clone();
    }

    let cover = save_embedded_cover(track_id, cover_dir, embedded_cover)
        .or_else(|| find_sidecar_cover(path.parent()));
    let (cover_path, cover_mime) = match cover {
        Some((path, mime)) => (Some(path), mime),
        None => (None, "image/jpeg".to_string()),
    };
    let lyrics_path = find_sidecar_lyrics(path);

    let track = Track {
        id: track_id,
        name: title.clone(),
        artists: vec![ArtistBrief {
            id: 0,
            name: if artist.trim().is_empty() {
                "未知艺人".to_string()
            } else {
                artist.clone()
            },
            mid: None,
        }],
        album: AlbumBrief {
            id: 0,
            name: if album.trim().is_empty() {
                "未分类".to_string()
            } else {
                album.clone()
            },
            pic_url: format!("local://local-cover/{track_id}?v={version}"),
            mid: None,
        },
        duration_ms,
        fee: 0,
        reason: None,
        source: "local".to_string(),
        source_id: None,
        catalog_id: None,
        media_mid: None,
        local_path: Some(canonical.to_string_lossy().to_string()),
        file_format: file_format.to_string(),
        bit_depth,
        sample_rate,
        size_bytes: metadata.len(),
        origin: None,
    };

    let entry = LocalEntry {
        track: track.clone(),
        audio_path: canonical,
        cover_path,
        cover_mime,
        lyrics_path,
        needs_transcode: needs_transcode_for(file_format, path),
    };

    let modified_ms = modified
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0);

    Ok(ScannedTrack {
        track,
        entry,
        sort_album_artist: if album_artist.trim().is_empty() {
            artist
        } else {
            album_artist
        },
        sort_album: album,
        year,
        modified_ms,
        disc_no,
        track_no,
        sort_title: stem_title,
    })
}

fn parse_four_digit_year(raw: &str) -> Option<u32> {
    let trimmed = raw.trim();
    let prefix = trimmed.get(..4)?;
    if !prefix.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let parsed = prefix.parse::<u32>().ok()?;
    (1900..=2100).contains(&parsed).then_some(parsed)
}

fn stable_local_album_key(album_artist: &str, album_name: &str) -> String {
    let norm = format!(
        "{}\u{1f}{}",
        album_artist.trim().to_lowercase(),
        album_name.trim().to_lowercase()
    );
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in norm.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("local:{hash:016x}")
}

fn build_local_albums_from_scanned(scanned: &[ScannedTrack]) -> Vec<LocalAlbumSummary> {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, LocalAlbumSummary> = HashMap::new();

    for item in scanned {
        let album_name = if item.track.album.name.trim().is_empty() {
            "未分类".to_string()
        } else {
            item.track.album.name.trim().to_string()
        };
        let album_artist = if item.sort_album_artist.trim().is_empty() {
            item.track
                .artists
                .first()
                .map(|a| a.name.clone())
                .unwrap_or_else(|| "未知艺人".to_string())
        } else {
            item.sort_album_artist.trim().to_string()
        };
        let key = stable_local_album_key(&album_artist, &album_name);
        let folder_path = item
            .entry
            .audio_path
            .parent()
            .map(|p| p.to_string_lossy().to_string());

        let summary = map.entry(key.clone()).or_insert_with(|| {
            order.push(key.clone());
            LocalAlbumSummary {
                key: key.clone(),
                name: album_name.clone(),
                album_artist: album_artist.clone(),
                artists: vec![ArtistBrief {
                    id: 0,
                    name: album_artist.clone(),
                    mid: None,
                }],
                pic_url: item.track.album.pic_url.clone(),
                year: item.year,
                added_at: item.modified_ms,
                track_count: 0,
                total_duration_ms: 0,
                track_ids: Vec::new(),
                folder_path: folder_path.clone(),
                file_format: item.track.file_format.clone(),
            }
        });

        summary.track_count += 1;
        summary.total_duration_ms = summary
            .total_duration_ms
            .saturating_add(item.track.duration_ms);
        summary.track_ids.push(item.track.id);
        if summary.year.is_none() && item.year.is_some() {
            summary.year = item.year;
        }
        if item.modified_ms > summary.added_at {
            summary.added_at = item.modified_ms;
        }
        if summary.pic_url.is_empty() && !item.track.album.pic_url.is_empty() {
            summary.pic_url = item.track.album.pic_url.clone();
        }
        if summary.folder_path.is_none() && folder_path.is_some() {
            summary.folder_path = folder_path;
        }
    }

    order
        .into_iter()
        .filter_map(|k| map.remove(&k))
        .collect()
}

fn build_local_albums_from_tracks(tracks: &[Track]) -> Vec<LocalAlbumSummary> {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, LocalAlbumSummary> = HashMap::new();

    for track in tracks {
        let album_name = if track.album.name.trim().is_empty() {
            "未分类".to_string()
        } else {
            track.album.name.trim().to_string()
        };
        let album_artist = track
            .artists
            .first()
            .map(|a| a.name.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "未知艺人".to_string());
        let key = stable_local_album_key(&album_artist, &album_name);
        let folder_path = track
            .local_path
            .as_deref()
            .and_then(|p| Path::new(p).parent())
            .map(|p| p.to_string_lossy().to_string());
        let modified_ms = track
            .local_path
            .as_deref()
            .and_then(|p| fs::metadata(p).ok())
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let summary = map.entry(key.clone()).or_insert_with(|| {
            order.push(key.clone());
            LocalAlbumSummary {
                key: key.clone(),
                name: album_name.clone(),
                album_artist: album_artist.clone(),
                artists: vec![ArtistBrief {
                    id: 0,
                    name: album_artist.clone(),
                    mid: None,
                }],
                pic_url: track.album.pic_url.clone(),
                year: None,
                added_at: modified_ms,
                track_count: 0,
                total_duration_ms: 0,
                track_ids: Vec::new(),
                folder_path: folder_path.clone(),
                file_format: track.file_format.clone(),
            }
        });

        summary.track_count += 1;
        summary.total_duration_ms = summary
            .total_duration_ms
            .saturating_add(track.duration_ms);
        summary.track_ids.push(track.id);
        if modified_ms > summary.added_at {
            summary.added_at = modified_ms;
        }
        if summary.pic_url.is_empty() && !track.album.pic_url.is_empty() {
            summary.pic_url = track.album.pic_url.clone();
        }
        if summary.folder_path.is_none() && folder_path.is_some() {
            summary.folder_path = folder_path;
        }
    }

    order
        .into_iter()
        .filter_map(|k| map.remove(&k))
        .collect()
}

fn entry_from_track(track: &Track, cover_dir: &Path) -> Option<LocalEntry> {
    let audio_path = PathBuf::from(track.local_path.as_deref()?);
    let cover =
        find_cached_cover(track.id, cover_dir).or_else(|| find_sidecar_cover(audio_path.parent()));
    let (cover_path, cover_mime) = match cover {
        Some((path, mime)) => (Some(path), mime),
        None => (None, "image/jpeg".to_string()),
    };
    let lyrics_path = find_sidecar_lyrics(&audio_path);
    Some(LocalEntry {
        track: track.clone(),
        audio_path: audio_path.clone(),
        cover_path,
        cover_mime,
        lyrics_path,
        needs_transcode: needs_transcode_for(&track.file_format, &audio_path),
    })
}

fn needs_transcode_for(file_format: &str, path: &Path) -> bool {
    if !matches!(
        extension_lower(path).unwrap_or_default().as_str(),
        "m4a" | "mp4"
    ) {
        return false;
    }
    // AAC-in-MP4 is native to WebView2. ALAC and unknown MP4 audio profiles
    // take the Symphonia WAV bridge.
    !file_format.eq_ignore_ascii_case("AAC")
}

fn should_descend(entry: &DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return true;
    }
    let name = entry.file_name().to_string_lossy();
    if name.starts_with('.') {
        return false;
    }
    !matches!(
        name.to_ascii_lowercase().as_str(),
        "system volume information"
            | "$recycle.bin"
            | "node_modules"
            | "target"
            | "windows"
            | "program files"
            | "program files (x86)"
    )
}

fn extension_lower(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
}

fn infer_from_path(path: &Path, root: &Path) -> (String, String) {
    let Some(parent) = path.parent() else {
        return ("未知艺人".to_string(), "未分类".to_string());
    };
    let album = parent
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "未分类".to_string());

    let artist = parent
        .parent()
        .filter(|candidate| *candidate != root && candidate.starts_with(root))
        .and_then(Path::file_name)
        .map(|value| value.to_string_lossy().to_string())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "未知艺人".to_string());

    (artist, album)
}

fn clean_file_stem(path: &Path) -> String {
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "未知歌曲".to_string());

    // Common download naming: "1-02 Title", "07 Title", "[02] Title".
    let trimmed = stem.trim_start();
    let mut rest = trimmed;
    if let Some(stripped) = rest.strip_prefix('[').or_else(|| rest.strip_prefix('(')) {
        if stripped
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_digit())
        {
            rest = stripped;
        }
    }

    let had_bracket = rest.len() != trimmed.len();
    let mut stripped_prefix = false;
    while let Some((digits, tail)) = split_leading_digits(rest) {
        if !digits.is_empty() {
            // Do not mistake a year-like title ("1984 Song") for a track number.
            if digits.len() > 3 {
                break;
            }
            let next = tail
                .trim_start_matches(['.', '-', '_', ' '])
                .trim_start_matches([']', ')'])
                .trim_start();
            if next.is_empty() {
                break;
            }
            rest = next;
            stripped_prefix = true;
            if !rest.chars().next().is_some_and(|ch| ch.is_ascii_digit()) {
                break;
            }
        } else {
            break;
        }
    }
    let cleaned = if stripped_prefix || had_bracket {
        rest
    } else {
        trimmed
    }
    .trim();
    if cleaned.is_empty() {
        stem
    } else {
        cleaned.to_string()
    }
}

fn split_leading_digits(input: &str) -> Option<(&str, &str)> {
    let digits_end = input
        .char_indices()
        .take_while(|(_, ch)| ch.is_ascii_digit())
        .last()
        .map(|(idx, ch)| idx + ch.len_utf8())?;
    Some(input.split_at(digits_end))
}

fn find_sidecar_lyrics(audio_path: &Path) -> Option<PathBuf> {
    let parent = audio_path.parent()?;
    let stem = audio_path.file_stem()?.to_string_lossy();
    let mut candidates = Vec::new();
    for entry in fs::read_dir(parent).ok()?.flatten() {
        let path = entry.path();
        if !path.is_file() || !extension_lower(&path).is_some_and(|ext| ext == "lrc") {
            continue;
        }
        let Some(candidate_stem) = path.file_stem().map(|value| value.to_string_lossy()) else {
            continue;
        };
        if candidate_stem.eq_ignore_ascii_case(&stem) {
            candidates.push(path);
        }
    }
    candidates.sort_by_key(|path| {
        path.file_name()
            .map(|name| name.to_string_lossy().to_lowercase().contains("trans"))
            .unwrap_or(false)
    });
    candidates.into_iter().next()
}

fn find_cached_cover(track_id: u64, cover_dir: &Path) -> Option<(PathBuf, String)> {
    for (extension, mime) in [
        ("jpg", "image/jpeg"),
        ("jpeg", "image/jpeg"),
        ("png", "image/png"),
        ("webp", "image/webp"),
        ("gif", "image/gif"),
    ] {
        let path = cover_dir.join(format!("{track_id}.{extension}"));
        if path.is_file() {
            return Some((path, mime.to_string()));
        }
    }
    None
}

fn save_embedded_cover(
    track_id: u64,
    cover_dir: &Path,
    cover: Option<(Vec<u8>, String)>,
) -> Option<(PathBuf, String)> {
    let (bytes, mime) = cover?;
    let extension = match mime.as_str() {
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "jpg",
    };
    let path = cover_dir.join(format!("{track_id}.{extension}"));
    if fs::write(&path, bytes).is_err() {
        return None;
    }
    Some((path, mime))
}

fn find_sidecar_cover(directory: Option<&Path>) -> Option<(PathBuf, String)> {
    let directory = directory?;
    let entries = fs::read_dir(directory).ok()?;
    let preferred = ["cover", "folder", "front", "album", "albumart", "album art"];
    let mut candidates = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(extension) = extension_lower(&path) else {
            continue;
        };
        let mime = match extension.as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "webp" => "image/webp",
            "gif" => "image/gif",
            _ => continue,
        };
        let stem = path
            .file_stem()
            .map(|value| value.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if let Some(priority) = preferred.iter().position(|name| *name == stem) {
            candidates.push((priority, path, mime.to_string()));
        }
    }
    candidates.sort_by_key(|(priority, _, _)| *priority);
    candidates
        .into_iter()
        .next()
        .map(|(_, path, mime)| (path, mime))
}

fn inspect_mp4(path: &Path) -> (bool, Option<&'static str>) {
    let Ok(bytes) = read_head_tail(path, MP4_INSPECT_BYTES) else {
        return (false, None);
    };
    let encrypted = contains(&bytes, b"drms")
        || contains(&bytes, b"enca")
        || (contains(&bytes, b"sinf") && contains(&bytes, b"schm"))
        || (contains(&bytes, b"tenc") && contains(&bytes, b"pssh"));
    let codec = if contains(&bytes, b"alac") {
        Some("ALAC")
    } else if contains(&bytes, b"mp4a") {
        Some("AAC")
    } else {
        None
    };
    (encrypted, codec)
}

fn read_head_tail(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    let len = metadata.len();
    let mut head = Vec::new();
    File::open(path)
        .map_err(|e| e.to_string())?
        .take(limit.min(len))
        .read_to_end(&mut head)
        .map_err(|e| e.to_string())?;

    if len > limit {
        let mut file = File::open(path).map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(len - limit))
            .map_err(|e| e.to_string())?;
        let mut tail = Vec::new();
        file.take(limit)
            .read_to_end(&mut tail)
            .map_err(|e| e.to_string())?;
        head.extend_from_slice(&tail);
    }
    Ok(head)
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty()
        && haystack
            .windows(needle.len())
            .any(|window| window == needle)
}

fn stable_track_id(path: &Path) -> u64 {
    let normalized = path.to_string_lossy().replace('\\', "/").to_lowercase();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in normalized.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    LOCAL_TRACK_ID_BASE + (hash % LOCAL_TRACK_ID_SPACE)
}

fn read_text_file(path: &Path) -> Result<Option<String>, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Ok(None);
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Ok(Some(String::from_utf8_lossy(&bytes[3..]).to_string()));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, _, _) = UTF_16LE.decode(&bytes[2..]);
        return Ok(Some(text.to_string()));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, _, _) = UTF_16BE.decode(&bytes[2..]);
        return Ok(Some(text.to_string()));
    }
    if let Ok(text) = std::str::from_utf8(&bytes) {
        return Ok(Some(text.to_string()));
    }
    let (text, _, _) = GBK.decode(&bytes);
    Ok(Some(text.to_string()))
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

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::{clean_file_stem, contains, stable_track_id};
    use std::path::Path;

    #[test]
    fn cleans_track_number_prefixes() {
        assert_eq!(
            clean_file_stem(Path::new("1-02 Chaos Space Marine.m4a")),
            "Chaos Space Marine"
        );
        assert_eq!(
            clean_file_stem(Path::new("07 Discipline.m4a")),
            "Discipline"
        );
        assert_eq!(
            clean_file_stem(Path::new("Mark’s Theme.m4a")),
            "Mark’s Theme"
        );
    }

    #[test]
    fn mp4_box_matcher_is_literal() {
        assert!(contains(b"....alac....", b"alac"));
        assert!(!contains(b"alac", b"drms"));
    }

    #[test]
    fn parse_four_digit_year_handles_utf8_safely() {
        assert_eq!(super::parse_four_digit_year("2024"), Some(2024));
        assert_eq!(super::parse_four_digit_year("2024-05-01"), Some(2024));
        assert_eq!(super::parse_four_digit_year("  1999 "), Some(1999));
        assert_eq!(super::parse_four_digit_year("未知"), None);
        assert_eq!(super::parse_four_digit_year("二零二四年"), None);
        assert_eq!(super::parse_four_digit_year("年2024"), None);
        assert_eq!(super::parse_four_digit_year("1899"), None);
    }

    #[test]
    fn local_ids_stay_inside_js_safe_integer_range() {
        let id = stable_track_id(Path::new(r"E:\Music\Album\01 Track.m4a"));
        assert!(id >= 1_000_000_000_000_000);
        assert!(id <= 9_007_199_254_740_991);
    }

    #[test]
    #[ignore]
    fn scan_reference_library_smoke() {
        let root = std::env::var("ENCORE_LOCAL_SAMPLE")
            .expect("set ENCORE_LOCAL_SAMPLE to a local music folder");
        let cover_dir = std::env::temp_dir().join("encore-local-scan-smoke");
        let (snapshot, entries) =
            super::scan_library(Path::new(&root), &cover_dir).expect("scan should succeed");
        let alac_count = snapshot
            .tracks
            .iter()
            .filter(|track| track.file_format == "ALAC")
            .count();
        assert_eq!(alac_count, 19);
        assert!(snapshot.tracks.iter().all(|track| track.duration_ms > 0));
        assert!(snapshot
            .tracks
            .iter()
            .filter(|track| track.file_format == "ALAC")
            .all(|track| track.bit_depth == 24 && track.sample_rate > 0));
        assert!(entries.values().any(|entry| entry.lyrics_path.is_some()));
        assert!(entries.values().any(|entry| entry.cover_path.is_some()));
    }
}
