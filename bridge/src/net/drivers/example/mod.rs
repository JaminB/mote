// An invented network, for tests: persons who hold lists, an account that its first sign-in makes, a line at each source, and files that
// arrive from their start only. One JSON object a line; its server and its persons are all `testnet.rs`, on this machine.

use crate::egress::Dest;
use crate::net::driver::*;
use crate::net::facts::*;
use crate::net::rules::Audio;
use crate::net::Remote;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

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
    hosts: &["server.example.org"],
    talk: TalkFacts {
        direct: false,
        rooms: false,
    },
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

pub struct Example {
    facts: &'static Facts,
    server: SocketAddr,
    gate: Mutex<Option<NetGate>>,
}

type Lines = BufReader<Link>;

async fn line(r: &mut Lines) -> Result<Option<Value>, NetErr> {
    let mut b = Vec::new();
    let n = r.take(LINE as u64 + 1).read_until(b'\n', &mut b).await?;
    if n == 0 {
        return Ok(None);
    }
    if n > LINE {
        return Err(NetErr::Protocol);
    }
    serde_json::from_slice(&b).map_err(|_| NetErr::Protocol)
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

    fn start(&self, account: Option<Login>, gate: NetGate, up: Up) -> BoxFut<'_, NetErr> {
        Box::pin(async move {
            let go = async {
                let a = account.ok_or(NetErr::Refused)?;
                *self.gate.lock().unwrap() = Some(gate.clone());
                let link = gate.server(&Dest::Here(self.server)).await?;
                let hello = json!({ "do": "hello", "user": a.user(), "pass": a.pass() });
                let mut r = say(link, hello).await?;
                while let Some(v) = line(&mut r).await? {
                    if let Some(e) = wrong(&v) {
                        return Err(e);
                    }
                    if let Some(me) = v["me"].as_str() {
                        up.say(Said::Me(me.into()));
                        up.say(Said::Ready);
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
        let ask = json!({ "do": "search", "text": q.text, "audio": q.audio });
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
