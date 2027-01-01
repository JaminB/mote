// The only files that may open a socket, look a name up or start a program, held against the sources themselves.
//
// The code is read as words of the language, without its comments, texts and `#[cfg(test)]` items. So a type counts
// wherever it is named, also by a file that only passes one on: whoever writes `TcpStream` under another name has to
// write `TcpStream` first. What this cannot see is a new function in a file that is on the list already (its `why`
// is for the reviewer) and a path put together by a macro out of its parts. It guards against a slip, not against
// somebody who hides a socket on purpose, so forms that nobody writes by accident are left out: `#[cfg(test)]` on a
// generic parameter (it cuts too much there), an alias of `librqbit::Session` as an associated type, `type` made by a macro.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// Whatever makes a socket, a lookup, an HTTP client or an engine session, and the bridge's own functions that
/// send wherever they are told.
const NETWORK: &[&str] = &[
    "TcpStream",
    "TcpSocket",
    "TcpListener",
    "UdpSocket",
    "UnixStream",
    "UnixListener",
    "UnixDatagram",
    "UnixSocket",
    "named_pipe",
    "socket2",
    "tokio_socks",
    "HttpConnector",
    "from_raw_socket",
    "from_raw_fd",
    // written so for the test in names.rs, which reads this file too
    "lookup\x5fhost",
    "to_socket\x5faddrs",
    "ToSocket\x41ddrs",
    "socket\x5faddrs", // of a `Url`: asks the system for the name
    "NetworkInterface",
    "Client",
    "ClientBuilder",
    "reqwest::get",
    "reqwest::blocking",
    "Session::new",
    "new_with_opts",
    "DhtBuilder",
    "DhtState",
    "PersistentDht",
    "AddTorrent::Url",
    "from_url",
    "from_cli_argument",
    "names::lookup",
    "egress::own_client",
    "http::client",
    "fetch::run",
    "fetch::get_capped",
    "fetch::get_capped_if",
    "remotes::client",
    "remotes::client_from",
    // past a VPN, by the home network card: for a pair's bridge alone
    "remotes::client_on",
    "beside::send",
    // the notes between linked Motes
    "dhtnet::Dht",
    // Java's, from the Android app's library: a class by its name can be a socket
    "find_class",
    "load_class",
    "bind_java_type",
    "new_object",
    "call_method",
    "call_static_method",
];

/// Other programs, which open what they like.
const PROGRAMS: &[&str] = &["Command", "exec", "open::"];

/// Code that is not in this directory, or not Rust.
const ELSEWHERE: &[&str] = &["include!", "[path=", ",path=", "asm!", "global_asm!"];

/// A file, which of the words it holds, whose traffic it is, and why.
/// T torrents, P plugins, N networks beside BitTorrent, M the owner's other Motes and devices at home, U upkeep, L the page on this computer,
/// - nothing is sent.
type Row = (
    &'static str,
    &'static [&'static str],
    &'static str,
    &'static str,
);

const MAY_NETWORK: &[Row] = &[
    (
        "api.rs",
        &["TcpListener", "UdpSocket", "fetch::run"],
        "M, P",
        "the share listener and UDP 6683; `POST /fetch`, a plugin's",
    ),
    (
        "beside.rs",
        &["Client", "remotes::client", "remotes::client_on"],
        "M",
        "to a bridge that let this one in, at home: from the home network card when the usual way leads nowhere",
    ),
    (
        "dhtnet.rs",
        &["UdpSocket"],
        "M",
        "notes for linked Motes in the DHT: one socket, from the gate, by a held VPN alone",
    ),
    (
        "egress/bound.rs",
        &["TcpSocket", "TcpStream", "UdpSocket"],
        "T, P",
        "tied to the connection the owner chose; the questions for names go by them",
    ),
    (
        "egress/gate.rs",
        &["Client", "UdpSocket", "http::client", "names::lookup"],
        "T, P, U",
        "what torrents and plugins use in place of sockets of their own",
    ),
    (
        "egress/http.rs",
        &["Client", "ClientBuilder"],
        "T, P, U",
        "the client of every fetch, pinned; for a device at home too",
    ),
    (
        "egress/names.rs",
        &["to_socket\x5faddrs", "ToSocket\x41ddrs"],
        "T, P, U",
        "the one place that asks the system for a name; the gate calls it, and the watch over the proxy",
    ),
    (
        "egress/proxied.rs",
        &["TcpStream", "names::lookup"],
        "-",
        "the watch over the proxy: to the proxy alone, and its own name",
    ),
    (
        "egress/sample_poll.rs",
        &["UdpSocket"],
        "-",
        "connected to learn which way the system sends",
    ),
    (
        "egress/sample_unix.rs",
        &["from_raw_fd"],
        "-",
        "a socket to the system itself, which tells of changes",
    ),
    (
        "egress/stream.rs",
        &["TcpStream"],
        "N, P",
        "the one plain stream of a network beside BitTorrent, by the way that holds; the search for proxies (`finder.rs`) has its connections from it",
    ),
    (
        "testnet.rs",
        &["TcpStream", "TcpListener"],
        "L",
        "the scripted server of the invented networks, on this machine: in tests and the feature `test-drivers` only",
    ),
    (
        "egress/tie.rs",
        &["UdpSocket"],
        "-",
        "tied to loopback to learn whether this system lets it",
    ),
    (
        "healthnet.rs",
        &["UdpSocket"],
        "T",
        "stream health's one socket, from the gate",
    ),
    (
        "hello.rs",
        &["TcpListener", "TcpSocket", "TcpStream"],
        "L",
        "the door, on 127.0.0.1",
    ),
    (
        "lib.rs",
        &["TcpListener", "TcpSocket", "new_with_opts"],
        "T, L",
        "the engine's one session; the page's listener; is the incoming port free",
    ),
    (
        "nearby.rs",
        &["UdpSocket", "NetworkInterface", "remotes::client_from"],
        "M",
        "the search at home, this computer's adapters, asking other bridges",
    ),
    (
        "relay_pull.rs",
        &["beside::send"],
        "M",
        "pieces from the owner's other Motes",
    ),
    (
        "remotes.rs",
        &["Client", "beside::send"],
        "M",
        "the client for other bridges",
    ),
    (
        "share.rs",
        &["TcpListener", "TcpStream"],
        "M",
        "counts the connections of a listener it is given",
    ),
    (
        "ssdp.rs",
        &["UdpSocket", "egress::own_client"],
        "M",
        "the search for renderers, and their descriptions",
    ),
    (
        "store/mod.rs",
        &["AddTorrent::Url", "fetch::run"],
        "T, P",
        "a checked magnet for the engine, never a web address; a `.torrent` by address",
    ),
    (
        "tickets.rs",
        &["UdpSocket"],
        "-",
        "connected to learn this computer's own address",
    ),
    (
        "tracklist.rs",
        &["fetch::get_capped_if"],
        "U",
        "the daily tracker list",
    ),
    (
        "update.rs",
        &["fetch::get_capped"],
        "U",
        "the bridge's update",
    ),
];

