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

// a stand-in for WebAudio that remembers what is connected to what
function browser ({ state = 'running', tracks = 1, fails = false } = {}) {
  const made = { contexts: [], streams: [], tracks, fails }
  class Ctx {
    constructor () { this.state = state; this.sampleRate = 48000; this.destination = { output: true }; this.links = []; this.resumed = 0; made.contexts.push(this) }
    node (what) { const n = { what, connect: to => { this.links.push([n, to]) }, disconnect: to => { this.links = this.links.filter(l => l[0] !== n || l[1] !== to) } }; return n }
    createAnalyser () { return Object.assign(this.node('analyser'), { frequencyBinCount: FFT / 2, getFloatFrequencyData: a => a.fill(-30), getFloatTimeDomainData: a => a.fill(0.5) }) }
    createMediaStreamSource (stream) { return Object.assign(this.node('stream'), { stream }) }
    resume () { this.resumed++; return Promise.resolve() }
    close () { this.state = 'closed'; return Promise.resolve() }
  }
  const el = {
    captureStream () {
      if (made.fails) throw new Error('refused')
      const list = Array.from({ length: made.tracks }, () => ({ readyState: 'live', stopped: false, stop () { this.stopped = true; this.readyState = 'ended' } }))
      const stream = { list, getAudioTracks: () => list, getTracks: () => list }
      made.streams.push(stream)
      return stream
    }
  }
  const timers = new Map(); let n = 0
  const later = (fn, ms) => { timers.set(++n, { fn, ms }); return n }
  const never = id => { timers.delete(id) }
  const ring = () => { for (const [id, t] of [...timers]) { timers.delete(id); t.fn() } }
  return { made, el, Ctx, timers, ring, make: more => createTap({ el, AudioContext: Ctx, later, never, ...more }) }
}

