import { describe, it, expect, beforeEach } from 'vitest'
import { watchTeller, addRange, sumOf, MAX_FILES, MAX_KEPT, MAX_BRIDGES, AGAIN_MS, tookIt } from '../js/watchtell.js'
import { MemStorage } from './storage.js'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const A = 'a'.repeat(40); const B = 'b'.repeat(40)
const X = '1'.repeat(32); const Y = '2'.repeat(32)
const KEY = 'mote:unwatched'
let storage; let sent; let answer; let clock; let timers; let speed
// The bridge of this page. id: string, null (keeps no marks) or undefined (none connected); known: asked already
let on
const raw = () => JSON.parse(storage.getItem(KEY) || '{}')
const kept = (id = X) => raw()[id]?.files ?? {}
const make = () => watchTeller({
  storage,
  bridge: {
    of: () => on.of,
    alive: () => !on.gone,
    now: () => on.known ? on.id : undefined,
    ask: async () => { if (on.fails) return false; on.known = on.id !== undefined; return on.id },
    tell: (id, ...a) => { if (id !== on.id) return false; sent.push(a); return answer(...a) }
  },
  rate: () => speed,
  now: () => clock,
  later: (fn, ms) => timers.push([fn, ms])
})
beforeEach(() => { storage = new MemStorage(); sent = []; answer = async () => true; clock = 1e9; timers = []; speed = 1; on = { of: 'p1', id: X, known: true } })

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
  it('without a bridge, or beside one that keeps no marks, nothing is kept or said', async () => {
    for (on of [{ of: null }, { of: 'p1', id: null, known: true }]) {
      make().marked(A, 0, false); await settle()
      expect([sent, raw()]).toEqual([[], {}])
    }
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
    await tell.again(); await settle()
    expect(sent).toEqual([[A, [0], false]])
    expect(kept()).toEqual({})
    await tell.again(); await settle()
    expect(sent.length).toBe(1)
  })
  it('is kept before it is sent, so a tab that closes loses nothing', async () => {
    make().marked(A, 0, false)
    expect(kept()).toEqual({ [A]: [0] })
    sent = [] // that tab is gone; another one connects
    await make().again(); await settle()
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
    on.fails = true; on.known = false
    tell.marked(A, 2, false); await settle(); await tell.again()
    expect([timers.length, kept()]).toEqual([2, { [A]: [2] }])
  })
  it('is not tried again while the bridge is gone: the next connection says it', async () => {
    answer = async () => false
    const tell = make()
    tell.marked(A, 0, false); await settle(); sent = []
    on.gone = true; timers[0][0](); await settle()
    expect([sent, timers.length, kept()]).toEqual([[], 1, { [A]: [0] }])
  })
  it('a 404 takes it only in the words of the bridge\'s own store', () => {
    expect([[204, ''], [404, 'unknown torrent'], [404, 'no such file\n']].map(a => tookIt(...a))).toEqual([true, true, true])
    // a token that is not this bridge's: a bare 404
    for (const a of [[404, ''], [404, '{}'], [404, 'not found'], [400, 'unknown torrent'], [503, '']]) expect(tookIt(...a), a.join()).toBe(false)
  })
  it('a full storage in one tab does not undo the word of another', async () => {
    answer = async () => false
    const one = make(); const other = make()
    const { setItem } = storage
    storage.setItem = () => { throw new Error('full') }
    one.marked(A, 0, false); await settle()
    storage.setItem = setItem
    other.marked(A, 1, false); await settle()
    one.marked(A, 2, false); await settle()
    expect(kept()[A].sort()).toEqual([0, 1, 2])
    one.marked(A, 1, true); await settle()
    expect(kept()[A].sort(), 'and written again it is one list').toEqual([0, 2])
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
  it('survives a broken entry and a full storage', async () => {
    const odd = { [X]: { of: 'p1', seen: 'x', files: { [A]: [1, -1, 1, 'z'], no: [1], [B]: 'x' } }, bad: {}, [Y]: 7 }
    storage.setItem(KEY, JSON.stringify(odd))
    await make().again(); await settle()
    expect(sent).toEqual([[A, [1], false]])
    answer = async () => false
    for (const bad of ['{', '[]', 'null', '7']) {
      storage.setItem(KEY, bad)
      make().marked(B, 7, false); await settle()
      expect(kept()).toEqual({ [B]: [7] })
    }
    storage.setItem = () => { throw new Error('full') }
    sent = []
    const tell = make()
    tell.marked(B, 8, false); await settle()
    answer = async () => true
    await tell.again(); await settle()
    expect(sent.at(-1), 'kept in the page at least').toEqual([B, [7, 8], false])
    sent = []; await tell.again(); await settle()
    expect(sent).toEqual([])
  })
})

