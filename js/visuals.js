// The pictures of the playing view: the stage that draws one of them, frame by frame, and the pictures themselves. The stage
// knows no page: canvas, clock and sound are handed in.
//
// A picture is { id, name, draw(c, w, h, f, t, s, song) }: c a 2D context in CSS pixels, f the frame (spectrum.js calm), read
// through pace() and quick(), t seconds it has moved, s its own memory, new with each song, song { title, artist, album, art,
// pal }. test/visuals.test.js counts its flashes.
import { BANDS, bandAt, bandsOf, calm, clockForm, newCalm, pace, quick, steady, stillFrame, waveOf } from './spectrum.js'
import { PLAIN, stronger } from './palette.js'

const FONT = '"Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Roboto, "Noto Sans", sans-serif'
const clamp = v => v > 0 ? Math.min(1, v) : 0
const LETTERS = 120 // of a title: it goes round on the stage, and names from files have no end

const RTL = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u // it begins from right to left

function ground (c, w, h, pal) {
  c.globalAlpha = 1; c.fillStyle = pal.bg
  c.fillRect(0, 0, w, h)
}

// The song's own words, three lines at three sizes and speeds, cut off by the edge.
function words (c, w, h, f, t, s, { title, artist, album, pal }) {
  ground(c, w, h, pal)
  c.textBaseline = 'alphabetic'; c.textAlign = 'left'
  s.width ||= {}
  const line = (text, weight, size, y, speed, color, alpha) => {
    const say = [...String(text || '')].slice(0, LETTERS).join('').toLowerCase().trim()
    if (!say) return
    c.font = `${weight} ${Math.round(size)}px ${FONT}`
    const long = s.width[c.font + say] ??= c.measureText(say).width
    const step = long + size * 0.6
    const off = (((t * speed * w) % step) + step) % step
    c.globalAlpha = clamp(alpha); c.fillStyle = pal[color]
    // each begins at its own edge, and goes round from there
    const rtl = RTL.test(say)
    c.direction = rtl ? 'rtl' : 'ltr'
    if (rtl) for (let x = w - long + off; x > -long; x -= step) c.fillText(say, x, y)
    else for (let x = -off; x < w; x += step) c.fillText(say, x, y)
  }
  line(artist, 600, h * 0.15, h * 0.27, -0.01, 'b', 0.45 + 0.7 * pace(f, 'b').bass)
  line(title, 300, h * 0.44, h * 0.66, 0.018, 'ink', 0.65 + 0.45 * pace(f, 'ink').mid)
  line(album, 300, h * 0.1, h * 0.88, 0.03, 'a', 0.7 + 0.5 * pace(f, 'a').treble)
  const thick = Math.min(4, Math.max(1, h * 0.004))
  c.globalAlpha = 1; c.fillStyle = pal.b
  c.fillRect(0, h * 0.755, clamp(quick(f, w * thick).level * 1.5) * w, thick)
}

// The equalizer, said plainly: flat blocks that jump, a slower one inside each, and a line where it last peaked.
const MARKS = [[60, '60'], [250, '250'], [1000, '1k'], [4000, '4k'], [16000, '16k']].map(([hz, say]) => [Math.round(bandAt(hz)), say])
function bars (c, w, h, f, t, s, { pal }) {
  ground(c, w, h, pal)
  const left = w * 0.04; const gap = Math.max(2, w * 0.004)
  const wide = (w * 0.92 - gap * (BANDS - 1)) / BANDS
  const base = h * 0.82; const top = h * 0.64
  const line = quick(f, BANDS * wide * 2 * 2)
  s.peaks ||= Array(BANDS).fill(0); s.till ||= Array(BANDS).fill(0)
  const fall = Math.max(0, t - (s.t ?? t)) * 0.36
  s.t = t
  for (let i = 0; i < BANDS; i++) {
    const x = left + i * (wide + gap)
    const high = Math.max(2, pace(f, 'a').bands[i] * top)
    c.fillStyle = pal.a; c.fillRect(x, base - high, wide, high)
    const inner = pace(f, 'b').bands[i] ** 1.5 * 0.7 * top
    c.fillStyle = pal.b; c.fillRect(x, base - inner, wide, inner)
    // it stays a while before it falls: going down and up with each beat, it would sweep a strip that flashes
    if (line.bands[i] >= s.peaks[i]) { s.peaks[i] = line.bands[i]; s.till[i] = t + 0.6 } else if (t > s.till[i]) s.peaks[i] = Math.max(line.bands[i], s.peaks[i] - fall)
    c.fillStyle = pal.ink; c.fillRect(x, base - s.peaks[i] * top - 4, wide, 2)
  }
  c.font = `400 ${Math.round(Math.max(11, h * 0.03))}px ${FONT}`
  c.textBaseline = 'alphabetic'; c.globalAlpha = 0.6; c.fillStyle = pal.ink
  for (const [i, say] of MARKS) c.fillText(say, left + i * (wide + gap), base + h * 0.07)
  c.globalAlpha = 1
}

