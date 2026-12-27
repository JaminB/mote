// The swarm in the loader: one small picture above the words, of who is sending the video while it loads.
// This device is a square in the middle. Peers stand around it in one of three places (being reached, connected
// and waiting, sending), a line runs only from a peer that sends, and grains fall along it into the square. Your
// other Motes are a diamond at twelve o'clock. Nothing is drawn that no data stands for.
//
// Numbers in, positions out: this file knows no element and starts no timer. app.js owns the canvas, decides when
// a frame is drawn, and hands draw() a 2d context. It is given ids and byte counts only, never who a peer is.

const TAU = Math.PI * 2
const TOP = -Math.PI / 2
export const RING = { sending: 0.40, quiet: 0.68, reaching: 0.94 } // the places, as shares of the radius
export const MOTE_ARC = 0.14 // radians kept free on each side of twelve o'clock, the Motes' place
export const QUIET_AFTER = 3 // samples without a new byte before a sender goes back out: a short gap does not move it
export const MAX_PEERS = 256
export const MAX_REACHING = 32
export const MAX_COUNT = 9999 // the most peers the words name: librqbit holds a few hundred, more is a broken number
export const MAX_LINES = 24
export const MAX_GRAINS = 3 // on one line
export const MOVE_MS = 600; export const IN_MS = 240; export const OUT_MS = 400; export const GRAIN_MS = 900
export const STALE_MS = 2500 // a sample older than this says nothing of now: no new grain leaves
export const GAP_MS = 3000 // how long the bridge's last `swarm` stands in for one that is missing
export const SHOW_AFTER = 600 // ms after the loader appeared before the picture fades in: a quick start never flashes it
export const FRAME_MS = 33
const WORDS_H = 250; const WORDS_NARROW = 280 // the words' height; below 560 px the buttons are taller
const AIR = 64; const LEAST = 112
const MOTE = 'mote' // the Motes' key among the nodes; peers' keys are numbers

const whole = x => Number.isSafeInteger(x) && x >= 0

/* ---- what is known, from three sources ---- */

/** The bridge's `swarm` for one torrent (bridge/API.md, `/events`), read as a stranger's data. -> { n, p, q, mote } or null */
export function checkSwarm (raw) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.p) || !Array.isArray(raw.q)) return null
  const seen = new Set()
  const fresh = id => whole(id) && id <= 0xffffffff && !seen.has(id) && !!seen.add(id)
  const p = []; const q = []
  for (const x of raw.p.slice(0, MAX_PEERS)) if (Array.isArray(x) && whole(x[1]) && fresh(x[0])) p.push([x[0], x[1]])
  for (const id of raw.q.slice(0, MAX_REACHING)) if (fresh(id)) q.push(id)
  return { n: whole(raw.n) ? Math.min(MAX_COUNT, Math.max(raw.n, p.length)) : p.length, p, q, mote: whole(raw.mote) ? raw.mote : null }
}

/** One number per WebRTC connection, in the order they are first seen; never its address or peer id. */
export function wireIds () {
  const ids = new WeakMap(); let n = 0
  return wire => { let id = ids.get(wire); if (!id) ids.set(wire, id = ++n); return id }
}
/** The same shape from in-page WebTorrent's connections. */
export function fromWires (wires, idOf) {
  const p = []
  for (const w of Array.isArray(wires) ? wires : []) {
    if (p.length >= MAX_PEERS) break
    if (w && typeof w === 'object' && !w.destroyed) p.push([idOf(w), whole(w.downloaded) ? w.downloaded : 0])
  }
  return { n: p.length, p, q: [], mote: null }
}
/** The same shape when only a count is known (a bridge before 0.9.1): that many peers, none known to send. */
export function fromCount (n) {
  const count = whole(n) ? Math.min(n, MAX_COUNT) : 0
  return { n: count, p: Array.from({ length: Math.min(count, MAX_PEERS) }, (_, i) => [i + 1, 0]), q: [], mote: null }
}

