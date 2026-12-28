import { describe, it, expect } from 'vitest'
import { BANDS, BEAT, FFT, QUICK, WAVE, bandAt, bandsOf, calm, clockForm, newCalm, pace, quick, stillFrame, waveOf } from '../js/spectrum.js'

const RATE = 48000
const silence = () => new Float32Array(FFT / 2).fill(-Infinity)
const flat = v => Array(BANDS).fill(v)
const square = (hz, t) => Math.floor(t * hz * 2) % 2 ? 0 : 1

describe('bandsOf', () => {
  it('a tone is loudest in its own band, at any rate of the context', () => {
    for (const rate of [RATE, 44100]) {
      for (const hz of [60, 250, 1000, 4000, 16000]) {
        const db = silence(); db[Math.round(hz / (rate / FFT))] = -20
        const bands = bandsOf(db, rate)
        expect(Math.abs(bands.indexOf(Math.max(...bands)) - bandAt(hz))).toBeLessThan(1)
      }
    }
  })
  it('silence, numbers that are none and bands above what the rate holds are 0; nothing is over 1', () => {
    expect(bandsOf(silence(), RATE)).toEqual(flat(0))
    expect(bandsOf(new Float32Array(FFT / 2).fill(NaN), RATE)).toEqual(flat(0))
    expect(bandsOf(new Float32Array(FFT / 2).fill(0), RATE).every(v => v === 1)).toBe(true)
    expect(bandsOf(new Float32Array(FFT / 2).fill(-20), 8000).at(-1)).toBe(0)
  })
  it('the lowest band hears at any rate, though its bins are wider than the band', () => {
    const at = rate => bandsOf(new Float32Array(FFT / 2).fill(-30), rate)
    for (const rate of [96000, 192000, 384000]) {
      const bands = at(rate)
      for (let i = 0; i < 6; i++) expect(Math.abs(bands[i + 1] - bands[i])).toBeLessThan(0.06)
      expect(bands[0]).toBeGreaterThan(0)
    }
  })
  it('louder is higher', () => {
    const at = db => bandsOf(new Float32Array(FFT / 2).fill(db), RATE)[12]
    expect(at(-80)).toBeLessThan(at(-60))
    expect(at(-60)).toBeLessThan(at(-50))
  })
})

describe('waveOf', () => {
  it('begins where the sound rises through zero, whatever moment it was caught at', () => {
    const tone = from => Float32Array.from({ length: FFT }, (_, i) => Math.sin((i + from) / 40))
    const a = waveOf(tone(0)); const b = waveOf(tone(97))
    expect(a).toHaveLength(WAVE)
    for (let k = 0; k < WAVE; k++) expect(Math.abs(a[k] - b[k])).toBeLessThan(0.05)
  })
  it('is flat for silence and never past 1', () => {
    expect(waveOf(new Float32Array(FFT))).toEqual(Array(WAVE).fill(0))
    expect(Math.max(...waveOf(new Float32Array(FFT).fill(9)))).toBe(1)
  })
})

describe('the clock form', () => {
  it('is the same at the same place of the song, between 0 and 1, and slow', () => {
    expect(clockForm(20, 200)).toEqual(clockForm(20, 200))
    for (let t = 0; t < 200; t += 0.5) {
      const now = clockForm(t, 200).bands; const then = clockForm(t + 1 / 60, 200).bands
      expect(now.every((v, i) => v >= 0 && v <= 1 && Math.abs(v - then[i]) < 0.005)).toBe(true)
    }
  })
  it('works without a place or a length', () => {
    for (const [at, dur] of [[NaN, NaN], [-1, 0], [undefined, Infinity]]) expect(clockForm(at, dur).bands.every(Number.isFinite)).toBe(true)
  })
})

