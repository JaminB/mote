import { describe, it, expect, vi, afterEach } from 'vitest'
import { FFT } from '../js/spectrum.js'
import { LINGER, canCapture, createTap, tapFor } from '../js/soundtap.js'

afterEach(() => { vi.restoreAllMocks() })
const on = { hear: true, shown: true, hidden: false, still: false, playing: true }

describe('which sound', () => {
  const ask = more => tapFor({ ...on, converted: false, capture: true, ...more })
  it('the converter\'s, else a capture, else none', () => {
    expect(ask()).toEqual({ source: 'capture', linger: false })
    expect(ask({ converted: true })).toEqual({ source: 'converted', linger: false })
    expect(ask({ converted: true, capture: false }).source).toBe('converted')
    expect(ask({ capture: false }).source).toBeNull()
  })
  it('none at once with the setting off, the page hidden or reduced motion', () => {
    for (const more of [{ hear: false }, { hidden: true }, { still: true }]) expect(ask({ ...more, shown: false })).toEqual({ source: null, linger: false })
  })
  it('none after a while without a picture, or while paused', () => {
    for (const more of [{ shown: false }, { playing: false }]) expect(ask(more)).toEqual({ source: null, linger: true })
  })
  it('only an unprefixed captureStream counts', () => {
    expect([canCapture({ captureStream () {} }), canCapture({ mozCaptureStream () {} }), canCapture({}), canCapture(null)]).toEqual([true, false, false, false])
  })
  it('Firefox gives none: nobody has tried there whether the song stays to be heard', () => {
    expect(canCapture({ captureStream () {}, mozCaptureStream () {} })).toBe(false)
    expect(canCapture({ captureStream () {} }, 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0')).toBe(false)
    expect(canCapture({ captureStream () {} }, 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36')).toBe(true)
  })
})

// An element as Chromium's: every capture of it lives as long as it does, each new file gives each of them a new track, and
// only one of those has the sound; here it is the oldest capture's.
function element ({ loaded = true, fails = false } = {}) {
  const el = {
    streams: [],
    sounding: null,
    fails,
    captureStream () {
      if (el.fails) throw new Error('refused')
      const list = []
      const stream = { list, getAudioTracks: () => [...list], getTracks: () => [...list], removeTrack: t => { list.splice(list.indexOf(t), 1) } }
      el.streams.push(stream)
      if (loaded) start(stream)
      return stream
    },
    load () { loaded = true; el.end(); for (const s of [...el.streams].reverse()) start(s) }, // loadedmetadata, or play after ended
    skip () { loaded = true; for (const s of [...el.streams].reverse()) start(s) }, // another file before the end: the old track stays, live
    end () { for (const t of el.streams.flatMap(s => s.list)) t.readyState = 'ended' }
  }
  const start = s => { const t = { readyState: 'live', stopped: false, stop () { this.stopped = true; this.readyState = 'ended' } }; s.list.push(t); el.sounding = t }
  return el
}
// ... and a stand-in for WebAudio that remembers what is connected to what
function browser ({ state = 'running', ...how } = {}) {
  const made = { contexts: [] }; const els = [element(how)]
  class Ctx {
    constructor (how) { this.how = how; this.state = state; this.sampleRate = 48000; this.destination = { output: true }; this.links = []; this.resumed = 0; made.contexts.push(this) }
    node (what) { const n = { what, connect: to => { this.links.push([n, to]) }, disconnect: to => { this.links = this.links.filter(l => l[0] !== n || l[1] !== to) } }; return n }
    createAnalyser () {
      const a = this.node('analyser')
      const hears = () => this.links.some(([from, to]) => to === a && (from.what === 'bus' || els.some(el => el.sounding === from.track && from.track.readyState === 'live')))
      return Object.assign(a, { frequencyBinCount: FFT / 2, getFloatFrequencyData: x => x.fill(hears() ? -30 : -Infinity), getFloatTimeDomainData: x => x.fill(hears() ? 0.5 : 0) })
    }

    createMediaStreamSource (stream) { return Object.assign(this.node('stream'), { track: stream.list[0] }) }
    resume () { this.resumed++; return Promise.resolve() }
    close () { this.state = 'closed'; return Promise.resolve() }
  }
  class Stream { constructor (list) { this.list = list } }
  const timers = new Map(); let n = 0
  const later = (fn, ms) => { timers.set(++n, { fn, ms }); return n }
  const never = id => { timers.delete(id) }
  const ring = () => { for (const [id, t] of [...timers]) { timers.delete(id); t.fn() } }
  const second = o => { els.push(element(o)); return els.at(-1) }
  return { made, el: els[0], second, Ctx, timers, ring, make: more => createTap({ el: els[0], AudioContext: Ctx, MediaStream: Stream, later, never, ...more }) }
}
const LOUD = -30

describe('the tap', () => {
  it('captures into a context without an output, and reads it', () => {
    const b = browser(); const tap = b.make()
    expect(tap.read()).toBeNull()
    expect([b.made.contexts.length, b.el.streams.length]).toEqual([0, 0]) // nothing before it is asked for
    tap.set(on); tap.set(on)
    expect([b.made.contexts.length, b.el.streams.length]).toEqual([1, 1])
    const [ctx] = b.made.contexts
    expect(ctx.links.map(([from, to]) => [from.what, to.what])).toEqual([['stream', 'analyser']])
    expect(ctx.links[0][1]).toMatchObject({ fftSize: FFT, smoothingTimeConstant: 0 })
    const got = tap.read()
    expect([got.db.length, got.time.length, got.rate]).toEqual([FFT / 2, FFT, 48000])
    expect([got.db[0], got.time[0]]).toEqual([LOUD, 0.5])
  })
  it('hears one song after the other, with one capture for all of them', () => {
    const b = browser(); const tap = b.make()
    tap.set(on)
    for (let song = 1; song <= 3; song++) {
      if (song > 1) { b.el.load(); tap.fresh() }
      expect(tap.read().db[0]).toBe(LOUD)
    }
    expect([b.el.streams.length, b.made.contexts.length]).toEqual([1, 1])
    expect(b.made.contexts[0].links).toHaveLength(1)
  })
  it('after quick skips the newest track is heard, and the old ones are gone', () => {
    const b = browser(); const tap = b.make()
    tap.set(on)
    const first = b.el.streams[0].list[0]
    for (let k = 0; k < 5; k++) b.el.skip()
    expect(b.el.streams[0].list).toHaveLength(6)
    tap.fresh()
    expect(tap.read().db[0]).toBe(LOUD)
    expect([b.el.streams[0].list.length, first.stopped, b.el.streams[0].list[0].stopped]).toEqual([1, true, false])
  })
  it('the page hears of the next file before the capture does (seen in Chrome): the new track is found a moment later', () => {
    const b = browser(); const tap = b.make()
    tap.set(on)
    for (let song = 2; song <= 4; song++) {
      tap.fresh(); b.el.skip()
      let got; for (let k = 0; k < 6; k++) got = tap.read()
      expect(got.db[0]).toBe(LOUD)
      expect(b.el.streams[0].list).toHaveLength(1)
    }
    expect([b.el.streams.length, b.made.contexts[0].links.length]).toEqual([1, 1])
  })
  it('its context has no output device; a browser that does not know that gets a plain one', () => {
    const b = browser(); b.make().set(on)
    expect(b.made.contexts[0].how).toEqual({ sinkId: { type: 'none' } })
    const old = browser()
    class Old extends old.Ctx { constructor (how) { if (how) throw new TypeError('sinkId'); super() } }
    const tap = old.make({ AudioContext: Old }); tap.set(on)
    expect(old.made.contexts.map(c => c.how)).toEqual([undefined])
    expect(tap.read().db[0]).toBe(LOUD)
  })
  it('the same song again from its end: new tracks and no word of it', () => {
    for (const how of ['read', 'set']) {
      const b = browser(); const tap = b.make()
      tap.set(on)
      for (let k = 0; k < 3; k++) {
        b.el.end(); b.el.load()
        if (how === 'set') tap.set(on)
        expect(tap.read().db[0]).toBe(LOUD)
      }
      expect(b.el.streams).toHaveLength(1)
    }
  })
  it('a song that takes long to load, or to start again, is heard once it is there', () => {
    const b = browser({ loaded: false }); const tap = b.make()
    tap.set(on)
    for (let k = 0; k < 200; k++) expect(tap.read()).toBeNull()
    for (let k = 0; k < 2; k++) {
      b.el.load()
      for (let k = 0; k < 6; k++) tap.read()
      expect(tap.read().db[0]).toBe(LOUD)
      b.el.end()
      for (let k = 0; k < 20; k++) expect(tap.read()).toBeNull()
    }
    expect(b.el.streams).toHaveLength(1)
  })
  it('stays a while without a picture, then closes; a hidden page closes it at once, and it hears again after that', () => {
    const b = browser(); const tap = b.make()
    tap.set(on); tap.set({ ...on, shown: false }); tap.set({ ...on, shown: false })
    expect([...b.timers.values()].map(t => t.ms)).toEqual([LINGER])
    expect(tap.read()).toBeNull()
    tap.set(on)
    expect(b.timers.size).toBe(0)
    expect(tap.read()).not.toBeNull()
    expect(b.made.contexts).toHaveLength(1)
    tap.set({ ...on, playing: false }); b.ring()
    expect(b.made.contexts[0]).toMatchObject({ state: 'closed', links: [] })
    tap.set(on)
    expect(b.made.contexts).toHaveLength(2)
    tap.set({ ...on, hidden: true })
    expect([b.made.contexts[1].state, b.timers.size]).toEqual(['closed', 0])
    for (let k = 0; k < 20; k++) expect(tap.read()).toBeNull()
    tap.set(on)
    expect(tap.read().db[0]).toBe(LOUD)
    expect(b.el.streams.length).toBe(1)
    expect(b.el.streams[0].list.map(t => t.stopped)).toEqual([false]) // stopped, it would never come back
  })
  it('another tap of the same element shares its capture', () => {
    const b = browser(); const one = b.make(); const two = b.make()
    one.set(on); one.close(); two.set(on)
    expect(two.read().db[0]).toBe(LOUD)
    expect(b.el.streams).toHaveLength(1)
  })
  it('a context the browser holds back is asked to go on, and gives nothing until it does', () => {
    const b = browser({ state: 'suspended' }); const tap = b.make()
    tap.set(on)
    expect(b.made.contexts[0].resumed).toBe(1)
    expect(tap.read()).toBeNull()
    b.made.contexts[0].state = 'running'
    expect(tap.read()).not.toBeNull()
  })
  it('a context held back later is asked again, now and then', () => {
    const b = browser(); const tap = b.make()
    tap.set(on); tap.read()
    const [ctx] = b.made.contexts
    ctx.state = 'suspended'
    for (let k = 0; k < 120; k++) expect(tap.read()).toBeNull()
    expect(ctx.resumed).toBeGreaterThan(0)
    expect(ctx.resumed).toBeLessThan(6)
    ctx.state = 'running'
    expect(tap.read()).not.toBeNull()
  })
  it('turns to another element and back, each captured once, also one that has no track yet', () => {
    const b = browser(); const other = b.second({ loaded: false }); const tap = b.make()
    tap.turn(b.el)
    expect(b.made.contexts).toHaveLength(0) // nobody listens
    tap.set(on); tap.turn(other)
    expect(tap.read()).toBeNull()
    other.load()
    for (let k = 0; k < 6; k++) tap.read()
    expect(tap.read().db[0]).toBe(LOUD)
    for (let k = 0; k < 3; k++) {
      b.el.load(); tap.turn(b.el)
      expect(tap.read().db[0]).toBe(LOUD)
      other.load(); tap.turn(other)
      expect(tap.read().db[0]).toBe(LOUD)
    }
    expect([b.el.streams.length, other.streams.length, b.made.contexts.length]).toEqual([1, 1, 1])
    expect(b.made.contexts[0].links).toHaveLength(1)
  })
  it('a browser that refuses is asked once a song', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = browser({ fails: true }); const tap = b.make()
    tap.set(on); tap.set(on); tap.read()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(tap.read()).toBeNull()
    expect(b.made.contexts.map(c => c.state)).toEqual(['closed'])
    b.el.fails = false; tap.fresh()
    expect(tap.read().db[0]).toBe(LOUD)
  })
  it('the context of a capture closes when a converted song follows', () => {
    const b = browser(); let player = null
    const tap = b.make({ converter: () => player })
    tap.set(on)
    const ctx = new b.Ctx(); player = { ctx, bus: ctx.node('bus') }
    tap.set(on)
    expect(b.made.contexts.map(c => c.state)).toEqual(['closed', 'running'])
    expect(tap.read()).not.toBeNull()
  })
  it('hears a converted file off its branch, follows it into another context, and never closes that', () => {
    const b = browser(); let player = null
    const tap = b.make({ converter: () => player })
    const play = () => { const ctx = new b.Ctx(); return { ctx, bus: ctx.node('bus') } }
    player = play()
    tap.set(on)
    expect(player.ctx.links.map(([from, to]) => [from.what, to.what])).toEqual([['bus', 'analyser']])
    expect(b.el.streams).toHaveLength(0)
    const old = player; player = play() // its output got stuck
    expect(tap.read()).not.toBeNull()
    expect([old.ctx.links.length, player.ctx.links.length]).toEqual([0, 1])
    tap.close()
    expect([player.ctx.state, player.ctx.links.length]).toEqual(['running', 0])
    player = { ctx: player.ctx, bus: null } // no branch could be made
    tap.set(on)
    expect(tap.read()).toBeNull()
  })
  it('goes from a converted file to a captured one', () => {
    const b = browser(); const ctx = new b.Ctx(); let player = { ctx, bus: ctx.node('bus') }
    const tap = b.make({ converter: () => player })
    tap.set(on); player = null
    expect(tap.read()).not.toBeNull()
    expect(b.el.streams).toHaveLength(1)
  })
})
