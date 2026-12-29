// Stream health, page side: the bridge returns FACTS (counts it read from public trackers, what this
// connection has managed, what this bridge itself measured) and this module turns them into a 0-100
// score. Pure: no DOM, no network, no timers of its own. Every number the bridge sends is untrusted and
// goes through checkFacts() before anything else sees it.

// The swarm's part is one logistic curve, fitted by leave-one-out against "the swarm delivered the file's rate" on
// 100 torrents streamed from real swarms (2026-12-25): A + B log2(1 + seeders) - C log2(need / NEED0). The data could
// not tell C from 0 (needs of 4-760 KiB/s, unrelated to the outcome); it is held at a quarter of B so a bigger need
// never reads better, at a cost of 0.001 in Brier score. Leechers carried no weight there; with no seeders they get
// a floor (CAP_NOSEEDS: 4 of 15 delivered, 3 streamed). Peers found on the DHT when no tracker knew the torrent
// delivered 2 of 17: CAP_DHT, whatever their number. One tracker alone can lie: CAP_ONE stays under the well line.
// The bridge's own measurement of a torrent it played (`own`) is blended in at OBS_W, but never lifts a torrent that
// nobody shares now (nobody, no seeds, the DHT only) above what those facts give.
export const K = {
  A: -2.0, B: 0.89, C: 0.22, NEED0: 1024 * 1024, FEW: 10,
  OBS_W: 0.5, OBS_FRESH: 7 * 86400, OBS_MIN_SECS: 60, RHO0_OBS: 0.8,
  CAP_ONE: 70, CAP_MANY: 97, CAP_DHT: 12, CAP_NOSEEDS: 24, CAP_LIMIT: 20,
  LIMIT_FRAC: 0.9, LINE_FACTOR: 1.5, PIECE_SLOW: 4 << 20, HEAVY: 1024 * 1024, SHOW_MIN: 25,
  NEED_VIDEO_SECS: 5400, NEED_EPISODE_SECS: 2700, NEED_AUDIO: 40 * 1024, NEED_AUDIO_MIN: 4 * 1024,
  NEED_DEFAULT: 1024 * 1024, NEED_MIN: 150 * 1024, NEED_MAX: 12 << 20
}
export const BANDS = [[75, 'well'], [50, 'should'], [25, 'buffer'], [1, 'unlikely'], [0, 'nobody']]

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
export const bandOf = score => BANDS.find(([min]) => score >= min)[1]

/* ------------------------------------------------------------------- score */

/** Bytes per second a file needs to play: from its size and length, or a default for its kind. */
export function needFor ({ kind, size, dur, episode } = {}) {
  const ok = n => typeof n === 'number' && n > 0 && isFinite(n)
  if (kind === 'audio') return ok(size) && ok(dur) ? clamp(size / dur, K.NEED_AUDIO_MIN, K.NEED_MAX) : K.NEED_AUDIO
  if (!ok(size)) return K.NEED_DEFAULT
  return clamp(size / (ok(dur) ? dur : episode ? K.NEED_EPISODE_SECS : K.NEED_VIDEO_SECS), K.NEED_MIN, K.NEED_MAX)
}

/**
 * f: one torrent's facts (checkFacts), me: this connection's (checkFacts), need: bytes/s.
 * -> { score, band, reasons[] } | { score: null, state }
 */
