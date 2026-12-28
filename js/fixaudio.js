// "Fix audio": browsers can't decode AC3 / E-AC3 / DTS / TrueHD audio (typical in MKV WEBRips).
//
// ffmpeg.wasm converts ONLY the first audio track, in short chunks starting at the playhead, to PCM that is
// scheduled through WebAudio in lock-step with the <video>. Video and audio are both held until the converted
// audio is comfortably AHEAD of the playhead, and held again if it ever falls behind (or after a far seek).
// The wasm core (~32 MB) is fetched lazily, the first time this is needed. Video is never re-encoded.
// The audio dock uses the same player for files its <audio> cannot load at all (WMA, APE): there the element
// plays a silent stand-in of the same length and is the clock (dockaudio.js).

import { AUDIO_AHEAD } from './stages.js'
import { createChunkPlan } from './audioguard.js'
import { logDuration } from './dockaudio.js'
import { aheadOf, chunkArgs, chunkRate, chunkSpan, keepChunk, placeChunk, probeAgain, soundless } from './pcm.js'

export const CH = 10 // seconds of audio per conversion chunk
const SR = 48000
const AHEAD = 90 // keep converting until this far past the playhead
const BACK = 30 // keep this much behind the playhead (for small rewinds)
const START = AUDIO_AHEAD // buffered seconds needed before (re)starting playback (the loader shows the same rule)
const CONVERT_TIMEOUT = 120000 // a converter silent for this long on one chunk is hung
const MIN = 3 // below this while playing -> pause both and rebuffer

const sleep = ms => new Promise(r => setTimeout(r, ms))

let ff = null
let booting = null // the instance being loaded, so cancel() can stop it too
let loading = null
let sink = null // the log lines of the run going on now (exec)
let queue = Promise.resolve()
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
      const bytes = await r.arrayBuffer()
      // cancelled meanwhile: a newer load makes its own copy, and a second one would never be freed
      if (loading === mine) wasm = URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' }))
    }
    if (loading !== mine) throw new Error('called FFmpeg.terminate()') // cancelled while fetching
    const f = booting = new FFmpeg()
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

export { core as ffmpeg }
export function cancel () { for (const f of [ff, booting]) { try { f?.terminate() } catch { /* already gone */ } } ff = null; booting = null; loading = null }

const fault = (kind, message) => Object.assign(new Error(message), { kind })

// One run at a time, each with its own log: the worker runs them in turn anyway, and the dock may ask a
// file's length while the theater converts a film (its lines must not be taken for the file's).
function exec (f, args) {
  const run = queue.then(async () => {
    const log = sink = []
    try { return { code: await f.exec(args), log } } finally { if (sink === log) sink = null }
  })
  queue = run.catch(() => {})
  return run
}

const GAP = new Uint8Array(0) // what a slice in a gap of the track gives: no sound, and not the end either

/**
 * Convert one chunk to interleaved 16-bit stereo PCM (empty = no audio in that time). Throws when ffmpeg fails.
 * The arguments (pcm.js chunkArgs): abs for a slice of the file that keeps its timestamps, gapless for a
 * slice of a file that is only sound (ASF), rate: made at this speed with the pitch kept.
 */
export async function convertChunk (idx, { path = '/in/input', abs = false, start = 0, gapless = false, rate = 1 } = {}) {
  const f = await core()
  const out = `/c${idx % 4}.pcm`
  let timer
  const hung = new Promise((resolve, reject) => { timer = setTimeout(() => reject(fault('convert', 'the converter stopped responding')), CONVERT_TIMEOUT) })
  const work = (async () => {
    const { code, log } = await exec(f, chunkArgs({ idx, chunk: CH, sr: SR, path, out, abs, start, gapless, rate }))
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

// PCM -> AudioBuffer, filled up with silence to `seconds` when that is longer.
function toBuffer (data, seconds = 0) {
  const n = Math.floor(data.byteLength / 4)
  const buf = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, n, Math.round(seconds * SR)), sampleRate: SR })
  const l = buf.getChannelData(0); const r = buf.getChannelData(1)
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let i = 0; i < n; i++) { l[i] = dv.getInt16(i * 4, true) / 32768; r[i] = dv.getInt16(i * 4 + 2, true) / 32768 }
  return buf
}

