import { describe, it, expect } from 'vitest'
import { passOf, newOrder, reshuffle, start, next, prev, upcoming, repeatOf, cycleRepeat, restarts, BACK_MAX } from '../js/playorder.js'

const H = 'a'.repeat(40)
const id = s => s.h + ':' + s.i
const ids = list => list.map(id)
// n songs, whose given by the index
const songs = (n, by = () => 'ada') => Array.from({ length: n }, (_, i) => ({ h: H, i, by: by(i) }))
const ON = { shuffle: true }
const SEEDS = Array.from({ length: 40 }, (_, i) => (i * 2654435761) >>> 0)
// plays on until the order ends, at most `max` songs
function playOn (list, order, ref, modes, max = 1000) {
  const out = [{ ref, order }]
  while (out.length < max) {
    const to = next(list, out.at(-1).order, out.at(-1).ref, modes)
    if (!to) break
    out.push(to)
  }
  return out
}
function longestRun (list) {
  let most = 0; let row = 0; let last = null
  for (const s of list) { row = s.by === last ? row + 1 : 1; last = s.by; most = Math.max(most, row) }
  return most
}

describe('in order', () => {
  const list = songs(4)
  it('goes from the song pressed to the end and stops, and back to the first', () => {
    const o = newOrder('album:x', 1, list[1])
    expect(playOn(list, o, list[1], {}).map(x => x.ref.i)).toEqual([1, 2, 3])
    expect(prev(list, o, list[1]).ref.i).toBe(0)
    expect(prev(list, o, list[0])).toBeNull()
  })
  it('repeat all goes round, both ways; repeat one leaves next as it is', () => {
    const o = newOrder('album:x', 1, list[3])
    expect(next(list, o, list[3], { repeat: 'all' }).ref.i).toBe(0)
    expect(prev(list, o, list[0], { repeat: 'all' }).ref.i).toBe(3)
    expect(next(list, o, list[3], { repeat: 'one' })).toBeNull()
    expect(next(list, o, list[2], { repeat: 'one' }).ref.i).toBe(3)
  })
  it('the only song repeats itself, and has nothing before it', () => {
    const one = songs(1)
    const o = newOrder('album:x', 1, one[0])
    for (const shuffle of [false, true]) {
      expect(next(one, o, one[0], { shuffle, repeat: 'all' }).ref.i).toBe(0)
      expect(prev(one, o, one[0], { shuffle, repeat: 'all' })).toBeNull()
    }
  })
  it('a song that is not in the list has nothing around it', () => {
    const gone = { h: H, i: 99 }
    const o = newOrder('music', 1, gone)
    for (const m of [{}, ON]) { expect(next(list, o, gone, m)).toBeNull(); expect(prev(list, o, gone, m)).toBeNull() }
    expect(next([], o, gone, ON)).toBeNull()
  })
})

describe('shuffle', () => {
  it('one pass plays every song once, from whichever song it begins with', () => {
    const list = songs(50, i => 'artist ' + i % 7)
    for (const seed of SEEDS) {
      const first = list[seed % 50]
      const heard = playOn(list, newOrder('music', seed, first), first, ON).map(x => id(x.ref))
      expect(heard[0]).toBe(id(first))
      expect([...heard].sort()).toEqual(ids(list).sort())
    }
  })
  it('the same seed gives the same order, another seed another', () => {
    const list = songs(30)
    const order = seed => ids(passOf(list, newOrder('music', seed, list[0]), true))
    expect(order(7)).toEqual(order(7))
    expect(order(7)).not.toEqual(order(8))
    expect(order(7)).not.toEqual(ids(list))
  })
  it('the library in another order plays the same', () => {
    const list = songs(30, i => 'artist ' + i % 5)
    const o = newOrder('music', 7, list[0])
    expect(ids(passOf([...list].reverse(), o, true))).toEqual(ids(passOf(list, o, true)))
  })
  it('is fair: over many seeds each song comes first about as often as another', () => {
    const list = songs(8)
    const firsts = new Array(8).fill(0)
    for (let s = 0; s < 4000; s++) firsts[start(list, 'music', s, true).ref.i]++
    for (const n of firsts) { expect(n).toBeGreaterThan(400); expect(n).toBeLessThan(600) }
  })
  it('a song added or removed leaves the order of the others', () => {
    const list = songs(40, i => 'artist ' + i) // nobody to keep apart
    for (const seed of SEEDS) {
      const o = newOrder('music', seed, list[3])
      const all = ids(passOf(list, o, true))
      for (const gone of [0, 17, 39]) {
        const less = list.filter(s => s.i !== gone)
        expect(ids(passOf(less, o, true))).toEqual(all.filter(x => x !== id(list[gone])))
      }
    }
  })
  it('the order holds when the song it began with has left', () => {
    const list = songs(20, i => 'artist ' + i)
    const o = newOrder('music', 5, list[3])
    const all = ids(passOf(list, o, true))
    expect(ids(passOf(list.filter(s => s.i !== 3), o, true))).toEqual(all.slice(1))
  })
  it('never three songs of an artist in a row while others can stand between', () => {
    // 20 of 30 is the most two in a row allow, whoever begins
    for (const mine of [5, 15, 20]) {
      const list = songs(30, i => i < mine ? 'ada' : 'artist ' + i % 4)
      for (const seed of SEEDS) for (const at of [0, 29]) expect(longestRun(passOf(list, newOrder('music', seed, list[at]), true))).toBeLessThanOrEqual(2)
    }
  })
  it('with too many songs of one artist, the runs are as short as they can be', () => {
    const list = songs(24, i => i < 20 ? 'ada' : 'ben')
    // from one of the twenty: 5 stretches of 4; from one of the four: 4 stretches of 5
    for (const seed of SEEDS) {
      expect(longestRun(passOf(list, newOrder('music', seed, list[0]), true))).toBe(4)
      expect(longestRun(passOf(list, newOrder('music', seed, list[23]), true))).toBe(5)
    }
  })
  it('20,000 songs are ordered at once', () => {
    const list = songs(20000, i => i % 3 ? 'ada' : 'artist ' + i % 900)
    const pass = passOf(list, newOrder('music', 9, list[0]), true)
    expect(new Set(ids(pass)).size).toBe(20000)
    expect(longestRun(pass)).toBeLessThanOrEqual(2)
  })
})

