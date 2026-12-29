import { describe, it, expect, beforeEach } from 'vitest'
import { watchTeller, addRange, MAX_FILES, MAX_KEPT, AGAIN_MS } from '../js/watchtell.js'
import { MemStorage } from './storage.js'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const A = 'a'.repeat(40); const B = 'b'.repeat(40)
const KEY = 'mote:unwatched'
let storage; let sent; let answer; let clock; let timers
const kept = () => JSON.parse(storage.getItem(KEY) || '{}')
const make = more => watchTeller({
  storage,
  send: (...a) => { sent.push(a); return answer(...a) },
  now: () => clock,
  later: (fn, ms) => timers.push([fn, ms]),
  ...more
})
beforeEach(() => { storage = new MemStorage(); sent = []; answer = async () => true; clock = 1e9; timers = [] })

describe('watchtell: the words', () => {
  it('sends what one press marks together, per torrent, "not watched" first', async () => {
    const tell = make()
    tell.marked(A, 2, true); tell.marked(B, 0, true); tell.marked(A, '1', true); tell.marked(A, 3, false)
    expect(sent).toEqual([])
    await settle()
    expect(sent).toEqual([[A, [3], false], [A, [1, 2], true], [B, [0], true]])
    expect(kept()).toEqual({})
  })
  it('the last word for a file wins, also one said while another is on its way', async () => {
    let done
    answer = () => new Promise(resolve => { done = resolve })
    const tell = make()
    tell.marked(A, 0, true); tell.marked(A, 0, false)
    await settle()
    expect(sent).toEqual([[A, [0], false]])
    tell.marked(A, 0, true); tell.marked(A, 0, false); tell.marked(A, 0, true)
    await settle()
    expect(sent.length, 'one at a time').toBe(1)
    done(true); await settle()
    expect(sent[1]).toEqual([A, [0], true])
  })
  it('never names more files than the bridge takes', async () => {
    const tell = make()
    for (let i = 0; i <= MAX_FILES; i++) tell.marked(A, i, true)
    await settle()
    expect(sent.map(s => s[1].length)).toEqual([MAX_FILES, 1])
  })
  it('a browser that never had a bridge keeps and says nothing', async () => {
    make({ paired: () => false }).marked(A, 0, false)
    await settle()
    expect([sent, kept()]).toEqual([[], {}])
  })
})

describe('watchtell: a "not watched" that was not taken', () => {
  it('is said again with the next connection, and a "watched" is not', async () => {
    answer = async () => { throw new Error('gone') }
    const tell = make()
    tell.marked(A, 0, false); tell.marked(A, 1, true)
    await settle()
    expect(sent).toEqual([[A, [0], false], [A, [1], true]])
    expect(kept()).toEqual({ [A]: [0] })
    answer = async () => true; sent = []
    tell.again(); await settle()
    expect(sent).toEqual([[A, [0], false]])
    expect(kept()).toEqual({})
    tell.again(); await settle()
    expect(sent.length).toBe(1)
  })
  it('is kept before it is sent, so a tab that closes loses nothing', async () => {
    const tell = make()
    tell.marked(A, 0, false)
    expect(kept()).toEqual({ [A]: [0] })
    sent = [] // that tab is gone; another one connects
    make().again(); await settle()
    expect(sent[0]).toEqual([A, [0], false])
  })
  it('is tried again after a while where the bridge is there but failed, once at a time', async () => {
    answer = async () => false
    const tell = make()
    tell.marked(A, 0, false); await settle(); tell.marked(A, 1, false); await settle()
    expect(timers.map(t => t[1])).toEqual([AGAIN_MS])
    answer = async () => true; sent = []
    timers[0][0](); await settle()
    expect(sent).toEqual([[A, [0, 1], false]])
    expect(kept()).toEqual({})
  })
  it('waits without a clock where no bridge takes it', async () => {
    answer = async () => null
    make().marked(A, 0, false); await settle()
    expect([timers, kept()]).toEqual([[], { [A]: [0] }])
  })
  it('a later "watched" for the same file replaces it', async () => {
    answer = async () => false
    const tell = make()
    tell.marked(A, 0, false); tell.marked(A, 1, false); await settle()
    tell.marked(A, 0, true); await settle()
    expect(kept()).toEqual({ [A]: [1] })
  })
  it('said again while the first is on its way, it waits for its own answer', async () => {
    let done
    answer = () => new Promise(resolve => { done = resolve })
    const tell = make()
    tell.marked(A, 0, false); await settle()
    tell.marked(A, 0, true); tell.marked(A, 0, false)
    done(true); await settle()
    expect(kept()).toEqual({ [A]: [0] })
    done(true); await settle()
    expect(kept()).toEqual({})
  })
  it('is bounded, survives a broken entry and a full storage', async () => {
    storage.setItem(KEY, JSON.stringify({ [A]: Array.from({ length: MAX_KEPT }, (_, i) => i), [B]: 'x', no: [1] }))
    answer = async () => null
    const tell = make()
    tell.marked(B, 7, false); await settle()
    expect(sent).toEqual([[B, [7], false]])
    expect(Object.keys(kept())).toEqual([A])
    for (const bad of ['{', '[]', 'null', '7']) {
      storage.setItem(KEY, bad)
      tell.again(); tell.marked(B, 7, false); await settle()
      expect(kept()).toEqual({ [B]: [7] })
    }
    storage.setItem = () => { throw new Error('full') }
    sent = []
    tell.marked(B, 8, false); await settle()
    expect(sent).toEqual([[B, [8], false]])
  })
})

