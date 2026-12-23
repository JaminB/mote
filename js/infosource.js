// Where a film's, show's, album's or book's details come from, and the words the page says about it: whether it
// still lacks what a lookup could give (and so offers "look up again"), and the choice between what the item
// brings itself (its files, tags, a source's metadata) and what was looked up (mediainfo.js, bookinfo.js).
// Pure: app.js draws what these return.
//
// The choice is stored per file as `use` on its override (library.js setSource): 'own' or 'looked'. Without
// one, an album and a book show their own first; a film and a show their own picture only when it is known to be
// a cover (catalog.js pictureOf), else the poster; text is their own first, gaps filled from the lookup.
import { slug } from './naming.js'
import { UNKNOWN_SHOW, UNKNOWN_ARTIST, VARIOUS } from './catalog.js'
import { validPick, pickSite, SITE_NAMES } from './matchpick.js'

/** Who is asked about each kind (the first host asked; a show may also ask Cinemeta). */
export const HOSTS = { movie: 'Cinemeta', show: 'TVmaze', album: 'Apple', book: 'Open Library' }
const NEEDS = new Set(['miss', 'part', 'failed', 'idle', 'nopic'])
const USE = new Set(['own', 'looked'])

/**
 * Where an item stands with its lookup. rec: the record for its current question (a miss included), or null;
 * pending: in the queue; tried: asked this visit without a record (it failed); wants: the lookup would ask about it
 * (it has a name to ask); complete: it brings all a lookup could give it, so it is not asked unless the user says;
 * ownPic: it has a picture of its own.
 * -> 'none' (nothing to ask) | 'own' (complete, not asked) | 'queued' | 'miss' (nobody knew it) | 'part' (found, the picture did not arrive) |
 *    'found' | 'nopic' (found, and neither side has a picture) | 'failed' (could not be asked) | 'idle' (not asked yet)
 */
export function lookupState ({ rec = null, pending = false, tried = false, wants = true, complete = false, ownPic = false } = {}) {
  if (!wants) return 'none'
  if (pending) return 'queued'
  if (complete && !rec && !tried) return 'own'
  if (rec?.miss) return 'miss'
  if (rec?.part) return 'part'
  if (rec) return rec.th || rec.poster || ownPic ? 'found' : 'nopic'
  return tried ? 'failed' : 'idle'
}
/** Does an item in this state lack what a lookup could give it ("no details")? */
export const needsInfo = state => NEEDS.has(state)

// Why an item is not asked about: it needs a name ('name') or, a compilation, its year ('year'); null when it has
// all a lookup could give it.
function whyNone (kind, item) {
  if (!slug(item?.title)) return 'name'
  if (kind === 'show' && item.title === UNKNOWN_SHOW) return 'name'
  if (kind === 'album') {
    if (!slug(item.artist) || item.artist === UNKNOWN_ARTIST) return 'name'
    if (item.artist === VARIOUS && !item.year) return 'year'
  }
  return null
}

const filled = v => v != null && String(v).trim() !== ''
const differ = (a, b) => filled(a) && filled(b) && slug(String(a)) !== slug(String(b))
// What the item says of itself, beside what was looked up: [own, looked] pairs
function pairs (kind, item) {
  const i = item.info || {}
  if (kind === 'book') return [[item.ownFields?.year, i.year], [item.ownFields?.author, i.author], [item.about?.summary, i.summary]]
  const genre = kind === 'movie' ? (item.about?.genres || []).join(', ') : kind === 'album' ? item.genre : ''
  return [[item.year, i.year], [genre, i.genre], [item.about?.summary, i.summary]]
}

/**
 * The choice between the item's own details and the looked-up ones, offered only when there is one to make: both
 * have a picture (one found but not fetched yet counts), or they say a different year, genre, author or summary. -> null | { now, chosen }
 * now: which side is shown first ('own' | 'looked'); chosen: the user's choice, or null (the default).
 */
export function sourceChoice (kind, item) {
  if (!item?.info) return null
  const pic = item.pic || {}
  // a picture found but not fetched (an album's or a book's, found while it had its own) counts: choosing it fetches it
  const both = !!(pic.own && (pic.looked || item.info.art || item.info.cover))
  if (!both && !pairs(kind, item).some(([a, b]) => differ(a, b))) return null
  // a choice made is what it says, its picture fetched or not yet
  const now = USE.has(item.use) ? item.use : both && item.th !== pic.own ? 'looked' : 'own'
  return { now, chosen: item.use === 'own' || item.use === 'looked' ? item.use : null }
}