describe('repeat all with shuffle', () => {
  const list = songs(6, i => 'artist ' + i)
  const ALL = { shuffle: true, repeat: 'all' }
  it('each pass plays every song, in a new order, and never begins with the song that ended the last', () => {
    const seen = new Set()
    for (const seed of SEEDS) {
      const heard = playOn(list, newOrder('music', seed, list[0]), list[0], ALL, 30).map(x => x.ref.i)
      for (let p = 0; p < 30; p += 6) {
        const pass = heard.slice(p, p + 6)
        expect([...pass].sort()).toEqual([0, 1, 2, 3, 4, 5])
        if (p) expect(pass[0]).not.toBe(heard[p - 1])
        seen.add(pass.join())
      }
    }
    expect(seen.size).toBeGreaterThan(100)
  })
  it('two songs take turns', () => {
    const two = songs(2)
    for (const seed of SEEDS) expect(playOn(two, newOrder('music', seed, two[0]), two[0], ALL, 6).map(x => x.ref.i)).toEqual([0, 1, 0, 1, 0, 1])
  })
})

describe('previous', () => {
  const list = songs(12, i => 'artist ' + i % 3)
  it('after next returns, song by song, over the end of a pass, and next finds the same songs again', () => {
    for (const modes of [{}, { repeat: 'all' }, ON, { shuffle: true, repeat: 'all' }]) {
      const there = playOn(list, newOrder('music', 77, list[0]), list[0], modes, 30)
      let at = there.at(-1)
      for (let n = there.length - 2; n >= 0; n--) {
        at = prev(list, at.order, at.ref, modes)
        expect(id(at.ref)).toBe(id(there[n].ref))
      }
      expect(ids(playOn(list, at.order, at.ref, modes, 30).map(x => x.ref))).toEqual(ids(there.map(x => x.ref)))
    }
  })
  it('finds the song heard before shuffle was turned on', () => {
    const o = next(list, newOrder('music', 1, list[4]), list[4])
    const on = reshuffle(o.order, 2, o.ref)
    expect(on.seed).toBe(2)
    expect(passOf(list, on, true)[0]).toEqual(list[5]) // the song that plays begins the new pass
    expect(prev(list, on, o.ref, ON).ref.i).toBe(4)
  })
  it('passes over a song that has left the library', () => {
    const at = playOn(list, newOrder('music', 1, list[4]), list[4], {}, 3).at(-1)
    expect(prev(list.filter(s => s.i !== 5), at.order, at.ref).ref.i).toBe(4)
  })
  it('without a history a shuffled pass has nothing before its first song', () => {
    expect(prev(list, newOrder('music', 1, list[4]), list[4], { shuffle: true, repeat: 'all' })).toBeNull()
  })
  it(`remembers ${BACK_MAX} songs`, () => {
    const at = playOn(list, newOrder('music', 1, list[0]), list[0], { shuffle: true, repeat: 'all' }, BACK_MAX + 20).at(-1)
    expect(at.order.back).toHaveLength(BACK_MAX)
  })
  it('a step changes nothing in the order it was asked of', () => {
    const o = Object.freeze({ ...newOrder('music', 1, list[0]), back: Object.freeze([]) })
    const to = next(list, o, list[0], ON)
    expect(prev(list, Object.freeze({ ...to.order, back: Object.freeze(to.order.back) }), to.ref, ON).ref).toEqual(list[0])
    expect(o.back).toEqual([])
  })
})

describe('start, upcoming and the modes', () => {
  const list = songs(9, i => 'artist ' + i % 4)
  it('starts at the first song, or with shuffle at the seed\'s first; nothing without songs', () => {
    expect(start(list, 'album:x', 3, false)).toEqual({ ref: list[0], order: newOrder('album:x', 3, list[0]) })
    const s = start(list, 'music', 3, true)
    expect(playOn(list, s.order, s.ref, ON)).toHaveLength(9)
    expect(start([], 'music', 3, true)).toBeNull()
  })
  it('upcoming names the songs next will play', () => {
    const { ref, order } = start(list, 'music', 3, true)
    expect(ids(upcoming(list, order, ref, ON, 4))).toEqual(ids(passOf(list, order, true).slice(1, 5)))
    expect(upcoming(list, order, ref, ON, 50)).toHaveLength(8)
    expect(upcoming(list, order, ref, { shuffle: true, repeat: 'all' }, 50)).toHaveLength(50)
  })
  it('repeat goes off, all, one; anything stored that is none of them is off', () => {
    expect(cycleRepeat('off')).toBe('all')
    expect(cycleRepeat('all')).toBe('one')
    expect(cycleRepeat('one')).toBe('off')
    expect(repeatOf('one')).toBe('one')
    for (const v of [undefined, null, 1, 'twice']) expect(repeatOf(v)).toBe('off')
  })
  it('previous starts a song again after 3 seconds', () => {
    expect(restarts(0)).toBe(false)
    expect(restarts(3)).toBe(false)
    expect(restarts(3.1)).toBe(true)
  })
})
