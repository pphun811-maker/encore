use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

const MIN_SAMPLE_RATE: u32 = 8_000;
const MAX_SAMPLE_RATE: u32 = 192_000;
const WINDOW_HZ: f64 = 30.0;
const LOW_CUTOFF_HZ: f64 = 180.0;
const MID_CUTOFF_HZ: f64 = 1_600.0;
const LOW_WEIGHT: f64 = 2.1;
const MID_WEIGHT: f64 = 1.3;
const HIGH_WEIGHT: f64 = 0.65;
const TOTAL_WEIGHT: f64 = 4.05;
const ENERGY_GAIN: f64 = 1.15;

/// 30Hz 频谱能量与通量帧，用于前端 `audio:spectrum` 事件。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumFrame {
    pub energy: f32,
    pub flux: f32,
}

pub struct DspMeter {
    active: bool,
    sample_rate: u32,
    alpha_low: f32,
    alpha_mid: f32,
    hop_frames: usize,
    window_count: usize,
    lp_low: f32,
    lp_mid: f32,
    acc_low: f64,
    acc_mid: f64,
    acc_high: f64,
    prev_low: f64,
    prev_mid: f64,
    prev_high: f64,
    has_prev: bool,
}

impl DspMeter {
    pub fn new(sample_rate: u32) -> Self {
        let sample_rate = sample_rate.clamp(MIN_SAMPLE_RATE, MAX_SAMPLE_RATE);
        let alpha_low = 1.0 - (-2.0 * PI * LOW_CUTOFF_HZ / sample_rate as f64).exp();
        let alpha_mid = 1.0 - (-2.0 * PI * MID_CUTOFF_HZ / sample_rate as f64).exp();
        let hop_frames = (sample_rate as f64 / WINDOW_HZ).round().max(1.0) as usize;

        Self {
            active: false,
            sample_rate,
            alpha_low: alpha_low as f32,
            alpha_mid: alpha_mid as f32,
            hop_frames,
            window_count: 0,
            lp_low: 0.0,
            lp_mid: 0.0,
            acc_low: 0.0,
            acc_mid: 0.0,
            acc_high: 0.0,
            prev_low: 0.0,
            prev_mid: 0.0,
            prev_high: 0.0,
            has_prev: false,
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        let sample_rate = sample_rate.clamp(MIN_SAMPLE_RATE, MAX_SAMPLE_RATE);
        let alpha_low = 1.0 - (-2.0 * PI * LOW_CUTOFF_HZ / sample_rate as f64).exp();
        let alpha_mid = 1.0 - (-2.0 * PI * MID_CUTOFF_HZ / sample_rate as f64).exp();
        let hop_frames = (sample_rate as f64 / WINDOW_HZ).round().max(1.0) as usize;

        self.sample_rate = sample_rate;
        self.alpha_low = alpha_low as f32;
        self.alpha_mid = alpha_mid as f32;
        self.hop_frames = hop_frames;
        self.reset();
    }

    pub fn set_active(&mut self, active: bool) {
        if self.active != active {
            self.active = active;
            self.reset();
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn reset(&mut self) {
        self.window_count = 0;
        self.lp_low = 0.0;
        self.lp_mid = 0.0;
        self.acc_low = 0.0;
        self.acc_mid = 0.0;
        self.acc_high = 0.0;
        self.prev_low = 0.0;
        self.prev_mid = 0.0;
        self.prev_high = 0.0;
        self.has_prev = false;
    }

    pub fn push_frames<F: FnMut(SpectrumFrame)>(&mut self, frames: &[[f32; 2]], mut on_frame: F) {
        if !self.active {
            return;
        }

        for frame in frames {
            let left = if frame[0].is_finite() {
                frame[0]
            } else {
                0.0
            };
            let right = if frame[1].is_finite() {
                frame[1]
            } else {
                0.0
            };
            let mono = ((left as f64 + right as f64) * 0.5) as f32;

            self.lp_low += self.alpha_low * (mono - self.lp_low);
            self.lp_mid += self.alpha_mid * (mono - self.lp_mid);
            if !self.lp_low.is_finite() {
                self.lp_low = 0.0;
            }
            if !self.lp_mid.is_finite() {
                self.lp_mid = 0.0;
            }

            let low = self.lp_low as f64;
            let mid = (self.lp_mid - self.lp_low) as f64;
            let high = mono as f64 - self.lp_mid as f64;

            self.acc_low += low * low;
            self.acc_mid += mid * mid;
            self.acc_high += high * high;
            self.window_count += 1;

            if self.window_count >= self.hop_frames {
                on_frame(self.finish_window());
            }
        }
    }

    fn finish_window(&mut self) -> SpectrumFrame {
        let inv_count = 1.0 / self.window_count.max(1) as f64;
        let cur_low = finite_nonnegative((self.acc_low * inv_count).powf(0.25));
        let cur_mid = finite_nonnegative((self.acc_mid * inv_count).powf(0.25));
        let cur_high = finite_nonnegative((self.acc_high * inv_count).powf(0.25));

        let flux = if self.has_prev {
            let df_low = (cur_low - self.prev_low).max(0.0);
            let df_mid = (cur_mid - self.prev_mid).max(0.0);
            let df_high = (cur_high - self.prev_high).max(0.0);
            let weighted =
                (df_low * LOW_WEIGHT + df_mid * MID_WEIGHT + df_high * HIGH_WEIGHT) / TOTAL_WEIGHT;
            finite_nonnegative(weighted) as f32
        } else {
            0.0
        };

        self.has_prev = true;
        self.prev_low = cur_low;
        self.prev_mid = cur_mid;
        self.prev_high = cur_high;

        let energy = finite_nonnegative(cur_low * ENERGY_GAIN).clamp(0.0, 1.0) as f32;

        self.window_count = 0;
        self.acc_low = 0.0;
        self.acc_mid = 0.0;
        self.acc_high = 0.0;

        SpectrumFrame { energy, flux }
    }
}

fn finite_nonnegative(value: f64) -> f64 {
    if value.is_finite() && value >= 0.0 {
        value
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dsp_meter_inactive_zero_output() {
        let sample_rate = 48_000u32;
        let mut meter = DspMeter::new(sample_rate);
        let frames = vec![[0.9f32, 0.9f32]; sample_rate as usize];
        let mut callbacks = 0usize;

        meter.push_frames(&frames, |_| callbacks += 1);

        assert!(!meter.is_active());
        assert_eq!(callbacks, 0);
        assert_eq!(meter.window_count, 0);
        assert_eq!(meter.lp_low, 0.0);
        assert_eq!(meter.lp_mid, 0.0);
        assert_eq!(meter.acc_low, 0.0);
        assert_eq!(meter.acc_mid, 0.0);
        assert_eq!(meter.acc_high, 0.0);

        meter.set_active(true);
        let mut silence_frames = 0usize;
        meter.push_frames(&[[0.0; 2]; 1_600], |frame| {
            silence_frames += 1;
            assert_eq!(
                frame,
                SpectrumFrame {
                    energy: 0.0,
                    flux: 0.0,
                }
            );
        });
        assert_eq!(silence_frames, 1);
    }

    #[test]
    fn test_dsp_meter_drum_pulse_envelope() {
        let sample_rate = 48_000u32;
        let duration_samples = sample_rate as usize * 4;
        let mut frames = Vec::with_capacity(duration_samples);
        let mut phase = 0.0f32;
        let phase_step = 2.0 * std::f32::consts::PI * 80.0 / sample_rate as f32;
        let pulse_period = sample_rate as usize / 2;

        for index in 0..duration_samples {
            let t_in_pulse = (index % pulse_period) as f32 / sample_rate as f32;
            let envelope = if t_in_pulse < 0.12 {
                0.9 * (-t_in_pulse / 0.045).exp()
            } else {
                0.0
            };
            let sample = envelope * phase.sin();
            frames.push([sample, sample]);
            phase += phase_step;
            if phase >= std::f32::consts::TAU {
                phase -= std::f32::consts::TAU;
            }
        }

        let mut meter = DspMeter::new(sample_rate);
        meter.set_active(true);
        let mut output = Vec::new();
        meter.push_frames(&frames, |frame| output.push(frame));

        assert!(
            (115..=125).contains(&output.len()),
            "expected ~120 frames, got {}",
            output.len()
        );
        assert!(output.iter().all(|frame| {
            frame.energy.is_finite()
                && frame.flux.is_finite()
                && (0.0..=1.0).contains(&frame.energy)
                && frame.flux >= 0.0
        }));

        let mut pulse_energy_max = 0.0f32;
        let mut pulse_flux_max = 0.0f32;
        let mut silent_energy_max = 0.0f32;
        let mut silent_flux_max = 0.0f32;
        for (index, frame) in output.iter().enumerate() {
            let window_center_sec = (index as f64 + 0.5) / WINDOW_HZ;
            let pulse_phase = window_center_sec % 0.5;
            if pulse_phase < 0.08 {
                pulse_energy_max = pulse_energy_max.max(frame.energy);
                pulse_flux_max = pulse_flux_max.max(frame.flux);
            } else if (0.25..0.45).contains(&pulse_phase) {
                silent_energy_max = silent_energy_max.max(frame.energy);
                silent_flux_max = silent_flux_max.max(frame.flux);
            }
        }

        assert!(pulse_energy_max > silent_energy_max * 5.0);
        assert!(pulse_flux_max > silent_flux_max * 5.0);
        assert!(pulse_energy_max > 0.25);
        assert!(pulse_flux_max > 0.05);
        assert!(silent_energy_max < 0.05);
    }

    #[test]
    fn test_dsp_meter_sample_rate_and_reset() {
        let mut meter = DspMeter::new(48_000);
        meter.set_active(true);
        assert_eq!(meter.hop_frames, 1_600);

        let first_frames = vec![[0.8f32, 0.8f32]; 1_600];
        let mut first = Vec::new();
        meter.push_frames(&first_frames, |frame| first.push(frame));
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].flux, 0.0);
        assert!(first[0].energy > 0.0);

        meter.set_sample_rate(96_000);
        assert_eq!(meter.hop_frames, 3_200);
        assert!(meter.is_active());
        assert_eq!(meter.window_count, 0);
        assert_eq!(meter.acc_low, 0.0);
        assert_eq!(meter.prev_low, 0.0);
        assert!(!meter.has_prev);

        let mut second = Vec::new();
        meter.push_frames(&vec![[0.8f32, 0.8f32]; 3_199], |frame| second.push(frame));
        assert!(second.is_empty());
        meter.push_frames(&[[0.8, 0.8]], |frame| second.push(frame));
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].flux, 0.0);

        meter.reset();
        let mut after_reset = Vec::new();
        meter.push_frames(&vec![[0.0, 0.0]; 3_200], |frame| after_reset.push(frame));
        assert_eq!(
            after_reset,
            vec![SpectrumFrame {
                energy: 0.0,
                flux: 0.0,
            }]
        );

        meter.set_sample_rate(0);
        assert_eq!(meter.hop_frames, 267);
        meter.set_sample_rate(u32::MAX);
        assert_eq!(meter.hop_frames, 6_400);

        let frame = SpectrumFrame {
            energy: 0.25,
            flux: 0.5,
        };
        let json = serde_json::to_string(&frame).unwrap();
        assert_eq!(json, r#"{"energy":0.25,"flux":0.5}"#);
        assert_eq!(serde_json::from_str::<SpectrumFrame>(&json).unwrap(), frame);
    }
}
