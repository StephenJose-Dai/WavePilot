// SPDX-License-Identifier: GPL-3.0-only
//! AI voice conversion, part of WavePilot for 64-bit Windows. WavePilot starts
//! itself a second time to run it, so that a graphics driver that fails takes
//! down the voice and not the radio.
//!
//! Messages both ways: one letter, the length as u32, the body. All numbers
//! little-endian, sound in 16-bit samples at 16 kHz, one channel.
//!   in   V path   choose a voice, a WAV recording of at least three seconds
//!        B id     a transmission starts          A samples   sound
//!        E        it is over, send the rest
//!   out  L n      parts of the model loaded, of five
//!        R json   ready, with the measured speed
//!        O path   the voice is chosen
//!        A id samples   converted sound           E id       all of it was sent
//!        X text   an error
mod dsp;
mod model;
mod stream;
mod wav;
use std::{io::{Read, Write}, path::Path, sync::mpsc, time::Instant};

fn send(kind: u8, body: &[u8]) {
    let mut out = std::io::stdout().lock();
    let mut m = Vec::with_capacity(body.len() + 5);
    m.push(kind);
    m.extend((body.len() as u32).to_le_bytes());
    m.extend(body);
    // The listener is gone.
    if out.write_all(&m).and_then(|_| out.flush()).is_err() {
        std::process::exit(0);
    }
}
fn read() -> mpsc::Receiver<(u8, Vec<u8>)> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        let mut head = [0; 5];
        while input.read_exact(&mut head).is_ok() {
            let size = u32::from_le_bytes(head[1..].try_into().unwrap()) as usize;
            let mut body = vec![0; size.min(4 << 20)];
            if size > body.len() || input.read_exact(&mut body).is_err() || tx.send((head[0], body)).is_err() {
                break;
            }
        }
        // Closed by the listener: no reason to stay, even in the middle of work.
        std::process::exit(0);
    });
    rx
}
fn samples(id: &[u8], y: &[f32]) {
    let mut b = id.to_vec();
    b.extend(y.iter().flat_map(|v| ((v.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes()));
    send(b'A', &b);
}
/// Milliseconds for one block, the median of three.
fn measure(m: &mut model::Model, v: &model::Voice, s: &mut stream::Stream) -> Result<u128, String> {
    let hum: Vec<f32> = (0..s.block).map(|i| 0.1 * (i as f32 * 0.05).sin()).collect();
    s.convert(m, v, &hum)?; // prepares this size
    let mut t = [0; 3];
    for t in &mut t {
        let start = Instant::now();
        s.convert(m, v, &hum)?;
        *t = start.elapsed().as_millis();
    }
    t.sort_unstable();
    s.reset();
    Ok(t[1])
}
/// The best quality this graphics card carries, with a quarter in reserve for
/// what else is on the screen.
fn tune(m: &mut model::Model, v: &model::Voice, card: bool) -> Result<(stream::Stream, u128, bool), String> {
    if !card { // tests on the processor
        return Ok((stream::Stream::new(25, 6), 0, true));
    }
    let mut last = None;
    for (block, steps) in [(25, 6), (25, 4), (40, 6), (40, 4), (60, 4)] {
        let mut s = stream::Stream::new(block, steps);
        let ms = measure(m, v, &mut s)?;
        if ms <= block as u128 * 15 {
            return Ok((s, ms, true));
        }
        last = Some((s, ms, false));
    }
    Ok(last.unwrap())
}
fn run(args: &[std::ffi::OsString]) -> Result<(), String> {
    let [dir, library, card] = args else {
        return Err("需要三项：模型目录、onnxruntime 库、显卡序号".into());
    };
    if card == "?" {
        return Err("没有找到 NVIDIA 显卡".into());
    }
    let adapter = card.to_str().and_then(|v| v.parse().ok()).filter(|v| *v >= 0);
    let rx = read();
    let mut m = model::Model::load(Path::new(dir), Path::new(library), adapter, |n| send(b'L', &[n as u8]))?;
    let (mut voice, mut line, mut id) = (None, None, Vec::new());
    for (kind, body) in rx {
        let done = match kind {
            b'V' => {
                let path = String::from_utf8_lossy(&body).into_owned();
                match m.voice(Path::new(&path)) {
                    Ok(v) => {
                        if line.is_none() {
                            let (s, ms, live) = tune(&mut m, &v, adapter.is_some())?;
                            send(b'R', format!("{{\"block\":{},\"steps\":{},\"ms\":{ms},\"live\":{live}}}", s.block / 16, s.steps).as_bytes());
                            line = Some(s);
                        }
                        voice = Some(v);
                        send(b'O', path.as_bytes());
                        Ok(())
                    }
                    Err(e) => { voice = None; Err(e) }
                }
            }
            b'B' => { id = body; line.iter_mut().for_each(|s| s.reset()); Ok(()) }
            b'A' => match (&voice, &mut line) {
                (Some(v), Some(s)) => {
                    let x: Vec<f32> = body.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
                    s.push(&mut m, v, &x, |y| samples(&id, y))
                }
                _ => Err("尚未选择音色".into()),
            },
            b'E' => {
                let done = match (&voice, &mut line) {
                    (Some(v), Some(s)) => s.finish(&mut m, v, |y| samples(&id, y)),
                    _ => Ok(()),
                };
                send(b'E', &id);
                done
            }
            _ => Ok(()),
        };
        if let Err(e) = done {
            send(b'X', e.as_bytes());
        }
    }
    Ok(())
}
/// Serves standard input until it closes. `args`: model folder, ONNX Runtime
/// library, number of the graphics card as DXGI counts, -1 for the processor.
pub fn serve(args: &[std::ffi::OsString]) -> ! {
    if let Err(e) = run(args) {
        send(b'X', e.as_bytes());
        std::process::exit(1);
    }
    std::process::exit(0)
}
