// Copyright WavePilot. The same packet codec and recording writers run on all targets.
#[allow(dead_code)]
#[path = "../../../src-tauri/src/protocol.rs"]
mod protocol;
use protocol::{dmr_audio::Input, Config};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    ffi::{c_char, CStr, CString},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

struct Link {
    token: String,
    cancel: AtomicBool,
    input: Mutex<Input>,
    events: Mutex<VecDeque<Value>>,
    speaker: Mutex<Option<VecDeque<i16>>>,
}
impl Link {
    fn emit(&self, event: &str, mut data: Value) {
        if event == "pcm" {
            if let Ok(mut audio) = self.speaker.lock() {
                if let (Some(q), Some(samples)) = (audio.as_mut(), data["samples"].as_array()) {
                    q.extend(samples.iter().filter_map(|v| v.as_i64().map(|s| s as i16)));
                    while q.len() > 3840 {
                        q.pop_front();
                    }
                    data["nativePlayback"] = true.into();
                }
            }
        }
        if let Ok(mut queue) = self.events.lock() {
            if queue.len() >= 128 {
                queue.pop_front();
            }
            queue.push_back(json!({"token":self.token,"event":event,"data":data}));
        }
    }
}
static CURRENT: Mutex<Option<Arc<Link>>> = Mutex::new(None);

#[allow(dead_code)]
mod recording {
    use super::{json, Mutex, Value};
    include!("../../../src-tauri/src/wav.rs");
    static CURRENT: Mutex<Option<Track>> = Mutex::new(None);
    pub fn run(cmd: &str, a: &Value, base: &Path) -> Result<Value, String> {
        let format = Format::parse(a["format"].as_str().unwrap_or("wav"))?;
        let dir = base.join("Recordings");
        if cmd == "check_storage" {
            verify_directory(base)
                .and_then(|_| verify_format(&dir, format))
                .map_err(|e| e.to_string())?;
            return Ok(json!({"data":true,"recording":true,"directory":dir}));
        }
        let name = a["name"].as_str().unwrap_or("");
        let id = a["id"].as_str().unwrap_or("");
        let pcm: Vec<i16> = serde_json::from_value(a["pcm"].clone()).map_err(|_| "无效录音")?;
        if id.is_empty()
            || id.len() > 160
            || name.len() > 150
            || !name.starts_with("WP-")
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || pcm.len() > 16000
        {
            return Err("录音参数无效".into());
        }
        let mut current = CURRENT.lock().map_err(|_| "录音忙")?;
        if current.as_ref().map(|t| t.id.as_str()) != Some(id) {
            *current =
                Some(Track::create(&dir, id.into(), name, format).map_err(|e| e.to_string())?);
        }
        let t = current.as_mut().ok_or("录音未启动")?;
        let finish = a["finish"] == true;
        let result = t
            .append(&pcm)
            .and_then(|_| if finish { t.finish() } else { Ok(()) })
            .map(|_| json!(t.path));
        if finish || result.is_err() {
            *current = None;
        }
        result.map_err(|e| e.to_string())
    }
}
fn dispatch(v: &Value, base: &Path) -> Result<Value, String> {
    let cmd = v["cmd"].as_str().ok_or("请求无效")?;
    let a = &v["args"];
    if cmd == "codec_check" {
        return Ok(json!(protocol::dmr_audio::selftest()));
    }
    if cmd == "codec_preview" {
        let pcm: Vec<i16> = serde_json::from_value(a["pcm"].clone()).map_err(|_| "录音参数无效")?;
        return protocol::dmr_audio::heard(&pcm).map(|v| json!(v));
    }
    if matches!(cmd, "check_storage" | "record_pcm") {
        return recording::run(cmd, a, base);
    }
    let mut current = CURRENT.lock().map_err(|_| "会话忙")?;
    match cmd {
        "stop_link" => {
            if let Some(old) = current.take() {
                old.cancel.store(true, Ordering::Release);
            }
        }
        "start_link" => {
            let config: Config =
                serde_json::from_value(a["config"].clone()).map_err(|_| "连接参数无效")?;
            config.validate()?;
            let password = a["password"].as_str().unwrap_or("").to_owned();
            if matches!(config.mode.as_str(), "DMR" | "IAX")
                && config.auth != "none"
                && password.is_empty()
            {
                return Err("请先保存当前节点的专用密码".into());
            }
            let link = Arc::new(Link {
                token: a["token"].as_str().ok_or("缺少会话")?.into(),
                cancel: AtomicBool::new(false),
                input: Mutex::default(),
                events: Mutex::default(),
                speaker: Mutex::default(),
            });
            if let Some(previous) = current.take() {
                previous.cancel.store(true, Ordering::Release);
            }
            let active = link.clone();
            std::thread::Builder::new()
                .name("wavepilot-radio".into())
                .spawn(move || {
                    let result = protocol::run_audio(
                        &config,
                        &password,
                        &link.cancel,
                        Some(&link.input),
                        |event, data| link.emit(event, data),
                    );
                    link.emit(
                        "offline",
                        json!({"message":result.err().unwrap_or_default()}),
                    );
                })
                .map_err(|e| e.to_string())?;
            *current = Some(active);
        }
        "background_audio" => {
            if let Some(link) = current.as_ref() {
                *link.speaker.lock().map_err(|_| "扬声器忙")? =
                    (a["enabled"] == true).then(VecDeque::new);
            }
        }
        "pull_audio" => {
            if let Some(link) = current.as_ref() {
                if let Some(q) = link.speaker.lock().map_err(|_| "扬声器忙")?.as_mut() {
                    return Ok(json!(q.drain(..).collect::<Vec<_>>()));
                }
            }
            return Ok(json!([]));
        }
        "poll" => {
            let Some(active) = current.as_ref() else {
                return Ok(json!([]));
            };
            let mut events = active.events.lock().map_err(|_| "队列忙")?;
            let n = events.len().min(16);
            return Ok(json!(events.drain(..n).collect::<Vec<_>>()));
        }
        "dmr_pcm" => {
            let active = current
                .as_ref()
                .filter(|s| a["token"] == s.token)
                .ok_or("连接已改变")?;
            let mut input = active.input.lock().map_err(|_| "音频输入忙")?;
            input.position =
                serde_json::from_value(a["position"].clone()).map_err(|_| "定位无效")?;
            let pcm = serde_json::from_value(a["pcm"].clone()).map_err(|_| "音频数据无效")?;
            input.push(
                pcm,
                a["slot"].as_u64().unwrap_or(0) as u8,
                a["private"] == true,
            )?;
        }
        _ => return Err("不支持的指令".into()),
    }
    Ok(Value::Null)
}

