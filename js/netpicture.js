// The picture of a search over the networks (netsearch.js): who answered, around this Mote. A hairline ring parts who
// can start now (inside) from who has a line (outside, further out the longer it is). A line runs only to a person
// something is fetched from; what goes to others leaves on short arrows to nobody. Nothing is drawn that no data stands for.
//
// Numbers in, positions out, as swarm.js: no element, no timer. app.js owns the canvases, decides when a frame is drawn
// (moving()) and hands draw() a 2d context. A person's name is a stranger's text: it only places the dot and goes back
// out as a part of the words, never into markup.

const TAU = Math.PI * 2
export const TOLD_APART = 100 // the most people with a dot of their own; the rest are a soft band and a number
export const MAX_OUT = 8 // arrows to others
export const MAX_NAME = 40 // letters of a name in the words
export const RING_MS = 1600; export const IN_MS = 240; export const MOVE_MS = 600; export const GRAIN_MS = 900; export const FRAME_MS = 33
export const UPLOADS_MS = 5000 // how often, at most, the bridge is asked what goes out
export const REACH = 11; export const REACH_TOUCH = 20 // how near a pointer must be to a dot

const whole = x => Number.isSafeInteger(x) && x >= 0
const amount = x => typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0
/** A stranger's name, cut for the words. */
export const shortName = s => { const a = Array.from(String(s)); return a.length > MAX_NAME ? a.slice(0, MAX_NAME - 1).join('') + '…' : String(s) }

/* ---- what is known ---- */

/** A person's key: the network, and who (the handle where the bridge gave one, else the name). */
export const keyOf = copy => `${copy.net}\n${copy.from || copy.fromName}`

/**
 * The people of a search, out of its albums and songs (copies.js). numberOf(group, album) -> the number of the find's page.
 * -> [{ key, name, songs, free, line, speed, album, find, title, of, has, finds }]. find: the one a press goes to (a whole
 * album, else the album they have most of, else a song); has: how many of its songs they have, of: of how many.
 */
export function peopleOf (groups, numberOf) {
  const out = new Map()
  const take = (g, album) => {
    const n = numberOf(g, album)
    for (const c of g.copies) {
      const key = keyOf(c)
      let p = out.get(key)
      if (!p) out.set(key, p = { key, name: c.fromName, songs: 0, free: c.lines === false ? true : c.free, line: c.queue, speed: c.speed, album: false, find: null, title: '', of: 1, has: 0, finds: [], rank: -1 })
      const has = album ? c.songs : 1
      const all = album && g.of > 1 && has >= g.of
      const rank = all ? 3000 + has : album ? 1000 + has : 1
      p.songs += c.files.length
      p.album ||= all
      if (!p.finds.includes(n)) p.finds.push(n)
      if (rank > p.rank) Object.assign(p, { rank, find: n, title: g.title || c.files[0].name, of: album ? g.of : 1, has })
    }
  }
  for (const g of groups?.albums || []) take(g, true)
  for (const g of groups?.songs || []) take(g, false)
  return [...out.values()].map(p => { delete p.rank; return p })
}

const LIVE = new Set(['fetching', 'queued', 'asking', 'waiting'])
/**
 * What is fetched from whom. snap: downloads.js checkSnapshot(); owners: Map(info-hash -> person's key) of what was asked
 * for from here. -> Map(key -> { status: asking|queued|fetching, place, have, length, down }). Several files of one person
 * are one line: the bytes added up, the lowest place. What is paused, stopped or failed has no line.
 */
export function fetchesOf (snap, owners) {
  const by = new Map()
  for (const it of snap?.items || []) {
    const key = it.net && owners.get(it.infoHash)
    if (!key) continue
    for (const f of it.files) if (LIVE.has(f.status)) (by.get(key) || by.set(key, []).get(key)).push(f)
  }
  const out = new Map()
  for (const [key, files] of by) {
    const sum = k => files.reduce((n, f) => n + amount(f[k]), 0)
    const status = files.some(f => f.status === 'fetching') ? 'fetching' : files.some(f => f.status === 'queued') ? 'queued' : 'asking'
    const places = files.filter(f => f.status === 'queued' && whole(f.place)).map(f => f.place)
    out.set(key, { status, place: places.length ? Math.min(...places) : null, have: sum('have'), length: sum('length'), down: sum('down') })
  }
  return out
}

