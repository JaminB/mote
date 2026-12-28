import { describe, it, expect, beforeEach } from 'vitest'
import { createDecks } from '../js/decks.js'
import { createFader, fadeDock } from '../js/fader.js'
import { Deck, standInClock } from './fakedeck.js'

describe('what the page tells it of the dock', () => {
  const S = { play: { hash: 'a', idx: 1, kept: 5 }, opening: null }
  let book = null; let dc = null; const heard = []
  const film = () => true
  const dock = fadeDock({ S, film, around: (hash, idx) => ({ prev: null, next: { h: hash, i: idx + 1 } }), book: () => book, converting: () => dc, progress: (...x) => heard.push(x) })
  it('the play, the neighbour, what is on its way, and the rest as given', () => {
    expect([dock.play() === S.play, dock.neighbour(), dock.opening(), dock.film === film]).toEqual([true, { h: 'a', i: 2 }, null, true])
    S.opening = { hash: 'b', idx: 3 }; expect(dock.opening()).toEqual({ h: 'b', i: 3 })
  })
  it('a converted file is as little a song as a book', () => {
    expect(dock.book()).toBe(false)
    dc = {}; expect(dock.book()).toBe(true)
    dc = null; book = {}; expect(dock.book()).toBe(true)
  })
  it('how far a play was heard, by its file', () => { dock.heard(S.play, 12, 200); expect(heard).toEqual([['a', 1, 12, 200]]) })
})

