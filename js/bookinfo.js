// What a book is about: its summary, author and the year it was first published, looked up by title
// and author at Open Library, with Apple's catalogue (of audiobooks, or of ebooks for a book there is no
// recording of) asked only for a summary Open Library lacks.
// Only a book's title and author are ever sent, without cookies or a referrer, one book at a time, and the
// user can turn it off. What comes back is a stranger's text: every field is checked and capped here, and
// the page draws it as text.
//
// A book whose user picked the work by hand (matchpick.js, "book:OL123W") is asked for by that work's key alone
// (q=key:/works/OL123W), and the picker's search sends the title and author the user typed.
//
// Records are kept in this browser (IndexedDB store "books", idb.js), by the catalog's book id:
//   { v: 1, at, title, author, year?, published?, summary?, cover?, th?, page?, from?: 'openlibrary' | 'apple', pk? }
//   part: 1 in either: a site did not answer, so it is asked again after RETRY_PART
//   { v: 1, at, miss: 3, pk? }   nobody knew it: asked again after RETRY_MISS; an older matcher's (1, 2), at once; a later one's kept (BOOK_MISS_GEN)
//   pk: the pick this record answers; none, the automatic lookup. A record of another pick is not the book's.
import { slug } from './naming.js'
import { readCapped } from './plugin-net.js'
import { lookupState, needsInfo } from './infosource.js'
import { validPick, pickId } from './matchpick.js'

export const STORE = 'books'
export const INFO_LIMITS = {
  answer: 2 << 20, // most bytes read of one answer
  summary: 2000,
  text: 200,
  cover: 120000, // characters of a cover's small data: URL
  perVisit: 200, // books looked up in one visit
  again: 200, // books one press of "look up all" asks again (each press; not counted in perVisit)
  failures: 3, // in a row: the network or the site is down, leave it for this visit
  candidates: 10, // works the picker shows
  gapMs: 1200, // between two books (and two of the picker's searches)
  appleGapMs: 3500, // Apple allows about 20 requests a minute
  busyMs: 60000, // after a "too many requests"
  timeoutMs: 20000
}
export const RETRY_MISS = 30 * 86400e3
export const RETRY_PART = 86400e3
// A miss says which matcher said it: one said before titles that lost their colon in a file name matched (miss: 1)
// is asked again once, not left for its month. Raise it when the matching finds more than it did.
// MISS_GEN is the films', shows' and albums' (mediainfo.js); books have their own, BOOK_MISS_GEN, raised alone when
// only the books' matching finds more: 3, a title that lacks or adds a small word by the same author (looseFit).
// A miss of a later matcher (a newer page in another tab) is kept as it is: never lowered, never asked again sooner.
// A tab still open on a page from before generations were kept so does lower it, so the two each ask again while it is.
export const MISS_GEN = 2
export const BOOK_MISS_GEN = 3
const MAX_GEN = 1000
/** A stored miss's generation: gen (MISS_GEN unless given) or a later one, else 1 (an older matcher's, or anything else). */
export const missGen = (m, gen = MISS_GEN) => Number.isInteger(m) && m >= gen && m <= MAX_GEN ? m : 1
/** How long a record holds before it is asked again; a miss of an older matcher (below gen) not at all. */
export const keepFor = (r, gen = MISS_GEN) => r.part ? RETRY_PART : r.miss ? (r.miss >= gen ? RETRY_MISS : -Infinity) : Infinity
const PRUNE_AFTER = 7 * 86400e3
export const INFO_TEXT = {
  on: 'Summaries, authors, dates and missing covers come from Open Library and Apple Books, which are sent each book\'s title and author.',
  off: 'Summaries, authors and dates are not looked up.'
}

const OL = 'https://openlibrary.org'
export const text = (v, max) => typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : undefined
const year = v => Number.isInteger(v) && v >= 1000 && v <= 2999 ? v : undefined

