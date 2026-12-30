// SPDX-License-Identifier: GPL-3.0-only
//! Reference recordings: WAV, 16-bit whole numbers or 32-bit fractions.
use std::path::Path;

pub fn read(path: &Path) -> Result<(Vec<f32>, usize), String> {
    let b = std::fs::read(path).map_err(|e| format!("无法读取参考录音：{e}"))?;
    let bad = || "参考录音不是可用的 WAV 文件".to_string();
    if b.len() < 44 || &b[..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return Err(bad());
    }
    let (mut at, mut form) = (12, None);
    while at + 8 <= b.len() {
        let size = u32::from_le_bytes(b[at + 4..at + 8].try_into().unwrap()) as usize;
        let body = &b[at + 8..(at + 8).saturating_add(size).min(b.len())];
        if &b[at..at + 4] == b"fmt " && body.len() >= 16 {
            let word = |i| u16::from_le_bytes([body[i], body[i + 1]]);
            form = Some((word(2) as usize, u32::from_le_bytes(body[4..8].try_into().unwrap()) as usize, word(14)));
        } else if &b[at..at + 4] == b"data" {
            let (channels, rate, depth) = form.ok_or_else(bad)?;
            if !(1..=8).contains(&channels) || !(8000..=192_000).contains(&rate) {
                return Err(bad());
            }
            let x: Vec<f32> = match depth {
                16 => body.chunks_exact(2).map(|v| i16::from_le_bytes([v[0], v[1]]) as f32 / 32768.0).collect(),
                32 => body.chunks_exact(4).map(|v| f32::from_le_bytes(v.try_into().unwrap())).collect(),
                _ => return Err(bad()),
            };
            return Ok((x.chunks_exact(channels).map(|c| c.iter().sum::<f32>() / channels as f32).collect(), rate));
        }
        at = at.saturating_add(8 + size + (size & 1));
    }
    Err(bad())
}
