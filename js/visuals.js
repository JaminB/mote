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

export const RTL = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u // it begins from right to left

export function ground (c, w, h, pal) {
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
    wordLine(c, w, t, s, { text: artist, weight: 600, size: h * 0.15, y: h * 0.27, speed: -0.01, color: tint(pal.b, pal.bg, 0.65 + 0.5 * f.bass) })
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

// What of a cover fills w × h: { size: px on the stage for one of its own, x, y: where the picture begins in it }.
// null while there is none, or it has not loaded.
export function covering (art, w, h) {
  // an image's width is that of its box, there before the picture is
  const [aw, ah] = !art ? [] : 'naturalWidth' in art ? [art.naturalWidth, art.naturalHeight] : [art.width, art.height]
  if (!(aw > 0 && ah > 0)) return null
  const size = Math.max(w / aw, h / ah)
  return { size, x: (aw - w / size) / 2, y: (ah - h / size) / 2 }
}

// The cover as a wall of squares, each opening as its band sounds. The picture itself stays where it
// is, only the edges move: a fine pattern that moved would flicker. Without a cover the squares are plain, and jump.
function wall (w, h) {
  const cell = Math.max(Math.min(w, h) / 5, Math.max(w, h) / 24) // a narrow strip does not get hundreds of them
  const cols = Math.ceil(w / cell); const rows = Math.ceil(h / cell)
  return { cell, cols, rows, left: (w - cols * cell) / 2, top: (h - rows * cell) / 2 }
}
function squares ({ cell, cols, rows, left, top }, f, put) {
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const side = cell * (1 - 0.45 * f.bands[(i * 7 + j * 5) % BANDS]); const in2 = (cell - side) / 2
      put(left + i * cell + in2, top + j * cell + in2, side)
    }
  }
}
const tiles = picture({
  low (c, w, h, f, t, s, { art }) {
    if (covering(art, w, h)) return
    squares(wall(w, h), f, (x, y, side) => c.fillRect(x, y, side, side))
  },
  rest (c, w, h, f, t, s, { art }) {
    const at = wall(w, h)
    const pic = covering(art, at.cols * at.cell, at.rows * at.cell)
    if (!pic) return
    squares(at, f, (x, y, side) => c.drawImage(art, pic.x + (x - at.left) / pic.size, pic.y + (y - at.top) / pic.size, side / pic.size, side / pic.size, x, y, side, side))
  }
})

// A large record, half off the stage: its rim is the wave of the sound and goes round. The cover in the middle stands still:
// turning, its fine stripes would flicker past. The names end before it.
function record (w, h) {
  const wide = w > h * 1.3
  return { wide, x: w * (wide ? 0.7 : 0.5), y: h * (wide ? 0.56 : 0.54), r: wide ? h * 0.78 : Math.min(w, h) * 0.42 }
}
const TURN = Math.PI * 2
const RIM = 128
export function round (c, x, y, r) { c.beginPath(); c.arc(x, y, r, 0, TURN) }
// As much of a line as fits, smaller first down to `least` of its size, then cut off. s: its own memory. -> { say, font, long: px }
export function fitted (c, s, { text, weight, size, wide, least = 0.45 }) {
  let say = [...String(text || '')].slice(0, LETTERS).join('').toLowerCase().trim()
  const key = [say, weight, size, wide].join('|')
  if (s[weight]?.key === key) return s[weight]
  const long = () => { c.font = `${weight} ${Math.round(size)}px ${FONT}`; return c.measureText(say).width }
  size *= Math.max(least, Math.min(1, wide / (long() || 1)))
  let n
  for (n = long(); n > wide && say.length > 2; n = long()) say = [...say].slice(0, Math.max(1, Math.min([...say].length - 2, Math.floor([...say].length * wide / n) - 1))).join('').trimEnd() + '…'
  return (s[weight] = { key, say, font: c.font, long: n, size })
}
const disc = picture({
  low (c, w, h, f, t, s, { a }) {
    const { x, y, r } = record(w, h)
    c.beginPath()
    for (let k = 0; k < RIM; k++) {
      // there and back, so that the ends meet
      const far = r * (1 + 0.07 * f.wave[k < RIM / 2 ? k : RIM - 1 - k]); const at = t * 0.5 + k / RIM * TURN
      if (k) c.lineTo(x + Math.cos(at) * far, y + Math.sin(at) * far); else c.moveTo(x + Math.cos(at) * far, y + Math.sin(at) * far)
    }
    c.closePath(); c.fill()
    c.strokeStyle = a(0); c.lineWidth = Math.max(1, r * 0.006)
    for (const g of [0.55, 0.7, 0.85]) { round(c, x, y, r * g * (1 + 0.02 * f.bass)); c.stroke() }
  },
  rest (c, w, h, f, t, s, { title, artist, art, pal }) {
    const { wide, x, y, r } = record(w, h); const label = r * 0.34
    const pic = covering(art, label * 2, label * 2)
    if (pic) {
      c.fillStyle = pal.bg; round(c, x, y, label); c.fill() // a cover may be see-through
      c.save(); round(c, x, y, label); c.clip()
      c.drawImage(art, pic.x, pic.y, label * 2 / pic.size, label * 2 / pic.size, x - label, y - label, label * 2, label * 2)
      c.restore()
    }
    c.fillStyle = pal.bg; round(c, x, y, r * 0.03); c.fill()
    if (!wide) return // the view has the names beside it
    c.textBaseline = 'alphabetic'; c.textAlign = 'left'
    const line = (text, weight, size, at, color) => {
      const { say, font } = fitted(c, s, { text, weight, size, wide: x - label - h * 0.04 - w * 0.04 })
      c.font = font; c.fillStyle = color; c.direction = RTL.test(say) ? 'rtl' : 'ltr'
      if (say) c.fillText(say, w * 0.04, at)
    }
    line(artist, 600, h * 0.045, h * 0.7, pal.ink)
    line(title, 300, h * 0.13, h * 0.86, pal.ink)
  }
})

