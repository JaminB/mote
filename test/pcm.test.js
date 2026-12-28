import { describe, it, expect } from 'vitest'
import { atempoChain, chunkArgs, chunkSpan, aheadOf, placeChunk, keepChunk, chunkRate, probeAgain, RAMP, soundless } from '../js/pcm.js'

const base = { idx: 3, chunk: 10, sr: 48000, path: '/in/input', out: '/c3.pcm' }
const af = args => args[args.indexOf('-af') + 1]

describe('atempoChain: speed with the pitch kept', () => {
  it('adds nothing at normal speed or for a speed that makes no sense', () => {
    for (const r of [1, 0, -1, NaN, undefined]) expect(atempoChain(r)).toEqual([])
  })

  it('uses one filter within 0.5-2', () => {
    expect(atempoChain(1.5)).toEqual(['atempo=1.5'])
    expect(atempoChain(0.75)).toEqual(['atempo=0.75'])
    expect(atempoChain(2)).toEqual(['atempo=2'])
    expect(atempoChain(0.5)).toEqual(['atempo=0.5'])
  })

  it('chains filters beyond that, each within 0.5-2, multiplying to the rate', () => {
    for (const r of [3, 4, 16, 0.25, 0.3, 0.0625]) {
      const chain = atempoChain(r)
      expect(chain.length).toBeGreaterThan(1)
      const parts = chain.map(x => +x.split('=')[1])
      for (const x of parts) { expect(x).toBeGreaterThanOrEqual(0.5); expect(x).toBeLessThanOrEqual(2) }
      expect(parts.reduce((a, b) => a * b, 1)).toBeCloseTo(r, 5)
    }
  })
})

describe('chunkArgs: ffmpeg\'s arguments for one chunk', () => {
  it('seeks in a whole file and fills gaps from its start', () => {
    expect(chunkArgs(base)).toEqual(['-hide_banner', '-ss', '30', '-t', '10', '-i', '/in/input', '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', 'aresample=48000:async=1:first_pts=0', '-ac', '2', '-ar', '48000', '-f', 's16le', '-y', '/c3.pcm'])
  })

  it('cuts a slice that keeps its timestamps at the absolute time', () => {
    const a = chunkArgs({ ...base, abs: true, start: 2 })
    expect(a.slice(0, 8)).toEqual(['-hide_banner', '-copyts', '-i', '/in/input', '-ss', '32', '-t', '10'])
    // to 48 kHz first: first_pts and the gap filling go wrong when they also change the rate (44.1 kHz)
    expect(af(a)).toBe(`aresample=48000,aresample=48000:async=1:first_pts=${32 * 48000}`)
  })

  it('has no first_pts for a slice of a file that is only sound', () => {
    expect(af(chunkArgs({ ...base, abs: true, gapless: true }))).toBe('aresample=48000:async=1')
  })

  it('stretches a whole file\'s chunk after an input-side cut', () => {
    const a = chunkArgs({ ...base, rate: 1.5 })
    expect(a.indexOf('-t')).toBeLessThan(a.indexOf('-i')) // -t on the input: 10 s of the file
    expect(af(a)).toBe('aresample=48000:async=1:first_pts=0,atempo=1.5')
  })

  it('cuts a slice before stretching it (an output-side -t would count stretched time)', () => {
    const a = chunkArgs({ ...base, abs: true, gapless: true, rate: 1.5 })
    expect(a).not.toContain('-ss')
    expect(a).not.toContain('-t')
    expect(a.slice(0, 4)).toEqual(['-hide_banner', '-copyts', '-i', '/in/input'])
    expect(af(a)).toBe('aresample=48000:async=1,atrim=start=30:end=40,asetpts=PTS-STARTPTS,atempo=1.5')
    expect(af(chunkArgs({ ...base, abs: true, start: 1, rate: 3 }))).toBe(`aresample=48000,aresample=48000:async=1:first_pts=${31 * 48000},atrim=start=31:end=41,asetpts=PTS-STARTPTS,atempo=2,atempo=1.5`)
  })

  it('makes several cells in one run', () => {
    const cells = { ...base, idx: 7, chunk: 2, n: 3 }
    const a = chunkArgs({ ...cells, abs: true, start: 1 })
    expect(a.slice(a.indexOf('-ss'), a.indexOf('-ss') + 4)).toEqual(['-ss', '15', '-t', '6'])
    expect(af(chunkArgs({ ...cells, abs: true, rate: 1.5 }))).toContain('atrim=start=14:end=20')
    expect(af(chunkArgs({ ...cells, abs: true, rate: 1.5, over: 0.5 }))).toContain('atrim=start=14:end=20.5')
    const b = chunkArgs({ ...cells, abs: true, over: 0.5 }); expect(b[b.indexOf('-t') + 1]).toBe('6.5')
  })

  it('says often how far it is only when asked', () => {
    expect(chunkArgs(base)).not.toContain('-stats_period')
    for (const o of [{}, { abs: true }, { abs: true, rate: 2 }]) expect(chunkArgs({ ...base, ...o, lively: true }).slice(0, 3)).toEqual(['-hide_banner', '-stats_period', '0.1'])
  })

  it('writes interleaved 16-bit stereo to the output named', () => {
    for (const a of [chunkArgs(base), chunkArgs({ ...base, abs: true, rate: 2 })]) expect(a.slice(-8)).toEqual(['-ac', '2', '-ar', '48000', '-f', 's16le', '-y', '/c3.pcm'])
  })
})

describe('chunkSpan', () => {
  it('is the chunk\'s seconds of sound at its speed', () => {
    expect(chunkSpan(10)).toBe(10)
    expect(chunkSpan(10, 2)).toBe(5)
    expect(chunkSpan(10, 0)).toBe(10)
  })
})

