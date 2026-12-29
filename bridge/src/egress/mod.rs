// One gate for all traffic (#273, #277): what the bridge sends for torrents and plugins goes out the way the owner
// allowed, or not at all. Built up in steps; nothing outside this directory uses it yet.

mod ask;
mod bound;
#[allow(dead_code)]
// until the gate asks how old a look is (G8)
mod clock;
mod gate;
mod http;
mod names;
mod proxied;
#[allow(dead_code)]
// until the gate reads it (G8)
mod record;
#[allow(dead_code)]
// each goes into use with the file that reads it; the line goes with the last one
mod rules;
#[cfg(target_os = "linux")]
#[allow(dead_code)]
mod sample_linux;
#[cfg(target_os = "macos")]
#[allow(dead_code)]
mod sample_macos;
#[allow(dead_code)]
// until the gate looks (G8); with it the systems' own below and above
mod sample_poll;
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[allow(dead_code)]
mod sample_unix;
#[cfg(windows)]
#[allow(dead_code)]
mod sample_windows;
mod socks;
#[cfg(test)]
mod sources;
mod tamper;
mod tie;
#[allow(dead_code)]
// until the gate looks at the connections (G8)
mod watch;
#[allow(dead_code)]
// until the gate decides by it (G8)
mod way;
