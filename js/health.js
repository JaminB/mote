// Stream health, page side: the bridge returns FACTS (counts it read from public trackers, what this
// connection has managed, what this bridge itself measured) and this module turns them into a 0-100
// score. Pure: no DOM, no network, no timers of its own. Every number the bridge sends is untrusted and
// goes through checkFacts() before anything else sees it.

// The swarm's part is one logistic curve, fitted by leave-one-out against "the swarm delivered the file's rate" on
// 100 torrents streamed from real swarms (2026-12-25): A + B log2(1 + seeders) - C log2(need / NEED0). The data could
// not tell C from 0 (needs of 4-760 KiB/s, unrelated to the outcome); it is held at a quarter of B so a bigger need
// never reads better, at a cost of 0.001 in Brier score. Leechers carried no weight there; with no seeders they get
// a floor (CAP_NOSEEDS: 4 of 15 delivered, 3 streamed). Peers found on the DHT when no tracker knew the torrent
// delivered 2 of 17: CAP_DHT, whatever their number.
export const K = {
  A: -2.0, B: 0.89, C: 0.22, NEED0: 1024 * 1024, FEW: 10,
  OBS_W: 0.85, OBS_FRESH: 7 * 86400, OBS_MIN_SECS: 20, RHO0_OBS: 0.8,
  CAP_ONE: 88, CAP_MANY: 97, CAP_DHT: 12, CAP_NOSEEDS: 24, CAP_LIMIT: 20, CAP_LINE: 40,
  LIMIT_FRAC: 0.9, LINE_FACTOR: 1.5, PIECE_SLOW: 4 << 20,
  NEED_VIDEO_SECS: 5400, NEED_EPISODE_SECS: 2700, NEED_AUDIO: 40 * 1024,
  NEED_DEFAULT: 1024 * 1024, NEED_MIN: 150 * 1024, NEED_MAX: 12 << 20
}
export const BANDS = [[75, 'well'], [50, 'should'], [25, 'buffer'], [1, 'unlikely'], [0, 'nobody']]

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
export const bandOf = score => BANDS.find(([min]) => score >= min)[1]

/* ------------------------------------------------------------------- score */

/** Bytes per second a file needs to play: from its size and length, or a default for its kind. */
export function needFor ({ kind, size, dur, episode } = {}) {
  const ok = n => typeof n === 'number' && n > 0 && isFinite(n)
  if (kind === 'audio') return ok(size) && ok(dur) ? size / dur : K.NEED_AUDIO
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
  if (f.state === 'private' && !(f.own && f.own.secs >= K.OBS_MIN_SECS)) return { score: null, state: 'private' }
  const reasons = []
  // n: trackers that report anyone for this hash (BEP 15 answers zeros for a hash a tracker does not know);
  // f.s present: some tracker answered for it (the bridge sends s, l and n only then), so zeros are real zeros
  const n = f.n || 0
  const S = f.s || 0
  let swarm = null
  if (S + (f.l || 0) > 0) {
    swarm = 100 / (1 + Math.exp(-(K.A + K.B * Math.log2(1 + S) - K.C * Math.log2(need / K.NEED0))))
    swarm = Math.min(swarm, n >= 2 ? K.CAP_MANY : K.CAP_ONE)
    if (n === 1) reasons.push('one')
    if (S === 0) { swarm = Math.min(swarm, K.CAP_NOSEEDS); reasons.push('noseeds') } else if (S < K.FEW) reasons.push('few')
  } else if (f.dht > 0) { swarm = K.CAP_DHT; reasons.push('dhtonly') } else if (f.s !== undefined) { swarm = 0; reasons.push('nobody') }
  if (swarm != null && f.piece >= K.PIECE_SLOW) reasons.push('slow')
  let obs = null; let w = 0
  if (f.own && f.own.secs >= K.OBS_MIN_SECS && f.own.age < K.OBS_FRESH) {
    obs = 100 * (1 - Math.exp(-(f.own.peak / need) / K.RHO0_OBS))
    w = K.OBS_W * (1 - f.own.age / K.OBS_FRESH)
    reasons.push(obs >= 50 ? 'seen' : 'stalled')
  }
  let x = swarm == null ? obs : obs == null ? swarm : w * obs + (1 - w) * swarm
  if (x == null) return { score: null, state: 'unknown' }
  if (me.limit && need > K.LIMIT_FRAC * me.limit) { x = Math.min(x, K.CAP_LIMIT); reasons.push('limit') } else if (me.peak && need > K.LINE_FACTOR * me.peak) { x = Math.min(x, K.CAP_LINE); reasons.push('line') }
  if (need >= 4 << 20) reasons.push('heavy')
  const s = Math.round(clamp(x, 0, 100))
  return { score: s, band: bandOf(s), reasons }
}

/* ------------------------------------------------------------------- words */

