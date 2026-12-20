// The WebView may stop running JS while the screen is locked. Feed the service
// directly from the radio thread. Resolve the application class once per link.
use jni::{
    objects::{GlobalRef, JObject, JValue},
    JavaVM,
};
use serde_json::Value;
pub struct Speaker {
    vm: JavaVM,
    service: GlobalRef,
}
impl Speaker {
    pub fn open(package: &str) -> Option<Self> {
        let ctx = ndk_context::android_context();
        let vm = unsafe { JavaVM::from_raw(ctx.vm().cast()) }.ok()?;
        let service = {
            let mut env = vm.attach_current_thread().ok()?;
            let application =
                std::mem::ManuallyDrop::new(unsafe { JObject::from_raw(ctx.context().cast()) });
            let result = env.with_local_frame(8, |e| -> jni::errors::Result<GlobalRef> {
                let loader = e
                    .call_method(
                        &*application,
                        "getClassLoader",
                        "()Ljava/lang/ClassLoader;",
                        &[],
                    )?
                    .l()?;
                let name = e.new_string(format!("{package}.WavePilotRadioService"))?;
                let cls = e
                    .call_method(
                        loader,
                        "loadClass",
                        "(Ljava/lang/String;)Ljava/lang/Class;",
                        &[JValue::Object(name.as_ref())],
                    )?
                    .l()?;
                e.new_global_ref(cls)
            });
            if result.is_err() {
                let _ = env.exception_clear();
            }
            result.ok()?
        };
        Some(Self { vm, service })
    }
    pub fn play(&self, data: &Value) -> bool {
        let Some(samples) = data["samples"].as_array().filter(|s| s.len() == 480) else {
            return false;
        };
        let mut pcm = [0i16; 480];
        for (v, s) in pcm.iter_mut().zip(samples) {
            *v = s.as_i64().unwrap_or(0) as i16;
        }
        let Ok(mut env) = self.vm.attach_current_thread_permanently() else {
            return false;
        };
        let result = env.with_local_frame(8, |e| -> jni::errors::Result<bool> {
            let arr = e.new_short_array(480)?;
            e.set_short_array_region(&arr, 0, &pcm)?;
            e.call_static_method(
                &self.service,
                "playRadioBackground",
                "([S)Z",
                &[JValue::Object(arr.as_ref())],
            )?
            .z()
        });
        if result.is_err() {
            let _ = env.exception_clear();
        }
        result.unwrap_or(false)
    }
}