const MAY_PROGRAMS: &[Row] = &[
    (
        "browser.rs",
        &["Command", "open::"],
        "L",
        "the page's link, in the browser",
    ),
    ("install.rs", &["Command", "exec"], "-", "the bridge itself"),
    ("lib.rs", &["Command"], "-", "the bridge itself"),
];

const MAY_ELSEWHERE: &[Row] = &[
    ("lib.rs", &["[path="], "-", "no_update.rs, beside it"),
    ("main.rs", &["include!"], "-", "lib.rs, beside it"),
];

/// The files those take in, as they are written there.
const MAY_FROM: &[(&str, &[&str])] = &[("lib.rs", &["no_update.rs"]), ("main.rs", &["lib.rs"])];

/// The system's own functions, declared by hand or called through `libc`: a socket can be had there too.
const MAY_SYSTEM: &[(&str, &[&str])] = &[
    (
        "browser.rs",
        &["CoInitializeEx", "CoUninitialize", "ShellExecuteExW"],
    ),
    (
        "egress/clock.rs",
        &[
            "CLOCK_BOOTTIME",
            "CLOCK_MONOTONIC_RAW",
            "GetTickCount64",
            "clock_gettime",
            "clockid_t",
            "timespec",
        ],
    ),
    ("egress/record.rs", &["MoveFileExW"]),
    (
        "egress/sample_linux.rs",
        &[
            "AF_NETLINK",
            "NETLINK_ROUTE",
            "SOCK_RAW",
            "bind",
            "sa_family_t",
            "sockaddr_nl",
            "socklen_t",
        ],
    ),
    (
        "egress/sample_macos.rs",
        &["AF_UNSPEC", "PF_ROUTE", "SOCK_RAW"],
    ),
    (
        "egress/sample_unix.rs",
        &[
            "AF_INET",
            "AF_INET6",
            "ENOBUFS",
            "FD_CLOEXEC",
            "F_SETFD",
            "F_SETFL",
            "IFF_RUNNING",
            "IFF_UP",
            "O_NONBLOCK",
            "c_uint",
            "fcntl",
            "freeifaddrs",
            "getifaddrs",
            "if_nametoindex",
            "recv",
            "sockaddr",
            "sockaddr_in",
            "sockaddr_in6",
            "socket",
        ],
    ),
    (
        "egress/sample_windows.rs",
        &[
            "CancelMibChangeNotify2",
            "GetAdaptersAddresses",
            "GetBestInterfaceEx",
            "GetIfEntry2",
            "IfOperStatusUp",
            "IpDadStateDeprecated",
            "IpDadStatePreferred",
            "MibDeleteInstance",
            "NotifyIpInterfaceChange",
            "NotifyRouteChange2",
            "NotifyUnicastIpAddressChange",
        ],
    ),
    (
        "egress/tie.rs",
        &[
            "IPPROTO_IP",
            "IP_BOUND_IF",
            "SOL_SOCKET",
            "SO_BINDTODEVICE",
            "c_int",
            "setsockopt",
            "socklen_t",
        ],
    ),
    ("hello.rs", &["setsockopt"]),
    ("lib.rs", &["RLIMIT_NOFILE", "getrlimit", "rlimit"]),
    (
        "neighbours.rs",
        &[
            "AF_INET",
            "CTL_NET",
            "FreeMibTable",
            "GetIpNetTable2",
            "NET_RT_FLAGS",
            "NlnsIncomplete",
            "PF_ROUTE",
            "RTF_LLINFO",
            "c_uint",
            "rt_msghdr",
            "size_t",
            "sysctl",
        ],
    ),
    (
        "owner.rs",
        &[
            "GetCurrentProcess",
            "GetExitCodeProcess",
            "GetExtendedTcpTable",
            "GetLengthSid",
            "GetProcessTimes",
            "GetSystemTimePreciseAsFileTime",
            "GetTokenInformation",
            "IsValidSid",
            "OpenProcess",
            "OpenProcessToken",
            "geteuid",
        ],
    ),
    ("share.rs", &["gethostname"]),
    (
        "space.rs",
        &[
            "GetDiskFreeSpaceExW",
            "GetVolumeNameForVolumeMountPointW",
            "GetVolumePathNameW",
            "statvfs",
        ],
    ),
    (
        "store/hole.rs",
        &[
            "DeviceIoControl",
            "FALLOC_FL_KEEP_SIZE",
            "FALLOC_FL_PUNCH_HOLE",
            "c_int",
            "fallocate64",
            "fcntl",
        ],
    ),
];

/// Every crate the bridge names. A new one that can open a socket needs its words above.
const CRATES: &[&str] = &[
    "aws-lc-rs",
    "axum",
    "crc32fast",
    "flate2",
    "hyper-util",
    "icu_normalizer",
    "libc",
    "librqbit",
    "miniz_oxide",
    "network-interface",
    "open",
    "rand",
    "reqwest",
    "rustls",
    "serde",
    "serde_json",
    "tokio",
    "tokio-stream",
    "tokio-util",
    "tower-http",
    "tracing",
    "url",
    "webpki-roots",
    "windows-sys",
    "winreg",
];

