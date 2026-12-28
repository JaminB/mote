import { describe, it, expect } from 'vitest'
import { NOW_KEY, NOW_MAX, pack, unpack, hearAgain, without, createKeeper } from '../js/comeback.js'
import { newOrder, next, prev, missed, passOf, queueAdd, QUEUE_MAX, BACK_MAX } from '../js/playorder.js'
import { MemStorage } from './storage.js'

const H = n => n.toString(16).padStart(40, '0')
const songs = (n, h = H(1)) => Array.from({ length: n }, (_, i) => ({ id: h + ':' + i, h, i, by: 'artist ' + i % 4 }))
const ON = { shuffle: true, repeat: 'off' }
const ids = list => list.map(s => s.id)
let n = 0
const newId = () => 'new' + n++
const queueOf = k => Array.from({ length: k }).reduce((q, _, i) => queueAdd(q, { h: H(2), i }, 'q' + i), [])
const play = (list, order, modes, steps) => { for (let k = 0; k < steps; k++) order = next(list, order, modes).order; return order }
const factsOf = (list, order, picks = []) => () => ({ pass: passOf(list, order, true), picks })
function back (list, state, picks) {
  const got = unpack(pack(state, factsOf(list, state.order, picks)), newId)
  return { ...got, order: got.order && hearAgain(got.order, got.odd, passOf(list, got.order, true)) }
}

describe('pack and unpack', () => {
  const list = songs(30)
  it('the song, the order and what the pass played come back, and it goes on as it would have', () => {
    for (let seed = 1; seed < 30; seed++) {
      const order = play(list, newOrder('music', seed, list[3]), ON, 11)
      const got = back(list, { order, queue: [] })
      expect({ ...got.order, heard: [...got.order.heard].sort() }).toEqual({ ...order, heard: [...order.heard].sort() })
      expect(play(list, got.order, ON, 8).now).toEqual(play(list, order, ON, 8).now)
    }
  })
  it('songs missed before the place and heard after it are the exceptions', () => {
    const order = play(list, newOrder('music', 5, list[0]), ON, 6)
    const pass = ids(passOf(list, order, true))
    const odd = { ...order, heard: [...order.heard.filter(id => id !== pass[2]), pass[20]] }
    expect([...back(list, { order: odd, queue: [] }).order.heard].sort()).toEqual([...odd.heard].sort())
  })
  it('a list that holds a file twice keeps the two apart', () => {
    const twice = songs(3).flatMap(s => [0, 1].map(k => ({ ...s, id: s.id + '#' + k })))
    const order = play(twice, newOrder('playlist:x', 4, twice[1]), ON, 3)
    const got = back(twice, { order, queue: [] })
    expect({ ...got.order, heard: [...got.order.heard].sort() }).toEqual({ ...order, heard: [...order.heard].sort() })
  })
  it('the queue comes back in its order, with ids of its own, also a queued song that plays', () => {
    const at = next(list, newOrder('album:x', 1, list[2]), {}, () => true, queueOf(3))
    const got = back(list, { order: at.order, queue: at.queue })
    expect(got.queue.map(s => [s.h, s.i, s.q])).toEqual([[H(2), 1, true], [H(2), 2, true]])
    expect(got.order.now).toMatchObject({ h: H(2), i: 0, q: true })
    expect(new Set([...ids(got.queue), got.order.now.id]).size).toBe(3)
    expect(got.order.at).toEqual({ id: list[2].id, h: list[2].h, i: 2 })
  })
  it('the queue alone, and nothing at all', () => {
    const got = unpack(pack({ order: null, queue: queueOf(2) }), newId)
    expect(got).toMatchObject({ order: null, queue: [{ i: 0 }, { i: 1 }] })
    expect(pack({ order: null, queue: [] })).toBe('')
  })
  it('only the picks that count are stored', () => {
    const order = newOrder('music', 1, list[0], [H(7) + ':0', H(8) + ':0'])
    expect(back(list, { order, queue: [] }, [H(8) + ':0']).order.picks).toEqual([H(8) + ':0'])
  })
  it('a full queue, a full history and 20,000 songs stay under the cap', () => {
    const many = Array.from({ length: 20000 }, (_, i) => ({ id: H(i) + ':0', h: H(i), i: 0, by: 'artist ' + i % 900 }))
    const order = play(many, newOrder('music', 9, many[0]), ON, BACK_MAX + 10)
    const queue = Array.from({ length: QUEUE_MAX }).reduce((q, _, i) => queueAdd(q, { h: H(30000 + i), i: 0 }, 'q' + i), [])
    const heard = many.filter((_, i) => i % 3).map(s => s.id) // far more exceptions than are kept
    const text = pack({ order: { ...order, heard }, queue }, factsOf(many, order, ids(many)))
    expect(text.length).toBeLessThanOrEqual(NOW_MAX)
    expect(unpack(text, newId).order.now.id).toBe(order.now.id)
  })
  it('more than the cap is refused', () => {
    expect(pack({ order: newOrder('artist:' + 'x'.repeat(NOW_MAX), 1, list[0]), queue: [] })).toBeNull()
    const text = pack({ order: newOrder('music', 1, list[0]), queue: [] })
    expect(unpack(text, newId)).not.toBeNull()
    expect(unpack(text + ' '.repeat(NOW_MAX), newId)).toBeNull()
  })
})