/**
 * Your other Motes' part in a torrent, for the words, the mark and the picture alike, so they never disagree: from
 * the bridge's `swarm` when it sends one (raw: every second), else from `/state` (fromMotes: every few seconds). `pieces`
 * is a count that grows with every piece; here it is the bytes, the one count both sources share.
 * -> what stages.js peersOf and moteWatch read, with peers: the strangers connected (null: only a count that may hold
 * the bridge's link to your Motes) and live: it is as new as the last event; or null (an older bridge)
 */
export function motesNow (raw, fromMotes = null) {
  const s = checkSwarm(raw)
  if (s) return { attached: s.mote != null, pieces: s.mote ?? 0, bytes: s.mote ?? 0, peers: s.n, live: true }
  if (fromMotes === null || typeof fromMotes !== 'object') return null
  // `used` is there from bridge 0.10 on, which counts your Motes among no torrent's peers
  const apart = whole(fromMotes.used) ? { apart: true } : {}
  return { attached: fromMotes.attached === true, pieces: whole(fromMotes.bytes) ? fromMotes.bytes : fromMotes.pieces, bytes: fromMotes.bytes, peers: null, live: false, ...apart }
}

/**
 * The `swarm` to go by, for the words and the picture alike. The bridge sends it only while a lease watches the file,
 * so for a title closed and opened again it is missing for a message or two: the last one stands in for GAP_MS, then
 * the bridge is taken at its word. It changes only with a new message, so everything drawn from one agrees.
 * -> (hash, live, now in ms) -> raw or undefined
 */
export function swarmHold () {
  const last = new Map()
  return (hash, live, now) => {
    if (!live) return undefined // the stream is lost: `/state` says what your Motes do
    const l = last.get(hash)
    if (l?.live === live) return l.out
    const has = live.swarm !== undefined
    const out = has ? live.swarm : l && now - l.at < GAP_MS ? l.out : undefined
    last.set(hash, { live, out, at: has ? now : l?.at ?? -Infinity })
    return out
  }
}

/**
 * The count of peers the words name, held while the events stream is lost, as the picture is: the page then has only
 * the torrent's last raw count, which may hold the bridge's link to your Motes. -> (hash, live, n) -> n
 * live: the torrent's entry in the stream, null when there is none; n: the count as it is known now
 */
export function countHold () {
  const last = new Map()
  return (hash, live, n) => {
    if (live) last.set(hash, n)
    return Math.min(MAX_COUNT, live || !n ? n : last.get(hash) ?? n)
  }
}

/**
 * What the picture is drawn from now. live: the torrent's entry in the bridge's events stream, or null (nothing
 * known); peers: the strangers it counts (stages.js peersOf); motes: motesNow(); at: when `/state` was read (ms);
 * mark: the Mote mark beside the words (null, 'by' or 'giving': motemark.js), which the diamond follows.
 * Whether the bridge says more than a count is told by the key being there, never by a version.
 * -> { n, p, q, mote, mark, down, moteAt }  mote: their bytes, moteAt: when `mote` was read, null when it is as new as the sample
 */
export function sampleOf ({ live = null, peers = 0, motes = null, at = null, mark = null } = {}) {
  if (!live) return { ...fromCount(0), mark, down: 0, moteAt: null }
  const down = live.down > 0 ? live.down : 0
  const s = checkSwarm(live.swarm)
  if (s) return { ...s, mark, down, moteAt: null }
  return { ...fromCount(peers), mote: motes?.attached === true && whole(motes.bytes) ? motes.bytes : null, mark, down, moteAt: at }
}

/* ---- where things stand ---- */

const mix32 = x => { x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return (x ^ (x >>> 16)) >>> 0 }
const unit = (id, salt = 0) => mix32((id ^ salt) >>> 0) / 2 ** 32
const JITTER = 0x9e3779b9

