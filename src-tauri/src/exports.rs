use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, io};
use tauri::{AppHandle, Manager};
#[cfg(desktop)]
use tauri_plugin_opener::OpenerExt;

// Fixed names for complete reports, `WavePilot-QSO-…` for one contact.
fn valid_name(name: &str) -> bool {
    let Some((stem, "csv" | "xls" | "xlsx" | "txt")) = name.rsplit_once('.') else {
        return false;
    };
    stem == "WavePilot-system-logs"
        || stem.strip_prefix("WavePilot-QSO-").is_some_and(|rest| {
            (1..=80).contains(&rest.len())
                && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}
#[test]
fn report_names() {
    for good in ["WavePilot-QSO-and-Talkspurts.csv", "WavePilot-system-logs.txt", "WavePilot-QSO-20261225-101530-BD4RQ.xlsx"] {
        assert!(valid_name(good), "{good}");
    }
    for bad in ["WavePilot-QSO-.csv", "WavePilot-QSO-../x.csv", "WavePilot-QSO-a.exe", "other.csv", "WavePilot-QSO-a/b.csv"] {
        assert!(!valid_name(bad), "{bad}");
    }
}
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
        || !valid_name(&name)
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
        let (_, dirs) = crate::recordings::folders(&app, "Recordings").map_err(io::Error::other)?;
        let dest = crate::export_paths::save(&path, size, &name, &dirs)?;
        #[cfg(desktop)]
        let _ = app.opener().reveal_item_in_dir(&dest);
        Ok(crate::recordings::display_path(&dest))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
