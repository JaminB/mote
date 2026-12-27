// The converter's shell with a stand-in for ffmpeg: what it makes of ffmpeg's answers. Never the real converter.
import { afterEach, describe, it, expect, vi } from 'vitest'

const F = vi.hoisted(() => ({ exec: null, made: 0, ended: 0 }))
vi.mock('../vendor/ffmpeg/index.js', () => ({
  FFmpeg: class {
    constructor () { this.no = ++F.made }
    on (ev, fn) { if (ev === 'log') this.log = fn }
    async load () {}
    terminate () { F.ended++ }
    async createDir () {}
    async mount () {}
    async unmount () {}
    async deleteFile () {}
    async readFile () { return this.out }
    async exec (args) { const r = await F.exec(args, this.no); for (const message of r.log ?? []) this.log({ message }); this.out = r.out; return r.code ?? 0 }
  }
}))
const { cancel, convertChunk, PcmPlayer } = await import('../js/fixaudio.js')

afterEach(() => { cancel(); vi.unstubAllGlobals() })
const DTS = 'Stream #0:1 -> #0:0 (dts (dca) -> pcm_s16le (native))'
const converter = exec => { F.exec = exec; vi.stubGlobal('fetch', async () => new Response(new Uint8Array(8))) }

describe('convertChunk', () => {
  it('a slice without sound that ffmpeg fails on is no sound, any other failure is one', async () => {
    converter(async () => ({ code: 1, log: [DTS, 'Cannot determine format of input stream 0:1 after EOF', 'Conversion failed!'] }))
    expect((await convertChunk(0)).length).toBe(0)
    converter(async () => ({ code: 1, log: ['Conversion failed!'] }))
    await expect(convertChunk(0)).rejects.toMatchObject({ kind: 'convert' })
  })

  it('the run after a slice without sound gets a fresh converter, without fetching it again', async () => {
    const by = []
    converter(async (args, no) => { by.push(no); return by.length === 1 ? { code: 1, log: [DTS, 'Cannot determine format of input stream 0:1 after EOF'] } : { out: new Uint8Array(4) } })
    const fetched = vi.fn(async () => new Response(new Uint8Array(8)))
    vi.stubGlobal('fetch', fetched)
    const ended = F.ended
    expect((await convertChunk(0)).length).toBe(0)
    expect(F.ended).toBe(ended + 1)
    const before = fetched.mock.calls.length
    expect((await convertChunk(1)).length).toBe(4)
    expect((await convertChunk(2)).length).toBe(4)
    expect(by[1]).toBe(by[0] + 1)
    expect(by[2]).toBe(by[1])
    expect(fetched.mock.calls.length).toBe(before)
  })
})

/* the player around it: a stand-in video, audio output and film, 2 s cells, everything read at once */
class Sound { connect () {} disconnect () {} start () {} stop () {} gain = { value: 1, setValueAtTime () {}, linearRampToValueAtTime () {} }; playbackRate = { value: 1 } }
class Output { currentTime = 0; destination = {}; createGain () { return new Sound() } createBufferSource () { return new Sound() } close () { return Promise.resolve() } resume () { return Promise.resolve() } }
class Video extends EventTarget {
  at = 0; rate = 1; paused = true; seeking = false; muted = false; volume = 1; duration = 600
  get currentTime () { return this.at }
  set currentTime (t) { this.at = t; this.dispatchEvent(new Event('seeking')); this.dispatchEvent(new Event('seeked')) }
  get playbackRate () { return this.rate }
  set playbackRate (r) { this.rate = r; this.dispatchEvent(new Event('ratechange')) }
  play () { if (this.paused) { this.paused = false; this.dispatchEvent(new Event('play')) } return Promise.resolve() }
  pause () { if (!this.paused) { this.paused = true; this.dispatchEvent(new Event('pause')) } }
}
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
const until = async ok => { for (let i = 0; i < 400; i++) { if (ok()) return; await tick(5) } throw new Error('never') }
function playing ({ gate = () => {}, network = () => null } = {}) {
  vi.stubGlobal('AudioContext', Output)
  vi.stubGlobal('AudioBuffer', class { constructor ({ length, sampleRate }) { this.length = length; this.duration = length / sampleRate; this.data = [new Float32Array(length), new Float32Array(length)] } getChannelData (i) { return this.data[i] } })
  converter(async args => { await gate(args); return { out: new Uint8Array(4) } })
  const slicer = { start: 0, duration: 600, header: async () => new Uint8Array(1), reach: t => t * 1000, body: async (a, b, { onBytes }) => { const n = (b - a) * 1000; onBytes(n, n); return new Uint8Array(n) } }
  const video = new Video()
  const player = new PcmPlayer({ slicer }, video, () => {}, { cells: true, network })
  return { player, video }
}
const has = (player, a, b) => { for (let i = a; i < b; i++) if (!player.chunks.has(i)) return false; return true }

describe('PcmPlayer with cells', () => {
  it('two quick seeks into the cell being converted, the sound after it ready: it plays on', async () => {
    let open = null; let shut = false
    const { player, video } = playing({ gate: () => shut ? new Promise(resolve => { open = resolve }) : null })
    video.at = 100
    await player.start(true)
    await until(() => has(player, 50, 90))
    shut = true
    video.currentTime = 98.2 // cell 49 is missing: read at once, and held in the converter
    await until(() => open)
    video.currentTime = 98.4
    shut = false; open()
    await until(() => !player.holding && !video.paused)
    player.destroy()
  })
  it('plenty ready and nothing measured nor left to read: it does not hold', async () => {
    const { player, video } = playing()
    await player.start(true)
    await until(() => has(player, 0, 40))
    player.supply.reset()
    expect(player.needed()).toBeNull()
    player.hold(); expect(video.paused).toBe(true)
    player.check()
    expect(player.holding).toBe(false)
    player.destroy()
  })
  it('the sound fell behind only if it had been playing at this speed and from this place', async () => {
    const { player, video } = playing()
    await player.start(true)
    await until(() => has(player, 0, 40))
    const dry = () => { player.chunks.clear(); player.check(); const fell = player.fell; player.holding = false; player.fell = false; video.paused = false; return fell }
    expect(dry()).toBe(true)
    video.paused = true
    video.playbackRate = 1.5 // changed while paused: none at 1.5 yet when play is pressed, however long after
    video.paused = false
    expect(dry()).toBe(false)
    await until(() => player.chunks.size)
    player.schedule()
    expect(dry()).toBe(true)
    video.at = 300; player.stopAll(); video.dispatchEvent(new Event('seeking'))
    expect(dry()).toBe(false)
    player.destroy()
  })
  it('a source that stands still raises what must be ready, up to 20 s from the start of a film', async () => {
    const { player } = playing({ network: () => 1e7 })
    await player.start(true)
    expect(player.needed()).toBe(20) // seen for a moment only
    player.supply.add(1e8, 10000)
    expect(player.needed()).toBe(5)
    player.supply.quiet(8000)
    expect(player.needed()).toBe(16)
    player.supply.quiet(60000)
    expect(player.needed()).toBe(20)
    player.fell = true; player.supply.reset(); player.supply.add(1e8, 10000)
    expect(player.needed()).toBe(20)
    player.destroy()
  })
})
