import { describe, it, expect, beforeEach } from 'vitest'
import { createAhead, createDecks, deviceOf, loadedToEnd, mayLoad } from '../js/decks.js'

const ranges = (...r) => ({ length: r.length, start: n => r[n][0], end: n => r[n][1] })

describe('when the next song may be loaded', () => {
  const near = { device: 'windows', hidden: false, book: false, converting: false, paused: false, at: 185, duration: 200, rate: 1, buffered: ranges([0, 200]) }
  it('shortly before the end, when all of this one is here', () => {
    expect(mayLoad(near)).toBe(true)
    expect(mayLoad({ ...near, at: 100 })).toBe(false)
    expect(mayLoad({ ...near, at: 165, rate: 2 })).toBe(true) // 17.5 s at that speed
    expect(mayLoad({ ...near, buffered: ranges([0, 190]) })).toBe(false)
    expect(mayLoad({ ...near, buffered: ranges([0, 50], [180, 199.4]) })).toBe(true)
    expect(mayLoad({ ...near, buffered: undefined })).toBe(false)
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
    expect(loadedToEnd(ranges([0, 50], [60, 200]), 40, 200)).toBe(false)
  })
})

// an <audio> as far as it is used here
class Deck extends EventTarget {
  volume = 1; preservesPitch = true; defaultPlaybackRate = 1; playbackRate = 1; muted = false; readyState = 0; error = null; paused = true; attr = null; onloadedmetadata = null
  set src (v) { this.attr = v; this.readyState = 0 }
  get src () { return this.attr }
  removeAttribute () { this.attr = null }
  load () { this.readyState = 0; this.error = null }
  pause () { this.paused = true }
  say (type) { this.dispatchEvent(new Event(type)) }
}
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
    expect([made.length, decks.take(one, 'u1'), decks.held]).toEqual([1, false, null])
    decks.load(one, 'u1')
    expect([made.length, decks.held, decks.now === first]).toEqual([2, { ...one, url: 'u1' }, true])
  })
  it('the song ready there is taken, at the same volume, and only it is heard', () => {
    const heard = []
    decks.hear('play', ev => heard.push(made.indexOf(ev.target)))
    ready(one)
    decks.hear('ended', ev => heard.push(made.indexOf(ev.target)))
    first.volume = 0.4; first.muted = true; first.paused = false
    made[1].say('play'); expect(heard).toEqual([])
    expect(decks.take(one, 'u1')).toBe(true)
    expect([decks.now === made[1], decks.now.volume, decks.now.muted, first.paused, first.src]).toEqual([true, 0.4, true, true, 'u0'])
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
    Object.assign(first, { volume: 0, muted: true, preservesPitch: false, playbackRate: 1.5, defaultPlaybackRate: 1.25 })
    decks.take(one, 'u1')
    expect(seen).toEqual([[1, 0, true, false, 1.5, 1.25, true]])
    made[1].volume = 0.7
    decks.back()
    expect(seen[1]).toEqual([0, 0.7, true, false, 1.5, 1.25, true])
    expect(decks.now.sinkId).toBe(undefined) // what a browser does not have is not made up
  })
  it('and back again with the song after it', () => {
    ready(one); decks.take(one, 'u1')
    decks.load(two, 'u2'); first.readyState = 4 // before the first has let go
    decks.settle(); expect(first.src).toBe('u2')
    expect(decks.take(two, 'u2')).toBe(true)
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
    expect(decks.take(one, 'u1')).toBe(false)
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
