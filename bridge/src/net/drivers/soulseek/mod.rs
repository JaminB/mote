// Soulseek: a server that knows who is there and passes on searches, and people whose programs answer each other. Written from public
// descriptions of the protocol alone, never from another program's source.
//
// Mote opens no port here, so every link is dialled from here: to somebody by the address the server gives, or because the server says
// that somebody wants to be called back. Whoever cannot be reached either is out of reach both ways.
// Nothing of this driver writes to the log.

mod fetch;
mod give;
mod md5;
mod people;
mod session;
#[cfg(test)]
mod standin_tests;
#[cfg(test)]
mod tests;
mod tree;
mod wire;
#[cfg(test)]
mod wire_tests;

use crate::egress::Dest;
use crate::net::driver::*;
use crate::net::facts::*;
use crate::net::link::{escape, Linked};
use crate::net::rules::name_ok;
use crate::net::send::Shelf;
use crate::net::Remote;
use session::{Looks, Session};
use std::sync::atomic::AtomicU32;
use std::sync::{Arc, Mutex};

const HOST: &str = "server.slsknet.org";
const PORT: u16 = 2242;

static FACTS: Facts = Facts {
    id: "soulseek",
    name: "Soulseek",
    rules: Some("https://www.slsknet.org/news/node/681"),
    foreign: true,
    can: &[Can::Search, Can::Browse, Can::Share],
    kinds: &[Kind::Music],
    shares: &[Kind::Music],
    sources: Sources::Persons,
    account: AccountKind::UserPass,
    first_sign_in_makes_account: true,
    makes_name: true,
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
    new_each_start: false,
    clear_login: true,
    clear_data: true,
    checks: false,
    line: true,
    ordered: true,
    list_seen: true,
    sharers_first: true,
    seen: Seen {
        operator: &["name", "password", "address", "searches"],
        others: &[
            "name", "presence", "address", "searches", "list", "counts", "fetches",
        ],
    },
    limits: Limits {
        searches_a_minute: None,
        collect: None,
        sign_ins_a_day: None,
        same_address: Some(5),
    },
    link: Some(LinkFacts {
        scheme: "slsk",
        says: Says::Where,
    }),
    hosts: &[HOST],
    talk: TalkFacts {
        direct: false,
        rooms: false,
    },
    profile: true,
    messages: true,
};

/// Longer names in a link are none.
const LINK_USER: usize = 128;

pub struct Soulseek {
    server: Dest,
    now: Mutex<Option<Arc<Session>>>,
    shelf: Mutex<Option<Shelf>>,
    /// Sign-ins in a row that the server ended without a word.
    closes: AtomicU32,
    looks: Arc<Mutex<Looks>>,
    /// Where the people of a test really are.
    #[cfg(test)]
    pub near: session::Near,
}

impl Soulseek {
    pub fn new() -> Arc<Soulseek> {
        Self::at(Dest::Fixed(HOST, PORT))
    }

    fn at(server: Dest) -> Arc<Soulseek> {
        Arc::new(Soulseek {
            server,
            now: Mutex::default(),
            shelf: Mutex::default(),
            closes: AtomicU32::new(0),
            looks: Arc::default(),
            #[cfg(test)]
            near: Default::default(),
        })
    }

    fn session(&self) -> Result<Arc<Session>, NetErr> {
        self.now.lock().unwrap().clone().ok_or(NetErr::Offline)
    }
}

/// The network as the bridge has it, in a build with it.
pub async fn slot() -> crate::net::layer::Slot {
    crate::net::layer::Slot {
        driver: Soulseek::new(),
        #[cfg(test)]
        login: None,
    }
}

impl Driver for Soulseek {
    fn facts(&self) -> &'static Facts {
        &FACTS
    }

    fn start(&self, account: Option<Login>, gate: NetGate, up: Up) -> BoxFut<'_, NetErr> {
        Box::pin(async move {
            let r = self.sign_in(account, gate, up).await;
            r.err().unwrap_or(NetErr::Protocol)
        })
    }

    fn stop(&self) {
        let was = self.now.lock().unwrap().take();
        if let Some(s) = was {
            s.end();
        }
    }

    fn share(&self, shelf: Shelf) {
        *self.shelf.lock().unwrap() = Some(shelf);
    }

    fn search(&self, q: &Query, out: Rows<Found>) -> BoxFut<'_, Result<(), NetErr>> {
        let (text, itself) = (q.text.clone(), q.itself);
        Box::pin(async move { self.session()?.search(&text, itself, out).await })
    }

    /// For what nobody pressed for the server says how long to wait between two.
    fn may_look(&self) -> bool {
        self.looks.lock().unwrap().free()
    }

    fn browse(&self, at: &Place, out: Rows<Entry>) -> BoxFut<'_, Result<(), NetErr>> {
        let at = at.clone();
        Box::pin(async move { self.session()?.browse(&at, out).await })
    }

    fn about(&self, source: &str) -> BoxFut<'_, Result<String, NetErr>> {
        let source = source.to_string();
        Box::pin(async move { self.session()?.about(&source).await })
    }

    fn open(&self, f: &Remote, offset: u64, ev: Events) -> BoxFut<'_, Result<Incoming, NetErr>> {
        let f = f.clone();
        Box::pin(async move { self.session()?.fetch(&f, offset, ev).await })
    }

    /// Only the one separator: a name with the other one in it is no name (`name_ok`), and not a folder more.
    fn parts(&self, folder: &str) -> Vec<String> {
        let parts = folder.split('\\').filter(|p| !p.is_empty());
        parts.map(str::to_string).collect()
    }

    /// `<user>/<folder>/…/<file>`, a folder with a `/` at its end. Others write them in more than one way, so all that can be meant is
    /// taken: spaces as they are, `\` for `/`, and a `%` that begins no escape is itself.
    fn read_link(&self, rest: &str) -> Option<Linked> {
        let rest = rest.replace('\\', "/");
        let (source, path) = rest.split_once('/')?;
        let source = plain(source)?;
        let dir = path.strip_suffix('/');
        let parts = dir.unwrap_or(path).split('/').map(plain);
        let mut parts = parts.collect::<Option<Vec<_>>>()?;
        if source.is_empty() || source.len() > LINK_USER || !parts.iter().all(|p| name_ok(p)) {
            return None;
        }
        let name = if dir.is_none() { parts.pop() } else { None };
        Some(Linked::Where {
            source,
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
}

/// A part of a link without its escapes. `None`: it is no UTF-8 then.
fn plain(part: &str) -> Option<String> {
    let (b, mut out, mut i) = (part.as_bytes(), Vec::with_capacity(part.len()), 0);
    let hex = |b: Option<&u8>| b.and_then(|b| char::from(*b).to_digit(16));
    while i < b.len() {
        match (b[i], hex(b.get(i + 1)), hex(b.get(i + 2))) {
            (b'%', Some(x), Some(y)) => {
                out.push((x * 16 + y) as u8);
                i += 3;
            }
            (one, ..) => {
                out.push(one);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}
