// Use the same ordered installation/sandbox candidates as Recordings.
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub(crate) fn save(
    source: &Path,
    size: u64,
    name: &str,
    recording_dirs: &[PathBuf],
) -> io::Result<PathBuf> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "无效的导出名称或文件长度");
    if size == 0 || name.contains(['/', '\\', ':']) || name.is_empty() {
        return Err(invalid());
    }
    let mut src = fs::File::open(source)?;
    if src.metadata()?.len() != size {
        return Err(invalid());
    }
    let (stem, ext) = name.rsplit_once('.').ok_or_else(invalid)?;
    let mut last = io::Error::new(io::ErrorKind::NotFound, "没有可写的导出目录");
    for recording_dir in recording_dirs {
        let dir = recording_dir.with_file_name("Exports");
        if let Err(e) = fs::create_dir_all(&dir) {
            last = e;
            continue;
        }
        for n in 0..10000 {
            let dest = if n == 0 {
                dir.join(name)
            } else {
                dir.join(format!("{stem} ({n}).{ext}"))
            };
            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut out = match options.open(&dest) {
                Ok(f) => f,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    last = e;
                    continue;
                }
                Err(e) => {
                    last = e;
                    break;
                }
            };
            let copied = io::copy(&mut src, &mut out).and_then(|len| {
                if len != size || out.metadata()?.len() != size {
                    return Err(invalid());
                }
                out.sync_all()
            });
            drop(out);
            if let Err(e) = copied {
                let _ = fs::remove_file(dest);
                return Err(e);
            }
            return Ok(dest);
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn install_directory_and_readonly_fallback() {
        let root = std::env::temp_dir().join(format!("wp-path-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let data = root.join("chunk");
        fs::write(&data, b"abc").unwrap();
        let install = root.join("WavePilot");
        let sandbox = root.join("user");
        let mut dirs = [install.join("Recordings"), sandbox.join("Recordings")];
        for ext in ["csv", "xls", "xlsx", "txt"] {
            let name = format!("WavePilot-system-logs.{ext}");
            let first = save(&data, 3, &name, &dirs).unwrap();
            assert_eq!(first, install.join("Exports").join(&name));
            let next = save(&data, 3, &name, &dirs).unwrap();
            assert_eq!(
                next.file_name().unwrap().to_str().unwrap(),
                format!("WavePilot-system-logs (1).{ext}")
            );
            assert_eq!(fs::read(first).unwrap(), b"abc");
        }
        dirs[0] = data.join("Recordings");
        assert_eq!(
            save(&data, 3, "results.csv", &dirs).unwrap(),
            sandbox.join("Exports/results.csv")
        );
        assert!(save(&data, 3, "../unsafe.csv", &dirs).is_err());
        assert!(save(&data, 5, "partial.csv", &dirs).is_err());
        assert!(!sandbox.join("Exports/partial.csv").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
