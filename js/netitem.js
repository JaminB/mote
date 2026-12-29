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
  return net ? { net } : { magnet: buildMagnet({ hash: e.h, name: e.n, trackers: e.tr || [] }) }
}

/** May a library file bring this `nw`? One this page cannot read whole may still be a newer page's. */
export const nwFits = nw => isObj(nw) && JSON.stringify(nw).length <= NW_MAX

/** The networks the bridge can speak, from GET /bridge: a list of ids, or null from a bridge that knows of none. */
export const networksOf = info => Array.isArray(info?.networks) ? info.networks.filter(n => typeof n === 'string' && NET_ID.test(n)) : null

export const NET_TEXT = {
  state: 'cannot be fetched now',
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