describe('watchtell: what was played', () => {
  // as a player saves its place: every 5 s of the clock, at this speed
  const play = (tell, from, to, { d = 1000, rate = 1, replay = false } = {}) => {
    for (let t = from; ; t = Math.min(to, t + 5 * rate)) {
      tell.playing(A, 0, { t, d, over: t >= d * 0.9, replay: replay && t === from })
      if (t >= to) break
      clock += 5000
    }
  }
  const jump = (tell, t) => { clock += 5000; tell.playing(A, 0, { t, d: 1000, over: t >= 900, replay: false }) }

  it('played through it is watched, said once, at every speed', async () => {
    for (const rate of [0.75, 1, 2, 3]) {
      sent = []
      play(make(), 0, 1000, { rate }); await settle()
      expect(sent, String(rate)).toEqual([[A, [0], true]])
    }
  })
  it('a jump to the credits is not, nor a look here and there', async () => {
    const tell = make()
    jump(tell, 2); jump(tell, 951); await settle()
    jump(tell, 956); jump(tell, 1000)
    for (let t = 0; t < 1000; t += 60) jump(tell, t)
    clock += 600000 // paused for long, then a jump: still a jump
    jump(tell, 990); await settle()
    expect(sent).toEqual([])
  })
  it('at least half of it, each part once', async () => {
    const tell = make()
    play(tell, 0, 300); play(tell, 0, 300); jump(tell, 920); await settle()
    expect(sent, '300 of 1000 heard twice').toEqual([])
    const other = make()
    play(other, 0, 300); play(other, 700, 1000); await settle()
    expect(sent).toEqual([[A, [0], true]])
  })
  it('what another day or browser played is not known: nothing is said', async () => {
    play(make(), 600, 1000); await settle()
    expect(sent).toEqual([])
  })
  it('a replay takes it back, and counts from its own beginning', async () => {
    const tell = make()
    play(tell, 0, 1000); await settle(); sent = []
    play(tell, 0, 100, { replay: true }); jump(tell, 960); await settle()
    expect(sent, 'jumped to its end').toEqual([[A, [0], false]])
    expect(kept()).toEqual({}); sent = []
    answer = async () => false
    tell.playing(A, 0, { t: 3, d: 1000, over: false, replay: true }); await settle()
    expect(kept(), 'and that word is kept too').toEqual({ [A]: [0] })
  })
  it('a scene of the end seen again leaves it watched', async () => {
    const tell = make()
    play(tell, 0, 950); await settle(); sent = []
    clock += 5000
    tell.playing(A, 0, { t: 880, d: 1000, over: false, replay: true }); await settle()
    play(tell, 885, 1000); await settle()
    expect(sent).toEqual([[A, [0], false], [A, [0], true]])
  })
  it('without a length nothing is said, and only so many plays are remembered', async () => {
    const tell = make()
    tell.playing(A, 0, { t: 5, d: 0, over: true, replay: false })
    for (let i = 1; i < 60; i++) tell.playing(A, i, { t: 1, d: 9, over: false, replay: false })
    await settle()
    expect(sent).toEqual([])
  })
  it('joins ranges', () => {
    expect(addRange([[0, 5], [10, 15]], 5, 10)).toEqual([[0, 15]])
    expect(addRange([[10, 15]], 0, 5)).toEqual([[0, 5], [10, 15]])
    expect(addRange([[0, 20]], 5, 10)).toEqual([[0, 20]])
  })
})