describe('the tap', () => {
  it('captures into a context without an output, and reads it', () => {
    const b = browser(); const tap = b.make()
    expect(tap.read()).toBeNull()
    expect(b.made.contexts).toHaveLength(0) // nothing before it is asked for
    tap.set(on); tap.set(on)
    expect([b.made.contexts.length, b.made.streams.length]).toEqual([1, 1])
    const [ctx] = b.made.contexts
    expect(ctx.links.map(([from, to]) => [from.what, to.what])).toEqual([['stream', 'analyser']])
    expect(ctx.links[0][1]).toMatchObject({ fftSize: FFT, smoothingTimeConstant: 0 })
    const got = tap.read()
    expect([got.db.length, got.time.length, got.rate]).toEqual([FFT / 2, FFT, 48000])
    expect([got.db[0], got.time[0]]).toEqual([-30, 0.5])
  })
  it('takes another file\'s sound anew, and waits for one that has none yet', () => {
    const b = browser(); const tap = b.make()
    tap.set(on); tap.fresh()
    expect(b.made.streams).toHaveLength(2)
    expect(b.made.streams[0].list[0].stopped).toBe(true)
    expect(b.made.contexts).toHaveLength(1)
    const none = browser({ tracks: 0 }); const waits = none.make()
    waits.set(on)
    expect(waits.read()).toBeNull()
  })
  it('stays a while without a picture, then closes; a hidden page closes it at once', () => {
    const b = browser(); const tap = b.make()
    tap.set(on); tap.set({ ...on, shown: false }); tap.set({ ...on, shown: false })
    expect([...b.timers.values()].map(t => t.ms)).toEqual([LINGER])
    expect(tap.read()).toBeNull()
    tap.set(on)
    expect(b.timers.size).toBe(0)
    expect(tap.read()).not.toBeNull()
    expect(b.made.contexts).toHaveLength(1)
    tap.set({ ...on, playing: false }); b.ring()
    expect(b.made.contexts[0].state).toBe('closed')
    tap.set(on)
    expect(b.made.contexts).toHaveLength(2)
    tap.set({ ...on, hidden: true })
    expect([b.made.contexts[1].state, b.made.streams[1].list[0].stopped, b.timers.size]).toEqual(['closed', true, 0])
  })
  it('a context the browser holds back is asked to go on, and gives nothing until it does', () => {
    const b = browser({ state: 'suspended' }); const tap = b.make()
    tap.set(on)
    expect(b.made.contexts[0].resumed).toBe(1)
    expect(tap.read()).toBeNull()
    b.made.contexts[0].state = 'running'
    expect(tap.read()).not.toBeNull()
  })
  it('a song played again from its end: the browser ended the tracks and says nothing, so they are taken anew', () => {
    for (const how of ['read', 'set']) {
      const b = browser(); const tap = b.make()
      tap.set(on)
      b.made.streams[0].list[0].readyState = 'ended'
      if (how === 'set') tap.set(on)
      expect(tap.read()).not.toBeNull()
      expect(b.made.streams).toHaveLength(2)
      expect(b.made.contexts).toHaveLength(1)
      expect(b.made.contexts[0].links.filter(([from]) => from.what === 'stream').map(([from]) => from.stream)).toEqual([b.made.streams[1]])
    }
  })
  it('tracks that come a little later are found, without asking in every frame', () => {
    const b = browser({ tracks: 0 }); const tap = b.make()
    tap.set(on)
    for (let k = 0; k < 60; k++) expect(tap.read()).toBeNull()
    expect(b.made.streams.length).toBeGreaterThan(2)
    expect(b.made.streams.length).toBeLessThan(15)
    b.made.tracks = 1
    for (let k = 0; k < 15; k++) tap.read()
    expect(tap.read()).not.toBeNull()
    tap.set({ ...on, hidden: true })
    const n = b.made.streams.length
    for (let k = 0; k < 60; k++) expect(tap.read()).toBeNull()
    expect(b.made.streams).toHaveLength(n)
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
  it('turns to another element, also one that has no track yet, and lets go of the first', () => {
    const b = browser(); const other = browser({ tracks: 0 }); const tap = b.make()
    tap.turn(b.el)
    expect(b.made.contexts).toHaveLength(0) // nobody listens
    tap.set(on); tap.turn(other.el)
    expect(b.made.streams[0].list[0].stopped).toBe(true)
    expect(tap.read()).toBeNull()
    other.made.tracks = 1
    for (let k = 0; k < 10; k++) tap.read()
    expect(tap.read()).not.toBeNull()
    expect([b.made.streams.length, b.made.contexts.length, other.made.contexts.length]).toEqual([1, 1, 0])
    tap.turn(b.el)
    expect([other.made.streams.at(-1).list[0].stopped, b.made.streams.length]).toEqual([true, 2])
    expect(tap.read()).not.toBeNull()
  })
  it('a refusal counts for the song: the next one is asked again', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = browser({ fails: true }); const tap = b.make()
    tap.set(on); tap.set(on)
    expect(b.made.contexts).toHaveLength(1)
    b.made.fails = false; tap.fresh()
    expect(tap.read()).not.toBeNull()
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
  it('a browser that refuses is asked once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = browser({ fails: true }); const tap = b.make()
    tap.set(on); tap.set(on); tap.read()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(tap.read()).toBeNull()
    expect(b.made.contexts.map(c => c.state)).toEqual(['closed'])
  })
  it('hears a converted file off its branch, follows it into another context, and never closes that', () => {
    const b = browser(); let player = null
    const tap = b.make({ converter: () => player })
    const play = () => { const ctx = new b.Ctx(); return { ctx, bus: ctx.node('bus') } }
    player = play()
    tap.set(on)
    expect(player.ctx.links.map(([from, to]) => [from.what, to.what])).toEqual([['bus', 'analyser']])
    expect(b.made.streams).toHaveLength(0)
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
    expect(b.made.streams).toHaveLength(1)
  })
})