/** `GET /net/{id}/uploads`, read as a stranger's data: the songs going out now, numbers alone, at most MAX_OUT. */
export function checkUploads (raw, net = '') {
  if (!Array.isArray(raw?.now)) return []
  return raw.now.filter(u => u !== null && typeof u === 'object' && (typeof u.id === 'string' || whole(u.id))).slice(0, MAX_OUT)
    .map(u => ({ id: `${net}:${String(u.id).slice(0, 64)}`, sent: amount(u.sent), length: amount(u.length), speed: amount(u.speed) }))
}

/** May the bridge be asked what goes out? Only while the band is in sight and something is shared, and not too often. */
export const uploadsDue = ({ inSight, hidden, stopped, shared, busy, at }, now) =>
  !!(inSight && !hidden && !stopped && shared && !busy && (at == null || now - at >= UPLOADS_MS))

/* ---- where things stand ---- */

const hash = (s, salt = 0) => {
  let h = 2166136261 ^ salt
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
const easeOut = t => 1 - (1 - Math.min(1, Math.max(0, t))) ** 4
export const grainEvery = rate => Math.max(300, Math.min(1400, 1400 - 110 * Math.log2(Math.max(rate || 0, 16384) / 16384)))
/** How far along the waiting zone, 0..1, for that many before the owner; the middle where the network did not say. */
export const along = line => line == null ? 0.5 : Math.min(1, Math.sqrt(line / 40))

/** Where things may stand on a canvas of w by h: rings, flat where the canvas is wide; a square one is the loader's. */
export function geometry (w, h) {
  const square = w === h
  const rx = square ? w / 2 - 8 : Math.min(w / 2 - 40, 430)
  return { w, h, cx: w / 2, cy: h / 2, rx, ry: h / 2 - 7, square, near: square ? [0.30, 0.54] : [0.32, 0.56], far: square ? [0.68, 0.91] : [0.70, 0.91], split: square ? 0.61 : 0.63 }
}
const level = p => p.album || p.songs >= 5 ? 3 : p.songs >= 2 ? 2 : 1
const sizeOf = p => p.album ? 5.6 : p.songs >= 5 ? 3.4 : p.songs >= 2 ? 3 : 2.5

/** A place that stays, tried from the name alone and clear of those there: nobody else moves for a newcomer. */
function place (G, p, taken) {
  const r = sizeOf(p) * (G.square ? 0.85 : 1)
  let best = null; let most = -Infinity
  for (let k = 0; k < 90; k++) {
    const u = hash(p.name, k * 3 + 1); const v = hash(p.name, k * 3 + 2)
    const a = u * TAU
    const z = p.free === false ? G.far : G.near
    // not said: on the hairline, which says nothing either way
    const rho = p.free == null
      ? G.split
      : p.free ? z[0] + Math.sqrt(v) * (z[1] - z[0]) : z[0] + Math.max(0, Math.min(1, along(p.line) * 0.85 + (v - 0.5) * (0.2 + k * 0.01) + 0.08)) * (z[1] - z[0])
    const x = G.cx + Math.cos(a) * rho * G.rx; const y = G.cy + Math.sin(a) * rho * G.ry
    if (y > G.cy && Math.abs(x - G.cx) < (G.square ? 14 : 24)) continue // the way out, to nobody
    let clear = Infinity
    for (const q of taken) clear = Math.min(clear, Math.hypot(q.x - x, q.y - y) - q.r - r)
    if (clear > most) { most = clear; best = { x, y, a, rho, r } }
    if (clear >= 3.5) break
  }
  return best || { x: G.cx, y: G.cy - G.split * G.ry, a: -Math.PI / 2, rho: G.split, r }
}

/* ---- the picture's state ---- */

export const newNet = (G = null) => ({ geom: G, search: null, searchAt: null, listening: false, state: 'ready', people: new Map(), order: [], extra: 0, extraNow: 0, fetches: new Map(), out: [], grains: new Map(), lit: null })

/** Another canvas size: all laid out again, in the order they came. */
export function resize (M, G) {
  M.geom = G
  const taken = []
  for (const p of M.order) { Object.assign(p, place(G, p, taken)); taken.push(p) }
}

/** A search began (id: any number that changes with it; null: what is known is no search's). -> whether it is a new one */
export function begin (M, id, now) {
  if (M.search === id) return false
  M.search = id; M.searchAt = id == null ? null : now
  M.people.clear(); M.order = []; M.extra = 0; M.extraNow = 0; M.fetches.clear(); M.grains.clear(); M.lit = null
  return true
}

/** The people as peopleOf() has them now. One who was there keeps the place; a dot lights no earlier than the ring gets there. */
export function answer (M, list, now) {
  for (const a of list) {
    const p = M.people.get(a.key)
    if (p) {
      // where they stand stays: only what they have grows
      Object.assign(p, a, { free: p.free, line: p.line })
      continue
    }
    const fresh = { ...a, born: now, x: null }
    M.people.set(a.key, fresh)
    if (M.order.length >= TOLD_APART) { M.extra++; if (a.free) M.extraNow++; continue }
    Object.assign(fresh, place(M.geom, fresh, M.order))
    M.order.push(fresh)
    if (M.searchAt != null) fresh.born = Math.max(now, M.searchAt + fresh.rho * RING_MS)
  }
}

/** Where a person with a fetch stands: inwards as the place in the line falls, inside the ring once it sends. */
function spot (G, p, f) {
  if (p.free !== false || !(f.status === 'queued' || (f.status === 'fetching' && f.waited))) return { x: p.x, y: p.y }
  const rho = f.status === 'queued' ? G.far[0] + along(f.place ?? 0) * (G.far[1] - G.far[0]) : G.near[1]
  return { x: G.cx + Math.cos(p.a) * rho * G.rx, y: G.cy + Math.sin(p.a) * rho * G.ry }
}
function posOf (M, p, f, now, still) {
  if (!f) return { x: p.x, y: p.y }
  const to = spot(M.geom, p, f)
  if (still) return to
  const t = easeOut((now - f.t0) / MOVE_MS)
  return { x: f.sx + (to.x - f.sx) * t, y: f.sy + (to.y - f.sy) * t }
}

/** What fetchesOf() says now, for those with a dot; what is no longer in it has no line. */
export function fetched (M, map, now) {
  for (const key of [...M.fetches.keys()]) if (!map.has(key)) { M.fetches.delete(key); M.grains.delete('in:' + key) }
  for (const [key, f] of map) {
    const p = M.people.get(key)
    if (!p || p.x == null) continue
    const was = M.fetches.get(key)
    const waited = !!was && (was.status === 'queued' || was.waited)
    if (was && was.status === f.status && was.place === f.place) { Object.assign(was, f, { waited }); continue }
    const from = was ? posOf(M, p, was, now) : { x: p.x, y: p.y }
    M.fetches.set(key, { ...f, waited, t0: now, sx: from.x, sy: from.y })
  }
}

/** checkUploads() of every network. */
export function outRead (M, list) {
  M.out = list.slice(0, MAX_OUT)
  const ids = new Set(M.out.map(u => 'out:' + u.id))
  for (const k of M.grains.keys()) if (k.startsWith('out:') && !ids.has(k)) M.grains.delete(k)
}

/** 'ready', 'off' (not signed in) or 'stopped' (the gate closed: all that went out is cut there and then). */
export function setState (M, state) {
  M.state = state
  if (state === 'stopped') { M.listening = false; M.out = []; M.grains.clear() }
}

/** Is anything moving? While this is false no frame is asked for. */
export function moving (M, now) {
  if (M.state === 'stopped') return false
  if (M.searchAt != null && now - M.searchAt < RING_MS + IN_MS) return true
  for (const p of M.order) if (now - p.born < IN_MS) return true
  for (const f of M.fetches.values()) if (now - f.t0 < MOVE_MS || (f.status === 'fetching' && f.down > 0)) return true
  if (M.out.some(u => u.speed > 0)) return true
  for (const g of M.grains.values()) if (g.length && now - g[g.length - 1] < GRAIN_MS) return true
  return false
}

/* ---- pointing ---- */

/** The key of the dot nearest to x, y within reach, else null. */
export function hit (M, x, y, reach, now) {
  let best = null; let d = reach
  for (const p of M.order) {
    const at = posOf(M, p, M.fetches.get(p.key), now)
    const far = Math.hypot(at.x - x, at.y - y)
    if (far < d) { d = far; best = p.key }
  }
  return best
}

/** The dot a key press goes to from `at` (a key or null): round the clock from twelve. null: the press is not the picture's. */
export function neighbour (M, at, press) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: 0, End: 0 }[press]
  const n = M.order.length
  if (step === undefined || !n) return null
  const clock = p => (p.a + Math.PI / 2 + TAU) % TAU
  const order = [...M.order].sort((a, b) => clock(a) - clock(b) || a.rho - b.rho)
  if (press === 'Home') return order[0].key
  if (press === 'End') return order[n - 1].key
  const i = order.findIndex(p => p.key === at)
  return order[i < 0 ? (step > 0 ? 0 : n - 1) : (i + step + n) % n].key
}

