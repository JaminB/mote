import { describe, it, expect } from 'vitest'
import { statSync } from 'node:fs'
import { AHEAD, CELL, CORE_BYTES, cellSamples, coreTotal, holdAt, joinRuns, nextRun, placeCell, stillWanted } from '../js/soundplan.js'

const SR = 48000
const set = (...cells) => { const s = new Set(cells); return i => s.has(i) }
const upTo = n => i => i < n

describe('nextRun: what to convert next', () => {
  it('starts at the playhead\'s cell with one cell, wherever in it the playhead is', () => {
    expect(nextRun({ t: 0, has: set(), last: 99, waiting: true, need: 5 })).toEqual({ idx: 0, n: 1 })
    expect(nextRun({ t: 309.9, has: set(), last: 999, waiting: true, need: 5 })).toEqual({ idx: 154, n: 1 })
  })

  it('while the film stands still, asks only for what the hold still needs', () => {
    expect(nextRun({ t: 0, has: upTo(1), last: 99, waiting: true, need: 5 })).toEqual({ idx: 1, n: 2 })
    expect(nextRun({ t: 0, has: upTo(1), last: 99, waiting: true, need: 3 })).toEqual({ idx: 1, n: 1 })
    expect(nextRun({ t: 0, has: upTo(3), last: 99, waiting: true, need: 20 })).toEqual({ idx: 3, n: 5 })
  })

  it('while it plays, grows with the sound that is ahead, up to 10 s', () => {
    const n = a => nextRun({ t: 0, has: upTo(a / CELL), last: 999 }).n
    expect([2, 4, 6, 8, 10, 40].map(n)).toEqual([1, 2, 3, 4, 5, 5])
  })

  it('refills only once a whole run fits, so nothing is converted twice', () => {
    expect(nextRun({ t: 0, has: upTo(40), last: 999 })).toEqual({ idx: 40, n: 5 })
    expect(nextRun({ t: 0, has: upTo(41), last: 999 })).toBeNull()
    expect(nextRun({ t: 0, has: upTo(46), last: 999 })).toBeNull()
  })

  it('stops at the film\'s last cell and at cells already there', () => {
    expect(nextRun({ t: 90, has: upTo(48), last: 49 })).toEqual({ idx: 48, n: 2 })
    expect(nextRun({ t: 90, has: upTo(50), last: 49 })).toBeNull()
    expect(nextRun({ t: 0, has: i => i < 10 || i === 12, last: 99 })).toEqual({ idx: 10, n: 2 })
  })

  it('with 10 s chunks a run is one chunk, whatever the hold, as far ahead as ever', () => {
    const dock = { last: 99, cell: 10 }
    expect(nextRun({ ...dock, t: 8, has: set(), waiting: true, need: 20 })).toEqual({ idx: 0, n: 1 })
    expect(nextRun({ ...dock, t: 8, has: upTo(1), waiting: true, need: 20 })).toEqual({ idx: 1, n: 1 })
    expect(nextRun({ ...dock, t: 0, has: upTo(9) })).toEqual({ idx: 9, n: 1 })
    expect(nextRun({ ...dock, t: 0, has: upTo(10) })).toBeNull()
  })
})

describe('stillWanted: is the read under way still of use', () => {
  const run = { idx: 10, n: 5 } // seconds 20 to 30
  it('keeps the run that holds the first cell missing after the playhead', () => {
    expect(stillWanted(run, { t: 0, has: upTo(10), last: 99 })).toBe(true)
    expect(stillWanted(run, { t: 24, has: upTo(10), last: 99 })).toBe(true)
  })
  it('lets go of it after a seek away, forward or back, or once everything near is there', () => {
    expect(stillWanted(run, { t: 31, has: upTo(10), last: 99 })).toBe(false)
    expect(stillWanted(run, { t: 600, has: upTo(10), last: 999 })).toBe(false)
    expect(stillWanted(run, { t: 0, has: set(), last: 99 })).toBe(false)
    expect(stillWanted(run, { t: 0, has: () => true, last: 99 })).toBe(false)
  })
})

describe('holdAt: seconds ready before the film plays', () => {
  it('is what two whole 10 s chunks and the rest of the one at hand gave', () => {
    for (const [t, s] of [[0, 20], [100, 20], [101, 29], [309.5, 20.5]]) expect(holdAt(t)).toBeCloseTo(s)
  })
  it('is reached exactly at the end of a cell', () => {
    for (const t of [0, 0.3, 7.77, 101, 309.9]) expect((t + holdAt(t)) % CELL).toBeCloseTo(0)
  })
})

