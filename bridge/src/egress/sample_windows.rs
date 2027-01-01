// The watch's eyes on Windows: the adapters, and being told of a change. Sends nothing.

use super::watch::{IfaceNow, Kind};
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{LazyLock, Mutex};
use tokio::sync::watch;
use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, HANDLE};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    CancelMibChangeNotify2, GetAdaptersAddresses, GetBestInterfaceEx, GetIfEntry2,
    MibDeleteInstance, NotifyIpInterfaceChange, NotifyRouteChange2, NotifyUnicastIpAddressChange,
    GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
    GAA_FLAG_SKIP_MULTICAST, GAA_FLAG_SKIP_UNICAST, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211,
    IF_TYPE_PROP_VIRTUAL, IF_TYPE_TUNNEL, IP_ADAPTER_ADDRESSES_LH, MIB_IF_ROW2, MIB_IPFORWARD_ROW2,
    MIB_IPINTERFACE_ROW, MIB_NOTIFICATION_TYPE, MIB_UNICASTIPADDRESS_ROW,
};
use windows_sys::Win32::NetworkManagement::Ndis::{IfOperStatusUp, NET_LUID_LH};
use windows_sys::Win32::Networking::WinSock::{
    IpDadStateDeprecated, IpDadStatePreferred, AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR, SOCKADDR_IN,
    SOCKADDR_IN6, SOCKET_ADDRESS,
};

/// `None` when Windows refuses.
pub fn ifaces() -> Option<Vec<IfaceNow>> {
    adapters(GAA_FLAG_SKIP_DNS_SERVER, read)
}

/// The name servers of each adapter, by its number.
pub fn name_servers() -> Vec<(u32, Ipv4Addr)> {
    adapters(GAA_FLAG_SKIP_UNICAST, servers).unwrap_or_default()
}

/// Each adapter that is up, by its number: this computer's own IPv4 addresses on it, and the routers it may leave by, whatever
/// the default route is now.
pub fn routers() -> Vec<(u32, Vec<Ipv4Addr>, Vec<Ipv4Addr>)> {
    let more = GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_INCLUDE_GATEWAYS;
    adapters(more, ways).unwrap_or_default()
}

/// `read` gets what Windows filled in, which stands until it returns.
fn adapters<T>(more: u32, read: unsafe fn(*const IP_ADAPTER_ADDRESSES_LH) -> T) -> Option<T> {
    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | more;
    let mut len = 16 * 1024;
    // more may come between two calls, so once or twice is not always enough
    for _ in 0..4 {
        // in eights, for the alignment
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        let first = buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: `buf` has at least `len` bytes
        let r = unsafe {
            GetAdaptersAddresses(AF_UNSPEC.into(), flags, std::ptr::null(), first, &mut len)
        };
        match r {
            // SAFETY: Windows filled `buf`, which stands until all is copied out of it
            0 => return Some(unsafe { read(first) }),
            ERROR_BUFFER_OVERFLOW => {}
            _ => return None,
        }
    }
    None
}

/// SAFETY: `at` is what `GetAdaptersAddresses` filled, or null.
unsafe fn servers(mut at: *const IP_ADAPTER_ADDRESSES_LH) -> Vec<(u32, Ipv4Addr)> {
    let mut out = vec![];
    while !at.is_null() {
        let a = &*at;
        let mut next = a.FirstDnsServerAddress;
        while !next.is_null() {
            if let Some(IpAddr::V4(ip)) = address(&(*next).Address) {
                out.push((a.Anonymous1.Anonymous.IfIndex, ip));
            }
            next = (*next).Next;
        }
        at = a.Next;
    }
    out
}

/// SAFETY: `at` is what `GetAdaptersAddresses` filled, or null.
unsafe fn ways(mut at: *const IP_ADAPTER_ADDRESSES_LH) -> Vec<(u32, Vec<Ipv4Addr>, Vec<Ipv4Addr>)> {
    let mut out = vec![];
    while !at.is_null() {
        let a = &*at;
        at = a.Next;
        if a.OperStatus != IfOperStatusUp {
            continue;
        }
        let (mut own, mut routers) = (vec![], vec![]);
        let mut next = a.FirstUnicastAddress;
        while !next.is_null() {
            if let Some(IpAddr::V4(ip)) = address(&(*next).Address) {
                own.push(ip);
            }
            next = (*next).Next;
        }
        let mut next = a.FirstGatewayAddress;
        while !next.is_null() {
            if let Some(IpAddr::V4(ip)) = address(&(*next).Address) {
                routers.push(ip);
            }
            next = (*next).Next;
        }
        out.push((a.Anonymous1.Anonymous.IfIndex, own, routers));
    }
    out
}

