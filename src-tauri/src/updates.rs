use crate::release_feed as feed;
use serde_json::{json, Value};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
pub struct Updates {
    pending: Mutex<Option<(Value, Value)>>,
    #[cfg(any(windows, target_os = "macos"))]
    staged: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>,
}
fn metadata() -> Value {
    serde_json::from_str(include_str!("../../ui/build-info.json")).unwrap_or_default()
}
fn signed(app: &AppHandle) -> bool {
    cfg!(any(windows, target_os = "macos"))
        && app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|p| p["pubkey"].as_str())
            .is_some_and(|key| !key.trim().is_empty())
}
#[tauri::command]
pub fn app_update_info(app: AppHandle) -> Value {
    json!({"repository":metadata()["repository"],"signed":signed(&app)})
}

async fn get_json(client: &reqwest::Client, url: String) -> Result<Value, String> {
    let mut response = client
        .get(url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "请求超时"
            } else if e.is_connect() {
                "连接失败，请检查 DNS、代理和 TLS 证书"
            } else {
                "请求失败，请检查重定向和网络"
            }
        })?;
    match response.status().as_u16() {
        200 => (),
        404 => return Err("未找到公开的正式版，请确认仓库可公开访问并已发布 Release".into()),
        403 | 429 => return Err("GitHub 拒绝访问或请求过多，请稍后再试".into()),
        code => return Err(format!("获取 GitHub 更新信息失败（HTTP {code}）")),
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "下载更新清单失败")? {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("更新清单过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let raw: Value = serde_json::from_slice(&bytes).map_err(|_| "无法解析更新清单")?;
    Ok(raw)
}
#[tauri::command]
pub async fn check_app_update(app: AppHandle, state: State<'_, Updates>) -> Result<Value, String> {
    let info = metadata();
    let repo = info["repository"].as_str().unwrap_or("");
    if !feed::validate_repo(repo) {
        return Err("此构建尚未绑定 GitHub 仓库，请使用 Actions 构建的版本。".into());
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .user_agent(format!("WavePilot/{}", app.package_info().version))
        .build()
        .map_err(|e| e.to_string())?;
    let (raw, fallback) = match get_json(
        &client,
        format!("https://github.com/{repo}/releases/latest/download/latest.json"),
    )
    .await
    {
        Ok(raw) => (raw, false),
        Err(first) => {
            let raw = get_json(
                &client,
                format!("https://api.github.com/repos/{repo}/releases/latest"),
            )
            .await
            .map_err(|second| format!("GitHub 更新清单：{first} · Releases API：{second}"))?;
            (raw, true)
        }
    };
    if fallback != raw.get("tag_name").is_some() {
        return Err("更新源格式错误".into());
    }
    let variant = info["variant"].as_str().unwrap_or("");
    #[cfg(windows)]
    let variant =
        if std::env::current_exe().is_ok_and(|p| p.with_file_name("portable.flag").is_file()) {
            "portable"
        } else {
            variant
        };
    #[cfg(target_os = "linux")]
    let variant = if std::env::current_exe()
        .is_ok_and(|p| p.with_file_name("wavepilot.appimage").is_file())
    {
        "appimage"
    } else if std::env::current_exe().is_ok_and(|p| p.with_file_name("wavepilot.uab").is_file()) {
        "uab"
    } else if std::path::Path::new("/usr/share/wavepilot/rpm-package").exists() {
        "rpm"
    } else {
        variant
    };
    let platform = feed::platform(std::env::consts::OS, std::env::consts::ARCH, variant);
    let result = feed::evaluate(
        &raw,
        repo,
        &platform,
        &app.package_info().version,
        signed(&app),
    )?;
    *state.pending.lock().map_err(|_| "更新状态异常")? =
        (result["status"] == "new").then(|| (raw, result.clone()));
    Ok(result)
}

#[tauri::command]
pub async fn prepare_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
) -> Result<String, String> {
    let (_raw, offer) = state
        .pending
        .lock()
        .map_err(|_| "更新状态异常")?
        .take()
        .filter(|(_, v)| v["version"] == version)
        .ok_or("请重新检查更新")?;
    let url = offer["url"].as_str().ok_or("更新地址无效")?;
    if offer["action"] == "install" {
        #[cfg(any(windows, target_os = "macos"))]
        {
            use tauri_plugin_updater::UpdaterExt;
            let updater = app
                .updater_builder()
                .target(offer["platform"].as_str().ok_or("未知平台")?)
                .timeout(Duration::from_secs(180))
                .build()
                .map_err(|e| e.to_string())?;
            let update = updater
                .restore_update(_raw)
                .map_err(|e| e.to_string())?
                .ok_or("未找到更新包")?;
            if update.version != version || update.download_url.as_str() != url {
                return Err("下载地址或版本与已确认的更新不一致".into());
            }
            let bytes = update
                .download(|_, _| {}, || {})
                .await
                .map_err(|e| format!("下载或验签失败，已取消安装。{e}"))?;
            *state.staged.lock().map_err(|_| "更新状态异常")? = Some((update, bytes));
            return Ok("ready".into());
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        return Err("此平台不支持应用内安装".into());
    }
    app.opener()
        .open_url(url.to_owned(), None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok("opened".into())
}
#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos"))]
    {
        let (update, bytes) = state
            .staged
            .lock()
            .map_err(|_| "更新状态异常")?
            .take()
            .filter(|(u, _)| u.version == version)
            .ok_or("未找到已验证的更新包")?;
        update.install(bytes).map_err(|e| e.to_string())?;
        app.request_restart();
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, state, version);
        Err("请使用系统安装程序".into())
    }
}
