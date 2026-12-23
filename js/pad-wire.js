// What a remote and a Mote page say to each other over their data channel, and how each proves it holds
// the pairing key. Pure apart from crypto.subtle (HMAC-SHA-256) and crypto.getRandomValues.
//
// The handshake, before anything else is read:
//   remote -> TV   { t: 'hello', v: 1, id, n }          n: the remote's nonce
//   TV -> remote   { t: 'hi', n, mac }                  mac = HMAC(key, 'tv' | nR | nT | fingerprints)
//   remote -> TV   { t: 'auth', mac, inst, name }       mac = HMAC(key, 'pad' | nR | nT | fingerprints | inst)
//   TV -> remote   { t: 'ok', name } | { t: 'no', why }
// Both MACs cover the DTLS fingerprints of the two ends as each saw them in the SDP. The tracker that
// carried the SDP could put itself in the middle with fingerprints of its own, but then the two ends see
// different fingerprints, the MACs cannot match, and nothing after the handshake is accepted. With the
// MACs checked, the channel itself is the authenticated one, so later messages carry no MAC.
//
// Every message from the other end is a stranger's text: capped in size before JSON.parse, and every field
// checked against its own bounds here. A message that fails is dropped, never half-read.
import { b64uEncode, b64uDecode } from './codec.js'
import { isId, isInst, cleanName } from './pad-pair.js'

export const MAX_MSG = 4096 // characters of one message
export const MAX_TEXT = 512 // characters of a field's value either way
export const NONCE_BYTES = 16

