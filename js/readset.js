// What a reader chose and what is reckoned from a place: the type and the paper, the foot line, the reading speed, the list of
// contents, the way back after a jump and the screen that stays awake. Pure; readpanels.js and reader.js draw.

/* ------------------------------------------------------------- the choices */

/** The eight sizes of the letters in px. */
export const SIZES = [15, 17, 18, 20, 22, 24, 27, 30]
const SERIF = '"Sitka Text","Iowan Old Style",Charter,"Palatino Linotype",Georgia,"Noto Serif",serif'
/** letters -> the stack of fonts the device has (nothing is fetched), the room between letters, and how wide a letter is in em. */
export const LETTERS = {
  serif: { face: SERIF, track: 'normal', wide: 0.47 },
  sans: { face: '"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue",Roboto,"Noto Sans",sans-serif', track: 'normal', wide: 0.5 },
  clear: { face: 'Verdana,Tahoma,"Noto Sans","DejaVu Sans",sans-serif', track: '.03em', wide: 0.57 },
  own: { face: SERIF, track: 'normal', wide: 0.47 } // the fonts in the book, offered only where it has some; this where they name none
}
/** The four papers, as the frame takes them (bookframe.js look); style.css .reader[data-paper] has the same for what is around it. */
export const PAPERS = {
  paper: { bg: '#f7f5ef', text: '#1e1d1a', dim: '#63615a', line: '#dcd8cc', accent: '#0f766e', plate: 'transparent', chosen: '#dcebe6' },
  sepia: { bg: '#f0e6cf', text: '#3b2f20', dim: '#6a5c48', line: '#d8caaa', accent: '#0e6b64', plate: 'transparent', chosen: '#d9dcc2' },
  dark: { bg: '#0d0f10', text: '#d3d8da', dim: '#8f999e', line: '#2a3034', accent: '#2dd4bf', plate: '#f4f2ec', chosen: '#12302d' },
  black: { bg: '#000', text: '#b4babd', dim: '#7b858a', line: '#1d2225', accent: '#2dd4bf', plate: '#f4f2ec', chosen: '#0b2422' }
}
export const FOOTS = ['chapter', 'book', 'page', 'pct', 'none']

// key -> the values it may hold, the first being Mote's own choice. size and even: null is "by the window"
const VALUES = {
  size: [null, 0, 1, 2, 3, 4, 5, 6, 7],
  letters: ['serif', 'sans', 'clear', 'own'],
  paper: ['dark', 'paper', 'sepia', 'black'],
  lines: ['normal', 'close', 'open'],
  margins: ['normal', 'narrow', 'wide'],
  cols: ['two', 'one'],
  turn: ['pages', 'long'],
  even: [null, true, false],
  foot: FOOTS,
  slide: [true, false],
  forward: [false, true],
  awake: [true, false],
  form: [true, false],
  other: [true, false]
}
/** What the panel **type** holds: **back to Mote's choice** returns these. */
export const TYPE_KEYS = ['size', 'letters', 'paper', 'lines', 'margins', 'cols', 'turn', 'even']
const packed = v => v === true ? '1' : v === false ? '0' : String(v)

export const defaults = () => Object.fromEntries(Object.entries(VALUES).map(([k, v]) => [k, v[0]]))

/** The stored setting, one short string -> all choices. Anything it does not know is Mote's own choice. */
export function readSettings (stored) {
  const out = defaults()
  if (typeof stored !== 'string' || stored.length > 200) return out
  for (const part of stored.split(';')) {
    const [k, v] = part.split('=')
    if (!Object.hasOwn(VALUES, k)) continue
    const got = VALUES[k].find(x => x !== null && packed(x) === v)
    if (got !== undefined) out[k] = got
  }
  return out
}

/** All choices -> the stored string: only what differs from Mote's own. */
export const packSettings = set => Object.entries(VALUES).filter(([k, v]) => set[k] !== v[0] && v.includes(set[k])).map(([k]) => `${k}=${packed(set[k])}`).join(';')

/** The settings with the panel's own put back. */
export const motesChoice = set => ({ ...set, ...Object.fromEntries(TYPE_KEYS.map(k => [k, VALUES[k][0]])) })

/**
 * The books that are shown in their own layout, as one short string of this browser's: the first 6 digits of the torrent's id
 * and the file's number each, the newest first, as many as fit a stored choice (16 or more).
 */
const layName = (hash, idx) => hash.slice(0, 6) + '.' + idx.toString(36)
const layList = s => typeof s === 'string' ? s.split(' ').filter(x => /^[0-9a-f]{6}\.[0-9a-z]{1,5}$/.test(x)) : []
export const hasOwnLayout = (stored, hash, idx) => layList(stored).includes(layName(hash, idx))
export function keepOwnLayout (stored, hash, idx, on) {
  const list = layList(stored).filter(x => x !== layName(hash, idx))
  if (on) list.unshift(layName(hash, idx))
  while (list.join(' ').length > 200) list.pop()
  return list.join(' ')
}

