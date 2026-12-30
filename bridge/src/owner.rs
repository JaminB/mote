//! Whether a program that connected over loopback belongs to the user the bridge runs as. Loopback is shared by
//! every user of a computer, and `Origin` is only what a program says of itself, so what is handed out without
//! the token has to ask the system whose the other end is.
//!
//! Linux and Windows keep a table of connections with their owner. On Windows that is the process that made the
//! socket, whoever has it now, and a process number is given again once its process is gone: so the owner has to
//! be running, and to be older than its socket. Whatever cannot be read, is there twice or does not stand
//! still is a refusal. Not told apart: programs of the same user, a sandboxed one among them; and
//! what comes through a relay (a proxy, a tunnel, a forward) is the relay's.

use std::net::{SocketAddr, SocketAddrV4};

/// Why it is not taken for the user's own. For a log line: says nothing of who asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum No {
    /// This system does not say.
    #[cfg(not(any(target_os = "linux", windows)))]
    System,
    /// Not a connection from 127.0.0.1 to 127.0.0.1.
    Place,
    /// A table could not be read, or not understood.
    Unread,
    /// No row, or none of a connection that stands and has an owner.
    Missing,
    /// More than one row.
    Several,
    /// The IPv6 table has a row with these ports.
    Twin,
    /// The owner could not be asked: it is gone, or closed to this user.
    Closed,
    /// The owner started after the connection was made: another process had that number.
    Younger,
    /// The connection is from the future, or older than a door lets one wait.
    Time,
    /// The bridge's own: it asks nothing of itself, so something was sent through it.
    Bridge,
    /// Another user's.
    Other,
    /// Another row at the second look.
    Changed,
}

impl No {
    pub fn text(self) -> &'static str {
        match self {
            #[cfg(not(any(target_os = "linux", windows)))]
            No::System => "this system does not tell whose a connection is",
            No::Place => "not a connection within this computer",
            No::Unread => "the table of connections could not be read",
            No::Missing => "the connection is not in the table",
            No::Several => "the connection is in the table more than once",
            No::Twin => "the IPv6 table has these ports too",
            No::Closed => "the program could not be asked whose it is",
            No::Younger => "the program is younger than its connection",
            No::Time => "the connection's age does not fit",
            No::Bridge => "the connection is the bridge's own",
            No::Other => "the program is another user's",
            No::Changed => "the connection changed owners meanwhile",
        }
    }
}

/// A connection in the IPv4 table, as its own end has it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Row {
    from: SocketAddrV4,
    to: SocketAddrV4,
    /// It stands (`ESTABLISHED`).
    stands: bool,
    /// Linux: the user. Windows: the process.
    owner: u32,
    /// Linux: the socket's number, 0 for one that nobody has any more. Windows: when the socket was made, 0 when
    /// that is not known.
    socket: u64,
}

/// Local and remote port of a row in the IPv6 table.
type Ports = (u16, u16);

/// What Windows says besides, all in the 100 ns of `Row::socket`.
#[derive(Clone, Copy, Debug)]
struct Times {
    /// When the process started, 0 when that is not known.
    started: u64,
    now: u64,
}

impl Times {
    const SECOND: u64 = 10_000_000;
    /// A process has to be this much older than its connection: clocks tick, and no browser asks as it starts.
    const MARGIN: u64 = Self::SECOND / 20;
    /// Nobody waits longer than this between connecting and being checked: a browser may connect first and then
    /// ask the person whether the page may, so there is a minute for the first byte, and a little for the rest.
    const OLDEST: u64 = 65 * Self::SECOND;

    fn check(self, made: u64) -> Result<(), No> {
        if self.started == 0 || self.started.saturating_add(Self::MARGIN) > made {
            return Err(No::Younger);
        }
        match self.now.checked_sub(made) {
            Some(age) if age <= Self::OLDEST => Ok(()),
            _ => Err(No::Time),
        }
    }
}

/// Whose a row is.
struct Owner<H> {
    /// Keeps the owner from being replaced by another with the same number.
    held: H,
    /// This user's.
    mine: bool,
    times: Option<Times>,
}

/// What is asked of the system.
trait System {
    type Held;
    fn v4(&self) -> Option<Vec<Row>>;
    fn v6(&self) -> Option<Vec<Ports>>;
    /// Whether this very process has that socket; `None`: not known.
    fn own(&self, row: &Row) -> Option<bool>;
    /// `None`: it cannot be asked, or is gone.
    fn hold(&self, owner: u32) -> Option<Owner<Self::Held>>;
}

/// The one row of the end that asked.
fn row(system: &impl System, asker: SocketAddrV4, door: SocketAddrV4) -> Result<Row, No> {
    let v4 = system.v4().ok_or(No::Unread)?;
    let v6 = system.v6().ok_or(No::Unread)?;
    let (a, d) = (asker.port(), door.port());
    if v6.iter().any(|p| *p == (a, d) || *p == (d, a)) {
        return Err(No::Twin);
    }
    let mut rows = v4.into_iter().filter(|r| r.from == asker && r.to == door);
    let one = rows.next().ok_or(No::Missing)?;
    if rows.next().is_some() {
        return Err(No::Several);
    }
    if one.stands && one.socket != 0 {
        Ok(one)
    } else {
        Err(No::Missing)
    }
}

fn check(system: &impl System, asker: SocketAddr, door: SocketAddr) -> Result<(), No> {
    let (SocketAddr::V4(asker), SocketAddr::V4(door)) = (asker, door) else {
        return Err(No::Place);
    };
    let here = std::net::Ipv4Addr::LOCALHOST;
    if *asker.ip() != here || *door.ip() != here {
        return Err(No::Place);
    }
    let first = row(system, asker, door)?;
    if system.own(&first).ok_or(No::Unread)? {
        return Err(No::Bridge);
    }
    let owner = system.hold(first.owner).ok_or(No::Closed)?;
    if !owner.mine {
        return Err(No::Other);
    }
    if let Some(t) = owner.times {
        t.check(first.socket)?;
    }
    // while it is held, its number is nobody else's
    let again = row(system, asker, door)?;
    drop(owner.held);
    if again == first {
        Ok(())
    } else {
        Err(No::Changed)
    }
}

