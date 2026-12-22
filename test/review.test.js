import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import { needLook, lookLine, asIs, asBook, reasonsOf, REASONS, LOOK_VIEW } from '../js/review.js'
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
