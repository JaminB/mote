// Whose name a network knows this bridge by: what the owner chose, what was made up for him, and how often. Pure: `layer.rs` signs in
// with it and `settings.rs` writes it down. Which of the three kinds it is no driver learns, and no plugin.

use super::again::{Looking, LOOKING};
use super::driver::{Login, NetErr};
use super::facts::{AccountKind, Facts, NameForm};
use super::rules::source_ok;
use rand::seq::IndexedRandom;
use rand::Rng;
use serde_json::{json, Value};
use std::collections::VecDeque;

pub const PASS_BYTES: usize = 128;
/// Made names in an hour and in a day, over restarts.
const HOUR: (usize, u64) = (3, 3600);
const DAY: (usize, u64) = (12, 86_400);
/// Until the next made name when the network did not take one.
const NAME_WAITS: [u64; 2] = [15, 120];
/// Logins with a password made here that may wait for an answer at once.
const WAITING: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// The owner had it already.
    Own,
    /// One name, whose password may be made here.
    Kept,
    /// A name for this run of the bridge only.
    Fresh,
}

impl Kind {
    pub fn word(self) -> &'static str {
        match self {
            Kind::Own => "own",
            Kind::Kept => "kept",
            Kind::Fresh => "fresh",
        }
    }
    pub fn parse(s: &str) -> Option<Kind> {
        let all = [Kind::Own, Kind::Kept, Kind::Fresh];
        all.into_iter().find(|k| k.word() == s)
    }
    /// May it be offered on this network?
    pub fn fits(self, f: &Facts) -> bool {
        f.account == AccountKind::UserPass
            && match self {
                Kind::Own => true,
                Kind::Kept => f.first_sign_in_makes_account,
                Kind::Fresh => {
                    f.first_sign_in_makes_account && f.new_each_start && f.name_form.is_some()
                }
            }
    }
}

/// No `Debug` or `Serialize`, as its login: `file` is the only way out.
#[derive(Clone)]
pub struct Account {
    pub kind: Kind,
    /// Chosen at the sign-in, for when there is sharing.
    pub share: bool,
    /// Made by the bridge itself, at the owner's first press for that network. Always `Kept`.
    pub auto: bool,
    /// Of `Fresh` the name of this run, once it is made: in the memory only.
    pub login: Option<Login>,
}

impl Account {
    /// With the password: only for the file.
    fn file(&self) -> Value {
        let mut v = json!({ "kind": self.kind.word(), "share": self.share });
        if let Some(l) = self.login.as_ref().filter(|_| self.kind != Kind::Fresh) {
            (v["user"], v["pass"]) = (l.user().into(), l.pass().into());
        }
        if self.auto {
            v["auto"] = true.into();
        }
        v
    }

    /// Exactly what `file` writes, for a network with these facts.
    fn parse(v: &Value, f: &Facts) -> Option<Account> {
        let o = v.as_object()?;
        let kind = Kind::parse(o.get("kind")?.as_str()?).filter(|k| k.fits(f))?;
        let share = o.get("share")?.as_bool()?;
        let auto = match o.get("auto") {
            None => false,
            Some(v) => v.as_bool().filter(|yes| *yes && kind == Kind::Kept)?,
        };
        let login = match (kind, o.len() - usize::from(auto)) {
            (Kind::Fresh, 2) => None,
            (Kind::Own | Kind::Kept, 4) => {
                Some(login(f, o.get("user")?.as_str()?, o.get("pass")?.as_str()?).ok()?)
            }
            _ => return None,
        };
        Some(Account {
            kind,
            share,
            auto,
            login,
        })
    }
}

/// What became of the name that the bridge makes by itself. It is made once.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Past {
    #[default]
    Open,
    /// The network took one, the owner forgot a login, or nobody can tell any more.
    Done,
    /// The network refused one for more than its name: no other is made, whatever happens.
    Denied,
}

/// Was the owner told that people share there, after the first song?
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Told {
    #[default]
    No,
    /// The song is here.
    Due,
    Yes,
}

/// Of a network that asks nobody to sign in (`Facts::makes_name`); of any other as it is by default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct First {
    /// Off, and the owner's next press for this network turns it on.
    pub waits: bool,
    pub past: Past,
    pub told: Told,
}

const PASTS: [(Past, &str); 3] = [
    (Past::Open, "open"),
    (Past::Done, "done"),
    (Past::Denied, "denied"),
];
const TOLDS: [(Told, &str); 3] = [(Told::No, "no"), (Told::Due, "due"), (Told::Yes, "yes")];

impl First {
    fn file(&self) -> Value {
        let past = PASTS.iter().find(|p| p.0 == self.past).map(|p| p.1);
        let told = TOLDS.iter().find(|t| t.0 == self.told).map(|t| t.1);
        json!({ "waits": self.waits, "name": past, "asked": told })
    }

    /// Exactly what `file` writes.
    fn parse(v: &Value) -> Option<First> {
        let o = v.as_object().filter(|o| o.len() == 3)?;
        let word = |k: &str| o.get(k)?.as_str();
        let (past, told) = (word("name")?, word("asked")?);
        Some(First {
            waits: o.get("waits")?.as_bool()?,
            past: PASTS.iter().find(|p| p.1 == past)?.0,
            told: TOLDS.iter().find(|t| t.1 == told)?.0,
        })
    }
}

/// A name and a password that may be sent there, or the word for the one that may not.
pub fn login(f: &Facts, user: &str, pass: &str) -> Result<Login, &'static str> {
    if !source_ok(user, f.name_form.as_ref()) {
        return Err("user");
    }
    if !(1..=PASS_BYTES).contains(&pass.len()) || pass.chars().any(char::is_control) {
        return Err("pass");
    }
    Ok(Login::new(user, pass))
}

