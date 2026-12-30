// AI voices. The conversion is in voice/ and part of this program. It runs in a
// second process of the same program, reached through its standard input and output.
// Shown where a graphics card can carry it: 64-bit Windows with an NVIDIA card.
use crate::gpu::{self, Card};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::Manager;

/// Transmissions whose sound is still being converted. One may be finishing
/// while the next one has begun.
const LINES: usize = 3;

#[derive(Default)]
struct Line {
    id: u32,
    pcm: Vec<i16>,
    done: bool,
}
#[derive(Default)]
struct Shared {
    /// Counts engines, so that the last words of an old one are ignored.
    run: u64,
    parts: u8,
    ready: Value,
    voice: String,
    error: String,
    lines: VecDeque<Line>,
}
#[derive(Default)]
pub struct Engine {
    shared: Arc<Mutex<Shared>>,
    child: Mutex<Option<(Child, ChildStdin)>>,
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
impl Drop for Engine {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The first argument of the second process.
const CALL: &str = "--ai-voice";
/// Whether this is the second process. Then it does not come back.
pub fn serve() {
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        if args.first().is_some_and(|a| a == CALL) {
            // DirectML and the C++ runtime lie next to ONNX Runtime.
            if let Some(dir) = home() {
                let _ = unsafe { windows::Win32::System::LibraryLoader::SetDllDirectoryW(&windows::core::HSTRING::from(dir.as_os_str())) };
            }
            // Looked up here, not by the caller, for whom Windows may count otherwise.
            let mut args = args[1..].to_vec();
            args.push(crate::gpu::nvidia().map_or("?".into(), |c| c.index.to_string()).into());
            wavepilot_voice::serve(&args);
        }
    }
}
/// The model, the voices and ONNX Runtime, installed next to the program.
fn home() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.join("voice-ai");
    [&*library(&dir), &*dir.join("models/config.json")]
        .iter()
        .all(|p: &&Path| p.is_file())
        .then_some(dir)
}
fn library(dir: &Path) -> PathBuf {
    dir.join("onnxruntime.dll")
}
fn own_voices(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|_| "应用目录不可用")?.join("Voices"))
}
/// A voice is named, never given as a path.
fn plain(name: &str) -> Result<&str, String> {
    let ok = !name.is_empty() && name.chars().count() <= 24 && name.trim() == name && !name.starts_with('.') && !name.ends_with('.')
        && name.chars().all(|c| c.is_alphanumeric() || " _-.".contains(c));
    ok.then_some(name).ok_or_else(|| "名称只能使用文字、数字、空格和 - _ .，最多 24 个字".to_string())
}