export const VISUALS = [{ id: 'words', name: 'words', draw: words }, { id: 'bars', name: 'bars', draw: bars }]

/**
 * What a frame may cost: over 12 ms on average for 30 frames, the picture is drawn at half the resolution, then on every
 * second frame. -> add(ms) -> { scale, every }
 */
export function createBudget ({ limit = 12, frames = 30 } = {}) {
  let avg = 0; let over = 0
  const now = { scale: 1, every: 1 }
  return ms => {
    avg += (ms - avg) * 0.1
    over = avg > limit ? over + 1 : 0
    if (over >= frames) {
      if (now.scale === 1) now.scale = 0.5; else now.every = 2
      over = 0; avg = 0
    }
    return now
  }
}

const SETTLE = 2 // seconds it goes on after a pause: the bars come down

/**
 * canvas: any, sized by the page's CSS. visuals(): the pictures there are. song(): { key, title, artist, album, art, pal }.
 * state(): { shown, playing, at, dur }. read(): the sound (soundtap.js) or null. still(): reduced motion, one picture per song.
 * strong(): the system asks for more contrast.
 * frame, cancel, now, ratio: the browser's requestAnimationFrame, cancelAnimationFrame, performance.now, devicePixelRatio.
 * -> { show(id), wake(), stop() }. It stops by itself when there is nothing to move; wake() after anything has changed.
 */
export function createStage ({ canvas, visuals = () => VISUALS, song, state, read = () => null, still = () => false, strong = () => false, frame, cancel, now, ratio = () => 1 }) {
  const c = canvas.getContext('2d')
  const spend = createBudget()
  let budget = { scale: 1, every: 1 }
  let id = null; let raf = 0; let last = null; let t = 0; let rest = 0; let count = 0
  let calmed = newCalm(); let own = {}; let drawn = ''; let broken = null
  const stop = () => { if (raf) cancel(raf); raf = 0; last = null }
  const next = () => { raf = frame(step) }

  function paint (v, w, h, f, on) {
    const d = Math.min(2, ratio() || 1) * budget.scale
    const pw = Math.max(1, Math.round(w * d)); const ph = Math.max(1, Math.round(h * d))
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph }
    c.setTransform(pw / w, 0, 0, ph / h, 0, 0)
    c.save()
    try { v.draw(c, w, h, f, t, own, on) } catch (e) {
      console.warn('picture off:', v.id, e)
      broken = v
    }
    c.restore()
    if (broken === v) ground(c, w, h, on.pal)
  }

  function step (time) {
    raf = 0
    const st = state(); const w = canvas.clientWidth; const h = canvas.clientHeight
    const v = visuals().find(x => x.id === id)
    if (!st.shown || !v || v === broken || !(w > 0 && h > 0)) return stop()
    const on = { ...song() }; on.pal ||= PLAIN
    const bold = strong()
    if (bold) on.pal = stronger(on.pal)
    if (still()) {
      const face = [id, on.key, w, h, ratio(), on.pal.a, on.pal.b].join('|')
      if (face !== drawn) { own = {}; t = 12.3; paint(v, w, h, stillFrame(), on) }
      drawn = face
      return stop()
    }
    drawn = ''
    if (last != null && ++count % budget.every) return next()
    const dt = last == null ? 0 : Math.min(0.25, Math.max(0, (time - last) / 1000))
    last = time
    if (own.key !== on.key) own = { key: on.key }
    rest = st.playing ? 0 : rest + dt
    if (st.playing) t += dt
    const heard = read()
    const values = calm(calmed, heard ? { bands: bandsOf(heard.db, heard.rate), wave: waveOf(heard.time) } : clockForm(st.at, st.dur), dt)
    const from = now()
    paint(v, w, h, bold ? steady(values) : values, on)
    budget = spend(now() - from)
    if (rest < SETTLE) next(); else stop()
  }
  return {
    show (to) {
      if (to !== id) { id = to; broken = null; own = {}; calmed = newCalm() }
      this.wake()
    },
    wake () { rest = 0; if (!raf) next() },
    stop
  }
}