export function score (f, me, need) {
  me = me || {}
  if (!(need > 0 && isFinite(need))) need = K.NEED_DEFAULT // never a TypeError or a "nobody" from a bad need
  const own = f.own && f.own.secs >= K.OBS_MIN_SECS && f.own.age < K.OBS_FRESH ? f.own : null
  if (f.state === 'private' && !own) return { score: null, state: 'private' }
  const reasons = []
  // n: trackers that report anyone for this hash (BEP 15 answers zeros for a hash a tracker does not know);
  // f.s present: some tracker answered for it (the bridge sends s, l and n only then), so zeros are real zeros
  const n = f.n || 0
  const S = f.s || 0
  // the curve is never asked past the largest need a file is given, so one seeder always reads above the DHT's 12
  const z = K.A + K.B * Math.log2(1 + S) - K.C * Math.log2(Math.min(need, K.NEED_MAX) / K.NEED0)
  let swarm = null
  let cap = null // what the current facts allow at most: an old measurement never lifts a torrent nobody shares now
  if (S + (f.l || 0) > 0) {
    // how many trackers vouch for the seeders: those reporting seeders (ns) when the bridge says, else those reporting anyone
    const vouch = S > 0 && f.ns != null ? f.ns : n
    swarm = Math.min(100 / (1 + Math.exp(-z)), vouch >= 2 ? K.CAP_MANY : K.CAP_ONE)
    if (vouch === 1) reasons.push('one')
    if (S === 0) {
      swarm = Math.min(swarm, K.CAP_NOSEEDS)
      if (f.dht > 0) swarm = Math.max(swarm, K.CAP_DHT) // people downloading it never read worse than the DHT alone
      cap = swarm; reasons.push('noseeds')
    } else if (S < K.FEW) reasons.push('few')
  } else if (f.dht > 0) { swarm = cap = K.CAP_DHT; reasons.push('dhtonly') } else if (f.s !== undefined) { swarm = cap = 0; reasons.push('nobody') }
  if (swarm != null && f.piece >= K.PIECE_SLOW) reasons.push('slow')
  let obs = null; let w = 0
  if (own) {
    obs = 100 * (1 - Math.exp(-(own.peak / need) / K.RHO0_OBS))
    w = K.OBS_W * (1 - own.age / K.OBS_FRESH)
    reasons.push(obs >= 50 ? 'seen' : 'stalled')
  }
  let x = swarm == null ? obs : obs == null ? swarm : w * obs + (1 - w) * swarm
  if (x == null) return { score: null, state: 'unknown' }
  if (cap != null) x = Math.min(x, cap)
  // the limit the owner set is a fact; the fastest this connection has fetched so far is only a lower bound: a sentence
  if (me.limit && need > K.LIMIT_FRAC * me.limit) { x = Math.min(x, K.CAP_LIMIT); reasons.push('limit') } else if (me.peak && need > K.LINE_FACTOR * me.peak) reasons.push('line')
  if (need >= K.HEAVY && !guessedNeed(need)) reasons.push('heavy') // a guessed need is never stated as fact
  const s = Math.round(clamp(x, 0, 100))
  return { score: s, band: bandOf(s), reasons }
}

/* ------------------------------------------------------------------- words */

// decimal units, as on the bridge page (its download limit is typed in MB/s)
const rate = b => b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB/s' : Math.round(b / 1e3).toLocaleString('en-US') + ' KB/s'

/** One plain sentence for each reason code; ctx is { f, me, need, band } so a number shown is the real one. */
export const REASON_WORDS = {
  nobody: () => 'No one is sharing this right now.',
  noseeds: () => 'No one has the whole thing; only people still downloading it can help.',
  few: ({ f }) => `Only ${f.s} ${f.s === 1 ? 'person has' : 'people have'} the whole thing, so a slow connection among them would be felt.`,
  one: () => 'Only one tracker knew about it, so the count could be off.',
  dhtonly: ({ f }) => `No tracker knew about it. About ${f.dht} ${f.dht === 1 ? 'person' : 'people'} turned up on the peer network instead.`,
  slow: ({ f }) => `Its pieces are big (${Math.round(f.piece / 1048576)} MiB each), so the first seconds can take a while to arrive.`,
  heavy: ({ need, band }) => band === 'well' ? `It needs a lot (${rate(need)}); plenty of people share it.` : `It needs about ${rate(need)} to play, which is a lot.`,
  limit: ({ me, need }) => `It needs about ${rate(need)}, close to or over the ${rate(me.limit)} download limit you set.`,
  line: ({ me, need }) => `It needs about ${rate(need)}, faster than this connection has fetched so far (${rate(me.peak)}).`,
  seen: () => 'This bridge has fetched it fast before.',
  stalled: ({ f }) => `This bridge fetched it at most at ${rate(f.own.peak)} last time.`
}

const BAND_WORDS = { well: 'streams well', should: 'should stream', buffer: 'may buffer', unlikely: 'unlikely to stream', nobody: 'nobody is sharing it' }
export const bandWords = band => BAND_WORDS[band] || ''

/** The aria-label of a glyph or the item line. */
export const label = r => r && r.score != null ? (shown(r.score) != null ? `stream health ${r.score} of 100, ${bandWords(r.band)}` : `stream health: ${bandWords(r.band)}`) : 'stream health unknown'
/** The number the page shows: below SHOW_MIN only the band's words (a forecast that low is no finer than its band). */
export const shown = n => typeof n === 'number' && n >= K.SHOW_MIN ? n : null

