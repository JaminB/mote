// The converter's shell with a stand-in for ffmpeg: what it makes of ffmpeg's answers. Never the real converter.
import { afterEach, describe, it, expect, vi } from 'vitest'

const F = vi.hoisted(() => ({ exec: null }))
vi.mock('../vendor/ffmpeg/index.js', () => ({
  FFmpeg: class {
    on (ev, fn) { if (ev === 'log') this.log = fn }
    async load () {}
    terminate () {}
    async createDir () {}
    async mount () {}
    async unmount () {}
    async deleteFile () {}
    async readFile () { return this.out }
    async exec (args) { const r = await F.exec(args); for (const message of r.log ?? []) this.log({ message }); this.out = r.out; return r.code ?? 0 }
  }
}))
const { cancel, convertChunk } = await import('../js/fixaudio.js')

afterEach(() => { cancel(); vi.unstubAllGlobals() })
const converter = exec => { F.exec = exec; vi.stubGlobal('fetch', async () => new Response(new Uint8Array(8))) }

describe('convertChunk', () => {
  it('a slice without sound that ffmpeg fails on is no sound, any other failure is one', async () => {
    converter(async () => ({ code: 1, log: ['Cannot determine format of input stream 0:1 after EOF', 'Conversion failed!'] }))
    expect((await convertChunk(0)).length).toBe(0)
    converter(async () => ({ code: 1, log: ['Conversion failed!'] }))
    await expect(convertChunk(0)).rejects.toMatchObject({ kind: 'convert' })
  })
})
