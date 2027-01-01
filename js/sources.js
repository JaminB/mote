// Where the library's items come from: this device, and the lists of other bridges this one connects to,
// merged into one set of entries the catalog is built from, with a filter to see one source alone. Pure:
// app.js hands in what it holds in memory and renders the result.
//
// Nothing from another bridge is ever stored (AGENTS.md rule 5): a remote entry lives only in what this
// returns, is never passed to library.js, and becomes part of the library only when the user opens or
// adds it (app.js openFromRemote). The filter itself is not remembered either: a reload starts at ALL.
import { shortName } from './remotes.js'

// A show held partly here and partly on another bridge: what to resume and how many are unwatched come
// from the library's own copy (merged: the merged show, local: the same show in the library alone), since an
// episode only on another bridge cannot be marked or resumed here. The merged one when nothing is held.
export const ownShow = (merged, local) => local?.episodes?.length ? local : merged

export const ALL = 'all'
export const HERE = 'here'
// across every remote list together; a list is already capped by remotes.js LIST_LIMITS on its own
export const MERGE_LIMITS = { files: 40000, torrents: 20000 }

// A list stays merged while its bridge is asked again or does not answer (its last list is still what it
// has); a link revoked, a bridge removed or an answer that cannot be read take it out at once.
const KEEP = new Set(['online', 'offline', 'asking'])
const stateOf = (status, id) => status?.get(id) || 'asking'
const listed = (id, listings, status) => !!listings?.get(id) && KEEP.has(stateOf(status, id))

/** How many bridges are in each state. status: Map id -> state (remotes.js statusOf). */
export function counts (status) {
  const out = {}
  for (const s of status?.values() || []) out[s] = (out[s] || 0) + 1
  return out
}

/**
 * The other bridges' lists as one string, for knowing when a merge is stale: a list replaced (idOf: one number per
 * list object), a state changed or a bridge gone changes it. Neither the filter nor anything else is in it.
 */
export function listsSig (remotes = [], status = new Map(), listings = new Map(), idOf = () => 0) {
  return remotes.map(x => x.id + '=' + (status.get(x.id) || '') + '#' + idOf(listings.get(x.id))).join(',')
}

/** A filter that still names something: ALL, HERE or a connected bridge's id; anything else is ALL. */
export function normalFilter (filter, remotes = []) {
  if (filter === ALL || filter === HERE) return filter
  return remotes.some(r => r.id === filter) ? filter : ALL
}

/**
 * The entries to build the catalog from.
 * local: the library's entries; remotes: [{ id, name }] in the order the bridge lists them (first connected
 * first); listings: Map id -> { entries } (remotes.js entryOf, derived); status: Map id -> state.
 * -> { entries, origin, remote, byHash, truncated }
 *   origin: Map h -> { here, from: [ids] } (null: everything is this device's, the library as it is)
 *   remote: Map h -> entry, for the entries only another bridge has (what opening one adds)
 *   byHash: Map h -> entry for everything in `entries` (null with origin null: ask the library)
 * A torrent is one entry: this device's copy wins, then the bridge connected first; the others are
 * remembered in `from`. A bridge's own view (filter = its id) shows this device's copy where it has one.
 */
export function merge ({ local = [], remotes = [], listings, status, filter = ALL }) {
  filter = normalFilter(filter, remotes)
  const ids = filter === HERE ? [] : (filter === ALL ? remotes.map(r => r.id) : [filter]).filter(id => listed(id, listings, status))
  if (!ids.length && filter !== HERE && filter !== ALL) return { entries: [], origin: new Map(), remote: new Map(), byHash: new Map(), truncated: false }
  if (!ids.length) return { entries: local, origin: null, remote: new Map(), byHash: null, truncated: false }
  const origin = new Map()
  const mine = new Map()
  for (const e of local) { mine.set(e.h, e); origin.set(e.h, { here: true, from: [] }) }
  const entries = filter === ALL ? [...local] : []
  const byHash = new Map(filter === ALL ? mine : [])
  const remote = new Map()
  let files = 0; let truncated = false
  for (const id of ids) {
    for (const e of listings.get(id).entries || []) {
      const o = origin.get(e.h)
      if (o) {
        if (!o.from.includes(id)) o.from.push(id)
        if (!byHash.has(e.h)) { const x = mine.get(e.h) || remote.get(e.h); byHash.set(e.h, x); entries.push(x) }
        continue
      }
      const n = e.files?.length || 0
      if (remote.size + 1 > MERGE_LIMITS.torrents || files + n > MERGE_LIMITS.files) { truncated = true; continue }
      files += n
      origin.set(e.h, { here: false, from: [id] })
      remote.set(e.h, e); byHash.set(e.h, e); entries.push(e)
    }
  }
  return { entries, origin, remote, byHash, truncated }
}