/// What follows a sign-in that was refused.
#[derive(Debug, PartialEq, Eq)]
pub enum After {
    /// Once more by itself at this time.
    Again(u64),
    /// Not before the owner presses something.
    Stop(&'static str),
}

/// A login that the network has not taken yet.
#[derive(Clone)]
pub struct Try {
    account: Account,
    /// Its password was made here. It is written down before it is sent, and stays until this login or a newer one is taken: the
    /// network may have made the account and only the answer is missing, and nobody else knows the password.
    made: bool,
}

impl Try {
    /// A typed password that was never taken goes with the next one, and a try without a login has nothing to stay for.
    fn stays(&self) -> bool {
        self.made && self.account.login.is_some()
    }
}

/// One network's account over the restarts of the bridge, and what this run knows of it.
#[derive(Default)]
pub struct Who {
    account: Option<Account>,
    /// Not accepted yet, the newest last: that one is tried. The account before them stays until then.
    next: Vec<Try>,
    /// When a name was made, in Unix seconds, the oldest first. Never the name.
    made: Vec<u64>,
    refusals: usize,
    /// Somebody else signed in with a made name once in this run.
    thrown: bool,
    /// The name that was refused last, when nothing follows by itself.
    denied: Option<String>,
    pub first: First,
    /// The page's word that a plugin which is on names this network: only then is it searched. No part of the login either.
    pub search: bool,
    /// What is searched for there again and again. It is no part of the login, and stays when that is forgotten.
    pub looking: Vec<Looking>,
}

impl Who {
    /// What the next sign-in goes by.
    pub fn current(&self) -> Option<&Account> {
        let last = self.next.last().map(|t| &t.account);
        last.or(self.account.as_ref())
    }

    /// The names of every login in the record, those too that wait for an answer.
    pub fn users(&self) -> impl Iterator<Item = &str> {
        let next = self.next.iter().map(|t| &t.account);
        let all = next.chain(&self.account);
        all.filter_map(|a| a.login.as_ref().map(Login::user))
    }

    /// May the owner's music be shared there? Only with an account, and only as he said at the sign-in or since.
    pub fn shares(&self) -> bool {
        self.current().is_some_and(|a| a.share)
    }

    /// For the account that is there and each that waits. `false`: there is none.
    pub fn set_share(&mut self, on: bool) -> bool {
        let next = self.next.iter_mut().map(|t| &mut t.account);
        next.chain(&mut self.account).map(|a| a.share = on).count() > 0
    }

    /// The login to use now. `None`: a name has to be made (`make`).
    pub fn login(&self) -> Option<Login> {
        self.current()?.login.clone()
    }

    fn current_mut(&mut self) -> Option<&mut Account> {
        let last = self.next.last_mut().map(|t| &mut t.account);
        last.or(self.account.as_mut())
    }

    /// The owner chose this one. `made`: its password was made here, and is not used when this name has one already. -> what was
    /// tried before, for `unchoose`; `None`: too many of those wait for an answer.
    pub fn choose(&mut self, mut a: Account, made: bool) -> Option<Vec<Try>> {
        let before = self.next.clone();
        self.next.retain(Try::stays);
        if made {
            let name = a.login.as_ref().map(|l| l.user().to_string());
            let same = |a: &Account| a.login.as_ref().map(|l| l.user()) == name.as_deref();
            if let Some(i) = self.next.iter().rposition(|t| same(&t.account)) {
                a.login = self.next.remove(i).account.login;
            } else if let Some(b) = &self.account {
                if b.kind == Kind::Kept && same(b) {
                    a.login = b.login.clone();
                }
            }
        }
        // the others are in no file while they wait
        if made && self.next.len() >= WAITING {
            self.next = before;
            return None;
        }
        self.next.push(Try { account: a, made });
        self.pressed();
        Some(before)
    }

    /// The owner wants it tried again.
    pub fn pressed(&mut self) {
        (self.refusals, self.thrown, self.denied) = (0, false, None);
    }

    /// Takes back what was chosen and never used.
    pub fn unchoose(&mut self, before: Vec<Try>) {
        self.next = before;
    }

    /// Signed out by the owner: a password typed for a sign-in that never came leaves the memory.
    pub fn signed_out(&mut self) {
        self.next.retain(Try::stays);
        self.denied = None;
    }

    /// What stood in the file, which could not be read before: this run knows only what came since. `search` stays as it is here: the
    /// page says it anew.
    pub fn join(&mut self, was: Who) {
        self.account = self.account.take().or(was.account);
        self.next.splice(0..0, was.next);
        self.made.extend(was.made);
        self.first.past = self.first.past.max(was.first.past);
        self.first.told = self.first.told.max(was.first.told);
        self.made.sort_unstable();
        let old = self.made.len().saturating_sub(DAY.0);
        self.made.drain(..old);
        let new = std::mem::replace(&mut self.looking, was.looking);
        self.looking.extend(new);
        self.looking.truncate(LOOKING);
    }

    /// The name that `why` speaks of.
    pub fn denied(&self) -> Option<&str> {
        self.denied.as_deref()
    }

    /// All but the times, which hold the limit, and what is looked for. Where the bridge can make a name by itself it makes none
    /// after this, whatever login it was.
    pub fn forget(&mut self, f: &Facts) {
        let mut first = self.first;
        first.waits = false;
        if f.makes() {
            first.past = first.past.max(Past::Done);
        }
        *self = Who {
            made: std::mem::take(&mut self.made),
            looking: std::mem::take(&mut self.looking),
            search: self.search,
            first,
            ..Who::default()
        };
    }

    /// The network took it. -> is there something new to write down?
    pub fn accepted(&mut self) -> bool {
        (self.refusals, self.denied) = (0, None);
        match self.next.pop() {
            Some(t) => {
                self.next.clear();
                // they let him in, by whatever login
                if t.account.auto || self.first.past == Past::Denied {
                    self.first.past = Past::Done;
                }
                self.account = Some(t.account);
                true
            }
            None => {
                let denied = self.first.past == Past::Denied;
                if denied {
                    self.first.past = Past::Done;
                }
                denied
            }
        }
    }

