pub mod decoder;
pub mod dsp_meter;
pub mod karaoke_mixer;
pub mod mp4_gapless;
pub mod resampler;
pub mod source;
pub mod spsc;
pub mod types;
#[cfg(windows)]
pub mod wasapi_out;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::audio_engine::decoder::GaplessDecoder;
use crate::audio_engine::dsp_meter::{DspMeter, SpectrumFrame};
use crate::audio_engine::karaoke_mixer::{DualStemWavReader, KaraokeMixer, DEFAULT_CROSSFADE_MS};
use crate::audio_engine::resampler::StreamingSincResampler;
use crate::audio_engine::source::{open_track_source, NcmUrlResolver, UrlResolver};
use crate::audio_engine::spsc::{AudioRingBuffer, BoundaryRing};
use crate::audio_engine::types::{
    BoundaryMarker, ClockSnapshot, DecodedTrackInfo, EngineError, EngineStateEvent, TrackSpec,
    TransitionEvent, TransitionReason,
};
#[cfg(windows)]
use crate::audio_engine::wasapi_out::{DeviceMixInfo, RenderNotify, WasapiOutput};
use crate::audio_proxy::cache::{AudioCache, InFlightDownloads};
use crate::local::LocalLibrary;
use crate::ncm::NcmClient;

/// Trigger next-track async preload when current track has `<= 15s` remaining.
const PRELOAD_REMAINING_THRESHOLD_SEC: f64 = 15.0;
/// Tracks shorter than 25s preload their successor immediately upon load.
const SHORT_TRACK_IMMEDIATE_PRELOAD_SEC: f64 = 25.0;
/// Pre-decode ~0.5s of initial PCM frames into `NextSlot` so boundary handoff is 0ms.
const NEXT_PREDECODE_DURATION_SEC: f64 = 0.5;
/// SPSC target fill watermark (~220ms) — keeps latency low and preserves maximum queue-edit window.
const SPSC_TARGET_FILL_MS: usize = 220;
/// Periodic `audio:clock` emission interval while playing (4 Hz = 250ms; 0 Hz when paused).
const CLOCK_TICK_INTERVAL: Duration = Duration::from_millis(250);

/// Event sink decoupling `AudioEngine` from Tauri so CLI smoke tests and unit tests can run
/// headless without a window.
pub trait EngineEventSink: Send + Sync + 'static {
    fn emit_clock(&self, snapshot: ClockSnapshot);
    fn emit_transition(&self, event: TransitionEvent);
    fn emit_state(&self, event: EngineStateEvent);
    fn emit_spectrum(&self, _frame: SpectrumFrame) {}
}

pub struct TauriEventSink {
    app: tauri::AppHandle,
}

impl TauriEventSink {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl EngineEventSink for TauriEventSink {
    fn emit_clock(&self, snapshot: ClockSnapshot) {
        if let Some(state) = self.app.try_state::<crate::state::AppState>() {
            state.smtc.sync_clock(
                snapshot.position_sec,
                snapshot.duration_sec,
                snapshot.is_playing,
            );
        }
        let _ = self.app.emit("audio:clock", snapshot);
    }

    fn emit_transition(&self, event: TransitionEvent) {
        let _ = self.app.emit("audio:track-transition", event);
    }

    fn emit_state(&self, event: EngineStateEvent) {
        let _ = self.app.emit("audio:state", event);
    }

    fn emit_spectrum(&self, frame: SpectrumFrame) {
        let _ = self.app.emit("audio:spectrum", frame);
    }
}

pub struct NoopEventSink;

impl EngineEventSink for NoopEventSink {
    fn emit_clock(&self, _snapshot: ClockSnapshot) {}
    fn emit_transition(&self, _event: TransitionEvent) {}
    fn emit_state(&self, _event: EngineStateEvent) {}
}

struct PreloadedTrack {
    spec: TrackSpec,
    info: DecodedTrackInfo,
    decoder: GaplessDecoder,
    predecoded_pcm: Vec<[f32; 2]>,
    next_gen: u64,
    cancel_flag: Arc<AtomicBool>,
}

struct ActiveTrackAnchor {
    track_nonce: u64,
    start_device_frame: u64,
    start_source_sec: f64,
    duration_sec: f64,
    device_sr: u32,
}

impl Default for ActiveTrackAnchor {
    fn default() -> Self {
        Self {
            track_nonce: 0,
            start_device_frame: 0,
            start_source_sec: 0.0,
            duration_sec: 0.0,
            device_sr: 48_000,
        }
    }
}

enum DecoderCommand {
    Load {
        spec: TrackSpec,
        info: DecodedTrackInfo,
        decoder: GaplessDecoder,
        cancel_flag: Arc<AtomicBool>,
        device_sr: u32,
        ring: Arc<AudioRingBuffer>,
        prefill_frames: usize,
        done: Arc<(Mutex<bool>, Condvar)>,
    },
    Seek {
        target_sec: f64,
        device_sr: u32,
        ring: Arc<AudioRingBuffer>,
        prefill_frames: usize,
        done: Arc<(Mutex<Option<Result<f64, String>>>, Condvar)>,
    },
    Stop {
        done: Arc<(Mutex<bool>, Condvar)>,
    },
    ClearRings {
        ring: Arc<AudioRingBuffer>,
        done: Arc<(Mutex<bool>, Condvar)>,
    },
    SetKaraoke {
        reader: Option<DualStemWavReader>,
        stem_key: Option<String>,
        vocal_level: f32,
        done: Arc<(Mutex<Option<Result<(), String>>>, Condvar)>,
    },
    SetKaraokeVocalLevel {
        vocal_level: f32,
    },
    SetVisualizerActive {
        active: bool,
    },
    Quit,
}

struct DecoderWake {
    mu: Mutex<DecoderWakeState>,
    cvar: Condvar,
}

struct DecoderWakeState {
    commands: VecDeque<DecoderCommand>,
    active: bool,
    ring_needs_fill: bool,
}

impl DecoderWake {
    fn new() -> Self {
        Self {
            mu: Mutex::new(DecoderWakeState {
                commands: VecDeque::new(),
                active: false,
                ring_needs_fill: false,
            }),
            cvar: Condvar::new(),
        }
    }

    fn wake_fill(&self) {
        if let Ok(mut guard) = self.mu.lock() {
            guard.ring_needs_fill = true;
            self.cvar.notify_one();
        }
    }

    fn set_active(&self, active: bool) {
        if let Ok(mut guard) = self.mu.lock() {
            guard.active = active;
            if active {
                guard.ring_needs_fill = true;
            }
            self.cvar.notify_one();
        }
    }

    fn push_command(&self, cmd: DecoderCommand) {
        if let Ok(mut guard) = self.mu.lock() {
            guard.commands.push_back(cmd);
            self.cvar.notify_one();
        }
    }
}

struct ClockWake {
    mu: Mutex<ClockWakeState>,
    cvar: Condvar,
}

struct ClockWakeState {
    playing: bool,
    quit: bool,
    pending_transitions: VecDeque<BoundaryMarker>,
    device_released_event: Option<(u64, Option<String>)>,
    default_device_switch: Option<(u64, bool)>,
    force_emit_clock: bool,
}

impl ClockWake {
    fn new() -> Self {
        Self {
            mu: Mutex::new(ClockWakeState {
                playing: false,
                quit: false,
                pending_transitions: VecDeque::new(),
                device_released_event: None,
                default_device_switch: None,
                force_emit_clock: false,
            }),
            cvar: Condvar::new(),
        }
    }

    fn notify_clock_now(&self) {
        if let Ok(mut g) = self.mu.lock() {
            g.force_emit_clock = true;
            self.cvar.notify_one();
        }
    }

    fn set_playing(&self, playing: bool) {
        if let Ok(mut g) = self.mu.lock() {
            g.playing = playing;
            g.force_emit_clock = true;
            self.cvar.notify_one();
        }
    }

    fn clear_pending_events(&self) {
        if let Ok(mut g) = self.mu.lock() {
            g.pending_transitions.clear();
            g.device_released_event = None;
        }
    }
}

struct NextSlotState {
    desired_spec: Option<TrackSpec>,
    preload_started_gen: u64,
    preloaded: Option<PreloadedTrack>,
    cancel_flag: Arc<AtomicBool>,
}

struct EngineCore {
    local_library: Arc<LocalLibrary>,
    cache: Arc<AudioCache>,
    in_flight: InFlightDownloads,
    resolver: Arc<dyn UrlResolver>,
    rt_handle: tokio::runtime::Handle,
    sink: Arc<dyn EngineEventSink>,

    load_gen: AtomicU64,
    next_gen: AtomicU64,
    current_load_cancel: Mutex<Arc<AtomicBool>>,

    /// Ring currently shared between decoder and WASAPI render thread.
    current_ring: Mutex<Arc<AudioRingBuffer>>,
    boundary_ring: Arc<BoundaryRing>,
    device_sr: AtomicU32,

    /// Playback state snapshot protected by short-lived locks (NEVER touched by render thread!).
    anchor: Mutex<ActiveTrackAnchor>,
    has_loaded_track: AtomicBool,
    is_playing: AtomicBool,
    /// Latest user/control-plane desired playback state (checked after async load/prefill
    /// so pausing during slow-network load never gets overwritten by a stale `auto_play`).
    desired_playing: AtomicBool,
    visualizer_active: AtomicBool,
    /// When true, WASAPI device was released (>5s pause or device invalidated) and `play()` must
    /// reopen WASAPI + seek decoder to `paused_source_sec` before starting.
    needs_reopen_seek: AtomicBool,
    paused_source_sec: Mutex<f64>,

    next_slot: Mutex<NextSlotState>,
    decoder_wake: Arc<DecoderWake>,
    clock_wake: Arc<ClockWake>,
}

impl EngineCore {
    fn compute_position_sec(&self, dac_played_frames: u64) -> (u64, f64, f64) {
        let anchor = self.anchor.lock().unwrap_or_else(|e| e.into_inner());
        let sr = anchor.device_sr.max(1) as f64;
        let pos = if self.needs_reopen_seek.load(Ordering::Acquire) {
            *self
                .paused_source_sec
                .lock()
                .unwrap_or_else(|e| e.into_inner())
        } else {
            let delta_frames = dac_played_frames.saturating_sub(anchor.start_device_frame);
            anchor.start_source_sec + (delta_frames as f64 / sr)
        };
        let clamped = if anchor.duration_sec > 0.0 {
            pos.clamp(0.0, anchor.duration_sec)
        } else {
            pos.max(0.0)
        };
        (anchor.track_nonce, clamped, anchor.duration_sec)
    }
}

fn spawn_next_preload_on(core: Arc<EngineCore>, spec: TrackSpec, gen: u64, cancel: Arc<AtomicBool>) {
    let rt = core.rt_handle.clone();
    rt.spawn(async move {
        if core.next_gen.load(Ordering::Acquire) != gen || cancel.load(Ordering::Acquire) {
            return;
        }
        let opened = match open_track_source(
            &spec,
            &core.local_library,
            core.cache.clone(),
            core.in_flight.clone(),
            core.resolver.clone(),
            core.rt_handle.clone(),
            cancel.clone(),
        )
        .await
        {
            Ok(s) => s,
            Err(EngineError::Cancelled) => return,
            Err(err) => {
                tracing::warn!(
                    track_id = spec.track_id,
                    nonce = spec.track_nonce,
                    "next-track preload source failed: {err}"
                );
                return;
            }
        };

        if core.next_gen.load(Ordering::Acquire) != gen || cancel.load(Ordering::Acquire) {
            return;
        }

        let cancel_blocking = cancel.clone();
        let decoded_res = tokio::task::spawn_blocking(move || -> Result<(GaplessDecoder, DecodedTrackInfo, Vec<[f32; 2]>), EngineError> {
            let mut dec = GaplessDecoder::open(opened.source, opened.ext_hint.as_deref())?;
            let info = dec.info();
            let target_frames =
                ((info.sample_rate as f64) * NEXT_PREDECODE_DURATION_SEC).round() as usize;
            let mut pcm = Vec::with_capacity(target_frames + 4096);
            while pcm.len() < target_frames {
                if cancel_blocking.load(Ordering::Acquire) {
                    return Err(EngineError::Cancelled);
                }
                if dec.decode_next_packet(&mut pcm)? == 0 {
                    break;
                }
            }
            Ok((dec, info, pcm))
        })
        .await;

        let Ok(Ok((decoder, info, predecoded_pcm))) = decoded_res else {
            return;
        };

        if core.next_gen.load(Ordering::Acquire) != gen || cancel.load(Ordering::Acquire) {
            return;
        }

        if let Ok(mut slot) = core.next_slot.lock() {
            if core.next_gen.load(Ordering::Acquire) == gen {
                slot.preloaded = Some(PreloadedTrack {
                    spec,
                    info,
                    decoder,
                    predecoded_pcm,
                    next_gen: gen,
                    cancel_flag: cancel,
                });
                tracing::debug!(next_gen = gen, "NextSlot preloaded and ready for gapless stitch");
            }
        }
    });
}

fn check_and_trigger_next_preload(core: &Arc<EngineCore>, remaining_sec: f64, duration_sec: f64) {
    let should_preload = remaining_sec <= PRELOAD_REMAINING_THRESHOLD_SEC
        || (duration_sec > 0.0 && duration_sec < SHORT_TRACK_IMMEDIATE_PRELOAD_SEC);
    if !should_preload {
        return;
    }

    let (spec, gen, cancel) = {
        let mut slot = core.next_slot.lock().unwrap_or_else(|e| e.into_inner());
        let Some(desired) = slot.desired_spec.clone() else {
            return;
        };
        let cur_gen = core.next_gen.load(Ordering::Acquire);
        if slot.preload_started_gen == cur_gen {
            return;
        }
        if slot
            .preloaded
            .as_ref()
            .is_some_and(|p| p.next_gen == cur_gen)
        {
            return;
        }
        slot.preload_started_gen = cur_gen;
        let cancel = Arc::new(AtomicBool::new(false));
        slot.cancel_flag.store(true, Ordering::Release);
        slot.cancel_flag = cancel.clone();
        (desired, cur_gen, cancel)
    };

    spawn_next_preload_on(core.clone(), spec, gen, cancel);
}

#[cfg(windows)]
struct EngineRenderNotify {
    decoder_wake: Arc<DecoderWake>,
    clock_wake: Arc<ClockWake>,
}

#[cfg(windows)]
impl RenderNotify for EngineRenderNotify {
    fn on_boundary_crossed(&self, marker: BoundaryMarker) {
        if let Ok(mut g) = self.clock_wake.mu.lock() {
            g.pending_transitions.push_back(marker);
            g.force_emit_clock = true;
            self.clock_wake.cvar.notify_one();
        }
    }

