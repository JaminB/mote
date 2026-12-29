// The other side of the test drivers, on this machine: a server, persons and their files, and what a hostile one does.
#![cfg_attr(not(test), allow(dead_code))]

use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

#[derive(Clone)]
pub struct Shared {
    pub source: String,
    pub folder: String,
    pub name: String,
    pub bytes: Vec<u8>,
}

/// How it answers. Changed in the middle of a test.
#[derive(Clone, Default)]
pub struct Script {
    /// The only password that is taken.
    pub pass: Option<String>,
    /// Lines sent in place of its own answer to `search` or `list`.
    pub rows: Option<Vec<Value>>,
    pub never_answers: bool,
    /// `get` is answered with `no: …`.
    pub no: Option<&'static str>,
    /// `get` waits in line at this place while it is set.
    pub queued: Option<u32>,
    /// A file is sent up to here, and goes on when this grows.
    pub until: Option<usize>,
    /// …or breaks off here.
    pub breaks: Option<usize>,
    /// Said in place of the true size.
    pub size: Option<u64>,
    /// Sent after the file.
    pub more: usize,
    /// The file is sent with its first byte changed.
    pub spoil: bool,
}

pub struct Fake {
    pub addr: SocketAddr,
    pub files: Mutex<Vec<Shared>>,
    script: watch::Sender<Script>,
    /// Every question, as it came.
    pub asked: Mutex<Vec<Value>>,
}

/// A small sound file as far as its first bytes go; each its own.
pub fn flac(len: usize, seed: u8) -> Vec<u8> {
    let body = (0..len).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed));
    b"fLaC".iter().copied().chain(body).take(len).collect()
}

impl Fake {
    pub async fn start() -> Arc<Fake> {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let fake = Arc::new(Fake {
            addr: l.local_addr().unwrap(),
            files: Mutex::default(),
            script: watch::Sender::new(Script::default()),
            asked: Mutex::default(),
        });
        let f = fake.clone();
        tokio::spawn(async move {
            while let Ok((s, _)) = l.accept().await {
                let f = f.clone();
                tokio::spawn(async move {
                    let _ = f.serve(s).await;
                });
            }
        });
        fake
    }

    pub fn share(&self, source: &str, folder: &str, name: &str, bytes: Vec<u8>) {
        let (source, folder, name) = (source.into(), folder.into(), name.into());
        self.files.lock().unwrap().push(Shared {
            source,
            folder,
            name,
            bytes,
        });
    }

    pub fn script(&self, change: impl FnOnce(&mut Script)) {
        self.script.send_modify(change);
    }

    pub fn count(&self, what: &str) -> usize {
        self.asked
            .lock()
            .unwrap()
            .iter()
            .filter(|v| v["do"] == what)
            .count()
    }

    pub fn row(f: &Shared) -> Value {
        json!({ "source": f.source, "folder": f.folder, "name": f.name, "size": f.bytes.len(), "free": true, "speed": 1000, "queue": 0, "seconds": 10, "bitrate": 900 })
    }

    async fn serve(&self, s: TcpStream) -> std::io::Result<()> {
        let mut s = BufReader::new(s);
        let mut ask = String::new();
        s.read_line(&mut ask).await?;
        let ask: Value = serde_json::from_str(&ask).unwrap_or_default();
        self.asked.lock().unwrap().push(ask.clone());
        let mut says = self.script.subscribe();
        let now = says.borrow().clone();
        if now.never_answers {
            std::future::pending::<()>().await;
        }
        let what = ask["do"].as_str().unwrap_or("");
        if what == "hello" {
            if now.pass.is_some_and(|p| ask["pass"] != p) {
                return line(&mut s, json!({ "no": "refused" })).await;
            }
            line(&mut s, json!({ "me": ask["user"], "seen": "203.0.113.9" })).await?;
            // until the other side goes
            let mut end = String::new();
            s.read_line(&mut end).await?;
            return Ok(());
        }
        if what == "get" {
            return self.send(&mut s, &ask, &mut says).await;
        }
        if let Some(rows) = now.rows {
            for r in rows {
                line(&mut s, r).await?;
            }
            return Ok(());
        }
        let all = self.files.lock().unwrap().clone();
        if what == "search" {
            let words = ask["text"].as_str().unwrap_or("").to_lowercase();
            for f in all.iter().filter(|f| {
                format!("{} {}", f.folder, f.name)
                    .to_lowercase()
                    .contains(&words)
            }) {
                line(&mut s, Fake::row(f)).await?;
            }
            return Ok(());
        }
        let mine = all.iter().filter(|f| ask["source"] == f.source);
        let mut dirs: Vec<String> = Vec::new();
        for f in mine {
            if ask["folder"] == f.folder {
                line(&mut s, Fake::row(f)).await?;
            } else if ask["folder"].is_null() && !dirs.contains(&f.folder) {
                dirs.push(f.folder.clone());
                let n = all
                    .iter()
                    .filter(|x| x.source == f.source && x.folder == f.folder)
                    .count();
                line(
                    &mut s,
                    json!({ "source": f.source, "dir": f.folder, "files": n }),
                )
                .await?;
            }
        }
        Ok(())
    }

    async fn send(
        &self,
        s: &mut BufReader<TcpStream>,
        ask: &Value,
        says: &mut watch::Receiver<Script>,
    ) -> std::io::Result<()> {
        let first = says.borrow().clone();
        if let Some(no) = first.no {
            return line(s, json!({ "no": no })).await;
        }
        if let Some(n) = first.queued {
            line(s, json!({ "queued": n })).await?;
        }
        let _ = says.wait_for(|x| x.queued.is_none()).await.map(drop);
        let f = {
            let all = self.files.lock().unwrap();
            let same = |f: &&Shared| {
                ask["source"] == f.source && ask["folder"] == f.folder && ask["name"] == f.name
            };
            all.iter().find(same).cloned()
        };
        let Some(mut f) = f else {
            return line(s, json!({ "no": "gone" })).await;
        };
        let now = says.borrow().clone();
        if now.spoil {
            f.bytes[0] ^= 1;
        }
        line(
            s,
            json!({ "size": now.size.unwrap_or(f.bytes.len() as u64) }),
        )
        .await?;
        f.bytes.extend(vec![0; now.more]);
        let mut at = ask["at"].as_u64().unwrap_or(0) as usize;
        while at < f.bytes.len() {
            let x = says.borrow_and_update().clone();
            if x.breaks.is_some_and(|b| at >= b) {
                return Ok(());
            }
            let most = x
                .until
                .or(x.breaks)
                .unwrap_or(usize::MAX)
                .min(f.bytes.len());
            if at >= most {
                // told to go on, or the other side went
                let _ = tokio::time::timeout(Duration::from_secs(20), says.changed()).await;
                continue;
            }
            let to = most.min(at + 16 * 1024);
            s.get_mut().write_all(&f.bytes[at..to]).await?;
            at = to;
        }
        s.get_mut().flush().await?;
        s.get_mut().shutdown().await
    }
}

async fn line(s: &mut BufReader<TcpStream>, v: Value) -> std::io::Result<()> {
    s.get_mut().write_all(format!("{v}\n").as_bytes()).await
}
