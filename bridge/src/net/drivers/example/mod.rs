// An invented network, for tests: persons who hold lists, an account that its first sign-in makes, a line at each source, and files that
// arrive from their start only. One JSON object a line; its server and its persons are all `testnet.rs`, on this machine.

use crate::egress::Dest;
use crate::net::driver::*;
use crate::net::facts::*;
use crate::net::link::{escape, unescape, Linked};
use crate::net::rules::{name_ok, Audio};
use crate::net::send::{Deny, Shelf, Taker};
use crate::net::Remote;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::task::JoinSet;

const FACTS: Facts = Facts {
    id: "example",
    name: "Example",
    rules: Some("https://rules.example.org/"),
    foreign: true,
    can: &[Can::Search, Can::Browse, Can::Share],
    kinds: &[Kind::Music],
    shares: &[Kind::Music],
    sources: Sources::Persons,
    account: AccountKind::UserPass,
    first_sign_in_makes_account: true,
    makes_name: false,
    password_reset: false,
    one_place: true,
    one_answer: true,
    lists: true,
    name_form: Some(NameForm {
        min: 1,
        max: 30,
        chars: Chars::Ascii,
    }),
    unused_name_days: Some(30),
    made_up_names: MadeUp::Unsaid,
    new_each_start: true,
    clear_login: true,
    clear_data: true,
    checks: false,
    line: true,
    ordered: true,
    list_seen: true,
    sharers_first: true,
    seen: Seen {
        operator: &["name", "password", "address", "searches"],
        others: &["name", "presence", "address", "searches", "list"],
    },
    limits: Limits {
        searches_a_minute: None,
        collect: Some(10),
        sign_ins_a_day: None,
        same_address: None,
    },
    link: Some(LinkFacts {
        scheme: "example",
        says: Says::Where,
    }),
    hosts: &["server.example.org"],
    talk: TalkFacts {
        direct: false,
        rooms: false,
    },
    profile: false,
    messages: false,
};

static PLAIN: Facts = FACTS;
/// The same network, but nobody is asked to sign in.
#[cfg(test)]
static MAKES_NAME: Facts = Facts {
    makes_name: true,
    ..FACTS
};

/// The most of one line that is held.
const LINE: usize = 64 * 1024;
/// What others want from here at once; the server that passes more on is not listened to.
const WANTS: usize = 256;

pub struct Example {
    facts: &'static Facts,
    server: SocketAddr,
    gate: Mutex<Option<NetGate>>,
    shelf: Mutex<Option<Shelf>>,
    /// Nothing is to be searched for there now that nobody pressed for.
    #[cfg(test)]
    pub rests: std::sync::atomic::AtomicBool,
}

type Lines = BufReader<Link>;

async fn line(r: &mut Lines) -> Result<Option<Value>, NetErr> {
    line_into(r, &mut Vec::new()).await
}

/// What of the line is here already stands in `b`, also when this is dropped.
async fn line_into(r: &mut Lines, b: &mut Vec<u8>) -> Result<Option<Value>, NetErr> {
    let most = (LINE + 1 - b.len().min(LINE)) as u64;
    r.take(most).read_until(b'\n', b).await?;
    if b.is_empty() {
        return Ok(None);
    }
    if b.len() > LINE {
        return Err(NetErr::Protocol);
    }
    let v = serde_json::from_slice(b).map_err(|_| NetErr::Protocol);
    b.clear();
    v
}

async fn write(link: &mut Link, what: Value) -> Result<(), NetErr> {
    link.write_all(format!("{what}\n").as_bytes()).await?;
    Ok(link.flush().await?)
}

/// Somebody wants something from here, as the server passes it on. He is called back over a link of its own.
struct Want {
    shelf: Shelf,
    gate: NetGate,
    to: SocketAddr,
    what: Value,
}

impl Want {
    fn word(&self, k: &str) -> String {
        self.what[k].as_str().unwrap_or("").into()
    }

