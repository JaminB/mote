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
const { CH, PcmPlayer, cancel, convertChunk } = await import('../js/fixaudio.js')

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

describe('the branch where a picture listens', () => {
  function player ({ branch = true, breaks = false } = {}) {
    const links = []; let made = 0
    const node = what => ({ what, gain: { value: 1, setValueAtTime () {}, linearRampToValueAtTime () {} }, playbackRate: { value: 1 }, disconnect () {}, start () { this.on = true }, connect (to) { if (breaks && to.what === 'bus') throw new Error('no'); links.push([what, to.what]) } })
    vi.stubGlobal('AudioContext', class {
      constructor () { this.currentTime = 0; this.destination = { what: 'output' } }
      createGain () { made++; if (made === 2 && !branch) throw new Error('no'); return node(['volume', 'bus'][made - 1] || 'fade') }
      createBufferSource () { this.last = node('sound'); return this.last }
    })
    const p = Object.assign(Object.create(PcmPlayer.prototype), { v: { volume: 0.2, muted: false, playbackRate: 1 }, sources: new Set(), sched: new Set(), cb: 0, mb: 0 })
    p.openContext()
    return { p, links }
  }
  const chunk = rate => ({ duration: CH / rate, rate, buf: {} })
  it('stands beside the way to the output, before the volume, and leads nowhere', () => {
    const { p, links } = player()
    p.playChunk(0, chunk(1))
    expect(links).toEqual([['volume', 'output'], ['sound', 'volume'], ['sound', 'bus']])
    expect([p.gain.gain.value, p.bus.gain.value]).toEqual([0.2, 1])
  })
  it('a stretched chunk reaches it faded, as the ear does', () => {
    const { p, links } = player(); p.v.playbackRate = 1.5
    p.playChunk(0, chunk(1.5))
    expect(links.slice(1).sort()).toEqual([['fade', 'bus'], ['fade', 'volume'], ['sound', 'fade']])
  })
  it('without it, or when it breaks, the sound plays', () => {
    for (const how of [{ branch: false }, { breaks: true }]) {
      const { p, links } = player(how)
      p.playChunk(0, chunk(1))
      expect(links).toEqual([['volume', 'output'], ['sound', 'volume']])
      expect(p.ctx.last.on).toBe(true)
    }
  })
})
