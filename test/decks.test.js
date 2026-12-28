import { describe, it, expect, beforeEach } from 'vitest'
import { createAhead, createDecks, deviceOf, loadedTo, mayLoad, volumeWords } from '../js/decks.js'
import { gains } from '../js/fades.js'
import { Deck, ranges, standInClock } from './fakedeck.js'

describe('when the next song may be loaded', () => {
  const near = { device: 'windows', hidden: false, book: false, converting: false, paused: false, at: 185, duration: 200, rate: 1, buffered: ranges([0, 200]) }
  it('shortly before the end, when all of this one is here', () => {
    expect(mayLoad(near)).toBe(true)
    expect(mayLoad({ ...near, at: 100 })).toBe(false)
    expect(mayLoad({ ...near, at: 165, rate: 2 })).toBe(true) // 17.5 s at that speed
    expect(mayLoad({ ...near, buffered: ranges([0, 190]) })).toBe(false)
    expect(mayLoad({ ...near, buffered: ranges([0, 50], [180, 199.4]) })).toBe(true)
    expect(mayLoad({ ...near, buffered: undefined })).toBe(false)
    expect(mayLoad({ ...near, at: 174 })).toBe(false)
    expect(mayLoad({ ...near, at: 174, fade: 6 })).toBe(true) // so much earlier for a fade
    expect(mayLoad({ ...near, duration: NaN })).toBe(false)
    expect(mayLoad({ ...near, duration: Infinity })).toBe(false)
  })
  it('never for a book, a converted file or a paused song', () => {
    for (const no of ['book', 'converting', 'paused']) expect(mayLoad({ ...near, [no]: true })).toBe(false)
  })
  it('on a phone only in sight, on an iPhone never, on a computer always', () => {
    expect(mayLoad({ ...near, hidden: true })).toBe(true)
    expect(mayLoad({ ...near, device: 'android' })).toBe(true)
    expect(mayLoad({ ...near, device: 'android', hidden: true })).toBe(false)
    expect(mayLoad({ ...near, device: 'ios' })).toBe(false)
  })
  it('an Android device that asks for desktop sites says it is Linux', () => {
    expect([deviceOf('linux-x64', 5), deviceOf('linux-arm64', 1), deviceOf('linux-x64', 0), deviceOf('windows', 10), deviceOf(null, 5)]).toEqual(['android', 'android', 'linux-x64', 'windows', null])
  })
  it('a hole ahead is not the end', () => {
    expect(loadedTo(ranges([0, 50], [60, 200]), 40, 200)).toBe(false)
  })
})

describe('whether the next song\'s torrent is opened ahead', () => {
  const song = { h: 'a', i: 1 }; const play = {}
  it('once in a play, however often it fails', () => {
    const ahead = createAhead()
    expect(ahead(play, song)).toBe(true)
    expect(ahead(play, { ...song }, { ready: false })).toBe(false)
    expect(ahead(play, { ...song })).toBe(false)
    expect(ahead(play, { h: 'b', i: 0 })).toBe(true) // another song follows now
  })
  it('again in another play: the same two songs once more, after Stop let go of it', () => {
    const ahead = createAhead()
    ahead(play, song)
    expect(ahead({}, song)).toBe(true)
  })
  it('again when it was open and is gone, and never while it is there', () => {
    const ahead = createAhead()
    ahead(play, song)
    expect(ahead(play, song, { ready: true })).toBe(false)
    expect(ahead(play, song)).toBe(true)
  })
})