// The last few seconds as a landscape: what sounds now is the near hill, it walks back and fades. All of it is slow, since
// the hills stand in front of the sun and of each other.
const WALK = 0.7 // seconds from one hill to the next
const HILLS = [0.22, 1, 0.6, 0.34] // strength of `a`, the near one first
// Which band stands where, from left to right: four times through the spectrum and back, so that every quarter of the width
// has some of the low and middle ones. The upper ones say little, and side by side they made the right half a straight line.
const SPREAD = [0, 3, 2, 1].flatMap((n, turn) => { const way = Array.from({ length: BANDS / 4 }, (_, i) => i * 4 + n); return turn % 2 ? way.reverse() : way })
const ridge = picture({
  rest (c, w, h, f, t, s, { pal }) {
    s.past ||= HILLS.map(() => f.bands)
    const k = Math.floor(t / WALK)
    if (s.k !== k) { s.k = k; s.past = [f.bands, ...s.past].slice(0, HILLS.length) }
    const gone = t / WALK - k
    c.fillStyle = pal.b
    round(c, w * 0.76, h * 0.4, Math.min(w, h) * (0.2 + 0.035 * f.bass)); c.fill()
    const x = i => i / (BANDS - 1) * w
    for (let n = HILLS.length - 1; n >= 0; n--) {
      const foot = h * (0.94 - n * 0.15); const high = h * (0.34 - n * 0.04)
      const y = i => { const b = SPREAD[i]; return foot - high * (n ? s.past[n][b] + (s.past[n - 1][b] - s.past[n][b]) * gone : f.bands[b]) }
      c.fillStyle = tint(pal.a, pal.bg, HILLS[n])
      c.beginPath(); c.moveTo(0, h); c.lineTo(0, y(0))
      for (let i = 1; i < BANDS; i++) c.quadraticCurveTo(x(i - 1), y(i - 1), (x(i - 1) + x(i)) / 2, (y(i - 1) + y(i)) / 2)
      c.lineTo(w, y(BANDS - 1)); c.lineTo(w, h); c.closePath(); c.fill()
    }
  }
})

export const VISUALS = Object.entries({ words, tiles, bars, disc, ridge }).map(([id, draw]) => ({ id, name: id, draw }))
/** The choice that moves nothing: the cover as it stands. It is what one gets without choosing. */
export const COVER = 'cover'
/** chosen: the preference; off: a picture given up for this song; list: the pictures there are. -> the id to show */
export const pictureOf = (chosen, { off = null, list = VISUALS } = {}) => chosen !== off && list.some(v => v.id === chosen) ? chosen : COVER
/**
 * The pictures given up. One is tried again with the next song, but a plugin's that was too slow stays off until it is chosen
 * again: a scene can keep the graphics chip busy on every song.
 */
export function createGivenUp () {
  const slow = new Set(); let last = null
  return {
    add (id, song, { late = false, plugin = false } = {}) { last = { id, song }; if (late && plugin) slow.add(id) },
    again (id) { last = null; slow.delete(id) },
    has: (id, song) => slow.has(id) || (!!last && last.id === id && last.song === song)
  }
}
/** The words on a picture's button. list: { id, name, from: its plugin's name, none for Mote's own }. label: what is read aloud, when that is more than the text. */
export const pictureWords = list => list.map(({ id, name, from }) => {
  const twice = list.filter(v => v.name.toLowerCase() === name.toLowerCase()).length > 1
  return { id, from, text: from && twice ? `${name} (${from})` : name, label: from && !twice ? `${name}, from the plugin ${from}` : null }
})
/** What the user is told, once for each picture. */
export const givenUpLine = ({ name, from }, late) => `The picture “${name}”${from ? ` of the plugin ${from}` : ''} ${late ? 'is too slow on this device' : 'does not work here'}. ${late && from ? 'It stays off until you choose it again.' : 'This song shows its cover.'}`

