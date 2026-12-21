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

// "23 min left" for a playhead t in a file of length d. Empty when either is unknown.
export function fmtRemaining (t, d) {
  if (!valid(d) || !isFinite(t)) return ''
  const left = d - Math.max(0, t)
  return left > 0 ? fmtDuration(left) + ' left' : ''
}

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
 * A row that scrolls sideways (the pivots): is there more to the left / right? m: the element's
 * scrollLeft, clientWidth, scrollWidth. A pixel of slack, since zoom makes them fractional.
 */
export function scrollEdges ({ scrollLeft = 0, clientWidth = 0, scrollWidth = 0 } = {}) {
  return { left: scrollLeft > 1, right: scrollLeft + clientWidth < scrollWidth - 1 }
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