const LEAD = /^\s*\d{1,3}\s*[-–.:]\s+(?=\S)/ // "03 - Emma": a place on a shelf
/** A title reduced to what two spellings share: no article, no subtitle, nothing in brackets. */
export function titleKey (s) {
  const bare = String(s ?? '').slice(0, 300).replace(LEAD, '').replace(/\s*[([][^()[\]]*[)\]]/g, ' ')
  const main = slug(bare.split(/:\s|\s[-–—]\s/)[0]) || slug(bare) || slug(s)
  return main.replace(/^(?:the|a|an)-(?=.)/, '')
}
// What a title read from a file name spells another way than the site, made alike on both sides before two titles
// are compared (never in an item's id or the question sent): an apostrophe a release name dropped ("Sailors" for
// "Sailor's"), a part's number in words or roman numerals ("Part One", "Part II"), "Volume" for "Vol.", an article
// put last ("Long Night, The").
const NUMBER = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 }
export const spelled = s => String(s ?? '').slice(0, 300)
  // only "'s" (a possessive, "it's"): "She'll" is not "Shell", "He'll" not "Hell"
  .replace(/(\p{L})['’‘ʼ`]s\b/gu, '$1s')
  .replace(/\bvol(?:ume)?\b\.?/gi, 'vol')
  .replace(/\b(part|chapter|book|vol)\s+(one|two|three|four|five|six|seven|eight|nine|ten|i{1,3}|iv|vi{0,3}|ix|x)\b/gi, (m, w, n) => w + ' ' + NUMBER[n.toLowerCase()])
  .replace(/,\s*(?:the|a|an)(?=(?:\s*[([][^()[\]]*[)\]])*\s*$)/i, '')
/**
 * A whole title as one slug, its subtitle and separator or none: a file name cannot hold a colon (Windows), so
 * "Salt Roads Return" read from one is "Salt Roads: Return". lead: a book's shelf place ("03 - ") goes too.
 */
export const wholeKey = (s, lead) => bareKey(s, lead).replace(/^(?:the|a|an)-(?=.)/, '')
const bareKey = (s, lead) => slug((lead ? spelled(s).replace(LEAD, '') : spelled(s)).replace(/\s*[([][^()[\]]*[)\]]/g, ' '))
/**
 * How well a found title fits the one wanted, 0: not at all. 3: the whole title, with or without the separator
 * between it and its subtitle; 2: the volume under its own name ("The Two Towers" for "The Lord of the Rings: The
 * Two Towers"); 1: the same up to a subtitle only one of them has. Two different subtitles are two volumes of one series.
 */
export function titleFit (wanted, found) {
  const a = titleParts(spelled(wanted)); const b = titleParts(spelled(found))
  if (!a.main || !b.main) return 0
  // a title all in brackets has no whole key: "(North)" is not "(South)"
  const w = wholeKey(wanted, true)
  if ((a.main === b.main && a.sub === b.sub) || (w && w === wholeKey(found, true))) return 3
  if (a.sub && a.sub === b.main && !b.sub) return 2
  return a.main === b.main && !(a.sub && b.sub) ? 1 : 0
}
// Words one side may have and the other lack ("The Lantern of Salt", "The Lantern of the Salt"); "&" is "and" in a slug
const SMALL = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'at', 'to', 'for'])
/**
 * A whole title (wholeKey) without its small words; '' when nothing else is left. "a" is a word of its own anywhere but
 * first ("Plan A", "The A List"), so only a one-letter word that opens the title goes.
 */
export const looseKey = s => bareKey(s, true).split('-').filter((w, i) => w && !(SMALL.has(w) && (w.length > 1 || i === 0))).join('-')
/** A fit below every other (titleFit's 1 included): the two titles differ by small words alone. */
export const LOOSE_FIT = 0.5
/**
 * How a found title fits the one wanted by small words alone: LOOSE_FIT or 0. Every other word must be there on both
 * sides, in order: "Harbor of Glass" is not "Harbor of the Glass Kings". A title of small words only matches loosely nothing.
 * Books only, a fallback (pickWork, pickApple): films, shows and albums keep titleFit / mediaFit.
 */
export function looseFit (wanted, found) {
  const k = looseKey(wanted)
  return k && k === looseKey(found) ? LOOSE_FIT : 0
}
/** An author whose name says nobody in particular: an anthology's "Various" agrees with every other "Various". */
export const namedAuthor = a => { const s = slug(a); return !!s && !/^(?:various|anonymous|anon|unknown)(?:-|$)/.test(s) }
/**
 * The same title split the same way (the fit 3 of before the separator was let go): among answers that fit only
 * because a separator is ignored, the one spelled as the item spells it goes first. media: films and shows (mediaParts).
 */
export function splitAlike (wanted, found, parts = titleParts) {
  const a = parts(spelled(wanted)); const b = parts(spelled(found))
  return !!a.main && a.main === b.main && a.sub === b.sub
}
/** A title's main part and its subtitle, each as titleKey reduces it. */
export function titleParts (s) {
  const cut = String(s ?? '').slice(0, 300).replace(LEAD, '').split(/:\s|\s[-–—]\s/)
  return { main: titleKey(s), sub: cut.length > 1 && slug(cut[0]) ? titleKey(cut.slice(1).join(' ')) : '' }
}
const names = s => slug(s).split('-').filter(Boolean)
/** The same person? The last names agree and so do the first initials ("Arthur Doyle", "Arthur C. Doyle"). */
export function samePerson (a, b) {
  const x = names(a); const y = names(b)
  if (!x.length || !y.length) return false
  const flat = n => n.join('')
  if (flat(x) === flat(y)) return true
  // "Doyle, Arthur" as well as "Arthur Doyle"
  const match = (p, q) => p.at(-1) === q.at(-1) && (p.length === 1 || q.length === 1 || p[0][0] === q[0][0])
  return match(x, y) || (/,/.test(a) && match([...x.slice(1), x[0]], y)) || (/,/.test(b) && match(x, [...y.slice(1), y[0]]))
}