    fn wake_decoder(&self) {
        self.decoder_wake.wake_fill();
    }

    fn on_device_released(&self, last_dac_played: u64, invalidated_error: Option<String>) {
        if let Ok(mut g) = self.clock_wake.mu.lock() {
            g.device_released_event = Some((last_dac_played, invalidated_error));
            g.playing = false;
            g.force_emit_clock = true;
            self.clock_wake.cvar.notify_one();
        }
    }

    fn on_default_device_changed(&self, last_dac_played: u64, was_playing: bool) {
        if let Ok(mut g) = self.clock_wake.mu.lock() {
            g.default_device_switch = Some((last_dac_played, was_playing));
            g.force_emit_clock = true;
            self.clock_wake.cvar.notify_one();
        }
    }
}

/// Native Rust sample-accurate gapless audio engine.
pub struct AudioEngine {
    core: Arc<EngineCore>,
    #[cfg(windows)]
    wasapi: Arc<WasapiOutput>,
    decoder_thread: Option<JoinHandle<()>>,
    clock_thread: Option<JoinHandle<()>>,
}

impl AudioEngine {
    /// Creates a new `AudioEngine` wired to `NcmClient`, `AudioCache`, `LocalLibrary`, and a
    /// `TauriEventSink` (or custom `EngineEventSink`).
    ///
    /// Keeps 0 audio handles open and 0% CPU until playback actually starts.
    pub fn new(
        ncm: NcmClient,
        cache: Arc<AudioCache>,
        local_library: Arc<LocalLibrary>,
        in_flight: InFlightDownloads,
        rt_handle: tokio::runtime::Handle,
        sink: Arc<dyn EngineEventSink>,
    ) -> Result<Self, EngineError> {
        let resolver: Arc<dyn UrlResolver> = Arc::new(NcmUrlResolver::new(ncm));
        Self::with_resolver(cache, local_library, in_flight, resolver, rt_handle, sink)
    }

    pub fn with_resolver(
        cache: Arc<AudioCache>,
        local_library: Arc<LocalLibrary>,
        in_flight: InFlightDownloads,
        resolver: Arc<dyn UrlResolver>,
        rt_handle: tokio::runtime::Handle,
        sink: Arc<dyn EngineEventSink>,
    ) -> Result<Self, EngineError> {
        #[cfg(windows)]
        let initial_sr = WasapiOutput::probe_default_mix_format()
            .map(|m| m.sample_rate)
            .unwrap_or(48_000);
        #[cfg(not(windows))]
        let initial_sr = 48_000u32;

        let initial_ring = Arc::new(AudioRingBuffer::new(ring_frames_for_sr(initial_sr)));
        let boundary_ring = Arc::new(BoundaryRing::new());
        let decoder_wake = Arc::new(DecoderWake::new());
        let clock_wake = Arc::new(ClockWake::new());

        let core = Arc::new(EngineCore {
            local_library,
            cache,
            in_flight,
            resolver,
            rt_handle,
            sink,
            load_gen: AtomicU64::new(0),
            next_gen: AtomicU64::new(0),
            current_load_cancel: Mutex::new(Arc::new(AtomicBool::new(false))),
            current_ring: Mutex::new(initial_ring.clone()),
            boundary_ring: boundary_ring.clone(),
            device_sr: AtomicU32::new(initial_sr),
            anchor: Mutex::new(ActiveTrackAnchor {
                device_sr: initial_sr,
                ..Default::default()
            }),
            has_loaded_track: AtomicBool::new(false),
            is_playing: AtomicBool::new(false),
            desired_playing: AtomicBool::new(false),
            visualizer_active: AtomicBool::new(false),
            needs_reopen_seek: AtomicBool::new(false),
            paused_source_sec: Mutex::new(0.0),
            next_slot: Mutex::new(NextSlotState {
                desired_spec: None,
                preload_started_gen: 0,
                preloaded: None,
                cancel_flag: Arc::new(AtomicBool::new(false)),
            }),
            decoder_wake: decoder_wake.clone(),
            clock_wake: clock_wake.clone(),
        });

        #[cfg(windows)]
        let wasapi = Arc::new(WasapiOutput::spawn(
            initial_ring,
            boundary_ring,
            Arc::new(EngineRenderNotify {
                decoder_wake: decoder_wake.clone(),
                clock_wake: clock_wake.clone(),
            }),
        )?);

        let dec_core = core.clone();
        let decoder_thread = thread::Builder::new()
            .name("encore-audio-decoder".to_string())
            .spawn(move || decoder_thread_main(dec_core))
            .map_err(|err| EngineError::AudioOutput(format!("启动解码线程失败: {err}")))?;

        let clk_core = core.clone();
        #[cfg(windows)]
        let clk_wasapi = wasapi.clone();
        let clock_thread = thread::Builder::new()
            .name("encore-audio-clock".to_string())
            .spawn(move || {
                #[cfg(windows)]
                clock_thread_main(clk_core, clk_wasapi);
                #[cfg(not(windows))]
                let _ = clk_core;
            })
            .map_err(|err| EngineError::AudioOutput(format!("启动时钟线程失败: {err}")))?;

        Ok(Self {
            core,
            #[cfg(windows)]
            wasapi,
            decoder_thread: Some(decoder_thread),
            clock_thread: Some(clock_thread),
        })
    }

    /// Loads a track immediately, invalidating any in-flight load/preload via generational guards.
    pub async fn load_track(
        &self,
        spec: TrackSpec,
        start_sec: f64,
        auto_play: bool,
    ) -> Result<DecodedTrackInfo, EngineError> {
        let my_gen = self.core.load_gen.fetch_add(1, Ordering::AcqRel) + 1;
        self.core.desired_playing.store(auto_play, Ordering::Release);

        // Cancel any previous in-flight load and next-track preload immediately.
        let load_cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut g) = self.core.current_load_cancel.lock() {
            g.store(true, Ordering::Release);
            *g = load_cancel.clone();
        }
        self.invalidate_next_slot(true);

        self.core.sink.emit_state(EngineStateEvent {
            track_nonce: spec.track_nonce,
            buffering: true,
            error: None,
        });

        let opened = match open_track_source(
            &spec,
            &self.core.local_library,
            self.core.cache.clone(),
            self.core.in_flight.clone(),
            self.core.resolver.clone(),
            self.core.rt_handle.clone(),
            load_cancel.clone(),
        )
        .await
        {
            Ok(s) => s,
            Err(EngineError::Cancelled) => return Err(EngineError::Cancelled),
            Err(err) => {
                if self.core.load_gen.load(Ordering::Acquire) == my_gen {
                    self.core.sink.emit_state(EngineStateEvent {
                        track_nonce: spec.track_nonce,
                        buffering: false,
                        error: Some(err.to_string()),
                    });
                }
                return Err(err);
            }
        };

        if self.core.load_gen.load(Ordering::Acquire) != my_gen {
            return Err(EngineError::Cancelled);
        }

        let start_clamped = start_sec.max(0.0);
        let decoded = tokio::task::spawn_blocking(move || -> Result<(GaplessDecoder, DecodedTrackInfo, f64), EngineError> {
            let mut dec = GaplessDecoder::open(opened.source, opened.ext_hint.as_deref())?;
            let actual_start = if start_clamped > 0.001 {
                dec.seek(start_clamped).unwrap_or(0.0)
            } else {
                0.0
            };
            let info = dec.info();
            Ok((dec, info, actual_start))
        })
        .await
        .map_err(|err| EngineError::Decode(format!("解码初始化任务失败: {err}")))?;

        let (decoder, info, actual_start) = match decoded {
            Ok(v) => v,
            Err(err) => {
                if self.core.load_gen.load(Ordering::Acquire) == my_gen {
                    self.core.sink.emit_state(EngineStateEvent {
                        track_nonce: spec.track_nonce,
                        buffering: false,
                        error: Some(err.to_string()),
                    });
                }
                return Err(err);
            }
        };

        if self.core.load_gen.load(Ordering::Acquire) != my_gen {
            return Err(EngineError::Cancelled);
        }

        // Run blocking WASAPI park/open + decoder prefill off the Tokio worker pool so slow
        // network prefill never stalls async tasks.
        let core = self.core.clone();
        #[cfg(windows)]
        let wasapi = self.wasapi.clone();
        let spec_clone = spec.clone();
        tokio::task::spawn_blocking(move || -> Result<(), EngineError> {
            if core.load_gen.load(Ordering::Acquire) != my_gen {
                return Err(EngineError::Cancelled);
            }

            // Park WASAPI cleanly and drop stale boundary transitions before resetting decoder.
            #[cfg(windows)]
            {
                wasapi.park_and_reset_stream();
            }
            core.clock_wake.clear_pending_events();
            core.decoder_wake.set_active(false);

            let want_play_before = core.desired_playing.load(Ordering::Acquire);
            let mut device_opened = false;
            let device_sr = if want_play_before {
                #[cfg(windows)]
                {
                    let mix = wasapi.ensure_device_open()?;
                    device_opened = true;
                    mix.sample_rate
                }
                #[cfg(not(windows))]
                {
                    device_opened = true;
                    48_000
                }
            } else {
                #[cfg(windows)]
                {
                    WasapiOutput::probe_default_mix_format()
                        .map(|m| m.sample_rate)
                        .unwrap_or(48_000)
                }
                #[cfg(not(windows))]
                {
                    48_000
                }
            };

            let ring = prepare_ring_for_sr_inner(
                &core,
                #[cfg(windows)]
                &wasapi,
                device_sr,
            );

            let prefill_frames = if want_play_before {
                (device_sr as usize * 150) / 1000
            } else {
                0
            };

            let done = Arc::new((Mutex::new(false), Condvar::new()));
            core.decoder_wake.push_command(DecoderCommand::Load {
                spec: spec_clone.clone(),
                info,
                decoder,
                cancel_flag: load_cancel,
                device_sr,
                ring,
                prefill_frames,
                done: done.clone(),
            });
            wait_bool_done(&done);

            if core.load_gen.load(Ordering::Acquire) != my_gen {
                return Err(EngineError::Cancelled);
            }

            let effective_duration = if info.duration_sec > 0.0 {
                info.duration_sec
            } else {
                spec_clone.duration_ms as f64 / 1000.0
            };

            {
                let mut anchor = core.anchor.lock().unwrap_or_else(|e| e.into_inner());
                *anchor = ActiveTrackAnchor {
                    track_nonce: spec_clone.track_nonce,
                    start_device_frame: 0,
                    start_source_sec: actual_start,
                    duration_sec: effective_duration,
                    device_sr,
                };
            }
            *core
                .paused_source_sec
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = actual_start;
            core.has_loaded_track.store(true, Ordering::Release);

            // Re-check latest desired playback state in case user paused/played mid-load.
            let should_play_now = core.desired_playing.load(Ordering::Acquire);
            if should_play_now && !device_opened {
                #[cfg(windows)]
                {
                    wasapi.ensure_device_open()?;
                    device_opened = true;
                }
            }
            let can_start = should_play_now && device_opened;
            core.needs_reopen_seek.store(!can_start, Ordering::Release);

            core.sink.emit_state(EngineStateEvent {
                track_nonce: spec_clone.track_nonce,
                buffering: false,
                error: None,
            });

            if can_start {
                core.is_playing.store(true, Ordering::Release);
                core.decoder_wake.set_active(true);
                #[cfg(windows)]
                wasapi.play();
                core.clock_wake.set_playing(true);
            } else {
                core.is_playing.store(false, Ordering::Release);
                core.clock_wake.set_playing(false);
                core.sink.emit_clock(ClockSnapshot {
                    track_nonce: spec_clone.track_nonce,
                    position_sec: actual_start,
                    duration_sec: effective_duration,
                    is_playing: false,
                });
            }

            let remaining = (effective_duration - actual_start).max(0.0);
            check_and_trigger_next_preload(&core, remaining, effective_duration);
            Ok(())
        })
        .await
        .map_err(|err| EngineError::AudioOutput(format!("提交音轨加载任务失败: {err}")))??;

