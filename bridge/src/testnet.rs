// The other side of the test drivers, on this machine: a server, persons and their files, and what a hostile one does.
#![cfg_attr(not(test), allow(dead_code))]

use serde_json::{json, Value};
use std::collections::HashMap;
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
    /// `hello` is answered with `no: …`, so many times.
    pub no_hello: Option<(&'static str, u32)>,
    /// Said to whoever is signed in when the number changes.
    pub out: Option<(&'static str, u32)>,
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
    /// What others want, for whoever is signed in.
    wants: tokio::sync::broadcast::Sender<Value>,
    /// What whoever is signed in says of what he shares: files and folders.
    pub shares: Mutex<Vec<(u64, u64)>>,
    /// Of each file that others wanted: what came of it, whether that was its end, and the size that was said.
    pub given: Mutex<HashMap<u64, Given>>,
    /// Others take only so much of a file; more when this grows.
    pub takes: watch::Sender<usize>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Given {
    pub size: Option<u64>,
    pub bytes: Vec<u8>,
    pub ended: bool,
    pub no: Option<String>,
}

/// The servers of `shelf`: collections of films and books, a check value for each file, and any part of it at any time.
pub struct Shelves {
    pub addr: SocketAddr,
    pub files: Mutex<Vec<Shared>>,
    /// Every question, as it came.
    pub asked: Mutex<Vec<Vec<String>>>,
    /// So many reads are sent with their last byte changed.
    pub spoil: Mutex<u32>,
    /// Of each read only so much; it goes on when this grows.
    pub most: watch::Sender<usize>,
}

pub const FILMS: (&str, &str) = ("films.example.org", "/films/Example Film");
pub const BOOKS: (&str, &str) = ("books.example.org", "/books/Example Book");

impl Shelves {
    pub async fn start() -> Arc<Shelves> {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let all = Arc::new(Shelves {
            addr: l.local_addr().unwrap(),
            files: Mutex::default(),
            asked: Mutex::default(),
            spoil: Mutex::default(),
            most: watch::Sender::new(usize::MAX),
        });
        let me = all.clone();
        tokio::spawn(async move {
            while let Ok((s, _)) = l.accept().await {
                let me = me.clone();
                tokio::spawn(async move {
                    let _ = me.serve(BufReader::new(s)).await;
                });
            }
        });
        all
    }

    /// One film with its subtitles, and one book.
    pub fn fill(&self, film: usize) {
        let mut all = self.files.lock().unwrap();
        for ((source, folder), name, bytes) in [
            (FILMS, "Example Film.mkv", flac(film, 7)),
            (FILMS, "Example Film.srt", flac(500, 8)),
            (BOOKS, "Example Book.epub", flac(5000, 9)),
        ] {
            all.push(Shared {
                source: source.into(),
                folder: folder.into(),
                name: name.into(),
                bytes,
            });
        }
    }

    pub fn bytes(&self, name: &str) -> Vec<u8> {
        let all = self.files.lock().unwrap();
        all.iter().find(|f| f.name == name).unwrap().bytes.clone()
    }

    /// Where each read began.
    pub fn reads(&self) -> Vec<u64> {
        let all = self.asked.lock().unwrap();
        let reads = all.iter().filter(|a| a[0] == "read");
        reads.map(|a| a[4].parse().unwrap()).collect()
    }

    fn list(&self, source: &str, folder: &str) -> String {
        let (mut out, mut dirs) = (String::new(), Vec::new());
        let all = self.files.lock().unwrap();
        for f in all
            .iter()
            .filter(|f| source.is_empty() || f.source == source)
        {
            let at = (&f.source, &f.folder);
            if f.folder == folder {
                let sum = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &f.bytes);
                let (sum, size) = (crate::nearby::hex(sum.as_ref()), f.bytes.len());
                let row = format!("file\t{}\t{}\t{}\t{size}\t{sum}\n", at.0, at.1, f.name);
                out.push_str(&row);
            } else if folder.is_empty() && !dirs.contains(&at) {
                dirs.push(at);
                let n = all.iter().filter(|x| (&x.source, &x.folder) == at).count();
                out.push_str(&format!("folder\t{}\t{}\t{n}\n", at.0, at.1));
            }
        }
        match out.is_empty() {
            true => "gone\n".into(),
            false => out + "end\n",
        }
    }

    async fn serve(&self, mut s: BufReader<TcpStream>) -> std::io::Result<()> {
        let mut ask = String::new();
        s.read_line(&mut ask).await?;
        let ask: Vec<String> = ask
            .trim_end_matches('\n')
            .split('\t')
            .map(String::from)
            .collect();
        self.asked.lock().unwrap().push(ask.clone());
        let ask: Vec<&str> = ask.iter().map(String::as_str).collect();
        let s = s.get_mut();
        match ask[..] {
            ["hello"] => s.write_all(b"shelf\t1\n").await,
            ["list", source, folder] => s.write_all(self.list(source, folder).as_bytes()).await,
            ["read", source, folder, name, at] => {
                let same =
                    |f: &&Shared| (&*f.source, &*f.folder, &*f.name) == (source, folder, name);
                let f = self.files.lock().unwrap().iter().find(same).cloned();
                let Some(mut f) = f else {
                    return s.write_all(b"gone\n").await;
                };
                s.write_all(format!("{}\n", f.bytes.len()).as_bytes())
                    .await?;
                {
                    let mut n = self.spoil.lock().unwrap();
                    if *n > 0 {
                        *n -= 1;
                        *f.bytes.last_mut().unwrap() ^= 1;
                    }
                }
                let from = at.parse().unwrap_or(0).min(f.bytes.len());
                let part = &f.bytes[from..];
                let (mut most, mut sent) = (self.most.subscribe(), 0);
                while sent < part.len() {
                    let to = (*most.borrow_and_update()).min(part.len());
                    if to > sent {
                        s.write_all(&part[sent..to]).await?;
                        sent = to;
                        continue;
                    }
                    tokio::select! {
                        _ = most.changed() => {}
                        // the other side went
                        _ = tokio::io::AsyncReadExt::read_u8(s) => break,
                    }
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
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
            wants: tokio::sync::broadcast::Sender::new(1024),
            shares: Mutex::default(),
            given: Mutex::default(),
            takes: watch::Sender::new(usize::MAX),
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

    /// Somebody wants something of whoever is signed in. -> the id under which it is answered
    pub fn want(&self, mut what: Value) -> u64 {
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        what["id"] = json!(id);
        let _ = self.wants.send(what);
        id
    }

    pub fn wants_file(&self, who: &str, name: &str, at: u64) -> u64 {
        self.want(json!({ "want": "file", "who": who, "name": name, "at": at }))
    }

    pub fn given(&self, id: u64) -> Given {
        self.given
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .unwrap_or_default()
    }

    /// What was answered under this id, the last of these.
    pub fn answer(&self, id: u64, what: &str) -> Option<Value> {
        let all = self.asked.lock().unwrap();
        let mut all = all.iter().rev();
        all.find(|v| v["id"] == id && v["do"] == what).cloned()
    }

    /// A file that whoever is signed in sends.
    async fn take(&self, s: &mut BufReader<TcpStream>, id: u64) -> std::io::Result<()> {
        use tokio::io::AsyncReadExt;
        let set = |f: &dyn Fn(&mut Given)| f(self.given.lock().unwrap().entry(id).or_default());
        set(&|_| {});
        let mut says = String::new();
        s.read_line(&mut says).await?;
        let says: Value = serde_json::from_str(&says).unwrap_or_default();
        set(&|g| {
            g.size = says["size"].as_u64();
            g.no = says["why"].as_str().map(str::to_string);
        });
        let (mut takes, mut b) = (self.takes.subscribe(), vec![0; 16 * 1024]);
        loop {
            let here = self.given(id).bytes.len();
            let most = (*takes.borrow_and_update())
                .saturating_sub(here)
                .min(b.len());
            if most == 0 {
                // it is seen here too when the other side goes
                tokio::select! {
                    _ = takes.changed() => {}
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                }
                continue;
            }
            let n = s.read(&mut b[..most]).await?;
            if n == 0 {
                set(&|g| g.ended = true);
                return Ok(());
            }
            set(&|g| g.bytes.extend(&b[..n]));
        }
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
            if let Some((no, n)) = now.no_hello.filter(|x| x.1 > 0) {
                self.script(|s| s.no_hello = Some((no, n - 1)));
                return line(&mut s, json!({ "no": no })).await;
            }
            line(&mut s, json!({ "me": ask["user"], "seen": "203.0.113.9" })).await?;
            // until the other side goes, or is sent away
            let (was, mut wants) = (now.out, self.wants.subscribe());
            let mut said = Vec::new();
            loop {
                let out = async {
                    let x = says.wait_for(|x| x.out != was && x.out.is_some()).await;
                    x.ok().and_then(|x| x.out).map(|x| x.0)
                };
                tokio::select! {
                    n = s.read_until(b'\n', &mut said) => {
                        if n? == 0 {
                            return Ok(());
                        }
                        let v: Value = serde_json::from_slice(&said).unwrap_or_default();
                        let n = |k: &str| v[k].as_u64().unwrap_or(u64::MAX);
                        self.shares.lock().unwrap().push((n("files"), n("folders")));
                        said.clear();
                    }
                    w = wants.recv() => {
                        if let Ok(w) = w {
                            line(&mut s, w).await?;
                        }
                    }
                    out = out => return line(&mut s, json!({ "no": out })).await,
                }
            }
        }
        if matches!(what, "found" | "place" | "no") {
            return Ok(());
        }
        if what == "give" {
            return self.take(&mut s, ask["id"].as_u64().unwrap_or(0)).await;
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
                let at = format!("{} {}", f.folder, f.name).to_lowercase();
                words.split(' ').all(|w| at.contains(w))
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

/// A gate that nothing was asked of: straight out.
#[cfg(test)]
pub fn open_gate() -> crate::egress::Gate {
    crate::egress::Gate::direct(&Default::default())
}

/// One behind the proxy at this address of this computer, which was just found good.
#[cfg(test)]
pub fn gate_behind(proxy: SocketAddr) -> crate::egress::Gate {
    crate::egress::Gate::behind(proxy, None, &Default::default())
}
