// Magnet parsing + compact share-link codec.
//
// Current links (encodeLink / decodeLink) are the bare fragment, `site/#<base64url>`:
//   0..19   infohash (raw bytes). A link to just a torrent is these 20 bytes: 27 characters.
//   20      head, omitted when zero: 1=play 2=time 4=trackers 8=name, high nibble = file
//           (0 none, 1..14 = index 0..13, 15 = varint(index - 14) follows)
//   then    [varint seconds][varint bitmask over KNOWN_TRACKERS][varint len + utf8 name]
//   rest    trackers we have no index for, only when none of the known ones applied (at most 2):
//           1 byte (scheme index, +8 if it ends in /announce) + varint len + the text between
// The name is left out unless asked for: the torrent's own metadata supplies it once peers answer.
// `site/#<40 hex>` is also accepted: a plain info-hash.
//
// Old links (`#m=`, encodeShare / decodeShare) still open. Their payload:
//   byte 0   flags: 1=play 2=file 4=name 8=trackers 16=time 128=tail-deflated
//   1..20    infohash (raw bytes)
//   tail     [varint file][varint seconds][varint len + utf8 name][count + trackers]
//            tracker = 1 byte index into KNOWN_TRACKERS, or 255 + varint len + utf8
// A typical "name + play" link is ~70-110 characters.

const te = new TextEncoder()
const td = new TextDecoder()

export const KNOWN_TRACKERS = [
  'wss://tracker.webtorrent.dev',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.btorrent.xyz',
  'wss://tracker.files.fm:7073/announce',
  'wss://tracker.fastcast.nz',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.tracker.cl:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.tiny-vps.com:6969/announce',
  'udp://explodie.org:6969/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.moeking.me:6969/announce',
  'udp://opentracker.i2p.rocks:6969/announce'
]
// The first five are WebSocket trackers (usable from a browser) and are always
// added by the client, so share links never need to carry them.
export const DEFAULT_WS_TRACKERS = KNOWN_TRACKERS.slice(0, 4)

const normTracker = t => t.replace(/\/+$/, '')

