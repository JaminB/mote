// How long ago: a clock that goes on while the computer sleeps, so that a look from before a sleep is old after it.
// `Instant` stands still meanwhile on some systems. Nothing else in this directory reads a clock (a test scans).

/// A time of this run of the computer, in milliseconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Moment(u64);

/// `None`: the system gave no time. Whoever asks takes that as "too old" and "not long enough".
pub fn now() -> Option<Moment> {
    os::ms().map(Moment)
}

/// How long ago that was, to some 16 ms. Nothing without a clock: who measures looks at the clock itself as well.
pub fn gone(from: Option<Moment>) -> std::time::Duration {
    let ms = from.and_then(|f| f.until(now()?));
    std::time::Duration::from_millis(ms.unwrap_or(0))
}

impl Moment {
    /// Milliseconds from this one to a later one; `None` when the other is not later.
    pub fn until(self, later: Moment) -> Option<u64> {
        later.0.checked_sub(self.0)
    }

    #[cfg(test)]
    pub fn at(ms: u64) -> Moment {
        Moment(ms)
    }
}

#[cfg(windows)]
mod os {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount64() -> u64;
    }

    pub fn ms() -> Option<u64> {
        // SAFETY: takes nothing and cannot fail
        Some(unsafe { GetTickCount64() })
    }
}

#[cfg(unix)]
mod os {
    /// Its other clocks stand still in a sleep.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    const CLOCK: libc::clockid_t = libc::CLOCK_BOOTTIME;
    /// On macOS this one is `mach_continuous_time`.
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    const CLOCK: libc::clockid_t = libc::CLOCK_MONOTONIC_RAW;

    pub fn ms() -> Option<u64> {
        let mut t = std::mem::MaybeUninit::<libc::timespec>::zeroed();
        // SAFETY: `t` is a timespec of our own, and all zeroes is one
        let t = unsafe {
            if libc::clock_gettime(CLOCK, t.as_mut_ptr()) != 0 {
                return None;
            }
            t.assume_init()
        };
        let (s, ns) = (
            u64::try_from(t.tv_sec).ok()?,
            u64::try_from(t.tv_nsec).ok()?,
        );
        s.checked_mul(1000)?.checked_add(ns / 1_000_000)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_goes_on_and_never_back() {
        let a = now().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(120));
        let b = now().unwrap();
        // the clock of Windows moves in steps of up to 16 ms
        let gone = a.until(b).unwrap();
        assert!((100..60_000).contains(&gone), "{gone}");
        assert_eq!(b.until(a), None);
        assert_eq!(a.until(a), Some(0));
    }

    /// That it counts sleep cannot be tried in a test: these are the clocks of which the systems say so.
    #[test]
    fn the_clock_counts_sleep() {
        let here = include_str!("clock.rs");
        for call in [
            "GetTickCount64()",
            "libc::CLOCK_BOOTTIME;",
            "libc::CLOCK_MONOTONIC_RAW;",
        ] {
            assert!(here.contains(call), "{call}");
        }
    }
}
