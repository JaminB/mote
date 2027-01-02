// Audiobooks: which audio files are a book's chapters, whose book it is, and how far through it the
// listener is. Pure. library.js runs markBooks() after naming.js has read every file, so a chapter is
// told apart from a music track the same way an episode is from a film: from file names, what a source
// supplied, embedded tags and the user's own choice. Nothing here is stored.
import { cleanMarks } from './mp4.js'
import { slug } from './naming.js'
import { title as titleCase } from './infer.js'

export const UNKNOWN_AUTHOR = 'Unknown author'
/** One book's identity across torrents, formats and spellings; '' when its title has no letters. */
export const bookId = (author, title) => slug(title) ? (slug(author) || 'unknown') + '~' + slug(title) : ''

const HINT = /\b(?:audio ?books?|h(?:ö|oe)rb(?:u|ü|ue)ch(?:er)?|livres? audio|librivox|unabridged|abridged|narrated by|read by)\b/i
const GENRE = /\b(?:audio ?books?|h(?:ö|oe)rbuch|spoken ?word|speech)\b/i
// "Part 3" and "Book 2" also name pieces of music, so they count only for files that are not song-length
const CHAPTER = /(?:^|[^\p{L}])(?:chapter|chap|ch|kapitel|chapitre|cap[ií]tulo)[\s._-]*\d+/iu
const PART = /(?:^|[^\p{L}])(?:part|section|book|side|track)[\s._-]*\d+/iu
const BITRATE = /_(\d{2,3}kb)\.mp3$/i // the Internet Archive's smaller copies of any upload: name_64kb.mp3
const LIBRIVOX = /_\d{1,3}(?:-\d{1,3})?_[a-z]\w*_\d{2,3}kb\.mp3$/i // LibriVox's own: title_01_author_64kb.mp3
export const NUM_WORDS = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty'
const DISC_NO = `(?:\\d{1,3}|${NUM_WORDS})(?:\\s*of\\s*(?:\\d{1,3}|${NUM_WORDS}))?`
// a disc of the book in the folder above: "CD 2", "Disc 1 of 12", "Disk One", "D01", "CD1 - Dawn", "Part 3"
export const DISC_DIR = new RegExp(`^(?:(?:part|side|tape)\\s*[-_.]?\\s*\\d+|(?:cd|dis[ck])\\s*[-_.]?\\s*${DISC_NO}(?:\\s*[-–:]\\s.*)?|d\\d{1,3})$`, 'i')
// a disc of the book its name begins with: "Emma - Disc 1"
export const DISC_TAIL = new RegExp(`^(.*?\\S)\\s*[-–,]\\s*(?:(?:cd|dis[ck])\\s*[-_.]?\\s*${DISC_NO}|d\\d{1,3})$`, 'i')
// an album tag of one disc names the book: "Emma - D04" -> "Emma"; a ripper's placeholder names nothing
const discless = s => { const t = String(s ?? '').slice(0, NAME_MAX).trim(); return PLACEHOLDER.test(t) ? '' : DISC_TAIL.exec(t)?.[1] || t }
const PLACEHOLDER = /^(?:no title|untitled|unknown(?: album| title)?|\(?none\)?)$/i
// a genre that names a kind of music; any other ("Other", "Fiction", a series' name) says nothing either way
const MUSIC = /\b(?:rock|pop|jazz|blues|classical|metal|punk|hip[ -]?hop|rap|r&b|rnb|soul|funk|disco|house|techno|trance|electronic|electronica|edm|dance|ambient|dubstep|drum (?:and|&|n) bass|dnb|reggae|ska|country|folk|bluegrass|gospel|soundtrack|score|opera|symphon\w*|orchestral|chamber music|baroque|instrumental|new age|latin|salsa|samba|bossa nova|[kj]-?pop|indie|alternative|grunge|emo|hardcore|industrial|synth\w*|lo-?fi|chill\w*|trap|grime|psychedelic|easy listening|lounge|a cappella|choral|christmas|big band|swing|bebop|fusion|flamenco|tango|polka|celtic|afrobeats?|world music|singer[ -]songwriter|karaoke)\b/i
/** Does a genre tag name a kind of music? A book's genre, or one that names nothing, does not. */
export const musicGenre = g => !!g && !GENRE.test(String(g)) && MUSIC.test(String(g).slice(0, 300).replace(BOOK_GENRES, ' '))
// kinds of book named with a word of music: fiction, not music
const BOOK_GENRES = /\b(?:space|soap|horse) opera\b/gi
// a folder named for what it holds is no person: "The First Law Standalones", "Complete Collection"
const COLLECTION = /\b(?:trilogy|tetralogy|duology|series|saga|collection|collected|standalones?|omnibus|box ?set|anthology|complete|novels|books|stories|works|cycle|chronicles)\b/i
/** What loose stories are called when nothing names them. */
export const STORIES = 'Short stories'
const LOSSY = new Set(['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wma', 'mp2'])
const SONG_MAX = 8 * 60
const LONG = 20 * 60
const STATED = 3 * 3600
// A file this large is a whole book, not one chapter of the book its folder is named after.
const WHOLE = { m4b: 60e6, other: 150e6 }
const BARE_MIN = 20 // bare-numbered files ("07.mp3") that are a book's pieces, not an album's songs
const BARE_LONG = 15 * 60
const NAME_MAX = 300 // names are a stranger's text: nothing below reads more of one than this