describe('a damaged or foreign value is dropped whole', () => {
  const good = JSON.parse(pack({ order: play(songs(9), newOrder('music', 5, songs(9)[0]), ON, 3), queue: queueOf(2) }))
  const read = d => unpack(JSON.stringify(d), newId)
  it('the good one is read', () => expect(read(good)).not.toBeNull())
  it('any part that is not what it should be', () => {
    for (const text of ['', 'x', 'null', '[]', '1', '"a"', '{}', null, undefined, 7]) expect(unpack(text, newId)).toBeNull()
    const bad = {
      v: [0, '1'],
      r: [null, {}, ['x'], [H(1) + 'A'], [7]],
      c: [7, null, {}],
      s: [-1, 1.5, 2 ** 32, '1', null],
      f: [null, [9, 0], [0, -1], [0, 1.5], ['__proto__', 0], 'x', [0, 0, 0, -1]],
      a: [undefined, [0]],
      n: [null, [0, 1e9]],
      b: [null, {}, Array(BACK_MAX + 1).fill([0, 0]), [null]],
      x: [3, [[0]]],
      p: [null, Array(501).fill([0, 0])],
      m: ['a'],
      e: [undefined],
      q: [null, [[0, 0]], [[5, 0, 1]], Array(QUEUE_MAX + BACK_MAX + 1).fill([0, 0, 1])]
    }
    for (const [k, values] of Object.entries(bad)) for (const v of values) expect(read({ ...good, [k]: v }), k + ' ' + JSON.stringify(v)?.slice(0, 40)).toBeNull()
  })
})

describe('without: torrents that left the library', () => {
  const [a, b, c] = [1, 2, 3].map(k => songs(1, H(k))[0])
  const order = { ...newOrder('music', 1, a), back: [b, c], ahead: [b] }
  const queue = [...queueAdd([], b, 'q1'), ...queueAdd([], c, 'q2')]
  it('takes their songs from the queue and the history', () => {
    const left = without({ order, queue }, h => h === b.h)
    expect(ids(left.queue)).toEqual(['q2'])
    expect(left.order).toMatchObject({ now: { id: a.id }, back: [{ id: c.id }], ahead: [] })
  })
  it('the song itself gone: no song, the queue stays', () => {
    expect(without({ order, queue }, h => h === a.h)).toEqual({ order: null, queue })
  })
  it('nothing gone, nothing said', () => {
    expect(without({ order, queue }, () => false)).toBeNull()
    expect(without({ order: null, queue: [] }, () => true)).toBeNull()
  })
})

describe('without: no removed hash is left in the stored text', () => {
  const [a, b, c, d] = [1, 2, 3, 4].map(k => songs(1, H(k))[0])
  const text = (order, gone, queue = []) => { const left = without({ order, queue }, h => h === gone.h); return [left, pack(left, factsOf([a, b, c, d].filter(s => s !== gone), left.order))] }
  it('the place in the list: the last list song heard before it, else the song itself', () => {
    const queued = { id: 'q1', h: d.h, i: 0, q: true }
    const order = { ...newOrder('music', 1, b), now: queued, back: [a, { ...c, id: 'q0', q: true }, b] }
    const [left, stored] = text(order, b)
    expect(left.order).toMatchObject({ at: { id: a.id }, first: a.id, now: queued })
    expect(stored).not.toContain(b.h)
    const [bare, alone] = text({ ...order, back: [b] }, b)
    expect(bare.order).toMatchObject({ at: { id: d.id, h: d.h, i: 0 }, first: d.id })
    expect(alone).not.toContain(b.h)
  })
  it('the song the pass began with', () => {
    const order = play([a, b, c, d], newOrder('music', 1, b), {}, 1)
    const [left, stored] = text({ ...order, back: [] }, b)
    expect(left.order).toMatchObject({ at: { id: c.id }, first: c.id })
    expect(stored).not.toContain(b.h)
  })
  it('a song that never came: the one heard last stays, whichever of the two is gone', () => {
    const was = newOrder('music', 1, a)
    const order = missed(next([a, b, c], was).order, was)
    const [left, stored] = text(order, b)
    expect(left.order).toMatchObject({ now: { id: a.id }, at: { id: a.id }, lost: false })
    expect(stored).not.toContain(b.h)
    const [other, rest] = text(order, a)
    expect(other.order).toMatchObject({ now: { id: b.id }, lost: true })
    expect(rest).not.toContain(a.h)
  })
})