// ---------- base64url ----------
export function b64uEncode (bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function b64uDecode (str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/')
  while (str.length % 4) str += '='
  const bin = atob(str)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ---------- deflate ----------
async function through (bytes, stream) {
  const s = new Blob([bytes]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(s).arrayBuffer())
}
export const deflate = b => through(b, new CompressionStream('deflate-raw'))
export const inflate = b => through(b, new DecompressionStream('deflate-raw'))

// ---------- hex / base32 ----------
export const toHex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
export const fromHex = hex => Uint8Array.from(hex.match(/../g).map(h => parseInt(h, 16)))
function base32ToHex (s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of s.toUpperCase()) {
    const v = alphabet.indexOf(c)
    if (v < 0) return null
    bits += v.toString(2).padStart(5, '0')
  }
  let hex = ''
  for (let i = 0; i + 8 <= bits.length; i += 8) hex += parseInt(bits.slice(i, i + 8), 2).toString(16).padStart(2, '0')
  return hex.slice(0, 40)
}

// ---------- a network's own link ----------
export const NET_LINK_MAX = 2048 // bytes, as the bridge takes it
// never one of a network's own
const NO_NETWORK = ['http', 'https', 'magnet', 'mote', 'file', 'data', 'blob', 'content', 'javascript']
/**
 * Is this text a network's own link? -> the link without spaces around it, or null. It never splits one: only the bridge reads it.
 * schemes: those the bridge's drivers name (facts.link.scheme), or null while none is known: then any scheme counts, for a
 * link that stands alone. A web or Mote link with something stuck before it is never one.
 */
export function netLink (text, schemes = null) {
  const t = String(text ?? '').slice(0, NET_LINK_MAX + 64).trim()
  const m = /^([a-z][a-z0-9+.-]{1,31}):\/\//i.exec(t)
  const scheme = m?.[1].toLowerCase()
  if (!m || NO_NETWORK.includes(scheme) || /[\r\n]/.test(t) || te.encode(t).length > NET_LINK_MAX) return null
  if (schemes ? !schemes.includes(scheme) : /(?:https?|magnet|mote)$/.test(scheme) || /\s(?:https?:\/\/|magnet:)/i.test(t)) return null
  return t
}
/** The fragment of Mote's web link that carries such a link as it is: `#l=<base64url of its bytes>`. */
export const netHash = link => '#l=' + b64uEncode(te.encode(link))
/** -> the link a `#l=` fragment's value holds, or null. */
export function netFromHash (value) {
  try { return netLink(new TextDecoder('utf-8', { fatal: true }).decode(b64uDecode(String(value)))) } catch { return null }
}

/** Mote's web link for a network's own link, on the page at `at`. */
export const netShareUrl = (link, at) => at.split('#')[0].replace(/index\.html$/, '') + netHash(link)

// ---------- magnet ----------
export function parseMagnet (uri) {
  uri = uri.trim()
  if (!/^magnet:\?/i.test(uri)) return null
  const q = new URLSearchParams(uri.slice(uri.indexOf('?') + 1))
  const xt = q.getAll('xt').find(x => /^urn:btih:/i.test(x))
  if (!xt) return null
  let h = xt.slice(9)
  if (/^[0-9a-f]{40}$/i.test(h)) h = h.toLowerCase()
  else if (/^[a-z2-7]{32}$/i.test(h)) h = base32ToHex(h)
  else return null
  if (!h) return null
  // some of its trackers may be missing: the Mote it is from said so, or it numbers them (tr.1=), which nobody here reads
  const part = q.getAll('x.mote').includes('part') || [...q.keys()].some(k => k !== 'tr' && /^tr(\.\d+)?$/i.test(k))
  return { hash: h, name: q.get('dn') || '', trackers: q.getAll('tr'), webseeds: q.getAll('ws'), ...(part ? { part } : q.getAll('x.mote').includes('all') && { all: true }) }
}

/**
 * What a link of the user's own (or a plugin's) says about its trackers, for the bridge, which shares no music of a torrent that may
 * have had others: 'all' of them are there, 'none' (a Mote knows that it has none), 'part', or '' when nobody can tell, as with an
 * info-hash alone.
 */
export const trackersTold = m => m.part ? 'part' : m.trackers.length ? 'all' : m.all ? 'none' : ''

/**
 * What a copied link holds. magnet: the bridge's own link for others. Where it says that nothing is held back, and nothing would be here,
 * its trackers are taken and that is said on; otherwise those of the library (tr), and that some may be missing.
 */
export function copyOf (tr, magnet) {
  const m = parseMagnet(magnet || '')
  const all = !!m?.all && shareTrackers(m.trackers).length === m.trackers.length
  return all ? { tr: m.trackers, told: trackersTold(m) } : { tr: shareTrackers(tr), told: 'part' }
}

// told: a word of trackersTold. 'all' without a tracker says nothing: the library lost them.
export function buildMagnet ({ hash, name, trackers = [], told = '' }) {
  let m = 'magnet:?xt=urn:btih:' + hash
  if (name) m += '&dn=' + encodeURIComponent(name)
  for (const t of trackers) m += '&tr=' + encodeURIComponent(t)
  if (told === 'none' || (told === 'all' && trackers.length)) m += '&x.mote=all'
  else if (told === 'part') m += '&x.mote=part'
  return m
}

// The trackers the library keeps for a torrent: the ones it had, then those the engine reports
// that are not the browser's default WebSocket ones, at most 32 (the bridge's limit). Never fewer
// than before: an older bridge reported only what it kept, and a torrent loaded while a tracker was
// refused or offline must not take the user's own trackers out of the library.
export const LIBRARY_TRACKERS_MAX = 32
export function libraryTrackers (prev, announce) {
  const d = new Set(DEFAULT_WS_TRACKERS.map(normTracker))
  const out = new Set()
  for (const list of [prev, announce]) {
    if (!Array.isArray(list)) continue
    // a pasted magnet may carry any number: stop once the library's share is full
    for (const t of list) {
      const n = typeof t === 'string' ? normTracker(t) : ''
      if (n && !d.has(n)) out.add(n)
      if (out.size >= LIBRARY_TRACKERS_MAX) return [...out]
    }
  }
  return [...out]
}

// The trackers that may go into a link for someone else (the share dialog): http, https or udp, a
// dotted name (no IP literal, no localhost), no credentials, query or fragment, and a path of
// nothing, /announce or /announce.php. A private tracker's passkey sits in its path, its query or
// a label of its host, and an address or a name on the owner's network (.local, .lan,
// .home.arpa, .internal, .corp) says where they are; all stay in the owner's library only. The bridge's
// `netguard::tracker_shareable` decides the same.
const LOCAL_SUFFIXES = ['.local', '.lan', '.home.arpa', '.internal', '.home', '.localdomain', '.corp', '.intranet']
// A label anywhere in the host that looks like a key: 12+ letters and digits, all hex, or mixed and
// 16+ long, or with 2+ runs of digits, or a digit in every 3 characters. A public tracker's name is
// a word or two with one number ("ipv4announce"); a random key of 12 to 15 usually has two digit
// runs or more (one with a single short run still passes, the price of not refusing real
// trackers). Both sides are tested against bridge/testdata/shareable-trackers.json.
const tokenLabel = host => host.split('.').some(l => {
  if (l.length < 12 || !/^[a-z0-9]+$/.test(l)) return false
  if (/^[0-9a-f]+$/.test(l)) return true
  const digits = l.replace(/[a-z]/g, '').length
  if (!digits) return false
  const runs = l.match(/\d+/g).length
  return l.length >= 16 || runs >= 2 || digits * 3 >= l.length
})
const hasControl = s => [...s].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
export function shareTrackers (list) {
  const out = []
  for (const t of Array.isArray(list) ? list : []) {
    if (typeof t !== 'string' || hasControl(t)) continue
    let u
    try { u = new URL(t) } catch { continue }
    if (!['http:', 'https:', 'udp:'].includes(u.protocol)) continue
    if (u.username || u.password || u.search || u.hash) continue
    if (!['', '/', '/announce', '/announce.php'].includes(u.pathname)) continue
    const host = u.hostname.toLowerCase()
    if (!host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host) || host === 'localhost' || host.endsWith('.localhost')) continue
    if (LOCAL_SUFFIXES.some(s => host.replace(/\.$/, '').endsWith(s)) || tokenLabel(host)) continue
    out.push(t)
  }
  return out
}