describe('the two elements', () => {
  const one = { h: 'a', i: 1 }; const two = { h: 'a', i: 2 }
  let made, decks, first
  beforeEach(() => { made = []; decks = createDecks(() => { const d = new Deck(); made.push(d); return d }); first = decks.now; first.src = 'u0' })
  const ready = song => { decks.load(song, 'u' + song.i); made[1].readyState = 4 }

  it('the second is made only when it is needed', () => {
    decks.drop(); decks.settle()
    expect([made.length, decks.take(one, 'u1'), decks.held, decks.length]).toEqual([1, null, null, NaN])
    decks.load(one, 'u1')
    expect([made.length, decks.held, decks.now === first]).toEqual([2, { ...one, url: 'u1', at: 0 }, true])
  })
  it('the song ready there is taken, at the same volume, and only it is heard', () => {
    const heard = []
    decks.hear('play', ev => heard.push(made.indexOf(ev.target)))
    ready(one)
    decks.hear('ended', ev => heard.push(made.indexOf(ev.target)))
    decks.volume = 0.4; decks.muted = true; first.paused = false
    made[1].say('play'); expect(heard).toEqual([])
    expect(decks.take(one, 'u1')).toEqual({ at: 0 })
    expect([decks.now === made[1], decks.now.volume, decks.muted, first.paused, first.src]).toEqual([true, 0.4, true, true, 'u0'])
    first.say('play'); first.say('ended'); expect(heard).toEqual([])
    made[1].say('play'); made[1].say('ended'); expect(heard).toEqual([1, 1])
    first.onloadedmetadata = () => {}
    decks.settle(); expect([first.src, first.onloadedmetadata]).toEqual([null, null])
    decks.settle(); expect(decks.now.src).toBe('u1')
  })
  it('goes on as loud and as fast, before anyone is told of the turn', () => {
    const seen = []
    decks.turned(el => seen.push([made.indexOf(el), el.volume, el.muted, el.preservesPitch, el.playbackRate, el.defaultPlaybackRate, el.paused]))
    ready(one)
    decks.volume = 0
    Object.assign(first, { muted: true, preservesPitch: false, playbackRate: 1.5, defaultPlaybackRate: 1.25 })
    decks.take(one, 'u1')
    expect(seen).toEqual([[1, 0, true, false, 1.5, 1.25, true]])
    decks.volume = 0.7
    decks.back()
    expect(seen[1]).toEqual([0, 0.7, true, false, 1.5, 1.25, true])
    expect(decks.now.sinkId).toBe(undefined) // what a browser does not have is not made up
  })
  it('and back again with the song after it', () => {
    ready(one); decks.take(one, 'u1')
    decks.load(two, 'u2'); first.readyState = 4 // before the first has let go
    decks.settle(); expect(first.src).toBe('u2')
    expect(decks.take(two, 'u2')).toEqual({ at: 0 })
    expect([decks.now === first, made.length]).toEqual([true, 2])
  })
  // each of these leaves the element that plays to load the song itself
  it.each([
    ['not ready yet', () => { decks.load(one, 'u1'); made[1].readyState = 2 }],
    ['another song', () => ready(two)],
    ['another address', () => { decks.load(one, 'old'); made[1].readyState = 4 }],
    ['an error not told yet', () => { ready(one); made[1].error = { code: 4 } }],
    ['it failed', () => { ready(one); made[1].say('error') }],
    ['let go of (hidden, paused, stopped)', () => { ready(one); decks.drop() }]
  ])('one element: %s', (_, before) => {
    before()
    expect(decks.take(one, 'u1')).toBe(null)
    expect([decks.now === first, first.src, made[1].src, decks.held]).toEqual([true, 'u0', null, null])
  })
  it('a song that failed there is not tried there again, another is', () => {
    ready(one); made[1].say('error')
    decks.load(one, 'u1'); expect(decks.held).toBe(null)
    decks.load(two, 'u2'); expect(decks.held).toMatchObject(two)
  })
  it('an error of the one that plays does not touch the one that waits', () => {
    ready(one); first.say('error')
    expect(decks.held).toMatchObject(one)
  })
  it('the same song asked for again is not loaded twice', () => {
    ready(one); decks.load(one, 'u1')
    expect(made[1].readyState).toBe(4)
  })
  it('tells of a song loaded and let go of, once each, and not of one taken', () => {
    const seen = []
    decks.changed(() => seen.push(decks.held?.i ?? null))
    ready(one); decks.load(one, 'u1'); decks.drop(); decks.drop()
    ready(two); decks.take(two, 'u2')
    expect(seen).toEqual([1, null, 2])
  })
  it('refused by the browser: back to the first, and one element from then on', () => {
    ready(one); decks.take(one, 'u1'); decks.back(true)
    expect([decks.now === first, made[1].src]).toEqual([true, null])
    decks.load(two, 'u2'); expect(decks.held).toBe(null)
  })
  it('any other failure costs this song only, three in a row the second element', () => {
    ready(one); decks.take(one, 'u1'); decks.back()
    expect(decks.now === first).toBe(true)
    ready(two); expect(decks.held).toMatchObject(two) // the next one is tried
    made[1].say('error')
    decks.load({ h: 'b', i: 3 }, 'u3'); expect(decks.held).toMatchObject({ i: 3 })
    made[1].say('error')
    decks.load({ h: 'b', i: 4 }, 'u4'); expect(decks.held).toBe(null)
  })
  it('one that sounds between them starts the count again; one stopped before it sounds does not', () => {
    const fail = i => { decks.load({ h: 'b', i }, 'x'); made.find(d => d !== decks.now).say('error') }
    fail(1); fail(2)
    ready(one); decks.take(one, 'u1'); decks.sounds()
    fail(3); fail(4)
    decks.load(two, 'u2'); expect(decks.held).toMatchObject(two)
    first.readyState = 4; decks.take(two, 'u2'); decks.settle()
    fail(5)
    decks.load(one, 'u1'); expect(decks.held).toBe(null)
  })
})

