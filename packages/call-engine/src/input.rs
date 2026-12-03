//! What the microphone sends: its audio processing first (echo, noise and
//! gain, see [`crate::processing`]), then its volume, then the gate that
//! decides whether anything goes out at all — voice activity above a
//! threshold, or push-to-talk while the shortcut is held. The browser client
//! applies the same volume and gate in an AudioWorklet (`micGate.ts`).

use crate::processing::{ProcessingControl, Stage};
use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Mutex,
};

/// Lowest threshold, in dBFS: at it the gate never closes.
pub const MIN_THRESHOLD: f32 = -100.0;
/// Highest microphone volume (200%).
pub const MAX_GAIN: f32 = 2.0;
/// How long the gate stays open after the last loud block, so words that
/// end softly are not cut.
const HOLD_SECONDS: f32 = 0.3;
/// The gate fades in over 5 ms and out over 20 ms: no clicks.
const ATTACK_SECONDS: f32 = 0.005;
const RELEASE_SECONDS: f32 = 0.02;

/// How the microphone is sent, from the voice settings.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct InputSettings {
    /// Microphone volume, from 0 to [`MAX_GAIN`].
    pub gain: f32,
    /// Send only while the push-to-talk shortcut is held.
    pub push_to_talk: bool,
    /// Voice activity: blocks whose peak (after the volume) is below this,
    /// in dBFS, are not sent. [`MIN_THRESHOLD`] sends everything.
    pub threshold: f32,
}

impl Default for InputSettings {
    fn default() -> Self {
        Self {
            gain: 1.0,
            push_to_talk: false,
            threshold: -50.0,
        }
    }
}

impl InputSettings {
    /// Values from the UI, kept in range.
    pub fn sanitized(self) -> Self {
        let defaults = Self::default();
        Self {
            gain: if self.gain.is_finite() {
                self.gain.clamp(0.0, MAX_GAIN)
            } else {
                defaults.gain
            },
            push_to_talk: self.push_to_talk,
            threshold: if self.threshold.is_finite() {
                self.threshold.clamp(MIN_THRESHOLD, 0.0)
            } else {
                defaults.threshold
            },
        }
    }
}

/// The input settings of a call, changed by the UI while the microphone
/// thread reads them, and the level it measured for the settings meter.
pub(crate) struct InputControl {
    settings: Mutex<InputSettings>,
    held: AtomicBool,
    /// Highest peak (f32 bits) since the meter last read it.
    level: AtomicU32,
}

impl InputControl {
    pub fn new(settings: InputSettings) -> Self {
        Self {
            settings: Mutex::new(settings.sanitized()),
            held: AtomicBool::new(false),
            level: AtomicU32::new(0),
        }
    }

    pub fn settings(&self) -> InputSettings {
        *self
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn set(&self, settings: InputSettings) {
        *self
            .settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = settings.sanitized();
    }

    /// Whether the push-to-talk shortcut is held.
    pub fn held(&self) -> bool {
        self.held.load(Ordering::Relaxed)
    }

    pub fn set_held(&self, held: bool) {
        self.held.store(held, Ordering::Relaxed);
    }

    pub fn record_level(&self, peak: f32) {
        // Non-negative floats order like their bits.
        self.level
            .fetch_max(peak.max(0.0).to_bits(), Ordering::Relaxed);
    }

    /// The highest peak since the last call, from 0 to 1.
    pub fn take_level(&self) -> f32 {
        f32::from_bits(self.level.swap(0, Ordering::Relaxed))
    }
}

/// Peak in dBFS; silence is [`MIN_THRESHOLD`].
pub fn decibels(peak: f32) -> f32 {
    if peak > 0.0 {
        (20.0 * peak.log10()).max(MIN_THRESHOLD)
    } else {
        MIN_THRESHOLD
    }
}

/// The gate of one microphone stream.
pub(crate) struct Gate {
    rate: f32,
    /// Samples the gate stays open for without another loud block.
    hold: usize,
    /// Where the fade is, from 0 (closed) to 1 (open).
    level: f32,
}

impl Gate {
    pub fn new(rate: u32) -> Self {
        Self {
            rate: rate as f32,
            hold: 0,
            level: 0.0,
        }
    }

