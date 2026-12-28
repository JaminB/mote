//! In the place of `update.rs` in Mote's Android app (built without the feature `self-update`): nothing that looks for,
//! fetches or installs a bridge is in that library. A new bridge comes with a new app, and Google Play forbids an app such
//! code even when it is never called. `scripts/no-updater.mjs` looks for it in the built library.

use serde_json::{json, Value};

/// There is never a run, so there is nothing to keep.
#[derive(Clone, Debug, Default)]
pub struct Status;

impl Status {
    /// What `update.rs` says while nothing runs: a page reads the same fields (bridge/API.md).
    pub fn to_json(&self, can: Result<(), &'static str>) -> Value {
        json!({
            "can": can.is_ok(),
            "why": can.err(),
            "phase": "idle",
            "found": null,
            "result": null,
            "error": null,
            "received": 0,
            "total": 0,
        })
    }
}
