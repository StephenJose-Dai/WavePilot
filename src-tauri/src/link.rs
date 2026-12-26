use super::protocol::{self, Config};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, State};

struct Worker {
    token: String,
    input: Arc<Mutex<protocol::dmr_audio::Input>>,
    cancel: Arc<AtomicBool>,
    done: std::sync::mpsc::Receiver<()>,
}
#[derive(Default)]
pub struct Session(Mutex<Option<Worker>>);

fn scope(c: &Config) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    c.validate()?;
    if !matches!(c.mode.as_str(), "DMR" | "IAX") || c.auth == "none" {
        return Err("该连接未选择节点密码".into());
    }
    let scope = format!(
        "{}|{}|{}|{}|{}|{}",
        c.host.to_lowercase(),
        c.port,
        c.auth,
        c.callsign,
        c.dmr_id,
        c.essid
    );
    let scope = if c.mode == "IAX" {
        format!("{}|{}|iax|{}", c.host.to_lowercase(), c.port, c.iax_user)
    } else {
        scope
    };
    Ok(format!("node-{:x}", Sha256::digest(scope.as_bytes())))
}

#[cfg(desktop)]
fn legacy(key: &str) -> wavepilot_vault::Result<keyring::Entry> {
    keyring::Entry::new("club.daishenghui.wavepilot", key).map_err(|_| "系统凭据库不可用")
}
#[cfg(desktop)]
fn remove_legacy(key: &str) -> wavepilot_vault::Result<()> {
    match legacy(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("无法清除旧版系统凭据，请解锁凭据库后重试"),
    }
}

#[tauri::command]
pub async fn store_secret(config: Config, password: Option<String>) -> Result<(), String> {
    let key = scope(&config)?;
    if password.as_deref() == Some("") {
        return Err("请输入当前节点的密码".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        super::storage::with_db(|db| {
            // A stale legacy entry must not reappear after a successful deletion.
            #[cfg(desktop)]
            if password.is_none() {
                remove_legacy(&key)?;
            }
            db.set_secret(&key, password.as_deref())?;
            if db.secret(&key)?.as_deref() != password.as_deref() {
                return Err("节点密码写入校验失败");
            }
            #[cfg(desktop)]
            if password.is_some() {
                remove_legacy(&key)?;
            }
            Ok(())
        })
        .map_err(str::to_owned)
    })
    .await
    .map_err(|_| "保存节点密码失败".to_string())?
}

fn secret(c: &Config, input: Option<String>) -> Result<String, String> {
    if !matches!(c.mode.as_str(), "DMR" | "IAX") || c.auth == "none" {
        return Ok(String::new());
    }
    if let Some(s) = input.filter(|s| !s.is_empty()) {
        return Ok(s);
    }
    saved_secret(c, true)?.ok_or_else(|| {
        "未找到此节点的专用密码，请核对节点、身份、ESSID 和密码保存选项".into()
    })
}

// The status indicator and login must see the same credential, including migration.
fn saved_secret(c: &Config, migrate: bool) -> Result<Option<String>, String> {
    #[cfg(mobile)]
    let _ = migrate;
    let key = scope(c)?;
    super::storage::with_db(|db| {
        if let Some(value) = db.secret(&key)? {
            return Ok(Some(value));
        }
        #[cfg(desktop)]
        match legacy(&key)?.get_password() {
            Ok(value) => {
                // Status checks are read-only. Migrate only when logging in.
                if !migrate {
                    return Ok(Some(value));
                }
                db.set_secret(&key, Some(&value))?;
                if db.secret(&key)?.as_ref() == Some(&value) {
                    remove_legacy(&key)?;
                } else {
                    return Err("旧版节点密码迁移校验失败");
                }
                return Ok(Some(value));
            }
            Err(keyring::Error::NoEntry) => (),
            Err(_) => return Err("旧版节点密码读取失败，请检查系统凭据库"),
        }
        Ok(None)
    })
    .map_err(str::to_owned)
}

