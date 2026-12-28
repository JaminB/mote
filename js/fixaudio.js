// "Fix audio": browsers can't decode AC3 / E-AC3 / DTS / TrueHD audio (typical in MKV WEBRips).
//
// ffmpeg.wasm converts ONLY the first audio track, in short chunks starting at the playhead, to PCM that is
// scheduled through WebAudio in lock-step with the <video>. Video and audio are both held until the converted
// audio is comfortably AHEAD of the playhead, and held again if it ever falls behind (or after a far seek).
// The wasm core (~32 MB) is fetched lazily, the first time this is needed. Video is never re-encoded.
// A film read in pieces is kept in cells of 2 s, several made by one run, and starts with as much ready as 10 s
// chunks gave (soundplan.js holdAt); everything else in chunks of 10 s with 20 s ahead.
// The audio dock uses the same player for files its <audio> cannot load at all (WMA, APE): there the element
// plays a silent stand-in of the same length and is the clock (dockaudio.js).

import { AUDIO_AHEAD } from './stages.js'
import { createChunkPlan } from './audioguard.js'
import { logDuration } from './dockaudio.js'
import { aheadOf, chunkArgs, chunkRate, chunkSpan, keepChunk, placeChunk, probeAgain, soundless, RAMP } from './pcm.js'
import { AHEAD, CELL, JOIN, cellSamples, coreTotal, holdAt, joinRuns, nextRun, placeCell, stillWanted } from './soundplan.js'

export const CH = 10 // seconds of audio per conversion chunk
const SR = 48000
const BACK = 30 // keep this much behind the playhead (for small rewinds)
const CONVERT_TIMEOUT = 120000 // a converter silent for this long on one chunk is hung
const MIN = 3 // below this while playing -> pause both and rebuffer
const MIN_CELLS = 1 // the same with cells: their next run is short
const OVER = 0.1 // s a run makes past its last cell: cut off again, the next run is joined over them
const CELL_TAIL = 0.25 // s read past the last cell: the slicer checks where the next cluster begins (mkv.js)
const MIN_TAIL = 1; const MAX_TAIL = 4 // the same once a run ended early: its sound may be stored further behind the picture (readOn)
const SILENT = 3 // places in a row without any sound: no more tries until there is some, the film's sound may be over

let ff = null
let booting = null // the instance being loaded, so cancel() can stop it too
let loading = null
let sink = null // the log lines of the run going on now (exec)
let onTime = null // told how many seconds the run going on now has made
let queue = Promise.resolve()
let coming = { phase: 'boot' } // how far the converter's own loading is: { phase: 'core', got, total, at } | { phase: 'boot', at }
let kept = null // { f, runs }: a converter a player left loaded for the next one, and the runs it has made
const PROBE_TIMEOUT = 30000
let wasm = null // blob URL of the converter: it is started afresh now and then, which must not need the network

async function core () {
  if (ff) return ff
  if (loading) return loading
  const mine = loading = Promise.resolve().then(async () => {
    const { FFmpeg } = await import('../vendor/ffmpeg/index.js')
    if (!wasm) {
      const r = await fetch(new URL('../vendor/ffmpeg/ffmpeg-core.wasm', import.meta.url))
      if (!r.ok) throw new Error('could not load the converter: ' + r.status)
      const bytes = await download(r)
      // cancelled meanwhile: a newer load makes its own copy, and a second one would never be freed
      if (loading === mine) wasm = URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' }))
    }
    if (loading !== mine) throw new Error('called FFmpeg.terminate()') // cancelled while fetching
    coming = { phase: 'boot', at: Date.now() }
    const f = booting = new FFmpeg()
    f.on('progress', ({ time }) => onTime?.(time / 1e6))
    f.on('log', ({ message }) => { if (sink) { sink.push(message); if (sink.length > 40) sink.shift() } })
    await f.load({
      coreURL: new URL('../vendor/ffmpeg/ffmpeg-core.js', import.meta.url).href,
      wasmURL: wasm
    })
    if (booting === f) { ff = f; booting = null }
    return f
  })
  mine.catch(() => { if (loading === mine) loading = null })
  return mine
}

