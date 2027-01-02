// Search in the book: over the words the reader shows, on this device, in small steps, and nothing of it is kept beyond the
// open book. A hit is a place as bookplace.js counts it. Case and accents are not looked at; a whole word goes before a part
// of one. Pure; readsearch.js draws.

export const FIND = { held: 16e6, hits: 500, slice: 12, chunk: 32_768, before: 40, after: 60, query: 200 }

const BLOCK = new Set('address article aside blockquote br caption dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section table tbody td tfoot th thead tr ul'.split(' '))
const BREAK = '\u0001' // between two blocks: no hit runs across it
// marks that are left out: the accents of Latin, Greek and Cyrillic, and the points of Arabic and Hebrew. Not the marks
// that make another letter, as in Japanese or the scripts of India
const ACCENT = /[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670\u00ad]/g
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u
const WORD = /[\p{L}\p{N}\p{M}]/u

const known = new Map()
function foldChar (ch) {
  let out = known.get(ch)
  if (out === undefined) {
    out = /^\s$/u.test(ch) ? ' ' : ch === 'й' || ch === 'Й' ? 'й' : /^[‘’ʼ]$/.test(ch) ? "'" : /^[“”„]$/.test(ch) ? '"' : ch.normalize('NFKD').replace(ACCENT, '').normalize('NFC').toLowerCase()
    if (known.size < 5000) known.set(ch, out)
  }
  return out
}

/**
 * A text as it is compared: { f, at } where at[i] is the place in the text of f's i-th unit, or null when each stands where
 * it stood. pause(): between two chunks of a long one.
 */
export async function fold (text, pause = null) {
  if (!/[^ -~\n\r\t]|\s\s/.test(text)) return { f: text.toLowerCase().replace(/\s/g, ' '), at: null }
  const out = []
  const at = []
  let space = false
  let next = FIND.chunk
  for (let i = 0; i < text.length;) {
    if (pause && i >= next) { next = i + FIND.chunk; await pause() }
    const ch = String.fromCodePoint(text.codePointAt(i))
    const f = foldChar(ch)
    if (f === ' ') {
      if (!space) { out.push(' '); at.push(i) }
      space = true
    } else if (f) {
      out.push(f)
      for (let k = 0; k < f.length; k++) at.push(i + k < i + ch.length ? i + k : i + ch.length - 1)
      space = false
    }
    i += ch.length
  }
  at.push(text.length)
  return { f: out.join(''), at }
}

/** A clean tree (a chapter) -> { text, segs: [[where in text, count in the chapter, length]] }: what is shown of it. */
export function shownText (root) {
  const parts = []
  const segs = []
  let n = 0
  const brk = () => { if (parts.length && parts.at(-1) !== BREAK) { parts.push(BREAK); n++ } }
  const walk = node => {
    if (node.text != null) {
      if (!node.text || node.at == null) return
      segs.push([n, node.at, node.text.length])
      parts.push(node.text); n += node.text.length
      return
    }
    if (node.style?.display === 'none' || node.style?.visibility === 'hidden') return
    const block = BLOCK.has(node.tag)
    if (block) brk()
    for (const c of node.children ?? []) walk(c)
    if (block) brk()
  }
  walk(root)
  return { text: parts.join(''), segs }
}

/** The chapter's count of the i-th unit of the shown text. */
function countAt (segs, i) {
  let lo = 0; let hi = segs.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid][0] <= i) lo = mid; else hi = mid - 1 }
  const [from, at, len] = segs[lo]
  return at + Math.max(0, Math.min(len - 1, i - from))
}

const charBefore = (s, i) => i <= 0 ? '' : /[\udc00-\udfff]/.test(s[i - 1]) ? s.slice(i - 2, i) : s[i - 1]
const charAt = (s, i) => i >= s.length ? '' : String.fromCodePoint(s.codePointAt(i))
const joins = (a, b) => WORD.test(a) && WORD.test(b) && !UNSPACED.test(a) && !UNSPACED.test(b)
/** Is the stretch a whole word (or words)? In scripts without spaces every character is one. */
export const isWhole = (s, from, to) => !joins(charBefore(s, from), charAt(s, from)) && !joins(charBefore(s, to), charAt(s, to))