#[no_mangle]
unsafe extern "C" fn wave_request(raw: *const c_char, dir: *const c_char) -> *mut c_char {
    let result = std::panic::catch_unwind(|| {
        let v: Value =
            serde_json::from_slice(CStr::from_ptr(raw).to_bytes()).map_err(|_| "指令格式无效")?;
        dispatch(
            &v,
            Path::new(CStr::from_ptr(dir).to_str().map_err(|_| "路径无效")?),
        )
    })
    .unwrap_or_else(|_| Err("通信核心异常".into()));
    let out = match result {
        Ok(value) => json!({"value":value}),
        Err(error) => json!({"error":error}),
    };
    CString::new(out.to_string()).unwrap().into_raw()
}
#[no_mangle]
unsafe extern "C" fn wave_release(p: *mut c_char) {
    drop(CString::from_raw(p));
}

#[test]
fn bridge_guards() {
    let base = std::env::temp_dir()
        .join("wp-oh-test")
        .join(std::process::id().to_string());
    assert!(dispatch(
        &json!({"cmd":"check_storage","args":{"format":"flac"}}),
        &base
    )
    .is_ok());
    assert!(dispatch(&json!({"cmd":"dmr_pcm","args":{"token":"stale"}}), &base).is_err());
    let mut v = json!({"cmd":"record_pcm","args":{"format":"wav","name":"WP-../wrong","id":"1","pcm":[1,-2,3],"finish":true}});
    assert!(dispatch(&v, &base).is_err());
    v["args"]["name"] = json!("WP-test");
    let out = dispatch(&v, &base).unwrap();
    assert_eq!(std::fs::read(out.as_str().unwrap()).unwrap().len(), 50);
    std::fs::remove_dir_all(base).unwrap();
}