describe('chunkRate', () => {
  it('is the element\'s rate, rounded, and 1 for nonsense', () => {
    expect(chunkRate(1.5)).toBe(1.5)
    expect(chunkRate(1.2345)).toBe(1.235)
    for (const r of [0, -1, NaN, Infinity, undefined]) expect(chunkRate(r)).toBe(1)
  })
})

describe('aheadOf: converted time ahead of the playhead', () => {
  const at = (rate, dur = 10 / rate) => ({ duration: dur, rate })
  it('counts chunks by the media time they cover, whatever speed they were made at', () => {
    const m = new Map([[0, at(1)], [1, at(1.5)], [2, at(2)]])
    expect(aheadOf(5, m, Infinity, 10)).toBeCloseTo(25)
    expect(aheadOf(15, m, Infinity, 10)).toBeCloseTo(15)
  })

  it('a chunk whose length is no whole number of samples is whole', () => {
    for (const rate of [1.1, 1.3, 1.75]) expect(aheadOf(0, new Map([...Array(10)].map((_, i) => [i, at(rate, Math.floor(2 / rate * 48000) / 48000)])), Infinity, 2)).toBe(20)
  })

  it('stops at a gap, a short chunk or the end', () => {
    expect(aheadOf(5, new Map([[0, at(1)], [2, at(1)]]), Infinity, 10)).toBe(5)
    expect(aheadOf(5, new Map([[0, at(1.5, 4)]]), Infinity, 10)).toBeCloseTo(1) // 4 s of sound at 1.5 is 6 s
    expect(aheadOf(5, new Map([[0, at(1)]]), 0, 10)).toBe(Infinity)
    expect(aheadOf(25, new Map(), Infinity, 10)).toBe(0)
  })
})

describe('placeChunk: where a chunk plays on the audio clock', () => {
  const p = o => placeChunk({ s: 10, duration: 10, crate: 1, rate: 1, mb: 10, cb: 100, now: 100, ...o })
  it('plays a chunk made at this speed at 1', () => {
    expect(p({})).toEqual({ when: 100, offset: 0, speed: 1, end: 110, ramp: 0 })
    expect(p({ crate: 1.5, rate: 1.5, duration: 10 / 1.5 })).toMatchObject({ when: 100, offset: 0, speed: 1, ramp: RAMP })
  })

  it('starts a later chunk after the media time between, at the element\'s speed', () => {
    const q = p({ s: 20, crate: 2, rate: 2, duration: 5 })
    expect(q.when).toBeCloseTo(105); expect(q.offset).toBe(0); expect(q.end).toBeCloseTo(110)
  })

  it('starts inside a chunk the playhead is in, counting its stretched seconds', () => {
    const q = p({ mb: 16, crate: 1.5, rate: 1.5, duration: 10 / 1.5 })
    expect(q.when).toBe(100); expect(q.offset).toBeCloseTo(4)
    expect(q.end).toBeCloseTo(100 + (10 / 1.5 - 4))
  })

  it('skips into a chunk that is late', () => {
    const q = p({ now: 101, crate: 2, rate: 2, duration: 5 })
    expect(q.when).toBe(101); expect(q.offset).toBeCloseTo(1)
  })

  it('resamples a chunk made at another speed until it is made again', () => {
    expect(p({ crate: 1, rate: 2 })).toMatchObject({ speed: 2, end: 105 })
  })

  it('gives null for a chunk already over', () => {
    expect(p({ mb: 20 })).toBeNull()
    expect(p({ mb: 19, now: 102 })).toBeNull() // late past its end
  })
})

describe('keepChunk: chunks kept around the playhead', () => {
  const o = { back: 30, ahead: 90, chunk: 10 }
  it('keeps a few behind and what is converted ahead', () => {
    expect(keepChunk(7, 10, o)).toBe(true)
    expect(keepChunk(6, 10, o)).toBe(false)
    expect(keepChunk(20, 10, o)).toBe(true)
  })

  it('frees chunks far ahead after a seek back', () => {
    expect(keepChunk(21, 10, o)).toBe(false)
    expect(keepChunk(50, 0, o)).toBe(false)
  })
})

describe('probeAgain: asking a file\'s length again', () => {
  it('only after the converter was stopped under it, a few times', () => {
    const stopped = new Error('called FFmpeg.terminate()')
    expect(probeAgain(stopped, 1)).toBe(true)
    expect(probeAgain(stopped, 2)).toBe(true)
    expect(probeAgain(stopped, 3)).toBe(false)
    expect(probeAgain(new Error('the converter stopped responding'), 1)).toBe(false)
    expect(probeAgain(null, 1)).toBe(false)
  })
})

describe('soundless: a run that failed only because its slice holds no sound', () => {
  // the vendored converter's words for a slice inside a gap of a DTS track
  const map = codec => `  Stream #0:1 -> #0:0 (${codec} -> pcm_s16le (native))`
  const gap = [map('dts (dca)'), 'Cannot determine format of input stream 0:1 after EOF', 'Error marking filters as finished', 'Conversion failed!', 'Aborted()']
  it('knows it by ffmpeg\'s words', () => expect(soundless(['Stream mapping:', ...gap])).toBe(true))
  it('not for TrueHD, which says the same when every packet is broken', () => expect(soundless([map('truehd (native)'), ...gap.slice(1)])).toBe(false))
  it('not when packets were there and could not be read, nor any other failure', () => {
    expect(soundless(['[dca @ 0x1] Error submitting packet to decoder: Invalid data found', ...gap])).toBe(false)
    expect(soundless(['Conversion failed!', 'Aborted()'])).toBe(false)
    expect(soundless([])).toBe(false)
  })
})