const kib = b => Math.round(b / 1024).toLocaleString('en-US') + ' KiB/s'
const mib = b => (b / 1048576).toFixed(1) + ' MiB/s'
const rate = b => b >= 1048576 ? mib(b) : kib(b)

/** One plain sentence for each reason code; ctx is { f, me, need } so a number shown is the real one. */
export const REASON_WORDS = {
  nobody: () => 'No one is sharing this right now.',
  noseeds: () => 'No one has the whole thing; only people still downloading it can help.',
  few: ({ f }) => `Only ${f.s} ${f.s === 1 ? 'person has' : 'people have'} the whole thing, so a slow connection among them would be felt.`,
  one: () => 'Only one tracker knew about it, so the count could be off.',
  dhtonly: ({ f }) => `No tracker knew about it. About ${f.dht} people turned up on the peer network instead.`,
  slow: ({ f }) => `Its pieces are big (${Math.round(f.piece / 1048576)} MiB each), so the first seconds can take a while to arrive.`,
  heavy: ({ need }) => `It needs about ${rate(need)} to play, which is a lot.`,
  limit: ({ me, need }) => `It needs about ${rate(need)}, close to or over the ${rate(me.limit)} download limit you set.`,
  line: ({ me, need }) => `It needs about ${rate(need)}, but this bridge has fetched at most ${rate(me.peak)} on this connection.`,
  seen: () => 'This bridge has fetched it fast before.',
  stalled: ({ f }) => `This bridge fetched it at only ${rate(f.own.peak)} last time.`
}

const BAND_WORDS = { well: 'streams well', should: 'should stream', buffer: 'may buffer', unlikely: 'unlikely to stream', nobody: 'nobody is sharing it' }
export const bandWords = band => BAND_WORDS[band] || ''

/** The aria-label of a glyph or the item line. */
export const label = r => r && r.score != null ? `stream health ${r.score} of 100, ${bandWords(r.band)}` : 'stream health unknown'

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

/** Stable, best first (dir 'asc': worst first); an item with no score last either way. get(item) -> number | null. */
export function sortByHealth (items, get = x => x.health, dir = 'desc') {
  const has = x => typeof get(x) === 'number'
  const sign = dir === 'asc' ? -1 : 1
  return items.map((x, i) => ({ x, i })).sort((a, b) => {
    const ha = has(a.x); const hb = has(b.x)
    if (ha !== hb) return ha ? -1 : 1
    return (ha ? sign * (get(b.x) - get(a.x)) : 0) || a.i - b.i
  }).map(o => o.x)
}

/* -------------------------------------------------------------- capability */

/** The bridge answers /bridge with a `health` object when it can check: asked by what it has, not its version. */
export const takesHealth = info => !!info && typeof info.health === 'object' && info.health !== null

const HASH = /^[0-9a-f]{40}$/
export const isHash = h => typeof h === 'string' && HASH.test(h)
/**
 * item: { hash, bridge, onDisk, own }. Never in-page mode, never a file complete on disk, never a plugin result
 * that kept the plugin's own trackers (own: it may be a private torrent's, and the bridge cannot tell). A library
 * item is checked whatever trackers it names: the bridge reads its info dict and asks nothing about a private one.
 */
export const checkable = item => !!item && isHash(item.hash) && item.bridge === true && !item.onDisk && !item.own
/**
 * A plugin's result row gets a glyph (the page's own feature, whatever the plugin holds), except a result that kept
 * the plugin's own trackers and is not in the library (inLib).
 */
export const badgesRow = (x, inLib = false) => !!x?.hash && (!x.ownTrackers || inLib === true)

/* ----------------------------------------------------------- bridge facts */

const STATES = ['fresh', 'stale', 'pending', 'private', 'off']
const MAX_COUNT = 1e7
const int = (v, max = MAX_COUNT) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function ownOf (o) {
  if (!isObj(o)) return null
  const peak = int(o.peak, 1e12); const peers = int(o.peers); const secs = int(o.secs, 1e9); const age = int(o.age, 1e10)
  return [peak, peers, secs, age].includes(undefined) ? null : { peak, peers, secs, age }
}