/// And the Android app's library.
const APP_CRATES: &[&str] = &["jni", "mote-bridge"];

// ---- reading ----

/// The words and signs of Rust source, without comments and lifetimes; a text is one word that starts with `"`.
fn tokens(src: &str) -> Vec<String> {
    let c: Vec<char> = src.chars().collect();
    let at = |i: usize| c.get(i).copied().unwrap_or('\0');
    let word = |c: char| c == '_' || c.is_alphanumeric();
    let text = |from: usize, to: usize| {
        format!("\"{}", c[from..to.min(c.len())].iter().collect::<String>())
    };
    let mut out: Vec<String> = vec![];
    let mut i = 0;
    while i < c.len() {
        let from = i;
        match at(i) {
            '/' if at(i + 1) == '/' => {
                while i < c.len() && at(i) != '\n' {
                    i += 1;
                }
            }
            '/' if at(i + 1) == '*' => {
                let mut deep = 0;
                loop {
                    match (at(i), at(i + 1)) {
                        ('/', '*') => (deep, i) = (deep + 1, i + 2),
                        ('*', '/') => (deep, i) = (deep - 1, i + 2),
                        _ => i += 1,
                    }
                    if deep == 0 || i >= c.len() {
                        break;
                    }
                }
            }
            '"' => {
                i = text_end(&c, i);
                out.push(text(from + 1, i - 1));
            }
            '\'' if at(i + 1) == '\\' => {
                i += 3;
                while i < c.len() && at(i) != '\'' {
                    i += 1;
                }
                i += 1;
            }
            '\'' if at(i + 2) == '\'' => i += 3,
            '\'' => {
                i += 1;
                while word(at(i)) {
                    i += 1;
                }
            }
            a if word(a) => {
                while word(at(i)) {
                    i += 1;
                }
                let w: String = c[from..i].iter().collect();
                let raw = matches!(&w[..], "r" | "br" | "cr");
                let hashes = c[i..].iter().take_while(|c| **c == '#').count();
                if raw && at(i + hashes) == '"' {
                    let end: Vec<char> = std::iter::once('"')
                        .chain(std::iter::repeat_n('#', hashes))
                        .collect();
                    i += hashes + 1;
                    let inner = i;
                    while i < c.len() && !c[i..].starts_with(&end) {
                        i += 1;
                    }
                    out.push(text(inner, i));
                    i += end.len();
                } else if w == "r" && hashes == 1 {
                    i += 1; // r#word is the word, but no keyword
                    let name: String = c[i..].iter().take_while(|c| word(**c)).collect();
                    if matches!(&name[..], "type" | "use" | "impl" | "mod" | "extern") {
                        i += name.len();
                        out.push(format!("r#{name}"));
                    }
                } else if matches!(&w[..], "b" | "c") && at(i) == '"' {
                    i = text_end(&c, i);
                    out.push("\"".into());
                } else {
                    out.push(w);
                }
            }
            ':' if at(i + 1) == ':' => {
                i += 2;
                // `A::<'_>::B` is `A::B`
                if out.last().is_none_or(|w| w != "::") {
                    out.push("::".into());
                }
            }
            a => {
                i += 1;
                // `<Session>::new` is `Session::new`
                if !a.is_whitespace() && a != '<' && a != '>' {
                    out.push(a.into());
                }
            }
        }
    }
    out
}

fn text_end(c: &[char], quote: usize) -> usize {
    let mut i = quote + 1;
    while i < c.len() && c[i] != '"' {
        i += if c[i] == '\\' { 2 } else { 1 };
    }
    i + 1
}

/// The end of the bracket that opens at `i`.
fn close(t: &[String], i: usize) -> usize {
    let mut deep = 0;
    for (n, w) in t.iter().enumerate().skip(i) {
        match &w[..] {
            "(" | "[" | "{" => deep += 1,
            ")" | "]" | "}" => deep -= 1,
            _ => {}
        }
        if deep == 0 {
            return n;
        }
    }
    t.len().saturating_sub(1)
}

/// Is what stands under this `cfg` there in tests only?
fn only_in_tests(pred: &[String]) -> bool {
    let inner = || {
        let mut parts = vec![];
        let (mut deep, mut from) = (0, 2);
        for i in 2..pred.len() {
            match &pred[i][..] {
                "(" => deep += 1,
                ")" if deep > 0 => deep -= 1,
                "," | ")" if deep == 0 => {
                    if i > from {
                        parts.push(&pred[from..i]);
                    }
                    from = i + 1;
                }
                _ => {}
            }
        }
        parts
    };
    match pred.first().map(String::as_str) {
        Some("test") => pred.len() == 1,
        Some("all") => inner().into_iter().any(only_in_tests),
        Some("any") => !inner().is_empty() && inner().into_iter().all(only_in_tests),
        _ => false,
    }
}

/// Without the items that are there in tests only, and the names of the test-only modules in files of their own.
/// Where the end of an item is not plain the cut is too short, never too long: that makes the test fail, not pass.
fn without_tests(t: &[String]) -> (Vec<String>, Vec<String>) {
    let (mut out, mut files) = (vec![], vec![]);
    let mut i = 0;
    while i < t.len() {
        if t[i] != "#" || t.get(i + 1).is_none_or(|w| w != "[") {
            out.push(t[i].clone());
            i += 1;
            continue;
        }
        let end = close(t, i + 1);
        let cut = t[i + 2] == "cfg" && end > i + 5 && only_in_tests(&t[i + 4..end - 1]);
        if !cut {
            out.extend_from_slice(&t[i..=end]);
            i = end + 1;
            continue;
        }
        let from = end + 1;
        i = from;
        while i < t.len() {
            match &t[i][..] {
                "{" => {
                    i = close(t, i) + 1;
                    break;
                }
                "(" | "[" => i = close(t, i) + 1,
                ")" | "]" | "}" => break,
                ";" | "," => {
                    i += 1;
                    break;
                }
                _ => i += 1,
            }
        }
        let item = &t[from..i.min(t.len())];
        if let [.., m, name, end] = item {
            if m == "mod" && end == ";" {
                files.push(name.clone());
            }
        }
    }
    (out, files)
}

