// The reader's decisions and every word it says: what stands on the screen while a book is on its way, why one cannot be read,
// what a press, a key, a swipe and the wheel do, and how the page is laid out. Pure; reader.js draws and bookframe.js measures.
import { fmtBytes, plural } from './format.js'
import { FORMATS } from './bookstart.js'
import { SIZES } from './readset.js'

/* ------------------------------------------------------------- the file's way here */

export const OPENING_AFTER = 600 // ms before "opening" is said at all
export const NOBODY_AFTER = 8 // seconds without a peer or a byte before it is said that nobody shares the book

/** '0.4 of 1.2 MB': both in the larger one's unit. */
export function ofBytes (have, size) {
  const [whole, unit] = fmtBytes(size).split(' ')
  const step = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[unit] ?? 1024 ** 4
  const n = Math.min(have, size) / step
  return `${n === 0 ? '0' : have >= size ? whole : Math.min(n, parseFloat(whole)).toFixed(/\.\d/.test(whole) ? 1 : 0)} of ${whole} ${unit}`
}

const nth = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th')

/**
 * What is said while the book is not all here. s: { have, size, from: the loader's words for who gives it ('from 3 peers'),
 * peers, waited (seconds), held: why Mote may not connect now (a sentence) or null, net: null, or how a file of a network
 * stands: { state: 'line' | 'stopped' | 'coming', place, retry } }.
 * -> { label, detail, foot, browse: **go on browsing** is offered, after: the words after it, warn, retry, part: 0 to 1 or null }
 */
export function wayWords (s) {
  const { have = 0, size = 0, peers = 0, waited = 0, from = null, held = null, net = null } = s
  const part = size > 0 ? Math.min(1, have / size) : null
  const out = (label, detail, foot, more) => ({ label, detail, foot, browse: true, after: '', warn: false, retry: false, part, ...more })
  const amount = size > 0 ? ofBytes(have, size) : ''
  if (held) return out('waiting', held, '', { warn: true })
  if (net?.state === 'line') {
    const place = Number.isInteger(net.place) && net.place >= 0 ? (net.place ? nth(net.place) + ' in line' : 'next') : 'in line'
    return out('waiting its turn', `${place} where this file comes from`, 'Mote keeps its turn while this is open.')
  }
  if (net?.state === 'stopped') return out('stopped', `${amount.replace(/^0 of/, '0 B of')} arrived · the place this file comes from ended it`, '', { warn: true, browse: false, retry: net.retry !== false })
  if (!net && !peers && !(have > 0 && waited < NOBODY_AFTER) && waited >= NOBODY_AFTER) {
    return out('waiting for peers', [amount, 'nobody shares this torrent right now'].filter(Boolean).join(' · '), 'Mote keeps trying while this is open.', { warn: true })
  }
  return out('fetching the book', [amount, !net && peers > 0 && (from || 'from ' + plural(peers, 'peer'))].filter(Boolean).join(' · '), 'It opens when all of it is here.', { after: ' and Mote tells you.' })
}

/** The reader's other words. */
export const READ_TEXT = {
  opening: 'opening',
  browse: 'go on browsing',
  again: 'Without the bridge, Mote fetches a book again each time the page was closed.',
  crashed: 'This book did not open last time.',
  memory: 'This browser’s storage did not open, so places in books are kept only until you close or reload Mote.',
  vertical: 'This book is set in vertical lines. Mote shows it in horizontal lines for now.',
  hint: 'Press a side to turn the page, the middle for everything else. The arrow keys and the space bar turn too. This is said once.',
  promise: 'Mote shows this book’s words and pictures. It runs no program inside a book and lets it load nothing from the internet.',
  missing: 'This chapter is not in the file, or it is damaged.',
  about: 'This book changed since you read it, so this is about where you were.'
}

/* ------------------------------------------------------------- what cannot be read */

const LOCKS = { adobe: 'Adobe’s lock', apple: 'Apple’s lock', lcp: 'a lock called LCP', other: 'a lock Mote does not know' }

const B = { file: { id: 'file', label: 'show the file' }, save: { id: 'save', label: 'save a copy' }, retry: { id: 'retry', label: 'try again' }, rest: { id: 'rest', label: 'read the rest', go: true }, so: { id: 'so', label: 'open it so', go: true } }

/**
 * Why a book is not shown -> { title, text, buttons: [{ id, label, go }] }; the first is the button, the others are links.
 * reason: 'format' | 'locked:…' | 'locked' | 'incomplete' | 'damaged' | 'not-epub' | 'not-text' | 'chapter' | 'fixed-layout' | 'too-large' | 'read'.
 */
