// The playing view: the dock's full screen for music. What it says, how it is laid out, what stands on its stage and when
// its rows leave. Pure; app.js draws it. An audiobook has none of this: its full screen is the dock's own.

/** What it says. file: the library's entry, name: the torrent's, for a file not known yet. -> null when there is no view. */
export function playingModel ({ book = false, file = null, name = '', source = '' } = {}) {
  const m = file?.m || {}
  const title = m.title || file?.p?.split('/').pop() || name
  if (book || !title) return null
  return { source, title, artist: m.artist || '', album: m.album || '', line: [title, m.artist].filter(Boolean).join(' · ') }
}

/** The moving bars at a song's number while it plays. A row that is no song (an episode, a file) has no number and gets none. */
export function songMark (row, now, make) {
  const num = row.matches('.trk') ? row.querySelector('.num') : null
  const mark = num?.querySelector('.eq')
  if (now && num && !mark) num.append(make())
  else if (!now) mark?.remove()
}

/** wide: queue beside the stage, controls in one row. tall: a phone or a narrow window. low: a phone held sideways, controls beside the stage. */
export const playingLayout = (w, h) => h < 520 && w >= 600 ? 'low' : w > 1100 ? 'wide' : 'tall'

export const COVER_MAX = 400
export const COVER_BLOW = 1.5 // above dockCover no picture is drawn larger than its own pixels by more than this
/** As large as the dock's own full screen draws a cover in a window (style.css .dock.full .ficon): never smaller here. */
export const dockCover = (w, h) => Math.min(w * 0.84, h * 0.52, 440)

/**
 * The stage without a moving picture: the cover at the left edge and the song's words, very large, cut off by the edge.
 * w, h: the stage; least: dockCover of the window, as far as the stage has room; side: the picture's shorter side in its own pixels, 0 without one; dpr: devicePixelRatio; edge: the
 * margin the head and the foot keep too, so all of the view's left edges are one line.
 * -> { cover: { x, y, size } | null, lines: { artist, title, album }: { x, y, size } | null }, in CSS pixels.
 */
export function stagePlan ({ w, h, side = 0, dpr = 1, least = 0, edge = 16 }) {
  const cap = Math.min(COVER_MAX, side * COVER_BLOW / dpr)
  const sized = (wish, room) => side ? Math.min(Math.max(Math.min(cap, wish), least), room) : 0
  const px = Math.round
  const line = (x, y, size) => ({ x: px(x), y: px(y), size: px(size) })
  if (w >= h * 1.25) { // the words beside the cover
    const size = sized(Math.min(h * 0.72, w * 0.4), Math.min(h * 0.94, w * 0.6))
    const from = size ? edge + size + h * 0.08 : edge
    return { cover: size ? line(edge, (h - size) / 2, size) : null, lines: { artist: line(from, h * 0.12, h * 0.1), title: line(from, h * 0.25, h * 0.42), album: line(from, h * 0.77, h * 0.09) } }
  }
  const size = sized(Math.min(h * 0.52, w * 0.64), Math.min(h * 0.62, w * 0.86)) // under it
  const top = size ? h * 0.06 + size : h * 0.2
  const rest = h - top
  return { cover: size ? line(Math.min(edge, w - size), h * 0.06, size) : null, lines: { artist: line(edge, top + rest * 0.12, Math.min(w * 0.08, rest * 0.15)), title: line(edge, top + rest * 0.32, Math.min(w * 0.34, rest * 0.5)), album: null } }
}

export const REST_AFTER = 30000
/** When the rows leave (ms, as last), null while they stay. last: the latest key, press or move; over: something is open. */
export const restAt = ({ last, playing = false, loading = false, over = false }) => !playing || loading || over ? null : last + REST_AFTER

const GOES_ON = new Set(['music-toggle', 'music-prev', 'music-next'])
/**
 * What an input does to the resting rows. ev: { type, detail }; rest: they are away; guard: the press under way woke them;
 * quiet: the page itself moves the focus. -> { stir: bring them back and count from now, guard, swallow }
 * A tap that wakes them must not press what appears under the finger, nor the seek bar (it answers mousedown). A click with
 * no press before it (detail 0: a screen reader's, a key's) always counts.
 */
export function onInput ({ type, detail = 0 }, { rest = false, guard = false, quiet = false } = {}) {
  switch (type) {
    case 'pointerdown': return { stir: true, guard: rest, swallow: false }
    case 'mousedown': case 'mouseup': return { stir: false, guard, swallow: guard }
    case 'click': return { stir: true, guard: false, swallow: guard && detail > 0 }
    case 'pointermove': return { stir: rest, guard, swallow: false }
    case 'focusin': return { stir: !quiet, guard, swallow: false }
    default: return { stir: true, guard: false, swallow: false } // a key, the wheel; a press that became a scroll or a menu has no click
  }
}

/** A key while the rows are away only brings them back, unless it plays, pauses or steps. action: keys.js keyAction. */
export function onlyWakes ({ key = '', ctrlKey, metaKey, altKey }, action) {
  if (ctrlKey || metaKey || altKey || GOES_ON.has(action)) return false
  return key.length === 1 || /^(Enter|Tab|Escape|Shift|Arrow\w+|Page\w+|Home|End)$/.test(key)
}
const PAD_WAKES = new Set(['up', 'down', 'left', 'right', 'ok', 'back'])
/** The same for a remote's key. */
export const padOnlyWakes = k => PAD_WAKES.has(k)

/** Where the music comes from, as the view's head and the queue say it. list: from a playlist; from: that, the album or the artist; none once it is gone. */
export const sourceWords = ({ music = false, list = false, from = null }) => music ? 'all your music' : from?.title || from?.name || (list ? 'a deleted playlist' : 'its album')
