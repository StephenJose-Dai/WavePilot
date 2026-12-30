// SPDX-License-Identifier: GPL-3.0-only
//! Sound to network features and back. A port of `voxshift/ai/features.py`
//! (https://github.com/Metrix187/voxshift, GPL-3.0) from Python to Rust.
use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::{collections::HashMap, f64::consts::PI, io::Read, path::Path, sync::Arc};

pub struct Matrix {
    pub rows: usize,
    pub cols: usize,
    pub data: Vec<f64>,
}
impl Matrix {
    fn at(&self, r: usize, c: usize) -> f64 {
        self.data[r * self.cols + c]
    }
    /// For every column its first and last row that is not zero.
    fn spans(&self) -> Vec<(usize, usize)> {
        (0..self.cols)
            .map(|c| {
                let used = |r: &usize| self.at(*r, c) != 0.0;
                let first = (0..self.rows).find(used).unwrap_or(0);
                (first, (0..self.rows).rev().find(used).map_or(0, |r| r + 1))
            })
            .collect()
    }
    fn turned(self) -> Matrix {
        let data = (0..self.cols).flat_map(|c| (0..self.rows).map(move |r| (r, c))).map(|(r, c)| self.at(r, c)).collect();
        Matrix { rows: self.cols, cols: self.rows, data }
    }
}

fn npy(raw: &[u8]) -> Result<Matrix, String> {
    let bad = || "特征文件格式无效".to_string();
    if raw.len() < 12 || &raw[..6] != b"\x93NUMPY" {
        return Err(bad());
    }
    let (skip, len) = if raw[6] == 1 {
        (10, u16::from_le_bytes([raw[8], raw[9]]) as usize)
    } else {
        (12, u32::from_le_bytes([raw[8], raw[9], raw[10], raw[11]]) as usize)
    };
    let head = std::str::from_utf8(raw.get(skip..skip + len).ok_or_else(bad)?).map_err(|_| bad())?;
    let body = &raw[skip + len..];
    if head.contains("'fortran_order': True") {
        return Err(bad());
    }
    let shape: Vec<usize> = head.split("'shape': (").nth(1).and_then(|s| s.split(')').next()).ok_or_else(bad)?
        .split(',').filter_map(|v| v.trim().parse().ok()).collect();
    let data: Vec<f64> = if head.contains("<f8") {
        body.chunks_exact(8).map(|b| f64::from_le_bytes(b.try_into().unwrap())).collect()
    } else if head.contains("<f4") {
        body.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap()) as f64).collect()
    } else {
        return Err(bad());
    };
    match shape[..] {
        [rows, cols] if rows * cols == data.len() => Ok(Matrix { rows, cols, data }),
        _ => Err(bad()),
    }
}

pub struct Features {
    whisper: (Matrix, Vec<(usize, usize)>),
    mel: (Matrix, Vec<(usize, usize)>),
    kaldi: (Matrix, Vec<(usize, usize)>),
    fft: [Arc<dyn Fft<f64>>; 3],
}

/// `numpy.hanning(n)`
fn hanning(n: usize) -> Vec<f64> {
    (0..n).map(|i| 0.5 - 0.5 * (2.0 * PI * i as f64 / (n - 1) as f64).cos()).collect()
}
/// `numpy.pad(x, pad, mode="reflect")`
fn reflect(x: &[f64], pad: usize) -> Vec<f64> {
    let n = x.len() as isize;
    let fold = |mut i: isize| {
        while i < 0 || i >= n {
            i = if i < 0 { -i } else { 2 * (n - 1) - i };
        }
        i as usize
    };
    (-(pad as isize)..n + pad as isize).map(|i| x[fold(i)]).collect()
}
fn power(fft: &dyn Fft<f64>, frame: impl Iterator<Item = f64>, buf: &mut Vec<Complex<f64>>) {
    buf.clear();
    buf.extend(frame.map(|v| Complex::new(v, 0.0)));
    buf.resize(fft.len(), Complex::default());
    fft.process(buf);
}
fn weigh((m, spans): &(Matrix, Vec<(usize, usize)>), value: impl Fn(usize) -> f64) -> Vec<f64> {
    let v: Vec<f64> = (0..m.rows).map(value).collect();
    spans.iter().enumerate().map(|(c, &(a, b))| (a..b).map(|r| m.at(r, c) * v[r]).sum()).collect()
}

