// Text for the catalog screens: metadata lines, episode and season labels, list state from the
// route query. Pure, so the wording is tested and app.js only builds DOM around it.
import { fmtDuration, fmtLength, fmtRemaining, fmtTime, plural } from './format.js'
import { onDeck, SORTS, inProgress } from './shelves.js'
import { slug } from './naming.js'
import { UNKNOWN_AUTHOR } from './books.js'
import { bookDeckLine, farWords } from './booklines.js'

const pad = n => String(n).padStart(2, '0')
const join = parts => parts.filter(x => x != null && x !== '' && x !== false).join(' · ')

export const EXTRA_LABEL = {
  behindthescenes: 'behind the scenes',
  deleted: 'deleted scene',
  featurette: 'featurette',
  interview: 'interview',
  scene: 'scene',
  short: 'short',
  trailer: 'trailer',
  other: 'extra'
}

// "2024 · 2h 46m · 2160p WEB-DL HDR10"
export function movieLine (mv) {
  const v = mv.versions[0] || {}
  return join([mv.year, fmtDuration(mv.dur), [v.resolution, v.source, v.hdr].filter(Boolean).join(' ')])
}

/**
 * A film's, show's or album's year for its tile and its page: the files' own, else the one a lookup found
 * (mediainfo.js); the looked-up one first when the user chose what was looked up, unless they typed the year.
 */
export const tileYear = item => (item?.use === 'looked' && !item.yearSaid ? item?.info?.year || item?.year : item?.year || item?.info?.year) || undefined

/** The item as its page's line names it: with the looked-up year first when the user chose what was looked up. */
export const lineItem = item => item?.use === 'looked' ? { ...item, year: tileYear(item) } : item

// Tile subtitle: "2024 · 2160p", or "2 versions"
export function movieTileLine (mv) {
  if (mv.versions.length > 1) return join([tileYear(mv), plural(mv.versions.length, 'version')])
  return join([tileYear(mv), mv.versions[0]?.resolution])
}

// "Director's Cut · 2160p · WEB-DL · x265" without repeating a label that is the resolution
export function versionLine (v) {
  const out = []
  for (const x of [v.label, v.resolution, v.source, v.vcodec, v.hdr]) if (x && !out.some(o => o.toLowerCase() === String(x).toLowerCase())) out.push(String(x))
  return out.join(' · ') || 'file'
}

// "S02 E07", "S02 E07–08", "2011-11-15", "E105"
export function episodeCode (ep) {
  if (ep.date) return ep.date
  if (ep.abs != null) return 'E' + pad(ep.abs)
  return `S${pad(ep.season)} E${pad(ep.episode)}` + (ep.episodeEnd > ep.episode ? '–' + pad(ep.episodeEnd) : '')
}

// Row title: "7 · Lockdown", "7–8", "Episode 7", or the date
export function episodeTitle (ep) {
  const num = ep.date ? ep.date : ep.abs != null ? String(ep.abs) : String(ep.episode) + (ep.episodeEnd > ep.episode ? '–' + ep.episodeEnd : '')
  if (ep.title) return num + ' · ' + ep.title
  return ep.date || (ep.episodeEnd > ep.episode ? num : 'Episode ' + num)
}

// "season 2", "specials · 3" (how many, as specials are often few and easy to miss), "episodes", "2011"
export function seasonLabel (show, n) {
  const specials = () => join(['specials', show.seasons?.find(s => s.n === 0)?.episodes.length])
  if (show.absolute) return n === 0 && show.seasons?.length > 1 ? specials() : 'episodes'
  if (show.dated) return String(n)
  return n === 0 ? specials() : 'season ' + n
}

/** "3 of 10 watched"; '' before any is. Episodes that span two count twice, as in the show's line. */
export function watchedLine (show) {
  const n = show.counts.episodes - show.counts.unwatched
  return n > 0 ? `${n} of ${show.counts.episodes} watched` : ''
}
export const watchedShare = show => show.counts.episodes ? (show.counts.episodes - show.counts.unwatched) / show.counts.episodes : 0

