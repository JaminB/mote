import { describe, it, expect } from 'vitest'
import { rewindFor, backFrom, resumePlace, newerPlace, createSleep, sleepText, createWayBack, leftText } from '../js/listening.js'

const NOW = 1e9
const c = (dur, pos, w) => ({ dur, pos: pos || null, w: w || 0 })

describe('listening: coming back', () => {
  it('goes back further the longer it was', () => {
    expect([0, 59, 60, 3599, 3600, 86399, 86400, 1e9, NaN, -5].map(rewindFor)).toEqual([0, 0, 10, 10, 30, 30, 60, 60, 0, 0])
  })
  it('resumes a little earlier, into the file before when it has to', () => {
    const at = (t, away) => resumePlace([c(100), c(100, [t, 100, NOW - away]), c(100)], NOW)
    expect(at(50, 5)).toEqual({ at: 1, t: 50 })
    expect(at(50, 600)).toEqual({ at: 1, t: 40 })
    expect(at(20, 7200)).toEqual({ at: 0, t: 90 })
    expect(resumePlace([c(100, [20, 100, NOW - 1e6])], NOW)).toEqual({ at: 0, t: 0 }) // never before the start
  })
  it('starts at the beginning when nothing was heard, or everything', () => {
    expect(resumePlace([c(100)], NOW)).toEqual({ at: 0, t: 0 })
    expect(resumePlace([c(100, null, NOW)], NOW)).toEqual({ at: 0, t: 0 })
  })
  it('stays inside the file while lengths are missing', () => {
    expect(backFrom([c(0), c(0)], { at: 1, t: 50 }, 10)).toEqual({ at: 1, t: 40 })
    expect(backFrom([c(0), c(0)], { at: 1, t: 5 }, 10)).toEqual({ at: 1, t: 0 })
    expect(backFrom([c(100)], { at: 0, t: 5 }, 0)).toEqual({ at: 0, t: 5 })
  })
})

describe('listening: another device went on', () => {
  const book = (t, when) => [c(1000, [900, 1000, 50]), c(1000, [t, 1000, when])]
  it('its newer place counts', () => expect(newerPlace(book(500, 200), { at: 0, t: 900 }, 100)).toEqual({ at: 1, t: 500 }))
  it('not one that is older, as old, or as good as here', () => {
    expect(newerPlace(book(500, 90), { at: 0, t: 900 }, 100)).toBeNull()
    expect(newerPlace(book(500, 101), { at: 0, t: 900 }, 100)).toBeNull()
    expect(newerPlace(book(500, 200), { at: 1, t: 480 }, 100)).toBeNull()
  })
  it('not the end: finishing elsewhere does not move a paused page', () => {
    expect(newerPlace([c(1000, null, 200)], { at: 0, t: 5 }, 100)).toBeNull()
  })
  it('works without lengths', () => {
    const cs = [c(0), c(0, [500, 0, 200])]
    expect(newerPlace(cs, { at: 0, t: 5 }, 100)).toEqual({ at: 1, t: 500 })
    expect(newerPlace(cs, { at: 1, t: 490 }, 100)).toBeNull()
  })
})

describe('listening: sleep timer', () => {
  const timer = () => { let t = 0; const s = createSleep({ now: () => t }); return { s, after: (sec, o) => { t += sec * 1000; return s.tick(o) } } }
  it('stops after its minutes of listening, quieter at the end', () => {
    const { s, after } = timer()
    s.set(15, { time: 100 })
    expect(after(0)).toEqual({ stop: false, time: 100, gain: 1 })
    expect(after(870).gain).toBe(1)
    expect([after(20).gain, s.left]).toEqual([0.5, 10])
    expect(after(10)).toEqual({ stop: true, time: 100, gain: 1 })
    expect([s.choice, after(1)]).toEqual([0, null])
  })
  it('does not count a pause', () => {
    const { s, after } = timer()
    s.set(15); after(0); after(60); s.pause()
    after(9999)
    expect(s.left).toBe(840)
  })
  it('a control used near the end asks for the whole time again; earlier it only marks the place', () => {
    const { s, after } = timer()
    s.set(15, { time: 0 }); after(0); after(300)
    s.touch({ time: 300 })
    expect(s.left).toBe(600)
    after(500); s.touch({ time: 800 })
    expect(s.left).toBe(900)
    expect(after(901).time).toBe(800)
  })
  it('end of chapter: stops there, follows a jump, never fades', () => {
    const { s, after } = timer()
    s.set('chapter', { time: 5, chapter: 2 })
    expect(s.choice).toBe('chapter')
    expect(after(1, { chapter: 2, chapterLeft: 5 })).toMatchObject({ stop: false, gain: 1 })
    s.touch({ time: 9, chapter: 4 })
    expect(after(1, { chapter: 4, chapterLeft: 50 }).stop).toBe(false)
    expect(after(1, { chapter: 5, chapterLeft: 700 })).toMatchObject({ stop: true, time: 9 }) // ran past the end
    s.set('chapter', { chapter: 1 })
    expect(after(1, { chapter: 1, chapterLeft: 0.3 }).stop).toBe(true)
  })
  it('off is off', () => {
    const { s, after } = timer()
    s.set(30); s.set(0); s.touch({ time: 1 }); s.pause()
    expect([s.choice, s.left, after(1)]).toEqual([0, null, null])
  })
  it('says so', () => {
    expect([{ choice: 0 }, { choice: 15, left: 700 }, { choice: 'chapter' }].map(sleepText)).toEqual(['', 'stops in 12 min', 'stops after this chapter'])
  })
})

describe('listening: the way back', () => {
  it('is offered after a big jump, for a while', () => {
    const w = createWayBack()
    w.jump(100, 130)
    expect(w.time).toBeNull()
    w.jump(100, 5000)
    expect([w.time, w.tick(60), w.time, w.tick(61), w.time]).toEqual([100, false, 100, true, null])
    expect(w.tick(1)).toBe(false)
  })
  it('several jumps in a row are one search: the way back leads to where it began', () => {
    const w = createWayBack()
    w.jump(100, 5000); w.jump(5000, 7000)
    expect(w.time).toBe(100)
    w.jump(7000, 110)
    expect(w.time).toBeNull()
    w.jump(100, 5000); w.tick(20); w.jump(5020, 9000)
    expect(w.time).toBe(5020)
  })
  it('a kept place lasts longer; unknown places offer nothing', () => {
    const w = createWayBack()
    w.keep(50); w.tick(500)
    expect(w.time).toBe(50)
    w.clear(); w.jump(null, 5); w.jump(5, null)
    expect(w.time).toBeNull()
  })
})

it('what is left, at the speed it is heard', () => {
  const cs = [c(3600), c(3600)]
  expect([leftText(cs, 0), leftText(cs, 3600, 2), leftText(cs, 7200), leftText([c(0)], 5), leftText(cs, null), leftText(cs, 0, 0)]).toEqual(['2h left', '30 min left', '1 min left', '', '', '2h left'])
})
