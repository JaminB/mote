// Remotes ("pads" in code: "remotes" already means other bridges): the pairing link a Mote page hands a
// phone, and what each side keeps of it.
//
// A pairing is three random values the TV's page makes: its room (16 bytes, one per page install, shared
// by all its remotes), the remote's id (6 bytes) and the remote's key (16 bytes). The link carries them in
// the fragment, so they never reach a server: <site>remote/#p=<room>.<id>.<key>, base64url with dots
// between (base64url has none); with a bridge that is the meeting point, &h=<hint> follows: where to ask it
// (pad-meet.js), which an older remote does not read. The trackers that introduce the two devices see only SHA-1 of the room
// (roomHash), never the room, an id or a key.
//
// A link works once and for CLAIM_MS: the first phone that proves the key within that time claims the
// pairing with its own install id (16 random bytes it never shows anyone), and from then on the TV accepts
// the key only together with that install id. A link that was forwarded, screenshotted or seen over a
// shoulder is dead once used. Removing a remote drops its entry on the TV, and it loses control at once.
//
// Pure apart from crypto.getRandomValues / crypto.subtle (both in browsers and Node). Everything read back
// from storage or a link is a stranger's text and is checked here before anything uses it.
import { b64uEncode, b64uDecode } from './codec.js'
import { SHARED_MAX } from './routes.js'
import { decodeHint } from './pad-meet.js'

export const ROOM_BYTES = 16
export const ID_BYTES = 6
export const KEY_BYTES = 16
export const INST_BYTES = 16
export const MAX_PADS = 4 // remotes one page keeps
export const MAX_TVS = 8 // pages one remote keeps
export const MAX_NAME = 32
export const CLAIM_MS = 10 * 60e3 // how long a pairing link waits for its phone

const b64len = n => Math.ceil(n * 4 / 3)
const B64 = n => `[A-Za-z0-9_-]{${b64len(n)}}`
const re = n => new RegExp(`^${B64(n)}$`)
const CODE = new RegExp(`(?:^|[^A-Za-z0-9_.-])(${B64(ROOM_BYTES)})\\.(${B64(ID_BYTES)})\\.(${B64(KEY_BYTES)})(?![A-Za-z0-9_.-])`)

// One spelling per value: base64url's last character can carry unused bits, which would let two different
// texts name the same room.
function canonical (s, n) {
  try { const b = b64uDecode(s); return b.length === n && b64uEncode(b) === s } catch { return false }
}
const is = n => { const rx = re(n); return s => typeof s === 'string' && rx.test(s) && canonical(s, n) }
export const isRoom = is(ROOM_BYTES)
export const isId = is(ID_BYTES)
export const isKey = is(KEY_BYTES)
export const isInst = is(INST_BYTES)

const defaultFill = a => crypto.getRandomValues(a)
const rand = (n, fill) => b64uEncode(fill(new Uint8Array(n)))

/** A new room for this page. */
export const newRoom = (fill = defaultFill) => rand(ROOM_BYTES, fill)
/** A new remote: { id, key }. */
export const newPad = (fill = defaultFill) => ({ id: rand(ID_BYTES, fill), key: rand(KEY_BYTES, fill) })
/** A new install id for a phone. */
export const newInst = (fill = defaultFill) => rand(INST_BYTES, fill)

/** The pairing link. base: the remote app's address (…/remote/), without a fragment. */
export const pairLink = (base, { room, id, key, h }) => `${String(base).replace(/#.*$/, '')}#p=${room}.${id}.${key}${h ? '&h=' + h : ''}`

/** A pairing link (full link, bare #p=… or the bare code), also inside surrounding text -> { room, id, key, h? }, or null. A hint that does not hold is left out. */
export function parsePair (text) {
  text = String(text ?? '').slice(0, SHARED_MAX)
  const at = text.indexOf('#p=')
  const m = CODE.exec(at >= 0 ? ' ' + text.slice(at + 3) : text)
  if (!m || !isRoom(m[1]) || !isId(m[2]) || !isKey(m[3])) return null
  const h = /^&h=([A-Za-z0-9_-]+)/.exec((at >= 0 ? ' ' + text.slice(at + 3) : text).slice(m.index + m[0].length))?.[1]
  return { room: m[1], id: m[2], key: m[3], ...(decodeHint(h) && { h }) }
}

