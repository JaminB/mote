// Which chapter of a book is which part of its recording, and how sure that is. Pure: names, numbers and lengths only; no
// sound is listened to and nothing is asked of anyone. What a place in one is in the other: bookspan.js.
//
// Two rules stand before any pairing. Two languages that are both known and differ: never paired, whatever was joined by hand.
// A recording in one piece: there is nothing to pair.
//
// The numbers below come from 19 public-domain books and their recordings (docs/books.md says what was measured).
import { slug } from './naming.js'
import { timeline } from './books.js'

export const PAIR = {
  entries: 6000, // chapters or parts looked at, at most
  cells: 600000, // of the table of all chapters by all parts, in one go
  join: 8, // chapters of the book in one file
  split: 4, // files of one chapter
  sure: 0.6, // a pair is taken from here on
  good: 0.9, // of the text and of the time: paired as a whole
  most: 0.75, // where the lengths speak against the numbers
  some: 0.4,
  rate: 13.9, // characters read aloud in a second, in the middle
  slow: 8,
  short: 0.6, // a recording under this share of what the words would take is shortened
  page: 1500, // characters
  agree: 0.75, // lengths that go together so well are no accident
  close: 0.97, // and so well that they need no names, over this many:
  many: 12,
  slip: 4.5, // a run of chapters fits its neighbours so much better: asked about
  doubt: 3, // and so much: only the chapter is said there
  hand: 200 // characters the changes made by hand may take (bookmarks.js MARK_LIMITS.extra, of JSON)
}
// written with a sign for a syllable or a word: fewer are read in a second (a guess, none was measured)
const DENSE = /^(?:ja|zh|ko)$/
/** Characters somebody reads aloud in a second, in this language. */
export const usualRate = lang => DENSE.test(lang) ? 5 : PAIR.rate

/* ------------------------------------------------------------- what a title says */

const ONES = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const NUMBER = new Map()
const say = (list, from = 1) => list.split(' ').forEach((w, i) => w !== '-' && NUMBER.set(w, from + i))
ONES.forEach((w, i) => NUMBER.set(w, i + 1))
say('first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth')
say('eins zwei drei vier funf sechs sieben acht neun zehn elf zwolf dreizehn vierzehn funfzehn sechzehn siebzehn achtzehn neunzehn zwanzig')
say('erste zweite dritte vierte funfte sechste siebte achte neunte zehnte elfte zwolfte dreizehnte vierzehnte funfzehnte sechzehnte siebzehnte achtzehnte neunzehnte zwanzigste')
say('un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize dix-sept dix-huit dix-neuf vingt')
say('premier deuxieme troisieme quatrieme cinquieme sixieme septieme huitieme neuvieme dixieme onzieme douzieme treizieme quatorzieme quinzieme seizieme')
say('uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciseis diecisiete dieciocho diecinueve veinte')
say('primero segundo tercero cuarto quinto sexto septimo octavo noveno decimo')
say('premiere seconde')
TENS.forEach((w, t) => {
  NUMBER.set(w, (t + 2) * 10); NUMBER.set(w.replace(/y$/, 'ieth'), (t + 2) * 10)
  ONES.slice(0, 9).forEach((o, i) => NUMBER.set(w + '-' + o, (t + 2) * 10 + i + 1))
  'first second third fourth fifth sixth seventh eighth ninth'.split(' ').forEach((o, i) => NUMBER.set(w + '-' + o, (t + 2) * 10 + i + 1))
})
const ROMAN = /^(?=[ivxlc])(?:c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/
const VALUE = { i: 1, v: 5, x: 10, l: 50, c: 100 }
const roman = s => [...s].reduce((n, ch, i) => n + (VALUE[ch] < (VALUE[s[i + 1]] ?? 0) ? -VALUE[ch] : VALUE[ch]), 0)
const ENDING = /^(.{4,}?)(?:s|r|n|m)$/ // "erstes", "zweiter"
function numberOf (w, loose = true) {
  if (/^\d{1,4}$/.test(w)) return +w
  const m = loose && /^(\d{1,4})(?:st|nd|rd|th|e|er|eme|a|b|c)$/.exec(w)
  if (m) return +m[1]
  return NUMBER.get(w) ?? NUMBER.get(ENDING.exec(w)?.[1]) ?? (ROMAN.test(w) && (loose || w.length > 1 || w === 'i' || w === 'v' || w === 'x') ? roman(w) : null)
}
const CHAPTER = /^(?:chapters?|chap|chs?|kapitel|kap|chapitres?|capitulos?|capitolo|capitoli|cap|hoofdstuk|letter|canto|stave|scene|story|tale)$/
const PART = /^(?:book|part|volume|vol|buch|teil|band|livre|partie|tome|libro|parte|act|deel|boek)$/
const SMALL = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'der', 'die', 'das', 'und', 'le', 'la', 'les', 'de', 'et', 'el', 'los', 'y', 'no', 'nr'])

