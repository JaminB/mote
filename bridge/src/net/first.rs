// A network that asks nobody to sign in (`Facts::makes_name`): the one place where a login is made without a press for it. Only a search
// that the owner typed or pressed, on this computer, comes here (`api.rs`), and nothing does at a start or from a timer.

use super::account::{name, password, Account, Kind, Past, Told, Who};
use super::driver::Login;
use super::facts::{music, Facts};
use super::layer::{unix, Net, No, State};
use crate::egress::{Never, Purpose};
use std::sync::Arc;
use std::time::Duration;

/// So long a first search waits for a certain way out, and with the sign-in for all of it.
const WAY: Duration = Duration::from_secs(5);
const ALL: Duration = Duration::from_secs(15);
const LOOK: Duration = Duration::from_millis(100);

/// Where such a network stands after a start or once it is turned on: without a login that was taken it waits for a search. -> is it on?
pub(super) fn waits(f: &Facts, on: bool, who: &mut Who) -> bool {
    let open = who.current().is_none() && who.first.past == Past::Open;
    if on && f.makes() && !who.taken() && (open || who.auto_waits()) {
        who.first.waits = true;
    }
    on && !who.first.waits
}

impl Net {
    /// A search that may turn the network on and make its login. `Ok`: `search` answers now, also when that is a refusal. No other
    /// network is changed by it.
    pub async fn connect_first(
        self: &Arc<Self>,
        n: usize,
        here: bool,
        own: impl Fn() -> Never + Send + 'static,
    ) -> Result<(), No> {
        if !self.facts(n).makes() || self.places.data.is_none() {
            return Ok(());
        }
        let until = tokio::time::Instant::now() + ALL;
        {
            let st = self.st();
            self.may_first(&st, n, here)?;
            if self.word(&st, n) == "ready" {
                return Ok(());
            }
        }
        self.way_out().await?;
        // to its end, also when the page goes away meanwhile
        let me = self.clone();
        let begun = tokio::spawn(async move { me.begin_first(n, here, own).await });
        // a slow disk is not waited for any longer than a slow network
        let begun = tokio::time::timeout_at(until, begun).await;
        let begun = begun.map_err(|_| No::new(409, "connecting"))?;
        begun.unwrap_or(Err(No::new(500, "not-saved")))?;
        while self.word(&self.st(), n) == "connecting" && tokio::time::Instant::now() < until {
            tokio::time::sleep(LOOK).await;
        }
        // the way was shut meanwhile, be it for a moment, so it waits for the next one. That is not the owner's "off".
        let waits = self.st().nets[n].who.first.waits;
        match waits {
            true => Err(No::new(409, "stopped")),
            false => Ok(()),
        }
    }

    fn may_first(&self, st: &State, n: usize, here: bool) -> Result<(), No> {
        let x = &st.nets[n];
        if !x.on && !x.who.first.waits {
            return Err(No::new(409, "off"));
        }
        match here || x.who.taken() {
            true => Ok(()),
            false => Err(No::new(403, "not-this-computer")),
        }
    }

    /// Until the gate lets networks out, for as long as it is not certain yet.
    async fn way_out(&self) -> Result<(), No> {
        let mut state = self.gate.state();
        let wait = async {
            loop {
                state.borrow_and_update();
                if self.gate.streams(Purpose::Net).0 {
                    return None;
                }
                let why = self.gate.why();
                if why != Some("starting") || state.changed().await.is_err() {
                    return Some(why);
                }
            }
        };
        match tokio::time::timeout(WAY, wait).await {
            Ok(None) => Ok(()),
            Ok(Some(Some("choose"))) => Err(No::new(409, "choose")),
            Ok(Some(_)) => Err(No::new(409, "stopped")),
            Err(_) => Err(No::new(409, "starting")),
        }
    }

    /// One at a time: of two searches at once the second finds what the first began.
    async fn begin_first(
        self: &Arc<Self>,
        n: usize,
        here: bool,
        own: impl Fn() -> Never,
    ) -> Result<(), No> {
        let _one = self.one[n].account.lock().await;
        // what is in there may be a login of the owner's, or that no name is to be made
        let me = self.clone();
        let read = tokio::task::spawn_blocking(move || me.read_late(n)).await;
        if !read.unwrap_or(false) {
            return Err(No::new(500, "not-saved"));
        }
        // A made name that nobody took may be in the memory alone: its write failed just as the way was shut. It is on the disk before
        // it is used, and until then the network is off.
        let unsent = {
            let who = &self.st().nets[n].who;
            who.first.waits && who.auto_waits()
        };
        if unsent {
            let me = self.clone();
            let saved = tokio::task::spawn_blocking(move || me.save_settings(n)).await;
            if !saved.unwrap_or(false) {
                return Err(No::new(500, "not-saved"));
            }
        }
        let t = unix();
        {
            let mut st = self.st();
            // turned off, forgotten or signed in while this waited
            self.may_first(&st, n, here)?;
            if st.nets[n].who.current().is_some() {
                self.after_silence(&mut st, n, here)?;
            }
            let x = &mut st.nets[n];
            if x.who.current().is_some() || x.who.first.past != Past::Open {
                let turned = std::mem::take(&mut x.who.first.waits);
                if turned {
                    x.on = true;
                    (x.since, x.tries, x.retry_at, x.silent) = (t, 0, None, 0);
                }
                drop(st);
                if turned {
                    self.save_or_owe(n, false);
                }
                self.poke.notify_one();
                return Ok(());
            }
            let at = x.who.next_name(t);
            if at > t {
                return Err(No(429, "too-many-names", Some(at - t)));
            }
            x.who.count_name(t);
        }
        let login = self.made_login(n).ok_or(No::new(500, "no-random"))?;
        let a = Account {
            kind: Kind::Kept,
            share: false,
            auto: true,
            login: Some(login),
        };
        let r = self.choose_and_go(n, a, true, own).await;
        if r == Err(No::new(500, "not-saved")) {
            // it was not sent, so it is none of the hour's three
            self.st().nets[n].who.uncount_name(t);
        }
        r
    }

    pub(super) fn made_login(&self, n: usize) -> Option<Login> {
        let form = self.facts(n).name_form.as_ref()?;
        Some(Login::new(&name(form, &mut rand::rng()), &password()?))
    }

    /// Its last plugin left: disconnected, and there again at the owner's next search. "Off" by the owner stays that.
    pub fn left(self: &Arc<Self>, n: usize) {
        if self.facts(n).makes() && self.places.data.is_some() {
            let mut st = self.st();
            let x = &mut st.nets[n];
            x.who.first.waits |= x.on;
        }
        self.turn_off(n);
    }

    /// The owner has seen that people share there.
    pub fn was_asked(self: &Arc<Self>, n: usize) {
        if !self.facts(n).makes() {
            return;
        }
        let new = {
            let told = &mut self.st().nets[n].who.first.told;
            std::mem::replace(told, Told::Yes) != Told::Yes
        };
        if new {
            self.save_or_owe(n, true);
        }
    }

    /// A file of this network is whole and what it says it is.
    pub(super) fn song(self: &Arc<Self>, st: &mut State, net: &str, name: &str) {
        let Some(n) = self.slot_of(net).filter(|n| self.facts(*n).makes()) else {
            return;
        };
        if music(name) && st.nets[n].who.song() {
            let me = self.clone();
            tokio::task::spawn_blocking(move || me.save_or_owe(n, true));
        }
    }
}
