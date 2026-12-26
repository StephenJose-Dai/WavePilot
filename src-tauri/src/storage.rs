use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::Manager;
use wavepilot_vault::{Result as DbResult, Root, Settings, Vault, CONFIG, LOGS};

static STORE: Mutex<Option<Vault>> = Mutex::new(None);
const LOCKED: &str = "无法解锁数据库，请检查系统凭据和当前用户。原有文件会保留。";
const BUSY: &str = "加密数据库尚未打开";

#[cfg(not(target_os = "android"))]
fn root(existing: bool) -> DbResult<Root> {
    let entry = keyring::Entry::new("club.daishenghui.wavepilot", "sqlcipher-master-v1")
        .map_err(|_| LOCKED)?;
    let mut bytes = match entry.get_secret() {
        Ok(v) => v,
        Err(keyring::Error::NoEntry) if !existing => {
            let generated = wavepilot_vault::new_root()?;
            entry.set_secret(generated.as_ref()).map_err(|_| LOCKED)?;
            // Verify a round trip before creating either database.
            let check = entry.get_secret().map_err(|_| LOCKED)?;
            if check != generated.as_ref() {
                return Err(LOCKED);
            }
            check
        }
        _ => return Err(LOCKED),
    };
    if bytes.len() != 32 {
        return Err(LOCKED);
    }
    let mut key = Root::new([0; 32]);
    key.copy_from_slice(&bytes);
    bytes.fill(0);
    Ok(key)
}

#[cfg(target_os = "android")]
fn root(existing: bool) -> DbResult<Root> {
    use jni::{
        objects::{JByteArray, JObject, JValue as J},
        JNIEnv, JavaVM,
    };
    fn derive(env: &mut JNIEnv, existing: bool) -> jni::errors::Result<Option<Root>> {
        let provider = env.new_string("AndroidKeyStore")?;
        let name = env.new_string("club.daishenghui.wavepilot.vault.v1")?;
        let alg = env.new_string("HmacSHA256")?;
        let store = env
            .call_static_method(
                "java/security/KeyStore",
                "getInstance",
                "(Ljava/lang/String;)Ljava/security/KeyStore;",
                &[J::Object(&provider)],
            )?
            .l()?;
        let null = JObject::null();
        env.call_method(
            &store,
            "load",
            "(Ljava/io/InputStream;[C)V",
            &[J::Object(&null), J::Object(&null)],
        )?;
        if !env
            .call_method(
                &store,
                "containsAlias",
                "(Ljava/lang/String;)Z",
                &[J::Object(&name)],
            )?
            .z()?
        {
            if existing {
                return Ok(None);
            }
            // Android Keystore keeps the signing key non-exportable. PURPOSE_SIGN = 4.
            let generator = env
                .call_static_method(
                    "javax/crypto/KeyGenerator",
                    "getInstance",
                    "(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;",
                    &[J::Object(&alg), J::Object(&provider)],
                )?
                .l()?;
            let builder = env.new_object(
                "android/security/keystore/KeyGenParameterSpec$Builder",
                "(Ljava/lang/String;I)V",
                &[J::Object(&name), J::Int(4)],
            )?;
            let digest = env.new_string("SHA-256")?;
            let digests = env.new_object_array(1, "java/lang/String", &digest)?;
            env.call_method(
                &builder,
                "setDigests",
                "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;",
                &[J::Object(&digests)],
            )?;
            let spec = env
                .call_method(
                    &builder,
                    "build",
                    "()Landroid/security/keystore/KeyGenParameterSpec;",
                    &[],
                )?
                .l()?;
            env.call_method(
                &generator,
                "init",
                "(Ljava/security/spec/AlgorithmParameterSpec;)V",
                &[J::Object(&spec)],
            )?;
            env.call_method(&generator, "generateKey", "()Ljavax/crypto/SecretKey;", &[])?;
        }
        let key = env
            .call_method(
                &store,
                "getKey",
                "(Ljava/lang/String;[C)Ljava/security/Key;",
                &[J::Object(&name), J::Object(&null)],
            )?
            .l()?;
        let mac = env
            .call_static_method(
                "javax/crypto/Mac",
                "getInstance",
                "(Ljava/lang/String;)Ljavax/crypto/Mac;",
                &[J::Object(&alg)],
            )?
            .l()?;
        env.call_method(&mac, "init", "(Ljava/security/Key;)V", &[J::Object(&key)])?;
        let label = env.byte_array_from_slice(b"WavePilot SQLCipher master v1")?;
        let bytes = JByteArray::from(
            env.call_method(&mac, "doFinal", "([B)[B", &[J::Object(&label)])?
                .l()?,
        );
        let mut value = env.convert_byte_array(bytes)?;
        if value.len() != 32 {
            return Ok(None);
        }
        let mut root = Root::new([0; 32]);
        root.copy_from_slice(&value);
        value.fill(0);
        Ok(Some(root))
    }
    // TAO initializes the process JavaVM before invoking Tauri commands.
    let vm = unsafe { JavaVM::from_raw(ndk_context::android_context().vm().cast()) }
        .map_err(|_| LOCKED)?;
    let mut env = vm.attach_current_thread().map_err(|_| LOCKED)?;
    let result = env.with_local_frame(48, |env| derive(env, existing));
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
    result.map_err(|_| LOCKED)?.ok_or(LOCKED)
}

