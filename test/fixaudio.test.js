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
const NO_SOUND = [DTS, 'Cannot determine format of input stream 0:1 after EOF']
function playing ({ gate = () => {}, read = () => {}, make = sound, report = () => {}, cells = true, hole = () => false } = {}) {
  vi.stubGlobal('AudioContext', Output)
  vi.stubGlobal('AudioBuffer', class { constructor ({ length, sampleRate }) { this.length = length; this.duration = length / sampleRate; this.data = [new Float32Array(length), new Float32Array(length)] } getChannelData (i) { return this.data[i] } })
  const runs = []; const reads = []
  converter(async args => { runs.push(args); await gate(args); return hole(+args[args.indexOf('-ss') + 1]) ? { code: 1, log: NO_SOUND } : { out: make(args) } })
  const slicer = { start: 0, duration: 600, header: async () => new Uint8Array(1), body: async (a, b, o) => { reads.push({ a, b, ...o }); await read(reads.at(-1), reads.length); const n = (b - a) * 1000; o.onBytes(n, n); return new Uint8Array(n) } }
  const video = new Video()
  const player = new PcmPlayer({ slicer }, video, report, { cells })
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
  // A film whose sound is stored `behind` s after its picture, with holes [from, to] in it: a run has no sound that is
  // stored past the end of its slice, and ends with the last there is.
  const film = (behind, holes = []) => {
    let end = 0
    const there = t => t >= 0 && !holes.some(([a, b]) => t >= a && t < b)
    const make = args => {
      const x = sound(args); const y = new Int16Array(x.buffer); const from = +args[args.indexOf('-ss') + 1]; let last = 0
      for (let k = 0; k < y.length / 2; k++) { const t = from + k / 48000; if (there(t) && t + behind < end) last = k + 1; else y[2 * k] = y[2 * k + 1] = 0 }
      return x.slice(0, Math.max(1, last) * 4)
    }
    return { there, read: r => { end = r.b + r.tail }, make }
  }
  // every tenth of a second to 60 s: is the film's sound in its place?
  const lost = (player, there) => { let n = 0; for (let t = 0.05; t < 60; t += 0.1) { const i = Math.floor(t / 2); const k = Math.round((t - i * 2) * 48000); if (there(t) && left(player, i, k) !== place(i, k)) n++ } return n / 10 }
  // with chunks of 10 s each read 1 s past its end, as before
  const before = (behind, there) => { let n = 0; for (let t = 0.05; t < 60; t += 0.1) if (there(t) && t + behind >= 10 * Math.ceil(t / 10) + 1) n++; return n / 10 }
  const tails = reads => reads.map(r => r.tail).filter((x, i, l) => x !== l[i - 1])
  it.each([
    ['0.4 s behind', 0.4, [], 1], ['0.7 s behind, a hole', 0.7, [[21, 33]], 1], ['0.7 s behind, from 8 s on', 0.7, [[0, 8]], 1],
    ['1.5 s behind, from 7 s on', 1.5, [[0, 7]], 4], ['1.5 s behind, two holes', 1.5, [[13, 17], [30, 41]], 4], ['a hole, then 3 s behind', 3, [[0, 12]], 4]
  ])('loses no sound that is stored far behind the picture: %s', async (_, behind, holes, tail) => {
    const { there, ...how } = film(behind, holes); const { player, reads } = playing(how)
    await player.start(true); await until(() => has(player, 0, 30))
    expect(lost(player, there)).toBe(0); expect(lost(player, there)).toBeLessThanOrEqual(before(behind, there))
    expect(player.tail).toBe(tail); expect(reads.length).toBeLessThan(new Set(reads.map(r => r.a)).size + 8) // made again only where it is found out
    player.destroy()
  })
  it('sound 5 s behind is more than it reads on for: it loses less than before', async () => {
    const { there, ...how } = film(5); const { player } = playing(how)
    await player.start(true); await until(() => has(player, 0, 30))
    expect(lost(player, there)).toBeLessThan(before(5, there)); player.destroy()
  })
  it('a hole in the sound: tried once there, then back to 1 s, and tried again at another place', async () => {
    const { there, ...how } = film(0.1, [[1, 5]]); const { player, video, reads } = playing(how)
    await player.start(true); await until(() => has(player, 0, 10))
    expect(tails(reads).slice(0, 4)).toEqual([0.25, 1, 4, 1]); expect(player.tail).toBe(1)
    expect(lost(player, t => there(t) && t < 20)).toBe(0)
    const at = reads.length; player.chunks.clear(); video.currentTime = 0; await until(() => has(player, 0, 10))
    expect(tails(reads.slice(at))).toEqual([1]) // the same places again
    player.destroy()
  })
  it('the sound is over: three places tried, then no more, until there is sound again', async () => {
    const { there, ...how } = film(1.5, [[20, 400]]); const { player, video, reads } = playing(how)
    await player.start(true); await until(() => has(player, 0, 30))
    player.tail = 1; const at = reads.length // as if nothing had been found behind
    for (const t of [60, 90, 120]) { video.currentTime = t; await until(() => has(player, t / 2, t / 2 + 25)) }
    const after = reads.slice(at); const again = after.filter((r, i) => i && r.a === after[i - 1].a && r.b === after[i - 1].b && r.b - r.a > 2)
    expect(player.silent).toBeGreaterThanOrEqual(3); expect(again.length).toBeLessThanOrEqual(3); expect(after.length).toBeGreaterThan(10)
    video.currentTime = 396; await until(() => has(player, 198, 220))
    expect(player.silent).toBe(0); expect(player.tail).toBe(4)
    for (let i = 200; i < 220; i++) expect(left(player, i, 95000), `cell ${i}`).toBe(place(i, 95000))
    expect(there(401)).toBe(true); player.destroy()
  })
  it('after three silent places a run of one cell is still tried; a place with some sound does not count', async () => {
    const { player } = playing(); await player.start(true); await until(() => has(player, 0, 30)); player.closed = true; await tick(20)
    const place = (idx, n, secs) => { let times = 1; while (player.readOn({ idx, n }, new Uint8Array(4), secs)) times++; return times }
    player.tail = 1
    expect(place(100, 5, 6)).toBe(2); expect(player.silent).toBe(0)
    expect([110, 120, 130, 140].map(i => place(i, 5, 0))).toEqual([2, 2, 2, 1])
    expect(place(150, 1, 0)).toBe(2)
    expect(place(160, 5, 6)).toBe(2); expect(place(170, 5, 0)).toBe(2)
    player.destroy()
  })
  it('a run made again keeps its length, though the film has played on', async () => {
    const how = film(0, [[16, 400]]); const read = how.read; let v = null
    const { player, video, reads } = playing({ ...how, read: r => { read(r); if (r.a === 16) v.at = 1 } }); v = video // from there it holds for more
    player.start(true); await until(() => reads.filter(r => r.tail === 4).length > 1)
    for (const [i, r] of reads.entries()) if (reads[i + 1]?.tail > r.tail) expect([reads[i + 1].a, reads[i + 1].b]).toEqual([r.a, r.b])
    player.destroy()
  })
  it('a jump elsewhere while it reads on: that try is over, and the place is not taken for tried', async () => {
    let stuck = null
    const how = film(0.1, [[1, 5]]); const read = how.read
    const { player, video, reads } = playing({ ...how, read: r => { read(r); if (r.tail === 4 && !stuck) { stuck = true; return aborted(r.signal) } } })
    player.start(true); await until(() => stuck)
    const at = reads.length; video.currentTime = 100; await until(() => has(player, 50, 60))
    expect(tails(reads.slice(at))).toEqual([1]); expect(player.short).toBe(null)
    player.destroy()
  })
  it('runs made again count for the converter too', async () => {
    let most = 0; let now = 0; let no = 0 // a film with next to no sound: every place is tried
    const { player, video } = playing({ make: () => new Uint8Array(4), gate: () => { if (F.made !== no) { no = F.made; now = 0 } most = Math.max(most, ++now) } })
    player.start(false)
    for (let t = 0; t < 560; t += 40) { video.currentTime = t; await until(() => has(player, t / 2, t / 2 + 10)) }
    expect(most).toBe(50)
    player.destroy()
  })
  it('a run that has nothing past its end: the next one comes up from silence', async () => {
    const { player } = playing({ make: args => sound(args).slice(0, Math.floor(+args[args.indexOf('-t') + 1]) * 48000 * 4) })
    await player.start(true); await until(() => has(player, 0, 4))
    const starts = [1, 2, 3].filter(i => player.chunks.get(i - 1).after); expect(starts.length).toBeGreaterThan(0)
    for (const i of starts) expect(left(player, i, 95)).toBeCloseTo(place(i, 95) * 96 / 193, -1)
    player.destroy()
  })
  it('sound of another speed is not joined to', async () => {
    const { player, video } = playing()
    await player.start(false); await until(() => has(player, 0, 30)); await tick(30)
    const i = 20; for (let k = i; k < 40; k++) player.chunks.delete(k)
    player.chunks.get(i - 1).after ??= player.chunks.get(0).buf
    video.rate = 1.5; player.wake() // the browser says so a moment later
    await until(() => player.chunks.get(i))
    expect(player.chunks.get(i - 1).rate).toBe(1); expect(player.chunks.get(i).rate).toBe(1.5)
    for (const k of [0, 50]) expect(left(player, i, k)).toBe(place(i, k, 1.5))
    player.destroy()
  })
  it('makes nothing twice in 10 s chunks, where the slice holds no sound, and at the end of the film', async () => {
    const short = args => sound(args).slice(0, 48000 * 4)
    const whole = playing({ make: short, cells: false })
    await whole.player.start(true); await until(() => has(whole.player, 0, 2))
    expect(whole.reads[1].a).not.toBe(whole.reads[0].a); whole.player.destroy()
    const none = playing({ hole: ss => ss < 2 })
    await none.player.start(true); await until(() => has(none.player, 0, 10))
    expect(tails(none.reads)).toEqual([0.25]); none.player.destroy()
    const end = playing({ make: args => sound(args).slice(0, Math.max(4, Math.round((599 - +args[args.indexOf('-ss') + 1]) * 48000) * 4)) })
    end.video.at = 590; await end.player.start(true); await until(() => has(end.player, 295, 300))
    expect(tails(end.reads)).toEqual([0.25]); end.player.destroy()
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
