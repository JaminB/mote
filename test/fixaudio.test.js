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
class Output { currentTime = 0; state = 'running'; destination = {}; createGain () { return new Sound() } createBufferSource () { return new Sound() } close () { return Promise.resolve() } resume () { return Promise.resolve() } }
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
// Sound that says where it is from: the left side its place in the film in samples (mod 30000), the right side the run.
let ran = 0
function sound (args) {
  const run = ++ran; const at = args.indexOf('-ss'); const af = args[args.indexOf('-af') + 1]
  const [a, b] = at >= 0 ? [+args[at + 1], +args[at + 1] + +args[args.indexOf('-t') + 1]] : /atrim=start=([\d.]+):end=([\d.]+)/.exec(af).slice(1).map(Number)
  const rate = +(/atempo=([\d.]+)/.exec(af)?.[1] ?? 1); const n = Math.round((b - a) / rate * 48000); const from = Math.round(a / rate * 48000)
  const out = new Int16Array(n * 2); for (let k = 0; k < n; k++) { out[2 * k] = (from + k) % 30000; out[2 * k + 1] = run }
  return new Uint8Array(out.buffer)
}
const place = (cell, k = 0, rate = 1) => (Math.round(cell * 2 / rate * 48000) + k) % 30000
const left = (player, cell, k = 0) => Math.round(player.chunks.get(cell).buf.getChannelData(0)[k] * 32768)
function playing ({ gate = () => {}, read = () => {}, make = sound, Out = Output, report = () => {} } = {}) {
  vi.stubGlobal('AudioContext', Out)
  vi.stubGlobal('AudioBuffer', class { constructor ({ length, sampleRate }) { this.length = length; this.duration = length / sampleRate; this.data = [new Float32Array(length), new Float32Array(length)] } getChannelData (i) { return this.data[i] } })
  const runs = []; const reads = []
  converter(async args => { runs.push(args); await gate(args); return { out: make(args) } })
  const slicer = { start: 0, duration: 600, header: async () => new Uint8Array(1), body: async (a, b, o) => { reads.push({ a, b, ...o }); await read(reads.at(-1), reads.length); const n = (b - a) * 1000; o.onBytes(n, n); return new Uint8Array(n) } }
  const video = new Video()
  const player = new PcmPlayer({ slicer }, video, report, { cells: true })
  return { player, video, runs, reads }
}
const aborted = signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
const has = (player, a, b) => { for (let i = a; i < b; i++) if (!player.chunks.has(i)) return false; return true }

