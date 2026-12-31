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
mod graph;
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
/// Milliseconds for one block, the middle one of three.
fn measure(m: &mut model::Model, v: &model::Voice, s: &mut stream::Stream) -> Result<u32, String> {
    let hum: Vec<f32> = (0..s.block).map(|i| 0.1 * (i as f32 * 0.05).sin()).collect();
    s.convert(m, v, &hum)?; // prepares this size
    let mut t = [0; 3];
    for t in &mut t {
        let start = Instant::now();
        s.convert(m, v, &hum)?;
        *t = start.elapsed().as_millis() as u32;
    }
    t.sort_unstable();
    s.reset();
    Ok(t[1])
}
/// What a block of this many fiftieths of a second may take. A quarter is left
/// for what else is on the screen.
fn limit(block: usize) -> u32 {
    block as u32 * 15
}
/// How the conversion runs on this graphics card.
struct Plan {
    stream: stream::Stream,
    ms: u32,
    live: bool,
}
/// Longer blocks take less work for each second of speech and answer later. Half a
/// second is too short on any card: over the radio twice as many words were lost
/// as with one second.
const BLOCKS: [usize; 4] = [50, 75, 100, 150];
/// The longest one worth the original vocoder. Beyond it the light one answers
/// sooner.
const PATIENCE: usize = 100;
/// Steps, and how many of them with guidance. Together a third
/// of the work of the original and, over the radio, as well understood.
const STEPS: (usize, usize) = (3, 1);

/// The shortest answer this graphics card can keep up with.
fn tune(m: &mut model::Model, v: &model::Voice) -> Result<Plan, String> {
    let probe = |m: &mut model::Model, block: usize| -> Result<(stream::Stream, u32), String> {
        let mut s = stream::Stream::new(block, STEPS.0, STEPS.1, true);
        let ms = measure(m, v, &mut s)?;
        Ok((s, ms))
    };
    let (short, long) = (BLOCKS[0], PATIENCE);
    let (mut first, mut ms) = probe(m, short)?;
    if ms <= limit(short) / 2 {
        return Ok(Plan { stream: first, ms, live: true });
    }
    // Cards before the RTX and GTX 16 series calculate half precision no faster,
    // some of them slower.
    m.precision(true)?;
    let (other, wide) = probe(m, short)?;
    if wide < ms {
        (first, ms) = (other, wide);
    } else {
        m.precision(false)?;
    }
    if ms <= limit(short) {
        return Ok(Plan { stream: first, ms, live: true });
    }
    let mut last = (first, ms);
    for full in [true, false] {
        if !full {
            m.full(false)?;
            last = probe(m, short)?;
            if last.1 <= limit(short) {
                break;
            }
        }
        // Two measurements tell about the others: every block grows by the same.
        let near = last.1 as f32;
        last = probe(m, long)?;
        let each = (last.1 as f32 - near).max(0.0) / (long - short) as f32;
        for block in BLOCKS.into_iter().skip(1).filter(|b| !full || *b <= PATIENCE) {
            if last.0.block == block * 320 && last.1 <= limit(block) {
                return Ok(Plan { stream: last.0, ms: last.1, live: true });
            }
            if near + each * (block - short) as f32 <= limit(block) as f32 {
                last = probe(m, block)?;
                if last.1 <= limit(block) {
                    return Ok(Plan { stream: last.0, ms: last.1, live: true });
                }
            }
        }
    }
    let live = last.1 <= limit(last.0.block / 320);
    Ok(Plan { stream: last.0, ms: last.1, live })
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
    let mut m = model::Model::load(Path::new(dir), Path::new(library), adapter, stream::WINDOW, |n| send(b'L', &[n as u8]))?;
    let (mut voice, mut line, mut id) = (None, None, Vec::new());
    for (kind, body) in rx {
        let done = match kind {
            b'V' => {
                let path = String::from_utf8_lossy(&body).into_owned();
                match m.voice(Path::new(&path)) {
                    Ok(mut v) => {
                        if line.is_none() {
                            // Tests on the processor do not measure.
                            let p = match adapter.is_some() || card == "-2" {
                                true => tune(&mut m, &v)?,
                                false => Plan { stream: stream::Stream::new(BLOCKS[0], STEPS.0, STEPS.1, true), ms: 0, live: true },
                            };
                            let s = p.stream;
                            send(b'R', format!("{{\"block\":{},\"steps\":{},\"ms\":{},\"live\":{},\"wide\":{}}}",
                                s.block / 16, s.steps, p.ms, p.live, m.wide).as_bytes());
                            line = Some(s);
                            // As the networks hear it that were chosen.
                            v = m.voice(Path::new(&path))?;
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
/// library, number of the graphics card as DXGI counts, -1 for the processor,
/// -2 for the processor with the measurement a card gets.
pub fn serve(args: &[std::ffi::OsString]) -> ! {
    if let Err(e) = run(args) {
        send(b'X', e.as_bytes());
        std::process::exit(1);
    }
    std::process::exit(0)
}