/// One message from the engine.
fn hear(s: &mut Shared, kind: u8, body: &[u8]) {
    let id = body.get(..4).map(|b| u32::from_le_bytes(b.try_into().unwrap()));
    match (kind, id) {
        (b'L', _) => s.parts = body.first().copied().unwrap_or(0),
        (b'R', _) => s.ready = serde_json::from_slice(body).unwrap_or_default(),
        (b'O', _) => {
            s.voice = String::from_utf8_lossy(body).into_owned();
            s.error.clear();
        }
        (b'A', Some(id)) => {
            if let Some(line) = s.lines.iter_mut().find(|l| l.id == id) {
                line.pcm.extend(body[4..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])));
            }
        }
        (b'E', Some(id)) => {
            if let Some(line) = s.lines.iter_mut().find(|l| l.id == id) {
                line.done = true;
            }
        }
        (b'X', _) => s.error = String::from_utf8_lossy(body).into_owned(),
        _ => {}
    }
}
fn message(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut m = vec![kind];
    m.extend((body.len() as u32).to_le_bytes());
    m.extend(body);
    m
}
impl Engine {
    fn start(&self, mut command: Command) -> Result<(), String> {
        let mut child = lock(&self.child);
        if let Some((c, _)) = child.as_mut() {
            if matches!(c.try_wait(), Ok(None)) {
                return Ok(());
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // no console window
        }
        let mut c = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
            .map_err(|e| format!("AI 变声引擎无法启动：{e}"))?;
        let (input, mut output) = (c.stdin.take().unwrap(), c.stdout.take().unwrap());
        let run = {
            let mut s = lock(&self.shared);
            *s = Shared { run: s.run + 1, ..Default::default() };
            s.run
        };
        let shared = self.shared.clone();
        std::thread::spawn(move || {
            let mut head = [0; 5];
            loop {
                let size = output.read_exact(&mut head).map(|_| u32::from_le_bytes(head[1..].try_into().unwrap()) as usize);
                let mut body = vec![0; size.as_ref().map_or(0, |n| (*n).min(4 << 20))];
                let fine = size.is_ok_and(|n| n == body.len()) && output.read_exact(&mut body).is_ok();
                let mut s = lock(&shared);
                if s.run != run {
                    return;
                }
                if !fine {
                    if s.error.is_empty() {
                        s.error = "AI 变声引擎意外退出".into();
                    }
                    s.ready = Value::Null;
                    s.voice.clear();
                    s.lines.iter_mut().for_each(|l| l.done = true);
                    return;
                }
                hear(&mut s, head[0], &body);
            }
        });
        *child = Some((c, input));
        Ok(())
    }
    fn stop(&self) {
        let old = lock(&self.child).take();
        {
            let mut s = lock(&self.shared);
            *s = Shared { run: s.run + 1, ..Default::default() };
        }
        if let Some((mut c, input)) = old {
            drop(input); // the engine leaves when nobody speaks to it any more
            let _ = c.kill();
            let _ = c.wait();
        }
    }
    fn tell(&self, kind: u8, body: &[u8]) -> Result<(), String> {
        let mut child = lock(&self.child);
        let (_, input) = child.as_mut().ok_or("AI 变声未启动")?;
        input.write_all(&message(kind, body)).and_then(|_| input.flush()).map_err(|_| "AI 变声引擎没有响应".to_string())
    }
    fn begin(&self, id: u32) -> Result<(), String> {
        {
            let mut s = lock(&self.shared);
            if s.voice.is_empty() {
                return Err("AI 变声还没有准备好".into());
            }
            while s.lines.len() >= LINES {
                s.lines.pop_front();
            }
            s.error.clear();
            s.lines.push_back(Line { id, ..Default::default() });
        }
        self.tell(b'B', &id.to_le_bytes())
    }
    /// What was converted since the last call.
    fn take(&self, id: u32) -> Result<Value, String> {
        let mut s = lock(&self.shared);
        if !s.error.is_empty() {
            return Err(s.error.clone());
        }
        let at = s.lines.iter().position(|l| l.id == id).ok_or("该次发射已经结束")?;
        let (pcm, done) = (std::mem::take(&mut s.lines[at].pcm), s.lines[at].done);
        if done {
            s.lines.remove(at);
        }
        Ok(json!({"pcm": pcm, "done": done}))
    }
}

fn wave(pcm: &[i16], rate: u32) -> Vec<u8> {
    let size = pcm.len() as u32 * 2;
    let mut b = b"RIFF".to_vec();
    b.extend((36 + size).to_le_bytes());
    b.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    b.extend(rate.to_le_bytes());
    b.extend((rate * 2).to_le_bytes());
    b.extend(b"\x02\0\x10\0data");
    b.extend(size.to_le_bytes());
    b.extend(pcm.iter().flat_map(|v| v.to_le_bytes()));
    b
}
fn names(dir: &Path) -> Vec<String> {
    let mut all: Vec<String> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "wav"))
        .filter_map(|p| Some(p.file_stem()?.to_str()?.to_owned())).collect();
    all.sort();
    all
}
fn status(app: &tauri::AppHandle, engine: &Engine) -> Value {
    static CARDS: std::sync::OnceLock<(Option<Card>, Value)> = std::sync::OnceLock::new();
    let (card, preferred) = CARDS.get_or_init(|| (gpu::nvidia().filter(|_| cfg!(target_arch = "x86_64")), gpu::prefer()));
    let (Some(card), Some(_)) = (card, home()) else {
        return json!({"show": false, "preferred": preferred});
    };
    let s = lock(&engine.shared);
    json!({"show": true, "card": card.name, "memory": card.memory, "preferred": preferred, "parts": s.parts, "ready": s.ready,
        "voice": Path::new(&s.voice).file_stem().map(|v| v.to_string_lossy()), "error": s.error,
        "own": own_voices(app).map(|d| names(&d)).unwrap_or_default()})
}

