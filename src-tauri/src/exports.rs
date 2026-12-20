use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, io};
use tauri::{AppHandle, Manager};
#[cfg(desktop)]
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub async fn export_chunk(
    app: AppHandle,
    id: String,
    op: String,
    name: String,
    offset: u64,
    size: u64,
    content: String,
) -> Result<String, String> {
    if id.len() != 32
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
        || !matches!(
            name.rsplit_once('.'),
            Some((
                "WavePilot-QSO-and-Talkspurts" | "WavePilot-system-logs",
                "csv" | "xls" | "xlsx" | "txt"
            ))
        )
        || !(1..=2147483647).contains(&size)
        || offset > size
        || content.len() > 131072
    {
        return Err("无效的导出请求".into());
    }
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("WavePilotExports");
    tauri::async_runtime::spawn_blocking(move || -> io::Result<String> {
        use io::Write;
        let path = root.join(format!("{id}.part"));
        if op == "clear" {
            let _ = fs::remove_file(path);
            return Ok(String::new());
        }
        let invalid = || io::Error::new(io::ErrorKind::InvalidData, "导出文件大小或分块顺序异常");
        if op == "write" {
            fs::create_dir_all(&root)?;
            let data = STANDARD.decode(content).map_err(|_| invalid())?;
            if data.is_empty() || offset + data.len() as u64 > size {
                return Err(invalid());
            }
            let mut options = fs::OpenOptions::new();
            options.append(true).create_new(offset == 0);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut f = options.open(path)?;
            if f.metadata()?.len() != offset {
                return Err(invalid());
            }
            f.write_all(&data)?;
            return Ok(String::new());
        }
        if op != "finish" || offset != size || fs::metadata(&path)?.len() != size {
            return Err(invalid());
        }
        #[cfg(target_os = "android")]
        {
            Ok("android-picker".to_string())
        }
        #[cfg(not(target_os = "android"))]
        {
            #[cfg(target_os = "ios")]
            let dir = app.path().document_dir();
            #[cfg(desktop)]
            let dir = app
                .path()
                .download_dir()
                .or_else(|_| app.path().home_dir().map(|d| d.join("Downloads")));
            let dir = dir.map_err(io::Error::other)?.join("WavePilot/Exports");
            fs::create_dir_all(&dir)?;
            let mut src = fs::File::open(path)?;
            let (stem, ext) = name.rsplit_once('.').ok_or_else(invalid)?;
            for index in 0..10000 {
                let dest = dir.join(if index == 0 {
                    name.clone()
                } else {
                    format!("{stem} ({index}).{ext}")
                });
                let mut out = match fs::File::create_new(&dest) {
                    Ok(f) => f,
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(e) => return Err(e),
                };
                let copied = io::copy(&mut src, &mut out).and_then(|len| {
                    if len == size {
                        out.sync_all()
                    } else {
                        Err(invalid())
                    }
                });
                drop(out);
                if let Err(e) = copied {
                    let _ = fs::remove_file(dest);
                    return Err(e);
                }
                #[cfg(desktop)]
                let _ = app.opener().reveal_item_in_dir(&dest);
                return Ok(dest.display().to_string());
            }
            Err(io::Error::new(io::ErrorKind::AlreadyExists, "同名文件过多"))
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
