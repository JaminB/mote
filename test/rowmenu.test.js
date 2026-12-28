import { describe, it, expect } from 'vitest'
import { rowMenu } from '../js/rowmenu.js'

describe('rowMenu', () => {
  it('a song can be played next or put at the end of the queue', () => {
    expect(rowMenu({ kind: 'song' })).toEqual([{ id: 'play-next', label: 'play next', why: '' }, { id: 'queue-add', label: 'add to queue', why: '' }])
  })
  it('a full queue says so on both', () => {
    expect(rowMenu({ kind: 'song', queueFull: true }).map(a => a.why)).toEqual(['The queue is full', 'The queue is full'])
  })
  it('the song in the playing view: share, download, speed, stop', () => {
    const ids = ctx => rowMenu({ kind: 'playing', ...ctx }).map(a => a.id)
    expect(ids()).toEqual(['share', 'download', 'speed', 'stop'])
    expect(ids({ kept: true })).toEqual(['share', 'download', 'stop']) // nothing is loaded that a speed could be set for
    expect(ids({ loading: true })).toEqual(['stop'])
    expect(rowMenu({ kind: 'playing', rate: 1.25, queueFull: true }).map(a => [a.why, a.note])).toEqual([['', undefined], ['', undefined], ['', '1.25×'], ['', undefined]])
  })
  it('with nothing in the dock a song plays at once: a full queue does not matter', () => {
    expect(rowMenu({ kind: 'song', queueFull: true, dockEmpty: true }).map(a => a.why)).toEqual(['', ''])
  })
  it('nothing for a chapter, a book or anything else', () => {
    for (const kind of ['chapter', 'book', 'episode', undefined]) expect(rowMenu({ kind })).toEqual([])
    expect(rowMenu()).toEqual([])
  })
})