/// One `use` as whole paths, each ended by `;`, and what it gives another name, with that name.
fn paths(
    t: &[String],
    pre: &[String],
    out: &mut Vec<String>,
    renamed: &mut Vec<(String, String)>,
) -> usize {
    let mut path = pre.to_vec();
    let mut i = 0;
    while i < t.len() {
        match &t[i][..] {
            "::" => {}
            "{" => {
                i += 1;
                while i < t.len() && t[i] != "}" {
                    match paths(&t[i..], &path, out, renamed) {
                        0 => return i + 1, // no `use` that Rust would take
                        n => i += n,
                    }
                    if t.get(i).is_some_and(|w| w == ",") {
                        i += 1;
                    }
                }
                return i + 1;
            }
            "as" => {
                renamed.extend(path.last().cloned().zip(t.get(i + 1).cloned()));
                i += 1;
            }
            "self" if !pre.is_empty() => {}
            "," | "}" | ";" => break,
            w => path.push(w.into()),
        }
        i += 1;
    }
    out.extend(path.join("\0::\0").split('\0').map(String::from));
    out.push(";".into());
    i
}

/// A file as the tests below read it: its code, then every `use` once more as whole paths.
struct Code {
    t: Vec<String>,
    /// Names given away under another name or to other files, where this test would not find them.
    hidden: Vec<String>,
    /// The files it takes in by `include!` and `path`; `?` for one that is not written out.
    from: Vec<String>,
    test_files: Vec<String>,
}

/// The code of these files, and the texts brought down to their `"`.
fn taken_in(t: &mut [String]) -> Vec<String> {
    let mut from = vec![];
    for i in 0..t.len() {
        let is = |n: usize, w: &str| t.get(i + n).is_some_and(|x| x == w);
        let path = (is(0, "[") || is(0, ",")) && is(1, "path") && is(2, "=");
        if path || (is(0, "include") && is(1, "!")) {
            let text = t.get(i + 3).and_then(|w| w.strip_prefix('"'));
            from.push(text.unwrap_or("?").to_string());
        }
    }
    for w in t.iter_mut().filter(|w| w.starts_with('"')) {
        w.truncate(1);
    }
    from
}

/// Can an item, such as a `use`, begin at `i`?
fn begins(t: &[String], i: usize) -> bool {
    i == 0
        || matches!(
            &t[i - 1][..],
            ";" | "{" | "}" | "]" | ")" | "pub" | "unsafe"
        )
}

/// Which `type` lines stand right in an `impl`: what they name is named in this file, and its row covers it.
fn associated(t: &[String]) -> BTreeSet<usize> {
    let mut out = BTreeSet::new();
    for i in (0..t.len()).filter(|i| t[*i] == "impl" && begins(t, *i)) {
        let Some(open) = (i..t.len()).find(|n| t[*n] == "{") else {
            continue;
        };
        let (end, mut n) = (close(t, open), open + 1);
        while n < end {
            match &t[n][..] {
                "(" | "[" | "{" => n = close(t, n),
                "type" => {
                    out.insert(n);
                }
                _ => {}
            }
            n += 1;
        }
    }
    out
}

fn code(src: &str) -> Code {
    let (mut t, mut test_files) = without_tests(&tokens(src));
    let from = taken_in(&mut t);
    // files below this one, which see what it brings in
    let parent = t.windows(3).any(|w| w[0] == "mod" && w[2] == ";");
    let associated = associated(&t);
    // a module that has a second line without the `cfg` is in the program
    test_files.retain(|f| {
        !t.windows(3)
            .any(|w| w[0] == "mod" && w[1] == *f && w[2] == ";")
    });
    let known: BTreeSet<&str> = NETWORK
        .iter()
        .chain(PROGRAMS)
        .chain(ELSEWHERE.iter().filter(|w| w.ends_with('!')))
        .chain(&["libc"])
        .map(|w| w.trim_end_matches('!'))
        .map(|w| w.split("::").next().unwrap())
        .collect();
    let (mut whole, mut renamed, mut hidden) = (vec![], vec![], vec![]);
    for i in 0..t.len() {
        let said = || t[i..].iter().take_while(|w| *w != ";");
        if t[i] == "use" && begins(&t, i) {
            let (mut p, mut new) = (vec![], vec![]);
            paths(&t[i + 1..], &[], &mut p, &mut new);
            let public = i > 0 && (t[i - 1] == "pub" || t[i - 1] == ")");
            let one_of = |w: &String| known.contains(&w[..]);
            // handed on: a file that takes it from here would not name it
            for one in p.split(|w| w == ";") {
                let mut named = NETWORK.iter().chain(PROGRAMS).filter(|w| holds(one, w));
                let hides = match public {
                    true => named.next().is_some() || one.last().is_some_and(one_of),
                    // a type keeps its name in the files below, a function loses its module's
                    false => parent && named.any(|w| w.contains("::")),
                };
                if hides {
                    hidden.push(one.concat());
                }
            }
            let macros = ["include", "asm", "global_asm"];
            let other = |own: &String| (parent && one_of(own)) || macros.contains(&&own[..]);
            hidden.extend(
                new.iter()
                    .filter(|(own, _)| other(own))
                    .map(|(own, new)| format!("{own} as {new}")),
            );
            whole.append(&mut p);
            renamed.append(&mut new);
        } else if (t[i] == "type" && !associated.contains(&i))
            || (t[i] == "extern" && t[i + 1] == "crate")
        {
            hidden.extend(said().filter(|w| known.contains(&w[..])).cloned());
        }
    }
    t.push(";".into());
    t.append(&mut whole);
    // what is reached under its new name, once more under its own
    for (own, new) in renamed.iter().filter(|(own, _)| known.contains(&own[..])) {
        for i in 0..t.len() - 2 {
            if t[i] == *new && t[i + 1] == "::" {
                let of = [own.clone(), "::".into(), t[i + 2].clone(), ";".into()];
                t.extend(of);
            }
        }
    }
    // all of a module at once: its functions would then stand alone
    let all = t
        .windows(3)
        .filter(|w| w[1] == "::" && w[2] == "*" && known.contains(&w[0][..]));
    hidden.extend(all.map(|w| w.concat()));
    Code {
        t,
        hidden,
        from,
        test_files,
    }
}

