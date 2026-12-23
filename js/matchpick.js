// Picking a match by hand: when a lookup found the wrong work, or none, the user picks one from a site's list.
// The pick is the site's own id of that work, kept on the file's override beside `use` (library.js setPick),
// kind first: "movie:tt0012345" (Cinemeta), "show:tm123" (TVmaze) or "show:tt0012345" (Cinemeta), "album:123"
// (Apple's collection id), "book:OL123W" (an Open Library work). A picked item is asked about by that id,
// never by its name again (mediainfo.js, bookinfo.js), so "look up again" cannot undo it; only "back to automatic"
// does. Pure: the words and the order of the sheet (app.js draws it).
import { slug } from './naming.js'

/** Any pick as an override may hold one (library.js keeps it); each kind checks its own (validPick). */
export const PICK_ANY = /^(?:movie|show|album|book):[A-Za-z0-9]{1,24}$/
const FORMATS = {
  movie: /^movie:tt\d{7,10}$/,
  show: /^show:(?:tm\d{1,9}|tt\d{7,10})$/,
  album: /^album:\d{1,12}$/,
  book: /^book:OL\d{1,12}W$/
}
/** Is s a pick of this kind? A film's pick is never a show's. */
export const validPick = (kind, s) => typeof s === 'string' && !!FORMATS[kind]?.test(s)
/** Is s a pick of any kind, each checked as its own. */
export const anyPick = s => typeof s === 'string' && validPick(s.slice(0, s.indexOf(':')), s)
/** The site a pick names: 'cinemeta' | 'tvmaze' | 'apple' | 'openlibrary', or null. */
export function pickSite (pick) {
  if (!anyPick(pick)) return null
  if (pick.startsWith('album:')) return 'apple'
  if (pick.startsWith('book:')) return 'openlibrary'
  return pick.startsWith('show:tm') ? 'tvmaze' : 'cinemeta'
}
/** The site's own id: "tt0012345", "123" (TVmaze's, Apple's), "OL123W"; '' for anything that is no pick. */
export const pickId = pick => !anyPick(pick) ? '' : pick.startsWith('show:tm') ? pick.slice(7) : pick.slice(pick.indexOf(':') + 1)

export const SITE_NAMES = { cinemeta: 'Cinemeta', tvmaze: 'TVmaze', apple: 'Apple', openlibrary: 'Open Library' }
const FIRST_SITE = { movie: 'cinemeta', show: 'tvmaze', album: 'apple', book: 'openlibrary' }

/**
 * Whether an item's page offers the picker. on: lookups are turned on; online: the network is there; here: the
 * item has a file in this library; scope: a linked library is the scope. -> null (offered) | 'off' | 'linked'
 * (neither offered) | 'offline' (the sheet opens, but cannot search)
 */
export function pickerGate ({ on, online, here, scope }) {
  if (!on) return 'off'
  if (scope || !here) return 'linked'
  return online ? null : 'offline'
}

// The catalog's words for a name nobody knows (catalog.js UNKNOWN_SHOW / UNKNOWN_ARTIST, books.js UNKNOWN_AUTHOR):
// a search never sends them
const PLACEHOLDERS = new Set(['Unknown show', 'Unknown artist', 'Unknown author'])
const known = v => typeof v === 'string' && !PLACEHOLDERS.has(v) ? v : ''
const okYear = v => Number.isInteger(v) && v >= 1870 && v <= 2999

/** The sheet's fields as it opens: what the item says of itself (a book's own author, not a looked-up one). */
export function pickerQuery (kind, item) {
  if (kind === 'album') return { artist: known(item?.artist), title: known(item?.title) }
  if (kind === 'book') return { title: known(item?.title), author: known(item?.ownFields ? item.ownFields.author : item?.author) }
  return { title: known(item?.title), year: okYear(item?.year) ? String(item.year) : '' }
}

export const QUERY_LIMITS = { title: 150, name: 100 }
const cap = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n).trim()
/** What the user typed, trimmed and capped; null when there is no name to search for. */
export function cleanQuery (kind, form) {
  const title = cap(form?.title, QUERY_LIMITS.title)
  if (!slug(title)) return null
  const out = { title }
  if (kind === 'album') { const a = cap(form?.artist, QUERY_LIMITS.name); if (a) out.artist = a }
  if (kind === 'book') { const a = cap(form?.author, QUERY_LIMITS.name); if (a) out.author = a }
  if (kind === 'movie' || kind === 'show') { const y = cap(form?.year, 6); if (/^\d{4}$/.test(y) && okYear(+y)) out.year = +y }
  return out
}

/** The answers in the order the sheet shows them: the current match first, then the year typed, a year either way, the site's own order. */
export function orderCandidates (list, { year, current } = {}) {
  const rank = c => c.pick === current ? 0 : !okYear(year) || !okYear(c.year) ? 3 : c.year === year ? 1 : Math.abs(c.year - year) === 1 ? 2 : 3
  return (list || []).map((c, n) => [c, n]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([c]) => c)
}

