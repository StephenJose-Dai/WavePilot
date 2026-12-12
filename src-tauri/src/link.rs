use super::protocol::{self, Config};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, State};

struct Worker {
    cancel: Arc<AtomicBool>,
    done: std::sync::mpsc::Receiver<()>,
}
#[derive(Default)]
pub struct Session(Mutex<Option<Worker>>);

#[cfg(desktop)]
fn entry(c: &Config) -> Result<keyring::Entry, String> {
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
    let key = format!("node-{:x}", Sha256::digest(scope.as_bytes()));
    keyring::Entry::new("club.daishenghui.wavepilot", &key).map_err(|_| "系统凭据库不可用".into())
}

#[tauri::command]
pub async fn store_secret(config: Config, password: Option<String>) -> Result<(), String> {
    #[cfg(desktop)]
    return tauri::async_runtime::spawn_blocking(move || {
        let item = entry(&config)?;
        let res = match password {
            Some(s) if !s.is_empty() => item.set_password(&s),
            Some(_) => return Err("请输入当前节点的密码".into()),
            None => match item.delete_credential() {
                Err(keyring::Error::NoEntry) => Ok(()),
                v => v,
            },
        };
        res.map_err(|_| "系统凭据库写入失败，请检查是否已解锁".into())
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(mobile)]
    {
        let _ = (config, password);
        Err("此平台未启用桌面凭据库".into())
    }
}

fn secret(c: &Config, input: Option<String>) -> Result<String, String> {
    if !matches!(c.mode.as_str(), "DMR" | "IAX") || c.auth == "none" {
        return Ok(String::new());
    }
    if let Some(s) = input.filter(|s| !s.is_empty()) {
        return Ok(s);
    }
    #[cfg(desktop)]
    return entry(c)?
        .get_password()
        .map_err(|_| "未找到此节点的专用密码，请在账户与身份中保存或解锁系统凭据库".into());
    #[cfg(mobile)]
    Err("请输入本次连接密码".into())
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
    let stop = cancel.clone();
    let (tx, done) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("radio-link".into())
        .spawn(move || {
            let emit = |event: &str, data: serde_json::Value| {
                if !stop.load(Ordering::Acquire) {
                    let _ = app.emit_to(
                        "main",
                        "radio-link",
                        serde_json::json!({"token":token,"event":event,"data":data}),
                    );
                }
            };
            let result =
                secret(&config, password).and_then(|pw| protocol::run(&config, &pw, &stop, emit));
            if let Err(message) = result {
                emit("offline", serde_json::json!({"message":message}));
            }
            let _ = tx.send(());
        })
        .map_err(|e| e.to_string())?;
    *guard = Some(Worker { cancel, done });
    Ok(())
}

#[tauri::command]
pub async fn stop_link(state: State<'_, Session>) -> Result<(), String> {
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
