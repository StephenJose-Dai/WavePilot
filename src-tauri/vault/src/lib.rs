//! SQLCipher data layer. No SQL, file paths or encryption keys are accepted from the webview.
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::{collections::BTreeMap, fmt::Write, path::Path, time::Duration};
use zeroize::Zeroizing;

pub type Result<T> = std::result::Result<T, &'static str>;
pub type Settings = BTreeMap<String, String>;
pub type Root = Zeroizing<[u8; 32]>;
const READ: &str = "读取加密数据库失败，请检查文件完整性和可用空间";
const WRITE: &str = "加密数据库写入失败，请检查磁盘空间、目录权限和文件锁";
const INVALID: &str = "数据格式异常，未覆盖原始记录";
pub const CONFIG: &str = "config.sqlite3";
pub const LOGS: &str = "logs.sqlite3";

pub fn new_root() -> Result<Root> {
    let mut key = Zeroizing::new([0; 32]);
    SystemRandom::new()
        .fill(&mut *key)
        .map_err(|_| "安全随机数不可用")?;
    Ok(key)
}

fn open_file(dir: &Path, name: &str, root: &Root) -> Result<Connection> {
    let db = Connection::open(dir.join(name)).map_err(|_| "无法打开数据库文件，请检查目录权限")?;
    db.busy_timeout(Duration::from_secs(5)).map_err(|_| READ)?;
    let master = hmac::Key::new(hmac::HMAC_SHA256, root.as_ref());
    let child = hmac::sign(
        &master,
        format!("WavePilot.sqlcipher.v1/{}", name).as_bytes(),
    );
    // SQLCipher raw key syntax, using only locally generated lower-case hex.
    let mut sql = Zeroizing::new(String::with_capacity(96));
    sql.push_str("PRAGMA key = \"x'");
    for b in child.as_ref() {
        write!(&mut *sql, "{b:02x}").unwrap();
    }
    sql.push_str("'\";");
    db.execute_batch(&sql).map_err(|_| READ)?;
    let version: String = db
        .query_row("PRAGMA cipher_version", [], |r| r.get(0))
        .map_err(|_| "当前安装包没有 SQLCipher，已阻止明文存储")?;
    if version.trim().is_empty() {
        return Err("SQLCipher 不可用");
    }
    db.query_row("SELECT count(*) FROM sqlite_master", [], |r| {
        r.get::<_, i64>(0)
    })
    .map_err(|_| "数据库密钥不匹配或文件损坏，已停止打开，未重置数据")?;
    db.execute_batch(
        "PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;
        PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; PRAGMA trusted_schema=OFF;",
    )
    .map_err(|_| WRITE)?;
    Ok(db)
}

pub struct Vault {
    config: Connection,
    logs: Connection,
}

fn setting(key: &str) -> bool {
    matches!(
        key,
        "wp-window-pinned"
            | "wavepilot.autoAppUpdates"
            | "wavepilot-ip-fallback-consent"
            | "wp-access-completed"
            | "wp-mic-consent"
            | "wp-device-consent"
            | "wp-registration-areas-v1"
    ) || key.starts_with("wp-dir-v1:")
}