describe('two songs at once', () => {
  const one = { h: 'a', i: 1 }; const two = { h: 'a', i: 2 }
  const loud = () => made.map(d => Math.round(d.volume * 100) / 100)
  let made, decks, a, b
  beforeEach(() => {
    t = 1000; made = []; decks = createDecks(() => { const d = new Deck(); made.push(d); return d })
    a = decks.now; a.src = 'u0'; a.paused = false; a.currentTime = 196
    decks.load(one, 'u1'); b = made[1]; b.readyState = 4; b.onloadedmetadata()
  })
  let t
  const to = (at, sung = at - 196) => { a.currentTime = at; b.currentTime = sung; return decks.step(t += 50) }

  it('one gets quieter as the other gets louder; half way the second is taken, at the end the first lets go', () => {
    decks.volume = 0.5; decks.rate = 1.25
    expect([decks.join(4), decks.fading, b.paused, b.playbackRate]).toEqual([true, true, false, 1.25])
    expect(loud()).toEqual([0.5, 0])
    expect([to(197), to(198), to(198.1)]).toEqual([null, 'half', null]) // told once
    expect(loud()).toEqual([0.34, 0.37])
    const heard = []; decks.hear('ended', ev => heard.push(made.indexOf(ev.target)))
    expect(decks.take(one, 'u1')).toEqual({ at: 0 }); decks.sounds()
    expect([decks.now === b, a.paused, a.src, decks.fading]).toEqual([true, false, 'u0', true])
    decks.load(two, 'u2'); expect(decks.held).toBe(null) // the first still sounds there
    decks.volume = 1; decks.muted = true
    expect([to(199), loud(), a.muted]).toEqual([null, [0.38, 0.92], true])
    a.ended = true; a.say('ended'); expect(heard).toEqual([])
    expect([decks.step(t), loud()]).toEqual(['over', [0, 1]])
    expect(decks.cut()).toEqual({ at: 200, duration: 200 })
    expect([a.src, b.paused, b.volume, decks.fading, decks.step(), decks.cut()]).toEqual([null, false, 1, false, null, null])
  })
  it('cut before half way: the first goes on, the second waits at its start', () => {
    decks.volume = 0.8; decks.join(4); to(197)
    expect(decks.cut()).toBe(null)
    expect([a.paused, a.volume, b.paused, b.currentTime, decks.held?.i]).toEqual([false, 0.8, true, 0, 1])
    expect(decks.take(one, 'u1')).toEqual({ at: 0 }) // and can be taken at the end
  })
  it('cut after it: the second goes on alone, the first is told where it stopped', () => {
    decks.volume = 0.8; decks.join(4); to(198); decks.take(one, 'u1'); to(199)
    expect(decks.cut()).toEqual({ at: 199, duration: 200 })
    expect([a.paused, a.src, b.paused, b.volume, b.currentTime]).toEqual([true, null, false, 0.8, 3])
  })
  it('let go of while it sounds: silent, and the first as loud as ever', () => {
    decks.join(4); to(197); decks.drop()
    expect([b.paused, b.src, a.volume, decks.fading]).toEqual([true, null, 1, false])
    decks.load(two, 'u2'); b.readyState = 4; decks.join(3); a.currentTime = 197.5
    decks.load(one, 'u1') // another song follows now
    expect([decks.fading, decks.held.i, b.paused, a.volume]).toEqual([false, 1, true, 1])
  })
  it('an error of the second ends it', () => {
    decks.join(4); to(197); b.say('error')
    expect([decks.fading, decks.held, a.volume]).toEqual([false, null, 1])
  })
  it.each([['NotAllowedError', false], ['NotSupportedError', true]])('%s: the first goes on alone', async (name, again) => {
    b.refuse = name
    decks.join(4); to(197, 0)
    await new Promise(resolve => setTimeout(resolve))
    expect([decks.fading, decks.held, a.volume, a.paused, decks.can]).toEqual([false, null, 1, false, again])
    decks.load(two, 'u2'); expect(!!decks.held).toBe(again)
  })
  it('a play() stopped by the cut itself is no failure', async () => {
    b.refuse = 'AbortError'
    decks.join(4); decks.cut()
    await new Promise(resolve => setTimeout(resolve))
    expect([decks.held?.i, decks.can]).toEqual([1, true])
  })
  it('a hidden page whose steps come too seldom: the volumes stay as they were until it is cut', () => {
    decks.join(4); expect(to(196.5)).toBe(null)
    const was = loud()
    a.currentTime = 198.4; expect(decks.step(t += 401, true)).toBe('late')
    expect(loud()).toEqual(was)
    decks.cut(); expect([a.volume, a.paused, b.paused, b.currentTime]).toEqual([1, false, true, 0])
    decks.join(1.5); to(198.5); a.currentTime = 198.6; expect(decks.step(t += 400, true)).toBe(null) // a new fade counts anew
  })
  it('a page in sight that hangs for a while: as loud as the place the first has come to', () => {
    decks.join(4); to(196.5); const was = loud(); t += 900
    expect(to(197.4)).toBe(null); expect(loud()).toEqual(was) // never by a leap
    let last = a.volume
    for (let n = 0; n < 4; n++) { to(197.4); expect(last - a.volume).toBeLessThan(0.08); expect(a.volume).toBeLessThan(last); last = a.volume }
    const power = loud().reduce((s, v) => s + v * v, 0)
    expect(power).toBeCloseTo(1, 1); expect(a.volume).toBeCloseTo(gains(0.35).out)
  })
  it('one that hung past half way: the second gets one more step to have begun', () => {
    decks.join(4); to(196.1, 0); t += 2500
    expect(to(198.6, 0)).toBe(null)
    expect(to(198.7, 0.1)).toBe('half')
  })
  it('a page that hangs at every step still comes to the place', () => {
    decks.join(4); to(196.5); t += 500; to(197); t += 500; to(197.6)
    expect(a.volume).toBeCloseTo(gains(0.4).out)
  })
  it('one step more, not one after every hang', () => {
    decks.join(4); to(196.1, 0); t += 2500
    expect(to(198.6, 0)).toBe(null); t += 500
    expect(to(198.7, 0)).toBe('silent')
  })
  it('a first step that comes past half way gives it one more too', () => {
    decks.join(4)
    expect([to(198.5, 0), to(198.6, 0.1)]).toEqual([null, 'half'])
  })
  it('the first ended while the page hung and little of the second was heard: it begins anew', () => {
    decks.join(4); to(196.2); expect(decks.unheard).toBe(false)
    a.ended = true; b.currentTime = 6.2; t += 6000
    expect([decks.unheard, decks.step(t)]).toEqual([true, 'late'])
    decks.cut(); expect([b.paused, b.currentTime]).toEqual([true, 0])
  })
  it('... but not once a third of the fade was heard, nor when it is taken already', () => {
    decks.join(4); to(197.5); a.ended = true; expect(decks.unheard).toBe(false)
    decks.take(one, 'u1'); expect(decks.unheard).toBe(false)
  })
  it('one that hung: the first counts as stopped only once it is seen to stand still', () => {
    decks.join(4); to(196.5); to(198); decks.take(one, 'u1')
    t += 900; expect(to(198)).toBe(null)
    t += 400; expect(to(198)).toBe(null)
    expect(to(198)).toBe('over')
  })
  it('one that does not move by half way', () => {
    decks.join(4); to(197, 0)
    expect(to(198, 0)).toBe('silent')
  })
  it('not without a song, not ready, not loaded for it, not twice', () => {
    b.readyState = 2; expect(decks.join(4)).toBe(false)
    b.readyState = 4; b.buffered = ranges([0, 3]); expect(decks.join(4)).toBe(false)
    b.buffered = ranges([0, 9]); expect([decks.join(4), decks.join(4)]).toEqual([true, false])
    decks.drop(); expect(decks.join(4)).toBe(false)
  })
  it('a song that goes on where it was left starts there, and waits there again', () => {
    decks.load(two, 'u2', duration => duration / 2); b.onloadedmetadata(); b.readyState = 4
    expect([b.currentTime, decks.length]).toEqual([100, 200])
    decks.join(4); expect(to(197, 101)).toBe(null)
    decks.cut(); expect(b.currentTime).toBe(100)
    expect(decks.take(two, 'u2')).toEqual({ at: 100 })
  })
  it('the page makes it quieter without touching the listener’s volume', () => {
    decks.volume = 0.5; decks.level = 0.5
    expect([a.volume, decks.volume]).toEqual([0.25, 0.5])
    decks.level = 1; expect(a.volume).toBe(0.5)
  })
  it('a browser that keeps the volume to itself', () => {
    const d = createDecks(() => Object.defineProperty(new Deck(), 'volume', { get: () => 1, set () {} }))
    d.volume = 0.3
    expect([d.can, d.settable, d.volume]).toEqual([false, false, 1])
  })
})

