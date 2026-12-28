// The playing view: the dock's full screen for music. What it says, how it is laid out, what stands on its stage and when
// its rows leave. Pure; app.js draws it. An audiobook has none of this: its full screen is the dock's own.

/** What it says. file: the library's entry, name: the torrent's, for a file not known yet. -> null when there is no view. */
export function playingModel ({ book = false, file = null, name = '', source = '' } = {}) {
  const m = file?.m || {}
  const title = m.title || file?.p?.split('/').pop() || name
  if (book || !title) return null
  return { source, title, artist: m.artist || '', album: m.album || '', line: [title, m.artist].filter(Boolean).join(' · ') }
}

/** wide: queue beside the stage, controls in one row. tall: a phone or a narrow window. low: a phone held sideways, controls beside the stage. */
export const playingLayout = (w, h) => h < 520 && w >= 600 ? 'low' : w > 1100 ? 'wide' : 'tall'

export const COVER_MAX = 400
export const COVER_BLOW = 1.5 // no picture is drawn larger than its own pixels by more than this

/**
 * The stage without a moving picture: the cover off-centre and the song's words, very large, cut off by the edge.
 * w, h: the stage; side: the picture's shorter side in its own pixels, 0 without one; dpr: devicePixelRatio.
 * -> { cover: { x, y, size } | null, lines: { artist, title, album }: { x, y, size } | null }, in CSS pixels.
 */
export function stagePlan ({ w, h, side = 0, dpr = 1 }) {
  const cap = Math.min(COVER_MAX, side * COVER_BLOW / dpr)
  const px = Math.round
  const line = (x, y, size) => ({ x: px(x), y: px(y), size: px(size) })
  if (w >= h * 1.25) { // the words beside the cover
    const size = Math.min(cap, h * 0.72, w * 0.4)
    const x = w * 0.07
    const from = size ? x + size + h * 0.08 : x
    return { cover: size ? line(x, (h - size) * 0.42, size) : null, lines: { artist: line(from, h * 0.12, h * 0.1), title: line(from, h * 0.25, h * 0.42), album: line(from, h * 0.77, h * 0.09) } }
  }
  const size = Math.min(cap, h * 0.52, w * 0.64) // under it
  const x = w * 0.06
  const top = size ? h * 0.06 + size : h * 0.2
  const rest = h - top
  return { cover: size ? line(w - x - size, h * 0.06, size) : null, lines: { artist: line(x, top + rest * 0.12, Math.min(w * 0.08, rest * 0.15)), title: line(x, top + rest * 0.32, Math.min(w * 0.34, rest * 0.5)), album: null } }
}

export const REST_AFTER = 30000
/** When the rows leave (ms, as last), null while they stay. last: the latest key, press or move; over: something is open. */
export const restAt = ({ last, playing = false, loading = false, over = false }) => !playing || loading || over ? null : last + REST_AFTER

const GOES_ON = new Set(['music-toggle', 'music-prev', 'music-next'])
/** A key while the rows are away only brings them back, unless it plays, pauses or steps. action: keys.js keyAction. */
export function onlyWakes ({ key = '', ctrlKey, metaKey, altKey }, action) {
  if (ctrlKey || metaKey || altKey || GOES_ON.has(action)) return false
  return key.length === 1 || /^(Enter|Tab|Escape|Shift|Arrow\w+|Page\w+|Home|End)$/.test(key)
}
const PAD_WAKES = new Set(['up', 'down', 'left', 'right', 'ok', 'back'])
/** The same for a remote's key. */
export const padOnlyWakes = k => PAD_WAKES.has(k)
