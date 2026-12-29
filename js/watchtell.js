// Tells the bridge which files were watched to the end (PUT /t/{hash}/watched, bridge/API.md): there the bridge keeps
// its own record, so that a full cache can make room by what was watched. So it hears less than the library marks:
// that a file is watched only when this page played at least half of it, or the owner marked it by hand. And that one
// is NOT watched after all it must hear, or it might clear what he wants again: such a word is kept in this browser
// until the bridge it was meant for has taken it (or has no such file), and said again with each connection to that
// one. No other bridge gets it or ends it. A `true` that is lost only keeps a file, so it is not said twice.
// Pure but for the storage it is given; bridge.js (`marks`) sends, and knows which bridge this is.

export const MAX_FILES = 5000 // store/watched.rs: the bridge refuses more in one request
export const MAX_KEPT = 20000 // files whose "not watched" waits here
export const MAX_BRIDGES = 16 // bridges remembered; the one not seen for the longest time goes first
export const AGAIN_MS = 30000 // after one that failed though the bridge is there
const PLAYS = 50 // files whose play is remembered in this page
const STEP_S = 6 // places are saved about every 5 s; a longer pause between two is no longer play
const LOOSE = 1.1 // how much further than the clock says a step may go, and
const LOOSE_S = 0.5 // so many seconds more
const KEY = 'mote:unwatched'