/** A peer's angle for as long as it is known: from its id alone, clear of the Motes' place. So it only moves in and out. */
export const angleOf = id => id === MOTE ? TOP : TOP + MOTE_ARC + unit(id) * (TAU - 2 * MOTE_ARC)
/** How wide the band of waiting peers is, as a share of the radius: a line of dots for a few, dust for hundreds. */
export const quietBand = n => n <= 24 ? 0 : Math.min(0.2, (n - 24) * 0.0012)
/** Where a node stands, as a share of the radius. quiet: how many wait. */
export function radiusOf (node, quiet = 0) {
  if (node.state === 'sending') return RING.sending
  if (node.id === MOTE) return RING.quiet
  if (node.state === 'quiet') return RING.quiet + (unit(node.id, JITTER) - 0.5) * quietBand(quiet)
  return RING.reaching
}
/** ms between two grains on a line, from the bytes a second that peer sends: 1400 at a trickle, 300 from 16 MiB/s. */
export const grainEvery = rate => Math.max(300, Math.min(1400, 1400 - 110 * Math.log2(Math.max(rate || 0, 16384) / 16384)))
const easeOut = t => 1 - (1 - Math.min(1, Math.max(0, t))) ** 4
const rAt = (n, now) => n.r0 + (n.r1 - n.r0) * easeOut((now - n.t0) / MOVE_MS)

/** The canvas's side (css px) for a stage: what leaves the words their room, 0 when that is too little. */
export function swarmSize (stageW, stageH) {
  const most = stageW >= 1600 ? 320 : stageW >= 560 ? 224 : 192
  const d = Math.min(most, stageH - (stageW >= 560 ? WORDS_H : WORDS_NARROW) - AIR, stageW - 48)
  return d >= LEAST ? 2 * Math.floor(d / 2) : 0 // even, so the square in the middle has sharp edges
}

/**
 * Whether the picture is there, and the word of its switch. on: the preference (default on); kind: the file's;
 * local: the whole file is on disk; compact: the loader after a seek or a stall; size: swarmSize(); done: nothing
 * is being waited for (or the file cannot play).
 * -> { picture, link: 'hide peers' | 'show peers' | '' }
 */
export function swarmShown ({ on = true, kind = 'video', local = false, compact = false, size = 0, done = false } = {}) {
  const fits = kind === 'video' && !local && !compact && !done && size > 0
  return { picture: fits && on, link: !fits ? '' : on ? 'hide peers' : 'show peers' }
}

/* ---- the picture's state, moved on once per sample ---- */

/** nodes: by id. order: biggest sender first. since: when there was first anybody to place. */
export const newSwarm = () => ({ nodes: new Map(), order: [], lines: [], at: null, quiet: 0, total: 0, down: 0, arriving: false, since: null, left: null })

