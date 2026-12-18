// "Fix audio": browsers can't decode AC3 / E-AC3 / DTS / TrueHD audio (typical in MKV WEBRips).
//
// ffmpeg.wasm converts ONLY the first audio track, in short chunks starting at the playhead, to PCM that is
// scheduled through WebAudio in lock-step with the <video>. Video and audio are both held until the converted
// audio is comfortably AHEAD of the playhead, and held again if it ever falls behind (or after a far seek).
// The wasm core (~32 MB) is fetched lazily, the first time this is needed. Video is never re-encoded.

export const CH = 10 // seconds of audio per conversion chunk
const SR = 48000
const AHEAD = 90 // keep converting until this far past the playhead
const BACK = 30 // keep this much behind the playhead (for small rewinds)
const START = AUDIO_AHEAD // buffered seconds needed before (re)starting playback (the loader shows the same rule)
const MIN = 3 // below this while playing -> pause both and rebuffer

import { clusterRange, MAX_SLICE } from './mkv.js'
import { AUDIO_AHEAD } from './stages.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

let ff = null
let loading = null
let lastLog = []

async function core () {
  if (ff) return ff
  if (loading) return loading
  loading = (async () => {
    const { FFmpeg } = await import('../vendor/ffmpeg/index.js')
    const f = new FFmpeg()
    f.on('log', ({ message }) => { lastLog.push(message); if (lastLog.length > 40) lastLog.shift() })
    await f.load({
      coreURL: new URL('../vendor/ffmpeg/ffmpeg-core.js', import.meta.url).href,
      wasmURL: new URL('../vendor/ffmpeg/ffmpeg-core.wasm', import.meta.url).href
    })
    ff = f
    return f
  })()
  loading.catch(() => { loading = null })
  return loading
}

export { core as ffmpeg }
export function cancel () { try { ff?.terminate() } catch { /* already gone */ } ff = null; loading = null }

/**
 * Convert one chunk to an AudioBuffer (null = past the end). Exported for tests.
 * abs: the input is a slice of the file (header + the clusters around this chunk) whose packets keep
 * their original timestamps, so keep them (-copyts) and cut at the absolute time on the output side.
 * Otherwise the input is the whole file and ffmpeg seeks in it.
 */
export async function convertChunk (ctx, idx, { path = '/in/input', abs = false, start = 0 } = {}) {
  const f = await core()
  lastLog = []
  const out = `/c${idx % 4}.pcm`
  const cut = ['-ss', String(idx * CH + (abs ? start : 0)), '-t', String(CH)] // start: the file's first timestamp
  const code = await f.exec(['-hide_banner', ...(abs ? ['-copyts', '-i', path, ...cut] : [...cut, '-i', path]),
    '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '2', '-ar', String(SR), '-f', 's16le', '-y', out])
  const tail = lastLog.slice(-4).join(' | ')
  if (code !== 0) {
    if (idx === 0 || /matches no streams|no audio/i.test(tail)) throw new Error('ffmpeg could not read the audio: ' + tail)
    return null
  }
  let data
  try { data = await f.readFile(out) } catch { data = new Uint8Array(0) }
  await f.deleteFile(out).catch(() => {})
  const n = Math.floor(data.byteLength / 4)
  if (!n) return null
  // The audio stream may start slightly after t=0 (codec delay, ~35 ms for AC3). Later chunks are cut at exact
  // offsets so they stay aligned; for the first one, pad the front so it lines up too.
  const short = CH * SR - n
  const pad = idx === 0 && short > 0 && short < 0.25 * SR ? short : 0
  const buf = ctx.createBuffer(2, n + pad, SR)
  const l = buf.getChannelData(0); const r = buf.getChannelData(1)
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let i = 0; i < n; i++) { l[pad + i] = dv.getInt16(i * 4, true) / 32768; r[pad + i] = dv.getInt16(i * 4 + 2, true) / 32768 }
  return buf
}

// A short read (a stalled download cut off by a timeout) must never reach ffmpeg: it would look like the
// end of the audio. Try again, then give up loudly.
async function fetchExactly (read, start, length) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const b = await read(start, length)
    if (b.length === length) return b
  }
  throw new Error('could not read the file (download stalled)')
}

