// The filters of the search: which there are, which words of the field mean one, and which are worth showing. Pure.
//
// A filter is one short key: "kind:film", "now", "small", "at:here", "at:plug", "at:<a linked Mote's id>", "res:1080p",
// "form:mp3", "lang:de", "year:1998". A work is as ranked() of js/works.js gives it; what is left of it has the copies left.
import { fold } from './query.js'
import { GROUPS } from './works.js'

const GB = 1e9
export const CHIPS_SHOWN = 7 // besides the ones that are on; the rest behind "more"
const LANGS_SHOWN = 6
const RES = ['4k', '1080p', '720p', '480p']
const WORDS = [
  [/^(?:4k|2160p)$/, 'res:4k'], [/^1080p$/, 'res:1080p'], [/^720p$/, 'res:720p'], [/^480p$/, 'res:480p'],
  [/^(?:flac|lossless)$/, 'form:lossless'], [/^(?:films|movies)$/, 'kind:film'], [/^shows$/, 'kind:show'],
  [/^(?:albums|music)$/, 'kind:music'], [/^(?:books|audiobooks)$/, 'kind:book']
]

/**
 * The words of the field that are filters, and the rest. motes: [{ id, name }], for "on desk". One word alone is a search,
 * never a filter. -> { keys: Set, words: what is searched for, at: [{ key, from, to, words }] the places of those words, and the words }
 */
export function readTyped (text, motes = []) {
  const ws = wordsOf(text); const at = places(ws, motes)
  const taken = new Set(at.flatMap(x => Array.from({ length: x.to - x.from }, (_, n) => x.from + n)))
  const rest = ws.filter((_, i) => !taken.has(i))
  // "4k" or "music" alone, or nothing but such words: they are what is searched for
  if (!rest.some(w => !/^-/.test(w))) return { keys: new Set(), words: ws.join(' '), at: [] }
  for (const x of at) x.words = ws.slice(x.from, x.to).map(fold)
  return { keys: new Set(at.map(x => x.key)), words: rest.join(' '), at }
}
/** What plugins and networks are sent: all that was typed but "on <a linked Mote's name>". Such a name leaves to nobody, also when nothing else was typed. */
export function outgoing (text, motes = []) {
  const ws = wordsOf(text); const gone = places(ws, motes).filter(x => x.mote)
  return ws.filter((_, i) => !gone.some(x => i >= x.from && i < x.to)).join(' ')
}
const wordsOf = text => String(text ?? '').trim().split(/\s+/).filter(Boolean)
// how many of the words from i on are this name: its first word (or three letters of it), then as many of the others as stand there
function nameLength (ws, i, name) {
  const ns = fold(name).split(/\s+/).filter(Boolean); const first = fold(ws[i])
  if (first.length < 2 || !ns.length || !(ns[0] === first || (first.length > 2 && ns[0].startsWith(first)))) return 0
  let n = 1
  while (n < ns.length && ws[i + n] && (fold(ws[i + n]) === ns[n] || (i + n === ws.length - 1 && ns[n].startsWith(fold(ws[i + n]))))) n++ // the last one may not be typed to its end
  return n
}
function places (ws, motes) {
  const at = []
  let quoted = false
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i].toLowerCase(); const marks = w.split('"').length - 1; const inside = quoted || marks > 0
    if (marks % 2) quoted = !quoted
    if (inside) continue // "the music room" is a name
    if (w === 'on' && ws[i + 1]) {
      const name = fold(ws[i + 1])
      const best = motes.map(m => ({ id: m.id, n: nameLength(ws, i + 1, m.name) })).reduce((a, b) => b.n > a.n ? b : a, { n: 0 })
      if (best.n) { at.push({ key: 'at:' + best.id, from: i, to: i + 1 + best.n, mote: true }); i += best.n; continue }
      if (/^(?:here|this)$/.test(name)) { at.push({ key: 'at:here', from: i, to: i + 2 }); i++; continue }
    }
    const hit = WORDS.find(([re]) => re.test(w))
    if (hit) at.push({ key: hit[1], from: i, to: i + 1 })
  }
  return at
}
/** The field without the words that stand for this filter. */
export function without (text, key, motes) {
  const gone = readTyped(text, motes).at.filter(x => x.key === key)
  return String(text).trim().split(/\s+/).filter((_, i) => !gone.some(x => i >= x.from && i < x.to)).join(' ')
}