// What is beside the story: NEVER is not read aloud as a rule, EXTRA may be, CREDITS are only in a recording.
const NEVER = /^(?:title ?page|half ?title|cover|(?:table of )?contents|toc|copyright.*|imprint|colophon|index|bibliography|(?:end|foot)?notes|about the (?:author|publisher|e?book).*|also by .*|other books .*|list of .*|illustrations|advertisements?|transcriber.*|.*gutenberg.*|titelseite|titel|inhalt(?:sverzeichnis)?|impressum|anmerkungen|table des matieres|couverture|notes?|indice|portada)$/
const EXTRA = /^(?:(?:(?:the )?(?:authors?|editors?|translators?|publishers?) (?:s )?)?(?:preface|foreword|introduction|introductory|afterword|postscript|note).*|preface.*|foreword.*|introduction.*|afterword.*|acknowledge?ments?|dedication|epigraph|appendix.*|glossary|vorwort|nachwort|einleitung|widmung|postface|avant propos|prologo del .*)$/
const CREDITS = /^(?:(?:(?:opening|closing|end|ending) )?credits?|(?:opening|closing) (?:credits|announcements?|music)|intro|outro|cast(?: list)?|dramatis personae.*|characters|(?:a )?preview.*|(?:audio )?sample|bonus.*|interview.*|copyright.*|end of .*)$/

/**
 * What a title says: { ch: [from, to] of chapters or null, part: the number of a book or part, piece: which piece of a chapter,
 * words: what else it says, kind: 'body' | 'extra' | 'never' | 'credits' }. sound: of a recording.
 */
export function readTitle (title, sound = false) {
  const all = slug(String(title ?? '').slice(0, 300).replace(/(\d)\s*[-\u2013\u2014]\s*(?=\d)/g, '$1 to ').replace(/&/g, ' to ')).split('-').filter(Boolean).slice(0, 40)
  const plain = all.join(' ')
  const kind = sound && CREDITS.test(plain) ? 'credits' : NEVER.test(plain) ? 'never' : EXTRA.test(plain) ? 'extra' : 'body'
  let ch = null; let part = null; let piece = null
  const words = []
  // "(2 of 3)": a piece
  const of = all.findIndex((w, i) => i > 0 && w === 'of' && /^\d{1,3}$/.test(all[i - 1]) && /^\d{1,3}$/.test(all[i + 1] ?? ''))
  if (of > 1) piece = +all.splice(of - 1, 3)[0]
  // two words that are one number: "twenty one"
  const two = i => (all[i + 1] && NUMBER.get(all[i] + '-' + all[i + 1])) ?? null
  const at = i => i < all.length ? two(i) != null ? [two(i), 2] : numberOf(all[i]) != null ? [numberOf(all[i]), 1] : null : null
  for (let i = 0; i < all.length;) {
    const w = all[i]
    const near = k => at(k) ?? (all[k] === 'the' || all[k] === 'no' || all[k] === 'number' ? at(k + 1) && [at(k + 1)[0], at(k + 1)[1] + 1] : null)
    if (CHAPTER.test(w) || PART.test(w)) {
      const n = near(i + 1)
      // "Part 2" behind a chapter is a piece of it
      if (n) {
        if (CHAPTER.test(w)) ch ??= [n[0], n[0]]; else if (ch) piece ??= n[0]; else part ??= n[0]
        i += 1 + n[1]
        // "Chapters 1 to 3", "1 and 2"
        if (CHAPTER.test(w) && /^(?:to|and|bis|a|through|und|et)$/.test(all[i] ?? '') && near(i + 1)) { const m = near(i + 1); if (m[0] > ch[0] && m[0] - ch[0] < 200) { ch[1] = m[0]; i += 1 + m[1] } }
        continue
      }
      // "First chapter", "Erstes Kapitel"
      const last = words.length && numberOf(words.at(-1))
      if (last) { words.pop(); if (CHAPTER.test(w)) ch ??= [last, last]; else part ??= last }
      i++
      continue
    }
    words.push(w)
    i++
  }
  // a number alone, or before a name: "12. The Storm", "IV", "Twelve"
  if (!ch && kind === 'body' && words.length) {
    const pairOf = NUMBER.get(words[0] + '-' + words[1])
    const one = numberOf(words[0], false)
    const first = pairOf != null ? [pairOf, 2] : one != null ? [one, 1] : null
    const alone = first && words.length === first[1]
    const lead = first && (/^\d{1,3}$/.test(words[0]) || (/^\s*[IVXLC]+\s*[.:)\u2013\u2014-]/.test(title)))
    if (alone || lead) {
      ch = [first[0], first[0]]
      words.splice(0, first[1])
      if (/^(?:to|bis)$/.test(words[0] ?? '') && /^\d{1,4}$/.test(words[1] ?? '') && +words[1] > ch[0]) { ch[1] = +words[1]; words.splice(0, 2) }
    }
  }
  return { ch, part, piece, words: [...new Set(words.filter(w => !SMALL.has(w)))].slice(0, 12), kind }
}
// 0 to 1: how alike the words of two titles are
function alike (a, b) {
  if (!a.length || !b.length) return null
  const both = a.reduce((n, w) => n + (b.includes(w) ? 1 : 0), 0)
  return both / Math.max(a.length, b.length)
}