/** Where the remote app lives, from the Mote page's own address (…/mote/ or …/mote/index.html). */
export const remoteBase = base => String(base).replace(/[?#].*$/, '').replace(/[^/]*$/, '') + 'remote/'

/** The info-hash the trackers see: SHA-1 of the room, 20 bytes. */
export async function roomHash (room) {
  const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode('mote-remote:' + room))
  return new Uint8Array(d)
}

/** A text as shown: one line, trimmed, at most `max` characters; '' when nothing is left. */
export function cleanLine (s, max) {
  // controls, line and paragraph separators, and the bidi overrides that could turn a name around
  // eslint-disable-next-line no-control-regex
  const one = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()
  return [...one].slice(0, max).join('').trim()
}

/** A name as shown and stored: one line, trimmed, at most MAX_NAME characters; '' when nothing is left. */
export const cleanName = s => cleanLine(s, MAX_NAME)

/** The remote's two ways to move: 'pad' (a touchpad: swipe, tap) and 'ring' (five buttons). */
export const SURFACES = new Set(['pad', 'ring'])
/** Which one a phone's record uses: a record from before there was a choice had the ring. */
export const surfOf = rec => SURFACES.has(rec?.surf) ? rec.surf : 'ring'

const time = t => Number.isFinite(t) && t >= 0 && t < 1e14 ? Math.floor(t) : 0

/**
 * The TV page's record (localStorage `mote:pads`): { v: 1, room, pads: [{ id, key, name, added, seen,
 * inst, renamed? }] }; inst is '' until a phone claimed the link; renamed: the owner named it here. Malformed entries are dropped one by one; a bad
 * room makes the whole record null (start over with a new room).
 */
export function checkHost (raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1 || !isRoom(raw.room)) return null
  const pads = []
  for (const p of Array.isArray(raw.pads) ? raw.pads.slice(0, 64) : []) {
    if (!p || !isId(p.id) || !isKey(p.key) || pads.some(q => q.id === p.id)) continue
    const inst = isInst(p.inst) ? p.inst : ''
    pads.push({ id: p.id, key: p.key, name: cleanName(p.name), added: time(p.added), seen: time(p.seen), inst, ...(p.renamed === true && { renamed: true }) })
    if (pads.length === MAX_PADS) break
  }
  return { v: 1, room: raw.room, pads }
}

/** A new TV record. */
export const newHost = (fill = defaultFill) => ({ v: 1, room: newRoom(fill), pads: [] })

/** The TV record with one more, unclaimed remote. Full: null (the owner removes one first). */
export function addPad (rec, pad, now) {
  const r = checkHost(rec)
  if (!r || r.pads.length >= MAX_PADS) return null
  return { ...r, pads: [...r.pads, { id: pad.id, key: pad.key, name: '', added: time(now), seen: 0, inst: '' }] }
}

/** The TV record without remote `id`. */
export const dropPad = (rec, id) => { const r = checkHost(rec); return r && { ...r, pads: r.pads.filter(p => p.id !== id) } }

/** Links that were never used and have run out are dropped. */
export const sweepPads = (rec, now) => {
  const r = checkHost(rec)
  return r && { ...r, pads: r.pads.filter(p => p.inst || now - p.added < CLAIM_MS) }
}

/**
 * May a phone with install id `inst` use remote `id`? -> 'ok' | 'claim' (first use: the TV binds it) |
 * 'gone' (no such remote: removed, or never here) | 'used' (claimed by another phone, or the link ran out).
 */
export function admit (rec, id, inst, now) {
  const p = checkHost(rec)?.pads.find(q => q.id === id)
  if (!p) return 'gone'
  if (p.inst) return p.inst === inst ? 'ok' : 'used'
  return now - p.added < CLAIM_MS && isInst(inst) ? 'claim' : 'used'
}

/**
 * The TV record after remote `id` connected from phone `inst` under `name`. A first use binds the install
 * id, and drops an older pairing of the same phone (pairing it again replaces it, never a second row).
 * The phone's name is taken until the owner renames the remote here; from then on the owner's stays.
 */
export function seenPad (rec, id, inst, name, now) {
  const r = checkHost(rec)
  if (!r || !isInst(inst)) return r
  return {
    ...r,
    pads: r.pads.filter(p => p.id === id || p.inst !== inst)
      .map(p => p.id === id ? { ...p, inst, name: (!p.renamed && cleanName(name)) || p.name, seen: time(now) } : p)
  }
}

/** The TV record with remote `id` renamed by the owner; a name cleared gives the phone's own back at its next visit. */
export function renamePad (rec, id, name) {
  const r = checkHost(rec)
  const n = cleanName(name)
  const named = p => { const q = { ...p, name: n, renamed: true }; if (!n) delete q.renamed; return q }
  return r && { ...r, pads: r.pads.map(p => p.id === id ? named(p) : p) }
}

/**
 * The phone's record (localStorage `mote:pad`): { v: 1, inst, name, buzz, surf?, tvs: [{ room, id, key, name, used, h?, was? }] },
 * h: where that Mote's bridge says the phone's address (pad-meet.js); was: the pairing with the same Mote that this one
 * replaced, { id, key, name, used, h? }, kept until this one has connected (withoutAdded),
 * the most recently used first; buzz: vibrate on presses (on unless turned off); surf: 'pad' or 'ring' (surfOf).
 * A new install starts with the touchpad; a record from before surf existed loads as it was (no surf: the
 * ring it had). A missing or bad install id gets a new one (fill), so a phone always has one.
 */