impl Features {
    pub fn load(path: &Path) -> Result<Self, String> {
        let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
        let mut get = |name: &str| -> Result<Matrix, String> {
            let mut raw = Vec::new();
            zip.by_name(name).map_err(|e| e.to_string())?.read_to_end(&mut raw).map_err(|e| e.to_string())?;
            npy(&raw)
        };
        // All as [bins, bands].
        let with = |m: Matrix, rows: usize| -> Result<_, String> {
            if m.rows != rows || m.cols != 80 {
                return Err("特征文件尺寸不符".into());
            }
            let s = m.spans();
            Ok((m, s))
        };
        let (a, b, c) = (get("whisper_mel_filters.npy")?, get("mel_basis.npy")?, get("kaldi_mel_banks.npy")?);
        let mut plan = FftPlanner::new();
        Ok(Self {
            whisper: with(a, 201)?,
            mel: with(b.turned(), 513)?,
            kaldi: with(c.turned(), 257)?,
            fft: [400, 1024, 512].map(|n| plan.plan_fft_forward(n)),
        })
    }
    /// Sound at 16 kHz to the 30 s input of Whisper, [80, 3000].
    pub fn whisper(&self, x: &[f32]) -> Vec<f32> {
        const FRAMES: usize = 3000;
        let mut pad: Vec<f64> = x.iter().take(480_000).map(|&v| v as f64).collect();
        let heard = (pad.len() / 160 + 3).min(FRAMES);
        pad.resize(480_000, 0.0);
        let pad = reflect(&pad, 200);
        let win = hanning(401);
        let (mut out, mut buf, mut top) = (vec![-10.0f64; 80 * FRAMES], Vec::new(), -10.0f64);
        for f in 0..heard {
            power(&*self.fft[0], (0..400).map(|i| pad[f * 160 + i] * win[i]), &mut buf);
            for (b, v) in weigh(&self.whisper, |k| buf[k].norm_sqr()).into_iter().enumerate() {
                let v = v.max(1e-10).log10();
                top = top.max(v);
                out[b * FRAMES + f] = v;
            }
        }
        out.into_iter().map(|v| ((v.max(top - 8.0) + 4.0) / 4.0) as f32).collect()
    }
    /// Sound at the rate of the model to its log spectrum, [80, frames].
    pub fn mel(&self, x: &[f32]) -> (Vec<f32>, usize) {
        let pad = reflect(&x.iter().map(|&v| v as f64).collect::<Vec<_>>(), 384);
        let win = hanning(1025);
        let frames = (pad.len() - 1024) / 256 + 1;
        let (mut out, mut buf) = (vec![0.0f32; 80 * frames], Vec::new());
        for f in 0..frames {
            power(&*self.fft[1], (0..1024).map(|i| pad[f * 256 + i] * win[i]), &mut buf);
            for (b, v) in weigh(&self.mel, |k| (buf[k].norm_sqr() + 1e-9).sqrt()).into_iter().enumerate() {
                out[b * frames + f] = v.max(1e-5).ln() as f32;
            }
        }
        (out, frames)
    }
    /// Sound at 16 kHz to the input of the speaker network, [frames, 80], mean removed.
    pub fn kaldi(&self, x: &[f32]) -> (Vec<f32>, usize) {
        let win: Vec<f64> = hanning(400).into_iter().map(|v| v.powf(0.85)).collect();
        let frames = (x.len() - 400) / 160 + 1;
        let (mut out, mut buf) = (Vec::with_capacity(80 * frames), Vec::new());
        for f in 0..frames {
            let s = &x[f * 160..f * 160 + 400];
            let mean = s.iter().map(|&v| v as f64).sum::<f64>() / 400.0;
            let v = |i: usize| s[i] as f64 - mean;
            power(&*self.fft[2], (0..400).map(|i| (v(i) - 0.97 * v(i.saturating_sub(1))) * win[i]), &mut buf);
            out.extend(weigh(&self.kaldi, |k| buf[k].norm_sqr()).into_iter().map(|v| v.max(f32::EPSILON as f64).ln() as f32));
        }
        for b in 0..80 {
            let mean = (0..frames).map(|f| out[f * 80 + b] as f64).sum::<f64>() / frames as f64;
            (0..frames).for_each(|f| out[f * 80 + b] -= mean as f32);
        }
        (out, frames)
    }
}

