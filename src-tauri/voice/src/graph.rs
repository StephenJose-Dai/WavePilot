// SPDX-License-Identifier: GPL-3.0-only
//! Fits a network to a slower graphics card before it is loaded: full precision
//! for cards that gain nothing from half, and a Whisper encoder that listens to
//! as much as there is instead of always to thirty seconds. Works on the bytes of
//! the ONNX file, which are nested fields of the Protocol Buffers format.

struct Field<'a> {
    id: u64,
    /// The value of a number, the length of anything else.
    number: u64,
    /// Tag, length and all.
    whole: &'a [u8],
    body: Option<&'a [u8]>,
}
fn varint(b: &[u8], at: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..70).step_by(7) {
        let c = *b.get(*at)?;
        *at += 1;
        v |= ((c & 127) as u64).checked_shl(shift)?;
        if c < 128 {
            return Some(v);
        }
    }
    None
}
fn fields(b: &[u8]) -> Result<Vec<Field<'_>>, String> {
    let (mut all, mut at) = (Vec::new(), 0);
    let mut next = || -> Option<Field<'_>> {
        let from = at;
        let tag = varint(b, &mut at)?;
        let (mut number, mut body) = (0, None);
        match tag & 7 {
            0 => number = varint(b, &mut at)?,
            1 => at += 8,
            5 => at += 4,
            2 => {
                number = varint(b, &mut at)?;
                let end = at.checked_add(number as usize)?;
                body = Some(b.get(at..end)?);
                at = end;
            }
            _ => return None,
        }
        Some(Field { id: tag >> 3, number, whole: b.get(from..at)?, body })
    };
    let mut used = 0;
    while used < b.len() {
        let f = next().ok_or("模型文件格式无效")?;
        used += f.whole.len();
        all.push(f);
    }
    Ok(all)
}
fn put(out: &mut Vec<u8>, mut v: u64) {
    while v > 127 {
        out.push(v as u8 | 128);
        v >>= 7;
    }
    out.push(v as u8);
}
fn number(out: &mut Vec<u8>, id: u64, v: u64) {
    put(out, id << 3);
    put(out, v);
}
fn bytes(out: &mut Vec<u8>, id: u64, b: &[u8]) {
    put(out, id << 3 | 2);
    put(out, b.len() as u64);
    out.extend_from_slice(b);
}
fn half(h: u16) -> f32 {
    let (sign, exp, part) = ((h as u32 >> 15) << 31, h as u32 >> 10 & 31, h as u32 & 1023);
    match exp {
        0 => f32::from_bits(sign | (part as f32 / 16_777_216.0).to_bits()),
        31 => f32::from_bits(sign | 0x7f80_0000 | part << 13),
        _ => f32::from_bits(sign | (exp + 112) << 23 | part << 13),
    }
}

const FLOAT: u64 = 1;
const INT64: u64 = 7;
const HALF: u64 = 10;
/// The length of Whisper's window, fifty to the second.
const WINDOW: u64 = 1500;