export function cannotRead (reason, { ext = '', size = 0, have = 0, chapter = 0, letters = false } = {}) {
  const [what, by] = String(reason).split(':')
  const card = (title, text, ...buttons) => ({ title, text, buttons })
  switch (what) {
    case 'format': return card('Mote cannot read this kind of book yet.', `This is ${FORMATS[ext] ?? 'another kind of file'}. Mote reads EPUB, plain text and HTML. You can save a copy and open it with another program.`, B.save, B.file)
    case 'locked': return card('This book is locked by its seller.', `The file is protected with ${Object.hasOwn(LOCKS, by ?? '') ? LOCKS[by] : LOCKS.other}. Mote does not open locked books and does not unlock them. The program or device of the shop it came from can read it.`, B.file)
    case 'incomplete': return card('This file is not all here yet.', size > have && have > 0 ? `${fmtBytes(size - have)} of ${fmtBytes(size)} are missing.` : 'Some of it has not arrived.', B.retry, B.file)
    case 'chapter': return card('This file is not a whole book.', `Chapter ${chapter} is not in the file. The rest can be read.`, B.rest, B.file)
    case 'fixed-layout': return card('This book is made of fixed pages.', 'Its pages are laid out like pictures, and Mote cannot show them as they were drawn yet. It can show their words and pictures one after the other.', B.so, B.file)
    case 'too-large': return card('This book is too large to open here.', letters ? 'It holds more text than Mote can open. You can save a copy and open it with another program.' : `It has ${fmtBytes(size)}; Mote opens books up to 1 GB. You can save a copy and open it with another program.`, B.save, B.file)
    case 'not-text': return card('This file is not a book.', 'It is not text, whatever its name says, or it holds no words.', B.save, B.file)
    case 'not-epub': return card('This file is not a whole book.', 'It is not an EPUB inside, whatever its name says.', B.save, B.file)
    case 'damaged': return card('This file is not a whole book.', 'Its list of chapters is missing or damaged, so Mote cannot tell in which order the pages come. Another copy may be whole.', B.save, B.file)
    default: return card('This book could not be read just now.', 'The file did not answer. What you read before is kept.', B.retry, B.file)
  }
}

/** An error of openEpub or of reading -> cannotRead's reason. started: the first bytes are those of a zip. */
export const reasonOf = (err, started = true) => {
  const code = err?.name === 'AbortError' ? null : err?.code
  if (/^locked/.test(code ?? '')) return code
  if (code === 'damaged' && !started) return 'not-epub'
  return ['incomplete', 'damaged', 'too-large', 'not-text'].includes(code) ? code : code === 'missing' ? 'damaged' : 'read'
}

/** What was left out of a book, as sentences. left: bookclean.js noLeft(). */
export function leftWords (left) {
  const out = []
  const n = k => left[k].net + left[k].gone + left[k].here
  const was = (k, word) => `${plural(n(k), word)} in the book ${n(k) === 1 ? 'was' : 'were'} not run.`
  if (n('programs')) out.push(was('programs', 'program'))
  const pics = (k, why) => left.pictures[k] && `${plural(left.pictures[k], 'picture')} ${left.pictures[k] === 1 ? 'is' : 'are'} not shown: ${why(left.pictures[k] === 1)}.`
  out.push(pics('net', one => `the book wanted ${one ? 'it' : 'them'} from the internet`), pics('gone', one => `${one ? 'it is' : 'they are'} not in the file`), pics('here', one => `${one ? 'it is' : 'they are'} damaged or of a kind Mote does not show`))
  if (n('media')) out.push('Sound and video inside the book are not played.')
  if (n('forms')) out.push('Fields to fill in are not shown.')
  if (n('frames')) out.push('Other pages it wanted to show inside its own are left out.')
  return out.filter(Boolean)
}

/** The rows of **about this file**: [{ name, text, note }]. */
export function aboutRows ({ file, size, version, format, torrent, details, language, left }) {
  const self = [details.title, details.authors.join(', '), language, details.year].filter(Boolean).join(' · ')
  return [
    { name: 'file', text: [file, fmtBytes(size), format ?? 'EPUB ' + version].join(' · '), note: torrent ? `from the torrent “${torrent}”` : '' },
    { name: 'says of itself', text: self || 'nothing', note: '' },
    { name: 'what Mote did', text: READ_TEXT.promise, note: left ? leftWords(left).join(' ') : 'Mote is still looking through the book for what it left out.' }
  ]
}

/* ------------------------------------------------------------- turning */

/** A press at x in a window of that width: the sides turn, the middle has the controls. */
export function pressAt (x, width, rtl = false, forward = false) {
  const side = x < width / 3 ? -1 : x >= width * 2 / 3 ? 1 : 0
  return !side ? 'controls' : forward || (side > 0) !== rtl ? 'next' : 'prev'
}

/** A finger that moved: a turn when it went sideways, far or fast enough; null for anything else. */
export function swipeTurn ({ dx, dy, ms }, rtl = false) {
  if (Math.abs(dx) < Math.abs(dy) * 1.5 || Math.abs(dx) < (ms < 300 ? 30 : 60)) return null
  return (dx < 0) !== rtl ? 'next' : 'prev'
}

/**
 * One turn for each notch of a mouse's wheel, and one for each gesture on a touchpad, whose events go on long after the
 * fingers left. -> a function of { dx, dy, mode } giving 'next', 'prev' or null.
 */
