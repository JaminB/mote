import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import { upNext, upNextLine, playsAlone, startCountdown, cancelCountdown, countdown, resumeAt, COUNTDOWN } from '../js/watching.js'
import { entry, GB } from './fixtures.js'

const MB = 1024 ** 2

describe('upNext', () => {
  it('the next episode, across torrents, in the same version', () => {
    const a = entry(['Night.Harbor.S01E01.720p.mkv', 'Night.Harbor.S01E02.720p.mkv'])
    const b = entry(['Night.Harbor.S01E01.1080p.mkv', 'Night.Harbor.S01E02.1080p.mkv', 'Night.Harbor.S01E03.1080p.mkv'])
    const c = build([a, b])
    expect(upNext(c, { h: a.h, i: 0 })).toMatchObject({ kind: 'episode', ref: { h: a.h, i: 1 }, auto: true })
    expect(upNext(c, { h: b.h, i: 0 }).ref).toEqual({ h: b.h, i: 1 })
    // E03 only in the other torrent: there, at the resolution of the one playing when it has it
    expect(upNext(c, { h: a.h, i: 1 })).toMatchObject({ kind: 'episode', ref: { h: b.h, i: 2 } })
    expect(upNext(c, { h: b.h, i: 2 })).toBeNull() // the pack's end
  })
  it('the count runs only to a file that may play without a press: asked about the very file that would play', () => {
    const e = entry(['Night.Harbor.S01E01.720p.mkv', 'Night.Harbor.S01E02.720p.mkv'])
    const next = upNext(build([e]), { h: e.h, i: 0 })
    const asked = []
    const may = ok => (h, i) => { asked.push([h, i]); return ok }
    expect(playsAlone(next, true, may(false))).toBe(false); expect(playsAlone(next, true, may(true))).toBe(true); expect(playsAlone(next, false, may(true))).toBe(false)
    expect(asked).toEqual([[e.h, 1], [e.h, 1]])
    const s = startCountdown(next, 0, { auto: playsAlone(next, true, may(false)) })
    expect(countdown(s, COUNTDOWN * 1000)).toEqual({ show: true, left: null, fire: false })
  })
  it('keeps the resolution when the torrent has no next episode', () => {
    const a = entry(['Night.Harbor.S01E01.720p.mkv'])
    const b = entry(['Night.Harbor.S01E02.1080p.mkv'])
    const d = entry(['Night.Harbor.S01E02.720p.mkv'])
    const c = build([a, b, d])
    expect(upNext(c, { h: a.h, i: 0 }).ref).toEqual({ h: d.h, i: 0 })
  })
  it('a special only after a special; never an extra or an unrelated file', () => {
    const e = entry(['Night Harbor/Season 01/Night Harbor - s01e01.mkv', 'Night Harbor/Season 01/Night Harbor - s01e02.mkv',
      'Night Harbor/Specials/Night Harbor - s00e01.mkv', 'Night Harbor/Specials/Night Harbor - s00e02.mkv', 'Night Harbor/Extras/Making Of.mkv', ['clip.mp4', MB]])
    const c = build([e])
    expect(upNext(c, { h: e.h, i: 0 }).item.episode).toBe(2)
    expect(upNext(c, { h: e.h, i: 1 })).toBeNull()
    expect(upNext(c, { h: e.h, i: 2 })).toMatchObject({ item: { season: 0, episode: 2 } })
    expect(upNext(c, { h: e.h, i: 3 })).toBeNull() // the last special: no going back to S01E01
    expect(upNext(c, { h: e.h, i: 4 })).toBeNull()
    expect(upNext(c, { h: e.h, i: 5 })).toBeNull()
    expect(upNext(c, null)).toBeNull()
  })
  it('the next part of a film, and of an episode in parts', () => {
    const e = entry([1, 2, 3].map(n => [`Glass Hours 1926/Glass Hours part ${n}.avi`, 300 * MB]))
    const c = build([e])
    expect(upNext(c, { h: e.h, i: 0 })).toMatchObject({ kind: 'part', ref: { h: e.h, i: 1 }, n: 2, of: 3, auto: true })
    expect(upNext(c, { h: e.h, i: 2 })).toBeNull()
    const ep = entry(['Night Harbor - s01e01 - pt1.avi', 'Night Harbor - s01e01 - pt2.avi', 'Night Harbor - s01e02.avi'])
    const c2 = build([ep])
    expect(upNext(c2, { h: ep.h, i: 0 })).toMatchObject({ kind: 'part', n: 2, of: 2 })
    expect(upNext(c2, { h: ep.h, i: 1 })).toMatchObject({ kind: 'episode', item: { episode: 2 } })
  })
  it('after a film, the next of its collection is offered, never played by itself', () => {
    const e = entry(['Trilogy/1 - First Light (1931).mkv', 'Trilogy/2 - Second Light (1932).mkv'])
    const c = build([e])
    const x = upNext(c, { h: e.h, i: 0 })
    expect(x).toMatchObject({ kind: 'movie', item: { title: 'Second Light' }, auto: false })
    expect(upNextLine(x)).toBe('next in Trilogy · Second Light (1932)')
    expect(upNext(c, { h: e.h, i: 1 })).toBeNull()
    expect(upNext(build([entry(['First Light (1931).mkv'])]), { h: build([]).h, i: 0 })).toBeNull()
    const lone = entry(['First Light (1931).mkv'])
    expect(upNext(build([lone]), { h: lone.h, i: 0 })).toBeNull()
  })
})