// "Unb" is a ripper's unabridged, "(digital)", "64K by chapter" and "(Reader) chaptered" how it was cut: only in
// brackets or where a ripper puts them ("Digital Ghosts", "Chaptered Lives", "The Unb Ranch" are titles)
const MB = /\s*(?:[[({]\s*(?:digital|chaptered|unb)\s*[\])}]|[[({]?\b(?:unabridged|abridged|audio ?books?|h(?:ö|oe)rbuch|librivox(?: recording)?|retail|mp3|m4b|m4a|flac|aac|vbr|\d{2,3} ?k(?:bps|b)?(?:\s+by\s+chapters?)?)\b[\])}]?|(?<=[)\]]\s*)chaptered\b|(?<=\s[-–]\s*)unb\b(?=\s*(?:$|[-–[({])))/gi
// ": A Novel", "(A Novel)" at the end of a title: what a store adds, not the book's name
const NOVEL = /\s*(?:[:꞉–-]\s*an?\s+novel|[([]\s*an?\s+novel\s*[)\]])\s*$/i
// I to XXXIX in capitals, as series count their books ("The Ember Gate II")
const ROMAN = '(?=[IVX])X{0,3}(?:IX|IV|V?I{0,3})'
const romanValue = s => { let n = 0; let last = 0; for (const c of [...s].reverse()) { const v = { I: 1, V: 5, X: 10 }[c]; n += v < last ? -v : v; last = Math.max(last, v) } return n }
const countOf = s => /^\d/.test(s) ? +s : /^[ivx]+$/i.test(s) ? romanValue(s.toUpperCase()) : NUM_WORDS.split('|').indexOf(s.toLowerCase()) + 1
// "(The Ember Gate II) The Salt Road": a numbered series in brackets before the title
const SERIES_LEAD = new RegExp(`^[([]\\s*([^()[\\]]*?\\p{L}[^()[\\]]*?)\\s+(\\d{1,3}|${ROMAN})\\s*[)\\]]\\s*(?=\\S)`, 'u')
// "Copper Dawn Book II of the Lantern Trilogy": the title, then which book of which series
const BOOK_OF = new RegExp(`^(.*?\\p{L}.*?)[\\s,:꞉-]+(?:book|volume|vol\\.?|part)\\s+(\\d{1,2}|${ROMAN}|${NUM_WORDS})\\s+of\\s+(?:the\\s+)?(\\d{1,2}|.*?\\p{L}.*?)(?:\\s+(?:trilogy|series|duology|tetralogy|quartet|saga))?$`, 'iu')
// "The Glass Lanterns 09": a series and the number of the book in it (a leading zero counts books)
const SERIES_NO = /^(.*\p{L}.*?)[\s,]+(?:#\s*)?(\d{1,2})$/u
// a title that is only a series and its number: "Lantern Tales Book 2"
const SERIES_ONLY = /^.+?[\s,]+(?:book|vol\.?|volume|#)\s*\d{1,3}(?:\.\d)?$/i
const COUNT_WORD = /^(?:book|vol\.?|volume|part|pt|dis[ck]|cd|chapter|ch|track|no\.?|episode|season|day)$/i
// "Book One", "Vol. 2": which book of a series, said in a bracket of its own
const COUNTED = new RegExp(`^(?:book|vol\\.?|volume)\\s+(\\d{1,2}|${ROMAN}|${NUM_WORDS})$`, 'i')
// a part of a name made of bracketed bits only: "(Lantern Tales - Day 2) (Odo Brant)"
const BRACKETED = /^(?:[([][^()[\]]*[)\]]\s*)+$/
// " - " splits a name, but not inside brackets: "Title - (Saga - Day 2)" is two parts
function parts (s) {
  const out = []; let depth = 0; let from = 0
  for (const m of s.matchAll(/[()[\]]|\s+[-–]\s+/g)) {
    const t = m[0]
    if (t === '(' || t === '[') depth++
    else if (t === ')' || t === ']') depth = Math.max(0, depth - 1)
    else if (!depth) { out.push(s.slice(from, m.index)); from = m.index + t.length }
  }
  out.push(s.slice(from))
  return out
}
const BY = /\s*[[(,-]?\s*\b(?:narrated|read)\s+by\s+([^[\](){}]+?)\s*(?=$|[[\](){}])[\])]?/i
const YEAR = /\s*[([]((?:1[5-9]|20)\d{2})[)\]]/
// "1898 - The Turn of the Screw": the year first, a letter when an author had several that year
const YEAR_LEAD = /^((?:1[5-9]|20)\d{2})[a-z]?$/
// "(Reader) 128k 10.20.30 {600mb}": a careful ripper's reader, bit rate, running time and size
// (beside a reader the "k" may be left out: "(Reader) 64 10.20.30")
const SPEC = /\s*(?:\(([^()]{1,60})\)\s*\b(\d{2,3}) ?(?:k(?:bps|bit)?)?|\b(\d{2,3}) ?k(?:bps|bit)?)\s+(\d{1,3})[.:]([0-5]\d)[.:]([0-5]\d)(?!\d)\s*(?:\{[^{}]{0,20}\})?/i
// "(Reader) (64kbps)", "(Reader) – (64kbps)": a reader beside a bit rate, with no running time
const READER_RATE = /\s*\(([^()]{1,60})\)\s*(?:[-–]\s*)?[([]\s*(\d{2,3}) ?k(?:bps|bit|b)?\s*[)\]]/i
// Is this, in brackets beside a bit rate or a running time, a reader? Only what looks like a person's name: capitalised
// words (min to 4; "van", "de" and initials allowed), no digit, comma or country code ("(US)"); no publisher, ripper,
// release, edition or series word anywhere ("(Tantor Media)") nor a publisher's or edition's whole name ("(Box Set)"), no small word inside and no article, count or
// part word first ("(The Second Journey)", "(Part One)"; "(Odo Day)" is a name). loose, for a ripper's reader beside a
// running time ("(odo brant) 64k 10.20.30", "(OB) …"): small letters and one word too.
// A subtitle that looks like a name still passes: brackets alone cannot tell.
const NOT_NAME = /\b(?:edition|version|remaster(?:ed)?|excerpts?|samples?|dramati[sz](?:ed|ation)|abridged|unabridged|unb|digital|retail|audio|media|publishing|publishers?|productions?|studios?|records|recordings?|press|ripped|rip(?:s|per)?|chaptered|audible|downpour|mono|stereo|audio ?books?|saga|series|trilogy|duology|chronicles?|cycle|tales|collection|anthology|omnibus|prologue|epilogue|intro|others|by|includes?|bonus|material|afterword|foreword|de ?luxe|classics|tie\W?in|books|release|uncut|inc|llc|ltd|narrat\w*|gelesen|whispersync)\b/i
// a publisher's or an edition's name, anywhere in it; each word alone may be a surname ("Ann House", "Ann Reading").
// A word before "Library" or "Reading" that is no given name makes it a publisher or a series ("Modern Library",
// "Bedtime Reading"); so does a name ending in "Reading" after two words and more ("Odo Brant Reading")
const NOT_PHRASE = new RegExp('\\b(?:box set|large print|random house|listening library|recorded books|(?:director\'?s|producers?\'?s?|extended|final|theatrical) cut|revised text|special release|(?:young|junior|early|new) readers|(?:read|sing) (?:along|aloud)|reading group|group reading|text only|(?:public|modern|everyman\'?s?|national|university|county|city|digital|classic|children\'?s) library|(?:bedtime|easy|light|summer|holiday|evening|morning|family|guided|selected|dramatic|public) reading)\\b' +
  '|^(?:lu par|with)\\b|\\S\\s+par\\s+\\S|\\S\\s+\\S+\\s+reading$|\\s(?:reads|presents)$', 'i')
// a rank and one word is a character ("Inspector Morrow"); with a whole name after it, a person ("Lord Odo Brant")
const RANK = /^(?:inspector|detective|captain|doctor|lord|lady|king|queen|prince|princess)$/i
const NOT_FIRST = new RegExp(`^(?:the|an?|of|and|book|vol\\.?|volume|part|pt|dis[ck]|cd|chapters?|tracks?|day|season|episode|act|scene|full|complete|original|radio|bbc|adaptation|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|final|${NUM_WORDS})$`, 'i')
const COUNTRY = /^(?:US|USA|UK|GB|AU|CA|NZ|EU|IE|DE|FR)$/
// Several readers, only in the slot beside a bit rate or a running time: "(Full Cast)", "(Odo Brant and Cast)", "(Odo
// Brant and others)", and "(Odo Brant & Ann Lee)", "(Odo Brant, Ann Lee & Cy Moor)": an ampersand, each side a person.
// "A and B" or "A, B and C" are as often a subtitle ("(Iron Gates and Salt Roads)"), so they are none. spec: beside a
// running time, where a ripper's readers were always read, commas alone and surnames alone too ("(Brant,Lee)")
function castish (s, spec = false) {
  const t = String(s ?? '').trim().slice(0, 120)
  if (/^(?:a\s+|the\s+)?full\s+cast$/i.test(t)) return true
  const more = /^(.+?)\s+(?:and|&)\s+(?:others|(?:a\s+|the\s+)?(?:full\s+)?cast)$/i.exec(t)
  if (more) return personish(more[1])
  // ";" and "/" part names as a comma does
  const bits = t.split(/\s*[,;/&]\s*/)
  return (spec ? /[&,;/]/ : /&/).test(t) && bits.length >= 2 && bits.every(b => personish(b, spec ? 1 : 2))
}
const PARTICLE = /^(?:van|von|de|der|den|du|di|da|del|della|la|le|bin|al|ten|ter)$/
export function personish (s, min = 2, loose = false) {
  const t = String(s ?? '').trim().slice(0, 60)
  if (!t || /[\d_{}[\](),;/&]/.test(t) || NOT_NAME.test(t) || NOT_PHRASE.test(t)) return false
  const words = t.split(/\s+/)
  if (words.length === 2 && RANK.test(words[0])) return false
  if (words.length < (loose ? 1 : min) || words.length > 4 || PARTICLE.test(words[0]) || NOT_FIRST.test(words[0]) || words.some(w => COUNTRY.test(w))) return false
  // small words inside are no name's ("Song of the Tide", "Salt and Iron"), save a particle
  if (words.some(w => /^(?:the|an?|of|and|in|on|to|for)$/i.test(w))) return false
  return loose || words.every(w => PARTICLE.test(w) || /^\p{Lu}/u.test(w))
}
const base = p => p.slice(p.lastIndexOf('/') + 1)
const stem = p => base(p).replace(/\.[a-z0-9]{1,5}$/i, '')
const extOf = p => (/\.([a-z0-9]{1,5})$/i.exec(p)?.[1] || '').toLowerCase()
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
const tidy = s => s.replace(/[[({]\s*[\])}]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–,:;]+|[\s\-–,:;]+$/g, '').trim()
// underscores are spaces; dots are too, in a name that has no spaces ("The.Time.Machine")
const spaced = s => { s = String(s ?? '').slice(0, NAME_MAX).replace(/_+/g, ' '); return /\s/.test(s.trim()) ? s : s.replace(/\.+/g, ' ') }

/**
 * "Frank Herbert - Dune (Dune Chronicles #1) [Unabridged]" -> { author, title, series, seriesIndex,
 * narrator, year }, only what the name says. lead: the number in front of a title ("02 - Emma").
 * dur (seconds) and kbps: the running time and bit rate, when the name states both.
 */
export function parseBookName (raw) {
  const out = {}
  // LibriVox's item names end in the month it was catalogued: "game_of_life_0911_librivox"
  let s = spaced(raw).replace(/\s+\d{4}(?=\s+librivox\s*$)/i, '')
  const by = BY.exec(s)
  if (by) { out.narrator = tidy(by[1]); s = s.slice(0, by.index) + ' ' + s.slice(by.index + by[0].length) }
  const reader = r => { if (r && !out.narrator && !/^n\/?a$/i.test(r.trim())) out.narrator = tidy(r) }
  const spec = SPEC.exec(s)
  if (spec) {
    out.kbps = +(spec[2] ?? spec[3])
    out.dur = +spec[4] * 3600 + +spec[5] * 60 + +spec[6]
    if (personish(spec[1], 1, true) || castish(spec[1], true)) reader(spec[1])
    s = s.slice(0, spec.index) + ' ' + s.slice(spec.index + spec[0].length)
  }
  const rate = !spec && READER_RATE.exec(s)
  if (rate && !personish(rate[1]) && !castish(rate[1])) rate.index = -1
  if (rate && rate.index >= 0) { out.kbps = +rate[2]; reader(rate[1]); s = s.slice(0, rate.index) + ' ' + s.slice(rate.index + rate[0].length) }
  const y = YEAR.exec(s)
  if (y) { out.year = +y[1]; s = s.replace(y[0], ' ') }
  s = tidy(s.replace(MB, ' ').replace(NOVEL, ''))
  const series = (name, n) => { name = tidy(name.replace(/[\s,]*(?:book|vol\.?|volume|no\.?|#)\s*$/i, '')); if (name) out.series = name; out.seriesIndex = typeof n === 'number' ? n : +n }
  const paren = /[([]\s*([^()[\]]*?)[\s,]*(?:\bbook|#|\bvol\.?|\bvolume|\bpart)\s*(\d{1,3}(?:\.\d)?)\s*[)\]]/i.exec(s)
  if (paren) { series(paren[1], paren[2]); s = tidy(s.slice(0, paren.index) + ' ' + s.slice(paren.index + paren[0].length)) }
  const bits = parts(s).map(tidy).filter(Boolean)
  const first = bits.length > 1 && YEAR_LEAD.exec(bits[0])
  if (first) { out.year ??= +first[1]; bits.shift() }
  // "Author - Title - 2011": a year last, after two names, is the year
  if (bits.length >= 3 && YEAR_LEAD.test(bits.at(-1))) { const last = bits.pop(); out.year ??= +last.slice(0, 4) }
  // "Author - Title - (Saga - Day 2) (Reader)": bracketed bits after the title are no part of it; a person there reads it.
  // One bracket alone may be the title's subtitle ("- (The Second Book)"), so it stays.
  const groups = bits.length >= 3 && BRACKETED.test(bits.at(-1)) ? [...bits.at(-1).matchAll(/[([]([^()[\]]*)[)\]]/g)].map(g => g[1]) : []
  if (groups.length >= 2) {
    bits.pop()
    const count = groups.map(g => COUNTED.exec(g.trim()))
    const named = groups.filter((g, n) => !count[n] && !/\s-\s/.test(g))
    const at = count.findIndex(Boolean)
    // "(Ember Saga) (Book One)": the series and its number
    if (at >= 0 && out.seriesIndex == null && named.some(g => !personish(g))) series(named.find(g => !personish(g)), countOf(count[at][1]))
    // "(Salt Saga) (Reader)": a series without its number
    else if (at < 0 && !out.series) { const g = named.find(g => !personish(g) && COLLECTION.test(g)); if (g) out.series = tidy(g) }
    // the last of them only, after a series ("(Lantern Tales - Day 2) (Odo Brant)", "(Salt Saga) (Odo Brant)"); after
    // anything else it may as well be a subtitle, a publisher or an edition
    const last = groups.at(-1)
    if (personish(last) && named.includes(last) && groups.some(g => g !== last && (COUNTED.test(g.trim()) || COLLECTION.test(g) || /\d/.test(g)))) reader(last)
  }
  // "Title Book II of the Saga Trilogy": which book of which series, and so the part that is the title
  let titled = -1
  for (let i = 0; i < bits.length && out.seriesIndex == null; i++) {
    const m = BOOK_OF.exec(bits[i])
    if (!m || /^(?:book|vol\.?|volume|part)\s/i.test(m[3])) continue
    // "Salt Saga Book Two of Three", "… of the Trilogy": the count of books, not a series; the name before is the series
    // (and the whole name the title). "Part One of Two" is a part of one book.
    if (new RegExp(`^(?:\\d{1,2}|${ROMAN}|${NUM_WORDS}|trilogy|series|saga|duology|tetralogy|quartet|cycle)$`, 'i').test(m[3].trim())) {
      if (!/\bpart\s+\S+\s+of\s/i.test(bits[i])) { series(m[1], countOf(m[2])); titled = i }
      continue
    }
    series(m[3], countOf(m[2])); bits[i] = tidy(m[1]); titled = i
  }
  // "(The Ember Gate II) The Salt Road"
  for (let i = 0; i < bits.length && out.seriesIndex == null; i++) {
    const m = SERIES_LEAD.exec(bits[i])
    // "(Disc II)", "(Act II)" count something else; "(Henry V)" is a king
    if (m && !COUNT_WORD.test(m[1]) && !/^(?:act|scene)$/i.test(m[1]) && (/^\d/.test(m[2]) || /\s/.test(m[1].trim()))) { series(m[1], countOf(m[2])); bits[i] = bits[i].slice(m[0].length); titled = i }
  }
  // a middle part with a number is the series: "Author - Saga 02 - Title", "Author - [Saga 02] - Title"
  const NUMBERED = /^[[(]?(.*?)[\s,]*(?:\bbook|#|\bvol\.?|\bvolume)?\s*(\d{1,3}(?:\.\d)?)[\])]?$/i
  const lead = /^(?:book|vol\.?|volume|#)?\s*(\d{1,3}(?:\.\d)?)$/i.exec(bits[0] || '')
  if (lead && bits.length > 1) { out.lead = +lead[1]; bits.shift() } else {
    const glued = /^(?:(?:book|vol\.?|volume|#)\s*(\d{1,3}(?:\.\d)?)[\s.:,)-]+|(\d{1,2})[.)]\s*|(0\d)\s+)(?=\S*\p{L})/iu.exec(bits[0] || '')
    if (glued) { out.lead = +(glued[1] ?? glued[2] ?? glued[3]); bits[0] = bits[0].slice(glued[0].length) }
  }
  // "Author - 2008 - Title": a year between the names is the year, not a series called "2" numbered 8
  const mid = bits.findIndex((b, i) => i > 0 && i < bits.length - 1 && /^[[(]?(?:1[89]|20)\d\d[\])]?$/.test(b))
  if (mid > 0) { out.year ??= +bits[mid].replace(/\D/g, ''); bits.splice(mid, 1) }
  // "The Glass Lanterns 09 - Title", "The Glass Lanterns 9 - Title - Author": a numbered series first is no author
  const no = out.lead == null && bits.length >= 2 && out.seriesIndex == null && SERIES_NO.exec(bits[0])
  // ("Harbor 451", "Lantern 22 - Author - Reader" are titles; "Lena Ash 01" a person)
  // ("Voyage 2 - Author - Reader": a one-word title and two names)
  // ("Station 07 - Author": a one-word title and a person)
  const twoNames = no && !/\s/.test(no[1].trim()) && bits.slice(1).every(b => personish(b))
  if (no && !twoNames && (bits.length >= 3 ? /^0?\d$/ : /^0\d$/).test(no[2]) && !COUNT_WORD.test(no[1]) && !personish(no[1])) {
    series(no[1], no[2]); bits.shift()
    if (bits.length === 2) { out.title = bits[0]; out.author = bits[1] } else out.title = bits.join(' - ')
    return done(out, raw)
  }
  // "Title Book II of the Saga - Author": the title first, so the other part is the author
  if (titled === 0 && bits.length === 2) { out.title = bits[0]; out.author = bits[1]; return done(out, raw) }
  if (bits.length >= 3) {
    const at = bits.findIndex((b, i) => i > 0 && i < bits.length - 1 && NUMBERED.test(b))
    if (at > 0) { const m = NUMBERED.exec(bits[at]); series(m[1], m[2]); bits.splice(at, 1) }
  }
  if (bits.length >= 2) { out.author = bits.shift(); out.title = bits.join(' - ') } else out.title = bits[0] || ''
  if (out.seriesIndex == null) {
    // "Title: Series, Book 2", as stores name them (a colon may be Windows' stand-in "꞉")
    const store = /^([^:꞉]*?\p{L}[^:꞉]*?)\s*[:꞉]\s*([^:꞉]*?\p{L}[^:꞉]*?)[\s,]+(?:book|vol\.?|volume|#)\s*(\d{1,3}(?:\.\d)?)$/iu.exec(out.title)
    if (store) { series(store[2], store[3]); out.title = tidy(store[1]) }
    // "The Expanse Book 2": the series, and the only title there is
    const m = !store && /^(.+?)[\s,]+(?:book|vol\.?|volume|#)\s*(\d{1,3}(?:\.\d)?)$/i.exec(out.title)
    if (m) series(m[1], m[2])
    // "The First Law 01 The Blade Itself": a number with a leading zero between two names counts books
    const z = !store && !m && /^(\S.*?\p{L}\S*)\s+(0\d)\s+(\p{L}.*)$/u.exec(out.title)
    if (z) { series(z[1], z[2]); out.title = z[3] }
  }
  if (!out.author) {
    const m = /^(.+?)\s+by\s+(\p{Lu}[\p{L}.'’-]*(?:\s+\p{L}[\p{L}.'’-]*){1,3})$/u.exec(out.title)
    if (m) { out.title = m[1]; out.author = m[2] }
  }
  return done(out, raw)
}
function done (out, raw) {
  if (out.title && !/\p{Lu}/u.test(raw)) out.title = titleCase(out.title) // a name typed all in small letters
  for (const k of Object.keys(out)) if (out[k] === '' || (typeof out[k] === 'number' && !Number.isFinite(out[k]))) delete out[k]
  return out
}

const average = xs => xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : 0

/**
 * A file's name without the number that counts its pieces, and that name as a key: "Saga 2 disk 07"
 * -> "Saga 2", "Title - 3 of 12" -> "Title", "01 - The Beginning" -> "The Beginning", "Chapter 4" -> "".
 * The files of one recording share the key; whole books beside each other do not. Linear in the name.
 */
export function pieceName (p) {
  const { text, key } = piece(p)
  return { text, key }
}
// pieceName, and the list number taken off the front (lead) and the piece's own number (no)
function piece (p) {
  const s = spaced(stem(p).replace(/_\d{2,3}kb$/i, '')).replace(SPEC, ' ')
  const t = s.match(/\d+|\D+/g) || []
  let k = -1
  for (let i = t.length - 1; i >= 0; i--) if (/^\d/.test(t[i])) { k = i; break }
  if (k < 0) return { text: tidy(s), key: slug(s) }
  let from = k
  // "3 of 12", "3-12": the count goes with it
  // (spaced, "Lantern 1 - 01", the first number is the name's)
  if (k >= 2 && /^\d/.test(t[k - 2]) && /^(?:\s*of\s*|-)$/i.test(t[k - 1])) from = k - 2
  // and the disc before it: "Title - D04.14-15", "Title CD2-07"
  // ("Disc 01 - AudioTrack 07", a ripper's)
  let before = (t.slice(0, from).join('')).replace(/(?:\b(?:part|pt|cd|dis[ck]|chapter|chap|ch|(?:audio ?)?track|file|section|no)\.?)?[\s._#-]*$/i, '').replace(/[\s._-]*\b(?:d|cd|dis[ck])\s*[-_.]?\s*\d{1,3}[\s._#-]*$/i, '')
  // a file numbered twice, "01 - Title Part 1": the place in the list goes too
  // (a number before a space alone only when zero-padded: "7 Days Part 1" is a title)
  // only when a word says the last number counts pieces ("Part 1"): "01 - Variation 1" is a song's own name
  const counted = /\b(?:part|pt|cd|dis[ck]|chapter|chap|ch)\.?[\s._#-]*$/i.test(t.slice(0, from).join(''))
  const lead = from > 1 && counted ? /^(?:0\d{1,2}(?:\s*[-.)]\s*|\s+)|\d{1,3}\s*[-.)]\s*)(?=\S)/.exec(before) : null
  const tail = t.slice(k + 1).join('')
  const text = tidy((lead ? before.slice(lead[0].length) : before) + ' ' + tail)
  // full: the key with the list number kept, as names alone tell pieces of a book from songs (see bookish)
  return { text, key: slug(text), full: lead ? slug(tidy(before + ' ' + tail)) : slug(text), lead: lead ? +lead[0].replace(/\D/g, '') : null, no: +t[k] }
}
// pieceName of each file of a folder; where files of one name number their pieces alike under different list numbers
// ("1. Kings Part 1", "2. Kings Part 1"), the list number is part of the name: two books, not one
function pieceKeys (paths) {
  const ns = paths.map(piece)
  const by = new Map()
  ns.forEach((n, i) => { if (n.key && n.lead != null) { if (!by.has(n.key)) by.set(n.key, []); by.get(n.key).push(i) } })
  for (const is of by.values()) {
    if (new Set(is.map(i => ns[i].no)).size === is.length || new Set(is.map(i => ns[i].lead)).size < 2) continue
    for (const i of is) ns[i] = { ...ns[i], key: ns[i].key + '-' + ns[i].lead, text: ns[i].lead + ' ' + ns[i].text }
  }
  return ns
}

const lossyFiles = files => files.every(f => LOSSY.has(extOf(f.p)) && f.l > 0)

// Is this folder of audio a book? files: [{ p, l, m, x }]. -> why, or null
function bookish (files, name, dir = bookDir(files[0].p)) {
  if (files.some(f => f.m.ext === 'm4b' || extOf(f.p) === 'm4b')) return 'm4b'
  // hours stated in the folder's name: no album says that of itself
  if (parseBookName(dir.at(-1) || name).dur >= STATED) return 'stated'
  // a folder says it in its own name or any above it, so "Audiobooks/Emma/01.mp3" counts
  const says = s => HINT.test(spaced(s))
  if (says(name) || files.some(f => f.p.split('/').some(says) || says(f.x?.album) || GENRE.test(f.x?.genre || ''))) return 'named'
  // what names and sizes say counts only where no tag names a kind of music
  if (!files.some(f => musicGenre(f.x?.genre))) {
    // a file that states its own running time and bit rate ("1970 - Title (Reader) 64k 00.40.46")
    if (files.some(f => parseBookName(stem(f.p)).dur >= LONG)) return 'stated'
    // an hour and more in one lossy file, or long pieces: at 320 kb/s a 40 MB song would be 17 minutes
    if (lossyFiles(files) && (files.length < 3 ? files.every(f => f.l >= 80e6) : average(files.map(f => f.l)) >= 40e6)) return 'size'
  }
  if (files.length < 3) return null
  // beside every 64 kb chapter there may be a 128 kb and an Ogg copy under a plainer name
  if (files.filter(f => LIBRIVOX.test(f.p)).length >= Math.max(3, files.length / 4)) return 'librivox'
  const times = files.map(f => f.m.dur).filter(d => d > 0)
  const avg = average(times)
  const many = rx => files.filter(f => rx.test(stem(f.p)) || rx.test(f.m.title || '')).length >= Math.max(3, files.length / 2)
  if (many(CHAPTER)) return 'chapters'
  if (avg > SONG_MAX && many(PART)) return 'chapters'
  const music = files.some(f => musicGenre(f.x?.genre))
  // long files alone are a book only when their tags do not name a kind of music (a set of mixes)
  if (times.length >= 3 && avg >= LONG && !music) return 'long'
  if (music) return null
  // "Title 001 of 408": nobody cuts an album into thirty and more numbered pieces of one name
  if (files.filter(f => (/\d\s*of\s*(\d{1,4})(?!\d)/i.exec(stem(f.p))?.[1] || 0) >= 30).length >= 3) return 'pieces'
  // many numbered pieces of one name that are not songs: "Saga 2 disk 01"..., big or very many
  const big = lossyFiles(files) && average(files.map(f => f.l)) >= 12e6
  const enough = (k, m = new Map()) => { for (const n of pieceKeys(files.map(f => f.p))) if (n[k]) m.set(n[k], (m.get(n[k]) || 0) + 1); const most = Math.max(0, ...m.values()); return most >= 5 && (most >= 30 || big) }
  if (enough('full')) return 'pieces'
  // Shapes of names alone that a suite, a soundtrack's cues or a live show have as often as a book: "01 - Suite Part 1"
  // (the same name once the list number is off), "01.mp3" to "26.mp3", big, more of them than an album has songs. A
  // book only with a sign of its own: three lengths and more read that average a book's pieces (BARE_LONG). What the
  // folders beside it are says nothing (an artist's folder holds a memoir or a mix as often)
  const read = times.length >= 3 && avg >= BARE_LONG
  if (read && enough('key')) return 'numbered'
  if (read && big && files.filter(f => /^\d{1,3}$/.test(stem(f.p).trim())).length >= BARE_MIN) return 'bare'
  return null
}
// what main's rules of names, tags and sizes say on their own; any other reason says nothing of the folders beside it
const PLAIN = new Set(['m4b', 'stated', 'named', 'size', 'librivox', 'chapters', 'long', 'pieces'])
// a sign of a book beyond the shape of names: a tag or name that says so, hours stated, LibriVox's names, lengths read
const SIGNS = new Set(['m4b', 'stated', 'named', 'librivox', 'long', 'numbered', 'bare'])

// The folder a file's book is in: its own, the one above a "CD 2", or "Emma" for "Emma - Disc 1".
// discs: folders that are discs by where they are (numbered siblings, see bareDiscs).
function bookDir (p, discs) {
  const dirs = p.split('/').slice(0, -1)
  while (dirs.length) {
    const last = dirs[dirs.length - 1].slice(0, NAME_MAX).trim()
    if (DISC_DIR.test(last) || discs?.has(dirs.join('/')) || discOfParent(last, dirs[dirs.length - 2])) { dirs.pop(); continue }
    const tail = DISC_TAIL.exec(last)
    if (tail) dirs[dirs.length - 1] = tail[1]
    break
  }
  return dirs
}
// "Emma (Unabridged)/Emma (Unabridged) Part 1-2": a folder named after the one it is in, and a number, is a disc of it
// (a word says it is a piece: "The Lantern/The Lantern 2" may be the second book)
const PIECE_TAIL = /[\s,_-]*\b(?:part|pt|cd|dis[ck])\.?[\s._-]*\d{1,3}(?:\s*(?:-|of)\s*\d{1,3})?$/i
function discOfParent (name, parent) {
  if (!parent) return false
  const t = name.replace(PIECE_TAIL, '')
  return t !== name && !!slug(t) && slug(t) === slug(parent.slice(0, NAME_MAX))
}
// "01", "02" side by side in a folder holding no audio of its own: the discs of the book it is
// Numbered folders that each hold a whole book ("Saga/1", "Saga/2": a book each) are books, not discs:
// one is whole when it is as big as a book (DISC_MAX) or a file in it says it is hours long.
const DISC_MAX = 250e6
function bareDiscs (audio) {
  const loose = new Set(); const numbered = new Map(); const size = new Map(); const whole = new Set()
  for (const f of audio) {
    const dirs = f.p.split('/').slice(0, -1)
    const at = dirs.join('/')
    loose.add(at)
    size.set(at, (size.get(at) || 0) + (+f.l || 0))
    if (parseBookName(stem(f.p)).dur >= STATED || (extOf(f.p) === 'm4b' && f.l >= WHOLE.m4b)) whole.add(at)
    if (dirs.length < 1 || !/^\d{1,3}$/.test(dirs[dirs.length - 1].trim())) continue
    const up = dirs.slice(0, -1).join('/')
    if (!numbered.has(up)) numbered.set(up, new Set())
    numbered.get(up).add(dirs.join('/'))
  }
  const out = new Set()
  for (const [up, kids] of numbered) {
    if (kids.size < 2 || loose.has(up) || [...kids].some(k => whole.has(k) || size.get(k) >= DISC_MAX)) continue
    for (const k of kids) out.add(k)
  }
  return out
}
// "Verge/01 Arrival" … "Verge/12 Coda": numbered folders whose tags, as far as read, all name the folder they are in
// are parts of that one book (with its loose notes). Not when they may be books of a series named so: fewer than
// PARTS_MIN numbered, one as big as a short book (PART_MAX) or a whole book, "Book 2 - …". A tagged folder neither
// numbered nor an appendix, notes or extras ("Glass Tide/Alice Able") may be a whole reading: it stays out of the
// parts. -> the part folders
const PARTS_MIN = 4
const PART_MAX = 120e6
function partFolders (audio, discs) {
  const at = new Map()
  for (const f of audio) {
    const dirs = bookDir(f.p, discs)
    if (dirs.length < 2) continue
    const up = dirs.slice(0, -1).join('/'); const kid = dirs.join('/')
    if (!at.has(up)) at.set(up, { name: dirs[dirs.length - 2], kids: new Map() })
    const kids = at.get(up).kids
    if (!kids.has(kid)) kids.set(kid, { name: dirs[dirs.length - 1].trim(), size: 0, whole: false, albums: new Set() })
    const k = kids.get(kid)
    k.size += +f.l || 0
    if (parseBookName(stem(f.p)).dur >= STATED || f.x?.dur >= STATED || (extOf(f.p) === 'm4b' && f.l >= WHOLE.m4b)) k.whole = true
    const album = slug(discless(f.x?.album))
    if (album) k.albums.add(album)
  }
  const out = new Set()
  for (const d of at.values()) {
    const named = new Set([slug(d.name), slug(parseBookName(d.name).title)])
    const all = [...d.kids.values()]
    if (all.some(k => /\b(?:book|vol\.?|volume)\s*(?:\d|[IVX]+\b)/i.test(k.name))) continue
    // the parts: numbered folders, an appendix or notes, and folders not read yet; a tagged folder named otherwise
    // ("Alice Able") may be a whole reading of its own and stays out
    // (one not read whose file is a whole book, or as big as one, is a reading of its own too)
    const parts = [...d.kids].filter(([, k]) => /^\d{1,3}\b/.test(k.name) || SUPPLEMENT.test(k.name) || (!k.albums.size && !k.whole && k.size < PART_MAX))
    const ks = parts.map(([, k]) => k)
    const albums = new Set(ks.flatMap(k => [...k.albums]))
    if (ks.filter(k => /^\d{1,3}\b/.test(k.name)).length < PARTS_MIN || ks.filter(k => k.albums.size).length < 2 || albums.size !== 1 || !named.has([...albums][0])) continue
    if (ks.some(k => k.whole || k.size >= PART_MAX)) continue
    for (const [kid] of parts) out.add(kid)
  }
  return out
}
const SUPPLEMENT = /^(?:appendix|appendices|notes|extras?|bonus|introduction|afterword|foreword|credits)$/i
// a path with each disc folder as just its number, so "Disk One", "CD2" and "Disc Three" sort as 1, 2, 3
// whatever each is called
const FIRST_NO = new RegExp(`(\\d{1,3})|\\b(${NUM_WORDS})\\b`, 'i')
const discKey = t => {
  const m = FIRST_NO.exec(t)
  const n = !m ? 0 : m[1] ? +m[1] : NUM_WORDS.split('|').indexOf(m[2].toLowerCase()) + 1
  return '\u0001disc ' + String(n).padStart(3, '0')
}
function discOrder (p) {
  const parts = p.split('/')
  return parts.map((s, i) => {
    if (i === parts.length - 1) return s
    const t = s.slice(0, NAME_MAX).trim()
    if (DISC_DIR.test(t)) return discKey(t)
    // "Emma/Emma Part 1", "Emma/Emma CD 2": only the part number counts
    if (i > 0 && discOfParent(t, parts[i - 1])) return discKey(PIECE_TAIL.exec(t)[0])
    // "Emma - Disc 2": the book is the part before; within it only the number counts
    const tail = DISC_TAIL.exec(t)
    return tail ? discKey(t.slice(tail[1].length)) : s
  }).join('/')
}

/**
 * Which files of a folder are one book: [[files, name]], name null when the folder's name names it.
 * Files go together when their names differ only in the number that counts the pieces, or share an
 * album tag. A file on its own is a whole book when it is that big or says it is hours long; the
 * small rest (stories, notes) go together. One group, or a book with its extras, is the folder's book.
 */
function clusters (list) {
  const parsed = list.map(f => parseBookName(stem(f.p)))
  const works = parsed.map(b => b.dur > 0)
  // a story's album is the anthology it was taken from; whole albums of books are each a book
  const alb = f => slug(discless(f.x?.album))
  const byAlbum = !works.some(Boolean) && list.every(alb)
  const up = list.map((_, i) => i)
  const find = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }
  const seen = new Map()
  const join = (k, i) => { if (!seen.has(k)) seen.set(k, i); else up[find(i)] = find(seen.get(k)) }
  const named = pieceKeys(list.map(f => f.p))
  const said = f => f.ov?.type === 'chapter' && f.ov.title ? 'o:' + slug(f.ov.title) + '~' + slug(f.ov.author) : null
  // two books the user named in one folder stay as they said, whatever their file names; one name the
  // user gave names the folder's book (set on some of its files before the rest arrived)
  const split = new Set(list.map(said).filter(Boolean)).size > 1
  list.forEach((f, i) => {
    if (said(f)) { join(said(f), i); if (split) return }
    if (byAlbum) return join('a:' + alb(f), i)
    // a story read twice is two readings, each its own: the reader is part of its name
    join('n:' + named[i].key + (works[i] ? '|' + slug(parsed[i].narrator) : ''), i)
    if (!works[i] && alb(f)) join('a:' + alb(f), i)
  })
  const groups = new Map()
  list.forEach((f, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i) })
  const all = [...groups.values()]
  if (all.length === 1) return [[list, null]]
  const whole = i => byAlbum || list[i].l >= (extOf(list[i].p) === 'm4b' ? WHOLE.m4b : WHOLE.other) || parsed[i].dur >= STATED
  // tags are read a few files at a time: while those read all name one album and no file is a whole book,
  // the rest are taken for the same book, not cut off from it by their names
  const albums = new Set(list.map(alb).filter(Boolean))
  // unless, in one folder, untagged files are named for something else than the tagged ones: "Glass Road 01" tagged,
  // "Salt Road 01" not are two books, one read so far. A name that begins as a tagged one does ("tide01_0a_intro"
  // tagged, "tide01_05" not: the same book). (Part folders were joined by their tags.)
  if (!split && albums.size === 1 && !works.some(Boolean) && !list.some((_, i) => whole(i))) {
    // what comes before or after a book's chapters: "tide01" and "tide01_0a_intro", "tide01_93_epilogue"
    const matter = /^(?:[a-z]-)?(?:intro|introduction|prologue|epilogue|foreword|preface|afterword|credits|appendix|notes|opening|closing)$/
    const near = (a, b) => a === b || (a.startsWith(b + '-') && matter.test(a.slice(b.length + 1))) || (b.startsWith(a + '-') && matter.test(b.slice(a.length + 1)))
    const ok = new Set(list.map((f, i) => alb(f) && named[i].key).filter(Boolean))
    const rest = new Set(list.map((f, i) => !alb(f) && named[i].key).filter(k => k && !ok.has(k)))
    for (let grew = true; grew;) { grew = false; for (const k of rest) if ([...ok].some(o => near(k, o))) { ok.add(k); rest.delete(k); grew = true } }
    if (!rest.size || new Set(list.map(f => f.p.slice(0, f.p.lastIndexOf('/')))).size > 1) return [[list, null]]
  }
  // titled chapters ("01 Questions", "15 Questions"): most names are their own, and one that comes back is no book
  if (!split && !byAlbum && all.length > list.length / 3 && !list.some((_, i) => whole(i))) return [[list, null]]
  const big = all.filter(g => g.length > 1 || said(list[g[0]]))
  const single = all.filter(g => !big.includes(g)).map(g => g[0])
  // one book in pieces and one whole file in another format beside it: the same book twice (an m4b of the mp3s)
  if (big.length === 1) {
    const exts = new Set(big[0].map(i => extOf(list[i].p)))
    for (const i of single.filter(i => whole(i) && !exts.has(extOf(list[i].p)))) big[0].push(single.splice(single.indexOf(i), 1)[0])
  }
  const own = single.filter(whole); const rest = single.filter(i => !whole(i))
  if (!own.length && big.length <= 1) return [[list, null]]
  const nameOf = g => byAlbum ? discless(list[g[0]].x.album) : list[g[0]].ov?.title || named[g[0]].text || stem(list[g[0]].p)
  const out = [...big.map(g => [g.map(i => list[i]), nameOf(g)]), ...own.map(i => [[list[i]], stem(list[i].p)])]
  if (rest.length === 1) out.push([[list[rest[0]]], stem(list[rest[0]].p), 'leftover'])
  else if (rest.length) out.push([rest.map(i => list[i]), STORIES])
  return out
}

// The same recording in several formats, side by side (the Internet Archive's items are: 64 kb MP3,
// 128 kb MP3 and Ogg of every chapter, and perhaps one m4b): each format is a version of the book.
function formats (files) {
  const format = f => (BITRATE.exec(f.p)?.[1] || '').toLowerCase() + '.' + extOf(f.p)
  const by = new Map()
  for (const f of files) { const k = format(f); if (!by.has(k)) by.set(k, []); by.get(k).push(f) }
  if (by.size < 2) return [['', files]]
  const names = files.map(f => bookDir(f.p).join('/') + '/' + stem(f.p).replace(/_\d{2,3}kb$/i, ''))
  const repeated = new Set(names).size <= files.length * 0.75
  if (repeated) return [...by]
  const m4b = by.get('.m4b')
  if (!m4b) return [['', files]]
  const inM4b = new Set(m4b) // a Set: a long folder (another bridge's list) must not cost files × m4bs
  return [['.m4b', m4b], ['', files.filter(f => !inM4b.has(f))]]
}

function mostCommon (xs) {
  const n = new Map()
  for (const x of xs) if (x) n.set(x, (n.get(x) || 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
}
// a ripper's artist tag "Author - Title Disc 12" names the author in front, the disc after
// ("Author CD 2" with no title: the part before the disc)
const artistOf = s => typeof s === 'string' && /\b(?:cd|dis[ck])\s*\d/i.test(s)
  ? parseBookName(s).author || s.replace(/[\s,-]*\b(?:cd|dis[ck])\s*\d.*$/i, '').trim() || undefined
  : s
const person = s => s && !/^(?:various(?: artists)?|va|unknown(?: artist)?|librivox(?:\.org)?)$/i.test(s.trim()) ? s.trim() : undefined

// The nearest folder above that names a person, past the series folders on the way ("Series - Saga",
// "01 - Series - Sub", "Saga Collection"); undefined at the first folder that is neither.
function ownerAbove (above) {
  for (let i = above.length - 1; i >= 0; i--) {
    const p = parseBookName(above[i])
    const series = (p.author && COLLECTION.test(p.author)) || COLLECTION.test(p.title || '') || p.lead != null || p.seriesIndex != null
    const who = p.author && !COLLECTION.test(p.author) ? p.author : series ? undefined : p.title
    if (who && person(who) && !COLLECTION.test(who) && !oddName(who)) return who
    if (!series) return undefined
  }
}

// Whose book it is. Precedence as everywhere: names < supplied < embedded tags < the user.
// own: the name of a book that is not its folder's (one of several in it, see clusters)
function describe (files, { dirs, own, name, md, ov }) {
  const single = !!own || !dirs.length
  const here = parseBookName(own || (single ? (files.length === 1 ? stem(files[0].p) : name || stem(files[0].p)) : dirs[dirs.length - 1]))
  const above = single ? dirs : dirs.slice(0, -1)
  const from = { ...here }
  const up = above.length ? parseBookName(above[above.length - 1]) : null
  // "Saga/2" holding a whole book: the second book of the series the folder above names
  if (up?.title && !single && /^\d{1,3}$/.test(String(here.title)) && here.lead == null) { from.lead = +here.title; from.title = `${up.title} ${+here.title}` }
  // guessed: the author is a folder's whole name, not one a name says ("Author - Title")
  let guessed = false
  if (up && !from.author) {
    // "Jim Butcher/01 - Storm Front.m4b": the one folder over files that are whole books is their author
    if (own && from.lead != null && !up.author && above.length === 1) { from.author = up.title; guessed = true }
    else if (from.lead != null || up.author) {
      // "Author - Saga/02 - Title": the folder above is the series
      if (from.lead != null && !from.series) { from.series = up.title; from.seriesIndex = from.lead }
      from.author = up.author
      if (!from.author && above.length > 1) { from.author = parseBookName(above[above.length - 2]).title; guessed = true }
    } else if (above.length > 1) { from.author = parseBookName(above[above.length - 2]).title; from.series ||= up.title; guessed = true } else { from.author = up.title; guessed = true }
  } else if (from.lead != null && from.seriesIndex == null && from.author) from.seriesIndex = from.lead
  // "Author/Series - Saga/01 - Series - Sub/02 - Title": the folders between are series; the author is further up
  if (from.author && COLLECTION.test(from.author) && !here.author) {
    const owner = ownerAbove(above)
    if (owner) { from.author = owner; guessed = true }
  }
  // nothing but a shelf's name above ("Audiobooks/Emma"): that is not a person
  if (from.author && !tidy(spaced(from.author).replace(MB, ' '))) delete from.author
  if (single && !from.author && name) { const t = parseBookName(name); from.author = t.author; guessed = false; from.year ??= t.year; from.narrator ??= t.narrator }
  const tag = k => mostCommon(files.map(f => k === 'album' && f.x?.album ? discless(f.x.album) : k === 'artist' || k === 'albumArtist' ? artistOf(f.x?.[k]) : f.x?.[k]))
  // a story that states its own name and length: its album is the anthology it was taken from
  // and stories cut from different anthologies are not called after one of them
  const albums = new Set(files.map(f => slug(discless(f.x?.album))).filter(Boolean))
  const album = tag('album') && !(own && here.dur) && !(albums.size > 1 && files.some(f => parseBookName(stem(f.p)).dur > 0)) ? parseBookName(tag('album')) : {}
  const artists = new Set(files.map(f => slug(artistOf(f.x?.artist))).filter(Boolean))
  const supplied = md?.kind === 'audiobook' ? md : {}
  const pick = (...xs) => xs.find(x => x != null && x !== '')
  // a field the user emptied stays empty: what names and tags say must not come back
  const said = (k, ...xs) => ov && Object.hasOwn(ov, k) ? (ov[k] === '' ? undefined : ov[k]) : pick(...xs)
  // a folder named for what it holds is nobody: "The First Law Standalones"
  const named = person(from.author) && !COLLECTION.test(from.author) ? person(from.author) : undefined
  // the album artist is the author, unless it lists the readers ("A, B, C") or the artist is the one names agree on
  const aa = person(tag('albumArtist')); const ar = artists.size === 1 ? person(tag('artist')) : undefined
  // ("Preston & Child", "Pratchett and Gaiman" are co-authors, not a list of readers)
  const byTag = named && ar && slug(ar) === slug(named) && slug(aa || '') !== slug(named) ? ar : aa && !/[,;]/.test(aa) ? aa : undefined
  // an album tag that names only the series ("Lantern Tales Book 1") says nothing of the title the folder gives
  const seriesOnly = album.seriesIndex != null && SERIES_ONLY.test(album.title || '') && from.title && !lowInfo(from.title)
  let title = pick(ov?.title, seriesOnly ? undefined : album.title, supplied.title, supplied.album, from.title, name) || 'Untitled'
  // one artist on every chapter is the author; several are the readers of a group recording
  // and where it came from, for the books that need a look (unsure)
  const [author, authorFrom] = ov && Object.hasOwn(ov, 'author')
    ? [ov.author === '' ? undefined : ov.author, 'user']
    : [[byTag, 'tag'], [album.author, 'tag'], [supplied.author, 'source'], [ar, 'tag'], [person(supplied.artist), 'source'], [named, guessed ? 'folder' : 'name'], [aa, 'tag']]
      .find(([x]) => x != null && x !== '') || []
  // loose stories in their author's folder: the folder is the author, not the book
  let series = said('series', album.series, supplied.series, from.series)
  // "Joe Abercrombie The First Law": the author's name is not part of the series'
  // word by word, since the two may be spelled apart: "Preston & Child" and "Preston and Child Pendergast"
  if (author && series && !ov?.series && slug(series).startsWith(slug(author) + '-')) {
    const words = String(series).split(/\s+/)
    const n = words.findIndex((_, i) => i > 0 && slug(words.slice(0, i).join(' ')) === slug(author))
    if (n > 0) series = tidy(words.slice(n).join(' ').replace(/^[\s:,-]+/, '')) || series
  }
  if (!ov?.title && author && slug(title) === slug(author)) title = STORIES
  // "Lark Penn: The Iron Sea": the author's name in front of the title is not part of it
  const lead = !ov?.title && author ? /^([^:꞉]{1,100})[:꞉]\s+(\S.*)$/.exec(title) : null
  if (lead && slug(lead[1]) === slug(author)) title = lead[2]
  return {
    title,
    author,
    authorFrom,
    series,
    seriesIndex: said('seriesIndex', album.seriesIndex, supplied.seriesIndex, from.seriesIndex),
    narrator: said('narrator', album.narrator, supplied.narrator, from.narrator),
    year: said('year', tag('year'), supplied.year, album.year, from.year),
    ...stated(files, own, here)
  }
}

/**
 * Turn the audio files that are a book's chapters from tracks into chapters. files: [{ p, l, x, m, ov }]
 * of one torrent, m already resolved (naming.js); name: the torrent's; md: what a source supplied.
 * Changed files get m.type 'chapter' with book, author, series, seriesIndex, narrator, year, and unit:
 * which recording in this torrent they belong to; stated / kbps: its running time and bit rate, when
 * its name gives them. Everything else is left as it was.
 */
export function markBooks (files, { name = '', md = null, hash = '' } = {}) {
  const audio = files.filter(f => f?.m?.kind === 'audio' && !f.m.sample && f.ov?.type !== 'track')
  if (!audio.length) return
  const music = md?.kind === 'album' || md?.kind === 'track'
  const discs = bareDiscs(audio)
  const partsOf = partFolders(audio, discs)
  const groups = new Map(); const joined = new Set()
  for (const f of audio) {
    const dirs = bookDir(f.p, discs)
    const up = dirs.slice(0, -1).join('/')
    const part = dirs.length > 1 && partsOf.has(dirs.join('/'))
    const k = part ? up : dirs.join('/')
    if (part) joined.add(k)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(f)
  }
  // Tags are read a few files at a time, so of an author's forty folders only some say "audiobook" yet.
  // Folders side by side are the same kind of thing: one nothing is known of goes with the others,
  // unless any of them was read and turned out to be music.
  const above = dir => dir.slice(0, Math.max(0, dir.lastIndexOf('/')))
  const kin = new Map()
  const kinOf = k => { if (!kin.has(k)) kin.set(k, { books: 0, music: 0 }); return kin.get(k) }
  // what the user called music counts too, though it is no longer looked at here
  for (const f of files) if (f?.ov?.type === 'track') kinOf(above(bookDir(f.p, discs).join('/'))).music++
  const why = new Map()
  for (const [dir, list] of groups) {
    let w = bookish(list, name, dir ? dir.split('/') : [])
    // part folders joined: a book when one of them is on its own, or the whole says so with a sign (a tag, the
    // lengths read); else the joined names' shape alone, which makes none
    if (w && joined.has(dir) && !SIGNS.has(w)) {
      const kids = new Map()
      for (const f of list) { const k = bookDir(f.p, discs).join('/'); if (!kids.has(k)) kids.set(k, []); kids.get(k).push(f) }
      if (![...kids].some(([k, fs]) => PLAIN.has(bookish(fs, name, k.split('/'))))) w = null
    }
    why.set(dir, w)
    if (!dir) continue
    // only what main's rules call a book says something of the folders beside it
    if (PLAIN.has(w)) kinOf(above(dir)).books++
    else if (list.some(f => musicGenre(f.x?.genre))) kinOf(above(dir)).music++
  }
  // like the folders beside it, or loose files in a folder of books (an author's stories beside the novels)
  const likeKin = (dir, list) => {
    if (list.some(f => musicGenre(f.x?.genre))) return false
    const ok = k => !!k && k.books >= 2 && !k.music
    return (!!dir && ok(kin.get(above(dir)))) || ok(kin.get(dir))
  }
  const plan = []
  for (const [dir, list] of groups) {
    const forced = list.filter(f => f.ov?.type === 'chapter')
    if (!forced.length && md?.kind !== 'audiobook' && (music || !(why.get(dir) || likeKin(dir, list)))) continue
    const dirs = dir ? dir.split('/') : []
    // a LibriVox file's name is the item's and a number ("art_of_war_01-02_sun_tzu"): no chapter title in it
    const plain = /librivox/i.test(name + '/' + dir) || list.filter(f => LIBRIVOX.test(f.p)).length >= 3
    // a book only because the folders beside it are: nothing of its own says so
    const byKin = !why.get(dir) && !forced.length && md?.kind !== 'audiobook'
    let parts = clusters(list)
    // loose audio beside book folders is their author's stories, not a book called after the author
    const works = list.length >= 2 && (list.every(f => parseBookName(stem(f.p)).dur > 0) || new Set(pieceKeys(list.map(f => f.p)).map(n => n.key)).size === list.length)
    if (parts.length === 1 && dirs.length && works && kin.get(dir)?.books >= 2 && !forced.some(f => f.ov.title)) parts = [[list, STORIES]]
    const many = parts.length > 1
    const books = parts.map(([fs, own]) => {
      const ov = fs.find(f => f.ov?.type === 'chapter')?.ov || null
      return { ...describe(fs, { dirs, own, name, md: many ? null : md, ov }), mine: !!ov && Object.hasOwn(ov, 'author'), ownSeries: !!ov && Object.hasOwn(ov, 'series'), ownTitle: !!ov?.title }
    })
    seriesOfSiblings(books)
    parts.forEach(([fs, own, kind], n) => plan.push({ fs, own, n, many, dir, plain, byKin, kind, b: books[n], up: own ? dir : above(dir) }))
  }
  // "Morrow Ilsa" from a folder, beside a book tagged (or named by the user) "Ilsa Morrow" in the same torrent:
  // one person, spelt as the tags say
  const words = s => slug(s).split('-').sort().join('-')
  const spelt = plan.filter(({ b }) => b.author && slug(b.author).includes('-') && ['tag', 'user', 'source'].includes(b.authorFrom))
  for (const { b } of plan) {
    if (!b.author || (b.authorFrom !== 'name' && b.authorFrom !== 'folder')) continue
    const as = spelt.find(x => words(x.b.author) === words(b.author) && slug(x.b.author) !== slug(b.author))
    if (as) { b.author = as.b.author; b.authorFrom = 'tag' }
  }
  const shelves = new Map()
  for (const { b, up } of plan) { if (!shelves.has(up)) shelves.set(up, []); shelves.get(up).push(b) }
  for (const bs of shelves.values()) shelfNumbers(bs)
  // a book that names nobody, beside books that all name the same author, is theirs ("Sharp Ends" with no tags);
  // one book that names someone is no such agreement ("Asimov - Foundation" beside "Dune" in a collection)
  const authors = new Map()
  for (const { b, up } of plan) {
    if (!b.author) continue
    if (!authors.has(up)) authors.set(up, new Map())
    const all = authors.get(up); const k = slug(b.author)
    all.set(k, [b.author, (all.get(k)?.[1] || 0) + 1])
  }
  for (const { b, up } of plan) {
    const all = authors.get(up)
    const [only] = all?.size === 1 ? [...all.values()] : []
    if (!b.author && !b.mine && only?.[1] >= 2) { b.author = only[0]; b.filled = true }
  }
  for (const { fs, own, n, many, dir, plain, byKin, kind, b } of plan) {
      // what the user should check; nothing once they edited it, or said it is fine (a bare override)
      const unsure = fs.some(f => f.ov?.type === 'chapter') ? [] : unsureOf(b, { own, byKin, kind })
      // a book called "D04" or "Untitled" is not the same as another torrent's of that name
      const id = (bookId(b.author, b.title) || (slug(b.author) || 'unknown') + '~' + where(dir, many ? n : '')) + (lowInfo(b.title) && hash ? '~' + hash.slice(0, 8) : '')
      for (const [k, ffs] of formats(fs)) for (const f of ffs) {
        const m = f.m
        const unit = many ? `${dir}|${n}:${slug(own)}|${k}` : `${dir}|${k}`
        if (plain) m.plain = true
        if (own) delete m.about // a source described the whole collection, not this book
        Object.assign(m, { type: 'chapter', book: b.title, bookId: id, unit })
        for (const k of ['author', 'series', 'narrator']) if (b[k]) m[k] = String(b[k]); else delete m[k]
        if (b.seriesIndex != null) m.seriesIndex = +b.seriesIndex; else delete m.seriesIndex
        if (b.stated) m.stated = b.stated
        if (b.kbps) m.kbps = b.kbps
        if (b.year) m.year = +b.year; else if (f.ov?.year === '') delete m.year
        if (f.ov?.type === 'chapter') m.override = true
        if (f.ov?.type === 'chapter' && Object.keys(f.ov).filter(k => k !== 'use' && k !== 'pick').length === 1) m.asIs = true; else delete m.asIs
        if (unsure.length) m.unsure = unsure; else delete m.unsure
      }
  }
}

/**
 * Why a book may be filed wrongly, as codes in the order they are shown (labels.js has the words):
 * no-author, author-neighbours (taken from the books beside it), author-folder (a folder's whole name that
 * does not look like a person's), title (one that says nothing), stories (loose files grouped as short
 * stories), leftover (one small file beside other books), kin (a book only because its neighbours are).
 * Few on purpose: most of a library is read from names alone, and that is no reason to doubt it.
 */
export const UNSURE = ['no-author', 'author-neighbours', 'author-folder', 'title', 'stories', 'leftover', 'kin']
function unsureOf (b, { own, byKin, kind }) {
  const out = new Set()
  if (!b.author) out.add('no-author')
  else if (b.filled) out.add('author-neighbours')
  else if (b.authorFrom === 'folder' && oddName(b.author)) out.add('author-folder')
  if (b.title === STORIES || own === STORIES) out.add('stories')
  else if (lowInfo(b.title)) out.add('title')
  if (kind === 'leftover') out.add('leftover')
  if (byKin) out.add('kin')
  return UNSURE.filter(k => out.has(k))
}
/** A name that does not look like a person's: a digit or bracket in it, no capital, not 2 to 5 words. */
export function oddName (s) {
  const t = String(s ?? '').slice(0, NAME_MAX).trim()
  const words = t.split(/\s+/).filter(Boolean)
  return /[\d_[\](){}]/.test(t) || !/\p{Lu}/u.test(t) || words.length < 2 || words.length > 5
}
/** The books that need a look (catalog items with unsure codes): most reasons first, then by title. */
export function needLook (books) {
  return books.filter(b => b.unsure?.length).sort((a, b) => b.unsure.length - a.unsure.length || natural(a.sortTitle || a.title, b.sortTitle || b.title))
}

// "Ember Gate 2", "Ember Gate 3" in one folder: books of one series, numbered; "Saga I: Title", "Saga II:
// Other" the same, with their own titles after the colon
const COLON_NO = new RegExp(`^(.*\\p{L}.*?)\\s+(\\d{1,3}|${ROMAN})\\s*[:꞉]\\s+(\\S.*)$`, 'u')
function seriesOfSiblings (books) {
  if (books.length < 2) return
  // a series the user emptied stays empty, a title they gave stays as it is
  const at = books.map(b => b.series || b.ownSeries ? null : /^(.*\p{L}.*?)\s+(\d{1,3})$/u.exec(b.title) || (!b.ownTitle && COLON_NO.exec(b.title)))
  const by = new Map()
  at.forEach(m => { if (m) by.set(slug(m[1]), (by.get(slug(m[1])) || 0) + 1) })
  books.forEach((b, n) => {
    const m = at[n]
    if (!m || !(by.get(slug(m[1])) >= 2)) return
    b.series = m[1]; b.seriesIndex ??= countOf(m[2])
    if (m[3]) b.title = m[3]
  })
}
// "0 The Small Road", "1 The Long Road" side by side: the number is the shelf's order, not the title's.
// books: those of one folder; a title the user gave is left as it is
function shelfNumbers (books) {
  if (books.length < 2) return
  const at = books.map(b => /^(\d{1,2})\s+(?=\p{L})/u.exec(b.title))
  if (at.some(m => !m) || books.some(b => b.ownTitle)) return
  // a run from 0 or 1, one each: "7 Lamps", "4 Salt Roads" side by side are titles
  const nos = at.map(m => +m[1]).sort((a, b) => a - b)
  if (nos[0] > 1 || nos.some((n, i) => n !== nos[0] + i)) return
  // and never when the titles left are the same ("1 Kings", "2 Kings")
  if (new Set(books.map((b, n) => slug(b.title.slice(at[n][0].length)))).size < books.length) return
  books.forEach((b, n) => { b.title = b.title.slice(at[n][0].length); if (b.series) b.seriesIndex ??= +at[n][1] })
}
// "Short stories" names what is left over in a folder, not a work: another torrent's are other stories
// a book whose title has no letters or digits ("!!!", "---") is told apart by its folder: a short FNV-1a of the path
const where = (dir, n) => { let x = 0x811c9dc5; for (const ch of dir + '|' + n) x = Math.imul(x ^ ch.codePointAt(0), 0x1000193) >>> 0; return x.toString(36) }
const lowInfo = t => !slug(t) || t === 'Untitled' || t === STORIES || numberOnly(t) || DISC_DIR.test(t.trim())

// Stories gathered into one book each state their own length: the book's is their sum, when all do.
function stated (files, own, here) {
  if (own !== STORIES) return { stated: here.dur, kbps: here.kbps }
  const each = files.map(f => parseBookName(stem(f.p)))
  return { stated: each.every(b => b.dur > 0) ? each.reduce((n, b) => n + b.dur, 0) : 0, kbps: each.find(b => b.kbps)?.kbps }
}

/** Chapters in reading order: by tagged disc and track when those are complete, else by path. */
export function chapterOrder (list) {
  const num = f => f.x?.track > 0 ? (f.x.disc || 1) * 1e4 + f.x.track : null
  const tagged = list.every(f => num(f) != null) && new Set(list.map(num)).size === list.length
  if (tagged) return [...list].sort((a, b) => num(a) - num(b))
  const at = new Map(list.map(f => [f, discOrder(f.p)]))
  return [...list].sort((a, b) => natural(at.get(a), at.get(b)))
}

const quotes = s => String(s).replace(/[‘’ʼ`´]/g, "'").replace(/[“”]/g, '"')
// "Part 3", "Track 07", "03 of 12", "Disc 1 - 04": a number is a place in the file list, not a title
// One flat set of pieces: a repeat inside a repeat takes for ever on a name like "1-1-1-1-1-1x".
const NUMBER_WORDS = /^(?:part|pt|track|file|cd|dis[ck]|side|tape|section|no|of|[\s._/#\d-])+$/i
const numberOnly = s => /\d/.test(s) && NUMBER_WORDS.test(s)

/** A chapter's name for the list: its tagged title, else what the file name adds to the book's. */
export function chapterTitle (f, n, count) {
  const book = f.m.book
  // as words, never from inside one: "The Wall" leaves "Walls have ears" alone
  const letter = c => /\p{L}/u.test(c || '')
  const strip = (s, w) => {
    const at = w ? s.toLowerCase().indexOf(quotes(w).toLowerCase()) : -1
    return at < 0 || letter(s[at - 1]) || letter(s[at + w.length]) ? s : s.slice(0, at) + ' ' + s.slice(at + w.length)
  }
  // files often leave out the article: "Turn of the Screw 01" of "The Turn of the Screw"
  const bare = s => tidy(strip(strip(strip(quotes(s), book), book.replace(/^(?:the|an?)\s+(?=\S)/i, '')), f.m.author).replace(MB, ' '))
  let tagged = String(f.x?.title || '').trim()
  if (/^[^\s_]+(?:_[^\s_]+)+$/.test(tagged)) tagged = '' // a file name put in the title tag
  if (tagged && slug(tagged) !== slug(book) && !numberOnly(bare(tagged) || '0')) return tagged
  if (count === 1) return book
  if (f.m.plain) return 'Chapter ' + n
  // a story in a book of stories: its own title, without its year, reader and length
  if (book === STORIES) return parseBookName(stem(f.p)).title || stem(f.p)
  let s = spaced(stem(f.p).replace(/_\d{2,3}kb$/i, ''))
  s = bare(s).replace(/^\d{1,3}(?:\s*[-.):]\s*|\s+)(?=\S)/, '')
  // LibriVox's "emma_01_austen": a number between run-together names says no more than the number
  if (!s || numberOnly(s) || LIBRIVOX.test(f.p) || /^[a-z0-9]+_\d+_[a-z]+$/i.test(stem(f.p))) return 'Chapter ' + n
  return tidy(s)
}

/**
 * Are a book's files its chapters, worth listing, or only the pieces it was cut into? chapters:
 * [{ title, file, tag }]: the title above, the file's path and its title tag. They are when most of
 * them have a name of their own or say "chapter".
 */
export function realChapters (chapters) {
  if (chapters.length < 2) return false
  const own = c => !/^Chapter \d+$/.test(c.title) || CHAPTER.test(stem(c.file || '')) || CHAPTER.test(c.tag || '')
  return chapters.filter(own).length > chapters.length / 2
}

/* ------------------------------------------------------- a book is one recording */

/**
 * Give every chapter a length, so the book has one timeline whatever it was cut into. chapters: [{ dur?,
 * size }]; stated: the whole running time its name gives; kbps: its bit rate. Lengths not known yet are
 * worked out from the file sizes (chapters of one recording share a bit rate) and marked `est`; the real
 * one replaces them once a file was read or played. Left as they are when there is nothing to go by.
 */
export function fillLengths (chapters, { stated = 0, kbps = 0 } = {}) {
  const open = chapters.filter(c => !(c.dur > 0))
  if (!open.length || !open.every(c => c.size > 0)) return chapters
  const sum = (xs, k) => xs.reduce((n, c) => n + (c[k] || 0), 0)
  const known = chapters.filter(c => c.dur > 0)
  const bytes = sum(open, 'size')
  const left = stated - sum(known, 'dur')
  let rate = 0 // bytes a second
  if (left > 0) rate = bytes / left
  else if (known.length && known.every(c => c.size > 0)) rate = sum(known, 'size') / sum(known, 'dur')
  else if (kbps > 0) rate = kbps * 125
  if (!(rate > 0)) return chapters
  return chapters.map(c => c.dur > 0 ? c : { ...c, dur: Math.max(1, Math.round(c.size / rate)), est: true })
}

/**
 * Is the length a file plays with another than the one known? An MP3 without a frame count is measured by
 * its first frame's bit rate, which can be far off: the clock would stop short or run past the end.
 */
export const lengthOff = (known, real) => real > 0 && Number.isFinite(real) && !(Math.abs((known || 0) - real) <= 2)

/** Chapters with every length known -> { starts: [seconds], total }, else null. */
export function timeline (chapters) {
  if (!chapters.length || !chapters.every(c => c.dur > 0)) return null
  const starts = []
  let total = 0
  for (const c of chapters) { starts.push(total); total += c.dur }
  return { starts, total }
}

/** A time in the book -> which chapter, and how far into it: { at, t }. */
export function placeAt (chapters, time) {
  const line = timeline(chapters)
  if (!line) return { at: 0, t: 0 }
  const want = Math.min(Math.max(0, time || 0), Math.max(0, line.total - 1))
  let at = line.starts.length - 1
  while (at > 0 && line.starts[at] > want) at--
  return { at, t: want - line.starts[at] }
}

/** How far into the book: t seconds into chapter `at`, or null while lengths are missing. */
export function bookTime (chapters, at, t) {
  const line = timeline(chapters)
  return line && line.starts[at] != null ? line.starts[at] + Math.min(Math.max(0, t || 0), chapters[at].dur) : null
}

/**
 * What a listener calls chapters, whatever the files are: [{ at, t, title, time }] (file, seconds into
 * it, seconds into the book or null while lengths are missing). From the marks inside the files
 * (inside[n]: [[seconds, title]] of file n), else from the files when they are chapters (`listed`). []
 * when there is nothing worth listing.
 */
export function bookMarks (chapters, { listed = false, inside = [] } = {}) {
  const own = chapters.map((c, n) => cleanMarks(inside[n]).filter(([t]) => !(c.dur > 0) || t < c.dur))
  const marked = own.reduce((n, x) => n + x.length, 0) > 1
  if (!marked && !listed) return []
  const line = timeline(chapters)
  const out = chapters.flatMap((c, at) => (marked && own[at].length ? own[at] : [[0, c.title]]).map(([t, title]) => ({ at, t, title, time: line ? line.starts[at] + t : null })))
  if (out.length < 2) return []
  out.forEach((m, n) => { if (!m.title) m.title = 'Chapter ' + (n + 1); else if (/^\d{1,4}$/.test(m.title)) m.title = 'Chapter ' + +m.title })
  return out
}

/** The mark a place lies in: its index, or -1 without marks. */
export function markAt (marks, at, t) {
  let n = marks.length - 1
  while (n > 0 && (marks[n].at > at || (marks[n].at === at && marks[n].t > t))) n--
  return n
}

/** Seconds of the book from a place to the end of its chapter, or null when lengths are missing. */
export function markLeft (marks, n, chapters, time) {
  const line = timeline(chapters)
  return line && marks[n] && time != null ? Math.max(0, (marks[n + 1]?.time ?? line.total) - time) : null
}

/** The book to go on with after this one: the next in its series not finished yet, or null. */
export function nextInSeries (books, b) {
  if (!b.series || b.seriesIndex == null) return null
  const k = slug(b.series)
  return books.filter(x => x.id !== b.id && x.seriesIndex > b.seriesIndex && !x.progress.finished && !x.reading?.finished && slug(x.series || '') === k)
    .sort((x, y) => x.seriesIndex - y.seriesIndex)[0] || null
}

/** This close to a chapter's end it is heard: the last one ends in credits, the others run on. */
export const chapterTail = (at, count) => at === count - 1 ? 60 : 2

const DONE = 0.97

/**
 * How far through a book: chapters [{ dur, pos: [t, d, at] | null, w: heard at }] -> { done (0..1), at:
 * chapter to go on with, t: seconds into it, started, finished, left: seconds or null }. The place is
 * where the listener was last, on one timeline: what comes after it is left, whether or not a file
 * before it was skipped, and a book is finished when its end was reached. A chapter is heard when the
 * player marked it (it then drops the position) or its position is at the end; the next one starts at
 * its beginning. Without every length each chapter counts the same and `left` is unknown.
 */
export function bookProgress (chapters) {
  const none = { done: 0, at: 0, t: 0, started: false, finished: false, left: null }
  if (!chapters.length) return none
  const time = c => c.pos?.[0] || 0
  const len = c => c.pos?.[1] || c.dur || 0
  const atEnd = (c, n) => len(c) > 0 && time(c) / len(c) >= DONE && len(c) - time(c) <= chapterTail(n, chapters.length)
  const heard = (c, n) => time(c) > 0 ? atEnd(c, n) : !!c.w
  let last = -1; let when = -Infinity
  chapters.forEach((c, n) => { const at = Math.max(c.pos?.[2] || 0, c.w || 0); if ((c.pos || c.w) && at >= when) { last = n; when = at } })
  if (last < 0) return none
  const over = heard(chapters[last], last)
  if (over && last === chapters.length - 1) return { done: 1, at: 0, t: 0, started: true, finished: true, left: 0 }
  const at = over ? last + 1 : last
  const t = over ? 0 : time(chapters[last])
  const timed = chapters.map(c => ({ dur: len(c) }))
  const line = timeline(timed)
  const here = line && bookTime(timed, at, t)
  return {
    done: line ? here / line.total : (at + (len(chapters[at]) ? Math.min(1, t / len(chapters[at])) : 0)) / chapters.length,
    at,
    t,
    started: true,
    finished: false,
    left: line ? Math.max(0, Math.round(line.total - here)) : null
  }
}

/**
 * The other books an author corrected on book b may go to as well (the edit dialog offers it, ticked):
 * those that came in the same torrent and were credited to the same author (or to nobody) as b, since
 * one wrong name is usually wrong for them all. Books the user already gave an author of their own are
 * left alone. books: the catalog's; author: the new one ([] when it is empty or the same; left out, the
 * books it would go to); own(ref): that file's author was set by the user. Each book
 * comes back with only its refs in b's torrents: a copy of it in another torrent keeps its author.
 */
export function sameAuthorBooks (books, b, { author, own = () => false } = {}) {
  const k = slug(b.author || UNKNOWN_AUTHOR)
  if (author !== undefined && (!slug(author) || slug(author) === k)) return []
  const all = x => x.textRefs ? bookRefs(x) : x.refs
  const torrents = new Set(all(b).map(r => r.h))
  return books.filter(x => x.id !== b.id && slug(x.author || UNKNOWN_AUTHOR) === k && all(x).some(r => torrents.has(r.h)) && !all(x).some(own))
    .map(x => ({ ...x, refs: all(x).filter(r => torrents.has(r.h)) }))
}

/** Every file of a book, heard and read: what an edit, a choice of picture and the disk mean by "this book". */
export const bookRefs = b => !b.textRefs?.length || b.refs === b.textRefs ? b.refs : [...b.refs, ...b.textRefs]

/** Books grouped for a shelf, by 'author' or by 'series' (books outside any series last). */
export function bookShelves (books, by) {
  const groups = new Map()
  for (const b of books) {
    const name = by === 'series' ? b.series || '' : b.author
    const k = slug(name)
    if (!groups.has(k)) groups.set(k, { name: name || 'not in a series', last: !name || name === UNKNOWN_AUTHOR, books: [] })
    groups.get(k).books.push(b)
  }
  const num = b => b.seriesIndex ?? Infinity
  const order = (a, b) => (by === 'series' && num(a) !== num(b) ? num(a) - num(b) : 0) || natural(a.sortTitle, b.sortTitle)
  for (const g of groups.values()) g.books.sort(order)
  return [...groups.values()].sort((a, b) => a.last - b.last || natural(a.name, b.name)).map(({ name, books }) => ({ name, books }))
}
