use std::{
    fs::{create_dir_all, File, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
struct Track {
    id: String,
    file: File,
    path: PathBuf,
    len: u32,
}
static TRACK: Mutex<Option<Track>> = Mutex::new(None);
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
#[tauri::command]
pub async fn record_pcm(
    app: tauri::AppHandle,
    id: String,
    name: String,
    folder: String,
    pcm: Vec<i16>,
    finish: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if pcm.len() > 16000
            || id.len() > 160
            || name.len() > 150
            || !name.starts_with("WP-")
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err("录音参数无效".to_string());
        }
        let mut current = TRACK.lock().map_err(|_| "录音文件忙")?;
        if current.as_ref().map(|t| &t.id) != Some(&id) {
            if pcm.is_empty() {
                return Ok(String::new());
            }
            let path = Path::new(if folder.trim().is_empty() {
                "Recordings"
            } else {
                folder.trim()
            });
            if path.components().any(|c| matches!(c, Component::ParentDir)) {
                return Err("录音目录不能包含上级路径".into());
            }
            let base = app
                .path()
                .app_local_data_dir()
                .map_err(|_| "应用目录不可用")?;
            let auto = path == Path::new("Recordings");
            let dir = if cfg!(mobile) {
                base.join("Recordings")
            } else if path.is_absolute() {
                path.to_owned()
            } else {
                if path
                    .components()
                    .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
                {
                    return Err("请填写完整目录".into());
                }
                std::env::current_exe()
                    .ok()
                    .and_then(|p| p.parent().map(|d| d.join(path)))
                    .ok_or("安装目录不可用")?
            };
            *current = Some(
                Track::new(&dir, id.clone(), &name)
                    .or_else(|e| {
                        if auto {
                            Track::new(&base.join("Recordings"), id, &name)
                        } else {
                            Err(e)
                        }
                    })
                    .map_err(|e| format!("无法创建录音，请检查保存目录和写入权限 · {e}"))?,
            );
        }
        let t = current.as_mut().unwrap();
        let result = t
            .append(&pcm)
            .and_then(|_| if finish { t.file.sync_data() } else { Ok(()) })
            .map(|_| t.path.to_string_lossy().into_owned())
            .map_err(|e| format!("录音写入失败 · {e}"));
        if finish || result.is_err() {
            *current = None
        }
        result
    })
    .await
    .map_err(|_| "录音任务失败".to_owned())?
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
        let b = std::fs::read(&t.path).unwrap();
        assert_eq!(b.len(), 50);
        assert_eq!(&b[40..], &[6, 0, 0, 0, 1, 0, 254, 255, 3, 0]);
        let path = t.path.clone();
        drop(t);
        std::fs::remove_file(path).unwrap();
        let _ = std::fs::remove_dir(dir);
    }
}