/** One step of size up (1) or down (-1) from the size on the screen, held inside the eight. */
export const stepSize = (px, by) => Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(px) + by))

/* ------------------------------------------------------------- even edges */

/** Is the column wide enough that even edges tear no gaps: about 45 letters. */
export const roomForEven = (shape, letters = 'serif') => shape.column / (shape.size * LETTERS[letters].wide) >= 45

/**
 * Both edges straight? Only where the browser breaks words in the book's language; then as chosen, else where there is room.
 * -> { on, can, why }: why is said under the switch when it cannot be turned on.
 */
export function evenRule (shape, { lang, breaks, language = '', letters = 'serif', chosen = null }) {
  const why = !lang
    ? 'This book does not say its language, so words cannot be broken, and the right edge stays ragged.'
    : breaks ? '' : `This browser cannot break ${language || 'this book\u2019s'} words at the end of a line, so the right edge stays ragged.`
  return { can: !why, why, on: !why && (chosen ?? roomForEven(shape, letters)) }
}

/* ------------------------------------------------------------- time and the foot line */

export const SPEED = { start: 250, turns: 10, least: 5000, most: 300000, chars: 6 } // words a minute; ms; characters a word

/**
 * How fast this person reads, one number: a running middle value over the pages turned. stored: words a minute kept before,
 * 0 for none. save(n): keeps it. Until ten turns were seen it is 250 words a minute, and times are "about".
 */
export function createSpeed ({ stored = 0, save = () => {} } = {}) {
  let speed = Number.isFinite(stored) && stored >= 30 && stored <= 2000 ? stored : 0
  const seen = []
  return {
    /** A page of `chars` characters was read in `ms`. */
    turn (chars, ms) {
      if (!(chars > 0) || !(ms >= SPEED.least) || !(ms <= SPEED.most)) return
      const wpm = Math.max(30, Math.min(2000, chars / SPEED.chars / (ms / 60000)))
      if (!speed) {
        seen.push(wpm)
        if (seen.length < SPEED.turns) return
        const s = [...seen].sort((a, b) => a - b)
        speed = (s[4] + s[5]) / 2
      } else speed += Math.sign(wpm - speed) * Math.min(Math.abs(wpm - speed), speed * 0.04)
      save(Math.round(speed))
    },
    get wpm () { return Math.round(speed) || SPEED.start },
    get sure () { return speed > 0 }
  }
}

