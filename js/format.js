// Display formatting for sizes, speeds, times and counts. Pure: no DOM, so it is unit-tested.

const valid = n => typeof n === 'number' && isFinite(n) && n > 0

export function fmtBytes (n) {
  if (!valid(n)) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.max(0, Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024))))
  const v = n / 1024 ** i
  return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i]
}

export const fmtSpeed = n => fmtBytes(n) + '/s'

// Player clock: 0:07, 4:05, 1:02:10.
export function fmtTime (s) {
  if (!isFinite(s) || s < 0) return '0:00'
  s = Math.floor(s)
  const hh = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60); const ss = s % 60
  return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0')
}

// Running time for metadata lines: "42 min", "2h 46m", "2h". Empty when unknown.
export function fmtDuration (s) {
  if (!valid(s)) return ''
  const total = Math.max(1, Math.round(s / 60))
  if (total < 60) return total + ' min'
  const hh = Math.floor(total / 60); const mm = total % 60
  return mm ? `${hh}h ${mm}m` : `${hh}h`
}

// As fmtDuration, "~5 min" when some of it was worked out from file sizes (catalog.js lengthOf)
export const fmtLength = (s, est) => { const d = fmtDuration(s); return d && est ? '~' + d : d }

// "23 min left" for a playhead t in a file of length d. Empty when either is unknown.
export function fmtRemaining (t, d) {
  if (!valid(d) || !isFinite(t)) return ''
  const left = d - Math.max(0, t)
  return left > 0 ? fmtDuration(left) + ' left' : ''
}

// A name inside a sentence: one that runs from right to left must not turn the words around it.
export const isolate = name => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(name) ? '\u2068' + name + '\u2069' : name

// "1 torrent", "3 torrents", "0 torrents"; irregular plurals are passed in.
export function plural (n, word, many = word + 's') {
  return `${n} ${n === 1 ? word : many}`
}

// Flat per-item tile colour. Hue is kept in the teal/cyan band (160-200) so untitled tiles stay
// quiet next to the accent instead of turning the grid into a rainbow.
export function tileHue (seed) {
  const s = String(seed ?? '')
  let n = 0
  for (let i = 0; i < Math.min(s.length, 12); i++) n = (n * 31 + s.charCodeAt(i)) >>> 0
  return 160 + n % 41
}
export const tileTone = seed => `hsl(${tileHue(seed)} 18% 16%)`

/**
 * The cover a film, show, album or book tile without a picture gets: drawn by CSS from its title alone, nothing
 * fetched or stored. -> { bg, ink, mark, size, year }: bg the tile's gradient (its tileHue), ink the colour of
 * the big initial (mark) behind the title, size a step ('xl', 'l', 'm', 's') that lets the longest word fit the
 * tile's width, year as text or ''.
 */
/** Whether a tile gets a made cover: a poster or a square with no picture, or whose picture could not be read. */
export const wantsMadeCover = (shape, picture) => shape !== 'wide' && !picture

export function madeCover (title, { seed = title, year } = {}) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim()
  const n = [...t].length
  const longest = Math.max(0, ...t.split(' ').map(w => [...w].length))
  const size = longest > 11 || n > 44 ? 's' : longest > 8 || n > 24 ? 'm' : n > 11 ? 'l' : 'xl'
  const hue = tileHue(seed)
  // the initial of the title proper: "The Quiet Engine" is filed, and drawn, under Q
  const mark = ([...t.replace(/^(?:the|a|an)\s+(?=\S)/i, '')].find(c => /[\p{L}\p{N}]/u.test(c)) || '').toUpperCase()
  return {
    bg: `linear-gradient(165deg, hsl(${hue} 24% 22%) 0%, hsl(${hue} 20% 14%) 58%, hsl(${hue} 18% 10%) 100%)`,
    ink: `hsl(${hue} 32% 64% / .14)`,
    mark,
    size,
    year: Number.isInteger(year) && year >= 1870 && year <= 2999 ? String(year) : ''
  }
}

const POSTER_KINDS = new Set(['movie', 'show', 'episode', 'collection'])
const SQUARE_KINDS = new Set(['album', 'artist', 'book', 'track'])
/** A catalog tile's shape: films and shows (an episode shows its show) are posters (2:3), music and books squares, anything else wide (16:9). */
export const tileShape = kind => POSTER_KINDS.has(kind) ? 'poster' : SQUARE_KINDS.has(kind) ? 'sq' : 'wide'
/**
 * The columns of a grid of tiles of these shapes: their one shape; posters and squares together take the poster
 * columns (narrow, the squares are only shorter); anything wide among them makes it wide. None: wide.
 */
export function gridShape (shapes) {
  const set = new Set(shapes)
  if (!set.size || set.has('wide')) return 'wide'
  return set.has('poster') ? 'poster' : 'sq'
}
/** The class a grid or a tile of that shape carries in style.css. */
export const shapeClass = shape => shape === 'poster' ? ' pt' : shape === 'sq' ? ' sq' : ''

/**
 * A row that scrolls sideways (the pivots): is there more to the left / right? m: the element's
 * scrollLeft, clientWidth, scrollWidth. A pixel of slack, since zoom makes them fractional.
 */