    fn taker(&self) -> Taker {
        Taker {
            name: self.word("who"),
            ip: self.word("from").parse().ok(),
            first: self.what["first"] == true,
        }
    }

    async fn dial(&self) -> Result<Link, NetErr> {
        let to = Dest::Here(self.to);
        self.gate.asker(&self.word("who"), &to).await
    }

    async fn call(&self, what: Value) -> Result<Link, NetErr> {
        let mut link = self.dial().await?;
        write(&mut link, what).await?;
        Ok(link)
    }

    async fn answer(self) -> Result<(), NetErr> {
        let id = &self.what["id"];
        if self.what["want"] == "file" {
            return self.file(id).await;
        }
        let search = self.what["want"] == "search";
        let found = match self.what["want"].as_str() {
            Some("search") => {
                let never = ["example-never".to_string()];
                self.shelf.find(&self.word("text"), &never).await
            }
            Some("list") => {
                let folder = self.what["folder"].as_str().map(str::as_bytes);
                match self.shelf.list(&self.taker(), folder).await {
                    Ok(found) => found,
                    // he may ask again
                    Err(_) => return Ok(()),
                }
            }
            _ => return Err(NetErr::Protocol),
        };
        // nobody is called for nothing, but a list may be empty
        if found.is_empty() && search {
            return Ok(());
        }
        let mut link = self.dial().await?;
        // only now: the owner may have taken something back while the link was made
        let rows = found.now().await;
        if rows.is_empty() && search {
            return Ok(());
        }
        let rows: Vec<Value> = rows.iter().map(|o| json!([o.name, o.size])).collect();
        write(&mut link, json!({ "do": "found", "id": id, "files": rows })).await
    }

    async fn file(&self, id: &Value) -> Result<(), NetErr> {
        let who = self.taker();
        let no = |d: Deny| {
            let why = match d {
                Deny::NotShared => "not-shared",
                Deny::Full => "full",
                Deny::TooMany => "too-many",
                Deny::Range => "range",
                Deny::Late => "late",
                Deny::Closed => "closed",
            };
            json!({ "do": "no", "id": id, "why": why })
        };
        let ticket = match self.shelf.ask(who, self.word("name").as_bytes()).await {
            Ok(t) => t,
            Err(d) => return self.call(no(d)).await.map(drop),
        };
        if ticket.place() > 0 {
            self.call(json!({ "do": "place", "id": id, "place": ticket.place() }))
                .await?;
        }
        if let Err(d) = ticket.turn().await {
            return self.call(no(d)).await.map(drop);
        }
        let mut link = self.call(json!({ "do": "give", "id": id })).await?;
        match ticket.send(self.what["at"].as_u64().unwrap_or(0)).await {
            Ok(out) => {
                write(&mut link, json!({ "size": out.size })).await?;
                let mut link = out.over(link).await?;
                Ok(link.shutdown().await?)
            }
            Err(d) => write(&mut link, no(d)).await,
        }
    }
}

async fn say(mut link: Link, what: Value) -> Result<Lines, NetErr> {
    link.write_all(format!("{what}\n").as_bytes()).await?;
    link.flush().await?;
    Ok(BufReader::new(link))
}

fn found(v: &Value) -> Option<Found> {
    let small = |k: &str| v[k].as_u64().and_then(|n| u32::try_from(n).ok());
    let text = |k: &str| v[k].as_str().map(str::to_string);
    Some(Found {
        file: Remote {
            source: text("source")?,
            folder: text("folder")?,
            name: text("name")?,
            size: v["size"].as_u64()?,
            raw: v["raw"].as_str().map(|r| r.as_bytes().to_vec()),
            check: None,
        },
        audio: Audio {
            duration: small("seconds"),
            bitrate: small("bitrate"),
            ..Audio::default()
        },
        free: v["free"].as_bool(),
        speed: v["speed"].as_u64(),
        queue: v["queue"].as_u64(),
    })
}