    /// Applies the volume and the gate to `samples` in place. Returns the
    /// block's peak after the volume, which is what the threshold compares.
    pub fn process(&mut self, samples: &mut [f32], settings: &InputSettings, held: bool) -> f32 {
        let mut peak = 0.0_f32;
        for sample in samples.iter_mut() {
            *sample = (*sample * settings.gain).clamp(-1.0, 1.0);
            peak = peak.max(sample.abs());
        }
        let open = if settings.push_to_talk {
            self.hold = 0;
            held
        } else if settings.threshold <= MIN_THRESHOLD || decibels(peak) >= settings.threshold {
            self.hold = (self.rate * HOLD_SECONDS) as usize;
            true
        } else {
            self.hold = self.hold.saturating_sub(samples.len());
            self.hold > 0
        };
        let (target, step) = if open {
            (1.0, 1.0 / (self.rate * ATTACK_SECONDS))
        } else {
            (0.0, 1.0 / (self.rate * RELEASE_SECONDS))
        };
        for sample in samples.iter_mut() {
            self.level = if self.level < target {
                (self.level + step).min(target)
            } else {
                (self.level - step).max(target)
            };
            *sample *= self.level;
        }
        peak
    }
}

/// The microphone's path to the encoder, one 10 ms block at a time:
/// processing, then (per 20 ms packet) volume and gate.
pub(crate) struct Microphone<S> {
    stage: S,
    gate: Gate,
    packet: usize,
    pending: Vec<f32>,
}

impl<S: Stage> Microphone<S> {
    pub fn new(stage: S, rate: u32, packet: usize) -> Self {
        Self {
            stage,
            gate: Gate::new(rate),
            packet,
            pending: Vec::with_capacity(packet),
        }
    }

    /// Adds one block of the raw microphone. Once a packet is complete,
    /// applies the volume and gate to it and returns its peak (after the
    /// volume); the packet is then [`Self::packet`] until the next push.
    pub fn push(
        &mut self,
        chunk: &mut [f32],
        processing: &ProcessingControl,
        settings: &InputSettings,
        held: bool,
    ) -> Option<f32> {
        if self.pending.len() >= self.packet {
            self.pending.clear();
        }
        self.stage.run(chunk, processing);
        self.pending.extend_from_slice(chunk);
        if self.pending.len() < self.packet {
            return None;
        }
        Some(self.gate.process(&mut self.pending, settings, held))
    }