    /// The network did not take it. -> what follows, and whether there is something new to write down.
    pub fn refused(&mut self, e: NetErr, now: u64) -> (After, bool) {
        let why = match e {
            NetErr::Elsewhere => "elsewhere",
            NetErr::BadName => "bad-name",
            NetErr::Silent => "silent",
            _ => "wrong-password",
        };
        let user = self.login().map(|l| l.user().to_string());
        let fresh = self.current().is_some_and(|a| a.kind == Kind::Fresh);
        if e == NetErr::Silent || (e == NetErr::Elsewhere && !fresh) {
            // says nothing against the login, so that stays: a password made here may be good there
            self.denied = user;
            return (After::Stop(why), false);
        }
        if let Some(a) = self.current_mut().filter(|_| fresh) {
            // somebody has that name: another one, and all of them count
            a.login = None;
            if e == NetErr::Elsewhere {
                if !std::mem::replace(&mut self.thrown, true) {
                    return (After::Again(now), false);
                }
            } else {
                self.refusals += 1;
                if let Some(wait) = NAME_WAITS.get(self.refusals - 1) {
                    return (After::Again(now + wait), false);
                }
                self.next.pop();
                self.denied = user;
                return (After::Stop("no-name"), false);
            }
        }
        // a name that the bridge made and they took lies free after a while without a sign-in: it is somebody else's now, and no
        // mistake of the owner. Another one is made as for a name that was never taken, and this one stays until that is. Not once they
        // refused it for something else: no other name is a way around that
        let denied = self.first.past == Past::Denied;
        if e == NetErr::Taken && self.next.is_empty() && !denied {
            if let Some(a) = self.account.clone().filter(|a| a.auto) {
                self.next.push(Try {
                    account: Account { login: None, ..a },
                    made: true,
                });
            }
        }
        let mut why = why;
        if self.current().is_some_and(|a| a.auto) {
            let waiting = self.next.last_mut();
            if let Some(t) = waiting.filter(|_| matches!(e, NetErr::Taken | NetErr::BadName)) {
                // one that was never theirs to refuse: another, by the same count as a name for one run
                t.account.login = None;
                self.refusals += 1;
                if let Some(wait) = NAME_WAITS.get(self.refusals - 1) {
                    return (After::Again(now + wait), true);
                }
                why = "no-name";
            } else if e == NetErr::Refused {
                (self.first.past, why) = (Past::Denied, "denied");
            }
        }
        self.denied = user;
        let written = self.next.pop().is_some_and(|t| t.made);
        (After::Stop(why), written || why == "denied")
    }

    /// When a name may be made: now, or later.
    pub fn next_name(&mut self, now: u64) -> u64 {
        // the clock was set back: a time to come counts as now, once, or the wait would begin again at each look
        self.made.iter_mut().for_each(|t| *t = now.min(*t));
        let after = |(most, time): (usize, u64)| {
            let nth = self.made.len().checked_sub(most).map(|i| self.made[i]);
            nth.map_or(now, |t| t + time)
        };
        now.max(after(HOUR)).max(after(DAY))
    }

    /// Counts a name that is made now. It is used only once that is on the disk (`use_name`).
    pub fn count_name(&mut self, now: u64) {
        self.made.push(now);
        let old = self.made.len().saturating_sub(DAY.0);
        self.made.drain(..old);
    }

    /// The name of that time was never used, because it could not be written down.
    pub fn uncount_name(&mut self, at: u64) {
        if let Some(i) = self.made.iter().rposition(|t| *t == at) {
            self.made.remove(i);
        }
    }

    /// The next sign-in goes with this one: a made one is kept for the run.
    pub fn use_name(&mut self, l: &Login) {
        if let Some(a) = self.current_mut().filter(|a| a.kind == Kind::Fresh) {
            a.login = Some(l.clone());
        }
    }

    /// For the owner's screen: never a password.
    pub fn json(&self) -> Value {
        let Some(a) = self.current() else {
            return Value::Null;
        };
        let user = self.login().map(|l| l.user().to_string());
        let mut v =
            json!({ "kind": a.kind.word(), "user": user, "accepted": self.next.is_empty() });
        if a.auto {
            v["auto"] = true.into();
        }
        v
    }

    /// A login that the network took once.
    pub fn taken(&self) -> bool {
        self.account.is_some()
    }

    /// Is the login that is tried next one that the bridge made by itself and the network has not taken?
    pub fn auto_waits(&self) -> bool {
        self.next.last().is_some_and(|t| t.account.auto)
    }

    /// For a name that the bridge makes by itself in place of one that somebody has: written down with it (`file`).
    pub fn put_auto(&mut self, l: Option<Login>) {
        if let Some(t) = self.next.last_mut().filter(|t| t.account.auto) {
            t.account.login = l;
        }
    }

    /// No name could be made: the one that was tried goes.
    pub fn drop_auto(&mut self) {
        self.next.retain(|t| !t.account.auto);
    }

    /// Does the page have to tell the owner that people share there?
    pub fn first(&self) -> bool {
        let auto = self.account.as_ref().is_some_and(|a| a.auto && !a.share);
        auto && self.next.is_empty() && self.first.told == Told::Due
    }

    /// A song from there is here and whole. -> is there something new to write down?
    pub fn song(&mut self) -> bool {
        let auto = self.account.as_ref().is_some_and(|a| a.auto && !a.share);
        let new = auto && self.next.is_empty() && self.first.told == Told::No;
        if new {
            self.first.told = Told::Due;
        }
        new
    }

    /// The password that Mote may have made, for the owner who asks for it.
    pub fn shown(&self) -> Option<String> {
        let a = self.current().filter(|a| a.kind == Kind::Kept)?;
        a.login.as_ref().map(|l| l.pass().to_string())
    }