/// `asker`: the other end of an accepted connection, `door`: this end. Asks the system, which takes a
/// millisecond or two: not on a thread of the runtime.
pub fn ours(asker: SocketAddr, door: SocketAddr) -> Result<(), No> {
    #[cfg(any(target_os = "linux", windows))]
    {
        check(&os::This, asker, door)
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = (asker, door);
        Err(No::System)
    }
}

/// Whether the bridge itself runs as an ordinary user: not as root, as a service or as administrator. Who is
/// let in commands it.
#[cfg(any(target_os = "linux", windows))]
pub fn ordinary_user() -> bool {
    os::ordinary()
}

/// Linux: `/proc/net/tcp` and `tcp6`. One line that is not understood spoils the table.
#[cfg(any(target_os = "linux", test))]
mod proc {
    use super::{Ports, Row};
    use std::net::{Ipv4Addr, SocketAddrV4};

    /// What a user from outside this container is shown as.
    #[cfg(target_os = "linux")]
    pub const NOBODY: u32 = 65_534;
    const ESTABLISHED: u8 = 1;

    /// An address as the kernel prints it, `chars` long, and the port.
    fn end(s: &str, chars: usize) -> Option<(&str, u16)> {
        let (ip, port) = s.split_once(':')?;
        let hex = |s: &str, n| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
        (hex(ip, chars) && hex(port, 4))
            .then(|| u16::from_str_radix(port, 16).ok())
            .flatten()
            .map(|p| (ip, p))
    }

    fn lines(text: &str) -> Option<impl Iterator<Item = Vec<&str>>> {
        let mut lines = text.lines();
        lines.next()?.contains("local_address").then_some(())?;
        Some(lines.map(|l| l.split_ascii_whitespace().collect()))
    }

    pub fn v4(text: &str) -> Option<Vec<Row>> {
        let at = |s: &str| {
            let (ip, port) = end(s, 8)?;
            // the address as it lies in memory, printed as a number
            let ip = u32::from_str_radix(ip, 16).ok()?.to_ne_bytes();
            Some(SocketAddrV4::new(Ipv4Addr::from(ip), port))
        };
        lines(text)?
            .map(|f| {
                Some(Row {
                    from: at(f.get(1)?)?,
                    to: at(f.get(2)?)?,
                    stands: u8::from_str_radix(f.get(3)?, 16).ok()? == ESTABLISHED,
                    owner: f.get(7)?.parse().ok()?,
                    socket: f.get(9)?.parse().ok()?,
                })
            })
            .collect()
    }

    pub fn v6(text: &str) -> Option<Vec<Ports>> {
        lines(text)?
            .map(|f| Some((end(f.get(1)?, 32)?.1, end(f.get(2)?, 32)?.1)))
            .collect()
    }

    /// A kernel without IPv6 has no such file (`row` has read the other one by then); every other failure is one.
    pub fn v6_file(read: std::io::Result<String>) -> Option<Vec<Ports>> {
        match read {
            Ok(text) => v6(&text),
            Err(e) => (e.kind() == std::io::ErrorKind::NotFound).then(Vec::new),
        }
    }

    /// Whether `links`, what the files a process has open are, name the socket. One that was closed meanwhile is
    /// `NotFound`.
    pub fn has(
        links: impl Iterator<Item = std::io::Result<std::path::PathBuf>>,
        socket: u64,
    ) -> Option<bool> {
        let name = format!("socket:[{socket}]");
        for l in links {
            match l {
                Ok(p) if p.as_os_str() == name.as_str() => return Some(true),
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return None,
            }
        }
        Some(false)
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::{proc, Owner, Ports, Row, System};

    pub struct This;

    pub fn ordinary() -> bool {
        // SAFETY: it takes nothing and cannot fail.
        unsafe { libc::geteuid() != 0 }
    }

    impl System for This {
        type Held = ();
        fn v4(&self) -> Option<Vec<Row>> {
            proc::v4(&std::fs::read_to_string("/proc/net/tcp").ok()?)
        }
        fn v6(&self) -> Option<Vec<Ports>> {
            proc::v6_file(std::fs::read_to_string("/proc/net/tcp6"))
        }
        fn own(&self, row: &Row) -> Option<bool> {
            let open = std::fs::read_dir("/proc/self/fd").ok()?;
            proc::has(
                open.map(|f| f.and_then(|f| std::fs::read_link(f.path()))),
                row.socket,
            )
        }
        fn hold(&self, owner: u32) -> Option<Owner<()>> {
            // SAFETY: it takes nothing and cannot fail.
            let me = unsafe { libc::geteuid() };
            (owner != proc::NOBODY).then_some(Owner {
                held: (),
                mine: owner == me,
                times: None,
            })
        }
    }
}

/// Windows: the tables of `GetExtendedTcpTable` with the process of each connection.
#[cfg(any(windows, test))]
mod table {
    use super::{Ports, Row};
    use std::net::{Ipv4Addr, SocketAddrV4};

    const ESTABLISHED: u32 = 5;
    /// Where the first row lies, and the bytes of each: `MIB_TCPROW_OWNER_MODULE` begins with a
    /// `MIB_TCPROW_OWNER_PID` and has the time behind it; of IPv6 a `MIB_TCP6ROW_OWNER_PID` is enough.
    const V4: (usize, usize) = (8, 160);
    const V6: (usize, usize) = (4, 56);

    fn number(b: &[u8], at: usize) -> Option<u32> {
        Some(u32::from_ne_bytes(b.get(at..at + 4)?.try_into().ok()?))
    }

    /// In the order of the network, whatever is in the two bytes behind it.
    fn port(b: &[u8], at: usize) -> Option<u16> {
        Some(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?))
    }

