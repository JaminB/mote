// The pictures of the playing view: the stage that draws one of them, frame by frame, and the pictures themselves. The stage
// knows no page: canvas, clock and sound are handed in.
//
// A picture is { id, name, draw(c, w, h, f, t, s, song) }: c a 2D context in CSS pixels, f the frame (spectrum.js calm), t seconds
// it has moved, s its own memory, new with each song, song { title, artist, album, art, pal }. picture() makes the draw, so
// that what jumps cannot flash; test/visuals.test.js counts all the same.
import { BANDS, bandAt, bandsOf, calm, clockForm, newCalm, pace, quick, steady, stillFrame, waveOf } from './spectrum.js'
import { PLAIN, stronger, tint } from './palette.js'

const FONT = '"Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Roboto, "Noto Sans", sans-serif'
const clamp = v => v > 0 ? Math.min(1, v) : 0
const LETTERS = 120 // of a title: it goes round on the stage, and names from files have no end

const RTL = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u // it begins from right to left

function ground (c, w, h, pal) {
  c.globalAlpha = 1; c.fillStyle = pal.bg
  c.fillRect(0, 0, w, h)
}

/**
 * A picture in two layers, over the ground. Both get (c, w, h, f, t, s, song).
 *   low    may jump with the sound. It lies straight on the ground and has one colour: song.a(strength), from the ground to `a`.
 *   rest   everything else, in front: f holds the slow values, song.pal all four colours, song.quick(area) the values for thin
 *          marks. Nothing here is see-through: over a `low` that jumps it would flash. tint() makes a fainter colour.
 */
export const picture = ({ low, rest }) => (c, w, h, f, t, s, { pal, ...song }) => {
  ground(c, w, h, pal)
  c.save() // a strength or a clip that low leaves behind is not for rest
  c.fillStyle = pal.a
  low?.(c, w, h, pace(f, 'a'), t, s, { ...song, a: k => tint(pal.a, pal.bg, k) })
  c.restore()
  rest?.(c, w, h, f.slow, t, s, { ...song, pal, quick: area => quick(f, area) })
}

// The song's own words, three lines at three sizes and speeds, cut off by the edge.
function wordLine (c, w, t, s, { text, weight, size, y, speed, color }) {
  const say = [...String(text || '')].slice(0, LETTERS).join('').toLowerCase().trim()
  if (!say) return
  c.textBaseline = 'alphabetic'; c.textAlign = 'left'
  c.font = `${weight} ${Math.round(size)}px ${FONT}`
  s.width ||= {}
  const long = s.width[c.font + say] ??= c.measureText(say).width
  const step = long + size * 0.6
  const off = (((t * speed * w) % step) + step) % step
  c.fillStyle = color
  // each begins at its own edge, and goes round from there
  const rtl = RTL.test(say)
  c.direction = rtl ? 'rtl' : 'ltr'
  if (rtl) for (let x = w - long + off; x > -long; x -= step) c.fillText(say, x, y)
  else for (let x = -off; x < w; x += step) c.fillText(say, x, y)
}
const words = picture({
  low (c, w, h, f, t, s, { album, a }) {
    wordLine(c, w, t, s, { text: album, weight: 300, size: h * 0.1, y: h * 0.88, speed: 0.03, color: a(0.7 + 0.5 * f.treble) })
  },
  rest (c, w, h, f, t, s, { title, artist, pal, quick }) {
    wordLine(c, w, t, s, { text: artist, weight: 600, size: h * 0.15, y: h * 0.27, speed: -0.01, color: tint(pal.b, pal.bg, 0.45 + 0.7 * f.bass) })
    wordLine(c, w, t, s, { text: title, weight: 300, size: h * 0.44, y: h * 0.66, speed: 0.018, color: tint(pal.ink, pal.bg, 0.65 + 0.45 * f.mid) })
    const thick = Math.min(4, Math.max(1, h * 0.004))
    c.fillStyle = pal.b
    c.fillRect(0, h * 0.755, clamp(quick(w * thick).level * 1.5) * w, thick)
  }
})