describe('a song that never came', () => {
  it('is not the one that comes back, and what follows goes on past it', () => {
    const list = songs(5); const was = play(list, newOrder('music', 1, list[0]), {}, 1)
    const once = missed(next(list, was).order, was)
    const twice = missed(next(list, once).order, once)
    for (const [order, then] of [[once, 3], [twice, 4]]) {
      const got = back(list, { order, queue: [] })
      expect(got.order.now.i).toBe(1)
      expect(next(list, got.order).song.i).toBe(then)
    }
  })
  it('also when it was gone back to', () => {
    const list = songs(5); const was = play(list, newOrder('music', 1, list[0]), {}, 2)
    const got = back(list, { order: missed(prev(list, was).order, was), queue: [] })
    expect(got.order).toMatchObject({ now: { i: 2 }, ahead: [] })
  })
})

describe('the key in this browser', () => {
  const list = songs(9)
  const order = newOrder('music', 1, list[0])
  it('is written when something changed, and only then', () => {
    const st = new MemStorage(); const keep = createKeeper(st); let asked = 0
    const facts = () => { asked++; return {} }
    const queue = queueOf(1)
    keep.save({ order, queue }, facts); keep.save({ order, queue }, facts)
    expect([st.writes, asked]).toEqual([1, 1])
    keep.save({ order, queue: [] }, facts)
    expect(st.writes).toBe(2)
  })
  it('goes with the last song: stopped, or a book played last, with nothing queued; a queue stays', () => {
    const st = new MemStorage(); const keep = createKeeper(st)
    keep.save({ order, queue: queueOf(2) })
    keep.save({ order: null, queue: queueOf(2) })
    expect(createKeeper(st).read(newId)).toMatchObject({ order: null, queue: [{ i: 0 }, { i: 1 }] })
    keep.save({ order: null, queue: [] })
    expect(st.getItem(NOW_KEY)).toBeNull()
  })
  it('a value of a newer version is left alone until something changes', () => {
    const st = new MemStorage(); const text = '{"v":2,"r":"other"}'
    st.setItem(NOW_KEY, text)
    const keep = createKeeper(st); const got = keep.read(newId)
    expect(got).toEqual({ order: null, queue: [], odd: null })
    keep.seen(got); keep.save(got)
    expect(st.getItem(NOW_KEY)).toBe(text)
    keep.save({ order, queue: got.queue })
    expect(createKeeper(st).read(newId).order.now.i).toBe(0)
  })
  it('two tabs: one that only opened writes nothing, the one that changed something last counts', () => {
    const st = new MemStorage(); const one = createKeeper(st); const two = createKeeper(st)
    one.save({ order, queue: [] })
    const seen = two.read(newId)
    two.seen(seen); two.save(seen)
    const other = newOrder('music', 2, list[5])
    one.save({ order: other, queue: [] })
    two.save(seen)
    expect(createKeeper(st).read(newId).order.now.i).toBe(5)
    two.save({ ...seen, queue: queueOf(1) })
    expect(createKeeper(st).read(newId)).toMatchObject({ order: { now: { i: 0 } }, queue: [{ i: 0 }] })
  })
  it('a write that does not fit leaves nothing, and says nothing', () => {
    const st = new MemStorage(); const keep = createKeeper(st)
    keep.save({ order, queue: [] })
    st.quota = 10
    expect(() => keep.save({ order, queue: queueOf(3) })).not.toThrow()
    expect(st.getItem(NOW_KEY)).toBeNull()
  })
  it('gives way to the library once, and is not written again', () => {
    const st = new MemStorage(); const keep = createKeeper(st)
    keep.save({ order, queue: [] })
    expect(keep.giveWay()).toBe(true)
    expect(st.getItem(NOW_KEY)).toBeNull()
    keep.save({ order, queue: queueOf(1) })
    expect(st.getItem(NOW_KEY)).toBeNull()
    expect(keep.giveWay()).toBe(false)
    expect(createKeeper(new MemStorage()).giveWay()).toBe(false)
  })
  it('works without a storage', () => {
    const no = () => { throw new Error('denied') }
    const keep = createKeeper({ getItem: no, setItem: no, removeItem: no })
    expect(keep.read(newId)).toBeNull()
    expect(() => { keep.save({ order, queue: [] }); keep.save({ order: null, queue: [] }) }).not.toThrow()
    expect(keep.giveWay()).toBe(false)
  })
})