export const minutesFor = (chars, wpm) => Math.max(0, chars) / (wpm * SPEED.chars)
/** 'under 1 min', '6 min', '4 h 10 min'. */
export function timeWords (minutes) {
  if (minutes < 1) return 'under 1 min'
  const m = Math.round(minutes)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** The label of the printed page a place is on, of [[label, c]], or null. */
export function printPage (pages, c) {
  let now = null
  for (const p of pages ?? []) if (p[0] && p[1] <= c && (!now || p[1] >= now[1])) now = p
  return now?.[0] ?? null
}

/** The first of `starts` after c, or the end n: where the chapter at c ends. */
export const chapterEnd = (starts, n, c) => starts.reduce((end, s) => s > c && s < end ? s : end, n)

/** One form of the foot line. s: { chapterLeft, bookLeft (characters), page, pct, wpm, sure }; '' when it has nothing to say. */
export function footWords (form, s) {
  const left = (chars, what) => {
    if (chars == null) return ''
    const time = timeWords(minutesFor(chars, s.wpm))
    return `${s.sure || time.startsWith('under') ? '' : 'about '}${time} left in the ${what}`
  }
  switch (form) {
    case 'chapter': return left(s.chapterLeft, 'chapter')
    case 'book': return left(s.bookLeft, 'book')
    case 'page': return s.page == null ? '' : `page ${s.page} of the print`
    case 'pct': return s.pct == null ? '' : s.pct + ' %'
    default: return ''
  }
}
/** The form after this one; the printed page only for a book that has them. */
export function nextFoot (form, hasPages) {
  const list = FOOTS.filter(f => f !== 'page' || hasPages)
  const at = list.indexOf(form === 'page' && !hasPages ? 'chapter' : form)
  return list[(at + 1) % list.length]
}

/* ------------------------------------------------------------- contents */

/**
 * The rows of **contents**. toc: [[depth, title, c]] of the counted book; n: its characters; place: where the reader is, or
 * null. -> [{ title, depth, c, here, note }]: note is the chapter's reading time, or how much is left of the one being read.
 */
export function contentsRows (toc, n, place, wpm) {
  let here = -1
  if (place != null) toc.forEach((e, i) => { if (e[2] <= place && (here < 0 || e[2] >= toc[here][2])) here = i })
  const starts = toc.map(e => e[2])
  return toc.map(([depth, title, c], i) => {
    // a part ends where the next part begins, not at its first chapter
    let end = n
    for (let k = i + 1; k < toc.length; k++) if (toc[k][0] <= depth && toc[k][2] > c) { end = toc[k][2]; break }
    const note = i === here
      ? `you are here \u00b7 ${timeWords(minutesFor(chapterEnd(starts, n, place) - place, wpm))} left`
      : end > c ? timeWords(minutesFor(end - c, wpm)) : ''
    return { title, depth, c, here: i === here, note }
  })
}

/** Where the ticks of the line stand: every chapter, or only the top level when there are very many. -> shares of the book, 0 to 1. */
export function tickShares (toc, n) {
  if (!(n > 0)) return []
  const list = toc.length <= 200 ? toc : toc.filter(e => !e[0]).slice(0, 200)
  return [...new Set(list.map(e => e[2]))].filter(c => c > 0 && c < n).map(c => c / n)
}

/* ------------------------------------------------------------- the way back */

export const BACK = { held: 8, turns: 3 }
/**
 * The places jumps left, the newest first. The offer to go back stands until it is pressed or three pages were turned from the
 * new place. stored: the places kept in the book's document; offer: whether the newest of them is offered at once.
 */
export function createBack () {
  let list = []
  let turns = 0
  let offered = false
  const put = c => { list = [c, ...list.filter(x => x !== c)].slice(0, BACK.held) }
  return {
    seed (stored, offer) { for (const c of [...stored].reverse()) put(c); offered = offer && list.length > 0; turns = 0 },
    jumped (from) { put(from); turns = 0; offered = true },
    turned () { if (offered && ++turns >= BACK.turns) offered = false },
    /** The place to go back to, which leaves the list; null when there is none. */
    take () { offered = false; return list.shift() ?? null },
    get offer () { return offered ? list[0] ?? null : null },
    get list () { return [...list] }
  }
}
/**
 * Is the way back of the book's document offered when it is opened? Only when no page was turned since that jump: j: [c, at],
 * pos: [c, n, at] of this browser, both in seconds; c: where the book opened.
 */
export const offerStored = (j, pos, c) => !!j && !!pos && pos[2] - j[1] <= 25 && j[0] !== c

/* ------------------------------------------------------------- the screen stays awake */

export const AWAKE_FOR = 10 * 60000
/**
 * Holds the screen awake for ten minutes after the last turn. request(): a promise of a lock with release(), where the browser
 * can; without one nothing happens. poke(): a page was turned. look(): the page is seen again (the browser let the lock go).
 */
export function createAwake ({ request, timers = globalThis, on = () => true } = {}) {
  let lock = null
  let asking = false
  let until = null
  const drop = () => { const was = lock; lock = null; was?.release?.()?.catch?.(() => {}) }
  function stop () { timers.clearTimeout(until); until = null; drop() }
  async function hold () {
    if (!request || asking || (lock && !lock.released) || until == null) return
    asking = true
    let got = null
    try { got = await request() } catch { /* not allowed, or the battery is low */ }
    asking = false
    if (until == null) got?.release?.()?.catch?.(() => {}); else lock = got
  }
  return {
    poke () {
      if (!on()) return stop()
      if (!request) return
      timers.clearTimeout(until)
      until = timers.setTimeout(() => { until = null; drop() }, AWAKE_FOR)
      hold()
    },
    look: () => { hold() },
    stop
  }
}

/* ------------------------------------------------------------- words of the settings */

export const SETTINGS_TEXT = {
  title: 'reading',
  foot: 'at the foot of the page',
  footNote: 'A press on the line in the reader changes it too.',
  footForms: { chapter: 'time left in the chapter', book: 'time left in the book', page: 'page of the print', pct: 'how far (%)', none: 'nothing' },
  slide: 'pages slide when they turn',
  slideNote: 'Off: the next page is simply there. It is off while your device asks for less motion.',
  forward: 'a press on either side turns forward',
  forwardNote: 'For reading with one hand. Going back is then a swipe, or the left arrow.',
  awake: 'keep the screen awake while a book is open',
  awakeNote: 'For ten minutes after the last page you turned.',
  form: 'offer the place from the other form',
  formNote: 'When you read a book you also listen to. Mote offers; it never moves you by itself.',
  other: 'offer a newer place from another device',
  otherNote: 'In the reader, once for each place. Nothing moves by itself.',
  under: 'Size, letters, paper, spacing and margins are chosen in the reader, under type, and are kept on this device only. Your place and your marks in a book belong to your library. Nothing about what or how you read is sent anywhere.',
  layout: 'the book\u2019s own layout',
  own: 'book\u2019s own',
  hides: 'This book\u2019s own layout hides its words, so Mote shows them in its own.',
  kept: 'Kept on this device, for every book; the layout for this book alone.',
  motes: 'back to Mote\u2019s choice'
}
