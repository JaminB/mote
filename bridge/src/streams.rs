//! Open torrent-backed reads: how many at once, and when a stuck one is ended (0.8.0).
//!
//! librqbit holds one of its blocking permits (`main::BLOCKING_PERMITS`) for the whole life of each
//! file stream it opens, and the same permits run piece writes, bitfield flushes, checks and adds.
//! The bridge caps its own streams below that, so reads can never take every permit and starve the
//! writes that would let them finish. A kept file is read from the keep directory, not through
//! librqbit, and takes no slot.

use std::{
    future::Future,
    io,
    pin::Pin,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, ReadBuf},
    sync::{OwnedSemaphorePermit, Semaphore},
    time::{sleep, Instant, Sleep},
};

/// Players and renderers reading through librqbit at once. A page opens one per player (two while
/// it seeks), so this is many tabs' worth.
pub const STREAM_SLOTS: usize = 24;
/// Peek reads (`?peek=1`) at once: apart from players, so a burst of tag and cover reads never
/// takes the slot a player needs.
pub const PEEK_SLOTS: usize = 8;
/// A read librqbit keeps waiting with no bytes for this long, for a file no viewing lease names,
/// is ended so its permit comes back.
pub const STALL: Duration = Duration::from_secs(10 * 60);

/// A slot for one more read, or the plain-text reason it is refused.
pub fn take(slots: &Arc<Semaphore>, peek: bool) -> Result<OwnedSemaphorePermit, String> {
    slots.clone().try_acquire_owned().map_err(|_| {
        if peek {
            format!("too many peek reads open (at most {PEEK_SLOTS}); try again later")
        } else {
            format!("too many streams open (at most {STREAM_SLOTS}); close a player and try again")
        }
    })
}

/// The slot a read takes before anything else is done for it: none for a kept file (read from the
/// keep directory, not through librqbit), a peek's from `peeks`, any other's from `players`.
pub fn admit(
    kept: bool,
    peek: bool,
    players: &Arc<Semaphore>,
    peeks: &Arc<Semaphore>,
) -> Result<Option<OwnedSemaphorePermit>, String> {
    if kept {
        return Ok(None);
    }
    take(if peek { peeks } else { players }, peek).map(Some)
}

/// A read that gives its slot back when it ends, and ends itself when it waited `limit` with no
/// bytes while `watched` says no lease names its file.
///
/// Only time spent waiting on the inner read counts: the timer starts at a `Pending` and stops
/// at the next answer. A player that stopped reading (paused, its buffer full) does not poll the
/// body at all, so it is never ended for that; a lease that names the file (watched or held idle)
/// keeps a waiting read open for as long as it lives.
pub struct Guarded<R> {
    inner: R,
    _slot: Option<OwnedSemaphorePermit>,
    limit: Duration,
    watched: Box<dyn Fn() -> bool + Send + Sync>,
    timer: Option<Pin<Box<Sleep>>>,
}

impl<R> Guarded<R> {
    pub fn new(
        inner: R,
        slot: Option<OwnedSemaphorePermit>,
        limit: Duration,
        watched: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Self {
        Guarded {
            inner,
            _slot: slot,
            limit,
            watched: Box::new(watched),
            timer: None,
        }
    }
}

impl<R: AsyncRead + Unpin> AsyncRead for Guarded<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = &mut *self;
        if let Poll::Ready(r) = Pin::new(&mut this.inner).poll_read(cx, buf) {
            this.timer = None;
            return Poll::Ready(r);
        }
        let limit = this.limit;
        let t = this.timer.get_or_insert_with(|| Box::pin(sleep(limit)));
        while t.as_mut().poll(cx).is_ready() {
            if !(this.watched)() {
                return Poll::Ready(Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "no data for 10 minutes and no viewing lease names the file",
                )));
            }
            t.as_mut().reset(Instant::now() + limit);
        }
        Poll::Pending
    }
}

/// A TV's read, counted in `n` while it waits for bytes (from before its first poll, so that the plan
/// made then already sees it): a TV that waits is as good as a page in touch (`store::page_alive`). One
/// that has its bytes, stopped reading or ended counts no more.
pub struct Waits<R> {
    inner: R,
    n: Option<Arc<AtomicUsize>>,
    on: bool,
}

impl<R> Waits<R> {
    /// `n`: `None` for a read that is not a TV's, or that waits for no peer.
    pub fn new(inner: R, n: Option<Arc<AtomicUsize>>) -> Self {
        let mut w = Waits {
            inner,
            n,
            on: false,
        };
        w.waiting(true);
        w
    }

    fn waiting(&mut self, on: bool) {
        let Some(n) = &self.n else { return };
        if std::mem::replace(&mut self.on, on) == on {
            return;
        }
        if on {
            n.fetch_add(1, Ordering::Relaxed);
        } else {
            n.fetch_sub(1, Ordering::Relaxed);
        }
    }
}

impl<R: AsyncRead + Unpin> AsyncRead for Waits<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let r = Pin::new(&mut self.inner).poll_read(cx, buf);
        self.waiting(r.is_pending());
        r
    }
}