/** A film's place: "resume 1:02:10 · 48 min left"; '' when there is none worth offering. */
export function resumeLine (p) {
  return inProgress(p) ? join(['resume ' + fmtTime(p.t), fmtRemaining(p.t, p.d)]) : ''
}

/** A disc's heading: "disc 2 · 41 min"; only the running time for an album of one disc ("~41 min": partly worked out). */
export const discLabel = (al, d) => join([al.discs.length > 1 && 'disc ' + d.n, fmtLength(d.dur, d.durEst)])

/** Another recording of an album: "FLAC · 12 tracks · 43 min". */
export const albumVersionLine = v => join([v.ext, plural(v.tracks.length, 'track'), fmtLength(v.dur, v.durEst)])

// "3 seasons · 24 episodes"; specials are not a season
export function showLine (show) {
  const seasons = show.seasons.filter(s => s.n !== 0).length
  return join([show.year, !show.absolute && !show.dated && seasons && plural(seasons, 'season'), plural(show.counts.episodes, 'episode')])
}

/** A show tile's line: as showLine, with the looked-up year when the files gave none. */
export const showTileLine = show => showLine({ ...show, year: tileYear(show) })

// The season a show opens on: the one holding the episode to watch next, else the first.
export function defaultSeason (show) {
  const next = onDeck({ movies: [], shows: [show] }, 0)[0] // now = 0: no age cut-off here
  return next ? next.item.season : show.seasons[0]?.n
}

// Continue subtitle: "S02 E07 · 23 min left", "next up · S02 E08" or "4h 2m left"
// facts: of a book that is read, what is known of its chapters (booklines.js)
export function deckLine (x, facts = null) {
  if (x.kind === 'movie') return fmtRemaining(x.t, x.d) || 'in progress'
  if (x.kind === 'book') return bookDeckLine(x, facts)
  if (x.next) return 'next up · ' + episodeCode(x.item)
  return join([episodeCode(x.item), fmtRemaining(x.t, x.d)])
}

// "Artist · 1997 · 11 tracks · 43 min"; "~43 min" while some tracks' lengths are worked out from their sizes
export function albumLine (al) {
  return join([al.artist, al.year, plural(al.tracks.length, 'track'), fmtLength(al.dur, al.durEst)])
}

const knownAuthor = b => b.author === UNKNOWN_AUTHOR ? '' : b.author

// "Dune Chronicles, book 2"
export const seriesLine = b => b.series ? b.series + (b.seriesIndex != null ? ', book ' + b.seriesIndex : '') : ''

// "Jane Austen · read by Karen Savage · 1815 · 15h 42m". How many files it came in is not said.
export function bookLine (b) {
  return join([knownAuthor(b), b.narrator && 'read by ' + b.narrator, publishedOf(b), fmtDuration(b.dur)])
}

// "August 1965" when that is known and agrees with the year shown, else the year
const publishedOf = b => b.info?.published?.includes(String(b.year)) ? b.info.published : b.year

// Tile subtitle: the author, and how far the reader or listener is
export function bookTileLine (b) {
  return join([knownAuthor(b) || b.series, farWords(b)])
}
const heardPct = b => b.progress.started && !b.progress.finished && b.progress.done >= 0.01 ? Math.min(99, Math.round(b.progress.done * 100)) + '%' : ''

// "43% · 4h 2m left"; empty before the book is started
export function heardLine (b) {
  const p = b.progress
  if (!p.started) return ''
  if (p.finished) return 'finished'
  return join([heardPct(b), p.left ? fmtDuration(p.left) + ' left' : '']) || 'started'
}

const KIND_WORD = { movie: 'movie', show: 'show', collection: 'collection', artist: 'artist', album: 'album', book: 'book' }
const ITEM_LINE = {
  movie: movieLine,
  show: showLine,
  collection: c => plural(c.movies?.length || 0, 'movie'),
  artist: a => plural(a.albums?.length || 0, 'album'),
  album: albumLine,
  book: bookLine
}
/**
 * The heading of an item's page when the scope switch hides the item (nav.js missingModel says where): its own
 * title and line, as its page would show them, when it is known anywhere (the library or any linked library's
 * list); the kind's word only when it is not. kind: movie, show, collection, artist, album or book.
 * -> { title, line }
 */