// The dock as far as it matters: two songs, "one" plays and "two" waits.
describe('the dock while songs fade', () => {
  const one = { h: 'a', i: 1 }; const two = { h: 'b', i: 2 }
  let made, decks, fader, time, d, heard, a, b
  beforeEach(() => {
    made = []; heard = []; time = standInClock()
    decks = createDecks(() => { const x = new Deck(); made.push(x); return x })
    d = { play: { hash: 'a', idx: 1 }, next: two, neighbour: null, opening: null, film: false, book: false, away: false, hidden: false, setting: 4, stepped: 0 }
    fader = createFader(decks, {
      play: () => d.play,
      song: () => d.play && { h: d.play.hash, i: d.play.idx },
      next: () => d.next,
      neighbour: () => d.neighbour,
      opening: () => d.opening,
      film: () => d.film,
      book: () => d.book,
      away: () => d.away,
      hidden: () => d.hidden,
      setting: () => d.setting,
      // as the page does it: asked for, then taken
      step: () => { d.stepped++; if (d.stuck) { d.opening = two; return } decks.take(two, 'u2'); decks.sounds(); d.play = { hash: 'b', idx: 2 }; d.next = null },
      pause: () => { decks.now.pause(); fader.end() },
      heard: ({ hash, idx }, at, duration) => heard.push([hash, idx, at, duration])
    }, time)
    a = decks.now; a.src = 'u1'; a.paused = false; a.currentTime = 196
    decks.load(two, 'u2'); b = made[1]; b.readyState = 4; b.onloadedmetadata()
  })
  const go = (seconds, each = x => { for (const el of made) if (!el.paused && !el.ended) el.currentTime += x }) => time.run(seconds * 1000, 50, each)
  const start = (seconds = 0) => { a.say('timeupdate'); expect(decks.fading).toBe(true); go(seconds) }
  const sounding = () => made.filter(x => !x.paused && !x.ended)
  // whatever happened: one element, as loud as the listener has it, and no timer
  const alone = el => { expect(sounding()).toEqual([el]); expect(el.volume).toBeCloseTo(decks.volume); expect([decks.fading, time.waiting]).toEqual([false, 0]) }

  it('from the first to the second; how far the first was heard is told of the first', () => {
    decks.volume = 0.5; start(2.2)
    expect([d.stepped, decks.now === b, sounding().length, heard]).toEqual([1, true, 2, []])
    go(1.6); a.ended = true; go(0.1)
    alone(b); expect(heard).toEqual([['a', 1, 200, 200]])
  })
  it.each([
    ['neighbours on an album', { neighbour: two }], ['off', { setting: 0 }], ['a film is open', { film: true }], ['a phone out of sight', { away: true }],
    ['something else is on its way', { opening: one }], ['nothing plays', { play: null }]
  ])('does not begin: %s', (_, but) => { Object.assign(d, but); a.say('timeupdate'); expect(decks.fading).toBe(false) })
  it('begins when the neighbour on the album is another song than the one that follows', () => { d.neighbour = { h: 'b', i: 3 }; start() })

  it.each([['before', 1, 0], ['after', 3, 1]])('a pause %s half way silences both, and one goes on', (_, at, n) => {
    start(at); const now = decks.now
    now.pause(); now.say('pause')
    expect([sounding(), decks.fading, now.volume, heard.length]).toEqual([[], false, 1, n])
    now.paused = false; alone(now)
  })
  it.each([['before', 1], ['after', 3]])('a seek %s half way', (_, at) => { start(at); decks.now.say('seeking'); alone(decks.now) })
  it.each([['before', 1], ['after', 3]])('a film opened %s half way', (_, at) => { start(at); d.film = true; go(0.05); alone(decks.now) })
  it('cut after half way: the first keeps the place it had come to, under its own name', () => {
    start(3); fader.end()
    expect(heard[0].slice(0, 2)).toEqual(['a', 1]); expect(heard[0][2]).toBeCloseTo(199); expect(d.play.hash).toBe('b')
    fader.end(); expect(heard).toHaveLength(1)
  })
  it.each([
    ['an error', () => { a.error = { code: 3 } }, 0.05],
    ['a pause of it alone', () => { a.pause() }, 0.05],
    ['an end that never comes', () => { a.duration = 200 }, 0.6]
  ])('the first stops after half way, %s: the second is as loud as it should be', (_, stop, soon) => {
    start(3); stop(); go(soon, x => { b.currentTime += x })
    alone(b)
  })
  it.each([['first', 1], ['second', 2.5]])('a page in sight that hangs in the %s half fades on', (_, at) => {
    start(at); time.run(900, 900, x => { for (const el of made) if (!el.paused) el.currentTime += x })
    expect([decks.fading, sounding().length]).toEqual([true, 2])
    go(4 - at - 1); a.ended = true; go(0.1)
    alone(b); expect(d.stepped).toBe(1)
  })
  it.each([['the timer', () => time.run(50, 50)], ['the end', () => { fader.over() }]])('the first ended while the page hung: the second starts at its beginning, %s first', (_, tell) => {
    start(0.2); a.currentTime = 200; a.ended = true; b.currentTime = 6.2; time.run(0)
    tell(); if (decks.held) d.stepped || fader.over()
    expect([decks.fading, b.currentTime, time.waiting]).toEqual([false, 0, 0])
  })
  it('a held-back tab: cut, and not begun again in this song', () => {
    d.hidden = true; start(1); time.run(401, 401)
    alone(a); a.say('timeupdate'); expect(decks.fading).toBe(false)
    d.play = { ...d.play }; a.say('timeupdate'); expect(decks.fading).toBe(true)
  })
  it('a late step while the second is on its way into the dock does not cut it', () => {
    d.hidden = d.stuck = true; start(2.2); expect(d.opening).toEqual(two)
    time.run(500, 500); expect([decks.fading, b.paused]).toEqual([true, false])
  })
  it('the queue changed: the first plays to its end', () => { start(1); d.next = one; go(1.2); alone(a); expect(d.stepped).toBe(0) })
  it('ended meanwhile, and the queue changed: on to the next as at any end', () => {
    start(1); d.next = one; a.ended = true; fader.over(); expect(d.stepped).toBe(1)
  })
  it('the second never moves: the first goes on alone', () => { start(); go(2.2, x => { a.currentTime += x }); alone(a) })

  describe('another song by hand', () => {
    const leave = () => { fader.leave(true); d.opening = one }
    it('goes quiet in a quarter of a second, then its element is as loud as before', async () => {
      decks.volume = 0.6; leave()
      const done = decks.leaving; go(0.1)
      expect(a.volume).toBeLessThan(0.6); expect(a.paused).toBe(false)
      go(0.2); await done
      expect([a.paused, a.volume, decks.leaving, time.waiting]).toEqual([true, 0.6, null, 0])
    })
    it.each([['before', 1], ['after', 3]])('%s half way: from as loud as it is then, never louder; the other is silent', (_, at) => {
      start(at); const now = decks.now; const was = now.volume
      leave(); expect(sounding()).toEqual([now]); expect(now.volume).toBeCloseTo(was)
      let last = was; for (let n = 0; n < 4; n++) { go(0.05); expect(now.volume <= last).toBe(true); last = now.volume }
      go(0.1); expect([now.paused, now.volume, decks.leaving]).toEqual([true, 1, null])
    })
    it('twice in one breath: goes on getting quieter', () => {
      leave(); const first = decks.leaving; go(0.2); const { volume } = a
      decks.level = 1; leave()
      expect([a.volume, decks.leaving === first]).toEqual([volume, true]); expect(volume).toBeLessThan(0.5)
      go(0.1); expect(a.paused).toBe(true)
    })
    it.each([['a book', { book: true }], ['off', { setting: 0 }], ['a phone out of sight', { away: true }]])('at once: %s', (_, but) => {
      Object.assign(d, but); leave(); expect([a.paused, decks.leaving]).toEqual([true, null])
    })
    it('at once for anything but a song', () => { fader.leave(false); expect(a.paused).toBe(true) })
  })
})