#[tauri::command]
pub fn start_link(
    app: AppHandle,
    state: State<'_, Session>,
    config: Config,
    password: Option<String>,
    token: String,
) -> Result<(), String> {
    config.validate()?;
    let mut guard = state.0.lock().map_err(|_| "会话不可用")?;
    if let Some(old) = guard.as_ref() {
        if matches!(
            old.done.try_recv(),
            Err(std::sync::mpsc::TryRecvError::Empty)
        ) {
            return Err("连接正在使用中".into());
        }
    }
    let cancel = Arc::new(AtomicBool::new(false));
    let input = Arc::new(Mutex::new(protocol::dmr_audio::Input::default()));
    let mic = input.clone();
    let request_id = token.clone();
    let stop = cancel.clone();
    let (tx, done) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("radio-link".into())
        .spawn(move || {
            let _awake = crate::awake::Awake::new();
            #[cfg(target_os = "android")]
            let background = crate::android_audio::Speaker::open(&app.config().identifier);
            let emit = |event: &str, data: serde_json::Value| {
                if !stop.load(Ordering::Acquire) {
                    match event {
                        "online" => {
                            if data["dmrAudio"] == true { crate::rig::online(mic.clone()); }
                            crate::modem::online(mic.clone(), &config.mode, &config.callsign);
                        }
                        "pcm" => crate::rig::speech(&data["samples"]),
                        _ => {}
                    }
                    #[cfg(target_os = "android")]
                    let data = {
                        let mut data = data;
                        if event == "pcm" && background.as_ref().is_some_and(|audio| audio.play(&data)) {
                            data["nativePlayback"] = true.into();
                        }
                        data
                    };
                    let _ = app.emit_to(
                        "main",
                        "radio-link",
                        serde_json::json!({"token":token,"event":event,"data":data}),
                    );
                }
            };
            let result = secret(&config, password)
                .and_then(|pw| protocol::run_audio(&config, &pw, &stop, Some(&mic), emit));
            crate::rig::offline(&mic);
            crate::modem::offline(&mic);
            if let Err(message) = result {
                emit("offline", serde_json::json!({"message":message}));
            }
            let _ = tx.send(());
        })
        .map_err(|e| e.to_string())?;
    *guard = Some(Worker {
        cancel,
        done,
        input,
        token: request_id,
    });
    Ok(())
}

#[tauri::command]
pub async fn stop_link(state: State<'_, Session>) -> Result<(), String> {
    #[cfg(windows)]
    crate::microphone::stop(None);
    let worker = state.0.lock().map_err(|_| "会话不可用")?.take();
    if let Some(worker) = worker {
        worker.cancel.store(true, Ordering::Release);
        let _ = tauri::async_runtime::spawn_blocking(move || {
            worker
                .done
                .recv_timeout(std::time::Duration::from_millis(500))
        })
        .await;
    }
    Ok(())
}

#[tauri::command]
pub fn dmr_pcm(
    state: State<'_, Session>,
    token: String,
    pcm: Vec<i16>,
    position: Option<[f64; 3]>,
    slot: u8,
    private: bool,
) -> Result<(), String> {
    let input = state
        .0
        .lock()
        .map_err(|_| "无会话")?
        .as_ref()
        .filter(|w| w.token == token)
        .ok_or("连接已改变")?
        .input
        .clone();
    let mut writer = input.lock().map_err(|_| "音频队列不可用")?;
    if !pcm.is_empty() {
        crate::rig::microphone();
    }
    writer.position = position;
    writer.push(pcm, slot, private)
}
#[tauri::command]
pub async fn has_secret(config: Config) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        saved_secret(&config, false).map(|value| value.is_some())
    })
    .await
    .map_err(|_| "读取凭据失败".to_owned())?
}
#[tauri::command]
pub async fn codec_preview(pcm: Vec<i16>) -> Result<Vec<i16>, String> {
    tauri::async_runtime::spawn_blocking(move || protocol::dmr_audio::heard(&pcm))
        .await
        .map_err(|_| "声码器处理异常".to_owned())?
}
#[tauri::command]
pub async fn codec_check() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(protocol::dmr_audio::selftest)
        .await
        .map_err(|_| "声码器自检异常".to_owned())
}

#[tauri::command]
pub async fn windows_input(
    window: tauri::WebviewWindow,
    state: State<'_, Session>,
    op: String,
    id: String,
    device: String,
    token: String,
) -> Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("仅主窗口可操作录音设备".into());
    }
    if matches!(op.as_str(), "start" | "read") {
        let active = state.0.lock().map_err(|_| "无会话")?;
        if !active.as_ref().is_some_and(|w| w.token == token && !w.cancel.load(Ordering::Acquire)) {
            return Err("连接已改变".into());
        }
    }
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || crate::microphone::action(op, id, device))
        .await.map_err(|_| "主机录音任务失败".to_owned())?;
    #[cfg(not(windows))]
    {
        let _ = (device,id);
        Err("此系统使用系统音频接口".into())
    }
}