pub struct Fit {
    /// Single instead of half precision.
    pub wide: bool,
    /// The window of the encoder.
    pub words: Option<usize>,
}
impl Fit {
    pub fn model(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity(if self.wide { b.len() * 2 } else { b.len() });
        for f in fields(b)? {
            match (f.id, f.body) {
                (7, Some(g)) => bytes(&mut out, 7, &self.graph(g)?),
                _ => out.extend_from_slice(f.whole),
            }
        }
        Ok(out)
    }
    fn graph(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity(if self.wide { b.len() * 2 } else { b.len() });
        for f in fields(b)? {
            match (f.id, f.body) {
                (1, Some(n)) => bytes(&mut out, 1, &self.node(n)?),
                (5, Some(t)) => bytes(&mut out, 5, &self.tensor(t)?),
                // The sizes and kinds of what is in between are found out again.
                (13, _) => {}
                (11 | 12, Some(v)) if self.words.is_some() => bytes(&mut out, f.id, &self.shape(v, 0)?),
                _ => out.extend_from_slice(f.whole),
            }
        }
        Ok(out)
    }
    fn node(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        let all = fields(b)?;
        let cast = all.iter().any(|f| f.id == 4 && f.body == Some(b"Cast"));
        let mut out = Vec::with_capacity(b.len());
        for f in all {
            match (f.id, f.body) {
                (5, Some(a)) => {
                    let parts = fields(a)?;
                    let to = cast && self.wide && parts.iter().any(|p| p.id == 1 && p.body == Some(b"to"));
                    let mut attribute = Vec::with_capacity(a.len());
                    for p in parts {
                        match (p.id, p.body) {
                            (3, None) if to && p.number == HALF => number(&mut attribute, 3, FLOAT),
                            (5, Some(t)) => bytes(&mut attribute, 5, &self.tensor(t)?),
                            (6, Some(g)) => bytes(&mut attribute, 6, &self.graph(g)?),
                            _ => attribute.extend_from_slice(p.whole),
                        }
                    }
                    bytes(&mut out, 5, &attribute);
                }
                _ => out.extend_from_slice(f.whole),
            }
        }
        Ok(out)
    }
    fn tensor(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        let all = fields(b)?;
        let kind = all.iter().find(|f| f.id == 2).map_or(0, |f| f.number);
        let mut dims = Vec::new();
        for f in all.iter().filter(|f| f.id == 1) {
            match f.body {
                None => dims.push(f.number),
                Some(p) => {
                    let mut at = 0;
                    while at < p.len() {
                        dims.push(varint(p, &mut at).ok_or("模型文件格式无效")?);
                    }
                }
            }
        }
        let wide = self.wide && kind == HALF;
        // Position numbers: one row for every fiftieth of a second.
        let cut = self.words.filter(|_| dims.len() == 2 && dims[0] == WINDOW && kind != INT64);
        // A size that is written into the network.
        let size = self.words.filter(|_| kind == INT64);
        if !wide && cut.is_none() && size.is_none() {
            return Ok(b.to_vec());
        }
        let mut out = Vec::with_capacity(b.len() * 2);
        if let Some(n) = cut {
            dims[0] = n as u64;
        }
        for d in &dims {
            number(&mut out, 1, *d);
        }
        for f in all {
            match (f.id, f.body) {
                (1, _) => {}
                (2, _) => number(&mut out, 2, if wide { FLOAT } else { kind }),
                (9, Some(raw)) => {
                    let raw = match cut {
                        Some(n) => raw.get(..raw.len() / WINDOW as usize * n).ok_or("模型文件格式无效")?,
                        None => raw,
                    };
                    if wide {
                        let all: Vec<u8> = raw.chunks_exact(2).flat_map(|v| half(u16::from_le_bytes([v[0], v[1]])).to_le_bytes()).collect();
                        bytes(&mut out, 9, &all);
                    } else if let Some(n) = size {
                        let all: Vec<u8> = raw.chunks_exact(8).flat_map(|v| {
                            let v = u64::from_le_bytes(v.try_into().unwrap());
                            (if v == WINDOW { n as u64 } else { v }).to_le_bytes()
                        }).collect();
                        bytes(&mut out, 9, &all);
                    } else {
                        bytes(&mut out, 9, raw);
                    }
                }
                // Half precision is also written as whole numbers. Not by this exporter.
                (4 | 5 | 7, _) => return Err("模型格式与此版本不符".into()),
                _ => out.extend_from_slice(f.whole),
            }
        }
        Ok(out)
    }
    /// The sizes an input or output announces, wherever they are in it.
    fn shape(&self, b: &[u8], depth: u32) -> Result<Vec<u8>, String> {
        // value > type > tensor > shape > dimension
        let inner = [2, 1, 2, 1];
        let n = self.words.unwrap_or(0) as u64;
        let mut out = Vec::with_capacity(b.len());
        for f in fields(b)? {
            match f.body {
                Some(p) if inner.get(depth as usize) == Some(&f.id) => bytes(&mut out, f.id, &self.shape(p, depth + 1)?),
                None if depth == 4 && f.id == 1 && f.number == WINDOW => number(&mut out, 1, n),
                None if depth == 4 && f.id == 1 && f.number == 2 * WINDOW => number(&mut out, 1, 2 * n),
                _ => out.extend_from_slice(f.whole),
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn half_precision_is_read_exactly() {
        for (h, f) in [(0x3c00, 1.0), (0xc000, -2.0), (0x3555, 0.333_251_95), (0x7bff, 65504.0), (0x0001, 5.960_464_5e-8), (0x8000, -0.0), (0x7c00, f32::INFINITY)] {
            assert_eq!(half(h).to_bits(), (f as f32).to_bits(), "{h:x}");
        }
        assert!(half(0x7e00).is_nan());
    }
    #[test]
    fn broken_files_are_refused() {
        let all = Fit { wide: true, words: Some(150) };
        for bad in [&[0x3a, 0xff, 0xff][..], &[0x3a, 5, 1], &[0x07], &[0x80; 20]] {
            assert!(all.model(bad).is_err());
        }
        assert_eq!(all.model(&[8, 7, 0x3a, 0]).unwrap(), [8, 7, 0x3a, 0]);
    }
}