/// SAFETY: `at` is what `GetAdaptersAddresses` filled, or null.
unsafe fn read(mut at: *const IP_ADAPTER_ADDRESSES_LH) -> Vec<IfaceNow> {
    let mut out = vec![];
    while !at.is_null() {
        let a = &*at;
        let (mut v4, mut v6) = (vec![], vec![]);
        let mut next = a.FirstUnicastAddress;
        while !next.is_null() {
            let u = &*next;
            // not one that is still being tried, or that another computer has
            if [IpDadStatePreferred, IpDadStateDeprecated].contains(&u.DadState) {
                match address(&u.Address) {
                    Some(IpAddr::V4(a)) => v4.push(a),
                    Some(IpAddr::V6(a)) => v6.push(a),
                    None => {}
                }
            }
            next = u.Next;
        }
        let name = wide(a.FriendlyName);
        let descr = wide(a.Description);
        // 0 for a family that is turned off on it
        let index = match a.Anonymous1.Anonymous.IfIndex {
            0 => a.Ipv6IfIndex,
            n => n,
        };
        out.push(IfaceNow {
            id: (!a.AdapterName.is_null())
                .then(|| std::ffi::CStr::from_ptr(a.AdapterName.cast()))
                .map(|c| c.to_string_lossy().into_owned()),
            kind: kind(a.IfType, hardware(a.Luid), &name, &descr),
            name,
            descr: (!descr.is_empty()).then_some(descr),
            index,
            up: a.OperStatus == IfOperStatusUp,
            v4,
            v6,
        });
        at = a.Next;
    }
    out
}

/// SAFETY: null, or a text that ends in 0.
unsafe fn wide(p: *const u16) -> String {
    if p.is_null() {
        return String::new();
    }
    let len = (0..).take_while(|i| *p.add(*i) != 0).count();
    String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
}

/// SAFETY: as `GetAdaptersAddresses` gave it: the length is that of what it points to.
unsafe fn address(a: &SOCKET_ADDRESS) -> Option<IpAddr> {
    let (p, len) = (a.lpSockaddr, a.iSockaddrLength as usize);
    if p.is_null() || len < size_of::<SOCKADDR_IN>() {
        return None;
    }
    match (*p).sa_family {
        AF_INET => {
            let a = p.cast::<SOCKADDR_IN>().read_unaligned();
            Some(Ipv4Addr::from(u32::from_be(a.sin_addr.S_un.S_addr)).into())
        }
        AF_INET6 if len >= size_of::<SOCKADDR_IN6>() => {
            let a = p.cast::<SOCKADDR_IN6>().read_unaligned();
            Some(Ipv6Addr::from(a.sin6_addr.u.Byte).into())
        }
        _ => None,
    }
}

/// Is there a device behind it? `false` too when Windows does not say.
fn hardware(luid: NET_LUID_LH) -> bool {
    let mut row = MIB_IF_ROW2 {
        InterfaceLuid: luid,
        ..Default::default()
    };
    // SAFETY: a whole row, with the id it is asked by
    let r = unsafe { GetIfEntry2(&mut row) };
    // `HardwareInterface` is the first bit
    r == 0 && row.InterfaceAndOperStatusFlags._bitfield & 1 != 0
}

/// `ty`: Windows' `IfType`. Tunnels that act as a network card (OpenVPN's older driver) say they are one, and only
/// their description tells: anybody may name an adapter. Whatever else is no hardware may be a VPN or not. So may PPP:
/// it is Windows' own VPNs, and the internet itself where this computer dials it.
fn kind(ty: u32, hardware: bool, name: &str, descr: &str) -> Kind {
    let said = format!("{name} {descr}").to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| said.contains(w));
    let descr = descr.to_ascii_lowercase();
    let tunnels = ["tap-", "wintun", "wireguard", "openvpn", "vpn"];
    if has(&["tailscale", "zerotier"]) {
        return Kind::Mesh;
    }
    match ty {
        IF_TYPE_PROP_VIRTUAL | IF_TYPE_TUNNEL if !hardware => Kind::Tunnel,
        IF_TYPE_ETHERNET_CSMACD if tunnels.iter().any(|t| descr.contains(t)) => Kind::Tunnel,
        IF_TYPE_ETHERNET_CSMACD if hardware => Kind::Wired,
        IF_TYPE_IEEE80211 if hardware => Kind::Wifi,
        _ => Kind::Other,
    }
}