        Ok(info)
    }

    /// Declares (or clears) the successor track for gapless stitching.
    /// Idempotent when `slot_fingerprint` is unchanged; immediately cancels stale preload if changed.
    pub fn set_next(&self, spec: Option<TrackSpec>) {
        let changed = {
            let mut slot = self.core.next_slot.lock().unwrap_or_else(|e| e.into_inner());
            let same = match (&slot.desired_spec, &spec) {
                (Some(a), Some(b)) => a.slot_fingerprint() == b.slot_fingerprint(),
                (None, None) => true,
                _ => false,
            };
            if same {
                false
            } else {
                self.core.next_gen.fetch_add(1, Ordering::AcqRel);
                slot.cancel_flag.store(true, Ordering::Release);
                slot.cancel_flag = Arc::new(AtomicBool::new(false));
                slot.preloaded = None;
                slot.preload_started_gen = 0;
                slot.desired_spec = spec;
                true
            }
        };

        if changed && self.core.has_loaded_track.load(Ordering::Acquire) {
            let dac = self.dac_played_frames();
            let (_, pos, dur) = self.core.compute_position_sec(dac);
            let remaining = (dur - pos).max(0.0);
            check_and_trigger_next_preload(&self.core, remaining, dur);
        }
    }

    pub fn play(&self) -> Result<(), EngineError> {
        self.core.desired_playing.store(true, Ordering::Release);
        if !self.core.has_loaded_track.load(Ordering::Acquire) {
            return Ok(());
        }

        #[cfg(windows)]
        let must_reopen = self.core.needs_reopen_seek.load(Ordering::Acquire)
            || !self.wasapi.is_device_open();
        #[cfg(not(windows))]
        let must_reopen = self.core.needs_reopen_seek.load(Ordering::Acquire);

        if must_reopen {
            // Reopen WASAPI on the current system default endpoint and seek decoder to exact
            // `paused_source_sec` so `total_written_frames = 0` matches `BoundaryRing` cleanly.
            let resume_sec = *self
                .core
                .paused_source_sec
                .lock()
                .unwrap_or_else(|e| e.into_inner());

            #[cfg(windows)]
            let device_sr = {
                self.wasapi.park_and_reset_stream();
                let mix = self.wasapi.ensure_device_open()?;
                mix.sample_rate
            };
            #[cfg(not(windows))]
            let device_sr = 48_000u32;

            self.core.clock_wake.clear_pending_events();
            self.core.decoder_wake.set_active(false);
            let ring = self.prepare_ring_for_sr(device_sr);

            let prefill_frames = (device_sr as usize * 150) / 1000;
            let done = Arc::new((Mutex::new(None), Condvar::new()));
            self.core.decoder_wake.push_command(DecoderCommand::Seek {
                target_sec: resume_sec,
                device_sr,
                ring,
                prefill_frames,
                done: done.clone(),
            });
            let actual_sec = wait_result_done(&done).unwrap_or(resume_sec);

            {
                let mut anchor = self.core.anchor.lock().unwrap_or_else(|e| e.into_inner());
                anchor.start_device_frame = 0;
                anchor.start_source_sec = actual_sec;
                anchor.device_sr = device_sr;
            }
            self.core.needs_reopen_seek.store(false, Ordering::Release);

            // Re-check next-track preload in case resuming near end of track.
            let (_, pos, dur) = self.core.compute_position_sec(0);
            check_and_trigger_next_preload(&self.core, (dur - pos).max(0.0), dur);
        }

        self.core.is_playing.store(true, Ordering::Release);
        self.core.decoder_wake.set_active(true);
        #[cfg(windows)]
        self.wasapi.play();
        self.core.clock_wake.set_playing(true);
        Ok(())
    }

    pub fn pause(&self) {
        self.core.desired_playing.store(false, Ordering::Release);
        if !self.core.has_loaded_track.load(Ordering::Acquire) {
            return;
        }
        let dac = self.dac_played_frames();
        let (nonce, pos, dur) = self.core.compute_position_sec(dac);
        *self
            .core
            .paused_source_sec
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = pos;

        self.core.is_playing.store(false, Ordering::Release);
        self.core.decoder_wake.set_active(false);
        #[cfg(windows)]
        self.wasapi.pause();
        self.core.clock_wake.set_playing(false);
        self.core.sink.emit_clock(ClockSnapshot {
            track_nonce: nonce,
            position_sec: pos,
            duration_sec: dur,
            is_playing: false,
        });
    }

    pub fn seek(&self, seconds: f64) -> Result<f64, EngineError> {
        if !self.core.has_loaded_track.load(Ordering::Acquire) {
            return Ok(0.0);
        }
        let was_playing = self.core.is_playing.load(Ordering::Acquire);

        #[cfg(windows)]
        self.wasapi.park_and_reset_stream();
        self.core.clock_wake.clear_pending_events();
        self.core.decoder_wake.set_active(false);

        let device_sr = if was_playing {
            #[cfg(windows)]
            {
                self.wasapi.ensure_device_open()?.sample_rate
            }
            #[cfg(not(windows))]
            {
                48_000
            }
        } else {
            self.core.device_sr.load(Ordering::Acquire).max(44_100)
        };

        let ring = self.prepare_ring_for_sr(device_sr);

        let prefill_frames = if was_playing {
            (device_sr as usize * 150) / 1000
        } else {
            0
        };
        let done = Arc::new((Mutex::new(None), Condvar::new()));
        self.core.decoder_wake.push_command(DecoderCommand::Seek {
            target_sec: seconds.max(0.0),
            device_sr,
            ring,
            prefill_frames,
            done: done.clone(),
        });
        let actual_sec = wait_result_done(&done)?;

        let (nonce, dur) = {
            let mut anchor = self.core.anchor.lock().unwrap_or_else(|e| e.into_inner());
            anchor.start_device_frame = 0;
            anchor.start_source_sec = actual_sec;
            anchor.device_sr = device_sr;
            (anchor.track_nonce, anchor.duration_sec)
        };
        *self
            .core
            .paused_source_sec
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = actual_sec;
        self.core.needs_reopen_seek.store(!was_playing, Ordering::Release);

        if was_playing {
            self.core.decoder_wake.set_active(true);
            #[cfg(windows)]
            self.wasapi.play();
            self.core.clock_wake.notify_clock_now();
        } else {
            self.core.sink.emit_clock(ClockSnapshot {
                track_nonce: nonce,
                position_sec: actual_sec,
                duration_sec: dur,
                is_playing: false,
            });
        }

        let remaining = (dur - actual_sec).max(0.0);
        check_and_trigger_next_preload(&self.core, remaining, dur);
        Ok(actual_sec)
    }

    pub fn set_volume(&self, volume: f32, muted: bool) {
        #[cfg(windows)]
        self.wasapi.set_volume(volume, muted);
        #[cfg(not(windows))]
        let _ = (volume, muted);
    }

    pub fn stop(&self) {
        self.core.load_gen.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut g) = self.core.current_load_cancel.lock() {
            g.store(true, Ordering::Release);
            *g = Arc::new(AtomicBool::new(false));
        }
        self.invalidate_next_slot(true);

        self.core.desired_playing.store(false, Ordering::Release);
        self.core.is_playing.store(false, Ordering::Release);
        self.core.has_loaded_track.store(false, Ordering::Release);
        self.core.needs_reopen_seek.store(false, Ordering::Release);
        self.core.decoder_wake.set_active(false);
        #[cfg(windows)]
        self.wasapi.park_and_reset_stream();
        #[cfg(windows)]
        self.wasapi.stop();
        self.core.clock_wake.clear_pending_events();

        let done = Arc::new((Mutex::new(false), Condvar::new()));
        self.core
            .decoder_wake
            .push_command(DecoderCommand::Stop { done: done.clone() });
        wait_bool_done(&done);

        self.core.clock_wake.set_playing(false);
    }

    /// Enable, switch, or disable native dual-stem karaoke mixing (`stem_key = None` fades back to
    /// original audio over 25ms; `Some(key)` opens cached `inst.wav` + `vocal.wav` and crossfades in).
    pub fn set_karaoke(
        &self,
        stem_key: Option<String>,
        vocal_level: f32,
    ) -> Result<(), EngineError> {
        let reader = if let Some(ref key) = stem_key {
            let Some((inst, vocal)) = self.core.cache.lookup_karaoke_stems(key) else {
                return Err(EngineError::SourceUnavailable(format!(
                    "找不到伴奏双轨缓存: {key}"
                )));
            };
            Some(DualStemWavReader::open(&inst.path, &vocal.path)?)
        } else {
            None
        };

        let done = Arc::new((Mutex::new(None), Condvar::new()));
        self.core.decoder_wake.push_command(DecoderCommand::SetKaraoke {
            reader,
            stem_key,
            vocal_level,
            done: done.clone(),
        });
        wait_unit_result_done(&done)
    }

    pub fn set_karaoke_vocal_level(&self, vocal_level: f32) {
        self.core
            .decoder_wake
            .push_command(DecoderCommand::SetKaraokeVocalLevel { vocal_level });
    }

    pub fn set_visualizer_active(&self, active: bool) {
        self.core.visualizer_active.store(active, Ordering::Release);
        self.core
            .decoder_wake
            .push_command(DecoderCommand::SetVisualizerActive { active });
    }

    pub fn current_position_sec(&self) -> f64 {
        let dac = self.dac_played_frames();
        self.core.compute_position_sec(dac).1
    }

    pub fn is_playing(&self) -> bool {
        self.core.is_playing.load(Ordering::Acquire)
    }

    #[cfg(windows)]
    pub fn is_device_open(&self) -> bool {
        self.wasapi.is_device_open()
    }

    #[cfg(windows)]
    pub fn active_sample_rate(&self) -> u32 {
        self.wasapi.active_sample_rate()
    }

    #[cfg(windows)]
    pub fn underrun_count(&self) -> u64 {
        self.wasapi.underrun_count()
    }

    #[cfg(windows)]
    pub fn boundary_gap_samples(&self) -> u64 {
        self.wasapi.boundary_gap_samples()
    }

    #[cfg(windows)]
    pub fn reset_diagnostics(&self) {
        self.wasapi.reset_diagnostics();
    }

    #[cfg(windows)]
    pub fn probe_default_device() -> Result<DeviceMixInfo, EngineError> {
        WasapiOutput::probe_default_mix_format()
    }

    fn dac_played_frames(&self) -> u64 {
        #[cfg(windows)]
        {
            self.wasapi.dac_played_frames()
        }
        #[cfg(not(windows))]
        {
            0
        }
    }

    fn prepare_ring_for_sr(&self, device_sr: u32) -> Arc<AudioRingBuffer> {
        prepare_ring_for_sr_inner(
            &self.core,
            #[cfg(windows)]
            &self.wasapi,
            device_sr,
        )
    }

    fn invalidate_next_slot(&self, clear_desired: bool) {
        self.core.next_gen.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut slot) = self.core.next_slot.lock() {
            slot.cancel_flag.store(true, Ordering::Release);
            slot.cancel_flag = Arc::new(AtomicBool::new(false));
            slot.preloaded = None;
            slot.preload_started_gen = 0;
            if clear_desired {
                slot.desired_spec = None;
            }
        }
    }
}