export const KEYS = new Set(['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'toggle', 'rew', 'ffw', 'prev', 'next', 'fill', 'vol-up', 'vol-down', 'mute'])
export const NO_WHY = new Set(['gone', 'used', 'bad', 'busy'])
export const NOPE_WHY = new Set(['edge']) // a nope with no why (or one this remote does not know) is a refusal
export const KINDS = new Set(['video', 'audio', 'book'])
export const FIELD_KINDS = new Set(['text', 'search', 'secret'])

const NONCE = /^[A-Za-z0-9_-]{22}$/
const MAC = /^[A-Za-z0-9_-]{43}$/
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
const seqOk = v => Number.isInteger(v) && v >= 0 && v <= 2 ** 31
const str = (v, max) => typeof v === 'string' && v.length <= max
const bool = v => typeof v === 'boolean'

/** A message as text -> a plain object with a string `t`, or null. */
export function decode (text) {
  if (typeof text !== 'string' || !text.length || text.length > MAX_MSG) return null
  let m
  try { m = JSON.parse(text) } catch { return null }
  return isObj(m) && typeof m.t === 'string' ? m : null
}

/** A message to send, or null when it would be too long (the sender trims first; this is the backstop). */
export function encode (m) {
  const s = JSON.stringify(m)
  return s.length <= MAX_MSG ? s : null
}

/** What a remote sent, checked -> the message with only its known fields, or null. */
export function fromPad (m) {
  if (!isObj(m)) return null
  switch (m.t) {
    case 'hello': return m.v === 1 && isId(m.id) && NONCE.test(m.n ?? '') ? { t: 'hello', id: m.id, n: m.n } : null
    case 'auth': return MAC.test(m.mac ?? '') && isInst(m.inst) && str(m.name ?? '', 256) ? { t: 'auth', mac: m.mac, inst: m.inst, name: cleanName(m.name) } : null
    case 'key': return KEYS.has(m.k) && seqOk(m.s) && (m.r === undefined || bool(m.r)) ? { t: 'key', k: m.k, s: m.s, r: !!m.r } : null
    case 'seek': return num(m.to, 0, 1e7) && seqOk(m.s) ? { t: 'seek', to: m.to, s: m.s } : null
    case 'vol': return num(m.v, 0, 1) && seqOk(m.s) ? { t: 'vol', v: m.v, s: m.s } : null
    case 'text': return str(m.v, MAX_TEXT) && seqOk(m.s) ? { t: 'text', v: m.v, s: m.s } : null
    case 'submit': case 'search': return seqOk(m.s) ? { t: m.t, s: m.s } : null
    case 'ping': return { t: 'ping' }
    default: return null
  }
}

const cut = (s, n) => String(s ?? '').slice(0, n)

/** The playing item as the TV reports it, checked; null for nothing playing or anything malformed. */
export function checkPlay (p) {
  if (!isObj(p) || !KINDS.has(p.kind) || !str(p.title, 300) || !num(p.pos, 0, 1e7) || !num(p.at, 0, 1e14)) return null
  return {
    kind: p.kind,
    title: p.title,
    sub: str(p.sub, 300) ? p.sub : '',
    pos: p.pos,
    dur: num(p.dur, 0, 1e7) ? p.dur : 0,
    paused: p.paused !== false,
    rate: num(p.rate, 0.25, 4) ? p.rate : 1,
    vol: num(p.vol, 0, 1) ? p.vol : 1,
    muted: p.muted === true,
    at: p.at
  }
}

/** The field focused on the TV, checked; null for none or malformed. A secret field's value never comes. */
export function checkTyping (f) {
  if (!isObj(f) || !FIELD_KINDS.has(f.kind) || !str(f.label ?? '', 120)) return null
  return { kind: f.kind, label: f.label ?? '', value: f.kind !== 'secret' && str(f.value, MAX_TEXT) ? f.value : '' }
}

/** What the TV sent, checked -> the message with only its known fields, or null. */
export function fromTv (m) {
  if (!isObj(m)) return null
  switch (m.t) {
    case 'hi': return NONCE.test(m.n ?? '') && MAC.test(m.mac ?? '') ? { t: 'hi', n: m.n, mac: m.mac } : null
    case 'ok': return str(m.name ?? '', 256) ? { t: 'ok', name: cleanName(m.name) } : null
    case 'no': return NO_WHY.has(m.why) ? { t: 'no', why: m.why } : null
    case 'nope':
      if (!KEYS.has(m.k) && m.k !== 'text') return null
      return NOPE_WHY.has(m.why) ? { t: 'nope', k: m.k, why: m.why } : { t: 'nope', k: m.k }
    case 'ping': return { t: 'ping' }
    case 'state': {
      if (!seqOk(m.ack)) return null
      return {
        t: 'state',
        ack: m.ack,
        view: str(m.view, 32) ? m.view : '',
        focus: str(m.focus, 200) ? m.focus : '',
        typing: checkTyping(m.typing),
        play: checkPlay(m.play),
        gesture: m.gesture === true,
        others: Array.isArray(m.others) ? m.others.slice(0, 4).filter(n => str(n, 256)).map(cleanName) : []
      }
    }
    default: return null
  }
}

/** The state message the TV sends, with every text cut to what the remote accepts. */
export function stateMessage ({ ack = 0, view = '', focus = '', typing = null, play = null, gesture = false, others = [] } = {}) {
  return {
    t: 'state',
    ack,
    view: cut(view, 32),
    focus: cut(focus, 200),
    typing: typing && { kind: typing.kind, label: cut(typing.label, 120), value: typing.kind === 'secret' ? '' : cut(typing.value, MAX_TEXT) },
    play: play && { ...play, title: cut(play.title, 300), sub: cut(play.sub, 300) },
    gesture: !!gesture,
    others: others.slice(0, 4).map(n => cut(n, MAX_TEXT))
  }
}

/** The fingerprint an SDP announces ('sha-256 AB:CD:…', lower-cased algorithm), or null. */
export function fingerprint (sdp) {
  const m = /^a=fingerprint:(\S+) ([0-9A-Fa-f:]+)\s*$/m.exec(String(sdp ?? ''))
  return m ? `${m[1].toLowerCase()} ${m[2].toUpperCase()}` : null
}

/** A fresh nonce. */
export const nonce = (fill = a => crypto.getRandomValues(a)) => b64uEncode(fill(new Uint8Array(NONCE_BYTES)))

/**
 * The bytes a MAC covers. role: 'tv' | 'pad'; nR / nT: the remote's and the TV's nonces; offer / answer:
 * the fingerprints of the side that made the offer (the remote) and of the side that answered (the TV).
 */
export const macText = (role, { nR, nT, offer, answer, inst = '' }) =>
  ['mote-pad 1', role, nR, nT, offer, answer, role === 'pad' ? inst : ''].join('\n')

/** HMAC-SHA-256 of text under a base64url key, as base64url. */
export async function mac (key, text) {
  const k = await crypto.subtle.importKey('raw', b64uDecode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64uEncode(new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text))))
}

/** Two MACs compared in time that does not depend on where they differ. */
export function sameMac (a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

/**
 * A token bucket: take(now) -> true while under `rate` per second with bursts of `burst`. Messages
 * over it are dropped; a remote holding a key sends about 9 a second.
 */
export function bucket ({ rate, burst }) {
  let tokens = burst; let last = null
  return {
    take (now) {
      if (last !== null) tokens = Math.min(burst, tokens + Math.max(0, now - last) / 1000 * rate)
      last = now
      if (tokens < 1) return false
      tokens -= 1
      return true
    }
  }
}
