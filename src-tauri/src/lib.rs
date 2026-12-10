pub mod audio_proxy;
pub mod ncm;
pub mod state;
pub mod storage;
pub mod tray;

use std::sync::Arc;

use tauri::{Manager, State, WindowEvent};
use tokio::sync::RwLock;

use crate::audio_proxy::cache::{AudioCache, CacheStats};
use crate::audio_proxy::start_audio_proxy;
use crate::ncm::models::{
    LyricData, PlaylistDetail, PlaylistSummary, QrCheckResponse, QrKeyResponse, SearchResult,
    SongUrlData, Track, UserProfile,
};
use crate::ncm::NcmClient;
use crate::state::AppState;
use crate::storage::{AppSettings, PersistedPlaybackState, Storage};

#[tauri::command]
fn get_proxy_port(state: State<'_, AppState>) -> u16 {
    state.proxy_port
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.settings.read().await.clone())
}

#[tauri::command]
async fn save_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    state.cache.set_max_mb(settings.max_cache_mb);
    state.storage.save_settings(&settings)?;
    *state.settings.write().await = settings.clone();
    Ok(settings)
}

#[tauri::command]
fn get_playback_state(state: State<'_, AppState>) -> PersistedPlaybackState {
    state.storage.load_playback()
}

#[tauri::command]
fn save_playback_state(
    state: State<'_, AppState>,
    playback: PersistedPlaybackState,
) -> Result<(), String> {
    state.storage.save_playback(&playback)
}

#[tauri::command]
fn get_cache_stats(state: State<'_, AppState>) -> CacheStats {
    state.cache.stats()
}

#[tauri::command]
fn clear_audio_cache(state: State<'_, AppState>) -> CacheStats {
    state.cache.clear_all()
}

#[tauri::command]
async fn ncm_qr_key(state: State<'_, AppState>) -> Result<QrKeyResponse, String> {
    state.ncm.login_qr_key().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_qr_check(
    state: State<'_, AppState>,
    key: String,
) -> Result<QrCheckResponse, String> {
    let resp = state
        .ncm
        .login_qr_check(&key)
        .await
        .map_err(|e| e.to_string())?;
    if resp.code == 803 {
        let cookies = state.ncm.export_cookies().await;
        let _ = state.storage.save_cookies(&cookies);
    }
    Ok(resp)
}

#[tauri::command]
async fn ncm_login_cookie(
    state: State<'_, AppState>,
    raw_cookie: String,
) -> Result<UserProfile, String> {
    state.ncm.import_cookie_string(&raw_cookie).await;
    match state.ncm.account_info().await {
        Ok(Some(profile)) => {
            let cookies = state.ncm.export_cookies().await;
            let _ = state.storage.save_cookies(&cookies);
            Ok(profile)
        }
        Ok(None) => {
            state.ncm.clear_cookies().await;
            Err("Cookie 无效或已过期，请确认包含有效的 MUSIC_U".to_string())
        }
        Err(e) => {
            state.ncm.clear_cookies().await;
            Err(e.to_string())
        }
    }
}

#[tauri::command]
async fn ncm_logout(state: State<'_, AppState>) -> Result<(), String> {
    state.ncm.clear_cookies().await;
    let empty = std::collections::HashMap::new();
    state.storage.save_cookies(&empty)
}

#[tauri::command]
async fn ncm_account_info(state: State<'_, AppState>) -> Result<Option<UserProfile>, String> {
    state.ncm.account_info().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_user_playlists(
    state: State<'_, AppState>,
    uid: u64,
) -> Result<Vec<PlaylistSummary>, String> {
    state
        .ncm
        .user_playlists(uid)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_detail(
    state: State<'_, AppState>,
    id: u64,
) -> Result<PlaylistDetail, String> {
    state
        .ncm
        .playlist_detail(id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_daily_songs(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    state.ncm.daily_songs().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_recommend_playlists(
    state: State<'_, AppState>,
) -> Result<Vec<PlaylistSummary>, String> {
    state
        .ncm
        .recommend_playlists()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_personal_fm(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    state.ncm.personal_fm().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_fm_trash(state: State<'_, AppState>, song_id: u64) -> Result<(), String> {
    state.ncm.fm_trash(song_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_liked_ids(state: State<'_, AppState>, uid: u64) -> Result<Vec<u64>, String> {
    state.ncm.liked_song_ids(uid).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_like_song(
    state: State<'_, AppState>,
    song_id: u64,
    like: bool,
) -> Result<(), String> {
    state
        .ncm
        .like_song(song_id, like)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_add_track(
    state: State<'_, AppState>,
    playlist_id: u64,
    song_id: u64,
) -> Result<(), String> {
    state
        .ncm
        .playlist_add_track(playlist_id, song_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_search(
    state: State<'_, AppState>,
    keyword: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<SearchResult, String> {
    state
        .ncm
        .search(&keyword, limit.unwrap_or(40), offset.unwrap_or(0))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_lyric(state: State<'_, AppState>, song_id: u64) -> Result<LyricData, String> {
    state.ncm.lyric(song_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_song_url(
    state: State<'_, AppState>,
    song_id: u64,
    level: String,
) -> Result<SongUrlData, String> {
    state
        .ncm
        .song_url(song_id, &level)
        .await
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .try_init();

    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("music-lite"));
            let storage = Arc::new(Storage::new(data_dir));
            let cookies = storage.load_cookies();
            let settings = storage.load_settings();
            let cache = Arc::new(AudioCache::new(
                storage.audio_cache_dir(),
                settings.max_cache_mb,
            ));
            let ncm = NcmClient::new(cookies);

            let proxy_port = tauri::async_runtime::block_on(start_audio_proxy(
                ncm.clone(),
                cache.clone(),
            ))
            .expect("failed to start local audio proxy");

            app.manage(AppState {
                ncm,
                cache,
                proxy_port,
                storage,
                settings: RwLock::new(settings),
            });

            tray::setup_tray(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let close_to_tray = window
                    .app_handle()
                    .try_state::<AppState>()
                    .map(|s| tauri::async_runtime::block_on(async { s.settings.read().await.close_to_tray }))
                    .unwrap_or(true);
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_proxy_port,
            get_settings,
            save_settings,
            get_playback_state,
            save_playback_state,
            get_cache_stats,
            clear_audio_cache,
            ncm_qr_key,
            ncm_qr_check,
            ncm_login_cookie,
            ncm_logout,
            ncm_account_info,
            ncm_user_playlists,
            ncm_playlist_detail,
            ncm_daily_songs,
            ncm_recommend_playlists,
            ncm_personal_fm,
            ncm_fm_trash,
            ncm_liked_ids,
            ncm_like_song,
            ncm_playlist_add_track,
            ncm_search,
            ncm_lyric,
            ncm_song_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Music Lite");
}