fn wrong(v: &Value) -> Option<NetErr> {
    Some(match v["no"].as_str()? {
        "full" => NetErr::Full,
        "gone" => NetErr::Gone,
        "offline" => NetErr::Offline,
        "changed" => NetErr::Changed,
        "elsewhere" => NetErr::Elsewhere,
        "bad-name" => NetErr::BadName,
        "taken" => NetErr::Taken,
        "home" => NetErr::Home,
        _ => NetErr::Refused,
    })
}

impl Example {
    pub fn new(server: SocketAddr) -> Arc<Example> {
        Self::with(server, &PLAIN)
    }

    #[cfg(test)]
    pub fn makes_name(server: SocketAddr) -> Arc<Example> {
        Self::with(server, &MAKES_NAME)
    }

    fn with(server: SocketAddr, facts: &'static Facts) -> Arc<Example> {
        let gate = Mutex::default();
        Arc::new(Example {
            facts,
            server,
            gate,
            shelf: Mutex::default(),
            #[cfg(test)]
            rests: Default::default(),
        })
    }

    fn gate(&self) -> Result<NetGate, NetErr> {
        self.gate.lock().unwrap().clone().ok_or(NetErr::Offline)
    }

    /// A question to a person, over a connection of its own.
    async fn ask(&self, who: &str, what: Value) -> Result<Lines, NetErr> {
        let to = Dest::Here(self.server);
        let link = self.gate()?.source(who, &to).await?;
        say(link, what).await
    }
}

