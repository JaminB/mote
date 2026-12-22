import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import { needLook, lookLine, asIs, asBook, reasonsOf, REASONS, LOOK_VIEW, albumFields, trackOverride } from '../js/review.js'
import { unsureWords } from '../js/labels.js'
import { entry, GB } from './fixtures.js'

const MB = 1024 ** 2
const cat = () => build([
  entry([1, 2].map(n => [`Glass Hours 1926/Glass Hours part ${n}.avi`, 300 * MB])),
  entry([['X/Long One.mkv', 2 * GB], ['X/Long Two.mkv', 2 * GB]]),
  entry(['First Light (1925).mkv']),
  entry(['Season 2/02.mkv'], { n: 'Night Harbor' }),
  entry(['Season 3/E01.mkv']),
  entry(['Salt Roads/01 - Open.mp3']),
  entry(['Ada Wren/Paper Lanterns/01 - Open.mp3'])
])

describe('review: needs a look for films, shows and albums', () => {
  it('lists each view\'s doubted items, most reasons first, then by title', () => {
    const c = cat()
    expect(needLook(c, 'movies').map(m => m.title)).toEqual(['Glass Hours', 'Long One', 'Long Two'])
    expect(needLook(c, 'shows').map(s => [s.title, reasonsOf(s)])).toEqual([['Night Harbor', ['torrent-name']], ['Unknown show', ['unknown-show']]])
    expect(needLook(c, 'music').map(a => a.title)).toEqual(['Salt Roads'])
    expect(needLook(c, 'audiobooks')).toEqual([])
    expect(needLook(null, 'movies')).toEqual([])
    const two = build([entry(['A.mp3']), entry(['Salt Roads/01 - Open.mp3'])])
    expect(needLook(two, 'music').map(a => reasonsOf(a).length)).toEqual([2, 1])
  })
  it('leaves out items with no file here (another bridge\'s, merged into the views)', () => {
    const c = cat()
    const elsewhere = new Set(c.movies.find(m => m.title === 'Long One').refs.map(r => r.h))
    const salt = c.albums.find(a => a.title === 'Salt Roads').refs[0].h
    elsewhere.add(salt)
    const has = h => !elsewhere.has(h)
    // Long One and Long Two share a torrent: both go
    expect(needLook(c, 'movies', { has }).map(m => m.title)).toEqual(['Glass Hours'])
    expect(needLook(c, 'music', { has })).toEqual([])
    expect(needLook(c, 'shows', { has: () => false })).toEqual([])
  })
  it('says how many, by kind', () => {
    expect(lookLine('movies', 1)).toBe('1 film may be filed wrongly.')
    expect(lookLine('shows', 2)).toBe('2 shows may be filed wrongly.')
    expect(lookLine('music', 3)).toBe('3 albums may be filed wrongly.')
    expect(lookLine('music', 0)).toBe('')
    expect(lookLine('home', 2)).toBe('')
  })
  it('fine as is stores the type each file already has, and nothing else', () => {
    expect(asIs({ kind: 'movie' })).toEqual({ type: 'movie' })
    expect(asIs({ kind: 'show' })).toEqual({ type: 'episode' })
    expect(asIs({ kind: 'album' })).toEqual({ type: 'track' })
    expect(asIs({ kind: 'book' })).toBeNull()
    expect(asIs(null)).toBeNull()
  })
  it('an album that may be a book opens as one, without made-up fields', () => {
    expect(asBook({ title: 'The Long Road', artist: 'Ada Wren', year: 2019 })).toEqual({ type: 'chapter', title: 'The Long Road', author: 'Ada Wren', year: 2019 })
    expect(asBook({ title: '[Singles]', artist: 'Unknown artist' })).toMatchObject({ title: '', author: '' })
  })
  it('every reason has words', () => {
    const c = cat()
    for (const item of [...c.movies, ...c.shows, ...c.albums]) expect(unsureWords(item)).toHaveLength(reasonsOf(item).length)
    expect(unsureWords({ kind: 'movie', title: 'X', unsure: ['parts'], versions: [{ parts: [1, 2, 3] }] })).toEqual(['joined from 3 files named "part 1" to "part 3"'])
    expect(unsureWords({ kind: 'movie', title: 'X', unsure: ['parts'] })).toEqual(['joined from files named as parts'])
    expect(unsureWords({ kind: 'movie', title: 'X 1080p', unsure: ['noise', 'size-only'] })).toHaveLength(2)
    expect(unsureWords({ kind: 'show', unsure: ['pack-folder'] })[0]).toMatch('folder')
    expect(unsureWords({ kind: 'album', unsure: ['long', 'singles', 'no-artist'] })).toHaveLength(3)
    expect(Object.keys(LOOK_VIEW)).toEqual(Object.keys(REASONS))
  })
})

describe('review of #37: what each answer stores', () => {
  it('no "fine as is" for an episode without a show: kept, every file would be its own show', () => {
    const c = build([entry(['Season 3/E01.mkv', 'Season 3/E02.mkv'])])
    const s = needLook(c, 'shows')[0]
    expect(s.unsure).toEqual(['unknown-show'])
    expect(asIs(s)).toBeNull()
    const kept = build([entry(['Season 3/E01.mkv', 'Season 3/E02.mkv'], { ov: { 0: { type: 'episode' }, 1: { type: 'episode' } } })])
    expect(kept.shows).toHaveLength(1)
  })
  it('the music dialog opens with the album\'s artist, name and year and stores only what was filled in', () => {
    expect(albumFields({ title: 'Salt Roads', artist: 'Ada Wren', year: 2015 })).toEqual({ type: 'track', artist: 'Ada Wren', album: 'Salt Roads', year: 2015 })
    expect(albumFields({ title: '[Singles]', artist: 'Unknown artist' })).toMatchObject({ artist: '', album: '' })
    expect(trackOverride({ artist: ' Ada Wren ', album: 'Salt Roads', year: '2015' })).toEqual({ type: 'track', artist: 'Ada Wren', album: 'Salt Roads', year: 2015 })
    expect(trackOverride({ artist: '', album: '  ', year: 'soon' })).toEqual({ type: 'track' })
    expect(trackOverride({ year: '15' })).toEqual({ type: 'track' })
    expect(trackOverride(null)).toEqual({ type: 'track' })
  })
  it('an album with no artist, given one, is filed under it and no longer doubted', () => {
    const ov = trackOverride({ artist: 'Ada Wren', album: 'Salt Roads', year: '2015' })
    const c = build([entry(['Open.mp3', 'Close.mp3'], { ov: { 0: ov, 1: ov } })])
    expect(c.albums).toHaveLength(1)
    expect(c.albums[0]).toMatchObject({ artist: 'Ada Wren', title: 'Salt Roads', year: 2015, unsure: [] })
    expect(needLook(c, 'music')).toEqual([])
  })
})