const pairing = t => ({ id: t.id, key: t.key, name: cleanName(t.name), used: time(t.used), ...(decodeHint(t.h) && { h: t.h }) })
export function checkPhone (raw, fill = defaultFill) {
  const ok = !!raw && typeof raw === 'object' && raw.v === 1
  const tvs = []
  for (const t of ok && Array.isArray(raw.tvs) ? raw.tvs.slice(0, 64) : []) {
    if (!t || !isRoom(t.room) || !isId(t.id) || !isKey(t.key) || tvs.some(q => q.room === t.room)) continue
    tvs.push({ room: t.room, ...pairing(t), ...(isId(t.was?.id) && isKey(t.was.key) && { was: pairing(t.was) }) })
    if (tvs.length === MAX_TVS) break
  }
  const surf = !ok ? 'pad' : SURFACES.has(raw.surf) ? raw.surf : null
  return { v: 1, inst: ok && isInst(raw.inst) ? raw.inst : newInst(fill), name: ok ? cleanName(raw.name) : '', buzz: !ok || raw.buzz !== false, ...(surf && { surf }), tvs }
}

/**
 * The stored text of that record -> the record, or null when it cannot be read (nothing stored is a new record). The one
 * rule for the remote and the page around it. A damaged install id takes no pairing with it: the Motes stay listed under
 * a new one (they ask to be paired again, admit), and only without any of them is there nothing to read.
 */
export function readPhone (text) {
  let raw
  try { raw = JSON.parse(text ?? 'null') } catch { return null }
  const rec = checkPhone(raw)
  return raw === null || (raw.v === 1 && (isInst(raw.inst) || rec.tvs.length > 0)) ? rec : null
}

/**
 * A pairing added to the phone's record: a link for a room it already has replaces that entry (a new
 * pairing from the same page), and it goes first. Full: the least recently used one makes room.
 */
export function addTv (rec, pair, now) {
  const r = checkPhone(rec)
  const old = r.tvs.find(t => t.room === pair.room)
  // one that never connected (no name yet) is nothing to go back to, but what it replaced is
  const was = old?.was || (old?.name ? pairing(old) : null)
  const entry = { room: pair.room, id: pair.id, key: pair.key, name: old?.name ?? '', used: time(now), ...(decodeHint(pair.h) && { h: pair.h }), ...(was && { was }) }
  const rest = r.tvs.filter(t => t.room !== pair.room).sort((a, b) => b.used - a.used)
  return { ...r, tvs: [entry, ...rest].slice(0, MAX_TVS) }
}

/** The phone's record after a page connected: its name as it gave it, and first in the list. */
export function usedTv (rec, room, name, now) {
  const r = checkPhone(rec)
  const t = r.tvs.find(x => x.room === room)
  if (!t) return r
  // it works: what it replaced (was) is gone for good
  return { ...r, tvs: [{ room, ...pairing(t), name: cleanName(name) || t.name, used: time(now) }, ...r.tvs.filter(x => x !== t)] }
}

/** The phone's record after the page of `room` said where its bridge answers now; '' forgets it. */
export function hintTv (rec, room, h) {
  const r = checkPhone(rec)
  return {
    ...r,
    tvs: r.tvs.map(t => {
      if (t.room !== room) return t
      const n = { ...t, h }
      if (!decodeHint(h)) delete n.h
      return n
    })
  }
}

/**
 * Taking a new pairing back. addedTv(before, after, pair) says what addTv did: which pairings it pushed out (the one it
 * replaced is in the entry, so that windows pairing with the same Mote share it). withoutAdded(rec, was) undoes only that, on the record as it is now: what another
 * window paired, renamed or forgot meanwhile stays, and so does a pairing with the same Mote made there since.
 */
export function addedTv (before, after, pair) {
  const kept = new Set(checkPhone(after).tvs.map(t => t.room))
  return { room: pair.room, id: pair.id, back: checkPhone(before).tvs.filter(t => t.room !== pair.room && !kept.has(t.room)) }
}
export function withoutAdded (rec, was) {
  const r = checkPhone(rec)
  const t = r.tvs.find(t => t.room === was.room && t.id === was.id)
  if (!t) return r
  const rest = r.tvs.filter(t => t.room !== was.room)
  const back = [...(t.was ? [{ room: t.room, ...t.was }] : []), ...was.back.filter(t => !rest.some(x => x.room === t.room))].slice(0, MAX_TVS - rest.length)
  return { ...r, tvs: [...rest, ...back].sort((a, b) => b.used - a.used) }
}

/** The phone's record without the page of `room`. */
export const forgetTv = (rec, room) => { const r = checkPhone(rec); return { ...r, tvs: r.tvs.filter(t => t.room !== room) } }