/// The adapter Windows' table names for this address; 0 when it does not say.
pub fn route_index(to: SocketAddr) -> u32 {
    let mut index = 0;
    let r = match to {
        SocketAddr::V4(a) => {
            // SAFETY: all of it may be 0
            let mut s: SOCKADDR_IN = unsafe { std::mem::zeroed() };
            s.sin_family = AF_INET;
            s.sin_addr.S_un.S_addr = u32::from(*a.ip()).to_be();
            // SAFETY: a whole address, and a place for the answer
            unsafe { GetBestInterfaceEx((&raw const s).cast::<SOCKADDR>(), &mut index) }
        }
        SocketAddr::V6(a) => {
            // SAFETY: as above
            let mut s: SOCKADDR_IN6 = unsafe { std::mem::zeroed() };
            s.sin6_family = AF_INET6;
            s.sin6_addr.u.Byte = a.ip().octets();
            // SAFETY: as above
            unsafe { GetBestInterfaceEx((&raw const s).cast::<SOCKADDR>(), &mut index) }
        }
    };
    if r == 0 {
        index
    } else {
        0
    }
}

/// Counts what Windows told. It stands as long as the program, so a late call of Windows' finds it whatever has ended
/// meanwhile, and nothing has to be handed to Windows.
static TOLD: LazyLock<watch::Sender<u64>> = LazyLock::new(|| watch::Sender::new(0));

/// How often each adapter was taken away, by its number.
static TAKEN: Mutex<BTreeMap<u32, u64>> = Mutex::new(BTreeMap::new());

