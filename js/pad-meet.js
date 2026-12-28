// The bridge as the meeting point (bridge 0.10, setting `meet`): while it is on, the bridge answers a STUN
// Binding request from the computer's own private networks, so a phone's and this page's browser each learn the
// address they have towards the other: the home network's or Tailscale's, which a VPN or the browser's own hiding
// would keep from them. Two things follow, both here and pure apart from crypto.subtle:
//
// - The hint: where the bridge answers. In the pairing link (&h=), in the phone's record and, after the handshake,
//   from the page ({ t: 'at' }). base64url of 01 | port (2 bytes, big-endian) | n (1..3) | n x IPv4.
// - The seal: those addresses never travel to the trackers in the clear. Each side takes them out of the SDP it
//   sends and adds one session-level line, a=x-mote:<base64 of nonce | AES-256-GCM(JSON { h?, c: [candidates] })>,
//   under a key made from the pairing key and the room's hash. An older end ignores the line.
//
// The other end's hint and candidates are checked like any stranger's text: private IPv4 addresses only.
import { b64uEncode, b64uDecode } from './codec.js'
import { isPrivate } from './ip.js'

export const MAX_IPS = 3
export const MAX_HOME = 8 // candidates one seal carries
export const MAX_SEAL = 2048 // bytes of the sealed text
export const HINT = /^[A-Za-z0-9_-]{11,22}$/

const portOk = p => Number.isInteger(p) && p >= 1024 && p <= 65535

/** { port, ips } -> the hint, or null when no address of it is a private one. */
export function encodeHint ({ port, ips }) {
  const ok = [...new Set(ips)].filter(isPrivate).slice(0, MAX_IPS)
  if (!ok.length || !portOk(port)) return null
  return b64uEncode(new Uint8Array([1, port >> 8, port & 255, ok.length, ...ok.flatMap(ip => ip.split('.').map(Number))]))
}

/** A hint as read -> { port, ips }, or null: one public address, or one byte out of place, drops all of it. */
export function decodeHint (s) {
  if (typeof s !== 'string' || !HINT.test(s)) return null
  let b
  try { b = b64uDecode(s) } catch { return null }
  if (b64uEncode(b) !== s || b[0] !== 1 || b[3] < 1 || b[3] > MAX_IPS || b.length !== 4 + b[3] * 4) return null
  const port = b[1] << 8 | b[2]
  const ips = Array.from({ length: b[3] }, (_, i) => b.slice(4 + i * 4, 8 + i * 4).join('.'))
  return portOk(port) && ips.every(isPrivate) ? { port, ips } : null
}

/** The STUN servers of a hint, for RTCPeerConnection's iceServers; none for no hint. */
export function meetServers (hint) {
  const h = decodeHint(hint)
  return h ? [{ urls: h.ips.map(ip => `stun:${ip}:${h.port}`) }] : []
}

/**
 * What the page tells its phones, from GET /bridge and GET /share: the hint; '' when the meeting point is off
 * (a phone forgets what it had); null when this bridge has none, or cannot be asked where it is now.
 */
export function hintFrom (info, share) {
  const m = info?.meet
  if (!m || typeof m !== 'object') return null
  if (m.on !== true) return ''
  return encodeHint({ port: m.port, ips: [share?.addr, share?.tailscale, share?.vpnAddr] })
}

/**
 * What to tell a phone, asked anew each time, since the address and the setting can change; a slow bridge does not hold
 * up an answer: after `wait` ms it is what was said last. read() -> Promise<{ hint, info }>. A later answer still counts:
 * onInfo(info) for every answer that is news, onHint(hint) when the hint is another one than before. An answer to a
 * question asked before saved(), or older than one already heard, says nothing any more.
 * -> { now() -> Promise<hint>, saved(on) (the owner just switched it: what was known before is not true now) }
 */
export function meetWord ({ read, onInfo = () => {}, onHint = () => {}, wait = 800, timers = globalThis }) {
  let last = null; let asked = 0; let heard = 0
  return {
    now () {
      const n = ++asked
      const r = Promise.resolve().then(read).then(({ hint, info }) => {
        if (n <= heard) return last
        heard = n
        onInfo(info)
        if (hint != null && hint !== last) { last = hint; onHint(hint) }
        return hint
      }).catch(() => last)
      return new Promise(resolve => {
        const t = timers.setTimeout(() => resolve(last), wait)
        r.then(v => { timers.clearTimeout(t); resolve(v) })
      })
    },
    saved (on) { heard = asked; last = on ? null : ''; onHint(last) }
  }
}

