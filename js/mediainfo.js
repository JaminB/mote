// What a film, a show or an album is: its poster, summary, genre and year. Films are looked up at Cinemeta
// (v3-cinemeta.strem.io), shows at TVmaze (api.tvmaze.com) and, when TVmaze has no picture for them, at
// Cinemeta; albums at Apple's search (itunes.apple.com, the host audiobook summaries already use). Apple's
// search stopped answering for films (checked 2026-12-22), and TVmaze describes a show rather than its first
// season. Only a title, and an album's artist, are ever sent, without cookies or a referrer, one item at a
// time, each host on its own clock, and the user can turn it off. The year stays here: it only picks among
// the answers. What comes back is a stranger's text: every field is checked and capped, HTML is reduced to
// plain text, and the page draws it as text. A wrong poster is worse than none, so a match needs the whole
// title and, when the item has one, the year (an album also its artist); an item without a year matches only
// when the answer holds nothing else of that name.
//
// Pictures: Apple's (isN-ssl.mzstatic.com) and TVmaze's (static.tvmaze.com) are fetched once, at an address
// checked here, and kept small (th). Cinemeta's posters (images.metahub.space) cannot be read by the page (no
// CORS), so only their checked address is kept (poster) and the browser loads it as a picture each time it
// is shown, which tells that host which film's poster is drawn. A film's or a show's poster is shown before
// its own pictures (catalog.js pictureOf).
//
// Picked by hand (matchpick.js): an item whose user picked the work asks for that work by the site's own id
// (Cinemeta's /meta/<type>/tt….json, TVmaze's /shows/<id>, Apple's lookup?id=), never by its name, and the picker's
// search (candidates) sends the name the user typed, to the same hosts.
//
// Records are kept in this browser (IndexedDB store "info", idb.js) under "<kind>:<catalog id>":
//   { v: 1, at, k, id?, title?, year?, genre?, summary?, art?, th?, poster?, from }
//   k: what was asked (askKey); a record for another question is not this item's. Films and shows ask a
//      question of their own generation ("movie.2", "show.2"), so their records from Apple are asked again.
//      A picked item's question is the pick ("movie.2|=movie:tt0012345").
//   id: the work found, as a pick (matchpick.js), so the picker can mark it; older records have none
//   art: the picture's checked address; th: the picture itself, small; poster: Cinemeta's poster address
//   from: 'apple' | 'tvmaze' | 'cinemeta' | 'tvmaze,cinemeta' (TVmaze's words, Cinemeta's poster)
//   part: 1: the picture did not arrive, so it alone is asked again after RETRY_PART
//   { v: 1, at, k, miss: 2 }   nobody knew it: asked again after RETRY_MISS; miss: 1, an older matcher's, at once
//      (bookinfo.js MISS_GEN). The question (k) is unchanged, so what was found stays.
import { slug } from './naming.js'
import { titleKey, titleFit, titleParts, spelled, wholeKey, splitAlike, cleanSummary, text, RETRY_MISS, RETRY_PART, MISS_GEN, missGen, keepFor } from './bookinfo.js'
import { UNKNOWN_SHOW, UNKNOWN_ARTIST, VARIOUS, lookedPicture } from './catalog.js'
import { lookupState, needsInfo } from './infosource.js'
import { validPick, anyPick, pickId } from './matchpick.js'

export { RETRY_MISS, RETRY_PART }
export const STORE = 'info'
export const KINDS = ['movie', 'show', 'album']
export const MEDIA_LIMITS = {
  answer: 2 << 20, // most bytes read of one answer
  text: 200,
  genre: 60,
  key: 400,
  art: 120000, // characters of a picture's small data: URL
  perVisit: 200, // items looked up in one visit
  again: 200, // items one press of "look up all" asks again (each press; not counted in perVisit)
  failures: 3, // in a row: the network or the site is down, leave it for this visit
  candidates: 12, // answers the picker shows
  // the least time between two requests to one host: Apple allows about 20 a minute, TVmaze 20 in 10 s;
  // Cinemeta publishes no limit and is asked as gently as TVmaze
  gaps: { 'itunes.apple.com': 3500, 'api.tvmaze.com': 1000, 'v3-cinemeta.strem.io': 1000, 'static.tvmaze.com': 500 },
  gapMs: 0, // any other host: the picture hosts of Apple
  busyMs: 60000, // after a "too many requests"
  timeoutMs: 20000
}
const PRUNE_AFTER = 7 * 86400e3
export const MEDIA_TEXT = {
  on: 'Posters, summaries and genres of films and shows come from Cinemeta and TVmaze (Cinemeta\'s posters load from images.metahub.space when shown), and of albums from Apple; each is sent only the title (and an album\'s artist).',
  off: 'Films, shows and albums are not looked up.'
}
const CREDIT = { apple: 'from Apple', tvmaze: 'from TVmaze', cinemeta: 'from Cinemeta', 'tvmaze,cinemeta': 'from TVmaze and Cinemeta' }

const yearOf = v => { const m = /^(\d{4})-\d\d-\d\d/.exec(typeof v === 'string' ? v : ''); const y = m && +m[1]; return y >= 1870 && y <= 2999 ? y : undefined }
// Cinemeta's "1999", and for a show "2005-2013" or "2005-": the year it began
const releaseYear = v => { const m = /^(\d{4})(?:\s*[-–]\s*(?:\d{4})?)?$/.exec(typeof v === 'string' ? v.trim() : ''); const y = m && +m[1]; return y >= 1870 && y <= 2999 ? y : undefined }
const okYear = v => Number.isInteger(v) && v >= 1870 && v <= 2999
const results = json => (Array.isArray(json?.results) ? json.results : []).filter(r => r && typeof r === 'object')
/** An artist as two spellings share it: "The Beatles" = "Beatles", "Simon & Garfunkel" = "Simon and Garfunkel". */
export const artistKey = s => slug(s).replace(/^the-(?=.)/, '')

// Film and show titles as two spellings share them. Unlike a book's (bookinfo.js), a leading number is part of the
// title: "300: Rise of Quill" is not "Rise of Quill", "1917" is not a shelf place.
const SUBTITLE = /:\s|\s[-–—]\s/
const mediaKey = s => {
  const bare = String(s ?? '').slice(0, 300).replace(/\s*[([][^()[\]]*[)\]]/g, ' ')
  return (slug(bare.split(SUBTITLE)[0]) || slug(bare) || slug(s)).replace(/^(?:the|a|an)-(?=.)/, '')
}
/** A film's or a show's title: its main part and its subtitle, a leading number kept. */
export function mediaParts (s) {
  const cut = String(s ?? '').slice(0, 300).split(SUBTITLE)
  return { main: mediaKey(s), sub: cut.length > 1 && slug(cut[0]) ? mediaKey(cut.slice(1).join(' ')) : '' }
}
/**
 * As bookinfo.js titleFit (3: the whole title, with or without its separator: "Night Harbor Return" from a file name
 * is "Night Harbor: Return"), for films and shows: a leading number is never dropped.
 */