pub fn with_db<T>(work: impl FnOnce(&mut Vault) -> DbResult<T>) -> DbResult<T> {
    let mut locked = STORE.lock().map_err(|_| BUSY)?;
    work(locked.as_mut().ok_or(BUSY)?)
}

async fn worker<T: Send + 'static>(
    work: impl FnOnce(&mut Vault) -> DbResult<T> + Send + 'static,
) -> DbResult<T> {
    tauri::async_runtime::spawn_blocking(move || with_db(work))
        .await
        .map_err(|_| BUSY)?
}

fn snapshot(db: &Vault) -> DbResult<Value> {
    Ok(json!({"settings":db.settings()?,"imported":db.imported()?,
        "credentials":{"radioid":db.secret("radioid")?.is_some(),"brandmeister":db.secret("brandmeister")?.is_some(),"proxy":db.secret("proxy")?.is_some()}}))
}

#[tauri::command]
pub async fn vault_open(app: tauri::AppHandle) -> DbResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = STORE.lock().map_err(|_| BUSY)?;
        if store.is_none() {
            let dir = app
                .path()
                .app_local_data_dir()
                .map_err(|_| BUSY)?
                .join("Data");
            #[cfg(desktop)]
            {
                let base = app.path().local_data_dir().map_err(|_| BUSY)?;
                let mut candidates = vec![base.join(&app.config().identifier).join("Data")];
                if cfg!(windows) {
                    candidates.insert(0, base.join("roc.tw").join(".wavepilot").join("Data"));
                }
                for legacy in candidates {
                    if legacy != dir
                        && legacy.try_exists().map_err(|_| LOCKED)?
                        && !dir.try_exists().map_err(|_| LOCKED)?
                    {
                        std::fs::create_dir_all(dir.parent().ok_or(BUSY)?).map_err(|_| BUSY)?;
                        std::fs::rename(&legacy, &dir).map_err(|_| LOCKED)?;
                        break;
                    }
                }
            }
            let existing = dir.join(CONFIG).try_exists().map_err(|_| LOCKED)?
                || dir.join(LOGS).try_exists().map_err(|_| LOCKED)?;
            let key = root(existing)?;
            *store = Some(Vault::open(&dir, &key)?);
        }
        snapshot(store.as_ref().ok_or(BUSY)?)
    })
    .await
    .map_err(|_| BUSY)?
}

#[tauri::command]
pub async fn vault_finish_import(settings: Settings) -> DbResult<Value> {
    worker(move |db| {
        db.finish_import(&settings)?;
        snapshot(db)
    })
    .await
}

#[tauri::command]
pub async fn vault_setting(key: String, value: Option<String>) -> DbResult<()> {
    worker(move |db| db.set(&key, value.as_deref())).await
}

#[tauri::command]
pub async fn vault_credential(service: String, value: Option<String>) -> DbResult<()> {
    if !matches!(service.as_str(), "radioid" | "brandmeister" | "proxy") {
        return Err("未知服务");
    }
    if let Some(v) = &value {
        if v.trim().is_empty() || v.len() > 16384 || v.chars().any(|c| c.is_control()) {
            return Err("密钥格式无效");
        }
    }
    worker(move |db| db.set_secret(&service, value.as_deref().map(str::trim))).await
}

pub async fn credential(service: &'static str) -> Result<Option<String>, String> {
    worker(move |db| db.secret(service))
        .await
        .map_err(str::to_owned)
}

#[tauri::command]
pub async fn vault_history_write(rows: Vec<Value>, legacy: bool) -> DbResult<()> {
    worker(move |db| db.write(&rows, legacy)).await
}
#[tauri::command]
pub async fn vault_history_list(kind: String, offset: i64) -> DbResult<Vec<Value>> {
    worker(move |db| db.history(&kind, offset)).await
}
#[tauri::command]
pub async fn vault_prune(cutoff: i64) -> DbResult<usize> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| BUSY)?
        .as_millis() as i64;
    if cutoff > now - 730 * 86400000 {
        return Err("保留期限不得少于两年");
    }
    worker(move |db| db.prune(cutoff)).await
}