/// The crates a `Cargo.toml` names for the program.
fn crates(toml: &str) -> Result<Vec<String>, String> {
    let mut on = false;
    let mut names = BTreeSet::new();
    for l in toml.lines().map(str::trim) {
        if l.starts_with('[') {
            let l = l.split('#').next().unwrap().trim_end();
            let tests = l.starts_with("[dev-dependencies");
            if l.contains("dependencies.") && !tests {
                return Err(format!("{l}: write it as one line below [dependencies]"));
            }
            on = l.ends_with("dependencies]") && !tests;
        } else if let (true, Some((name, what))) = (on && !l.starts_with('#'), l.split_once('=')) {
            if what.contains("package") {
                return Err(format!("{name} under another name"));
            }
            names.insert(name.trim().to_string());
        }
    }
    Ok(names.into_iter().collect())
}

fn holds(t: &[String], word: &str) -> bool {
    let w = tokens(word);
    t.windows(w.len()).any(|x| x == w)
}

/// The system functions this code declares or takes from `libc` or `windows_sys`. Of the last without the names in
/// capitals: those are its constants and types.
fn system(t: &[String]) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for i in 0..t.len() {
        if t[i] == "libc" && t.get(i + 1).is_some_and(|w| w == "::") {
            out.insert(t[i + 2].clone());
        }
        if t[i] == "windows_sys" {
            let mut parts = t[i..].chunk_by(|a, b| (a == "::") != (b == "::"));
            // up to a `{` only: each name in it follows as a whole path
            let last = parts.next().and_then(|p| p.last());
            let small = |w: &&String| *w == "*" || w.chars().any(char::is_lowercase);
            out.extend(last.filter(small).cloned());
        }
        if t[i] != "extern" {
            continue;
        }
        let open = i + 1 + usize::from(t[i + 1] == "\"");
        if t[open] == "{" {
            let block = &t[open..close(t, open)];
            let names = block.windows(2).filter(|w| w[0] == "fn");
            out.extend(names.map(|w| w[1].clone()));
        }
    }
    out
}

/// Every file of the bridge that is in the program, and of its library in the Android app, by its path from
/// `bridge/src`.
fn sources() -> BTreeMap<String, Code> {
    fn read(dir: &Path, pre: &str, out: &mut BTreeMap<String, Code>, tests: &mut Vec<String>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            let name = p.file_name().unwrap().to_str().unwrap();
            if p.is_dir() {
                read(&p, &format!("{pre}{name}/"), out, tests);
            } else if let Some(stem) = name.strip_suffix(".rs") {
                let c = code(&std::fs::read_to_string(&p).unwrap());
                let below = match stem {
                    "mod" | "lib" | "main" => pre.to_string(),
                    _ => format!("{pre}{stem}/"),
                };
                tests.extend(c.test_files.iter().map(|f| format!("{below}{f}.rs")));
                out.insert(format!("{pre}{name}"), c);
            }
        }
    }
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    let (mut out, mut tests) = (BTreeMap::new(), vec![]);
    read(&here.join("src"), "", &mut out, &mut tests);
    let app = "../android/bridge-jni/src/";
    read(&here.join(app), app, &mut out, &mut tests);
    for t in tests {
        assert!(out.remove(&t).is_some(), "{t} is in a file of its own");
    }
    out
}

/// Where the code and the table differ, both ways.
fn differ(all: &BTreeMap<String, Code>, words: &[&str], table: &[Row]) -> Vec<String> {
    let mut out = vec![];
    for (file, c) in all {
        let has: BTreeSet<&str> = words.iter().copied().filter(|w| holds(&c.t, w)).collect();
        let row = table.iter().find(|r| r.0 == file);
        let may: BTreeSet<&str> = row
            .map(|r| r.1.iter().copied().collect())
            .unwrap_or_default();
        out.extend(has.difference(&may).map(|w| format!("{file} holds {w}")));
        out.extend(
            may.difference(&has)
                .map(|w| format!("{file} no longer holds {w}")),
        );
    }
    let gone = table.iter().filter(|r| !all.contains_key(r.0));
    out.extend(gone.map(|r| format!("{} is no file", r.0)));
    out
}

/// What the networks of #293 are held to: no word of any list, no function of the system.
fn net_opens(all: &BTreeMap<String, Code>) -> Vec<String> {
    let mut out = vec![];
    for (file, c) in all.iter().filter(|(f, _)| f.starts_with("net/")) {
        let words = NETWORK.iter().chain(PROGRAMS).chain(ELSEWHERE);
        out.extend(
            words
                .filter(|w| holds(&c.t, w))
                .map(|w| format!("{file} holds {w}")),
        );
        out.extend(system(&c.t).iter().map(|f| format!("{file} calls {f}")));
    }
    out
}

// ---- the tests ----

/// A new place that opens a socket needs a row, and a row says whose traffic it is: what is a torrent's or a
/// plugin's belongs behind the gate.
#[test]
fn only_these_files_reach_the_network() {
    let all = sources();
    assert!(all.len() > 60, "{}", all.len());
    let none = Vec::<String>::new();
    assert_eq!(differ(&all, NETWORK, MAY_NETWORK), none);
    assert_eq!(differ(&all, PROGRAMS, MAY_PROGRAMS), none);
    assert_eq!(differ(&all, ELSEWHERE, MAY_ELSEWHERE), none);
    let from: Vec<(&str, Vec<&str>)> = all
        .iter()
        .filter(|(_, c)| !c.from.is_empty())
        .map(|(f, c)| (&f[..], c.from.iter().map(String::as_str).collect()))
        .collect();
    let may: Vec<_> = MAY_FROM.iter().map(|(f, s)| (*f, s.to_vec())).collect();
    assert_eq!(from, may);
    let hidden: Vec<_> = all
        .iter()
        .filter(|(_, c)| !c.hidden.is_empty())
        .map(|(f, c)| (f, &c.hidden))
        .collect();
    assert!(hidden.is_empty(), "under another name: {hidden:?}");
    let system: Vec<(&str, Vec<String>)> = all
        .iter()
        .map(|(f, c)| (&f[..], system(&c.t).into_iter().collect()))
        .filter(|(_, s): &(_, Vec<_>)| !s.is_empty())
        .collect();
    let may: Vec<(&str, Vec<String>)> = MAY_SYSTEM
        .iter()
        .map(|(f, s)| (*f, s.iter().map(|s| s.to_string()).collect()))
        .collect();
    assert_eq!(system, may);
}