// The converter's 32 MB, counted as they arrive.
async function download (r) {
  const total = coreTotal(r.headers); const parts = []; let got = 0
  coming = { phase: 'core', got, total, at: Date.now() }
  if (!r.body) return r.arrayBuffer()
  for (const reader = r.body.getReader(); ;) {
    const { value, done } = await reader.read()
    if (done) return new Blob(parts).arrayBuffer()
    parts.push(value); got += value.length
    coming = { phase: 'core', got: Math.min(got, total), total, at: Date.now() }
  }
}

export { core as ffmpeg }
/** How far loading the converter is, in the shape of PcmPlayer's progress. */
const loadProgress = () => ({ ...coming })
export function cancel () { for (const f of [ff, booting]) { try { f?.terminate() } catch { /* already gone */ } } ff = null; booting = null; loading = null }

const fault = (kind, message) => Object.assign(new Error(message), { kind })

// One run at a time, each with its own log: the worker runs them in turn anyway, and the dock may ask a
// file's length while the theater converts a film (its lines must not be taken for the file's).
function exec (f, args, heard = null) {
  const run = queue.then(async () => {
    const log = sink = []
    onTime = heard
    try { return { code: await f.exec(args), log } } finally { if (sink === log) { sink = null; onTime = null } }
  })
  queue = run.catch(() => {})
  return run
}

const GAP = new Uint8Array(0) // what a slice in a gap of the track gives: no sound, and not the end either

/**
 * Convert one chunk to interleaved 16-bit stereo PCM (empty = no audio in that time). Throws when ffmpeg fails.
 * The arguments (pcm.js chunkArgs): abs for a slice of the file that keeps its timestamps, gapless for a
 * slice of a file that is only sound (ASF), rate: made at this speed with the pitch kept, chunk and n: that many
 * chunks of so many seconds, and over. heard(t): t seconds of the sound are made (lively only).
 */
export async function convertChunk (idx, { path = '/in/input', abs = false, start = 0, gapless = false, rate = 1, chunk = CH, n = 1, over = 0, lively = false, heard = null } = {}) {
  const f = await core()
  const out = `/c${idx % 4}.pcm`
  let timer
  const hung = new Promise((resolve, reject) => { timer = setTimeout(() => reject(fault('convert', 'the converter stopped responding')), CONVERT_TIMEOUT) })
  const work = (async () => {
    const { code, log } = await exec(f, chunkArgs({ idx, chunk, n, over, lively, sr: SR, path, out, abs, start, gapless, rate }), heard)
    if (code !== 0 && soundless(log)) { if (ff === f) cancel(); return GAP } // damaged by it (soundless)
    const tail = log.slice(-4).join(' | ')
    if (code !== 0) throw fault(/matches no streams|no audio/i.test(tail) ? 'fatal' : 'convert', 'ffmpeg could not read the audio: ' + tail)
    const data = await f.readFile(out)
    await f.deleteFile(out).catch(() => {})
    return data
  })()
  work.catch(() => {}) // when it lost the race to the timeout
  try { return await Promise.race([work, hung]) } finally { clearTimeout(timer) }
}

// PCM -> AudioBuffer, filled up with silence to `length` samples when that is longer.
function toBuffer (data, length = 0) {
  const n = Math.floor(data.byteLength / 4)
  const buf = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, n, length), sampleRate: SR })
  const l = buf.getChannelData(0); const r = buf.getChannelData(1)
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let i = 0; i < n; i++) { l[i] = dv.getInt16(i * 4, true) / 32768; r[i] = dv.getInt16(i * 4 + 2, true) / 32768 }
  return buf
}

/**
 * The length of a whole file (a copy in temporary storage), as ffmpeg reads it: null when it cannot tell.
 * The dock needs it before anything plays, for the silent stand-in (dockaudio.js). The theater may restart
 * or stop the converter meanwhile: asked again then (pcm.js probeAgain). A run that hangs fails.
 * report(progress): how far loading the converter is.
 */