impl Driver for Example {
    fn facts(&self) -> &'static Facts {
        self.facts
    }

    /// `<person>/<folder>/…/<file>`, a folder with a `/` at its end.
    fn read_link(&self, rest: &str) -> Option<Linked> {
        let (source, path) = rest.split_once('/')?;
        let dir = path.strip_suffix('/');
        let parts = dir.unwrap_or(path).split('/').map(unescape);
        let mut parts = parts.collect::<Option<Vec<_>>>()?;
        if !parts.iter().all(|p| name_ok(p)) {
            return None;
        }
        let name = if dir.is_none() { parts.pop() } else { None };
        Some(Linked::Where {
            source: unescape(source)?,
            folder: parts.join("\\"),
            name,
        })
    }

    fn write_link(&self, what: &Linked) -> Option<String> {
        let Linked::Where {
            source,
            folder,
            name,
        } = what
        else {
            return None;
        };
        let mut out = format!("{}/", escape(source));
        for p in self.parts(folder) {
            out += &format!("{}/", escape(&p));
        }
        Some(out + &name.as_deref().map_or(String::new(), escape))
    }

    fn share(&self, shelf: Shelf) {
        *self.shelf.lock().unwrap() = Some(shelf);
    }

    fn start(&self, account: Option<Login>, gate: NetGate, up: Up) -> BoxFut<'_, NetErr> {
        Box::pin(async move {
            let go = async {
                let a = account.ok_or(NetErr::Refused)?;
                *self.gate.lock().unwrap() = Some(gate.clone());
                let link = gate.server(&Dest::Here(self.server)).await?;
                let hello = json!({ "do": "hello", "user": a.user(), "pass": a.pass() });
                let mut r = say(link, hello).await?;
                let shelf = self.shelf.lock().unwrap().clone().ok_or(NetErr::Refused)?;
                let (mut b, mut wants) = (Vec::new(), JoinSet::new());
                let (mut news, mut told, mut ready) = (shelf.changed(), (0, 0), false);
                loop {
                    let v = tokio::select! {
                        v = line_into(&mut r, &mut b) => v?,
                        _ = wants.join_next(), if !wants.is_empty() => continue,
                        _ = news.changed(), if ready => {
                            let now = shelf.counts();
                            if std::mem::replace(&mut told, now) != now {
                                let says = json!({ "do": "shares", "files": now.0, "folders": now.1 });
                                write(r.get_mut(), says).await?;
                            }
                            continue;
                        }
                    };
                    let Some(v) = v else { break };
                    if v.get("want").is_some() {
                        if wants.len() < WANTS {
                            let (shelf, gate) = (shelf.clone(), gate.clone());
                            let to = self.server;
                            let want = Want {
                                shelf,
                                gate,
                                to,
                                what: v,
                            };
                            wants.spawn(want.answer());
                        }
                        continue;
                    }
                    if let Some(e) = wrong(&v) {
                        return Err(e);
                    }
                    if let Some(me) = v["me"].as_str() {
                        up.say(Said::Me(me.into()));
                        up.say(Said::Ready);
                        ready = true;
                        news.mark_changed();
                    }
                    if let Some(ip) = v["seen"].as_str().and_then(|i| i.parse().ok()) {
                        up.say(Said::SeenAt(ip));
                    }
                }
                Err::<(), _>(NetErr::Protocol)
            };
            go.await.err().unwrap_or(NetErr::Protocol)
        })
    }

    fn stop(&self) {
        *self.gate.lock().unwrap() = None;
    }

    fn search(&self, q: &Query, out: Rows<Found>) -> BoxFut<'_, Result<(), NetErr>> {
        let ask = json!({ "do": "search", "text": q.text, "audio": q.audio, "itself": q.itself });
        Box::pin(async move {
            let link = self.gate()?.server(&Dest::Here(self.server)).await?;
            let mut r = say(link, ask).await?;
            while let Some(v) = line(&mut r).await? {
                let row = found(&v).ok_or(NetErr::Protocol)?;
                if matches!(out.push(row), Push::Full | Push::Closed) {
                    break;
                }
            }
            Ok(())
        })
    }

    #[cfg(test)]
    fn may_look(&self) -> bool {
        !self.rests.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn browse(&self, at: &Place, out: Rows<Entry>) -> BoxFut<'_, Result<(), NetErr>> {
        let (source, folder) = match at {
            Place::Top => return Box::pin(async { Err(NetErr::Refused) }),
            Place::Source(s) => (s.clone(), None),
            Place::Folder { source, folder } => (source.clone(), Some(folder.clone())),
        };
        Box::pin(async move {
            let ask = json!({ "do": "list", "source": source, "folder": folder });
            let mut r = self.ask(&source, ask).await?;
            while let Some(v) = line(&mut r).await? {
                if let Some(e) = wrong(&v) {
                    return Err(e);
                }
                let row = match v["dir"].as_str() {
                    Some(d) => Entry::Folder {
                        source: v["source"].as_str().unwrap_or(&source).into(),
                        folder: d.into(),
                        files: v["files"].as_u64().and_then(|n| n.try_into().ok()),
                    },
                    None => Entry::File(found(&v).ok_or(NetErr::Protocol)?),
                };
                if matches!(out.push(row), Push::Full | Push::Closed) {
                    break;
                }
            }
            Ok(())
        })
    }

    fn open(&self, f: &Remote, offset: u64, ev: Events) -> BoxFut<'_, Result<Incoming, NetErr>> {
        let raw = f
            .raw
            .as_ref()
            .map(|r| String::from_utf8_lossy(r).into_owned());
        let ask = json!({ "do": "get", "source": f.source, "folder": f.folder, "name": raw.as_ref().unwrap_or(&f.name), "at": offset });
        let who = f.source.clone();
        Box::pin(async move {
            let mut r = self.ask(&who, ask).await?;
            ev.say(Turn::Asked);
            while let Some(v) = line(&mut r).await? {
                if let Some(e) = wrong(&v) {
                    return Err(e);
                }
                if v.get("queued").is_some() {
                    ev.say(Turn::Queued(
                        v["queued"].as_u64().and_then(|n| n.try_into().ok()),
                    ));
                }
                if let Some(size) = v["size"].as_u64() {
                    ev.say(Turn::Started);
                    let body = Box::new(r);
                    return Ok(Incoming { size, body });
                }
            }
            Err(NetErr::Protocol)
        })
    }
}