/**
 * The choices of the filter: all, this device, then each connected bridge.
 * -> [{ id, name, short, state, count, active }]; count: torrents it holds (a bridge's only while its list is merged).
 */
export function sourceList ({ remotes = [], listings, status, filter = ALL, localCount = 0, has = () => false }) {
  const f = normalFilter(filter, remotes)
  const all = new Set()
  let remoteOnly = 0
  const rows = remotes.map(r => {
    const on = listed(r.id, listings, status)
    const list = on ? listings.get(r.id).entries || [] : []
    for (const e of list) if (!all.has(e.h)) { all.add(e.h); if (!has(e.h)) remoteOnly++ }
    return { id: r.id, name: r.name, short: shortName(r.name), state: stateOf(status, r.id), count: list.length, active: f === r.id }
  })
  // all: this device's torrents and every one only a bridge has (has(h): this device has it too)
  return [
    { id: ALL, name: 'all', short: 'all', state: 'online', count: localCount + remoteOnly, active: f === ALL },
    { id: HERE, name: 'this device', short: 'this device', state: 'online', count: localCount, active: f === HERE },
    ...rows
  ]
}

/** The entry to add for torrent h: from the first bridge whose merged list has it, whatever the filter; or null. */
export function findRemote (h, { remotes = [], listings, status }) {
  for (const r of remotes) {
    if (!listed(r.id, listings, status)) continue
    const e = (listings.get(r.id).entries || []).find(x => x.h === h)
    if (e) return e
  }
  return null
}

/** Does a bridge list torrent h? -> 'here': one that answers does, 'away': only one that does not answer now did, null: none. */
export function whoLists (h, { remotes = [], listings, status }) {
  const has = remotes.filter(r => listed(r.id, listings, status) && (listings.get(r.id).entries || []).some(e => e.h === h))
  return has.some(r => stateOf(status, r.id) === 'online') ? 'here' : has.length ? 'away' : null
}

/** Is there anything to filter: some bridge whose list is merged? */
export const anyListed = ({ remotes = [], listings, status }) => remotes.some(r => listed(r.id, listings, status))

/** Where a catalog item's files are: here if any of them is in the library; from: the bridges of the others. */
export function itemOrigin (item, origin) {
  if (!origin) return { here: true, from: [] }
  let here = false; const from = []
  for (const r of item?.refs || []) {
    const o = origin.get(r.h)
    if (!o || o.here) { here = true; continue }
    for (const id of o.from) if (!from.includes(id)) from.push(id)
  }
  return { here, from }
}

/** The quiet word on a tile with no copy here: the bridge's short name, "+n" with more. names: Map id -> name. */
export function badgeOf (o, names) {
  if (!o || o.here || !o.from.length) return ''
  const first = shortName(names?.get(o.from[0]) || 'another bridge')
  return o.from.length > 1 ? `${first} +${o.from.length - 1}` : first
}

/** May the library act on torrent h (watched, edit, keep, share)? Only for what is in the library. */
export const canAct = (origin, h) => !origin || origin.get(h)?.here !== false

/**
 * Do two merges hold the same remote-only torrents? (Maps or Sets of hashes.) What is built from them alone,
 * the search index over them, is kept while this holds: a progress save or a new picture here changes nothing there.
 */
export function sameKeys (a, b) {
  if (a === b) return true
  if (!a || !b || a.size !== b.size) return false
  for (const k of a.keys()) if (!b.has(k)) return false
  return true
}

// What the search index reads of a remote entry (remotes.js entryOf): its name, when it was added, its files.
function sameEntry (x, y) {
  if (x === y) return true
  if (!x || !y || x.n !== y.n || x.added !== y.added || x.size !== y.size) return false
  const a = x.files || []; const b = y.files || []
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i].p !== b[i].p || a[i].l !== b[i].l) return false
  return true
}

/**
 * Do two merges' remote-only torrents (Maps hash -> entry) read the same to a search? The same hashes is not
 * enough: a list read again may rename a torrent, and another bridge may hold the same torrent added on
 * another day. An entry kept as the same object is not compared again.
 */
export function sameRemote (a, b) {
  if (!sameKeys(a, b)) return false
  if (a === b) return true
  for (const [k, x] of a) if (!sameEntry(x, b.get(k))) return false
  return true
}

/** Another bridge's `added` is Unix seconds; the library's is ms. */
export const addedMs = n => Number.isFinite(n) && n > 0 ? n * 1000 : 0

/** Search hits from the library and from the remote-only entries, as one list in search.js's order. */
export function mergeHits (localHits = [], remoteHits = []) {
  const seen = new Set(); const out = []
  for (const x of [...localHits, ...remoteHits]) if (!seen.has(x.id)) { seen.add(x.id); out.push(x) }
  return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
