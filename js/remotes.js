// Other bridges: what this page knows about the bridges its own bridge connects to, and every
// sentence of the "devices" view. Pure: app.js gathers the answers and renders these.
//
// The page never reaches another bridge itself: its own bridge asks for the other's list (bridge/API.md,
// "Other bridges"). The list is metadata only: an item opened from it is fetched from the swarm by
// this bridge, like any magnet, and from the other bridge only where its owner allowed that (docs/motes.md). A join link is attacker-controllable text and another bridge's list is a stranger's
// data: both are parsed strictly here and walked with caps before anything reads them.
import { APP_ORIGIN, PUBLIC_PAGE } from './host.js'
import { onStep } from './otherstep.js'
import { parseMagnet, trackersTold } from './codec.js'
import { SHARED_MAX } from './routes.js'
import { plural, fmtBytes } from './format.js'
import { isPrivate } from './ip.js'
import { ID as PLUGIN_ID, parseVersion } from './plugin-manifest.js'

export const MAX_NAME = 32
export const NAME_SHOWN = 16 // characters of a bridge's name in its pivot (full in the title and on its page)

const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const IP = `${octet}\\.${octet}\\.${octet}\\.${octet}`
// <a>.<b>.<c>.<d>.<port>.<key>[-<a>.<b>.<c>.<d>]: dots only, like #b=<port>.<token>; never mistaken for a share link (it has '=' and '.')
// The second address (the other computer's Tailscale address) came with 0.7: a page before it reads the first and stops.
const CODE = new RegExp(`(?:^|[^0-9A-Za-z.])(${IP})\\.(\\d{4,5})\\.(p?[0-9a-f]{32})(?![0-9A-Za-z])(?:-(${IP})(?![0-9A-Za-z]|\\.\\d))?`)

/**
 * A join link (full link, bare #j=… or the bare code), also inside surrounding text -> { ip, port, key } with
 * `alt` when it names a second address, or null. A key that starts with p is a play link's (playlink.js isPlayKey), which
 * has a route of its own on the bridge.
 */
export function parseJoin (text) {
  text = String(text ?? '').slice(0, SHARED_MAX)
  const at = text.indexOf('#j=')
  const m = CODE.exec(at >= 0 ? ' ' + text.slice(at + 3) : text)
  if (!m) return null
  const port = +m[2]
  if (port < 1024 || port > 65535 || m[2].startsWith('0')) return null
  const alt = m[4]
  if (!alt || alt === m[1]) return { ip: m[1], port, key: m[3] }
  if (!isPrivate(m[1]) || !isPrivate(alt)) return null
  return { ip: m[1], port, key: m[3], alt }
}

/** The link another bridge hands out. base: the page's own address without its fragment. */
export const joinLink = (base, { ip, port, key, alt }) => `${String(base).replace(/#.*$/, '')}#j=${ip}.${port}.${key}${alt ? '-' + alt : ''}`

/**
 * What a link to this bridge opens. loc: { origin, pathname, protocol, hostname }, site: the page's public
 * address as the bridge knows it. A page served from this computer, by address or by the Android app is of no use
 * elsewhere: its links open the public one.
 */
