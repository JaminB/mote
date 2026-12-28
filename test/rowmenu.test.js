import { describe, it, expect } from 'vitest'
import { rowMenu } from '../js/rowmenu.js'

describe('rowMenu', () => {
  it('a song can be played next or put at the end of the queue', () => {
    expect(rowMenu({ kind: 'song' })).toEqual([{ id: 'play-next', label: 'play next', why: '' }, { id: 'queue-add', label: 'add to queue', why: '' }])
  })
  it('a full queue says so on both', () => {
    expect(rowMenu({ kind: 'song', queueFull: true }).map(a => a.why)).toEqual(['The queue is full', 'The queue is full'])
  })
  it('with nothing in the dock a song plays at once: a full queue does not matter', () => {
    expect(rowMenu({ kind: 'song', queueFull: true, dockEmpty: true }).map(a => a.why)).toEqual(['', ''])
  })
  it('nothing for a chapter, a book or anything else', () => {
    for (const kind of ['chapter', 'book', 'episode', undefined]) expect(rowMenu({ kind })).toEqual([])
    expect(rowMenu()).toEqual([])
  })
})