export class PcmPlayer {
  /**
   * source: either a disk-backed File of the whole media file, or { index, read } for a Matroska file,
   * where index comes from mkv.js and read(start, length) fetches bytes on demand (nothing is copied).
   * video: the <video> to accompany. report(progress): structured progress for the loader (stages.js),
   * { phase: 'convert', ready, need } while holding, { phase: 'done' } once released, { phase: 'failed', error }.
   */
  constructor (source, video, report = () => {}) {
    if (source instanceof Blob) this.file = new File([source], 'input') // mounted read-only; ffmpeg probes content, so no extension needed
    else this.src = source
    this.v = video; this.report = report
    this.chunks = new Map(); this.lastIdx = Infinity
    this.closed = false; this.holding = false; this.expectPause = false; this.want = false
    this.ctx = new AudioContext({ sampleRate: SR })
    this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination)
    this.sources = new Set(); this.sched = new Set(); this.cb = 0; this.mb = 0
    this.offs = []
    this.onFail = () => {}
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
    on('ratechange', () => this.schedule())
    on('volumechange', () => { this.gain.gain.value = v.muted ? 0 : v.volume })
    on('ended', () => this.stopAll())
    this.gain.gain.value = v.muted ? 0 : v.volume
    this.timer = setInterval(() => this.check(), 250)
    this.run().catch(e => this.fail(e))
    return new Promise(res => { this._ready = res })
  }

  destroy () {
    this.closed = true
    clearInterval(this.timer)
    this.offs.forEach(f => f()); this.offs = []
    this.stopAll()
    this._ready?.(); this._ready = null
    this.ctx.close().catch(() => {})
    cancel()
  }

  fail (e) {
    if (this.closed) return
    this.report({ phase: 'failed', error: e.message || String(e) })
    this.destroy()
    this.onFail(e)
    if (this.want) this.v.play().catch(() => {}) // fall back to silent playback rather than a frozen video
  }

  /** Seconds of contiguous converted audio ahead of the playhead (Infinity once the end is buffered). */
  ahead () {
    const t = this.v.currentTime
    let i = Math.floor(t / CH); let end = i * CH
    for (;;) {
      if (i > this.lastIdx) return Infinity
      const b = this.chunks.get(i)
      if (!b) break
      end = i * CH + b.duration; i++
    }
    return Math.max(0, end - t)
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
    if (this.v.paused || this.v.seeking) return
    if (a < MIN) return this.hold()
    const exp = this.mb + (this.ctx.currentTime - this.cb) * this.v.playbackRate
    if (Math.abs(exp - this.v.currentTime) > 0.15) this.schedule() // video clock and audio clock drifted: re-lock
  }

  async run () {
    const f = await core()
    await f.createDir('/in').catch(() => {})
    if (this.file) await f.mount('WORKERFS', { files: [this.file] }, '/in')
    while (!this.closed) {
      const pi = Math.floor(this.v.currentTime / CH)
      for (const k of this.chunks.keys()) if (k < pi - BACK / CH) this.chunks.delete(k)
      let idx = null
      for (let i = pi; i <= Math.min(this.lastIdx, pi + Math.ceil(AHEAD / CH)); i++) if (!this.chunks.has(i)) { idx = i; break }
      if (idx === null) { await sleep(300); continue }
      const buf = this.src ? await this.sliceChunk(f, idx) : await convertChunk(this.ctx, idx)
      if (this.closed) return
      if (!buf) { this.lastIdx = Math.min(this.lastIdx, idx - 1); continue }
      this.chunks.set(idx, buf)
      if (buf.duration < CH * 0.98) this.lastIdx = Math.min(this.lastIdx, idx)
      if (!this.holding && !this.v.paused && !this.v.seeking) this.playChunk(idx, buf)
    }
  }

  /** Matroska: fetch the header once and just the clusters covering this chunk, and convert that. */
  async sliceChunk (f, idx) {
    const { index, read } = this.src
    if (index.duration != null && idx * CH >= index.duration) return null
    if (!this.head) this.head = new Blob([await fetchExactly(read, 0, index.head)])
    const t0 = idx * CH + (index.start || 0)
    const { start, end } = clusterRange(index, t0, t0 + CH)
    if (end - start > MAX_SLICE) throw new Error('this file\'s index is too coarse to convert in place')
    const body = await fetchExactly(read, start, end - start)
    if (this.closed) return null
    if (this.mounted) await f.unmount('/in').catch(() => {})
    await f.mount('WORKERFS', { files: [new File([this.head, body], 'input')] }, '/in')
    this.mounted = true
    return convertChunk(this.ctx, idx, { abs: true, start: index.start || 0 })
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

  playChunk (i, b) {
    if (this.sched.has(i)) return
    const rate = this.v.playbackRate
    const s = i * CH
    if (s + b.duration <= this.mb) return
    let offset = Math.max(0, this.mb - s)
    let when = this.cb + (Math.max(s, this.mb) - this.mb) / rate
    const now = this.ctx.currentTime
    if (when < now) { offset += (now - when) * rate; when = now } // late: skip into the buffer
    if (offset >= b.duration) return
    const src = this.ctx.createBufferSource()
    src.buffer = b; src.playbackRate.value = rate
    src.connect(this.gain)
    src.onended = () => this.sources.delete(src)
    src.start(when, offset)
    this.sources.add(src); this.sched.add(i)
  }
}