export function linkBase (loc, site) {
  const app = loc.origin === APP_ORIGIN
  const local = app || loc.hostname === 'localhost' || loc.hostname === '[::1]' || new RegExp(`^${IP}$`).test(loc.hostname)
  if (local && typeof site === 'string' && /^https:\/\/[^\s#?]+$/.test(site)) return site.replace(/\/*$/, '/')
  return app ? PUBLIC_PAGE : loc.origin + loc.pathname
}

/** This computer's address on a VPN that a link could hold: its only one, or beside the home one where Tailscale has none; else null. */
export const vpnAt = share => (share?.addrVpn === true ? share.addr : !share?.tailscale && share?.vpnAddr) || null

/**
 * share: GET /share -> the link for a key, with every address this bridge has; null when it has none. The
 * home network's address stays first: a page or bridge of 0.6 reads only the first, and a 0.7 bridge tries
 * Tailscale first by itself when it runs there (bridge/src/remotes.rs `attempts`). A link holds two: without
 * Tailscale the second may be this computer's address on a VPN (`vpnAddr`, bridge 0.10.1), which may be the owner's own.
 * A link's key is sent in clear with the first request (`GET /guest/<key>/list`), and elsewhere the same number is a
 * stranger's device: so a link has it only when the owner asks. ticked: the address the owner ticked; one that changed
 * since (another VPN) is not it. A play code always has it: its first knock
 * says nothing of the key, and the rest goes only to the address that proved it has it (playlink.rs `claim`).
 */
export function shareLink (base, share, key, ticked = null) {
  const at = vpnAt(share)
  const may = a => !!a && (ticked === a || String(key).startsWith('p')) // on two VPNs a tick is for one of them
  const [ip, alt] = [share?.addrVpn === true && !may(at) ? null : share?.addr, share?.tailscale || (may(share?.vpnAddr) && share.vpnAddr)].filter(Boolean)
  return ip ? joinLink(base, { ip, port: share.port, key, alt }) : null
}

/**
 * A link as the requests to send, in order. A bridge before 0.7 takes one address: the next is for when nothing
 * answers. It cannot tell whether Tailscale runs on its computer, so the home network's address goes first:
 * without Tailscale a 100.64.0.0/10 address may be a stranger's behind the same carrier.
 */
export function joinTries (j, twoAddresses) {
  if (twoAddresses || !j.alt) return [j]
  const { alt, ...rest } = j
  const [a, b] = isTailscale(j.ip) && !isTailscale(alt) ? [alt, j.ip] : [j.ip, alt]
  return [{ ...rest, ip: a }, { ...rest, ip: b }]
}

/** CGNAT/Tailscale (100.64.0.0/10). */
export function isTailscale (ip) {
  const o = String(ip).split('.').map(Number)
  return o.length === 4 && isPrivate(ip) && o[0] === 100
}

/** What an address is, in a word or two. */
export const addrLabel = ip => isTailscale(ip) ? 'Tailscale' : 'this network'

/** This bridge's addresses as the sharing block lists them, Tailscale first. share: GET /share -> [{ label, addr }] */
export function addrLines (share) {
  if (!share?.port) return []
  return [share.tailscale, share.addr].filter(Boolean).map(ip => ({ label: share.addrVpn === true && ip === share.addr ? 'VPN' : addrLabel(ip), addr: `${ip}:${share.port}` }))
}

/** Under them, while a VPN seems to carry this computer's traffic (`vpn`, bridge 0.10.1); else ''. */
export function vpnNote (share) {
  if (share?.addrVpn === true) return 'This computer is on no home network now, only on a VPN. Devices on the same VPN may still reach it.'
  if (share?.vpn !== true) return ''
  const at = share.vpnAddr && share.port
    ? ` For devices on the same VPN this computer is at ${share.vpnAddr}:${share.port}.`
    : ''
  return 'A VPN may be on. Devices at home can then reach this computer only if the VPN allows local network traffic.' + at
}

/** May the owner put the VPN's address into links? -> { at: the address, label, hint }, or null */
export const vpnTick = share => vpnAt(share) ? { at: vpnAt(share), label: share.addrVpn === true ? 'use the VPN’s address in links' : 'also in links', hint: 'Only for a VPN of your own. Whoever has that address on another network would receive the link’s key.' } : null

/** A join link's addresses as the connect dialog shows them, Tailscale first. A second one that is not Tailscale's is on a VPN. */
export function joinAddrs (j) {
  const label = ip => ip === j.alt && !isTailscale(j.ip) && !isTailscale(ip) ? 'its VPN' : addrLabel(ip)
  return [j.ip, j.alt].filter(Boolean).sort((a, b) => isTailscale(b) - isTailscale(a)).map(ip => `${ip}:${j.port} · ${label(ip)}`)
}

/**
 * Where a connected bridge is, for its row: the address its list last came from in this run (bridge 0.7.2) with
 * what kind it is, else its stored address without a label. x: an entry of GET /remotes. -> { ip, label }
 */
export function remoteAddr (x) {
  const reached = typeof x?.reached === 'string' && isPrivate(x.reached) ? x.reached : ''
  if (reached) return { ip: reached, label: addrLabel(reached) }
  return { ip: String(x?.addr || '').split(':')[0], label: '' }
}

export { isPrivate }

// control characters, and those that draw nothing or turn the text around: with them one name can look like
// another (the same set as clean_name in bridge/src/share.rs)
const HIDDEN = /[\p{Cc}\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]/gu

/** A stranger's text on one line: trimmed, no control or hidden characters, at most max characters. */
export function cleanText (s, max) {
  return [...String(s ?? '').replace(HIDDEN, '')].slice(0, max).join('').trim()
}
export const cleanName = s => cleanText(s, MAX_NAME)

/** A name for a pivot: cut at NAME_SHOWN characters. */
export function shortName (s) {
  const c = [...String(s ?? '')]
  return c.length > NAME_SHOWN ? c.slice(0, NAME_SHOWN - 1).join('') + '…' : c.join('')
}

// files: read and checked in all; kept/perTorrent: what is kept for the tiles, since every kept file
// goes through the library's classifier on each list (a stranger's list must not stall the page)
export const LIST_LIMITS = { torrents: 20000, files: 200000, kept: 20000, perTorrent: 1000, path: 1024, name: 255, plugins: 64 }

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const HEX40 = /^[0-9a-f]{40}$/i
const str = (v, max) => typeof v === 'string' && v.length <= max ? v : null
const count = v => Number.isSafeInteger(v) && v >= 0

/**
 * Another bridge's list, treated as hostile. -> { name, etag, truncated, same, relay, torrents, dropped } or null
 * when it is not a list at all. Bad torrents are left out and counted in `dropped`; only own
 * properties are read; caps on torrents, files read in all, path and name lengths. A torrent keeps at
 * most `perTorrent` files (`cut: true` past that, its size still counts them all) and the list at most
 * `kept` files: past either cap the list says `truncated`. `relay` (0.9): that bridge lets this one play from it
 * (`"relay": 1`, exactly; a `same` answer says it too), `fetch` (0.11) in the same way that this one may ask it to download. `plugins` (0.10.1): what that Mote says it runs, checkPlugins();
 * null while it does not say.
 */
export function checkListing (json) {
  if (!plain(json) || !own(json, 'v') || json.v !== 1) return null
  const etag = own(json, 'etag') && typeof json.etag === 'string' && /^[0-9a-f]{16}$/.test(json.etag) ? json.etag : null
  const relay = own(json, 'relay') && json.relay === 1
  const fetch = own(json, 'fetch') && json.fetch === 1
  if (own(json, 'same') && json.same === true) return { same: true, etag, relay, fetch, name: '', truncated: false, torrents: [], dropped: 0 }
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
  return { same: false, name, etag, relay, fetch, truncated, torrents: out, dropped, plugins: checkPlugins(own(json, 'plugins') ? json.plugins : null) }
}

/**
 * `plugins` of another bridge's list -> [{ id, version, sha256 }], the first 64 read and each id once, or null when it is
 * no list. Kept in memory with the listing only; anything not exactly right is dropped without a word.
 */
export function checkPlugins (v) {
  if (!Array.isArray(v)) return null
  const out = new Map()
  for (const p of v.slice(0, LIST_LIMITS.plugins)) {
    if (!plain(p) || !['id', 'version', 'sha256'].every(k => own(p, k) && typeof p[k] === 'string')) continue
    const { id, version, sha256 } = p
    if (id.length > 64 || !PLUGIN_ID.test(id) || out.has(id) || !parseVersion(version) || !/^[0-9a-f]{64}$/.test(sha256)) continue
    out.set(id, { id, version, sha256 })
  }
  return [...out.values()]
}

/**
 * Which of your other Motes gives a torrent pieces, when it can be told: the bridge says only that some
 * paired bridge does (`/state` `fromMotes`), never which. The only bridge whose last list lets this one play
 * from it and lists the torrent is that one. -> its name, or '' (none known, or more than one could be)
 * remotes: GET /remotes; listings: id -> checkListing() as last read.
 */
/**
 * The list to keep for a bridge after asking for it again. prev: the one kept (or undefined); l: checkListing()'s
 * answer, null when it was not readable or the request failed. A full list replaces it; `same` keeps it with what
 * that answer says about lending (`relay`) and asking (`fetch`); a failure keeps it to show, but never to name a bridge giving pieces by
 * (it may have stopped lending meanwhile). -> the list to keep, or undefined (none)
 */
export function mergeListing (prev, l) {
  if (l && !l.same) return l
  if (!prev) return undefined
  const relay = !!l && l.relay === true
  const fetch = l ? l.fetch === true : prev.fetch === true
  return prev.relay === relay && prev.fetch === fetch ? prev : { ...prev, relay, fetch }
}

const lendersOf = (remotes, listings, hash) => {
  const h = typeof hash === 'string' ? hash.toLowerCase() : ''
  return (Array.isArray(remotes) ? remotes : []).filter(x => {
    const l = x && listings?.get?.(x.id)
    return l?.relay === true && Array.isArray(l.torrents) && l.torrents.some(t => t.infoHash === h)
  })
}
export function lenderName (remotes, listings, hash) {
  const can = lendersOf(remotes, listings, hash)
  return can.length === 1 ? cleanName(typeof can[0].name === 'string' ? can[0].name : '') : ''
}
/**
 * Whether one of your other Motes lends this torrent, from the listings the page already holds (never a request):
 * null when none does, its name when exactly one does, '' when more than one (or its name is unusable).
 */
export function lenderOf (remotes, listings, hash) {
  return lendersOf(remotes, listings, hash).length ? lenderName(remotes, listings, hash) : null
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
  // what it says of them (0.11); nothing from an older one
  const told = m?.hash !== hash ? '' : m.part || (m.all && trackers.length < m.trackers.length) ? 'part' : m.all ? trackersTold(m) : ''
  return { infoHash: hash, name, added, trackers, files, size, cut, ...(told && { told }) }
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
    cut: !!t.cut,
    ...(t.told && { told: t.told })
  }
}

// cls.kind -> shelf, in display order (the codebase's audiobooks pivot gets its own shelf)
const SHELF_OF = { movie: 'movies', video: 'movies', series: 'shows', episode: 'shows', album: 'music', music: 'music', track: 'music', audiobook: 'audiobooks', ebook: 'audiobooks' }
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

/**
 * Did the bridge say, with a list it could not have, that a VPN is on here (bridge 0.11.2)? That may be why; nobody can know.
 * e: the error of a call (bridge.js).
 */
export const vpnNear = e => e?.status === 502 && e.vpn === true

export const STATE_DOT = { asking: 'wait', online: 'live', offline: '', revoked: '', bad: '', gone: '', nobridge: '' }
export const PIVOT_OFF = new Set(['offline', 'revoked', 'bad', 'gone', 'nobridge'])

export const TEXT = {
  title: 'devices',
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
  // with a bridge that knows nearby (0.7): links are one way in, the other is asking
  shareBodyNearby: [
    'Other bridges can see the torrents this bridge knows: names, file lists and magnet links, trackers included. Never the files: a bridge that opens one fetches it from peers itself.',
    'Bridges on this network can find this computer by name and ask. Nothing is shown to one until you allow it here.',
    'Your system may ask to let the bridge use the network: allow it on private networks.'
  ],
  // 0.9: a bridge allowed here may also play what this computer has downloaded, when its owner ticks it
  shareBodyLends: [
    'Other bridges can see the torrents this bridge knows: names, file lists and magnet links, trackers included. Not the files, unless you let a bridge you allowed play from here.',
    'Bridges on this network can find this computer by name and ask. Nothing is shown to one until you allow it here.',
    'Your system may ask to let the bridge use the network: allow it on private networks.'
  ],
  linkNote: 'A link works on your home network (or Tailscale) only. Anyone who has it can see this bridge’s list until you revoke it.',
  revokeAsk: 'revoke this link?',
  revokeBody: 'The bridge that uses it loses access at once. Other links keep working.',
  connectPlaceholder: 'Link from the other bridge',
  noneYet: 'None yet.',
  noneStep: onStep('', 'devices, sharing', 'press “share this bridge’s list”, then “copy link”', 'the other computer'),
  connectAsk: 'connect to this bridge?',
  connectBody: 'You will be able to browse the torrents it knows. Opening one adds it to your library and this computer fetches it from peers itself; no files come from the other bridge. It sees this computer’s address and when it asks.',
  namePlaceholder: 'name, e.g. desk-pc',
  needsBridge: 'Connecting to another bridge goes through the bridge on this computer: a web page cannot reach other computers on your network itself.',
  phoneAsk: 'this code is for another device',
  phoneBody: 'It is for another device that runs the bridge. To use this phone with the computer that showed the code, make the phone its remote.',
  phoneSteps: [
    onStep('', 'devices, remotes', 'press “pair a remote”', 'that computer'),
    onStep('', '', 'scan that code with the camera', 'this phone')
  ],
  phoneRemote: 'A remote moves around and plays things on that computer. It does not show its library here.',
  phoneAndroid: 'This phone can run the bridge too, in Termux. With it running, open this link again.',
  tooOld: 'Sharing and connecting need bridge 0.6.0 or newer.',
  shareUnread: 'The bridge did not say how sharing stands. Asking again…',
  noData: 'This bridge runs without its data directory (--no-cache), so it cannot share its list or remember links or other bridges.',
  unknown: 'That bridge is not connected here.',
  vpnMay: 'Your VPN may block devices at home. Allow local devices (LAN) in its settings, on both sides.',
  footerLends: name => `Opening one adds it to your library, and this computer fetches it. What ${name} has downloaded can come from there while “play from your other Motes” is on; the rest comes from peers.`,
  footer: name => `Opening one adds it to your library, and this computer fetches it from peers. Nothing is copied from ${name}.`,
  removeAsk: name => `remove ${name}?`,
  removeBody: 'This computer forgets the link. Things you opened from it stay in your library.',
  removeBodyNearby: 'This computer forgets it. Things you opened from it stay in your library.',
  sharingOn: 'Sharing on',
  sharingLater: 'Sharing starts once this computer is on a network',
  sharingWaits: 'Sharing is on, but has not started yet',
  shareCancel: 'turn sharing off',
  noAddress: 'This computer has no address on a home network right now.',
  vpnOnly: 'No link can be copied now: this computer’s only address is on a VPN, and a link would send its key to whoever has that address on another network. If the VPN is your own, tick the box above.',
  sharingStopped: 'Sharing stopped',
  linkCopied: 'Link copied',
  linkRevoked: 'Link revoked',
  linksFull: '8 links at most. Revoke one first.',
  shown: n => `Showing ${plural(n, 'torrent')} of a longer list.`
}

/**
 * A join link opened where no bridge runs: on a phone, what the code is for and which one it needs, or null
 * for a computer (which gets the bridge). platform: detectPlatform's. -> { title, lines }
 */
export function joinOnPhone (platform) {
  if (platform !== 'ios' && platform !== 'android') return null
  return { title: TEXT.phoneAsk, lines: [TEXT.phoneBody, ...TEXT.phoneSteps, TEXT.phoneRemote, ...(platform === 'android' ? [TEXT.phoneAndroid] : [])] }
}

/** A row's words, the pivot's and the view's, for one state. facts: { name, addr, count, via, vpn (vpnNear) } */
export function stateWords (state, { vpn = false, ...facts } = {}) {
  const words = wordsOf(state, facts)
  return vpn && state === 'offline' ? { ...words, vpn: TEXT.vpnMay } : words
}
function wordsOf (state, { name = '', addr = '', count = 0, via = 'link' }) {
  if (via === 'nearby' && state === 'offline') return { row: 'not answering', view: `${name} is not answering. It may be off or on another network.`, hint: 'If it has a new address on this network, open devices, then nearby: it is found again by itself.' }
  if (via === 'nearby' && state === 'revoked') return { row: 'no longer allowed', view: `${name} no longer allows this computer.` }
  switch (state) {
    case 'asking': return { row: 'asking…', view: `Asking ${name}…` }
    case 'online': return { row: count ? plural(count, 'torrent') : 'no torrents yet', view: count ? '' : `${name} has no torrents yet.` }
    case 'offline': return { row: 'not answering', view: `${name} is not answering at ${addr}. It may be off, on another network, or have a new address.`, hint: 'If its address changed, open a new link here.', steps: [onStep(name, 'devices, sharing', 'press “new link”, then “copy link”')] }
    case 'revoked': return { row: 'link revoked', view: `${name} no longer accepts this link.`, steps: [onStep(name, 'devices, sharing', 'press “new link”, then “copy link”')] }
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
  if (status === 502 && /unreachable/.test(e)) return { tone: 'bad', text: `No bridge answered at ${addr}. Both need one home network, or Tailscale on both.`, steps: [onStep('', 'devices, sharing', 'turn sharing on if off, and copy a new link', 'the other computer')] }
  if (status === 400) return { tone: 'bad', text: 'That is not a link from a bridge.' }
  return { tone: 'bad', text: `That bridge sent an answer this page cannot read${e ? ' (' + e + ')' : ''}.` }
}

/** The connect toast: ok or "address updated". */
export const joinDone = (r) => r.updated ? `Address updated for ${r.name}` : `Connected to ${r.name}`

/**
 * How sharing stands. A bridge from 0.10 says `wanted` (the owner turned it on, open or not) and `waiting` (why it
 * cannot be used now); an older one only `on`. -> 'on', 'waiting' (on, but nobody can reach it yet) or 'off'
 */
export function shareState (share) {
  if (share?.wanted === true && (!share.on || share.waiting != null)) return 'waiting'
  return share?.on ? 'on' : 'off'
}

/** Does this bridge keep the wish to share by itself (0.10)? Then its answer can change and is read again. */
export const keepsWish = share => typeof share?.wanted === 'boolean'

/** The PUT /share body. A wish that waits is asked only of a bridge whose page side can show it and take it back. */
export const shareChange = (on, share) => ({ on: !!on, ...(on && keepsWish(share) && { wait: true }) })

/**
 * What stands after GET /share failed: what a bridge from 0.10 said last (it is read again), else that nothing is known
 * yet. `available: false` alone is the bridge's own word for having no data directory; 404: one without sharing.
 */
export const shareUnread = (share, status) => keepsWish(share) ? share : { available: false, ...(status !== 404 && { unread: true }) }

/** Is another read of GET /share due while the sharing pane is open? For a bridge before 0.10 only after a read that failed. */
export const shareDue = (share, { now, at, visible = true }) =>
  visible && (keepsWish(share) || share?.unread === true) && now - at >= (share.unread || shareState(share) === 'waiting' ? 2000 : 5000)

/** Why sharing is on but not reachable, and what ends it. */
function waitLine (share) {
  const port = Number.isInteger(share.port) ? ` (${share.port})` : ''
  switch (share.waiting) {
    case 'network': return 'On, but this computer is on no network now. Sharing starts once this computer is on a network.'
    case 'port': return `On, but another program uses its port${port}. Sharing starts once that port is free.`
    case 'save': return 'On, but the bridge could not write its sharing file, so it has not started. It keeps trying.'
    default: return 'On, but not started yet. The bridge keeps trying.'
  }
}

/** The word after turning sharing on. */
export const shareDone = share => shareState(share) === 'waiting' ? (share.waiting === 'network' ? TEXT.sharingLater : TEXT.sharingWaits) : TEXT.sharingOn

/** The sharing block's first line. share: GET /share (or null before it arrives). nearby: this bridge can be asked.
 * lends: it may lend pieces to a bridge allowed here (0.9, only to one its owner lets play from here). */
export function shareLine (share, nearby = false, lends = false) {
  if (!share) return 'reading…'
  if (share.unread) return TEXT.shareUnread
  if (!share.available) return TEXT.noData
  const st = shareState(share)
  if (st === 'off') return TEXT.shareOff
  if (st === 'waiting') return waitLine(share)
  const files = nearby && lends ? 'Not the files, unless you let one play from here.' : 'Never the files.'
  return `On. Bridges ${nearby ? 'you allow' : 'with a link'} can see the ${plural(share.torrents || 0, 'torrent')} this bridge knows: names, file lists, magnet links. ${files}`
}

/** Who can use a link, said where the links are, or why there is none. ticked: as in shareLink. */
export function linkNote (share, ticked = null) {
  if (!share || !('tailscale' in share)) return TEXT.linkNote // a bridge before 0.7
  const until = 'Anyone who has it can see the list until you revoke it.'
  const who = 'for people on your tailnet or who you shared this computer with'
  const vpn = !!vpnAt(share) && ticked === vpnAt(share)
  if (share.addrVpn === true && !share.tailscale) return vpn ? `A link works without asking, for devices on the same VPN only. ${until}` : TEXT.vpnOnly
  if (share.addrVpn === true) share = { ...share, addr: vpn ? share.addr : null }
  if (!share.tailscale) return `A link works without asking, on this network${vpn ? ' and for devices on the same VPN' : ' only'}. ${until}`
  if (!share.addr) return `A link works without asking, over Tailscale only, ${who}. ${until}`
  return `A link works without asking, on this network and over Tailscale (${share.tailscale}) ${who}. ${until}`
}

/** The one line in the "on disk" view head. share: GET /share when read; GET /state does not say `wanted`. -> { text, link } */
export function diskShareLine (state, share = null) {
  const s = state?.share
  if (!s?.available) return null
  if (shareState(share) === 'waiting') return { text: `sharing: on, waiting${{ network: ' for a network', port: ' for its port' }[share.waiting] || ''} · `, link: 'manage' }
  if (!s.on) return { text: 'sharing: off · ', link: 'share this bridge’s list' }
  return { text: `sharing: on · ${plural(s.links || 0, 'link')} · `, link: 'manage' }
}

export const day = t => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
export function ago (secs) {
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

/** A connected bridge's heading line. reached: the address that last answered (bridge 0.7.2). */
export function remoteLine ({ state, count = 0, bytes = 0, addr = '', via = 'link', reached }) {
  const a = remoteAddr({ addr, reached: state === 'online' ? reached : undefined })
  const ip = a.label ? `${a.ip} (${a.label})` : a.ip
  if (state !== 'online') return [stateWords(state, { via }).row, ip].filter(Boolean).join(' · ')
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