#[test]
fn no_net_code_opens_a_socket() {
    assert_eq!(net_opens(&sources()), Vec::<String>::new());
    let one = |f: &str, s: &str| net_opens(&BTreeMap::from([(f.to_string(), code(s))]));
    let bad = "async fn f() { tokio::net::TcpStream::connect(a).await }";
    assert_eq!(one("net/chat.rs", bad), ["net/chat.rs holds TcpStream"]);
    assert_eq!(
        one("net/a/b.rs", "fn f() { unsafe { libc::socket(2, 1, 0) } }").len(),
        1
    );
    for windows in [
        "use windows_sys::Win32::Networking::WinSock::{connect, AF_INET};",
        "fn f() { unsafe { windows_sys::Win32::Networking::WinSock::connect(s, a, n) } }",
        "use windows_sys::Win32::Networking::WinSock::*;",
    ] {
        assert_eq!(one("net/chat.rs", windows).len(), 1, "{windows}");
    }
    assert!(one("api.rs", bad).is_empty(), "the table's, not this one's");
    assert!(one(
        "net/chat.rs",
        "async fn f(g: &Gate) { g.connect(to, who).await }"
    )
    .is_empty());
}

/// The way past a VPN (`beside.rs`) is for a request to a Mote that let this one in. What makes a client for it, what
/// goes by it and the card itself have one place each, and none of them is the gate's, a plugin's or a network's.
#[test]
fn nothing_but_a_linked_motes_connection_goes_beside_a_vpn() {
    let all = sources();
    let who = |w: &str| -> Vec<&str> {
        let its = all.iter().filter(|(_, c)| holds(&c.t, w));
        its.map(|(f, _)| &f[..]).collect()
    };
    assert_eq!(who("beside::send"), ["relay_pull.rs", "remotes.rs"]);
    assert_eq!(who("remotes::client_on"), ["beside.rs"]);
    // what ties a client to an adapter: the gate's own file, and the one client above
    assert_eq!(
        who("tied_to"),
        ["egress/http.rs", "egress/mod.rs", "remotes.rs"]
    );
    let c = &all["beside.rs"].t;
    let made = c
        .windows(3)
        .filter(|w| w[0] == "Card" && w[1] == "{" && w[2] == "ip");
    // the type, whose fields nobody else can fill in, and the one place that decides
    assert_eq!(made.count(), 2);
    assert!(holds(c, "h: &Host"), "it takes a pair");
    let gate = all.iter().filter(|(f, _)| f.starts_with("egress/"));
    assert!(gate.clone().count() > 10);
    for (f, c) in gate {
        assert!(!holds(&c.t, "beside"), "{f}");
    }
}

/// The notes of #422 are built and not in use: no other file names them, so a running bridge sends nothing for them. What
/// puts them to use changes this test, and brings the switch.
#[test]
fn nothing_calls_the_notes_yet() {
    let all = sources();
    let own = ["dhtnet.rs", "dhtnote.rs", "dhtwire.rs"];
    for w in ["dhtnet", "dhtnote", "dhtwire"] {
        let its = all
            .iter()
            .filter(|(f, c)| !own.contains(&&f[..]) && holds(&c.t, w));
        assert_eq!(its.map(|(f, _)| &f[..]).collect::<Vec<_>>(), ["lib.rs"]);
        // there as `mod` and no more
        let said = all["lib.rs"].t.iter().filter(|x| *x == w).count();
        assert!(
            said == 1 && holds(&all["lib.rs"].t, &format!("mod {w};")),
            "{w}"
        );
    }
    let asks = all.iter().filter(|(_, c)| holds(&c.t, "Purpose::Note"));
    let asks: Vec<&str> = asks.map(|(f, _)| &f[..]).collect();
    assert_eq!(asks, ["dhtnet.rs", "egress/way.rs"]);
    // and that one has its socket from the gate, never by itself
    assert!(holds(&all["dhtnet.rs"].t, "gate.udp"));
    assert!(!holds(&all["dhtnet.rs"].t, "UdpSocket::bind"));
}

/// The gate's ages come from `egress/clock.rs`, which counts sleep. `decide` gets ages and never a time.
#[test]
fn only_the_clock_reads_a_clock() {
    let words = ["Instant", "SystemTime", "clock_gettime", "GetTickCount64"];
    let all = sources();
    let mut own = all.iter().filter(|(f, _)| f.starts_with("egress/"));
    assert!(own.clone().any(|(f, _)| f == "egress/way.rs"));
    let reads = |t: &[String]| words.iter().any(|w| holds(t, w));
    assert!(reads(
        &code("fn f() { let t = tokio::time::Instant::now(); }").t
    ));
    let who: Vec<&String> = own
        .by_ref()
        .filter(|(_, c)| reads(&c.t))
        .map(|(f, _)| f)
        .collect();
    assert_eq!(who, ["egress/clock.rs"]);
    let way = &all["egress/way.rs"].t;
    assert!(!holds(way, "clock"), "decide gets ages, never a time");
}

#[test]
fn a_new_crate_is_looked_at() {
    let here = Path::new(env!("CARGO_MANIFEST_DIR"));
    let of = |p: &str| crates(&std::fs::read_to_string(here.join(p)).unwrap()).unwrap();
    assert_eq!(of("Cargo.toml"), CRATES);
    assert_eq!(of("../android/bridge-jni/Cargo.toml"), APP_CRATES);
}