export async function fileDuration (blob, report = () => {}) {
  const timer = ff ? null : setInterval(() => report(loadProgress()), 250)
  if (!ff) report({ phase: 'boot' })
  try {
    for (let i = 1; ; i++) {
      try { return await probe(blob) } catch (e) { if (!probeAgain(e, i)) throw e }
    }
  } finally { clearInterval(timer) }
}
async function probe (blob) {
  const f = await core()
  await f.createDir('/probe').catch(() => {})
  await f.mount('WORKERFS', { files: [new File([blob], 'input')] }, '/probe')
  let timer
  try {
    const hung = new Promise((resolve, reject) => { timer = setTimeout(() => reject(fault('convert', 'the converter stopped responding')), PROBE_TIMEOUT) })
    // no output named: fails after printing what it read
    const { log } = await Promise.race([exec(f, ['-hide_banner', '-i', '/probe/input']), hung])
    return logDuration(log)
  } catch (e) {
    if (e.kind === 'convert' && ff === f) cancel() // a hung run holds up every one after it
    throw e
  } finally { clearTimeout(timer); await f.unmount('/probe').catch(() => {}) }
}

export class PcmPlayer {
  /**
   * source: either a disk-backed File of the whole media file, or { slicer } for a file read in pieces
   * around the playhead (mkv.js mkvSlicer, asf.js asfSlicer: header(), body(t0, t1), start, duration).
   * media: the <video> to accompany, or the dock's <audio> playing a silent stand-in of the same length.
   * report(progress): progress() while holding, { phase: 'done' } once released, { phase: 'failed', error }.
   * options: duration (s) when the element cannot know it yet; fallback: on failure let the element play on
   * without converted sound (a film's picture is still worth having; the dock's silence is not); cells: short
   * runs, for a Matroska slicer only.
   */
  constructor (source, video, report = () => {}, { duration = null, fallback = true, cells = false } = {}) {
    if (source instanceof Blob) this.file = new File([source], 'input') // mounted read-only; ffmpeg probes content, so no extension needed
    else this.src = source.slicer
    this.duration = duration; this.fallback = fallback
    this.cells = cells && !!this.src
    this.cell = this.cells ? CELL : CH
    this.min = this.cells ? MIN_CELLS : MIN
    this.tail = CELL_TAIL
    this.short = null // the run that ended early and is being made again: { idx, n, secs, tail } with the best so far
    this.tried = new Set() // where runs ended early and are done with: tried once a place
    this.silent = 0 // tries in a row that brought no sound at all
    this.step = { phase: this.src ? 'read' : 'convert', at: Date.now() }
    this.reading = null // the slice being read: { idx, n, got, total, at, stop (an AbortController), dropped }
    this.speed = null; this.fell = false
    this.played = false // sound at the current speed was heard since the last seek or change of speed
    this.v = video; this.report = report
    this.chunks = new Map(); this.lastIdx = Infinity
    this.closed = false; this.holding = false; this.expectPause = false; this.want = false
    this.openContext()
    this.sources = new Set(); this.sched = new Set(); this.cb = 0; this.mb = 0
    this.offs = []
    this.onFail = () => {}
    this.onSound = () => {} // more sound is ready
  }

