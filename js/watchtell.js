// Tells the bridge which files were watched to the end (PUT /t/{hash}/watched, bridge/API.md): there the bridge keeps
// its own record, so that a full cache can make room by what was watched. So it hears less than the library marks:
// that a file is watched only when this page played at least half of it, or the owner marked it by hand. And that one
// is NOT watched after all it must hear, or it might clear what he wants again: such a word is kept in this browser
// until the bridge has taken it (or has no such file), and said again with each connection. A `true` that is lost only
// keeps a file, so it is not said twice.
// Pure but for the storage it is given; bridge.js sends, and asks first whether the bridge takes it.

export const MAX_FILES = 5000 // store/watched.rs: the bridge refuses more in one request
export const MAX_KEPT = 20000 // files whose "not watched" waits here; what was kept first stays
export const AGAIN_MS = 30000 // after one that failed though the bridge is there
const PLAYS = 50 // files whose play is remembered in this page
const FASTEST = 3.2 // the players go up to 3 times as fast; more in the time that passed is a jump
const STEP_S = 6 // places are saved about every 5 s; a longer pause between two is no longer play
const KEY = 'mote:unwatched'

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

/** The `false` words the bridge has not taken: { hash: [idx, …] } in this browser's storage, read anew each time, for other tabs write it too. */
function waiting (storage) {
  const read = () => {
    const out = new Map()
    try {
      for (const [h, files] of Object.entries(JSON.parse(storage.getItem(KEY) || '{}'))) {
        const ok = /^[0-9a-f]{40}$/.test(h) && Array.isArray(files) ? files.filter(i => Number.isInteger(i) && i >= 0) : []
        if (ok.length) out.set(h, new Set(ok))
      }
    } catch { /* unreadable: none */ }
    return out
  }
  const change = edit => {
    const all = read()
    edit(all)
    try {
      const o = {}
      for (const [h, files] of all) if (files.size) o[h] = [...files]
      if (Object.keys(o).length) storage.setItem(KEY, JSON.stringify(o)); else storage.removeItem(KEY)
    } catch { /* no room: it is still said once */ }
  }
  return {
    all: read,
    keep: (h, idx) => change(all => {
      if ([...all.values()].reduce((n, s) => n + s.size, 0) >= MAX_KEPT) return
      all.set(h, (all.get(h) || new Set()).add(idx))
    }),
    drop: (h, files) => change(all => { for (const i of files) all.get(h)?.delete(i) })
  }
}

/**
 * send(hash, files, watched) -> a promise of true (taken, or no such file there), null (no bridge that takes it now)
 * or false (it failed). paired(): is there a bridge at all? One that never was has nothing to be told.
 */
export function watchTeller ({ send, storage, paired = () => true, now = Date.now, later = (fn, ms) => setTimeout(fn, ms) }) {
  const wait = waiting(storage)
  const plays = new Map() // hash:idx -> { t, at, ranges, said }
  let due = new Map() // hash -> Map(idx -> on)
  let busy = false
  let timer = null

  async function pump () {
    busy = true
    await null // what one press marks (a whole show) goes together
    while (due.size) {
      const all = due
      due = new Map()
      for (const [hash, files] of all) {
        for (const on of [false, true]) {
          const list = [...files].filter(f => f[1] === on).map(f => f[0]).sort((a, b) => a - b)
          for (let i = 0; i < list.length; i += MAX_FILES) {
            const some = list.slice(i, i + MAX_FILES)
            const got = await Promise.resolve(send(hash, some, on)).catch(() => false)
            if (on) continue
            // one said again meanwhile waits for its own answer
            if (got) wait.drop(hash, some.filter(i => due.get(hash)?.get(i) !== false))
            else if (got === false && !timer) timer = later(() => { timer = null; again() }, AGAIN_MS)
          }
        }
      }
    }
    busy = false
  }
  function say (hash, idx, on) {
    if (!paired()) return
    if (on) wait.drop(hash, [idx]); else wait.keep(hash, idx)
    if (!due.has(hash)) due.set(hash, new Map())
    due.get(hash).set(idx, on)
    if (!busy) pump()
  }
  /** With each connection: what the bridge has not taken yet. A newer word that is about to go stays. */
  function again () {
    for (const [hash, files] of wait.all()) {
      if (!due.has(hash)) due.set(hash, new Map())
      const to = due.get(hash)
      for (const i of files) if (!to.has(i)) to.set(i, false)
    }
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
      const step = t - p.t
      if (p.t != null && step > 0 && step <= Math.min((now() - p.at) / 1000, STEP_S) * FASTEST) p.ranges = addRange(p.ranges, p.t, t)
      p.t = t; p.at = now()
      if (replay) say(hash, idx, false)
      if (!over) p.said = false
      else if (!p.said && d > 0 && played(p.ranges) >= d / 2) { p.said = true; say(hash, idx, true) }
    }
  }
}