describe('upNextLine', () => {
  it('says what comes', () => {
    expect(upNextLine({ kind: 'episode', item: { season: 1, episode: 3, title: 'Fog' } })).toBe('next · S01 E03 · Fog')
    expect(upNextLine({ kind: 'episode', item: { season: 1, episode: 3 } })).toBe('next · S01 E03')
    expect(upNextLine({ kind: 'part', n: 2, of: 8 })).toBe('next · part 2 of 8')
    expect(upNextLine({ kind: 'movie', item: { title: 'X' } })).toBe('next in the collection · X')
    expect(upNextLine(null)).toBe('')
  })
})

describe('countdown', () => {
  const next = { kind: 'episode', auto: true }
  it('counts ten seconds, then plays', () => {
    const s = startCountdown(next, 1000)
    expect(countdown(s, 1000)).toEqual({ show: true, left: COUNTDOWN, fire: false })
    expect(countdown(s, 1000 + 9001)).toEqual({ show: true, left: 1, fire: false })
    expect(countdown(s, 1000 + 10000)).toEqual({ show: true, left: 0, fire: true })
  })
  it('a press stops the count; the card stays', () => {
    const s = cancelCountdown(startCountdown(next, 0))
    expect(countdown(s, 60000)).toEqual({ show: true, left: null, fire: false })
    expect(cancelCountdown(s)).toBe(s)
    expect(cancelCountdown(null)).toBeNull()
  })
  it('off by preference, or for a film offered from a collection', () => {
    expect(countdown(startCountdown(next, 0, { auto: false }), 20000)).toEqual({ show: true, left: null, fire: false })
    expect(countdown(startCountdown({ kind: 'movie', auto: false }, 0), 20000).fire).toBe(false)
  })
  it('nothing next, no card', () => {
    expect(startCountdown(null, 0)).toBeNull()
    expect(countdown(null, 0)).toEqual({ show: false, left: null, fire: false })
  })
})

describe('resumeAt', () => {
  it('goes back a little after a while away', () => {
    expect(resumeAt(600, 3000, 30 * 1000)).toBe(600)
    expect(resumeAt(600, 3000, 10 * 60 * 1000)).toBe(590)
    expect(resumeAt(600, 3000, 3 * 3600 * 1000)).toBe(570)
    expect(resumeAt(600, 3000, 3 * 86400 * 1000)).toBe(540)
    expect(resumeAt(5, 3000, 3 * 86400 * 1000)).toBe(0)
  })
  it('leaves no place, and a place past the end, as they are', () => {
    expect(resumeAt(0, 3000, 1e9)).toBe(0)
    expect(resumeAt(undefined, 3000, 1e9)).toBeUndefined()
    expect(resumeAt(4000, 100, 1e9)).toBe(4000)
    expect(resumeAt(600, NaN, 1e9)).toBe(540)
    expect(GB).toBeGreaterThan(0)
  })
})