/* ------------------------------------------------------------- the two lists */

/**
 * The chapters of a book: [{ title, c0, c1, ch, part, words, kind }]. facts: bookplace.js readText(); deep: how far down
 * the list of contents. Headings with nothing under them go to the chapter after them.
 */
export function textParts (facts, deep = 8) {
  const starts = []
  if (facts.toc.length) for (const [depth, title, c] of facts.toc) { if (depth <= deep) starts.push({ depth, title, c }) } else {
    let c = 0
    for (const len of facts.s ?? []) { if (len) starts.push({ depth: 0, title: '', c }); c += len }
  }
  starts.sort((a, b) => a.c - b.c)
  if (starts[0]?.c > 200) starts.unshift({ depth: 0, title: '', c: 0, before: true })
  const out = []
  let open = null // headings that wait for their chapter
  let part = null; let partDepth = 0
  for (const [i, e] of starts.entries()) {
    const end = starts[i + 1]?.c ?? facts.n
    const says = e.before ? { ch: null, part: null, piece: null, words: [], kind: 'never' } : readTitle(e.title)
    if (says.part != null) { part = says.part; partDepth = e.depth } else if (part != null && e.depth < partDepth) part = null
    if (end - e.c < 200 && i + 1 < starts.length && says.kind === 'body') { open ??= e.c; continue }
    out.push({ title: e.title, before: !!e.before, c0: open ?? e.c, c1: end, ...says, part: says.part ?? part })
    open = null
  }
  if (open != null && out.length) out.at(-1).c1 = facts.n
  return out.filter(x => x.c1 > x.c0)
}

/**
 * The parts of a recording: [{ title, t0, t1, at, t, file, sec, ch, part, words, kind }], seconds into the whole. v: a recording of the
 * catalog ({ chapters, marks }). null while its length is not known. A name Mote itself gave by counting is no name.
 */
export function soundParts (v) {
  const line = timeline(v.chapters)
  if (!line) return null
  const named = v.marks.length > 1
  const own = v.chapters.length > 1 ? v.chapters.map((c, n) => ({ at: n, t: 0, title: /^Chapter \d+$/.test(c.title ?? '') ? '' : c.title ?? '' })) : [{ at: 0, t: 0, title: '' }]
  const list = named ? v.marks : own
  const time = m => line.starts[m.at] + m.t
  return list.map((m, n) => ({
    title: m.title,
    t0: n ? time(m) : 0,
    t1: list[n + 1] ? Math.max(time(m), time(list[n + 1])) : line.total,
    at: m.at,
    t: n ? m.t : 0,
    ...readTitle(m.title, true)
  })).filter(x => x.t1 - x.t0 >= 1)
}

/* ------------------------------------------------------------- what was changed by hand */

// Kept behind the answer in the row of a recording: "c=file.sec" a chapter that begins there, "c" one that is not read
// aloud, "=file.sec" a part that is not in the book; numbers in base 36.
const HAND = /^([0-9a-z]{0,6})(?:=([0-9a-z]{1,4})\.([0-9a-z]{1,5}))?$/
export function readHand (text) {
  if (typeof text !== 'string' || text.length > PAIR.hand) return []
  return text.split(',').map(x => HAND.exec(x)).filter(m => m && (m[1] || m[2])).map(m => ({ c: m[1] ? parseInt(m[1], 36) : null, file: m[2] ? parseInt(m[2], 36) : null, sec: m[2] ? parseInt(m[3], 36) : null }))
}
const handText = list => list.map(({ c, file, sec }) => (c == null ? '' : c.toString(36)) + (file == null ? '' : '=' + file.toString(36) + '.' + sec.toString(36))).join(',')
/** One more change: what it takes the place of goes. -> the text to keep, or null when there is no room. */
export function putHand (text, change) {
  const same = (a, b) => a.file != null && a.file === b.file && a.sec === b.sec
  const out = handText([...readHand(text).filter(x => !(change.c != null && x.c === change.c) && !same(x, change)), change])
  return out.length > PAIR.hand - 4 ? null : out
}

/**
 * The reader says what goes with what. i: a chapter of the book, j: a part of the recording, null for "nothing". Earlier changes that
 * cannot hold beside this one go. -> the text to keep, or null when there is no room
 */
export function changeHand ({ T, A }, text, { i = null, j = null }) {
  const nth = x => ({ i: x.c == null ? null : T.findIndex(t => t.c0 === x.c), j: x.file == null ? null : A.findIndex(a => a.file === x.file && Math.abs(a.sec - x.sec) <= 2) })
  const stays = x => { const o = nth(x); return o.i == null || o.j == null || i == null || j == null || (o.i < i && o.j < j) || (o.i > i && o.j > j) }
  const a = A[j]
  return putHand(handText(readHand(text).filter(stays)), { c: i == null ? null : T[i].c0, file: a?.file ?? null, sec: a?.sec ?? null })
}