fn prepare_ring_for_sr_inner(
    core: &EngineCore,
    #[cfg(windows)] wasapi: &WasapiOutput,
    device_sr: u32,
) -> Arc<AudioRingBuffer> {
    let needed_cap = ring_frames_for_sr(device_sr).next_power_of_two();
    core.device_sr.store(device_sr, Ordering::Release);
    let mut guard = core
        .current_ring
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if guard.capacity() != needed_cap {
        let new_ring = Arc::new(AudioRingBuffer::new(needed_cap));
        *guard = new_ring.clone();
        #[cfg(windows)]
        wasapi.set_ring(new_ring.clone());
        new_ring
    } else {
        guard.clone()
    }
}

impl Drop for AudioEngine {
    fn drop(&mut self) {
        self.stop();
        self.core.decoder_wake.push_command(DecoderCommand::Quit);
        if let Ok(mut g) = self.core.clock_wake.mu.lock() {
            g.quit = true;
            self.core.clock_wake.cvar.notify_one();
        }
        if let Some(h) = self.decoder_thread.take() {
            let _ = h.join();
        }
        if let Some(h) = self.clock_thread.take() {
            let _ = h.join();
        }
    }
}

fn ring_frames_for_sr(sr: u32) -> usize {
    // >= 250ms power-of-two capacity (e.g., 48kHz -> 16384 frames ≈ 341ms; 96kHz -> 32768 frames).
    ((sr as usize).max(44_100) / 4).max(16_384)
}

fn target_fill_frames_for_sr(sr: u32, ring_cap: usize) -> usize {
    let desired = ((sr as usize) * SPSC_TARGET_FILL_MS) / 1000;
    desired.min(ring_cap.saturating_sub(256)).max(1024)
}

fn wait_bool_done(done: &(Mutex<bool>, Condvar)) {
    let mut g = done.0.lock().unwrap_or_else(|e| e.into_inner());
    while !*g {
        g = done.1.wait(g).unwrap_or_else(|e| e.into_inner());
    }
}

fn wait_result_done(done: &(Mutex<Option<Result<f64, String>>>, Condvar)) -> Result<f64, EngineError> {
    let mut g = done.0.lock().unwrap_or_else(|e| e.into_inner());
    loop {
        if let Some(res) = g.take() {
            return res.map_err(EngineError::Seek);
        }
        g = done.1.wait(g).unwrap_or_else(|e| e.into_inner());
    }
}

