// What a picture knows of the sound: 24 bands, a level, bass, mid, treble, a beat and the wave, from an analyser's arrays or,
// where the browser gives no sound, from the song's clock. Pure: soundtap.js reads the sound, visuals.js draws.
//
// calm() is the limit on flashing (WCAG 2.3.1: at most three flashes a second, a flash being a pair of opposite changes of
// 10 % in luminance over 21,824 px² or more). Every picture gets its values from it, a plugin's too. A large shape that grows
// and shrinks is a flash as much as one that lights up, so a value comes at two paces:
//   fast    only what is painted in `a` straight on the bare `bg` (palette.js keeps those two under 10 % apart), with nothing
//           see-through over it, which would move them apart: pace(f, 'a')
//   slow    everything else, size and place as well as brightness: pace(f, 'b')
//   quick   thin marks in any colour are fast too, while all of them in a frame together stay under QUICK px²: quick(f, area)
// The beat is the same at both: never more than 2.5 a second.
export const BANDS = 24
export const FFT = 2048 // at 1,024 the lowest bands would share their bins
export const WAVE = 128
export const QUICK = 10000

const LOW = 45; const HIGH = 16000 // Hz, the middle of the first band and of the last
const STEP = (HIGH / LOW) ** (1 / (BANDS - 1))
const clamp = v => v > 0 ? Math.min(1, v) : 0 // NaN: 0
const mean = (a, from, to) => { let s = 0; for (let i = from; i <= to; i++) s += a[i]; return s / (to - from + 1) }

/** Where a frequency stands among the bands: 0 is the middle of the first, BANDS - 1 of the last. */
export const bandAt = hz => Math.log(hz / LOW) / Math.log(STEP)

// which bins a band covers, and how much of each: [[bin, share], …] per band
function shares (bins, rate) {
  const hz = rate / 2 / bins
  return Array.from({ length: BANDS }, (_, i) => {
    const mid = LOW * STEP ** i / hz
    // the first bin is 0 Hz and hears nothing: at a high rate the lowest bands lie in it, and listen to the one above
    const lo = Math.max(0.5, mid / Math.sqrt(STEP)); const hi = lo + mid * (Math.sqrt(STEP) - 1 / Math.sqrt(STEP))
    const of = []
    for (let k = Math.max(1, Math.round(lo)); k <= Math.round(hi) && k < bins; k++) of.push([k, Math.min(hi, k + 0.5) - Math.max(lo, k - 0.5)])
    return of
  })
}
let table = { key: '', of: [] }

const FLOOR = -62; const RANGE = 48; const TILT = 1.5 // dB; dB an octave from 1 kHz: music falls off towards the treble
/** db: getFloatFrequencyData, of a context at `rate`. -> 24 values from 0 to 1 */
export function bandsOf (db, rate) {
  const key = db.length + ':' + rate
  if (table.key !== key) table = { key, of: shares(db.length, rate) }
  return table.of.map((of, i) => {
    let power = 0
    for (const [k, share] of of) if (db[k] > -200) power += share * 10 ** (db[k] / 10)
    return power > 0 ? clamp((10 * Math.log10(power) + TILT * Math.log2(LOW * STEP ** i / 1000) - FLOOR) / RANGE) : 0
  })
}

/** time: getFloatTimeDomainData. -> 128 points from -1 to 1, from where the sound rises through zero, so it stands still. */
export function waveOf (time) {
  const n = Math.max(1, Math.floor(time.length / 2 / WAVE))
  let from = 0
  for (let i = 1; i < time.length - n * WAVE; i++) if (time[i - 1] < 0 && time[i] >= 0) { from = i; break }
  return Array.from({ length: WAVE }, (_, k) => {
    let s = 0
    for (let i = 0; i < n; i++) s += time[from + k * n + i] || 0
    return Math.max(-1, Math.min(1, s / n))
  })
}

