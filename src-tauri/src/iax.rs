// RFC 5456 section 6.1: registration of a configured IAX2 peer only.
// Never send a Web Transceiver password and never place a call on startup.
use super::{receive, send, AtomicBool, Config, Duration, Instant, Ordering, UdpSocket};
use md5::{Digest, Md5};

fn ie(mut packet: &[u8], kind: u8) -> Option<&[u8]> {
    while packet.len() >= 2 {
        let end = 2 + packet[1] as usize;
        if packet[0] == kind {
            return packet.get(2..end);
        }
        packet = packet.get(end..)?;
    }
    None
}
fn frame(src: u16, dst: u16, ts: u32, oseq: u8, iseq: u8, cmd: u8) -> Vec<u8> {
    let mut v = Vec::with_capacity(64);
    v.extend((src | 0x8000).to_be_bytes());
    v.extend(dst.to_be_bytes());
    v.extend(ts.to_be_bytes());
    v.extend([oseq, iseq, 6, cmd]);
    v
}
fn request(c: &Config, id: u16, remote: u16, release: bool, proof: Option<&str>) -> Vec<u8> {
    let seq = u8::from(proof.is_some());
    let mut v = frame(
        id,
        remote,
        1 + seq as u32,
        seq,
        seq,
        if release { 17 } else { 13 },
    );
    v.extend([6, c.iax_user.len() as u8]);
    v.extend(c.iax_user.as_bytes());
    if !release {
        v.extend([19, 2, 0, 60]);
    }
    if let Some(hash) = proof {
        v.extend([16, 32]);
        v.extend(hash.as_bytes());
    }
    v
}
fn register(
    s: &UdpSocket,
    c: &Config,
    pw: &str,
    stop: &AtomicBool,
    id: u16,
    release: bool,
) -> Result<u64, String> {
    let mut buf = [0; 1024];
    let mut remote = 0;
    let start = Instant::now();
    send(s, &request(c, id, 0, release, None))?;
    while start.elapsed() < Duration::from_millis(if release { 250 } else { 7000 }) {
        if !release && stop.load(Ordering::Acquire) {
            return Err("连接已取消".into());
        }
        let n = receive(s, &mut buf)?;
        let b = &buf[..n];
        if n < 12 || b[0] & 128 == 0 || b[10] != 6 || u16::from_be_bytes([b[2] & 127, b[3]]) != id {
            continue;
        }
        let src = u16::from_be_bytes([b[0] & 127, b[1]]);
        if src == 0 || (remote != 0 && src != remote) {
            continue;
        }
        let ts = u32::from_be_bytes(b[4..8].try_into().unwrap());
        let data = &b[12..];
        match b[11] {
            14 => {
                if remote != 0 {
                    return Err("IAX2 身份验证失败".into());
                }
                let methods = ie(data, 14)
                    .filter(|v| v.len() == 2)
                    .ok_or("未收到 IAX2 鉴权方式")?;
                if methods[1] & 2 == 0 {
                    return Err("此节点不支持 IAX2 MD5 挑战应答，已拒绝发送明文密码".into());
                }
                let challenge = ie(data, 15)
                    .filter(|v| !v.is_empty())
                    .ok_or("缺少 IAX2 挑战码")?;
                let proof = format!(
                    "{:x}",
                    Md5::new()
                        .chain_update(challenge)
                        .chain_update(pw.as_bytes())
                        .finalize()
                );
                remote = src;
                send(s, &request(c, id, remote, release, Some(&proof)))?;
            }
            15 | 16 => {
                send(s, &frame(id, src, ts, b[9], b[8].wrapping_add(1), 4))?;
                if b[11] == 16 {
                    return Err("IAX2 节点拒绝注册".into());
                }
                let ttl = ie(data, 19)
                    .filter(|v| v.len() == 2)
                    .map(|v| u16::from_be_bytes([v[0], v[1]]) as u64)
                    .unwrap_or(60);
                return Ok(ttl.clamp(5, 3600));
            }
            _ => {}
        }
    }
    Err("IAX2 注册超时".into())
}
pub(super) fn run(
    s: &UdpSocket,
    c: &Config,
    pw: &str,
    stop: &AtomicBool,
    online: impl FnOnce(),
) -> Result<(), String> {
    let mut id = (s.local_addr().map_err(|e| e.to_string())?.port() & 0x7fff).max(1);
    let mut ttl = register(s, c, pw, stop, id, false)?;
    online();
    let mut renewed = Instant::now();
    let mut buf = [0; 1024];
    while !stop.load(Ordering::Acquire) {
        if renewed.elapsed() >= Duration::from_secs(ttl * 3 / 4) {
            id = id % 32767 + 1;
            ttl = register(s, c, pw, stop, id, false)?;
            renewed = Instant::now();
        }
        let n = receive(s, &mut buf)?;
        if n >= 12 && buf[0] & 128 != 0 && buf[10] == 6 && matches!(buf[11], 2 | 30) {
            let src = u16::from_be_bytes([buf[0] & 127, buf[1]]);
            let ts = u32::from_be_bytes(buf[4..8].try_into().unwrap());
            send(
                s,
                &frame(id % 32767 + 1, src, ts, 0, buf[8].wrapping_add(1), 3),
            )?;
        }
    }
    let _ = register(s, c, pw, stop, id % 32767 + 1, true);
    Ok(())
}
