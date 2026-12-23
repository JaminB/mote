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

// ---- the 10-foot model: groups with memory, a start target, the edge, the ring ----
//
// An item: { rect, group, enter, key, current, start, content }
//   group    the id of the box it moves in (a row of tabs, a grid, a list), or null for one on its own
//   enter    how its group is entered from outside: 'memory' (the item last focused there), 'current'
//            (the selected tab, else memory), 'nearest' (where the move lands geometrically)
//   key      what memory remembers it by (pad-focus.js itemKey)
//   current  the selected one of its group (aria-current)
//   start    marked as the view's start (data-pad-start: play, resume)
//   content  inside the view, not the page's frame (the pivots above it)
// memory: { [group]: key }, the item last focused in each group of this route (pad-focus.js routeMemory).

export const EDGE_SCROLL = 0.6 // of the viewport's height, when nothing lies that way but the page goes on
export const BAND = 16 // px: items this much further than the nearest one up or down are still in its row

const nearestOf = (from, items, idx, dir) => {
  const at = pick(from, idx.map(i => items[i].rect), dir)
  return at < 0 ? -1 : idx[at]
}

// The item to focus when a move enters the group of items[k] from outside it.
function enterAt (items, k, memory) {
  const g = items[k].group
  if (g == null) return k
  const rule = items[k].enter
  if (rule === 'current') {
    const c = items.findIndex(x => x.group === g && x.current)
    if (c >= 0) return c
  }
  if (rule === 'memory' || rule === 'current') {
    const key = memory?.[g]
    const m = key == null ? -1 : items.findIndex(x => x.group === g && x.key === key)
    if (m >= 0) return m
  }
  return k
}

/**
 * A remote's arrow -> { to, how }. Inside the focused item's group the geometry decides (pick); with nothing
 * there in that direction the nearest item of another group is found the same way (sideways, only one level
 * with it), and that group is entered by its own rule. Nothing wraps: with nothing anywhere that way, { to: -1, how: 'edge' }. With nothing
 * focused (at outside the list), the start target ({ how: 'start' }).
 */
export function move ({ items, at, dir, memory = {} } = {}) {
  if (!DIRS.has(dir) || !Array.isArray(items) || !items.length) return { to: -1, how: 'none' }
  const here = items[at]
  if (!here || !usable(here.rect)) return { to: start({ items }), how: 'start' }
  const all = items.map((_, i) => i).filter(i => i !== at)
  // sideways only within its band, in a group or out of it (the end of a short row of a grid, or of a row of
  // tabs, is an edge, not the row above); up and down may land off the line (a shorter shelf below)
  const sideways = dir === 'left' || dir === 'right'
  const level = i => !sideways || !usable(items[i].rect) || measure(here.rect, items[i].rect, dir).side === 0
  const same = here.group == null ? [] : all.filter(i => items[i].group === here.group && level(i))
  const inside = nearestOf(here.rect, items, same, dir)
  if (inside >= 0) return { to: inside, how: 'in' }
  const others = all.filter(i => (here.group == null || items[i].group !== here.group) && level(i))
  // up and down out of a group go to the nearest row that way first (a short strip of tabs above a wide grid
  // is still the next row up), then to the nearest item in that row
  const ahead = others.filter(i => usable(items[i].rect) && measure(here.rect, items[i].rect, dir).along >= -SLACK)
  const gap = i => Math.max(0, measure(here.rect, items[i].rect, dir).along)
  const near = sideways || !ahead.length ? others : ahead.filter(i => gap(i) <= Math.min(...ahead.map(gap)) + BAND)
  const out = nearestOf(here.rect, items, near, dir)
  if (out < 0) return { to: -1, how: 'edge' }
  return { to: enterAt(items, out, memory), how: 'group' }
}

/**
 * Where a remote starts in a view -> an index, -1 for none: the item marked start, else the first item of the
 * content in reading order, else the selected one (a pivot), else the first of all. With `content` only the
 * view's own targets count: a start the page makes by itself (after a redraw, home) never moves focus to a
 * pivot of an empty view (a search with no results keeps the box, and ok then searches, not leaves).
 */
