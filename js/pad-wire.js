// What a remote and a Mote page say to each other over their data channel, and how each proves it holds
// the pairing key. Pure apart from crypto.subtle (HMAC-SHA-256) and crypto.getRandomValues.
//
// The handshake, before anything else is read:
//   remote -> TV   { t: 'hello', v: 1, id, n }          n: the remote's nonce
//   TV -> remote   { t: 'hi', n, mac }                  mac = HMAC(key, 'tv' | nR | nT | fingerprints)
//   remote -> TV   { t: 'auth', mac, inst, name }       mac = HMAC(key, 'pad' | nR | nT | fingerprints | inst)
//   TV -> remote   { t: 'ok', name, f } | { t: 'no', why }
// f, in auth and ok: the feature level each end speaks (FEATURES). An end that sends none is level 1, and
// everything a level adds is optional: unknown messages and fields are dropped on both ends, so a level-1
// phone drives a level-2 page as before, and a level-2 phone shows a level-1 page what it has.
// Level 2 adds go, sub, rate and the chapter keys (phone -> TV); pivot, layer and offer in state, the
// picture's id, prev/next, fill, chapter, subtitles and speeds in play, and art chunks (TV -> phone).
// Level 3 adds at (TV -> phone): where its bridge tells the phone its address (pad-meet.js), '' for nowhere.
// Level 4 adds the keys shuffle and repeat (phone -> TV; to: what it is to be, so one sent twice changes nothing), and shuffle and repeat in play (TV -> phone) while a song
// plays: the phone offers the two only then, so neither an older page nor a book is ever asked.
// A book open on the TV: state carries book (title, chapter, percent; nothing else of it) and the phone may press the
// strip's keys (page-prev, page-next, contents, larger, smaller, listen, shut). No level of its own: only a TV that
// tells of a book is ever sent them, and an older phone drops the field and drives the book with the arrows.
// Both MACs cover the DTLS fingerprints of the two ends as each saw them in the SDP. The tracker that
// carried the SDP could put itself in the middle with fingerprints of its own, but then the two ends see
// different fingerprints, the MACs cannot match, and nothing after the handshake is accepted. With the
// MACs checked, the channel itself is the authenticated one, so later messages carry no MAC.
//
// Every message from the other end is a stranger's text: capped in size before JSON.parse, and every field
// checked against its own bounds here. A message that fails is dropped, never half-read.
import { b64uEncode, b64uDecode } from './codec.js'
import { isId, isInst, cleanName, cleanLine } from './pad-pair.js'
import { decodeHint } from './pad-meet.js'
import { REPEATS } from './playorder.js'

export const MAX_MSG = 4096 // characters of one message
export const MAX_TEXT = 512 // characters of a field's value either way
export const NONCE_BYTES = 16
export const FEATURES = 4 // the feature level this code speaks

