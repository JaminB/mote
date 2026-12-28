// Draws a plugin's scene (visual-def.js) as one of the pictures of the playing view (visuals.js). A scene names what a shape
// follows, never how fast: that is decided here, layer by layer, so that no scene can flash (spectrum.js).
//
//   on the ground  the first layers, as long as all of them are in `a` or `bg`: any change is under 0.1 in luminance there, so
//                  they follow the sound at once. Where `a` is further from `bg` (more contrast) nothing counts as ground.
//   thin           a layer whose shapes can never touch more than what quick() has left: at once too.
//   the rest       the slow values, and a limit on what moves. The slow values alone are not enough: a hundred stripes that
//                  shift by a few pixels flicker, and so does one thin line that goes to and fro with the beat.
//
// The limit, for all of "the rest" together: their edges sweep at most SWEPT px² a second, and a strength changes by at most
// FADE a second. Why this holds, for one title, cover and set of colours: a point that flashes more than three times in a
// second changes seven times by 0.1 in luminance. FADE gives it at most two of these (0.15 of `ink` is under 0.3 in
// luminance), so five and more are edges that pass over it. All points together are passed over by SWEPT px², so at most a
// fifth of that can flash: 10,000 px². With what quick() lets through that is 20,000, under the 21,824 of WCAG 2.3.1.
//
// All of it hangs on sweeps() never counting less than what changes, on the whole way and on every part of it. So each
// shape is worked out once, by formOf(), and both the count and the drawing take that; test/visual-scene.test.js compares the
// count with the pixels, shape by shape. For words the count is an estimate, by their letters.
import { BANDS, QUICK, pace, quick } from './spectrum.js'
import { luminance, tint } from './palette.js'
import { around, clamp, sizeAt, unit, valueAt } from './visual-def.js'
import { RTL, covering, fitted, ground, round } from './visuals.js'

export const SWEPT = 50000
export const FADE = 0.15
const SWING = 12 // seconds that `time` takes from 0 to 1 and back
const NEAR = 0.1 // luminance