fn update_setting(tx: &Connection, key: &str, value: Option<&str>, import: bool) -> Result<()> {
    if key == "wavepilot-app-full" {
        // Use one transaction for the form, including removed keys. Unchanged
        // preferences (such as large node lists) do not need to be rewritten.
        let mut prefs: serde_json::Map<String, Value> =
            serde_json::from_str(value.unwrap_or("{}")).map_err(|_| INVALID)?;
        prefs.retain(|name, _| {
            let lower = name.to_ascii_lowercase();
            !matches!(
                name.as_str(),
                "gpsMode"
                    | "gpsLat"
                    | "gpsLon"
                    | "profileLat"
                    | "profileLon"
                    | "profileLocation"
                    | "txTimeout"
            ) && !["password", "token", "apikey", "secret"]
                .iter()
                .any(|s| lower.contains(s))
        });
        if !import {
            let mut stmt = tx
                .prepare("SELECT name FROM preferences")
                .map_err(|_| READ)?;
            let names = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|_| READ)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|_| READ)?;
            for name in names {
                if !prefs.contains_key(&name) {
                    tx.execute("DELETE FROM preferences WHERE name=?1", [name])
                        .map_err(|_| WRITE)?;
                }
            }
        }
        let mut stmt = tx
            .prepare(if import {
                "INSERT OR IGNORE INTO preferences(name,value) VALUES(?1,?2)"
            } else {
                "INSERT INTO preferences(name,value) VALUES(?1,?2)
            ON CONFLICT(name) DO UPDATE SET value=excluded.value WHERE value<>excluded.value"
            })
            .map_err(|_| WRITE)?;
        for (name, val) in prefs {
            stmt.execute(params![name, val.to_string()])
                .map_err(|_| WRITE)?;
        }
    } else if setting(key) {
        if let Some(text) = value {
            let sql = if import {
                "INSERT OR IGNORE INTO settings VALUES(?1,?2)"
            } else {
                "INSERT INTO settings VALUES(?1,?2) ON CONFLICT(name) DO UPDATE SET value=excluded.value"
            };
            tx.execute(sql, params![key, text]).map_err(|_| WRITE)?;
        } else {
            tx.execute("DELETE FROM settings WHERE name=?1", [key])
                .map_err(|_| WRITE)?;
        }
    } else {
        return Err(INVALID);
    }
    Ok(())
}

fn kind_valid(kind: &str) -> bool {
    matches!(
        kind,
        "system" | "server" | "plugin" | "error" | "qso" | "qso-segment"
    )
}

