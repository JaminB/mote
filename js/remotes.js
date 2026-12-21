// Other bridges: what this page knows about the bridges its own bridge connects to, and every
// sentence of the "bridges" view. Pure: app.js gathers the answers and renders these.
//
// The page never reaches another bridge itself: its own bridge asks for the other's list (bridge/API.md,
// "Other bridges"). Only metadata crosses: an item opened from the list is fetched from the swarm by
// this bridge, like any magnet, never from the other bridge. A join link is attacker-controllable text and another bridge's list is a stranger's
// data: both are parsed strictly here and walked with caps before anything reads them.
import { parseMagnet } from './codec.js'
import { SHARED_MAX } from './routes.js'
import { plural, fmtBytes } from './format.js'

export const MAX_NAME = 32
export const NAME_SHOWN = 16 // characters of a bridge's name in its pivot (full in the title and on its page)

const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
// <a>.<b>.<c>.<d>.<port>.<key>: dots only, like #b=<port>.<token>; never mistaken for a share link (it has '=' and '.')
const CODE = new RegExp(`(?:^|[^0-9A-Za-z.])(${octet}\\.${octet}\\.${octet}\\.${octet})\\.(\\d{4,5})\\.([0-9a-f]{32})(?![0-9A-Za-z])`)

/** A join link (full link, bare #j=… or the bare code), also inside surrounding text -> { ip, port, key } or null. */
export function parseJoin (text) {
  text = String(text ?? '').slice(0, SHARED_MAX)
  const at = text.indexOf('#j=')
  const m = CODE.exec(at >= 0 ? ' ' + text.slice(at + 3) : text)
  if (!m) return null
  const port = +m[2]
  if (port < 1024 || port > 65535 || m[2].startsWith('0')) return null
  return { ip: m[1], port, key: m[3] }
}

/** The link another bridge hands out. base: the page's own address without its fragment. */
export const joinLink = (base, { ip, port, key }) => `${String(base).replace(/#.*$/, '')}#j=${ip}.${port}.${key}`

/** RFC 1918 or CGNAT/Tailscale (100.64.0.0/10). Only for the words: the bridge enforces what it may call. */
export function isPrivate (ip) {
  const o = String(ip).split('.').map(Number)
  if (o.length !== 4 || o.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168) || (o[0] === 100 && o[1] >= 64 && o[1] <= 127)
}

