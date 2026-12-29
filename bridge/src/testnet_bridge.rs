// A whole bridge around the layer, asked through its own router and guard, for the tests of a driver. It listens nowhere.

use crate::egress::Gate;
use crate::net::Net;
use crate::paths::Dirs;
use crate::App;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, Request};
use serde_json::Value;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use tower::ServiceExt;

pub struct Bridge {
    pub app: Arc<App>,
    beat: tokio::task::JoinHandle<()>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.beat.abort();
    }
}

pub struct Answer {
    pub code: u16,
    pub body: Vec<u8>,
}

impl Answer {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    /// The code and the fixed word.
    pub fn no(&self) -> (u16, String) {
        let word = self.json()["error"].as_str().map(str::to_string);
        let text = || String::from_utf8_lossy(&self.body).into_owned();
        (self.code, word.unwrap_or_else(text))
    }
}

impl Bridge {
    pub async fn new(dir: &Path, gate: Gate, net: impl FnOnce(&Gate, &Dirs) -> Arc<Net>) -> Bridge {
        let mut app = crate::store::test_support::test_app(dir, u64::MAX).await;
        let a = Arc::get_mut(&mut app).unwrap();
        a.token = "test-token".into();
        std::fs::create_dir_all(&a.store.dirs.data).unwrap();
        a.net = net(&gate, &a.store.dirs);
        a.gate = gate;
        let beat = tokio::spawn(crate::net::api::run(app.clone()));
        Bridge { app, beat }
    }

    pub async fn ask(&self, method: &str, path: &str, body: &str) -> Answer {
        self.range(method, path, body, None).await
    }

    pub async fn range(&self, method: &str, path: &str, body: &str, range: Option<&str>) -> Answer {
        let peer: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        let mut req = Request::builder()
            .method(method)
            .uri(format!("/{}{path}", self.app.token))
            .header(header::HOST, format!("127.0.0.1:{}", self.app.port))
            .extension(ConnectInfo(peer));
        if let Some(r) = range {
            req = req.header(header::RANGE, r);
        }
        let req = req.body(Body::from(body.to_string())).unwrap();
        let r = crate::api::router(self.app.clone()).oneshot(req).await;
        let r = r.unwrap();
        let code = r.status().as_u16();
        let body = axum::body::to_bytes(r.into_body(), 64 << 20).await;
        let body = body.unwrap().to_vec();
        Answer { code, body }
    }
}
