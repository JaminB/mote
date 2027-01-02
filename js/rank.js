// How well a search result fits what was typed, and how well it will play here. Pure: no page, no clock, no network.
//
//   likeness(q, c)   0..1, how well the name fits (q: parseQuery's)
//   streams(c, me)   0..1 or null (nobody knows), and the two words that say why
//   rank(q, c, me)   one number to sort by: the name first, streaming among equals
//
// Names come from strangers (a plugin's row, a linked library), so every one is cut before anything is compared.
import { fold, tokens as cut } from './query.js'

export const W = {
  exact: 1, prefix: 0.9, typo1: 0.8, typo2: 0.6, typo1Min: 4, typo2Min: 8,
  missCap: 0.6, tightBase: 0.7, tightGain: 0.3, order: 0.92,
  year: { same: 1, unknown: 0.93, near: 0.9, other: 0.75 },
  ep: { same: 1, season: 0.9, other: 0.5, none: 0.7 },
  tiers: [0.95, 0.7, 0.45], dead: 0.05,
  stream: 600, match: 400, unknown: 0.4,
  here: 1, herePart: 0.95, mote: 0.92, moteOff: 0.1, claimCap: 0.7, claimZero: 0.1,
  convert: 0.8, cannot: 0.2, limitCap: 0.2, line: 0.7,
  A: -2, B: 0.89, C: 0.22, NEED0: 1048576, NEED_DEFAULT: 1048576, NEED_MIN: 153600, NEED_MAX: 12582912
}
// characters of a name, words of a name, characters of a word, words typed
export const RANK_LIMITS = { name: 300, words: 40, word: 40, typed: 12, kept: 20000 }
const STOP = new Set(['the', 'a', 'an', 'of', 'and'])

// the same names come back with every key typed
const KNOWN = new Map()
/** The words of a name, folded. */
export function nameWords (s) {
  const name = String(s ?? '').slice(0, RANK_LIMITS.name)
  let out = KNOWN.get(name)
  if (!out) {
    if (KNOWN.size >= RANK_LIMITS.kept) KNOWN.clear()
    out = cut(name).slice(0, RANK_LIMITS.words).map(t => t.slice(0, RANK_LIMITS.word))
    KNOWN.set(name, out)
  }
  return out
}

/** How many letters to change, add, drop or swap with a neighbour; past max it says max + 1. */
export function edits (a, b, max = Infinity) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return Math.min(d[a.length][b.length], max + 1)
}

const SHORT = /^\d{1,2}$/
/** "long harbor 1998 s02e05", "lanterns season 2" -> { words, year, season, episode } */
export function parseQuery (text) {
  const q = { words: [], year: null, season: null, episode: null }
  const all = nameWords(text)
  for (let i = 0; i < all.length; i++) {
    const t = all[i]
    // a season in words, beside something else that was typed
    const s = all.length > 2 && t === 'season' && SHORT.test(all[i + 1]) ? [1, all[++i]] : all.length > 1 && /^s(\d{1,2})$/.exec(t)
    if (s) {
      q.season = +s[1]
      if (all[i + 1] === 'episode' && SHORT.test(all[i + 2])) { q.episode = +all[i + 2]; i += 2 }
      continue
    }
    const m = /^s(\d{1,2})e(\d{1,3})$/.exec(t) || /^(\d{1,2})x(\d{2,3})$/.exec(t)
    if (m) { q.season = +m[1]; q.episode = +m[2] } else if (/^(19|20)\d\d$/.test(t) && all.length > 1 && q.year == null) q.year = +t
    else q.words.push(t)
  }
  const strong = q.words.filter(w => !STOP.has(w))
  if (strong.length) q.words = strong
  q.words = q.words.slice(0, RANK_LIMITS.typed)
  return q
}

const NUMBER = /^\d+$/
/** How well one typed word fits one word of a name. last: more of it may still be typed. */
export function wordFit (w, t, last = false) {
  if (w === t) return W.exact
  if (NUMBER.test(w) || NUMBER.test(t)) return 0 // a number is never a spelling mistake of another
  if (last && w.length >= 2 && t.startsWith(w)) return W.prefix
  if (w.length < W.typo1Min) return 0
  const d = edits(w, t, w.length >= W.typo2Min ? 2 : 1)
  return d === 1 ? W.typo1 : d === 2 && w.length >= W.typo2Min ? W.typo2 : 0
}

const round = x => Math.round(x * 1000) / 1000
/** q: parseQuery's; c: { title, year?, season?, episode? } -> 0..1 */
export function likeness (q, c) {
  if (!q.words.length) return 0
  const qHas = new Set(q.words)
  const title = nameWords(c.title).filter(t => !STOP.has(t) || qHas.has(t))
  if (!title.length) return 0
  const used = new Set(); const at = []
  let sum = 0; let miss = false
  q.words.forEach((w, n) => {
    let best = 0; let where = -1
    title.forEach((t, i) => {
      const f = wordFit(w, t, n === q.words.length - 1)
      if (f > best || (f === best && f > 0 && used.has(where) && !used.has(i))) { best = f; where = i }
    })
    if (best === 0) miss = true; else { used.add(where); at.push(where) }
    sum += best
  })
  if (!sum) return 0
  let m = sum / q.words.length
  if (miss) m = Math.min(m, W.missCap)
  m *= W.tightBase + W.tightGain * used.size / title.length
  if (at.some((p, i) => i && p < at[i - 1])) m *= W.order
  if (q.year != null) m *= c.year == null ? W.year.unknown : c.year === q.year ? W.year.same : Math.abs(c.year - q.year) === 1 ? W.year.near : W.year.other
  if (q.season != null) m *= c.season == null ? W.ep.none : c.season !== q.season ? W.ep.other : (c.episode == null) !== (q.episode == null) ? W.ep.season : q.episode == null ? W.ep.same : c.episode === q.episode ? W.ep.same : W.ep.other
  return round(Math.min(1, m))
}
/** The best of a work's names: its title, other titles it goes by, who made it, and both together. */
export function nameFit (q, c) {
  const names = [c.title, ...(c.also || []), ...(c.by ? [c.by, c.by + ' ' + c.title] : [])]
  return Math.max(...names.map(title => likeness(q, { ...c, title })))
}