describe('calm', () => {
  const run = (raw, seconds, see, fps = 60) => { const s = newCalm(); for (let k = 0; k < seconds * fps; k++) see(calm(s, raw(k / fps), 1 / fps), k / fps) }
  it('fast values follow the sound; slow ones hardly move when it swings more than three times a second', () => {
    for (const hz of [3.1, 5, 10, 20]) {
      let fast = [1, 0]; let slow = [1, 0]
      run(t => ({ bands: flat(square(hz, t)) }), 8, (f, t) => {
        if (t < 4) return
        fast = [Math.min(fast[0], f.level), Math.max(fast[1], f.level)]
        slow = [Math.min(slow[0], f.slow.level), Math.max(slow[1], f.slow.level)]
      })
      expect(slow[1] - slow[0]).toBeLessThan(0.06)
      if (hz <= 5) expect(fast[1] - fast[0]).toBeGreaterThan(0.4)
    }
  })
  it('slow values still get where the sound stays', () => {
    let end
    run(() => ({ bands: flat(0.8) }), 3, f => { end = f.slow.level })
    expect(end).toBeCloseTo(0.8, 2)
  })
  it('a 20 Hz square wave never gives more than three beats in a second, and none rises in less than 150 ms', () => {
    const tops = []; let was = 0; let rising = false; let steep = 0
    run(t => ({ bands: flat(square(20, t)) }), 10, (f, t) => {
      if (f.beat < was && rising) tops.push(t)
      rising = f.beat > was
      steep = Math.max(steep, f.beat - was)
      was = f.beat
    })
    expect(tops.length).toBeGreaterThan(0)
    for (const t of tops) expect(tops.filter(x => x >= t && x < t + 1).length).toBeLessThanOrEqual(3)
    expect(steep).toBeLessThanOrEqual(1 / 60 / BEAT.rise + 1e-9)
  })
  it('finds the beat of a drum', () => {
    let tops = 0; let was = 0; let rising = false
    run(t => ({ bands: flat(0).map((_, i) => i < 5 ? Math.exp(-(t * 2 % 1) * 6) : 0.2) }), 10, f => { if (f.beat < was && rising) tops++; rising = f.beat > was; was = f.beat })
    expect(tops).toBeGreaterThanOrEqual(18)
    expect(tops).toBeLessThanOrEqual(21)
  })
  it('the beat never falls at once, also when the clock takes over from the sound or gives it back', () => {
    const s = newCalm(); let was = 0; let steep = 0; let k = 0
    const go = (raw, n) => { for (; n--; k++) { const f = calm(s, raw(k / 60), 1 / 60); steep = Math.max(steep, was - f.beat); was = f.beat } }
    const drum = t => ({ bands: flat(Math.exp(-(t * 2 % 1) * 6)) })
    for (let n = 0; n < 12; n++) { go(drum, 40 + n * 7); go(() => ({ ...clockForm(2.6, 100) }), 90) } // its beat is 1 there
    expect(was).toBeGreaterThan(0.9)
    go(() => ({ bands: flat(0) }), 5)
    expect(steep).toBeLessThan(1.05 / 60 / BEAT.fall)
  })
  it('nothing broken gets through: wrong numbers, no wave, a long gap, a clock that runs back', () => {
    const s = newCalm()
    for (const [raw, dt] of [[{ bands: flat(NaN), wave: [NaN, 9] }, 1 / 60], [{ bands: [] }, 60], [{ bands: flat(7) }, -1], [{ ...clockForm(5, 10), beat: NaN }, NaN]]) {
      const f = calm(s, raw, dt)
      for (const v of [...f.bands, ...f.slow.bands, ...f.wave, f.level, f.beat]) expect(v >= -1 && v <= 1).toBe(true)
    }
  })
  it('says whether it heard', () => {
    expect(calm(newCalm(), { bands: flat(0) }, 0.1).heard).toBe(true)
    expect(calm(newCalm(), clockForm(1, 2), 0.1).heard).toBe(false)
  })
})

describe('who gets which values', () => {
  const f = () => calm(newCalm(), { bands: flat(1) }, 1 / 60)
  it('fast ones only for a', () => {
    const now = f()
    expect(pace(now, 'a')).toBe(now)
    for (const c of ['b', 'ink', 'bg', undefined]) expect(pace(now, c)).toBe(now.slow)
  })
  it('thin marks of any colour, while all of them together stay under 10,000 px²', () => {
    const now = f()
    expect(quick(now, 6000)).toBe(now)
    expect(quick(now, 3999)).toBe(now)
    expect(quick(now, 1)).toBe(now.slow) // that would make 10,000
    expect(quick(f(), QUICK)).toEqual(f().slow)
    for (const area of [NaN, undefined, -5, Infinity]) { const g = f(); expect(quick(g, area)).toBe(g.slow) }
    expect(QUICK).toBeLessThan(21824 / 2)
  })
})

it('the still picture is always the same one', () => {
  expect(stillFrame()).toEqual(stillFrame())
  expect(stillFrame().level).toBeGreaterThan(0.1)
})
