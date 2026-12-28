// A film's converted sound (fixaudio.js PcmPlayer): what to convert next, how much must be ready before the film
// plays, and where each piece lies in the audio clock's samples. Pure, so it is unit-tested.
//
// Converting is quick; the wait is for the film's bytes. So sound is kept in cells of 2 s, and one run of the
// converter makes several: one cell first, then more as the sound gets ahead, up to 10 s. The audio dock and
// files copied whole keep one 10 s chunk a run and 20 s ahead (cell = run = 10 everywhere here).

export const CELL = 2 // s of film in a cell
export const RUN = 10 // s of film the longest run covers
export const AHEAD = 90 // s converted past the playhead, then the converter rests
const BEFORE = 20 // s that must be ready before it plays, up to the end of a 10 s chunk

/** Seconds of sound to have ready before the film plays from t: 20 from its start, 20 to 30 elsewhere, as with 10 s chunks. */
export const holdAt = t => Math.ceil((t + BEFORE) / RUN) * RUN - t

export const PEAKS = 8 // peaks a second kept for drawing

const firstMissing = ({ t, has, last, cell = CELL, ahead = AHEAD }) => {
  const at = Math.floor(t / cell)
  for (let i = at; i <= Math.min(last, at + Math.ceil(ahead / cell)); i++) if (!has(i)) return i
  return null
}
// cells of a run that starts `a` seconds past the playhead: no longer than the sound there is to wait on
const grown = (a, cell, run) => Math.max(1, Math.min(Math.round(run / cell), Math.ceil(a / cell)))

/**
 * The next run: { idx (its first cell), n (cells) }, or null when there is nothing to do yet.
 * has(i): cell i is there; last: the film's last cell; waiting: the film stands still until `need` seconds are
 * ready, so only what that needs is asked for. While it plays, a run starts only once a whole one fits.
 */
export function nextRun ({ t, has, last, cell = CELL, run = RUN, ahead = AHEAD, waiting = false, need = 0 }) {
  const idx = firstMissing({ t, has, last, cell, ahead })
  if (idx === null) return null
  const a = Math.max(0, idx * cell - t)
  if (cell < run && a > ahead - run) return null
  let want = grown(a, cell, run)
  if (waiting && a > 0 && a < need) want = Math.min(want * 2, Math.round(run / cell), Math.ceil((need - a) / cell))
  let n = 1
  while (n < want && idx + n <= last && !has(idx + n)) n++
  return { idx, n }
}

/** Is a run being read still the one wanted? Not once the first cell missing after the playhead lies outside it. */
export function stillWanted ({ idx, n }, where) {
  const i = firstMissing(where)
  return i !== null && i >= idx && i < idx + n
}

/* --------------------------------------------------------------- the sample grid */

// Cell i starts at this sample of the sound made at `rate`. Whole samples from one origin, so the cells of a run,
// and two runs at normal speed, meet exactly: a start between two samples is resampled and heard as a tick.
const sampleAt = (i, cell, rate, sr) => Math.round(i * cell / rate * sr)

/** Samples of cell i, and where they begin in the sound of a run that starts at cell `from`. */
export function cellSamples (i, { from = i, cell = CELL, rate = 1, sr }) {
  const a = sampleAt(i, cell, rate, sr)
  return { at: a - sampleAt(from, cell, rate, sr), length: sampleAt(i + 1, cell, rate, sr) - a }
}

/**
 * Where a cell plays, on whole samples. length: its samples, made at crate; rate: the element's speed now; mb / cb:
 * a media time and the audio-clock time it is heard at; now: the audio clock. first / tail: it begins / ends its run.
 * -> null (over, or made for another speed) | { when, offset, speed, end, fadeIn, fadeOut } in seconds. Only a
 * stretched run's own ends, and a start inside one, are faded: they do not meet what is beside them.
 */
export function placeCell ({ i, cell = CELL, length, crate = 1, rate = 1, mb, cb, now, sr, first = false, tail = false, ramp = 0 }) {
  if (crate !== rate) return null
  const zero = Math.round(cb * sr) - Math.round(mb / rate * sr)
  const at = zero + sampleAt(i, cell, rate, sr)
  const start = Math.max(at, Math.round(cb * sr), Math.ceil(now * sr))
  if (start >= at + length) return null
  const fade = rate === 1 ? 0 : ramp
  return { when: start / sr, offset: (start - at) / sr, speed: 1, end: (at + length) / sr, fadeIn: first || start > at ? fade : 0, fadeOut: tail ? fade : 0 }
}

/** The larger channel's peaks, `count` over the whole piece, 0 to 255: the shape of the sound, for the loader. */
export function peaksOf (l, r, count) {
  const out = new Uint8Array(count)
  for (let k = 0; k < count; k++) {
    let m = 0
    for (let i = Math.floor(k * l.length / count), z = Math.floor((k + 1) * l.length / count); i < z; i++) m = Math.max(m, Math.abs(l[i]), Math.abs(r[i]))
    out[k] = Math.min(255, Math.round(m * 255))
  }
  return out
}

/* --------------------------------------------------------------- the converter's download */

export const CORE_BYTES = 32232419 // vendor/ffmpeg/ffmpeg-core.wasm: a compressed answer's length says less than what arrives

/** Bytes the converter's download will hand over, from the answer's headers. */
export const coreTotal = headers => (!headers.get('content-encoding') && Number(headers.get('content-length'))) || CORE_BYTES
