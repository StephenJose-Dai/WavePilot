use rusqlite::Connection;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
use wavepilot_vault::{new_root, Root, Settings, Vault, CONFIG, LOGS};

struct Fixture {
    dir: PathBuf,
    key: Root,
}
impl Fixture {
    fn new() -> Self {
        let key = new_root().unwrap();
        let mut random = [0; 8];
        random.copy_from_slice(&new_root().unwrap()[..8]);
        let dir =
            std::env::temp_dir().join(format!("wavepilot-test-{:x}", u64::from_ne_bytes(random)));
        fs::create_dir(&dir).unwrap();
        Self { dir, key }
    }
    fn open(&self) -> Vault {
        Vault::open(&self.dir, &self.key).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}
fn item(kind: &str, id: &str, time: i64) -> Value {
    json!({"kind":kind,"id":id,"timestampMs":time,"message":"sensitive-test-note","sessionId":"test-session"})
}

#[test]
fn files_encrypted_and_keys_separated() {
    let f = Fixture::new();
    {
        let mut db = f.open();
        db.set_secret("brandmeister", Some("sensitive-test-token"))
            .unwrap();
        db.write(&[item("system", "a", 200)], false).unwrap();
    }
    assert_eq!(fs::read_dir(&f.dir).unwrap().count(), 2);
    let contents = |file: &str| fs::read(f.dir.join(file)).unwrap();
    let before = [contents(CONFIG), contents(LOGS)];
    for (file, data) in [CONFIG, LOGS].into_iter().zip(before.iter()) {
        assert!(data.len() > 4096);
        assert!(!data.starts_with(b"SQLite format 3"));
        assert!(!String::from_utf8_lossy(data).contains("sensitive-test"));
        let no_key = Connection::open(f.dir.join(file)).unwrap();
        assert!(no_key
            .execute_batch("SELECT COUNT(*) FROM sqlite_master")
            .is_err());
    }
    assert!(Vault::open(&f.dir, &new_root().unwrap()).is_err());
    assert_eq!(before, [contents(CONFIG), contents(LOGS)]);
    fs::write(f.dir.join(LOGS), &before[0]).unwrap();
    assert!(Vault::open(&f.dir, &f.key).is_err());
    fs::write(f.dir.join(LOGS), &before[1]).unwrap();
    let db = f.open();
    assert_eq!(
        db.history("system", 0).unwrap()[0]["message"],
        "sensitive-test-note"
    );
    assert_eq!(
        db.secret("brandmeister").unwrap().as_deref(),
        Some("sensitive-test-token")
    );
}

#[test]
fn settings_and_secrets_crud_isolated_from_logs() {
    let f = Fixture::new();
    let mut db = f.open();
    let logs = fs::read(f.dir.join(LOGS)).unwrap();
    let key = "wavepilot-app-full";
    db.set(
        key,
        Some(r#"{"callsign":"T3STE","gpsLat":9,"bmApiKey":"drop-me","old":true}"#),
    )
    .unwrap();
    let prefs = db.settings().unwrap();
    assert!(!prefs[key].contains("gpsLat") && !prefs[key].contains("drop-me"));
    assert!(db.set(key, Some("{")).is_err());
    assert_eq!(db.settings().unwrap(), prefs);
    db.set(key, Some(r#"{"callsign":"CHANGED"}"#)).unwrap();
    db.set("wp-window-pinned", Some("1")).unwrap();
    db.set("wp-window-pinned", None).unwrap();
    for name in ["radioid", "brandmeister", "node-123"] {
        db.set_secret(name, Some("first")).unwrap();
        db.set_secret(name, Some("second' OR 1=1 --")).unwrap();
    }
    drop(db);
    let mut db = f.open();
    let prefs = db.settings().unwrap();
    assert!(!prefs.contains_key("wp-window-pinned"));
    assert_eq!(prefs[key], r#"{"callsign":"CHANGED"}"#);
    assert!(!format!("{prefs:?}").contains("second"));
    for name in ["radioid", "brandmeister", "node-123"] {
        assert_eq!(
            db.secret(name).unwrap().as_deref(),
            Some("second' OR 1=1 --")
        );
        db.set_secret(name, None).unwrap();
    }
    drop(db);
    let db = f.open();
    for name in ["radioid", "brandmeister", "node-123"] {
        assert!(db.secret(name).unwrap().is_none());
    }
    assert_eq!(logs, fs::read(f.dir.join(LOGS)).unwrap());
}

#[test]
fn interrupted_migration_is_atomic_and_idempotent() {
    let f = Fixture::new();
    let mut db = f.open();
    let record = item("system", "legacy", 123);
    assert!(db
        .write(&[record.clone(), json!({"invalid":true})], true)
        .is_err());
    assert!(db.history("system", 0).unwrap().is_empty());
    db.write(&[record.clone()], true).unwrap();
    let mut prefs = Settings::new();
    prefs.insert("wavepilot-app-full".into(), "[bad]".into());
    assert!(db.finish_import(&prefs).is_err());
    drop(db);
    let mut db = f.open();
    assert!(!db.imported().unwrap());
    db.write(&[record], true).unwrap();
    prefs.insert("wavepilot-app-full".into(), r#"{"callsign":"OLD"}"#.into());
    db.finish_import(&prefs).unwrap();
    db.set("wavepilot-app-full", Some(r#"{"callsign":"NEW"}"#))
        .unwrap();
    db.finish_import(&prefs).unwrap();
    assert!(db.imported().unwrap());
    assert!(db.settings().unwrap()["wavepilot-app-full"].contains("NEW"));
    assert_eq!(db.history("system", 0).unwrap().len(), 1);
    assert_eq!(db.prune(124).unwrap(), 1);
    db.write(&[item("system", "legacy", 123)], true).unwrap();
    assert!(db.history("system", 0).unwrap().is_empty());
}

#[test]
fn history_transaction_upsert_paging_and_retention() {
    let f = Fixture::new();
    let mut db = f.open();
    let config = fs::read(f.dir.join(CONFIG)).unwrap();
    for kind in ["system", "server", "plugin", "error", "qso", "qso-segment"] {
        db.write(&[item(kind, "a", 111), item(kind, "b", 222)], false)
            .unwrap();
        let mut revised = item(kind, "a", 111);
        revised["durationMs"] = json!(5000);
        db.write(&[revised], false).unwrap();
        let rows = db.history(kind, 0).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1]["durationMs"], 5000);
    }
    assert_eq!(db.prune(222).unwrap(), 6);
    let rows: Vec<_> = (0..505)
        .map(|i| item("system", &format!("page-{i}"), 1000 + i))
        .collect();
    db.write(&rows, false).unwrap();
    drop(db);
    let db = f.open();
    assert_eq!(db.history("system", 0).unwrap().len(), 500);
    assert_eq!(db.history("system", 500).unwrap().len(), 6);
    assert_eq!(db.history("qso-segment", 0).unwrap().len(), 1);
    assert_eq!(db.history("qso", 0).unwrap()[0]["id"], "b");
    assert_eq!(config, fs::read(f.dir.join(CONFIG)).unwrap());
}

#[test]
fn node_credentials_survive_restart_without_crossing_scopes() {
    let f = Fixture::new();
    let a = format!("node-{}", "a".repeat(64));
    let b = format!("node-{}", "b".repeat(64));
    f.open().set("wp-device-consent", Some("1")).unwrap();
    assert_eq!(f.open().settings().unwrap()["wp-device-consent"], "1");
    f.open().set_secret(&a, Some("old-node-secret")).unwrap();
    assert_eq!(f.open().secret(&a).unwrap().as_deref(), Some("old-node-secret"));
    assert!(f.open().secret(&b).unwrap().is_none());
    f.open().set_secret(&a, Some("new-node-secret")).unwrap();
    assert_eq!(f.open().secret(&a).unwrap().as_deref(), Some("new-node-secret"));
    assert!(!fs::read(f.dir.join(CONFIG)).unwrap().windows(11).any(|x| x == b"node-secret"));
    f.open().set_secret(&a, None).unwrap();
    assert!(f.open().secret(&a).unwrap().is_none());
}

#[test]
fn registered_area_overlay_survives_reopening_the_vault() {
    let f = Fixture::new();
    let key = "wp-registration-areas-v1";
    let value = r#"[["amap:old area","new area",[111,22]]]"#;
    f.open().set(key, Some(value)).unwrap();
    assert_eq!(f.open().settings().unwrap()[key], value);
    f.open().set(key, None).unwrap();
    assert!(!f.open().settings().unwrap().contains_key(key));
}