// The equalizer, said plainly: flat blocks that jump, a slower one inside each, and a line where it last peaked.
const MARKS = [[60, '60'], [250, '250'], [1000, '1k'], [4000, '4k'], [16000, '16k']].map(([hz, say]) => [Math.round(bandAt(hz)), say])
function columns (w, h) {
  const left = w * 0.04; const gap = Math.max(2, w * 0.004)
  const wide = (w * 0.92 - gap * (BANDS - 1)) / BANDS
  return { wide, base: h * 0.82, top: h * 0.64, x: i => left + i * (wide + gap) }
}
const bars = picture({
  low (c, w, h, f) {
    const { wide, base, top, x } = columns(w, h)
    for (let i = 0; i < BANDS; i++) {
      const high = Math.max(2, f.bands[i] * top)
      c.fillRect(x(i), base - high, wide, high)
    }
  },
  rest (c, w, h, f, t, s, { pal, quick }) {
    const { wide, base, top, x } = columns(w, h)
    const line = quick(BANDS * wide * 2 * 2)
    s.peaks ||= Array(BANDS).fill(0); s.till ||= Array(BANDS).fill(0)
    const fall = Math.max(0, t - (s.t ?? t)) * 0.36
    s.t = t
    for (let i = 0; i < BANDS; i++) {
      const inner = f.bands[i] ** 1.5 * 0.7 * top
      c.fillStyle = pal.b; c.fillRect(x(i), base - inner, wide, inner)
      // it stays a while before it falls: going down and up with each beat, it would sweep a strip that flashes
      if (line.bands[i] >= s.peaks[i]) { s.peaks[i] = line.bands[i]; s.till[i] = t + 0.6 } else if (t > s.till[i]) s.peaks[i] = Math.max(line.bands[i], s.peaks[i] - fall)
      c.fillStyle = pal.ink; c.fillRect(x(i), base - s.peaks[i] * top - 4, wide, 2)
    }
    c.font = `400 ${Math.round(Math.max(11, h * 0.03))}px ${FONT}`
    c.textBaseline = 'alphabetic'; c.textAlign = 'left'; c.direction = 'ltr'; c.fillStyle = tint(pal.ink, pal.bg, 0.6)
    for (const [i, say] of MARKS) c.fillText(say, x(i), base + h * 0.07)
  }
})

export const VISUALS = [{ id: 'words', name: 'words', draw: words }, { id: 'bars', name: 'bars', draw: bars }]

/**
 * What a picture may cost: over 12 ms a frame to draw, or under 25 frames a second whoever is slow (what is drawn is painted
 * later, out of sight of any clock here), on average for 30 frames, it is drawn at half the resolution, then on every second
 * frame. off: even so it stays far over that, and is not worth the battery. -> add(ms, gap: since the frame before)
 * -> { scale, every, off }
 */
export function createBudget ({ limit = 12, late = 40, frames = 30 } = {}) {
  let avg = 0; let wait = 0; let over = 0
  const now = { scale: 1, every: 1, off: false }
  return (ms, gap = 0) => {
    avg += (ms - avg) * 0.1; wait += (Math.min(gap, 250) - wait) * 0.1
    const much = now.every > 1 ? 3 : 1
    over = avg > limit * much || wait > late * much ? over + 1 : 0
    if (over >= frames) {
      if (now.scale === 1) now.scale = 0.5; else if (now.every === 1) now.every = 2; else now.off = true
      over = 0; avg = 0; wait = 0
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
  let spend = createBudget()
  let budget = { scale: 1, every: 1 }
  let id = null; let raf = 0; let last = null; let t = 0; let rest = 0; let count = 0
  let calmed = newCalm(); let own = {}; let drawn = ''; let art = null; let broken = null; let hears = false
  const stop = () => { if (raf) cancel(raf); raf = 0; last = null }
  const next = () => { raf = frame(step) }
  const afresh = () => { broken = null; spend = createBudget(); budget = { scale: 1, every: 1 } }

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
    if (!st.shown || !v || !(w > 0 && h > 0)) return stop()
    const on = { ...song() }; on.pal ||= PLAIN
    if (own.key !== on.key) { own = { key: on.key }; if (broken) afresh() } // another song, another try
    if (v === broken) return stop()
    const bold = strong()
    if (bold) on.pal = stronger(on.pal)
    if (still()) {
      const face = [id, on.key, on.title, on.artist, on.album, w, h, ratio(), on.pal.a, on.pal.b].join('|')
      if (face !== drawn || on.art !== art) { own = { key: on.key }; t = 12.3; paint(v, w, h, stillFrame(), on) }
      drawn = face; art = on.art
      return stop()
    }
    drawn = ''
    if (last != null && ++count % budget.every) return next()
    const gap = last == null ? 0 : Math.max(0, time - last)
    const dt = Math.min(0.25, gap / 1000)
    last = time
    rest = st.playing ? 0 : rest + dt
    if (st.playing) t += dt
    const heard = read()
    if (st.playing) hears = !!heard
    // paused, what was heard falls silent: the clock form would rise instead
    const raw = heard ? { bands: bandsOf(heard.db, heard.rate), wave: waveOf(heard.time) } : hears ? { bands: Array(BANDS).fill(0) } : clockForm(st.at, st.dur)
    const values = calm(calmed, raw, dt)
    const from = now()
    paint(v, w, h, bold ? steady(values) : values, on)
    budget = spend(now() - from, gap / budget.every)
    if (budget.off && broken !== v) {
      console.warn('picture off, too slow:', v.id)
      broken = v
      ground(c, canvas.width, canvas.height, on.pal)
    }
    if (broken === v) return stop()
    if (rest < SETTLE) next(); else stop()
  }
  return {
    show (to) {
      if (to !== id) { id = to; own = {}; calmed = newCalm(); afresh() }
      this.wake()
    },
    wake () { rest = 0; if (!raf) next() },
    stop
  }
}
