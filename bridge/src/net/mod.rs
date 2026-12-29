// Networks beside BitTorrent (#293): the generic layer. It names none. A driver (`drivers/`) knows its network's wire format and
// nothing of Mote's cache, routes, plugins or library; every socket of it comes from the gate.
#![allow(dead_code)] // until the routes are there

mod driver;
mod facts;
mod handles;
mod id;
mod item;
mod layer;
mod ranges;
mod rules;
mod settings;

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