/**
 * The length of a whole file (a copy in temporary storage), as ffmpeg reads it: null when it cannot tell.
 * The dock needs it before anything plays, for the silent stand-in (dockaudio.js). The theater may restart
 * or stop the converter meanwhile: asked again then (pcm.js probeAgain). A run that hangs fails.
 */
export async function fileDuration (blob) {
  for (let i = 1; ; i++) {
    try { return await probe(blob) } catch (e) { if (!probeAgain(e, i)) throw e }
  }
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
   * report(progress): structured progress for the loader (stages.js),
   * { phase: 'convert', ready, need } while holding, { phase: 'done' } once released, { phase: 'failed', error }.
   * options: duration (s) when the element cannot know it yet; fallback: on failure let the element play on
   * without converted sound (a film's picture is still worth having; the dock's silence is not).
   */
  constructor (source, video, report = () => {}, { duration = null, fallback = true } = {}) {
    if (source instanceof Blob) this.file = new File([source], 'input') // mounted read-only; ffmpeg probes content, so no extension needed
    else this.src = source.slicer
    this.duration = duration; this.fallback = fallback
    this.v = video; this.report = report
    this.chunks = new Map(); this.lastIdx = Infinity
    this.closed = false; this.holding = false; this.expectPause = false; this.want = false
    this.openContext()
    this.sources = new Set(); this.sched = new Set(); this.cb = 0; this.mb = 0
    this.offs = []
    this.onFail = () => {}
  }

  openContext () {
    this.ctx = new AudioContext({ sampleRate: SR })
    this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination)
    this.gain.gain.value = this.v.muted ? 0 : this.v.volume
    // a branch beside the way to the output, before the volume, where a picture may listen (soundtap.js): nothing goes on from it
    try { this.bus = this.ctx.createGain() } catch { this.bus = null }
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
    on('seeking', () => this.stopAll())
    on('seeked', () => { if (!this.holding && !v.paused) { if (this.ahead() >= MIN) this.schedule(); else this.hold() } })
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
  ahead () { return aheadOf(this.v.currentTime, this.chunks, this.lastIdx, CH) }

  // Chunks are made at the speed they play at (pitch kept): another speed needs them made again. Until
  // enough is, the player holds (check), as after a far seek.
  rateChanged () {
    const r = chunkRate(this.v.playbackRate)
    for (const [k, c] of this.chunks) if (c.rate !== r) this.chunks.delete(k)
    this.schedule()
  }

  hold () {
    if (!this.holding) {
      this.holding = true
      if (!this.v.paused) { this.want = true; this.expectPause = true; this.v.pause() }
      this.stopAll()
    }
    this.report({ phase: 'convert', ready: Math.min(START, this.ahead()), need: START })
  }

  release () {
    this.holding = false
    this._ready?.(); this._ready = null
    this.report({ phase: 'done' })
    if (this.want) this.v.play().catch(() => {})
  }

  check () {
    if (this.closed) return
    const a = this.ahead()
    if (this.holding) {
      if (a >= START) return this.release()
      return this.report({ phase: 'convert', ready: Math.min(START, a), need: START })
    }
    if (this.v.paused || this.v.seeking) { this.clock.at = Date.now(); return }
    if (a < MIN) return this.hold()
    if (this.outputStuck()) {
      this.stopAll()
      this.ctx.close().catch(() => {})
      this.openContext()
      return this.schedule()
    }
    // converted audio for this moment, but nothing queued to play it (a pause that ended without an event)
    if (!this.sources.size && this.chunks.has(Math.floor(this.v.currentTime / CH))) return this.schedule()
    const exp = this.mb + (this.ctx.currentTime - this.cb) * this.v.playbackRate
    if (Math.abs(exp - this.v.currentTime) > 0.15) this.schedule() // video clock and audio clock drifted: re-lock
  }

  // A converter ready to work: the loaded one, or a fresh one with the input mounted again.
  async boot () {
    // mid-film a converter that will not load is most likely a network hiccup: wait it out
    const f = await core().catch(e => { throw this.chunks.size ? fault('read', e.message) : e })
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
    this.plan = createChunkPlan({ chunk: CH, duration: this.src?.duration ?? this.duration ?? this.v.duration, until: this.src?.until, used })
    this.lastIdx = this.plan.last
    while (!this.closed) {
      const pi = Math.floor(this.v.currentTime / CH)
      // after a seek back, chunks far ahead are no use any more: only memory
      for (const k of this.chunks.keys()) if (!keepChunk(k, pi, { back: BACK, ahead: AHEAD, chunk: CH })) this.chunks.delete(k)
      let idx = null
      for (let i = pi; i <= Math.min(this.lastIdx, pi + Math.ceil(AHEAD / CH)); i++) if (!this.chunks.has(i)) { idx = i; break }
      if (idx === null) { await sleep(300); continue }
      let buf
      const rate = chunkRate(this.v.playbackRate)
      try {
        if (this.plan.needsRestart()) this.restart()
        const f = await this.boot()
        const data = this.src ? await this.sliceChunk(f, idx, rate) : await this.converting(convertChunk(idx, { rate }))
        if (this.closed) return
        const r = this.plan.converted(idx, data.byteLength / 4 / SR * rate, data === GAP) // seconds of the file it covers
        this.lastIdx = Math.min(this.lastIdx, r.last)
        if (idx > this.lastIdx) continue
        if (chunkRate(this.v.playbackRate) !== rate) continue // the speed changed meanwhile: made again
        buf = toBuffer(data, r.pad ? chunkSpan(CH, rate) : 0)
      } catch (e) {
        if (this.closed) return
        const d = this.plan.failed(idx, e.kind)
        console.warn('fix audio', `chunk ${idx}: ${d.act}`, e)
        if (d.act === 'fail') throw e
        if (d.restart) this.restart()
        if (d.act === 'retry') { await sleep(d.delay); continue }
        buf = toBuffer(new Uint8Array(0), chunkSpan(CH, rate))
      }
      const c = { buf, duration: buf.duration, rate }
      this.chunks.set(idx, c)
      if (!this.holding && !this.v.paused && !this.v.seeking) this.playChunk(idx, c)
    }
  }

  // While ffmpeg runs for this player: a player destroyed then cannot leave the converter to the next one.
  async converting (work) {
    this.busy = true
    try { return await work } finally { this.busy = false }
  }

  /** Matroska or ASF: fetch the header once and just the part covering this chunk, and convert that. */
  async sliceChunk (f, idx, rate) {
    const s = this.src
    if (!this.head) this.head = new Blob([await s.header()])
    const t0 = idx * CH + s.start
    const body = await s.body(t0, t0 + CH)
    if (this.closed) return new Uint8Array(0)
    if (this.mounted) await f.unmount('/in').catch(() => {})
    await f.mount('WORKERFS', { files: [new File([this.head, body], 'input')] }, '/in')
    this.mounted = true
    return this.converting(convertChunk(idx, { abs: true, start: s.start, gapless: !!s.gapless, rate }))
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
    for (let i = Math.floor(this.mb / CH); ; i++) {
      const b = this.chunks.get(i)
      if (!b) break
      this.playChunk(i, b)
    }
  }

  playChunk (i, c) {
    if (this.sched.has(i)) return
    const p = placeChunk({ s: i * CH, duration: c.duration, crate: c.rate, rate: chunkRate(this.v.playbackRate), mb: this.mb, cb: this.cb, now: this.ctx.currentTime })
    if (!p) return
    const src = this.ctx.createBufferSource()
    src.buffer = c.buf; src.playbackRate.value = p.speed
    let out = this.gain
    if (p.ramp) { // a stretched chunk's ends do not meet the next one's sample for sample: fade them
      const g = this.ctx.createGain()
      g.gain.setValueAtTime(0, p.when); g.gain.linearRampToValueAtTime(1, p.when + p.ramp)
      g.gain.setValueAtTime(1, Math.max(p.when + p.ramp, p.end - p.ramp)); g.gain.linearRampToValueAtTime(0, p.end)
      g.connect(this.gain); out = g
    }
    src.connect(out)
    try { if (this.bus) (out === this.gain ? src : out).connect(this.bus) } catch { /* the picture's loss only */ }
    src.onended = () => { this.sources.delete(src); if (out !== this.gain) out.disconnect() }
    src.start(p.when, p.offset)
    this.sources.add(src); this.sched.add(i)
  }
}
