import { describe, it, expect } from 'vitest'
import { rowMenu } from '../js/rowmenu.js'

describe('rowMenu', () => {
  it('a song can be played next, put at the end of the queue or added to a playlist', () => {
    expect(rowMenu({ kind: 'song' })).toEqual([{ id: 'play-next', label: 'play next', why: '' }, { id: 'queue-add', label: 'add to queue', why: '' }, { id: 'list-add', label: 'add to playlist…', why: '' }])
  })
  it('a full queue says so on its two entries', () => {
    expect(rowMenu({ kind: 'song', queueFull: true }).map(a => a.why)).toEqual(['The queue is full', 'The queue is full', ''])
  })
  it('a playlist\'s row can also be moved and taken out, at its ends in one direction only', () => {
    const list = { name: 'Kitchen', first: false, last: false }
    expect(rowMenu({ kind: 'song', album: true, artist: true, list }).map(a => a.label)).toEqual(['play next', 'add to queue', 'add to playlist…', 'go to album', 'go to artist', 'move up', 'move down', 'remove from Kitchen'])
    const whys = l => rowMenu({ kind: 'song', list: { ...list, ...l } }).filter(a => a.why).map(a => [a.id, a.why])
    expect(whys({})).toEqual([])
    expect(whys({ first: true })).toEqual([['move-up', 'It is the first song']])
    expect(whys({ last: true })).toEqual([['move-down', 'It is the last song']])
  })
  it('a song that cannot be played offers only what is left', () => {
    expect(rowMenu({ kind: 'song', plays: false, list: { name: 'Kitchen' } }).map(a => a.id)).toEqual(['list-add', 'move-up', 'move-down', 'list-remove'])
  })
  it('a list named from right to left does not turn the words before it', () => {
    expect(rowMenu({ kind: 'song', list: { name: 'שיר' } }).at(-1).label).toBe('remove from \u2068שיר\u2069')
  })
  it('the song in the playing view: share, download, speed, stop', () => {
    const ids = ctx => rowMenu({ kind: 'playing', ...ctx }).map(a => a.id)
    expect(ids()).toEqual(['share', 'download', 'speed', 'stop'])
    expect(ids({ kept: true })).toEqual(['share', 'download', 'stop']) // nothing is loaded that a speed could be set for
    expect(ids({ loading: true })).toEqual(['stop'])
    expect(rowMenu({ kind: 'playing', rate: 1.25, queueFull: true }).map(a => [a.why, a.note])).toEqual([['', undefined], ['', undefined], ['', '1.25×'], ['', undefined]])
  })
  it('while a picture moves: does it follow the sound, and why it cannot', () => {
    const at = hear => rowMenu({ kind: 'playing', hear }).find(a => a.id === 'hear')
    expect(at('')).toBeUndefined()
    expect(['on', 'off'].map(v => [at(v).why, at(v).note])).toEqual([['', 'on'], ['', 'off']])
    expect(at('none').why).toBe('This browser does not let Mote hear it')
    expect(rowMenu({ kind: 'playing', hear: 'on', loading: true }).map(a => a.id)).toEqual(['stop'])
  })
  it('nothing for a chapter, a book or anything else', () => {
    for (const kind of ['chapter', 'book', 'episode', undefined]) expect(rowMenu({ kind })).toEqual([])
    expect(rowMenu()).toEqual([])
  })
})