describe('PcmPlayer with cells', () => {
  it('cuts every cell from its own place in the run', async () => {
    const { player, runs } = playing()
    await player.start(true); await until(() => has(player, 0, 30))
    expect(runs.length).toBeLessThan(30)
    for (let i = 0; i < 30; i++) for (const k of [500, 95999]) expect(left(player, i, k), `cell ${i}`).toBe(place(i, k))
    player.destroy()
  })
  it('joins the runs over sound made past the end of the one before, whichever came first', async () => {
    const { player, video, runs, reads } = playing()
    const right = (i, k) => player.chunks.get(i).buf.getChannelData(1)[k] * 32768
    video.at = 100; await player.start(true); await until(() => has(player, 50, 80))
    video.currentTime = 95; await until(() => has(player, 47, 50)) // in front of a run that is there
    const firsts = runs.map(a => +a[a.indexOf('-ss') + 1] / 2).filter(i => i > 47 && i < 80)
    expect(firsts).toContain(50)
    for (const i of firsts) {
      expect(left(player, i), `cell ${i}`).toBeCloseTo(place(i), -1) // the run before went on to here
      const [was, is] = [right(i - 1, 95999), right(i, 191 + 1)]
      if (was === is) continue
      expect(Math.abs(right(i, 0) - was)).toBeLessThan(Math.abs(is - was) / 50)
      expect(Math.abs(right(i, 96) - (was + is) / 2)).toBeLessThan(Math.abs(is - was) / 50)
    }
    for (const r of reads) expect(r.tail).toBeGreaterThan(0.1) // read as far as it is made, and a little on
    for (const a of runs) expect(+a[a.indexOf('-t') + 1] % 2).toBeCloseTo(0.1)
    player.destroy()
  })
  it('a run that comes out short is filled up with silence, so what follows stays in its place', async () => {
    const { player } = playing({ make: args => sound(args).slice(0, 48000 * 4) })
    await player.start(true); await until(() => has(player, 0, 12))
    for (let i = 0; i < 12; i++) expect(player.chunks.get(i).buf.length).toBe(96000)
    player.destroy()
  })
  it('a second seek into what is being read keeps the read, one elsewhere drops it, which is no failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let stuck = false
    const { player, video, reads } = playing({ read: r => stuck ? aborted(r.signal) : null })
    video.at = 100; await player.start(true); await until(() => has(player, 50, 90))
    stuck = true; const n = reads.length
    video.currentTime = 98.2; await until(() => reads.length === n + 1)
    video.currentTime = 98.4; await tick(20)
    expect(reads.length).toBe(n + 1); expect(reads[n].signal.aborted).toBe(false)
    stuck = false; const t = Date.now(); video.currentTime = 300; await until(() => player.chunks.has(150))
    expect(reads[n].signal.aborted).toBe(true)
    expect(Date.now() - t).toBeLessThan(450) // a read that failed is asked for again after 500 ms
    expect(warn).not.toHaveBeenCalled(); warn.mockRestore()
    player.destroy()
  })
  it('another speed drops the read in hand and all sound of the old one, and makes it anew at once', async () => {
    let stuck = false
    const { player, video, reads } = playing({ read: r => stuck && r.a > 0 ? aborted(r.signal) : null })
    await player.start(true); await until(() => has(player, 0, 6)); stuck = true
    await until(() => player.reading && !player.chunks.has(player.reading.idx)); const old = reads.at(-1)
    video.playbackRate = 1.75
    expect(player.chunks.size).toBe(0); expect(old.signal.aborted).toBe(true)
    stuck = false; await until(() => has(player, 0, 10))
    for (const i of [0, 3, 9]) { expect(player.chunks.get(i).rate).toBe(1.75); expect(left(player, i, 500)).toBeCloseTo(place(i, 500, 1.75), -1) }
    player.destroy()
  })
  it('sound still being made for the old speed is thrown away', async () => {
    let open = null
    const { player, video } = playing({ gate: () => open ? null : new Promise(resolve => { open = resolve }) })
    player.start(true); await until(() => open)
    video.playbackRate = 1.5; open(); await until(() => player.chunks.size > 2)
    for (const c of player.chunks.values()) expect(c.rate).toBe(1.5)
    player.destroy()
  })
  it('a change of speed with nothing left to do is looked at now, not at the next look round', async () => {
    const { player, video } = playing()
    await player.start(true); await until(() => has(player, 0, 40)); await tick(30)
    const wake = vi.spyOn(player, 'wake'); video.playbackRate = 1.5
    expect(wake).toHaveBeenCalled(); player.destroy()
  })
  it('says when more sound is ready', async () => {
    const { player } = playing(); player.onSound = vi.fn()
    await player.start(true)
    expect(player.onSound.mock.calls.length).toBeGreaterThan(1)
    player.destroy()
  })
  it('gets a fresh converter before the old one has made too many runs', async () => {
    const { player, video, runs } = playing(); const made = F.made
    await player.start(false)
    for (let t = 0; runs.length < 52; t = (t + 100) % 500) { const n = runs.length; player.chunks.clear(); video.currentTime = t; await until(() => runs.length > n) }
    expect(F.made).toBe(made + 2)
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
  it.each([[0, 10, 1], [101, 15, 1], [0, 10, 1.75], [100, 10, 1.3], [0, 10, 1.1]])('from %d s it holds for %d cells at %d times, as long as 10 s chunks did, and not a cell longer', async (at, cells, rate) => {
    const { player, video } = playing({ gate: () => new Promise(() => {}) }) // nothing is converted: the cells are laid in here
    video.at = at; video.rate = rate; player.start(true); player.playChunk = () => {}
    const first = Math.floor(at / 2)
    for (let i = 0; i < cells; i++) {
      player.check(); expect(player.holding).toBe(true)
      player.chunks.set(first + i, { duration: Math.floor(2 / rate * 48000) / 48000, rate })
    }
    player.check(); expect(player.holding).toBe(false)
    expect(video.paused).toBe(false)
    player.destroy()
  })
})

describe('PcmPlayer and a sound output that takes its time', () => {
  const slow = () => { const made = []; return { made, Out: class extends Output { constructor (o) { super(); this.o = o; made.push(this) } setSinkId () { return new Promise((resolve, reject) => { this.there = resolve; this.fails = reject }) } close () { this.state = 'closed'; return Promise.resolve() } } } }
  it('the film is held until it is there, and the player says what it waits for', async () => {
    const { made, Out } = slow(); const { player, video } = playing({ Out }); let ready = false
    player.start(true).then(() => { ready = true })
    await until(() => has(player, 0, 12)); player.check(); await tick()
    expect(ready).toBe(false); expect(video.paused).toBe(true)
    expect(player.progress()).toMatchObject({ phase: 'output', need: 20, ready: 20 })
    video.currentTime = 200; player.pause() // both work meanwhile
    await until(() => has(player, 100, 112))
    made[0].there(); await until(() => ready)
    expect(player.holding).toBe(false); expect(video.paused).toBe(true)
    player.destroy()
  })
  it('one that cannot be connected is opened the ordinary way', async () => {
    const { made, Out } = slow(); const { player, video } = playing({ Out })
    const started = player.start(true); made[0].fails(new Error('no device')); await started
    expect(made.map(c => [c.state, c.o.sinkId?.type])).toEqual([['closed', 'none'], ['running', undefined]])
    expect(video.paused).toBe(false); player.destroy()
  })
  it('the player closed meanwhile: nothing comes of it, whatever the output does', async () => {
    const { made, Out } = slow(); const { player, video } = playing({ Out })
    player.start(true); player.destroy(); made[0].fails(new Error('closed')); await tick(5)
    expect(made.length).toBe(1); expect(video.paused).toBe(true)
  })
  it('a new output in the middle of a film holds it too', async () => {
    const { made, Out } = slow(); const { player, video } = playing({ Out })
    const started = player.start(true); made[0].there(); await started; await until(() => has(player, 0, 12))
    player.outputStuck = () => made.length < 2; player.check()
    expect(made.length).toBe(2); expect(player.holding).toBe(true); expect(video.paused).toBe(true)
    made[1].there(); await until(() => !video.paused); player.destroy()
  })
})