describe('the volume', () => {
  let made, decks, time
  beforeEach(() => { made = []; time = standInClock(); decks = createDecks(() => { const d = new Deck(); made.push(d); return d }) })
  it('is told while it is below full', () => {
    const at = (volume, muted = false, settable = true) => volumeWords({ volume, muted, settable })
    expect([at(1), at(0.4), at(0.999), at(0), at(1, true), at(0.4, false, false)]).toEqual(['', 'volume 40%', 'volume 99%', 'volume 0%', 'volume 0%', ''])
  })
  it('rises to full in a second, by the clock', () => {
    const told = []; decks.volumed(() => told.push(decks.volume))
    decks.volume = 0.4; decks.rise(1, time)
    time.run(500); expect(decks.volume).toBeCloseTo(0.7); expect(made[0].volume).toBeCloseTo(0.7)
    time.run(600); expect([decks.volume, made[0].volume, told.at(-1), time.waiting]).toEqual([1, 1, 1, 0])
  })
  it('muted: from silence', () => {
    // silent before it is heard again
    let first = null; Object.defineProperty(made[0], 'muted', { get () { return this.m }, set (v) { if (!v && this.m) first ??= this.volume; this.m = v } })
    decks.muted = true; decks.rise(1, time)
    expect([first, decks.muted, made[0].volume]).toEqual([0, false, 0])
    time.run(1100); expect(made[0].volume).toBe(1)
  })
  it('muted meanwhile: it stops there', () => {
    decks.volume = 0.4; decks.rise(1, time); time.run(500); decks.muted = true; const { volume } = decks
    time.run(2000); expect([decks.volume, decks.muted, time.waiting]).toEqual([volume, true, 0]); expect(volume).toBeLessThan(0.75)
  })
  it('a tab held back: in steps of a tenth, never by a leap', () => {
    const told = []; decks.volume = 0.2; decks.rise(1, time)
    for (let n = 0; n < 9; n++) { time.run(1000, 1000); told.push(Math.round(decks.volume * 100)) }
    expect([told, time.waiting]).toEqual([[30, 40, 50, 60, 70, 80, 90, 100, 100], 0])
  })
  it('one set meanwhile stays, and so does the page’s own part', () => {
    decks.volume = 0.2; decks.level = 0.5; decks.rise(1, time); time.run(300); decks.volume = 0.3
    time.run(2000); expect([decks.volume, made[0].volume, time.waiting]).toEqual([0.3, 0.15, 0])
  })
  it('a song left by hand that fails to get quieter is silent all the same, and nothing stays so', async () => {
    const done = decks.leave(0.25, () => { throw new Error('x') }, time)
    try { time.run(25) } catch { /* the page's fault */ }
    await done
    expect([made[0].paused, made[0].volume, decks.leaving, time.waiting]).toEqual([true, 1, null, 0])
  })
})
