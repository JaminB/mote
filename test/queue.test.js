import { describe, it, expect } from 'vitest'
import { reach, enqueue, unclear, goneWords, lostWords, backWords, once, focusAfter } from '../js/queue.js'
import { QUEUE_MAX, queueAdd, queueDrop, queueMove } from '../js/playorder.js'

const H = 'a'.repeat(40)
const queue = (...ids) => ids.reduce((q, id, i) => queueAdd(q, { h: H, i }, id), [])
const names = q => q.map(s => s.id)

describe('reach: can a song be played', () => {
  it('a song of the library, or a queued one a linked Mote has', () => {
    expect(reach({ here: true })).toBe(true)
    expect(reach({ here: false, queued: true, far: true })).toBe(true)
    expect(reach({ here: false, far: true })).toBe(false) // music goes on with the library's own songs only
  })
  it('is away when only a Mote that is away lists it, whatever the others say', () => {
    for (const removed of [false, true]) expect(reach({ here: false, queued: true, away: true, removed })).toBe('away')
    expect(reach({ here: false, queued: true, far: true, away: true, linked: false })).toBe(true)
    expect(reach({ here: false, away: true })).toBe(false)
  })
  it('is away while its Mote is, or its file list is still to come', () => {
    expect(reach({ here: false, queued: true, linked: false })).toBe('away')
    expect(reach({ here: false, queued: true, held: true, listed: false })).toBe('away')
  })
  it('is gone when it was removed, filed as something else, or no linked Mote has it', () => {
    expect(reach({ here: false, queued: true, removed: true, linked: false })).toBe(false)
    expect(reach({ here: false, queued: true, held: true, listed: true, linked: false })).toBe(false)
    expect(reach({ here: false, queued: true })).toBe(false)
  })
})

describe('reach: a torrent the user removed here and a linked Mote has', () => {
  it('comes back from the queue, where the user put it, never by itself', () => {
    const ask = more => reach({ here: false, queued: true, far: true, ...more })
    expect(ask({ removed: true })).toBe(true)
    expect(ask({ removed: true, revive: false })).toBe(false)
    expect(ask({ revive: false })).toBe(true)
    // the Mote that has it does not answer now: still gone for a playlist, not "not here right now"
    expect(ask({ far: false, away: true, removed: true, revive: false })).toBe(false)
    expect(ask({ far: false, away: true, revive: false })).toBe('away')
  })
})

describe('enqueue: play next and add to queue', () => {
  const song = { h: H, i: 9 }
  const dock = { any: true, song: true, ended: false }
  const ask = more => enqueue({ queue: queue('a', 'b'), song, id: 'n', dock, ...more })
  it('with nothing in the dock the song plays', () => {
    expect(ask({ dock: { any: false, song: false, ended: false } })).toEqual({ act: 'play' })
  })
  it('it waits at the end, or in front', () => {
    expect(names(ask().queue)).toEqual(['a', 'b', 'n'])
    expect(ask().say).toBe('Added to the queue')
    expect(names(ask({ front: true }).queue)).toEqual(['n', 'a', 'b'])
    expect(ask({ front: true }).say).toBe('Plays next')
  })
  it('when the music has ended it goes on at once; a book or another sound that ended does not', () => {
    expect(ask({ queue: [], dock: { ...dock, ended: true } })).toMatchObject({ act: 'step', queue: [{ id: 'n' }] })
    expect(ask({ dock: { any: true, song: false, ended: true } })).toMatchObject({ act: 'wait', say: 'In the queue, for when you play music again' })
  })
  it('with repeat one it says that next is needed', () => {
    expect(ask({ front: true, repeat: 'one' }).say).toContain('press next')
    expect(ask({ front: true, repeat: 'all' }).say).toBe('Plays next')
  })
  it('a linked Mote\'s song says that it joins the library', () => {
    for (const front of [false, true]) expect(ask({ front, far: true }).say).toContain('joins your library when it plays')
  })
  it('full', () => {
    expect(ask({ queue: queue(...Array.from({ length: QUEUE_MAX }, (_, i) => 'x' + i)) })).toEqual({ act: 'full', say: 'The queue is full' })
  })
})

describe('the dialog', () => {
  it('undoing clear brings the songs back before those added since, as many as fit beside them', () => {
    expect(names(unclear(queue('n'), queue('a', 'b')))).toEqual(['a', 'b', 'n'])
    const full = queue(...Array.from({ length: QUEUE_MAX }, (_, i) => 'x' + i))
    expect(names(unclear(queue('n'), full))).toEqual([...names(full).slice(0, -1), 'n'])
    expect(unclear([], full)).toEqual(full)
  })
  it('it says how many came back, and how many had no room', () => {
    expect(backWords(1, 1)).toBe('1 song in the queue again')
    expect(backWords(3, 3)).toBe('3 songs in the queue again')
    expect(backWords(199, 200)).toBe('199 songs in the queue again; 1 had no room')
  })
  it('the focus stays on its button, goes to the other at the end of the way, and to the next row when its own is gone', () => {
    const q = queue('a', 'b', 'c')
    expect(focusAfter('up:c', 2, queueMove(q, 'c', -1))).toBe('up:c')
    expect(focusAfter('up:b', 1, queueMove(q, 'b', -1))).toBe('down:b')
    expect(focusAfter('down:b', 1, queueMove(q, 'b', 1))).toBe('up:b')
    expect(focusAfter('drop:b', 1, queueDrop(q, 'b'))).toBe('drop:c')
    expect(focusAfter('drop:c', 2, queueDrop(q, 'c'))).toBe('drop:b')
    expect(focusAfter('up:a', 0, queueDrop(q, 'a'))).toBe('drop:b') // it began to play
    expect(focusAfter('up:a', 0, queue('a'))).toBe('drop:a')
    expect(focusAfter('drop:a', 0, [])).toBeNull()
    expect(focusAfter('clear', -1, q)).toBe('clear')
  })
  it('names each song that follows once', () => {
    expect(names(once([...queue('a', 'b'), ...queue('a')]))).toEqual(['a', 'b'])
  })
  it('words', () => {
    expect(goneWords(1)).toBe('1 song left the queue: no longer in a library')
    expect(goneWords(3)).toContain('3 songs')
    expect(lostWords('away')).toBe('Not here right now')
    expect(lostWords(false)).toBe('No longer in a library')
    expect(lostWords(false, true)).toBe('Loading')
  })
})
