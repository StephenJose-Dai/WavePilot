// The temporary file and final file share a filesystem. Only fully verified
// packages get an installable extension, even if a download task is aborted.
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
};

pub struct Download {
    stream: Option<BufWriter<File>>,
    temp: PathBuf,
    dest: PathBuf,
    hash: Sha256,
    size: u64,
    total: Option<u64>,
}
impl Drop for Download {
    fn drop(&mut self) {
        self.stream.take();
        if !self.temp.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.temp);
        }
    }
}

impl Download {
    pub fn new(dest: &Path, manifest: Option<u64>, header: Option<u64>) -> Result<Self, String> {
        let total = manifest.or(header);
        if total.is_some_and(|n| n == 0 || n >= 1 << 31)
            || (manifest.is_some() && header.is_some() && manifest != header)
        {
            return Err("服务器返回的安装包大小与清单不一致".into());
        }
        let temp = dest.with_extension("part");
        let file = File::create_new(&temp).map_err(|_| "更新目录不可写")?;
        Ok(Self {
            stream: Some(BufWriter::with_capacity(128 * 1024, file)),
            temp,
            dest: dest.to_owned(),
            hash: Sha256::new(),
            size: 0,
            total,
        })
    }
    pub fn append(&mut self, chunk: &[u8]) -> Result<(), String> {
        self.size += chunk.len() as u64;
        if self.size > self.total.unwrap_or(2147483647) {
            return Err("安装包超出预期大小".into());
        }
        self.stream
            .as_mut()
            .unwrap()
            .write_all(chunk)
            .map_err(|_| "写入更新包失败，请检查磁盘空间")?;
        self.hash.update(chunk);
        Ok(())
    }
    pub fn finish(
        mut self,
        expected: &str,
        verify: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<String, String> {
        if self.size == 0 || self.total.is_some_and(|n| n != self.size) {
            return Err("安装包不完整".into());
        }
        let digest = format!("{:x}", self.hash.finalize_reset());
        check_hash(&digest, expected)?;
        self.stream
            .take()
            .unwrap()
            .flush()
            .map_err(|_| "安装包写入失败")?;
        verify(&self.temp)?;
        fs::rename(&self.temp, &self.dest).map_err(|_| "保存更新包失败")?;
        self.temp.clear();
        Ok(digest)
    }
}

pub fn check_hash(actual: &str, expected: &str) -> Result<(), String> {
    if actual.eq_ignore_ascii_case(expected) {
        Ok(())
    } else {
        Err("SHA-256 校验失败，已取消安装".into())
    }
}
pub fn verify_file(path: &Path, expected: &str) -> Result<(), String> {
    let mut file = File::open(path).map_err(|_| "安装包已移除，请重新下载")?;
    let mut hash = Sha256::new();
    let mut buf = [0; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|_| "读取安装包失败")?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    check_hash(&format!("{:x}", hash.finalize()), expected)
}

pub fn export_package(dir: &Path, source: &Path, digest: &str) -> Result<PathBuf, String> {
    let filename = source
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(|s| s.splitn(3, '-').nth(2))
        .ok_or("更新文件名错误")?;
    fs::create_dir_all(dir).map_err(|_| "无法打开下载目录")?;
    for n in 0..1000 {
        let path = dir.join(if n == 0 {
            filename.to_string()
        } else {
            format!("{n}-{filename}")
        });
        let mut output = match File::create_new(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("下载目录不可写".into()),
        };
        let result = File::open(source)
            .and_then(|mut f| std::io::copy(&mut f, &mut output))
            .and_then(|_| output.sync_all());
        drop(output);
        if let Err(err) = result
            .map_err(|_| String::from("保存失败，请检查磁盘空间"))
            .and_then(|_| verify_file(&path, digest))
        {
            let _ = fs::remove_file(path);
            return Err(err);
        }
        return Ok(path);
    }
    Err("同名文件过多".into())
}