fn bessel(x: f64) -> f64 {
    let (mut sum, mut term, mut k) = (1.0, 1.0, 1.0);
    while term > 1e-17 * sum {
        term *= (x / 2.0 / k).powi(2);
        sum += term;
        k += 1.0;
    }
    sum
}
/// The same as `scipy.signal.resample_poly` with its default window.
#[derive(Default)]
pub struct Resampler(HashMap<(usize, usize), Vec<f64>>);
impl Resampler {
    pub fn run(&mut self, x: &[f32], from: usize, to: usize) -> Vec<f32> {
        if from == to || x.is_empty() {
            return x.to_vec();
        }
        let gcd = |mut a: usize, mut b: usize| { while b > 0 { (a, b) = (b, a % b); } a };
        let g = gcd(from, to);
        let (up, down) = (to / g, from / g);
        let wide = up.max(down);
        let half = 10 * wide;
        let h = self.0.entry((up, down)).or_insert_with(|| {
            let mut h: Vec<f64> = (0..=2 * half).map(|i| {
                let t = i as f64 - half as f64;
                let a = PI * t / wide as f64;
                let sinc = if t == 0.0 { 1.0 } else { a.sin() / a };
                sinc * bessel(5.0 * (1.0 - (t / half as f64).powi(2)).max(0.0).sqrt()) / bessel(5.0)
            }).collect();
            let sum: f64 = h.iter().sum();
            h.iter_mut().for_each(|v| *v *= up as f64 / sum);
            h
        });
        (0..(x.len() * up).div_ceil(down)).map(|n| {
            // y[n] = sum over m of x[m] h[n*down - m*up + half]
            let at = n * down + half;
            let first = at.saturating_sub(2 * half).div_ceil(up);
            let last = (at / up).min(x.len() - 1);
            (first..=last).map(|m| x[m] as f64 * h[at - m * up]).sum::<f64>() as f32
        }).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Against numbers of the Python original: WP_FEATURES names a folder with
    /// features.npz, WP_EXPECTED one with the results. Skipped without them.
    #[test]
    fn same_as_the_original() {
        let (Some(f), Some(e)) = (std::env::var_os("WP_FEATURES"), std::env::var_os("WP_EXPECTED")) else { return };
        let get = |n: &str| -> Vec<f32> {
            std::fs::read(Path::new(&e).join(format!("p_{n}.f32"))).unwrap().chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
        };
        let same = |name: &str, got: &[f32], limit: f32| {
            let want = get(name);
            assert_eq!(got.len(), want.len(), "{name}");
            let worst = got.iter().zip(&want).fold(0f32, |a, (x, y)| a.max((x - y).abs()));
            println!("{name}: {worst:e}");
            assert!(worst < limit, "{name}: {worst}");
        };
        let f = Features::load(&Path::new(&f).join("features.npz")).unwrap();
        let (x, w) = (get("x16"), get("w"));
        same("whisper", &f.whisper(&x), 1e-4);
        same("mel", &f.mel(&w).0, 1e-4);
        let low = Resampler::default().run(&w, 22_050, 16_000);
        same("down", &low, 1e-5);
        same("kaldi", &f.kaldi(&get("down")).0, 1e-3);
    }
    #[test]
    fn resampling_keeps_length_and_tone() {
        let tone = |rate: f64, n: usize| -> Vec<f32> { (0..n).map(|i| (2.0 * PI * 440.0 * i as f64 / rate).sin() as f32).collect() };
        let y = Resampler::default().run(&tone(22_050.0, 22_050), 22_050, 16_000);
        assert_eq!(y.len(), 16_000);
        let want = tone(16_000.0, 16_000);
        assert!((400..15_600).all(|i| (y[i] - want[i]).abs() < 0.01));
    }
}
