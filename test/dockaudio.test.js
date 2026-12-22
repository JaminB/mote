import { describe, it, expect } from 'vitest'
import { convertFirst, sourceKind, standIn, STAND_IN, logDuration, dockPlaying } from '../js/dockaudio.js'

// canPlayType of a browser that knows only these types
const browser = (...types) => t => types.includes(t) ? 'maybe' : ''

describe('convertFirst: files the dock converts without trying the element', () => {
  it('converts WMA and the formats no browser decodes', () => {
    for (const p of ['Album/01 Track.wma', 'a.WMA', 'b.ape', 'c.wv', 'd.tta', 'e.mpc', 'f.tak', 'g.dts', 'h.ac3', 'i.amr', 'j.dsf']) {
      expect(convertFirst(p, browser())).toBe(true)
    }
  })

  it('lets the element play what it says it can', () => {
    expect(convertFirst('Album/01.aiff', browser('audio/aiff'))).toBe(false) // Safari
    expect(convertFirst('Album/01.aiff', browser())).toBe(true) // Chrome
    expect(convertFirst('x.wma', browser('audio/x-ms-wma'))).toBe(false)
    expect(convertFirst('x.caf', browser())).toBe(true)
    expect(convertFirst('x.eac3', browser('audio/eac3'))).toBe(false)
  })

  it('tries everything else first (a failure before playing converts then)', () => {
    for (const p of ['a.mp3', 'b.m4a', 'c.m4b', 'd.flac', 'e.ogg', 'f.opus', 'g.wav', 'h.mka', 'i.weba', 'noext', '']) {
      expect(convertFirst(p, browser())).toBe(false)
    }
    expect(convertFirst(null)).toBe(false)
    expect(convertFirst('x.ape')).toBe(true) // no canPlayType at all
    expect(convertFirst('x.wma')).toBe(true)
  })
})

describe('sourceKind: where the converter reads a file', () => {
  it('reads ASF and Matroska in pieces and copies anything else', () => {
    expect(sourceKind('Book/Part 01.wma')).toBe('asf')
    expect(sourceKind('x.asf')).toBe('asf')
    for (const p of ['x.mka', 'x.mkv', 'x.webm', 'x.weba']) expect(sourceKind(p)).toBe('mkv')
    for (const p of ['x.ape', 'x.ac3', 'x.aiff', 'x', undefined]) expect(sourceKind(p)).toBe('copy')
  })
})

describe('standIn: the silent WAV that keeps the dock\'s clock', () => {
  const text = (b, o) => String.fromCharCode(...b.subarray(o, o + 4))
  it('writes a PCM header of the exact length, 8-bit mono at the stand-in rate', () => {
    const w = standIn(60)
    const dv = new DataView(w.header.buffer)
    expect(w.header.length).toBe(44)
    expect([text(w.header, 0), text(w.header, 8), text(w.header, 12), text(w.header, 36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
    expect(w.size).toBe(60 * STAND_IN.rate)
    expect(dv.getUint32(4, true)).toBe(36 + w.size)
    expect(dv.getUint32(16, true)).toBe(16)
    expect(dv.getUint16(20, true)).toBe(1) // PCM
    expect(dv.getUint16(22, true)).toBe(1) // mono
    expect(dv.getUint32(24, true)).toBe(STAND_IN.rate)
    expect(dv.getUint32(28, true)).toBe(STAND_IN.rate)
    expect(dv.getUint16(32, true)).toBe(1)
    expect(dv.getUint16(34, true)).toBe(8)
    expect(dv.getUint32(40, true)).toBe(w.size)
    expect(w.blocks * STAND_IN.block + w.rest).toBe(w.size)
    expect(w.rest).toBeLessThan(STAND_IN.block)
  })

  it('rounds a length up to a whole sample, and a ten-hour book stays within a 32-bit size', () => {
    expect(standIn(1.0001).size).toBe(STAND_IN.rate + 1)
    const long = standIn(10 * 3600)
    expect(long.size).toBe(10 * 3600 * STAND_IN.rate)
    expect(new DataView(long.header.buffer).getUint32(40, true)).toBe(long.size)
  })

  it('has nothing to say without a length', () => {
    for (const d of [0, -1, NaN, Infinity, null, undefined]) expect(standIn(d)).toBeNull()
  })

  it('is silence in unsigned 8-bit, the middle of the range', () => {
    expect(STAND_IN.silence).toBe(0x80)
  })
})

describe('logDuration: the length ffmpeg reports', () => {
  it('reads hours, minutes and seconds from the input summary', () => {
    expect(logDuration(['Input #0, asf, from \'/probe/input\':', '  Duration: 00:01:00.00, start: 0.000000, bitrate: 137 kb/s'])).toBe(60)
    expect(logDuration(['  Duration: 01:02:03.45, bitrate: 64 kb/s'])).toBeCloseTo(3723.45)
    expect(logDuration(['Duration: 10:00:00'])).toBe(36000)
  })

  it('gives null when it said nothing usable', () => {
    expect(logDuration(['  Duration: N/A, bitrate: N/A'])).toBeNull()
    expect(logDuration(['  Duration: 00:00:00.00'])).toBeNull()
    expect(logDuration([])).toBeNull()
    expect(logDuration(null)).toBeNull()
  })
})

describe('dockPlaying: the play button while the converter holds', () => {
  it('shows pause while sound is on its way, play once the listener paused', () => {
    expect(dockPlaying({ paused: false })).toBe(true)
    expect(dockPlaying({ paused: true })).toBe(false)
    expect(dockPlaying({ paused: true, holding: true, want: true })).toBe(true)
    expect(dockPlaying({ paused: true, holding: true, want: false })).toBe(false)
    expect(dockPlaying({ paused: true, holding: false, want: true })).toBe(false)
    expect(dockPlaying()).toBe(false)
  })
})