impl<R> Drop for Waits<R> {
    fn drop(&mut self) {
        self.waiting(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn players_and_peeks_have_their_own_slots_and_a_refusal_says_why() {
        let players = Arc::new(Semaphore::new(STREAM_SLOTS));
        let peeks = Arc::new(Semaphore::new(PEEK_SLOTS));
        let held: Vec<_> = (0..STREAM_SLOTS)
            .map(|_| take(&players, false).unwrap())
            .collect();
        let e = take(&players, false).unwrap_err();
        assert!(e.contains("too many streams") && e.contains("24"), "{e}");
        // Players all in use: a peek still gets its own.
        let p = take(&peeks, true).unwrap();
        drop(p);
        let _all: Vec<_> = (0..PEEK_SLOTS)
            .map(|_| take(&peeks, true).unwrap())
            .collect();
        let e = take(&peeks, true).unwrap_err();
        assert!(
            e.contains("too many peek reads") && !e.contains("player"),
            "{e}"
        );
        // A read that ends gives its slot back.
        drop(held);
        assert!(take(&players, false).is_ok());
    }

    #[test]
    fn a_kept_file_takes_no_slot_and_a_peek_takes_its_own() {
        let players = Arc::new(Semaphore::new(0));
        let peeks = Arc::new(Semaphore::new(1));
        assert!(admit(true, false, &players, &peeks).unwrap().is_none());
        assert!(admit(true, true, &players, &peeks).unwrap().is_none());
        assert!(admit(false, false, &players, &peeks)
            .unwrap_err()
            .contains("streams"));
        let p = admit(false, true, &players, &peeks).unwrap();
        assert!(p.is_some() && peeks.available_permits() == 0);
        assert!(admit(false, true, &players, &peeks)
            .unwrap_err()
            .contains("peek reads"));
    }

    #[tokio::test]
    async fn a_guarded_read_gives_its_slot_back_when_it_ends() {
        let slots = Arc::new(Semaphore::new(1));
        let g = Guarded::new(
            &b"abc"[..],
            Some(take(&slots, false).unwrap()),
            STALL,
            || false,
        );
        assert_eq!(slots.available_permits(), 0);
        let mut g = g;
        let mut out = Vec::new();
        g.read_to_end(&mut out).await.unwrap();
        assert_eq!(out, b"abc");
        drop(g);
        assert_eq!(slots.available_permits(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_read_stuck_with_nobody_watching_ends_after_the_limit() {
        let (_tx, rx) = tokio::io::duplex(64);
        let mut g = Guarded::new(rx, None, STALL, || false);
        let t0 = Instant::now();
        let mut b = [0u8; 8];
        let e = g.read(&mut b).await.unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::TimedOut);
        assert_eq!(Instant::now() - t0, STALL);
    }

    #[tokio::test(start_paused = true)]
    async fn a_lease_keeps_a_waiting_read_open_until_it_ends() {
        let (_tx, rx) = tokio::io::duplex(64);
        let watched = Arc::new(AtomicBool::new(true));
        let w = watched.clone();
        let mut g = Guarded::new(rx, None, STALL, move || w.load(Ordering::SeqCst));
        let t0 = Instant::now();
        let mut b = [0u8; 8];
        // Watched for three limits: still waiting.
        assert!(tokio::time::timeout(STALL * 3, g.read(&mut b))
            .await
            .is_err());
        // The lease ends: the read ends at its next deadline, not at once.
        watched.store(false, Ordering::SeqCst);
        let e = g.read(&mut b).await.unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::TimedOut);
        assert_eq!(Instant::now() - t0, STALL * 4);
    }

    #[tokio::test(start_paused = true)]
    async fn bytes_restart_the_clock_and_a_reader_that_stops_reading_is_left_alone() {
        let (mut tx, rx) = tokio::io::duplex(64);
        let mut g = Guarded::new(rx, None, STALL, || false);
        let mut b = [0u8; 8];
        // Waits 9 minutes, then bytes arrive.
        assert!(
            tokio::time::timeout(STALL - Duration::from_secs(60), g.read(&mut b))
                .await
                .is_err()
        );
        tx.write_all(b"x").await.unwrap();
        assert_eq!(g.read(&mut b).await.unwrap(), 1);
        // The client stops reading for an hour (a paused player): nothing is counted meanwhile.
        tokio::time::sleep(Duration::from_secs(3600)).await;
        tx.write_all(b"y").await.unwrap();
        assert_eq!(g.read(&mut b).await.unwrap(), 1);
        // Waiting again: a fresh full limit, measured from this wait.
        let t1 = Instant::now();
        assert_eq!(
            g.read(&mut b).await.unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
        assert_eq!(Instant::now() - t1, STALL);
    }

    #[tokio::test]
    async fn a_tvs_read_counts_only_while_it_waits() {
        let n = Arc::new(AtomicUsize::new(0));
        let count = || n.load(Ordering::Relaxed);
        let (mut tx, rx) = tokio::io::duplex(64);
        let mut w = Waits::new(rx, Some(n.clone()));
        assert_eq!(count(), 1, "before its first poll");
        let mut b = [0u8; 8];
        tx.write_all(b"x").await.unwrap();
        assert_eq!(w.read(&mut b).await.unwrap(), 1);
        assert_eq!(
            count(),
            0,
            "it has its bytes; a TV that stops reading here is not counted"
        );
        for _ in 0..2 {
            let wait = tokio::time::timeout(Duration::from_millis(5), w.read(&mut b));
            assert!(wait.await.is_err());
            assert_eq!(count(), 1, "waits, counted once");
        }
        drop(w);
        assert_eq!(count(), 0, "ended while it waited");
        // any other read
        let (_tx, rx) = tokio::io::duplex(64);
        let mut w = Waits::new(rx, None);
        let wait = tokio::time::timeout(Duration::from_millis(5), w.read(&mut b));
        assert!(wait.await.is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn the_end_of_the_file_is_not_a_stall() {
        let (tx, rx) = tokio::io::duplex(64);
        drop(tx);
        let mut g = Guarded::new(rx, None, STALL, || false);
        let mut b = [0u8; 8];
        assert_eq!(g.read(&mut b).await.unwrap(), 0);
    }
}
