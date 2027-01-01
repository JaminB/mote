// Library documents as stored in the index and as synced with the bridge. Pure.
//
// Every document has an id `h` and a last-updated stamp `u` (ms since epoch). A deleted item is a
// tombstone { h, u, x: 1 }, kept TOMB_DAYS so the deletion reaches other browsers and a stale copy
// cannot bring the item back. Collections are the singleton `_cols`; a playlist is a document of its
// own, `_pl` + 12 letters (playlists.js), and so is what a browser keeps about a book, `_bm` + 12
// letters (bookmarks.js). File lists may also travel as
// attachment documents `<hash>.fl` (see FILE_LIST_BACKUP in sync.js).
//
// Stamping rule: `u` moves only when what would be synced changes (canonical comparison), so
// re-opening a torrent and writing back the same file list does not stamp. Fields that only this
// browser cares about (LOCAL) never stamp and are never sent. Changes that touch only QUIET fields
// (the resume point, saved every few seconds during playback, and the last-opened time) do stamp,
// but sync.js pushes them in a slow batch instead of at once.
// LOCAL is taken off every document, whatever its kind, and pages already out there do the same: a new
// kind of document must not use those keys, and LOCAL must not get a key a kind of document uses.
export const TOMB_DAYS = 180
export const TOMB_MS = TOMB_DAYS * 86400000
export const LOCAL = ['t', 'tc', 'fb'] // t: which thumbnails this browser has; tc: which of them are covers; fb: file list backed up to the bridge
export const QUIET = ['pos', 'opened']
export const COLS = '_cols'

const HEX40 = /^[0-9a-f]{40}$/
export const isItemId = id => typeof id === 'string' && HEX40.test(id)
export const isSingletonId = id => typeof id === 'string' && /^_[a-z]{1,16}$/.test(id)
export const isAttachmentId = id => typeof id === 'string' && /^[0-9a-f]{40}\.[a-z]{1,8}$/.test(id)
/** A playlist (playlists.js): '_pl' + 12 letters, so to the bridge and to older pages a singleton like any other. */
export const isPlaylistId = id => typeof id === 'string' && /^_pl[a-z]{12}$/.test(id)
/** What a browser keeps about a book (bookmarks.js): '_bm' + 12 letters. No tombstone is ever made for one. */
export const isMarksId = id => typeof id === 'string' && /^_bm[a-z]{12}$/.test(id)
export const isDocId = id => isItemId(id) || isSingletonId(id) || isAttachmentId(id)
export const isTomb = d => !!d?.x
export const fileListId = h => h + '.fl'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

// JSON with object keys sorted, so two equal documents always compare equal.
export function canon (v) {
  if (Array.isArray(v)) return '[' + v.map(x => x === undefined ? 'null' : canon(x)).join(',') + ']'
  if (isObj(v)) return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
  return JSON.stringify(v ?? null)
}

const without = (d, keys) => { const o = { ...d }; for (const k of keys) delete o[k]; return o }
/** The document as sent to the bridge: no local-only fields. */
export const wire = d => without(d, LOCAL)

/**
 * What kind of change prev -> next is, as far as syncing goes: null (nothing that syncs),
 * 'quiet' (only the resume point / last-opened time) or 'normal'.
 */
export function changeKind (prev, next) {
  if (!prev || !next) return prev === next ? null : 'normal'
  const a = without(prev, [...LOCAL, 'u']); const b = without(next, [...LOCAL, 'u'])
  if (canon(a) === canon(b)) return null
  return canon(without(a, QUIET)) === canon(without(b, QUIET)) ? 'quiet' : 'normal'
}

// A new stamp: now, but always past the previous one (a clock that went back must not lose a change).
export const stamp = (prevU, now = Date.now()) => Math.max(now, (prevU || 0) + 1)

/**
 * The stamp of an item written before stamps existed (index v2 and older): the last time this
 * browser is known to have touched it (added, opened, a resume point, marked watched). Not "now",
 * which would let an old, idle copy overwrite a newer one made in another browser; not 0, which
 * would let any copy overwrite changes made here.
 */
export function lastActivity (e) {
  let t = Math.max(+e?.added || 0, +e?.opened || 0)
  for (const p of Object.values(isObj(e?.pos) ? e.pos : {})) if (Array.isArray(p) && Number.isFinite(p[2])) t = Math.max(t, p[2] * 1000)
  for (const w of Object.values(isObj(e?.w) ? e.w : {})) if (Number.isFinite(w)) t = Math.max(t, w * 1000)
  return Math.floor(t)
}

/** Last writer wins: does `remote` replace `local`? Strictly newer only; ties keep what is here. */
export const wins = (remote, local) => !local || (remote?.u || 0) > (local.u || 0)

/** Is this tombstone past keeping? */
export const expired = (d, now = Date.now()) => isTomb(d) && (d.u || 0) < now - TOMB_MS

export const tomb = (h, u) => ({ h, u, x: 1 })