export function mediaFit (wanted, found) {
  const a = mediaParts(spelled(wanted)); const b = mediaParts(spelled(found))
  if (!a.main || !b.main) return 0
  // a title all in brackets has no whole key: "(North)" is not "(South)"
  const w = wholeKey(wanted)
  if ((a.main === b.main && a.sub === b.sub) || (w && w === wholeKey(found))) return 3
  if (a.sub && a.sub === b.main && !b.sub) return 2
  return a.main === b.main && !(a.sub && b.sub) ? 1 : 0
}

const GEN = { movie: 'movie.2', show: 'show.2', album: 'album' }
/** The question an item asks; a stored record answers only the same question. A picked item asks for its pick. */
export function askKey (kind, item) {
  if (validPick(kind, item?.pick)) return [GEN[kind], '=' + item.pick].join('|')
  const y = okYear(item?.year) ? item.year : ''
  // the subtitle too: the answer is picked by the whole title (titleFit), so "X: Return" is not "X: First Journey"
  const tp = kind === 'album' ? titleParts(item?.title) : mediaParts(item?.title)
  const t = tp.sub ? tp.main + ':' + tp.sub : kind === 'album' ? titleKey(item?.title) : tp.main
  const k = kind === 'album' ? [kind, artistKey(item?.artist), t, y] : [GEN[kind] || kind, t, y]
  return k.join('|').slice(0, MEDIA_LIMITS.key)
}

/** Does this catalog item need looking up? Not without a name to ask, nor (an album) when it has all it could get. */
export function wantsMedia (kind, item) {
  if (!askable(kind, item)) return false
  // a film's or a show's poster goes before its own pictures, so every one is asked about once
  if (kind !== 'album') return true
  const bare = !item.th || item.th === lookedPicture(item.info)
  // an album whose user chose what is looked up wants it, whatever it has of its own
  return bare || !item.year || !item.genre || item.use === 'looked'
}
/**
 * Could this item be asked about at all: it has what the question needs (a title; an album its artist, a
 * compilation its year), whether or not it brings everything itself. "look up again" and the user's choice of
 * what is looked up ask about these.
 */
export function askable (kind, item) {
  if (validPick(kind, item?.pick)) return true // the pick is the question: a nameless show can be picked
  if (!item || !(kind === 'album' ? titleKey(item.title) : mediaParts(item.title).main)) return false
  if (kind === 'movie') return true
  if (kind === 'show') return item.title !== UNKNOWN_SHOW
  if (kind === 'album') return !!artistKey(item.artist) && item.artist !== UNKNOWN_ARTIST && (item.artist !== VARIOUS || okYear(item.year))
  return false
}

/**
 * An album whose user chose what was looked up, found without its picture (it had its own then, so none was
 * fetched): it is asked again for that picture, even when its record is fresh.
 */
export const needsPicture = (kind, item) => kind === 'album' && item?.use === 'looked' && !!item.info?.art && !item.info.part && !lookedPicture(item.info)

