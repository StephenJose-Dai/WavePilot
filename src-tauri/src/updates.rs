use crate::release_feed as feed;
use serde_json::{json, Value};
#[path = "update_file.rs"]
mod update_file;
#[cfg(any(windows, target_os = "macos"))]
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri_plugin_opener::OpenerExt;
#[cfg(any(windows, target_os = "macos"))]
use update_file::check_hash;
#[cfg(desktop)]
use update_file::verify_file;
use update_file::{export_package, Download};

#[derive(Default)]
pub struct Updates {
    pending: Mutex<Option<(Value, Value)>>,
    staged: Mutex<Option<Stage>>,
    cancel: Mutex<Option<Box<dyn Fn() + Send>>>,
}
struct Stage {
    path: PathBuf,
    digest: String,
    version: String,
    #[cfg(any(windows, target_os = "macos"))]
    signed: Option<tauri_plugin_updater::Update>,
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
        404 => return Err("未找到可用更新，请确认仓库可公开访问并已发布安装包".into()),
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
    let client = crate::proxy::client().await?
        .https_only(true)
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .user_agent(format!("WavePilot/{}", app.package_info().version))
        .build()
        .map_err(|e| e.to_string())?;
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
    // Only the publisher's manifest (including its jsDelivr distribution)
    // and GitHub API can set the expected digest. Relays serve bytes only.
    let sources = [
        format!("https://github.com/{repo}/releases/latest/download/latest.json"),
        format!("https://raw.githubusercontent.com/{repo}/wavepilot-updates/latest.json"),
        format!("https://cdn.jsdelivr.net/gh/{repo}@wavepilot-updates/latest.json"),
        format!("https://api.github.com/repos/{repo}/releases/latest"),
    ];
    let mut jobs = tokio::task::JoinSet::new();
    for (i, url) in sources.into_iter().enumerate() {
        let client = client.clone();
        let require_signature =
            signed(&app) && (platform.starts_with("windows-") || platform.starts_with("darwin-"));
        let current = app.package_info().version.clone();
        let repository = repo.to_owned();
        jobs.spawn(async move {
            let result = async {
                let raw = get_json(&client, url).await?;
                if i != 3 || !require_signature {
                    return Ok((i, raw));
                }
                let tag = raw["tag_name"].as_str().ok_or("发行标签无效")?;
                let target = feed::normalize(tag)?;
                if target <= current {
                    return Ok((i, raw));
                }
                let signed_feed = get_json(
                    &client,
                    format!("https://github.com/{repository}/releases/download/{tag}/latest.json"),
                )
                .await?;
                if signed_feed["version"] != target.to_string() {
                    return Err("发行标签与签名清单不一致".to_string());
                }
                Ok((4, signed_feed))
            }
            .await;
            result
        });
    }
    let mut selected = None;
    let mut last_error = "无法访问更新服务器".to_string();
    let mut until = tokio::time::Instant::now() + Duration::from_secs(13);
    while let Ok(Some(job)) = tokio::time::timeout_at(until, jobs.join_next()).await {
        let Ok(response) = job else { continue };
        let (i, mut raw) = match response {
            Ok(v) => v,
            Err(e) => {
                last_error = e;
                continue;
            }
        };
        if (i == 3) != raw.get("tag_name").is_some() {
            continue;
        }
        if signed(&app) && platform.starts_with("darwin-") && raw["macInstaller"].is_object() {
            raw["platforms"][platform.as_str()] = raw["macInstaller"].clone();
        }
        let result = match feed::evaluate(
            &raw,
            repo,
            &platform,
            &app.package_info().version,
            signed(&app),
        ) {
            Ok(v) => v,
            Err(e) => {
                last_error = e;
                continue;
            }
        };
        let ver = feed::normalize(result["latest"].as_str().unwrap_or(""))?;
        if selected
            .as_ref()
            .is_none_or(|(v, _, old): &(semver::Version, Value, Value)| {
                &ver > v
                    || (&ver == v
                        && (i == 0
                            || (old["status"] != "new" && result["status"] == "new")
                            || (old["sha256"].is_null() && !result["sha256"].is_null())))
            })
        {
            selected = Some((ver, raw, result));
        }
        if i == 0 {
            break;
        }
        // Give the release endpoint a chance to outrun a stale CDN cache.
        until = until.min(tokio::time::Instant::now() + Duration::from_millis(1400));
    }
    let (_, raw, result) = selected.ok_or(last_error)?;
    *state.pending.lock().map_err(|_| "更新状态异常")? =
        (result["status"] == "new").then(|| (raw, result.clone()));
    Ok(result)
}

