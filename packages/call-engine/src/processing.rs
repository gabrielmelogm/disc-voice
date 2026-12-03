//! Echo cancellation, noise suppression and automatic gain on the
//! microphone, with WebRTC's audio processing (AEC3, NS and AGC2, ported to
//! Rust by `sonora`): the same algorithms Chromium applies for the
//! `echoCancellation`, `noiseSuppression` and `autoGainControl` constraints,
//! so Linux and Windows sound alike.
//!
//! The processing runs on the raw microphone, before its volume and gate
//! ([`crate::input::Microphone`]): the echo canceller needs the signal as the
//! room produced it, and the gain controller must not undo the volume the
//! person chose. The speakers' thread hands what it plays to
//! [`ProcessingControl::push_render`]; the microphone's thread feeds it to
//! the echo canceller right before each of its own blocks, so the processor
//! lives on that thread alone.

use crate::audio::{CHUNK, RATE};
use serde::Deserialize;
use sonora::{
    config::{AdaptiveDigital, EchoCanceller, GainController2, HighPassFilter, NoiseSuppression},
    AudioProcessing, Config, StreamConfig,
};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicU8, Ordering},
        Mutex,
    },
};

/// Render audio waiting for the microphone's thread; older audio is
/// dropped, since an echo that late is no longer what the room plays.
const MAX_RENDER: usize = CHUNK * 20;
/// From handing a block to the speakers' stream to hearing it (Pulse keeps
/// ~40 ms queued, see `Playback`), plus one 10 ms block of capture. AEC3
/// estimates the real delay itself; this is where it starts.
const STREAM_DELAY_MS: i32 = 50;
/// Amplified background noise stays under the default voice threshold
/// (-50 dBFS, on peaks), so the gain controller never opens the gate alone.
const MAX_OUTPUT_NOISE_DBFS: f32 = -60.0;

/// The three processing switches of the voice settings.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcessingSettings {
    pub noise_suppression: bool,
    pub echo_cancellation: bool,
    pub auto_gain_control: bool,
}

impl Default for ProcessingSettings {
    fn default() -> Self {
        Self {
            noise_suppression: true,
            echo_cancellation: true,
            auto_gain_control: true,
        }
    }
}

impl ProcessingSettings {
    pub const OFF: Self = Self {
        noise_suppression: false,
        echo_cancellation: false,
        auto_gain_control: false,
    };

    fn any(self) -> bool {
        self.noise_suppression || self.echo_cancellation || self.auto_gain_control
    }

    fn bits(self) -> u8 {
        u8::from(self.noise_suppression)
            | u8::from(self.echo_cancellation) << 1
            | u8::from(self.auto_gain_control) << 2
    }

    fn from_bits(bits: u8) -> Self {
        Self {
            noise_suppression: bits & 1 != 0,
            echo_cancellation: bits & 2 != 0,
            auto_gain_control: bits & 4 != 0,
        }
    }