/** One sample (sampleOf, fromWires with `down`) into the model; now in ms. Follow it with every change of the mark (follow). */
export function step (M, s, now) {
  const seen = new Set()
  const grown = (n, bytes, dt) => {
    const d = Math.max(0, bytes - (n.bytes ?? bytes)) // fewer than before: a new run of the bridge, not a negative rate
    n.bytes = bytes
    n.rate = n.rate * 0.5 + d / dt * 0.5
    n.idle = d > 0 ? 0 : n.idle + 1
    if (n.id === MOTE) return // it stands where the mark says
    if (n.idle === 0) n.state = 'sending'
    else if (n.idle >= QUIET_AFTER || n.state === 'reaching') { n.state = 'quiet'; n.rate = 0 }
  }
  const secs = ms => Math.max(0.25, ms / 1000)
  const dt = M.at == null ? 1 : secs(now - M.at)
  const take = (id, bytes) => {
    seen.add(id)
    let n = M.nodes.get(id)
    if (!n) {
      const a = angleOf(id)
      n = { id, state: bytes == null ? 'reaching' : 'quiet', bytes, rate: 0, idle: QUIET_AFTER, born: now, gone: null, r0: null, r1: null, t0: now, cos: Math.cos(a), sin: Math.sin(a), grains: [], next: now + (id === MOTE ? 0 : unit(id, 7) * 900), at: s.moteAt }
      M.nodes.set(id, n)
      return
    }
    if (n.gone != null) { n.gone = null; n.born = now }
    if (bytes == null) { n.state = 'reaching'; n.bytes = null; n.rate = 0; n.idle = QUIET_AFTER; return }
    if (id !== MOTE || s.moteAt == null) return grown(n, bytes, dt)
    // the Motes' bytes were read apart from the sample, less often: only a new reading says anything
    if (s.moteAt === n.at) return
    grown(n, bytes, n.at == null ? 1 : secs(s.moteAt - n.at))
    n.at = s.moteAt
  }
  for (const [id, bytes] of s.p) take(id, bytes)
  for (const id of s.q) if (!seen.has(id)) take(id, null)
  if (s.mark) take(MOTE, s.mote ?? M.nodes.get(MOTE)?.bytes ?? 0)
  for (const [id, n] of M.nodes) {
    if (seen.has(id)) continue
    if (n.gone == null) { n.gone = now; n.rate = 0 } else if (now - n.gone >= OUT_MS) M.nodes.delete(id)
  }
  M.at = now; M.down = s.down
  return follow(M, s.mark, now)
}

/** The diamond as the mark beside the words says ('by', 'giving'; null: gone with the next sample), and everybody's place. */
export function follow (M, mark, now) {
  const mote = M.nodes.get(MOTE)
  if (mote && mark) mote.state = mark === 'giving' ? 'sending' : 'quiet'
  M.quiet = 0; M.total = 0; let here = 0
  for (const n of M.nodes.values()) {
    if (n.gone != null) continue
    here++
    if (n.state === 'quiet' && n !== mote) M.quiet++
    if (n.state === 'sending') M.total += n.rate
  }
  for (const n of M.nodes.values()) {
    if (n.gone != null) continue // it fades where it stands
    const r = radiusOf(n, M.quiet)
    if (n.r1 == null) n.r0 = n.r1 = r
    else if (Math.abs(r - n.r1) > 0.004) { n.r0 = rAt(n, now); n.r1 = r; n.t0 = now }
  }
  M.order = [...M.nodes.values()].sort((a, b) => b.rate - a.rate)
  M.lines = M.order.filter(n => n.state === 'sending' && n.gone == null).slice(0, MAX_LINES)
  M.arriving = M.down > 0 || M.lines.some(n => n.idle < QUIET_AFTER)
  if (here) { M.since ??= now; M.left = null } else { M.left ??= now; if (!M.nodes.size) M.since = null }
  return M
}

/* ---- drawing ---- */

/**
 * One frame. ctx: a 2d context scaled to css px; D: the side; C: colours { line, ctl, text, dim, faint, accent, hi,
 * lo, back }; still: reduced motion, drawn once per sample: everything in its place, no grain, a line's width says its rate.
 */
