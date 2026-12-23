// Moving focus with a remote's arrows: which control is "up" from this one. Pure: the page measures
// the controls (getBoundingClientRect, page coordinates) and asks here; nothing reads the DOM.
//
// A control counts as lying in a direction when it starts past the focused one's edge on that side
// (with a little slack for borders that touch). Among those the nearest wins, where sideways
// distance counts more than distance along the move, so Down from a tile in a grid lands on the
// tile below it, not on the next one in a row that happens to be closer. A control that overlaps
// the focused one sideways (the same column, the same row) has no sideways distance at all.

export const SLACK = 2 // px: rounding and touching borders
export const SIDE_WEIGHT = 3 // how much a step sideways costs against a step along the move

export const DIRS = new Set(['up', 'down', 'left', 'right'])

const right = r => r.x + r.w
const bottom = r => r.y + r.h

// How far past `from` a rect starts in `dir` (>= -SLACK to count), and how far off the line it is.
function measure (from, r, dir) {
  const vertical = dir === 'up' || dir === 'down'
  const along = dir === 'down' ? r.y - bottom(from)
    : dir === 'up' ? from.y - bottom(r)
      : dir === 'right' ? r.x - right(from)
        : from.x - right(r)
  const [a0, a1, b0, b1] = vertical ? [from.x, right(from), r.x, right(r)] : [from.y, bottom(from), r.y, bottom(r)]
  const side = b1 < a0 ? a0 - b1 : b0 > a1 ? b0 - a1 : 0
  return { along, side }
}

const usable = r => !!r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0

/**
 * from: the focused control's rect { x, y, w, h } or null; rects: the candidates' rects; dir: up | down |
 * left | right -> the index of the control to focus, or -1 when nothing lies that way. With nothing
 * focused, the first control in reading order (top, then left) is the start.
 */
export function pick (from, rects, dir) {
  if (!DIRS.has(dir) || !Array.isArray(rects)) return -1
  if (!usable(from)) return first(rects)
  let best = -1; let score = Infinity
  rects.forEach((r, i) => {
    if (!usable(r) || r === from) return
    const { along, side } = measure(from, r, dir)
    if (along < -SLACK) return
    const s = Math.max(0, along) + SIDE_WEIGHT * side
    if (s < score) { score = s; best = i }
  })
  return best
}

/** The first usable rect in reading order, -1 when none. */
export function first (rects) {
  let best = -1
  ;(Array.isArray(rects) ? rects : []).forEach((r, i) => {
    if (!usable(r)) return
    const b = rects[best]
    if (best < 0 || r.y < b.y - SLACK || (Math.abs(r.y - b.y) <= SLACK && r.x < b.x)) best = i
  })
  return best
}