    /// The rows: their count comes first. A table shorter than it says is none.
    fn rows(b: &[u8], (first, size): (usize, usize)) -> Option<std::slice::ChunksExact<'_, u8>> {
        let n = usize::try_from(number(b, 0)?).ok()?;
        let end = n.checked_mul(size)?.checked_add(first)?;
        Some(b.get(first..end)?.chunks_exact(size))
    }

    pub fn v4(b: &[u8]) -> Option<Vec<Row>> {
        let at = |r: &[u8], ip: usize| {
            let four: [u8; 4] = r.get(ip..ip + 4)?.try_into().ok()?;
            Some(SocketAddrV4::new(Ipv4Addr::from(four), port(r, ip + 4)?))
        };
        rows(b, V4)?
            .map(|r| {
                Some(Row {
                    from: at(r, 4)?,
                    to: at(r, 12)?,
                    stands: number(r, 0)? == ESTABLISHED,
                    owner: number(r, 20)?,
                    socket: u64::from_ne_bytes(r.get(24..32)?.try_into().ok()?),
                })
            })
            .collect()
    }

    /// Not with an administrator's rights (`TokenElevation`), not in the session of the services, and not as
    /// SYSTEM, LocalService or NetworkService (S-1-5-18 to 20).
    pub fn ordinary(elevated: u32, session: u32, sid: &[u8]) -> bool {
        let service = matches!(sid, [1, 1, 0, 0, 0, 0, 0, 5, 18..=20, 0, 0, 0]);
        elevated == 0 && session != 0 && !sid.is_empty() && !service
    }

    pub fn v6(b: &[u8]) -> Option<Vec<Ports>> {
        rows(b, V6)?
            .map(|r| Some((port(r, 20)?, port(r, 44)?)))
            .collect()
    }
}

#[cfg(windows)]
mod os {
    use super::{table, Owner, Ports, Row, System, Times};
    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::ptr::null_mut;

    const AF_INET: u32 = 2;
    const AF_INET6: u32 = 23;
    /// `TCP_TABLE_OWNER_PID_CONNECTIONS` and `TCP_TABLE_OWNER_MODULE_CONNECTIONS`: without the listening ones.
    const PIDS: u32 = 4;
    const PIDS_AND_TIMES: u32 = 7;
    const STILL_ACTIVE: u32 = 259;
    const TOO_SMALL: u32 = 122;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const TOKEN_QUERY: u32 = 8;
    const TOKEN_USER: u32 = 1;
    const TOKEN_SESSION_ID: u32 = 12;
    const TOKEN_ELEVATION: u32 = 20;

    #[link(name = "iphlpapi")]
    extern "system" {
        fn GetExtendedTcpTable(
            table: *mut c_void,
            size: *mut u32,
            order: i32,
            family: u32,
            class: u32,
            reserved: u32,
        ) -> u32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> RawHandle;
        fn GetCurrentProcess() -> RawHandle;
        fn GetSystemTimePreciseAsFileTime(now: *mut [u32; 2]);
        fn GetExitCodeProcess(process: RawHandle, code: *mut u32) -> i32;
        fn GetProcessTimes(
            process: RawHandle,
            created: *mut [u32; 2],
            exited: *mut [u32; 2],
            kernel: *mut [u32; 2],
            user: *mut [u32; 2],
        ) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(process: RawHandle, access: u32, token: *mut RawHandle) -> i32;
        fn GetTokenInformation(
            token: RawHandle,
            class: u32,
            info: *mut c_void,
            len: u32,
            needed: *mut u32,
        ) -> i32;
        fn GetLengthSid(sid: *const c_void) -> u32;
        fn IsValidSid(sid: *const c_void) -> i32;
    }

    /// The table grows between being measured and being read, so a few tries.
    fn read(family: u32, class: u32) -> Option<Vec<u8>> {
        let mut len = 32 * 1024u32;
        for _ in 0..5 {
            // as numbers, so that it lies as the table wants it
            let mut buf = vec![0u64; (len as usize).div_ceil(8)];
            len = u32::try_from(buf.len() * 8).ok()?;
            // SAFETY: `buf` has `len` bytes, and both live through the call.
            let r = unsafe {
                GetExtendedTcpTable(buf.as_mut_ptr().cast(), &mut len, 0, family, class, 0)
            };
            match r {
                0 => return Some(buf.iter().flat_map(|n| n.to_ne_bytes()).collect()),
                TOO_SMALL => len = len.checked_add(16 * 1024)?,
                _ => return None,
            }
        }
        None
    }

