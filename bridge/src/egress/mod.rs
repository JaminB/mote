// One gate for all traffic (#273, #277): what the bridge sends for torrents and plugins goes out the way the owner
// allowed, or not at all: he can stop it by hand, hold it to a VPN or send it through a proxy.

mod ask;
mod bound;
pub(crate) mod clock;
mod dns;
pub mod finder;
mod gate;
mod http;
pub mod names;
mod proxied;
mod reach;
mod record;
mod remind;
#[allow(dead_code)]
// each goes into use with the file that reads it; the line goes with the last one
mod rules;
#[cfg(target_os = "linux")]
mod sample_linux;
#[cfg(target_os = "macos")]
mod sample_macos;
mod sample_poll;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod sample_unix;
#[cfg(windows)]
mod sample_windows;
mod socks;
#[cfg(test)]
mod sources;
mod stream;
mod tamper;
mod tie;
mod watch;
#[allow(dead_code)]
// until a VPN's own program is asked (`Asked`); and without `networks` nobody is `Purpose::Net`
mod way;

pub use ask::{own_computer, parse_ask, Ask, No, BODY_LIMIT};
pub use bound::{first, watch, HOLD};
pub use gate::{follow, opens, said, Gate, GateErr, Made, Place};
pub use http::{own_client, tied_to, tls, NoDns};
pub use names::places;
pub use proxied::{keep, pin_of, url, Tried};
pub use reach::Asked;
pub use record::ask_first;
#[cfg(all(test, feature = "networks"))]
pub use record::By;
#[cfg(windows)]
pub use sample_windows::routers;
#[cfg(test)]
pub(crate) use socks::testkit;
#[cfg_attr(not(feature = "networks"), allow(unused_imports))]
pub use stream::{cut, Cut, Dest, Never, NoStream, Stream};
pub use watch::AdapterId;
#[cfg(test)]
pub use watch::Kind;
#[cfg(all(test, feature = "networks"))]
pub use way::ProxyNow;
pub use way::{Pass, Purpose};