const CAND = /^(?:a=)?candidate:([A-Za-z0-9+/]{1,32}) 1 udp (\d{1,10}) (\d{1,3}(?:\.\d{1,3}){3}) (\d{1,5}) typ (host|srflx|prflx)(?: [^\r\n]*)?$/i

/** A candidate line, written anew from the parts that matter: UDP, a private IPv4 address, a port of 1024 or more. Else null. */
export function homeCandidate (line) {
  const m = typeof line === 'string' && line.length <= 256 && CAND.exec(line)
  if (!m || !isPrivate(m[3]) || !portOk(+m[4]) || !(+m[2] < 2 ** 32)) return null
  const typ = m[5].toLowerCase()
  return `candidate:${m[1]} 1 udp ${+m[2]} ${m[3]} ${+m[4]} typ ${typ}${typ === 'host' ? '' : ' raddr 0.0.0.0 rport 0'}`
}

const LINE = /^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\w+)/i
const V4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g

/**
 * An SDP without this device's private IPv4 addresses. hosts: take out its own ones too ("host": only a browser that
 * does not hide them says them); false when the other end may not read the seal and would lose a way it has today.
 * -> { sdp, home: the candidates taken out, for the seal }
 */
export function withoutHome (sdp, hosts = true) {
  const home = []
  const out = []
  for (const line of String(sdp).split('\r\n')) {
    const m = LINE.exec(line)
    if (m && isPrivate(m[1])) {
      if (m[2] !== 'host' || hosts) { const c = homeCandidate(line); if (c && home.length < MAX_HOME && !home.includes(c)) home.push(c); continue }
      out.push(line); continue
    }
    // also where a browser repeats one: the c= line, and raddr of a public candidate
    out.push(line.replace(V4, ip => isPrivate(ip) ? '0.0.0.0' : ip))
  }
  return { sdp: out.join('\r\n'), home }
}

const te = new TextEncoder()
const b64 = b => btoa(String.fromCharCode(...b))
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const SEAL = /^a=x-mote:([A-Za-z0-9+/]+={0,2})$/m
const SEALS = /^a=x-mote:.*\r?\n/gm

async function sealKey (key, hash) {
  const k = await crypto.subtle.importKey('raw', b64uDecode(key), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('mote-pad-sdp-1'), info: hash }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
const params = (iv, role) => ({ name: 'AES-GCM', iv, additionalData: te.encode(role) })

/**
 * The SDP as it goes to the trackers. role: 'offer' | 'answer'; key: the pairing key; hash: roomHash; hint: what the
 * other end may ask (or empty). hosts: see withoutHome.
 */
export async function sealSdp ({ sdp, role, key, hash, hint, hosts, fill = a => crypto.getRandomValues(a) }) {
  const { sdp: bare, home } = withoutHome(sdp, hosts)
  const iv = fill(new Uint8Array(12))
  const text = te.encode(JSON.stringify({ ...(hint && { h: hint }), c: home }))
  const ct = new Uint8Array(await crypto.subtle.encrypt(params(iv, role), await sealKey(key, hash), text))
  const line = 'a=x-mote:' + b64(new Uint8Array([...iv, ...ct])) + '\r\n'
  const at = bare.search(/^m=/m) // session level: before the first m= line
  return at < 0 ? bare + line : bare.slice(0, at) + line + bare.slice(at)
}

/** The seal of an SDP, opened with one pairing key -> { h: hint or '', c: checked candidates }; null: none, or not this key's. */
export async function openSeal ({ sdp, role, key, hash }) {
  const s = SEAL.exec(sdp)?.[1]
  if (!s || s.length > MAX_SEAL * 4 / 3 + 4) return null
  try {
    const b = unb64(s)
    const text = await crypto.subtle.decrypt(params(b.slice(0, 12), role), await sealKey(key, hash), b.slice(12))
    const j = JSON.parse(new TextDecoder().decode(text))
    return { h: decodeHint(j?.h) ? j.h : '', c: (Array.isArray(j?.c) ? j.c.slice(0, MAX_HOME) : []).map(homeCandidate).filter(Boolean) }
  } catch { return null } // tampered, another key, or not what it says: the connection goes on without it
}

/** The SDP as the browser gets it: without the seal. */
export const unsealed = sdp => sdp.replace(SEALS, '')
