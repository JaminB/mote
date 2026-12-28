// The music after a reload: the song that was in the dock, its order, the queue. One localStorage key of its own,
// beside the library and never in it: not synced, not exported, and the first thing dropped when storage is full.
// Pure but for the storage it is given; app.js draws the song that came back, and nothing is fetched before play.
//
// Stored: { v: 1, r: [info-hashes], c: ctx, s: seed, f: first, a: at, n: now, b: back, x: ahead, p: picks, m, e, q: queue }.
// A song is [place in r, file index], with a 1 behind it when it came from the queue, or 0 and n when its id is "hash:idx#n"
// (a list that holds a file more than once). The place in the song is not here:
// the library has it. `heard` would be a line for every song of a large library, so only what differs from "all up to `at`"
// is stored: m, songs before it not heard; e, songs after it heard already. Without order or queue there is no key.
import { BACK_MAX, QUEUE_MAX, settled } from './playorder.js'

export const NOW_KEY = 'mote:now'
export const NOW_MAX = 64 * 1024 // characters
const LISTED = 500 // picks, m and e: at most so many each
const QUEUED = QUEUE_MAX + BACK_MAX // songs gone back from return to a full queue
const VERSION = 1

const HASH = /^[0-9a-f]{40}$/
const index = i => Number.isInteger(i) && i >= 0 && i < 1e6
const named = id => { const [, h, i, n] = /^(.+):(\d+)(?:#(\d+))?$/.exec(id); return { id, h, i: +i, n: n && +n } }

/** Which songs of the pass do not fit "heard up to `at`". pass: playorder.js passOf with shuffle on, null without. */
function oddOnes (order, pass) {
  const at = pass ? pass.findIndex(s => s.id === order.at.id) : -1
  if (at < 0) return { m: [], e: [] }
  const heard = new Set(order.heard)
  return { m: pass.slice(0, at).filter(s => !heard.has(s.id)), e: pass.slice(at + 1).filter(s => heard.has(s.id)) }
}

/**
 * -> the text to store, '' when there is nothing to keep, null when it is larger than it may be. facts(): { pass: as above,
 * picks: those of the order's picks that are of an album held more than once }, asked only here. Too large, it goes
 * without m, e and picks first: a song may then come twice in what is left of the pass.
 */
export function pack ({ order, queue }, facts = () => ({})) {
  if (!order && !queue.length) return ''
  if (order) order = settled(order) // a song that never came is not the one to come back to
  const { pass = null, picks = [] } = order ? facts() : {}
  const write = full => {
    const r = []; const places = new Map()
    const ref = s => {
      if (!places.has(s.h)) { places.set(s.h, r.length); r.push(s.h) }
      if (s.q) return [places.get(s.h), s.i, 1]
      const { n } = named(s.id)
      return n == null ? [places.get(s.h), s.i] : [places.get(s.h), s.i, 0, n]
    }
    const out = { v: VERSION, r, q: queue.map(ref) }
    if (order) {
      const odd = full ? oddOnes(order, pass) : { m: [], e: [] }
      Object.assign(out, { c: order.ctx, s: order.seed, f: ref(named(order.first)), a: ref(order.at), n: ref(order.now), b: order.back.map(ref), x: order.ahead.map(ref) })
      out.p = full ? picks.slice(0, LISTED).map(id => ref(named(id))) : []
      out.m = odd.m.slice(0, LISTED).map(ref); out.e = odd.e.slice(0, LISTED).map(ref)
    }
    return JSON.stringify(out)
  }
  let text = write(true)
  if (text.length > NOW_MAX) text = write(false)
  return text.length > NOW_MAX ? null : text
}

/**
 * -> { order, queue, odd } | null: anything that is not exactly what pack writes is dropped whole. newId(): an id for a
 * queued song. order.heard is still empty: hearAgain fills it from odd, once the songs can be listed. order.picks holds
 * what was stored: shelves.js picksOf names the other albums' again.
 */
export function unpack (text, newId) {
  if (typeof text !== 'string' || text.length > NOW_MAX) return null
  let d
  try { d = JSON.parse(text) } catch { return null }
  if (d?.v !== VERSION || !Array.isArray(d.r) || !d.r.every(h => typeof h === 'string' && HASH.test(h))) return null
  let ok = true
  const song = (x, queued = false) => {
    if (!Array.isArray(x) || !index(x[0]) || !d.r[x[0]] || !index(x[1]) || (x[3] !== undefined && !index(x[3]))) { ok = false; return null }
    const s = { h: d.r[x[0]], i: x[1] }
    return queued && x[2] === 1 ? { id: newId(), ...s, q: true } : { id: s.h + ':' + s.i + (x[3] === undefined ? '' : '#' + x[3]), ...s }
  }
  const list = (x, max, queued) => {
    if (!Array.isArray(x) || x.length > max) { ok = false; return [] }
    return x.map(y => song(y, queued))
  }
  const queue = list(d.q, QUEUED, true)
  if (queue.some(s => !s?.q)) return null
  if (d.c === undefined) return ok && queue.length ? { order: null, queue, odd: null } : null
  const [first, at, now] = [song(d.f), song(d.a), song(d.n, true)]
  const order = { ctx: d.c, picks: list(d.p, LISTED).map(s => s?.id), seed: d.s, first: first?.id, heard: [], at, now, back: list(d.b, BACK_MAX, true), ahead: list(d.x, BACK_MAX, true) }
  const odd = { m: list(d.m, LISTED).map(s => s?.id), e: list(d.e, LISTED).map(s => s?.id) }
  if (!ok || typeof d.c !== 'string' || !Number.isInteger(d.s) || d.s < 0 || d.s > 0xffffffff) return null
  return { order, queue, odd }
}

/** The order with what its pass had played. pass: as for pack, of the songs as they are now. */
export function hearAgain (order, odd, pass) {
  const at = pass ? pass.findIndex(s => s.id === order.at.id) : -1
  const missed = new Set(odd.m)
  const before = at < 0 ? [] : pass.slice(0, at).map(s => s.id).filter(id => !missed.has(id))
  return { ...order, heard: [...before, order.at.id, ...odd.e] }
}

/**
 * Without the songs of torrents that left the library. gone(h). The song itself gone: no order, the queue stays.
 * The place in the list gone: the last list song heard before it, else the song itself, stands in for it.
 * -> { order, queue }, null when nothing changes.
 */
export function without ({ order, queue }, gone) {
  const stay = list => list.some(s => gone(s.h)) ? list.filter(s => !gone(s.h)) : list
  const was = { order, queue }
  queue = stay(queue)
  if (order?.lost?.id) order = gone(order.lost.h) ? { ...order, lost: true } : gone(order.now.h) ? settled(order) : order
  if (order && gone(order.now.h)) order = null
  else if (order) {
    const back = stay(order.back); const ahead = stay(order.ahead)
    let { at, first } = order
    if (gone(at.h)) {
      const s = back.findLast(x => !x.q) || order.now
      at = { id: s.q ? s.h + ':' + s.i : s.id, h: s.h, i: s.i }
    }
    if (gone(named(first).h)) first = at.id
    if (back !== order.back || ahead !== order.ahead || at !== order.at || first !== order.first) order = { ...order, back, ahead, at, first }
  }
  return order === was.order && queue === was.queue ? null : { order, queue }
}

/** Written by a newer Mote: not read, and not dropped until there is something to write. */
function newer (text) {
  try { return JSON.parse(text)?.v > VERSION } catch { return false }
}

/** The key in this browser. storage: localStorage or a stand-in. Every failure is silent: this is never worth a word. */
export function createKeeper (storage) {
  let last = {} // what the key holds, by identity: an order and a queue are never changed in place
  let off = false
  const drop = () => { try { storage.removeItem(NOW_KEY) } catch { /* no storage */ } }
  return {
    read (newId) {
      let text = null
      try { text = storage.getItem(NOW_KEY) } catch { /* no storage */ }
      if (text == null) return null
      return newer(text) ? { order: null, queue: [], odd: null } : unpack(text, newId)
    },
    /** This is what the key holds already: a tab that only opened writes nothing over another's. */
    seen ({ order, queue }) { last = { order, queue } },
    save ({ order, queue }, facts) {
      if (off || (last.order === order && last.queue === queue)) return
      last = { order, queue }
      const text = pack({ order, queue }, facts)
      if (!text) return drop()
      // what it held is older than what does not fit: better nothing than the wrong song
      try { storage.setItem(NOW_KEY, text) } catch { drop() }
    },
    /** Storage is full and the library needs the room. -> was there anything to give? Nothing is written after that. */
    giveWay () {
      if (off) return false
      off = true
      let had = false
      try { had = storage.getItem(NOW_KEY) != null } catch { /* no storage */ }
      drop()
      return had
    }
  }
}