/** Tells pairings of this browser apart (FNV-1a, 32 bits): far too short to say anything of the token. */
export function sumOf (text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * Has the bridge taken the word, or has it no such file? A 404 counts only in its store's own words: one without them
 * may be another bridge on that port, or this one refusing a token that is no longer its own.
 */
export const tookIt = (status, body) => (status >= 200 && status < 300) || (status === 404 && /^(unknown torrent|no such file)$/.test(body.trim()))

/** What was played of one file, as [from, to] in seconds, in order and never overlapping. */
export function addRange (list, a, b) {
  const out = []
  for (const r of list) {
    if (r[1] < a || r[0] > b) out.push(r)
    else { a = Math.min(a, r[0]); b = Math.max(b, r[1]) }
  }
  out.push([a, b])
  return out.sort((x, y) => x[0] - y[0])
}
const played = list => list.reduce((n, r) => n + r[1] - r[0], 0)

const count = b => Object.values(b.files).reduce((n, f) => n + f.length, 0)

/**
 * The `false` words no bridge has taken yet, in this browser's storage, read anew each time, for other tabs write it too:
 * { id: { of, seen, files: { hash: [idx, …] } } }. id: the bridge's marks; '?' + of: the bridge of that pairing, whose id
 * nobody knew yet. What the storage does not take is kept in this page, and put together with what other tabs wrote since:
 * one `false` too many is harmless, one that is lost is not.
 */
function waiting (storage, now) {
  let here = null
  let was = null // what the storage held when it did not take `here`
  const text = () => { try { return storage.getItem(KEY) || '{}' } catch { return '{}' } }
  const read = () => {
    const raw = text()
    if (!here) return parse(raw)
    if (raw === was) return here
    was = raw
    for (const [id, b] of Object.entries(parse(raw))) {
      const mine = here[id] ||= { of: b.of, seen: 0, files: {} }
      if (b.seen >= mine.seen) Object.assign(mine, { of: b.of, seen: b.seen })
      for (const [h, list] of Object.entries(b.files)) mine.files[h] = [...new Set([...(mine.files[h] || []), ...list])]
    }
    return here
  }
  const parse = raw => {
    const out = {}
    try {
      for (const [id, b] of Object.entries(JSON.parse(raw))) {
        if (!/^([0-9a-f]{32}|\?\w+)$/.test(id) || typeof b?.of !== 'string') continue
        const files = {}
        for (const [h, list] of Object.entries(b.files || {})) {
          const ok = /^[0-9a-f]{40}$/.test(h) && Array.isArray(list) ? list.filter(i => Number.isInteger(i) && i >= 0) : []
          if (ok.length) files[h] = [...new Set(ok)]
        }
        out[id] = { of: b.of, seen: Number.isFinite(b.seen) ? b.seen : 0, files }
      }
    } catch { /* unreadable: none */ }
    return out
  }
  const write = all => {
    try {
      if (Object.keys(all).length) storage.setItem(KEY, JSON.stringify(all)); else storage.removeItem(KEY)
      here = null
    } catch { here = all; was = text() }
  }
  const oldest = (all, but) => Object.keys(all).filter(id => id !== but).sort((a, b) => all[a].seen - all[b].seen)[0]
  const put = (all, id, of) => {
    all[id] ||= { of, seen: 0, files: {} }
    Object.assign(all[id], { of, seen: now() })
    while (Object.keys(all).length > MAX_BRIDGES) delete all[oldest(all, id)]
    return all[id]
  }
  const add = (all, id, hash, idx) => {
    const list = all[id].files[hash] ||= []
    if (list.includes(idx)) return
    while (Object.values(all).reduce((n, b) => n + count(b), 0) >= MAX_KEPT) {
      const old = oldest(all, id)
      if (!old) { if (!list.length) delete all[id].files[hash]; return } // all of one bridge: what was kept first stays
      delete all[old]
    }
    list.push(idx)
  }
  return {
    /** The bridge a word is meant for while none is connected that is known: the last one of this pairing. */
    last: of => {
      const all = read()
      const mine = Object.keys(all).filter(id => id[0] !== '?' && all[id].of === of)
      return mine.sort((a, b) => all[b].seen - all[a].seen)[0] ?? '?' + of
    },
    files: id => read()[id]?.files ?? {},
    /** This bridge is connected: what waited for "the bridge of this pairing" is meant for it. */
    met (id, of) {
      const all = read()
      const lost = all['?' + of]
      delete all['?' + of]
      if (id) {
        put(all, id, of)
        for (const [h, list] of Object.entries(lost?.files ?? {})) for (const i of list) add(all, id, h, i)
      }
      write(all)
    },
    keep (id, of, hash, idx) { const all = read(); put(all, id, of); add(all, id, hash, idx); write(all) },
    drop (id, hash, files) {
      const all = read()
      const b = all[id]
      if (!b?.files[hash]) return
      const gone = new Set(files)
      b.files[hash] = b.files[hash].filter(i => !gone.has(i))
      if (!b.files[hash].length) delete b.files[hash]
      write(all)
    }
  }
}

/**
 * bridge: `marks` of bridge.js. rate(hash, idx): how fast that file plays now.
 */
export function watchTeller ({ bridge, storage, rate = () => 1, now = Date.now, later = (fn, ms) => setTimeout(fn, ms) }) {
  const wait = waiting(storage, now)
  const plays = new Map() // hash:idx -> { t, at, ranges, said }
  let due = new Map() // hash -> Map(idx -> { on, id }), id: the bridge it is meant for
  let busy = false
  let timer = null

  const put = (hash, idx, on, id) => {
    if (!due.has(hash)) due.set(hash, new Map())
    due.get(hash).set(idx, { on, id })
  }
  // while it is gone nothing is asked: the next connection says it
  const retry = () => { timer ??= later(() => { timer = null; if (bridge.alive()) again() }, AGAIN_MS) }
  async function send (id, of, all) {
    const mine = w => w.id === id || w.id === '?' + of
    for (const [hash, files] of all) {
      for (const on of [false, true]) {
        const list = [...files].filter(([, w]) => w.on === on && mine(w)).map(f => f[0]).sort((a, b) => a - b)
        for (let i = 0; i < list.length; i += MAX_FILES) {
          const some = list.slice(i, i + MAX_FILES)
          const got = await Promise.resolve(bridge.tell(id, hash, some, on)).catch(() => false)
          if (on) continue
          // one said again meanwhile waits for its own answer
          if (got) wait.drop(id, hash, some.filter(i => due.get(hash)?.get(i)?.on !== false))
          else retry()
        }
      }
    }
  }
  async function pump () {
    busy = true
    await null // what one press marks (a whole show) goes together
    while (due.size) {
      const id = await Promise.resolve(bridge.ask()).catch(() => false)
      const of = bridge.of()
      const all = due
      due = new Map()
      if (id === false) retry()
      if (id === false || id === undefined || !of) continue // what must not be lost is kept, and said with the next connection
      wait.met(id, of) // one without marks has nothing to take back
      if (id) await send(id, of, all)
    }
    busy = false
  }
  function say (hash, idx, on) {
    const of = bridge.of()
    let id = bridge.now()
    if (!of || id === null) return // no bridge, or one that keeps no marks
    id ??= wait.last(of)
    if (on) wait.drop(id, hash, [idx]); else wait.keep(id, of, hash, idx)
    put(hash, idx, on, id)
    if (!busy) pump()
  }
  /** With each connection: what this bridge has not taken yet. A newer word that is about to go stays. */
  async function again () {
    const id = await Promise.resolve(bridge.ask()).catch(() => false)
    const of = bridge.of()
    if (id === false) return retry()
    if (id === undefined || !of) return
    wait.met(id, of)
    if (!id) return
    for (const [hash, files] of Object.entries(wait.files(id))) for (const i of files) if (!due.get(hash)?.has(i)) put(hash, i, false, id)
    if (due.size && !busy) pump()
  }

  return {
    again,
    /** By the owner's hand. */
    marked: (hash, idx, on) => say(hash, +idx, !!on),
    /** A player is at `t` of `d` seconds. over: the library counts it as watched; replay: it was, and now it is not at its end. */
    playing (hash, idx, { t, d, over, replay }) {
      idx = +idx
      const k = hash + ':' + idx
      const p = plays.get(k) || { t: null, at: 0, ranges: [], said: false }
      plays.delete(k); plays.set(k, p)
      if (plays.size > PLAYS) plays.delete(plays.keys().next().value)
      if (!over && (p.said || replay) && t < d / 2) p.ranges = [] // from before its middle it is a new play (watched.rs)
      // played, not skipped: it went no further than the clock and the speed allow
      const step = t - p.t
      const may = Math.min((now() - p.at) / 1000, STEP_S) * (rate(hash, idx) || 1) * LOOSE + LOOSE_S
      if (p.t != null && step > 0 && step <= may) p.ranges = addRange(p.ranges, p.t, t)
      p.t = t; p.at = now()
      if (replay) say(hash, idx, false)
      if (!over) p.said = false
      else if (!p.said && d > 0 && played(p.ranges) >= d / 2) { p.said = true; say(hash, idx, true) }
    }
  }
}