/** The dots a find lights (its page's number). */
export const holders = (M, find) => new Set(M.order.filter(p => p.finds.includes(find)).map(p => p.key))

/* ---- words: never on the canvas, always under it. A part is a string, or { name } (a stranger's, isolated) ---- */

export const PICTURE_TEXT = {
  label: 'Who answered. Arrow keys go from person to person, Enter shows the find in the list.',
  point: 'Point at a dot to see what they have.',
  press: 'Point at a dot to see what they have. Press it to go to that find.',
  listening: 'listening… Answers come one by one.',
  stopped: 'stopped',
  nothing: 'Nothing is asked and nothing is sent.',
  now: 'can start now',
  line: 'in a line',
  key: { ring: 'inside the ring: can start now', bright: 'brighter: more of it', album: 'a whole album' }
}

const MB = 1048576
const mb = n => (n / MB).toFixed(n < 10 * MB ? 1 : 0) + ' MB'
export const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th')
const placeWord = n => n === 0 ? 'next in line' : `in line, ${ordinal(n)}`
const songs = n => `${n} ${n === 1 ? 'song' : 'songs'}`
const fetchWord = f => f.status === 'asking' ? 'asked' : f.status === 'queued' ? (f.place == null ? PICTURE_TEXT.line : placeWord(f.place)) : `${mb(f.have)} of ${mb(f.length)}`
const startWord = p => p.free === true ? PICTURE_TEXT.now : p.free === false ? (p.line == null ? PICTURE_TEXT.line : `in a line of ${p.line}`) : ''
const haveWord = p => p.of > 1 ? `${p.title}, ${p.has >= p.of ? `all ${p.of} songs` : `${p.has} of ${p.of} songs`}` : `${p.title}${p.songs > 1 ? `, and ${p.songs - 1} more` : ''}`