// ---------- varint ----------
function pushVarint (arr, n) {
  while (n >= 0x80) { arr.push((n & 0x7f) | 0x80); n = Math.floor(n / 128) }
  arr.push(n)
}
function readVarint (bytes, pos) {
  let n = 0; let mul = 1
  for (;;) {
    const b = bytes[pos.i++]
    if (b === undefined) throw new Error('truncated')
    n += (b & 0x7f) * mul
    if (b < 0x80) return n
    mul *= 128
  }
}

// ---------- share ----------
export async function encodeShare ({ hash, name = '', trackers = [], file = null, play = false, time = 0 }) {
  let flags = 0
  const tail = []
  if (play) flags |= 1
  if (file != null) { flags |= 2; pushVarint(tail, file) }
  if (time > 0) { flags |= 16; pushVarint(tail, Math.round(time)) }
  if (name) {
    flags |= 4
    const nb = te.encode(name.slice(0, 200))
    pushVarint(tail, nb.length); tail.push(...nb)
  }
  const defaults = new Set(DEFAULT_WS_TRACKERS.map(normTracker))
  const extra = [...new Set(trackers.map(normTracker))].filter(t => !defaults.has(t)).slice(0, 12)
  if (extra.length) {
    flags |= 8
    tail.push(extra.length)
    for (const t of extra) {
      const idx = KNOWN_TRACKERS.findIndex(k => normTracker(k) === t)
      if (idx >= 0) tail.push(idx)
      else { tail.push(255); const b = te.encode(t); pushVarint(tail, b.length); tail.push(...b) }
    }
  }
  let body = Uint8Array.from(tail)
  if (body.length > 16) {
    const z = await deflate(body)
    if (z.length < body.length) { body = z; flags |= 128 }
  }
  const out = new Uint8Array(21 + body.length)
  out[0] = flags
  out.set(fromHex(hash), 1)
  out.set(body, 21)
  return b64uEncode(out)
}

export async function decodeShare (str) {
  const raw = b64uDecode(str)
  if (raw.length < 21) throw new Error('Share link is too short')
  const flags = raw[0]
  const hash = toHex(raw.subarray(1, 21))
  let body = raw.subarray(21)
  if (flags & 128) body = await inflate(body)
  const pos = { i: 0 }
  const r = { hash, name: '', trackers: [], file: null, play: !!(flags & 1), time: 0 }
  if (flags & 2) r.file = readVarint(body, pos)
  if (flags & 16) r.time = readVarint(body, pos)
  if (flags & 4) { const n = readVarint(body, pos); r.name = td.decode(body.subarray(pos.i, pos.i + n)); pos.i += n }
  if (flags & 8) {
    const c = body[pos.i++]
    for (let k = 0; k < c; k++) {
      const b = body[pos.i++]
      if (b === 255) { const n = readVarint(body, pos); r.trackers.push(td.decode(body.subarray(pos.i, pos.i + n))); pos.i += n } else if (KNOWN_TRACKERS[b]) r.trackers.push(KNOWN_TRACKERS[b])
    }
  }
  return r
}

