import { describe, it, expect } from 'vitest'
import { statSync } from 'node:fs'
import { AHEAD, CELL, CORE_BYTES, LEAST, UNSURE, cellSamples, coreTotal, createSupply, holdNeeded, nextRun, peaksOf, placeCell, stillWanted } from '../js/soundplan.js'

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

describe('createSupply: how fast the film arrives', () => {
  it('knows nothing before the first read', () => {
    const s = createSupply()
    expect(s.rate(5e6)).toBeNull()
    s.add(1e6, 500); s.reset()
    expect(s.rate()).toBeNull()
  })
  it('averages the reads of the last while by their time, not by their count', () => {
    const s = createSupply()
    s.add(1e6, 1000); s.add(1e6, 3000)
    expect(s.rate()).toBe(5e5)
    s.add(2e7, 20000) // the ones before it are too old now
    expect(s.rate()).toBe(1e6)
  })
  it('a read of what was on disk does not hide a slow network', () => {
    const s = createSupply(() => 0)
    s.add(5e6, 20)
    expect(s.rate(4e5)).toBe(4e5)
    expect(createSupply().rate(0)).toBeNull()
  })
  it('a read that shared the line does not make the network slow, one far slower than it does', () => {
    const s = createSupply(() => 0)
    s.add(6e5, 1000)
    expect(s.rate(1e6)).toBe(1e6)
    expect(s.rate(9e6)).toBe(1.2e6)
  })
  it('slow reads while the network is said to bring nothing count by themselves', () => {
    const s = createSupply(() => 0)
    s.add(3e5, 1000)
    expect(s.rate(0)).toBe(0)
    s.add(3e5, 1000)
    expect(s.rate(0)).toBe(3e5)
  })
  it('the network counts with its mean over some seconds: neither a dip, a jump nor a lasting stop is hidden', () => {
    let at = 0; const s = createSupply(() => at)
    s.add(5e6, 20)
    expect(s.rate(8e5)).toBe(8e5)
    at = 4000; expect(s.rate(0)).toBe(8e5) // it stood at 8e5 until now
    at = 5000; expect(s.rate(4e6)).toBe(6.4e5) // the last second at 0
    at = 12000; s.rate(0); at = 18000
    expect(s.rate(0)).toBe(0)
    expect(s.rate(null)).toBe(2.5e8) // a whole file has no network
  })
  it('a read that stands still makes the supply slower while it stands', () => {
    const s = createSupply(() => 0)
    s.add(1e6, 1000)
    expect(s.rate(null, { bytes: 0, ms: 3000 })).toBe(2.5e5)
  })
})

describe('createSupply least: how far a quick start is believed', () => {
  it('a whole file at once; a network only after 10 s of reading, the read in hand counted', () => {
    const s = createSupply()
    expect(s.least(null)).toBe(LEAST)
    s.add(5e6, 4000)
    expect(s.least(5e6)).toBe(UNSURE)
    expect(s.least(5e6, { bytes: 1, ms: 6000, quiet: 100 })).toBe(LEAST)
    s.add(5e6, 6000)
    expect(s.least(5e6)).toBe(LEAST)
  })
  it('a pause seen, or going on, must be outlasted; the wait for a piece is none; another place forgets it', () => {
    const s = createSupply()
    s.add(5e6, 20000); s.quiet(900)
    expect(s.least(5e6)).toBe(LEAST)
    s.quiet(15000); s.quiet(200)
    expect(s.least(5e6)).toBe(23)
    expect(s.least(5e6, { bytes: 0, ms: 17000, quiet: 17000 })).toBe(25)
    s.reset(); s.add(5e6, 20000)
    expect(s.least(5e6)).toBe(LEAST)
  })
})