pub fn taken_away() -> BTreeMap<u32, u64> {
    TAKEN.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn told() {
    TOLD.send_modify(|n| *n = n.wrapping_add(1));
}

unsafe extern "system" fn adapter(
    _: *const c_void,
    row: *const MIB_IPINTERFACE_ROW,
    what: MIB_NOTIFICATION_TYPE,
) {
    // before the waking, so that whoever is woken sees it
    if what == MibDeleteInstance && !row.is_null() {
        let mut taken = TAKEN.lock().unwrap_or_else(|e| e.into_inner());
        // SAFETY: Windows' own row, which stands during the call
        *taken.entry(unsafe { (*row).InterfaceIndex }).or_default() += 1;
    }
    told();
}

unsafe extern "system" fn new_address(
    _: *const c_void,
    _: *const MIB_UNICASTIPADDRESS_ROW,
    _: MIB_NOTIFICATION_TYPE,
) {
    told();
}

unsafe extern "system" fn route(
    _: *const c_void,
    _: *const MIB_IPFORWARD_ROW2,
    _: MIB_NOTIFICATION_TYPE,
) {
    told();
}

pub struct Changes {
    told: watch::Receiver<u64>,
    #[allow(dead_code)] // kept for its end, which tells Windows to stop
    asked: Vec<Asked>,
}

/// One thing that Windows was asked to tell of.
struct Asked(HANDLE);

// SAFETY: a handle is a number to Windows, which takes it from any thread
unsafe impl Send for Asked {}
unsafe impl Sync for Asked {}

impl Asked {
    fn end(&self) -> bool {
        // SAFETY: the handle is Windows' own, and ended once: `Drop` alone calls this
        unsafe { CancelMibChangeNotify2(self.0) == 0 }
    }
}

impl Drop for Asked {
    fn drop(&mut self) {
        self.end();
    }
}

impl Changes {
    /// What it refuses is left to the look every second.
    pub fn listen() -> Option<Changes> {
        let told = TOLD.subscribe();
        let none = std::ptr::null();
        let mut h: [HANDLE; 3] = [std::ptr::null_mut(); 3];
        let [a, b, c] = &mut h;
        // SAFETY: the functions stand as long as the program and use none of what they are given
        let r = unsafe {
            [
                NotifyIpInterfaceChange(AF_UNSPEC, Some(adapter), none, false, a),
                NotifyUnicastIpAddressChange(AF_UNSPEC, Some(new_address), none, false, b),
                NotifyRouteChange2(AF_UNSPEC, Some(route), none, false, c),
            ]
        };
        let good = h.into_iter().zip(r).filter(|(_, r)| *r == 0);
        let asked: Vec<Asked> = good.map(|(h, _)| Asked(h)).collect();
        (!asked.is_empty()).then_some(Changes { told, asked })
    }

    pub async fn next(&mut self) -> Option<()> {
        self.told.changed().await.ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kind_from_what_windows_says() {
        for (ty, hardware, name, descr, want) in [
            (53, false, "Some VPN", "WireGuard Tunnel", Kind::Tunnel),
            (53, true, "Phone card", "Some Mobile Card", Kind::Other),
            (131, false, "6to4", "", Kind::Tunnel),
            // the internet of a computer that dials it, and a VPN of Windows' own
            (23, false, "Broadband Connection", "", Kind::Other),
            (23, false, "Work VPN", "Work VPN", Kind::Other),
            (
                6,
                false,
                "Ethernet 4",
                "TAP-Windows Adapter V9",
                Kind::Tunnel,
            ),
            (6, true, "Ethernet", "Some Gigabit Card", Kind::Wired),
            (6, true, "Cable beside the VPN", "Some Card", Kind::Wired),
            // some company VPNs, and the way out of a computer with virtual machines
            (6, false, "Work", "Some Virtual Miniport", Kind::Other),
            (6, false, "vEthernet", "Virtual Ethernet", Kind::Other),
            (71, true, "Wi-Fi", "Some Wireless Card", Kind::Wifi),
            (71, false, "Wi-Fi 2", "Virtual Wi-Fi", Kind::Other),
            (53, false, "Tailscale", "Tailscale Tunnel", Kind::Mesh),
            (6, false, "ZeroTier One", "ZeroTier Port", Kind::Mesh),
            (24, false, "Loopback", "", Kind::Other),
        ] {
            assert_eq!(kind(ty, hardware, name, descr), want, "{name}");
        }
    }

    /// The loopback adapter is every computer's, and nothing is behind it.
    #[test]
    fn what_windows_does_not_call_hardware_is_none() {
        let luid = |n| NET_LUID_LH { Value: n };
        assert!(!hardware(luid(0)), "no adapter");
        assert!(!hardware(luid(24 << 48)));
    }

    #[test]
    fn every_adapter_has_its_facts() {
        let all = ifaces().unwrap();
        let mut ids: Vec<_> = all.iter().map(|i| i.id.clone().unwrap()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all.len(), "an id is one adapter's");
        assert!(all.iter().all(|i| !i.name.is_empty() && i.index > 0));
    }

    #[test]
    fn the_table_names_loopback_for_itself() {
        let all = ifaces().unwrap();
        for to in ["127.0.0.1:1", "[::1]:1"] {
            let to: SocketAddr = to.parse().unwrap();
            let i = route_index(to);
            let lo = all.iter().find(|a| a.index == i).unwrap();
            assert!(match to.ip() {
                IpAddr::V4(a) => lo.v4.contains(&a),
                IpAddr::V6(a) => lo.v6.contains(&a),
            });
        }
    }

    /// Windows is told to stop, and takes it.
    #[test]
    fn all_three_are_asked_and_ended() {
        let mut c = Changes::listen().unwrap();
        assert_eq!(c.asked.len(), 3);
        for a in std::mem::take(&mut c.asked) {
            assert!(a.end());
            std::mem::forget(a);
        }
    }

    #[tokio::test]
    async fn what_windows_tells_wakes() {
        let mut c = Changes::listen().unwrap();
        // SAFETY: it uses nothing it is given
        unsafe { route(std::ptr::null(), std::ptr::null(), 0) };
        assert_eq!(c.next().await, Some(()));
    }

    #[test]
    fn an_adapter_taken_away_is_counted() {
        // SAFETY: a row of numbers and flags, all of which may be 0
        let mut row: MIB_IPINTERFACE_ROW = unsafe { std::mem::zeroed() };
        // a number no adapter has: this computer's own may go meanwhile too
        row.InterfaceIndex = u32::MAX;
        assert_eq!(taken_away().get(&u32::MAX), None);
        for n in 1..3 {
            // SAFETY: the row stands during the call
            unsafe { adapter(std::ptr::null(), &row, MibDeleteInstance) };
            assert_eq!(taken_away().get(&u32::MAX), Some(&n));
        }
        // SAFETY: no row at all
        unsafe { adapter(std::ptr::null(), std::ptr::null(), MibDeleteInstance) };
    }

    #[test]
    fn a_name_server_has_the_number_of_an_adapter() {
        let all = ifaces().unwrap();
        for (index, _) in name_servers() {
            // a VPN may go between the two
            assert!(all.iter().any(|i| i.index == index) || ifaces().unwrap() != all);
        }
    }
}