// ---------- share, current format ----------
const SCHEMES = ['udp://', 'http://', 'https://', 'wss://', 'ws://']
const MASK_BITS = 48 // KNOWN_TRACKERS indexes a link can carry (a double holds 53 bits exactly)
const LINK_RE = /^[A-Za-z0-9_-]{27,}$/
export const isLink = s => LINK_RE.test(s)

export function encodeLink ({ hash, name = '', trackers = [], file = null, play = false, time = 0 }) {
  const tail = []
  let head = 0
  if (play) head |= 1
  if (file != null) head |= (file <= 13 ? file + 1 : 15) << 4
  if (file != null && file > 13) pushVarint(tail, file - 14)
  if (time > 0) { head |= 2; pushVarint(tail, Math.round(time)) }
  const defaults = new Set(DEFAULT_WS_TRACKERS.map(normTracker))
  const extra = [...new Set(trackers.map(normTracker))].filter(t => !defaults.has(t))
  let mask = 0
  const unknown = []
  for (const t of extra) {
    const idx = KNOWN_TRACKERS.findIndex(k => normTracker(k) === t)
    if (idx >= 0 && idx < MASK_BITS) mask += 2 ** idx
    else if (idx < 0) unknown.push(t)
  }
  if (mask) { head |= 4; pushVarint(tail, mask) }
  if (name) { head |= 8; const nb = te.encode(name.slice(0, 200)); pushVarint(tail, nb.length); tail.push(...nb) }
  if (!mask) { // a torrent none of the usual trackers know: carry two of its own
    for (const t of unknown.slice(0, 2)) {
      const s = SCHEMES.findIndex(p => t.startsWith(p))
      if (s < 0) continue
      const ann = t.endsWith('/announce')
      const b = te.encode(t.slice(SCHEMES[s].length, ann ? -9 : undefined))
      tail.push(s | (ann ? 8 : 0)); pushVarint(tail, b.length); tail.push(...b)
    }
  }
  const more = head !== 0 || tail.length > 0
  const out = new Uint8Array(20 + (more ? 1 + tail.length : 0))
  out.set(fromHex(hash), 0)
  if (more) { out[20] = head; out.set(tail, 21) }
  return b64uEncode(out)
}

export function decodeLink (str) {
  if (/^[0-9a-f]{40}$/i.test(str)) return { hash: str.toLowerCase(), name: '', trackers: [], file: null, play: false, time: 0 }
  if (!isLink(str)) throw new Error('Not a share link')
  const raw = b64uDecode(str)
  if (raw.length < 20) throw new Error('Share link is too short')
  const r = { hash: toHex(raw.subarray(0, 20)), name: '', trackers: [], file: null, play: false, time: 0 }
  if (raw.length === 20) return r
  const head = raw[20]
  const body = raw.subarray(21)
  const pos = { i: 0 }
  const text = () => { const n = readVarint(body, pos); if (pos.i + n > body.length) throw new Error('truncated'); const s = td.decode(body.subarray(pos.i, pos.i + n)); pos.i += n; return s }
  r.play = !!(head & 1)
  const fc = head >> 4
  if (fc === 15) r.file = readVarint(body, pos) + 14
  else if (fc) r.file = fc - 1
  if (head & 2) r.time = readVarint(body, pos)
  if (head & 4) {
    const mask = readVarint(body, pos)
    for (let i = 0; i < MASK_BITS; i++) if (Math.floor(mask / 2 ** i) % 2 && KNOWN_TRACKERS[i]) r.trackers.push(KNOWN_TRACKERS[i])
  }
  if (head & 8) r.name = text()
  while (pos.i < body.length) {
    const c = body[pos.i++]
    const scheme = SCHEMES[c & 7]
    if (!scheme || c > 15) throw new Error('Share link is damaged')
    r.trackers.push(scheme + text() + (c & 8 ? '/announce' : ''))
  }
  return r
}

// at: the page the link opens, where that is not this one's address (inside the Android app)
export async function makeShareUrl (opts, at = location.href) {
  const base = at.split('#')[0].replace(/index\.html$/, '')
  return base + '#' + encodeLink(opts)
}
