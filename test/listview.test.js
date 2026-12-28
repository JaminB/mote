import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import {
  entriesOf, rowsOf, rowNote, plays, listLine, mosaic, letterOf, waitingLine, songsOfRows, keepPlace, standAt, gripKey
} from '../js/listview.js'
import { newOrder, next } from '../js/playorder.js'
import { entry } from './fixtures.js'

const H = n => String(n).repeat(40)
const album = (h, artist, title, songs, { dur = 60, th } = {}) => entry(
  songs.map((s, i) => `${artist} - ${title} (2020)/0${i + 1} - ${s}.flac`),
  { h, x: Object.fromEntries(songs.map((_, i) => [i, { dur, ...(th && { th }) }])) })
const song = (h, i, title = 'copy', artist = 'Copied') => ({ h, i, title, artist })

describe('entriesOf', () => {
  it('names each entry by its file and how often that was there before, whatever moves around it', () => {
    const list = [song(H(1), 0), song(H(2), 0), song(H(1), 0)]
    expect(entriesOf(list).map(e => e.id)).toEqual([H(1) + ':0#0', H(2) + ':0#0', H(1) + ':0#1'])
    expect(entriesOf(list).map(e => e.at)).toEqual([0, 1, 2])
    expect(entriesOf([list[1], list[0], list[2]]).map(e => e.id)).toEqual([H(2) + ':0#0', H(1) + ':0#0', H(1) + ':0#1'])
  })
})

describe('rowsOf: what a row says of its song', () => {
  const a = album(H(1), 'Mira Voss', 'Small Hours', ['Glass Orchard', 'Kite Weather'], { th: 'pic-a' })
  const b = album(H(2), 'Halden Row', 'Paper Lanterns', ['Low Tide'], { dur: 200 })
  const film = entry(['Night Harbor (2019).mkv'], { h: H(3) })
  const bare = { ...entry([], { h: H(4) }), files: null }
  const local = [a, film, bare]
  const mine = build([a, film]); const whole = build([a, film, b])
  const rows = rowsOf([song(H(1), 1), song(H(2), 0), song(H(3), 0), song(H(4), 0), song(H(5), 0), song(H(5), 1, '', ''), song(H(1), 9)],
    { mine, whole, entry: h => local.find(e => e.h === h) })

  it('knows what is here, on a linked library, not music, not read yet, and gone', () => {
    expect(rows.map(r => r.state)).toEqual(['here', 'far', 'other', 'wait', 'gone', 'gone', 'other'])
    expect(rows.map(plays)).toEqual([true, true, false, false, false, false, false])
    expect(rows.map(r => rowNote(r, 'den'))).toEqual(['', 'on den', 'not filed as music in this library', 'waiting for its list of files', 'not in this library', 'not in this library', 'not filed as music in this library'])
    expect(rowNote(rows[1])).toBe('on a linked library')
  })
  it('takes the library\'s words, and the list\'s own copies where it has none', () => {
    expect(rows[0]).toMatchObject({ title: 'Kite Weather', artist: 'Mira Voss', dur: 60, album: { title: 'Small Hours', artistId: 'mira-voss', th: 'pic-a' }, by: 'mira-voss' })
    expect(rows[1]).toMatchObject({ title: 'Low Tide', artist: 'Halden Row', dur: 200 })
    expect(rows[4]).toMatchObject({ title: 'copy', artist: 'Copied', album: null, dur: 0 })
    expect(rows[5]).toMatchObject({ title: 'song 6', artist: '', by: H(5) + ':1#0' })
  })
  it('without linked libraries a song of one is gone', () => {
    expect(rowsOf([song(H(2), 0)], { mine })[0].state).toBe('gone')
  })
  it('a file the album holds twice under one name still plays, by the list\'s copy', () => {
    const twice = entry(['Mira Voss - Small Hours (2020)/01 - Glass Orchard.flac', 'Mira Voss - Small Hours (2020)/01 - Glass Orchard.mp3'], { h: H(6) })
    const cat = build([twice])
    for (const i of [0, 1]) expect(rowsOf([song(H(6), i)], { mine: cat })[0].state).toBe('here')
  })
  it('plays what is here, and what a linked library has while it can be reached', () => {
    expect(songsOfRows(rows)).toEqual([{ id: H(1) + ':1#0', h: H(1), i: 1, by: 'mira-voss' }, { id: H(2) + ':0#0', h: H(2), i: 0, by: 'halden-row' }])
    expect(songsOfRows(rows, () => false).map(s => s.h)).toEqual([H(1)])
  })
})

const row = (o = {}) => ({ state: 'here', dur: 60, album: null, ...o })
describe('listLine', () => {
  it('counts the songs, their length, and those not in the library', () => {
    expect(listLine([])).toBe('no songs yet')
    expect(listLine([row()])).toBe('1 song · 1 min')
    expect(listLine([row({ dur: 3600 }), row({ dur: 1800, state: 'far' })])).toBe('2 songs · 1h 30m')
    expect(listLine([row({ dur: 600 }), row({ dur: 0 })])).toBe('2 songs · over 10 min')
    expect(listLine([row({ dur: 0 })])).toBe('1 song')
    expect(listLine([row({ dur: 600 }), row({ dur: 0, state: 'gone' })])).toBe('2 songs · 10 min · 1 not in this library')
  })
})

