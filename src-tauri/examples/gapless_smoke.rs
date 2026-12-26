//! Phase B hardware smoke test for Encore's native Rust gapless WASAPI audio engine.
//!
//! Usage:
//!   # Automated self-test (synthetic continuous sine split + >5s pause device release & resume):
//!   cargo run --manifest-path src-tauri/Cargo.toml --example gapless_smoke -- --self-test --muted
//!
//!   # Audition real gapless album tracks (e.g., Dark Side of the Moon FLAC/ALAC/MP3/AAC):
//!   cargo run --manifest-path src-tauri/Cargo.toml --example gapless_smoke -- --seek-tail 10 --volume 0.35 "path/to/01.flac" "path/to/02.flac"

use std::collections::HashMap;
use std::f64::consts::TAU;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use encore_lib::audio_engine::types::{
    ClockSnapshot, EngineStateEvent, TrackSpec, TransitionEvent, TransitionReason,
};
use encore_lib::audio_engine::{AudioEngine, EngineEventSink};
use encore_lib::audio_proxy::cache::{new_in_flight_downloads, AudioCache};
use encore_lib::local::{LocalEntry, LocalLibrary, LocalLibrarySnapshot};
use encore_lib::ncm::models::{AlbumBrief, ArtistBrief, Track};
use encore_lib::ncm::NcmClient;

struct SmokeSink {
    transitions: Mutex<Vec<TransitionEvent>>,
    errors: Mutex<Vec<String>>,
    last_clock: Mutex<Option<ClockSnapshot>>,
    started_at: Instant,
}

impl SmokeSink {
    fn new() -> Self {
        Self {
            transitions: Mutex::new(Vec::new()),
            errors: Mutex::new(Vec::new()),
            last_clock: Mutex::new(None),
            started_at: Instant::now(),
        }
    }
}

impl EngineEventSink for SmokeSink {
    fn emit_clock(&self, snapshot: ClockSnapshot) {
        if let Ok(mut g) = self.last_clock.lock() {
            *g = Some(snapshot);
        }
    }

    fn emit_transition(&self, event: TransitionEvent) {
        let elapsed = self.started_at.elapsed().as_secs_f64();
        println!(
            "[{elapsed:6.3}s] EVENT audio:track-transition from={} to={} reason={:?} dur={:.3}s",
            event.from_track_nonce, event.to_track_nonce, event.reason, event.duration_sec
        );
        if let Ok(mut g) = self.transitions.lock() {
            g.push(event);
        }
    }

    fn emit_state(&self, event: EngineStateEvent) {
        if let Some(ref err) = event.error {
            let elapsed = self.started_at.elapsed().as_secs_f64();
            eprintln!("[{elapsed:6.3}s] EVENT audio:state ERROR nonce={}: {err}", event.track_nonce);
            if let Ok(mut g) = self.errors.lock() {
                g.push(err.clone());
            }
        }
    }
}

fn write_wav_f32(path: &Path, sr: u32, frames: &[[f32; 2]]) {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: sr,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::create(path, spec).expect("create wav");
    for f in frames {
        writer.write_sample(f[0]).unwrap();
        writer.write_sample(f[1]).unwrap();
    }
    writer.finalize().unwrap();
}

