// The other invented network, for tests, different from `example` in every fact: servers in place of persons, no account, no search, films
// and books with a check value each, and any part of a file at any time. It asks with one line of text and is told by lines with tabs;
// all of its servers are `testnet.rs`, on this machine.

use crate::egress::Dest;
use crate::net::driver::*;
use crate::net::facts::*;
use crate::net::link::{escape, unescape, Linked};
use crate::net::rules::Audio;
use crate::net::Remote;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

#[cfg(test)]
mod tests;

static FACTS: Facts = Facts {
    id: "shelf",
    name: "Shelf",
    rules: None,
    foreign: true,
    can: &[Can::Browse],
    kinds: &[Kind::Film, Kind::Book],
    shares: &[],
    sources: Sources::Servers,
    account: AccountKind::None,
    first_sign_in_makes_account: false,
    makes_name: false,
    password_reset: false,
    one_place: false,
    one_answer: false,
    lists: true,
    name_form: None,
    unused_name_days: None,
    made_up_names: MadeUp::Unsaid,
    new_each_start: false,
    clear_login: false,
    clear_data: false,
    checks: true,
    line: false,
    ordered: false,
    list_seen: false,
    sharers_first: false,
    seen: Seen {
        operator: &["address"],
        others: &[],
    },
    limits: Limits {
        searches_a_minute: None,
        collect: None,
        sign_ins_a_day: None,
        same_address: None,
    },
    link: Some(LinkFacts {
        scheme: "shelf",
        says: Says::What,
    }),
    hosts: &["films.example.org", "books.example.org"],
    talk: TalkFacts {
        direct: false,
        rooms: false,
    },
    profile: false,
    messages: false,
};

/// The most of one line that is held.
const LINE: u64 = 8 * 1024;

pub struct Shelf {
    servers: SocketAddr,
    gate: Mutex<Option<NetGate>>,
}

type Lines = BufReader<Link>;

/// The parts of the next line; none at the end.
async fn line(r: &mut Lines) -> Result<Option<Vec<String>>, NetErr> {
    let mut b = Vec::new();
    let n = r.take(LINE).read_until(b'\n', &mut b).await?;
    if n == 0 {
        return Ok(None);
    }
    if b.pop() != Some(b'\n') {
        return Err(NetErr::Protocol);
    }
    let text = String::from_utf8(b).map_err(|_| NetErr::Protocol)?;
    Ok(Some(text.split('\t').map(String::from).collect()))
}

/// 64 hex digits.
fn sum(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0; 32];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

fn entry(row: &[String]) -> Option<Entry> {
    let row: Vec<&str> = row.iter().map(String::as_str).collect();
    Some(match row[..] {
        ["folder", source, folder, files] => Entry::Folder {
            source: source.into(),
            folder: folder.into(),
            files: Some(files.parse().ok()?),
        },
        ["file", source, folder, name, size, check] => Entry::File(Found {
            file: Remote {
                source: source.into(),
                folder: folder.into(),
                name: name.into(),
                size: size.parse().ok()?,
                raw: None,
                // a file without one is not of this network
                check: Some(sum(check)?),
            },
            audio: Audio::default(),
            free: None,
            speed: None,
            queue: None,
        }),
        _ => return None,
    })
}

impl Shelf {
    pub fn new(servers: SocketAddr) -> Arc<Shelf> {
        let gate = Mutex::default();
        Arc::new(Shelf { servers, gate })
    }

    /// One question, over a connection of its own; to a source within the limits on those.
    async fn ask(&self, source: Option<&str>, words: &[&str]) -> Result<Lines, NetErr> {
        // a name with one of these in it would be another question
        if words.iter().any(|w| w.contains(['\t', '\n'])) {
            return Err(NetErr::Refused);
        }
        let gate = self.gate.lock().unwrap().clone().ok_or(NetErr::Offline)?;
        let to = Dest::Here(self.servers);
        let mut link = match source {
            Some(s) => gate.source(s, &to).await?,
            None => gate.server(&to).await?,
        };
        let ask = format!("{}\n", words.join("\t"));
        link.write_all(ask.as_bytes()).await?;
        link.flush().await?;
        Ok(BufReader::new(link))
    }
}