/* ------------------------------------------------------------- the pairing */

const sum = (list, f) => list.reduce((n, x) => n + f(x), 0)
function median (list) {
  if (!list.length) return null
  const s = [...list].sort((a, b) => a - b)
  return s[s.length >> 1]
}
// a file is opened and closed by words that are not in the book
const spoken = s => Math.max(1, s - 10 * Math.min(1, s / 200))
const off = (chars, secs, rate) => Math.log(chars / (rate * spoken(secs)))
const wide = secs => Math.hypot(0.12, 25 / spoken(secs))
function together (xs, ys) {
  const mx = sum(xs, x => x) / xs.length; const my = sum(ys, y => y) / ys.length
  let a = 0; let b = 0; let c = 0
  xs.forEach((x, i) => { a += (x - mx) * (ys[i] - my); b += (x - mx) ** 2; c += (ys[i] - my) ** 2 })
  return b && c ? a / Math.sqrt(b * c) : 0
}

/** 1: the names say they are one, -1: they say they are not, 0: they say nothing. words: by more than a number. */
function byName (t, a, trust = true) {
  const like = alike(t.words, a.words)
  if (like >= 0.6) return { is: 1, words: true }
  if (trust && t.ch && a.ch) {
    const same = t.ch[0] === a.ch[0] && (t.part == null || a.part == null || t.part === a.part)
    return { is: same || t.seq === a.ch[0] || (a.seq != null && a.seq === t.ch[0]) ? like != null && like < 0.2 && !same ? 0 : 1 : -1, words: false }
  }
  return { is: like != null && like < 0.2 ? -1 : 0, words: false }
}
// books that begin to count again in every part: the how-manieth chapter of all it is
function count (list) {
  const nos = list.filter(x => x.ch)
  if (!nos.some((x, i) => i && x.ch[0] < nos[i - 1].ch[0])) return
  nos.forEach((x, i) => { x.seq = i + 1 })
}