fn build_local_entry(id: u64, path: PathBuf) -> LocalEntry {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| format!("track-{id}"));
    LocalEntry {
        track: Track {
            id,
            name,
            artists: vec![ArtistBrief {
                id: 0,
                name: "Smoke Test".to_string(),
                mid: None,
            }],
            album: AlbumBrief {
                id: 0,
                name: "Gapless Smoke".to_string(),
                pic_url: String::new(),
                mid: None,
            },
            duration_ms: 0,
            fee: 0,
            reason: None,
            source: "local".to_string(),
            source_id: None,
            catalog_id: None,
            media_mid: None,
            local_path: Some(path.to_string_lossy().to_string()),
            file_format: String::new(),
            bit_depth: 0,
            sample_rate: 0,
            size_bytes: 0,
            origin: None,
        },
        audio_path: path,
        cover_path: None,
        cover_mime: String::new(),
        lyrics_path: None,
        needs_transcode: false,
    }
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut self_test = false;
    let mut muted = false;
    let mut volume = 0.25f32;
    let mut seek_tail_sec: Option<f64> = None;
    let mut test_pause_release = false;
    let mut files: Vec<PathBuf> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--self-test" => self_test = true,
            "--muted" => muted = true,
            "--test-pause-release" => test_pause_release = true,
            "--volume" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<f32>().ok()) {
                    volume = v.clamp(0.0, 1.0);
                }
            }
            "--seek-tail" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<f64>().ok()) {
                    seek_tail_sec = Some(v.max(1.0));
                }
            }
            other => files.push(PathBuf::from(other)),
        }
        i += 1;
    }

    if files.is_empty() {
        self_test = true;
    }

    #[cfg(windows)]
    match AudioEngine::probe_default_device() {
        Ok(mix) => println!(
            "Default WASAPI device mix format: {} Hz, {} ch, {}-bit, layout={:?}, block_align={}",
            mix.sample_rate, mix.channels, mix.bits_per_sample, mix.layout, mix.block_align
        ),
        Err(err) => {
            eprintln!("Failed to probe default WASAPI device: {err}");
            std::process::exit(1);
        }
    }

    let tmp_root = std::env::temp_dir().join(format!("encore_gapless_smoke_{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp_root);
    fs::create_dir_all(&tmp_root).unwrap();

    let cache_dir = tmp_root.join("audio-cache");
    let cache = Arc::new(AudioCache::new(cache_dir.clone(), 500));
    let local_library = Arc::new(LocalLibrary::new(
        tmp_root.join("local-library.json"),
        tmp_root.join("local-covers"),
    ));
    let in_flight = new_in_flight_downloads();
    let ncm = NcmClient::new(Default::default());
    let sink = Arc::new(SmokeSink::new());

    if self_test {
        test_pause_release = true;
        // Generate 3 continuous 44.1 kHz stereo sine segments (2.0s + 1.5s + 1.5s) cut at
        // non-zero-crossing points so any glitch or silence gap is immediately measurable.
        let sr = 44_100u32;
        let total = (sr as usize) * 5;
        let full: Vec<[f32; 2]> = (0..total)
            .map(|idx| {
                let t = idx as f64 / sr as f64;
                let s = (TAU * 440.0 * t).sin() as f32 * 0.25;
                [s, s]
            })
            .collect();
        let cut1 = 88_200 + 317;
        let cut2 = cut1 + 66_150 + 193;
        let p1 = tmp_root.join("part1.wav");
        let p2 = tmp_root.join("part2.wav");
        let p3 = tmp_root.join("part3.wav");
        write_wav_f32(&p1, sr, &full[..cut1]);
        write_wav_f32(&p2, sr, &full[cut1..cut2]);
        write_wav_f32(&p3, sr, &full[cut2..]);
        files = vec![p1, p2, p3];
    }

    let mut entries = HashMap::new();
    let mut tracks = Vec::new();
    let mut specs = Vec::new();
    for (idx, path) in files.iter().enumerate() {
        let id = 1_000_000_000_000_001 + idx as u64;
        let entry = build_local_entry(id, path.clone());
        tracks.push(entry.track.clone());
        entries.insert(id, entry);
        specs.push(TrackSpec {
            track_id: id,
            track_nonce: (idx + 1) as u64,
            is_local: true,
            audio_level: "lossless".to_string(),
            duration_ms: 0,
            source: "local".to_string(),
            source_id: None,
            media_mid: None,
        });
    }
    local_library
        .replace(
            LocalLibrarySnapshot {
                root: Some(tmp_root.to_string_lossy().to_string()),
                scanned_at: 0,
                tracks,
                albums: Vec::new(),
                total_bytes: 0,
                skipped_files: 0,
            },
            entries,
        )
        .unwrap();

    let rt_handle = tokio::runtime::Handle::current();
    let engine = AudioEngine::new(
        ncm,
        cache.clone(),
        local_library,
        in_flight,
        rt_handle,
        sink.clone(),
    )
    .expect("create AudioEngine");

    assert!(
        !engine.is_device_open(),
        "Idle AudioEngine must NOT open WASAPI device before playback starts"
    );

    engine.set_volume(volume, muted);

    let first = specs[0].clone();
    let t_open = Instant::now();
    let info0 = engine
        .load_track(first.clone(), 0.0, true)
        .await
        .expect("load first track");
    let open_ms = t_open.elapsed().as_millis();
    println!(
        "Loaded track 1 ({}) in {} ms: {} Hz, {} ch, dur={:.3}s (active WASAPI sr={} Hz)",
        files[0].display(),
        open_ms,
        info0.sample_rate,
        info0.channels,
        info0.duration_sec,
        engine.active_sample_rate()
    );

    if let Some(tail) = seek_tail_sec {
        if info0.duration_sec > tail + 1.0 {
            let target = info0.duration_sec - tail;
            let actual = engine.seek(target).expect("seek near tail");
            println!("Seeked track 1 to {actual:.3}s (tail={tail:.1}s)");
        }
    }

    if specs.len() >= 2 {
        engine.set_next(Some(specs[1].clone()));
    }

    // Optional >5s pause test: verify WASAPI handle releases for USB DAC sleep, then resumes at
    // exact position and still crosses the upcoming gapless boundary cleanly.
    if test_pause_release {
        tokio::time::sleep(Duration::from_millis(650)).await;
        engine.pause();
        let paused_pos = engine.current_position_sec();
        println!("Paused at {paused_pos:.3}s; waiting 5.6s to verify WASAPI device release...");
        tokio::time::sleep(Duration::from_millis(5600)).await;
        assert!(
            !engine.is_device_open(),
            "WASAPI device handle must be released after >5s continuous pause!"
        );
        println!("Verified: is_device_open() == false after >5s pause (USB DAC sleep ready)");

        engine.play().expect("resume after device release");
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert!(
            engine.is_device_open(),
            "WASAPI device must reopen on resume"
        );
        let resumed_pos = engine.current_position_sec();
        println!("Resumed at {resumed_pos:.3}s (paused at {paused_pos:.3}s)");
        assert!(
            (resumed_pos - paused_pos).abs() < 0.25,
            "Resume position drifted too far: paused={paused_pos:.3}s resumed={resumed_pos:.3}s"
        );
    }

    // Drive remaining track queue via `audio:track-transition` events.
    let mut current_idx = 0usize;
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        if Instant::now() > deadline {
            eprintln!("Timed out waiting for playback completion");
            break;
        }

        let transitions = sink.transitions.lock().unwrap().clone();
        if transitions.len() > current_idx {
            for ev in &transitions[current_idx..] {
                match ev.reason {
                    TransitionReason::Gapless => {
                        current_idx += 1;
                        if let Some(next_spec) = specs.get(current_idx + 1) {
                            engine.set_next(Some(next_spec.clone()));
                        } else {
                            engine.set_next(None);
                        }
                        if let Some(tail) = seek_tail_sec {
                            if ev.duration_sec > tail + 1.0 && current_idx + 1 < specs.len() {
                                tokio::time::sleep(Duration::from_millis(400)).await;
                                let _ = engine.seek(ev.duration_sec - tail);
                            }
                        }
                    }
                    TransitionReason::Ended => {
                        current_idx = specs.len();
                    }
                }
            }
        }

        if current_idx >= specs.len() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }

    let underruns = engine.underrun_count();
    let boundary_gap = engine.boundary_gap_samples();
    let cache_stats = cache.stats();
    let transitions = sink.transitions.lock().unwrap().clone();
    let errors = sink.errors.lock().unwrap().clone();

    println!("--- Phase B Smoke Summary ---");
    println!("transitions = {}", transitions.len());
    println!("underrun_count = {underruns}");
    println!("boundary_gap_samples = {boundary_gap}");
    println!("audio-cache files created = {} ({} bytes)", cache_stats.file_count, cache_stats.used_bytes);
    println!("errors = {errors:?}");

    engine.stop();
    let _ = fs::remove_dir_all(&tmp_root);

    assert!(errors.is_empty(), "Unexpected engine errors: {errors:?}");
    let expected_gapless = specs.len().saturating_sub(1);
    let actual_gapless = transitions
        .iter()
        .filter(|t| t.reason == TransitionReason::Gapless)
        .count();
    assert_eq!(
        actual_gapless, expected_gapless,
        "Expected {expected_gapless} gapless transitions, got {actual_gapless}"
    );
    assert_eq!(underruns, 0, "Expected underrun_count == 0, got {underruns}");
    assert_eq!(
        boundary_gap, 0,
        "Expected boundary_gap_samples == 0, got {boundary_gap}"
    );
    assert_eq!(
        cache_stats.file_count, 0,
        "Local playback (including ALAC) must NOT create any disk cache / WAV transcode files"
    );
    println!("PASS: Phase B gapless hardware smoke test succeeded!");
}
