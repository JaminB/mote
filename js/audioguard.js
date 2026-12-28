// Keeping sound going: what to do when a chunk of converted audio fails or comes out short, when a stream
// stops delivering, and when a video's own sound disappears. Pure decisions; fixaudio.js and app.js act on them.

// ffmpeg.wasm leaks a fixed amount of memory on every run and dies with "memory access out of bounds" on the
// 122nd, whatever the file (measured with the vendored core). Start a fresh one long before that.
export const CORE_CHUNKS = 50
export const RETRIES = 2 // times a chunk that cannot be converted is tried again, each time in a fresh converter
export const MAX_LOST = 6 // chunks of 10 s in a row replaced by silence before giving up and saying so
const SLACK = 0.2 // s a chunk may miss at the end of a file and still count as whole

const known = d => Number.isFinite(d) && d > 0

/**
 * One file's conversion, chunk by chunk. Only the file's duration says where the audio ends: a short or
 * failed chunk in the middle is a gap, and the sound has to come back after it. until: seconds the film surely has,
 * for one whose duration is not known.
 * chunk: seconds of one chunk. A run of the converter may make n of them (soundplan.js): what the leak and the
 * retries count is runs, what is lost is counted in seconds.
 */
export function createChunkPlan ({ chunk, duration = null, until = 0, used: before = 0 }) {
  const last = known(duration) ? Math.max(0, Math.ceil((duration - SLACK) / chunk) - 1) : Infinity
  const sure = Math.ceil((until || 0) / chunk) - 1 // the last chunk that is surely not after the end: until is in it
  const tries = new Map() // chunk -> conversions that failed
  const waits = new Map() // chunk -> reads that failed: these do not use up its conversions
  let used = before; let good = 0; let lost = 0 // before: runs a converter kept from an earlier player made
  return {
    last,
    needsRestart: () => used >= CORE_CHUNKS,
    runs: () => used,
    restarted () { used = 0 },
    again () { used++ }, // a run whose sound is not taken
    /**
     * A run of n chunks from idx finished with this many seconds of sound; gap: its slice holds none, which is not the end.
     * -> { pad: fill up the ones before the last, last: index of the final chunk }
     */
    converted (idx, seconds, n = 1, gap = false) {
      used++; tries.delete(idx); waits.delete(idx); lost = 0
      if (seconds > 0) good++
      if (last !== Infinity) return { pad: idx < last, last }
      if (gap || idx + n - 1 <= sure) return { pad: true, last }
      if (seconds >= n * chunk - SLACK) return { pad: false, last }
      const end = seconds > 0 ? idx + Math.max(1, Math.ceil((seconds - SLACK) / chunk)) - 1 : idx - 1
      return { pad: end < sure, last: Math.max(end, sure) }
    },
    /**
     * kind 'read': the bytes did not arrive (peers come and go: keep trying, the loader says it is waiting);
     * 'fatal': the file has no audio ffmpeg can read; anything else: the converter failed.
     * -> { act: 'retry', delay ms, restart } | { act: 'silence', restart } | { act: 'fail' }
     */
    failed (idx, kind, n = 1) {
      used++
      const count = kind === 'read' ? waits : tries
      const again = (count.get(idx) || 0) + 1
      count.set(idx, again)
      if (kind === 'read') return { act: 'retry', delay: Math.min(15000, 500 * 2 ** (again - 1)), restart: false }
      if (kind === 'fatal' && !good) return { act: 'fail' }
      if (again <= RETRIES) return { act: 'retry', delay: 0, restart: true }
      tries.delete(idx)
      lost += n * chunk
      if (!good || lost >= MAX_LOST * 10) return { act: 'fail' }
      return { act: 'silence', restart: true }
    }
  }
}

// Matroska's names of the codecs browsers mostly cannot play, and what each is called in a MIME type
const CODECS = [[/^A_EAC3$/, ['ec-3']], [/^A_AC3(?:\/|$)/, ['ac-3']], [/^A_DTS(?:\/|$)/, ['dtsc', 'dtse', 'dtsh', 'dtsl']], [/^A_(?:TRUEHD|MLP)$/, ['mlpa']]]
const HEADER_WAIT = 3000 // ms a header still has to answer once the probe could not tell
const BOXES = ['audio/mp4', 'video/mp4', 'video/x-matroska']

/**
 * What a film's header says about its sound (mkv.js audioCodecs). can(mime): the browser says it may play that.
 * -> 'silent': every audio track is one this browser cannot play. A browser skips such a track for one it can
 * play, so one other track is enough for null: ask by playing (also with no audio track, or codecs unknown).
 */
export function headerVerdict (codecs, can) {
  if (!codecs?.length) return null
  const dead = c => { const names = CODECS.find(([re]) => re.test(c))?.[1]; return !!names && !names.some(n => BOXES.some(b => can(`${b}; codecs="${n}"`))) }
  return codecs.every(dead) ? 'silent' : null
}