/** One torrent's answer, or null when it is not well formed. */
function torrentFacts (o) {
  if (!isObj(o) || !STATES.includes(o.state)) return null
  const out = { state: o.state }
  const counts = o.state === 'fresh' || o.state === 'stale'
  for (const k of ['s', 'l', 'c']) { const v = int(o[k]); if (v !== undefined) out[k] = v }
  const n = int(o.n, 1000); if (n !== undefined) out.n = n
  const have = [out.s, out.l, out.n].filter(v => v !== undefined).length
  if (have !== 0 && have !== 3) return null // sharing, downloading and trackers come together, in every state
  // a: the trackers that answered for it (n of them report anyone); optional, never fewer than n
  if (o.a !== undefined && o.a !== null) { const a = int(o.a, 1000); if (a === undefined || !have || a < out.n) return null; out.a = a }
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
 */
export function createHealthQueue ({ ask, got = () => {}, batch = 50, wait = 150, inflight = 1, repoll = 2000, timers = { set: (fn, ms) => setTimeout(fn, ms), clear: t => clearTimeout(t) } }) {
  const wanted = new Set() // asked for and not yet answered
  const waiting = [] // in order, not yet sent
  const repolled = new Set() // already asked a second time
  const polling = new Set() // waiting out the repoll delay
  let flying = 0
  let timer = null

  function schedule (ms) {
    if (timer !== null || !waiting.length || flying >= inflight) return
    timer = timers.set(gather, ms)
  }
  async function gather () {
    timer = null
    if (flying >= inflight) return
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
    } catch {
      for (const h of list) wanted.delete(h) // a failed ask frees the hashes; the next sighting asks again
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
    has: hash => wanted.has(hash), // asked for and not answered yet: the page draws it as checking
    get size () { return wanted.size }
  }
}

/* ------------------------------------------------------------ page views */
// What the page draws, decided here so app.js only builds elements: the need of a library entry, when a hash
// is asked again, which marks on screen ask, and the words of the item line and the why-sheet.

const isMedia = f => f?.m && (f.m.kind === 'video' || f.m.kind === 'audio') && !f.m.sample
/** A library entry's need: its largest video (an episode when it says so), else all its audio, else the default. */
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
  return { r, g, n: r?.score ?? null, aria: r?.score != null ? label(r) : g.title || null }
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
    const why = v.g.state === 'checking' || (on == null && !f) ? 'checking…' : v.g.state === 'private' ? 'a private torrent: not checked' : 'not known yet'
    return { button: true, num: null, band: '', rest: [why] }
  }
  const sharing = f.n > 0 ? `${f.s.toLocaleString('en-US')} sharing` : f.dht > 0 ? `about ${f.dht} on the peer network` : null
  return { button: true, num: v.n, band: bandWords(v.r.band), rest: [sharing, 'checked ' + ageWords(checkedSecs(entry))].filter(Boolean) }
}

const POOR = new Set(['buffer', 'unlikely', 'nobody'])
/**
 * The why-sheet: each reason a sentence, the facts behind it, and whether to point at incoming connections
 * (incomingOn: the bridge's setting when the page knows it, else whether a peer connected in).
 * -> { num, band, head, sentences[], rows: [[label, value]], incoming }
 */
export function whyView (entry, me, need, { incomingOn = null } = {}) {
  me = me || {}
  const f = entry?.facts
  const v = markView(entry, me, need)
  const r = v.r
  if (!f || v.n == null) {
    return { num: null, band: '', head: r?.state === 'private' ? 'A private torrent: nothing was asked about it.' : 'No answer yet.', sentences: [], rows: [['needs', rate(need)]], incoming: false }
  }
  const ctx = { f, me, need }
  const sentences = r.reasons.map(c => REASON_WORDS[c](ctx))
  if (!sentences.length) sentences.push(v.n >= 50 ? 'Enough people share it to keep up with this file.' : 'Few people share it right now.')
  const line = [me.peak ? `up to ${rate(me.peak)}` : null, me.incoming ? 'incoming on' : null].filter(Boolean).join(' · ')
  const counted = f.s !== undefined
  const rows = [
    ['sharing', counted ? f.s.toLocaleString('en-US') : '–'],
    ['trackers that know it', !counted ? '–' : f.a != null ? `${f.n} of ${f.a} that answered` : String(f.n)],
    f.dht != null && ['peer network', `${f.dht} found`],
    f.own && f.own.secs >= K.OBS_MIN_SECS && ['fetched here', `up to ${rate(f.own.peak)}, ${ageWords(f.own.age)}`],
    line && ['this connection', line],
    ['needs', rate(need)]
  ].filter(Boolean)
  return { num: v.n, band: bandWords(r.band), head: `${v.n} · ${bandWords(r.band)}`, sentences, rows, incoming: !(incomingOn ?? me.incoming) && POOR.has(r.band) }
}

/**
 * What a plugin is told about one hash (PLUGINS.md, `mote.health.check`): the score, its band, the counts the
 * trackers gave and how long ago. The score is the swarm's alone: never this connection's
 * facts (peak, limit, incoming) or the bridge's own measurement of a torrent it played, which would tell
 * the plugin both. entry: cache.get() or null; since: seconds since this plugin first asked about the hash, so an
 * answer the page already held (the user looked at it) reads no older than the plugin's own first ask.
 * -> { h, score, band, seeders, leechers, age }
 */
export function pluginView (h, entry, need, since = Infinity) {
  const f = entry?.facts
  const r = f && f.state !== 'private' ? score({ ...f, own: null }, {}, need) : null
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
