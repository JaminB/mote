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
// FADE a second. Why this holds: a point that flashes more than three times in a second changes seven times by 0.1 in
// luminance. FADE gives it at most two of these (0.15 of `ink` is under 0.3 in luminance), so five and more are edges that
// pass over it. All points together are passed over by SWEPT px², so at most a fifth of that can flash: 10,000 px². With
// what quick() lets through that is 20,000, under the 21,824 of WCAG 2.3.1.
import { BANDS, QUICK, pace, quick } from './spectrum.js'
import { luminance, tint } from './palette.js'
import { RTL, covering, fitted, ground, round } from './visuals.js'

export const SWEPT = 50000
export const FADE = 0.15
const SWING = 12 // seconds that `time` takes from 0 to 1 and back
const NEAR = 0.1 // luminance

const clamp = (v, lo, hi) => v > lo ? Math.min(hi, v) : lo // NaN: lo
const RANGE = { x: [-1, 2], y: [-1, 2], x2: [-1, 2], y2: [-1, 2], w: [0, 2], h: [0, 2], r: [0, 2], width: [0, 0.5], strength: [0, 1] }
// x and w count in the stage's width, y and h in its height, the others in the shorter of the two
const unit = (k, w, h) => k === 'strength' ? 1 : k === 'x' || k === 'x2' || k === 'w' ? w : k === 'y' || k === 'y2' || k === 'h' ? h : Math.min(w, h)