    /// With the passwords: only for the file.
    pub fn file(&self, on: bool) -> Value {
        // one without a login waits for its name
        let next = (self.next.iter()).filter(|t| t.made && t.account.login.is_some());
        let next: Vec<Value> = next.map(|t| t.account.file()).collect();
        let mut v = json!({ "v": 1, "on": on, "account": self.account.as_ref().map(Account::file), "next": next, "made": self.made });
        if self.first != First::default() {
            v["first"] = self.first.file();
        }
        if self.search {
            v["search"] = true.into();
        }
        if !self.looking.is_empty() {
            v["looking"] = self.looking.iter().map(Looking::to_json).collect();
        }
        v
    }

    /// Exactly what `file` writes.
    pub fn parse(v: &Value, f: &Facts) -> Option<(bool, Who)> {
        let first = match v.get("first") {
            None => First::default(),
            Some(v) => First::parse(v)?,
        };
        let looking = v.get("looking");
        let search = match v.get("search") {
            None => false,
            Some(v) => v.as_bool().filter(|yes| *yes)?,
        };
        let more = [v.get("first").is_some(), looking.is_some(), search];
        let keys = 5 + more.into_iter().filter(|there| *there).count();
        let o = v.as_object().filter(|o| o.len() == keys)?;
        if o.get("v") != Some(&json!(1)) {
            return None;
        }
        let account = match o.get("account")? {
            Value::Null => None,
            v => Some(Account::parse(v, f)?),
        };
        let next = o.get("next")?.as_array().filter(|n| n.len() <= WAITING)?;
        // only a password that was made here is written before it is accepted
        let one = |v| Account::parse(v, f).filter(|a| a.kind == Kind::Kept);
        let one = |v| {
            one(v).map(|account| Try {
                account,
                made: true,
            })
        };
        let next: Option<Vec<Try>> = next.iter().map(one).collect();
        let made = o.get("made")?.as_array().filter(|m| m.len() <= DAY.0)?;
        let made: Option<Vec<u64>> = made.iter().map(Value::as_u64).collect();
        let looking: Option<Vec<Looking>> = match looking {
            None => Some(Vec::new()),
            Some(l) => (l.as_array().filter(|l| l.len() <= LOOKING)?.iter())
                .map(Looking::parse)
                .collect(),
        };
        let who = Who {
            account,
            looking: looking?,
            next: next?,
            made: made?,
            first,
            search,
            ..Who::default()
        };
        Some((o.get("on")?.as_bool()?, who))
    }