const query = o => Object.entries(o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&')
const askTitle = t => String(t).replace(LEAD, '').replace(/\s*[([][^()[\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || String(t).slice(0, 150)
const FIELDS = 'key,title,author_name,first_publish_year,cover_i,edition_count'
export const searchUrl = ({ title, author }) => OL + '/search.json?' + query({
  title: askTitle(title), ...(author ? { author: String(author).slice(0, 100) } : {}), limit: 10, fields: FIELDS
})
/**
 * The picker's search: everything Open Library knows (q), the title and author typed and nothing else. A fielded title
 * search misses a work whose main title is in another language (its English title only a subtitle or an edition's).
 * A colon is the search's own syntax (field:value), so it is a space here.
 */
export const pickerUrl = ({ title, author }) => OL + '/search.json?' + query({
  q: [String(title ?? '').slice(0, 150), String(author ?? '').slice(0, 100)].map(v => v.replace(/:/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' '),
  limit: INFO_LIMITS.candidates,
  fields: 'key,title,subtitle,author_name,first_publish_year,cover_i,edition_count'
})
/** The search for one work the user picked, by its key alone. */
export const pickedUrl = pick => validPick('book', pick) ? OL + '/search.json?' + query({ q: 'key:/works/' + pickId(pick), limit: 1, fields: FIELDS }) : null
/** text: the book is only to read, so it is looked for among the ebooks. */
export const appleUrl = ({ title, author, text: toRead }) => 'https://itunes.apple.com/search?' + query({ term: [askTitle(title), author].filter(Boolean).join(' ').slice(0, 200), media: toRead ? 'ebook' : 'audiobook', entity: toRead ? 'ebook' : 'audiobook', limit: 10 })
export const coverUrl = id => `https://covers.openlibrary.org/b/id/${id}-M.jpg?default=false`

/**
 * The work an answer of Open Library's search means, or null. The title must agree, and the author when
 * the library knows one. Without an author only a title that clearly belongs to one writer counts: naming
 * the wrong one is worse than naming none.
 */
export function pickWork (json, { title, author }) {
  const all = (Array.isArray(json?.docs) ? json.docs : []).filter(d => d && /^\/works\/OL\d{1,12}W$/.test(d.key) && Array.isArray(d.author_name))
  const theirs = d => d.author_name.some(a => samePerson(a, author))
  // a title that lacks or adds a small word: a fallback, only for a work by the (named) author asked for, and only
  // when no work of theirs fits otherwise
  const loose = namedAuthor(author) && !all.some(d => theirs(d) && titleFit(title, d.title))
  const fit = d => titleFit(title, d.title) || (loose && theirs(d) ? looseFit(title, d.title) : 0)
  const docs = all.filter(d => fit(d) && (author || fit(d) !== 2))
  const n = d => Number.isFinite(d.edition_count) ? d.edition_count : 0
  const by = who => docs.filter(d => d.author_name.some(a => samePerson(a, who))).sort((a, b) => fit(b) - fit(a) || n(b) - n(a))
  let best
  if (author) best = by(author)[0]
  else {
    best = [...docs].sort((a, b) => fit(b) - fit(a) || n(b) - n(a))[0]
    if (!best || n(best) < 3 || docs.some(d => !d.author_name.some(a => samePerson(a, best.author_name[0])) && n(d) * 4 > n(best))) return null
  }
  if (!best) return null
  const out = { key: best.key, title: text(best.title, INFO_LIMITS.text), author: text(author ? best.author_name.find(a => samePerson(a, author)) : best.author_name[0], INFO_LIMITS.text) }
  const y = year(best.first_publish_year); if (y) out.year = y
  if (Number.isInteger(best.cover_i) && best.cover_i > 0) out.cover = best.cover_i
  return out
}

const isDoc = d => d && typeof d === 'object' && /^\/works\/OL\d{1,12}W$/.test(d.key) && typeof d.title === 'string'
const coverOf = d => Number.isInteger(d.cover_i) && d.cover_i > 0 && d.cover_i < 1e12 ? d.cover_i : undefined
/** The work the user picked, in the shape pickWork gives, or null when the answer is not that work. */
export function pickedWork (json, pick) {
  const d = validPick('book', pick) && (Array.isArray(json?.docs) ? json.docs : []).find(d => isDoc(d) && d.key === '/works/' + pickId(pick))
  if (!d) return null
  const out = { key: d.key, title: text(d.title, INFO_LIMITS.text), author: text((Array.isArray(d.author_name) ? d.author_name : []).find(a => typeof a === 'string'), INFO_LIMITS.text) }
  if (!out.author) delete out.author
  const y = year(d.first_publish_year); if (y) out.year = y
  const c = coverOf(d); if (c) out.cover = c
  return out
}
/** Open Library's answers as the picker lists them: a title, the year, the first author and editions, a cover. */
export function listWorks (json, max = INFO_LIMITS.candidates) {
  const out = []; const seen = new Set()
  for (const d of (Array.isArray(json?.docs) ? json.docs : []).filter(d => isDoc(d) && Array.isArray(d.author_name))) {
    if (out.length >= max) break
    const pick = 'book:' + d.key.slice(7)
    // a subtitle says which work one in another language is ("La Torre Lejana: Las Tierras Grises")
    const sub = typeof d.subtitle === 'string' ? d.subtitle.trim() : ''
    const title = text(sub && d.title.trim() ? d.title.trim() + ': ' + sub : d.title, INFO_LIMITS.text)
    if (!title || seen.has(pick)) continue
    seen.add(pick)
    const n = Number.isSafeInteger(d.edition_count) && d.edition_count > 0 ? d.edition_count : 0
    const c = { pick, title, from: 'openlibrary' }
    const y = year(d.first_publish_year); if (y) c.year = y
    const line = text([d.author_name.find(a => typeof a === 'string') || '', n ? n + (n === 1 ? ' edition' : ' editions') : ''].filter(Boolean).join(' · '), INFO_LIMITS.text); if (line) c.line = line
    const cov = coverOf(d); if (cov) c.art = coverUrl(cov)
    out.push(c)
  }
  return out
}
/** The work a record found, as a pick (its Open Library page), or undefined. */
export const recordPick = rec => { const m = /\/works\/(OL\d{1,12}W)$/.exec(rec?.page || ''); return m ? 'book:' + m[1] : undefined }

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', eacute: 'é' }
/** Site text (HTML or Open Library's markdown) as plain paragraphs, cut at a word. */
export function cleanSummary (v) {
  if (v && typeof v === 'object') v = v.value
  if (typeof v !== 'string') return undefined
  let s = v.slice(0, 20000).replace(/\r/g, '')
    .replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^<>]{0,500}>/g, '')
    .replace(/&(#x?[0-9a-f]{1,6}|[a-z]{2,8});/gi, (m, e) => {
      if (e[0] !== '#') return Object.hasOwn(ENTITY, e.toLowerCase()) ? ENTITY[e.toLowerCase()] : m
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''
    })
  // Open Library: what follows a rule is a list of editions; links are [words][1] or [words](address)
  s = s.split(/\n[ \t]*(?:-{4,}|\*{3,}|_{4,})/)[0]
    .replace(/\(\[[^[\]]{0,200}\]\[\d{1,3}\]\)/g, '').replace(/^[ \t]*\[\d{1,3}\]:.*$/gm, '')
    .replace(/\[([^[\]]{1,300})\](?:\[\d{1,3}\]|\([^()\s]{1,500}\))/g, '$1').replace(/\*\*?([^*\n]{1,300})\*\*?/g, '$1')
    .replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n\n').trim()
  if (s.length < 20) return undefined // "TBD", "Novel": says nothing
  if (s.length <= INFO_LIMITS.summary) return s
  s = s.slice(0, INFO_LIMITS.summary - 1)
  return s.slice(0, Math.max(s.lastIndexOf(' '), 1)).trimEnd() + '…'
}

/** A work's own page at Open Library -> { summary?, published? } (the date as printed: "August 1965"). */
export function readWork (json, y) {
  const out = {}
  const summary = cleanSummary(json?.description)
  if (summary) out.summary = summary
  const date = text(json?.first_publish_date, 30)
  // only a date that says more than the year, and agrees with it
  if (date && y && date.includes(String(y)) && date !== String(y)) out.published = date
  return out
}

/** The matching book in Apple's answer -> { summary?, author, title } or null. */
export function pickApple (json, { title, author }) {
  if (!author) return null // a title alone names too many books there
  const by = r => String(r.artistName || '').split(/\s*(?:&|,|\band\b)\s*/).some(a => samePerson(a, author))
  // an ebook's title stands under another name than an audiobook's
  const all = (Array.isArray(json?.results) ? json.results : []).filter(r => r && typeof r === 'object').map(r => r.collectionName == null ? { ...r, collectionName: r.trackName } : r)
  // small words: a fallback only when no answer at all fits the title otherwise, whoever wrote it or whatever it says:
  // the work the title names is there, and another one's summary must not stand in for its missing one
  const loose = namedAuthor(author) && !all.some(r => titleFit(title, r.collectionName))
  const fit = r => titleFit(title, r.collectionName) || (loose && by(r) ? looseFit(title, r.collectionName) : 0)
  const hit = all.filter(r => fit(r)).sort((a, b) => fit(b) - fit(a)).find(r => by(r) && cleanSummary(r.description))
  return hit ? { title: text(hit.collectionName, INFO_LIMITS.text), author: text(author, INFO_LIMITS.text), summary: cleanSummary(hit.description) } : null
}

const RECORD = { title: 'text', author: 'text', published: 'text', year: 'year', cover: 'id', th: 'pic', summary: 'summary', page: 'page', from: 'from' }
/** A stored record, checked again on the way out; null for anything else. */
export function recordOf (r) {
  if (!r || typeof r !== 'object' || r.v !== 1 || !Number.isFinite(r.at)) return null
  const pk = validPick('book', r.pk) ? { pk: r.pk } : {}
  // a pick is asked for by its key, never matched by title: its miss of the matcher before still holds
  if (r.miss) return { v: 1, at: r.at, miss: pk.pk && r.miss === MISS_GEN ? BOOK_MISS_GEN : missGen(r.miss, BOOK_MISS_GEN), ...pk }
  const out = { v: 1, at: r.at, ...pk }
  if (r.part) out.part = 1
  for (const [k, kind] of Object.entries(RECORD)) {
    const v = r[k]
    if (kind === 'text') { const t = text(v, INFO_LIMITS.text); if (t) out[k] = t } else if (kind === 'year') { if (year(v)) out[k] = v } else if (kind === 'id') { if (Number.isInteger(v) && v > 0) out[k] = v } else if (kind === 'pic') { if (typeof v === 'string' && v.length <= INFO_LIMITS.cover && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v)) out[k] = v } else if (kind === 'summary') { if (typeof v === 'string' && v) out[k] = v.slice(0, INFO_LIMITS.summary) } else if (kind === 'page') { if (/^https:\/\/openlibrary\.org\/works\/OL\d{1,12}W$/.test(v)) out[k] = v } else if (v === 'openlibrary' || v === 'apple') out[k] = v
  }
  return out
}

/** Does this catalog book need looking up? One a source described in full does not, unless its user chose what is looked up. */
export const wantsInfo = (b, unknownAuthor = '') => askableBook(b) && (b.use === 'looked' || !(b.about?.summary && b.year && b.author && b.author !== unknownAuthor))
/** Could this book be asked about at all (it has a title, or a work picked), whether or not it brings everything itself. */
export const askableBook = b => !!slug(b?.title) || validPick('book', b?.pick)
/**
 * A book whose user chose what was looked up, found with a cover there that was never fetched (it had its own
 * then): it is asked again for that cover, even when its record is fresh.
 */
export const needsCover = b => b?.use === 'looked' && !!b.info?.cover && !b.info.th && !b.info.part

/**
 * The lookups. get(url) -> { status, json }: one request (httpGet below). store: { get, put, del, keys }
 * over the "books" store, or null for this visit only. cover(url) -> a small JPEG data: URL or null, asked
 * only for a book without a picture of its own. enabled(): the user's setting. onChange(id): a
 * record arrived. sleep(ms) and now() are the clock.
 */
export function createBookInfo ({ get, cover = async () => null, store = null, enabled = () => true, onChange = () => {}, onSettle = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, limits = INFO_LIMITS } = {}) {
  const records = new Map()
  // id -> { title, author, bare, pick?, force?, pic? }   pick: the work picked by hand, asked for by its key; force: asked
  // for again by the user (again()); pic: asked again for the cover alone wanted now (needsCover), though its record is fresh
  const pending = new Map()
  const tried = new Set() // "<id>", or "<id>|<pick>": asked this visit
  const triedKey = (id, pick) => pick ? id + '|' + pick : id
  let asked = false // want() was called: before that, a book not known yet is about to be asked
  const asking = new Map() // id -> its entry, while it is being asked
  let running = null; let failures = 0; let done = 0; let appleAt = -Infinity
  // Open Library's clock, shared by the queue and the picker: its last request, and the end of its wait after a "too many
  // requests" told to either
  // olSeq counts its requests: one that waited sees whether another asked meanwhile (and waits a gap after that one)
  let olAt = -Infinity; let olBusyUntil = -Infinity; let olSeq = 0
  const isOL = url => url.startsWith(OL)

  // the record of a book, only when it answers the same pick (none: the automatic lookup)
  const mine = (id, pick) => { const r = records.get(id); return r && (r.pk || null) === (pick || null) ? r : null }
  const fresh = (id, pick) => { const r = mine(id, pick); return !!r && !(now() - r.at > keepFor(r, BOOK_MISS_GEN)) }

  // Asked again before every request: turning it off counts from that moment, not from the next book.
  const allowed = () => { if (!enabled()) throw Object.assign(new Error('turned off'), { off: true }) }
  async function ask (url) {
    allowed()
    if (isOL(url)) { olAt = now(); olSeq++ }
    const r = await get(url)
    if (r.status === 429 || r.status === 403 || r.status === 503) {
      if (isOL(url)) olBusyUntil = now() + limits.busyMs
      throw Object.assign(new Error('busy'), { busy: true })
    }
    if (r.status === 404) return null
    if (r.status !== 200) throw new Error('answered ' + r.status)
    return r.json
  }

  async function apple (b) {
    const wait = appleAt + limits.appleGapMs - now()
    if (wait > 0) await sleep(wait)
    appleAt = now()
    // an extra: Apple being busy or down costs the summary, not the record
    try { return pickApple(await ask(appleUrl(b)), b) } catch (err) { if (err.off) throw err; return undefined }
  }

  async function lookup (b, was) {
    // its cover alone, now wanted (needsCover), its record fresh
    if (b.pic && !b.force && was?.cover && !was.miss && (was.pk || null) === (b.pick || null)) {
      const rec = { ...was, at: now() }
      delete rec.part; delete rec.th
      return withCover(rec)
    }
    // a work picked by hand: by its key alone; gone from the site, a miss under the pick (Apple not asked)
    const work = b.pick ? pickedWork(await ask(pickedUrl(b.pick)), b.pick) : pickWork(await ask(searchUrl(b)), b)
    const rec = { v: 1, at: now() }
    if (b.pick) rec.pk = b.pick
    if (work) {
      const { key, ...rest } = work
      Object.assign(rec, rest, { page: OL + key, from: 'openlibrary' }, readWork(await ask(OL + key + '.json'), work.year))
    } else if (b.pick) return { v: 1, at: rec.at, miss: BOOK_MISS_GEN, pk: b.pick }
    if (!rec.summary) {
      // a picked work's summary is asked for by its own title and author
      const hit = await apple(b.pick ? { title: rec.title, author: rec.author, text: b.text } : { title: b.title, author: b.author || rec.author, text: b.text })
      if (hit) { rec.summary = hit.summary; rec.author ||= hit.author; rec.title ||= hit.title; rec.from = 'apple' } else if (hit === undefined) { if (!work) throw new Error('no answer'); rec.part = 1 }
    }
    if (rec.cover && b.bare) await withCover(rec)
    return rec.from ? rec : { v: 1, at: rec.at, miss: BOOK_MISS_GEN }
  }
  // could not be fetched: asked again a while later (part); nothing there: never asked for again
  async function withCover (rec) {
    allowed()
    const th = await cover(coverUrl(rec.cover)).catch(() => { rec.part = 1; return null })
    if (th) rec.th = th
    else if (!rec.part) delete rec.cover
    return rec
  }

  async function run () {
    while (pending.size && enabled() && failures < limits.failures) {
      // past the visit's cap only what the user asked for again goes on, in its turn
      const capped = done >= limits.perVisit
      const entry = capped ? [...pending].find(([, b]) => b.force) : pending.entries().next().value
      if (!entry) break
      const [id, b] = entry
      if (!b.force && !b.pic && fresh(id, b.pick)) { pending.delete(id); continue }
      // a gap after Open Library's last request, the picker's too, and the end of a wait it was told
      const seen = olSeq
      const wait = Math.max(olAt + limits.gapMs, olBusyUntil) - now()
      if (wait > 0) {
        await sleep(wait)
        // the wait is over even if the clock says otherwise (none in a test)
        if (olBusyUntil <= now() + wait) olBusyUntil = -Infinity
        if (!enabled()) break
        if (olSeq !== seen) continue // the picker asked meanwhile: a gap after that one
      }
      pending.delete(id)
      const count = b.force ? 0 : 1
      done += count
      asking.set(id, b)
      try {
        const was = records.get(id)
        let rec = recordOf(await lookup(b, was))
        const same = !!was && (was.pk || null) === (rec.pk || null)
        // nobody knows it now: what was found before for the same question stays (a site's bad day must not wipe a good record)
        if (rec.miss && same && !was.miss) rec = { ...was, at: rec.at }
        else if (rec.miss && same && was.miss > rec.miss) rec.miss = was.miss // a later matcher's miss keeps its generation
        if (b.bare && !rec.th && same && was.th && was.cover === rec.cover) rec.th = was.th // the cover's site is down today
        failures = 0
        tried.add(triedKey(id, b.pick))
        // one record a book: the question it replaces was not answered for good (back to it, it is asked again)
        if (was && (was.pk || null) !== (rec.pk || null)) tried.delete(triedKey(id, was.pk))
        records.set(id, rec)
        try { await store?.put(id, rec) } catch { /* storage full: known for this visit */ }
        if (!rec.miss) onChange(id)
        onSettle(id)
      } catch (err) {
        if (err.off) { done -= count; pending.set(id, b); break }
        failures++
        if (err.busy) { done -= count; pending.set(id, b); asking.delete(id); olBusyUntil = Math.max(olBusyUntil, now() + limits.busyMs) } else { tried.add(triedKey(id, b.pick)); onSettle(id) } // next visit
      } finally { asking.delete(id) }
    }
    // the site down: what the user asked for again stays waiting no longer, it could not be asked (a press tries again)
    if (failures >= limits.failures) {
      for (const [id, b] of [...pending]) if (b.force) { pending.delete(id); tried.add(triedKey(id, b.pick)); onSettle(id) }
    }
  }
  const entryOf = (b, unknownAuthor, force) => {
    // a picture that came from here is not the book's own: a record made again needs it again
    // asked by its own author when it has one: a looked-up author shown by the user's choice never changes the question
    // (none of its own: the title alone, as it was first asked)
    const author = b.ownFields ? b.ownFields.author || '' : b.author
    const e = { title: b.title, author: author === unknownAuthor ? '' : author, bare: !b.th || b.th === b.info?.th || b.use === 'looked' }
    if (validPick('book', b.pick)) e.pick = b.pick
    if (b.forms && !b.forms.listen) e.text = true
    if (force) e.force = true
    return e
  }
  const pickOf = b => validPick('book', b?.pick) ? b.pick : null
  const stateOf = (b, { unknownAuthor = '' } = {}) => {
    const r = mine(b.id, pickOf(b))
    const can = askableBook(b)
    const complete = can && !wantsInfo(b, unknownAuthor)
    // waiting counts only while it can still be asked this visit (not parked past the cap or after the failures)
    const p = pending.get(b.id)
    const runnable = !!p && (p.force || (done < limits.perVisit && failures < limits.failures))
    return lookupState({ rec: r || null, pending: runnable || asking.has(b.id) || (!r && !complete && !asked), tried: tried.has(triedKey(b.id, pickOf(b))), wants: can, complete, ownPic: !!(b.pic ? b.pic.own : b.th) })
  }
  // kick: something was queued while a run was ending (its loop done, its promise not yet settled): it runs again,
  // so an item asked for then is not left waiting for the next press
  let kick = false
  const pump = () => {
    kick = true
    running ||= (async () => { while (kick) { kick = false; await run() } })().finally(() => { running = null })
    return running
  }

  return {
    /** Read what is stored. Records that are not ours are ignored. */
    async load () {
      try { for (const id of await store?.keys() || []) { const r = recordOf(await store.get(id)); if (r) records.set(id, r) } } catch { /* none, then */ }
    },
    /** What is known about a book for the work picked (pick), or found without one; null for anything else. */
    get: (id, pick) => { const r = mine(id, validPick('book', pick) ? pick : null); return r && !r.miss ? r : null },
    /**
     * The picker's works for what the user typed (q.title, q.author; matchpick.js cleanQuery): one search at Open
     * Library, at least gapMs after its last request (the queue's or the picker's). A failure counts toward the site's
     * (three leave it for the visit); retry forgets them first. A "too many requests", told to the queue or the picker,
     * is said, not slept through.
     * -> { list, error?: 'off' | 'down' | 'busy' | 'failed', until? }
     */
    async candidates (q, { retry = false } = {}) {
      if (!enabled()) return { list: [], error: 'off' }
      if (retry) failures = 0
      if (failures >= limits.failures) return { list: [], error: 'down' }
      const busy = () => olBusyUntil > now() ? { list: [], error: 'busy', until: olBusyUntil } : null
      // a gap after Open Library's last request; again after one the queue made meanwhile; told to wait, said
      for (;;) {
        if (busy()) return busy()
        const seen = olSeq
        const wait = olAt + limits.gapMs - now()
        if (wait <= 0) break
        await sleep(wait)
        if (olSeq === seen) { if (busy()) return busy(); break }
      }
      try {
        const json = await ask(pickerUrl({ title: q?.title, author: q?.author }))
        failures = 0
        return { list: listWorks(json, limits.candidates || INFO_LIMITS.candidates) }
      } catch (err) {
        if (err.off) return { list: [], error: 'off' }
        if (err.busy) return { list: [], error: 'busy', until: olBusyUntil }
        failures++
        return { list: [], error: 'failed' }
      }
    },
    /** Look up these catalog books, those not known yet. -> resolves when the queue is empty. */
    want (books, { unknownAuthor = '' } = {}) {
      asked = true
      for (const b of books) {
        const pick = pickOf(b)
        const pic = fresh(b.id, pick) && needsCover(b)
        const queued = pending.get(b.id)
        // waiting already: it keeps its place and question, and fetches the cover its user now wants; a pick made
        // meanwhile (here or by sync) is what it asks, afresh (a cover alone was for the other question)
        if (queued) {
          if ((queued.pick || null) !== pick) pending.set(b.id, { ...entryOf(b, unknownAuthor, !!queued.force), ...(pic ? { pic: true } : {}) })
          else if (!queued.bare && entryOf(b, unknownAuthor, false).bare) queued.bare = true
          continue
        }
        if ((tried.has(triedKey(b.id, pick)) && !pic) || (fresh(b.id, pick) && !pic) || !wantsInfo(b, unknownAuthor)) continue
        pending.set(b.id, { ...entryOf(b, unknownAuthor, false), ...(pic ? { pic: true } : {}) })
      }
      return pump()
    },
    /**
     * Ask about these books again, now, whatever is known (the user pressed "look up again" or "look up all"):
     * ahead of the queue, past the visit's cap, the failures of this visit forgotten (never a "too many requests"
     * wait). Books without a title, and books already asked for again, are left. At most limit of them per press.
     * -> { queued, left, done }
     */
    again (books, { unknownAuthor = '', limit = limits.again } = {}) {
      const front = []; let left = 0
      for (const b of books || []) {
        // already asked for again, for the same work (a pick made since asks anew)
        const was = pending.get(b.id) || asking.get(b.id)
        if (!askableBook(b) || (was?.force && (was.pick || null) === pickOf(b)) || front.some(([id]) => id === b.id)) continue
        if (front.length >= limit) { left++; continue }
        tried.delete(triedKey(b.id, pickOf(b)))
        front.push([b.id, entryOf(b, unknownAuthor, true)])
      }
      if (front.length) {
        failures = 0
        const rest = [...pending].filter(([id]) => !front.some(([f]) => f === id))
        pending.clear()
        for (const [id, e] of [...rest.filter(([, e]) => e.force), ...front, ...rest.filter(([, e]) => !e.force)]) pending.set(id, e)
      }
      return { queued: front.length, left, done: pump() }
    },
    /** Where a catalog book stands (infosource.js lookupState). */
    state: stateOf,
    /** The books that lack what a lookup could give them (infosource.js needsInfo), and those asked for again not settled yet. */
    missing (books, opts) { return (books || []).filter(b => (wantsInfo(b, opts?.unknownAuthor) && needsInfo(stateOf(b, opts))) || !!(pending.get(b.id)?.force || asking.get(b.id)?.force)) },
    /** How many books asked for again are still waiting or being asked. */
    forced () { return [...pending.values(), ...asking.values()].filter(e => e.force).length },
    /** This one is on screen: it goes first. */
    first (id) { const b = pending.get(id); if (!b) return false; const rest = [...pending]; pending.clear(); pending.set(id, b); for (const [k, v] of rest) pending.set(k, v); return true },
    /** Forget records of books that left the library a while ago. */
    async prune (ids) {
      for (const [id, r] of [...records]) if (!ids.has(id) && now() - r.at > PRUNE_AFTER) { records.delete(id); try { await store?.del(id) } catch { /* next time */ } }
    },
    stop () { pending.clear() },
    get size () { return pending.size }
  }
}

/** One request: no cookies, no referrer, a time limit, a cap on what is read. fetch: the browser's. */
export async function httpGet (url, fetch, limits = INFO_LIMITS) {
  const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(limits.timeoutMs) })
  if (res.status !== 200) return { status: res.status, json: null }
  if (+res.headers.get('content-length') > limits.answer) throw new Error('answer too long')
  const { bytes, truncated } = await readCapped(res.body, limits.answer)
  if (truncated) throw new Error('answer too long')
  return { status: 200, json: JSON.parse(new TextDecoder().decode(bytes)) }
}