describe('holdNeeded: seconds ready before the film plays', () => {
  const flat = 5e5 // bytes a second of film
  const film = { t: 101, reach: t => t * flat, last: 1799 }; const most = 29 // up to the end of a 10 s chunk
  it('is the least when the source is clearly faster than the film', () => {
    for (const x of [3, 4, 100]) expect(holdNeeded({ ...film, supply: x * flat })).toBe(LEAST)
  })
  it('is the most when it is barely as fast, slower, or silent', () => {
    for (const x of [1, 0.5, 0]) expect(holdNeeded({ ...film, supply: x * flat })).toBe(most)
    expect(holdNeeded({ ...film, supply: 1.2 * flat })).toBeGreaterThan(20)
    expect(holdNeeded({ ...film, supply: 100 * flat, least: UNSURE })).toBe(UNSURE)
    expect(holdNeeded({ ...film, supply: 100 * flat, least: 99 })).toBe(most)
  })
  it('never falls when the source gets slower', () => {
    const h = [4, 3, 2.5, 2, 1.8, 1.6, 1.4, 1.3, 1.2].map(x => holdNeeded({ ...film, supply: x * flat }))
    expect([...h].sort((a, b) => a - b)).toEqual(h)
    expect(h.some(x => x > LEAST && x < 20)).toBe(true)
  })
  it('never asks for more than the 10 s chunks before it held: two whole ones from the start, 20 to 30 s elsewhere', () => {
    const busy = t => t * 836e3 + Math.min(t, 30) * 232e3 // a real film's first minutes: 1.07 MB/s for 30 s, then 0.84
    expect(holdNeeded({ t: 0, reach: busy, last: 673, supply: 1e6 })).toBe(20) // 16 would do at this speed
    for (const [t, s] of [[0, 20], [100, 20], [101, 29], [309.5, 20.5]]) expect(holdNeeded({ ...film, t, supply: 0 })).toBeCloseTo(s)
  })
  it('sees a costly scene coming in the film\'s index', () => {
    const reach = t => t * flat + Math.max(0, Math.min(20, t - 130)) * 3 * flat // four times the bytes for 20 s
    expect(holdNeeded({ ...film, reach, supply: 1.8 * flat })).toBeGreaterThan(holdNeeded({ ...film, supply: 1.8 * flat }))
  })
  it('counts the playing speed and the time converting takes', () => {
    expect(holdNeeded({ ...film, supply: 2.5 * flat, rate: 2 })).toBe(20)
    expect(holdNeeded({ ...film, supply: 1e9, rate: 1.5 })).toBe(8) // 5 s of listening
    expect(holdNeeded({ ...film, supply: 1e9, work: 0.01 })).toBe(LEAST)
    expect(holdNeeded({ ...film, supply: 1e9, work: 1.1 })).toBeGreaterThan(20)
  })
  it('asks for less where the film ends soon, and copes with an unknown end', () => {
    expect(holdNeeded({ ...film, t: 3592, supply: 1.2 * flat })).toBeLessThan(20)
    expect(holdNeeded({ ...film, last: Infinity, supply: 1e9 })).toBe(LEAST)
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
  it('fades only a stretched run\'s own ends and a start inside one', () => {
    const place = o => { const p = placeCell({ i: 50, length: 64000, crate: 1.5, rate: 1.5, mb: 100, cb: 7, now: 7, sr: SR, ramp: 0.006, ...o }); return [p.fadeIn, p.fadeOut] }
    expect(place({})).toEqual([0, 0])
    expect(place({ first: true })).toEqual([0.006, 0])
    expect(place({ tail: true })).toEqual([0, 0.006])
    expect(place({ mb: 101 })).toEqual([0.006, 0])
    expect(place({ length: 96000, crate: 1, rate: 1, first: true, tail: true })).toEqual([0, 0])
  })
})

describe('peaksOf', () => {
  it('is the louder channel\'s peak in each stretch, 0 to 255', () => {
    const l = new Float32Array(100); const r = new Float32Array(100)
    l[10] = -0.5; r[30] = 1; r[99] = 0.2; l[99] = 0.1
    expect([...peaksOf(l, r, 4)]).toEqual([128, 255, 0, 51])
  })
  it('of a piece shorter than its peaks says nothing louder than what is there', () => {
    expect([...peaksOf(new Float32Array([1]), new Float32Array(1), 3)]).toEqual([0, 0, 255])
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
