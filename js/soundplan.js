// A film's converted sound (fixaudio.js PcmPlayer): what to convert next, how much must be ready before the film
// plays, and where each piece lies in the audio clock's samples. Pure, so it is unit-tested.
//
// Converting is quick; the wait is for the film's bytes. So sound is kept in cells of 2 s, and one run of the
// converter makes several: one cell first, then more as the sound gets ahead, up to 10 s. The audio dock and
// files copied whole keep one 10 s chunk a run and 20 s ahead (cell = run = 10 everywhere here).

export const CELL = 2 // s of film in a cell
export const RUN = 10 // s of film the longest run covers
export const AHEAD = 90 // s converted past the playhead, then the converter rests
export const LEAST = 5 // s of sound ahead that are enough when the film arrives much faster than it plays
export const UNSURE = 20 // the same while the supply was seen only for a moment: it may come in bursts
const BEFORE = 20 // s the hold was before: up to the end of a 10 s chunk, so 20 s from the start of a film, 20 to 30 s elsewhere
// the most asked for at t: never more than that, or a film on a slow line would start later than it did
const mostAt = (t, run) => Math.ceil((t + BEFORE) / run) * run - t
export const PEAKS = 8 // peaks a second kept for drawing

const MARGIN = 0.75 // the share of the measured supply counted on: it changes, and the picture's own read shares it
const SPARE = 2 // s of sound that must still be ahead when the next run is done
const HORIZON = 120 // s of film looked ahead: one busy scene must not be mistaken for the whole film
const WINDOW = 20000 // ms of reading the supply is averaged over
const SHARED = 2 // times a slice's own speed the film may really arrive at
const AT_ONCE = 2000 // ms of reading that are more than a disk needs
const HINT = 5000 // ms the network's rate is averaged over: it comes in pieces
const BURST = 10000 // ms of reading after which the supply is believed
const PAUSE = 1000 // ms without a byte that are no more than the wait for a piece
const SLACK = 8 // s of sound to have beyond the longest pause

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

/**
 * How fast the film's bytes arrive. add(bytes, ms): a slice was read. rate(hint, hand) -> bytes/s, null before the
 * first read. hint: what the network brings now, null when the file is all here. hand: { bytes, ms } of the read under
 * way: one that stands still makes the supply slower while it stands. A read of what is on disk already says
 * nothing of what comes after it, so it never counts for more than the network. A read is also slower than the
 * film arrives, as the picture's own read takes turns with it and whole pieces move for a part: twice its speed
 * may count, not more, as the network may be busy with other files. Reads that take their time while the network
 * is said to bring nothing do not come from it: then only they count.
 * least(hint, hand): seconds of sound below which its rate is not believed. A source that brings the film in bursts
 * looks fast at first, so until it was seen for a while the film starts as late as with any; then its longest pause,
 * and a little more, must be ready. quiet(ms): so long came no byte while one was waited for; hand.quiet the same, still going on.
 */
export function createSupply (now = Date.now) {
  let reads = []; let hints = []; let pause = 0
  const sum = (hand, k) => reads.reduce((n, r) => n + r[k], hand?.[k] || 0)
  // the mean over the last seconds, each figure counted for as long as it stood: neither a dip between two pieces nor
  // the jump as one lands is the rate. Nothing before the first byte came counts
  const network = (hint, at) => {
    if (hints.length || hint > 0) hints.push({ at, v: hint })
    while (hints.length > 1 && at - hints[1].at >= HINT) hints.shift()
    if (!hints.length) return 0
    const from = Math.max(at - HINT, hints[0].at)
    if (at <= from) return hint
    return hints.reduce((n, h, i) => n + h.v * ((hints[i + 1]?.at ?? at) - Math.max(h.at, from)), 0) / (at - from)
  }
  return {
    add (bytes, ms) {
      reads.push({ bytes, ms: Math.max(1, ms) })
      while (reads.length > 1 && sum(null, 'ms') - reads[0].ms >= WINDOW) reads.shift()
    },
    quiet (ms) { pause = Math.max(pause, ms) },
    reset () { reads = []; pause = 0 },
    least (hint = null, hand = null) {
      if (hint === null) return LEAST
      const gap = Math.max(pause, hand?.quiet || 0)
      return Math.max(sum(hand, 'ms') >= BURST ? LEAST : UNSURE, gap > PAUSE ? Math.ceil(gap / 1000) + SLACK : 0)
    },
    rate (hint = null, hand = null) {
      const net = hint === null ? null : network(hint, now())
      if (!reads.length) return null
      const spent = sum(hand, 'ms')
      const read = sum(hand, 'bytes') / spent * 1000
      if (net === null) { hints = []; return read }
      return net === 0 && spent >= AT_ONCE ? read : Math.min(read * SHARED, net)
    }
  }
}

/**
 * Seconds of sound to have ready before the film plays: the least with which it would not stop again in the next
 * two minutes, from the film's own index and the supply, between `least` and `most` (mostAt).
 * reach(t): the byte up to which the file must be read for the sound until t. supply: bytes/s; rate: playing
 * speed; work: s of converting for a second of film.
 */
export function holdNeeded ({ t, reach, supply, last, rate = 1, work = 0, cell = CELL, run = RUN, ahead = AHEAD, least = LEAST, most = mostAt(t, run) }) {
  const v = supply * MARGIN
  const end = (last + 1) * cell
  const lasts = h => {
    const base = reach(t + h)
    let to = t + h; let clock = 0
    while (to < end && to - t < HORIZON) {
      const left = to - t - clock * rate
      if (left > ahead - run) return true
      const n = grown(left, cell, run) * cell
      clock = Math.max(clock, (reach(Math.min(end, to + n)) - base) / v) + n * work
      if (to - t - clock * rate < SPARE) return false
      to += n
    }
    return true
  }
  for (let h = Math.min(most, Math.ceil(least * Math.max(1, rate))); h < most; h++) if (lasts(h)) return h
  return most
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
