use std::{
    fs::{create_dir_all, File, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
};
struct Track {
    id: String,
    file: File,
    path: PathBuf,
    len: u32,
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
        create_dir_all(dir)?;
        for i in 0..100 {
            let path = dir.join(if i == 0 {
                format!("{name}.wav")
            } else {
                format!("{name}-{i}.wav")
            });
            match OpenOptions::new().create_new(true).write(true).open(&path) {
                Ok(file) => {
                    return Ok(Self {
                        id,
                        file,
                        path,
                        len: 0,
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
        if self.len == 0 || self.file.metadata()?.len() != 44 + u64::from(self.len) {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        Ok(())
    }
    fn append(&mut self, pcm: &[i16]) -> std::io::Result<()> {
        let next = self
            .len
            .checked_add(pcm.len() as u32 * 2)
            .filter(|n| *n < u32::MAX - 36)
            .ok_or(std::io::ErrorKind::InvalidData)?;
        self.file.seek(SeekFrom::Start(44 + self.len as u64))?;
        let bytes: Vec<u8> = pcm.iter().flat_map(|x| x.to_le_bytes()).collect();
        self.file.write_all(&bytes)?;
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&header(next))?;
        self.file.flush()?;
        self.len = next;
        Ok(())
    }
}

// Test the same header, seek, sync and read path used by actual calls. No input device.
fn verify_directory(dir: &Path) -> std::io::Result<()> {
    let mut probe = Track::new(
        dir,
        String::new(),
        &format!("WP-write-check-{}", std::process::id()),
    )?;
    let path = probe.path.clone();
    let write = probe.append(&[0, 0]).and_then(|_| probe.finish());
    drop(probe);
    let result = write.and_then(|_| {
        let bytes = std::fs::read(&path)?;
        if bytes.len() != 48 || bytes[..44] != header(4) || bytes[44..] != [0; 4] {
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
