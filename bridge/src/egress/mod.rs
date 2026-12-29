// One gate for all traffic (#273, #277): what the bridge sends for torrents and plugins goes out the way the owner
// allowed, or not at all. Built up in steps: the stop by hand works, a VPN hold (G11) and a proxy (G13) only close.

mod ask;
mod bound;
#[allow(dead_code)]
// until the connections are watched (G11)
mod clock;
mod gate;
mod http;
pub mod names;
mod proxied;
#[allow(dead_code)]
// until a VPN or a proxy can be set (G12, G16)
mod record;
#[allow(dead_code)]
// each goes into use with the file that reads it; the line goes with the last one
mod rules;
#[cfg(target_os = "linux")]
mod sample_linux;
#[cfg(target_os = "macos")]
mod sample_macos;
mod sample_poll;
#[cfg(windows)]
mod sample_windows;
mod socks;
#[cfg(test)]
mod sources;
mod tamper;
mod tie;
#[allow(dead_code)]
// until the connections are watched (G11)
mod watch;
#[allow(dead_code)]
// until every way can be opened (G11, G13)
mod way;

pub use gate::{follow, opens, said, Gate, GateErr, Made, Place, CAN};
pub use http::{own_client, tls, NoDns};
pub use names::places;
pub use way::{Pass, Purpose};
