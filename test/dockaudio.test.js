import { describe, it, expect } from 'vitest'
import { convertFirst, sourceKind, standIn, STAND_IN, logDuration, dockPlaying, usableLength, convertOnError, startNow, sliceUsable, tempName, tempLock, isTemp, TEMP_PREFIX } from '../js/dockaudio.js'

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

  it('refuses a length past the cap: no 20-million-part blob, no wrapped 32-bit size', () => {
    const most = standIn(STAND_IN.maxSeconds)
    expect(most.size).toBe(STAND_IN.maxSeconds * STAND_IN.rate)
    expect(36 + most.size).toBeLessThan(2 ** 32) // the RIFF size field holds it
    expect(new DataView(most.header.buffer).getUint32(4, true)).toBe(36 + most.size)
    expect(standIn(STAND_IN.maxSeconds + 0.01)).toBeNull()
    expect(standIn(2 ** 52 / 1e7)).toBeNull()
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

  it('gives null for a length past the cap, so it is neither stood in for nor kept', () => {
    expect(logDuration(['  Duration: 100:00:00.00'])).toBe(STAND_IN.maxSeconds)
    expect(logDuration(['  Duration: 100:00:00.01'])).toBeNull()
    expect(logDuration(['  Duration: 2562047:47:16.85'])).toBeNull()
  })
})

describe('usableLength', () => {
  it('takes a length from above zero up to the cap', () => {
    expect(usableLength(1)).toBe(1)
    expect(usableLength(STAND_IN.maxSeconds)).toBe(STAND_IN.maxSeconds)
    for (const d of [0, -1, NaN, Infinity, null, undefined, STAND_IN.maxSeconds + 1, '60']) expect(usableLength(d)).toBeNull()
  })
})

describe('convertOnError: an element error before the file played', () => {
  it('converts only when the browser says it cannot decode the file', () => {
    expect(convertOnError({ code: 4 })).toBe(true) // MEDIA_ERR_SRC_NOT_SUPPORTED
    expect(convertOnError({ code: 3 })).toBe(true) // MEDIA_ERR_DECODE
  })

  it('never copies a file because the network or the bridge failed', () => {
    expect(convertOnError({ code: 2 })).toBe(false) // MEDIA_ERR_NETWORK: a 5xx, a restarted bridge
    expect(convertOnError({ code: 1 })).toBe(false) // aborted
    expect(convertOnError({})).toBe(false)
    expect(convertOnError()).toBe(false)
  })

  it('converts once, and never a file that had played', () => {
    expect(convertOnError({ code: 4, played: true })).toBe(false)
    expect(convertOnError({ code: 4, converted: true })).toBe(false)
  })
})

describe('startNow: the dock\'s converter once its stand-in is loaded', () => {
  it('starts unless the theater converts and nobody asked this file to play', () => {
    expect(startNow({ want: false, theater: false })).toBe(true)
    expect(startNow({ want: true, theater: false })).toBe(true)
    expect(startNow({ want: true, theater: true })).toBe(true) // play pressed: the dock takes it
    expect(startNow({ want: false, theater: true })).toBe(false) // preparing must not stop the film's
    expect(startNow()).toBe(true)
  })
})

describe('sliceUsable: a slice the dock can stand in for', () => {
  it('needs the file\'s length', () => {
    expect(sliceUsable({ duration: 60 })).toBe(true)
    expect(sliceUsable({ duration: undefined })).toBe(false) // Matroska with cues and no Duration
    expect(sliceUsable({ duration: { toString: () => '60' } })).toBe(false)
    expect(sliceUsable({ duration: STAND_IN.maxSeconds + 1 })).toBe(false)
    expect(sliceUsable(null)).toBe(false)
  })
})

describe('temporary copies: names and locks', () => {
  it('names a copy by tab, torrent and file, the dock\'s apart', () => {
    expect(tempName({ tab: 'ab12cd341', hash: '0123456789abcdef', idx: 3 })).toBe('fx-ab12cd341-01234567-3')
    expect(tempName({ tab: 'ab12cd341', hash: '0123456789abcdef', idx: 3, dock: true })).toBe('fx-a-ab12cd341-01234567-3')
    expect(tempName({ tab: 'x1', hash: 'h', idx: 0 })).not.toBe(tempName({ tab: 'x2', hash: 'h', idx: 0 })) // two tabs, one file
  })

  it('locks each copy under its own name', () => {
    expect(tempLock('fx-a-1-2-3')).toBe('mote:fx-a-1-2-3')
    expect(tempLock('fx-1')).not.toBe(tempLock('fx-2'))
  })

  it('tells the copies from anything else in OPFS', () => {
    expect(isTemp(tempName({ tab: 't', hash: 'h', idx: 0, dock: true }))).toBe(true)
    expect(isTemp(tempName({ tab: 't', hash: 'h', idx: 0 }))).toBe(true)
    expect(isTemp('fx-a-01234567-0')).toBe(true) // an older page's
    expect(isTemp('library')).toBe(false)
    expect(isTemp(null)).toBe(false)
    expect(TEMP_PREFIX).toBe('fx-')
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