// Keep the transfer in native code. Only counters, never package bytes, cross IPC.
struct Progress<'a> {
    app: &'a AppHandle,
    version: &'a str,
    total: Option<u64>,
    bytes: u64,
    last: Instant,
    previous: u64,
    route: &'static str,
}
impl Progress<'_> {
    fn report(&mut self, phase: &str) {
        let now = Instant::now();
        let dt = now.duration_since(self.last).as_secs_f64();
        if phase == "download" && dt < 0.2 && self.previous > 0 {
            return;
        }
        let rate = if phase == "download" && dt >= 0.15 {
            ((self.bytes - self.previous) as f64 / dt) as u64
        } else {
            0
        };
        let _ = self.app.emit(
            "app-update-progress",
            json!({"version":self.version,"phase":phase,
            "downloaded":self.bytes,"total":self.total,"speed":rate,"route":self.route}),
        );
        if dt >= 0.15 {
            self.previous = self.bytes;
            self.last = now;
        }
    }
    fn advance(&mut self, len: usize, total: Option<u64>) {
        self.total = self.total.or(total);
        let first = self.bytes == 0;
        self.bytes += len as u64;
        if first || self.last.elapsed() >= Duration::from_millis(200) {
            self.report("download");
        }
    }
}
async fn sums(client: &reqwest::Client, url: &str, name: &str) -> Result<String, String> {
    let base = url.rsplit_once('/').ok_or("校验路径无效")?.0;
    let mut r = client
        .get(format!("{base}/SHA256SUMS.txt"))
        .send()
        .await
        .and_then(|v| v.error_for_status())
        .map_err(|_| "无法获取 SHA-256 清单，请重试")?;
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| "读取校验清单失败")? {
        if bytes.len() + chunk.len() > 256 * 1024 {
            return Err("校验清单过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    feed::digest_for(
        std::str::from_utf8(&bytes).map_err(|_| "校验清单无效")?,
        name,
    )
}
// Race actual package data, not HEAD requests or a proxy's HTTP 200 error page.
async fn probe(
    client: &reqwest::Client,
    url: &str,
    expected: Option<u64>,
) -> Result<(reqwest::Response, Vec<u8>), String> {
    tokio::time::timeout(Duration::from_secs(12), async {
        let mut r = client.get(url).send().await.map_err(|_| "连接失败")?;
        if r.status() != 200
            || matches!((expected,r.content_length()),(Some(a),Some(b)) if a!=b)
            || r.headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.starts_with("text/"))
        {
            return Err(format!("无效的下载响应（HTTP {}）", r.status()));
        }
        let mut head = Vec::new();
        while head.len() < 65536 {
            match r.chunk().await.map_err(|_| "下载中断")? {
                Some(bytes) => head.extend_from_slice(&bytes),
                None => break,
            }
        }
        if head.is_empty() || head[0] == b'<' {
            return Err("无效的更新包".into());
        }
        Ok((r, head))
    })
    .await
    .map_err(|_| "下载线路响应过慢".to_string())?
}
async fn download(app: AppHandle, raw: Value, offer: Value) -> Result<(Stage, Value), String> {
    let url = offer["url"].as_str().ok_or("更新地址无效")?;
    let name = offer["file"].as_str().ok_or("更新文件名无效")?;
    let version = offer["version"].as_str().ok_or("版本无效")?;
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|_| "缓存目录不可用")?
        .join("WavePilotUpdates");
    fs::create_dir_all(&root).map_err(|_| "无法创建更新目录")?;
    // Only clean files created by this updater, leaving saved copies alone.
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let file = entry.file_name();
            if file.to_string_lossy().starts_with("wp-")
                && entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|d| d.as_secs() > 86400)
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dest = root.join(format!("wp-{stamp}-{name}"));
    let mut progress = Progress {
        app: &app,
        version,
        total: offer["size"].as_u64(),
        bytes: 0,
        last: Instant::now(),
        previous: 0,
        route: "",
    };
    #[cfg(any(windows, target_os = "macos"))]
    let mut verified = None;
    if offer["action"] == "install" {
        #[cfg(any(windows, target_os = "macos"))]
        {
            use tauri_plugin_updater::UpdaterExt;
            let update = app
                .updater_builder()
                .target(offer["platform"].as_str().ok_or("未知平台")?)
                .timeout(Duration::from_secs(600))
                .build()
                .map_err(|e| e.to_string())?
                .restore_update(raw)
                .map_err(|e| e.to_string())?
                .ok_or("未找到更新包")?;
            if update.version != version || update.download_url.as_str() != url {
                return Err("更新地址或版本不匹配".into());
            }
            verified = Some(update);
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        return Err("当前平台不支持该更新方式".into());
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = raw;
    let client = crate::proxy::client().await?
        .https_only(true)
        .user_agent("WavePilot-Updater")
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(9))
        .build()
        .map_err(|e| e.to_string())?;
    let expected = match offer["sha256"].as_str() {
        Some(hex) => hex.to_string(),
        None => sums(&client, url, name).await?,
    };
    let mut remaining = vec![
        ("直连", url.to_owned()),
        ("加速 1", format!("https://gh-proxy.com/{url}")),
        ("加速 2", format!("https://ghfast.top/{url}")),
    ];
    let mut last_error = String::new();
    let digest = loop {
        if remaining.is_empty() {
            return Err(format!("所有更新线路均失败 · {last_error}"));
        }
        progress.bytes = 0;
        progress.previous = 0;
        progress.last = Instant::now();
        progress.total = offer["size"].as_u64();
        progress.route = "";
        progress.report(if last_error.is_empty() {
            "select"
        } else {
            "retry"
        });
        let mut jobs = tokio::task::JoinSet::new();
        for (order, (route, address)) in remaining.iter().cloned().enumerate() {
            let client = client.clone();
            let size = progress.total;
            jobs.spawn(async move {
                tokio::time::sleep(Duration::from_millis(450 * order as u64)).await;
                (route, probe(&client, &address, size).await)
            });
        }
        let (mut response, head) = loop {
            let Some(job) = jobs.join_next().await else {
                return Err(format!("下载线路均不可用 · {last_error}"));
            };
            let Ok((route, probe)) = job else { continue };
            remaining.retain(|(label, _)| *label != route);
            match probe {
                Err(e) => {
                    last_error = e;
                    continue;
                }
                Ok(ok) => {
                    progress.route = route;
                    break ok;
                }
            }
        };
        // Abort competing requests before writing, including on cancellation.
        drop(jobs);
        let total = response
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok()?.parse().ok());
        let attempt: Result<String, String> = async {
            let mut output = Download::new(&dest, progress.total, total)?;
            output.append(&head)?;
            progress.advance(head.len(), total);
            let mut tick = Instant::now();
            let mut checkpoint = progress.bytes;
            while let Some(bytes) = response.chunk().await.map_err(|_| "传输中断")? {
                output.append(&bytes)?;
                progress.advance(bytes.len(), total);
                if tick.elapsed() >= Duration::from_secs(10) {
                    if progress.bytes - checkpoint < 128 * 1024
                        && !remaining.is_empty()
                        && progress.bytes < 1024 * 1024
                    {
                        return Err("当前线路过慢".to_string());
                    }
                    tick = Instant::now();
                    checkpoint = progress.bytes;
                }
            }
            progress.report("verify");
            output.finish(&expected, |_path| {
                #[cfg(any(windows, target_os = "macos"))]
                if let Some(update) = verified.as_ref() {
                    // The plugin requires the entire file only for signature verification.
                    let bytes = fs::read(_path).map_err(|_| "安装包不可用")?;
                    update
                        .verify(&bytes)
                        .map_err(|e| format!("验签失败，已停止更新 · {e}"))?;
                }
                Ok(())
            })
        }
        .await;
        match attempt {
            Ok(hash) => break hash,
            Err(e) if e.contains("写入") || e.contains("不可写") || e.contains("保存更新包") => {
                return Err(e)
            }
            Err(e) => last_error = e,
        }
    };
    let result = json!({"status":"ready","size":progress.bytes,"file":name,
        "cacheFile":dest.file_name().and_then(|n|n.to_str()),"sha256":digest});
    Ok((
        Stage {
            path: dest,
            digest,
            version: version.to_owned(),
            #[cfg(any(windows, target_os = "macos"))]
            signed: verified,
        },
        result,
    ))
}
#[tauri::command]
pub async fn prepare_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
) -> Result<Value, String> {
    let task = {
        let mut cancel = state.cancel.lock().map_err(|_| "更新状态异常")?;
        if cancel.is_some() {
            return Err("正在下载更新".into());
        }
        let (raw, offer) = state
            .pending
            .lock()
            .map_err(|_| "更新状态异常")?
            .as_ref()
            .filter(|(_, v)| v["version"] == version)
            .cloned()
            .ok_or("请重新检查更新")?;
        let task = tauri::async_runtime::spawn(download(app, raw, offer));
        let abort = task.inner().abort_handle();
        *cancel = Some(Box::new(move || abort.abort()));
        task
    };
    let result = task.await;
    let mut cancel = state.cancel.lock().map_err(|_| "更新状态异常")?;
    *cancel = None;
    let (stage, info) = result.map_err(|_| "下载已取消")??;
    let mut staged = state.staged.lock().map_err(|_| "更新状态异常")?;
    if let Some(old) = staged.replace(stage) {
        let _ = fs::remove_file(old.path);
    }
    Ok(info)
}
#[tauri::command]
pub fn cancel_app_update(state: State<'_, Updates>) -> Result<(), String> {
    if let Some(abort) = state.cancel.lock().map_err(|_| "更新状态异常")?.as_ref() {
        abort();
    }
    Ok(())
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
    method: String,
) -> Result<String, String> {
    let staged = state.staged.lock().map_err(|_| "更新状态异常")?;
    let stage = staged
        .as_ref()
        .filter(|s| s.version == version)
        .ok_or("没有匹配的更新包，请重新下载")?;
    if method == "save" {
        #[cfg(target_os = "ios")]
        let dir = app.path().document_dir();
        #[cfg(not(target_os = "ios"))]
        let dir = app.path().download_dir();
        let path = export_package(
            &dir.map_err(|_| "下载目录不可用")?.join("WavePilot"),
            &stage.path,
            &stage.digest,
        )?;
        #[cfg(desktop)]
        let _ = app.opener().reveal_item_in_dir(&path);
        return Ok(path.to_string_lossy().into_owned());
    }
    #[cfg(any(windows, target_os = "macos"))]
    if method == "overwrite" {
        if stage.path.extension().is_some_and(|extension| extension=="dmg") {
            return Err("请使用系统磁盘映像安装".into());
        }
        if let Some(update) = stage.signed.as_ref() {
            let bytes = fs::read(&stage.path).map_err(|_| "安装包不可用")?;
            check_hash(&format!("{:x}", Sha256::digest(&bytes)), &stage.digest)?;
            update.install(bytes).map_err(|e| e.to_string())?;
            app.request_restart();
            return Ok("已启动覆盖安装".into());
        }
    }
    #[cfg(desktop)]
    {
        verify_file(&stage.path, &stage.digest)?;
        let ext = stage
            .path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("");
        #[cfg(windows)]
        if ext == "exe" && matches!(method.as_str(), "wizard" | "overwrite") {
            let mut cmd = std::process::Command::new(&stage.path);
            if method == "overwrite" {
                use std::os::windows::process::CommandExt;
                let exe = std::env::current_exe().map_err(|_| "未找到当前安装目录")?;
                let dir = exe.parent().ok_or("未找到当前安装目录")?;
                // NSIS requires the unquoted /D argument last (even with spaces).
                let mut dest = std::ffi::OsString::from("/D=");
                dest.push(dir.as_os_str());
                cmd.args(["/P", "/UPDATE", "/R"]).raw_arg(dest);
            }
            cmd.spawn().map_err(|e| format!("无法启动安装程序 · {e}"))?;
            return Ok("已启动安装程序".into());
        }
        if method == "wizard" && matches!(ext, "dmg" | "deb" | "rpm" | "uab" | "zip") {
            app.opener()
                .open_path(stage.path.to_string_lossy(), None::<&str>)
                .map_err(|e| e.to_string())?;
            return Ok("已打开安装包".into());
        }
    }
    Err("该平台不支持此安装方式，请保存安装包".into())
}