    #[cfg(test)]
    pub fn give(&mut self, l: Login) {
        self.account.get_or_insert(Account {
            kind: Kind::Own,
            share: false,
            auto: false,
            login: Some(l),
        });
    }
}

/// So often in ten minutes and in a day may somebody press "sign in": the network is somebody else's.
#[derive(Default)]
pub struct Presses(VecDeque<u64>);

impl Presses {
    /// Counts one more at `now`, or says after how many ms there may be another. `limits`: so many in so many ms, the longest last.
    pub fn press(&mut self, limits: &[(usize, u64)], now: u64) -> Result<(), u64> {
        let longest = limits.last().map_or(0, |l| l.1);
        self.0.retain(|t| now.saturating_sub(*t) < longest);
        let wait = |(most, time): &(usize, u64)| {
            let nth = self.0.len().checked_sub(*most).map(|i| self.0[i])?;
            (nth + time).checked_sub(now).filter(|w| *w > 0)
        };
        match limits.iter().filter_map(wait).max() {
            Some(w) => Err(w),
            None => {
                self.0.push_back(now);
                Ok(())
            }
        }
    }
}

// ---- made names ----

/// Plain nouns and adjectives; no names of people, places or brands.
const WORDS: &str = include_str!("words.txt");
/// Not in any name: two words side by side, or syllables that are no word, could still make one of these.
const NEVER: [&str; 28] = [
    "mote", "nig", "tit", "anal", "peni", "puta", "nazi", "rape", "pede", "pedo", "merd", "tard",
    "porn", "sex", "slut", "bitch", "negro", "fag", "nude", "cum", "twat", "kike", "coon", "chink",
    "dyke", "spic", "homo", "semen",
];

/// Is one of them in it, also with digits for letters?
fn never(name: &str) -> bool {
    let read = |one: char| -> String {
        let letter = |c| match c {
            '0' => 'o',
            '1' => one,
            '3' => 'e',
            '4' => 'a',
            '5' => 's',
            '7' => 't',
            c => c,
        };
        name.to_lowercase().chars().map(letter).collect()
    };
    let read = [read('i'), read('l')];
    NEVER.iter().any(|n| read.iter().any(|r| r.contains(n)))
}

/// Digits that are no year somebody could be born in or live in.
fn digits(rng: &mut impl Rng, n: usize) -> String {
    loop {
        let d: String = (0..n)
            .map(|_| char::from(rng.random_range(b'0'..=b'9')))
            .collect();
        if !year(&d) {
            return d;
        }
    }
}

/// Is there a year from 1940 to 2029 in it?
fn year(s: &str) -> bool {
    s.as_bytes().windows(4).any(|w| {
        w.iter().all(u8::is_ascii_digit)
            && std::str::from_utf8(w)
                .ok()
                .and_then(|y| y.parse::<u32>().ok())
                .is_some_and(|y| (1940..=2029).contains(&y))
    })
}

fn syllables(rng: &mut impl Rng, len: usize) -> String {
    let (b, v) = (b"bdfglmnprtvz", b"aeiou");
    let from = rng.random_range(0..2);
    let one = |i: usize| match (i + from) % 2 {
        0 => b[rng.random_range(0..b.len())],
        _ => v[rng.random_range(0..v.len())],
    };
    (0..len).map(one).map(char::from).collect()
}

/// A letter or two of a word written as digits.
fn swapped(rng: &mut impl Rng, word: &str) -> String {
    let as_digit = |c: char| match c {
        'o' => '0',
        'i' | 'l' => '1',
        'e' => '3',
        'a' => '4',
        's' => '5',
        't' => '7',
        c => c,
    };
    let most = rng.random_range(1..=2);
    let mut n = 0;
    let one = |c: char| {
        let d = as_digit(c);
        if d == c || n == most || rng.random_range(0..3) == 0 {
            return c;
        }
        n += 1;
        d
    };
    word.chars().map(one).collect()
}

/// A name that fits the network's form, in one of seven shapes. It lowers what a glance gives away, no more: nobody is
/// promised that it cannot be told from a name that a person chose.
pub fn name(form: &NameForm, rng: &mut impl Rng) -> String {
    name_of(form, rng).1
}

fn name_of(form: &NameForm, rng: &mut impl Rng) -> (usize, String) {
    let words: Vec<&str> = WORDS.split_ascii_whitespace().collect();
    let most = form.max.min(14).max(form.min).max(1);
    let least = form.min.max(7).min(most);
    let shape = rng.random_range(0..7);
    let len = rng.random_range(least..=most);
    for tries in 0.. {
        let word = |rng: &mut _| *words.choose(rng).unwrap_or(&"plain");
        let n = rng.random_range(1..=4);
        // a length that no word gives, or a form of a few letters only
        let shape = if tries < 5000 { shape } else { 4 };
        let mut s = match shape {
            0 => word(rng).to_string() + &digits(rng, n),
            1 => word(rng).to_string() + word(rng),
            2 => format!(
                "{}{}{}",
                word(rng),
                ["_", "-", "."].choose(rng).unwrap_or(&""),
                word(rng)
            ),
            3 => {
                let two = word(rng).to_string() + word(rng);
                swapped(rng, &two)
            }
            4 => syllables(rng, len),
            5 => syllables(rng, len.saturating_sub(n).max(1)) + &digits(rng, n),
            _ => {
                let w = word(rng);
                w[..1].to_uppercase() + &w[1..] + word(rng)
            }
        };
        if s.len() != len {
            continue;
        }
        if year(&s) || never(&s) || !source_ok(&s, Some(form)) {
            continue;
        }
        if matches!(shape, 0 | 4 | 5) && rng.random_range(0..4) == 0 {
            s = s[..1].to_uppercase() + &s[1..];
        }
        return (shape, s);
    }
    unreachable!()
}

/// 24 letters and digits, each from the system's own random source.
pub fn password() -> Option<String> {
    const OF: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut out = String::new();
    while out.len() < 24 {
        let mut b = [0u8; 32];
        aws_lc_rs::rand::fill(&mut b).ok()?;
        // 248 = 4 * 62: no letter is likelier than another
        let good = b.iter().filter(|b| **b < 248);
        out.extend(good.map(|b| char::from(OF[*b as usize % OF.len()])));
    }
    out.truncate(24);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::super::facts::Chars;
    use super::*;
    use rand::rngs::StdRng;
    use rand::SeedableRng;
    use std::collections::HashSet;

    const NOW: u64 = 1_800_000_000;

    fn facts() -> &'static Facts {
        use super::super::driver::Driver;
        super::super::drivers::example::Example::new(([127, 0, 0, 1], 9).into()).facts()
    }
    fn plain() -> &'static Facts {
        use super::super::driver::Driver;
        super::super::drivers::shelf::Shelf::new(([127, 0, 0, 1], 9).into()).facts()
    }
    fn one(kind: Kind, user: &str) -> Account {
        let login = (kind != Kind::Fresh).then(|| Login::new(user, "a-test-word"));
        let share = false;
        Account {
            kind,
            share,
            auto: false,
            login,
        }
    }
    fn form(min: usize, max: usize, chars: Chars) -> NameForm {
        NameForm { min, max, chars }
    }

    #[test]
    fn ten_thousand_names_fit_and_follow_no_one_pattern() {
        let given: HashSet<&str> = include_str!("given_names.txt")
            .split_ascii_whitespace()
            .collect();
        let words: Vec<&str> = WORDS.split_ascii_whitespace().collect();
        assert!(words.len() >= 2000 && given.len() > 400);
        let all: HashSet<&str> = words.iter().copied().collect();
        assert_eq!(all.len(), words.len());
        for w in &words {
            assert!((3..=8).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_lowercase()));
            assert!(!given.contains(w), "{w} is a name");
        }
        let mut rng = StdRng::seed_from_u64(7);
        let (mut shapes, mut lengths, mut seen) = ([0; 7], [0; 15], HashSet::new());
        let f = form(1, 30, Chars::Word);
        for _ in 0..10_000 {
            let (shape, n) = name_of(&f, &mut rng);
            assert!(
                source_ok(&n, Some(&f)) && (7..=14).contains(&n.len()),
                "{n}"
            );
            let low = n.to_lowercase();
            assert!(
                !given.contains(&*low) && !low.contains("mote") && !year(&n),
                "{n}"
            );
            shapes[shape] += 1;
            lengths[n.len()] += 1;
            seen.insert(n);
        }
        assert!(shapes.iter().all(|n| (500..3333).contains(n)), "{shapes:?}");
        assert!(lengths[7..].iter().all(|n| *n > 800), "{lengths:?}");
        assert!(seen.len() > 9_900);
    }

    #[test]
    fn a_name_fits_a_narrow_form_too() {
        let mut rng = StdRng::seed_from_u64(7);
        for (min, max) in [(1, 1), (1, 3), (4, 5), (20, 24), (1, 64)] {
            for chars in [Chars::Ascii, Chars::Word, Chars::Any] {
                let f = form(min, max, chars);
                for _ in 0..20 {
                    let n = name(&f, &mut rng);
                    assert!(source_ok(&n, Some(&f)), "{n} {min} {max}");
                }
            }
        }
        for y in ["1940", "a2029", "x19991"] {
            assert!(year(y), "{y}");
        }
        for y in ["1939", "2030", "199", "19a99", "20 20"] {
            assert!(!year(y), "{y}");
        }
    }

    #[test]
    fn a_password_is_24_letters_and_digits_and_never_the_same() {
        let all: HashSet<String> = (0..1000).map(|_| password().unwrap()).collect();
        assert_eq!(all.len(), 1000);
        for p in all {
            assert!(p.len() == 24 && p.bytes().all(|b| b.is_ascii_alphanumeric()));
        }
    }

    #[test]
    fn a_login_has_a_name_of_their_form_and_a_password_of_some_length() {
        let f = facts();
        let long = "a".repeat(PASS_BYTES);
        // words of their own: while one lives it is in no line of the log, also not of the tests beside this one
        for (u, p) in [
            ("example name", "a-test-word"),
            ("example-n", &*long),
            ("example-n", "a-test-w\u{e9}rd"),
        ] {
            assert!(login(f, u, p).is_ok(), "{u}");
        }
        let long = "a".repeat(PASS_BYTES + 1);
        for (u, p, no) in [
            ("", "x", "user"),
            (" ", "x", "user"),
            ("\u{e9}", "x", "user"),
            ("a\nb", "x", "user"),
            (&*"a".repeat(31), "x", "user"),
            ("a", "", "pass"),
            ("a", "a\nb", "pass"),
            ("a", "a\0", "pass"),
            ("a", &*long, "pass"),
        ] {
            assert_eq!(login(f, u, p).err(), Some(no));
        }
    }

    #[test]
    fn a_kind_is_offered_only_where_the_facts_allow_it() {
        let mut f = *facts();
        assert!([Kind::Own, Kind::Kept, Kind::Fresh]
            .iter()
            .all(|k| k.fits(&f)));
        f.new_each_start = false;
        assert!(Kind::Kept.fits(&f) && !Kind::Fresh.fits(&f));
        (f.new_each_start, f.first_sign_in_makes_account) = (true, false);
        assert!(Kind::Own.fits(&f) && !Kind::Kept.fits(&f) && !Kind::Fresh.fits(&f));
        assert!(!Kind::Own.fits(plain()));
        for k in ["own", "kept", "fresh"] {
            assert_eq!(Kind::parse(k).unwrap().word(), k);
        }
        assert_eq!(Kind::parse("Own"), None);
    }

    #[test]
    fn three_names_an_hour_and_twelve_a_day() {
        let mut w = Who::default();
        for t in [NOW, NOW + 10, NOW + 20] {
            assert_eq!(w.next_name(t), t);
            w.count_name(t);
        }
        assert_eq!(w.next_name(NOW + 30), NOW + 3600);
        assert_eq!(w.next_name(NOW + 3600), NOW + 3600);
        let mut t = NOW + 3600;
        let mut made = 3;
        while w.next_name(t) - t < 7200 {
            t = w.next_name(t);
            w.count_name(t);
            made += 1;
        }
        assert_eq!((made, w.next_name(t)), (12, NOW + 86_400));
        assert_eq!(w.made.len(), 12);
        // a clock that was set back does not close it for years
        let mut w = Who::default();
        (0..3).for_each(|_| w.count_name(NOW * 2));
        assert_eq!(w.next_name(NOW), NOW + 3600);
        assert_eq!(
            w.next_name(NOW + 10),
            NOW + 3600,
            "and no later at each look"
        );
        assert_eq!(w.next_name(NOW + 3600), NOW + 3600);
    }

    #[test]
    fn a_name_that_somebody_has_gets_two_more_tries() {
        let mut w = Who::default();
        w.choose(one(Kind::Fresh, ""), false);
        for wait in [15, 120] {
            assert!(w.login().is_none(), "one has to be made");
            w.count_name(NOW);
            w.use_name(&Login::new("example-made", "a-test-word"));
            assert_eq!(w.json()["user"], "example-made");
            let r = w.refused(NetErr::Refused, NOW);
            assert_eq!(r, (After::Again(NOW + wait), false));
        }
        w.count_name(NOW);
        let (after, _) = w.refused(NetErr::BadName, NOW);
        assert_eq!(after, After::Stop("no-name"));
        assert!(w.current().is_none());
    }

    #[test]
    fn a_made_name_that_lapsed_is_made_anew_and_no_other_is() {
        let auto = |share| Account {
            auto: true,
            share,
            ..one(Kind::Kept, "example-made")
        };
        let mut w = Who::default();
        w.choose(auto(true), true);
        assert!(w.accepted());
        assert_eq!(
            w.refused(NetErr::Taken, NOW),
            (After::Again(NOW + 15), true)
        );
        assert!(w.auto_waits() && w.login().is_none() && w.shares());
        // the one before is there until another is taken: a crash here, and all of it begins anew
        assert_eq!(w.file(true)["account"]["user"], "example-made");
        assert_eq!(w.file(true)["next"], json!([]));
        w.put_auto(Some(Login::new("example-made-2", "a-test-word")));
        assert_eq!(
            w.refused(NetErr::Taken, NOW),
            (After::Again(NOW + 120), true)
        );
        w.put_auto(Some(Login::new("example-made-3", "a-test-word")));
        assert!(w.accepted());
        let v = w.file(true);
        assert_eq!(
            (&v["account"]["user"], &v["account"]["share"]),
            (&json!("example-made-3"), &json!(true))
        );
        // three in a row are the end of it
        for wait in [15, 120] {
            assert_eq!(w.refused(NetErr::Taken, NOW).0, After::Again(NOW + wait));
            w.put_auto(Some(Login::new("example-more", "a-test-word")));
        }
        assert_eq!(w.refused(NetErr::Taken, NOW).0, After::Stop("no-name"));

        // a ban is no lapsed name, and one that the owner chose is his to mend
        let mut w = Who::default();
        w.choose(auto(false), true);
        w.accepted();
        assert_eq!(w.refused(NetErr::Refused, NOW).0, After::Stop("denied"));
        // nor is it one when they say later that its password is wrong, also after a start
        let (_, after) = Who::parse(&w.file(true), facts()).unwrap();
        for mut w in [w, after] {
            assert_eq!(
                w.refused(NetErr::Taken, NOW),
                (After::Stop("wrong-password"), false)
            );
            assert!(!w.auto_waits());
            assert_eq!(w.login().unwrap().user(), "example-made");
        }
        for kind in [Kind::Own, Kind::Kept] {
            let mut w = Who::default();
            w.choose(one(kind, "example-name"), kind == Kind::Kept);
            w.accepted();
            let (after, _) = w.refused(NetErr::Taken, NOW);
            assert_eq!(after, After::Stop("wrong-password"));
            assert_eq!(w.login().unwrap().user(), "example-name");
        }
    }

    #[test]
    fn thrown_out_once_a_made_name_is_made_anew_and_no_other_is() {
        let mut w = Who::default();
        w.choose(one(Kind::Fresh, ""), false);
        w.use_name(&Login::new("example-made", "a-test-word"));
        assert!(w.accepted());
        assert!(w.login().is_some(), "a reconnect has the same name");
        let r = w.refused(NetErr::Elsewhere, NOW);
        assert_eq!((r, w.login().is_none()), ((After::Again(NOW), false), true));
        w.use_name(&Login::new("example-made-2", "a-test-word"));
        w.accepted();
        let (after, _) = w.refused(NetErr::Elsewhere, NOW);
        assert_eq!(after, After::Stop("elsewhere"));

        let mut w = Who::default();
        w.choose(one(Kind::Own, "example-name"), false);
        w.accepted();
        let (after, _) = w.refused(NetErr::Elsewhere, NOW);
        assert_eq!(after, After::Stop("elsewhere"));
        assert_eq!(w.json()["user"], "example-name", "it stays");
    }

    #[test]
    fn the_account_before_stays_until_the_next_is_taken() {
        let mut w = Who::default();
        w.choose(one(Kind::Own, "example-first"), false);
        assert_eq!(w.file(true)["next"], json!([]), "typed: not written yet");
        assert_eq!(w.json()["accepted"], false);
        assert!(w.accepted());
        w.choose(one(Kind::Kept, "example-second"), true);
        let v = w.file(true);
        assert_eq!(v["account"]["user"], "example-first");
        assert_eq!(v["next"][0]["user"], "example-second");
        // a crash here: the next start tries that very login
        let (on, mut again) = Who::parse(&v, facts()).unwrap();
        assert!(on && again.login().unwrap().user() == "example-second");
        assert_eq!(again.file(true), v);
        // silence is no refusal
        let r = again.refused(NetErr::Silent, NOW);
        assert_eq!(r, (After::Stop("silent"), false));
        assert_eq!(again.file(true), v);
        let r = again.refused(NetErr::Refused, NOW);
        assert_eq!(r, (After::Stop("wrong-password"), true));
        assert_eq!(again.login().unwrap().user(), "example-first");
        assert_eq!(again.file(true)["next"], json!([]));
        assert!(w.accepted());
        assert_eq!(w.file(true)["account"]["user"], "example-second");
    }

    #[test]
    fn a_name_of_this_run_is_there_again_when_the_next_account_is_refused() {
        for take_back in [false, true] {
            let mut w = Who::default();
            w.choose(one(Kind::Fresh, ""), false);
            w.use_name(&Login::new("example-made", "a-test-word"));
            w.accepted();
            let before = w.choose(one(Kind::Own, "example-other"), false);
            assert_eq!(w.login().unwrap().user(), "example-other");
            match take_back {
                true => w.unchoose(before.unwrap()),
                false => drop(w.refused(NetErr::Refused, NOW)),
            }
            assert_eq!(w.login().unwrap().user(), "example-made");
        }
    }

    #[test]
    fn a_made_password_that_waits_for_its_answer_outlives_what_is_tried_after_it() {
        let kept = |user: &str, pass: &str| Account {
            login: Some(Login::new(user, pass)),
            ..one(Kind::Kept, user)
        };
        let pass = |w: &Who| w.login().unwrap().pass().to_string();
        let mut w = Who::default();
        w.choose(kept("example-first", "a-first-word"), true);
        w.refused(NetErr::Silent, NOW);
        assert_eq!(w.denied(), Some("example-first"));
        // another one, refused: the first is there again, in the file as well
        w.choose(one(Kind::Own, "example-other"), false);
        assert_eq!(w.file(true)["next"][0]["pass"], "a-first-word");
        let r = w.refused(NetErr::Refused, NOW);
        assert_eq!(r, (After::Stop("wrong-password"), false));
        assert_eq!(
            (w.denied(), &*pass(&w)),
            (Some("example-other"), "a-first-word")
        );
        // another made one, taken back
        let before = w.choose(kept("example-second", "a-second-word"), true);
        assert_eq!(w.file(true)["next"].as_array().unwrap().len(), 2);
        w.unchoose(before.unwrap());
        assert_eq!(pass(&w), "a-first-word");
        // the same name again: the network may know it by the password that is there
        w.choose(kept("example-first", "a-third-word"), true);
        assert_eq!(pass(&w), "a-first-word");
        assert_eq!(w.next.len(), 1);
        assert_eq!(w.shown().as_deref(), Some("a-first-word"));
        assert!(w.accepted());
        w.choose(kept("example-first", "a-third-word"), true);
        assert_eq!(pass(&w), "a-first-word", "also of the account itself");
        // a newer one is taken: nothing waits any more
        w.choose(kept("example-second", "a-second-word"), true);
        w.accepted();
        assert_eq!(w.file(true)["next"], json!([]));
        assert_eq!(w.file(true)["account"]["pass"], "a-second-word");
        // and a full row takes no more, rather than let one go
        for i in 0..WAITING {
            assert!(w
                .choose(kept(&format!("example-{i}"), "a-word"), true)
                .is_some());
        }
        assert!(w.choose(kept("example-more", "a-word"), true).is_none());
        assert!(w.choose(kept("example-0", "a-word"), true).is_some());
        assert_eq!(w.next.len(), WAITING);
        // one that is typed or for this run is let through, and once it is taken nothing waits
        for a in [one(Kind::Own, "example-name"), one(Kind::Fresh, "")] {
            assert!(w.choose(a, false).is_some());
            assert_eq!(w.file(true)["next"].as_array().unwrap().len(), WAITING);
            assert!(w.choose(kept("example-more", "a-word"), true).is_none());
        }
        assert!(w.choose(one(Kind::Own, "example-name"), false).is_some() && w.accepted());
        assert!(w.choose(kept("example-more", "a-word"), true).is_some());
    }

    #[test]
    fn a_file_read_late_is_put_under_what_came_since() {
        let mut was = Who::default();
        was.choose(one(Kind::Own, "example-first"), false);
        was.accepted();
        was.choose(one(Kind::Kept, "example-second"), true);
        (0..11).for_each(|i| was.count_name(NOW + i));
        let mut w = Who::default();
        (0..3).for_each(|i| w.count_name(NOW + 100 + i));
        w.join(was);
        assert_eq!(w.login().unwrap().user(), "example-second");
        let v = w.file(true);
        assert_eq!(v["account"]["user"], "example-first");
        let made = v["made"].as_array().unwrap();
        assert_eq!(
            (made.len(), &made[0], &made[11]),
            (12, &json!(NOW + 2), &json!(NOW + 102))
        );
    }

    #[test]
    fn what_two_words_make_together_is_looked_at_too() {
        for n in [
            "lampornament",
            "canvaslute",
            "orbitcharcoal",
            "conegrouse",
            "sofagallery",
            "checkersexact",
            "menudeep",
            "C4n4lboat",
            "s3x",
            "s1ut",
            "5p1c",
        ] {
            assert!(never(n), "{n}");
        }
        for n in ["canvas-lamp", "orbit2417", "deepmenu", "cone.lamp"] {
            assert!(!never(n), "{n}");
        }
    }

    #[test]
    fn a_made_name_is_in_no_file_and_only_a_kept_password_is_shown() {
        let mut w = Who::default();
        w.choose(one(Kind::Fresh, ""), false);
        w.count_name(NOW);
        w.use_name(&Login::new("example-made", "a-made-word"));
        w.accepted();
        let text = w.file(true).to_string();
        assert!(!text.contains("example-made") && !text.contains("a-made-word"));
        assert_eq!(
            w.file(true)["account"],
            json!({ "kind": "fresh", "share": false })
        );
        assert_eq!(w.shown(), None);
        w.choose(one(Kind::Own, "example-name"), false);
        assert_eq!(w.shown(), None);
        w.choose(one(Kind::Kept, "example-name"), true);
        assert_eq!(w.shown().as_deref(), Some("a-test-word"));
        assert!(!w.json().to_string().contains("a-test-word"));
        w.forget(facts());
        assert_eq!(
            w.file(false),
            json!({ "v": 1, "on": false, "account": null, "next": [], "made": [NOW] })
        );
    }

    #[test]
    fn only_what_it_wrote_is_read() {
        let a =
            json!({ "kind": "own", "share": false, "user": "example-name", "pass": "a-test-word" });
        let k =
            json!({ "kind": "kept", "share": true, "user": "example-name", "pass": "a-test-word" });
        let good = json!({ "v": 1, "on": true, "account": a, "next": [k], "made": [1, 2] });
        assert_eq!(Who::parse(&good, facts()).unwrap().1.file(true), good);
        let mut searched = good.clone();
        searched["search"] = json!(true);
        let (_, mut who) = Who::parse(&searched, facts()).unwrap();
        assert!(who.search && who.file(true) == searched);
        who.forget(facts());
        assert!(who.search, "it is no part of the login");
        for bad in [json!(false), json!(1), json!(null)] {
            searched["search"] = bad;
            assert!(Who::parse(&searched, facts()).is_none());
        }
        let off = json!({ "v": 1, "on": true, "account": null, "next": [], "made": [] });
        assert!(Who::parse(&off, facts()).is_some());
        assert!(Who::parse(&good, plain()).is_none(), "no account there");
        assert!(Who::parse(&off, plain()).is_some());
        for (at, bad) in [
            ("/v", json!(2)),
            ("/on", json!(1)),
            ("/account", json!("own")),
            ("/account/kind", json!("fresh")),
            ("/account/kind", json!("mine")),
            ("/account/share", json!(1)),
            ("/account/user", json!("")),
            ("/account/user", json!("a\nb")),
            ("/account/pass", json!("")),
            ("/account/pass", json!(7)),
            ("/next", json!(null)),
            ("/next/0/kind", json!("own")),
            ("/next", json!(vec![good["next"][0].clone(); 9])),
            ("/made", json!({})),
            ("/made/0", json!(-1)),
            ("/made/0", json!("example")),
            ("/made", json!(vec![0; 13])),
        ] {
            let mut v = good.clone();
            *v.pointer_mut(at).unwrap() = bad.clone();
            assert!(Who::parse(&v, facts()).is_none(), "{at} {bad}");
        }
        for at in ["", "/account"] {
            let mut v = good.clone();
            v.pointer_mut(at).unwrap()["more"] = json!(1);
            assert!(Who::parse(&v, facts()).is_none(), "{at} more");
        }
        for key in ["v", "on", "account", "next", "made"] {
            let mut v = good.clone();
            v.as_object_mut().unwrap().remove(key);
            assert!(Who::parse(&v, facts()).is_none(), "{key}");
        }
    }

    #[test]
    fn presses_are_counted_in_both_times() {
        let limits = [(5, 600), (20, 86_400)];
        let mut p = Presses::default();
        for _ in 0..5 {
            assert_eq!(p.press(&limits, 100), Ok(()));
        }
        assert_eq!(p.press(&limits, 200), Err(500));
        for n in 1..4 {
            for _ in 0..5 {
                assert_eq!(p.press(&limits, 100 + n * 600), Ok(()));
            }
        }
        assert_eq!(p.press(&limits, 5000), Err(86_400 + 100 - 5000));
        assert_eq!(p.press(&limits, 86_500), Ok(()));
    }
}