#[test]
fn the_table_has_no_stale_row() {
    let all = BTreeMap::from([
        ("a.rs".to_string(), code("fn a(s: TcpStream) {}")),
        ("b.rs".to_string(), code("fn b() {}")),
    ]);
    let of = |t: &[Row]| differ(&all, NETWORK, t);
    assert!(of(&[("a.rs", &["TcpStream"], "T", "")]).is_empty());
    assert_eq!(of(&[]), ["a.rs holds TcpStream"]);
    assert_eq!(
        of(&[("a.rs", &["TcpStream", "UdpSocket"], "T", "")]),
        ["a.rs no longer holds UdpSocket"]
    );
    let two: &[Row] = &[
        ("a.rs", &["TcpStream"], "T", ""),
        ("b.rs", &["Client"], "T", ""),
        ("c.rs", &["Client"], "T", ""),
    ];
    assert_eq!(of(two), ["b.rs no longer holds Client", "c.rs is no file"]);
}

#[test]
fn test_modules_are_cut_off() {
    let has = |s: &str| holds(&code(s).t, "TcpStream");
    let line = "fn f() { TcpStream::connect(a); }";
    for hidden in [
        format!("#[cfg(test)]\nmod tests {{ {line} }}"),
        format!("#[cfg(test)]\n#[allow(x)]\npub(crate) mod testkit {{ {line} }}"),
        format!("#[cfg(all(test, feature = \"x\"))] mod tests {{ {line} }}"),
        format!("#[cfg(all(unix, any(test)))] {line}"),
        "#[cfg(test)] use std::net::TcpStream;".into(),
        "fn a() { #[cfg(test)] let s = TcpStream::connect(a); }".into(),
        "struct A { #[cfg(test)] s: TcpStream, }".into(),
        "struct A { #[cfg(test)] s: TcpStream }".into(),
        "// TcpStream\n/* a /* b */ TcpStream */ fn a() { b(\"TcpStream\", r#\"\" TcpStream\"#, b\"TcpStream\") }".into(),
    ] {
        assert!(!has(&hidden), "{hidden}");
    }
    for seen in [
        format!("{line}\n#[cfg(test)]\nmod tests {{}}"),
        format!("#[cfg(test)]\nmod tests {{}}\n{line}"),
        format!("#[cfg(test)]\nuse a::{{b}};\n{line}"),
        format!("#[cfg(test)]\nconst A: [u8; 2] = [1, 2];\n{line}"),
        format!("fn a() {{ b(#[cfg(test)] c); {line} }}"),
        format!("#[cfg(not(test))] {line}"),
        format!("#[cfg(any(windows, test))] {line}"),
        format!("#[cfg(all(unix, not(test)))] {line}"),
        format!("#[cfg_attr(test, allow(x))] {line}"),
        format!("#[cfg(windows)] {line}"),
        format!("fn a() {{ let q = '\"'; }} {line}"),
        format!("fn a<'a>(x: &'a str) {{ b('\\'', '\\\\', '\\u{{22}}') }} {line}"),
        format!("fn a() {{ b(\"\\\"\", r\"\\\", br##\"\"# \"##) }} {line}"),
    ] {
        assert!(has(&seen), "{seen}");
    }
    let c = code("#[cfg(test)]\nmod test_support;\nmod other;");
    assert_eq!(c.test_files, ["test_support"]);
    let c = code("#[cfg(test)]\nmod a;\n#[cfg(not(test))]\nmod a;");
    assert!(c.test_files.is_empty());
}

#[test]
fn every_word_is_found_when_planted() {
    for w in NETWORK.iter().chain(PROGRAMS).chain(ELSEWHERE) {
        assert!(holds(&code(&format!("fn f() {{ a; {w} b }}")).t, w), "{w}");
        assert!(
            !holds(&code(&format!("fn f() {{ a(\"{w}\") }} // {w}")).t, w),
            "{w}"
        );
    }
}