export function draw (ctx, M, now, D, C, still = false) {
  const k = D / 200; const c = D / 2; const R = c - 5 * k
  const hub = 10.5 * k // where lines end
  const circle = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU) }
  const fade = n => still ? (n.gone == null ? 1 : 0) : n.gone != null ? Math.max(0, 1 - (now - n.gone) / OUT_MS) : Math.min(1, Math.max(0, now - n.born) / IN_MS)
  const at = n => (still ? n.r1 : rAt(n, now)) * R
  const share = n => M.total > 0 ? Math.min(1, n.rate / M.total) : 0
  ctx.clearRect(0, 0, D, D)
  // the places, as hairlines, once there is somebody to place: alone, this device is a small square and nothing else
  const guides = M.since == null ? 0 : still ? (M.left == null ? 1 : 0) : Math.min(1, (now - M.since) / IN_MS) * (M.left == null ? 1 : Math.max(0, 1 - (now - M.left) / OUT_MS))
  if (guides > 0) {
    ctx.lineWidth = 1; ctx.strokeStyle = C.line
    ctx.globalAlpha = 0.55 * guides; circle(c, c, RING.reaching * R); ctx.stroke()
    ctx.globalAlpha = 0.85 * guides; circle(c, c, RING.quiet * R); ctx.stroke()
  }
  for (const n of M.lines) {
    const r = at(n); const w = Math.sqrt(share(n)); const mote = n.id === MOTE
    const hx = c + n.cos * hub; const hy = c + n.sin * hub
    ctx.globalAlpha = (mote ? 0.9 : 0.3 + 0.6 * w) * fade(n)
    ctx.strokeStyle = mote ? C.lo : C.ctl
    ctx.lineWidth = (still ? 1 + 2 * w : mote ? 1.5 : 1) * k
    ctx.beginPath(); ctx.moveTo(c + n.cos * r, c + n.sin * r); ctx.lineTo(hx, hy); ctx.stroke()
    if (still) continue
    // one leaves now and then while this peer's bytes come, and falls in
    const g = n.grains
    while (g.length && now - g[0] >= GRAIN_MS) g.shift()
    if (n.idle === 0 && now - M.at < STALE_MS && now >= n.next && g.length < MAX_GRAINS) { g.push(now); n.next = now + grainEvery(n.rate) }
    ctx.fillStyle = mote ? C.hi : C.text
    for (const t0 of g) {
      const t = (now - t0) / GRAIN_MS; const d = r + (hub - r) * t * t
      ctx.globalAlpha = Math.min(1, t * 6) * (mote ? 1 : 0.9)
      circle(c + n.cos * d, c + n.sin * d, (mote ? 1.8 : 1.4) * k); ctx.fill()
    }
  }
  const small = M.lines.length > 12 ? 0.6 : 1 // many senders: smaller dots, so they stay apart
  const dust = M.quiet > 60
  for (const n of M.order) {
    const a = fade(n)
    if (a <= 0) continue
    const r = at(n); const x = c + n.cos * r; const y = c + n.sin * r
    if (n.id === MOTE) {
      const d = 5.5 * k
      ctx.globalAlpha = a
      ctx.beginPath(); ctx.moveTo(x, y - d); ctx.lineTo(x + d, y); ctx.lineTo(x, y + d); ctx.lineTo(x - d, y); ctx.closePath()
      if (n.state === 'sending') { ctx.fillStyle = C.accent; ctx.fill() } else { ctx.fillStyle = C.back; ctx.fill(); ctx.strokeStyle = C.lo; ctx.lineWidth = 1.5 * k; ctx.stroke() }
    } else if (n.state === 'reaching') {
      ctx.globalAlpha = a * 0.9; ctx.strokeStyle = C.ctl; ctx.lineWidth = k
      circle(x, y, 2 * k); ctx.stroke()
    } else if (n.state === 'sending') {
      ctx.globalAlpha = a; ctx.fillStyle = share(n) > 0.2 ? C.text : C.dim
      circle(x, y, (2.4 + 2.2 * small * Math.sqrt(share(n))) * k); ctx.fill()
    } else {
      ctx.globalAlpha = a * (dust ? 0.75 : 0.95); ctx.fillStyle = C.faint
      circle(x, y, (dust ? 1.3 : 2) * k); ctx.fill()
    }
  }
  // this device: a square, like the loader's own step marks. Filled only while something arrives
  ctx.globalAlpha = 1
  const h = Math.round(4.35 * k)
  if (M.arriving) { ctx.fillStyle = C.accent; ctx.fillRect(c - h, c - h, 2 * h, 2 * h) } else {
    const w = 1.5 * k
    ctx.strokeStyle = M.nodes.size ? C.lo : C.ctl; ctx.lineWidth = w
    ctx.strokeRect(c - h + w / 2, c - h + w / 2, 2 * h - w, 2 * h - w)
  }
}
