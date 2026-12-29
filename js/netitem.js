// A library item that is not a torrent: its document holds `nw` (which network, who, where), and its id `h` only looks like
// an info-hash. Handed to a bridge or an engine as a torrent, that id would be asked for at trackers and the DHT, so
// sourceOf() decides for every item what it may be fetched as, and never makes a magnet of such a one. Pure.
import { buildMagnet } from './codec.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
export const NET_ID = /^[a-z][a-z0-9]{1,15}$/
export const UNREAD = '?' // `nw` is there, but this page cannot read which network: still no torrent
export const NW_MAX = 8 * 1024 // characters of `nw` as JSON that a library file may bring

/** The network of a document or entry: its id, UNREAD, or null for a torrent. Anything at all in `nw` makes it no torrent. */
export const networkOf = e => e?.nw == null ? null : isObj(e.nw) && typeof e.nw.n === 'string' && NET_ID.test(e.nw.n) ? e.nw.n : UNREAD

/** What an item is fetched as. -> { magnet } for a torrent, { net } for anything else. */
export function sourceOf (e) {
  const net = networkOf(e) ?? e.net ?? null
  return net ? { net } : { magnet: buildMagnet({ hash: e.h, name: e.n, trackers: e.tr || [], told: e.told }) }
}

/** May a library file bring this `nw`? One this page cannot read whole may still be a newer page's. */
export const nwFits = nw => isObj(nw) && JSON.stringify(nw).length <= NW_MAX

/** The networks the bridge can speak, from GET /bridge: a list of ids, or null from a bridge that knows of none. */
export const networksOf = info => Array.isArray(info?.networks) ? info.networks.filter(n => typeof n === 'string' && NET_ID.test(n)) : null

export const NET_TEXT = {
  state: 'cannot be fetched now',
  held: 'your bridge has this',
  press: 'Press play to fetch this file.',
  sheet: 'this file comes from a network: ask for it with networks.fetch',
  share: 'This cannot be shared with a link.',
  unread: 'This needs a newer version of Mote.',
  noBridge: 'This needs the bridge.',
  asking: 'This cannot be fetched now.',
  bridge: 'This needs a newer bridge.',
  app: 'This is not available in this app.',
  plugin: id => `This needs a plugin for ${id}.`
}
/**
 * Why the item cannot be fetched, a sentence. net: networkOf; bridge: is one connected; networks: networksOf its answer,
 * undefined while it has not answered; app: inside the Android app, whose bridge is part of it.
 */
export function netNeeds (net, { bridge = false, networks, app = false } = {}) {
  if (net === UNREAD) return NET_TEXT.unread
  if (!bridge) return NET_TEXT.noBridge
  if (networks === undefined) return NET_TEXT.asking
  if (networks?.includes(net)) return NET_TEXT.plugin(net)
  return app && networks ? NET_TEXT.app : NET_TEXT.bridge
}

/**
 * "add it back" on a playlist's song whose item is gone: the bare id is enough for a torrent. An item that was none would come back as a bare
 * entry that every browser then takes for a torrent, so it is refused unless this visit still knows what it was (lib.netOf, whose
 * `nw` upsert puts back). refused(h) says why. -> whether it is back.
 */
export function bringBack (h, { lib, refused, trackers = [] }) {
  if (!lib.netOf(h) && refused(h)) return false
  lib.upsert(h, { n: '', tr: trackers })
  lib.touch(h)
  return true
}
/** Opening a plugin's link came to ok: true, false (it is no link) or null (refused, for what is no torrent). Each has its own words. */
export function openedOr (ok, none) {
  if (ok) return true
  throw new Error(ok === null ? NET_TEXT.state : none)
}
/**
 * May this file of such an item be read or fetched without asking the user? Only one that is whole on the disk or that he chose: to keep, to
 * download, or (agreed) by pressing play himself in this visit. Reading any other makes the bridge ask somebody for it.
 * fs: cache.js fileState, null when the bridge does not have the item.
 */
export const chosenFile = (fs, agreed = false) => agreed || (!!fs && (fs.ready === true || fs.mode === 'warm' || fs.mode === 'keep'))
/** The bridge has an item this library has no record of as one: an entry made of it would be a bare id, a torrent to every other browser. */
export const unrecorded = (net, known) => !!net && !known
/** Can an answer of the bridge be kept as such an item? Without `nw` that fits its network it would come back as a torrent. */
export const recordable = item => nwFits(item?.nw) && networkOf(item) === item.net
/** What was fetched goes into the library with where it came from, also where an entry without that is there already. -> whether it did */
export function keepItem (item, { lib, entry, by }) {
  if (!recordable(item)) return false
  const h = item.infoHash
  if (!lib.has(h)) lib.upsert(h, { ...entry, nw: item.nw, by })
  else if (!lib.netOf(h)) lib.upsert(h, { nw: item.nw, tr: [] })
  return true
}