/** The line under the band: who is pointed at, else how the fetches and uploads stand, else what to do. -> { stopped, parts } */
export function say (M, key = null) {
  const p = key != null && M.people.get(key)
  if (p) {
    const f = M.fetches.get(key)
    return { parts: [{ name: shortName(p.name) }, ' · ' + [haveWord(p), f ? fetchWord(f) : startWord(p), p.speed ? `says ${Math.round(p.speed / 1024)} KB/s` : ''].filter(Boolean).join(' · ')] }
  }
  if (M.state === 'stopped') return { stopped: true, parts: [' · ' + PICTURE_TEXT.nothing] }
  const list = [...M.fetches].map(([k, f]) => {
    const name = { name: shortName(M.people.get(k).name) }
    return f.status === 'asking' ? ['asked ', name] : f.status === 'queued' ? [name, ': ' + fetchWord(f)] : ['from ', name, ': ' + fetchWord(f)]
  })
  if (M.out.length) list.push([`to others: ${songs(M.out.length)}, ${mb(M.out.reduce((n, u) => n + u.sent, 0))}`])
  if (list.length) return { parts: list.flatMap((l, i) => i ? [' · ', ...l] : l) }
  if (M.listening) return { parts: [M.people.size ? PICTURE_TEXT.point : PICTURE_TEXT.listening] }
  return { parts: [M.people.size ? PICTURE_TEXT.press : ''] }
}

