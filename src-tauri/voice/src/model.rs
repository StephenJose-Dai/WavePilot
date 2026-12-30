// SPDX-License-Identifier: GPL-3.0-only
//! The networks of Seed-VC. A port of `voxshift/ai/onnx_backend.py`
//! (https://github.com/Metrix187/voxshift, GPL-3.0) from Python to Rust.
use crate::{dsp::{Features, Resampler}, wav};
use ort::{session::{builder::GraphOptimizationLevel, Session}, value::TensorRef};
use std::path::Path;

pub const RATE: usize = 22_050;
pub const HOP: usize = 256;
const BANDS: usize = 80;

pub struct Voice {
    cond: Vec<f32>,
    mel: Vec<f32>,
    frames: usize,
    style: Vec<f32>,
}
pub struct Model {
    content: Session,
    length: Session,
    step: Session,
    style: Session,
    vocoder: Session,
    features: Features,
    pub resample: Resampler,
    pub random: Random,
}
/// Normal noise. xorshift64* and Box-Muller.
pub struct Random(pub u64, pub Vec<f32>);
impl Random {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        ((self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
    fn fill(&mut self, n: usize) -> Vec<f32> {
        if self.1.len() >= n { // a fixed noise, for comparison with the original
            return self.1[..n].to_vec();
        }
        (0..n).map(|_| ((-2.0 * self.next().ln()).sqrt() * (std::f64::consts::TAU * self.next()).cos()) as f32).collect()
    }
}
fn fail(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn numbers<'a>(shape: [usize; 3], data: &'a [f32]) -> Result<TensorRef<'a, f32>, String> {
    TensorRef::from_array_view((shape, data)).map_err(fail)
}
macro_rules! run {
    ($s:expr, $($name:literal => $v:expr),+) => {{
        let out = $s.run(ort::inputs![$($name => $v),+]).map_err(fail)?;
        let (_, data) = out[0].try_extract_tensor::<f32>().map_err(fail)?;
        data.to_vec()
    }};
}

impl Model {
    /// `adapter` counts graphics cards as DXGI does. None runs on the processor,
    /// far too slowly for speech, for tests only.
    pub fn load(dir: &Path, library: &Path, adapter: Option<i32>, mut told: impl FnMut(usize)) -> Result<Self, String> {
        let env = ort::init_from(library).map_err(fail)?.with_name("wavepilot-voice").with_telemetry(false).build().map_err(fail)?;
        let mut count = 0;
        let mut open = |name: &str| -> Result<Session, String> {
            let mut b = Session::builder(&env).map_err(fail)?.with_optimization_level(GraphOptimizationLevel::All).map_err(fail)?;
            if let Some(id) = adapter {
                // DirectML asks for both of these.
                b = b.with_memory_pattern(false).map_err(fail)?.with_parallel_execution(false).map_err(fail)?
                    .with_execution_providers([ort::ep::DirectML::default().with_device_id(id).build().error_on_failure()]).map_err(fail)?;
            }
            let s = b.commit_from_file(dir.join(name)).map_err(|e| format!("无法载入 {name}：{e}"))?;
            count += 1;
            told(count);
            Ok(s)
        };
        Ok(Self {
            content: open("whisper_encoder.onnx")?,
            length: open("length_regulator.onnx")?,
            step: open("dit_step.onnx")?,
            style: open("campplus.onnx")?,
            vocoder: open("vocoder.onnx")?,
            features: Features::load(&dir.join("features.npz"))?,
            resample: Resampler::default(),
            random: Random(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64) | 1, Vec::new()),
        })
    }
    /// What is said, 50 times a second, 768 numbers each.
    pub fn content(&mut self, x: &[f32]) -> Result<Vec<f32>, String> {
        let input = self.features.whisper(x);
        let mut out = run!(self.content, "input_features" => numbers([1, BANDS, 3000], &input)?);
        out.truncate((x.len() / 320 + 1) * 768);
        Ok(out)
    }
    pub fn length(&mut self, content: &[f32], frames: usize) -> Result<Vec<f32>, String> {
        let n = [frames as i64];
        Ok(run!(self.length, "content" => numbers([1, content.len() / 768, 768], content)?,
            "ylens" => TensorRef::from_array_view(([1usize], &n[..])).map_err(fail)?))
    }
    /// Learns a voice from the first three seconds of a recording.
    pub fn voice(&mut self, path: &Path) -> Result<Voice, String> {
        let (x, rate) = wav::read(path)?;
        let mut x = self.resample.run(&x, rate, RATE);
        if x.len() < RATE * 2 {
            return Err("参考录音太短，至少需要 3 秒".into());
        }
        if x.iter().fold(0f32, |a, v| a.max(v.abs())) < 0.01 {
            return Err("参考录音没有声音".into());
        }
        // One length for all voices: graphics cards prepare anew for every size.
        while x.len() < RATE * 3 {
            x.extend_from_within(..(RATE * 3 - x.len()).min(x.len()));
        }
        x.truncate(RATE * 3);
        let low = self.resample.run(&x, RATE, 16_000);
        let (mel, frames) = self.features.mel(&x);
        let content = self.content(&low)?;
        let cond = self.length(&content, frames)?;
        let (bank, n) = self.features.kaldi(&low);
        let style = run!(self.style, "fbank" => numbers([1, n, BANDS], &bank)?);
        Ok(Voice { cond, mel, frames, style })
    }
    /// `cond` in the new voice, as sound at `RATE`. Euler steps with guidance.
    pub fn speak(&mut self, voice: &Voice, cond: &[f32], steps: usize, guide: f32) -> Result<Vec<f32>, String> {
        let (p, own) = (voice.frames, cond.len() / 512);
        let t = p + own;
        let size = BANDS * t;
        // Every input twice: with the voice and the words, and without.
        let mut mu = voice.cond.clone();
        mu.extend_from_slice(cond);
        mu.resize(2 * t * 512, 0.0);
        let mut style = voice.style.clone();
        style.resize(2 * 192, 0.0);
        let mut prompt = vec![0f32; 2 * size];
        let mut x = self.random.fill(size);
        for b in 0..BANDS {
            prompt[b * t..b * t + p].copy_from_slice(&voice.mel[b * p..(b + 1) * p]);
            x[b * t..b * t + p].fill(0.0);
        }
        x.extend_from_within(..);
        for n in 0..steps {
            let now = [n as f32 / steps as f32; 2];
            let d = run!(self.step, "x" => numbers([2, BANDS, t], &x)?, "prompt_x" => numbers([2, BANDS, t], &prompt)?,
                "t" => TensorRef::from_array_view(([2usize], &now[..])).map_err(fail)?,
                "style" => TensorRef::from_array_view(([2usize, 192], &style[..])).map_err(fail)?,
                "mu" => numbers([2, t, 512], &mu)?);
            for b in 0..BANDS {
                for i in b * t + p..(b + 1) * t {
                    x[i] += ((1.0 + guide) * d[i] - guide * d[i + size]) / steps as f32;
                    x[i + size] = x[i];
                }
            }
        }
        let mel: Vec<f32> = (0..BANDS).flat_map(|b| b * t + p..(b + 1) * t).map(|i| x[i]).collect();
        Ok(run!(self.vocoder, "mel" => numbers([1, BANDS, own], &mel)?))
    }
}