export function scrollEdges ({ scrollLeft = 0, clientWidth = 0, scrollWidth = 0 } = {}) {
  return { left: scrollLeft > 1, right: scrollLeft + clientWidth < scrollWidth - 1 }
}

/**
 * How far to move that row so one of its items is in sight clear of the edge fades (fade px at each
 * side): + to the right, - to the left, 0 when it already is. item and box: { left, right } on screen.
 * An item that is not clear comes in by its start, set just inside the left fade: the row snaps to a
 * tab's start (scroll-snap-align with scroll-padding of the fade's width, style.css), and any other
 * place would be snapped away again. The browser clamps the result at either end, where no fade is drawn.
 * An item wider than the room between the fades comes in by its start at the row's own edge instead, so a
 * long tab that fits in the row is shown whole. Missing or broken rectangles move nothing.
 */
export function revealBy (item, box, fade = 0) {
  if (!rectOk(item) || !rectOk(box)) return 0
  const lo = box.left + fade
  const hi = box.right - fade
  if (item.left >= lo && item.right <= hi) return 0
  if (item.right - item.left <= hi - lo) return item.left - lo
  return item.left >= box.left && item.right <= box.right ? 0 : item.left - box.left
}
const rectOk = r => !!r && Number.isFinite(r.left) && Number.isFinite(r.right) && r.right >= r.left

/**
 * Is an item ({ left, right } on screen) out of sight in a row's box: no part of it clear of the edge fades
 * (fade px at each side; under a fade it is faded out)? Broken rectangles say no.
 */
export function outOfSight (item, box, fade = 0) {
  if (!rectOk(item) || !rectOk(box)) return false
  return item.right <= box.left + fade || item.left >= box.right - fade
}

/**
 * A section's tab strip is drawn anew on every redraw (once a second while lookups run), so it would start at
 * the far left each time. was: how the last one stood, { key, sel, left, touched } (key: which strip, its
 * first tab's address without the query; sel: its selected tab's address; left: its scrollLeft; touched: the
 * user moved it since its selected tab last changed), or nothing. now: { key, sel } of the new one.
 * Returns where the new one starts (left), whether its selected tab changed (then it is brought into sight)
 * and whether the user's own scrolling still holds (touched). Another strip starts afresh.
 */
export function stripStart (was, now) {
  if (!was || was.key == null || was.key !== now?.key) return { left: 0, changed: true, touched: false }
  const changed = was.sel !== now.sel
  const left = Number.isFinite(was.left) && was.left > 0 ? was.left : 0
  return { left, changed, touched: !changed && !!was.touched }
}
/** The key stripStart compares: the first tab's address without its query (one strip's tabs share it). */
export const stripKey = hrefs => hrefs?.length ? String(hrefs[0]).split('?')[0] : null
/** The selected tab as stripStart compares it: its address without the sort, which every tab carries, so a
 * new sort is no new tab. */
export function stripSel (href) {
  if (href == null) return null
  const [path, q] = String(href).split('?')
  const rest = (q || '').split('&').filter(p => p && !p.startsWith('sort='))
  return rest.length ? path + '?' + rest.join('&') : path
}

/**
 * Did the user move the strip? left: where it stands now; mine: where the page last put it; max: the furthest
 * it can go (scrollWidth - clientWidth). Not when the browser only pulled it back to a nearer end (a wider
 * window): that is the page's own position, clamped. A pixel of slack, since zoom makes them fractional.
 */
export function userMoved (left, mine, max) {
  if (!Number.isFinite(left) || !Number.isFinite(mine) || Math.abs(left - mine) <= 1) return false
  return !(Number.isFinite(max) && mine > max && Math.abs(left - Math.max(0, max)) <= 1)
}

/**
 * Then how far to move it (revealBy's sign). item: the newly selected tab when the selection changed (it is
 * always brought clear of the fades), else the one with the keyboard or the selected one. Nothing moves a strip
 * the user moved, wherever that tab is: they may be reading the other tabs, and a redraw comes every second.
 * An untouched one moves when no part of that tab is clear of the fades (outOfSight).
 */
export function stripMove (plan, item, box, fade = 0) {
  if (plan.changed) return revealBy(item, box, fade)
  if (plan.touched || !outOfSight(item, box, fade)) return 0
  return revealBy(item, box, fade)
}

/** Which tab stripMove measures: the selected one after a change of selection (even with the keyboard on
 * another), else the one with the keyboard, else the selected one. Either may be missing. */
export function stripTarget (plan, focused, selected) {
  return (plan?.changed ? selected || focused : focused || selected) || null
}

/**
 * A mouse wheel over that row: how far to move it sideways (0: leave the event alone, so the page
 * scrolls). Only a mostly vertical turn, and only when the row can move that way.
 */
export function sidewaysWheel ({ deltaX = 0, deltaY = 0 } = {}, m) {
  if (!deltaY || Math.abs(deltaX) >= Math.abs(deltaY)) return 0
  const e = scrollEdges(m)
  return (deltaY > 0 ? e.right : e.left) ? deltaY : 0
}