    /// The audio processing modules these switches turn on.
    fn config(self) -> Config {
        Config {
            high_pass_filter: self.noise_suppression.then(HighPassFilter::default),
            echo_canceller: self.echo_cancellation.then(EchoCanceller::default),
            noise_suppression: self.noise_suppression.then(NoiseSuppression::default),
            gain_controller2: self.auto_gain_control.then(|| GainController2 {
                adaptive_digital: Some(AdaptiveDigital {
                    max_output_noise_level_dbfs: MAX_OUTPUT_NOISE_DBFS,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        }
    }
}

/// The processing switches of a call, changed by the UI, and what the
/// speakers played since the microphone last looked.
pub(crate) struct ProcessingControl {
    settings: AtomicU8,
    render: Mutex<VecDeque<f32>>,
}

impl ProcessingControl {
    pub fn new(settings: ProcessingSettings) -> Self {
        Self {
            settings: AtomicU8::new(settings.bits()),
            render: Mutex::new(VecDeque::with_capacity(MAX_RENDER)),
        }
    }

    pub fn settings(&self) -> ProcessingSettings {
        ProcessingSettings::from_bits(self.settings.load(Ordering::Relaxed))
    }

    pub fn set(&self, settings: ProcessingSettings) {
        self.settings.store(settings.bits(), Ordering::Relaxed);
    }

    fn render(&self) -> std::sync::MutexGuard<'_, VecDeque<f32>> {
        self.render
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// What the speakers are about to play; kept only while the echo
    /// canceller is on.
    pub fn push_render(&self, samples: &[f32]) {
        if !self.settings().echo_cancellation {
            return;
        }
        let mut render = self.render();
        render.extend(samples);
        if render.len() > MAX_RENDER {
            let excess = render.len() - MAX_RENDER;
            render.drain(..excess);
        }
    }

    /// Moves the whole 10 ms blocks played so far into `into`.
    fn take_render(&self, into: &mut Vec<f32>) {
        let mut render = self.render();
        let whole = render.len() - render.len() % CHUNK;
        into.extend(render.drain(..whole));
    }

    fn clear_render(&self) {
        self.render().clear();
    }
}

/// Something that changes each 10 ms block of the raw microphone before its
/// volume and gate.
pub(crate) trait Stage {
    fn run(&mut self, chunk: &mut [f32], control: &ProcessingControl);
}

/// The microphone's audio processing, built when a switch is first on and
/// dropped when all are off: then the microphone passes through untouched.
pub(crate) struct Processor {
    apm: Option<AudioProcessing>,
    applied: ProcessingSettings,
    render: Vec<f32>,
    scratch: Vec<f32>,
    out: Vec<f32>,
}

impl Processor {
    pub fn new() -> Self {
        Self {
            apm: None,
            applied: ProcessingSettings::OFF,
            render: Vec::with_capacity(MAX_RENDER),
            scratch: vec![0.0; CHUNK],
            out: vec![0.0; CHUNK],
        }
    }

    /// The processor for `settings`, reconfigured when they changed.
    fn apm(&mut self, settings: ProcessingSettings) -> &mut AudioProcessing {
        if let Some(apm) = &mut self.apm {
            if self.applied != settings {
                apm.apply_config(settings.config());
            }
        }
        self.applied = settings;
        self.apm.get_or_insert_with(|| {
            let stream = StreamConfig::new(RATE, 1);
            AudioProcessing::builder()
                .config(settings.config())
                .capture_config(stream)
                .render_config(stream)
                .build()
        })
    }
}

impl Stage for Processor {
    fn run(&mut self, chunk: &mut [f32], control: &ProcessingControl) {
        let settings = control.settings();
        if !settings.any() || chunk.len() != CHUNK {
            self.apm = None;
            self.applied = ProcessingSettings::OFF;
            control.clear_render();
            return;
        }
        if !settings.echo_cancellation {
            control.clear_render();
        }
        self.render.clear();
        control.take_render(&mut self.render);
        self.process(chunk, settings);
    }
}

impl Processor {
    /// Feeds what the speakers played to the echo canceller, then processes
    /// the microphone's block in place.
    fn process(&mut self, chunk: &mut [f32], settings: ProcessingSettings) {
        // Taken out so the processor can be borrowed alongside them.
        let mut render = std::mem::take(&mut self.render);
        let mut scratch = std::mem::take(&mut self.scratch);
        let mut out = std::mem::take(&mut self.out);
        let apm = self.apm(settings);
        if settings.echo_cancellation {
            for block in render.as_chunks::<CHUNK>().0 {
                let _ = apm.process_render_f32(&[&block[..]], &mut [&mut scratch[..]]);
            }
            let _ = apm.set_stream_delay_ms(STREAM_DELAY_MS);
        }
        if apm
            .process_capture_f32(&[&chunk[..]], &mut [&mut out[..]])
            .is_ok()
        {
            for (sample, processed) in chunk.iter_mut().zip(&out) {
                *sample = if processed.is_finite() {
                    processed.clamp(-1.0, 1.0)
                } else {
                    0.0
                };
            }
        }
        render.clear();
        self.render = render;
        self.scratch = scratch;
        self.out = out;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Deterministic white noise (xorshift).
    struct Noise(u32);

    impl Noise {
        fn next(&mut self) -> f32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            (self.0 as f32 / u32::MAX as f32) * 2.0 - 1.0
        }

        fn block(&mut self, amplitude: f32) -> Vec<f32> {
            (0..CHUNK).map(|_| self.next() * amplitude).collect()
        }
    }

    fn energy(samples: &[f32]) -> f32 {
        samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32
    }

    #[test]
    fn settings_from_the_ui_default_to_on() {
        let partial: ProcessingSettings =
            serde_json::from_value(serde_json::json!({ "echoCancellation": false })).unwrap();
        assert_eq!(
            partial,
            ProcessingSettings {
                echo_cancellation: false,
                ..Default::default()
            }
        );
        assert!(serde_json::from_value::<ProcessingSettings>(
            serde_json::json!({ "noiseSuppression": "yes" })
        )
        .is_err());
        for bits in 0..8 {
            assert_eq!(ProcessingSettings::from_bits(bits).bits(), bits);
        }
    }

    #[test]
    fn with_everything_off_the_microphone_passes_untouched() {
        let control = ProcessingControl::new(ProcessingSettings::OFF);
        let mut processor = Processor::new();
        let mut noise = Noise(7);
        for _ in 0..50 {
            let block = noise.block(0.3);
            let mut chunk = block.clone();
            processor.run(&mut chunk, &control);
            assert_eq!(chunk, block);
        }
        assert!(processor.apm.is_none());
    }

    #[test]
    fn the_speakers_are_only_kept_for_the_echo_canceller() {
        let control = ProcessingControl::new(ProcessingSettings {
            echo_cancellation: false,
            ..Default::default()
        });
        control.push_render(&[0.5; CHUNK]);
        assert!(control.render().is_empty());
        control.set(ProcessingSettings::default());
        for _ in 0..40 {
            control.push_render(&[0.5; CHUNK]);
        }
        assert_eq!(control.render().len(), MAX_RENDER, "old audio is dropped");
        control.clear_render();
        control.push_render(&[0.5; CHUNK + CHUNK / 2]);
        let mut taken = Vec::new();
        control.take_render(&mut taken);
        assert_eq!(taken.len(), CHUNK, "only whole blocks");
        assert_eq!(control.render().len(), CHUNK / 2);
    }

    #[test]
    fn switches_apply_from_the_next_block() {
        let control = ProcessingControl::new(ProcessingSettings::OFF);
        let mut processor = Processor::new();
        let mut noise = Noise(3);
        processor.run(&mut noise.block(0.1), &control);
        assert!(processor.apm.is_none());
        control.set(ProcessingSettings {
            noise_suppression: true,
            ..ProcessingSettings::OFF
        });
        let block = noise.block(0.1);
        let mut chunk = block.clone();
        processor.run(&mut chunk, &control);
        assert_ne!(chunk, block, "processed right away");
        control.set(ProcessingSettings::default());
        processor.run(&mut noise.block(0.1), &control);
        assert_eq!(processor.applied, ProcessingSettings::default());
        control.set(ProcessingSettings::OFF);
        let block = noise.block(0.1);
        let mut chunk = block.clone();
        processor.run(&mut chunk, &control);
        assert_eq!(chunk, block, "off again: untouched");
    }

    /// The speakers' sound reaching the microphone 30 ms later, at half its
    /// level, is mostly gone once the echo canceller converged.
    #[test]
    fn the_echo_of_the_speakers_is_cancelled() {
        let control = ProcessingControl::new(ProcessingSettings {
            echo_cancellation: true,
            ..ProcessingSettings::OFF
        });
        let mut processor = Processor::new();
        let mut far = Noise(11);
        let delay = 3;
        let mut played: VecDeque<Vec<f32>> = VecDeque::new();
        let (mut before, mut after) = (0.0, 0.0);
        let blocks = 600; // 6 seconds
        for index in 0..blocks {
            let block = far.block(0.3);
            control.push_render(&block);
            played.push_back(block);
            let mut chunk = if played.len() > delay {
                played
                    .pop_front()
                    .unwrap()
                    .iter()
                    .map(|sample| sample * 0.5)
                    .collect()
            } else {
                vec![0.0; CHUNK]
            };
            let input = energy(&chunk);
            processor.run(&mut chunk, &control);
            if index >= blocks - 100 {
                before += input;
                after += energy(&chunk);
            }
        }
        let reduction = 10.0 * (before / after.max(1e-12)).log10();
        assert!(reduction > 20.0, "echo reduced by only {reduction:.1} dB");
    }

    /// Steady background noise comes out quieter.
    #[test]
    fn steady_noise_is_suppressed() {
        let control = ProcessingControl::new(ProcessingSettings {
            noise_suppression: true,
            ..ProcessingSettings::OFF
        });
        let mut processor = Processor::new();
        let mut noise = Noise(5);
        let (mut before, mut after) = (0.0, 0.0);
        for index in 0..500 {
            let mut chunk = noise.block(0.02);
            let input = energy(&chunk);
            processor.run(&mut chunk, &control);
            if index >= 400 {
                before += input;
                after += energy(&chunk);
            }
        }
        let reduction = 10.0 * (before / after.max(1e-12)).log10();
        assert!(reduction > 6.0, "noise reduced by only {reduction:.1} dB");
    }

    /// Speech-like audio: 150 ms syllables at a random pitch, with breath
    /// noise, then 100 ms of a quiet room (-75 dBFS). Steady signals are
    /// what the gain controller takes for background noise.
    fn speech(amplitude: f32, blocks: usize) -> Vec<Vec<f32>> {
        let mut noise = Noise(9);
        let mut pitch = 140.0_f32;
        let mut time = 0_usize;
        (0..blocks)
            .map(|index| {
                let syllable = index % 25;
                if syllable == 0 {
                    pitch = 120.0 + 60.0 * noise.next().abs();
                }
                (0..CHUNK)
                    .map(|sample| {
                        time += 1;
                        let room = noise.next() * 0.0003;
                        let position = (syllable * CHUNK + sample) as f32 / (15 * CHUNK) as f32;
                        if position >= 1.0 {
                            return room;
                        }
                        let envelope = (position * std::f32::consts::PI).sin();
                        let phase = time as f32 / RATE as f32 * pitch * std::f32::consts::TAU;
                        let voiced = (1..15)
                            .map(|harmonic| (phase * harmonic as f32).sin() / harmonic as f32)
                            .sum::<f32>();
                        room + envelope * amplitude * (voiced + 0.3 * noise.next())
                    })
                    .collect()
            })
            .collect()
    }

    /// Gain in dB over the last two seconds, and the loudest output sample.
    fn agc(input: Vec<Vec<f32>>) -> (f32, f32) {
        let control = ProcessingControl::new(ProcessingSettings {
            auto_gain_control: true,
            ..ProcessingSettings::OFF
        });
        let mut processor = Processor::new();
        let count = input.len();
        let (mut before, mut after, mut peak) = (0.0, 0.0, 0.0_f32);
        for (index, mut chunk) in input.into_iter().enumerate() {
            let energy_in = energy(&chunk);
            processor.run(&mut chunk, &control);
            peak = chunk
                .iter()
                .fold(peak, |peak, sample| peak.max(sample.abs()));
            if index >= count - 200 {
                before += energy_in;
                after += energy(&chunk);
            }
        }
        (10.0 * (after / before.max(1e-12)).log10(), peak)
    }

    #[test]
    fn the_gain_controller_raises_a_quiet_voice() {
        let (gain, peak) = agc(speech(0.015, 1000));
        assert!(gain > 10.0, "raised by only {gain:.1} dB");
        assert!(peak <= 1.0);
    }

    #[test]
    fn the_gain_controller_does_not_push_a_loud_voice_past_full_scale() {
        let (gain, peak) = agc(speech(0.25, 1000));
        assert!(gain < 3.0, "raised a loud voice by {gain:.1} dB");
        assert!(peak <= 1.0);
    }

    /// A fan is not a voice: the gain controller leaves it alone, so it
    /// cannot open the voice gate.
    #[test]
    fn the_gain_controller_does_not_raise_steady_noise() {
        let mut fan = Noise(13);
        let (gain, _) = agc((0..1000).map(|_| fan.block(0.01)).collect());
        assert!(gain < 1.0, "raised the noise by {gain:.1} dB");
    }

    /// Time to process one second of audio with everything on, for the CPU
    /// budget (`cargo test --release -- --ignored --nocapture cpu`).
    #[test]
    #[ignore]
    fn cpu_cost_of_one_second() {
        let control = ProcessingControl::new(ProcessingSettings::default());
        let mut processor = Processor::new();
        let mut noise = Noise(1);
        let seconds = 20;
        let start = std::time::Instant::now();
        for _ in 0..seconds * 100 {
            control.push_render(&noise.block(0.2));
            processor.run(&mut noise.block(0.2), &control);
        }
        let per_second = start.elapsed() / seconds;
        println!("{per_second:?} per second of audio");
    }
}
