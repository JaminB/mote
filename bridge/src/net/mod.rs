// Networks beside BitTorrent (#293): the generic layer. It names none. A driver (`drivers/`) knows its network's wire format and
// nothing of Mote's cache, routes, plugins or library; every socket of it comes from the gate.
// Until a real driver is in, a released build uses only part of it. The test build has one and shows what nothing uses.
#![cfg_attr(not(test), allow(dead_code))]

mod account;
mod again;
pub mod api;
mod copies;
mod driver;
mod drivers;
mod facts;
mod first;
mod handles;
mod id;
mod item;
mod layer;
mod link;
mod notes;
mod ranges;
mod registry;
mod rules;
pub mod send;
mod settings;
mod share;
mod shared;

#[cfg(test)]
mod account_tests;
#[cfg(test)]
mod again_tests;
#[cfg(test)]
mod first_tests;
#[cfg(test)]
mod link_tests;
#[cfg(test)]
mod none_tests;
#[cfg(all(test, not(windows)))]
mod route_tests;
#[cfg(test)]
mod send_tests;
#[cfg(test)]
mod share_tests;
#[cfg(test)]
mod source_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod trouble_tests;
#[cfg(test)]
mod unordered_tests;
#[cfg(test)]
mod way_tests;

pub(crate) use layer::on_disk;
pub use layer::Net;
pub use registry::slots;

/// The layer over the bridge's own folders. `cache` off: nothing outlives this run.
pub fn start(
    slots: Vec<layer::Slot>,
    gate: &crate::egress::Gate,
    dirs: &crate::paths::Dirs,
    cache: bool,
) -> std::sync::Arc<Net> {
    let places = layer::Places {
        cache: dirs.cache.clone(),
        keep: dirs.keep.clone(),
        data: cache.then(|| dirs.data.clone()),
    };
    Net::new(slots, gate.clone(), places)
}

/// For tests of the rest of the bridge: the layer without a network, and one whole file that one left in the cache. -> its id
#[cfg(all(test, not(windows)))] // where those tests are
pub fn left(
    dirs: &crate::paths::Dirs,
    gate: &crate::egress::Gate,
    size: usize,
    used: u64,
) -> (String, std::sync::Arc<Net>) {
    use driver::Driver;
    let facts = drivers::example::Example::new(([127, 0, 0, 1], 9).into()).facts();
    let file = id::Listed {
        name: "a song.flac".into(),
        size: size as u64,
        raw: None,
    };
    let at = ("example-person", "Music", &["Music".to_string()][..]);
    let (h, mut item) =
        item::Item::make(facts, at, [7; 16], vec![(file, None)], used).expect("an item");
    item.files[0].safe.add(0, size as u64);
    item.files[0].checked = true;
    let dir = dirs.cache.join(&h);
    item.save(&dir).unwrap();
    std::fs::write(dir.join("0.part"), vec![1; size]).unwrap();
    (h, start(Vec::new(), gate, dirs, true))
}

/// A file at a source, as the network names it.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Remote {
    pub source: String,
    /// In the network's own form.
    pub folder: String,
    pub name: String,
    pub size: u64,
    /// The name's bytes as they came, when they were not UTF-8: what the driver asks with.
    pub raw: Option<Vec<u8>>,
    /// SHA-256, on a network with check values.
    pub check: Option<[u8; 32]>,
}