/** "just now", "2 min ago", "3 h ago", "2 days ago" from an age in seconds. */
export function ageWords (secs) {
  if (!(secs >= 0)) return ''
  if (secs < 60) return 'just now'
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`
  if (secs < 86400) return `${Math.floor(secs / 3600)} h ago`
  const d = Math.floor(secs / 86400)
  return `${d} ${d === 1 ? 'day' : 'days'} ago`
}

/* ------------------------------------------------------------------- glyph */

const TONE = { well: 'text', should: 'text', buffer: 'warn', unlikely: 'bad', nobody: 'bad' }
const BARS = { well: 4, should: 3, buffer: 2, unlikely: 1, nobody: 0 }

/**
 * What the four-bar glyph shows, as data the UI draws. r: score() or null; opts: { checking, stale }.
 * -> { bars: 0..4 | null, tone: 'text' | 'warn' | 'bad' | null, title, state: 'ok' | 'stale' | 'checking' | 'private' | 'unknown' }
 */
export function glyph (r, { checking = false, stale = false } = {}) {
  if (r && r.score != null) return { bars: BARS[r.band], tone: TONE[r.band], title: bandWords(r.band), state: stale ? 'stale' : 'ok' }
  if (checking) return { bars: null, tone: null, title: 'checking stream health', state: 'checking' }
  if (r && r.state === 'private') return { bars: null, tone: null, title: 'private: not checked', state: 'private' }
  return { bars: null, tone: null, title: '', state: 'unknown' }
}

/**
 * Stable, best first (dir 'asc': worst first); an item with no score last either way. get(item) -> number | null;
 * seeders(item) -> number | null breaks a tie, more first in either direction; then the order given (relevance).
 */
export function sortByHealth (items, get = x => x.health, dir = 'desc', seeders = () => null) {
  const sign = dir === 'asc' ? -1 : 1
  return items.map((x, i) => { const v = get(x); const s = seeders(x); return { x, i, v: typeof v === 'number' ? v : null, s: typeof s === 'number' ? s : -1 } }).sort((a, b) => {
    if ((a.v === null) !== (b.v === null)) return a.v === null ? 1 : -1
    return (a.v === null ? 0 : sign * (b.v - a.v) || b.s - a.s) || a.i - b.i
  }).map(o => o.x)
}

/* -------------------------------------------------------------- capability */

/** The bridge answers /bridge with a `health` object when it can check: asked by what it has, not its version. */
export const takesHealth = info => !!info && typeof info.health === 'object' && info.health !== null

const HASH = /^[0-9a-f]{40}$/
export const isHash = h => typeof h === 'string' && HASH.test(h)
/**
 * item: { hash, bridge, onDisk, own, inLib, asked, net }. Asked about unasked only for a torrent in this library (inLib: a
 * library item is checked whatever trackers it names: the bridge reads its info dict and asks nothing about a private
 * one); an item only another bridge holds never is. asked: a plugin result row the page may check (`badgesRow`).
 * Never in-page mode, never an item that is no torrent (net), never a file complete on disk, never a plugin result that kept the plugin's own trackers (own:
 * it may be a private torrent's, and the bridge cannot tell).
 */
export const checkable = item => !!item && isHash(item.hash) && item.bridge === true && !item.onDisk && !item.own && !item.net && (item.inLib === true || item.asked === true)
/**
 * A plugin's result row gets a glyph: a library item always; any other only when the plugin holds `health` or the
 * user pressed "check health" on that list (allowed), and never a result that kept the plugin's own trackers.
 */
export const badgesRow = (x, inLib = false, allowed = false) => !!x?.hash && (inLib === true || (!x.ownTrackers && allowed === true))
/**
 * A plugin's result list: whether its rows outside the library may be checked (allowed: the plugin holds `health`, or
 * the user pressed "check health" on this list, for this search) and which control its heading shows: 'check' (the
 * press), 'sort' (sort: health) or null (nothing there could be checked, or the setting is off).
 * { on, perm, pressed, rows, inLib(row) } -> { allowed, button }
 */
/** The plugin's grant holds `health` (a granted record: { permissions: [...] }). */
export const holdsHealth = granted => Array.isArray(granted?.permissions) && granted.permissions.includes('health')
/** An item line (stream health on an item's page) only for a hash in this library: never one only another bridge holds. */
export const lineWanted = (h, inLib) => isHash(h) && inLib === true
/** Put the redrawn line in the old one's place, or take the old one away when there is no line any more. */
export const swapLine = (el, next) => next ? el.replaceWith(next) : el.remove()
export function listHealth ({ on, perm, pressed, rows, inLib }) {
  const allowed = perm === true || pressed === true
  const could = !!on && (rows || []).some(x => badgesRow(x, inLib(x), true))
  return { allowed, button: !could ? null : allowed ? 'sort' : 'check' }
}

/* ----------------------------------------------------------- bridge facts */

const STATES = ['fresh', 'stale', 'pending', 'private', 'off']
const MAX_COUNT = 1e7
const int = (v, max = MAX_COUNT) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function ownOf (o) {
  if (!isObj(o)) return null
  const peak = int(o.peak, 1e12); const secs = int(o.secs, 1e9); const age = int(o.age, 1e10)
  return [peak, secs, age].includes(undefined) ? null : { peak, secs, age }
}

/** One torrent's answer, or null when it is not well formed. */
function torrentFacts (o) {
  if (!isObj(o) || !STATES.includes(o.state)) return null
  const out = { state: o.state }
  const counts = o.state === 'fresh' || o.state === 'stale'
  for (const k of ['s', 'l']) { const v = int(o[k]); if (v !== undefined) out[k] = v }
  const n = int(o.n, 1000); if (n !== undefined) out.n = n
  const have = [out.s, out.l, out.n].filter(v => v !== undefined).length
  if (have !== 0 && have !== 3) return null // sharing, downloading and trackers come together, in every state
  if (out.n === 0 && out.s + out.l > 0) return null // n counts the trackers reporting anyone: none, yet someone
  // a: the trackers that answered for it (n of them report anyone); optional, never fewer than n
  if (o.a !== undefined && o.a !== null) { const a = int(o.a, 1000); if (a === undefined || !have || a < out.n) return null; out.a = a }
  // ns: the trackers that report seeders (optional): never more than n, and 0 exactly when nobody seeds
  if (o.ns !== undefined && o.ns !== null) { const ns = int(o.ns, 1000); if (ns === undefined || !have || ns > out.n || (ns === 0) !== (out.s === 0)) return null; out.ns = ns }
  if (counts && !have) return null // no counts is not "nobody"
  out.age = int(o.age, 1e10) ?? 0
  out.dht = o.dht === null || o.dht === undefined ? null : int(o.dht) ?? null
  const piece = int(o.piece, 2 ** 34); if (piece) out.piece = piece
  out.own = ownOf(o.own)
  return out
}

/**
 * The bridge's /health reply -> only well-formed numbers in range, or null. Anything else is dropped, never repaired.
 * asked: the hashes that were asked about; an answer for any other is dropped.
 */
export function checkFacts (json, asked = null) {
  if (!isObj(json) || !isObj(json.t)) return null
  const out = { at: int(json.at, 1e11) ?? 0, me: null, trackers: null, t: {} }
  const m = json.me
  if (isObj(m)) {
    // the bridge also sends reach, tried and made: no input to the score, so not kept
    out.me = {
      incoming: m.incoming === true,
      peak: int(m.peak, 1e12) ?? 0,
      limit: int(m.limit, 1e12) || null
    }
  }
  if (isObj(json.trackers)) { const asked = int(json.trackers.asked, 1000); const answered = int(json.trackers.answered, 1000); if (asked !== undefined && answered !== undefined) out.trackers = { asked, answered } }
  const want = asked ? new Set(asked) : null
  for (const [h, v] of Object.entries(json.t)) {
    if (!isHash(h) || (want && !want.has(h))) continue
    const f = torrentFacts(v)
    if (f) out.t[h] = f
  }
  return out
}

/* ------------------------------------------------------------------- cache */

/** Memory only (rule 5 untouched): hash -> { facts, at }, least recently used out first. */
export function createHealthCache ({ max = 5000, fresh = 600e3, stale = 6 * 3600e3, now = Date.now } = {}) {
  const m = new Map()
  return {
    set (hash, facts) {
      if (!isHash(hash) || !facts) return false
      m.delete(hash)
      m.set(hash, { facts, at: now() })
      while (m.size > max) m.delete(m.keys().next().value)
      return true
    },
    // -> { facts, fresh, age (ms since it was set) } | null (never asked, or older than `stale`)
    get (hash) {
      const e = m.get(hash)
      if (!e) return null
      const age = now() - e.at
      if (age > stale) { m.delete(hash); return null }
      m.delete(hash); m.set(hash, e) // used: newest
      return { facts: e.facts, fresh: age <= fresh, age }
    },
    has: hash => m.has(hash),
    get size () { return m.size }
  }
}

/* ------------------------------------------------------------------- queue */

/**
 * Collects the hashes on screen and asks the bridge a few at a time.
 * ask(hashes) -> Promise of { hash: facts }; got(hash, facts) takes each answer; a hash answered `pending`
 * is asked again once after `repoll` ms. timers: { set, clear } so tests can run it by hand (the default calls the
 * browser's own unbound: setTimeout called as a method of another object throws "Illegal invocation").
 * An ask refused for its rate (429) or that failed on the way (no status) pauses the queue for `backoff` ms, and one
 * refused because the setting is off (403) until resume(): the hashes it held wait for the next ask, so a redraw
 * neither blanks them nor asks again meanwhile. Any other failure lets them go (the next sighting asks again).
 */
export function createHealthQueue ({ ask, got = () => {}, batch = 50, wait = 150, inflight = 1, repoll = 2000, backoff = 60e3, now = Date.now, timers = { set: (fn, ms) => setTimeout(fn, ms), clear: t => clearTimeout(t) } }) {
  const wanted = new Set() // asked for and not yet answered
  const waiting = [] // in order, not yet sent
  const repolled = new Set() // already asked a second time
  const polling = new Set() // waiting out the repoll delay
  let flying = 0
  let timer = null
  let until = 0 // paused until then (Infinity: until resume())

  function schedule (ms) {
    if (timer !== null || !waiting.length || flying >= inflight || until === Infinity) return
    timer = timers.set(gather, Math.max(ms, until - now()))
  }
  async function gather () {
    timer = null
    if (flying >= inflight || until === Infinity) return
    if (now() < until) { schedule(0); return }
    const list = []
    // scrolled away: dropped; queued twice (dropped and wanted again, or wanted again while it waited to be asked again): once
    while (waiting.length && list.length < batch) { const h = waiting.shift(); if (wanted.has(h) && !list.includes(h)) list.push(h) }
    if (!list.length) return
    flying++
    try {
      const res = await ask(list)
      for (const h of list) {
        const facts = res?.[h]
        if (!facts) { wanted.delete(h); continue }
        if (facts.state === 'pending' && !repolled.has(h) && wanted.has(h)) {
          repolled.add(h); polling.add(h)
          timers.set(() => { polling.delete(h); if (wanted.has(h)) { waiting.push(h); schedule(0) } }, repoll)
        } else { wanted.delete(h); repolled.delete(h) }
        got(h, facts)
      }
    } catch (err) {
      const status = err?.status
      if (status === 403 || status === 429 || status === undefined) {
        until = status === 403 ? Infinity : now() + backoff
        for (const h of list) if (wanted.has(h) && !waiting.includes(h)) waiting.push(h)
      } else for (const h of list) wanted.delete(h) // the next sighting asks again
    } finally {
      flying--
      schedule(wait)
    }
  }
  return {
    want (hash) {
      if (!isHash(hash) || wanted.has(hash)) return false
      wanted.add(hash); waiting.push(hash)
      schedule(wait)
      return true
    },
    drop (hash) { wanted.delete(hash); repolled.delete(hash); polling.delete(hash) },
    has: hash => wanted.has(hash) && now() >= until, // being asked now: the page draws it as checking (not while paused)
    /** The setting is on again (or the bridge came back): ask what waits. */
    resume () { until = 0; schedule(0) },
    get paused () { return now() < until },
    get size () { return wanted.size }
  }
}

/* ------------------------------------------------------------ search */

/** The line a `health:` or `sort:health` search shows when some library items have no score yet, or null. */
export const unscoredWords = n => n > 0 ? `${n.toLocaleString('en-US')} ${n === 1 ? 'item has' : 'items have'} no stream-health score yet: a score comes once its tile has been on screen.` : null
/** Milliseconds to wait before running again, at most once every `gap` ms: last run at `last`, now `now`. */
export const waitBefore = (last, now, gap = 1000) => Math.max(0, last + gap - now)

/* ------------------------------------------------------------ marks */

/**
 * Which marks the page may stop watching: only marks seen on the page before (`was`) that are no longer on it. A
 * mark a render made is detached until the render attaches it, so it is never swept before it could be seen.
 * els: the marks watched; at most `max` before a sweep; it marks those on the page now as seen.
 * -> { drop: [el], max } (max: the next size that sweeps again, so a big grid is not walked for every mark)
 */
export function sweepMarks (els, max = 3000) {
  if (els.size <= max) return { drop: [], max }
  const drop = []
  for (const el of els) if (el.isConnected) el.dataset.was = '1'; else if (el.dataset.was === '1') drop.push(el)
  return { drop, max: Math.max(3000, 2 * (els.size - drop.length)) }
}

/* ------------------------------------------------------------ page views */
// What the page draws, decided here so app.js only builds elements: the need of a library entry, when a hash
// is asked again, which marks on screen ask, and the words of the item line and the why-sheet.

const isMedia = f => f?.m && (f.m.kind === 'video' || f.m.kind === 'audio') && !f.m.sample
/** A library entry's need: its largest video (an episode when it says so), else all its audio, else the default. */
/** The need is the default guess (nothing known of the file), not one worked out from it. */
export const guessedNeed = need => need === K.NEED_DEFAULT
/** The hash a film's mark and health sort are for: its shown version's first part (whose need they use), else its first torrent. */
export const markHash = item => item?.versions?.[0]?.parts?.[0]?.h || item?.refs?.[0]?.h || null
const needWords = need => guessedNeed(need) ? 'not known yet' : rate(need)

export function needOfEntry (e) {
  const media = (e?.files || []).filter(isMedia)
  const vids = media.filter(f => f.m.kind === 'video')
  if (vids.length) {
    const f = vids.reduce((a, b) => (b.l || 0) > (a.l || 0) ? b : a)
    return needFor({ kind: 'video', size: f.l, dur: f.m.dur, episode: f.m.episode != null })
  }
  if (!media.length) return K.NEED_DEFAULT
  const size = media.reduce((s, f) => s + (f.l || 0), 0)
  const dur = media.every(f => f.m.dur > 0) ? media.reduce((s, f) => s + f.m.dur, 0) : 0
  return needFor({ kind: 'audio', size, dur })
}

export const ASK_AGAIN = 60e3 // an answer the bridge could not refresh (stale, pending) is asked again after a minute on screen
/** entry: cache.get(). Ask the bridge? Never asked, no longer fresh, or a stale or pending answer a minute old. */
export const wantsAsk = entry => !entry || !entry.fresh || ((entry.facts.state === 'stale' || entry.facts.state === 'pending') && entry.age >= ASK_AGAIN)

/** How many marks of each hash are on screen: the first one in asks, the last one out lets go. */
export function createSightings () {
  const n = new Map()
  return {
    enter (h) { const c = (n.get(h) || 0) + 1; n.set(h, c); return c === 1 },
    leave (h) { const c = n.get(h) || 0; if (c <= 1) { n.delete(h); return c === 1 } n.set(h, c - 1); return false },
    has: h => n.has(h)
  }
}

/** One hash as the page shows it. entry: cache.get() or null; -> { r, g: glyph(), n: score | null, aria } */
export function markView (entry, me, need, { checking = false } = {}) {
  const f = entry?.facts
  const r = f ? score(f, me, need) : null
  const stale = !!f && (!entry.fresh || f.state === 'stale')
  const g = glyph(r, { checking, stale })
  return { r, g, n: r?.score ?? null, shown: shown(r?.score), aria: r?.score != null ? label(r) : g.title || null }
}

/** Seconds since the trackers answered, as the page knows it: the bridge's age plus the time it has held the answer. */
export const checkedSecs = entry => entry ? (entry.facts.age || 0) + Math.floor((entry.age || 0) / 1000) : null

/**
 * The item page's line. -> { button, num, band, rest[] } or { button: false, text }.
 * bridge: a bridge is connected; on: it checks (false: the setting is off, null: not known yet); local: on this device.
 */
export function lineView ({ bridge, on, local, entry, me, need, checking }) {
  if (!bridge) return { button: false, text: 'stream health needs the bridge' }
  if (on === false) return { button: false, text: 'stream health is off in the bridge’s settings' }
  if (local) return { button: false, text: 'stream health: on this device, no peers needed' }
  const v = markView(entry, me, need, { checking })
  const f = entry?.facts
  if (v.n == null) {
    const why = v.g.state === 'checking' || (on == null && !f) ? 'checking…' : f?.state === 'private' ? 'a private torrent: not checked' : 'not known yet'
    return { button: true, num: null, band: '', rest: [why] }
  }
  const sharing = f.n > 0 ? `${f.s.toLocaleString('en-US')} sharing` : f.dht > 0 ? `about ${f.dht} on the peer network` : null
  return { button: true, num: v.shown, band: bandWords(v.r.band), rest: [sharing, 'checked ' + ageWords(checkedSecs(entry))].filter(Boolean) }
}

const POOR = new Set(['buffer', 'unlikely', 'nobody'])
// the sentence when no reason applies
const QUIET_WORDS = { well: 'Enough people share it to keep up with this file.', should: 'Enough people share it that it should keep up with this file.', buffer: 'Few people share it right now.', unlikely: 'Few people share it right now.', nobody: 'No one is sharing this right now.' }
/**
 * The why-sheet: each reason a sentence, the facts behind it, and whether to point at incoming connections
 * (incomingOn: the bridge's setting when the page knows it, else whether a peer connected in).
 * -> { num, band, head, sentences[], rows: [[label, value]], incoming }
 */
export function whyView (entry, me, need, { incomingOn = null, mote = null } = {}) {
  me = me || {}
  const f = entry?.facts
  const v = markView(entry, me, need)
  const r = v.r
  // one of your other Motes lends it (remotes.js lenderOf: its name, '' unnamed, null none): said once, and the
  // verdict stays the swarm's, so "unlikely to stream" beside "from Desk" is explained, never contradicted
  const lent = typeof mote === 'string'
    ? [`${mote ? `Your Mote ${mote} has it` : 'One of your other Motes has it'}, so it can play from there; the score above is only about other people sharing it.`]
    : []
  if (!f || v.n == null) {
    return { num: null, band: '', head: r?.state === 'private' ? 'A private torrent: nothing was asked about it.' : 'No answer yet.', sentences: lent, rows: [['needs', needWords(need)]], incoming: false }
  }
  const ctx = { f, me, need, band: r.band }
  const sentences = r.reasons.map(c => REASON_WORDS[c](ctx))
  if (!sentences.length) sentences.push(QUIET_WORDS[r.band])
  sentences.push(...lent)
  const line = [me.peak ? `up to ${rate(me.peak)}` : null, me.incoming ? 'incoming on' : null].filter(Boolean).join(' · ')
  const counted = f.s !== undefined
  const rows = [
    ['sharing', counted ? f.s.toLocaleString('en-US') : '–'],
    ['trackers that know it', !counted ? '–' : f.a != null ? `${f.n} of ${f.a} that answered` : String(f.n)],
    f.dht != null && ['peer network', `${f.dht} found`],
    f.own && f.own.secs >= K.OBS_MIN_SECS && f.own.age < K.OBS_FRESH && ['fetched here', `up to ${rate(f.own.peak)}, ${ageWords(f.own.age)}`],
    line && ['this connection', line],
    ['needs', needWords(need)]
  ].filter(Boolean)
  // incoming connections help only where someone has it all and cannot be reached from here
  return { num: v.shown, band: bandWords(r.band), head: v.shown != null ? `${v.shown} · ${bandWords(r.band)}` : bandWords(r.band), sentences, rows, incoming: !(incomingOn ?? me.incoming) && POOR.has(r.band) && f.s >= 1 }
}

/**
 * What a plugin is told about one hash (PLUGINS.md, `mote.health.check`): the score, its band, the counts the
 * trackers gave and how long ago. The score is the trackers' counts alone: never this connection's
 * facts (peak, limit, incoming), the bridge's own measurement of a torrent it played, or a DHT count the user's own
 * "check again" fetched, which would tell the plugin all three. entry: cache.get() or null; since: seconds since this plugin first asked about the hash, so an
 * answer the page already held (the user looked at it) reads no older than the plugin's own first ask.
 * -> { h, score, band, seeders, leechers, age }
 */
export function pluginView (h, entry, need, since = Infinity) {
  const f = entry?.facts
  const r = f && f.state !== 'private' ? score({ ...f, own: null, dht: null }, {}, need) : null
  const counts = !!f && f.s !== undefined
  return {
    h,
    score: r?.score ?? null,
    band: r?.score != null ? r.band : null,
    seeders: counts ? f.s : null,
    leechers: counts ? f.l : null,
    age: f ? Math.min(checkedSecs(entry), Math.max(0, Math.floor(since))) : null
  }
}