export function createWheel ({ now = Date.now, rest = 180, far = 24 } = {}) {
  let last = -Infinity; let sum = 0; let spent = false; let notches = false
  return ({ dx = 0, dy = 0, mode = 0 }) => {
    const side = Math.abs(dx) > Math.abs(dy)
    const d = side ? dx : dy
    const t = now()
    if (!d) return null
    if (t - last > rest) { sum = 0; spent = false; notches = !side && (mode !== 0 || Math.abs(d) >= 80) }
    last = t
    if (!notches) {
      if (spent) return null
      sum += d
      if (Math.abs(sum) < far) return null
      spent = true
    }
    return (notches ? d : sum) > 0 ? 'next' : 'prev'
  }
}

/**
 * What a key or a remote's button does. act: keys.js and pad-tv.js name them; s: { rtl, card: a card is open, controls: they are
 * shown, walking: the focus is in them, brought there by `up`, hint }.
 * -> 'next' | 'prev' | 'chapter-next' | 'chapter-prev' | 'show' | 'walk' (show them and go into them) | 'hide' | 'step:1' |
 *    'step:-1' | 'click' | 'shut-card' | 'close' | null
 */
export function readerDoes (act, { rtl = false, card = false, controls = false, walking = false } = {}) {
  if (act === 'escape') return card ? 'shut-card' : controls ? 'hide' : 'close'
  const side = { left: -1, right: 1, 'far-left': -1, 'far-right': 1 }[act]
  if (walking || card) {
    if (side && !act.startsWith('far')) return 'step:' + side
    if (act === 'ok') return 'click'
    if (card) return act === 'up' ? 'step:-1' : act === 'down' ? 'step:1' : null
  }
  if (side) return (act.startsWith('far') ? 'chapter-' : '') + ((side > 0) !== rtl ? 'next' : 'prev')
  return { next: 'next', prev: 'prev', up: 'walk', down: controls ? 'hide' : null, ok: controls ? 'hide' : 'show', controls: controls ? 'hide' : 'show' }[act] ?? null
}

export const EDGE = 80 // px from the top or the foot in which a resting mouse brings the controls
export const AWAY = 5000 // ms after the mouse left them until they go

/** 'Chapter 12, 41 %', for a screen reader after a turn. */
export const placeSaid = (chapter, pct) => [chapter, pct == null ? null : pct + ' %'].filter(Boolean).join(', ')

/* ------------------------------------------------------------- the page */

/** Languages that are written from right to left. */
const RTL = /^(?:ar|arc|ckb|dv|fa|he|iw|ku-arab|ps|sd|syr|ug|ur|yi)(?:-|$)/i
const UPRIGHT = /^(?:ja|zh|ko)(?:-|$)/i
/** Do the pages go from right to left? A book set in vertical lines does so too, but is shown in horizontal ones. */
export const fromRight = ({ rtl, language }) => RTL.test(language) || (rtl && !UPRIGHT.test(language))
export const isVertical = ({ rtl, language }) => rtl && UPRIGHT.test(language)
/** The book's language as a tag the browser takes, '' when it is none. */
export const langTag = s => /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(s ?? '') ? s : ''

/**
 * The window in px and the choices (readset.js) -> the page: letters, lines, margins and columns. All in whole px, so that
 * pages do not drift. two: this window has room for two columns.
 */
export function pageShape ({ width, height }, set = {}) {
  const wide = width >= 1800
  const small = width <= 860
  const size = SIZES[set.size ?? (wide ? 6 : small ? 2 : 3)]
  const lead = set.lines === 'close' ? 1.35 : set.lines === 'open' ? 1.75 : small ? 1.5 : 1.55
  const low = height < 480
  const top = low ? 52 : wide ? 96 : small ? 64 : 72 // room for the bar of the controls (style.css .rbar.t)
  const foot = low ? 36 : wide ? 88 : small ? 48 : 64
  const margins = ['narrow', 'wide'].includes(set.margins) ? set.margins : 'normal'
  const side = Math.round((small ? 26 : width < 1100 ? 72 : 48) * { narrow: 0.5, normal: 1, wide: 2 }[margins])
  const two = width >= 1100 && width > height
  const cols = two && set.cols !== 'one' && set.turn !== 'long' ? 2 : 1
  const gap = Math.round(4 * size)
  const room = Math.max(80, Math.floor(width - 2 * side))
  const most = { narrow: [36, 32], normal: [33, 29], wide: [26, 24] }[margins]
  const column = Math.floor(cols === 2 ? Math.min(most[1] * size, (room - gap) / 2) : Math.min(most[0] * size, room))
  const whole = cols * column + (cols - 1) * gap
  return { size, lead, top, foot, cols, two, gap, column, width: whole, left: Math.floor((width - whole) / 2), high: Math.max(80, Math.floor(height - top - foot)) }
}

/* ------------------------------------------------------------- at the foot, once */

/** What is said when the book opened at a place of other browsers, or of another copy. */
export const fromOther = chapter => `This device had no place in this book, so it opened where another device was${chapter ? ': ' + chapter : ''}.`
export const fromCopy = ({ place, marks }) => 'You have read these words before, in another copy of this book: ' + [place && 'a place', marks && plural(marks, 'mark')].filter(Boolean).join(' and ') + '.'