/**
 * The one sentence for a screen reader: it changes with what happens, never with each answer or byte. people: the bridge's
 * own count of who answered, where it says one.
 */
export function sentence (M, people = 0) {
  if (M.state === 'stopped') return 'Networks are stopped. Nothing is asked and nothing is sent.'
  if (M.searchAt == null) return ''
  if (M.listening) return 'Searching. Answers are coming.'
  const total = Math.max(people, M.people.size)
  const now = M.order.filter(p => p.free === true).length + M.extraNow
  return [total ? `${total} ${total === 1 ? 'person' : 'people'} answered, ${now} can start now.` : 'Nobody answered.',
    ...[...M.fetches].map(([k, f]) => {
      const name = shortName(M.people.get(k).name)
      return f.status === 'queued' ? `In line at ${name}${f.place == null ? '' : f.place === 0 ? ', next' : `, ${ordinal(f.place)}`}.` : f.status === 'fetching' ? `Fetching from ${name}.` : `Asked ${name}.`
    }),
    M.out.length ? `Sending ${songs(M.out.length)} to others.` : ''].filter(Boolean).join(' ')
}

/** The words under the small round picture while a song loads; key: whose song it is. -> { head, detail } */
export function loaderWords (M, key) {
  if (M.state === 'stopped') return { head: PICTURE_TEXT.stopped, detail: PICTURE_TEXT.nothing }
  const p = M.people.get(key); const f = M.fetches.get(key)
  const from = p ? 'from ' + shortName(p.name) : ''
  if (f?.status === 'fetching') return { head: 'fetching', detail: [from, `${mb(f.have)} of ${mb(f.length)}`, f.down > 0 ? `${Math.round(f.down / 1024)} KB/s` : ''].filter(Boolean).join(' · ') }
  if (f?.status === 'queued') return { head: PICTURE_TEXT.line, detail: [from, f.place == null ? '' : f.place === 0 ? 'next' : ordinal(f.place)].filter(Boolean).join(' · ') }
  return { head: 'asking', detail: from }
}

/* ---- drawing ---- */

/**
 * One frame. C: colours { bg, line, ctl, text, dim, faint, accent, hi, lo, grey, track }; still: reduced motion:
 * everything in its place, no ring going out, no grain, a sending line's width says its rate.
 */