/**
 * Is this answer the work the item shows now? pick: the user's pick; else the record's id (the work a lookup found);
 * an older record without one by its title and year.
 */
export function isCurrent (cand, rec, pick) {
  if (!cand?.pick) return false
  if (pick) return cand.pick === pick
  if (!rec || rec.miss) return false
  if (rec.id) return cand.pick === rec.id
  return !!slug(rec.title) && slug(rec.title) === slug(cand.title) && (rec.year ?? null) === (cand.year ?? null)
}

export const PICK_TEXT = {
  heading: 'pick a match',
  search: 'search',
  reset: 'back to automatic',
  close: 'close',
  current: 'current',
  idle: 'Type a name to search.',
  asking: site => `Asking ${site}…`,
  found: (n, site) => `${n} found at ${site}.`,
  none: site => `Nothing found at ${site}. Try another name.`,
  failed: site => `${site} did not answer.`,
  busy: site => `${site} is busy. Try again in a minute.`,
  ready: site => `${site} may be asked again.`,
  offline: 'Offline. A match can be picked when the network is back.',
  off: 'Lookups are turned off.',
  on: 'Lookups are on again.',
  retry: 'try again',
  cinemeta: 'ask Cinemeta',
  matched: 'Matched.',
  matchedOwn: 'Matched. It still shows its own details.',
  automatic: 'Back to automatic.',
  sent: { movie: s => `Sent to ${s}: the name only. The year sorts the answers here.`, show: s => `Sent to ${s}: the name only. The year sorts the answers here.`, album: s => `Sent to ${s}: the artist and the album's name.`, book: s => `Sent to ${s}: the title and the author.` }
}
const FIELDS = {
  movie: [['title', 'name'], ['year', 'year']],
  show: [['title', 'name'], ['year', 'year']],
  album: [['artist', 'artist'], ['title', 'album']],
  book: [['title', 'title'], ['author', 'author']]
}

/**
 * The sheet. form: the fields as they stand (pickerQuery at first); phase: 'idle' | 'asking' | 'done' | 'error';
 * list: the answers (candidates); error: 'failed' | 'down' | 'busy' | 'off'; site: who answered (or is asked);
 * until: a busy site may be asked again then; offline: no network; on: lookups are turned on; rec: the item's record;
 * pick: its stored pick.
 * -> { heading, said, fields, search: { disabled }, status: { text, action: null | 'retry' | 'cinemeta' }, rows, note, reset }
 */
export function pickerModel ({ kind, item, form, phase = 'idle', list = [], error = null, site, until = 0, now = 0, offline = false, on = true, rec = null, pick = null }) {
  const name = SITE_NAMES[site] || SITE_NAMES[FIRST_SITE[kind]] || ''
  const said = kind === 'album' ? [item?.title, known(item?.artist), item?.year]
    : kind === 'book' ? [item?.title, known(item?.ownFields ? item.ownFields.author : item?.author)]
      : [known(item?.title), item?.year]
  const f = form || pickerQuery(kind, item)
  const fields = (FIELDS[kind] || []).map(([key, label]) => ({ key, label, value: String(f[key] ?? ''), numeric: key === 'year' }))
  const busy = error === 'busy' && until > now
  let text = ''; let action = null
  if (!on) text = PICK_TEXT.off
  else if (offline) text = PICK_TEXT.offline
  else if (phase === 'asking') text = PICK_TEXT.asking(name)
  else if (phase === 'error') {
    if (busy) text = PICK_TEXT.busy(name)
    else if (error === 'busy') { text = PICK_TEXT.ready(name); action = 'retry' } else if (error === 'off') { text = PICK_TEXT.on; action = 'retry' } else { text = PICK_TEXT.failed(name); action = 'retry' }
  } else if (phase === 'done') {
    text = list.length ? PICK_TEXT.found(list.length, name) : PICK_TEXT.none(name)
    // a show TVmaze answered: Cinemeta may know another one of that name
    if (kind === 'show' && site === 'tvmaze') action = 'cinemeta'
  } else if (!cleanQuery(kind, f)) text = PICK_TEXT.idle
  const year = kind === 'movie' || kind === 'show' ? cleanQuery(kind, f)?.year : undefined
  const current = list.find(c => isCurrent(c, rec, validPick(kind, pick) ? pick : null))?.pick
  const rows = orderCandidates(list, { year, current }).map(c => ({
    pick: c.pick,
    title: c.title,
    sub: [c.when || c.year, c.line].filter(Boolean).join(' · '),
    art: c.art,
    current: c.pick === current
  }))
  return {
    heading: PICK_TEXT.heading,
    said: said.filter(Boolean).join(' · '),
    fields,
    search: { disabled: !on || offline || phase === 'asking' || busy },
    status: { text, action },
    rows,
    note: (PICK_TEXT.sent[kind] || PICK_TEXT.sent.movie)(name),
    reset: validPick(kind, pick)
  }
}

/** What a pick says it did. use: the item's stored choice of source ('own' still shows its own). */
export const pickToast = ({ use } = {}) => use === 'own' ? PICK_TEXT.matchedOwn : PICK_TEXT.matched