fn wait_unit_result_done(
    done: &(Mutex<Option<Result<(), String>>>, Condvar),
) -> Result<(), EngineError> {
    let mut g = done.0.lock().unwrap_or_else(|e| e.into_inner());
    loop {
        if let Some(res) = g.take() {
            return res.map_err(EngineError::Decode);
        }
        g = done.1.wait(g).unwrap_or_else(|e| e.into_inner());
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum KaraokeCrossfadeMode {
    FadingIn { remaining: usize },
    SteadyWet,
    FadingOut,
}

fn crossfade_frames_for_sr(sample_rate: u32) -> usize {
    ((sample_rate.max(1) as f64 * DEFAULT_CROSSFADE_MS as f64) / 1000.0)
        .round()
        .max(1.0) as usize
}

struct ActiveKaraokeState {
    stem_key: String,
    reader: DualStemWavReader,
    prev_reader: Option<DualStemWavReader>,
    stem_switch_remaining: usize,
    same_rate: bool,
    mode: KaraokeCrossfadeMode,
    mixer: KaraokeMixer,
    wet_resampler: Option<StreamingSincResampler>,
    crossfade_dev: KaraokeMixer,
    wet_dev_buf: Vec<[f32; 2]>,
    wet_dev_offset: usize,
    dry_dev_scratch: Vec<[f32; 2]>,
    zero_dev_scratch: Vec<[f32; 2]>,
    inst_scratch: Vec<[f32; 2]>,
    vocal_scratch: Vec<[f32; 2]>,
    prev_inst_scratch: Vec<[f32; 2]>,
    prev_vocal_scratch: Vec<[f32; 2]>,
    prev_wet_scratch: Vec<[f32; 2]>,
    mix_scratch: Vec<[f32; 2]>,
}

impl ActiveKaraokeState {
    fn new(
        stem_key: String,
        reader: DualStemWavReader,
        src_sr: u32,
        device_sr: u32,
        vocal_level: f32,
    ) -> Self {
        let stem_sr = reader.sample_rate();
        let same_rate = src_sr == stem_sr;
        let mut mixer = KaraokeMixer::new(stem_sr, vocal_level);
        let mut crossfade_dev = KaraokeMixer::new(device_sr, 0.0);
        let (wet_resampler, mode) = if same_rate {
            mixer.fade_in();
            (
                None,
                KaraokeCrossfadeMode::FadingIn {
                    remaining: crossfade_frames_for_sr(stem_sr),
                },
            )
        } else {
            mixer.snap_wet(true);
            crossfade_dev.fade_in();
            (
                Some(StreamingSincResampler::new(stem_sr, device_sr)),
                KaraokeCrossfadeMode::FadingIn {
                    remaining: crossfade_frames_for_sr(device_sr),
                },
            )
        };

        Self {
            stem_key,
            reader,
            prev_reader: None,
            stem_switch_remaining: 0,
            same_rate,
            mode,
            mixer,
            wet_resampler,
            crossfade_dev,
            wet_dev_buf: Vec::with_capacity(4096),
            wet_dev_offset: 0,
            dry_dev_scratch: Vec::with_capacity(4096),
            zero_dev_scratch: Vec::with_capacity(4096),
            inst_scratch: Vec::with_capacity(2048),
            vocal_scratch: Vec::with_capacity(2048),
            prev_inst_scratch: Vec::with_capacity(2048),
            prev_vocal_scratch: Vec::with_capacity(2048),
            prev_wet_scratch: Vec::with_capacity(2048),
            mix_scratch: Vec::with_capacity(2048),
        }
    }

    fn switch_stem(&mut self, new_key: String, new_reader: DualStemWavReader, vocal_level: f32) {
        let stem_sr = new_reader.sample_rate();
        let old_reader = std::mem::replace(&mut self.reader, new_reader);
        self.prev_reader = Some(old_reader);
        self.stem_key = new_key;
        self.stem_switch_remaining = crossfade_frames_for_sr(stem_sr);
        self.mode = KaraokeCrossfadeMode::SteadyWet;
        self.mixer.set_sample_rate(stem_sr);
        self.mixer.set_vocal_level(vocal_level);
        self.mixer.snap_wet(false);
        self.mixer.fade_in();
        self.crossfade_dev.snap_wet(true);
        self.wet_dev_buf.clear();
        self.wet_dev_offset = 0;
    }

    fn on_seek(&mut self, target_sec: f64, device_sr: u32) -> Result<(), EngineError> {
        self.reader.seek_sec(target_sec)?;
        self.prev_reader = None;
        self.stem_switch_remaining = 0;
        self.wet_dev_buf.clear();
        self.wet_dev_offset = 0;
        self.crossfade_dev.set_sample_rate(device_sr);
        if !self.same_rate {
            self.wet_resampler = Some(StreamingSincResampler::new(
                self.reader.sample_rate(),
                device_sr,
            ));
        }
        self.mode = KaraokeCrossfadeMode::SteadyWet;
        self.mixer.snap_wet(true);
        self.crossfade_dev.snap_wet(true);
        Ok(())
    }

    fn begin_fade_out(&mut self) {
        self.prev_reader = None;
        self.stem_switch_remaining = 0;
        self.mode = KaraokeCrossfadeMode::FadingOut;
        if self.same_rate {
            self.mixer.fade_out();
        } else {
            self.mixer.snap_wet(true);
            self.crossfade_dev.fade_out();
        }
    }

    fn set_vocal_level(&mut self, level: f32) {
        self.mixer.set_vocal_level(level);
    }

    fn pump_wet_dev(&mut self, min_frames: usize) -> Result<bool, EngineError> {
        const CHUNK: usize = 512;
        while self.wet_dev_buf.len().saturating_sub(self.wet_dev_offset) < min_frames {
            let n = self
                .reader
                .read_frames(CHUNK, &mut self.inst_scratch, &mut self.vocal_scratch)?;
            if n == 0 {
                return Ok(false);
            }
            self.mix_scratch.clear();
            self.mixer.mix_block(
                None,
                &self.inst_scratch[..n],
                &self.vocal_scratch[..n],
                &mut self.mix_scratch,
            );
            if let Some(ref mut wr) = self.wet_resampler {
                wr.process(&self.mix_scratch, &mut self.wet_dev_buf);
            }
        }
        Ok(true)
    }

    fn compact_wet_dev_buf(&mut self) {
        if self.wet_dev_offset >= self.wet_dev_buf.len() {
            self.wet_dev_buf.clear();
            self.wet_dev_offset = 0;
        } else if self.wet_dev_offset >= 4096 {
            self.wet_dev_buf.drain(..self.wet_dev_offset);
            self.wet_dev_offset = 0;
        }
    }
}

struct ActiveDecoderState {
    track_nonce: u64,
    src_sr: u32,
    device_sr: u32,
    decoder: GaplessDecoder,
    active_cancel: Arc<AtomicBool>,
    resampler: StreamingSincResampler,
    karaoke: Option<ActiveKaraokeState>,
    ring: Arc<AudioRingBuffer>,
    device_frames_produced: u64,
    pending_out: Vec<[f32; 2]>,
    pending_offset: usize,
    decode_scratch: Vec<[f32; 2]>,
    eos_signalled: bool,
}

impl ActiveDecoderState {
    fn flush_pending_to_ring(
        &mut self,
        max_ring_fill: usize,
        mut dsp_sink: Option<(&mut DspMeter, &dyn EngineEventSink)>,
    ) -> bool {
        while self.pending_offset < self.pending_out.len() {
            let current_fill = self.ring.available_read();
            if current_fill >= max_ring_fill {
                return false;
            }
            let budget = max_ring_fill - current_fill;
            let avail_slice = &self.pending_out[self.pending_offset..];
            let slice = &avail_slice[..avail_slice.len().min(budget)];
            let pushed = self.ring.push_slice(slice);
            if pushed == 0 {
                return false;
            }
            if let Some((ref mut meter, sink)) = dsp_sink {
                meter.push_frames(&slice[..pushed], |frame| sink.emit_spectrum(frame));
            }
            self.pending_offset += pushed;
            self.device_frames_produced = self
                .device_frames_produced
                .saturating_add(pushed as u64);
        }
        self.pending_out.clear();
        self.pending_offset = 0;
        true
    }

    /// Produces the next chunk of device-rate stereo frames into `self.pending_out`, transparently
    /// handling dry playback, same-rate/cross-rate karaoke crossfades, and stem quality switches.
    /// Returns `Ok(true)` if frames were produced (or karaoke transitioned cleanly), `Ok(false)` on EOF.
    fn produce_next_chunk(&mut self) -> Result<bool, EngineError> {
        let Some(mut k) = self.karaoke.take() else {
            self.decode_scratch.clear();
            let n = self.decoder.decode_next_packet(&mut self.decode_scratch)?;
            if n == 0 {
                return Ok(false);
            }
            self.resampler
                .process(&self.decode_scratch, &mut self.pending_out);
            return Ok(true);
        };

        // 1. Stem quality switch crossfade (Standard <-> High, both 44.1 kHz).
        if k.prev_reader.is_some() {
            const CHUNK: usize = 1024;
            let n = k
                .reader
                .read_frames(CHUNK, &mut k.inst_scratch, &mut k.vocal_scratch)?;
            if n == 0 {
                self.karaoke = Some(k);
                return Ok(false);
            }
            let prev_n = if let Some(ref mut prev) = k.prev_reader {
                prev.read_frames(n, &mut k.prev_inst_scratch, &mut k.prev_vocal_scratch)?
            } else {
                0
            };
            let v_gain = k.mixer.vocal_level();
            k.prev_wet_scratch.clear();
            k.prev_wet_scratch.reserve(n);
            for i in 0..n {
                if i < prev_n {
                    k.prev_wet_scratch.push([
                        (k.prev_inst_scratch[i][0] + k.prev_vocal_scratch[i][0] * v_gain)
                            .clamp(-1.0, 1.0),
                        (k.prev_inst_scratch[i][1] + k.prev_vocal_scratch[i][1] * v_gain)
                            .clamp(-1.0, 1.0),
                    ]);
                } else {
                    k.prev_wet_scratch.push([0.0, 0.0]);
                }
            }
            k.mix_scratch.clear();
            k.mixer.mix_block(
                Some(&k.prev_wet_scratch[..n]),
                &k.inst_scratch[..n],
                &k.vocal_scratch[..n],
                &mut k.mix_scratch,
            );
            if k.same_rate {
                self.resampler
                    .process(&k.mix_scratch, &mut self.pending_out);
            } else if let Some(ref mut wr) = k.wet_resampler {
                wr.process(&k.mix_scratch, &mut self.pending_out);
            }
            k.stem_switch_remaining = k.stem_switch_remaining.saturating_sub(n);
            if k.stem_switch_remaining == 0 {
                k.prev_reader = None;
                k.mixer.snap_wet(true);
            }
            self.karaoke = Some(k);
            return Ok(true);
        }

        // 2. Same sample rate (44.1 kHz track + 44.1 kHz stems): zero-phase-offset mix before resampler.
        if k.same_rate {
            match k.mode {
                KaraokeCrossfadeMode::SteadyWet => {
                    const CHUNK: usize = 1024;
                    let n = k
                        .reader
                        .read_frames(CHUNK, &mut k.inst_scratch, &mut k.vocal_scratch)?;
                    if n == 0 {
                        self.karaoke = Some(k);
                        return Ok(false);
                    }
                    k.mix_scratch.clear();
                    k.mixer.mix_block(
                        None,
                        &k.inst_scratch[..n],
                        &k.vocal_scratch[..n],
                        &mut k.mix_scratch,
                    );
                    self.resampler
                        .process(&k.mix_scratch, &mut self.pending_out);
                    self.karaoke = Some(k);
                    return Ok(true);
                }
                KaraokeCrossfadeMode::FadingIn { mut remaining } => {
                    self.decode_scratch.clear();
                    let dry_n = self.decoder.decode_next_packet(&mut self.decode_scratch)?;
                    if dry_n == 0 {
                        // Dry ended during fade-in: snap directly to steady wet to finish track cleanly.
                        k.mixer.snap_wet(true);
                        k.mode = KaraokeCrossfadeMode::SteadyWet;
                        let n = k
                            .reader
                            .read_frames(1024, &mut k.inst_scratch, &mut k.vocal_scratch)?;
                        if n == 0 {
                            self.karaoke = Some(k);
                            return Ok(false);
                        }
                        k.mix_scratch.clear();
                        k.mixer.mix_block(
                            None,
                            &k.inst_scratch[..n],
                            &k.vocal_scratch[..n],
                            &mut k.mix_scratch,
                        );
                        self.resampler
                            .process(&k.mix_scratch, &mut self.pending_out);
                        self.karaoke = Some(k);
                        return Ok(true);
                    }
                    let stem_n = k
                        .reader
                        .read_frames(dry_n, &mut k.inst_scratch, &mut k.vocal_scratch)?;
                    if stem_n == 0 {
                        self.karaoke = Some(k);
                        return Ok(false);
                    }
                    if stem_n < dry_n {
                        k.inst_scratch.resize(dry_n, [0.0, 0.0]);
                        k.vocal_scratch.resize(dry_n, [0.0, 0.0]);
                    }
                    k.mix_scratch.clear();
                    k.mixer.mix_block(
                        Some(&self.decode_scratch[..dry_n]),
                        &k.inst_scratch[..dry_n],
                        &k.vocal_scratch[..dry_n],
                        &mut k.mix_scratch,
                    );
                    self.resampler
                        .process(&k.mix_scratch, &mut self.pending_out);
                    remaining = remaining.saturating_sub(dry_n);
                    if remaining == 0 {
                        k.mode = KaraokeCrossfadeMode::SteadyWet;
                    } else {
                        k.mode = KaraokeCrossfadeMode::FadingIn { remaining };
                    }
                    self.karaoke = Some(k);
                    return Ok(true);
                }
                KaraokeCrossfadeMode::FadingOut => {
                    self.decode_scratch.clear();
                    let dry_n = self.decoder.decode_next_packet(&mut self.decode_scratch)?;
                    if dry_n == 0 {
                        // Dry track already at EOF; drop karaoke and signal EOF.
                        return Ok(false);
                    }
                    let stem_n = k
                        .reader
                        .read_frames(dry_n, &mut k.inst_scratch, &mut k.vocal_scratch)?;
                    if stem_n < dry_n {
                        k.inst_scratch.resize(dry_n, [0.0, 0.0]);
                        k.vocal_scratch.resize(dry_n, [0.0, 0.0]);
                    }
                    k.mix_scratch.clear();
                    k.mixer.mix_block(
                        Some(&self.decode_scratch[..dry_n]),
                        &k.inst_scratch[..dry_n],
                        &k.vocal_scratch[..dry_n],
                        &mut k.mix_scratch,
                    );
                    self.resampler
                        .process(&k.mix_scratch, &mut self.pending_out);
                    if !k.mixer.is_fully_dry() {
                        self.karaoke = Some(k);
                    }
                    return Ok(true);
                }
            }
        }

        // 3. Cross sample rate (e.g. 48/96 kHz Hi-Res track + 44.1 kHz stems): crossfade at device_sr.
        match k.mode {
            KaraokeCrossfadeMode::SteadyWet => {
                if k.wet_dev_offset < k.wet_dev_buf.len() {
                    self.pending_out
                        .extend_from_slice(&k.wet_dev_buf[k.wet_dev_offset..]);
                    k.wet_dev_buf.clear();
                    k.wet_dev_offset = 0;
                    self.karaoke = Some(k);
                    return Ok(true);
                }
                const CHUNK: usize = 1024;
                let n = k
                    .reader
                    .read_frames(CHUNK, &mut k.inst_scratch, &mut k.vocal_scratch)?;
                if n == 0 {
                    self.karaoke = Some(k);
                    return Ok(false);
                }
                k.mix_scratch.clear();
                k.mixer.mix_block(
                    None,
                    &k.inst_scratch[..n],
                    &k.vocal_scratch[..n],
                    &mut k.mix_scratch,
                );
                if let Some(ref mut wr) = k.wet_resampler {
                    wr.process(&k.mix_scratch, &mut self.pending_out);
                }
                self.karaoke = Some(k);
                Ok(true)
            }
            KaraokeCrossfadeMode::FadingIn { mut remaining } => {
                self.decode_scratch.clear();
                let dry_n = self.decoder.decode_next_packet(&mut self.decode_scratch)?;
                if dry_n == 0 {
                    k.crossfade_dev.snap_wet(true);
                    k.mode = KaraokeCrossfadeMode::SteadyWet;
                    self.karaoke = Some(k);
                    return self.produce_next_chunk();
                }
                k.dry_dev_scratch.clear();
                self.resampler
                    .process(&self.decode_scratch, &mut k.dry_dev_scratch);
                let need = k.dry_dev_scratch.len();
                if need == 0 {
                    self.karaoke = Some(k);
                    return Ok(true);
                }
                let _ = k.pump_wet_dev(need)?;
                let avail = k
                    .wet_dev_buf
                    .len()
                    .saturating_sub(k.wet_dev_offset)
                    .min(need);
                if avail == 0 {
                    self.karaoke = Some(k);
                    return Ok(false);
                }
                k.zero_dev_scratch.resize(avail, [0.0, 0.0]);
                k.crossfade_dev.mix_block(
                    Some(&k.dry_dev_scratch[..avail]),
                    &k.wet_dev_buf[k.wet_dev_offset..k.wet_dev_offset + avail],
                    &k.zero_dev_scratch[..avail],
                    &mut self.pending_out,
                );
                k.wet_dev_offset += avail;
                k.compact_wet_dev_buf();
                remaining = remaining.saturating_sub(avail);
                if remaining == 0 {
                    k.mode = KaraokeCrossfadeMode::SteadyWet;
                } else {
                    k.mode = KaraokeCrossfadeMode::FadingIn { remaining };
                }
                self.karaoke = Some(k);
                Ok(true)
            }
            KaraokeCrossfadeMode::FadingOut => {
                self.decode_scratch.clear();
                let dry_n = self.decoder.decode_next_packet(&mut self.decode_scratch)?;
                if dry_n == 0 {
                    return Ok(false);
                }
                k.dry_dev_scratch.clear();
                self.resampler
                    .process(&self.decode_scratch, &mut k.dry_dev_scratch);
                let need = k.dry_dev_scratch.len();
                if need == 0 {
                    self.karaoke = Some(k);
                    return Ok(true);
                }
                let _ = k.pump_wet_dev(need)?;
                let avail = k
                    .wet_dev_buf
                    .len()
                    .saturating_sub(k.wet_dev_offset)
                    .min(need);
                if avail > 0 {
                    k.zero_dev_scratch.resize(avail, [0.0, 0.0]);
                    k.crossfade_dev.mix_block(
                        Some(&k.dry_dev_scratch[..avail]),
                        &k.wet_dev_buf[k.wet_dev_offset..k.wet_dev_offset + avail],
                        &k.zero_dev_scratch[..avail],
                        &mut self.pending_out,
                    );
                    k.wet_dev_offset += avail;
                    k.compact_wet_dev_buf();
                }
                if avail < need {
                    self.pending_out
                        .extend_from_slice(&k.dry_dev_scratch[avail..]);
                    // Wet stems ended before fade-out finished; finish cleanly in dry mode.
                    return Ok(true);
                }
                if !k.crossfade_dev.is_fully_dry() {
                    self.karaoke = Some(k);
                }
                Ok(true)
            }
        }
    }

    fn prefill(&mut self, target_frames: usize) {
        if target_frames == 0 {
            return;
        }
        let max_fill = target_frames.min(self.ring.capacity().saturating_sub(256));
        while self.ring.available_read() < max_fill && !self.eos_signalled {
            if !self.flush_pending_to_ring(max_fill, None) {
                break;
            }
            match self.produce_next_chunk() {
                Ok(false) => {
                    // Track is ultra-short (<150ms): stop prefill here, main loop handles boundary.
                    break;
                }
                Ok(true) => {
                    let _ = self.flush_pending_to_ring(max_fill, None);
                }
                Err(err) => {
                    tracing::warn!("decoder prefill error: {err}");
                    break;
                }
            }
        }
    }
}

fn decoder_thread_main(core: Arc<EngineCore>) {
    let mut state: Option<ActiveDecoderState> = None;
    let mut dsp_meter = DspMeter::new(core.device_sr.load(Ordering::Acquire));
    dsp_meter.set_active(core.visualizer_active.load(Ordering::Acquire));

    loop {
        // 1. Drain any pending synchronous commands first.
        let cmd = {
            let mut g = core.decoder_wake.mu.lock().unwrap_or_else(|e| e.into_inner());
            g.commands.pop_front()
        };

        if let Some(cmd) = cmd {
            match cmd {
                DecoderCommand::Load {
                    spec,
                    info,
                    decoder,
                    cancel_flag,
                    device_sr,
                    ring,
                    prefill_frames,
                    done,
                } => {
                    if let Some(old) = state.take() {
                        old.active_cancel.store(true, Ordering::Release);
                    }
                    // Safe quiescent point: WASAPI is parked and this thread is the sole producer.
                    ring.clear_quiescent();
                    core.boundary_ring.clear_quiescent();
                    dsp_meter.set_sample_rate(device_sr);
                    let resampler = StreamingSincResampler::new(info.sample_rate, device_sr);
                    let mut st = ActiveDecoderState {
                        track_nonce: spec.track_nonce,
                        src_sr: info.sample_rate,
                        device_sr,
                        decoder,
                        active_cancel: cancel_flag,
                        resampler,
                        karaoke: None,
                        ring,
                        device_frames_produced: 0,
                        pending_out: Vec::with_capacity(8192),
                        pending_offset: 0,
                        decode_scratch: Vec::with_capacity(8192),
                        eos_signalled: false,
                    };
                    st.prefill(prefill_frames);
                    state = Some(st);

                    let mut dg = done.0.lock().unwrap_or_else(|e| e.into_inner());
                    *dg = true;
                    done.1.notify_all();
                    continue;
                }
                DecoderCommand::Seek {
                    target_sec,
                    device_sr,
                    ring,
                    prefill_frames,
                    done,
                } => {
                    // Safe quiescent point: WASAPI is parked and this thread is the sole producer.
                    ring.clear_quiescent();
                    core.boundary_ring.clear_quiescent();
                    dsp_meter.set_sample_rate(device_sr);
                    let res = if let Some(ref mut st) = state {
                        match st.decoder.seek(target_sec) {
                            Ok(actual) => {
                                st.device_sr = device_sr;
                                st.ring = ring;
                                st.resampler = StreamingSincResampler::new(st.src_sr, device_sr);
                                if let Some(ref mut k) = st.karaoke {
                                    if let Err(err) = k.on_seek(actual, device_sr) {
                                        tracing::warn!("karaoke seek failed, falling back to dry: {err}");
                                        st.karaoke = None;
                                    }
                                }
                                st.device_frames_produced = 0;
                                st.pending_out.clear();
                                st.pending_offset = 0;
                                st.eos_signalled = false;
                                st.prefill(prefill_frames);
                                Ok(actual)
                            }
                            Err(err) => Err(err.to_string()),
                        }
                    } else {
                        Ok(0.0)
                    };
                    let mut dg = done.0.lock().unwrap_or_else(|e| e.into_inner());
                    *dg = Some(res);
                    done.1.notify_all();
                    continue;
                }
                DecoderCommand::Stop { done } => {
                    if let Some(old) = state.take() {
                        old.active_cancel.store(true, Ordering::Release);
                    }
                    if let Ok(ring) = core.current_ring.lock() {
                        ring.clear_quiescent();
                    }
                    core.boundary_ring.clear_quiescent();
                    dsp_meter.reset();
                    let mut dg = done.0.lock().unwrap_or_else(|e| e.into_inner());
                    *dg = true;
                    done.1.notify_all();
                    continue;
                }
                DecoderCommand::ClearRings { ring, done } => {
                    ring.clear_quiescent();
                    core.boundary_ring.clear_quiescent();
                    if let Some(ref mut st) = state {
                        st.pending_out.clear();
                        st.pending_offset = 0;
                    }
                    let mut dg = done.0.lock().unwrap_or_else(|e| e.into_inner());
                    *dg = true;
                    done.1.notify_all();
                    continue;
                }
                DecoderCommand::SetKaraoke {
                    reader,
                    stem_key,
                    vocal_level,
                    done,
                } => {
                    let res = if let Some(ref mut st) = state {
                        match (reader, stem_key) {
                            (Some(mut new_reader), Some(new_key)) => {
                                let cur_sec = st
                                    .karaoke
                                    .as_ref()
                                    .map(|k| k.reader.position_sec())
                                    .unwrap_or_else(|| st.decoder.position_sec());
                                let same_active = st.karaoke.as_ref().is_some_and(|k| {
                                    k.stem_key == new_key
                                        && k.mode != KaraokeCrossfadeMode::FadingOut
                                });
                                if same_active {
                                    if let Some(ref mut k) = st.karaoke {
                                        k.set_vocal_level(vocal_level);
                                    }
                                    Ok(())
                                } else {
                                    match new_reader.seek_sec(cur_sec) {
                                        Ok(()) => {
                                            if let Some(ref mut existing) = st.karaoke {
                                                existing.switch_stem(
                                                    new_key,
                                                    new_reader,
                                                    vocal_level,
                                                );
                                            } else {
                                                st.karaoke = Some(ActiveKaraokeState::new(
                                                    new_key,
                                                    new_reader,
                                                    st.src_sr,
                                                    st.device_sr,
                                                    vocal_level,
                                                ));
                                            }
                                            Ok(())
                                        }
                                        Err(err) => Err(err.to_string()),
                                    }
                                }
                            }
                            _ => {
                                if let Some(ref mut k) = st.karaoke {
                                    let cur_sec = k.reader.position_sec();
                                    match st.decoder.seek(cur_sec) {
                                        Ok(_) => {
                                            if !k.same_rate {
                                                st.resampler = StreamingSincResampler::new(
                                                    st.src_sr,
                                                    st.device_sr,
                                                );
                                            }
                                            k.begin_fade_out();
                                            Ok(())
                                        }
                                        Err(err) => {
                                            st.karaoke = None;
                                            Err(err.to_string())
                                        }
                                    }
                                } else {
                                    Ok(())
                                }
                            }
                        }
                    } else {
                        Ok(())
                    };
                    let mut dg = done.0.lock().unwrap_or_else(|e| e.into_inner());
                    *dg = Some(res);
                    done.1.notify_all();
                    continue;
                }
                DecoderCommand::SetKaraokeVocalLevel { vocal_level } => {
                    if let Some(ref mut st) = state {
                        if let Some(ref mut k) = st.karaoke {
                            k.set_vocal_level(vocal_level);
                        }
                    }
                    continue;
                }
                DecoderCommand::SetVisualizerActive { active } => {
                    dsp_meter.set_active(active);
                    continue;
                }
                DecoderCommand::Quit => break,
            }
        }

        // 2. Determine whether we should decode now or park at 0% CPU.
        let is_active = {
            let g = core.decoder_wake.mu.lock().unwrap_or_else(|e| e.into_inner());
            g.active
        };

        let should_park = match state {
            None => true,
            Some(ref st) => {
                if !is_active || st.eos_signalled {
                    true
                } else {
                    let target_fill = target_fill_frames_for_sr(st.device_sr, st.ring.capacity());
                    st.ring.available_read() >= target_fill
                }
            }
        };

        if should_park {
            let mut g = core.decoder_wake.mu.lock().unwrap_or_else(|e| e.into_inner());
            if !g.commands.is_empty() {
                continue;
            }
            g.ring_needs_fill = false;
            // Infinite Condvar sleep when inactive, EOS, or ring is at target watermark -> 0% CPU!
            drop(core.decoder_wake.cvar.wait(g));
            continue;
        }

        // 3. Produce decoded & resampled stereo frames up to target watermark (~220ms).
        let st = state.as_mut().unwrap();
        let target_fill = target_fill_frames_for_sr(st.device_sr, st.ring.capacity());

        if !st.flush_pending_to_ring(target_fill, Some((&mut dsp_meter, core.sink.as_ref()))) {
            continue;
        }

        match st.produce_next_chunk() {
            Ok(false) => {
                // If karaoke was active at track EOF, promote its resampler (when cross-rate) so
                // gapless flush/handoff preserves exact continuity, then auto-fallback to dry.
                if let Some(mut k) = st.karaoke.take() {
                    if let Some(wr) = k.wet_resampler.take() {
                        st.resampler = wr;
                        st.src_sr = k.reader.sample_rate();
                    }
                }
                dsp_meter.reset();

                // Current track reached true EOF!
                // Now — and ONLY now — check `NextSlot` for a sample-accurate gapless stitch.
                let load_gen_before = core.load_gen.load(Ordering::Acquire);
                let next_track = {
                    let mut slot = core.next_slot.lock().unwrap_or_else(|e| e.into_inner());
                    let taken = slot.preloaded.take();
                    if taken.is_some() {
                        slot.desired_spec = None;
                        slot.preload_started_gen = 0;
                        // Detach `slot.cancel_flag` WITHOUT tripping the promoted track's flag,
                        // so the upcoming `audio_set_next(Track C)` cannot cancel Track B's
                        // still-running `ProgressiveCacheSource` HTTP download!
                        slot.cancel_flag = Arc::new(AtomicBool::new(false));
                    }
                    taken
                };

                if let Some(next) = next_track {
                    // Transfer cancel_flag ownership from NextSlot -> active playing track.
                    st.active_cancel.store(true, Ordering::Release);
                    st.active_cancel = next.cancel_flag.clone();
                    if let Ok(mut cur_cancel) = core.current_load_cancel.lock() {
                        if core.load_gen.load(Ordering::Acquire) == load_gen_before {
                            *cur_cancel = next.cancel_flag.clone();
                        }
                    }

                    let from_nonce = st.track_nonce;
                    let next_sr = next.info.sample_rate;
                    let next_dur = if next.info.duration_sec > 0.0 {
                        next.info.duration_sec
                    } else {
                        next.spec.duration_ms as f64 / 1000.0
                    };

                    if next_sr == st.src_sr {
                        // GOLDEN INVARIANT: Same source sample rate!
                        // Do NOT reset or flush resampler — feed Track B frame 0 directly after
                        // Track A's last frame into the exact same 32-tap sinc filter.
                        let pending_in_out = st.pending_out.len().saturating_sub(st.pending_offset) as u64;
                        let boundary_frame = st
                            .device_frames_produced
                            .saturating_add(pending_in_out)
                            .saturating_add(st.resampler.pending_output_frames());

                        let _ = core.boundary_ring.push(BoundaryMarker {
                            device_frame_index: boundary_frame,
                            from_track_nonce: from_nonce,
                            to_track_nonce: next.spec.track_nonce,
                            to_duration_sec: next_dur,
                            to_sample_rate: next_sr,
                            is_end_of_stream: false,
                        });

                        st.track_nonce = next.spec.track_nonce;
                        st.decoder = next.decoder;
                        if !next.predecoded_pcm.is_empty() {
                            st.resampler
                                .process(&next.predecoded_pcm, &mut st.pending_out);
                        }
                    } else {
                        // Cross-sample-rate transition: flush Track A's group delay first,
                        // record exact boundary frame, then build a fresh resampler for Track B.
                        st.resampler.flush(&mut st.pending_out);
                        let pending_in_out = st.pending_out.len().saturating_sub(st.pending_offset) as u64;
                        let boundary_frame = st
                            .device_frames_produced
                            .saturating_add(pending_in_out);

                        let _ = core.boundary_ring.push(BoundaryMarker {
                            device_frame_index: boundary_frame,
                            from_track_nonce: from_nonce,
                            to_track_nonce: next.spec.track_nonce,
                            to_duration_sec: next_dur,
                            to_sample_rate: next_sr,
                            is_end_of_stream: false,
                        });

                        st.track_nonce = next.spec.track_nonce;
                        st.src_sr = next_sr;
                        st.resampler = StreamingSincResampler::new(next_sr, st.device_sr);
                        st.decoder = next.decoder;
                        if !next.predecoded_pcm.is_empty() {
                            st.resampler
                                .process(&next.predecoded_pcm, &mut st.pending_out);
                        }
                    }
                    let _ = st.flush_pending_to_ring(
                        target_fill,
                        Some((&mut dsp_meter, core.sink.as_ref())),
                    );
                } else {
                    // End of queue (or next track unavailable): flush remaining resampler tail
                    // and emit an end-of-stream boundary marker.
                    st.resampler.flush(&mut st.pending_out);
                    let pending_in_out = st.pending_out.len().saturating_sub(st.pending_offset) as u64;
                    let eos_frame = st.device_frames_produced.saturating_add(pending_in_out);

                    let _ = core.boundary_ring.push(BoundaryMarker {
                        device_frame_index: eos_frame,
                        from_track_nonce: st.track_nonce,
                        to_track_nonce: 0,
                        to_duration_sec: 0.0,
                        to_sample_rate: 0,
                        is_end_of_stream: true,
                    });

                    // Drain flushed tail into SPSC (wait briefly if ring is full).
                    while st.pending_offset < st.pending_out.len() {
                        if !st.flush_pending_to_ring(
                            st.ring.capacity().saturating_sub(64),
                            Some((&mut dsp_meter, core.sink.as_ref())),
                        ) {
                            let g = core.decoder_wake.mu.lock().unwrap_or_else(|e| e.into_inner());
                            if !g.commands.is_empty() || !g.active {
                                break;
                            }
                            let _ = core
                                .decoder_wake
                                .cvar
                                .wait_timeout(g, Duration::from_millis(10));
                        }
                    }
                    st.eos_signalled = true;
                }
            }
            Ok(true) => {
                let _ = st.flush_pending_to_ring(
                    target_fill,
                    Some((&mut dsp_meter, core.sink.as_ref())),
                );
            }
            Err(err) => {
                if st.active_cancel.load(Ordering::Acquire) {
                    // A newer Load/Stop cancelled this decoder; let the main loop
                    // drain that command instead of reporting an error for it.
                    tracing::debug!("decoder stopped after cancellation");
                } else {
                    tracing::warn!("decode packet error: {err}");
                    core.sink.emit_state(EngineStateEvent {
                        track_nonce: st.track_nonce,
                        buffering: false,
                        error: Some(err.to_string()),
                    });
                }
                st.eos_signalled = true;
            }
        }
    }
}

#[cfg(windows)]
fn clock_thread_main(core: Arc<EngineCore>, wasapi: Arc<WasapiOutput>) {
    loop {
        let (playing, quit, transitions, released_ev, switch_ev, force_clock) = {
            let mut g = core.clock_wake.mu.lock().unwrap_or_else(|e| e.into_inner());
            if g.pending_transitions.is_empty()
                && g.device_released_event.is_none()
                && g.default_device_switch.is_none()
                && !g.force_emit_clock
                && !g.quit
            {
                if g.playing {
                    let (ng, _) = core
                        .clock_wake
                        .cvar
                        .wait_timeout(g, CLOCK_TICK_INTERVAL)
                        .unwrap_or_else(|e| e.into_inner());
                    g = ng;
                } else {
                    // Paused or stopped -> infinite Condvar wait (0% CPU, 0 Hz IPC!).
                    g = core.clock_wake.cvar.wait(g).unwrap_or_else(|e| e.into_inner());
                }
            }

            let transitions: Vec<BoundaryMarker> = g.pending_transitions.drain(..).collect();
            let released = g.device_released_event.take();
            let switch_ev = g.default_device_switch.take();
            let force = g.force_emit_clock;
            g.force_emit_clock = false;
            (g.playing, g.quit, transitions, released, switch_ev, force)
        };

        if quit {
            break;
        }

        // 0. Handle Windows default output device change: seamlessly hand off playback to the
        // new default endpoint (stops the old speaker immediately, resumes at exact position).
        if let Some((last_dac, was_playing)) = switch_ev {
            let (nonce, pos, dur) = if was_playing {
                let (n, p, d) = core.compute_position_sec(last_dac);
                *core
                    .paused_source_sec
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = p;
                (n, p, d)
            } else {
                let anchor = core.anchor.lock().unwrap_or_else(|e| e.into_inner());
                let saved = *core
                    .paused_source_sec
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                (anchor.track_nonce, saved, anchor.duration_sec)
            };

            core.decoder_wake.set_active(false);

            if was_playing && core.has_loaded_track.load(Ordering::Acquire) {
                match wasapi.ensure_device_open() {
                    Ok(mix) => {
                        let device_sr = mix.sample_rate;
                        let ring = prepare_ring_for_sr_inner(&core, &wasapi, device_sr);

                        let prefill_frames = (device_sr as usize * 150) / 1000;
                        let done = Arc::new((Mutex::new(None), Condvar::new()));
                        core.decoder_wake.push_command(DecoderCommand::Seek {
                            target_sec: pos,
                            device_sr,
                            ring,
                            prefill_frames,
                            done: done.clone(),
                        });
                        let actual_sec = wait_result_done(&done).unwrap_or(pos);

                        {
                            let mut anchor =
                                core.anchor.lock().unwrap_or_else(|e| e.into_inner());
                            anchor.start_device_frame = 0;
                            anchor.start_source_sec = actual_sec;
                            anchor.device_sr = device_sr;
                        }
                        core.needs_reopen_seek.store(false, Ordering::Release);
                        let still_playing = core.is_playing.load(Ordering::Acquire);
                        if still_playing {
                            core.decoder_wake.set_active(true);
                            wasapi.play();
                        }
                        core.sink.emit_clock(ClockSnapshot {
                            track_nonce: nonce,
                            position_sec: actual_sec,
                            duration_sec: dur,
                            is_playing: still_playing,
                        });
                        if still_playing && dur > 0.0 {
                            check_and_trigger_next_preload(&core, (dur - actual_sec).max(0.0), dur);
                        }
                    }
                    Err(err) => {
                        core.needs_reopen_seek.store(true, Ordering::Release);
                        core.is_playing.store(false, Ordering::Release);
                        core.desired_playing.store(false, Ordering::Release);
                        if let Ok(ring) = core.current_ring.lock().map(|r| r.clone()) {
                            let done = Arc::new((Mutex::new(false), Condvar::new()));
                            core.decoder_wake.push_command(DecoderCommand::ClearRings {
                                ring,
                                done: done.clone(),
                            });
                            wait_bool_done(&done);
                        }
                        if let Ok(mut g) = core.clock_wake.mu.lock() {
                            g.playing = false;
                        }
                        core.sink.emit_state(EngineStateEvent {
                            track_nonce: nonce,
                            buffering: false,
                            error: Some(format!("切换音频输出设备失败（已自动暂停）: {err}")),
                        });
                        core.sink.emit_clock(ClockSnapshot {
                            track_nonce: nonce,
                            position_sec: pos,
                            duration_sec: dur,
                            is_playing: false,
                        });
                    }
                }
            } else {
                core.needs_reopen_seek.store(true, Ordering::Release);
                if let Ok(ring) = core.current_ring.lock().map(|r| r.clone()) {
                    let done = Arc::new((Mutex::new(false), Condvar::new()));
                    core.decoder_wake.push_command(DecoderCommand::ClearRings {
                        ring,
                        done: done.clone(),
                    });
                    wait_bool_done(&done);
                }
            }
        }

        // 1. Handle device release (>5s pause) or device invalidation.
        if let Some((last_dac, invalidated_err)) = released_ev {
            let (nonce, pos, dur) = if invalidated_err.is_some() {
                // Unexpected device loss while playing: compute exact position from last valid DAC frame.
                let (n, p, d) = core.compute_position_sec(last_dac);
                *core
                    .paused_source_sec
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = p;
                (n, p, d)
            } else {
                // Normal >5s idle pause release: keep the exact `paused_source_sec` captured at pause()!
                let anchor = core.anchor.lock().unwrap_or_else(|e| e.into_inner());
                let saved = *core
                    .paused_source_sec
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                (anchor.track_nonce, saved, anchor.duration_sec)
            };
            core.needs_reopen_seek.store(true, Ordering::Release);
            core.is_playing.store(false, Ordering::Release);
            core.desired_playing.store(false, Ordering::Release);
            core.decoder_wake.set_active(false);

            if let Ok(ring) = core.current_ring.lock().map(|r| r.clone()) {
                let done = Arc::new((Mutex::new(false), Condvar::new()));
                core.decoder_wake.push_command(DecoderCommand::ClearRings {
                    ring,
                    done: done.clone(),
                });
                wait_bool_done(&done);
            }

            if let Some(msg) = invalidated_err {
                core.sink.emit_state(EngineStateEvent {
                    track_nonce: nonce,
                    buffering: false,
                    error: Some(msg),
                });
                core.sink.emit_clock(ClockSnapshot {
                    track_nonce: nonce,
                    position_sec: pos,
                    duration_sec: dur,
                    is_playing: false,
                });
            }
        }

        // 2. Handle exact hardware-DAC boundary crossings.
        for marker in transitions {
            let current_nonce = core
                .anchor
                .lock()
                .map(|a| a.track_nonce)
                .unwrap_or(0);
            if marker.from_track_nonce != current_nonce {
                // Stale boundary event left over from an earlier track/seek; ignore.
                continue;
            }
            if marker.is_end_of_stream {
                core.is_playing.store(false, Ordering::Release);
                core.desired_playing.store(false, Ordering::Release);
                core.decoder_wake.set_active(false);
                wasapi.pause();
                if let Ok(mut g) = core.clock_wake.mu.lock() {
                    g.playing = false;
                }
                core.sink.emit_transition(TransitionEvent {
                    from_track_nonce: marker.from_track_nonce,
                    to_track_nonce: 0,
                    reason: TransitionReason::Ended,
                    duration_sec: 0.0,
                });
                let dur = core
                    .anchor
                    .lock()
                    .map(|a| a.duration_sec)
                    .unwrap_or(0.0);
                core.sink.emit_clock(ClockSnapshot {
                    track_nonce: marker.from_track_nonce,
                    position_sec: dur,
                    duration_sec: dur,
                    is_playing: false,
                });
            } else {
                // Seamless gapless transition crossed on hardware DAC!
                {
                    let mut anchor = core.anchor.lock().unwrap_or_else(|e| e.into_inner());
                    anchor.track_nonce = marker.to_track_nonce;
                    anchor.start_device_frame = marker.device_frame_index;
                    anchor.start_source_sec = 0.0;
                    anchor.duration_sec = marker.to_duration_sec;
                }
                core.sink.emit_transition(TransitionEvent {
                    from_track_nonce: marker.from_track_nonce,
                    to_track_nonce: marker.to_track_nonce,
                    reason: TransitionReason::Gapless,
                    duration_sec: marker.to_duration_sec,
                });
                let dac = wasapi.dac_played_frames();
                let (nonce, pos, dur) = core.compute_position_sec(dac);
                core.sink.emit_clock(ClockSnapshot {
                    track_nonce: nonce,
                    position_sec: pos,
                    duration_sec: dur,
                    is_playing: true,
                });
            }
        }

        // 3. Periodic 4Hz clock snapshot + automatic <=15s next-track preload trigger.
        if (playing || force_clock) && core.has_loaded_track.load(Ordering::Acquire) {
            let is_playing_now = core.is_playing.load(Ordering::Acquire);
            if is_playing_now {
                let dac = wasapi.dac_played_frames();
                let (nonce, pos, dur) = core.compute_position_sec(dac);
                core.sink.emit_clock(ClockSnapshot {
                    track_nonce: nonce,
                    position_sec: pos,
                    duration_sec: dur,
                    is_playing: true,
                });
                if dur > 0.0 {
                    check_and_trigger_next_preload(&core, (dur - pos).max(0.0), dur);
                }
            }
        }
    }
}

#[cfg(test)]
mod phase_c_tests {
    use super::*;
    use std::fs::File;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicUsize;

    struct CountingSink {
        frames: Mutex<Vec<SpectrumFrame>>,
    }

    impl CountingSink {
        fn new() -> Self {
            Self {
                frames: Mutex::new(Vec::new()),
            }
        }
    }

    impl EngineEventSink for CountingSink {
        fn emit_clock(&self, _snapshot: ClockSnapshot) {}
        fn emit_transition(&self, _event: TransitionEvent) {}
        fn emit_state(&self, _event: EngineStateEvent) {}
        fn emit_spectrum(&self, frame: SpectrumFrame) {
            self.frames.lock().unwrap().push(frame);
        }
    }

    struct TempCleanup(Vec<PathBuf>);
    impl Drop for TempCleanup {
        fn drop(&mut self) {
            for p in &self.0 {
                let _ = std::fs::remove_file(p);
            }
        }
    }

    fn write_wav_sr(path: &std::path::Path, sr: u32, samples: &[[f32; 2]]) {
        use std::io::Write;
        let data_bytes = (samples.len() * 4) as u32;
        let mut h = [0u8; 44];
        h[0..4].copy_from_slice(b"RIFF");
        h[4..8].copy_from_slice(&(data_bytes + 36).to_le_bytes());
        h[8..12].copy_from_slice(b"WAVE");
        h[12..16].copy_from_slice(b"fmt ");
        h[16..20].copy_from_slice(&16u32.to_le_bytes());
        h[20..22].copy_from_slice(&1u16.to_le_bytes());
        h[22..24].copy_from_slice(&2u16.to_le_bytes());
        h[24..28].copy_from_slice(&sr.to_le_bytes());
        h[28..32].copy_from_slice(&(sr * 4).to_le_bytes());
        h[32..34].copy_from_slice(&4u16.to_le_bytes());
        h[34..36].copy_from_slice(&16u16.to_le_bytes());
        h[36..40].copy_from_slice(b"data");
        h[40..44].copy_from_slice(&data_bytes.to_le_bytes());
        let mut f = File::create(path).unwrap();
        f.write_all(&h).unwrap();
        let mut bytes = Vec::with_capacity(data_bytes as usize);
        for s in samples {
            let l = (s[0].clamp(-1.0, 1.0) * 32_767.0).round() as i16;
            let r = (s[1].clamp(-1.0, 1.0) * 32_767.0).round() as i16;
            bytes.extend_from_slice(&l.to_le_bytes());
            bytes.extend_from_slice(&r.to_le_bytes());
        }
        f.write_all(&bytes).unwrap();
    }

    fn synth_tone(sr: u32, frames: usize, freq: f64, amp: f32) -> Vec<[f32; 2]> {
        (0..frames)
            .map(|i| {
                let s = amp * (2.0 * std::f64::consts::PI * freq * (i as f64 / sr as f64)).sin() as f32;
                [s, s]
            })
            .collect()
    }

    #[test]
    fn test_decoder_state_karaoke_crossfade_and_dsp_meter_gate() {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let id = format!("{}_{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
        let dir = std::env::temp_dir();
        let dry_44 = dir.join(format!("encore_pc_dry44_{id}.wav"));
        let dry_48 = dir.join(format!("encore_pc_dry48_{id}.wav"));
        let inst_p = dir.join(format!("encore_pc_inst_{id}.wav"));
        let voc_p = dir.join(format!("encore_pc_voc_{id}.wav"));
        let _cleanup = TempCleanup(vec![
            dry_44.clone(),
            dry_48.clone(),
            inst_p.clone(),
            voc_p.clone(),
        ]);

        let inst = synth_tone(44_100, 44_100, 100.0, 0.45);
        let voc = synth_tone(44_100, 44_100, 440.0, 0.35);
        let dry44: Vec<[f32; 2]> = inst
            .iter()
            .zip(voc.iter())
            .map(|(a, b)| [a[0] + b[0], a[1] + b[1]])
            .collect();
        let dry48 = synth_tone(48_000, 48_000, 100.0, 0.5);

        write_wav_sr(&dry_44, 44_100, &dry44);
        write_wav_sr(&dry_48, 48_000, &dry48);
        write_wav_sr(&inst_p, 44_100, &inst);
        write_wav_sr(&voc_p, 44_100, &voc);

        // 1. Same-rate (44.1kHz -> 48kHz) fade-in, steady wet, fade-out + DSP inactive vs active gate.
        let dec = GaplessDecoder::open(Box::new(File::open(&dry_44).unwrap()), Some("wav")).unwrap();
        let ring = Arc::new(AudioRingBuffer::new(16_384));
        let mut st = ActiveDecoderState {
            track_nonce: 1,
            src_sr: 44_100,
            device_sr: 48_000,
            decoder: dec,
            active_cancel: Arc::new(AtomicBool::new(false)),
            resampler: StreamingSincResampler::new(44_100, 48_000),
            karaoke: None,
            ring: ring.clone(),
            device_frames_produced: 0,
            pending_out: Vec::new(),
            pending_offset: 0,
            decode_scratch: Vec::new(),
            eos_signalled: false,
        };
        let sink = CountingSink::new();
        let mut meter = DspMeter::new(48_000);
        let mut drain_buf = vec![[0.0f32; 2]; 4096];

        // Inactive DSP meter emits 0 spectrum frames.
        for _ in 0..4 {
            assert!(st.produce_next_chunk().unwrap());
            let _ = st.flush_pending_to_ring(8192, Some((&mut meter, &sink)));
            ring.pop_slice(&mut drain_buf);
        }
        assert_eq!(sink.frames.lock().unwrap().len(), 0);

        // Enable DSP meter + enter karaoke (same-rate fade-in).
        meter.set_active(true);
        let mut reader = DualStemWavReader::open(&inst_p, &voc_p).unwrap();
        reader.seek_sec(st.decoder.position_sec()).unwrap();
        st.karaoke = Some(ActiveKaraokeState::new(
            "stem_std".to_string(),
            reader,
            44_100,
            48_000,
            0.2,
        ));
        for _ in 0..8 {
            assert!(st.produce_next_chunk().unwrap());
            let _ = st.flush_pending_to_ring(8192, Some((&mut meter, &sink)));
            let n = ring.pop_slice(&mut drain_buf);
            assert!(drain_buf[..n].iter().flatten().all(|v| v.is_finite()));
        }
        assert!(!sink.frames.lock().unwrap().is_empty());
        assert!(sink.frames.lock().unwrap().iter().any(|f| f.energy > 0.1));
        assert_eq!(
            st.karaoke.as_ref().unwrap().mode,
            KaraokeCrossfadeMode::SteadyWet
        );

        // Fade out back to dry.
        let pos = st.karaoke.as_ref().unwrap().reader.position_sec();
        st.decoder.seek(pos).unwrap();
        st.karaoke.as_mut().unwrap().begin_fade_out();
        for _ in 0..8 {
            if !st.produce_next_chunk().unwrap() {
                break;
            }
            let _ = st.flush_pending_to_ring(8192, Some((&mut meter, &sink)));
            ring.pop_slice(&mut drain_buf);
        }
        assert!(st.karaoke.is_none(), "karaoke should cleanly drop after 25ms fade-out");

        // 2. Cross-rate (48kHz track + 44.1kHz stems -> 48kHz device) fade-in + fade-out.
        let dec48 = GaplessDecoder::open(Box::new(File::open(&dry_48).unwrap()), Some("wav")).unwrap();
        let ring48 = Arc::new(AudioRingBuffer::new(16_384));
        let mut st48 = ActiveDecoderState {
            track_nonce: 2,
            src_sr: 48_000,
            device_sr: 48_000,
            decoder: dec48,
            active_cancel: Arc::new(AtomicBool::new(false)),
            resampler: StreamingSincResampler::new(48_000, 48_000),
            karaoke: None,
            ring: ring48.clone(),
            device_frames_produced: 0,
            pending_out: Vec::new(),
            pending_offset: 0,
            decode_scratch: Vec::new(),
            eos_signalled: false,
        };
        let mut r2 = DualStemWavReader::open(&inst_p, &voc_p).unwrap();
        r2.seek_sec(0.0).unwrap();
        st48.karaoke = Some(ActiveKaraokeState::new(
            "stem_hq".to_string(),
            r2,
            48_000,
            48_000,
            0.25,
        ));
        for _ in 0..8 {
            assert!(st48.produce_next_chunk().unwrap());
            let _ = st48.flush_pending_to_ring(8192, None);
            let n = ring48.pop_slice(&mut drain_buf);
            assert!(drain_buf[..n].iter().flatten().all(|v| v.is_finite()));
        }
        assert_eq!(
            st48.karaoke.as_ref().unwrap().mode,
            KaraokeCrossfadeMode::SteadyWet
        );
        let pos2 = st48.karaoke.as_ref().unwrap().reader.position_sec();
        st48.decoder.seek(pos2).unwrap();
        st48.resampler = StreamingSincResampler::new(48_000, 48_000);
        st48.karaoke.as_mut().unwrap().begin_fade_out();
        for _ in 0..10 {
            if !st48.produce_next_chunk().unwrap() {
                break;
            }
            let _ = st48.flush_pending_to_ring(8192, None);
            ring48.pop_slice(&mut drain_buf);
        }
        assert!(
            st48.karaoke.is_none(),
            "cross-rate karaoke should cleanly drop after 25ms fade-out"
        );
    }

    #[test]
    fn test_gapless_promotion_detaches_next_slot_cancel_flag() {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let id = format!("{}_{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
        let dir = std::env::temp_dir();
        let track_a_path = dir.join(format!("encore_gapless_cancel_a_{id}.wav"));
        let track_b_path = dir.join(format!("encore_gapless_cancel_b_{id}.wav"));
        let _cleanup = TempCleanup(vec![track_a_path.clone(), track_b_path.clone()]);

        // Short 100ms Track A and 400ms Track B at 44.1kHz
        write_wav_sr(&track_a_path, 44_100, &synth_tone(44_100, 4_410, 440.0, 0.4));
        write_wav_sr(&track_b_path, 44_100, &synth_tone(44_100, 17_640, 660.0, 0.4));

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let cache = Arc::new(AudioCache::new(dir.join(format!("encore_cache_{id}")), 64));
        let local_lib = Arc::new(LocalLibrary::new(
            dir.join(format!("encore_lib_{id}.json")),
            dir.join(format!("encore_cov_{id}")),
        ));
        let resolver: Arc<dyn UrlResolver> =
            Arc::new(NcmUrlResolver::new(NcmClient::new(std::collections::HashMap::new())));
        let ring = Arc::new(AudioRingBuffer::new(16_384));
        let boundary_ring = Arc::new(BoundaryRing::new());
        let decoder_wake = Arc::new(DecoderWake::new());
        let clock_wake = Arc::new(ClockWake::new());

        let track_a_cancel = Arc::new(AtomicBool::new(false));
        let track_b_cancel = Arc::new(AtomicBool::new(false));

        let dec_a =
            GaplessDecoder::open(Box::new(File::open(&track_a_path).unwrap()), Some("wav"))
                .unwrap();
        let info_a = dec_a.info();
        let dec_b =
            GaplessDecoder::open(Box::new(File::open(&track_b_path).unwrap()), Some("wav"))
                .unwrap();
        let info_b = dec_b.info();

        let core = Arc::new(EngineCore {
            local_library: local_lib,
            cache,
            in_flight: crate::audio_proxy::cache::new_in_flight_downloads(),
            resolver,
            rt_handle: rt.handle().clone(),
            sink: Arc::new(NoopEventSink),
            load_gen: AtomicU64::new(1),
            next_gen: AtomicU64::new(1),
            current_load_cancel: Mutex::new(track_a_cancel.clone()),
            current_ring: Mutex::new(ring.clone()),
            boundary_ring: boundary_ring.clone(),
            device_sr: AtomicU32::new(44_100),
            anchor: Mutex::new(ActiveTrackAnchor::default()),
            has_loaded_track: AtomicBool::new(true),
            is_playing: AtomicBool::new(true),
            desired_playing: AtomicBool::new(true),
            visualizer_active: AtomicBool::new(false),
            needs_reopen_seek: AtomicBool::new(false),
            paused_source_sec: Mutex::new(0.0),
            next_slot: Mutex::new(NextSlotState {
                desired_spec: Some(TrackSpec {
                    track_id: 2,
                    track_nonce: 2,
                    is_local: false,
                    audio_level: "lossless".to_string(),
                    duration_ms: 400,
                    source: "ncm".to_string(),
                    source_id: None,
                    media_mid: None,
                }),
                preload_started_gen: 1,
                preloaded: Some(PreloadedTrack {
                    spec: TrackSpec {
                        track_id: 2,
                        track_nonce: 2,
                        is_local: false,
                        audio_level: "lossless".to_string(),
                        duration_ms: 400,
                        source: "ncm".to_string(),
                        source_id: None,
                        media_mid: None,
                    },
                    info: info_b,
                    decoder: dec_b,
                    predecoded_pcm: Vec::new(),
                    next_gen: 1,
                    cancel_flag: track_b_cancel.clone(),
                }),
                // Shared with Track B's ProgressiveCacheSource before promotion!
                cancel_flag: track_b_cancel.clone(),
            }),
            decoder_wake: decoder_wake.clone(),
            clock_wake,
        });

        let dec_core = core.clone();
        let handle = thread::spawn(move || decoder_thread_main(dec_core));

        let done = Arc::new((Mutex::new(false), Condvar::new()));
        decoder_wake.push_command(DecoderCommand::Load {
            spec: TrackSpec {
                track_id: 1,
                track_nonce: 1,
                is_local: false,
                audio_level: "lossless".to_string(),
                duration_ms: 100,
                source: "ncm".to_string(),
                source_id: None,
                media_mid: None,
            },
            info: info_a,
            decoder: dec_a,
            cancel_flag: track_a_cancel.clone(),
            device_sr: 44_100,
            ring: ring.clone(),
            prefill_frames: 0,
            done: done.clone(),
        });
        wait_bool_done(&done);
        decoder_wake.set_active(true);

        // Drain audio until Track A -> Track B gapless boundary marker is emitted.
        let mut drain = vec![[0.0f32; 2]; 2048];
        let mut crossed_gapless = false;
        for _ in 0..100 {
            let _ = ring.pop_slice(&mut drain);
            decoder_wake.wake_fill();
            while let Some(marker) = boundary_ring.pop() {
                if !marker.is_end_of_stream && marker.to_track_nonce == 2 {
                    crossed_gapless = true;
                }
            }
            if crossed_gapless {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(crossed_gapless, "Track A should have gaplessly promoted Track B");

        // Simulate frontend immediately calling `audio_set_next(Track C)` after gapless transition:
        {
            let mut slot = core.next_slot.lock().unwrap();
            slot.cancel_flag.store(true, Ordering::Release);
            slot.cancel_flag = Arc::new(AtomicBool::new(false));
        }

        // CRITICAL REGRESSION ASSERTION:
        // Setting Track C as the new NextSlot MUST NOT cancel Track B's active download!
        assert!(
            !track_b_cancel.load(Ordering::Acquire),
            "audio_set_next(Track C) must NOT cancel promoted Track B's cancel_flag"
        );
        assert!(
            track_a_cancel.load(Ordering::Acquire),
            "Finished Track A's cancel_flag should be retired on promotion"
        );
        // And `core.current_load_cancel` now owns Track B's cancel_flag (so Stop/Load cancels Track B).
        assert!(Arc::ptr_eq(
            &core.current_load_cancel.lock().unwrap(),
            &track_b_cancel
        ));

        decoder_wake.push_command(DecoderCommand::Quit);
        let _ = handle.join();
    }
}