export function missingHeading (kind, item) {
  const word = KIND_WORD[kind] || kind
  if (!item) return { title: word, line: '' }
  return { title: item.title || item.name || word, line: ITEM_LINE[kind]?.(item) || '' }
}

// A recording among a book's several: "read by Karen Savage · 15h 42m · MP3"
export const recordingLine = v => join([v.narrator && 'read by ' + v.narrator, fmtDuration(v.dur), v.ext])

// What the player says under the title: whose track, from what album; whose book, which one
export const playingLine = m => join(m.type === 'chapter' ? [m.author, m.book] : [m.artist, m.album])

// A track's own artist is shown only when it is not the album's.
export const trackArtist = (t, al) => t.artist && slug(t.artist) !== slug(al.artist) ? t.artist : ''

// "en", "en forced", "es sdh", "unknown"
export const subLabel = s => [s.lang || 'unknown', s.forced && 'forced', s.sdh && 'sdh'].filter(Boolean).join(' ')

// read, listen: the books of that form (in `audiobooks`, which is shown as "books" and keeps its address);
// look: needs a look (review.js, books.js UNSURE); nf: no details (infosource.js needsInfo)
export const TABS = {
  movies: ['all', 'unwatched', 'collections', 'other', 'look', 'nf'],
  shows: ['all', 'unwatched', 'look', 'nf'],
  music: ['artists', 'albums', 'playlists', 'share', 'look', 'nf'],
  audiobooks: ['all', 'read', 'listen', 'authors', 'series', 'unfinished', 'look', 'nf']
}
const VIEW_SORTS = {
  movies: SORTS,
  shows: ['title', 'added', 'played'],
  music: ['title', 'year', 'added'],
  audiobooks: ['title', 'added', 'played', 'year']
}
/** What a tab is called where that is not its name. */
export const TAB_LABEL = { read: 'to read', listen: 'to listen' }
export const SORT_LABEL = { title: 'title', year: 'year', added: 'date added', played: 'last played' }

/**
 * Why an item may be filed wrongly, one phrase per reason, in that order: a book's (books.js UNSURE), a
 * film's, show's or album's (review.js REASONS).
 */
export function unsureWords (b) {
  const parts = b.versions?.[0]?.parts?.length
  const words = {
    parts: () => parts > 1 ? `joined from ${parts} files named "part 1" to "part ${parts}"` : 'joined from files named as parts',
    'size-only': () => 'called a film only because it is large: no year in its name',
    noise: () => `title still holds release words: "${b.title}"`,
    'unknown-show': () => 'no show name found',
    'torrent-name': () => 'show name taken from the torrent\'s name',
    'pack-folder': () => 'show and season taken from the folder\'s name',
    'no-artist': () => 'no artist found',
    singles: () => 'loose tracks with no album',
    long: () => 'long files, many of them: may be an audiobook',
    'no-author': () => 'no author found',
    'author-neighbours': () => 'author taken from the books beside it',
    'author-folder': () => `author is a folder's name: "${b.author}"`,
    title: () => `title says nothing: "${b.title}"`,
    stories: () => 'loose files grouped as short stories',
    leftover: () => 'one small file left over beside other books',
    kin: () => 'counted as a book only because the folders beside it are'
  }
  return (b.unsure || []).filter(k => words[k]).map(k => words[k]())
}

// A list view's state from the route query: unknown values fall back to the first option.
export function listState (view, query = {}) {
  const tabs = TABS[view] || ['all']
  const sorts = VIEW_SORTS[view] || ['title']
  return {
    tabs,
    sorts,
    tab: tabs.includes(query.f) ? query.f : tabs[0],
    sort: sorts.includes(query.sort) ? query.sort : sorts[0]
  }
}