    pub fn packet(&self) -> &[f32] {
        &self.pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::processing::ProcessingSettings;

    const RATE: u32 = 48_000;
    const BLOCK: usize = 960;

    fn voice(settings: InputSettings) -> InputSettings {
        InputSettings {
            push_to_talk: false,
            ..settings
        }
    }

    #[test]
    fn quiet_blocks_are_not_sent_and_loud_ones_are() {
        let settings = voice(InputSettings {
            threshold: -40.0,
            ..Default::default()
        });
        let mut gate = Gate::new(RATE);
        // -46 dBFS: under the threshold.
        let mut quiet = [0.005_f32; BLOCK];
        gate.process(&mut quiet, &settings, false);
        assert!(quiet.iter().all(|&sample| sample == 0.0));
        // -14 dBFS: over it; fully open after the 5 ms fade.
        let mut loud = [0.2_f32; BLOCK];
        let peak = gate.process(&mut loud, &settings, false);
        assert!((peak - 0.2).abs() < 1e-6);
        assert!(loud[0] < 0.01);
        assert!((loud[BLOCK - 1] - 0.2).abs() < 1e-6);
    }

    #[test]
    fn the_gate_holds_open_after_speech_then_fades_out() {
        let settings = voice(InputSettings {
            threshold: -40.0,
            ..Default::default()
        });
        let mut gate = Gate::new(RATE);
        gate.process(&mut [0.2; BLOCK], &settings, false);
        // 300 ms of hold: 15 blocks of 20 ms stay open.
        for _ in 0..14 {
            let mut soft = [0.005_f32; BLOCK];
            gate.process(&mut soft, &settings, false);
            assert!((soft[BLOCK - 1] - 0.005).abs() < 1e-6);
        }
        let mut soft = [0.005_f32; BLOCK];
        gate.process(&mut soft, &settings, false);
        assert!(soft[BLOCK - 1].abs() < 1e-6, "closed once the hold ran out");
        assert!(soft[0] > 0.0, "fades out instead of cutting");
    }

    #[test]
    fn the_lowest_threshold_sends_everything() {
        let settings = voice(InputSettings {
            threshold: MIN_THRESHOLD,
            ..Default::default()
        });
        let mut gate = Gate::new(RATE);
        let mut quiet = [0.0001_f32; BLOCK];
        gate.process(&mut quiet, &settings, false);
        assert!((quiet[BLOCK - 1] - 0.0001).abs() < 1e-9);
    }

    #[test]
    fn push_to_talk_sends_only_while_held() {
        let settings = InputSettings {
            push_to_talk: true,
            threshold: -40.0,
            ..Default::default()
        };
        let mut gate = Gate::new(RATE);
        let mut released = [0.5_f32; BLOCK];
        gate.process(&mut released, &settings, false);
        assert!(released.iter().all(|&sample| sample == 0.0));
        // Held, even quiet speech goes out: the threshold does not apply.
        let mut held = [0.005_f32; BLOCK];
        gate.process(&mut held, &settings, true);
        assert!((held[BLOCK - 1] - 0.005).abs() < 1e-6);
        // Released, it stops right away (no hold), after the fade.
        let mut after = [0.5_f32; BLOCK];
        gate.process(&mut after, &settings, false);
        assert!(after[BLOCK - 1].abs() < 1e-4);
    }

    #[test]
    fn the_volume_applies_before_the_threshold_and_clips() {
        let settings = voice(InputSettings {
            gain: 2.0,
            threshold: -40.0,
            ..Default::default()
        });
        let mut gate = Gate::new(RATE);
        // 0.006 is under -40 dBFS (0.01); doubled, it is over it.
        let mut block = [0.006_f32; BLOCK];
        let peak = gate.process(&mut block, &settings, false);
        assert!((peak - 0.012).abs() < 1e-6);
        assert!((block[BLOCK - 1] - 0.012).abs() < 1e-6);
        let mut loud = [0.9_f32; BLOCK];
        assert_eq!(gate.process(&mut loud, &settings, false), 1.0);
    }

    #[test]
    fn settings_from_the_ui_are_kept_in_range() {
        let settings: InputSettings = serde_json::from_value(
            serde_json::json!({ "gain": 9, "threshold": -500, "pushToTalk": true }),
        )
        .unwrap();
        let settings = settings.sanitized();
        assert_eq!(settings.gain, MAX_GAIN);
        assert_eq!(settings.threshold, MIN_THRESHOLD);
        assert!(settings.push_to_talk);
        let partial: InputSettings = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(partial, InputSettings::default());
        let nan = InputSettings {
            gain: f32::NAN,
            threshold: f32::INFINITY,
            push_to_talk: false,
        }
        .sanitized();
        assert_eq!(nan.gain, 1.0);
        assert_eq!(nan.threshold, -50.0);
    }

    /// Multiplies by 10 and remembers the loudest sample it was given.
    struct Amplifier {
        seen: f32,
    }

    impl Stage for Amplifier {
        fn run(&mut self, chunk: &mut [f32], _: &ProcessingControl) {
            for sample in chunk.iter_mut() {
                self.seen = self.seen.max(sample.abs());
                *sample *= 10.0;
            }
        }
    }

    #[test]
    fn processing_comes_before_the_volume_and_the_gate() {
        let processing = ProcessingControl::new(ProcessingSettings::default());
        let settings = voice(InputSettings {
            gain: 2.0,
            threshold: -20.0,
            ..Default::default()
        });
        let mut mic = Microphone::new(Amplifier { seen: 0.0 }, RATE, BLOCK);
        // 0.01 at 200% is 0.02 (-34 dBFS), under the threshold; processed
        // first it is 0.1, at 200% 0.2 (-14 dBFS), over it.
        let half = BLOCK / 2;
        assert_eq!(
            mic.push(&mut [0.01; BLOCK / 2], &processing, &settings, false),
            None
        );
        let peak = mic.push(&mut [0.01; BLOCK / 2], &processing, &settings, false);
        assert_eq!(
            mic.stage.seen, 0.01,
            "the processing gets the raw microphone"
        );
        assert!((peak.unwrap() - 0.2).abs() < 1e-6);
        assert_eq!(mic.packet().len(), BLOCK);
        assert!(
            (mic.packet()[BLOCK - 1] - 0.2).abs() < 1e-6,
            "the gate opened"
        );
        // The next block starts a new packet.
        assert_eq!(
            mic.push(&mut [0.0; BLOCK / 2], &processing, &settings, false),
            None
        );
        assert_eq!(mic.packet().len(), half);
    }

    #[test]
    fn the_meter_reports_the_highest_peak_once() {
        let control = InputControl::new(InputSettings::default());
        control.record_level(0.2);
        control.record_level(0.6);
        control.record_level(0.1);
        assert_eq!(control.take_level(), 0.6);
        assert_eq!(control.take_level(), 0.0);
        assert_eq!(decibels(0.0), MIN_THRESHOLD);
        assert!((decibels(0.1) + 20.0).abs() < 1e-4);
    }
}