/// `status`; `voice` name, own; `off`; `begin` id; `sound` id, pcm (16 kHz);
/// `end` id; `take` id; `import` name, pcm, rate; `remove` name.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn voice_ai(app: tauri::AppHandle, op: String, id: Option<u32>, name: Option<String>, own: Option<bool>,
    pcm: Option<Vec<i16>>, rate: Option<u32>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = app.state::<Engine>();
        let id = id.unwrap_or(0);
        let name = name.unwrap_or_default();
        let pcm = pcm.unwrap_or_default();
        match &*op {
            "status" => {}
            "off" => engine.stop(),
            "begin" => engine.begin(id)?,
            "sound" => {
                if pcm.is_empty() || pcm.len() > 16_000 {
                    return Err("语音长度无效".into());
                }
                engine.tell(b'A', &pcm.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>())?;
                return engine.take(id);
            }
            "end" => { engine.tell(b'E', &[])?; return engine.take(id); }
            "take" => return engine.take(id),
            "voice" => {
                let now = status(&app, &engine);
                let (true, Some(dir)) = (now["show"] == true, home()) else {
                    return Err("AI 变声需要 64 位 Windows 和 NVIDIA 显卡".into());
                };
                let file = plain(&name)?.to_owned() + ".wav";
                let path = if own == Some(true) { own_voices(&app)?.join(file) } else { dir.join("voices").join(file) };
                if !path.is_file() {
                    return Err("找不到这个音色的参考录音".into());
                }
                let mut command = Command::new(std::env::current_exe().map_err(|_| "找不到频航程序")?);
                command.current_dir(&dir).arg(CALL).arg(dir.join("models")).arg(library(&dir));
                engine.start(command)?;
                {
                    let mut s = lock(&engine.shared);
                    s.voice.clear();
                    s.error.clear();
                }
                engine.tell(b'V', path.to_str().ok_or("路径无法使用")?.as_bytes())?;
            }
            "import" => {
                let rate = rate.filter(|r| (8000..=48_000).contains(r)).ok_or("采样率无效")?;
                if pcm.len() < rate as usize * 3 || pcm.len() > rate as usize * 30 {
                    return Err("参考录音需要 3 到 30 秒".into());
                }
                let dir = own_voices(&app)?;
                std::fs::create_dir_all(&dir).map_err(|_| "应用目录不可写")?;
                std::fs::write(dir.join(plain(&name)?.to_owned() + ".wav"), wave(&pcm, rate)).map_err(|_| "保存参考录音失败")?;
            }
            "remove" => {
                std::fs::remove_file(own_voices(&app)?.join(plain(&name)?.to_owned() + ".wav")).map_err(|_| "删除失败")?;
            }
            _ => return Err("不支持的操作".into()),
        }
        Ok(status(&app, &engine))
    }).await.map_err(|_| "AI 变声操作失败".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    #[test]
    fn names_are_no_paths() {
        assert!(plain("御姐音 2").is_ok() && plain("yujie").is_ok());
        for bad in ["", "..", "../a", "a/b", "a\\b", "c:x", ".x", "x.", " x", "a\0"] {
            assert!(plain(bad).is_err(), "{bad:?}");
        }
    }
    #[test]
    fn a_reference_is_an_ordinary_recording() {
        let b = wave(&[1, -2, 3], 22_050);
        assert_eq!(b.len(), 50);
        assert_eq!((&b[..4], &b[8..16], &b[36..40]), (&b"RIFF"[..], &b"WAVEfmt "[..], &b"data"[..]));
        assert_eq!(u32::from_le_bytes(b[24..28].try_into().unwrap()), 22_050);
        assert_eq!(&b[44..], &[1, 0, 254, 255, 3, 0]);
    }
    #[test]
    fn two_transmissions_do_not_mix() {
        let e = Engine::default();
        assert!(e.begin(1).is_err(), "no voice yet");
        {
            let mut s = lock(&e.shared);
            hear(&mut s, b'R', br#"{"block":500,"ms":210,"live":true}"#);
            hear(&mut s, b'O', b"/x/yujie.wav");
            s.lines.extend([1, 2].map(|id| Line { id, ..Default::default() }));
            hear(&mut s, b'A', &[1, 0, 0, 0, 7, 0]);
            hear(&mut s, b'E', &[1, 0, 0, 0]);
            hear(&mut s, b'A', &[2, 0, 0, 0, 9, 0, 8, 0]);
            hear(&mut s, b'A', &[5, 0, 0, 0, 1, 0]); // nobody asked
            assert_eq!(s.ready["ms"], 210);
        }
        assert_eq!(e.take(1).unwrap(), json!({"pcm":[7],"done":true}));
        assert!(e.take(1).is_err());
        assert_eq!(e.take(2).unwrap(), json!({"pcm":[9,8],"done":false}));
        assert_eq!(e.take(2).unwrap(), json!({"pcm":[],"done":false}));
    }
    // `cat` answers a message with itself, which is a valid message.
    #[cfg(unix)]
    #[test]
    fn talks_to_a_program_and_notices_its_end() {
        let e = Engine::default();
        let until = |what: &dyn Fn(&Shared) -> bool| {
            let start = Instant::now();
            while !what(&lock(&e.shared)) {
                assert!(start.elapsed() < Duration::from_secs(5));
                std::thread::sleep(Duration::from_millis(5));
            }
        };
        e.start(Command::new("cat")).unwrap();
        e.tell(b'O', b"/x/yujie.wav").unwrap();
        until(&|s| s.voice.ends_with("yujie.wav"));
        e.begin(3).unwrap();
        e.tell(b'A', &[3, 0, 0, 0, 5, 0]).unwrap();
        until(&|s| s.lines[0].pcm == [5]);
        lock(&e.child).as_mut().unwrap().0.kill().unwrap();
        until(&|s| !s.error.is_empty());
        assert!(e.take(3).is_err() && lock(&e.shared).voice.is_empty());
        // Starts again after an accident, and stops when told to.
        e.start(Command::new("cat")).unwrap();
        assert!(lock(&e.shared).error.is_empty());
        e.stop();
        assert!(e.tell(b'A', &[]).is_err() && lock(&e.shared).error.is_empty());
    }
}