/** Trimmed, no control characters, at most 32 characters. */
export function cleanName (s) {
  // eslint-disable-next-line no-control-regex
  return [...String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')].slice(0, MAX_NAME).join('').trim()
}

/** A name for a pivot: cut at NAME_SHOWN characters. */
export function shortName (s) {
  const c = [...String(s ?? '')]
  return c.length > NAME_SHOWN ? c.slice(0, NAME_SHOWN - 1).join('') + '…' : c.join('')
}

// files: read and checked in all; kept/perTorrent: what is kept for the tiles, since every kept file
// goes through the library's classifier on each list (a stranger's list must not stall the page)
export const LIST_LIMITS = { torrents: 20000, files: 200000, kept: 20000, perTorrent: 1000, path: 1024, name: 255 }

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const HEX40 = /^[0-9a-f]{40}$/i
const str = (v, max) => typeof v === 'string' && v.length <= max ? v : null
const count = v => Number.isSafeInteger(v) && v >= 0

/**
 * Another bridge's list, treated as hostile. -> { name, etag, truncated, same, torrents, dropped } or null
 * when it is not a list at all. Bad torrents are left out and counted in `dropped`; only own
 * properties are read; caps on torrents, files read in all, path and name lengths. A torrent keeps at
 * most `perTorrent` files (`cut: true` past that, its size still counts them all) and the list at most
 * `kept` files: past either cap the list says `truncated`.
 */
export function checkListing (json) {
  if (!plain(json) || !own(json, 'v') || json.v !== 1) return null
  const etag = own(json, 'etag') && typeof json.etag === 'string' && /^[0-9a-f]{16}$/.test(json.etag) ? json.etag : null
  if (own(json, 'same') && json.same === true) return { same: true, etag, name: '', truncated: false, torrents: [], dropped: 0 }
  if (!own(json, 'torrents') || !Array.isArray(json.torrents)) return null
  const name = cleanName(own(json, 'name') && typeof json.name === 'string' ? json.name.slice(0, 256) : '')
  const out = []; const seen = new Set()
  let dropped = 0; let read = 0; let kept = 0; let truncated = own(json, 'truncated') && json.truncated === true
  for (const t of json.torrents.slice(0, LIST_LIMITS.torrents)) {
    const n = plain(t) && own(t, 'files') && Array.isArray(t.files) ? t.files.length : 0
    if (read + n > LIST_LIMITS.files || kept + Math.min(n, LIST_LIMITS.perTorrent) > LIST_LIMITS.kept) { truncated = true; break }
    read += n
    const c = checkTorrent(t)
    if (!c || seen.has(c.infoHash)) { dropped++; continue }
    if (c.cut) truncated = true
    seen.add(c.infoHash); kept += c.files.length; out.push(c)
  }
  if (json.torrents.length > LIST_LIMITS.torrents) truncated = true
  return { same: false, name, etag, truncated, torrents: out, dropped }
}

function checkTorrent (t) {
  if (!plain(t)) return null
  const hash = own(t, 'infoHash') && typeof t.infoHash === 'string' && HEX40.test(t.infoHash) ? t.infoHash.toLowerCase() : null
  const name = own(t, 'name') ? str(t.name, LIST_LIMITS.name) : null
  if (!hash || name == null || !own(t, 'files') || !Array.isArray(t.files) || !t.files.length) return null
  const files = []
  let size = 0
  for (const f of t.files) {
    if (!plain(f)) return null
    const path = own(f, 'path') ? str(f.path, LIST_LIMITS.path) : null
    const length = own(f, 'length') ? f.length : null
    if (!path || !count(length)) return null
    size += length
    if (files.length < LIST_LIMITS.perTorrent) files.push({ path, length })
  }
  const cut = files.length < t.files.length
  // a magnet that names another torrent is dropped, never followed
  const m = own(t, 'magnet') && typeof t.magnet === 'string' && t.magnet.length <= 8192 ? parseMagnet(t.magnet) : null
  const trackers = m && m.hash === hash ? m.trackers.filter(x => typeof x === 'string' && x.length <= 512).slice(0, 32) : []
  const added = own(t, 'added') && count(t.added) ? t.added : 0
  return { infoHash: hash, name, added, trackers, files, size, cut }
}

/**
 * A library-shaped entry for a tile (app.js derives `m` and `cls` from it with the library's own code).
 * trackers: the ones the library keeps for this torrent.
 */
export function entryOf (t, trackers = t.trackers || []) {
  const files = t.files.map(f => ({ p: f.path, l: f.length }))
  return {
    h: t.infoHash,
    n: t.name,
    size: t.size ?? files.reduce((s, f) => s + f.l, 0),
    files,
    tr: trackers,
    added: t.added,
    // only some of its files were kept: never stored as its file list (the torrent's own metadata is)
    cut: !!t.cut
  }
}

// cls.kind -> shelf, in display order (the codebase's audiobooks pivot gets its own shelf)
const SHELF_OF = { movie: 'movies', video: 'movies', series: 'shows', album: 'music', music: 'music', track: 'music', audiobook: 'audiobooks' }
export const SHELVES = ['movies', 'shows', 'music', 'audiobooks', 'other']

/** Entries (with cls) in shelves, newest first; empty shelves left out. -> [{ id, items }] */
export function shelves (entries) {
  const by = new Map(SHELVES.map(s => [s, []]))
  for (const e of entries) by.get(SHELF_OF[e.cls?.kind] || 'other').push(e)
  return SHELVES.map(id => ({ id, items: by.get(id).sort((a, b) => (b.added || 0) - (a.added || 0) || (a.h < b.h ? -1 : 1)) })).filter(s => s.items.length)
}

/**
 * What one request to another bridge came to.
 * result: { ok: true } | { status, error } (status 0: no local bridge)
 * -> 'online' | 'offline' | 'revoked' | 'bad' | 'gone' | 'nobridge'
 */
export function statusOf (result) {
  if (!result) return 'asking'
  if (result.ok) return 'online'
  const s = result.status
  const e = String(result.error || '')
  if (s === 0) return 'nobridge'
  if (s === 404) return 'gone'
  if (s === 403 && /refused/.test(e)) return 'revoked'
  if (s === 502 && /unreachable/.test(e)) return 'offline'
  return 'bad'
}

export const STATE_DOT = { asking: 'wait', online: 'live', offline: '', revoked: '', bad: '', gone: '', nobridge: '' }
export const PIVOT_OFF = new Set(['offline', 'revoked', 'bad', 'gone', 'nobridge'])

export const TEXT = {
  title: 'bridges',
  thisBridge: 'this bridge',
  others: 'other bridges',
  sharing: 'sharing',
  shareOff: 'Off. No other computer can reach this bridge.',
  shareButton: 'share this bridge’s list',
  shareAsk: 'share this bridge’s list?',
  shareBody: [
    'Bridges you give a link to can see the torrents this bridge knows: their names, file lists and magnet links, trackers included. Never the files themselves: a bridge that opens one fetches it from peers on its own.',
    'They cannot add, change or delete anything, cannot see your library or what you watched, and cannot make this bridge download.',
    'The bridge starts listening on your home network. Your system may ask to allow it: allow it on private networks.'
  ],
  linkNote: 'A link works on your home network (or Tailscale) only. Anyone who has it can see this bridge’s list until you revoke it.',
  revokeAsk: 'revoke this link?',
  revokeBody: 'The bridge that uses it loses access at once. Other links keep working.',
  connectPlaceholder: 'Link from the other bridge',
  noneYet: 'None yet. On the other computer open bridges, choose “share this bridge’s list” and copy the link.',
  connectAsk: 'connect to this bridge?',
  connectBody: 'You will be able to browse the torrents it knows. Opening one adds it to your library and this computer fetches it from peers itself; no files come from the other bridge. It sees this computer’s address and when it asks.',
  namePlaceholder: 'name, e.g. desk-pc',
  needsBridge: 'Connecting to another bridge goes through the bridge on this computer: a web page cannot reach other computers on your network itself.',
  tooOld: 'Sharing and connecting need bridge 0.6.0 or newer.',
  noData: 'This bridge runs without its data directory (--no-cache), so it cannot share its list or remember links or other bridges.',
  unknown: 'That bridge is not connected here.',
  footer: name => `Opening one adds it to your library, and this computer fetches it from peers. Nothing is copied from ${name}.`,
  removeAsk: name => `remove ${name}?`,
  removeBody: 'This computer forgets the link. Things you opened from it stay in your library.',
  sharingOn: 'Sharing on',
  sharingStopped: 'Sharing stopped',
  linkCopied: 'Link copied',
  linkRevoked: 'Link revoked',
  linksFull: '8 links at most. Revoke one first.',
  shown: n => `Showing ${plural(n, 'torrent')} of a longer list.`
}

/** A row's words, the pivot's and the view's, for one state. facts: { name, addr, count } */
export function stateWords (state, { name = '', addr = '', count = 0 } = {}) {
  switch (state) {
    case 'asking': return { row: 'asking…', view: `Asking ${name}…` }
    case 'online': return { row: count ? plural(count, 'torrent') : 'no torrents yet', view: count ? '' : `${name} has no torrents yet.` }
    case 'offline': return { row: 'not answering', view: `${name} is not answering at ${addr}. It may be off, on another network, or have a new address.`, hint: 'If its address changed, open a new link from it.' }
    case 'revoked': return { row: 'link revoked', view: `${name} no longer accepts this link. Ask for a new one.` }
    case 'gone': return { row: 'not connected', view: TEXT.unknown }
    case 'nobridge': return { row: 'no bridge here', view: TEXT.needsBridge }
    default: return { row: 'unexpected answer', view: `${name} sent an answer this page cannot read.` }
  }
}

/** The answer to connecting, in words: { tone, text }. */
export function joinError (status, error = '', addr = '') {
  const e = String(error || '')
  if (status === 0) return { tone: 'bad', text: TEXT.needsBridge }
  if (status === 403 && /refused/.test(e)) return { tone: 'bad', text: 'That bridge does not accept this link. It may have been revoked.' }
  if (status === 403) return { tone: 'bad', text: 'That address is not on a home network. Bridges connect on a home network or Tailscale only.' }
  if (status === 409 && /remembers|at most 8/.test(e)) return { tone: 'bad', text: 'This bridge already remembers 8 others. Remove one first.' }
  if (status === 409) return { tone: 'bad', text: TEXT.noData }
  if (status === 404) return { tone: 'bad', text: TEXT.tooOld }
  if (status === 502 && /unreachable/.test(e)) return { tone: 'bad', text: `No bridge answered at ${addr}. Check that sharing is on there and that both computers are on the same network.` }
  if (status === 400) return { tone: 'bad', text: 'That is not a link from a bridge.' }
  return { tone: 'bad', text: `That bridge sent an answer this page cannot read${e ? ' (' + e + ')' : ''}.` }
}

/** The connect toast: ok or "address updated". */
export const joinDone = (r) => r.updated ? `Address updated for ${r.name}` : `Connected to ${r.name}`

/** The sharing block's first line. share: GET /share (or null before it arrives). */
export function shareLine (share) {
  if (!share) return 'reading…'
  if (!share.available) return TEXT.noData
  if (!share.on) return TEXT.shareOff
  return `On. Bridges with a link can see the ${plural(share.torrents || 0, 'torrent')} this bridge knows: names, file lists, magnet links. Never the files.`
}

/** The one line in the "on disk" view head. -> { text, link } */
export function diskShareLine (state) {
  const s = state?.share
  if (!s?.available) return null
  if (!s.on) return { text: 'sharing: off · ', link: 'share this bridge’s list' }
  return { text: `sharing: on · ${plural(s.links || 0, 'link')} · `, link: 'manage' }
}

const day = t => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
function ago (secs) {
  if (secs < 60) return 'just now'
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`
  if (secs < 86400) return plural(Math.floor(secs / 3600), 'hour') + ' ago'
  return plural(Math.floor(secs / 86400), 'day') + ' ago'
}

/** One link's line. now: Unix seconds. */
export function linkLine (link, now) {
  const used = link.used ? `last used ${ago(Math.max(0, now - link.used))}${link.from ? ' by ' + link.from : ''}` : 'not used since the bridge started'
  return `made ${day(link.made)} · ${used}`
}

/** A connected bridge's heading line. */
export function remoteLine ({ state, count = 0, bytes = 0, addr = '' }) {
  const ip = String(addr).split(':')[0]
  if (state !== 'online') return [stateWords(state).row, ip].filter(Boolean).join(' · ')
  return [count ? plural(count, 'torrent') : 'no torrents yet', bytes ? fmtBytes(bytes) : '', ip].filter(Boolean).join(' · ')
}

export const POLL = { watching: 30000, background: 120000 }

/**
 * Is a bridge's list due? last: ms of the last ask (0: never). Never while the page is hidden. busy: a stream
 * is playing (stream first): then only the list the user is looking at is asked for.
 */
export function pollDue ({ now, last = 0, visible = true, watching = false, busy = false }) {
  if (!visible || (busy && !watching)) return false
  if (!last) return true
  return now - last >= (watching ? POLL.watching : POLL.background)
}