export function draw (ctx, M, now, C, still = false) {
  const G = M.geom; const dead = M.state === 'stopped'
  const ink = dead ? { ...C, text: C.grey, dim: C.grey, faint: C.grey, accent: C.grey, ctl: C.line } : C
  const k = G.square ? 0.85 : 1
  ctx.clearRect(0, 0, G.w, G.h)
  const ell = rho => { ctx.beginPath(); ctx.ellipse(G.cx, G.cy, rho * G.rx, rho * G.ry, 0, 0, TAU) }
  const circle = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU) }
  ctx.lineWidth = 1
  // the one border: inside it, can start now; outside it, a line
  if (M.searchAt != null || M.order.length) { ctx.globalAlpha = 1; ctx.strokeStyle = C.line; ell(G.split); ctx.stroke() }
  // the ring a search sends out, once
  const t = M.searchAt == null ? 1 : (now - M.searchAt) / RING_MS
  if (!still && !dead && t >= 0 && t < 1) {
    ctx.strokeStyle = C.accent
    for (const [lag, alpha] of [[0, 1], [0.04, 0.45], [0.09, 0.2]]) {
      const u = t - lag
      if (u <= 0) continue
      ctx.globalAlpha = alpha * (1 - u * u); ell(u); ctx.stroke()
    }
  }
  // more than are told apart: a soft band beyond the others, and their number in a place of its own
  if (M.extra > 0) {
    ctx.strokeStyle = ink.dim
    ctx.lineWidth = 9; ctx.globalAlpha = 0.07; ell(1); ctx.stroke(); ctx.lineWidth = 3; ctx.globalAlpha = 0.1; ell(1); ctx.stroke(); ctx.lineWidth = 1
    ctx.globalAlpha = 1; ctx.fillStyle = dead ? C.grey : C.dim; ctx.font = '11px "Segoe UI",system-ui,sans-serif'
    ctx.textAlign = G.square ? 'right' : 'left'; ctx.textBaseline = G.square ? 'bottom' : 'middle'
    ctx.fillText('+' + M.extra, G.square ? G.w - 1 : G.cx + G.rx + 10, G.square ? G.h - 1 : G.cy)
  }
  // lines: only to who is fetched from
  const pos = new Map()
  for (const [key, f] of M.fetches) {
    const at = posOf(M, M.people.get(key), f, now, still); pos.set(key, at)
    if (f.status === 'asking') continue
    const dx = G.cx - at.x; const dy = G.cy - at.y; const len = Math.hypot(dx, dy) || 1
    const end = { x: G.cx - dx / len * 9, y: G.cy - dy / len * 9 }; const start = { x: at.x + dx / len * 9, y: at.y + dy / len * 9 }
    const sending = f.status === 'fetching'
    // a dark edge keeps the line clear of the dots it passes
    ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.lineTo(end.x, end.y)
    ctx.globalAlpha = 1; ctx.strokeStyle = C.bg; ctx.lineWidth = 5; ctx.stroke()
    ctx.strokeStyle = sending ? ink.accent : ink.faint; ctx.globalAlpha = sending ? 0.6 : 0.8
    ctx.lineWidth = still && sending && !dead ? 1 + Math.min(2, f.down / 4e5) : 1
    if (!sending || dead) ctx.setLineDash([2, 4])
    ctx.stroke(); ctx.setLineDash([])
    if (sending && !still && !dead) grains(ctx, M, 'in:' + key, now, f.down, start, end, C.hi, 1.8)
  }
  // the people: one path for each brightness
  for (const [lv, colour] of [[1, ink.faint], [2, ink.dim], [3, ink.text]]) {
    ctx.fillStyle = colour; ctx.globalAlpha = dead ? 0.8 : 1; ctx.beginPath()
    for (const p of M.order) {
      if (level(p) !== lv || M.fetches.has(p.key)) continue
      const age = still ? IN_MS : now - p.born
      if (age < 0) continue
      dot(ctx, p, p.x, p.y, k * (age < IN_MS && !dead ? 1 + 0.5 * (1 - age / IN_MS) : 1))
    }
    ctx.fill()
  }
  // those fetched from: cut out of what lies under them, ringed, the ring filling with the bytes
  for (const [key, f] of M.fetches) {
    const at = pos.get(key)
    ctx.globalAlpha = 1; ctx.fillStyle = C.bg; circle(at.x, at.y, 10 * k); ctx.fill()
    ctx.fillStyle = dead ? C.grey : C.text; ctx.beginPath(); dot(ctx, M.people.get(key), at.x, at.y, k); ctx.fill()
    ctx.lineWidth = 1.5; ctx.strokeStyle = f.status === 'fetching' ? (dead ? C.line : C.track) : ink.faint
    circle(at.x, at.y, 8.5 * k)
    if (f.status === 'asking') ctx.setLineDash([3, 3])
    ctx.stroke(); ctx.setLineDash([])
    if (f.have > 0 && f.length > 0) { ctx.strokeStyle = ink.accent; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(at.x, at.y, 8.5 * k, -Math.PI / 2, -Math.PI / 2 + TAU * Math.min(1, f.have / f.length)); ctx.stroke() }
  }
  // what goes out: short open ways from this Mote to nobody in the picture
  const n = M.out.length
  M.out.forEach((u, i) => {
    const off = i - (n - 1) / 2; const fan = w => Math.min(14, w / Math.max(1, n - 1))
    const from = { x: G.cx + off * fan(10), y: G.cy + 10 }
    const to = { x: G.cx + off * fan(G.square ? 16 : 34), y: G.cy + G.ry * (G.square ? 0.6 : 0.82) }
    ctx.globalAlpha = 0.9; ctx.strokeStyle = ink.ctl; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y)
    const a = Math.atan2(to.y - from.y, to.x - from.x)
    for (const side of [-1, 1]) { ctx.moveTo(to.x, to.y); ctx.lineTo(to.x - 4.5 * Math.cos(a + side * 0.6), to.y - 4.5 * Math.sin(a + side * 0.6)) }
    ctx.stroke()
    if (!still && !dead) grains(ctx, M, 'out:' + u.id, now, u.speed, from, to, C.text, 1.7, true)
  })
  // the ones pointed at
  if (M.lit?.size) {
    ctx.globalAlpha = 1; ctx.strokeStyle = dead ? C.dim : C.hi; ctx.lineWidth = 1.5
    for (const p of M.order) if (M.lit.has(p.key)) { const at = pos.get(p.key) || p; circle(at.x, at.y, (sizeOf(p) + 4) * k); ctx.stroke() }
  }
  // this Mote: the square of the loader. Filled only while something arrives
  ctx.globalAlpha = 1
  const h = 7; const x = Math.round(G.cx) - h; const y = Math.round(G.cy) - h
  ctx.fillStyle = C.bg; ctx.fillRect(x - 3, y - 3, 2 * h + 6, 2 * h + 6)
  if (!dead && [...M.fetches.values()].some(f => f.status === 'fetching' && f.down > 0)) { ctx.fillStyle = C.accent; ctx.fillRect(x, y, 2 * h, 2 * h) } else {
    ctx.strokeStyle = dead ? C.grey : M.state === 'ready' ? C.lo : C.ctl; ctx.lineWidth = 2; ctx.strokeRect(x + 1, y + 1, 2 * h - 2, 2 * h - 2)
  }
}
/** One dot; three of them for a whole album. */
function dot (ctx, p, x, y, k) {
  const one = (dx, dy, r) => { ctx.moveTo(x + dx + r, y + dy); ctx.arc(x + dx, y + dy, r, 0, TAU) }
  if (p.album) { one(0, -3.1 * k, 2.3 * k); one(-2.9 * k, 2 * k, 2.3 * k); one(2.9 * k, 2 * k, 2.3 * k) } else one(0, 0, sizeOf(p) * k)
}
function grains (ctx, M, key, now, rate, from, to, colour, r, fades) {
  let g = M.grains.get(key)
  if (!g) M.grains.set(key, g = [])
  while (g.length && now - g[0] >= GRAIN_MS) g.shift()
  if (rate > 0 && (!g.length || now - g[g.length - 1] >= grainEvery(rate) * (fades ? 0.55 : 1)) && g.length < 3) g.push(now)
  ctx.fillStyle = colour
  for (const t0 of g) {
    const t = (now - t0) / GRAIN_MS; const u = fades ? t : t * t
    ctx.globalAlpha = Math.min(1, t * 6) * (fades ? 1 - t * t * t : 1)
    ctx.beginPath(); ctx.arc(from.x + (to.x - from.x) * u, from.y + (to.y - from.y) * u, r, 0, TAU); ctx.fill()
  }
}