impl Vault {
    pub fn open(dir: &Path, root: &Root) -> Result<Self> {
        std::fs::create_dir_all(dir).map_err(|_| WRITE)?;
        let config = open_file(dir, CONFIG, root)?;
        let logs = open_file(dir, LOGS, root)?;
        config
            .execute_batch(
                "BEGIN;
            CREATE TABLE IF NOT EXISTS preferences(name TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS credentials(scope TEXT PRIMARY KEY, secret TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS imports(source TEXT PRIMARY KEY);
            COMMIT;",
            )
            .map_err(|_| WRITE)?;
        logs.execute_batch("BEGIN;
            CREATE TABLE IF NOT EXISTS history(kind TEXT NOT NULL,id TEXT NOT NULL,
              timestamp_ms INTEGER NOT NULL, session_id TEXT, data TEXT NOT NULL, PRIMARY KEY(kind,id));
            CREATE INDEX IF NOT EXISTS history_time ON history(timestamp_ms);
            CREATE INDEX IF NOT EXISTS history_kind_time ON history(kind,timestamp_ms DESC);
            CREATE INDEX IF NOT EXISTS history_session ON history(session_id) WHERE session_id IS NOT NULL;
            COMMIT;").map_err(|_|WRITE)?;
        Ok(Self { config, logs })
    }
    pub fn imported(&self) -> Result<bool> {
        self.config
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM imports WHERE source='webview-v1')",
                [],
                |r| r.get(0),
            )
            .map_err(|_| READ)
    }
    // Called only after all history batches commit. Retries never replace newer data.
    pub fn finish_import(&mut self, values: &Settings) -> Result<()> {
        if self.imported()? {
            return Ok(());
        }
        let tx = self.config.transaction().map_err(|_| WRITE)?;
        for (k, v) in values {
            update_setting(&tx, k, Some(v), true)?;
        }
        tx.execute("INSERT INTO imports VALUES('webview-v1')", [])
            .map_err(|_| WRITE)?;
        tx.commit().map_err(|_| WRITE)
    }
    pub fn settings(&self) -> Result<Settings> {
        let pairs = |table: &str| -> Result<Settings> {
            let mut stmt = self.config.prepare(table).map_err(|_| READ)?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|_| READ)?;
            rows.collect::<rusqlite::Result<Settings>>()
                .map_err(|_| READ)
        };
        let mut settings = pairs("SELECT name,value FROM settings")?;
        let prefs = pairs("SELECT name,value FROM preferences")?;
        let mut form = serde_json::Map::new();
        for (name, value) in prefs {
            form.insert(name, serde_json::from_str(&value).map_err(|_| READ)?);
        }
        settings.insert("wavepilot-app-full".into(), Value::Object(form).to_string());
        Ok(settings)
    }
    pub fn set(&mut self, key: &str, value: Option<&str>) -> Result<()> {
        let tx = self.config.transaction().map_err(|_| WRITE)?;
        update_setting(&tx, key, value, false)?;
        tx.commit().map_err(|_| WRITE)
    }
    pub fn secret(&self, scope: &str) -> Result<Option<String>> {
        self.config
            .query_row(
                "SELECT secret FROM credentials WHERE scope=?1",
                [scope],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| READ)
    }
    pub fn set_secret(&mut self, scope: &str, value: Option<&str>) -> Result<()> {
        if let Some(v) = value {
            if v.is_empty() {
                return Err(INVALID);
            }
            self.config
                .execute(
                    "INSERT INTO credentials VALUES(?1,?2)
                ON CONFLICT(scope) DO UPDATE SET secret=excluded.secret",
                    params![scope, v],
                )
                .map_err(|_| WRITE)?;
        } else {
            self.config
                .execute("DELETE FROM credentials WHERE scope=?1", [scope])
                .map_err(|_| WRITE)?;
        }
        Ok(())
    }
    pub fn write(&mut self, rows: &[Value], import: bool) -> Result<()> {
        if import && self.imported()? {
            return Ok(());
        }
        let tx = self.logs.transaction().map_err(|_| WRITE)?;
        {
            let mut stmt=tx.prepare(if import {
                "INSERT OR IGNORE INTO history(kind,id,timestamp_ms,session_id,data) VALUES(?1,?2,?3,?4,?5)"
            } else {
                "INSERT INTO history(kind,id,timestamp_ms,session_id,data) VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(kind,id) DO UPDATE SET timestamp_ms=excluded.timestamp_ms,session_id=excluded.session_id,data=excluded.data"
            }).map_err(|_|WRITE)?;
            for row in rows {
                let kind = row["kind"]
                    .as_str()
                    .filter(|k| kind_valid(k))
                    .ok_or(INVALID)?;
                let id = row["id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or(INVALID)?;
                let time = row["timestampMs"].as_i64().ok_or(INVALID)?;
                stmt.execute(params![
                    kind,
                    id,
                    time,
                    row["sessionId"].as_str(),
                    row.to_string()
                ])
                .map_err(|_| WRITE)?;
            }
        }
        tx.commit().map_err(|_| WRITE)
    }
    pub fn history(&self, kind: &str, offset: i64) -> Result<Vec<Value>> {
        if !kind_valid(kind) || offset < 0 {
            return Err(INVALID);
        }
        let mut stmt=self.logs.prepare("SELECT data FROM history WHERE kind=?1 ORDER BY timestamp_ms DESC,rowid DESC LIMIT 500 OFFSET ?2").map_err(|_|READ)?;
        let rows = stmt
            .query_map(params![kind, offset], |r| r.get::<_, String>(0))
            .map_err(|_| READ)?;
        rows.map(|row| serde_json::from_str(&row.map_err(|_| READ)?).map_err(|_| READ))
            .collect()
    }
    pub fn prune(&mut self, cutoff: i64) -> Result<usize> {
        self.logs
            .execute(
                "DELETE FROM history WHERE timestamp_ms > 0 AND timestamp_ms < ?1",
                [cutoff],
            )
            .map_err(|_| WRITE)
    }
}
