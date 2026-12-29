import { describe, it, expect } from 'vitest'
import { passOf, newOrder, reshuffle, missed, firstOf, next, prev, step, upcoming, continues, repeatOf, cycleRepeat, restarts, BACK_MAX, QUEUE_MAX, queueAdd, queueDrop, queueMove, byItself } from '../js/playorder.js'
import { cpuTime } from './cpu.js'

const H = 'a'.repeat(40)
const ids = list => list.map(s => s.id)
// n songs, whose given by the index
const songs = (n, by = () => 'ada') => Array.from({ length: n }, (_, i) => ({ id: H + ':' + i, h: H, i, by: by(i) }))
const ON = { shuffle: true, repeat: 'off' }
const ALL = { shuffle: true, repeat: 'all' }
const SEEDS = Array.from({ length: 40 }, (_, i) => (i * 2654435761) >>> 0)
// plays on until the order ends, at most `max` songs, the one that plays first
function playOn (list, order, modes, max = 1000) {
  const out = [{ song: order.now, order }]
  while (out.length < max) {
    const to = next(list, out.at(-1).order, modes)
    if (!to) break
    out.push(to)
  }
  return out
}
const nums = steps => steps.map(x => x.song.i)
function longestRun (list) {
  let most = 0; let row = 0; let last = null
  for (const s of list) { row = s.by === last ? row + 1 : 1; last = s.by; most = Math.max(most, row) }
  return most
}

describe('going on alone', () => {
  it('S3: passes over songs that may not follow by themselves, but not the one that plays', () => {
    const list = songs(5); const o = newOrder('album:x', 1, list[1]); const may = s => s.i !== 1 && s.i !== 2
    expect(ids(byItself(list, o, may))).toEqual(ids([list[0], list[1], list[3], list[4]])); expect(byItself(list, o, () => true)).toBe(list)
    expect(next(byItself(list, o, may), o, {}).song.i).toBe(3); expect(next(byItself(list, o, () => false), o, {})).toBe(null)
  })
})

describe('in order', () => {
  const list = songs(4)
  it('goes from the song pressed to the end and stops, and back to the first', () => {
    const o = newOrder('album:x', 1, list[1])
    expect(nums(playOn(list, o, {}))).toEqual([1, 2, 3])
    const first = prev(list, o)
    expect(first.song.i).toBe(0)
    expect(prev(list, first.order)).toBeNull()
    expect(nums(playOn(list, first.order, {}))).toEqual([0, 1, 2, 3])
  })
  it('back over the song it began with, and on again', () => {
    let o = next(list, newOrder('album:x', 1, list[2])).order
    for (const i of [2, 1, 0]) { const to = prev(list, o); expect(to.song.i).toBe(i); o = to.order }
    expect(nums(playOn(list, o, {}))).toEqual([0, 1, 2, 3])
  })
  it('repeat all goes round, both ways; repeat one leaves next as it is', () => {
    const at = i => newOrder('album:x', 1, list[i])
    expect(next(list, at(3), { repeat: 'all' }).song.i).toBe(0)
    expect(prev(list, at(0), { repeat: 'all' }).song.i).toBe(3)
    expect(next(list, at(3), { repeat: 'one' })).toBeNull()
    expect(next(list, at(2), { repeat: 'one' }).song.i).toBe(3)
  })
  it('the only song repeats itself, and has nothing before it', () => {
    const one = songs(1)
    const o = newOrder('album:x', 1, one[0])
    for (const shuffle of [false, true]) {
      expect(next(one, o, { shuffle, repeat: 'all' }).song.i).toBe(0)
      expect(prev(one, o, { shuffle, repeat: 'all' })).toBeNull()
    }
  })
  it('a song that is not in the list has nothing around it in order; a shuffled pass plays the list', () => {
    const o = newOrder('music', 1, { h: H, i: 99 })
    expect(next(list, o)).toBeNull()
    expect(prev(list, o)).toBeNull()
    expect(nums(playOn(list, o, ON)).slice(1).sort()).toEqual([0, 1, 2, 3])
    for (const m of [ON, ALL]) expect(next([], o, m)).toBeNull()
  })
})