impl Driver for Shelf {
    fn facts(&self) -> &'static Facts {
        &FACTS
    }

    /// `<check value>/<size>/<name>`: no server is named.
    fn read_link(&self, rest: &str) -> Option<Linked> {
        let [check, size, name] = rest.split('/').collect::<Vec<_>>()[..] else {
            return None;
        };
        let number = size.parse::<u64>().ok();
        Some(Linked::What {
            sum: sum(check)?.to_vec(),
            size: number.filter(|n| n.to_string() == size)?,
            name: unescape(name)?,
        })
    }

    fn write_link(&self, what: &Linked) -> Option<String> {
        let Linked::What { sum, size, name } = what else {
            return None;
        };
        let sum: String = sum.iter().map(|b| format!("{b:02x}")).collect();
        Some(format!("{sum}/{size}/{}", escape(name)))
    }

    /// Nobody signs in: it is ready once the servers answer.
    fn start(&self, _: Option<Login>, gate: NetGate, up: Up) -> BoxFut<'_, NetErr> {
        Box::pin(async move {
            *self.gate.lock().unwrap() = Some(gate);
            let hello = async {
                let mut r = self.ask(None, &["hello"]).await?;
                match line(&mut r).await? {
                    Some(v) if v == ["shelf", "1"] => Ok(()),
                    _ => Err(NetErr::Protocol),
                }
            };
            if let Err(e) = hello.await {
                return e;
            }
            up.say(Said::Ready);
            std::future::pending().await
        })
    }

    fn stop(&self) {
        *self.gate.lock().unwrap() = None;
    }

    fn browse(&self, at: &Place, out: Rows<Entry>) -> BoxFut<'_, Result<(), NetErr>> {
        let (source, folder) = match at.clone() {
            Place::Top => (String::new(), String::new()),
            Place::Source(s) => (s, String::new()),
            Place::Folder { source, folder } => (source, folder),
        };
        Box::pin(async move {
            let mut r = self.ask(None, &["list", &source, &folder]).await?;
            while let Some(v) = line(&mut r).await? {
                match &v[..] {
                    [end] if end == "end" => return Ok(()),
                    [no] if no == "gone" => return Err(NetErr::Gone),
                    _ => {}
                }
                let row = entry(&v).ok_or(NetErr::Protocol)?;
                if matches!(out.push(row), Push::Full | Push::Closed) {
                    return Ok(());
                }
            }
            // a list without its end is not the whole list
            Err(NetErr::Protocol)
        })
    }

    fn open(&self, f: &Remote, offset: u64, ev: Events) -> BoxFut<'_, Result<Incoming, NetErr>> {
        let f = f.clone();
        Box::pin(async move {
            let ask = ["read", &f.source, &f.folder, &f.name, &offset.to_string()];
            let mut r = self.ask(Some(&f.source), &ask).await?;
            ev.say(Turn::Asked);
            let v = line(&mut r).await?.ok_or(NetErr::Protocol)?;
            let size = match &v[..] {
                [no] if no == "gone" => return Err(NetErr::Gone),
                [size] => size.parse().map_err(|_| NetErr::Protocol)?,
                _ => return Err(NetErr::Protocol),
            };
            ev.say(Turn::Started);
            let body = Box::new(r);
            Ok(Incoming { size, body })
        })
    }
}

/// With its servers in this very program, to try the page by hand. In no released build.
#[cfg(feature = "test-drivers")]
pub async fn slot() -> crate::net::layer::Slot {
    let s = crate::testnet::Shelves::start().await;
    s.fill(3 << 20);
    crate::net::layer::Slot {
        driver: Shelf::new(s.addr),
        #[cfg(test)]
        login: None,
    }
}