/** The best way through both lists, in order. hand: [{ i, j }] by index, null for none; trust: do the numbers count? -> [{ i0, i1, j0, j1 }] */
function align (T, A, rate, hand, trust) {
  const N = T.length; const M = A.length
  const most = Math.max(M > 400 ? 200 : M, Math.floor(PAIR.cells / (N + 1)))
  const band = Math.min(M + 1, most + 1)
  // where the table is too large, only what lies near the line from corner to corner
  const low = Int32Array.from({ length: N + 1 }, (_, i) => band > M ? 0 : Math.max(0, Math.min(M + 1 - band, Math.round(i * M / N) - (band >> 1))))
  const lo = i => low[i]
  const best = new Float64Array((N + 1) * band).fill(-Infinity)
  const from = new Uint8Array((N + 1) * band)
  const names = new Float32Array((N + 1) * band)
  const own = new Int32Array(N).fill(-2); const theirs = new Int32Array(M).fill(-2) // -2 free, -1 none, else whose
  for (const { i, j } of hand) { if (i != null) own[i] = j ?? -1; if (j != null) theirs[j] = i ?? -1 }
  const C = new Float64Array(N + 1); const S = new Float64Array(M + 1)
  const half = Math.max(1, median(T.map(t => t.c1 - t.c0)) / 2); const halfS = Math.max(1, median(A.map(a => a.t1 - a.t0)) / 2)
  const skipT = T.map((t, i) => { C[i + 1] = C[i] + t.c1 - t.c0; return own[i] === -1 ? 50 : own[i] >= 0 ? -50 : t.kind === 'never' ? 0 : t.kind === 'extra' ? -0.1 : -0.4 - 1.8 * Math.min(1, (t.c1 - t.c0) / half) })
  const skipA = A.map((a, j) => { S[j + 1] = S[j] + a.t1 - a.t0; return theirs[j] === -1 ? 50 : theirs[j] >= 0 ? -50 : a.kind === 'credits' || a.kind === 'never' ? 0 : a.kind === 'extra' ? -0.3 : -0.4 - 1.8 * Math.min(1, (a.t1 - a.t0) / halfS) })
  for (let i = 0; i < N; i++) {
    const l = lo(i)
    for (let j = l; j < Math.min(M, l + band); j++) {
      const n = byName(T[i], A[j], trust)
      const odd = T[i].kind !== A[j].kind && n.is < 1 ? (T[i].kind === 'never' || A[j].kind === 'credits' || A[j].kind === 'never' ? -3 : -0.6) : 0
      names[i * band + j - l] = (n.is === 1 ? 4 : n.is === -1 ? -3 : 0) + odd
    }
  }
  const named = (i, j) => { const k = j - lo(i); return k >= 0 && k < band ? names[i * band + k] : -1 }
  // the logarithms of every stretch once, not in every cell: off() and wide(), by how many are in one
  const logT = Array.from({ length: PAIR.join + 1 }, (_, g) => Float64Array.from({ length: N + 1 }, (_, i) => g && i >= g ? Math.log(C[i] - C[i - g]) : 0))
  const heard = f => Array.from({ length: PAIR.split + 1 }, (_, g) => Float64Array.from({ length: M + 1 }, (_, j) => g && j >= g ? f(S[j] - S[j - g]) : 0))
  const logA = heard(s => Math.log(rate * spoken(s))); const wideA = heard(wide)
  const fit = (gi, i, gj, j) => { const x = (logT[gi][i] - logA[gj][j]) / wideA[gj][j]; return 1.5 - Math.min(8, x * x / 2) }
  const gain = 5.5 + (hand.length ? 50 : 0) // more than this no pair can add: 1.5 for its length, 4 for its name
  const byHand = (i0, i1, j0, j1) => {
    let n = 0
    for (let i = i0; i < i1; i++) if (own[i] !== -2) n += own[i] === j0 && i === i0 ? 50 : -50
    for (let j = j0; j < j1; j++) if (theirs[j] !== -2 && !(theirs[j] === i0 && j === j0)) n -= 50
    return n
  }
  const some = hand.length > 0
  // a chapter whose number another part has is no part of this one
  const taken = new Set(trust ? A.filter(a => a.ch).map(a => a.ch[0]) : [])
  const before = (a, b) => { const q = b - low[a]; return q >= 0 && q < band ? best[a * band + q] : -Infinity }
  for (let i = 0; i <= N; i++) {
    const l = lo(i)
    for (let k = 0; k < band; k++) {
      const j = l + k
      if (j > M) break
      let top = i || j ? -Infinity : 0; let how = 0
      if (i) { const v = before(i - 1, j) + skipT[i - 1]; if (v > top) { top = v; how = 1 } }
      if (j) { const v = before(i, j - 1) + skipA[j - 1]; if (v > top) { top = v; how = 2 } }
      if (i && j) {
        // what the further chapters of a join, and the further files of a split, cost: added to as g grows, not counted anew for each
        let joins = 0; let joined = 1; let splits = 0; let halves = 1
        for (let g = 1; g <= PAIR.join && g <= i; g++) {
          const was = before(i - g, j - 1)
          if (was + gain <= top) continue
          let n = named(i - g, j - 1)
          if (g > 1) {
            const r = trust && A[j - 1].ch; const last = T[i - 1].ch
            if (r && r[1] > r[0]) n = T[i - g].ch?.[0] === r[0] && last?.[0] === r[1] ? 4 : -2
            else {
              for (; joined < g; joined++) { const x = joined; const y = names[(i - x) * band + j - 1 - lo(i - x)]; if (y >= 2 || T[i - x].kind !== 'body') joins -= 2; else if (T[i - x].ch && (taken.has(T[i - x].ch[0]) || taken.has(T[i - x].seq))) joins -= 3 }
              n += joins
            }
          } else if (trust && A[j - 1].ch && A[j - 1].ch[1] > A[j - 1].ch[0]) n -= 2
          const v = was + fit(g, i, 1, j) + n - 0.3 * (g - 1) + (some ? byHand(i - g, i, j - 1, j) : 0)
          if (v > top) { top = v; how = 2 + g }
        }
        for (let g = 2; g <= PAIR.split && g <= j; g++) {
          const was = before(i - 1, j - g)
          if (was + gain + 2 <= top) continue
          let n = named(i - 1, j - g)
          for (; halves < g; halves++) { const x = halves; const a = A[j - x]; splits += a.kind !== 'body' ? -2 : trust && a.ch && T[i - 1].ch ? a.ch[0] === T[i - 1].ch[0] ? 0.5 : -2 : a.words.length && !a.piece && named(i - 1, j - x) < 2 ? -1 : 0 }
          n += splits
          const v = was + fit(1, i, g, j) + n - 0.3 * (g - 1) + (some ? byHand(i - 1, i, j - g, j) : 0)
          if (v > top) { top = v; how = 10 + g }
        }
      }
      best[i * band + k] = top; from[i * band + k] = how
    }
  }
  const out = []
  for (let i = N, j = M; i || j;) {
    const how = from[i * band + j - lo(i)]
    if (!how) break // the band's own edge
    if (how === 1) i--
    else if (how === 2) j--
    else if (how < 11) { out.push({ i0: i - (how - 2), i1: i, j0: j - 1, j1: j }); i -= how - 2; j-- } else { out.push({ i0: i - 1, i1: i, j0: j - (how - 10), j1: j }); i--; j -= how - 10 }
  }
  return out.reverse()
}