/** What is drawn for a shape, in px. v: its values, cut to their ranges (valueAt); line: a text's (fitted). */
export function formOf (l, v, w, h, line) {
  if (l.shape === 'cover') return { x: l.x * w, y: l.y * h, size: sizeAt(l, w, h) }
  const at = k => v[k] * unit(k, w, h)
  const x = at('x'); const y = at('y')
  if (l.shape === 'text') return { x: x - line.long * { left: 0, center: 0.5, right: 1 }[l.align], y, size: line.size, strokes: strokesOf(line.say) }
  if (l.shape === 'disc') return { x, y, out: at('r'), in: 0 }
  if (l.shape === 'ring') return { x, y, out: at('r') + at('width') / 2, in: at('r') - at('width') / 2 } // in: under 0 without a hole
  if (l.shape === 'line') {
    const x2 = at('x2'); const y2 = at('y2'); const long = Math.hypot(x2 - x, y2 - y)
    return { x, y, x2, y2, long, width: at('width'), thick: Math.min(at('width'), long) } // wider than long, a line that turns would sweep far more than its ends do
  }
  const top = l.shape === 'bar' ? y - at('h') : y // a bar stands on its y and grows upwards
  return { left: x, top, right: x + at('w'), bottom: top + at('h') }
}
// The edges of a line of words, letter by letter, in heights of a letter: most are a few strokes with two edges. Capitals have
// more; fitted() draws none today, but the count does not lean on that. The scripts of India and Burma, signs, shaded blocks,
// Chinese signs and emoji have many. Measured sign by sign in Chrome on Windows, at both weights: a few single signs are above
// their number (a per cent sign and a lower-case ae have 5).
const DENSE = /[\u0900-\u0dff\u1000-\u109f\u20a0-\u{10ffff}]/u
const CAPITAL = /(?=\p{Lu})[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u
const strokesOf = say => [...say].reduce((n, c) => n + (DENSE.test(c) ? 21 : CAPITAL.test(c) ? 6 : 4), 0)

/**
 * At most how many px² of the stage the edges of a shape pass over on the way from form p to form q; and on any part of that
 * way, at most that part of it. So it goes by how far an edge moves, also outside the stage: what comes in from there would
 * otherwise be counted as slower than it is.
 */
export function sweeps (l, p, q, w, h) {
  if (l.shape === 'cover') return 0
  const big = k => Math.max(p[k], q[k], 0); const by = k => Math.abs(p[k] - q[k])
  if (l.shape === 'rect' || l.shape === 'bar') {
    const gone = (a, b, end) => Math.max(p[b], q[b]) <= 0 || Math.min(p[a], q[a]) >= end // outside all the way
    if (gone('left', 'right', w) || gone('top', 'bottom', h)) return 0
    const wide = Math.min(w, Math.max(p.right - p.left, q.right - q.left)); const high = Math.min(h, Math.max(p.bottom - p.top, q.bottom - q.top))
    const moves = (k, end) => gone(k, k, end) ? 0 : by(k)
    return high * (moves('left', w) + moves('right', w)) + wide * (moves('top', h) + moves('bottom', h))
  }
  const d = Math.hypot(q.x - p.x, q.y - p.y)
  if (l.shape === 'text') return big('strokes') * big('size') * d
  if (l.shape === 'line') {
    // Its long sides move with its ends and by its width. Its short ones turn as well: by half their ends' way, no wider than
    // it is long. Where it is or gets that short, its width goes with its length.
    const go = Math.max(d, Math.hypot(q.x2 - p.x2, q.y2 - p.y2)); const long = big('long'); const thick = Math.min(big('width'), long)
    const wider = big('width') > long - 2 * go ? Math.max(by('width'), 2 * go) : by('width')
    return long * (2 * go + wider) + 3 * thick * go
  }
  const out = big('out')
  if (Math.max(p.x, q.x) + out <= 0 || Math.min(p.x, q.x) - out >= w || Math.max(p.y, q.y) + out <= 0 || Math.min(p.y, q.y) - out >= h) return 0
  return 2 * Math.PI * (out * by('out') + big('in') * by('in')) + 4 * (out + big('in')) * d
}
/** At most how many px² of the stage a layer can ever change. */
function reach (l, w, h) {
  const names = Object.keys(l.values)
  if (!names.some(k => l.values[k].by)) return 0
  if (l.shape === 'text') return Infinity
  let sum = 0
  for (let i = 0; i < l.repeat; i++) sum += around(l, i, w, h).area
  return sum
}
// how many of the first layers lie on the bare ground, all in `a` and `bg`
function grounded (def) {
  const n = def.layers.findIndex(l => l.color !== 'a' && l.color !== 'bg')
  return n < 0 ? def.layers.length : n
}

/** For the author: which layers follow the sound at once on a stage of w × h, and which slowly. -> ['at once' | 'slowly' | 'still'] */
export function pacesOf (def, w = 1280, h = 488) {
  const f = { room: QUICK }; f.slow = {}
  return def.layers.map((l, n) => {
    const area = reach(l, w, h)
    return !area ? 'still' : n < grounded(def) || quick(f, area) === f ? 'at once' : 'slowly'
  })
}

/** o: formOf's, strength: 0 to 1. */
export function drawShape (c, l, o, strength, { w, h, song, pal, line }) {
  if (l.shape === 'cover') {
    const { size } = o; const x = o.x - size / 2; const y = o.y - size / 2
    const pic = covering(song.art, size, size)
    if (!pic) return
    c.fillStyle = pal.bg; c.fillRect(x, y, size, size) // it may be see-through
    c.drawImage(song.art, pic.x, pic.y, size / pic.size, size / pic.size, x, y, size, size)
    return
  }
  c.fillStyle = tint(pal[l.color], pal.bg, strength)
  if (l.shape === 'text') {
    c.font = line.font; c.textBaseline = 'alphabetic'; c.textAlign = 'left'; c.direction = RTL.test(line.say) ? 'rtl' : 'ltr'
    if (line.say) c.fillText(line.say, o.x, o.y)
  } else if (l.shape === 'disc') { round(c, o.x, o.y, o.out); c.fill() } else if (l.shape === 'ring') {
    const hole = Math.max(0, o.in)
    if (!(o.out > hole)) return
    c.strokeStyle = c.fillStyle; c.lineWidth = o.out - hole
    round(c, o.x, o.y, (o.out + hole) / 2); c.stroke()
  } else if (l.shape === 'line') {
    if (!(o.long > 0)) return
    const [a, b] = [(o.y2 - o.y) / o.long * o.thick / 2, (o.x - o.x2) / o.long * o.thick / 2]
    c.beginPath(); c.moveTo(o.x + a, o.y + b); c.lineTo(o.x2 + a, o.y2 + b); c.lineTo(o.x2 - a, o.y2 - b); c.lineTo(o.x - a, o.y - b); c.closePath(); c.fill()
  } else {
    const [left, top, right, bottom] = [clamp(o.left, 0, w), clamp(o.top, 0, h), clamp(o.right, 0, w), clamp(o.bottom, 0, h)]
    if (right > left && bottom > top) c.fillRect(left, top, right - left, bottom - top)
  }
}

/** def: parseScene's. -> the draw of a picture (visuals.js) */
export function sceneDraw (def) {
  const first = grounded(def)
  return (c, w, h, f, t, s, { pal, ...song }) => {
    if (s.def !== def) Object.assign(s, { def, t, shown: def.layers.map(() => []), text: def.layers.map(() => ({})) })
    const dt = clamp(t - s.t, 0, 0.25); s.t = t
    const near = luminance(pal.a) - luminance(pal.bg) < NEAR
    const swing = 0.5 - 0.5 * Math.cos(t / SWING * 2 * Math.PI)
    const lines = def.layers.map((l, n) => {
      if (l.shape !== 'text') return null
      const x = clamp(l.values.x.base, 0, 1); const room = l.align === 'center' ? 2 * Math.min(x, 1 - x) : l.align === 'right' ? x : 1 - x
      return fitted(c, s.text[n], { text: song[l.field], weight: l.weight === 'bold' ? 600 : 300, size: sizeAt(l, w, h), wide: Math.max(0.1, room - 0.02) * w })
    })
    const held = []; let swept = 0
    def.layers.forEach((l, n) => {
      const vals = near && n < first ? pace(f, 'a') : quick(f, reach(l, w, h))
      const heard = (from, i) => !from ? 0 : from === 'time' ? swing : from === 'band' ? vals.bands[Math.floor(i * BANDS / l.repeat)] : vals[from]
      for (let i = 0; i < l.repeat; i++) {
        const to = {}
        for (const k in l.values) to[k] = valueAt(l, k, i, heard(l.values[k].from, i))
        const was = s.shown[n][i]
        if (!was || vals !== f.slow) { s.shown[n][i] = to; continue }
        held.push([was, to])
        swept += sweeps(l, formOf(l, was, w, h, lines[n]), formOf(l, to, w, h, lines[n]), w, h)
      }
    })
    const share = swept > 0 ? Math.min(1, SWEPT * dt / swept) : 1
    for (const [was, to] of held) {
      for (const k in to) was[k] += k === 'strength' ? clamp(to[k] - was[k], -FADE * dt, FADE * dt) : (to[k] - was[k]) * share
    }
    ground(c, w, h, pal)
    def.layers.forEach((l, n) => { for (const v of s.shown[n]) drawShape(c, l, formOf(l, v, w, h, lines[n]), v.strength, { w, h, song, pal, line: lines[n] }) })
  }
}
