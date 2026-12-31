// SPDX-License-Identifier: GPL-3.0-only
//! Live conversion, block by block. A port of `NumpyStreamer` in
//! `voxshift/ai/onnx_backend.py` (https://github.com/Metrix187/voxshift, GPL-3.0).
use crate::model::{Model, Voice, HOP, RATE};

/// Sound goes in and comes out at this rate.
pub const IO: usize = 16_000;
const TICK: usize = IO / 50;
const FADE: usize = 2 * TICK;
const SEARCH: usize = TICK;
const PAST: usize = 125 * TICK; // for the words
const NEAR: usize = 25; // of that, ticks for the voice
const AHEAD: usize = TICK;
/// Frames the vocoder hears before its first one counts.
const CONTEXT: usize = 20;

/// What the encoder hears at once at once, in fiftieths of a second. The
/// longest block needs 280. The silence after it matters: without it the end of
/// the words, the very part that is new, comes out blurred.
pub const WINDOW: usize = 600;

pub struct Stream {
    pub block: usize,
    pub steps: usize,
    /// Steps with guidance.
    pub guided: usize,
    /// Makes sound only of what is new and a little before. The original makes it
    /// of everything.
    pub trim: bool,
    input: Vec<f32>,
    tail: Vec<f32>,
    waiting: Vec<f32>,
    loud: bool,
    /// Samples that went in and did not come out yet.
    owed: usize,
}
impl Stream {
    /// `block` in fiftieths of a second.
    pub fn new(block: usize, steps: usize, guided: usize, trim: bool) -> Self {
        let block = block * TICK;
        Self { block, steps, guided, trim, input: vec![0.0; PAST + FADE + SEARCH + block + AHEAD], tail: vec![0.0; FADE], waiting: Vec::new(), loud: false, owed: 0 }
    }
    pub fn reset(&mut self) {
        *self = Self::new(self.block / TICK, self.steps, self.guided, self.trim);
    }
    pub fn push(&mut self, m: &mut Model, voice: &Voice, x: &[f32], mut out: impl FnMut(&[f32])) -> Result<(), String> {
        self.waiting.extend_from_slice(x);
        self.owed += x.len();
        while self.waiting.len() >= self.block {
            let part: Vec<f32> = self.waiting.drain(..self.block).collect();
            let y = self.convert(m, voice, &part)?;
            self.owed -= y.len().min(self.owed);
            out(&y);
        }
        Ok(())
    }
    /// The rest of what was said, once the microphone is off.
    pub fn finish(&mut self, m: &mut Model, voice: &Voice, mut out: impl FnMut(&[f32])) -> Result<(), String> {
        // The answer lags behind the input by this much.
        let mut left = self.owed + if self.owed > 0 || self.loud { AHEAD + FADE + SEARCH } else { 0 };
        while left > 0 {
            let mut part = std::mem::take(&mut self.waiting);
            part.resize(self.block, 0.0);
            let y = self.convert(m, voice, &part)?;
            let n = left.min(y.len());
            out(&y[..n]);
            left -= n;
        }
        self.reset();
        Ok(())
    }
    pub fn convert(&mut self, m: &mut Model, voice: &Voice, part: &[f32]) -> Result<Vec<f32>, String> {
        self.input.drain(..part.len());
        self.input.extend_from_slice(part);
        let power = part.iter().map(|v| (v * v) as f64).sum::<f64>() / part.len() as f64;
        let loud = 20.0 * (power.sqrt() + 1e-9).log10() > -55.0;
        let ticks = (self.block + FADE + SEARCH) / TICK;
        let mut y = vec![0.0; ticks * TICK];
        if loud || self.loud {
            let skip = PAST / TICK - NEAR;
            let words = m.content(&self.input)?;
            let frames = (NEAR + ticks + AHEAD / TICK) * RATE / 50 / HOP;
            let cond = m.length(&words[skip * 768..], frames)?;
            let keep = if self.trim { ((ticks + 1) * RATE / 50).div_ceil(HOP) + CONTEXT } else { usize::MAX };
            let wave = m.speak(voice, &cond, self.steps, self.guided, keep)?;
            let (want, late) = (ticks * RATE / 50, AHEAD / TICK * RATE / 50);
            let wave = m.resample.run(&wave[wave.len().saturating_sub(want + late)..wave.len() - late], RATE, IO);
            let n = wave.len().min(y.len());
            y[..n].copy_from_slice(&wave[..n]);
        }
        self.loud = loud;
        // Joins the blocks where their waves fit best.
        let (mut best, mut off) = (f64::MIN, 0);
        for o in 0..=SEARCH {
            let (mut both, mut own) = (0f64, 1e-8f64);
            for (a, b) in y[o..o + FADE].iter().zip(&self.tail) {
                both += (a * b) as f64;
                own += (a * a) as f64;
            }
            let fit = both / own.sqrt();
            if fit > best {
                (best, off) = (fit, o);
            }
        }
        y.drain(..off);
        for i in 0..FADE {
            let w = (std::f32::consts::FRAC_PI_2 * i as f32 / (FADE - 1) as f32).sin().powi(2);
            y[i] = y[i] * w + self.tail[i] * (1.0 - w);
        }
        self.tail.copy_from_slice(&y[self.block..self.block + FADE]);
        y.truncate(self.block);
        Ok(y)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    /// The whole way with the real networks on the processor, against the Python
    /// original with the same noise. Takes minutes. WP_MODEL names the model
    /// folder, WP_LIBRARY ONNX Runtime, WP_EXPECTED the folder with voice.wav,
    /// s_in.f32, s_noise.f32 and s_out.f32. Skipped without them.
    #[test]
    fn same_as_the_original() {
        let var = |n| std::env::var_os(n);
        let (Some(dir), Some(lib), Some(e)) = (var("WP_MODEL"), var("WP_LIBRARY"), var("WP_EXPECTED")) else { return };
        let get = |n: &str| -> Vec<f32> {
            std::fs::read(Path::new(&e).join(n)).unwrap().chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
        };
        let mut m = Model::load(Path::new(&dir), Path::new(&lib), None, WINDOW, |_| {}).unwrap();
        m.listen(None).unwrap();
        let v = m.voice(&Path::new(&e).join("voice.wav")).unwrap();
        m.random.1 = get("s_noise.f32");
        let (x, want) = (get("s_in.f32"), get("s_out.f32"));
        let mut s = Stream::new(25, 6, 6, false);
        let mut y = Vec::new();
        s.push(&mut m, &v, &x, |p| y.extend_from_slice(p)).unwrap();
        assert_eq!(y.len(), want.len());
        let (mut d, mut p) = (0f64, 0f64);
        for (a, b) in y.iter().zip(&want) {
            d += ((a - b) as f64).powi(2);
            p += (*b as f64).powi(2);
        }
        println!("difference {:.1} dB, power {:.4}", 10.0 * (d / p).log10(), p / want.len() as f64);
        assert!(d < p * 1e-4);
        // Everything that went in comes out again.
        s.push(&mut m, &v, &x[..1000], |p| y.extend_from_slice(p)).unwrap();
        s.finish(&mut m, &v, |p| y.extend_from_slice(p)).unwrap();
        assert_eq!(y.len(), x.len() + 1000 + AHEAD + FADE + SEARCH);
        assert!(s.waiting.is_empty() && s.owed == 0);
    }
}
