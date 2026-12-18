use std::{
    fs::{create_dir_all, File, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
};
#[derive(Clone, Copy, Debug, PartialEq)]
enum Format {
    Wav,
    Aiff,
    MuLaw,
    Flac,
}
impl Format {
    fn parse(s: &str) -> Result<Self, String> {
        match s {
            "wav" => Ok(Self::Wav),
            "aiff" => Ok(Self::Aiff),
            "mulaw" => Ok(Self::MuLaw),
            "flac" => Ok(Self::Flac),
            _ => Err("未知录音格式".into()),
        }
    }
    fn ext(self) -> &'static str {
        match self {
            Self::Aiff => "aiff",
            Self::Flac => "flac",
            _ => "wav",
        }
    }
    fn header(self, samples: u32) -> Vec<u8> {
        match self {
            Self::Wav => header(2 * samples),
            Self::Aiff => {
                let n = samples * 2;
                let mut b = b"FORM".to_vec();
                b.extend((46 + n).to_be_bytes());
                b.extend(b"AIFFCOMM");
                b.extend(18u32.to_be_bytes());
                b.extend(1u16.to_be_bytes());
                b.extend(samples.to_be_bytes());
                b.extend(16u16.to_be_bytes());
                b.extend([0x40, 0x0b, 0xfa, 0, 0, 0, 0, 0, 0, 0]); // 8000 as an 80-bit extended float
                b.extend(b"SSND");
                b.extend((8 + n).to_be_bytes());
                b.extend([0; 8]);
                b
            }
            Self::MuLaw => {
                let mut b = b"RIFF".to_vec();
                b.extend((50 + samples + (samples & 1)).to_le_bytes());
                b.extend(b"WAVEfmt ");
                b.extend(18u32.to_le_bytes());
                b.extend([7, 0, 1, 0]);
                b.extend(8000u32.to_le_bytes());
                b.extend(8000u32.to_le_bytes());
                b.extend([1, 0, 8, 0, 0, 0]);
                b.extend(b"fact");
                b.extend(4u32.to_le_bytes());
                b.extend(samples.to_le_bytes());
                b.extend(b"data");
                b.extend(samples.to_le_bytes());
                b
            }
            Self::Flac => {
                let mut b = b"fLaC".to_vec();
                b.extend([0x80, 0, 0, 34]); // Last and only metadata block: STREAMINFO
                b.extend((BLOCK as u16).to_be_bytes());
                b.extend((BLOCK as u16).to_be_bytes());
                b.extend([0; 6]); // frame size range unknown while writing
                b.extend(((8000u64 << 44) | (15 << 36) | u64::from(samples)).to_be_bytes());
                b.extend([0; 16]); // optional MD5 unavailable, each frame has its own CRC
                b
            }
        }
    }
}

fn mu_law(sample: i16) -> u8 {
    let magnitude = i32::from(sample).abs().min(32635) + 132;
    let exp = 24 - magnitude.leading_zeros();
    let mantissa = (magnitude >> (exp + 3)) & 15;
    !(((sample < 0) as u8) << 7 | (exp as u8) << 4 | mantissa as u8)
}

// Fixed 60 ms FLAC frames (RFC 9639). Use constant, fixed order 1 + Rice,
// or verbatim according to the PCM, without buffering an entire transmission.
const BLOCK: usize = 480;
fn flac_frame(index: u32, pcm: &[i16]) -> Vec<u8> {
    let mut frame = vec![0xff, 0xf8, 0x70, 0x08];
    // Fixed-block stream numbers use FLAC's UTF-8-like unsigned encoding.
    if index < 128 {
        frame.push(index as u8);
    } else {
        let n = (32 - index.leading_zeros() + 3) / 5;
        frame.push((0xffu8 << (8 - n)) | (index >> (6 * (n - 1))) as u8);
        for j in (0..n - 1).rev() {
            frame.push(0x80 | ((index >> (6 * j)) & 63) as u8);
        }
    }
    frame.extend(((pcm.len() - 1) as u16).to_be_bytes());
    let mut crc = 0u8;
    for x in &frame {
        crc ^= x;
        for _ in 0..8 {
            crc = (crc << 1) ^ if crc & 128 != 0 { 7 } else { 0 };
        }
    }
    frame.push(crc);
    if pcm.iter().all(|x| *x == pcm[0]) {
        frame.push(0);
        frame.extend(pcm[0].to_be_bytes());
    } else {
        let deltas: Vec<u32> = pcm
            .windows(2)
            .map(|v| {
                let x = i32::from(v[1]) - i32::from(v[0]);
                ((x << 1) ^ (x >> 31)) as u32
            })
            .collect();
        let mean = deltas.iter().sum::<u32>() / deltas.len() as u32;
        let k = (31 - mean.max(1).leading_zeros()).min(14);
        let bits = 26 + deltas.iter().map(|x| (x >> k) + 1 + k).sum::<u32>();
        if bits >= 16 * pcm.len() as u32 {
            frame.push(2);
            for x in pcm {
                frame.extend(x.to_be_bytes());
            }
        } else {
            frame.push(0x12);
            frame.extend(pcm[0].to_be_bytes());
            frame.push((k >> 2) as u8); // Rice method 0, partition order 0
            let mut data = k & 3;
            let mut used = 2; // low two bits of the Rice parameter
            for x in deltas {
                let zeros = x >> k;
                for _ in 0..zeros {
                    data <<= 1;
                    used += 1;
                    if used == 8 {
                        frame.push(data as u8);
                        used = 0;
                        data = 0;
                    }
                }
                data = (data << (k + 1)) | (1 << k) | (x & ((1 << k) - 1));
                used += k + 1;
                while used >= 8 {
                    used -= 8;
                    frame.push((data >> used) as u8);
                }
                data &= (1 << used) - 1;
            }
            if used > 0 {
                frame.push((data << (8 - used)) as u8);
            }
        }
    }
    let mut crc = 0u16;
    for &x in &frame {
        crc ^= (x as u16) << 8;
        for _ in 0..8 {
            crc = (crc << 1) ^ if crc & 0x8000 != 0 { 0x8005 } else { 0 };
        }
    }
    frame.extend(crc.to_be_bytes());
    frame
}