describe('the sample grid', () => {
  const at = { mb: 101.2345678, cb: 7.0000123, now: 7, sr: SR }
  const samples = x => Math.round(x * SR)
  it('a cell is 2 s of samples at normal speed, and a run\'s cells follow each other', () => {
    expect(cellSamples(50, { sr: SR })).toEqual({ at: 0, length: 96000 })
    expect(cellSamples(52, { from: 50, sr: SR })).toEqual({ at: 192000, length: 96000 })
  })
  it.each([0.75, 0.9, 1, 1.1, 1.3, 1.75, 2, 3])('at %d× every cell starts on a whole sample, where the one before it ends', rate => {
    let end = null; let sum = 0
    for (let i = 50; i < 90; i++) {
      const { at: from, length } = cellSamples(i, { from: 50, rate, sr: SR })
      expect(from).toBe(sum); sum += length
      const p = placeCell({ ...at, i, length, crate: rate, rate })
      expect(Math.abs(p.when * SR - samples(p.when))).toBeLessThan(1e-6)
      if (end !== null) expect(samples(p.when)).toBe(end)
      if (i > 50) expect(p.offset).toBe(0)
      end = samples(p.end)
    }
    expect(Math.abs(sum - 80 / rate * SR)).toBeLessThanOrEqual(1)
  })
  it('starts inside the playhead\'s cell, and skips on when it is late', () => {
    const p = placeCell({ i: 50, length: 96000, mb: 101, cb: 7, now: 6.9, sr: SR })
    expect(p).toMatchObject({ when: 7, offset: 1, speed: 1, end: 8 })
    expect(placeCell({ i: 50, length: 96000, mb: 101, cb: 7, now: 7.5, sr: SR })).toMatchObject({ when: 7.5, offset: 1.5, end: 8 })
  })
  it('does not play a cell that is over, or one made for another speed', () => {
    expect(placeCell({ i: 50, length: 96000, mb: 102, cb: 7, now: 7, sr: SR })).toBeNull()
    expect(placeCell({ i: 50, length: 96000, mb: 101, cb: 7, now: 8, sr: SR })).toBeNull()
    expect(placeCell({ i: 50, length: 96000, crate: 1.5, mb: 100, cb: 7, now: 7, sr: SR })).toBeNull()
  })
  it('fades only a start inside a stretched cell', () => {
    const place = o => placeCell({ i: 50, length: 64000, crate: 1.5, rate: 1.5, mb: 100, cb: 7, now: 7, sr: SR, ramp: 0.006, ...o }).fadeIn
    expect(place({})).toBe(0)
    expect(place({ mb: 101 })).toBe(0.006)
    expect(place({ mb: 101, length: 96000, crate: 1, rate: 1 })).toBe(0)
  })
})

describe('joinRuns', () => {
  it('leaves no step between two runs that lie some samples apart, and nothing else changes', () => {
    const wave = (from, n) => Float32Array.from({ length: n }, (_, k) => Math.sin((from + k) / 20)) // 382 Hz: 0.05 a sample at most
    const one = wave(0, 1000); const after = wave(1000, 192); const next = wave(1030, 1000); const raw = next.slice()
    joinRuns(after, next)
    const all = [...one, ...next]; const step = Math.max(...all.slice(1).map((x, k) => Math.abs(x - all[k])))
    expect(Math.abs(raw[0] - one[999])).toBeGreaterThan(0.5)
    expect(step).toBeLessThan(0.06)
    expect(next.slice(192)).toEqual(raw.slice(192))
    expect(next.length).toBe(1000)
  })
  it('the same sound on both sides stays as it is', () => {
    const x = Float32Array.from([0.1, -0.2, 0.3]); const y = x.slice(); joinRuns(x, y)
    y.forEach((v, k) => expect(v).toBeCloseTo(x[k]))
  })
})

describe('coreTotal: the converter\'s size', () => {
  it('is the answer\'s length, or the known size when the answer is compressed or silent', () => {
    expect(coreTotal(new Headers({ 'content-length': '123' }))).toBe(123)
    expect(coreTotal(new Headers({ 'content-length': '123', 'content-encoding': 'gzip' }))).toBe(CORE_BYTES)
    expect(coreTotal(new Headers())).toBe(CORE_BYTES)
  })
  it('matches the vendored file', () => expect(statSync('vendor/ffmpeg/ffmpeg-core.wasm').size).toBe(CORE_BYTES))
})

it('the window ahead holds whole runs', () => expect(AHEAD % CELL).toBe(0))