describe('mosaic', () => {
  const of = (...ids) => ids.map(id => row({ album: { id, th: 'pic-' + id } }))
  it('the first four different albums, one with fewer, none without a picture', () => {
    expect(mosaic(of('a', 'a', 'b', 'c', 'b', 'd', 'e')).map(p => p.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(mosaic(of('a', 'b', 'c'))).toEqual([{ id: 'a', th: 'pic-a' }])
    expect(mosaic([row(), row({ album: { id: 'x' } }), ...of('b')])).toEqual([{ id: 'b', th: 'pic-b' }])
    expect(mosaic([row()])).toEqual([])
  })
  it('the letter that stands in', () => {
    expect(letterOf('Kitchen')).toBe('k')
    expect(letterOf('(2) for the road')).toBe('2')
    expect(letterOf('雨')).toBe('雨')
    expect(letterOf('...')).toBe('.')
    expect(letterOf('')).toBe('')
  })
})

describe('waitingLine', () => {
  it('says how many lists are only in memory', () => {
    expect(waitingLine(0)).toBe('')
    expect(waitingLine(1)).toContain('one of your playlists. Without the bridge it is gone')
    expect(waitingLine(3)).toContain('3 of your playlists. Without the bridge they are gone')
  })
})

describe('keepPlace: the song that plays is taken out of its list', () => {
  const s = id => ({ id })
  const was = ['a', 'b', 'c', 'd'].map(s)
  const ids = x => x.songs.map(y => y.id).join('')
  it('keeps its place until the order has gone on', () => {
    const songs = [s('a'), s('c'), s('d')]
    expect(ids(keepPlace(was, songs, s('b')))).toBe('abcd')
    expect(keepPlace(was, songs, s('b')).kept).toBe('b')
    expect(keepPlace(was, songs, s('c'))).toEqual({ songs, kept: null })
    expect(keepPlace(was, songs, s('c')).songs).toBe(songs)
  })
  it('after the nearest song before it that is left, else first', () => {
    expect(ids(keepPlace(was, [s('d'), s('a')], s('c')))).toBe('dac')
    expect(ids(keepPlace(was, [s('b'), s('c')], s('a')))).toBe('abc')
    expect(ids(keepPlace(was, [], s('b')))).toBe('b')
    expect(keepPlace(was, [s('a')], s('z'))).toEqual({ songs: [s('a')], kept: null })
  })
})

describe('an order in a playlist (playorder.js)', () => {
  const s = (id, by = id) => ({ id, h: H(1), i: 0, by }) // one file, several entries
  const list = [s('a'), s('b'), s('c'), s('d')]
  const has = () => true
  const go = (songs, order, modes = {}) => next(songs, order, modes, has)
  it('goes on with what followed the song that was taken out, and then without it', () => {
    const order = newOrder('playlist:x', 7, list[1])
    const now = [list[0], list[2], list[3]]
    const { songs } = keepPlace(list, now, order.at)
    const to = go(songs, standAt(songs, order))
    expect(to.song.id).toBe('c')
    expect(keepPlace(songs, now, to.order.at)).toEqual({ songs: now, kept: null })
    expect(go(now, to.order).song.id).toBe('d')
  })
  it('a file that is there twice plays twice, shuffled too', () => {
    for (const shuffle of [false, true]) {
      let order = newOrder('playlist:x', 5, list[0]); const heard = ['a']
      for (let to; (to = go(list, order, { shuffle }));) { heard.push(to.song.id); order = to.order }
      expect(heard.sort()).toEqual(['a', 'b', 'c', 'd'])
    }
  })
  it('stands at the last song played that is still there when its own is gone', () => {
    const order = { at: s('z'), now: { ...s('q1'), q: true }, back: [s('a'), s('b'), s('y')] }
    expect(standAt(list, order).at.id).toBe('b')
    expect(standAt(list, { ...order, at: s('c') }).at.id).toBe('c')
    const lost = { at: s('z'), now: s('z'), back: [] }
    expect(standAt(list, lost)).toBe(lost)
  })
})

describe('gripKey: a row moved with the keyboard', () => {
  const at = { at: 1, n: 4, name: 'Low Tide' }
  it('Space picks up, arrows move, Space drops', () => {
    const a = gripKey(' ', null, at)
    expect(a).toMatchObject({ held: { from: 1, at: 1 }, act: '' })
    expect(a.say).toMatch(/^Low Tide picked up, 2 of 4\./)
    const b = gripKey('ArrowDown', a.held, at)
    expect(b).toEqual({ held: { from: 1, at: 2 }, act: 'move', say: 'Low Tide: 3 of 4' })
    expect(gripKey('End', b.held, at).held.at).toBe(3)
    expect(gripKey('Home', b.held, at).held.at).toBe(0)
    expect(gripKey(' ', b.held, at)).toEqual({ held: null, act: 'drop', to: 2, say: 'Low Tide dropped, 3 of 4.' })
    expect(gripKey('Enter', b.held, at).act).toBe('drop')
  })
  it('stays at the ends, and says so', () => {
    expect(gripKey('ArrowUp', { from: 1, at: 0 }, at)).toEqual({ held: { from: 1, at: 0 }, act: '', say: 'Low Tide: 1 of 4' })
    expect(gripKey('ArrowDown', { from: 1, at: 3 }, at)).toMatchObject({ held: { at: 3 }, act: '' })
  })
  it('Escape and Tab put it back; other keys, and arrows with nothing held, are not its own', () => {
    for (const k of ['Escape', 'Tab']) expect(gripKey(k, { from: 1, at: 3 }, at)).toEqual({ held: null, act: 'back', say: 'Low Tide put back, 2 of 4.' })
    expect(gripKey('x', { from: 1, at: 3 }, at)).toBeNull()
    for (const k of ['ArrowDown', 'Escape', 'Tab']) expect(gripKey(k, null, at)).toBeNull()
  })
})
