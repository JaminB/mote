// Ebooks: which files of a torrent are a book to read, whose book each is, and whether it is the book a recording
// beside it reads aloud. Pure, and nothing here is stored. library.js runs markTexts() after books.js has found the
// audiobooks: it only reads what that found and never changes a file that is heard.
import { extOf, kindOf } from './infer.js'
import { otherFormat, textKind, TEXT_FILE_MAX } from './bookstart.js'
import { slug } from './naming.js'
import { parseBookName, bookId, personish } from './books.js'

/**
 * Why a book to read and a recording are one book: both in one folder that holds no other book, the same title and
 * author, the same work picked by hand (matchpick.js), or the user said so. What a later rule rests on (places
 * that stand for each other) asks for this word.
 */
export const JOINED = ['same-torrent', 'same-title-author', 'same-work', 'by-hand']
/** Put behind the id of a book to read the user keeps apart from the recording of the same name. */
export const APART = '~text'

// A PDF beside a program is its manual.
const PROGRAM = /\.(?:exe|msi|iso|dmg|pkg|apk|appimage|deb|rpm|img|nrg)$/i
// PDFs that come with something else and are no book, by their own name
const PAPER = /^(?:read ?me|licen[cs]e|(?:user(?:'?s)? ?|owner(?:'?s)? ?)?manual|instructions?|booklet|cover|artwork|invoice|receipt|credits|info|notes?|form|map|index|contents)(?: \d+)?$/i
// Folders named after a format or after what they hold are no title and no author.
const FORMAT_DIR = /^(?:e-?books?|books?|epubs?|mobi|azw3?|kindle|pdfs?|fb2|cbz|text|txt|audio(?: ?books?)?|mp3|m4b|m4a|flac)$/i
// What makers and packers put behind a name: "(retail)", "[EPUB]", "(v5.0)", "(z-lib.org)"
const MAKER = /\s*(?:[[({]\s*(?:(?:e-?book|epub3?|mobi|azw3?|kindle|pdf|fb2|cbz|retail|calibre|scan(?:ned)?|ocr|converted|illustrated|v?\d+\.\d+|[a-z-]+\.(?:org|com|net|lib))[\s,+&/.-]*)+[\])}])/gi
const NAME_MAX = 300
const NO_TITLE = /^(?:untitled|unknown|no title|title|e-?book|book|cover|document\s*\d*|.*\.(?:docx?|odt|rtf|html?|indd|pdf|epub))$/i
const NO_AUTHOR = /^(?:unknown(?: author)?|author|admin|user|calibre|various(?: authors)?|anonymous|n\/?a)$/i
// "Glass Road (123)": how Calibre names a book's folder, in its author's
const CALIBRE = /^(.+?) \(\d{1,7}\)$/

const base = p => p.slice(p.lastIndexOf('/') + 1)
const stem = p => base(p).replace(/\.[a-z0-9]{1,5}$/i, '')
const clean = s => String(s ?? '').slice(0, NAME_MAX).replace(MAKER, ' ').replace(/\s+/g, ' ').trim()
const given = (ov, k) => ov && Object.hasOwn(ov, k)
// the folders a file is in, the ones at the end named after a format left out
function homeOf (p) {
  const dirs = p.split('/').slice(0, -1)
  while (dirs.length > 1 && FORMAT_DIR.test(dirs[dirs.length - 1].trim())) dirs.pop()
  return dirs
}

/* ---------------------------------------------------------------- languages */