/**
 * What a picture may cost: over 12 ms a frame to draw, or under 25 frames a second whoever is slow (what is drawn is painted
 * later, out of sight of any clock here), on average for 30 frames, it is drawn at half the resolution, then on every second
 * frame. off: even so it stays far over that (`patience` times), and is not worth the battery. hold: each step comes also
 * after so many ms, however few frames those were. -> add(ms, gap: since the frame before)
 * -> { scale, every, off }
 */
export function createBudget ({ limit = 12, late = 40, frames = 30, patience = 3, hold = Infinity } = {}) {
  let avg = 0; let wait = 0; let over = 0; let long = 0
  const now = { scale: 1, every: 1, off: false }
  return (ms, gap = 0) => {
    avg += (ms - avg) * 0.1; wait += (Math.min(gap, 250) - wait) * 0.1
    const much = now.every > 1 ? patience : 1
    over = avg > limit * much || wait > late * much ? over + 1 : 0
    long = over ? long + gap * now.every : 0
    if (over >= frames || long >= hold) {
      if (now.scale === 1) now.scale = 0.5; else if (now.every === 1) now.every = 2; else now.off = true
      over = 0; long = 0; avg = 0; wait = 0
    }
    return now
  }
}

/**
 * The size of the bitmap made of a w × h cover: [w, h], its longer side at most the window's in the screen's pixels, up to
 * two to one. The window's, for the stage has no size while the queue lies over it. null: there is nothing to take.
 */
export function artSize (w, h, { wide, high, ratio = 1 }) {
  if (!(w > 0 && h > 0)) return null
  const k = Math.min(1, Math.max(wide, high, 1) * Math.min(2, ratio || 1) / Math.max(w, h))
  return [w, h].map(v => Math.max(1, Math.round(v * k)))
}

// A plugin's picture may only be a little slower: what Mote did not write cannot be trusted to be worth it.
const STRANGER = { patience: 1.25, hold: 1500 }
const SETTLE = 2 // seconds it goes on after a pause: the bars come down

/**
 * canvas: any, sized by the page's CSS. visuals(): the pictures there are. song(): { key, title, artist, album, art, pal }.
 * state(): { shown, playing, at, dur }. read(): the sound (soundtap.js) or null. still(): reduced motion, one picture per song.
 * strong(): the system asks for more contrast. failed(id, slow): a picture was given up for this song, broken or too slow.
 * frame, cancel, now, ratio: the browser's requestAnimationFrame, cancelAnimationFrame, performance.now, devicePixelRatio.
 * -> { show(id), wake(), stop(), free(): stop, and give the canvas's memory back }. It stops by itself when there is nothing
 * to move; wake() after anything has changed.
 */
export function createStage ({ canvas, visuals = () => VISUALS, song, state, read = () => null, still = () => false, strong = () => false, failed = () => {}, frame, cancel, now, ratio = () => 1 }) {
  const c = canvas.getContext('2d')
  let spend = null
  let budget = { scale: 1, every: 1 }
  let id = null; let raf = 0; let last = null; let t = 0; let rest = 0; let count = 0
  let calmed = newCalm(); let own = {}; let drawn = ''; let art = null; let broken = null; let hears = false
  const stop = () => { if (raf) cancel(raf); raf = 0; last = null }
  const next = () => { raf = frame(step) }
  const afresh = () => { broken = null; spend = null; budget = { scale: 1, every: 1 } }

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
      stop()
      return broken === v ? failed(v.id, false) : undefined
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
    spend ||= createBudget(v.from ? STRANGER : {})
    budget = spend(now() - from, gap / budget.every)
    if (budget.off && broken !== v) {
      console.warn('picture off, too slow:', v.id)
      broken = v
      ground(c, canvas.width, canvas.height, on.pal)
    }
    if (broken === v) { stop(); return failed(v.id, budget.off) }
    if (rest < SETTLE) next(); else stop()
  }
  return {
    show (to) {
      if (to !== id) { id = to; own = {}; calmed = newCalm(); afresh() }
      this.wake()
    },
    wake () { rest = 0; if (!raf) next() },
    stop,
    free () { stop(); canvas.width = canvas.height = 1; drawn = '' }
  }
}