// How sure a pair is, 0 to 1, and what its names say.
function judge (T, A, p, rate, hand, trust) {
  const t = T[p.i0]; const a = A[p.j0]
  const chars = T[p.i1 - 1].c1 - t.c0; const secs = A[p.j1 - 1].t1 - a.t0
  const x = off(chars, secs, rate)
  const fit = Math.exp(-((x / (1.6 * wide(secs))) ** 2) / 2)
  let { is, words } = byName(t, a, trust)
  // a file that says which chapters it holds, or one that says the number of the first of several
  if (trust && p.i1 - p.i0 > 1 && a.ch && a.ch[1] > a.ch[0]) is = t.ch?.[0] === a.ch[0] && T[p.i1 - 1].ch?.[0] === a.ch[1] ? 1 : -1
  const byHand = hand.some(q => q.i === p.i0 && q.j === p.j0)
  let conf = is === 1 ? (words ? 0.7 : 0.62) + (words ? 0.3 : 0.38) * fit : (is === -1 ? 0.75 : 0.85) * fit
  if (is === 1 && Math.abs(x) > (words ? 1.6 : 1.1)) conf = 0.4
  if (is < 1 && (t.kind !== 'body' || a.kind !== 'body')) conf *= 0.6
  // its number says another chapter, and the lengths went first
  const against = !trust && !words && byName(t, a).is === -1
  return { ...p, against, c0: t.c0, c1: T[p.i1 - 1].c1, t0: a.t0, t1: A[p.j1 - 1].t1, chars, secs, x, name: is, words, byHand, conf: byHand ? 1 : conf }
}

/**
 * What the numbers alone say: how long each numbered part is, and the chapters from its number to that of the next one. None is left
 * out for not fitting, so it shows whether the lengths bear the numbers out.
 * -> { rate, trust: true, false or 'weak' (too little to tell by) }
 */
function numbers (T, A) {
  const once = list => { const m = new Map(); for (const x of list) if (x.ch && x.kind === 'body') { const k = x.seq ?? x.ch[0]; m.set(k, m.has(k) ? null : x) } return m }
  const t = once(T); const list = [...once(A)].filter(([n, a]) => a && t.get(n))
  const all = sum(T.filter(x => x.kind === 'body'), x => x.c1 - x.c0) / Math.max(1, sum(A.filter(x => x.kind === 'body'), x => x.t1 - x.t0))
  const rows = list.map(([n, a], i) => {
    const next = list[i + 1]
    const last = a.ch[1] > a.ch[0] ? t.get(a.ch[1]) : null
    const end = last ? last.c1 : next && A.indexOf(a) + 1 === A.indexOf(next[1]) ? t.get(next[0]).c0 : t.get(n).c1
    return [end - t.get(n).c0, spoken(a.t1 - a.t0)]
  }).filter(r => r[0] > 0)
  if (rows.length < 3) return { rate: all, trust: 'weak' }
  const logs = rows.map(r => Math.log(r[0] / r[1])); const mid = median(logs)
  const spread = median(logs.map(x => Math.abs(x - mid)))
  const r = together(rows.map(r => Math.log(r[0])), rows.map(r => Math.log(r[1])))
  const fits = spread <= 0.08 || r >= Math.max(0.6, 2.4 / Math.sqrt(rows.length))
  return { rate: fits || rows.length < 8 ? Math.exp(mid) : all, trust: fits || (rows.length < 8 ? 'weak' : false) }
}

function pairOnce (T, A, hand) {
  const at = hand.map(({ c, file, sec }) => ({
    i: c == null ? null : T.findIndex(t => t.c0 === c),
    j: file == null ? null : A.findIndex(a => a.file === file && Math.abs(a.sec - sec) <= 2)
  })).filter(x => x.i !== -1 && x.j !== -1)
  const said = numbers(T, A)
  const trust = said.trust !== false
  let rate = said.rate
  let pairs = []
  for (let pass = 0; pass < 2; pass++) {
    pairs = align(T, A, rate, at, trust).map(p => judge(T, A, p, rate, at, trust))
    const sure = pairs.filter(p => p.conf >= PAIR.sure)
    const next = median(sure.map(p => p.chars / spoken(p.secs)))
    if (!next || Math.abs(Math.log(next / rate)) < 0.01) break
    rate = next
  }
  const taken = pairs.filter(p => p.conf >= PAIR.sure)
  const body = T.filter(t => t.kind === 'body')
  const chars = sum(body, t => t.c1 - t.c0); const heard = A.filter(a => a.kind === 'body')
  const secs = sum(heard, a => a.t1 - a.t0)
  const inText = new Set(taken.flatMap(p => Array.from({ length: p.i1 - p.i0 }, (_, k) => T[p.i0 + k])))
  const inSound = new Set(taken.flatMap(p => Array.from({ length: p.j1 - p.j0 }, (_, k) => A[p.j0 + k])))
  const share = Math.min(chars ? sum(body.filter(t => inText.has(t)), t => t.c1 - t.c0) / chars : 0, secs ? sum(heard.filter(a => inSound.has(a)), a => a.t1 - a.t0) / secs : 0)
  return { trust: said.trust, T, A, pairs: taken, rate, share, all: chars / Math.max(1, secs), chapters: body.length, paired: body.filter(t => inText.has(t)).length }
}

