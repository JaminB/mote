// Text for the catalog screens: metadata lines, episode and season labels, list state from the
// route query. Pure, so the wording is tested and app.js only builds DOM around it.
import { fmtDuration, fmtRemaining, plural } from './format.js'
import { onDeck, SORTS } from './shelves.js'
import { slug } from './naming.js'
import { UNKNOWN_AUTHOR } from './books.js'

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

// Tile subtitle: "2024 · 2160p", or "2 versions"
export function movieTileLine (mv) {
  if (mv.versions.length > 1) return join([mv.year, plural(mv.versions.length, 'version')])
  return join([mv.year, mv.versions[0]?.resolution])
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

export function seasonLabel (show, n) {
  if (show.absolute) return 'episodes'
  if (show.dated) return String(n)
  return n === 0 ? 'specials' : 'season ' + n
}

// "3 seasons · 24 episodes"; specials are not a season
export function showLine (show) {
  const seasons = show.seasons.filter(s => s.n !== 0).length
  return join([show.year, !show.absolute && !show.dated && seasons && plural(seasons, 'season'), plural(show.counts.episodes, 'episode')])
}

// The season a show opens on: the one holding the episode to watch next, else the first.
export function defaultSeason (show) {
  const next = onDeck({ movies: [], shows: [show] }, 0)[0] // now = 0: no age cut-off here
  return next ? next.item.season : show.seasons[0]?.n
}

// Continue subtitle: "S02 E07 · 23 min left", "next up · S02 E08" or "4h 2m left"
export function deckLine (x) {
  if (x.kind === 'movie') return fmtRemaining(x.t, x.d) || 'in progress'
  if (x.kind === 'book' && x.next) return 'next up · book ' + x.item.seriesIndex
  if (x.kind === 'book') return x.left ? fmtDuration(x.left) + ' left' : heardPct(x.item) || 'in progress'
  if (x.next) return 'next up · ' + episodeCode(x.item)
  return join([episodeCode(x.item), fmtRemaining(x.t, x.d)])
}

// "Artist · 1997 · 11 tracks · 43 min"
export function albumLine (al) {
  return join([al.artist, al.year, plural(al.tracks.length, 'track'), fmtDuration(al.dur)])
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

// Tile subtitle: the author, and how far the listener is
export function bookTileLine (b) {
  return join([knownAuthor(b) || b.series, b.progress.finished ? 'finished' : heardPct(b)])
}
const heardPct = b => b.progress.started && !b.progress.finished && b.progress.done >= 0.01 ? Math.min(99, Math.round(b.progress.done * 100)) + '%' : ''

// "43% · 4h 2m left"; empty before the book is started
export function heardLine (b) {
  const p = b.progress
  if (!p.started) return ''
  if (p.finished) return 'finished'
  return join([heardPct(b), p.left ? fmtDuration(p.left) + ' left' : '']) || 'started'
}

// A recording among a book's several: "read by Karen Savage · 15h 42m · MP3"
export const recordingLine = v => join([v.narrator && 'read by ' + v.narrator, fmtDuration(v.dur), v.ext])

// What the player says under the title: whose track, from what album; whose book, which one
export const playingLine = m => join(m.type === 'chapter' ? [m.author, m.book] : [m.artist, m.album])

// A track's own artist is shown only when it is not the album's.
export const trackArtist = (t, al) => t.artist && slug(t.artist) !== slug(al.artist) ? t.artist : ''

// "en", "en forced", "es sdh", "unknown"
export const subLabel = s => [s.lang || 'unknown', s.forced && 'forced', s.sdh && 'sdh'].filter(Boolean).join(' ')

const TABS = {
  movies: ['all', 'unwatched', 'collections', 'other'],
  shows: ['all', 'unwatched'],
  music: ['artists', 'albums'],
  audiobooks: ['all', 'authors', 'series', 'unfinished', 'look']
}
const VIEW_SORTS = {
  movies: SORTS,
  shows: ['title', 'added', 'played'],
  music: ['title', 'year', 'added'],
  audiobooks: ['title', 'added', 'played', 'year']
}
export const SORT_LABEL = { title: 'title', year: 'year', added: 'date added', played: 'last played' }

// A list view's state from the route query: unknown values fall back to the first option.
/** Why a book may be filed wrongly, one phrase per reason (books.js UNSURE), in that order. */
export function unsureWords (b) {
  const words = {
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