let names = null
/** A language's name in English, or its letters. */
export function langWord (code) {
  try {
    names ||= new Intl.DisplayNames(['en'], { type: 'language' })
    return names.of(code) || code
  } catch { return code }
}
const isAt = (c, id) => c.from.some(s => id === 'here' ? s.kind === 'here' : id === 'plug' ? s.kind === 'plugin' : s.kind === 'mote' && s.id === id)
/** key -> { label, work?(w), copy?(c) } */
export function filterOf (key, motes = []) {
  const at = key.indexOf(':'); const k = at < 0 ? key : key.slice(0, at); const v = at < 0 ? '' : key.slice(at + 1)
  if (k === 'now') return { label: 'plays at once', copy: c => c.here === 'whole' || !!c.mote?.on }
  if (k === 'small') return { label: 'under 2 GB', copy: c => c.size != null && c.size < 2 * GB }
  if (k === 'kind') return { label: GROUPS.find(g => g[0] === v)?.[1] || v, work: w => w.kind === v }
  if (k === 'res') return { label: v, copy: c => c.res === v || (v === '480p' && c.res === '576p') }
  if (k === 'form') return { label: v, copy: c => c.form === v }
  if (k === 'lang') return { label: langWord(v), copy: c => c.lang === v }
  if (k === 'year') return { label: v, work: w => String(w.year) === v }
  return { label: v === 'here' ? 'this Mote' : v === 'plug' ? 'plugins' : motes.find(m => m.id === v)?.name || 'a linked Mote', copy: c => isAt(c, v) }
}
/**
 * What is left of the works with these filters; a work keeps its place and only the copies that fit.
 * soft: the filters that were only typed. They do not hide a work whose name has the word (works.js ranked: free).
 */
export function apply (works, keys, motes = [], soft = null) {
  const all = [...keys].map(k => ({ ...filterOf(k, motes), soft: soft?.has(k) ? k : null }))
  if (!all.length) return works
  const ofWork = all.filter(t => t.work); const ofCopy = all.filter(t => t.copy)
  const out = []
  for (const w of works) {
    const not = t => t.soft && w.free?.has(t.soft)
    if (!ofWork.every(t => not(t) || t.work(w))) continue
    const copies = ofCopy.length ? w.copies.filter(c => ofCopy.every(t => not(t) || t.copy(c))) : w.copies
    if (copies.length) out.push(copies.length === w.copies.length ? w : { ...w, copies, r: copies[0].r })
  }
  return out
}
const copiesIn = works => works.reduce((n, w) => n + w.copies.length, 0)
const counted = list => [...list.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1])

/**
 * The chips above the results: those that are on first, then each that would leave fewer works or copies, and more than
 * none. on: the keys that are on (pressed or typed). -> [{ key, label, on, n: works left, or copies of a lone work }]
 */
export function chips (works, on, motes = [], soft = null) {
  const now = apply(works, on, motes, soft)
  const kinds = new Set(now.map(w => w.kind))
  const may = []
  if (![...on].some(k => k.startsWith('kind:'))) may.push(...GROUPS.filter(([k]) => k !== 'other' && kinds.has(k)).map(([k]) => 'kind:' + k))
  may.push('now', 'at:here', ...motes.map(m => 'at:' + m.id), 'at:plug')
  if (kinds.size === 1) {
    const [kind] = kinds
    const langs = () => counted(now.flatMap(w => w.copies.map(c => c.lang)).filter(Boolean)).slice(0, LANGS_SHOWN).map(([l]) => 'lang:' + l)
    if (kind === 'film' || kind === 'show') may.push(...RES.map(r => 'res:' + r), 'small', ...langs())
    if (kind === 'music') may.push('form:lossless', 'form:mp3')
    if (kind === 'book') may.push(...langs())
    const years = [...new Set(now.map(w => w.year).filter(Boolean))].sort()
    if (kind !== 'other' && years.length > 1 && years.length <= 4) may.push(...years.map(y => 'year:' + y))
  }
  const have = copiesIn(now)
  const out = [...on].map(key => ({ key, label: filterOf(key, motes).label, on: true, n: now.length }))
  for (const key of may) {
    if (on.has(key)) continue
    const left = apply(now, [key], motes)
    const n = copiesIn(left)
    if (!left.length || (left.length === now.length && n === have)) continue
    out.push({ key, label: filterOf(key, motes).label, on: false, n: now.length > 1 ? left.length : n })
  }
  return out
}
/** A press on a chip. on: the pressed ones; one kind at a time. -> the new Set of pressed ones */
export function press (on, key) {
  const next = new Set(on)
  if (next.delete(key)) return next
  const k = key.split(':')[0]
  if (['kind', 'res', 'form', 'year', 'lang'].includes(k)) for (const x of on) if (x.startsWith(k + ':')) next.delete(x)
  return next.add(key)
}