const need = c => c.size > 0 ? Math.min(W.NEED_MAX, Math.max(W.NEED_MIN, c.size / (c.dur > 0 ? c.dur : 5400))) : W.NEED_DEFAULT
const curve = (seeds, n) => 1 / (1 + Math.exp(-(W.A + W.B * Math.log2(1 + seeds) - W.C * Math.log2(n / W.NEED0))))
const checked = n => n >= 75 ? 'streams well' : n >= 50 ? 'should stream' : n >= 25 ? 'may buffer' : n >= 1 ? 'few sources' : 'no sources'
const fetched = n => n >= 50 ? 'opens quickly' : n >= 1 ? 'few sources' : 'no sources' // a book to read does not stream
/**
 * c: { here: 'whole' | 'part' | null, mote: { name, on } | null (holds it whole), health: 0..100 | null (checked),
 *      seeds: n | null (the site's word), size, dur, plays: 'convert' | false | null, reads (a book, in the reader), private }
 * me: { limit, peak } in bytes a second -> { s: 0..1 | null, reason }
 */
export function streams (c, me = {}) {
  let s = null; let reason = ''
  const local = c.here || c.mote?.on
  if (c.here === 'whole') { s = W.here; reason = c.reads ? 'opens at once' : 'plays at once' } else if (c.here) { s = W.herePart; reason = 'partly here' } else if (c.mote?.on) { s = W.mote; reason = 'on ' + c.mote.name } else if (c.health != null) { s = c.health / 100; reason = (c.reads ? fetched : checked)(c.health) } else if (c.seeds != null) {
    s = c.seeds === 0 ? W.claimZero : Math.min(W.claimCap, curve(c.seeds, need(c)))
    reason = c.seeds === 0 ? 'no sources' : c.seeds < 10 ? 'few sources' : 'many sources'
  } else if (c.mote) { s = W.moteOff; reason = c.mote.name + ' is off' } else if (c.private) reason = 'private'
  if (s != null && !local) {
    const n = need(c)
    if (me?.limit && n > 0.9 * me.limit) { s = Math.min(s, W.limitCap); reason = 'over your limit' } else if (me?.peak && n > 1.5 * me.peak) { s *= W.line; reason = 'big for this line' }
  }
  if (s != null && c.plays === 'convert') s *= W.convert
  if (c.plays === false) { s = (s ?? W.unknown) * W.cannot; reason = 'will not play here' }
  return { s: s == null ? null : round(s), reason }
}

/** m given: how well the name fits is known already (a library's own index found it by a file's name). */
export function rank (q, c, me, m = likeness(q, c)) {
  const { s, reason } = streams(c, me)
  let tier = m >= W.tiers[0] ? 3 : m >= W.tiers[1] ? 2 : m >= W.tiers[2] ? 1 : 0
  if (tier > 1 && s != null && s <= W.dead) tier--
  return { key: tier * 1000 + Math.round(W.stream * (s ?? W.unknown) + W.match * m), tier, m, s, reason }
}
const text = (a, b) => a < b ? -1 : a > b ? 1 : 0
/** { r: rank(), c: { title, id, inLib, copies } }. Ties: the closer name, what the library holds, more copies, the name, the id. */
export const order = (a, b) => b.r.key - a.r.key || b.r.m - a.r.m || (b.c.inLib ? 1 : 0) - (a.c.inLib ? 1 : 0) ||
  (b.c.copies || 1) - (a.c.copies || 1) || text(fold(a.c.title), fold(b.c.title)) || text(String(a.c.id), String(b.c.id))

/** The title meant by a mistyped search: the nearest of them, each typed word within two mistakes; null for none. */
export function nearest (query, titles) {
  const { words } = parseQuery(query)
  if (!words.length) return null
  let best = null; const whole = words.join('')
  for (const title of titles) {
    const ts = nameWords(title)
    let hit = 0; let off = 0
    const d = whole.length >= W.typo2Min ? edits(whole, ts.join(''), 2) : 3 // written as one word, or cut in another place
    if (d <= 2) { hit = words.length; off = d }
    else for (const w of words) {
      if (w.length < W.typo1Min) continue
      const d = Math.min(3, ...ts.map(t => NUMBER.test(t) ? 3 : edits(w, t, 2)))
      if (d <= 2 && d < w.length / 2) { hit++; off += d }
    }
    if (hit && (!best || hit > best.hit || (hit === best.hit && (off < best.off || (off === best.off && ts.length < best.n))))) best = { hit, off, n: ts.length, title }
  }
  if (!best || best.hit * 2 < words.length) return null
  const said = fold(best.title).replace(/^(?:the|a|an)\s+/, '')
  return said === fold(query).trim() ? null : said
}