const LANG_WORDS = { en: 'english|eng', de: 'german|deutsch|ger', fr: 'french|francais|français|fre', es: 'spanish|espanol|español|castellano|spa', it: 'italian|italiano|ita', nl: 'dutch|nederlands', pt: 'portuguese|português|portugues', pl: 'polish|polski', ru: 'russian|русский', sv: 'swedish|svenska', da: 'danish|dansk', no: 'norwegian|norsk', fi: 'finnish|suomi', cs: 'czech|čeština', ja: 'japanese|日本語', zh: 'chinese|中文', tr: 'turkish|türkçe', hu: 'hungarian|magyar', uk: 'ukrainian|українська' }
const WORD_LANG = new Map(Object.entries(LANG_WORDS).flatMap(([k, v]) => v.split('|').map(w => [w, k])))
// three letters, as libraries write them
const LANG3 = { eng: 'en', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', spa: 'es', ita: 'it', dut: 'nl', nld: 'nl', por: 'pt', pol: 'pl', rus: 'ru', swe: 'sv', dan: 'da', nor: 'no', nob: 'no', fin: 'fi', cze: 'cs', ces: 'cs', jpn: 'ja', chi: 'zh', zho: 'zh', tur: 'tr', hun: 'hu', ukr: 'uk' }
/** A language as two letters ("en-GB", "eng", "English" -> "en"), or ''. A code Mote has no short form of stays as it is. */
export function langCode (s) {
  const t = String(s ?? '').trim().toLowerCase().split(/[-_]/)[0]
  return WORD_LANG.get(t) ?? LANG3[t] ?? (/^[a-z]{2,3}$/.test(t) && t !== 'und' && t !== 'mul' ? t : '')
}
/** The language a path names in brackets or at a name's end: "Glass Road [German]", "Der Weg (de)"; '' when none. */
export function langOfPath (p) {
  for (const part of String(p ?? '').slice(0, 1000).split('/').reverse()) {
    for (const m of part.slice(0, NAME_MAX).matchAll(/[[(]\s*([\p{L}]{2,12})\s*[\])]/gu)) {
      const w = m[1].toLowerCase()
      const code = WORD_LANG.get(w) ?? (Object.hasOwn(LANG_WORDS, w) ? w : '')
      if (code) return code
    }
  }
  return ''
}
/** The language of a recording's file, by what a source said of it and by its path; '' when neither says. */
export const spokenLang = f => langCode(f.m?.about?.language) || langOfPath(f.p)
const differ = (a, b) => !!a && !!b && a !== b

/* -------------------------------------------------------------- which files */

// A file is a book to read when its kind says so; a PDF only where nothing is watched or heard (pass 1) or, beside
// a book, when it carries that book's name (pass 2, markTexts). Plain text only when the user said it is a book.
function pick (files) {
  const media = files.some(f => (f.m?.kind === 'video' || f.m?.kind === 'audio') && !f.m.sample)
  const program = files.some(f => PROGRAM.test(f.p))
  const sure = []; const maybe = []
  for (const f of files) {
    const said = f.ov?.type
    if (said === 'ebook' && !['video', 'audio', 'image'].includes(f.m?.kind)) { sure.push(f); continue }
    if (said || base(f.p).startsWith('._') || !(f.l > 0)) continue
    if (f.m?.kind === 'ebook') sure.push(f)
    else if (extOf(f.p) === 'pdf' && !PAPER.test(stem(f.p).replace(/[_-]+/g, ' '))) (media || program ? maybe : sure).push(f)
  }
  return { sure, maybe }
}
/** May this file be made a book to read by hand? */
export const mayBeText = p => kindOf(p) === 'ebook' || /^(?:pdf|txt|html?|rtf|docx?|djvu?)$/.test(extOf(p))

/** In a list of files: can this one be filed as a book with one press? Only ever by the reader's word (pick). */
export const mayFile = f => !!textKind(extOf(f.p)) && f.m?.type !== 'ebook' && !base(f.p).startsWith('._') && f.l > 0 && f.l <= TEXT_FILE_MAX
/** Has its row a **read** button? */
export const readsInRow = f => f.m?.kind === 'ebook' ? !otherFormat(extOf(f.p)) : f.m?.type === 'ebook' && !!textKind(extOf(f.p))

/* -------------------------------------------------------------- whose it is */

// What a file's name and folders say, before anything was read from it.
function named (f, swap) {
  const dirs = homeOf(f.p).map(clean)
  const b = parseBookName(clean(stem(f.p)) || stem(f.p))
  const own = dirs[dirs.length - 1]; const above = dirs[dirs.length - 2]
  const cal = own && above && CALIBRE.exec(own)
  // Calibre's own folders: Author/Title (number)/Title - Author.epub
  if (cal) return { title: cal[1], author: above, year: b.year }
  let { author, title } = b
  if (author && title) {
    const is = x => dirs.some(d => slug(d) === slug(x))
    if ((swap && !is(author)) || (is(title) && !is(author) && personish(title))) [author, title] = [title, author]
    return { ...b, author, title }
  }
  // "01 - Glass Road" in a series' folder
  if (b.lead != null && b.seriesIndex == null && own && !personish(own)) { const up = parseBookName(own); b.series = up.title; b.seriesIndex = b.lead; if (up.author) b.author = up.author }
  for (const d of [...dirs].reverse()) {
    if (b.author) break
    const up = parseBookName(d)
    if (up.author && up.title && (slug(up.title) === slug(title) || !title)) { b.author = up.author; b.year ??= up.year } else if (personish(d)) b.author = d
  }
  return b
}
// Of many files named "A - B": the side that comes back is the author. Most names put the author first.
function authorLast (files) {
  const a = []; const b = []
  for (const f of files) { const n = parseBookName(clean(stem(f.p))); if (n.author && n.title && n.series == null) { a.push(slug(n.author)); b.push(slug(n.title)) } }
  return a.length > 2 && new Set(a).size === a.length && new Set(b).size < b.length * 0.8 // two books of one title in a big pack are no author
}

const good = (s, rx) => typeof s === 'string' && slug(s) && !rx.test(s.trim()) ? s.trim() : undefined
// Names < what the file says of itself < the user, as everywhere.
function describe (files, { from, name, alone }) {
  const read = files.find(f => good(f.x?.title, NO_TITLE)) || files.find(f => f.x?.tg)
  const x = read?.x || {}
  const ov = files.find(f => f.ov?.type === 'ebook')?.ov
  const here = { ...from }
  // one book in the torrent, and its file's name says too little: the torrent's does
  if (alone && name && (!here.author || !slug(here.title) || NO_TITLE.test(here.title))) {
    const t = parseBookName(clean(name))
    if (!slug(here.title) || NO_TITLE.test(here.title) || slug(t.title) === slug(here.title)) { here.title = t.title; here.author ??= t.author; here.year ??= t.year }
  }
  const own = good(x.title, NO_TITLE)
  const pick = (k, ...xs) => given(ov, k) ? (ov[k] === '' ? undefined : ov[k]) : xs.find(v => v != null && v !== '')
  return {
    title: String(ov?.title || own || here.title || stem(files[0].p)),
    author: pick('author', good(x.artist, NO_AUTHOR), good(here.author, NO_AUTHOR)),
    series: pick('series', x.series, here.series),
    seriesIndex: pick('seriesIndex', x.series ? x.si : undefined, here.seriesIndex),
    year: pick('year', x.year, here.year),
    lang: langCode(x.lang) || files.map(f => langOfPath(f.p)).find(Boolean) || '',
    read: !!read?.x?.tg,
    says: !!own,
    ov
  }
}

/* -------------------------------------------------------------------- marks */

/**
 * Mark the books to read among a torrent's files. files: [{ p, l, x, m, ov }], m already resolved and markBooks()
 * done; name: the torrent's; hash: its id. Changed files get m.type 'ebook' with book, bookId, author, series,
 * seriesIndex, year, lang, unit (the edition: the formats of one book in one folder share it), how (see JOINED: a
 * recording in this torrent is the same book) and unsure. No other file is touched.
 */
export function markTexts (files, { name = '', hash = '' } = {}) {
  const { sure, maybe } = pick(files)
  const heard = files.filter(f => f.m?.type === 'chapter')
  if (!sure.length && !(maybe.length && heard.length)) return
  const swap = authorLast(sure)
  const group = (list, by = new Map()) => {
    for (const f of list) {
      const from = named(f, swap)
      const home = homeOf(f.p).join('/')
      // two books the user named differently in one folder stay as they said
      const said = f.ov?.type === 'ebook' && f.ov.title ? '|' + slug(f.ov.title) + '~' + slug(f.ov.author) : ''
      let k = home + '|' + (slug(from.title) || slug(stem(f.p)) || base(f.p)) + said
      // one title by two authors is two books ("M. Vell" and "Mara Vell" are one)
      if (strangers(by.get(k)?.from.author, from.author)) k += '~' + slug(from.author)
      const lang = langOf(f)
      if (!said && differ(by.get(k)?.lang, lang)) k += '~' + lang
      if (!by.has(k)) by.set(k, { k, home, from, lang, files: [] })
      const g = by.get(k)
      g.lang ||= lang
      if (!g.from.author && from.author) g.from = from
      g.files.push(f)
    }
    return by
  }
  const books = group(sure)
  // a PDF beside a book is that book only when it has its name: an album's booklet, a manual and a map are not
  if (maybe.length) {
    const titles = new Set([...books.values()].map(g => g.home + '|' + slug(g.from.title)))
    for (const f of heard) for (let d = homeOf(f.p); d.length; d = d.slice(0, -1)) titles.add(d.join('/') + '|' + slug(f.m.book))
    group(maybe.filter(f => titles.has(homeOf(f.p).join('/') + '|' + slug(named(f, swap).title))), books)
  }
  const alone = books.size === 1 && !heard.length
  const beside = recordings(heard)
  const count = new Map() // books in a folder and below it
  for (const g of books.values()) for (const d of above(g.home)) count.set(d, (count.get(d) || 0) + 1)
  for (const g of books.values()) {
    const b = describe(g.files, { from: g.from, name, alone })
    const near = beside.get(g.home)
    // the one recording in its folder, when it is the one book there; of several the one with its name
    const same = near?.ids.size === 1 && count.get(g.home) === 1
      ? near.first
      : near?.titles.get(slug(b.title))?.find(f => !b.author || !f.m.author || slug(f.m.author) === slug(b.author))
    const ov = b.ov
    const byHand = !!ov?.title
    // a file that says it is another author's other book is no copy of what is read aloud beside it
    const other = same && b.says && !nearTitle(b.title, same.m.book) && !!b.author && !!same.m.author && person(b.author) !== person(same.m.author)
    const joins = same && !other && !byHand && !ov?.apart && !differ(b.lang, spokenLang(same))
    const m = joins
      ? { book: same.m.book, bookId: same.m.bookId, author: same.m.author, series: same.m.series, seriesIndex: same.m.seriesIndex, year: same.m.year ?? b.year, how: 'same-torrent' }
      : { book: b.title, bookId: idOf(b, g, hash) + (ov?.apart ? APART : ''), author: b.author, series: b.series, seriesIndex: b.seriesIndex, year: b.year, how: byHand && !ov.apart ? 'by-hand' : undefined }
    const unsure = joins || ov || b.author || !(b.read || !g.files.some(f => extOf(f.p) === 'epub')) ? undefined : ['no-author']
    const set = { ...m, type: 'ebook', lang: b.lang || undefined, unit: g.k, unsure }
    for (const f of g.files) {
      for (const [k, v] of Object.entries(set)) if (v == null || v === '') delete f.m[k]; else f.m[k] = k === 'seriesIndex' || k === 'year' ? +v : v
      const edit = f.ov?.type === 'ebook'
      if (edit) f.m.override = true
      if (edit && Object.keys(f.ov).every(k => ['type', 'use', 'pick', 'apart'].includes(k))) f.m.asIs = true; else delete f.m.asIs
    }
  }
}
const strangers = (a, b) => {
  const [x, y] = [slug(a).split('-'), slug(b).split('-')].sort((p, q) => p.length - q.length)
  // every word of the shorter name is in the other, or stands for one by its first letter
  return !!slug(a) && !!slug(b) && !x.every(w => y.some(v => v === w || ((w.length === 1 || v.length === 1) && v[0] === w[0])))
}
const langOf = f => langCode(f.x?.lang) || langOfPath(f.p)
// A folder and all those above it, '' (the torrent itself) too.
function above (dir) {
  const out = ['']
  for (let i = dir.indexOf('/'); i >= 0; i = dir.indexOf('/', i + 1)) out.push(dir.slice(0, i))
  if (dir) out.push(dir)
  return out
}
// The recordings in each folder and below it, one file for each: a pack holds thousands, so they are asked for by name
// and not gone through for every book. -> Map(folder => { ids, first, titles: Map(title => [file]) })
function recordings (heard) {
  const out = new Map()
  for (const f of heard) {
    for (const d of above(f.p.includes('/') ? f.p.slice(0, f.p.lastIndexOf('/')) : '')) {
      if (!out.has(d)) out.set(d, { ids: new Set(), first: f, titles: new Map() })
      const at = out.get(d)
      if (at.ids.has(f.m.bookId)) continue
      at.ids.add(f.m.bookId)
      const t = slug(f.m.book)
      if (at.titles.has(t)) at.titles.get(t).push(f); else at.titles.set(t, [f])
    }
  }
  return out
}
// a title without letters is told apart by its folder; one that says nothing is no other torrent's
function idOf (b, g, hash) {
  const id = bookId(b.author, b.title) || (slug(b.author) || 'unknown') + '~' + (slug(g.k) || 'untitled')
  return id + ((NO_TITLE.test(b.title) || /^\d+$/.test(slug(b.title)) || !bookId(b.author, b.title)) && hash ? '~' + hash.slice(0, 8) : '')
}

/* ------------------------------------------------------- may they be one? */

const LEAD = /^(?:the|an?|der|die|das|ein|eine|le|la|les|un|une|el|los|las)-/
const words = s => slug(s).replace(LEAD, '').split('-').filter(Boolean)
/**
 * Two titles that are nearly the same: one is the other with words behind it ("Glass Road", "Glass Road: A Novel"),
 * or the same words but for one letter or the article. Never two volumes, whose numbers differ.
 */
export function nearTitle (a, b) {
  const x = words(a); const y = words(b)
  if (!x.length || !y.length) return false
  const nos = ws => ws.filter(w => /^\d+$|^(?:i{1,3}|iv|vi{0,3}|ix|x)$/.test(w)).join()
  if (nos(x) !== nos(y)) return false
  const [s, l] = x.length <= y.length ? [x, y] : [y, x]
  if (s.join('-').length >= 4 && s.every((w, n) => l[n] === w)) return true
  return s.length === l.length && s.join('').length >= 6 && oneOff(s.join(' '), l.join(' '))
}
// one letter more, less, other, or two swapped
function oneOff (a, b) {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0; while (i < a.length && a[i] === b[i]) i++
  let x = a.length; let y = b.length
  while (x > i && y > i && a[x - 1] === b[y - 1]) { x--; y-- }
  return (x - i <= 1 && y - i <= 1) || (x - i === 2 && y - i === 2 && a[i] === b[i + 1] && a[i + 1] === b[i])
}
// "Vell, Mara" and "Mara Vell" are one person; an author nobody knows may be anyone
const person = s => slug(s).split('-').sort().join('-')
/**
 * The pairs that may be one book: a book to read only and a recording only, whose authors agree (or one is not
 * known) and whose titles are nearly the same. books: the catalog's. Not those the user kept apart, nor two in
 * languages known to differ. -> [{ text, heard }], each text once.
 */
export function mayBeOne (books) {
  const heard = books.filter(b => b.forms.listen && !b.forms.read)
  const by = new Map()
  const add = (k, b) => { if (!by.has(k)) by.set(k, []); by.get(k).push(b) }
  for (const b of heard) { const k = words(b.title)[0]?.slice(0, 3); if (k) add(k, b) }
  const out = []
  for (const t of books) {
    if (!t.forms.read || t.forms.listen || t.apart) continue
    const a = t.ownFields.author
    const hit = (by.get(words(t.title)[0]?.slice(0, 3)) || []).find(b => {
      const c = b.ownFields.author
      return (!a || !c || person(a) === person(c)) && nearTitle(t.title, b.title) && !differ(t.lang, b.lang)
    })
    if (hit) out.push({ text: t, heard: hit })
  }
  return out
}

/* ---------------------------------------------------------- how far it is read */

/**
 * What the catalog says of a place in a book. t: markstore.js read(), or null. -> { started, finished, done (0 to 1), c, n
 * (characters, 0 while not counted), at (unix seconds of the last word on it) }
 */
export function readState (t) {
  const [c = 0, n = 0, placed = 0] = t?.place ?? []
  const [over, said = 0] = t?.w ?? []
  if (over) return { started: true, finished: true, done: 1, c, n, at: Math.max(placed, said) }
  // "not finished" is no reading: it was last read at its place
  return { started: !!t?.place, finished: false, done: n > 0 ? Math.min(1, c / n) : 0, c, n, at: placed }
}
/** Nothing read of it. */
export const UNREAD = readState(null)

/* ------------------------------------------------------- which one is read */

const RANK = ['epub', 'html', 'htm', 'txt', 'pdf', 'azw3', 'mobi', 'azw', 'fb2', 'cbz']
// an EPUB that can be read, then plain text and HTML (booktext.js), then what Mote cannot read
const worth = t => t.lock ? 2 : t.ext === 'epub' ? 0 : textKind(t.ext) ? 1 : 2
const rank = t => { const n = RANK.indexOf(t.ext); return n < 0 ? RANK.length : n }
/**
 * The files of a book to read, the one **read** opens first: where the user last read, else an EPUB that can be
 * read, else plain text or HTML, this library's own, the one with its own cover, the biggest. texts: [{ ref, ext, size, at, here, lock, cover }]
 */
export const textOrder = texts => [...texts].sort((a, b) =>
  (b.at || 0) - (a.at || 0) || worth(a) - worth(b) ||
  (b.here ? 1 : 0) - (a.here ? 1 : 0) || rank(a) - rank(b) || (b.cover ? 1 : 0) - (a.cover ? 1 : 0) || b.size - a.size ||
  (a.ref.h + a.ref.i < b.ref.h + b.ref.i ? -1 : 1))