// Every shape as the edges it has, in px: v the layer's values, all in px but strength.
const edges = (shape, v, w, h) => {
  const up = shape === 'bar' ? v.h : 0 // a bar stands on its y and grows upwards
  return [clamp(v.x, 0, w), clamp(v.y - up, 0, h), clamp(v.x + v.w, 0, w), clamp(v.y - up + v.h, 0, h)]
}
const discSwept = (a, b, d) => 2 * Math.PI * Math.max(a, b) * Math.abs(a - b) + 4 * Math.max(a, b) * d
/** At most how many px² the edges of a shape pass over on the way from p to q. */
function sweeps (l, p, q, w, h, letters) {
  const d = Math.hypot(q.x - p.x, q.y - p.y)
  if (l.shape === 'disc') return discSwept(p.r, q.r, d)
  if (l.shape === 'ring') return discSwept(p.r + p.width / 2, q.r + q.width / 2, d) + discSwept(Math.max(0, p.r - p.width / 2), Math.max(0, q.r - q.width / 2), d)
  if (l.shape === 'text') return 4 * letters * l.size * Math.min(w, h) * d // each letter is a few strokes, each with two edges
  if (l.shape === 'line') {
    const thick = Math.max(p.width, q.width); const long = Math.max(Math.hypot(p.x2 - p.x, p.y2 - p.y), Math.hypot(q.x2 - q.x, q.y2 - q.y))
    return (long + thick) * (2 * Math.max(d, Math.hypot(q.x2 - p.x2, q.y2 - p.y2)) + Math.abs(q.width - p.width))
  }
  const [a, b] = [edges(l.shape, p, w, h), edges(l.shape, q, w, h)]
  const wide = Math.max(a[2] - a[0], b[2] - b[0]); const high = Math.max(a[3] - a[1], b[3] - b[1])
  return high * (Math.abs(a[0] - b[0]) + Math.abs(a[2] - b[2])) + wide * (Math.abs(a[1] - b[1]) + Math.abs(a[3] - b[3]))
}
/** At most how many px² of the stage a layer can ever change. */
function reach (l, w, h) {
  const names = Object.keys(l.values)
  if (!names.some(k => l.values[k].by)) return 0
  if (l.shape === 'text') return Infinity
  const px = (k, i, to) => { const v = l.values[k]; const ends = [0, v.by].map(by => clamp(v.base + v.step * i + by, ...RANGE[k]) * unit(k, w, h)); return to ? Math.max(...ends) : Math.min(...ends) }
  let sum = 0
  for (let i = 0; i < l.repeat; i++) {
    const lo = k => px(k, i, false); const hi = k => px(k, i, true)
    const [left, right, top, bottom] = l.shape === 'ring' || l.shape === 'disc'
      ? (r => [lo('x') - r, hi('x') + r, lo('y') - r, hi('y') + r])(hi('r') + (l.shape === 'ring' ? hi('width') / 2 : 0))
      : l.shape === 'line'
        ? [Math.min(lo('x'), lo('x2')) - hi('width'), Math.max(hi('x'), hi('x2')) + hi('width'), Math.min(lo('y'), lo('y2')) - hi('width'), Math.max(hi('y'), hi('y2')) + hi('width')]
        : [lo('x'), hi('x') + hi('w'), lo('y') - (l.shape === 'bar' ? hi('h') : 0), hi('y') + (l.shape === 'bar' ? 0 : hi('h'))]
    sum += Math.max(0, clamp(right, 0, w) - clamp(left, 0, w)) * Math.max(0, clamp(bottom, 0, h) - clamp(top, 0, h))
  }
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

function draw (c, l, v, { w, h, song, pal, line }) {
  if (l.shape === 'cover') {
    const size = clamp(l.size, 0, 2) * Math.min(w, h); const x = l.x * w - size / 2; const y = l.y * h - size / 2
    const pic = size > 0 && covering(song.art, size, size)
    if (!pic) return
    c.fillStyle = pal.bg; c.fillRect(x, y, size, size) // it may be see-through
    c.drawImage(song.art, pic.x, pic.y, size / pic.size, size / pic.size, x, y, size, size)
    return
  }
  c.fillStyle = tint(pal[l.color], pal.bg, v.strength)
  if (l.shape === 'text') {
    c.font = line.font; c.textBaseline = 'alphabetic'; c.textAlign = 'left'; c.direction = RTL.test(line.say) ? 'rtl' : 'ltr'
    if (line.say) c.fillText(line.say, v.x - line.long * { left: 0, center: 0.5, right: 1 }[l.align], v.y)
  } else if (l.shape === 'disc') { round(c, v.x, v.y, v.r); c.fill() } else if (l.shape === 'ring') {
    if (!(v.width > 0)) return
    c.strokeStyle = c.fillStyle; c.lineWidth = v.width
    round(c, v.x, v.y, v.r); c.stroke()
  } else if (l.shape === 'line') {
    const long = Math.hypot(v.x2 - v.x, v.y2 - v.y)
    if (!(long > 0)) return
    const [a, b] = [(v.y2 - v.y) / long * v.width / 2, (v.x - v.x2) / long * v.width / 2]
    c.beginPath(); c.moveTo(v.x + a, v.y + b); c.lineTo(v.x2 + a, v.y2 + b); c.lineTo(v.x2 - a, v.y2 - b); c.lineTo(v.x - a, v.y - b); c.closePath(); c.fill()
  } else {
    const [left, top, right, bottom] = edges(l.shape, v, w, h)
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
    const min = Math.min(w, h); const swing = 0.5 - 0.5 * Math.cos(t / SWING * 2 * Math.PI)
    const inPx = v => { const o = {}; for (const k in v) o[k] = v[k] * unit(k, w, h); return o }
    const lines = def.layers.map((l, n) => {
      if (l.shape !== 'text') return null
      const x = clamp(l.values.x.base, 0, 1); const room = l.align === 'center' ? 2 * Math.min(x, 1 - x) : l.align === 'right' ? x : 1 - x
      return fitted(c, s.text[n], { text: song[l.field], weight: l.weight === 'bold' ? 600 : 300, size: clamp(l.size, 0.01, 1) * min, wide: Math.max(0.1, room - 0.02) * w })
    })
    const held = []; let swept = 0
    def.layers.forEach((l, n) => {
      const vals = near && n < first ? pace(f, 'a') : quick(f, reach(l, w, h))
      const at = (v, i) => v.base + v.step * i + (v.from ? v.by * (v.from === 'time' ? swing : v.from === 'band' ? vals.bands[Math.floor(i * BANDS / l.repeat)] : vals[v.from]) : 0)
      for (let i = 0; i < l.repeat; i++) {
        const to = {}
        for (const k in l.values) to[k] = clamp(at(l.values[k], i), ...RANGE[k])
        const was = s.shown[n][i]
        if (!was || vals !== f.slow) { s.shown[n][i] = to; continue }
        held.push([was, to])
        swept += sweeps(l, inPx(was), inPx(to), w, h, lines[n] ? [...lines[n].say].length : 0)
      }
    })
    const share = swept > 0 ? Math.min(1, SWEPT * dt / swept) : 1
    for (const [was, to] of held) {
      for (const k in to) was[k] += k === 'strength' ? clamp(to[k] - was[k], -FADE * dt, FADE * dt) : (to[k] - was[k]) * share
    }
    ground(c, w, h, pal)
    def.layers.forEach((l, n) => { for (const v of s.shown[n]) draw(c, l, inPx(v), { w, h, song, pal, line: lines[n] }) })
  }
}
