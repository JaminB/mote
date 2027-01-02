// Reads a book's own timing: some EPUBs say which words are spoken when (media overlays, one SMIL file to a chapter). It is a
// stranger's list of numbers about a stranger's sound: read within bounds, only from inside the book, and the sound it names is
// never looked for. Whether it counts for a recording is timingfit.js's to say. Pure.
import { itemDoc, startsOf } from './bookplace.js'
import { bodyIn } from './bookclean.js'
import { parseDocument } from './source-dom.js'
import { resolvePath } from './epub.js'
import { TIMING } from './timingfit.js'

/** "0:01:02.5", "62.5s", "1.5min", "200ms", "npt=62.5s" -> seconds, or null */
export function clock (s) {
  const t = String(s ?? '').trim().slice(0, 40).replace(/^npt=/, '')
  const m = /^(?:(?:(\d{1,4}):)?(\d{1,3}):)?(\d{1,7}(?:\.\d{1,20})?)(h|min|s|ms)?$/.exec(t)
  if (!m || (m[2] != null && m[4])) return null
  const secs = m[2] != null ? (+(m[1] ?? 0)) * 3600 + m[2] * 60 + +m[3] : m[3] * ({ h: 3600, min: 60, ms: 0.001 }[m[4]] ?? 1)
  return secs <= TIMING.seconds ? secs : null
}

const local = s => s.slice(s.lastIndexOf(':') + 1).toLowerCase()
const attr = (node, name) => { const k = Object.keys(node.attrs).find(k => local(k) === name.toLowerCase()); return k === undefined ? '' : node.attrs[k] }

/** One timing file -> [{ text: { name, hash }, sound: a name that is only ever compared, t0, t1 }], in its order, at most `max`. */
function clipsOf (book, name, raw, max) {
  const out = []
  const walk = node => {
    for (const c of node.children) {
      if (!c.tag || out.length >= max) continue
      if (local(c.tag) !== 'par') { walk(c); continue }
      const [text, audio] = ['text', 'audio'].map(n => c.children.find(x => x.tag && local(x.tag) === n))
      if (!text || !audio) continue
      const to = book.find(name, attr(text, 'src')); const src = attr(audio, 'src').trim(); const sound = src && resolvePath(name, src)?.name
      const t0 = clock(attr(audio, 'clipbegin') || '0'); const t1 = clock(attr(audio, 'clipend'))
      if (to?.hash && sound && t0 != null && t1 > t0) out.push({ text: to, sound, t0, t1 })
    }
  }
  walk(parseDocument(raw, 'xml', () => {}, { input: TIMING.input, elements: TIMING.marks, depth: 64 }))
  return out
}

// What the parser takes a step for, counted before it takes any
function marksIn (s, max) {
  let n = 0; let gap = false
  for (let i = 0; i < s.length && n <= max; i++) {
    const c = s.charCodeAt(i); const space = c <= 32
    if (c === 60 || c === 61 || c === 47 || (space && !gap)) n++ // < = /
    gap = space
  }
  return n
}

const BLOCK = /^(?:p|div|li|blockquote|section|article|td|dd|dt|body)$/
const MORE = /[.!?\u2026]["'\u201d\u2019\u00bb)\]]*\s+["'\u201c\u2018\u00ab([]*\p{Lu}/u // one sentence ends and another begins
/** Where the ids in `want` stand in a parsed chapter: a Map of id -> [from, to, kind], in characters as bookplace.js counts them. */
function spansIn (doc, want) {
  const out = new Map()
  const open = [] // the blocks around, each with the text read in it while it may still be one sentence
  let at = 0
  const walk = node => {
    for (const c of node.children) {
      if (c.text != null) { at += c.text.length; for (const o of open) if (o.text.length <= TIMING.sentence) o.text += c.text.slice(0, TIMING.sentence + 1); continue }
      const id = c.attrs?.id?.trim()
      const mine = id && want.has(id) && !out.has(id) ? { from: at, text: '' } : null
      if (mine) { out.set(id, null); open.push(mine) }
      walk(c)
      if (!mine) continue
      open.pop()
      const n = at - mine.from
      const block = BLOCK.test(local(c.tag))
      out.set(id, [mine.from, at, n <= TIMING.sentence && !(block && MORE.test(mine.text.trim())) ? 1 : block && n <= TIMING.paragraph ? 2 : 0])
    }
  }
  walk(bodyIn(doc).body)
  return out
}

// The longest row in which the times go forward: one entry that lies costs itself and not the rest. -> their numbers
function forward (times) {
  const ends = []; const by = new Int32Array(times.length)
  times.forEach((t, i) => {
    let lo = 0; let hi = ends.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[ends[mid]] <= t) lo = mid + 1; else hi = mid }
    by[i] = lo ? ends[lo - 1] : -1
    ends[lo] = i
  })
  const out = []
  for (let i = ends.at(-1) ?? -1; i >= 0; i = by[i]) out.push(i)
  return out.reverse()
}

