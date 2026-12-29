// One gate for all traffic (#273, #277): what the bridge sends for torrents and plugins goes out the way the owner
// allowed, or not at all. Built up in steps: the stop by hand and a VPN hold work, a proxy (G13) only closes.

mod ask;
mod bound;
mod clock;
mod dns;
mod gate;
mod http;
pub mod names;
mod proxied;
#[allow(dead_code)]
// until a proxy can be set (G16)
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
mod tamper;
mod tie;
mod watch;
#[allow(dead_code)]
// until every way can be opened (G13)
mod way;

pub use ask::{own_computer, parse_ask, Ask, No, BODY_LIMIT};
pub use bound::{first, watch, HOLD};
pub use gate::{follow, opens, said, Gate, GateErr, Made, Place};
pub use http::{own_client, tls, NoDns};
pub use names::places;
pub use record::ask_first;
pub use watch::AdapterId;
#[cfg(test)]
pub use watch::Kind;
pub use way::{Pass, Purpose};
