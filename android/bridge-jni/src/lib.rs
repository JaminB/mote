//! What Mote's Android app calls (`object NativeBridge` in `watch.mote.bridge`): `mote_bridge::host` and nothing
//! else. The texts and the rules are `bridge/src/host.rs`'s. A panic never reaches Java: it is caught here and
//! told as any failure. `null` comes back only when Java cannot make the text, with no memory left for it.

use jni::{
    errors::{LogErrorAndDefault, Result},
    objects::{JObject, JString},
    sys::jlong,
    Env, EnvUnowned,
};
use mote_bridge::host::{self, Host};
use std::panic::{catch_unwind, AssertUnwindSafe};

// The bridge's release profile is "abort", which would end the app with the bridge.
#[cfg(all(target_os = "android", panic = "abort"))]
compile_error!("build this with CARGO_PROFILE_RELEASE_PANIC=unwind");

/// One bridge per process.
static HOST: Host = Host::new();

fn answer<'l>(
    mut env: EnvUnowned<'l>,
    of: impl FnOnce(&mut Env<'l>) -> Result<String>,
) -> JString<'l> {
    env.with_env(|env| {
        let text = match catch_unwind(AssertUnwindSafe(|| of(env))) {
            Ok(Ok(text)) => text,
            // only `start` reads something: its configuration was null, or no text
            Ok(Err(_)) => host::no_config(),
            Err(_) => host::broken(),
        };
        JString::from_str(env, text)
    })
    .resolve::<LogErrorAndDefault>()
}

#[no_mangle]
pub extern "system" fn Java_watch_mote_bridge_NativeBridge_start<'l>(
    env: EnvUnowned<'l>,
    _this: JObject<'l>,
    config: JString<'l>,
) -> JString<'l> {
    answer(env, |env| Ok(HOST.start(&config.try_to_string(env)?)))
}

#[no_mangle]
pub extern "system" fn Java_watch_mote_bridge_NativeBridge_stop<'l>(
    env: EnvUnowned<'l>,
    _this: JObject<'l>,
) -> JString<'l> {
    answer(env, |_| Ok(HOST.stop()))
}

#[no_mangle]
pub extern "system" fn Java_watch_mote_bridge_NativeBridge_status<'l>(
    env: EnvUnowned<'l>,
    _this: JObject<'l>,
) -> JString<'l> {
    answer(env, |_| Ok(HOST.status()))
}

#[no_mangle]
pub extern "system" fn Java_watch_mote_bridge_NativeBridge_waitForChange<'l>(
    env: EnvUnowned<'l>,
    _this: JObject<'l>,
    seq: jlong,
) -> JString<'l> {
    answer(env, move |_| Ok(HOST.wait_for_change(seq)))
}
