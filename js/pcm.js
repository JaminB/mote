// The converter's decisions (fixaudio.js PcmPlayer): the ffmpeg arguments for one chunk, and where each chunk
// of converted sound goes on the media element's timeline. Pure, so it is unit-tested.
//
// Speed: a chunk is converted at the element's playback rate with ffmpeg's atempo, which keeps the pitch, so
// it plays at 1 and lasts chunk / rate seconds. A chunk made at another rate (the speed just changed) still
// plays, resampled, until it is converted again.

export const RAMP = 0.006 // s of fade at each end of a stretched chunk

/** The speed chunks are made at: the element's rate (0 or nonsense counts as 1), to three decimals. */
export const chunkRate = r => (r > 0 && Number.isFinite(r)) ? Math.round(r * 1000) / 1000 : 1

/** Ask a file's length again after this failure? Only when the converter was stopped under it (the theater). */
export const probeAgain = (err, attempt, tries = 3) => attempt < tries && /terminate/i.test(err?.message || '')

/**
 * Did a run fail only because its slice holds no sound? A gap in a DTS track, or one that starts later, gives ffmpeg
 * no packet to know the format from, and it ends with an error where AC3 gives nothing. Not when packets were there
 * and could not be read; and only for DTS, as a TrueHD track whose every packet is broken gives the same words. log: the run's last lines. The converter is damaged by it: later runs
 * crash or hang, so the next one needs a fresh converter (fixaudio.js convertChunk).
 */
export const soundless = log => log.some(l => /Stream #.* -> #.*\bdts\b/i.test(l)) && log.some(l => /cannot determine format of input stream .* after EOF/i.test(l)) &&
  !log.some(l => /error while decoding|error submitting|invalid data/i.test(l))

/** atempo filters for a rate (each takes 0.5-2, so they are chained beyond that). [] at 1. */
export function atempoChain (rate) {
  if (!(rate > 0) || rate === 1) return []
  const out = []
  let r = rate
  while (r > 2) { out.push('atempo=2'); r /= 2 }
  while (r < 0.5) { out.push('atempo=0.5'); r /= 0.5 }
  out.push('atempo=' + +r.toFixed(6))
  return out
}

/**
 * ffmpeg's arguments for chunk `idx` (interleaved 16-bit stereo PCM at `sr`), or for the n chunks from it on.
 * over: seconds more than that, for the caller to cut: the next run is joined over them, and atempo leaves out a
 * little at the end.
 * lively: say often how far the run is (ffmpeg's own half second is longer than most runs).
 * abs: the input is a slice whose packets keep the file's timestamps (from `start` on): keep them (-copyts)
 * and cut at the absolute time. Otherwise the input is the whole file and ffmpeg seeks in it.
 * gapless: no first_pts (a slice of a file that is only sound; first_pts there dropped far more than the lead).
 * A slice's sound goes to `sr` before that: first_pts and the gap filling misplace it when they also change the
 * rate (44.1 kHz).
 * rate: playback rate; away from 1 the cut is made before atempo (a cut after it would count sped-up time).
 */
export function chunkArgs ({ idx, chunk, sr, path, out, abs = false, start = 0, gapless = false, rate = 1, n = 1, over = 0, lively = false }) {
  const span = n * chunk
  const from = idx * chunk + (abs ? start : 0)
  // time without audio packets (a gap, a track that starts late) becomes silence, so what follows stays in sync
  const fill = gapless ? `aresample=${sr}:async=1` : `${abs ? `aresample=${sr},` : ''}aresample=${sr}:async=1:first_pts=${Math.round((abs ? from : 0) * sr)}`
  const tempo = atempoChain(rate)
  const tail = ['-ac', '2', '-ar', String(sr), '-f', 's16le', '-y', out]
  const say = ['-hide_banner', ...(lively ? ['-stats_period', '0.1'] : [])]
  const pick = ['-map', '0:a:0', '-vn', '-sn', '-dn']
  if (abs && tempo.length) {
    const af = [fill, `atrim=start=${from}:end=${from + span + over}`, 'asetpts=PTS-STARTPTS', ...tempo].join(',')
    return [...say, '-copyts', '-i', path, ...pick, '-af', af, ...tail]
  }
  const cut = ['-ss', String(from), '-t', String(span + over)]
  const af = [fill, ...tempo].join(',')
  return [...say, ...(abs ? ['-copyts', '-i', path, ...cut] : [...cut, '-i', path]), ...pick, '-af', af, ...tail]
}

/** Seconds of sound a chunk converted at `rate` should hold (a short one is padded with silence to this). */
export const chunkSpan = (chunk, rate = 1) => chunk / (rate > 0 ? rate : 1)

const EVEN = 0.005 // s a chunk may miss and still be whole: at most speeds its length is no whole number of samples

/**
 * Seconds of the media timeline covered, contiguously, from t: Infinity once the last chunk is in.
 * chunks: Map idx -> { duration (s of sound), rate (it was made at) }
 */
export function aheadOf (t, chunks, last, chunk) {
  let i = Math.floor(t / chunk); let end = i * chunk
  for (;;) {
    if (i > last) return Infinity
    const b = chunks.get(i)
    if (!b) break
    const s = b.duration * b.rate
    end = i * chunk + (chunk - s < EVEN ? chunk : s); i++
  }
  return Math.max(0, end - t)
}

/**
 * Where a chunk plays. s: its start on the media timeline; duration: its seconds of sound, made at crate;
 * rate: the element's rate now; mb / cb: a media time and the audio-clock time it is heard at; now: the audio
 * clock. -> null (already over) | { when, offset (s into the sound), speed (its playbackRate), end (clock time),
 * ramp (s of fade at each end: a stretched chunk's ends do not meet its neighbours' sample for sample) }
 */
export function placeChunk ({ s, duration, crate = 1, rate = 1, mb, cb, now }) {
  const speed = rate / crate // 1 when it was made at this rate
  if (s + duration * crate <= mb) return null
  let offset = Math.max(0, mb - s) / crate
  let when = cb + (Math.max(s, mb) - mb) / rate
  if (when < now) { offset += (now - when) * speed; when = now } // late: skip into the buffer
  if (offset >= duration) return null
  return { when, offset, speed, end: when + (duration - offset) / speed, ramp: crate === 1 ? 0 : RAMP }
}

/** Chunks kept around the playhead's chunk pi: some behind for small rewinds, none past what is converted ahead. */
export const keepChunk = (k, pi, { back, ahead, chunk }) => k >= pi - back / chunk && k <= pi + Math.ceil(ahead / chunk) + 1
