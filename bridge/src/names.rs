//! Name lookups that nobody has to wait for. The system's lookup cannot be cancelled, and without
//! an answer from the network it takes its time (5 s a try, often 20 s in all). On the runtime's
//! own blocking threads, as `tokio::net::lookup_host` does it, each end of the bridge waited for
//! it: the app waited, and after 30 s was told `hung`. Here each has a plain thread, which holds a name and
//! nothing of the bridge, and may outlive it.

use std::{
    io,
    net::{SocketAddr, ToSocketAddrs},
};

/// The addresses of `name`. Callers limit how many run at once.
pub async fn lookup(name: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let name = name.to_string();
    #[cfg(test)]
    let stuck = tests::stuck_here();
    std::thread::Builder::new()
        .name("mote-name".into())
        .spawn(move || {
            #[cfg(test)]
            tests::before(stuck, &name);
            #[cfg(test)]
            if !tests::here(&name) {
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
    use std::sync::{Condvar, Mutex};

    /// Lookups a bridge of `host.rs` asks for hang while there is a `Stuck`; how many do.
    static STUCK: (Mutex<Option<usize>>, Condvar) = (Mutex::new(None), Condvar::new());

    /// Only `host.rs`'s own tests make one, one at a time.
    #[cfg(not(windows))]
    pub struct Stuck;

    #[cfg(not(windows))]
    impl Stuck {
        pub fn new() -> Stuck {
            *STUCK.0.lock().unwrap() = Some(0);
            Stuck
        }

        pub fn count(&self) -> usize {
            STUCK.0.lock().unwrap().unwrap()
        }
    }

    #[cfg(not(windows))]
    impl Drop for Stuck {
        fn drop(&mut self) {
            *STUCK.0.lock().unwrap() = None;
            STUCK.1.notify_all();
        }
    }

    pub(super) fn stuck_here() -> bool {
        std::thread::current().name() == Some(crate::host::THREAD)
    }

    pub(super) fn before(stuck: bool, name: &str) {
        let mut g = STUCK.0.lock().unwrap();
        if !stuck || here(name) {
            return;
        }
        if let Some(n) = g.as_mut() {
            *n += 1;
        }
        while g.is_some() {
            g = STUCK.1.wait(g).unwrap();
        }
    }

    /// Tests ask the network for no name.
    pub(super) fn here(name: &str) -> bool {
        name == "localhost"
            || name.ends_with(".localhost")
            || name.parse::<std::net::IpAddr>().is_ok()
    }

    #[tokio::test]
    async fn a_name_is_answered_or_not_found() {
        let a = lookup("localhost", 7).await.unwrap();
        assert!(!a.is_empty() && a.iter().all(|a| a.ip().is_loopback() && a.port() == 7));
        let a = lookup("127.0.0.1", 7).await.unwrap();
        assert_eq!(a, ["127.0.0.1:7".parse().unwrap()]);
        assert!(lookup("tracker.example", 7).await.is_err());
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
                        for bad in ["lookup_host", "to_socket_addrs", "ToSocketAddrs"] {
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