export function start ({ items, content: only = false } = {}) {
  if (!Array.isArray(items) || !items.length) return -1
  const marked = items.findIndex(x => x.start && usable(x.rect) && (!only || x.content))
  if (marked >= 0) return marked
  const among = idx => { const at = first(idx.map(i => items[i].rect)); return at < 0 ? -1 : idx[at] }
  const idx = items.map((_, i) => i)
  const content = among(idx.filter(i => items[i].content))
  if (content >= 0 || only) return content
  const cur = among(idx.filter(i => items[i].current))
  return cur >= 0 ? cur : among(idx)
}

/**
 * Nothing lies that way: scroll the page when it goes on that way (up and down only), else the remote is told
 * it hit the edge. room: { up, down } px the page can still scroll; viewport: { h }; at: the focused target's
 * rect and band: { top, bottom } the room between the sticky header and the dock, when the scroll must keep it
 * there (a page that goes on further than that ends at an edge). -> { scroll: px } | null
 */
export function edge ({ dir, room = {}, viewport = {}, at, band } = {}) {
  if (dir !== 'up' && dir !== 'down') return null
  const left = room[dir]
  if (!Number.isFinite(left) || left < 1 || !Number.isFinite(viewport.h) || viewport.h <= 0) return null
  let by = Math.min(left, Math.round(viewport.h * EDGE_SCROLL))
  // the focused target stays in sight, between the sticky header and the dock: never scrolled under them
  if (usable(at) && band && Number.isFinite(band.top) && Number.isFinite(band.bottom)) {
    by = Math.min(by, Math.floor(dir === 'down' ? at.y - band.top : band.bottom - (at.y + at.h)))
    if (by < 1) return null
  }
  return { scroll: dir === 'up' ? -by : by }
}

/**
 * The ring around the focused target, in viewport coordinates, or null when none of it is in sight.
 * kind 'box': the rect grown by `grow` on every side (after `scale` about its centre: a tile that lifts);
 * kind 'under': a bar `bar` px high along the rect's bottom (pivots and tabs). It is kept inside the
 * viewport, and inside `clip` (the box that scrolls it, grown by `grow`: the ring floats over its edge), and
 * inside `band` ({ top, bottom }: for the page's own targets, between the sticky header and the dock).
 */
export function ringBox (rect, { kind = 'box', grow = 6, scale = 1, bar = 3, viewport, clip, band } = {}) {
  if (!usable(rect)) return null
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1
  const g = kind === 'under' ? 0 : Math.max(0, grow || 0)
  const w = rect.w * s; const h = rect.h * s
  const x = rect.x - (w - rect.w) / 2; const y = rect.y - (h - rect.h) / 2
  let box = kind === 'under'
    ? { x0: x, y0: y + h - bar, x1: x + w, y1: y + h }
    : { x0: x - g, y0: y - g, x1: x + w + g, y1: y + h + g }
  const cut = (b, c) => ({ x0: Math.max(b.x0, c.x0), y0: Math.max(b.y0, c.y0), x1: Math.min(b.x1, c.x1), y1: Math.min(b.y1, c.y1) })
  if (usable(clip)) box = cut(box, { x0: clip.x - g, y0: clip.y - g, x1: clip.x + clip.w + g, y1: clip.y + clip.h + g })
  if (viewport && Number.isFinite(viewport.w) && Number.isFinite(viewport.h)) box = cut(box, { x0: 0, y0: 0, x1: viewport.w, y1: viewport.h })
  // a target of the page under the sticky header or the dock: the ring is cut where they begin, never over them
  if (band && Number.isFinite(band.top) && Number.isFinite(band.bottom)) box = cut(box, { x0: -Infinity, y0: band.top, x1: Infinity, y1: band.bottom })
  if (box.x1 - box.x0 < 1 || box.y1 - box.y0 < 1) return null
  return { x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 }
}