/**
 * Where a run of pairs would fit much better one or two chapters further on or back: the numbers went on counting over something that
 * is missing, or that is not in the book. -> { gain: how much better, run: those pairs }
 */
function slipped ({ T, pairs, rate }) {
  // measured against how far this reading strays from its own pace; of several readers that is far
  const usual = Math.max(0.04, 1.5 * (median(pairs.map(q => Math.abs(q.x))) ?? 0))
  const bad = (chars, secs) => { const x = off(chars, secs, rate) / Math.hypot(usual, 5 / spoken(secs)); return Math.min(8, x * x / 2) }
  let best = { gain: 0, run: [] }
  for (const d of [-2, -1, 1, 2]) {
    let sum = 0; let from = 0
    pairs.forEach((q, n) => {
      const t = T[q.i0 + d]
      const more = q.i1 - q.i0 > 1 || q.j1 - q.j0 > 1 || q.words || q.byHand || !t || t.c1 <= t.c0 ? -2 : bad(q.chars, q.secs) - bad(t.c1 - t.c0, q.secs)
      if (sum <= 0) { sum = 0; from = n }
      sum += more
      if (n > from && sum > best.gain) best = { gain: sum, run: pairs.slice(from, n + 1) }
    })
  }
  return best
}
/** The same two lists by order and length alone -> { is: 'same' chapters, 'other' ones, or 'unclear' where the lengths do not say, q: that pairing, r: how well its lengths agree, other: the pairs that differ } */
function byLength ({ T, A, pairs }) {
  const bare = list => list.map(x => ({ ...x, ch: null, seq: null, part: null, words: [] }))
  const q = pairOnce(bare(T), bare(A), [])
  const long = q.pairs.filter(x => x.secs >= 60)
  const r = long.length > 2 ? together(long.map(x => x.chars), long.map(x => x.secs)) : 0
  const at = new Map(q.pairs.map(x => [x.j0, x.i0]))
  const both = pairs.filter(x => at.has(x.j0))
  const others = both.filter(x => at.get(x.j0) !== x.i0); const other = others.length
  const out = is => ({ is, r, other: others, q: { ...q, T, A, pairs: q.pairs.map(x => judge(T, A, x, q.rate, [], false)) } })
  if (r < PAIR.agree) return out('unclear')
  // several readers, each at a pace of their own: fewer are paired so, but all of those as the numbers say
  if (q.share >= PAIR.most && other >= 2) return out('other')
  if (q.share < PAIR.good) return out(!other && both.length >= Math.max(5, pairs.length * 0.6) ? 'same' : 'unclear')
  return out('same')
}

/**
 * Pairs the chapters of a book with the parts of a recording.
 * facts: bookplace.js readText(); v: a recording of the catalog; lang: [the book's, the recording's], '' where not known;
 * hand: the changes made by hand, as they are kept.
 * -> { verdict: 'good' | 'partial' | 'none', reason: null | 'language' | 'one-piece' | 'unknown' | 'shortened' | 'lengths' | 'coverage',
 *      ask: why the reader has to say whether they go together ('language', 'names', 'numbers', 'partial', 'readers'),
 *      by: 'names' | 'order' | 'hand', T, A: both lists, pairs: [{ i0, i1, j0, j1, c0, c1, t0, t1, conf, name }], rate: characters a
 *      second, chapters, paired: how many the book has, and how many of them are paired }
 */
