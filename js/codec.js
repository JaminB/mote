// Magnet parsing + compact share-link codec.
//
// Share payload (all base64url, lives in the URL fragment so it never hits a server):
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
  return { hash: h, name: q.get('dn') || '', trackers: q.getAll('tr'), webseeds: q.getAll('ws') }
}

export function buildMagnet ({ hash, name, trackers = [] }) {
  let m = 'magnet:?xt=urn:btih:' + hash
  if (name) m += '&dn=' + encodeURIComponent(name)
  for (const t of trackers) m += '&tr=' + encodeURIComponent(t)
  return m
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

export async function makeShareUrl (opts) {
  const base = location.href.split('#')[0]
  return base + '#m=' + await encodeShare(opts)
}