const query = o => Object.entries(o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&')
const askTitle = t => String(t ?? '').replace(/\s*[([][^()[\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150)
/** Apple's search for an album: its artist and title. Never its year, files or anything else. */
export function searchUrl (kind, { title, artist }) {
  return 'https://itunes.apple.com/search?' + query({ term: [String(artist ?? '').slice(0, 100), askTitle(title)].filter(Boolean).join(' '), media: 'music', entity: 'album', limit: 25 })
}
/** Cinemeta's search for a film or a show: its title only. */
export const cinemetaUrl = (kind, { title }) => 'https://v3-cinemeta.strem.io/catalog/' + (kind === 'show' ? 'series' : 'movie') + '/top/search=' + encodeURIComponent(askTitle(title)) + '.json'
/** TVmaze's search for a show: its title only. */
export const tvmazeUrl = ({ title }) => 'https://api.tvmaze.com/search/shows?' + query({ q: askTitle(title) })
// a picked work, by the site's own id and nothing else (the id is checked again here)
const bad = () => { throw new Error('not an id') }
/** Cinemeta's page of one film or show: its IMDb id. */
export const cinemetaMetaUrl = (kind, id) => /^tt\d{7,10}$/.test(id) ? 'https://v3-cinemeta.strem.io/meta/' + (kind === 'show' ? 'series' : 'movie') + '/' + id + '.json' : bad()
/** TVmaze's page of one show: its number. */
export const tvmazeShowUrl = id => /^\d{1,9}$/.test(String(id)) ? 'https://api.tvmaze.com/shows/' + id : bad()
/** Apple's page of one album: its collection id. */
export const appleLookupUrl = id => /^\d{1,12}$/.test(String(id)) ? 'https://itunes.apple.com/lookup?' + query({ id, entity: 'album' }) : bad()

// Apple's picture of an item, at its own image host only, asked at a size worth a tile.
const ART = /^https:\/\/is[1-5]-ssl\.mzstatic\.com\/image\/thumb\/[A-Za-z0-9._\-/]{1,400}\/\d{2,4}x\d{2,4}bb\.(?:jpg|png|webp)$/
export function artUrl (u) {
  if (typeof u !== 'string' || !ART.test(u) || /\/\.\.?\//.test(u)) return undefined
  return u.replace(/\/\d{2,4}x\d{2,4}bb\.\w+$/, '/600x600bb.jpg')
}
// TVmaze's poster of a show: its image host, its upload path, the portrait size a tile needs.
const TVM_ART = /^https:\/\/static\.tvmaze\.com\/uploads\/images\/(?:medium_portrait|original_untouched)\/(\d{1,6})\/(\d{1,12})\.(jpg|jpeg|png)$/
export function tvmazeArtUrl (u) {
  const m = typeof u === 'string' && TVM_ART.exec(u)
  return m ? `https://static.tvmaze.com/uploads/images/medium_portrait/${m[1]}/${m[2]}.${m[3]}` : undefined
}
// Cinemeta's poster of a film or a show: shown by address only (that host sends no CORS headers), so the
// address is all there is to check: exactly this host, this path, an IMDb id and nothing else.
const POSTER = /^https:\/\/images\.metahub\.space\/poster\/(?:small|medium|large)\/(tt\d{7,10})\/img$/
export function posterUrl (u) {
  const m = typeof u === 'string' && POSTER.exec(u)
  return m ? `https://images.metahub.space/poster/medium/${m[1]}/img` : undefined
}
// Open Library's cover of a work, at its own host (bookinfo.js coverUrl)
const OL_COVER = /^https:\/\/covers\.openlibrary\.org\/b\/id\/\d{1,12}-[SM]\.jpg\?default=false$/
/**
 * A picture the picker may draw while its sheet is open (never stored): an address one of the checks above gives
 * back as it is, of a host a lookup already uses; undefined for anything else.
 */
export function candPicture (u) {
  if (typeof u !== 'string') return undefined
  if (posterUrl(u) === u || tvmazeArtUrl(u) === u || OL_COVER.test(u)) return u
  // Apple's, in any of its sizes (the picker asks for a small one)
  return artUrl(u) && ART.test(u) ? u : undefined
}
// <script> and <style> with what they hold, to their end tag or, unclosed, to the end; in one pass, so a stranger's
// text of many openings costs no more than its length
function dropBlocks (s) {
  const lower = s.toLowerCase(); const open = /<(script|style)\b/g
  let out = ''; let i = 0
  for (;;) {
    open.lastIndex = i
    const m = open.exec(lower)
    if (!m) return out + s.slice(i)
    out += s.slice(i, m.index) + ' '
    const end = lower.indexOf('</' + m[1], m.index + m[0].length)
    const close = end < 0 ? -1 : lower.indexOf('>', end)
    if (close < 0) return out
    i = close + 1
  }
}
/**
 * The CSS background of a Cinemeta poster drawn by its address, with the item's own picture (a data: or blob:
 * address of this page) underneath: what shows when the poster cannot load (offline, the host down). null for
 * anything that is not exactly a checked poster address; an under-picture that is not one of the page's own is left out.
 */
export function posterBackground (th, under) {
  if (typeof th !== 'string' || posterUrl(th) !== th) return null
  const ok = typeof under === 'string' && under !== th && /^(?:data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+|blob:[A-Za-z0-9.:/-]+)$/.test(under)
  return `url("${th}")` + (ok ? `, url("${under}")` : '')
}
/** A shop's or a site's HTML as plain text: scripts, tags of any length, entities and stray brackets gone, cut like a book's summary. */
export function plainSummary (v) {
  if (typeof v !== 'string') return undefined
  const s = dropBlocks(v.slice(0, 20000)).replace(/<br\s*\/?>|<\/p\s*>/gi, '\n').replace(/<[^<>]*>/g, '')
  return cleanSummary(s)?.replace(/[<>]/g, '')
}

const hit = (r, name) => {
  const out = { title: text(name, MEDIA_LIMITS.text) }
  const y = yearOf(r.releaseDate); if (y) out.year = y
  const g = text(r.primaryGenreName, MEDIA_LIMITS.genre); if (g) out.genre = g
  const s = cleanSummary(r.longDescription || r.description); if (s) out.summary = s
  const a = artUrl(r.artworkUrl100); if (a) out.art = a
  return out
}
// Of answers that agree on the title: those of the item's year (a year either way: release dates differ by
// country), the exact year first. Without a year, all of them.
function byYear (list, year, yr) {
  if (!okYear(year)) return list
  const near = list.filter(x => yr(x) && Math.abs(yr(x) - year) <= 1)
  const exact = near.filter(x => yr(x) === year)
  return exact.length ? exact : near
}
/**
 * One work of a site's list, by its whole title and year, or null. Two works of one name and year, a year off
 * when there are two of that name, or (without a year) a second work of that name or a near namesake
 * ("Name: The Return") are all doubtful, and a doubt is no match.
 */
function pickNamed (list, { title, year }, { name, yr, id }) {
  const all = list.filter(r => mediaFit(title, name(r)) === 3)
  // "Paper Lanterns" and "Paper: Lanterns" both listed: the one spelled as the item is first
  const alike = all.filter(r => splitAlike(title, name(r), mediaParts))
  const named = byYear(alike, year, yr).length ? alike : all
  const c = byYear(named, year, yr)
  if (new Set(c.map(id)).size !== 1) return null
  // without a year, another of the name or a near namesake is a doubt; the bare name is none for an item that has
  // the subtitle too ("Night Harbor: Return" is not in doubt beside "Night Harbor", as "Night Harbor Return" is not)
  const sub = !!mediaParts(spelled(title)).sub
  const near = r => { const f = mediaFit(title, name(r)); return f > 0 && f < 3 && !(f === 1 && sub) }
  if (!okYear(year)) return list.some(near) ? null : c[0]
  return yr(c[0]) === year || new Set(named.map(id)).size === 1 ? c[0] : null
}

// Cinemeta's films or shows of an answer that are what they say: the type asked for, a name, an IMDb id
const isMeta = (m, type) => m && typeof m === 'object' && m.type === type && typeof m.name === 'string' && typeof m.id === 'string' && /^tt\d{7,10}$/.test(m.id)
const cinemetaType = kind => kind === 'show' ? 'series' : 'movie'
const metaYear = m => releaseYear(m.releaseInfo) || releaseYear(typeof m.year === 'number' ? String(m.year) : m.year)
const genresOf = v => text((Array.isArray(v) ? v : []).filter(x => typeof x === 'string').slice(0, 3).join(', '), MEDIA_LIMITS.genre)
// What a record keeps of one of Cinemeta's: its name, year and poster; full: its page, with a summary and genres too
function cinemetaRecord (m, full) {
  const out = { title: text(m.name, MEDIA_LIMITS.text) }
  const y = metaYear(m); if (y) out.year = y
  if (full) {
    const g = genresOf(m.genre || m.genres); if (g) out.genre = g
    const sum = plainSummary(m.description); if (sum) out.summary = sum
  }
  const p = posterUrl(m.poster); if (p) out.poster = p
  return out
}
function matchCinemeta (json, q, kind) {
  const metas = (Array.isArray(json?.metas) ? json.metas : []).filter(m => isMeta(m, cinemetaType(kind)))
  return pickNamed(metas, q, { name: m => m.name, yr: m => releaseYear(m.releaseInfo), id: m => m.id })
}
/** The film or show in Cinemeta's answer, or null. kind: 'movie' | 'show'. */
export function pickCinemeta (json, q, kind) {
  const m = matchCinemeta(json, q, kind)
  return m && cinemetaRecord(m, false)
}
/** Cinemeta's page of one film or show (cinemetaMetaUrl): its record, with summary and genres, or null when it is not that one. */
export function readCinemetaMeta (json, kind, id) {
  const m = json?.meta
  return isMeta(m, cinemetaType(kind)) && m.id === id ? cinemetaRecord(m, true) : null
}

const isShow = s => s && typeof s === 'object' && typeof s.name === 'string' && Number.isSafeInteger(s.id) && s.id > 0
// What a record keeps of a TVmaze show: its name, the year it began, genres, summary and poster
function tvmazeRecord (s) {
  const out = { title: text(s.name, MEDIA_LIMITS.text) }
  const y = yearOf(s.premiered); if (y) out.year = y
  const g = genresOf(s.genres); if (g) out.genre = g
  const sum = plainSummary(s.summary); if (sum) out.summary = sum
  const a = tvmazeArtUrl(s.image?.medium) || tvmazeArtUrl(s.image?.original); if (a) out.art = a
  return out
}
function matchTvmaze (json, q) {
  const shows = (Array.isArray(json) ? json : []).map(x => x && typeof x === 'object' ? x.show : null).filter(isShow)
  return pickNamed(shows, q, { name: s => s.name, yr: s => yearOf(s.premiered), id: s => s.id })
}
/** The show in TVmaze's answer, or null: its name, the year it began, genres, summary and poster. */
export function pickTvmaze (json, q) {
  const s = matchTvmaze(json, q)
  return s && tvmazeRecord(s)
}
/** TVmaze's page of one show (tvmazeShowUrl): its record, or null when it is not that one. */
export function readTvmazeShow (json, id) {
  return isShow(json) && json.id === +id ? tvmazeRecord(json) : null
}

const SINGLE = /\s+-\s+(?:Single|EP)$/i
// Words Apple adds in brackets for another edition of the same recording. Anything else (Live, Remix, Acoustic,
// Instrumental, a guest) is another recording, never this album.
const EDITION_WORDS = new Set(['deluxe', 'remaster', 'remastered', 'expanded', 'anniversary', 'edition', 'version', 'special', 'super', 'bonus', 'track', 'tracks', 'legacy', 'collector', 'collectors', 's'])
const editionWord = w => EDITION_WORDS.has(w) || /^\d{1,4}(?:st|nd|rd|th)?$/.test(w)
const bracketed = /\s*[([]([^()[\]]*)[)\]]/g
/** "Name (Deluxe Edition)", "Name [2011 Remaster]": the title with edition words in brackets and nothing else. */
export function sameRecording (found, title) {
  const key = s => slug(spelled(s)).replace(/^(?:the|a|an)-(?=.)/, '')
  const same = (x, y) => key(x) === key(y)
  if (same(found, title)) return 'plain'
  const bare = found.replace(bracketed, (m, inner) => slug(inner).split('-').every(editionWord) ? '' : m)
  return same(bare, title) ? 'edition' : null
}
/** The album in Apple's answer, or null: the same title by the same artist. tracks: how many the item has. */
export function pickAlbum (json, q) {
  const r = matchAlbum(json, q)
  return r && hit(r, albumName(r))
}
const albumName = r => String(r.collectionName ?? '').replace(SINGLE, '')
const isAlbum = r => r.wrapperType === 'collection' && r.collectionType === 'Album' && typeof r.collectionName === 'string' && Number.isSafeInteger(r.collectionId) && r.collectionId > 0
/** Apple's page of one album (appleLookupUrl): its record, or null when the answer holds no album of that id. */
export function readAlbum (json, id) {
  const r = results(json).find(r => isAlbum(r) && r.collectionId === +id)
  return r ? hit(r, albumName(r)) : null
}
function matchAlbum (json, { title, artist, year, tracks }) {
  const who = artistKey(artist)
  if (!who || (artist === VARIOUS && !okYear(year))) return null
  // a single or an EP is never a whole album's match; for a short item, only when no album matches
  const short = Number.isInteger(tracks) && tracks > 0 && tracks <= 6
  const name = albumName
  const named = results(json).filter(r => isAlbum(r) &&
    artistKey(r.artistName) === who && titleFit(title, name(r)) === 3 && sameRecording(name(r), title))
  const full = named.filter(r => !SINGLE.test(r.collectionName))
  let c = byYear(full.length || !short ? full : named, year, r => yearOf(r.releaseDate))
  // "Name (Remastered)" and "Name (Deluxe)" are other editions: the plain name first, the others only by year
  const plain = c.filter(r => sameRecording(name(r), title) === 'plain')
  if (plain.length) c = plain
  else if (!okYear(year)) return null
  // "Paper Lanterns" and "Paper: Lanterns" both listed: the one spelled as the item is first
  const alike = c.filter(r => splitAlike(title, name(r)))
  if (alike.length) c = alike
  if (!c.length || (!okYear(year) && new Set(c.map(r => r.collectionId)).size > 1)) return null
  return c[0]
}

// The picker's lists: every answer that is what it says, checked and capped as a record's fields are, each work
// once, at most limits.candidates. Words are plain text; a picture only at an address candPicture lets through.
function listOf (items, one, max = MEDIA_LIMITS.candidates) {
  const out = []; const seen = new Set()
  for (const x of items) {
    if (out.length >= max) break
    const c = one(x)
    // an id longer than a pick may be could be listed and pressed, then stored as nothing
    if (!c?.title || !anyPick(c.pick) || seen.has(c.pick)) continue
    seen.add(c.pick)
    for (const k of Object.keys(c)) if (c[k] === undefined || c[k] === '') delete c[k]
    out.push(c)
  }
  return out
}
/** Cinemeta's answers to a search, as the picker lists them: a name, a year, a poster. */
export function listCinemeta (json, kind, max) {
  const type = cinemetaType(kind)
  return listOf((Array.isArray(json?.metas) ? json.metas : []).filter(m => isMeta(m, type)), m => ({
    pick: (kind === 'show' ? 'show:' : 'movie:') + m.id, title: text(m.name, MEDIA_LIMITS.text), year: metaYear(m), art: candPicture(posterUrl(m.poster)), from: 'cinemeta'
  }), max)
}
/** TVmaze's answers: a name, its years ("2011–2019"), its network and two genres, a poster. */
export function listTvmaze (json, max) {
  const shows = (Array.isArray(json) ? json : []).map(x => x && typeof x === 'object' ? x.show : null).filter(isShow)
  return listOf(shows, s => {
    const y = yearOf(s.premiered); const end = yearOf(s.ended)
    const when = y ? y + (end && end !== y ? '–' + end : !end && s.status === 'Running' ? '–' : '') : undefined
    const network = text(s.network?.name || s.webChannel?.name, 40)
    const genres = (Array.isArray(s.genres) ? s.genres : []).filter(x => typeof x === 'string').slice(0, 2).join(', ')
    return {
      pick: 'show:tm' + s.id,
      title: text(s.name, MEDIA_LIMITS.text),
      year: y,
      when,
      line: text([network, genres].filter(Boolean).join(' · '), MEDIA_LIMITS.genre * 2),
      art: candPicture(tvmazeArtUrl(s.image?.medium) || tvmazeArtUrl(s.image?.original)),
      from: 'tvmaze'
    }
  }, max)
}
/** Apple's albums: a name, its year, its artist and how many tracks, a small cover. */
export function listAlbums (json, max) {
  return listOf(results(json).filter(isAlbum), r => {
    const n = Number.isSafeInteger(r.trackCount) && r.trackCount > 0 ? r.trackCount : 0
    return {
      pick: 'album:' + r.collectionId,
      title: text(r.collectionName, MEDIA_LIMITS.text),
      year: yearOf(r.releaseDate),
      line: text([typeof r.artistName === 'string' ? r.artistName : '', n ? n + (n === 1 ? ' track' : ' tracks') : ''].filter(Boolean).join(' · '), MEDIA_LIMITS.text),
      art: candPicture(artUrl(r.artworkUrl100)?.replace(/\/600x600bb\.jpg$/, '/200x200bb.jpg')),
      from: 'apple'
    }
  }, max)
}

/**
 * What a detail page adds from a record: a line of what the files did not say (year, genre), the summary
 * when no source gave one, and the words that credit where it came from ('' when nothing of it is shown).
 * null when nothing was looked up.
 */
export function aboutItem (kind, item) {
  const i = item?.info
  if (!i) return null
  const pic = lookedPicture(i)
  const credit = (line, summary) => line || summary || (pic && item.th === pic) ? CREDIT[i.from] || '' : ''
  if (item.use === 'looked') {
    // what was looked up first, the files' own filling its gaps; the page then shows none of its own words
    // (own: false), or a source's summary would be printed twice. The year is in the item's line (tileYear).
    const mine = kind === 'movie' ? (item.about?.genres || []).slice(0, 5).join(', ') : kind === 'album' ? item.genre : ''
    const line = i.genre || mine || ''
    const summary = i.summary || item.about?.summary || ''
    return { line, summary, credit: credit(i.genre, i.summary), own: false }
  }
  const genre = kind === 'movie' ? !item.about?.genres?.length && i.genre : kind === 'album' ? !item.genre && i.genre : kind === 'show' ? i.genre : undefined
  const line = [!okYear(item.year) && i.year, genre].filter(Boolean).join(' · ')
  const summary = (!item.about?.summary && i.summary) || ''
  return { line, summary, credit: credit(line, summary), own: true }
}

/**
 * What to ask about: the catalog's movies, shows and albums by kind, keeping only items with a file the
 * library holds (has(hash)). Another bridge's list merged into the views (sources.js) is a neighbour's,
 * and its titles must never reach a third party, even if a merged catalog is passed here by mistake.
 */
export function lookupLists (cat, has) {
  const ours = item => (item?.refs || []).some(r => has(r.h))
  return { movie: (cat?.movies || []).filter(ours), show: (cat?.shows || []).filter(ours), album: (cat?.albums || []).filter(ours) }
}

/** The pictures in a catalog that came from a lookup (and so are drawn whole, not cropped). */
export function lookedPictures (cat) {
  const out = new Set()
  for (const item of [...(cat?.movies || []), ...(cat?.shows || []), ...(cat?.albums || [])]) {
    const pic = lookedPicture(item.info)
    if (pic && item.th === pic) out.add(pic)
  }
  return out
}

/** A stored record, checked again on the way out; null for anything else. */
export function recordOf (r) {
  if (!r || typeof r !== 'object' || r.v !== 1 || !Number.isFinite(r.at) || typeof r.k !== 'string' || !r.k || r.k.length > MEDIA_LIMITS.key) return null
  if (r.miss) return { v: 1, at: r.at, k: r.k, miss: missGen(r.miss) }
  const out = { v: 1, at: r.at, k: r.k }
  if (anyPick(r.id)) out.id = r.id
  if (r.part) out.part = 1
  const t = text(r.title, MEDIA_LIMITS.text); if (t) out.title = t
  if (okYear(r.year)) out.year = r.year
  const g = text(r.genre, MEDIA_LIMITS.genre); if (g) out.genre = g
  if (typeof r.summary === 'string' && r.summary) out.summary = r.summary.slice(0, 2000)
  const a = artUrl(r.art) || tvmazeArtUrl(r.art); if (a) out.art = a
  if (typeof r.th === 'string' && r.th.length <= MEDIA_LIMITS.art && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(r.th)) out.th = r.th
  const p = posterUrl(r.poster); if (p) out.poster = p
  if (!Object.hasOwn(CREDIT, r.from)) return null
  out.from = r.from
  return out
}

/**
 * What the page may show of a record: nothing while lookups are turned off, so that no looked-up picture is drawn
 * then (a Cinemeta poster is loaded from images.metahub.space each time it is drawn).
 */
export const shownInfo = (rec, on) => on ? rec || null : null

const SEARCH_HOST = { album: 'itunes.apple.com', movie: 'v3-cinemeta.strem.io', show: 'api.tvmaze.com' }
const CINEMETA = 'v3-cinemeta.strem.io'
const hostOf = url => new URL(url).host

/**
 * The lookups. get(url) -> { status, json }: one request (bookinfo.js httpGet). store: { get, put, del, keys }
 * over the "info" store, or null for this visit only. art(url) -> a small JPEG data: URL, null when there is no
 * picture there (404, or not a picture), or throws when it could not be asked (Apple's or TVmaze's picture; an
 * album's only when it has none of its own). enabled(): the user's setting. onChange(kind, id): a record arrived.
 * sleep(ms) and now() are the clock.
 *
 * Every host keeps its own failures and its own "too many requests": a site that is down or busy holds up only the
 * items that need it next, the others go on.
 */
export function createMediaInfo ({ get, art = async () => null, store = null, enabled = () => true, onChange = () => {}, onSettle = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, limits = MEDIA_LIMITS } = {}) {
  const records = new Map() // "<kind>:<id>" -> record
  // "<kind>:<id>" -> { kind, id, k, q, bare, t?, force? }   t: TVmaze's answer, kept while Cinemeta waits;
  // force: the user asked for it again (again()): asked whatever is known, and not counted in perVisit;
  // pic: asked again for the picture alone wanted now (needsPicture), though its record is fresh
  const pending = new Map()
  const tried = new Set() // "<kind>:<id>|<k>": asked this visit
  const asked = new Set() // kinds want() was called for: before that, an item not known yet is about to be asked
  const asking = new Map() // "<kind>:<id>" -> its entry, while it is being asked
  const last = new Map() // host -> when it was last asked
  const fails = new Map() // host -> failures in a row
  const busyUntil = new Map() // host -> when it may be asked again after a "too many requests"
  const turns = new Map() // host -> the caller pacing now: the picker's search waits for the queue's turn, and the other way round
  let running = null; let done = 0

  const fresh = (key, k) => { const r = records.get(key); return !!r && r.k === k && !(now() - r.at > keepFor(r)) }
  const down = host => (fails.get(host) || 0) >= limits.failures
  // the host an item asks next: the one that last told it to wait (p.wait), else a show TVmaze answered (p.t) or one
  // picked at Cinemeta waits only for Cinemeta, else its kind's
  const nextHost = p => p.wait || (p.kind === 'show' && (p.t !== undefined || p.pick?.startsWith('show:tt')) ? CINEMETA : SEARCH_HOST[p.kind])
  // Asked again before every request: turning it off counts from that moment, not from the next item.
  const allowed = () => { if (!enabled()) throw Object.assign(new Error('turned off'), { off: true }) }
  // each host on its own clock: an album asked between two films does not hurry Apple. Two callers of one host (the
  // queue and the picker) take turns, so they never ask within one gap; alone, a caller waits for nothing more.
  async function pace (host) {
    const before = turns.get(host)
    let release
    const mine = new Promise(resolve => { release = resolve })
    turns.set(host, mine)
    try {
      if (before) await before
      const wait = (last.get(host) ?? -Infinity) + (limits.gaps?.[host] ?? limits.gapMs) - now()
      if (wait > 0) await sleep(wait)
      allowed()
      last.set(host, now())
    } finally {
      release()
      if (turns.get(host) === mine) turns.delete(host)
    }
  }
  async function ask (url) {
    const host = hostOf(url)
    allowed()
    if (down(host)) throw Object.assign(new Error('down'), { down: true, host })
    if (busyUntil.get(host) > now()) throw Object.assign(new Error('busy'), { busy: true, host })
    await pace(host)
    // told to wait while this one waited its turn: not asked inside that wait
    if (busyUntil.get(host) > now()) throw Object.assign(new Error('busy'), { busy: true, host })
    let r
    try { r = await get(url) } catch (err) { throw Object.assign(err instanceof Error ? err : new Error(String(err)), { host }) }
    if (r.status === 429 || r.status === 403 || r.status === 503) {
      // at once, so a caller waiting its turn at this host sees it
      busyUntil.set(host, now() + limits.busyMs)
      throw Object.assign(new Error('busy'), { busy: true, host, fresh: true })
    }
    if (r.status !== 200 && r.status !== 404) throw Object.assign(new Error('answered ' + r.status), { host })
    fails.set(host, 0)
    return r.status === 404 ? null : r.json
  }

  // Cinemeta's poster for a show TVmaze has no picture for (t: what TVmaze said, or null), by the show's own year,
  // else the one TVmaze gave. Busy: thrown, and TVmaze is not asked again (p.t). Down or failing: TVmaze's words
  // now, the poster asked for again another day.
  async function showPoster (t, p) {
    p.t = t
    let c
    try {
      const m = matchCinemeta(await ask(cinemetaUrl('show', p.q)), { title: p.q.title, year: okYear(p.q.year) ? p.q.year : t?.year }, 'show')
      c = m && { ...cinemetaRecord(m, false), id: m.id }
    } catch (err) {
      if (err.off || err.busy || !t) throw err
      return { ...t, from: 'tvmaze', part: 1 }
    }
    if (!t) return c && { ...c, from: 'cinemeta', id: 'show:' + c.id }
    return c?.poster ? { ...t, poster: c.poster, from: 'tvmaze,cinemeta' } : { ...t, from: 'tvmaze' }
  }
  // a show's search answer with its id kept (TVmaze's words keep theirs: "show:tm…")
  const showMatch = (json, q) => { const s = matchTvmaze(json, q); return s && { ...tvmazeRecord(s), id: 'show:tm' + s.id } }
  async function picture (rec, p) {
    if (!rec.art || !p.bare) return rec
    allowed()
    await pace(hostOf(rec.art))
    let th
    // could not be asked (offline, the host down): only the picture is asked again, a day later
    try { th = await art(rec.art) } catch { return { ...rec, part: 1 } }
    if (th) return { ...rec, th }
    // nothing there (gone, or not a picture): never asked again; a show takes Cinemeta's poster instead
    const rest = { ...rec }; delete rest.art
    if (p.kind !== 'show' || rest.poster) return rest
    const { v, at, k } = rest
    const t = { ...rest }; delete t.v; delete t.at; delete t.k; delete t.from
    // a picked show's poster is asked for by the name it was picked under
    return { v, at, k, ...await showPoster(t, p.pick ? { ...p, q: { title: t.title, year: t.year } } : p) }
  }
  async function find (p) {
    const { kind, q } = p
    if (p.pick) return picked(p)
    if (kind === 'album') { const r = matchAlbum(await ask(searchUrl(kind, q)), q); return r && { ...hit(r, albumName(r)), from: 'apple', id: 'album:' + r.collectionId } }
    if (kind === 'movie') { const m = matchCinemeta(await ask(cinemetaUrl(kind, q)), q, kind); return m && { ...cinemetaRecord(m, false), from: 'cinemeta', id: 'movie:' + m.id } }
    const t = p.t !== undefined ? p.t : showMatch(await ask(tvmazeUrl(q)), q)
    if (t?.art) return { ...t, from: 'tvmaze' }
    return showPoster(t, p)
  }
  // The work the user picked, by its id alone; null when the site no longer knows it (a miss under the pick's question).
  async function picked (p) {
    const id = pickId(p.pick)
    const stamp = (f, from) => f && { ...f, from, id: p.pick }
    if (p.kind === 'album') return stamp(readAlbum(await ask(appleLookupUrl(id)), id), 'apple')
    if (p.pick.startsWith('show:tm')) {
      // TVmaze's answer kept while Cinemeta waits (p.t): not asked of TVmaze again
      const t = p.t !== undefined ? p.t : readTvmazeShow(await ask(tvmazeShowUrl(id)), id)
      if (!t || t.art) return stamp(t, 'tvmaze')
      // TVmaze has no picture of it: Cinemeta's poster, asked for by the picked show's own name
      p.t = t
      return { ...await showPoster(t, { ...p, q: { title: t.title, year: t.year } }), id: p.pick }
    }
    return stamp(readCinemetaMeta(await ask(cinemetaMetaUrl(p.kind, id)), p.kind, id), 'cinemeta')
  }
  // was: what is known already. Only its picture failed: ask for that alone. Nobody knows it now: what was
  // found before for the same question stays (a site's bad day must not wipe a good record).
  async function lookup (p, was) {
    const known = was && !was.miss && was.k === p.k ? was : null
    // a picture alone: one that did not arrive, or one an album now wants (needsPicture), its record fresh
    if (known?.art && (known.part || p.pic) && !p.force) {
      const rec = { ...known, at: now() }
      delete rec.part; delete rec.th
      return picture(rec, p)
    }
    const found = await find(p)
    const at = now()
    // a later matcher's miss (a newer page in another tab) keeps its generation
    if (!found) return known ? { ...known, at } : { v: 1, at, k: p.k, miss: Math.max(MISS_GEN, was?.miss && was.k === p.k ? was.miss : 0) }
    return picture({ v: 1, at, k: p.k, ...found }, p)
  }

  // The next item whose host may be asked: none down, none told to wait. Items of a host that is down stay pending
  // for resume(); while every other one waits for a busy host, the queue sleeps until the first may go.
  async function next (forcedOnly) {
    for (;;) {
      const live = [...pending].filter(([, p]) => !down(nextHost(p)) && (!forcedOnly || p.force))
      if (!live.length) return null
      const ready = live.find(([, p]) => !(busyUntil.get(nextHost(p)) > now()))
      if (ready) return ready
      const until = Math.min(...live.map(([, p]) => busyUntil.get(nextHost(p))))
      // new work for another host (a press, a want) wakes the wait: it need not wait for this one
      const slept = await Promise.race([sleep(until - now()).then(() => true), new Promise(resolve => { wake = () => resolve(false) })])
      wake = null
      // the wait is over even if the clock says otherwise (a clock moved back, or none in a test)
      if (slept) for (const [host, t] of [...busyUntil]) if (t <= until) busyUntil.delete(host)
      if (!enabled()) return null
    }
  }
  async function run () {
    while (pending.size && enabled()) {
      // past the visit's cap only what the user asked for again goes on
      const capped = done >= limits.perVisit
      if (capped && ![...pending.values()].some(p => p.force)) break
      const entry = await next(capped)
      if (!entry) break
      const [key, p] = entry
      pending.delete(key)
      delete p.wait
      if (!p.force && !p.pic && fresh(key, p.k)) continue
      const count = p.force ? 0 : 1
      done += count
      asking.set(key, p)
      try {
        const was = records.get(key)
        const rec = recordOf(await lookup(p, was))
        if (p.bare && !rec.th && was?.th && was.k === rec.k) rec.th = was.th // the picture's host is down today
        tried.add(key + '|' + p.k)
        // one record an item: the question it replaces was not answered for good (back to it, it is asked again)
        if (was && was.k !== rec.k) tried.delete(key + '|' + was.k)
        records.set(key, rec)
        try { await store?.put(key, rec) } catch { /* storage full: known for this visit */ }
        if (!rec.miss) onChange(p.kind, p.id)
        onSettle(p.kind, p.id)
      } catch (err) {
        done -= count
        if (err.off) { pending.set(key, p); break }
        if (err.busy || err.down) {
          // after the others: they may need another host. It waits for the host that said so, whatever it asks next
          // (never taken again at once while that host waits: the queue would spin)
          if (err.host) p.wait = err.host
          pending.set(key, p)
          continue
        }
        done += count
        if (err.host) fails.set(err.host, (fails.get(err.host) || 0) + 1)
        tried.add(key + '|' + p.k) // next visit
        onSettle(p.kind, p.id)
      } finally { asking.delete(key) }
    }
    // what the user asked for again of a host that is down stays waiting no longer: it could not be asked, and its
    // button comes back (a press forgets the host's failures)
    for (const [key, p] of [...pending]) {
      if (!p.force || !down(nextHost(p))) continue
      pending.delete(key)
      tried.add(key + '|' + p.k)
      onSettle(p.kind, p.id)
    }
  }
  const entryOf = (kind, it, force) => {
    // a film's or a show's poster goes before its own pictures: always fetched. An album's only when it has none
    // of its own (a picture that came from here is not its own: a record made again needs it again), or when
    // its user chose what is looked up.
    const bare = kind !== 'album' || !it.th || it.th === lookedPicture(it.info) || it.use === 'looked'
    const p = { kind, id: it.id, k: askKey(kind, it), q: { title: it.title, artist: it.artist, year: it.year, tracks: it.tracks?.length }, bare }
    if (validPick(kind, it.pick)) p.pick = it.pick // asked for by its id, never by its name
    if (force) p.force = true
    return p
  }
  // asked for again by the user and not settled yet
  const forcedKey = key => !!(pending.get(key)?.force || asking.get(key)?.force)
  const stateOf = (kind, item) => {
    const key = kind + ':' + item.id
    const k = askKey(kind, item)
    const r = records.get(key)
    const rec = r && r.k === k ? r : null
    const can = askable(kind, item)
    const complete = can && !wantsMedia(kind, item)
    // waiting in the queue counts only while it can still be asked this visit: one parked past the visit's cap or
    // behind a host that is down is "not asked" (no details, with its button), not "looking up"
    const p = pending.get(key)
    const runnable = !!p && (p.force || (done < limits.perVisit && !down(nextHost(p))))
    return lookupState({ rec, pending: runnable || asking.has(key) || (!rec && !complete && !asked.has(kind)), tried: tried.has(key + '|' + k), wants: can, complete, ownPic: !!(item.pic ? item.pic.own : item.th) })
  }
  // kick: something was queued while a run was ending (its loop done, its promise not yet settled): it runs again,
  // so an item asked for then is not left waiting for the next press
  let kick = false
  let wake = null
  const pump = () => {
    kick = true
    wake?.()
    running ||= (async () => { while (kick) { kick = false; await run() } })().finally(() => { running = null })
    return running
  }

  // One search of the picker at one site: its answers, or why there are none. Through ask(): the host's clock, its
  // failures and its wait after a "too many requests" hold as for the queue.
  async function search (url, read, site, retry) {
    const host = hostOf(url)
    if (retry) fails.delete(host) // never the wait after a "too many requests"
    try {
      return { list: read(await ask(url)), site }
    } catch (err) {
      if (err.off) return { list: [], site, error: 'off' }
      if (err.down) return { list: [], site, error: 'down' }
      if (err.busy) return { list: [], site, error: 'busy', until: busyUntil.get(host) }
      fails.set(host, (fails.get(host) || 0) + 1)
      return { list: [], site, error: 'failed' }
    }
  }

  return {
    /**
     * The picker's answers for what the user typed (matchpick.js cleanQuery): q.title, and an album's q.artist. Only
     * that is sent, never the year (it sorts the answers here). A film asks Cinemeta, an album Apple, a show TVmaze
     * and, when TVmaze knows none or site is 'cinemeta', Cinemeta. Not counted in the visit's lookups.
     * retry: the host's failures of this visit are forgotten first (a press of "try again").
     * -> { list, site, error?: 'off' | 'down' | 'busy' | 'failed', until? }
     */
    async candidates (kind, q, { site, retry = false } = {}) {
      const max = limits.candidates || MEDIA_LIMITS.candidates
      const ask = { title: q?.title, artist: q?.artist }
      if (!enabled()) return { list: [], site: kind === 'album' ? 'apple' : kind === 'show' && site !== 'cinemeta' ? 'tvmaze' : 'cinemeta', error: 'off' }
      if (kind === 'album') return search(searchUrl('album', ask), j => listAlbums(j, max), 'apple', retry)
      if (kind === 'show' && site !== 'cinemeta') {
        const t = await search(tvmazeUrl(ask), j => listTvmaze(j, max), 'tvmaze', retry)
        if (t.error || t.list.length) return t
      }
      return search(cinemetaUrl(kind, ask), j => listCinemeta(j, kind, max), 'cinemeta', retry)
    },
    /** Read what is stored. Records that are not ours are ignored. */
    async load () {
      try {
        for (const key of await store?.keys() || []) {
          if (typeof key !== 'string' || !KINDS.includes(key.slice(0, key.indexOf(':')))) continue
          const r = recordOf(await store.get(key)); if (r) records.set(key, r)
        }
      } catch { /* none, then */ }
    },
    /** What is known about this catalog item, or null; a record of another question is not its own. */
    get (kind, item) {
      const r = item && records.get(kind + ':' + item.id)
      return r && !r.miss && r.k === askKey(kind, item) ? r : null
    },
    /** Look up these catalog items of one kind, those not known yet. -> resolves when the queue is empty. */
    want (kind, items) {
      if (!GEN[kind]) return pump()
      asked.add(kind)
      for (const it of items || []) {
        const key = kind + ':' + it.id
        const k = askKey(kind, it)
        const pic = fresh(key, k) && needsPicture(kind, it)
        // a picture now wanted is asked for though the item was asked about this visit
        const queued = pending.get(key)
        // waiting already: it keeps its place and fetches the picture its user now wants; a question changed meanwhile
        // (a pick made, by sync or here) is what it asks
        if (queued) {
          if (!queued.force && queued.k !== k) { pending.set(key, { ...entryOf(kind, it, false), ...(queued.pic ? { pic: true } : {}) }); continue }
          if (!queued.bare && entryOf(kind, it, false).bare) queued.bare = true
          continue
        }
        if ((tried.has(key + '|' + k) && !pic) || (fresh(key, k) && !pic) || !wantsMedia(kind, it)) continue
        pending.set(key, { ...entryOf(kind, it, false), ...(pic ? { pic: true } : {}) })
      }
      return pump()
    },
    /**
     * Ask about these items again, now, whatever is known (the user pressed "look up again" or "look up all"): ahead
     * of the queue, past the visit's cap, the host's failures of this visit forgotten (never a "too many requests" wait).
     * Items without a name to ask, and items already asked for again, are left. At most limit of them per press.
     * -> { queued, left, done }   left: those for the next press; done: resolves when the queue is empty
     */
    again (kind, items, { limit = limits.again } = {}) {
      if (!GEN[kind]) return { queued: 0, left: 0, done: pump() }
      const front = []; let left = 0
      for (const it of items || []) {
        if (!askable(kind, it)) continue
        const key = kind + ':' + it.id
        // already asked for again, the same question (a pick made since asks anew)
        const was = pending.get(key) || asking.get(key)
        if ((was?.force && was.k === askKey(kind, it)) || front.some(([k]) => k === key)) continue
        if (front.length >= limit) { left++; continue }
        tried.delete(key + '|' + askKey(kind, it))
        front.push([key, entryOf(kind, it, true)])
      }
      if (front.length) {
        fails.delete(SEARCH_HOST[kind])
        if (kind === 'show') fails.delete(CINEMETA)
        // after those already asked for again, before everything else
        const rest = [...pending].filter(([k]) => !front.some(([f]) => f === k))
        const forced = rest.filter(([, p]) => p.force)
        pending.clear()
        for (const [k, p] of [...forced, ...front, ...rest.filter(([, p]) => !p.force)]) pending.set(k, p)
      }
      return { queued: front.length, left, done: pump() }
    },
    /** Where a catalog item stands (infosource.js lookupState): found, miss, part, failed, idle, nopic, queued or none. */
    state: stateOf,
    /**
     * The items of one kind that lack what a lookup could give them (infosource.js needsInfo), and those asked for
     * again that have not settled yet (their rows stay in the list, saying so).
     */
    missing (kind, items) { return (items || []).filter(it => (wantsMedia(kind, it) && needsInfo(stateOf(kind, it))) || forcedKey(kind + ':' + it.id)) },
    /** How many items asked for again are still waiting or being asked, of one kind or of all. */
    forced (kind) { return [...pending.values(), ...asking.values()].filter(p => p.force && (!kind || p.kind === kind)).length },
    /** This one is on screen: it goes first. */
    first (kind, id) {
      const key = kind + ':' + id
      const p = pending.get(key); if (!p) return false
      const rest = [...pending]; pending.clear(); pending.set(key, p); for (const [k, v] of rest) pending.set(k, v)
      return true
    },
    /** Forget records of items that left the library a while ago. keys: Set of "<kind>:<id>". */
    async prune (keys) {
      for (const [key, r] of [...records]) if (!keys.has(key) && now() - r.at > PRUNE_AFTER) { records.delete(key); try { await store?.del(key) } catch { /* next time */ } }
    },
    stop () { pending.clear() },
    /** Back online: carry on with what was left, the failures of the way down forgotten. */
    resume () { fails.clear(); busyUntil.clear(); return pump() },
    get size () { return pending.size }
  }
}