export const KEYS = new Set(['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'toggle', 'rew', 'ffw', 'prev', 'next', 'fill', 'vol-up', 'vol-down', 'mute', 'chap-prev', 'chap-next', 'shuffle', 'repeat', 'page-prev', 'page-next', 'contents', 'larger', 'smaller', 'listen', 'shut'])
export const NO_WHY = new Set(['gone', 'used', 'bad', 'busy'])
export const NOPE_WHY = new Set(['edge']) // a nope with no why (or one this remote does not know) is a refusal
export const NOPE_OF = new Set(['text', 'go', 'sub', 'rate']) // what a nope may be about besides a key
export const KINDS = new Set(['video', 'audio', 'book'])
export const FIELD_KINDS = new Set(['text', 'search', 'secret'])
// The section strip, in order: a closed list, never a route (the page maps each to its own hash).
export const GO_TO = ['home', 'movies', 'shows', 'music', 'books']
export const LAYERS = new Set(['page', 'menu', 'dialog', 'player', 'dock', 'reader'])
export const SHAPES = new Set(['poster', 'square', 'wide'])
export const MAX_SUBS = 8
export const MAX_RATES = 8
export const MAX_SUB_LABEL = 64
export const MAX_CHAP_TITLE = 120
// Pictures: only a data: URL the page already holds, of these types, never an address and never SVG.
export const ART_MAX = 65536 // characters of the whole data: URL
export const ART_CHUNK = 3500 // characters of one art message's part
export const ART_PARTS = Math.ceil(ART_MAX / ART_CHUNK)
export const ART_ID = /^[a-z0-9]{1,16}$/

const NONCE = /^[A-Za-z0-9_-]{22}$/
const MAC = /^[A-Za-z0-9_-]{43}$/
const ART_HEAD = /^data:image\/(jpeg|png|webp);base64,/
const ART_PART = /^[A-Za-z0-9+/=:;,]+$/
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
const seqOk = v => Number.isInteger(v) && v >= 0 && v <= 2 ** 31
const str = (v, max) => typeof v === 'string' && v.length <= max
const bool = v => typeof v === 'boolean'
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi
/** A feature level as an end said it: absent or malformed is 1. */
export const level = v => int(v, 1, 1000) ? v : 1

/**
 * Is this a picture a remote may be shown: a data: URL of JPEG, PNG or WebP, at most ART_MAX characters,
 * well-formed base64 whose first bytes are what the type says? Never SVG (it can carry script) or an address.
 */
export function artOk (url) {
  if (typeof url !== 'string' || url.length > ART_MAX) return false
  const m = ART_HEAD.exec(url)
  if (!m) return false
  const b = url.slice(m[0].length)
  if (b.length < 16 || b.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b)) return false
  const head = atob(b.slice(0, 16)) // 12 bytes: the format's own signature
  if (m[1] === 'jpeg') return head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8 && head.charCodeAt(2) === 0xff
  if (m[1] === 'png') return head.startsWith('\x89PNG\r\n')
  return head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP'
}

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
    case 'auth': return MAC.test(m.mac ?? '') && isInst(m.inst) && str(m.name ?? '', 256) ? { t: 'auth', mac: m.mac, inst: m.inst, name: cleanName(m.name), f: level(m.f) } : null
    case 'key': {
      if (!KEYS.has(m.k) || !seqOk(m.s) || !(m.r === undefined || bool(m.r))) return null
      const wants = m.k === 'shuffle' ? bool(m.to) : m.k === 'repeat' ? REPEATS.includes(m.to) : null
      return wants === false ? null : { t: 'key', k: m.k, s: m.s, r: !!m.r, ...(wants && { to: m.to }) }
    }
    // a section of the strip by its name in GO_TO; the phone never sends a route, a link or an id
    case 'go': return GO_TO.includes(m.to) && seqOk(m.s) ? { t: 'go', to: m.to, s: m.s } : null
    // a subtitle track by its place in the list the page sent (play.subs), or -1 for none
    case 'sub': return int(m.i, -1, MAX_SUBS - 1) && seqOk(m.s) ? { t: 'sub', i: m.i, s: m.s } : null
    // a speed; the page takes only one it offered (play.rates)
    case 'rate': return num(m.v, 0.25, 4) && seqOk(m.s) ? { t: 'rate', v: m.v, s: m.s } : null
    case 'seek': return num(m.to, 0, 1e7) && seqOk(m.s) ? { t: 'seek', to: m.to, s: m.s } : null
    case 'vol': return num(m.v, 0, 1) && seqOk(m.s) ? { t: 'vol', v: m.v, s: m.s } : null
    case 'text': return str(m.v, MAX_TEXT) && seqOk(m.s) ? { t: 'text', v: m.v, s: m.s } : null
    case 'submit': case 'search': return seqOk(m.s) ? { t: m.t, s: m.s } : null
    case 'ping': return { t: 'ping' }
    default: return null
  }
}

const cut = (s, n) => String(s ?? '').slice(0, n)

/** A song's two modes as the TV or its page says them: { shuffle, repeat }, one of REPEATS; repeat '' for anything but a song. */
export const songModes = p => p.kind === 'audio' && REPEATS.includes(p.repeat) ? { shuffle: p.shuffle === true, repeat: p.repeat } : { shuffle: false, repeat: '' }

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
    at: p.at,
    art: str(p.art, 16) && ART_ID.test(p.art) ? p.art : '',
    shape: SHAPES.has(p.shape) ? p.shape : '',
    prev: p.prev === true,
    next: p.next === true,
    fill: p.fill === true,
    loading: p.loading === true,
    ...songModes(p),
    chap: checkChap(p.chap),
    subs: Array.isArray(p.subs) ? p.subs.slice(0, MAX_SUBS).filter(s => isObj(s) && str(s.label, MAX_SUB_LABEL * 2)).map(s => ({ label: cleanLine(s.label, MAX_SUB_LABEL), on: s.on === true })) : [],
    rates: Array.isArray(p.rates) ? p.rates.slice(0, MAX_RATES).filter(r => num(r, 0.25, 4)) : []
  }
}

/** The book open on the TV: { title, chapter, pct: 0 to 100, -1 while not counted }; null for none or malformed. */
export function checkBook (b) {
  if (!isObj(b) || !str(b.title, 300) || !str(b.chapter, MAX_CHAP_TITLE) || !int(b.pct, -1, 100)) return null
  return { title: cleanLine(b.title, 300), chapter: cleanLine(b.chapter, MAX_CHAP_TITLE), pct: b.pct }
}