struct Track {
    id: String,
    file: File,
    path: PathBuf,
    format: Format,
    samples: u32,
    committed: u64,
    tail: Vec<i16>,
    file_size: u64,
}
fn header(n: u32) -> Vec<u8> {
    let mut b = b"RIFF".to_vec();
    b.extend((36 + n).to_le_bytes());
    b.extend(b"WAVEfmt ");
    b.extend(16u32.to_le_bytes());
    b.extend([1, 0, 1, 0]);
    b.extend(8000u32.to_le_bytes());
    b.extend(16000u32.to_le_bytes());
    b.extend([2, 0, 16, 0]);
    b.extend(b"data");
    b.extend(n.to_le_bytes());
    b
}
impl Track {
    fn new(dir: &Path, id: String, name: &str) -> std::io::Result<Self> {
        Self::create(dir, id, name, Format::Wav)
    }
    fn create(dir: &Path, id: String, name: &str, format: Format) -> std::io::Result<Self> {
        create_dir_all(dir)?;
        for i in 0..100 {
            let suffix = if i == 0 {
                String::new()
            } else {
                format!("-{i}")
            };
            let path = dir.join(format!("{name}{suffix}.{}", format.ext()));
            match OpenOptions::new().create_new(true).write(true).open(&path) {
                Ok(file) => {
                    return Ok(Self {
                        id,
                        file,
                        path,
                        format,
                        samples: 0,
                        committed: 0,
                        tail: vec![],
                        file_size: 0,
                    })
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(std::io::ErrorKind::AlreadyExists.into())
    }
    fn finish(&self) -> std::io::Result<()> {
        self.file.sync_data()?;
        if self.samples == 0 || self.file.metadata()?.len() != self.file_size {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        Ok(())
    }
    fn append(&mut self, pcm: &[i16]) -> std::io::Result<()> {
        if pcm.is_empty() {
            return Ok(());
        }
        let next = self
            .samples
            .checked_add(pcm.len() as u32)
            .filter(|n| *n < (u32::MAX - 64) / 2)
            .ok_or(std::io::ErrorKind::InvalidData)?;
        let header = self.format.header(next);
        self.file
            .seek(SeekFrom::Start(header.len() as u64 + self.committed))?;
        let mut bytes = vec![];
        match self.format {
            Format::Wav => bytes.extend(pcm.iter().flat_map(|x| x.to_le_bytes())),
            Format::Aiff => bytes.extend(pcm.iter().flat_map(|x| x.to_be_bytes())),
            Format::MuLaw => bytes.extend(pcm.iter().copied().map(mu_law)),
            Format::Flac => {
                // Rewrite the last short frame on the next append. Even an
                // interrupted recording has a complete decodable last frame.
                let index = self.samples / BLOCK as u32;
                self.tail.extend_from_slice(pcm);
                let mut written = 0;
                for (i, block) in self.tail.chunks(BLOCK).enumerate() {
                    bytes.extend(flac_frame(index + i as u32, block));
                    if block.len() == BLOCK {
                        written = bytes.len();
                    }
                }
                let complete = self.tail.len() / BLOCK * BLOCK;
                self.tail.drain(..complete);
                self.committed += written as u64;
            }
        }
        if self.format != Format::Flac {
            self.committed += bytes.len() as u64;
        }
        if self.format == Format::MuLaw && next % 2 == 1 {
            bytes.push(0);
        }
        self.file.write_all(&bytes)?;
        self.file_size = self.file.stream_position()?;
        if self.format == Format::Flac {
            self.file.set_len(self.file_size)?;
        }
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&header)?;
        self.file.flush()?;
        self.samples = next;
        Ok(())
    }
}

// Test the same header, seek, sync and read path used by actual calls. No input device.
fn verify_directory(dir: &Path) -> std::io::Result<()> {
    verify_format(dir, Format::Wav)
}
fn verify_format(dir: &Path, format: Format) -> std::io::Result<()> {
    let name = format!("WP-write-check-{}", std::process::id());
    let mut probe = if format == Format::Wav {
        Track::new(dir, String::new(), &name)
    } else {
        Track::create(dir, String::new(), &name, format)
    }?;
    let path = probe.path.clone();
    let write = probe.append(&[0, 0]).and_then(|_| probe.finish());
    drop(probe);
    let result = write.and_then(|_| {
        let bytes = std::fs::read(&path)?;
        let mut expected = format.header(2);
        match format {
            Format::MuLaw => expected.extend([255, 255]),
            Format::Flac => expected.extend(flac_frame(0, &[0, 0])),
            _ => expected.extend([0; 4]),
        }
        if bytes != expected {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        Ok(())
    });
    std::fs::remove_file(path)?;
    result
}

fn destinations(
    base: &Path,
    folder: &str,
    sandboxed: bool,
    exe: Option<&Path>,
) -> Result<Vec<PathBuf>, String> {
    let fallback = base.join("Recordings");
    if sandboxed {
        return Ok(vec![fallback]);
    }
    let path = Path::new(if folder.trim().is_empty() {
        "Recordings"
    } else {
        folder.trim()
    });
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("录音目录不能包含上级路径".into());
    }
    if path.is_absolute() {
        return Ok(vec![path.to_owned()]);
    }
    if path
        .components()
        .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err("请填写完整目录".into());
    }
    let mut paths = Vec::new();
    if let Some(dir) = exe.and_then(Path::parent) {
        paths.push(dir.join(path));
    }
    if path == Path::new("Recordings") && !paths.contains(&fallback) {
        paths.push(fallback);
    }
    if paths.is_empty() {
        return Err("安装目录不可用".into());
    }
    Ok(paths)
}

fn choose<T>(
    dirs: &[PathBuf],
    mut f: impl FnMut(&Path) -> std::io::Result<T>,
) -> Result<T, String> {
    let mut reason = "目录不可用".to_owned();
    for dir in dirs {
        match f(dir) {
            Ok(v) => return Ok(v),
            Err(e) => reason = format!("{} · {e}", dir.display()),
        }
    }
    Err(reason)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verify_all_formats() {
        let dir = std::env::temp_dir().join(format!("wp-formats-{}", std::process::id()));
        for name in ["wav", "flac", "mulaw", "aiff"] {
            let format = Format::parse(name).unwrap();
            verify_format(&dir, format).unwrap();
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        }
        assert!(Format::parse("../bogus").is_err());
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn wav() {
        let dir = std::env::temp_dir().join(format!("wavepilot-wav-{}", std::process::id()));
        let mut t = Track::new(&dir, "id".into(), "WP-demo").unwrap();
        t.append(&[1, -2]).unwrap();
        t.append(&[3]).unwrap();
        t.finish().unwrap();
        assert_eq!(t.id, "id");
        let b = std::fs::read(&t.path).unwrap();
        assert_eq!(b.len(), 50);
        assert_eq!(&b[40..], &[6, 0, 0, 0, 1, 0, 254, 255, 3, 0]);
        let path = t.path.clone();
        drop(t);
        std::fs::remove_file(path).unwrap();
        let _ = std::fs::remove_dir(dir);
    }

    #[test]
    fn folders_and_write_check() {
        let base = std::env::temp_dir().join(format!("wp-probe-{}", std::process::id()));
        let exe = base.join("readonly").join("app");
        create_dir_all(&base).unwrap();
        std::fs::write(base.join("readonly"), b"x").unwrap();
        let dirs = destinations(&base, "Recordings/", false, Some(&exe)).unwrap();
        assert_eq!(dirs.len(), 2);
        let used = choose(&dirs, |dir| verify_directory(dir).map(|_| dir.to_owned())).unwrap();
        assert_eq!(used, base.join("Recordings"));
        assert_eq!(std::fs::read_dir(&used).unwrap().count(), 0);
        assert_eq!(
            destinations(&base, "ignored", true, None).unwrap(),
            vec![used.clone()]
        );
        assert!(destinations(&base, "../x", false, Some(&exe)).is_err());
        assert!(choose(&dirs[..1], verify_directory).is_err());
        let mut a = Track::new(&used, "a".into(), "WP-tx").unwrap();
        let mut b = Track::new(&used, "b".into(), "WP-tx").unwrap();
        assert_ne!(a.path, b.path);
        a.append(&[1; 480]).unwrap();
        b.append(&[-1; 480]).unwrap();
        assert_eq!(a.file.metadata().unwrap().len(), 1004);
        drop((a, b));
        std::fs::remove_dir_all(base).unwrap();
    }
}