/// Ways to write one that a search for `TcpStream::connect(` would pass over.
#[test]
fn a_socket_in_disguise_is_seen() {
    let found = |s: &str| {
        let c = code(s);
        NETWORK.iter().chain(PROGRAMS).any(|w| holds(&c.t, w))
            || !c.hidden.is_empty()
            || !system(&c.t).is_empty()
    };
    for bad in [
        "use std::net::TcpStream as Pipe; fn f() { Pipe::connect(a); }",
        "use tokio::{io, net::{self as n}}; fn f() { n::UdpSocket::bind(a); }",
        "use std::net::*; fn f() { <TcpStream>::connect(a); }",
        "fn f() { let go = std::net::r#TcpStream::connect; go(a); }",
        "fn f() { std::net::TcpStream /* x */ ::\n connect(a); }",
        "m!(TcpStream, connect);",
        "macro_rules! m { () => { std::net::UdpSocket::bind(a) } }",
        "fn f(a: &str) { a.to_socket\x5faddrs(); }",
        "fn f() -> TcpListener { x.into() }",
        "fn f(u: reqwest::Url) { u.socket\x5faddrs(|| None); }",
        "fn f() { reqwest::get(a); }",
        "use reqwest::get; fn f() { get(a); }",
        "use reqwest::{self as r}; fn f() { r::get(a); }",
        "use reqwest::*; fn f() { get(a); }",
        "extern crate reqwest as r; fn f() { r::get(a); }",
        "fn f() { reqwest::Client::default(); }",
        "use librqbit::Session as S; fn f() { S::new(a); }",
        "type S = librqbit::Session; fn f() { S::new(a); }",
        "fn f() { <librqbit::Session>::new(a); }",
        "fn f() { s.add_torrent(AddTorrent::Url(a), None); }",
        "use librqbit::AddTorrent::{Magnet, Url}; fn f() { g(Url(a)); }",
        "use crate::names::{lookup, places}; fn f() { lookup(p, a, 1); }",
        "use crate::{names as n}; fn f() { n::lookup(p, a, 1); }",
        "use crate::{names as n}; use n::{lookup as l}; fn f() { l(p, a, 1); }",
        "use crate::names as n; use n::*; fn f() { lookup(p, a, 1); }",
        "use crate::names::*; fn f() { lookup(p, a, 1); }",
        "pub(crate) use crate::names; ",
        "pub use crate::fetch::run;",
        "fn f() { crate::remotes::client(); }",
        "use std::process as p; fn f() { p::Command::new(a); }",
        "use open::that; fn f() { that(a); }",
        "extern \"system\" { fn WSASocketW(a: i32) -> usize; }",
        "unsafe extern { fn socket(a: i32) -> i32; }",
        "use libc::{c_int, socket}; fn f() { socket(1, 2, 3); }",
        "use libc as l; fn f() { l::socket(1, 2, 3); }",
        "fn f() { socket2::Socket::new(a, b, None); }",
        "use std::net::TcpStream; fn f() { TcpStream::connect_timeout(a, b); }",
        "fn f() { tokio::net::UdpSocket::from_std(a); }",
        "fn f() { unsafe { x::from_raw_socket(a) }; unsafe { x::from_raw_fd(a) } }",
        "use reqwest::Client; fn f() { Client::new(); }",
        "fn f() { reqwest::ClientBuilder::new(); reqwest::blocking::get(a); }",
        "fn f() { tokio_socks::tcp::Socks5Stream::connect(a, b); HttpConnector::new(); }",
        "extern \"C\" { fn getaddrinfo(a: *const u8) -> i32; }",
        "fn f() { <AddTorrent<'_>>::Url(a); }",
        "fn f() { AddTorrent::<'_>::Url(a); }",
        "use std::include as take; take!(\"../../hidden.rs\");",
        "impl A { fn f() { type S = librqbit::Session; S::new(a); } }",
        "fn f(e: &mut Env) { e.find_class(a); }",
        "fn f() { std::os::unix::net::UnixStream::connect(a); }",
    ] {
        assert!(found(bad), "{bad}");
    }
    for good in [
        "use std::net::{IpAddr, SocketAddr}; fn f(a: SocketAddr) -> IpAddr { a.ip() }",
        "use librqbit::{Session, dht::Id20}; fn f(s: &Session) { s.get_dht(); }",
        "use crate::names::places; fn f(client: u8, open: bool) { File::open(a); }",
        "use crate::remotes::{self as rm, Scope}; fn f() { rm::check(a); }",
        "pub(crate) use crate::paths::Env; type Handle = Arc<ManagedTorrent>;",
        "fn f() { AddTorrent::TorrentFileBytes(b); let lookup = 1; }",
        "pub extern \"system\" fn Java_x() { run(); }",
        "fn f<'a>(v: &'a [u8]) -> impl Iterator<Item = u8> + use<'a> { let n = v.len(); g(n) }",
        "struct A { r#type: String } fn f(c: &reqwest::Url) { c.path(); }",
    ] {
        assert!(!found(good), "{good}");
    }
}

/// A private `use` is there for every file below, which then names nothing of the list.
#[test]
fn a_parent_hides_nothing_from_its_files() {
    let hidden = |s: &str| !code(s).hidden.is_empty();
    for (parent, line) in [
        ("mod relay;", "use tokio::net::TcpListener as Pipe;"),
        ("mod retry;", "use crate::fetch::run as pull;"),
        ("mod retry;", "use crate::fetch::run;"),
        ("pub mod a;", "use crate::{x, names as n};"),
    ] {
        assert!(hidden(&format!("{parent} {line}")), "{line}");
        assert!(hidden(&format!("{line} {parent}")), "{line}");
        // without files below it stays in the file, whose row covers it
        assert!(!hidden(line), "{line}");
        assert!(
            !hidden(&format!("{line} #[cfg(test)] mod tests;")),
            "{line}"
        );
    }
    for good in [
        "use tokio::net::TcpListener;",
        "use crate::{fetch, names::places};",
        "use crate::paths::Env as E;",
    ] {
        assert!(!hidden(&format!("mod a; {good}")), "{good}");
    }
}
/// An associated type gives nothing another name in secret: the word is there, and the file's row covers it.
#[test]
fn an_associated_type_needs_only_the_row() {
    for s in [
        "impl Listener for L { type Io = tokio::net::TcpStream; fn f() {} }",
        "x! {} unsafe impl<T: A> Service<T> for L { type Error = E; type Response = TcpStream; }",
    ] {
        let c = code(s);
        assert!(holds(&c.t, "TcpStream") && c.hidden.is_empty(), "{s}");
    }
}

#[test]
fn a_file_from_elsewhere_is_named() {
    for (s, want) in [
        ("#[path = \"no_update.rs\"] mod a;", "no_update.rs"),
        ("#[path = r\"../../x/y.rs\"] mod a;", "../../x/y.rs"),
        ("#[cfg_attr(unix, path = \"../y.rs\")] mod a;", "../y.rs"),
        ("include!(\"lib.rs\");", "lib.rs"),
        ("std::include![\"../z.rs\"];", "../z.rs"),
        ("include!(concat!(\"a\", \"b\"));", "?"),
    ] {
        assert_eq!(code(s).from, [want], "{s}");
    }
    assert!(code("fn f() { a(include_str!(\"b.sql\")); }")
        .from
        .is_empty());
}

#[test]
fn a_crate_is_seen_under_every_header() {
    let of = |s: &str| crates(s);
    assert_eq!(
        of("[dependencies]\n# a = 1\nb = \"1\"\n[target.\"cfg(windows)\".dependencies] # note\nc = \"3\"\n"),
        Ok(vec!["b".to_string(), "c".to_string()])
    );
    assert_eq!(
        of("[dev-dependencies]\na = \"1\"\n[dev-dependencies.b]\nversion = \"1\""),
        Ok(vec![])
    );
    assert_eq!(of("[features]\na = []"), Ok(vec![]));
    for bad in [
        "[dependencies.ureq]\nversion = \"3\"",
        "[target.'cfg(unix)'.dependencies.ureq] # x\nversion = \"3\"",
        "[dependencies]\nurl = { version = \"3\", package = \"ureq\" }",
    ] {
        assert!(of(bad).is_err(), "{bad}");
    }
}