/**
 * Reads what a book says of its own timing. facts: what was counted of it. pause(): a promise, between two files; signal: stops it.
 * -> a promise of the record above; without rows where there is nothing of use in it, which is kept as well: it is not read again
 */
export async function readTiming (book, facts, { pause = async () => {}, signal, now = Date.now } = {}) {
  const nothing = { v: 1, f: facts.f, n: facts.n, at: now(), files: [], rows: new Int32Array(0) }
  const sizes = book.timings.map(book.size)
  if (!sizes.length || sizes.length > TIMING.lists || Math.max(...sizes) > TIMING.input || sizes.reduce((a, b) => a + b) > TIMING.all) return nothing
  const clips = []
  for (const name of book.timings) {
    if (clips.length >= TIMING.entries) break
    signal?.throwIfAborted()
    let raw
    try { raw = await book.text(name, TIMING.input) } catch (err) {
      if (!err.code || err.code === 'incomplete') throw err // the file could not be read: another time
      return nothing
    }
    if (marksIn(raw, TIMING.marks) > TIMING.marks) return nothing
    for (const c of clipsOf(book, name, raw, TIMING.entries - clips.length)) clips.push(c)
    await pause()
  }
  if (!clips.length) return nothing
  const starts = startsOf(facts.s)
  const wants = new Map()
  for (const c of clips) { if (!wants.has(c.text.name)) wants.set(c.text.name, new Set()); wants.get(c.text.name).add(c.text.hash) }
  const spans = new Map() // the file's name -> where its ids stand, in the book
  for (const [i, item] of book.spine.entries()) {
    if (!wants.has(item.name) || spans.has(item.name)) continue
    signal?.throwIfAborted()
    const doc = await itemDoc(book, item, () => signal?.throwIfAborted())
    const found = doc ? spansIn(doc, wants.get(item.name)) : new Map()
    spans.set(item.name, new Map([...found].map(([id, [a, b, kind]]) => [id, [starts[i] + a, starts[i] + b, kind]])))
    await pause()
  }
  const files = new Map() // a sound file's name -> [its number, its length as far as it is spoken]
  const all = []
  for (const c of clips) {
    const at = spans.get(c.text.name)?.get(c.text.hash)
    if (!at || at[1] <= at[0]) continue
    if (!files.has(c.sound)) { if (files.size >= TIMING.files) continue; files.set(c.sound, [files.size, 0]) }
    const file = files.get(c.sound); file[1] = Math.max(file[1], c.t1)
    all.push([...at, file[0], c.t0, c.t1])
  }
  const lens = [...files.values()].map(f => f[1]); const begin = startsOf(lens)
  all.sort((a, b) => a[0] - b[0] || a[3] - b[3] || a[4] - b[4])
  const good = forward(all.map(x => begin[x[3]] + x[4])).map(i => all[i])
  if (!good.length || good.length < all.length * TIMING.kept) return nothing
  const rows = []
  for (const [i, [from, to, kind, file, t0, t1]] of good.entries()) {
    const next = good[i + 1]
    const end = [Math.min(to, next?.[0] ?? to), next?.[3] === file ? Math.min(t1, next[4]) : t1]
    const c = Math.round(t0 * 100); const d = Math.round(end[1] * 100)
    if (end[0] > from && d > c) rows.push(from, end[0], file, c, d, kind)
  }
  return rows.length ? { v: 1, f: facts.f, n: facts.n, at: nothing.at, files: lens, rows: Int32Array.from(rows) } : nothing
}
