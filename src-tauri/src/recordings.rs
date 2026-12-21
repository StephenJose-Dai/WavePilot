use std::sync::Mutex;
use tauri::Manager;
include!("wav.rs");
static TRACK: Mutex<Option<Track>> = Mutex::new(None);
static CHECK: Mutex<()> = Mutex::new(());

pub(crate) fn folders(app: &tauri::AppHandle, folder: &str) -> Result<(PathBuf, Vec<PathBuf>), String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "应用目录不可用")?;
    // A signed .app must not gain files under Contents/MacOS.
    #[cfg(target_os = "macos")]
    if folder.trim().is_empty()
        || std::path::Path::new(folder.trim()) == std::path::Path::new("Recordings")
    {
        return Ok((base.join("Data"), vec![base.join("Recordings")]));
    }
    let dirs = destinations(
        &base,
        folder,
        cfg!(mobile),
        std::env::current_exe().ok().as_deref(),
    )?;
    Ok((base.join("Data"), dirs))
}

#[tauri::command]
pub async fn check_storage(
    app: tauri::AppHandle,
    folder: String,
    format: Option<String>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CHECK.lock().map_err(|_| "存储检测繁忙")?;
        let (data, dirs) = folders(&app, &folder)?;
        let data_ok = verify_directory(&data).is_ok();
        let format = Format::parse(format.as_deref().unwrap_or("wav"))?;
        let checked = choose(&dirs, |dir| {
            verify_format(dir, format).map(|_| dir.to_owned())
        });
        let fallback = checked
            .as_ref()
            .is_ok_and(|path| Some(path) != dirs.first());
        let result = checked.map(|p| display_path(&p));
        Ok(serde_json::json!({
            "fallback": fallback, "data": data_ok, "recording": result.is_ok(),
            "directory": result.as_ref().ok(), "error": result.as_ref().err()
        }))
    })
    .await
    .map_err(|_| "存储检测失败".to_string())?
}

#[tauri::command]
pub async fn record_pcm(
    app: tauri::AppHandle,
    id: String,
    name: String,
    folder: String,
    format: Option<String>,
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
        let format = Format::parse(format.as_deref().unwrap_or("wav"))?;
        let mut current = TRACK.lock().map_err(|_| "录音文件忙")?;
        if current.as_ref().map(|t| &t.id) != Some(&id) {
            if pcm.is_empty() {
                return Ok(String::new());
            }
            let (_, dirs) = folders(&app, &folder)?;
            *current = Some(
                choose(&dirs, |dir| Track::create(dir, id.clone(), &name, format))
                    .map_err(|e| format!("无法创建录音 · {e}"))?,
            );
        }
        let t = current.as_mut().unwrap();
        let result = t
            .append(&pcm)
            .and_then(|_| if finish { t.finish() } else { Ok(()) })
            .map(|_| display_path(&t.path))
            .map_err(|e| format!("录音写入失败 · {e}"));
        if finish || result.is_err() {
            *current = None
        }
        result
    })
    .await
    .map_err(|_| "录音任务失败".to_owned())?
}

pub(crate) fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    #[cfg(windows)]
    if let Some(rest) = value.strip_prefix(r"\\?\") {
        if rest.as_bytes().get(1) == Some(&b':') {
            return rest.to_owned();
        }
        if let Some(share) = rest.strip_prefix(r"UNC\") {
            return format!(r"\\{share}");
        }
    }
    value.into_owned()
}