/** No sound data: the same values, moved by the song's place alone (seconds), slowly. It does not pretend to hear. */
export function clockForm (at, dur) {
  const t = at > 0 ? at : 0
  const swell = dur > 0 ? 0.8 + 0.4 * Math.sin(Math.PI * Math.min(1, t / dur)) : 1
  return {
    bands: Array.from({ length: BANDS }, (_, i) => swell * (0.3 + 0.16 * Math.sin(t * 0.5 + i * 0.42))),
    wave: Array.from({ length: WAVE }, (_, k) => 0.12 * Math.sin(Math.PI * 4 * k / WAVE + t)),
    beat: 0.5 + 0.5 * Math.sin(t * 0.6)
  }
}

export const BEAT = { gap: 0.4, rise: 0.15, fall: 0.18 } // seconds: 2.5 a second at the most
const SLOW = 0.35 // seconds, twice over: a swing of three a second keeps about a twentieth of its size

export const newCalm = () => ({ fast: Array(BANDS).fill(0), one: Array(BANDS).fill(0), two: Array(BANDS).fill(0), usual: 0, since: Infinity, from: 0, beat: 0, given: [0, 0] })

const parts = b => ({ level: mean(b, 0, BANDS - 1), bass: mean(b, 0, 4), mid: mean(b, 9, 15), treble: mean(b, 18, 23) })
/**
 * s: newCalm(), changed. raw: { bands, wave, beat: only the clock form's, else it is found in the bass }. dt: seconds since
 * the last. -> one frame: { bands, wave, level, bass, mid, treble, beat, heard, slow: { the same but the wave }, room: what
 * is left of QUICK }. A picture reads it through pace() and quick().
 */
export function calm (s, raw, dt) {
  const d = dt > 0 ? Math.min(dt, 0.25) : 0
  const up = 1 - 0.45 ** (d * 60); const down = 1 - 0.86 ** (d * 60) // fast up, slower down, as a meter does
  const k = 1 - Math.exp(-d / SLOW)
  for (let i = 0; i < BANDS; i++) {
    const v = clamp(raw.bands[i])
    s.fast[i] += (v - s.fast[i]) * (v > s.fast[i] ? up : down)
    s.one[i] += (v - s.one[i]) * k
    s.two[i] += (s.one[i] - s.two[i]) * k
  }
  const heard = raw.beat == null
  if (heard) {
    const now = mean(Array.from({ length: 5 }, (_, i) => clamp(raw.bands[i])), 0, 4)
    s.since += d
    if (now > s.usual + 0.08 && s.since >= BEAT.gap) { s.since = 0; s.from = s.beat }
    s.usual += (now - s.usual) * (1 - Math.exp(-d / 0.8))
    const to = s.since < BEAT.rise ? s.from + (1 - s.from) * s.since / BEAT.rise : Math.exp(-(s.since - BEAT.rise) / BEAT.fall)
    s.beat = Math.max(to, s.beat * Math.exp(-d / BEAT.fall)) // the clock may have left it high
    s.given = [s.beat, s.beat]
  } else {
    s.given[0] += (clamp(raw.beat) - s.given[0]) * k
    s.given[1] += (s.given[0] - s.given[1]) * k
    s.beat = s.given[1]
    s.since = Infinity
  }
  const wave = Array.from({ length: WAVE }, (_, i) => Math.max(-1, Math.min(1, raw.wave?.[i] || 0)))
  return { bands: [...s.fast], wave, ...parts(s.fast), beat: s.beat, heard, slow: { bands: [...s.two], ...parts(s.two), beat: s.beat }, room: QUICK }
}

/** The values a shape of this colour may follow. `a` only on the bare ground: in front of anything else it is as any other. */
export const pace = (f, color) => color === 'a' ? f : f.slow
/**
 * The values for thin marks in any colour. area: px² that can change at once, so the marks at their largest, and twice that
 * when they move, since the place they leave changes too. What is asked for in one frame counts together.
 */
export function quick (f, area) {
  if (!(area >= 0 && area < f.room)) return f.slow
  f.room -= area
  return f
}

/** The frame with nothing fast in it, for colours further apart (palette.js stronger). */
export const steady = f => ({ ...f, ...f.slow, wave: f.wave.map(() => 0) })

/** One picture that stands still (reduced motion): the clock form, settled. */
export function stillFrame () {
  const s = newCalm(); let f
  for (let n = 0; n < 40; n++) f = calm(s, clockForm(12.3, 0), 0.25)
  return f
}