export function pairBook ({ facts, v, lang = ['', ''], hand = '' }) {
  const none = (reason, more = {}) => ({ verdict: 'none', reason, ask: [], by: 'order', T: [], A: [], pairs: [], rate: PAIR.rate, chapters: 0, paired: 0, ...more })
  if (lang[0] && lang[1] && lang[0] !== lang[1]) return none('language')
  const A = soundParts(v)?.map(a => ({ ...a, file: v.chapters[a.at].ref.i, sec: Math.floor(a.t) }))
  if (!A) return none('unknown')
  const deep = [...new Set(facts.toc.map(e => e[0]))].sort((a, b) => a - b)
  const lists = (deep.length ? deep : [0]).map(d => textParts(facts, d)).filter(T => T.length && T.length <= PAIR.entries)
  if (A.length < 2) return none('one-piece', { A, T: lists[0] ?? [] })
  const given = readHand(hand)
  if (!lists.length || A.length > PAIR.entries) return none('coverage', { A, T: lists[0] ?? [] })
  count(A)
  // parts, chapters or sections: the two depths whose number is nearest to the recording's
  const near = T => Math.abs(Math.log(T.length / A.length))
  const tries = lists.sort((a, b) => near(a) - near(b)).slice(0, 2)
  let p = null
  for (const T of tries) {
    // more in one than can ever be joined
    if (T.length > A.length * PAIR.join || A.length > T.length * PAIR.split) continue
    count(T); const q = pairOnce(T, A, given)
    if (!p || q.share > p.share + 0.02) p = q
  }
  if (!p) return none('coverage', { A, T: tries[0] })

  const long = p.pairs.filter(x => x.secs >= 60)
  const spread = median(long.map(x => Math.abs(x.x))) ?? 1
  const names = p.pairs.filter(x => x.name === 1).length
  const against = p.pairs.filter(x => x.name === -1 || x.against).length
  const words = p.pairs.filter(x => x.name === 1 && x.words).length
  const byNames = names > p.pairs.length / 2
  const single = p.pairs.every(x => x.i1 - x.i0 === 1 && x.j1 - x.j0 === 1)
  const r = long.length > 2 ? together(long.map(x => x.chars), long.map(x => x.secs)) : 0
  const dense = DENSE.test(lang[0] || lang[1])
  const usual = usualRate(lang[0] || lang[1])
  // what was paired says how fast it is read; where that is little, all of it does
  const pace = p.share >= PAIR.some || (byNames && names > 2) ? p.rate : p.all
  let reason = null
  if (pace > usual / PAIR.short) reason = pace > usual / 0.12 ? 'lengths' : 'shortened'
  else if (pace < (dense ? 2 : PAIR.slow)) reason = 'lengths'
  else if (!given.length && !byNames) {
    // the order is no name: the lengths have to say it alone, and for the whole book
    const fits = p.share >= PAIR.good && r >= 0.5 && (single ? spread <= 0.07 || (long.length >= 12 && r >= PAIR.agree) : spread <= 0.05 && r >= 0.9 && long.length > 2)
    if (!fits) reason = p.trust === false ? 'lengths' : 'coverage'
  }
  if (!reason && p.share < PAIR.some) reason = 'coverage'
  const verdict = reason ? 'none' : p.share >= PAIR.good ? 'good' : 'partial'
  const ask = []
  let instead = null
  let differ = []
  if (!reason) {
    // is a chapter, or a part, left without a partner, or two taken together that no name holds together
    const joined = x => (x.i1 - x.i0 > 1 && !(p.A[x.j0].ch?.[1] > p.A[x.j0].ch?.[0])) || (x.j1 - x.j0 > 1 && !p.A[x.j0].piece && p.A[x.j0].ch?.[0] !== p.A[x.j0 + 1].ch?.[0])
    const over = p.pairs.some(joined) || p.paired < p.chapters || sum(p.pairs, x => x.j1 - x.j0) < p.A.filter(a => a.kind === 'body').length
    // numbers can be one off for half a book, by an interlude that was counted or a chapter that was left out, and still look
    // right: the lengths are paired without them, and have to come to the same
    const plain = !given.length && byNames && words <= p.pairs.length / 2 ? byLength(p) : null
    const by = plain?.is
    if (plain && plain.r >= PAIR.agree) differ = plain.other
    const slip = given.length ? null : slipped(p)
    if (by === 'other' || (by === 'unclear' && over) || slip?.gain >= PAIR.slip) ask.push('numbers')
    // where the reader says they go together, what the lengths say is the better pairing
    if (by === 'other' && plain.r > r && (over || plain.q.share >= PAIR.good)) instead = plain.q
    // two languages that are not known are no doubt of their own where everything else agrees
    // without names: lengths that follow each other so closely, over so many chapters, are no other book's
    const alone = !byNames && verdict === 'good' && long.length >= PAIR.many && r >= PAIR.close
    const agree = given.length || alone || by === 'same' || (by === 'unclear' && !over && p.trust === true && r >= PAIR.agree) || (byNames && words > p.pairs.length / 2 && r >= PAIR.agree)
    if ((!lang[0] || !lang[1]) && !agree) ask.push('language')
    if (!byNames && !alone) ask.push('names')
    if (ask.includes('numbers')) { /* said */ } else if (against >= Math.max(2, p.pairs.length / 10)) ask.push('numbers')
    // numbers that fit, over lengths that are all the same: another book's would fit as well
    else if (byNames && words <= p.pairs.length / 2 && (r < 0.5 || p.trust === 'weak')) ask.push('numbers')
    if (verdict === 'partial') ask.push('partial')
    if (!single && spread > 0.12) ask.push('readers')
  }
  const q = instead ?? p
  // where the lengths speak for a neighbour, or do not come to the same pair, only the chapter is said, and no place inside it
  if (!reason && !given.length) {
    const { gain, run } = slipped({ ...q, T: p.T })
    for (const x of gain >= PAIR.doubt ? run : []) x.doubt = true
    for (const x of instead ? [] : differ) x.doubt = true
  }
  return { verdict, reason, ask, by: given.length ? 'hand' : byNames && !instead ? 'names' : 'order', T: p.T, A: p.A, pairs: q.pairs, rate: q.rate, chapters: p.chapters, paired: q.paired }
}