  openContext () {
    this.ctx = new AudioContext({ sampleRate: SR })
    this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination)
    this.gain.gain.value = this.v.muted ? 0 : this.v.volume
    this.clock = { t: -1, at: Date.now() }
  }

  // The audio output can stop under us: headphones unplugged, a phone call, the system suspending audio.
  // Its clock then stands still. Asking it to resume (schedule) usually does it; if not, open a new one.
  outputStuck () {
    const t = this.ctx.currentTime; const now = Date.now()
    if (t !== this.clock.t) { this.clock = { t, at: now }; return false }
    return now - this.clock.at > 3000
  }

  /** Resolves once enough audio is ready and playback has been released. wantPlay: should we play when ready? */
  start (wantPlay) {
    this.want = wantPlay
    this.hold()
    const v = this.v
    const on = (ev, fn) => { v.addEventListener(ev, fn); this.offs.push(() => v.removeEventListener(ev, fn)) }
    on('play', () => { this.want = true; if (this.holding) { this.expectPause = true; v.pause() } else this.schedule() })
    on('playing', () => { if (!this.holding) this.schedule() })
    on('pause', () => { if (this.expectPause) this.expectPause = false; else this.want = false; this.stopAll() })
    on('waiting', () => this.stopAll())
    on('seeking', () => { this.stopAll(); this.fell = this.played = false; this.moved() })
    on('seeked', () => { if (!this.holding && !v.paused) { if (this.ahead() >= this.min) this.schedule(); else this.hold() } })
    on('ratechange', () => this.rateChanged())
    on('volumechange', () => { this.gain.gain.value = v.muted ? 0 : v.volume })
    on('ended', () => this.stopAll())
    this.gain.gain.value = v.muted ? 0 : v.volume
    this.timer = setInterval(() => this.check(), 250)
    this.run().catch(e => this.fail(e))
    return new Promise(res => { this._ready = res })
  }

  /**
   * keep: leave the converter loaded for the next player (the dock's next file) when it is idle, rather than
   * loading its 32 MB again. One that is busy is stopped.
   */
  destroy ({ keep = false } = {}) {
    this.closed = true
    clearInterval(this.timer)
    this.reading?.stop.abort(); this.wake?.()
    this.offs.forEach(f => f()); this.offs = []
    this.stopAll()
    this._ready?.(); this._ready = null
    this.ctx.close().catch(() => {})
    if (keep && !this.busy && this.f && this.f === ff) {
      if (this.file || this.mounted) this.f.unmount('/in').catch(() => {})
      kept = { f: this.f, runs: this.plan?.runs() ?? 0 }
    } else cancel()
  }

  fail (e) {
    if (this.closed) return
    this.report({ phase: 'failed', error: e.message || String(e) })
    this.destroy()
    this.onFail(e)
    if (this.want && this.fallback) this.v.play().catch(() => {}) // fall back to silent playback rather than a frozen video
  }

  /** The listener paused: also while holding, when the element is paused already and says nothing. */
  pause () {
    this.want = false
    if (!this.v.paused) this.v.pause()
  }

  /** Seconds of contiguous converted audio ahead of the playhead (Infinity once the end is buffered). */
  ahead () { return aheadOf(this.v.currentTime, this.chunks, this.lastIdx, this.cell) }

  /** Seconds that must be ahead before it plays. */
  needed () {
    return this.cells ? holdAt(this.v.currentTime) : AUDIO_AHEAD
  }

  /**
   * What the converter is doing, for the loader (stages.js fixStep) and its picture:
   * {
   *   phase    'core' (its 32 MB arrive) | 'boot' (it starts) | 'read' (the file's bytes arrive) | 'convert'
   *            | 'restart' (a fresh converter, planned or after a crash) | 'retry' (a run failed, once more)
   *   got, total  bytes: of the converter in 'core', of the slice in 'read'. total may grow; absent when unknown
   *   idx, n   the run in hand: cells idx to idx + n - 1, of `cell` seconds each
   *   cell     seconds of film in a cell
   *   t        in 'convert': seconds of film of this run made so far. Only a run longer than 0.1 s says so
   *   at       ms (Date.now) of the last byte, line or change
   *   speed    seconds of film converted in a second by the last run, null before one is done
   *   ready    seconds of sound ahead of the playhead, at most `need` (Infinity: to the end of the film)
   *   need     seconds that must be ready before it plays
   *   behind   it had been playing and the sound ran out
   * }
   */
  progress () {
    const s = this.step; const need = this.needed(); const ahead = this.ahead()
    const more = s.phase === 'core' ? (this.booted ? { phase: 'restart' } : coming) : s.phase === 'read' && this.reading ? { got: this.reading.got, total: this.reading.total, at: this.reading.at } : {}
    return { ...s, ...more, cell: this.cell, speed: this.speed, need, ready: Math.min(need, ahead), behind: this.fell }
  }

  say (phase, more = {}) {
    this.step = { phase, at: Date.now(), ...more }
    if (this.holding) this.report(this.progress())
  }

  // The playhead jumped, or the speed changed: look again now, and let go of a read nobody waits for any more.
  moved () {
    const where = { t: this.v.currentTime, has: i => this.chunks.has(i), last: this.lastIdx, cell: this.cell }
    const same = this.reading && stillWanted(this.reading, where) // the run in hand is of use there too
    if (this.cells && this.reading && !same) { this.reading.dropped = true; this.reading.stop.abort() }
    this.wake?.()
  }

  nap (ms) { return new Promise(resolve => { const t = setTimeout(resolve, ms); this.wake = () => { clearTimeout(t); resolve() } }) }

  // Chunks are made at the speed they play at (pitch kept): another speed needs them made again. Until
  // enough is, the player holds (check), as after a far seek.
  rateChanged () {
    const r = chunkRate(this.v.playbackRate)
    this.played = false
    for (const [k, c] of this.chunks) if (c.rate !== r) this.chunks.delete(k)
    this.moved()
    this.schedule()
  }

  hold () {
    if (!this.holding) {
      this.holding = true
      if (!this.v.paused) { this.want = true; this.expectPause = true; this.v.pause() }
      this.stopAll()
    }
    this.report(this.progress())
  }

  release () {
    this.holding = false; this.fell = false
    this._ready?.(); this._ready = null
    this.report({ phase: 'done' })
    if (this.want) this.v.play().catch(() => {})
  }

  check () {
    if (this.closed) return
    const a = this.ahead()
    if (this.holding) {
      const now = this.progress()
      return a >= now.need ? this.release() : this.report(now)
    }
    if (this.v.paused || this.v.seeking) { this.clock.at = Date.now(); return }
    if (a < this.min) { this.fell = this.played; return this.hold() } // not when no sound played yet: a new speed's is still to be made
    if (this.outputStuck()) {
      this.stopAll()
      this.ctx.close().catch(() => {})
      this.openContext()
      return this.schedule()
    }
    // converted audio for this moment, but nothing queued to play it (a pause that ended without an event)
    if (!this.sources.size && this.chunks.has(Math.floor(this.v.currentTime / this.cell))) return this.schedule()
    const exp = this.mb + (this.ctx.currentTime - this.cb) * this.v.playbackRate
    if (Math.abs(exp - this.v.currentTime) > 0.15) this.schedule() // video clock and audio clock drifted: re-lock
  }

  // A converter ready to work: the loaded one, or a fresh one with the input mounted again.
  async boot () {
    // mid-film a converter that will not load is most likely a network hiccup: wait it out
    if (!ff) this.say('core')
    const f = await core().catch(e => { throw this.chunks.size ? fault('read', e.message) : e })
    this.booted = true
    if (this.f === f) return f
    await f.createDir('/in').catch(() => {})
    if (this.file) await f.mount('WORKERFS', { files: [this.file] }, '/in')
    this.f = f; this.mounted = false
    return f
  }

  restart () { cancel(); this.f = null; this.plan.restarted() }

  async run () {
    const used = kept && kept.f === ff ? kept.runs : 0 // a converter the last player left loaded
    kept = null
    this.plan = createChunkPlan({ chunk: this.cell, duration: this.src?.duration ?? this.duration ?? this.v.duration, until: this.src?.until, used })
    this.lastIdx = this.plan.last
    while (!this.closed) {
      const t = this.v.currentTime
      const pi = Math.floor(t / this.cell)
      // after a seek back, chunks far ahead are no use any more: only memory
      for (const k of this.chunks.keys()) if (!keepChunk(k, pi, { back: BACK, ahead: AHEAD, chunk: this.cell })) this.chunks.delete(k)
      const job = nextRun({ t, has: i => this.chunks.has(i), last: this.lastIdx, cell: this.cell, waiting: this.holding || this.v.paused, need: this.needed() })
      if (!job) { await this.nap(300); continue }
      if (this.short?.idx === job.idx) job.n = this.short.n // made again as it was
      else this.settle()
      const { idx, n } = job
      let made; let rate; let pad = true
      try {
        if (this.plan.needsRestart()) this.restart()
        const r = await this.make(job)
        if (this.closed) return
        rate = r.rate
        const secs = r.data.byteLength / 4 / SR * rate // seconds of the file it covers
        if (this.readOn(job, r.data, secs)) { this.plan.again(); continue }
        const p = this.plan.converted(idx, secs, n, r.data === GAP)
        this.lastIdx = Math.min(this.lastIdx, p.last); pad = p.pad
        if (idx > this.lastIdx) continue
        if (chunkRate(this.v.playbackRate) !== rate) continue // the speed changed meanwhile: made again
        made = r.data
      } catch (e) {
        if (this.closed) return
        const read = this.reading
        if (read?.dropped && e.name === 'AbortError') continue // the playhead went elsewhere: no failure
        read?.stop.abort() // the converter failed while its slice was still coming
        const d = this.plan.failed(idx, e.kind, n)
        console.warn('fix audio', `chunk ${idx}: ${d.act}`, e)
        if (d.act === 'fail') throw e
        if (d.restart) this.restart()
        if (d.act === 'retry') { if (e.kind !== 'read') this.say('retry', job); await this.nap(d.delay); continue }
        made = new Uint8Array(0); rate = chunkRate(this.v.playbackRate)
      } finally { this.reading = null }
      this.keep(job, made, rate, pad)
      this.check()
      this.onSound()
    }
  }

  // A run that ended early may lack sound stored further on: made again with more read. The film keeps the least that
  // brought the most, never under MIN_TAIL again. A run of one cell is tried whatever came before: it can be too short
  // to show sound that is there. -> true: make this run again
  readOn ({ idx, n }, data, secs) {
    if (!this.cells) return false
    const early = data !== GAP && idx + n <= this.lastIdx && secs < n * this.cell + JOIN
    if (secs > JOIN) this.silent = 0
    if (!this.short) {
      if (this.silent >= SILENT && n > 1) return false
      if (!early || this.tail >= MAX_TAIL || this.tried.has(idx + n)) return false
      this.short = { idx, n, secs, tail: Math.max(this.tail, MIN_TAIL) }
    } else if (secs > this.short.secs) Object.assign(this.short, { secs, tail: this.tail })
    if (early && this.tail < MAX_TAIL) { this.tail *= 4; return true }
    if (secs <= JOIN) this.silent++
    this.tried.add(idx + n); this.settle()
    return false
  }

  // No more tries for that run: it is done, or the playhead went elsewhere.
  settle () { if (this.short) { this.tail = this.short.tail; this.short = null } }

  // Cuts a run's sound into its cells, and joins it to the runs beside it.
  keep ({ idx, n }, data, rate, pad) {
    const samples = (from, length) => data.subarray(Math.min(data.length, from * 4), Math.min(data.length, (from + length) * 4))
    for (let i = idx; i < idx + n && i <= this.lastIdx; i++) {
      let part = data; let length = pad ? Math.round(chunkSpan(CH, rate) * SR) : 0; let after = null
      if (this.cells) {
        const at = cellSamples(i, { from: idx, rate, sr: SR })
        part = samples(at.at, at.length)
        length = pad && (i < this.lastIdx || !data.length) ? at.length : 0
        if (i === idx + n - 1) after = toBuffer(samples(at.at + at.length, JOIN * SR), JOIN * SR)
      }
      const buf = toBuffer(part, length)
      const c = { buf, duration: buf.duration, rate, after }
      this.chunks.set(i, c)
      if (i === idx) this.join(i)
      if (after) this.join(i + 1)
      if (!this.holding && !this.v.paused && !this.v.seeking) this.playChunk(i, c)
    }
  }

  // Cell i begins a run: go over into it from what the run before made past its end.
  join (i) {
    const a = this.chunks.get(i - 1); const b = this.chunks.get(i)
    if (a?.after && b && a.rate === b.rate) for (const c of [0, 1]) joinRuns(a.after.getChannelData(c), b.buf.getChannelData(c))
  }

  // While ffmpeg runs for this player: a player destroyed then cannot leave the converter to the next one.
  async converting (work) {
    this.busy = true
    try { return await work } finally { this.busy = false }
  }

  /**
   * One run: its slice is read while the converter still loads, then converted at the speed the film plays at now.
   * -> { data, rate }
   */
  async make (job) {
    const slice = this.src && this.read(job)
    slice?.catch(() => {}) // looked at below, once the converter is there
    const f = await this.boot()
    let args = {}
    if (slice) {
      this.say('read', job)
      const body = await slice
      if (this.closed) return { data: new Uint8Array(0), rate: 1 }
      if (this.mounted) await f.unmount('/in').catch(() => {})
      await f.mount('WORKERFS', { files: [new File([this.head, body], 'input')] }, '/in')
      this.mounted = true
      args = { abs: true, start: this.src.start, gapless: !!this.src.gapless }
    }
    const rate = chunkRate(this.v.playbackRate); const span = job.n * this.cell
    this.say('convert', job)
    const heard = t => { if (t >= 0 && t * rate <= span + 1) this.step = { ...this.step, t: Math.min(span, t * rate), at: Date.now() } }
    const from = performance.now()
    const data = await this.converting(convertChunk(job.idx, { ...args, rate, chunk: this.cell, n: job.n, over: this.cells ? OVER : 0, lively: this.cells, heard }))
    this.speed = span / Math.max(0.001, (performance.now() - from) / 1000)
    return { data, rate }
  }

  /** Matroska or ASF: fetch the header once and just the part covering this run. */
  async read ({ idx, n }) {
    const s = this.src
    const me = this.reading = { idx, n, at: Date.now(), stop: new AbortController(), dropped: false }
    const { signal } = me.stop
    if (!this.head) this.head = new Blob([await s.header({ signal })])
    const t0 = idx * this.cell + s.start
    me.at = Date.now()
    const body = await s.body(t0, t0 + n * this.cell, { signal, tail: this.cells ? this.tail : undefined, onBytes: (got, total) => { me.got = got; me.total = total; me.at = Date.now() } })
    return body
  }

  stopAll () {
    for (const s of this.sources) { try { s.onended = null; s.stop() } catch { /* already stopped */ } }
    this.sources.clear(); this.sched.clear()
  }

  schedule () {
    this.stopAll()
    if (this.closed || this.holding || this.v.paused || this.v.seeking) return
    this.ctx.resume().catch(() => {})
    this.cb = this.ctx.currentTime + 0.06
    this.mb = this.v.currentTime
    for (let i = Math.floor(this.mb / this.cell); ; i++) {
      const b = this.chunks.get(i)
      if (!b) break
      this.playChunk(i, b)
    }
  }

  playChunk (i, c) {
    if (this.sched.has(i)) return
    const at = { rate: chunkRate(this.v.playbackRate), mb: this.mb, cb: this.cb, now: this.ctx.currentTime }
    const p = this.cells
      ? placeCell({ ...at, i, length: c.buf.length, crate: c.rate, sr: SR, ramp: RAMP })
      : placeChunk({ ...at, s: i * CH, duration: c.duration, crate: c.rate })
    if (!p) return
    const src = this.ctx.createBufferSource()
    src.buffer = c.buf; src.playbackRate.value = p.speed
    let out = this.gain
    const fadeIn = p.fadeIn ?? p.ramp; const fadeOut = p.ramp ?? 0
    if (fadeIn || fadeOut) { // a stretched chunk's ends do not meet the next one's sample for sample: fade them
      const g = this.ctx.createGain()
      if (fadeIn) { g.gain.setValueAtTime(0, p.when); g.gain.linearRampToValueAtTime(1, p.when + fadeIn) }
      if (fadeOut) { g.gain.setValueAtTime(1, Math.max(p.when + fadeIn, p.end - fadeOut)); g.gain.linearRampToValueAtTime(0, p.end) }
      g.connect(this.gain); out = g
    }
    src.connect(out)
    src.onended = () => { this.sources.delete(src); if (out !== this.gain) out.disconnect() }
    src.start(p.when, p.offset)
    this.played = true
    this.sources.add(src); this.sched.add(i)
  }
}