describe('shuffle', () => {
  it('one pass plays every song once, from whichever song it begins with', () => {
    const list = songs(50, i => 'artist ' + i % 7)
    for (const seed of SEEDS) {
      const first = list[seed % 50]
      const heard = playOn(list, newOrder('music', seed, first), ON).map(x => x.song.id)
      expect(heard[0]).toBe(first.id)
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
    for (let s = 0; s < 4000; s++) firsts[firstOf(list, s, true).i]++
    for (const n of firsts) { expect(n).toBeGreaterThan(400); expect(n).toBeLessThan(600) }
  })
  it('a song added or removed leaves the order of the others', () => {
    const list = songs(40, i => 'artist ' + i) // nobody to keep apart
    for (const seed of SEEDS) {
      const o = newOrder('music', seed, list[3])
      const all = ids(passOf(list, o, true))
      for (const gone of [0, 17, 39]) {
        const less = list.filter(s => s.i !== gone)
        expect(ids(passOf(less, o, true))).toEqual(all.filter(x => x !== list[gone].id))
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
  it('20,000 songs are ordered in half a second, and a step in that order takes 20 ms at most', () => {
    const list = songs(20000, i => i % 3 ? 'ada' : 'artist ' + i % 900)
    const o = newOrder('music', 9, list[0])
    let pass
    expect(cpuTime(() => { pass = passOf(list, o, true) })).toBeLessThan(500)
    expect(new Set(ids(pass)).size).toBe(20000)
    expect(longestRun(pass)).toBeLessThanOrEqual(2)
    expect(cpuTime(() => playOn(list, o, ON, 101))).toBeLessThan(2000)
  })
  it('the list changes in mid-pass: nothing comes twice, nothing is left out', () => {
    // songs come, and tags read meanwhile say other artists, which moves songs about
    const before = songs(30, () => 'unknown')
    const after = [...songs(36, i => 'artist ' + i % 3)].reverse()
    for (const seed of SEEDS) {
      const half = playOn(before, newOrder('artist:x', seed, before[seed % 30]), ON, 15)
      const rest = playOn(after, half.at(-1).order, ON).slice(1)
      expect([...nums(half), ...nums(rest)].sort((a, b) => a - b)).toEqual(Array.from({ length: 36 }, (_, i) => i))
    }
  })
})

describe('a pass that changed', () => {
  it('puts no third song of an artist behind two just heard while another\'s is left', () => {
    for (const seed of [35, ...SEEDS]) {
      const all = songs(6, i => ['ada', 'tam', 'ada', 'tam', 'ada', 'tam'][i])
      const half = playOn(all.slice(0, 5), newOrder('music', seed, all[0]), ON, 2)
      const rest = playOn(all, half.at(-1).order, ON).slice(1)
      const heard = [...half, ...rest].map(x => all[x.song.i])
      expect(heard.map(s => s.i).sort()).toEqual([0, 1, 2, 3, 4, 5])
      expect(longestRun(heard)).toBeLessThanOrEqual(2)
    }
  })
})

describe('repeat all with shuffle', () => {
  const list = songs(6, i => 'artist ' + i)
  it('each pass plays every song, in a new order, and never begins with the song that ended the last', () => {
    const seen = new Set()
    for (const seed of SEEDS) {
      const heard = nums(playOn(list, newOrder('music', seed, list[0]), ALL, 30))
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
    for (const seed of SEEDS) expect(nums(playOn(two, newOrder('music', seed, two[0]), ALL, 6))).toEqual([0, 1, 0, 1, 0, 1])
  })
})

describe('previous', () => {
  const list = songs(12, i => 'artist ' + i % 3)
  it('after next returns, song by song, over the end of a pass, and next finds the same songs again', () => {
    for (const modes of [{}, { repeat: 'all' }, ON, ALL]) {
      const there = playOn(list, newOrder('music', 77, list[0]), modes, 30)
      let at = there.at(-1)
      for (let n = there.length - 2; n >= 0; n--) {
        at = prev(list, at.order, modes)
        expect(at.song.id).toBe(there[n].song.id)
      }
      expect(nums(playOn(list, at.order, modes, 40))).toEqual(nums(playOn(list, newOrder('music', 77, list[0]), modes, 40)))
    }
  })
  it('shuffle turned on in mid-album: back to the song before, on to the one that played, then the rest once', () => {
    const o = next(list, newOrder('album:x', 1, list[4])).order
    const on = reshuffle(o, 2)
    const back = prev(list, on, ON)
    expect(back.song.i).toBe(4)
    const heard = nums(playOn(list, back.order, ON))
    expect(heard.slice(0, 2)).toEqual([4, 5])
    expect([...new Set(heard.slice(1))]).toHaveLength(12)
    expect(heard).toHaveLength(13) // the fourth was heard before shuffle; the new pass has it once
  })
  it('shuffle turned off goes on in album order from the song that plays', () => {
    const o = playOn(list, newOrder('album:x', 3, list[0]), ON, 4).at(-1).order
    const off = reshuffle(prev(list, o, ON).order, 4)
    expect(nums(playOn(list, off, {}))).toEqual(Array.from({ length: 12 - off.now.i }, (_, n) => off.now.i + n))
  })
  it('passes over a song that can no longer be played, both ways', () => {
    const o = playOn(list, newOrder('music', 1, list[4]), {}, 3).at(-1).order
    const less = list.filter(s => s.i !== 5)
    const back = prev(less, o)
    expect(back.song.i).toBe(4)
    expect(next(less, back.order).song.i).toBe(6)
    expect(next(less, back.order, {}, s => s.i !== 6).song.i).toBe(7) // what `has` says goes
  })
  it('goes back to a song that has left the list but can still be played', () => {
    const o = playOn(list, newOrder('artist:x', 1, list[4]), ON, 3).at(-1).order
    const was = o.back.at(-1)
    expect(prev(list.filter(s => s.id !== was.id), o, ON, () => true).song).toEqual(was)
  })
  it('without a history a shuffled pass has nothing before its first song', () => {
    expect(prev(list, newOrder('music', 1, list[4]), ALL)).toBeNull()
  })
  it(`remembers ${BACK_MAX} songs`, () => {
    const o = playOn(list, newOrder('music', 1, list[0]), ALL, BACK_MAX + 20).at(-1).order
    expect(o.back).toHaveLength(BACK_MAX)
  })
  it('a step changes nothing in the order it was asked of', () => {
    const freeze = o => { for (const v of Object.values(o)) if (typeof v === 'object') Object.freeze(v); return Object.freeze(o) }
    const to = next(list, freeze(newOrder('music', 1, list[0])), ON)
    expect(prev(list, freeze(to.order), ON).song.id).toBe(list[0].id)
  })
})

describe('entries with ids of their own (a list that holds a file twice)', () => {
  const [a, b, c] = songs(3)
  const list = [{ ...a, id: 'e1' }, { ...b, id: 'e2' }, { ...a, id: 'e3' }, { ...c, id: 'e4' }]
  it('A B A C plays through and stops', () => {
    expect(nums(playOn(list, newOrder('list', 1, list[0]), {}))).toEqual([0, 1, 0, 2])
    for (const seed of SEEDS) expect(playOn(list, newOrder('list', seed, list[2]), ON).map(x => x.song.id).sort()).toEqual(['e1', 'e2', 'e3', 'e4'])
  })
  it('a song from outside the list between two of its songs does not move the order', () => {
    // as a queue will do it: it plays, `at` stays
    const o = newOrder('list', 1, list[1])
    const guest = { id: 'q1', h: 'b'.repeat(40), i: 7 }
    const during = { ...o, now: guest, back: [o.now] }
    expect(next(list, during).song.id).toBe('e3')
    const back = prev(list, during)
    expect(back.song.id).toBe('e2')
    expect(next(list, back.order, {}, () => true).song).toEqual(guest)
  })
})

describe('the queue', () => {
  const list = songs(6)
  const guest = n => ({ h: 'b'.repeat(40), i: n })
  const add = (q, ...ns) => ns.reduce((q, n) => queueAdd(q, guest(n), 'q' + n), q)
  const yes = () => true
  const OFF = { shuffle: false, repeat: 'off' }
  const names = q => q.map(e => e.id)
  // plays on from `at` ({ order, queue }) as app.js does, at most `max` steps
  function run (at, modes, max = 40, has = yes) {
    const out = []
    while (out.length < max) {
      const to = next(list, at.order, modes, has, at.queue)
      if (!to) break
      out.push(to.song.q ? to.song.id : to.song.i)
      at = to
    }
    return out
  }
  it('plays first, in its own order whatever shuffle says, once; then the list goes on where it was', () => {
    const at = { order: newOrder('album:x', 1, list[1]), queue: add([], 7, 8, 9) }
    expect(run(at, OFF)).toEqual(['q7', 'q8', 'q9', 2, 3, 4, 5])
    for (const seed of SEEDS) {
      const order = newOrder('album:x', seed, list[1])
      const heard = run({ ...at, order }, ON)
      expect(heard.slice(0, 3)).toEqual(['q7', 'q8', 'q9'])
      expect(heard.slice(3)).toEqual(run({ order, queue: [] }, ON))
    }
  })
  it('repeat all goes round the list without it', () => {
    expect(run({ order: newOrder('album:x', 1, list[4]), queue: add([], 7) }, { repeat: 'all' }, 9)).toEqual(['q7', 5, 0, 1, 2, 3, 4, 5, 0])
  })
  it('plays after the last song of the list, and with no list at all', () => {
    expect(run({ order: newOrder('album:x', 1, list[5]), queue: add([], 7) }, OFF)).toEqual(['q7'])
    expect(next([], newOrder('gone', 1, list[5]), ON, yes, add([], 7)).song.id).toBe('q7')
  })
  it('previous finds a queued song; gone back over, it is in front of the queue again', () => {
    for (const modes of [OFF, ON]) {
      const start = { order: newOrder('album:x', 3, list[1]), queue: add([], 7, 8) }
      const there = [start]
      for (let n = 0; n < 4; n++) there.push(next(list, there.at(-1).order, modes, yes, there.at(-1).queue))
      let at = there.at(-1)
      for (let n = 3; n >= 0; n--) {
        at = prev(list, at.order, modes, yes, at.queue)
        expect(at.song.id).toBe(there[n].order.now.id)
        expect(names(at.queue)).toEqual(names(there[n].queue))
      }
      expect(run(at, modes)).toEqual(run(start, modes))
    }
  })
  it('a song put in front after going back comes before the one gone back from', () => {
    const b = next(list, newOrder('album:x', 1, list[1]), OFF, yes, [])
    const a = prev(list, b.order, OFF, yes, b.queue)
    expect(run({ order: a.order, queue: queueAdd(a.queue, guest(9), 'q9', true) }, OFF).slice(0, 3)).toEqual(['q9', 2, 3])
  })
  it('one that can no longer be played is passed over and gone', () => {
    const to = next(list, newOrder('album:x', 1, list[1]), OFF, s => s.id !== 'q7', add([], 7, 8, 9))
    expect(to.song.id).toBe('q8')
    expect(names(to.queue)).toEqual(['q9'])
    expect(to.gone).toBe(1)
    expect(step('next', { songs: list, order: newOrder('album:x', 1, list[1]), queue: add([], 7), modes: OFF, has: s => s.id !== 'q7' })).toMatchObject({ song: { i: 2 }, queue: [], gone: 1 })
  })
  it('one that is away for a while is passed over and stays, in its place', () => {
    const has = s => s.id === 'q7' || s.id === 'q9' ? 'away' : true
    const order = newOrder('album:x', 1, list[1])
    const to = next(list, order, OFF, has, add([], 7, 8, 9))
    expect(to).toMatchObject({ song: { id: 'q8' }, gone: 0 })
    expect(names(to.queue)).toEqual(['q7', 'q9'])
    const on = next(list, to.order, OFF, has, to.queue)
    expect(on.song.i).toBe(2)
    expect(names(on.queue)).toEqual(['q7', 'q9'])
    expect(names(next(list, on.order, OFF, yes, on.queue).queue)).toEqual(['q9'])
  })
  it('nothing left to play: those gone for good still leave it, those away stay, nothing starts', () => {
    const has = s => !s.q || (s.id === 'q8' ? 'away' : false)
    const order = newOrder('album:x', 1, list[5])
    for (const why of ['next', 'end']) {
      const to = step(why, { songs: list, order, queue: add([], 7, 8, 9), modes: OFF, has })
      expect(names(to.queue)).toEqual(['q8'])
      expect([to.gone, !!to.song, !!to.again, to.order]).toEqual([2, false, false, order])
      expect(step(why, { songs: list, order, queue: to.queue, modes: OFF, has })).toBe(null)
    }
    const heard = { ...order, heard: list.map(s => s.id) }
    expect(step('end', { songs: list, order: heard, queue: add([], 7), modes: ON, has })).toMatchObject({ queue: [], gone: 1 })
  })
  it('previous from a queued song never makes it longer than it may be; the song then comes after the queue', () => {
    const full = add([], ...Array.from({ length: QUEUE_MAX }, (_, n) => n + 10))
    const q = next(list, newOrder('album:x', 1, list[1]), OFF, yes, add([], 7))
    const back = queue => prev(list, q.order, OFF, yes, queue)
    expect(names(back(full.slice(1)).queue)).toEqual(['q7', ...names(full.slice(1))])
    const to = back(full)
    expect(to.queue).toEqual(full)
    const heard = run(to, OFF, QUEUE_MAX + 2)
    expect(heard.slice(-3)).toEqual(['q' + (QUEUE_MAX + 9), 'q7', 2])
    // not lost when shuffle is switched, nor by going further back over the album
    expect(run({ order: reshuffle(to.order, 5, list[1]), queue: [] }, OFF)[0]).toBe('q7')
    expect(run(prev(list, to.order, OFF, yes, []), OFF, 3)).toEqual(['q7', 1, 2])
    // away when its turn comes: back into the queue
    expect(names(next(list, to.order, OFF, s => s.id === 'q7' ? 'away' : true, []).queue)).toEqual(['q7'])
  })
  it('the same song may be in it twice, and may be of the list', () => {
    const queue = queueAdd(queueAdd([], list[1], 'a'), list[1], 'b')
    expect(run({ order: newOrder('album:x', 1, list[1]), queue }, OFF)).toEqual(['a', 'b', 2, 3, 4, 5])
    const again = step('next', { songs: list, order: newOrder('album:x', 1, list[1]), queue, modes: OFF, has: yes })
    expect(again).toMatchObject({ again: true, play: true, order: { now: { id: 'a' } } })
    expect(names(again.queue)).toEqual(['b'])
    expect(again.song.q).toBe(true) // it is the queue's, though nothing new is opened
  })
  it('shuffle turned on or off while a queued song plays: the list goes on from its own place', () => {
    const q = next(list, newOrder('album:x', 1, list[2]), OFF, yes, add([], 7))
    const on = reshuffle(q.order, 5, guest(7))
    expect(on).toMatchObject({ now: { id: 'q7' }, at: { i: 2 } })
    expect(run({ order: on, queue: [] }, ON).sort()).toEqual([0, 1, 3, 4, 5])
    expect(run({ order: reshuffle(on, 6, guest(7)), queue: [] }, OFF)).toEqual([3, 4, 5])
    expect(prev(list, on, ON, yes, []).song.i).toBe(2)
  })
  it('shuffle switched after going back to a queued song drops none of the songs gone back from', () => {
    let at = { order: newOrder('album:x', 1, list[1]), queue: add([], 7) }
    for (let n = 0; n < 3; n++) at = next(list, at.order, OFF, yes, at.queue) // the queued one, then two of the list
    for (let n = 0; n < 2; n++) at = prev(list, at.order, OFF, yes, at.queue)
    expect(at.song.id).toBe('q7')
    expect(run({ order: reshuffle(at.order, 5, guest(7)), queue: [] }, ON).sort()).toEqual([0, 2, 3, 4, 5])
    expect(run({ order: reshuffle(at.order, 5, guest(7)), queue: [] }, OFF)).toEqual([2, 3, 4, 5])
  })
  it('a queued song starts at its beginning; repeat one keeps to it; a restart leaves the queue alone', () => {
    const at = { songs: list, order: newOrder('album:x', 1, list[1]), queue: add([], 7), modes: OFF, has: yes }
    expect(step('end', at)).toMatchObject({ song: { id: 'q7' }, fresh: true, queue: [] })
    expect(step('end', { ...at, modes: { shuffle: false, repeat: 'one' } })).toMatchObject({ again: true, play: true, queue: [{ id: 'q7' }] })
    expect(step('previous', { ...at, seconds: 9 }).queue).toBe(at.queue)
  })
  it('upcoming leaves it out: it says what follows the queue', () => {
    expect(upcoming(list, newOrder('album:x', 1, list[1]), OFF, 2, yes).map(s => s.i)).toEqual([2, 3])
  })
  it('add, move, remove', () => {
    const q = add([], 1, 2, 3)
    expect(names(queueAdd(q, guest(4), 'q4', true))).toEqual(['q4', 'q1', 'q2', 'q3'])
    expect(names(queueMove(q, 'q2', -1))).toEqual(['q2', 'q1', 'q3'])
    expect(names(queueMove(q, 'q2', 1))).toEqual(['q1', 'q3', 'q2'])
    for (const [id, d] of [['q1', -1], ['q3', 1], ['gone', 1]]) expect(queueMove(q, id, d)).toBe(q)
    expect(names(queueDrop(q, 'q2'))).toEqual(['q1', 'q3'])
    expect(names(q)).toEqual(['q1', 'q2', 'q3'])
  })
  it(`takes ${QUEUE_MAX} songs and refuses the next, at either end`, () => {
    const full = add([], ...Array(QUEUE_MAX).keys())
    expect(full).toHaveLength(200)
    for (const front of [false, true]) expect(queueAdd(full, guest(1), 'more', front)).toBeNull()
  })
})

describe('step: what a press or the end of a song does', () => {
  const list = songs(5)
  const OFF = { shuffle: false, repeat: 'off' }
  const at = (i, more = {}) => ({ songs: list, order: newOrder('album:x', 1, list[i]), modes: OFF, ...more })
  it('next and the end go on, at the end of the list nothing happens', () => {
    for (const why of ['next', 'end']) {
      expect(step(why, at(1, { seconds: 90 }))).toMatchObject({ song: { i: 2 }, fresh: false })
      expect(step(why, at(4))).toBeNull()
    }
  })
  it('previous starts the song again after 3 seconds, and goes back before', () => {
    expect(step('previous', at(1, { seconds: 3.1 }))).toMatchObject({ again: true, play: false })
    expect(step('previous', at(1, { seconds: 3 }))).toMatchObject({ song: { i: 0 } })
    expect(step('previous', at(0, { seconds: 1 }))).toMatchObject({ again: true, play: false }) // nothing before it
    expect(step('previous', at(4, { seconds: 200, ended: true }))).toMatchObject({ again: true, play: true })
  })
  it('while a song loads, a press goes on from it, whatever the element still says', () => {
    expect(step('next', at(1, { loading: true }))).toMatchObject({ song: { i: 2 } })
    expect(step('previous', at(1, { loading: true, seconds: 90 }))).toMatchObject({ song: { i: 0 } })
    expect(step('previous', at(0, { loading: true }))).toBeNull()
    // two presses: two songs on
    expect(step('next', { ...at(1), loading: true, order: step('next', at(1)).order }).song.i).toBe(3)
  })
  it('the end of the song before one that is on its way does nothing', () => {
    for (const repeat of ['off', 'all', 'one']) expect(step('end', at(1, { loading: true, modes: { shuffle: false, repeat } }))).toBeNull()
  })
  it('a song that never played is not gone back to', () => {
    for (const modes of [OFF, ON]) for (const lost of [false, true]) {
      const asked = step('next', at(0, { modes })) // the first was heard, this one is only asked for
      const from = lost ? { order: missed(asked.order) } : { order: asked.order, loading: true }
      const on = step('next', at(0, { modes, seconds: 90, ...from }))
      expect(on.song.id).not.toBe(asked.song.id)
      expect(on.order.lost).toBeFalsy()
      expect(step('previous', at(0, { modes, order: on.order })).song.i).toBe(0)
      // missed: the song before it is in the element, and may have been played on
      expect(step('previous', at(0, { modes, seconds: 90, ...from }))).toMatchObject(lost ? { again: true, play: false } : { song: { i: 0 } })
    }
  })
  it('the only song, missed, is asked for again and not started in the element', () => {
    const o = missed(newOrder('album:x', 1, list[0]))
    expect(step('next', { songs: list.slice(0, 1), order: o, modes: { shuffle: false, repeat: 'all' } })).toMatchObject({ song: { i: 0 } })
    expect(reshuffle(o, 2, list[3]).lost).toBe(false)
  })
  it('repeat one: the end plays it again, next still goes on', () => {
    const one = { modes: { shuffle: false, repeat: 'one' } }
    expect(step('end', at(1, one))).toMatchObject({ again: true, play: true })
    expect(step('next', at(1, one))).toMatchObject({ song: { i: 2 }, fresh: true })
  })
  it('the only song with repeat all starts again, or is asked for again while it loads', () => {
    const only = { songs: list.slice(0, 1), modes: { shuffle: false, repeat: 'all' } }
    expect(step('end', at(0, only))).toMatchObject({ again: true, play: true })
    expect(step('next', at(0, { ...only, loading: true }))).toMatchObject({ song: { i: 0 } })
  })
  it('shuffled, the next song starts at its beginning', () => {
    expect(step('next', at(1, { modes: ON })).fresh).toBe(true)
  })
})

describe('the first song, upcoming and the modes', () => {
  const list = songs(9, i => 'artist ' + i % 4)
  it('begins at the first song, or with shuffle at the seed\'s first; nothing without songs', () => {
    expect(firstOf(list, 3, false)).toBe(list[0])
    expect(playOn(list, newOrder('music', 3, firstOf(list, 3, true)), ON)).toHaveLength(9)
    for (const shuffle of [false, true]) expect(firstOf([], 3, shuffle)).toBeUndefined()
  })
  it('upcoming names the songs next will play', () => {
    const o = newOrder('music', 3, firstOf(list, 3, true))
    expect(ids(upcoming(list, o, ON, 4))).toEqual(ids(passOf(list, o, true).slice(1, 5)))
    expect(upcoming(list, o, ON, 50)).toHaveLength(8)
    expect(upcoming(list, o, ALL, 50)).toHaveLength(50)
  })
  it('an order continues another when steps lead there, not when a song was pressed', () => {
    const o = newOrder('music', 3, list[0])
    expect(continues(o, next(list, next(list, o, ON).order, ON).order)).toBe(true)
    expect(continues(o, newOrder('music', 3, list[0]))).toBe(false)
    expect(continues(null, o)).toBe(false)
    expect(continues(o, undefined)).toBe(false)
  })
  it('turning shuffle on from another song than the order\'s takes that one', () => {
    expect(reshuffle(newOrder('music', 3, list[0]), 4, { h: H, i: 5 })).toMatchObject({ seed: 4, first: list[5].id, now: { i: 5 }, at: { i: 5 } })
  })
  it('repeat goes off, all, one; anything stored that is none of them is off', () => {
    expect(cycleRepeat('off')).toBe('all')
    expect(cycleRepeat('all')).toBe('one')
    expect(cycleRepeat('one')).toBe('off')
    expect(repeatOf('one')).toBe('one')
    for (const v of [undefined, null, 1, 'twice']) expect(repeatOf(v)).toBe('off')
  })
  it('previous starts a song again after 3 seconds', () => {
    expect(restarts(3)).toBe(false)
    expect(restarts(3.1)).toBe(true)
  })
})