describe('watchtell: which bridge it is meant for', () => {
  const away = () => { on = { of: on.of, id: undefined } }
  it('no other bridge gets it or ends it, and its own does later', async () => {
    answer = async () => false
    const tell = make()
    tell.marked(A, 0, false); await settle()
    answer = async () => true; sent = []
    on = { of: 'p2', id: Y, known: false }
    await tell.again(); await settle(); tell.marked(A, 5, false); await settle()
    expect(sent).toEqual([[A, [5], false]])
    expect([kept(X), kept(Y)]).toEqual([{ [A]: [0] }, {}])
    on = { of: 'p1', id: X, known: false }; sent = []
    await tell.again(); await settle()
    expect(sent).toEqual([[A, [0], false]])
    expect(kept(X)).toEqual({})
  })
  it('said while no bridge is there, it is for the last one of this pairing, not for the next to come', async () => {
    await make().again()
    away()
    const tell = make() // a new page
    tell.marked(A, 0, false); await settle()
    expect(kept(X)).toEqual({ [A]: [0] })
    on = { of: 'p2', id: Y, known: false }
    await tell.again(); await settle()
    expect([sent, kept(X)]).toEqual([[], { [A]: [0] }])
  })
  it('of a pairing not met yet it waits for the bridge of that pairing', async () => {
    away()
    const tell = make()
    tell.marked(A, 0, false); await settle()
    on = { of: 'p2', id: Y, known: false }
    await tell.again(); await settle()
    expect([sent, kept('?p1')]).toEqual([[], { [A]: [0] }])
    on = { of: 'p1', id: X, known: false }
    await tell.again(); await settle()
    expect(sent).toEqual([[A, [0], false]])
    expect([kept(X), raw()['?p1']]).toEqual([{}, undefined])
  })
  it('and is dropped when that one keeps no marks', async () => {
    away()
    const tell = make()
    tell.marked(A, 0, false); await settle()
    on = { of: 'p1', id: null, known: false }
    await tell.again(); await settle()
    expect([sent, raw()]).toEqual([[], {}])
  })
  it('the first word to a bridge just connected finds out which one it is', async () => {
    on.known = false
    make().marked(A, 0, false); await settle()
    expect(sent).toEqual([[A, [0], false]])
    expect([kept(X), raw()['?p1']]).toEqual([{}, undefined])
  })
  it('another bridge that answers while a word is on its way does not end it', async () => {
    const tell = make()
    tell.marked(A, 0, false); tell.marked(A, 1, true)
    on = { of: 'p2', id: Y, known: true }
    await settle()
    expect([sent, kept(X)]).toEqual([[], { [A]: [0] }])
  })
  it('full: those for the bridge not seen for the longest time go first, and never for a new one of the same', async () => {
    const list = n => Array.from({ length: n }, (_, i) => i)
    const Z = '3'.repeat(32)
    storage.setItem(KEY, JSON.stringify({
      [Y]: { of: 'p2', seen: 500, files: { [A]: list(10) } },
      [Z]: { of: 'p3', seen: 100, files: { [A]: list(10) } },
      [X]: { of: 'p1', seen: 50, files: { [A]: list(MAX_KEPT - 20) } }
    }))
    answer = async () => false
    const tell = make()
    tell.marked(B, 1, false); await settle()
    expect([kept(Z), kept(Y)[A].length, kept(X)[B]]).toEqual([{}, 10, [1]])
    storage.setItem(KEY, JSON.stringify({ [X]: { of: 'p1', seen: 50, files: { [A]: list(MAX_KEPT) } } }))
    sent = []
    tell.marked(B, 2, false); await settle()
    expect(sent, 'still said once').toContainEqual([B, [2], false])
    expect([kept(X)[A].length, kept(X)[B]]).toEqual([MAX_KEPT, undefined])
  })
  it('remembers only so many bridges', async () => {
    for (let i = 0; i < MAX_BRIDGES + 3; i++) {
      on = { of: 'p' + i, id: i.toString(16).padStart(32, '0'), known: false }; clock += 1000
      await make().again()
    }
    expect(Object.keys(raw()).length).toBe(MAX_BRIDGES)
    expect(raw()['0'.repeat(32)]).toBe(undefined)
  })
  it('tells pairings apart by a short sum', () => {
    expect(sumOf('')).toBe('811c9dc5')
    expect(sumOf('a')).toBe('e40c292c')
  })
})

describe('watchtell: what was played', () => {
  // as a player saves its place: every 5 s of the clock, at this speed
  const play = (tell, from, to, { d = 1000, rate = 1, replay = false } = {}) => {
    speed = rate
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
  it('small skips in a row are not play, at no speed', async () => {
    for (const rate of [1, 2, 3]) {
      speed = rate; sent = []
      const tell = make()
      // 5 s of play and one press of +5 or +10 in every save
      for (const skip of [5, 10]) for (let t = 0; t < 1000; t += 5 * rate + skip) jump(tell, t)
      jump(tell, 1000); await settle()
      expect(sent, String(rate)).toEqual([])
    }
  })
  it('a pause between two places leaves no room for a skip', async () => {
    const tell = make()
    for (let t = 0; t <= 1000; t += 15) { clock += 60000; tell.playing(A, 0, { t, d: 1000, over: t >= 900, replay: false }) }
    await settle()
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