/**
 * Whether a film's sound plays, by the first way that knows: its header, header(signal) -> 'silent' | null, or
 * playing a little of it, probe(signal) -> 'ok' | 'silent' | 'unknown'. The header is asked first. The probe starts
 * once that gives no answer, or once `ready` settles (the film is there: a header read that hangs must not hold it
 * up). Before that it would only hold one more of the browser's six connections to the bridge, and a film whose data
 * does not come would keep the next window waiting. A probe that cannot tell gives the header `wait` ms more. What is
 * not needed is stopped, both when signal aborts (the player closed): 'unknown' then.
 */
export async function soundVerdict ({ header, probe, ready, signal = null, wait = HEADER_WAIT }) {
  if (signal?.aborted) return 'unknown'
  const stop = new AbortController()
  const never = new Promise(() => {})
  let timer; let leave
  const left = new Promise(resolve => { leave = () => resolve('unknown') })
  signal?.addEventListener('abort', leave)
  try {
    const head = header(stop.signal).catch(() => null)
    const known = head.then(v => v || never)
    const start = Promise.race([ready, head.then(v => v ? never : null)])
    const played = start.then(() => stop.signal.aborted ? never : probe(stop.signal))
    const late = () => new Promise(resolve => { timer = setTimeout(() => resolve('unknown'), wait) })
    return await Promise.race([left, known, played.then(v => v !== 'unknown' ? v : Promise.race([head.then(h => h || v), late()]))])
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', leave); stop.abort() }
}

/**
 * Waits until a media element knows its file. -> true; false when it cannot play it (its error may have come
 * before or come now) or signal aborts: the wait would never end. An error event without an error is not about
 * the file (stages.js mediaFailed): the wait goes on.
 */
export function hasMetadata (v, signal) {
  if (v.error || signal?.aborted) return Promise.resolve(false)
  if (v.readyState >= 1) return Promise.resolve(true)
  return new Promise(resolve => {
    const ends = [[v, 'loadedmetadata', () => end(true)], [v, 'error', () => { if (v.error) end(false) }], ...(signal ? [[signal, 'abort', () => end(false)]] : [])]
    const end = ok => { for (const [t, ev, fn] of ends) t.removeEventListener(ev, fn); resolve(ok) }
    for (const [t, ev, fn] of ends) t.addEventListener(ev, fn)
  })
}

/**
 * read(start, length) that never hands back fewer bytes than asked for. A short read (a stalled download cut
 * off by a timeout) must never reach the converter: it would look like the end of the audio. Tries again, then
 * fails with kind 'read' (createChunkPlan waits those out). A cancelled read (AbortError) passes as it is.
 * options (a signal, a byte count: app.js convertSource) go to read untouched.
 */
export function exactReader (read, tries = 3) {
  const fault = message => Object.assign(new Error(message), { kind: 'read' })
  return async (start, length, more) => { // more.ms: a time limit, and then there is one try
    for (let i = 0; i < (more?.ms ? 1 : tries); i++) {
      const b = await read(start, length, more).catch(e => { throw e?.name === 'AbortError' ? e : fault(e?.message || String(e)) })
      if (b.length === length) return b
    }
    throw fault('could not read the file (download stalled)')
  }
}

/**
 * Watches a playing media element and says when to load its stream again: no progress for a while (a stream
 * can die without any error), or an error after it had been playing. Waits longer after each try, so slow
 * peers are not disturbed; progress starts it over.
 */
export function createStreamGuard ({ first = 8000, max = 120000, errors = 3 } = {}) {
  let t = null; let since = 0; let wait = first; let failures = 0; let place = null
  return {
    /** playing: should be moving now (not paused, ended, seeking or held). -> true: reload */
    sample ({ t: at, playing, now }) {
      if (!playing) { t = null; return false }
      if (t === null) { t = at; since = now; return false }
      if (at !== t) {
        // a jump is a seek (or a reload going back to its place), not playback
        if (at > t && at - t < 5) { place = at; wait = first; failures = 0 }
        t = at; since = now
        return false
      }
      if (now - since < wait) return false
      since = now; wait = Math.min(max, wait * 2)
      return true
    },
    /** The element reported an error. -> ms to wait before a reload, or null: give up (never played, or it keeps failing) */
    error () { return place !== null && ++failures <= errors ? 1000 * 2 ** (failures - 1) : null },
    get played () { return place !== null },
    /** Where playback last really moved: the place to return to when the element has lost its own. */
    get place () { return place ?? 0 }
  }
}

/**
 * Sound that stops while the picture goes on: no audio decoded over `quiet` seconds of playback. First a nudge
 * (a seek to the same spot restarts the browser's audio decoder), then converting it ourselves; not near the
 * end, where a soundtrack may simply be over.
 * sample({ t, bytes, duration }) about once a second while playing -> null | 'nudge' | 'convert'
 */
export function createSoundWatch ({ quiet = 15 } = {}) {
  let at = null; let seen = null; let silent = 0; let nudged = false
  return {
    sample ({ t, bytes, duration }) {
      const step = at === null ? 0 : t - at
      at = t
      if (seen === null || bytes !== seen) { if (seen !== null && bytes > seen) nudged = false; seen = bytes; silent = 0; return null }
      if (step > 0 && step < 5) silent += step // a jump is a seek, not playback
      if (silent < quiet) return null
      silent = 0
      if (known(duration) && t > duration * 0.9) return null
      if (nudged) return 'convert'
      nudged = true
      return 'nudge'
    }
  }
}
