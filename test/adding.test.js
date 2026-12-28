import { describe, it, expect } from 'vitest'
import { build, find } from '../js/catalog.js'
import { songsOfItem, songOfTrack, chooserRows, newOnes, askAgain, addedWords, addedRefs, newWhy, farLine, sameSongs } from '../js/adding.js'
import { PLAYLIST_TEXT, addSongs, makePlaylist, removeSongs, songsOf } from '../js/playlists.js'
import { entry } from './fixtures.js'

const titles = songs => songs.map(s => s.title)
const song = (n, i = 0) => ({ h: String(n).repeat(40), i, title: 'Song ' + n, artist: 'Band' })

describe('the songs of an album and of an artist', () => {
  const discs = entry(['Mira Voss - Small Hours (2020)/CD2/01 - Third.flac', 'Mira Voss - Small Hours (2020)/CD1/02 - Second.flac', 'Mira Voss - Small Hours (2020)/CD1/01 - First.flac'])
  const other = entry(['Mira Voss - Atlas (2022)/01 - North.flac'])
  const comp = entry(['Various Artists - Harbour Songs (2021)/01 - Halden Row - Low Tide.flac', 'Various Artists - Harbour Songs (2021)/02 - Mira Voss - Kite Weather.flac'])
  const cat = build([discs, other, comp])
  it('an album in disc and track order, each named', () => {
    const al = cat.albums.find(a => a.title === 'Small Hours')
    expect(titles(songsOfItem(al))).toEqual(['First', 'Second', 'Third'])
    expect(songsOfItem(al)[0]).toEqual({ h: discs.h, i: 2, title: 'First', artist: 'Mira Voss' })
  })
  it('an artist album by album, then their own tracks on compilations', () => {
    const a = find(cat, 'artist', 'mira-voss')
    const list = titles(songsOfItem(a))
    expect(list.slice(0, 4).sort()).toEqual(['First', 'North', 'Second', 'Third'])
    expect(list.slice(4)).toEqual(['Kite Weather'])
    expect(titles(a.albums.flatMap(songsOfItem))).toEqual(list.slice(0, 4))
  })
  it('nothing of anything else, and no name where there is none', () => {
    expect(songsOfItem(null)).toEqual([])
    expect(songsOfItem({ kind: 'book' })).toEqual([])
    expect(songOfTrack({ ref: { h: 'x', i: 3 } })).toEqual({ h: 'x', i: 3, title: '', artist: '' })
  })
})

describe('the chooser', () => {
  const list = n => ({ id: 'l' + n, name: 'Kitchen', songs: Array.from({ length: n }, (_, i) => song(7, i)) })
  const some = (n, k = 8) => Array.from({ length: n }, (_, i) => song(k, i))
  it('says how full each is, and why one cannot take the songs', () => {
    expect(chooserRows([list(0), list(1), list(999)], some(1))).toEqual([
      { id: 'l0', name: 'Kitchen', line: 'no songs yet', why: '' },
      { id: 'l1', name: 'Kitchen', line: '1 song', why: '' },
      { id: 'l999', name: 'Kitchen', line: '999 songs', why: '' }
    ])
    expect(chooserRows([list(1000)], some(1))[0].why).toBe(PLAYLIST_TEXT.full)
    expect(chooserRows([list(995)], some(12))[0].why).toBe('Room for 5 songs more, not for 12.')
    expect(chooserRows([list(995)], some(5))[0].why).toBe('')
  })
  it('counts room only for songs the list does not have', () => {
    const songs = [...some(12, 7), ...some(5)]
    expect(chooserRows([list(995)], songs)[0].why).toBe('')
    expect(askAgain(songs, newOnes(list(995).songs, songs), 5)).toMatchObject({ all: '', rest: 'add the other 5' })
    expect(chooserRows([list(995)], some(12, 7))[0].why).toBe('Room for 5 songs more, not for 12.') // all there: only again
  })
  it('more songs than a list holds are told before a name is asked for', () => {
    expect(newWhy(1000)).toBe('')
    expect(newWhy(1204)).toBe('A playlist holds 1,000 songs at most, and these are 1,204.')
  })
})

describe('a song that is there already', () => {
  const ask = (list, songs) => askAgain(songs, newOnes(list, songs))
  it('is asked about once, and the others can go alone', () => {
    expect(ask([song(1)], [song(2)])).toBeNull()
    expect(ask([song(1)], [song(1, 1)])).toBeNull() // another file of the same torrent
    expect(ask([song(1)], [song(1)])).toEqual({ text: 'This song is already in it.', all: 'add again', rest: '' })
    expect(ask([song(1), song(2)], [song(1), song(2)])).toMatchObject({ text: 'These songs are all in it already.', rest: '' })
    expect(ask([song(1)], [song(1), song(2)])).toEqual({ text: '1 of these 2 songs is already in it.', all: 'add all', rest: 'add the other' })
    expect(ask([song(1), song(2)], [song(1), song(2), song(3), song(4)])).toMatchObject({ text: '2 of these 4 songs are already in it.', rest: 'add the other 2' })
    expect(newOnes([song(1)], [song(1), song(2)])).toEqual([song(2)])
  })
  it('what is said afterwards', () => {
    expect(addedWords(1, 'Kitchen')).toBe('Added to Kitchen')
    expect(addedWords(12, 'Kitchen')).toBe('Added 12 songs to Kitchen')
    expect(addedWords(1, 'שיר')).toBe('Added to \u2068שיר\u2069')
  })
  it('songs of a linked library join this one, and a list that could not be saved says so', () => {
    expect([farLine(0, 3), farLine(1, 1), farLine(3, 3), farLine(1, 3), farLine(2, 3)]).toEqual(['', 'It joins your library when it plays.', 'They join your library when they play.', '1 of them joins your library when it plays.', '2 of them join your library when they play.'])
    expect(addedWords(1, 'Kitchen', { far: 1 })).toBe('Added to Kitchen. It joins your library when it plays.')
    expect(addedWords(2, 'Kitchen', { kept: false })).toBe('Added 2 songs to Kitchen. This browser had no room to save it: without the bridge it is gone when you close this page.')
  })
})

describe('undo', () => {
  it('takes away the songs just added and no other, also one that was there before', () => {
    const { doc } = makePlaylist({ id: '_plaaaaaaaaaaaa', name: 'Kitchen', songs: [song(1), song(2)] })
    const add = [song(3), song(1)]
    const after = addSongs(doc, add).doc
    const refs = addedRefs(songsOf(after), add)
    expect(refs.map(r => r.at)).toEqual([2, 3])
    expect(songsOf(removeSongs(after, refs).doc)).toEqual([song(1), song(2)])
  })
  it('of a new list: only while it holds just these songs', () => {
    expect(sameSongs([song(1), song(2)], [song(1), song(2)])).toBe(true)
    expect(sameSongs([song(1), song(3)], [song(1), song(2)])).toBe(false)
    expect(sameSongs([song(1)], [song(1), song(2)])).toBe(false)
  })
  it('is not offered when the list ends in something else', () => {
    expect(addedRefs([song(1), song(2)], [song(1)])).toBeNull()
    expect(addedRefs([song(1)], [song(1), song(2)])).toBeNull()
  })
})
