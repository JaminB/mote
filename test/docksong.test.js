import { describe, it, expect } from 'vitest'
import { about, setOrder, asked, plays, failed, cameBack, leave, heldOf } from '../js/docksong.js'
import { newOrder, next, queueAdd } from '../js/playorder.js'

const H = n => n.toString(16).padStart(40, '0')
const list = [1, 2, 3, 4].map(k => ({ id: H(k) + ':0', h: H(k), i: 0, by: 'a' }))
const from = n => newOrder('music', 1, list[n])
const file = s => ({ hash: s.h, idx: s.i })
const empty = () => ({ opening: null, kept: null, play: null, order: null, queue: [] })
const back = n => { const s = empty(); cameBack(s, from(n)); return s }

describe('which song the dock is about', () => {
  it('nothing, the one that came back, the one asked for, the one that plays', () => {
    const s = empty()
    expect(about(s)).toBeNull()
    cameBack(s, from(0))
    expect(about(s)).toMatchObject({ from: 'kept', h: H(1), order: s.kept.order })
    const order = from(1)
    asked(s, { ...file(list[1]), at: 1, order })
    expect(about(s)).toMatchObject({ from: 'opening', h: H(2), order })
    expect(s.kept).toBeNull()
    plays(s, file(list[1]), order)
    expect(about(s)).toEqual({ from: 'play', h: H(2), i: 0, order })
  })
  it('a file played without having been announced ends the song that came back', () => {
    const s = back(0)
    plays(s, { hash: H(9), idx: 2 })
    expect(s.kept).toBeNull()
    expect(about(s)).toEqual({ from: 'play', h: H(9), i: 2, order: null })
  })
  it('a song asked for before the old one could come back stays', () => {
    const s = empty()
    asked(s, { ...file(list[1]), order: from(1) })
    cameBack(s, from(0))
    expect([s.kept, about(s).h]).toEqual([null, H(2)])
    plays(s, file(list[1]), s.opening.order)
    cameBack(s, from(0))
    expect(s.kept).toBeNull()
  })
  it('a book on its way leaves the song it follows', () => {
    const s = empty(); const order = from(0)
    plays(s, file(list[0]), order)
    asked(s, { hash: H(9), idx: 0, order: null })
    expect(about(s)).toMatchObject({ from: 'play', h: H(1) })
  })
  it('the order is set where it is read', () => {
    const s = back(0); const [a, b, c] = [from(1), from(2), from(3)]
    setOrder(s, a); expect(about(s).order).toBe(a)
    asked(s, { ...file(list[1]), order: a })
    setOrder(s, b); expect(about(s).order).toBe(b)
    plays(s, file(list[1]), b)
    setOrder(s, c); expect(about(s).order).toBe(c)
  })
})

describe('what was asked for did not come', () => {
  it('the song in the element stays, and next goes on past the lost one', () => {
    const s = empty(); const order = from(0)
    plays(s, file(list[0]), order)
    asked(s, { ...file(list[1]), order: next(list, order).order })
    failed(s)
    expect(about(s)).toMatchObject({ from: 'play', h: H(1), order: { now: { h: H(2) }, lost: { h: H(1) } } })
  })
  it('another press that failed changes nothing', () => {
    const s = empty(); const order = from(0)
    plays(s, file(list[0]), order)
    asked(s, { ...file(list[2]), order: from(2) })
    failed(s)
    expect(s.order).toBe(order)
  })
  it('the song that came back is there again, but not after Stop', () => {
    const s = back(0); const { kept } = s
    asked(s, { ...file(list[0]), order: kept.order })
    asked(s, { ...file(list[0]), order: kept.order }) // pressed twice
    failed(s)
    expect(s.kept).toBe(kept)
    asked(s, { ...file(list[1]), order: next(list, kept.order).order })
    failed(s)
    expect(s.kept.order).toMatchObject({ now: { h: H(2) }, lost: { h: H(1) } })
    asked(s, { ...file(list[1]), order: s.kept.order })
    failed(s, true)
    expect(about(s)).toBeNull()
  })
})

describe('torrents that left the library', () => {
  const gone = h => h === H(2)
  it('nothing of theirs, nothing said', () => {
    expect(leave(empty(), gone)).toBeNull()
    expect(leave(back(0), gone)).toBeNull()
  })
  it('their songs leave the queue and every order', () => {
    const s = empty(); const order = { ...from(0), back: [list[1]] }
    s.queue = queueAdd(queueAdd([], list[1], 'q1'), list[2], 'q2')
    plays(s, file(list[0]), order)
    asked(s, { ...file(list[2]), order: { ...from(2), ahead: [list[1]] } })
    const { opening } = s
    expect(leave(s, gone)).toEqual({ queued: 1, dropped: false })
    expect([s.queue.length, s.order.back, s.opening.order.ahead]).toEqual([1, [], []])
    expect(s.opening).toBe(opening)
    expect(s.order.picks).toBe(order.picks) // still the same order for `continues`
  })
  it('the song that came back leaves with its torrent, also from behind the one on its way', () => {
    const s = back(1)
    expect(leave(s, gone)).toEqual({ queued: 0, dropped: true })
    expect(about(s)).toBeNull()
    const t = back(1)
    asked(t, { ...file(list[0]), order: from(0) })
    expect(leave(t, gone)).toEqual({ queued: 0, dropped: false })
    failed(t)
    expect(t.kept).toBeNull()
  })
  it('one a linked Mote still has: queued before the removal it leaves, queued after it stays', () => {
    const s = empty(); const lib = new Set([H(1), H(2)]); const has = h => lib.has(h)
    s.queue = queueAdd([], list[1], 'q1')
    const held = heldOf(s, has)
    lib.delete(H(2))
    const removed = was => h => was.has(h) && !has(h)
    expect(leave(s, removed(held))).toEqual({ queued: 1, dropped: false })
    s.queue = queueAdd([], list[1], 'q2')
    expect(leave(s, removed(heldOf(s, has)))).toBeNull()
    expect(s.queue).toHaveLength(1)
  })
  it('held: every song of the queue and the orders, of the torrents that are here', () => {
    const s = back(0)
    asked(s, { ...file(list[1]), order: { ...from(1), back: [list[2]] } })
    s.queue = queueAdd([], list[3], 'q1')
    expect([...heldOf(s, h => h !== H(3))].sort()).toEqual([H(1), H(2), H(4)])
    expect(heldOf(empty(), () => true).size).toBe(0)
  })
  it('a song that plays stays the one that plays', () => {
    const s = empty()
    plays(s, file(list[1]), from(1))
    expect(leave(s, gone)).toEqual({ queued: 0, dropped: false })
    expect(about(s).h).toBe(H(2))
  })
})
