//! Name lookups that nobody has to wait for. The system's lookup cannot be cancelled, and without
//! an answer from the network it takes its time (5 s a try, often 20 s in all). On the runtime's
//! own blocking threads, as `tokio::net::lookup_host` does it, each end of the bridge waited for
//! it: the app waited, and after 30 s was told `hung`. Here each has a plain thread, which holds a
//! name, its place, and nothing of the bridge, and may outlive it.

use std::{
    io,
    net::{SocketAddr, ToSocketAddrs},
    sync::{Arc, LazyLock},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// Lookups of tracker names at once, for loads and stream health together. `/fetch` has places of
/// its own (`fetch.rs`), so silent trackers never keep a plugin or an update waiting.
pub const PLACES: usize = 128;

/// The places for tracker names: one set for the whole process, so a bridge started again in its
/// app counts the threads the last one left.
pub fn places() -> Arc<Semaphore> {
    static ALL: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(PLACES)));
    ALL.clone()
}

/// The addresses of `name`. The thread gives `place` back when the system has answered, however
/// long ago the caller left: that alone limits how many threads there are.
pub async fn lookup(
    place: OwnedSemaphorePermit,
    name: &str,
    port: u16,
) -> io::Result<Vec<SocketAddr>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let name = name.to_string();
    #[cfg(test)]
    let who = tests::who(&name);
    std::thread::Builder::new()
        .name("mote-name".into())
        .spawn(move || {
            let _place = place;
            #[cfg(test)]
            if !tests::here(who, &name) {
                return;
            }
            let _ = tx.send(
                (name.as_str(), port)
                    .to_socket_addrs()
                    .map(Iterator::collect),
            );
        })?;
    // no answer at all only if the thread broke
    rx.await
        .unwrap_or_else(|_| Err(io::ErrorKind::NotFound.into()))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::{
        collections::HashMap,
        sync::{Condvar, Mutex},
    };

    /// Whose lookups hang now, and how many of them do.
    static STUCK: LazyLock<(Mutex<HashMap<&str, usize>>, Condvar)> =
        LazyLock::new(Default::default);

    /// The end of a name whose lookup hangs while there is a `Stuck` for it.
    pub const HANGS: &str = ".hangs.example";
    /// Another, for a test that counts who asks.
    pub const ASKED: &str = ".asked.example";
    /// And for the gate's.
    pub const HELD: &str = ".held.example";

    /// Lookups hang while it lives: of names ending in `HANGS`, `ASKED` or `HELD`, or all that a bridge of `host.rs`
    /// asks for (`THREAD`). One at a time of each.
    pub struct Stuck(&'static str);

    impl Stuck {
        pub fn new(who: &'static str) -> Stuck {
            assert!(STUCK.0.lock().unwrap().insert(who, 0).is_none());
            Stuck(who)
        }

        pub fn count(&self) -> usize {
            STUCK.0.lock().unwrap()[self.0]
        }
    }

    impl Drop for Stuck {
        fn drop(&mut self) {
            STUCK.0.lock().unwrap().remove(self.0);
            STUCK.1.notify_all();
        }
    }

    pub(super) fn who(name: &str) -> &'static str {
        let asks = std::thread::current();
        [HANGS, ASKED, HELD, crate::host::THREAD]
            .into_iter()
            .find(|w| name.ends_with(*w) || asks.name() == Some(*w))
            .unwrap_or("")
    }

    /// Hangs if it should, then: may the system be asked? Tests ask the network for no name.
    pub(super) fn here(who: &'static str, name: &str) -> bool {
        if name == "localhost"
            || name.ends_with(".localhost")
            || name.parse::<std::net::IpAddr>().is_ok()
        {
            return true;
        }
        let mut g = STUCK.0.lock().unwrap();
        if let Some(n) = g.get_mut(who) {
            *n += 1;
        }
        while g.contains_key(who) {
            g = STUCK.1.wait(g).unwrap();
        }
        false
    }

    async fn ask(name: &str) -> io::Result<Vec<SocketAddr>> {
        lookup(places().acquire_owned().await.unwrap(), name, 7).await
    }

    #[tokio::test]
    async fn a_name_is_answered_or_not_found() {
        let a = ask("localhost").await.unwrap();
        assert!(!a.is_empty() && a.iter().all(|a| a.ip().is_loopback() && a.port() == 7));
        let a = ask("127.0.0.1").await.unwrap();
        assert_eq!(a, ["127.0.0.1:7".parse().unwrap()]);
        assert!(ask("tracker.example").await.is_err());
    }

    /// Every other way would hold up the end of the bridge.
    #[test]
    fn nothing_else_looks_a_name_up() {
        fn scan(dir: &std::path::Path, seen: &mut usize) {
            for e in std::fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    scan(&p, seen);
                } else if p.extension().is_some_and(|x| x == "rs") && !p.ends_with("names.rs") {
                    *seen += 1;
                    for l in std::fs::read_to_string(&p).unwrap().lines() {
                        let code = l.split("//").next().unwrap();
                        for bad in ["lookup_host", "socket_addrs", "ToSocketAddrs"] {
                            assert!(!code.contains(bad), "{}: {l}", p.display());
                        }
                    }
                }
            }
        }
        let mut seen = 0;
        scan(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut seen,
        );
        assert!(seen > 30, "{seen}");
    }
}