    /// When a process started, in the 100 ns of a `FILETIME`; `None`: it is over. One whose handle somebody still
    /// has can be opened after that.
    fn started(process: RawHandle) -> Option<u64> {
        let mut code = 0;
        let [mut created, mut exited, mut kernel, mut user] = [[0u32; 2]; 4];
        // SAFETY: `process` is open for as long as the caller has it, and the rest live through the calls.
        let ok = unsafe {
            GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) != 0
                && GetExitCodeProcess(process, &mut code) != 0
        };
        (ok && code == STILL_ACTIVE).then_some(whole(created))
    }

    fn whole(time: [u32; 2]) -> u64 {
        let [low, high] = time.map(u64::from);
        high << 32 | low
    }

    pub fn now() -> u64 {
        let mut t = [0; 2];
        // SAFETY: `t` is a `FILETIME` and lives through the call.
        unsafe { GetSystemTimePreciseAsFileTime(&mut t) };
        whole(t)
    }

    fn token(process: RawHandle) -> Option<OwnedHandle> {
        let mut token = null_mut();
        // SAFETY: `process` is open for as long as the caller has it; `token` lives through the call.
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return None;
        }
        // SAFETY: just opened, and nobody else's to close.
        Some(unsafe { OwnedHandle::from_raw_handle(token) })
    }

    /// The first `size` bytes of it: what is one number must be asked for with its 4 bytes, no more. On the heap:
    /// a pointer in it may point into it. A `TOKEN_USER` with its SID, the longest, has 84 bytes at most.
    fn info(token: &OwnedHandle, class: u32, size: usize) -> Option<Box<[u64; 32]>> {
        let mut info = Box::new([0u64; 32]);
        let size = size.min(std::mem::size_of_val(&*info)) as u32;
        let mut len = 0;
        // SAFETY: `info` has `size` bytes, and is aligned for the pointer it may begin with.
        let ok = unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                class,
                info.as_mut_ptr().cast(),
                size,
                &mut len,
            )
        };
        (ok != 0).then_some(info)
    }

    /// The user a token stands for: its SID's bytes.
    fn user(token: &OwnedHandle) -> Option<Vec<u8>> {
        let info = info(token, TOKEN_USER, 256)?;
        // SAFETY: a `TOKEN_USER` begins with the pointer to its SID, which lies in `info`.
        let sid = unsafe { *info.as_ptr().cast::<*const u8>() };
        // SAFETY: the call succeeded, so `sid` is one, and has as many bytes as it says.
        unsafe {
            if sid.is_null() || IsValidSid(sid.cast()) == 0 {
                return None;
            }
            let n = GetLengthSid(sid.cast()) as usize;
            Some(std::slice::from_raw_parts(sid, n).to_vec())
        }
    }

    fn own() -> Option<OwnedHandle> {
        // SAFETY: it takes nothing; what it returns needs no closing.
        token(unsafe { GetCurrentProcess() })
    }

    /// `TokenElevation`, the session, and the user of this process.
    pub fn rights() -> Option<(u32, u32, Vec<u8>)> {
        let t = own()?;
        let number = |class| Some(info(&t, class, 4)?[0] as u32);
        Some((
            number(TOKEN_ELEVATION)?,
            number(TOKEN_SESSION_ID)?,
            user(&t)?,
        ))
    }

    pub fn ordinary() -> bool {
        rights().is_some_and(|(elevated, session, sid)| table::ordinary(elevated, session, &sid))
    }

    pub struct This;

    impl System for This {
        type Held = OwnedHandle;
        fn v4(&self) -> Option<Vec<Row>> {
            table::v4(&read(AF_INET, PIDS_AND_TIMES)?)
        }
        fn v6(&self) -> Option<Vec<Ports>> {
            table::v6(&read(AF_INET6, PIDS)?)
        }
        fn own(&self, row: &Row) -> Option<bool> {
            Some(row.owner == std::process::id())
        }
        fn hold(&self, pid: u32) -> Option<Owner<OwnedHandle>> {
            // SAFETY: plain numbers go in.
            let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if h.is_null() {
                return None;
            }
            // SAFETY: just opened, and nobody else's to close.
            let h = unsafe { OwnedHandle::from_raw_handle(h) };
            let mine = user(&token(h.as_raw_handle())?)? == user(&own()?)?;
            let started = started(h.as_raw_handle())?;
            Some(Owner {
                held: h,
                mine,
                times: Some(Times {
                    started,
                    now: now(),
                }),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const ASKER: &str = "127.0.0.1:50000";
    const DOOR: &str = "127.0.0.1:16683";
    const ME: u32 = 1000;

    fn v4(s: &str) -> SocketAddrV4 {
        s.parse().unwrap()
    }

    fn of(from: &str, to: &str, owner: u32) -> Row {
        Row {
            from: v4(from),
            to: v4(to),
            stands: true,
            owner,
            socket: 7,
        }
    }

    /// The honest one, and what is always around it: this end, and other connections.
    fn honest() -> Vec<Row> {
        vec![
            of("127.0.0.1:50001", DOOR, 0),
            of(DOOR, ASKER, ME),
            of(ASKER, DOOR, ME),
            of(ASKER, "127.0.0.1:16684", 0),
            of("192.168.1.20:50000", "192.0.2.1:443", ME),
        ]
    }

    /// A system that shows `looks` one after the other, then the last one again.
    struct Fake {
        looks: Vec<Option<Vec<Row>>>,
        v6: Option<Vec<Ports>>,
        /// `None`: a process that cannot be opened.
        mine: fn(u32) -> Option<bool>,
        times: Option<Times>,
        own: Option<bool>,
        seen: Cell<usize>,
    }

    impl Default for Fake {
        fn default() -> Self {
            Fake {
                looks: vec![Some(honest())],
                v6: Some(vec![(50_000, 443), (631, 0)]),
                mine: |o| Some(o == ME),
                times: None,
                own: Some(false),
                seen: Cell::new(0),
            }
        }
    }

    impl System for Fake {
        type Held = ();
        fn v4(&self) -> Option<Vec<Row>> {
            let n = self.seen.replace(self.seen.get() + 1);
            self.looks[n.min(self.looks.len() - 1)].clone()
        }
        fn v6(&self) -> Option<Vec<Ports>> {
            self.v6.clone()
        }
        fn own(&self, _: &Row) -> Option<bool> {
            self.own
        }
        fn hold(&self, owner: u32) -> Option<Owner<()>> {
            (self.mine)(owner).map(|mine| Owner {
                held: (),
                mine,
                times: self.times,
            })
        }
    }

    fn asked(f: &Fake) -> Result<(), No> {
        check(f, ASKER.parse().unwrap(), DOOR.parse().unwrap())
    }

    /// `honest`, with its row changed.
    fn with(change: impl Fn(&mut Row)) -> Vec<Row> {
        let mut t = honest();
        change(&mut t[2]);
        t
    }

    fn looks(l: Vec<Option<Vec<Row>>>) -> Fake {
        Fake {
            looks: l,
            ..Default::default()
        }
    }

    #[test]
    fn the_users_own_program_is_let_in() {
        let f = Fake::default();
        assert_eq!(asked(&f), Ok(()));
        assert_eq!(f.seen.get(), 2, "looked at twice");
    }

    #[test]
    fn another_account_is_refused() {
        for other in [0, 1001] {
            let f = looks(vec![Some(with(|r| r.owner = other))]);
            assert_eq!(asked(&f), Err(No::Other));
        }
    }

    /// A sandbox may close the program to others: that is a refusal. One that is only run with fewer rights is
    /// the user's all the same.
    #[test]
    fn a_sandboxed_browser_counts_only_when_it_can_be_asked() {
        let mut f = Fake {
            mine: |_| None,
            ..Default::default()
        };
        assert_eq!(asked(&f), Err(No::Closed));
        f.mine = |_| Some(true);
        assert_eq!(asked(&f), Ok(()));
    }

    /// Its number was another process's when the connection was made.
    #[test]
    fn times_that_do_not_fit_are_refused() {
        const S: u64 = Times::SECOND;
        let made = 100 * S;
        let table = || Some(with(|r| r.socket = made));
        let from = |started, now| {
            let mut f = looks(vec![table()]);
            f.times = Some(Times { started, now });
            asked(&f)
        };
        for started in [1, made - S, made - Times::MARGIN] {
            for now in [made, made + S, made + 65 * S] {
                assert_eq!(from(started, now), Ok(()), "{started} {now}");
            }
        }
        for started in [0, made - Times::MARGIN + 1, made, made + S, u64::MAX] {
            assert_eq!(from(started, made + S), Err(No::Younger), "{started}");
        }
        for now in [0, made - 1, made + 65 * S + 1] {
            assert_eq!(from(S, now), Err(No::Time), "{now}");
        }
        // no time of the connection
        let mut f = looks(vec![Some(with(|r| r.socket = 0))]);
        f.times = Some(Times { started: 1, now: S });
        assert_eq!(asked(&f), Err(No::Missing));
    }

    #[test]
    fn the_bridge_itself_is_refused() {
        for (own, why) in [(Some(true), No::Bridge), (None, No::Unread)] {
            let f = Fake {
                own,
                ..Default::default()
            };
            assert_eq!(asked(&f), Err(why));
        }
    }

    #[test]
    fn linux_without_ipv6_and_what_a_process_has_open() {
        use std::io::{Error, ErrorKind};
        let no = |k: ErrorKind| Err(Error::from(k));
        assert_eq!(proc::v6_file(Ok(HEAD.into())), Some(vec![]));
        assert_eq!(proc::v6_file(no(ErrorKind::NotFound)), Some(vec![]));
        assert_eq!(proc::v6_file(no(ErrorKind::PermissionDenied)), None);
        assert_eq!(proc::v6_file(Ok(String::new())), None);

        let has = |l: Vec<std::io::Result<&str>>| {
            proc::has(l.into_iter().map(|p| p.map(Into::into)), 777)
        };
        assert_eq!(has(vec![Ok("/x"), Ok("socket:[777]")]), Some(true));
        let others = vec![
            Ok("socket:[7777]"),
            Err(ErrorKind::NotFound.into()),
            Ok("pipe:[777]"),
        ];
        assert_eq!(has(others), Some(false));
        assert_eq!(has(vec![Err(ErrorKind::PermissionDenied.into())]), None);
    }

    #[test]
    fn a_row_that_is_not_the_only_one_is_refused() {
        for owner in [ME, 1001] {
            let mut t = honest();
            t.push(of(ASKER, DOOR, owner));
            assert_eq!(asked(&looks(vec![Some(t)])), Err(No::Several));
        }
        for twin in [(50_000, 16_683), (16_683, 50_000)] {
            let f = Fake {
                v6: Some(vec![(1, 2), twin]),
                ..Default::default()
            };
            assert_eq!(asked(&f), Err(No::Twin));
        }
    }

    #[test]
    fn no_row_or_a_dead_one_is_refused() {
        let mut none = honest();
        none.remove(2);
        for t in [
            vec![],
            none,
            with(|r| r.stands = false),
            with(|r| r.socket = 0),
            with(|r| r.from = v4("127.0.0.2:50000")),
            with(|r| r.to = v4("127.0.0.2:16683")),
        ] {
            assert_eq!(asked(&looks(vec![Some(t)])), Err(No::Missing));
        }
    }

    #[test]
    fn what_changes_between_the_looks_is_refused() {
        let second = |t| asked(&looks(vec![Some(honest()), t]));
        assert_eq!(second(Some(with(|r| r.owner = 1001))), Err(No::Changed));
        assert_eq!(second(Some(with(|r| r.socket = 8))), Err(No::Changed));
        assert_eq!(second(Some(with(|r| r.stands = false))), Err(No::Missing));
        assert_eq!(second(Some(vec![])), Err(No::Missing));
        assert_eq!(second(None), Err(No::Unread));
        let mut two = honest();
        two.push(of(ASKER, DOOR, ME));
        assert_eq!(second(Some(two)), Err(No::Several));
    }

    #[test]
    fn a_table_that_cannot_be_read_is_a_refusal() {
        assert_eq!(asked(&looks(vec![None])), Err(No::Unread));
        let f = Fake {
            v6: None,
            ..Default::default()
        };
        assert_eq!(asked(&f), Err(No::Unread));
    }

    #[test]
    fn only_a_connection_from_here_to_here_is_looked_up() {
        for (a, d) in [
            ("192.168.1.20:50000", DOOR),
            ("127.0.0.2:50000", DOOR),
            ("[::1]:50000", DOOR),
            ("[::ffff:127.0.0.1]:50000", DOOR),
            (ASKER, "0.0.0.0:16683"),
            (ASKER, "[::1]:16683"),
        ] {
            let f = Fake::default();
            let r = check(&f, a.parse().unwrap(), d.parse().unwrap());
            assert_eq!((r, f.seen.get()), (Err(No::Place), 0), "{a} {d}");
        }
    }

    const HEAD: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";

    /// As a little-endian machine prints them, which all of ours are.
    #[cfg(target_endian = "little")]
    #[test]
    fn linux_tables_are_read_whole_or_not_at_all() {
        let listens = "   0: 0100007F:412B 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0000000000000000 100 0 0 10 0\n";
        let asks = "   1: 0100007F:C350 0100007F:412B 01 00000000:00000000 00:00000000 00000000  1000        0 777 1 0000000000000000 20 4 30 10 -1\n";
        let over = "   2: 0100007F:C351 0100007F:412B 06 00000000:00000000 03:00000176 00000000     0        0 0 3 0000000000000000\n";
        let t = proc::v4(&format!("{HEAD}{listens}{asks}{over}")).unwrap();
        assert_eq!(t.len(), 3);
        assert_eq!((t[0].stands, t[0].from), (false, v4(DOOR)));
        let mut mine = of(ASKER, DOOR, ME);
        mine.socket = 777;
        assert_eq!(t[1], mine);
        assert_eq!((t[2].stands, t[2].socket), (false, 0));
        assert_eq!(proc::v4(HEAD), Some(vec![]));
        for bad in [
            String::new(),
            asks.to_string(),
            format!("{HEAD}{asks}\n"),
            format!("{HEAD}{asks}{}", &asks[..40]),
            format!("{HEAD}{}", asks.replace("0100007F:C350", "100007F:C350")),
            format!("{HEAD}{}", asks.replace(":C350", ":+350")),
            format!("{HEAD}{}", asks.replace("  1000 ", "  -1 ")),
            format!("{HEAD}{}", asks.replace(" 777 ", " x ")),
        ] {
            assert_eq!(proc::v4(&bad), None, "{bad}");
        }

        let six = "   0: 0000000000000000FFFF00000100007F:C350 0000000000000000FFFF00000100007F:412B 01 00000000:00000000 00:00000000 00000000  1000        0 777\n";
        assert_eq!(
            proc::v6(&format!("{HEAD}{six}")),
            Some(vec![(50_000, 16_683)])
        );
        assert_eq!(proc::v6(HEAD), Some(vec![]));
        assert_eq!(proc::v6(""), None);
        assert_eq!(proc::v6(&format!("{HEAD}{asks}")), None, "a short address");
    }

    #[test]
    fn windows_tables_are_read_whole_or_not_at_all() {
        let n = |n: u32| n.to_ne_bytes();
        // the two bytes behind a port may hold anything
        let port = |p: u16| {
            let [a, b] = p.to_be_bytes();
            [a, b, 0xAB, 0xCD]
        };
        let row4 = |state, from: u16, to: u16, pid| {
            [
                n(state),
                [127, 0, 0, 1],
                port(from),
                [127, 0, 0, 1],
                port(to),
                n(pid),
            ]
            .concat()
        };
        // the time, and what Windows keeps for itself
        let row4 = |state, from, to, pid| {
            [
                &row4(state, from, to, pid)[..],
                &7u64.to_ne_bytes(),
                &[9; 128],
            ]
            .concat()
        };
        let rows = [row4(5, 50_000, 16_683, ME), row4(8, 50_001, 16_683, 4)].concat();
        let table = |count: u32, rows: &[u8]| [&n(count)[..], &[0xEE; 4], rows].concat();
        let t = table::v4(&table(2, &rows)).unwrap();
        assert_eq!(t[0], of(ASKER, DOOR, ME));
        assert_eq!((t.len(), t[1].stands, t[1].owner), (2, false, 4));
        // the buffer is longer than the table
        assert_eq!(table::v4(&table(1, &rows)).unwrap().len(), 1);
        assert_eq!(table::v4(&table(0, &[])), Some(vec![]));
        for bad in [vec![], vec![0; 3], table(3, &rows), table(u32::MAX, &rows)] {
            assert_eq!(table::v4(&bad), None);
        }

        let row6 = [
            &[0; 16][..],
            &n(0),
            &port(50_000),
            &[0; 16],
            &n(0),
            &port(16_683),
            &n(5),
            &n(ME),
        ]
        .concat();
        let table = |count: u32| [&n(count)[..], &row6].concat();
        assert_eq!(table::v6(&table(1)), Some(vec![(50_000, 16_683)]));
        assert_eq!(table::v6(&table(2)), None);
    }

    #[test]
    fn a_bridge_with_more_rights_than_its_user_is_not_ordinary() {
        let sid = |last: u32| [&[1, 1, 0, 0, 0, 0, 0, 5][..], &last.to_le_bytes()].concat();
        let user = [&[1, 5, 0, 0, 0, 0, 0, 5, 21, 0, 0, 0][..], &[7; 16]].concat();
        assert!(table::ordinary(0, 1, &user));
        assert!(!table::ordinary(1, 1, &user));
        assert!(!table::ordinary(0, 0, &user));
        assert!(!table::ordinary(0, 1, &[]));
        for service in [18, 19, 20] {
            assert!(!table::ordinary(0, 1, &sid(service)), "{service}");
        }
        assert!(table::ordinary(0, 1, &sid(21)));
    }

    /// The real tables.
    #[cfg(any(target_os = "linux", windows))]
    mod live {
        use super::*;
        use std::io::Read;
        use std::net::{TcpListener, TcpStream};
        use std::process::{Child, Command, Stdio};

        const CHILD: &str = "MOTE_OWNER_CHILD";

        /// This test program again, as `child` below.
        fn again(what: &str) -> Child {
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "owner::tests::live::child"])
                .env(CHILD, what)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap()
        }

        /// Not a test: what `again` starts.
        #[test]
        fn child() {
            let Ok(what) = std::env::var(CHILD) else {
                return;
            };
            let (what, n) = what.split_once(' ').unwrap();
            let until_closed = |mut s: TcpStream| drop(s.read(&mut [0]));
            match what {
                "ask" => {
                    // no browser asks as it starts, and one that did would be refused
                    std::thread::sleep(std::time::Duration::from_millis(150));
                    until_closed(TcpStream::connect(format!("127.0.0.1:{n}")).unwrap())
                }
                #[cfg(windows)]
                "make" | "late" => win::play(what, n),
                #[cfg(windows)]
                "hand" => {
                    use std::os::windows::io::AsRawSocket;
                    #[link(name = "kernel32")]
                    extern "system" {
                        fn SetHandleInformation(h: usize, mask: u32, flags: u32) -> i32;
                    }
                    let s = TcpStream::connect(format!("127.0.0.1:{n}")).unwrap();
                    let h = s.as_raw_socket();
                    // SAFETY: `s` is open; 1 is `HANDLE_FLAG_INHERIT`.
                    assert_ne!(unsafe { SetHandleInformation(h as usize, 1, 1) }, 0);
                    // it goes on without this one: that is the test
                    #[allow(clippy::zombie_processes)]
                    again(&format!("have {h}"));
                }
                #[cfg(windows)]
                "have" => {
                    use std::os::windows::io::FromRawSocket;
                    // the first use of a socket sets the library up
                    drop(TcpListener::bind("127.0.0.1:0"));
                    // SAFETY: inherited, and nobody else's in this process.
                    until_closed(unsafe { TcpStream::from_raw_socket(n.parse().unwrap()) });
                }
                _ => panic!("{what}"),
            }
        }

        /// A listener, and who came to it from a program that does `what`.
        fn visit(what: &str) -> (Child, TcpStream, SocketAddr, SocketAddr) {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let door = l.local_addr().unwrap();
            let c = again(&format!("{what} {}", door.port()));
            let (kept, asker) = accept(&l);
            (c, kept, asker, door)
        }

        fn accept(l: &TcpListener) -> (TcpStream, SocketAddr) {
            l.set_nonblocking(true).unwrap();
            let t = std::time::Instant::now();
            loop {
                match l.accept() {
                    Ok(c) => return c,
                    // another account's first program takes 20 to 35 s on a CI runner, and once took more than 60
                    Err(_) if t.elapsed().as_secs() < 300 => {
                        std::thread::sleep(std::time::Duration::from_millis(50))
                    }
                    Err(e) => panic!("nobody came: {e}"),
                }
            }
        }

        #[test]
        fn another_program_of_this_user_is_let_in() {
            let (mut c, _kept, asker, door) = visit("ask");
            assert_eq!(ours(asker, door), Ok(()));
            // one that is not there
            let mut wrong = asker;
            wrong.set_port(door.port());
            assert_eq!(ours(wrong, door), Err(No::Missing));
            c.kill().unwrap();
            c.wait().unwrap();
            let r = ours(asker, door);
            assert!(matches!(r, Err(No::Missing | No::Closed)), "gone: {r:?}");
        }

        /// `net session` is an administrator's only.
        #[test]
        fn the_rights_of_this_program() {
            #[cfg(target_os = "linux")]
            let more = String::from_utf8(Command::new("id").arg("-u").output().unwrap().stdout)
                .unwrap()
                .trim()
                == "0";
            #[cfg(windows)]
            let more = Command::new("net")
                .arg("session")
                .output()
                .unwrap()
                .status
                .success();
            println!(
                "rights: more than a user's: {more}; ordinary: {}",
                ordinary_user()
            );
            #[cfg(windows)]
            {
                // a CI runner may be in session 0, and then nobody there is ordinary
                let (elevated, session, sid) = os::rights().unwrap();
                println!(
                    "rights: elevated {elevated}, session {session}, a SID of {} bytes",
                    sid.len()
                );
                assert_eq!(elevated != 0, more);
                assert_eq!(ordinary_user(), !more && session != 0);
            }
            #[cfg(target_os = "linux")]
            assert_eq!(ordinary_user(), !more);
        }

        #[test]
        fn this_program_itself_is_not() {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let door = l.local_addr().unwrap();
            let _asks = TcpStream::connect(door).unwrap();
            let (_kept, asker) = l.accept().unwrap();
            assert_eq!(ours(asker, door), Err(No::Bridge));
        }

        /// The table goes on naming the process that made the socket.
        #[cfg(windows)]
        #[test]
        fn a_socket_handed_on_by_a_program_that_is_gone_is_refused() {
            let (mut c, kept, asker, door) = visit("hand");
            assert!(c.wait().unwrap().success());
            let SocketAddr::V4(from) = asker else {
                panic!()
            };
            let row = |pid| {
                let t = os::This.v4().unwrap();
                t.into_iter()
                    .find(|r| r.from == from && r.stands && r.owner == pid)
            };
            assert!(row(c.id()).is_some(), "it stands, and names the first one");
            assert_eq!(ours(asker, door), Err(No::Closed), "over, but still known");
            drop(c);
            // its number may be anybody's by now
            assert!(ours(asker, door).is_err(), "forgotten");
            drop(kept);
        }

        /// The real times, with a later process in the place of the one that made the connection.
        #[cfg(windows)]
        #[test]
        fn a_number_given_again_is_refused() {
            struct Again(SocketAddr, u32);
            impl System for Again {
                type Held = <os::This as System>::Held;
                fn v4(&self) -> Option<Vec<Row>> {
                    let mut t = os::This.v4()?;
                    for r in t.iter_mut().filter(|r| SocketAddr::V4(r.from) == self.0) {
                        r.owner = self.1;
                    }
                    Some(t)
                }
                fn v6(&self) -> Option<Vec<Ports>> {
                    os::This.v6()
                }
                fn own(&self, row: &Row) -> Option<bool> {
                    os::This.own(row)
                }
                fn hold(&self, owner: u32) -> Option<Owner<Self::Held>> {
                    os::This.hold(owner)
                }
            }
            let (first, _one, asker, door) = visit("ask");
            let (later, _two, ..) = visit("ask");
            let named = |c: &Child| check(&Again(asker, c.id()), asker, door);
            assert_eq!(named(&first), Ok(()));
            assert_eq!(named(&later), Err(No::Younger));
        }

        /// Sockets as Windows has them, made, bound and connected one step after the other and by different
        /// programs.
        #[cfg(windows)]
        mod win {
            use super::*;
            use std::ffi::c_void;
            use std::io::Write;
            use std::ptr::{null, null_mut};
            use std::time::Duration;

            #[repr(C)]
            struct Address {
                family: u16,
                port: [u8; 2],
                ip: [u8; 4],
                zero: [u8; 8],
            }

            #[repr(C)]
            struct Overlapped {
                kept: [usize; 2],
                offset: u64,
                event: usize,
            }

            type ConnectEx = unsafe extern "system" fn(
                usize,
                *const Address,
                i32,
                *const c_void,
                u32,
                *mut u32,
                *mut Overlapped,
            ) -> i32;

            #[link(name = "ws2_32")]
            extern "system" {
                fn WSASocketW(
                    f: i32,
                    t: i32,
                    p: i32,
                    info: *const c_void,
                    g: u32,
                    fl: u32,
                ) -> usize;
                fn bind(s: usize, a: *const Address, len: i32) -> i32;
                fn connect(s: usize, a: *const Address, len: i32) -> i32;
                fn WSAGetLastError() -> i32;
                fn WSAIoctl(
                    s: usize,
                    code: u32,
                    input: *const c_void,
                    in_len: u32,
                    output: *mut c_void,
                    out_len: u32,
                    got: *mut u32,
                    o: *mut c_void,
                    done: *const c_void,
                ) -> i32;
                fn WSAGetOverlappedResult(
                    s: usize,
                    o: *mut Overlapped,
                    got: *mut u32,
                    wait: i32,
                    flags: *mut u32,
                ) -> i32;
            }

            fn address(ip: [u8; 4], port: u16) -> Address {
                Address {
                    family: 2,
                    port: port.to_be_bytes(),
                    ip,
                    zero: [0; 8],
                }
            }

            const LEN: i32 = 16;

            fn connect_ex(s: usize, to: &Address) {
                // {25A207B9-DDF3-4660-8EE9-76E58C74063E}
                let id: [u8; 16] = [
                    0xB9, 0x07, 0xA2, 0x25, 0xF3, 0xDD, 0x60, 0x46, 0x8E, 0xE9, 0x76, 0xE5, 0x8C,
                    0x74, 0x06, 0x3E,
                ];
                let mut f: Option<ConnectEx> = None;
                let mut n = 0u32;
                let mut o = Overlapped {
                    kept: [0; 2],
                    offset: 0,
                    event: 0,
                };
                // SAFETY: every buffer is as long as said and lives until the connection stands.
                unsafe {
                    let r = WSAIoctl(
                        s,
                        0xC800_0006,
                        id.as_ptr().cast(),
                        16,
                        (&raw mut f).cast(),
                        8,
                        &mut n,
                        null_mut(),
                        null(),
                    );
                    assert_eq!(r, 0, "{}", WSAGetLastError());
                    let ok = f.unwrap()(s, to, LEN, null(), 0, &mut n, &mut o);
                    assert!(ok != 0 || WSAGetLastError() == 997, "{}", WSAGetLastError());
                    let ok = WSAGetOverlappedResult(s, &mut o, &mut n, 1, &mut 0);
                    assert_ne!(ok, 0, "{}", WSAGetLastError());
                }
            }

            /// "make": `PORT HOW HAND`. "late": the same and what the first one did, with its socket.
            pub fn play(what: &str, n: &str) {
                use std::os::windows::io::FromRawSocket;
                drop(TcpListener::bind("127.0.0.1:0")); // sets the library up
                let mut f: Vec<String> = n.split(' ').map(String::from).collect();
                if what == "make" {
                    let made = os::now();
                    // SAFETY: numbers, then an address that lives through the call.
                    let s = unsafe { WSASocketW(2, 1, 6, null(), 0, 1) };
                    assert_ne!(s, usize::MAX);
                    std::thread::sleep(Duration::from_millis(200));
                    let bound = os::now();
                    if f[1] != "plain" {
                        let a = address([0; 4], 0);
                        // SAFETY: as above.
                        assert_eq!(unsafe { bind(s, &a, LEN) }, 0);
                    }
                    let me = std::process::id();
                    f.extend([
                        s.to_string(),
                        me.to_string(),
                        made.to_string(),
                        bound.to_string(),
                    ]);
                    if f[2] == "hand" {
                        // it goes on without this one: that is the test
                        #[allow(clippy::zombie_processes)]
                        again(&format!("late {}", f.join(" ")));
                        return;
                    }
                }
                std::thread::sleep(Duration::from_millis(500));
                let s: usize = f[3].parse().unwrap();
                let to = address([127, 0, 0, 1], f[0].parse().unwrap());
                let asks = os::now();
                if f[1] == "ex" {
                    connect_ex(s, &to);
                } else {
                    // SAFETY: `s` is open here, and `to` lives through the call.
                    assert_eq!(unsafe { connect(s, &to, LEN) }, 0);
                }
                // SAFETY: nobody else's in this process.
                let mut s = unsafe { TcpStream::from_raw_socket(s as _) };
                let say = format!("{} {} {} {} {asks}\n", f[4], f[5], f[6], std::process::id());
                s.write_all(say.as_bytes()).unwrap();
                drop(s.read(&mut [0]));
            }

            /// The check rests on this: the table names the process that made the socket, with the time it was
            /// made at, whoever bound or connected it later, with `connect` or `ConnectEx`. That process was
            /// running then, so one that has its number later started later.
            #[test]
            fn the_table_names_who_made_the_socket_and_when() {
                use std::io::BufRead;
                for hand in ["hand", "keep"] {
                    for how in ["plain", "bind", "ex"] {
                        let l = TcpListener::bind("127.0.0.1:0").unwrap();
                        let door = l.local_addr().unwrap();
                        let mut c = again(&format!("make {} {how} {hand}", door.port()));
                        let ended = (hand == "hand").then(|| {
                            assert!(c.wait().unwrap().success());
                            os::now()
                        });
                        let (kept, asker) = accept(&l);
                        kept.set_nonblocking(false).unwrap();
                        let mut said = String::new();
                        std::io::BufReader::new(&kept).read_line(&mut said).unwrap();
                        let n: Vec<u64> = said
                            .split_whitespace()
                            .map(|n| n.parse().unwrap())
                            .collect();
                        let [a, made, bound, b, asks] = n[..] else {
                            panic!("{said}")
                        };
                        let rows = os::This.v4().unwrap();
                        let r = rows
                            .iter()
                            .find(|r| SocketAddr::V4(r.from) == asker)
                            .unwrap();
                        assert_eq!(u64::from(r.owner), a, "{hand} {how}: who made it, not {b}");
                        assert!(
                            made <= r.socket && r.socket <= bound,
                            "{hand} {how}: when it was made, not when bound ({bound}) or connected ({asks})"
                        );
                        if let Some(e) = ended {
                            // so a process with that number since then is younger
                            assert!(r.socket < e);
                            assert!(ours(asker, door).is_err());
                        }
                    }
                }
            }
        }

        /// CI has another account and says how to connect as it, with `PORT` for the port.
        #[test]
        #[ignore = "needs a second account: MOTE_OTHER_USER"]
        fn a_program_of_another_account_is_refused() {
            let how = std::env::var("MOTE_OTHER_USER").unwrap();
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let door = l.local_addr().unwrap();
            let mut other = std::process::Command::new("sh")
                .args(["-c", &how.replace("PORT", &door.port().to_string())])
                .spawn()
                .unwrap();
            let (kept, asker) = accept(&l);
            let r = ours(asker, door);
            println!("another account: {r:?}");
            drop(kept);
            let _ = other.wait();
            // on Windows its program may be closed to this one
            assert!(matches!(r, Err(No::Other | No::Closed)), "{r:?}");
        }
    }
}
