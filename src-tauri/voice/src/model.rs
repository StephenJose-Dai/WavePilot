// SPDX-License-Identifier: GPL-3.0-only
//! The networks of Seed-VC. A port of `voxshift/ai/onnx_backend.py`
//! (https://github.com/Metrix187/voxshift, GPL-3.0) from Python to Rust.
use crate::{dsp::{Features, Resampler, Vocos}, graph::Fit, wav};
use ort::{environment::Environment, session::{builder::GraphOptimizationLevel, Session}, value::TensorRef};
use std::path::{Path, PathBuf};

pub const RATE: usize = 22_050;
pub const HOP: usize = 256;
const BANDS: usize = 80;

pub struct Voice {
    cond: Vec<f32>,
    mel: Vec<f32>,
    frames: usize,
    style: Vec<f32>,
}
/// BigVGAN is the original. Vocos does the same with a small part of the work, but
/// loses more in the voice coder of the radio. For cards that are too slow else.
enum Vocoder {
    Full(Session),
    Light(Session),
}
struct Source {
    env: Environment,
    dir: PathBuf,
    adapter: Option<i32>,
}
pub struct Model {
    source: Source,
    content: Session,
    /// How much the encoder hears at once, in fiftieths of a second. None is the
    /// original thirty seconds, most of them silence.
    words: Option<usize>,
    /// Single precision, for cards that are no faster with half.
    pub wide: bool,
    length: Session,
    step: Session,
    style: Session,
    vocoder: Vocoder,
    vocos: Vocos,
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

impl Source {
    fn open(&self, name: &str, fit: Fit) -> Result<Session, String> {
        let mut b = Session::builder(&self.env).map_err(fail)?.with_optimization_level(GraphOptimizationLevel::All).map_err(fail)?;
        if let Some(id) = self.adapter {
            // DirectML asks for both of these.
            b = b.with_memory_pattern(false).map_err(fail)?.with_parallel_execution(false).map_err(fail)?
                .with_execution_providers([ort::ep::DirectML::default().with_device_id(id).build().error_on_failure()]).map_err(fail)?;
        }
        let path = self.dir.join(name);
        let bad = |e: &dyn std::fmt::Display| format!("无法载入 {name}：{e}");
        if !fit.wide && fit.words.is_none() {
            return b.commit_from_file(path).map_err(|e| bad(&e));
        }
        let raw = std::fs::read(path).map_err(|e| bad(&e))?;
        let fitted = fit.model(&raw).map_err(|e| bad(&e))?;
        drop(raw);
        b.commit_from_memory(&fitted).map_err(|e| bad(&e))
    }
}
impl Model {
    /// Opens the networks, the encoder with a window of `words`. `adapter` counts graphics cards as DXGI does, None
    /// runs on the processor. `told` hears of every one of the five parts.
    pub fn load(dir: &Path, library: &Path, adapter: Option<i32>, words: usize, mut told: impl FnMut(usize)) -> Result<Self, String> {
        let env = ort::init_from(library).map_err(fail)?.with_name("wavepilot-voice").with_telemetry(false).build().map_err(fail)?;
        let source = Source { env, dir: dir.to_owned(), adapter };
        let mut count = 0;
        let mut open = |name: &str, words: Option<usize>| {
            let s = source.open(name, Fit { wide: false, words })?;
            count += 1;
            told(count);
            Ok::<_, String>(s)
        };
        let content = open("whisper_encoder.onnx", Some(words))?;
        let length = open("length_regulator.onnx", None)?;
        let step = open("dit_step.onnx", None)?;
        let style = open("campplus.onnx", None)?;
        let vocoder = Vocoder::Full(open("vocoder.onnx", None)?);
        let features = Features::load(&dir.join("features.npz"))?;
        Ok(Self {
            source, content, words: Some(words), wide: false, length, step, style, vocoder,
            vocos: Vocos::new(&features),
            features,
            resample: Resampler::default(),
            random: Random(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64) | 1, Vec::new()),
        })
    }
    /// Another window for the encoder, to compare with the original.
    #[cfg(test)]
    pub fn listen(&mut self, words: Option<usize>) -> Result<(), String> {
        if self.words != words {
            self.content = self.source.open("whisper_encoder.onnx", Fit { wide: self.wide, words })?;
            self.words = words;
        }
        Ok(())
    }
    pub fn precision(&mut self, wide: bool) -> Result<(), String> {
        if self.wide != wide {
            self.step = self.source.open("dit_step.onnx", Fit { wide, words: None })?;
            self.content = self.source.open("whisper_encoder.onnx", Fit { wide, words: self.words })?;
            self.wide = wide;
        }
        Ok(())
    }
    /// The original vocoder, or the light one.
    pub fn full(&mut self, full: bool) -> Result<(), String> {
        if full != matches!(self.vocoder, Vocoder::Full(_)) {
            self.vocoder = match full {
                true => Vocoder::Full(self.source.open("vocoder.onnx", Fit { wide: false, words: None })?),
                false => Vocoder::Light(self.source.open("vocos.onnx", Fit { wide: false, words: None })?),
            };
        }
        Ok(())
    }
    /// What is said, 50 times a second, 768 numbers each.
    pub fn content(&mut self, x: &[f32]) -> Result<Vec<f32>, String> {
        let mut input = self.features.whisper(x);
        let frames = self.words.map_or(3000, |n| 2 * n);
        if x.len() / 320 + 1 > frames / 2 {
            return Err("一次的语音太长".into());
        }
        if frames < 3000 {
            input = (0..BANDS).flat_map(|b| &input[b * 3000..b * 3000 + frames]).copied().collect();
        }
        let mut out = run!(self.content, "input_features" => numbers([1, BANDS, frames], &input)?);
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
    /// `cond` in the new voice, as sound at `RATE`. Euler steps, the first `guided`
    /// of them with guidance, which doubles their work. Only the last `keep` frames
    /// become sound: the ones before were heard already.
    pub fn speak(&mut self, voice: &Voice, cond: &[f32], steps: usize, guided: usize, keep: usize) -> Result<Vec<f32>, String> {
        const GUIDE: f32 = 0.7;
        let (p, own) = (voice.frames, cond.len() / 512);
        let t = p + own;
        let size = BANDS * t;
        // Everything twice: with the voice and the words, and without.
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
            let twice = if n < guided { 2 } else { 1 };
            let now = [n as f32 / steps as f32; 2];
            let d = run!(self.step, "x" => numbers([twice, BANDS, t], &x[..twice * size])?,
                "prompt_x" => numbers([twice, BANDS, t], &prompt[..twice * size])?,
                "t" => TensorRef::from_array_view(([twice], &now[..twice])).map_err(fail)?,
                "style" => TensorRef::from_array_view(([twice, 192], &style[..twice * 192])).map_err(fail)?,
                "mu" => numbers([twice, t, 512], &mu[..twice * t * 512])?);
            for b in 0..BANDS {
                for i in b * t + p..(b + 1) * t {
                    let change = if twice == 2 { (1.0 + GUIDE) * d[i] - GUIDE * d[i + size] } else { d[i] };
                    x[i] += change / steps as f32;
                    x[i + size] = x[i];
                }
            }
        }
        let mel = |last: usize| -> Vec<f32> { (0..BANDS).flat_map(|b| (b + 1) * t - last..(b + 1) * t).map(|i| x[i]).collect() };
        let last = keep.min(own);
        match &mut self.vocoder {
            Vocoder::Full(s) => Ok(run!(s, "mel" => numbers([1, BANDS, last], &mel(last))?)),
            Vocoder::Light(s) => {
                let mel = self.vocos.bands(&mel(last));
                let out = s.run(ort::inputs!["mels" => numbers([1, BANDS, last], &mel)?]).map_err(fail)?;
                let part = |n: &str| -> Result<&[f32], String> { Ok(out[n].try_extract_tensor::<f32>().map_err(fail)?.1) };
                Ok(self.vocos.wave(part("mag")?, part("x")?, part("y")?))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// The half precision model as it is shipped, fitted to single precision and a
    /// short window, against tests' own fitting by the ONNX tools. WP_HALF names the
    /// shipped model, the others as in stream.rs. Skipped without them.
    #[test]
    fn fitted_networks_say_the_same() {
        let var = |n| std::env::var_os(n);
        let (Some(dir), Some(lib), Some(e)) = (var("WP_HALF"), var("WP_LIBRARY"), var("WP_EXPECTED")) else { return };
        let get = |n: &str| -> Vec<f32> {
            std::fs::read(Path::new(&e).join(n)).unwrap().chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
        };
        let near = |name: &str, got: &[f32], limit: f64| {
            let want = get(name);
            assert_eq!(got.len(), want.len(), "{name}");
            let (d, p) = got.iter().zip(&want).fold((0f64, 0f64), |(d, p), (a, b)| (d + ((a - b) as f64).powi(2), p + (*b as f64).powi(2)));
            println!("{name}: {:.1} dB", 10.0 * (d / p).log10());
            assert!(d < p * limit, "{name}");
        };
        let mut m = Model::load(Path::new(&dir), Path::new(&lib), None, 155, |_| {}).unwrap();
        m.precision(true).unwrap();
        m.full(false).unwrap();
        let v = m.voice(&Path::new(&e).join("voice.wav")).unwrap();
        near("l_words.f32", &m.content(&get("l_in.f32")).unwrap(), 1e-3);
        m.random.1 = get("s_noise.f32");
        near("l_out.f32", &m.speak(&v, &get("l_cond.f32"), 4, 0, 53).unwrap(), 1e-2);
        near("l_out2.f32", &m.speak(&v, &get("l_cond.f32"), 1, 1, 53).unwrap(), 1e-2);
    }
}