const flat = s => s.replaceAll(BREAK, ' ').replace(/\s+/g, ' ')
/** The line of text around a hit: { before, word, after }, cut at a space and within its paragraph. */
export function context (text, from, to) {
  let before = text.slice(Math.max(0, from - FIND.before), from)
  const cut = from > FIND.before
  before = before.slice(before.lastIndexOf(BREAK) + 1)
  if (cut && before.length === FIND.before) before = '…' + before.replace(/^\S*\s/, '')
  let after = text.slice(to, to + FIND.after)
  const end = after.indexOf(BREAK)
  if (end >= 0) after = after.slice(0, end)
  else if (to + FIND.after < text.length) after = after.replace(/\s\S*$/, '') + '…'
  return { before: flat(before), word: flat(text.slice(from, to)), after: flat(after) }
}

/** Every hit of a folded query in one folded item, in order: (from, to in the text, whole). */
export function * matches ({ f, at }, q) {
  for (let i = f.indexOf(q); i >= 0; i = f.indexOf(q, i + q.length)) {
    const from = at ? at[i] : i
    const to = at ? at[i + q.length - 1] + 1 : i + q.length
    yield { from, to, whole: isWhole(f, i, i + q.length) }
  }
}

/**
 * The search of one book. count: of its items; load(i): the item's clean tree or null; total: characters of the book;
 * pause(): a promise, between two steps. Items are held while the book has at most FIND.held characters; a longer one is
 * read from the file again for every search.
 * -> { find(query, { stale, reading }) -> { hits, more } | null when stale() said so; held() }
 * hits: whole words first, then parts of words, each in the order of the book:
 * { item, at, to (chapter counts), whole, before, word, after }
 */
export function createFinder ({ count, load, total, pause = () => Promise.resolve(), now = Date.now }) {
  const keep = total <= FIND.held
  const cache = new Map()
  let mark = now()
  const step = async () => { if (now() - mark >= FIND.slice) { await pause(); mark = now() } }
  async function item (i, reading) {
    const had = cache.get(i)
    if (had) return had
    reading?.()
    await pause()
    const root = await load(i)
    const shown = root ? shownText(root) : { text: '', segs: [] }
    const made = { ...shown, ...await fold(shown.text, pause) }
    if (keep) cache.set(i, made)
    mark = now()
    return made
  }
  return {
    held: () => cache.size,
    async find (query, { stale = () => false, reading = null } = {}) {
      const q = (await fold(String(query).slice(0, FIND.query).trim())).f
      const whole = []
      const part = []
      if (q) {
        for (let i = 0; i < count && whole.length <= FIND.hits; i++) {
          const it = await item(i, reading)
          if (stale()) return null
          for (const m of matches(it, q)) {
            const list = m.whole ? whole : part
            if (list.length <= FIND.hits) list.push({ item: i, at: countAt(it.segs, m.from), to: countAt(it.segs, m.to - 1) + 1, whole: m.whole, ...context(it.text, m.from, m.to) })
            if (whole.length > FIND.hits) break
            await step()
            if (stale()) return null
          }
          await step()
        }
      }
      const all = [...whole, ...part]
      return { hits: all.slice(0, FIND.hits), more: all.length > FIND.hits }
    }
  }
}

/** The reader's own notes that hold the query: rows of a mark [id, kind, c0, c1, at, quote, note]. -> [{ c, before, word, after, note: true }] */
export async function findNotes (rows, query) {
  const q = (await fold(String(query).slice(0, FIND.query).trim())).f
  const out = []
  if (!q) return out
  for (const row of rows ?? []) {
    const note = typeof row[6] === 'string' ? row[6] : ''
    const m = note && matches(await fold(note), q).next().value
    if (m) out.push({ c: row[2], note: true, ...context(note, m.from, m.to) })
  }
  return out
}

export const FIND_TEXT = {
  title: 'search in this book',
  field: 'words to find',
  reading: 'Reading the book for the first search…',
  searching: 'searching…',
  note: 'your note',
  part: 'inside other words',
  more: 'and more: add a word to narrow it.',
  nothing: q => `Nothing in this book for "${q}".`,
  count: (n, more) => `${n}${more ? ' and more' : ''} ${n === 1 && !more ? 'place' : 'places'} · nothing you type here leaves this device`
}