/**
 * The line an item's page shows under its credit: where its lookup stands, and the one thing to do about it.
 * on: lookups are turned on (off: nothing is said, nothing offered). credit: the words that credit a record shown
 * (mediainfo.js aboutItem), said for a found item. Its caller offers the line only where the picker may be (matchpick.js pickerGate).
 * -> null | { text, action: 'again' | 'edit' | null, label (the again button's words), toggle: null | { text, label, to },
 *    pick: null | { label, picked } }   pick: "pick a match", or for a work picked by hand "change" (and back to automatic)
 */
export function lookupModel (kind, item, state, { on = true, credit = '' } = {}) {
  if (!on || !item) return null
  const picked = validPick(kind, item.pick)
  // a picked work was asked of its own site
  const host = picked ? SITE_NAMES[pickSite(item.pick)] : HOSTS[kind] || ''
  if (picked && state === 'found') credit = `Picked by hand, from ${host}.`
  let text = ''; let action = null
  if (state === 'miss') { text = `Not found at ${host}.`; action = 'again' } else if (state === 'failed') { text = 'Could not be asked.'; action = 'again' } else if (state === 'idle') { text = 'Not looked up yet.'; action = 'again' } else if (state === 'part') { text = 'No picture came.'; action = 'again' } else if (state === 'nopic') { text = `Found at ${host}, without a picture.`; action = 'again' } else if (state === 'queued') text = 'Looking up…'
  else if (state === 'found') { text = credit || `Found at ${host}.`; action = 'again' } else if (state === 'own') { text = 'Has its own details.'; action = 'again' } else if (state === 'none') {
    const why = whyNone(kind, item)
    if (why === 'name') { text = 'Needs a name to be looked up.'; action = 'edit' } else if (why === 'year') { text = 'Needs a year to be looked up.'; action = 'edit' }
  }
  // complete and never asked, or asked for what it chose before anything was found: the choice is still offered. A
  // picked work is the choice of what is looked up: until something of it was found there is nothing to choose
  const found = state === 'found' || state === 'part' || state === 'nopic'
  const c = sourceChoice(kind, item) || (state === 'own' || (state !== 'none' && USE.has(item.use) && (!picked || found)) ? { now: item.use === 'looked' ? 'looked' : 'own' } : null)
  const toggle = c && (c.now === 'own'
    ? { text: 'Shows its own.', label: 'use looked up', to: 'looked' }
    : { text: 'Shows what was looked up.', label: 'use its own', to: 'own' })
  // offered whatever the state, but while it is being looked up
  const pick = state !== 'queued' && (text || toggle) ? { label: picked ? 'change' : 'pick a match', picked } : null
  if (!text && !toggle) return null
  const label = action !== 'again' ? undefined : state === 'own' || state === 'idle' ? 'look up' : 'look up again'
  return { text, action, label, toggle: toggle || null, pick }
}

const NOUN = { movies: ['film', 'films'], shows: ['show', 'shows'], music: ['album', 'albums'], audiobooks: ['book', 'books'] }
/** The quiet line on a list's first tab: "12 films have no details." */
export function missingLine (view, n) {
  const [one, many] = NOUN[view] || ['item', 'items']
  return n === 1 ? `1 ${one} has no details.` : `${n} ${many} have no details.`
}
/** The tab: "no details · 12". */
export const missingTab = n => n > 0 ? 'no details · ' + n : 'no details'
/** The heading's button: "look up all", or how many asked for again are still waiting. */
export const lookAllLabel = waiting => waiting > 0 ? `looking up · ${waiting} left` : 'look up all'

/** A row's words for its state in the "no details" list. */
export function stateWords (kind, state) {
  const host = HOSTS[kind] || ''
  return {
    miss: `not found at ${host}`,
    part: 'no picture came',
    failed: 'could not be asked',
    idle: 'not looked up yet',
    nopic: 'found without a picture',
    queued: 'looking up…'
  }[state] || ''
}

/** What a press said it did. -> words for a toast */
export function againToast ({ queued = 0, left = 0 } = {}) {
  if (!queued) return 'Already being looked up.'
  if (left > 0) return `Looking up ${queued}. ${left} more next time.`
  return queued === 1 ? 'Looking it up again.' : `Looking up ${queued}.`
}

/**
 * A book's summary as its page shows it: its own first (a source's), the looked-up one only to fill the gap, or the
 * other way round when the user chose what was looked up. -> { summary, looked } (looked: the shown one is the record's)
 */
export function bookSummary (b) {
  const own = b?.about?.summary || ''
  const looked = b?.info?.summary || ''
  const pick = b?.use === 'looked' ? looked || own : own || looked
  return { summary: pick, looked: !!pick && pick === looked && pick !== own }
}