/** A book's chapter as the TV reports it: { i, n, title } with i in 0..n-1; null for none or malformed. */
export function checkChap (c) {
  if (!isObj(c) || !int(c.n, 1, 9999) || !int(c.i, 0, c.n - 1) || !str(c.title ?? '', MAX_CHAP_TITLE * 2)) return null
  return { i: c.i, n: c.n, title: cleanLine(c.title, MAX_CHAP_TITLE) }
}

/** One part of a picture (TV -> phone), checked as a part; the whole is checked once joined (artOk). */
export function checkArt (m) {
  if (!isObj(m) || !str(m.id, 16) || !ART_ID.test(m.id) || !int(m.n, 1, ART_PARTS) || !int(m.i, 0, m.n - 1)) return null
  if (typeof m.d !== 'string' || !m.d.length || m.d.length > ART_CHUNK || !ART_PART.test(m.d)) return null
  return { t: 'art', id: m.id, i: m.i, n: m.n, d: m.d }
}

/** A picture as the art messages that carry it, or null when it is not one a remote may be shown (artOk). */
export function artParts (id, url) {
  if (!ART_ID.test(id ?? '') || !artOk(url)) return null
  const n = Math.ceil(url.length / ART_CHUNK)
  return Array.from({ length: n }, (_, i) => ({ t: 'art', id, i, n, d: url.slice(i * ART_CHUNK, (i + 1) * ART_CHUNK) }))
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
    case 'ok': return str(m.name ?? '', 256) ? { t: 'ok', name: cleanName(m.name), f: level(m.f) } : null
    case 'no': return NO_WHY.has(m.why) ? { t: 'no', why: m.why } : null
    case 'nope':
      if (!KEYS.has(m.k) && !NOPE_OF.has(m.k)) return null
      return NOPE_WHY.has(m.why) ? { t: 'nope', k: m.k, why: m.why } : { t: 'nope', k: m.k }
    case 'ping': return { t: 'ping' }
    case 'at': return m.h === '' || decodeHint(m.h) ? { t: 'at', h: m.h } : null
    case 'art': return checkArt(m)
    case 'state': {
      if (!seqOk(m.ack)) return null
      const book = checkBook(m.book)
      return {
        ...(book && { book }),
        t: 'state',
        ack: m.ack,
        view: str(m.view, 32) ? m.view : '',
        focus: str(m.focus, 200) ? m.focus : '',
        typing: checkTyping(m.typing),
        play: checkPlay(m.play),
        gesture: m.gesture === true,
        others: Array.isArray(m.others) ? m.others.slice(0, 4).filter(n => str(n, 256)).map(cleanName) : [],
        pivot: GO_TO.includes(m.pivot) ? m.pivot : '', // the strip's section the TV is in, or none
        layer: LAYERS.has(m.layer) ? m.layer : 'page', // what the arrows move in on the TV
        offer: m.offer === true // the player's up-next card is up
      }
    }
    default: return null
  }
}

/** The state message the TV sends, with every text cut to what the remote accepts. */
export function stateMessage ({ ack = 0, view = '', focus = '', typing = null, play = null, gesture = false, others = [], pivot = '', layer = 'page', offer = false, book = null } = {}) {
  return {
    t: 'state',
    ack,
    view: cut(view, 32),
    focus: cut(focus, 200),
    typing: typing && { kind: typing.kind, label: cut(typing.label, 120), value: typing.kind === 'secret' ? '' : cut(typing.value, MAX_TEXT) },
    play: play && {
      ...play,
      title: cut(play.title, 300),
      sub: cut(play.sub, 300),
      ...(play.chap && { chap: { ...play.chap, title: cut(play.chap.title, MAX_CHAP_TITLE) } }),
      ...(play.subs && { subs: play.subs.slice(0, MAX_SUBS).map(s => ({ label: cut(s.label, MAX_SUB_LABEL), on: !!s.on })) }),
      ...(play.rates && { rates: play.rates.slice(0, MAX_RATES) })
    },
    gesture: !!gesture,
    others: others.slice(0, 4).map(n => cut(n, MAX_TEXT)),
    pivot: GO_TO.includes(pivot) ? pivot : '',
    layer: LAYERS.has(layer) ? layer : 'page',
    offer: !!offer,
    // these three of a book and no more: never a quote or a note
    ...(book && { book: { title: cut(book.title, 300), chapter: cut(book.chapter, MAX_CHAP_TITLE), pct: Number.isInteger(book.pct) ? book.pct : -1 } })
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
