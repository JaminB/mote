import { describe, it, expect, vi } from 'vitest'
import {
  askKey, artistKey, wantsMedia, searchUrl, artUrl, pickMovie, pickShow, pickAlbum, aboutItem, lookedPictures, lookupLists, recordOf, createMediaInfo,
  MEDIA_LIMITS, MEDIA_TEXT, STORE, KINDS, RETRY_MISS, RETRY_PART
} from '../js/mediainfo.js'
import { build, UNKNOWN_SHOW, UNKNOWN_ARTIST, VARIOUS } from '../js/catalog.js'
import { entry, GB } from './fixtures.js'
import { merge, canAct } from '../js/sources.js'
import { entryOf } from '../js/remotes.js'
import { derive } from '../js/library.js'
const MB = 1e6

// Answers shaped like Apple's search (itunes.apple.com/search), with invented titles. No network in tests.
const ART = 'https://is1-ssl.mzstatic.com/image/thumb/Video1/v4/aa/bb/cc/x/poster.jpg/100x100bb.jpg'
const LONG = 'A lighthouse keeper finds a letter in the fog and follows it out to sea.'
const film = (trackId, trackName, date, o = {}) => ({ wrapperType: 'track', kind: 'feature-movie', trackId, trackName, releaseDate: date + 'T08:00:00Z', primaryGenreName: 'Drama', longDescription: LONG, artworkUrl100: ART, ...o })
const season = (artistId, show, n, date, o = {}) => ({ wrapperType: 'collection', collectionType: 'TV Season', artistId, artistName: show, collectionId: artistId * 100 + n, collectionName: `${show}, Season ${n}`, releaseDate: date + 'T08:00:00Z', primaryGenreName: 'Mystery', longDescription: `Season ${n}. ` + LONG, artworkUrl100: ART, ...o })
const album = (collectionId, artistName, collectionName, date, o = {}) => ({ wrapperType: 'collection', collectionType: 'Album', collectionId, artistName, collectionName, releaseDate: date + 'T08:00:00Z', primaryGenreName: 'Folk', artworkUrl100: ART.replace('Video1', 'Music1'), ...o })
const answer = (...results) => ({ resultCount: results.length, results })
const BIG = ART.replace('100x100bb.jpg', '600x600bb.jpg')

describe('media info: what is asked', () => {
  it('sends a title, and an album\'s artist, to Apple and nothing else', () => {
    expect(searchUrl('movie', { title: 'First Light (Director\'s Cut)', year: 1931 })).toBe('https://itunes.apple.com/search?term=First%20Light&media=movie&entity=movie&limit=25')
    expect(searchUrl('show', { title: 'Night Harbor', year: 2019 })).toBe('https://itunes.apple.com/search?term=Night%20Harbor&media=tvShow&entity=tvSeason&limit=50')
    expect(searchUrl('album', { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019 })).toBe('https://itunes.apple.com/search?term=Ada%20Wren%20Paper%20Lanterns&media=music&entity=album&limit=25')
    expect(searchUrl('album', { title: 'Paper Lanterns' })).toContain('term=Paper%20Lanterns&')
    for (const k of KINDS) expect(searchUrl(k, { title: 'x', artist: 'y', year: 2001 })).not.toContain('2001')
  })
  it('a record answers only the question it was asked', () => {
    expect(askKey('movie', { title: 'The First Light', year: 1931 })).toBe('movie|first-light|1931')
    expect(askKey('show', { title: 'Night Harbor' })).toBe('show|night-harbor|')
    expect(askKey('album', { title: 'Paper Lanterns', artist: 'The Ada Wren Band', year: 99 })).toBe('album|ada-wren-band|paper-lanterns|')
    expect(askKey('movie', null)).toBe('movie||')
    // a subtitle is part of the question: changing only it asks again; no subtitle keeps the key it had
    expect(askKey('movie', { title: 'Salt Roads: First Journey', year: 2001 })).toBe('movie|salt-roads:first-journey|2001')
    expect(askKey('movie', { title: 'Salt Roads: Return', year: 2001 })).not.toBe(askKey('movie', { title: 'Salt Roads: First Journey', year: 2001 }))
    expect(askKey('movie', { title: 'Salt Roads - Return', year: 2001 })).toBe(askKey('movie', { title: 'Salt Roads: Return', year: 2001 }))
    expect(artistKey('Simon & Garfunkel')).toBe(artistKey('Simon and Garfunkel'))
    expect(artistKey('The Lanterns')).toBe(artistKey('Lanterns'))
    expect(artistKey('The')).toBe('the')
  })
  it('wants only what it can name and could learn something about', () => {
    expect(wantsMedia('movie', { title: 'First Light', year: 1931 })).toBe(true)
    expect(wantsMedia('movie', { title: 'First Light', th: 'own', about: { summary: 'S' } })).toBe(false)
    expect(wantsMedia('movie', { title: 'First Light', th: 'own' })).toBe(true) // the summary
    expect(wantsMedia('movie', { title: 'First Light', th: 'p', info: { th: 'p' }, about: { summary: 'S' } })).toBe(true) // its picture came from here
    expect(wantsMedia('movie', { title: '!!!' })).toBe(false)
    expect(wantsMedia('movie', null)).toBe(false)
    expect(wantsMedia('show', { title: 'Night Harbor', th: 'own' })).toBe(true)
    expect(wantsMedia('show', { title: UNKNOWN_SHOW })).toBe(false)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: 'Ada Wren' })).toBe(true)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: 'Ada Wren', th: 'own', year: 2019, genre: 'Folk' })).toBe(false)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: 'Ada Wren', th: 'own', year: 2019 })).toBe(true)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: UNKNOWN_ARTIST })).toBe(false)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: '' })).toBe(false)
    expect(wantsMedia('album', { title: 'Sea Songs', artist: VARIOUS })).toBe(false)
    expect(wantsMedia('album', { title: 'Sea Songs', artist: VARIOUS, year: 2004 })).toBe(true)
    expect(wantsMedia('other', { title: 'x' })).toBe(false)
  })
  it('takes pictures only from Apple\'s image host, at a tile\'s size', () => {
    expect(artUrl(ART)).toBe(BIG)
    for (const bad of [null, 5, 'http://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg', 'https://is1-ssl.mzstatic.com.evil.example/image/thumb/a/100x100bb.jpg',
      'https://evil.example/image/thumb/a/100x100bb.jpg', 'https://is9-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg', 'https://is1-ssl.mzstatic.com/image/thumb/a/../b/100x100bb.jpg',
      'https://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg?x=1', 'https://is1-ssl.mzstatic.com/other/a/100x100bb.jpg']) expect(artUrl(bad)).toBeUndefined()
  })
})

describe('media info: films', () => {
  it('needs the whole title and the year', () => {
    const json = answer(film(1, 'First Light', '1931-04-02'), film(2, 'First Light', '2015-01-01', { longDescription: 'Another film of that name entirely.' }), film(3, 'First Light Returns', '1933-01-01'))
    expect(pickMovie(json, { title: 'First Light', year: 1931 })).toEqual({ title: 'First Light', year: 1931, genre: 'Drama', summary: LONG, art: BIG })
    expect(pickMovie(json, { title: 'First Light', year: 2015 }).summary).toBe('Another film of that name entirely.')
    // a year either way (release dates differ by country), but only when Apple holds one film of that name
    expect(pickMovie(answer(film(1, 'First Light', '1931-04-02')), { title: 'First Light', year: 1932 }).year).toBe(1931)
    expect(pickMovie(json, { title: 'First Light', year: 1932 })).toBeNull()
    expect(pickMovie(json, { title: 'First Light', year: 1960 })).toBeNull()
    expect(pickMovie(json, { title: 'First Light Returns', year: 1931 })).toBeNull()
    expect(pickMovie(json, { title: 'Light', year: 1931 })).toBeNull()
  })
  it('without a year, only the one film of that name', () => {
    expect(pickMovie(answer(film(1, 'Salt Roads', '1950-01-01')), { title: 'Salt Roads' }).year).toBe(1950)
    expect(pickMovie(answer(film(1, 'Salt Roads', '1950-01-01'), film(2, 'Salt Roads', '1990-01-01')), { title: 'Salt Roads' })).toBeNull()
    // a near namesake ("Salt Roads: The Return") makes a bare title doubtful too
    expect(pickMovie(answer(film(1, 'Salt Roads', '1950-01-01'), film(2, 'Salt Roads: The Return', '1952-01-01')), { title: 'Salt Roads' })).toBeNull()
  })
  it('a remake a year apart: only the exact year counts', () => {
    const json = answer(film(1, 'Salt Roads', '1950-01-01', { longDescription: 'The first one, long enough to tell.' }), film(2, 'Salt Roads', '1951-01-01', { longDescription: 'The remake, long enough to tell.' }))
    expect(pickMovie(json, { title: 'Salt Roads', year: 1950 }).summary).toBe('The first one, long enough to tell.')
    expect(pickMovie(json, { title: 'Salt Roads', year: 1951 }).summary).toBe('The remake, long enough to tell.')
    expect(pickMovie(answer(film(2, 'Salt Roads', '1951-01-01'), film(3, 'Salt Roads', '1980-01-01')), { title: 'Salt Roads', year: 1950 })).toBeNull()
  })
  it('two listings of one film in the same year are one film; near years are two', () => {
    expect(pickMovie(answer(film(1, 'Salt Roads', '1950-01-01'), film(2, 'Salt Roads', '1950-06-01', { artworkUrl100: undefined })), { title: 'Salt Roads', year: 1950 })).toMatchObject({ year: 1950, art: BIG })
    expect(pickMovie(answer(film(1, 'Salt Roads', '1949-01-01'), film(2, 'Salt Roads', '1951-01-01')), { title: 'Salt Roads', year: 1950 })).toBeNull()
  })
  it('ignores what is not a film, and fields that are not what they say', () => {
    for (const j of [null, {}, { results: 'x' }, answer(null, 7, { ...film(1, 'Salt Roads', '1950-01-01'), kind: 'tv-episode' }, { ...film(2, 'Salt Roads', '1950-01-01'), wrapperType: 'collection' }, film(3, 5, '1950-01-01'))]) {
      expect(pickMovie(j, { title: 'Salt Roads', year: 1950 })).toBeNull()
    }
    const odd = pickMovie(answer(film(1, 'Salt Roads', 'soon', { primaryGenreName: 7, longDescription: 'short', artworkUrl100: 'https://evil.example/a.jpg' })), { title: 'Salt Roads' })
    expect(odd).toEqual({ title: 'Salt Roads' })
    expect(pickMovie(answer(film(1, 'Salt Roads', '0001-01-01')), { title: 'Salt Roads', year: 1950 })).toBeNull()
    const html = pickMovie(answer(film(1, 'Salt Roads', '1950-01-01', { longDescription: undefined, description: '<p>An <i>old</i> road by the sea &amp; a long walk home.</p>' })), { title: 'Salt Roads' })
    expect(html.summary).toBe('An old road by the sea & a long walk home.')
  })
})

describe('media info: shows', () => {
  it('takes the show by its whole name and the year it began', () => {
    const json = answer(season(7, 'Night Harbor', 2, '2020-03-01'), season(7, 'Night Harbor', 1, '2019-03-01'), season(8, 'Night Harbor Nights', 1, '2019-01-01'))
    expect(pickShow(json, { title: 'Night Harbor', year: 2019 })).toEqual({ title: 'Night Harbor', year: 2019, genre: 'Mystery', summary: 'Season 1. ' + LONG, art: BIG })
    expect(pickShow(json, { title: 'Night Harbor' }).year).toBe(2019) // one show of that name: no year needed
    expect(pickShow(json, { title: 'Night Harbor', year: 2005 })).toBeNull()
    expect(pickShow(json, { title: 'Harbor', year: 2019 })).toBeNull()
  })
  it('without a year, a near namesake makes the bare name doubtful', () => {
    const json = answer(season(1, 'Star Atlas', 1, '1980-09-28'), season(2, 'Star Atlas: A New Voyage', 1, '2014-03-09'))
    expect(pickShow(json, { title: 'Star Atlas' })).toBeNull()
    expect(pickShow(json, { title: 'Star Atlas', year: 1980 })).toMatchObject({ year: 1980 })
    expect(pickShow(answer(season(1, 'Star Atlas', 1, '1980-09-28')), { title: 'Star Atlas' })).toMatchObject({ year: 1980 })
  })
  it('an original and its remake: only the year tells them apart', () => {
    const json = answer(season(1, 'Night Harbor (Original)', 1, '1959-10-02'), season(1, 'Night Harbor (Original)', 2, '1960-10-02'), season(2, 'Night Harbor', 1, '2019-04-01'))
    expect(pickShow(json, { title: 'Night Harbor' })).toBeNull()
    expect(pickShow(json, { title: 'Night Harbor', year: 1959 })).toMatchObject({ title: 'Night Harbor (Original)', year: 1959 })
    expect(pickShow(json, { title: 'Night Harbor', year: 2019 })).toMatchObject({ title: 'Night Harbor', year: 2019 })
  })
  it('reads the show from a season\'s name when the artist is someone else', () => {
    const json = answer(season(3, 'A Studio', 1, '2001-01-01', { collectionName: 'Glass Hours, Season 1' }))
    expect(pickShow(json, { title: 'Glass Hours' })).toMatchObject({ title: 'A Studio', year: 2001 })
    expect(pickShow(answer(season(3, 'Glass Hours', 1, 'later', { collectionName: 'Glass Hours: Specials' })), { title: 'Glass Hours' })).toMatchObject({ title: 'Glass Hours' })
    expect(pickShow(answer(season(3, 'Glass Hours', 1, 'later', { collectionName: 'Glass Hours: Specials' })), { title: 'Glass Hours', year: 2001 })).toBeNull()
    expect(pickShow(answer({ ...season(3, 'Glass Hours', 1, '2001-01-01'), artistId: 'x' }, { ...season(4, 'Glass Hours', 1, '2001-01-01'), collectionType: 'Album' }), { title: 'Glass Hours' })).toBeNull()
  })
})

describe('media info: albums', () => {
  it('needs the same title by the same artist', () => {
    const json = answer(album(1, 'Ada Wren', 'Paper Lanterns', '2019-05-01'), album(2, 'Ada Wren', 'Salt Roads', '2015-01-01'), album(3, 'Someone Else', 'Paper Lanterns', '2019-05-01'))
    expect(pickAlbum(json, { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019 })).toEqual({ title: 'Paper Lanterns', year: 2019, genre: 'Folk', art: BIG.replace('Video1', 'Music1') })
    expect(pickAlbum(json, { title: 'Paper Lanterns', artist: 'Ada Wren' })).toMatchObject({ year: 2019 })
    expect(pickAlbum(json, { title: 'Paper Lanterns', artist: 'Ada Wrenn' })).toBeNull()
    expect(pickAlbum(json, { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2009 })).toBeNull()
    expect(pickAlbum(json, { title: 'Paper Lanterns', artist: '' })).toBeNull()
    expect(pickAlbum(answer(album(1, 'The Lanterns', 'Salt', '2001-01-01')), { title: 'Salt', artist: 'Lanterns' })).toMatchObject({ title: 'Salt' })
  })
  it('editions: the plain name first; without a year and without one, none', () => {
    const plain = album(1, 'Ada Wren', 'Paper Lanterns', '2019-05-01')
    const deluxe = album(2, 'Ada Wren', 'Paper Lanterns (Deluxe Edition)', '2020-05-01')
    const remaster = album(3, 'Ada Wren', 'Paper Lanterns (Remastered)', '2021-05-01')
    expect(pickAlbum(answer(deluxe, plain), { title: 'Paper Lanterns', artist: 'Ada Wren' }).title).toBe('Paper Lanterns')
    expect(pickAlbum(answer(deluxe, remaster), { title: 'Paper Lanterns', artist: 'Ada Wren' })).toBeNull()
    expect(pickAlbum(answer(deluxe, remaster), { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2020 }).title).toBe('Paper Lanterns (Deluxe Edition)')
    expect(pickAlbum(answer(plain, { ...plain, collectionId: 9 }), { title: 'Paper Lanterns', artist: 'Ada Wren' })).toBeNull()
  })
  it('a single or an EP is never a whole album; for a short item, only when no album matches', () => {
    const single = album(4, 'Ada Wren', 'Harbor - Single', '2018-01-01')
    const lp = album(5, 'Ada Wren', 'Harbor', '2018-06-01')
    expect(pickAlbum(answer(single), { title: 'Harbor', artist: 'Ada Wren', year: 2018 })).toBeNull()
    expect(pickAlbum(answer(single), { title: 'Harbor', artist: 'Ada Wren', year: 2018, tracks: 12 })).toBeNull()
    expect(pickAlbum(answer(single), { title: 'Harbor', artist: 'Ada Wren', tracks: 1 }).title).toBe('Harbor')
    // Apple's order puts the single first: the album still wins
    expect(pickAlbum(answer(single, lp), { title: 'Harbor', artist: 'Ada Wren', year: 2018, tracks: 10 })).toMatchObject({ title: 'Harbor', year: 2018 })
    expect(pickAlbum(answer(single, lp), { title: 'Harbor', artist: 'Ada Wren', year: 2018, tracks: 2 })).toMatchObject({ year: 2018 })
    expect(pickAlbum(answer({ ...single, releaseDate: '2018-01-01T08:00:00Z' }, { ...lp, releaseDate: '2018-02-01T08:00:00Z' }), { title: 'Harbor', artist: 'Ada Wren', year: 2018, tracks: 2 })).toMatchObject({ year: 2018 })
  })
  it('editions only: live, remixes, acoustic and instrumental takes are other recordings', () => {
    const take = (id, name) => album(id, 'Ada Wren', name, '2019-05-01')
    const q = { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019 }
    for (const name of ['Paper Lanterns (Live)', 'Paper Lanterns (Club Remix) - Single', 'Paper Lanterns (Acoustic)', 'Paper Lanterns (Instrumental)', 'Paper Lanterns (Live at the Harbor) [Deluxe]', 'Paper Lanterns (feat. Someone)']) {
      expect(pickAlbum(answer(take(1, name)), q)).toBeNull()
    }
    for (const name of ['Paper Lanterns (Deluxe)', 'Paper Lanterns (2019 Remaster)', 'Paper Lanterns [Expanded Edition]', 'Paper Lanterns (10th Anniversary Edition)', "Paper Lanterns (Collector's Edition)"]) {
      expect(pickAlbum(answer(take(1, name)), q)?.title).toBe(name)
    }
    expect(pickAlbum(answer(take(1, 'Paper Lanterns (Live)'), take(2, 'Paper Lanterns (Deluxe)')), q).title).toBe('Paper Lanterns (Deluxe)')
    expect(pickAlbum(answer(take(1, 'Paper Lanterns (Live)')), { ...q, title: 'Paper Lanterns (Live)' }).title).toBe('Paper Lanterns (Live)')
  })
  it('a compilation needs its year', () => {
    const json = answer(album(1, VARIOUS, 'Sea Songs', '2004-01-01'))
    expect(pickAlbum(json, { title: 'Sea Songs', artist: VARIOUS })).toBeNull()
    expect(pickAlbum(json, { title: 'Sea Songs', artist: VARIOUS, year: 2004 })).toMatchObject({ year: 2004 })
    expect(pickAlbum(answer({ ...album(1, 'Ada Wren', 'Sea Songs', '2004-01-01'), collectionType: 'Compilation' }), { title: 'Sea Songs', artist: 'Ada Wren' })).toBeNull()
  })
})

describe('media info: on the page', () => {
  it('adds what the files did not say', () => {
    const info = { year: 1931, genre: 'Drama', summary: LONG, th: 'p' }
    expect(aboutItem('movie', { title: 'x' })).toBeNull()
    expect(aboutItem('movie', { year: 1931, info })).toEqual({ line: 'Drama', summary: LONG, credit: true })
    expect(aboutItem('movie', { info, about: { genres: ['Drama'], summary: 'own' } })).toEqual({ line: '1931', summary: '', credit: true })
    expect(aboutItem('movie', { year: 1931, info: { th: 'p' }, th: 'p' })).toEqual({ line: '', summary: '', credit: true })
    expect(aboutItem('movie', { year: 1931, info: { th: 'p' }, th: 'own' })).toEqual({ line: '', summary: '', credit: false })
    expect(aboutItem('show', { info })).toEqual({ line: '1931', summary: LONG, credit: true })
    expect(aboutItem('album', { year: 2019, genre: 'Rock', info })).toMatchObject({ line: '' })
    expect(aboutItem('album', { year: 2019, info })).toMatchObject({ line: 'Drama' })
  })
  it('knows which pictures came from a lookup', () => {
    const cat = { movies: [{ th: 'a', info: { th: 'a' } }, { th: 'own', info: { th: 'b' } }], shows: [{ th: 'c' }], albums: [{ th: 'd', info: { th: 'd' } }] }
    expect([...lookedPictures(cat)]).toEqual(['a', 'd'])
    expect(lookedPictures(null).size).toBe(0)
  })
  it('the visible line says what is sent and where', () => {
    expect(MEDIA_TEXT.on).toMatch(/Apple/)
    expect(MEDIA_TEXT.on).toMatch(/title/)
    expect(STORE).toBe('info')
  })
})

describe('media info: stored records', () => {
  const good = { v: 1, at: 5, k: 'movie|x|', title: 'T', year: 1931, genre: 'Drama', summary: 'S', th: 'data:image/jpeg;base64,AAAA', from: 'apple' }
  it('are checked again on the way out', () => {
    expect(recordOf(good)).toEqual(good)
    expect(recordOf({ ...good, part: 1 })).toEqual({ ...good, part: 1 })
    expect(recordOf({ v: 1, at: 5, k: 'movie|x|', miss: 1, title: 'x' })).toEqual({ v: 1, at: 5, k: 'movie|x|', miss: 1 })
    expect(recordOf({ ...good, title: ' ', year: 1, genre: 5, summary: 7, th: 'data:image/png;base64,AAAA', extra: 'x' })).toEqual({ v: 1, at: 5, k: 'movie|x|', from: 'apple' })
    expect(recordOf({ ...good, th: 'javascript:alert(1)' }).th).toBeUndefined()
    expect(recordOf({ ...good, art: BIG }).art).toBe(BIG)
    expect(recordOf({ ...good, art: 'https://evil.example/image/thumb/a/600x600bb.jpg' }).art).toBeUndefined()
    expect(recordOf({ ...good, th: 'data:image/jpeg;base64,' + 'A'.repeat(MEDIA_LIMITS.art) }).th).toBeUndefined()
    expect(recordOf({ ...good, summary: 'x'.repeat(5000) }).summary).toHaveLength(2000)
    for (const bad of [null, 'x', { ...good, v: 2 }, { ...good, at: 'x' }, { ...good, k: '' }, { ...good, k: 5 }, { ...good, k: 'x'.repeat(401) }, { ...good, from: 'openlibrary' }]) expect(recordOf(bad)).toBeNull()
  })
})

describe('media info: looking up', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const ok = json => ({ status: 200, json })
  const movie = (id, o = {}) => ({ id, title: 'First Light', year: 1931, ...o })
  const apple = (json = answer(film(1, 'First Light', '1931-04-02'))) => vi.fn(async () => ok(json))
  const make = o => createMediaInfo({ sleep: async () => {}, now: () => 1e12, ...o })
  const PIC = 'data:image/jpeg;base64,AAAA'

  it('finds a film once, keeps it, and says so', async () => {
    const get = apple(); const store = memory(); const onChange = vi.fn(); const art = vi.fn(async () => PIC)
    const mi = make({ get, store, onChange, art })
    await mi.want('movie', [movie('first-light~1931')])
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe(searchUrl('movie', { title: 'First Light' }))
    expect(art).toHaveBeenCalledWith(BIG)
    expect(onChange).toHaveBeenCalledWith('movie', 'first-light~1931')
    const rec = mi.get('movie', movie('first-light~1931'))
    expect(rec).toMatchObject({ k: 'movie|first-light|1931', title: 'First Light', year: 1931, summary: LONG, th: PIC, from: 'apple' })
    expect(store.m.get('movie:first-light~1931')).toEqual(rec)
    await mi.want('movie', [movie('first-light~1931')])
    expect(get).toHaveBeenCalledTimes(1)
    // a later visit reads it back and asks nothing
    const again = make({ get: apple(), store })
    await again.load()
    expect(again.get('movie', movie('first-light~1931'))).toEqual(rec)
    expect(again.get('movie', null)).toBeNull()
  })
  it('a record of another question is not this item\'s', async () => {
    const mi = make({ get: apple(), art: async () => PIC })
    await mi.want('movie', [movie('m')])
    expect(mi.get('movie', movie('m'))).not.toBeNull()
    expect(mi.get('movie', movie('m', { title: 'Other Light' }))).toBeNull()
    expect(mi.get('show', movie('m'))).toBeNull()
  })
  it('asks for a picture only for an item without its own', async () => {
    const art = vi.fn(async () => PIC)
    const mi = make({ get: apple(), art })
    await mi.want('movie', [movie('m', { th: 'own' })])
    expect(art).not.toHaveBeenCalled()
    expect(mi.get('movie', movie('m')).th).toBeUndefined()
  })
  it('a picture that did not arrive: only the picture is asked for again, a day later', async () => {
    let t = 1e12; let fail = true
    const art = vi.fn(async () => { if (fail) throw new Error('down'); return PIC })
    const get = apple(); const store = memory()
    const visit = () => createMediaInfo({ get, art, store, sleep: async () => {}, now: () => t })
    const mi = visit()
    await mi.want('movie', [movie('m')])
    expect(mi.get('movie', movie('m'))).toMatchObject({ part: 1, summary: LONG, art: BIG })
    expect(mi.get('movie', movie('m')).th).toBeUndefined()
    await mi.want('movie', [movie('m')]) // not again this visit
    expect([get.mock.calls.length, art.mock.calls.length]).toEqual([1, 1])
    // the next visit, the same day: nothing
    const same = visit(); await same.load(); await same.want('movie', [movie('m')])
    expect([get.mock.calls.length, art.mock.calls.length]).toEqual([1, 1])
    // a day later the picture alone is asked for; the search is not repeated
    t += RETRY_PART + 1; fail = false
    const later = visit(); await later.load(); await later.want('movie', [movie('m')])
    expect([get.mock.calls.length, art.mock.calls.length]).toEqual([1, 2])
    expect(art).toHaveBeenLastCalledWith(BIG)
    const rec = later.get('movie', movie('m'))
    expect(rec).toMatchObject({ th: PIC, summary: LONG, year: 1931, at: t })
    expect(rec.part).toBeUndefined()
    expect(store.m.get('movie:m')).toEqual(rec)
  })
  it('a picture that could not be drawn (null) counts as missing: only it is asked for again', async () => {
    const art = vi.fn(async () => null)
    const mi = make({ get: apple(), art })
    await mi.want('movie', [movie('m')])
    expect(mi.get('movie', movie('m'))).toMatchObject({ part: 1, summary: LONG, art: BIG })
    expect(mi.get('movie', movie('m')).th).toBeUndefined()
  })
  it('a picture that fails again keeps the one it had', async () => {
    const t = 1e12
    const art = vi.fn(async () => { throw new Error('down') })
    const store = memory([['movie:m', { v: 1, at: t - RETRY_PART * 2, k: 'movie|first-light|1931', summary: LONG, art: BIG, th: PIC, from: 'apple', part: 1 }]])
    const mi = createMediaInfo({ get: apple(), art, store, sleep: async () => {}, now: () => t })
    await mi.load(); await mi.want('movie', [movie('m')])
    expect(art).toHaveBeenCalledTimes(1)
    expect(mi.get('movie', movie('m'))).toMatchObject({ part: 1, th: PIC, summary: LONG, at: t })
  })
  it('a search asked again that finds nothing does not wipe what was found', async () => {
    const t = 1e12
    const get = vi.fn(async () => ok(answer()))
    // a part record without a picture address has to search again
    const store = memory([['movie:m', { v: 1, at: t - RETRY_PART * 2, k: 'movie|first-light|1931', summary: LONG, genre: 'Drama', year: 1931, from: 'apple', part: 1 }]])
    const mi = createMediaInfo({ get, store, sleep: async () => {}, now: () => t })
    await mi.load(); await mi.want('movie', [movie('m')])
    expect(get).toHaveBeenCalledTimes(1)
    expect(mi.get('movie', movie('m'))).toMatchObject({ summary: LONG, genre: 'Drama', year: 1931, at: t, part: 1 })
    expect(store.m.get('movie:m').miss).toBeUndefined()
    // a record for another question is not kept over a miss
    const other = memory([['movie:m', { v: 1, at: t - RETRY_PART * 2, k: 'movie|other|1931', summary: LONG, from: 'apple', part: 1 }]])
    const mi2 = createMediaInfo({ get, store: other, sleep: async () => {}, now: () => t })
    await mi2.load(); await mi2.want('movie', [movie('m')])
    expect(other.m.get('movie:m')).toEqual({ v: 1, at: t, k: 'movie|first-light|1931', miss: 1 })
  })
  it('back online, the queue carries on from where it stopped', async () => {
    let online = false
    const get = apple()
    const mi = make({ get, enabled: () => online })
    await mi.want('movie', [movie('a')])
    expect(get).not.toHaveBeenCalled()
    expect(mi.size).toBe(1)
    online = true
    await mi.resume()
    expect(get).toHaveBeenCalledTimes(1)
    expect(mi.size).toBe(0)
  })
  it('nobody knew it: not shown, asked again after a month', async () => {
    let t = 1e12
    const get = vi.fn(async () => ok(answer()))
    const onChange = vi.fn()
    const mi = createMediaInfo({ get, onChange, sleep: async () => {}, now: () => t })
    await mi.want('show', [{ id: 's', title: 'Night Harbor' }])
    expect(mi.get('show', { id: 's', title: 'Night Harbor' })).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    const mi2 = createMediaInfo({ get, sleep: async () => {}, now: () => t, store: memory([['show:s', { v: 1, at: t, k: 'show|night-harbor|', miss: 1 }]]) })
    await mi2.load()
    await mi2.want('show', [{ id: 's', title: 'Night Harbor' }])
    expect(get).toHaveBeenCalledTimes(1)
    t += RETRY_MISS + 1
    await mi2.want('show', [{ id: 's', title: 'Night Harbor' }])
    expect(get).toHaveBeenCalledTimes(2)
  })
  it('turned off: asks nothing more, from that moment', async () => {
    let on = true
    const get = vi.fn(async () => { on = false; return ok(answer(film(1, 'First Light', '1931-04-02'))) })
    const art = vi.fn(async () => PIC)
    const mi = make({ get, art, enabled: () => on })
    await mi.want('movie', [movie('a'), movie('b', { title: 'Second Light' })])
    expect(get).toHaveBeenCalledTimes(1)
    expect(art).not.toHaveBeenCalled() // the picture was the next request
    expect(mi.size).toBe(2)
    mi.stop()
    expect(mi.size).toBe(0)
    on = false
    await mi.want('movie', [movie('c')])
    expect(get).toHaveBeenCalledTimes(1)
  })
  it('a busy site is waited for, a broken one left for the visit after a few failures', async () => {
    const sleep = vi.fn(async () => {})
    let n = 0
    const busy = vi.fn(async () => (++n === 1 ? { status: 429, json: null } : ok(answer(film(1, 'First Light', '1931-04-02')))))
    const mi = make({ get: busy, sleep })
    await mi.want('movie', [movie('a')])
    expect(sleep).toHaveBeenCalledWith(MEDIA_LIMITS.busyMs)
    expect(mi.get('movie', movie('a'))).not.toBeNull()

    const broken = vi.fn(async () => ({ status: 500, json: null }))
    const items = ['a', 'b', 'c', 'd', 'e'].map(id => movie(id, { title: 'Film ' + id }))
    const mi2 = make({ get: broken })
    await mi2.want('movie', items)
    expect(broken).toHaveBeenCalledTimes(MEDIA_LIMITS.failures)
    await mi2.want('movie', items.slice(0, 1)) // tried this visit
    expect(broken).toHaveBeenCalledTimes(MEDIA_LIMITS.failures)

    const gone = vi.fn(async () => ({ status: 404, json: null }))
    const mi3 = make({ get: gone })
    await mi3.want('movie', [movie('a')])
    expect(mi3.get('movie', movie('a'))).toBeNull()
  })
  it('at most so many a visit; the one on screen first', async () => {
    const get = vi.fn(async () => ok(answer()))
    const mi = make({ get, limits: { ...MEDIA_LIMITS, perVisit: 2 } })
    const items = ['a', 'b', 'c'].map(id => movie(id, { title: 'Film ' + id }))
    expect(mi.first('movie', 'c')).toBe(false)
    const p = mi.want('movie', items)
    expect(mi.first('movie', 'c')).toBe(true)
    await p
    expect(get).toHaveBeenCalledTimes(2)
    expect(get.mock.calls.map(c => c[0].match(/Film%20(\w)/)[1])).toEqual(['a', 'c'])
    await mi.want('nothing', items)
  })
  it('stores nothing it cannot, and forgets what left the library a while ago', async () => {
    let t = 1e12
    const full = { ...memory(), put: async () => { throw new Error('full') } }
    const mi = createMediaInfo({ get: apple(), store: full, sleep: async () => {}, now: () => t })
    await mi.want('movie', [movie('a')])
    expect(mi.get('movie', movie('a'))).not.toBeNull() // known for this visit
    const store = memory([['movie:a', { v: 1, at: t, k: 'movie|first-light|1931', from: 'apple' }], ['show:b', { v: 1, at: t, k: 'show|b|', from: 'apple' }], ['books-x', { v: 1 }], ['movie:junk', 'x'], [5, {}]])
    const mi2 = createMediaInfo({ get: apple(), store, sleep: async () => {}, now: () => t })
    await mi2.load()
    expect(mi2.get('movie', movie('a'))).not.toBeNull()
    await mi2.prune(new Set(['movie:a']))
    expect(store.m.has('show:b')).toBe(true) // not long enough ago
    t += 8 * 86400e3
    await mi2.prune(new Set(['movie:a']))
    expect(store.m.has('show:b')).toBe(false)
    expect(store.m.has('movie:a')).toBe(true)
    const bad = createMediaInfo({ store: { keys: async () => { throw new Error('x') } } })
    await bad.load()
    const del = createMediaInfo({ get: apple(), now: () => t, sleep: async () => {}, store: { ...memory(), del: async () => { throw new Error('x') } } })
    await del.want('movie', [movie('z')])
    t += 30 * 86400e3
    await del.prune(new Set())
  })
  it('uses a real clock by default', async () => {
    const mi = createMediaInfo({ get: vi.fn(async () => ok(answer())), limits: { ...MEDIA_LIMITS, gapMs: 1 } })
    await mi.want('movie', [movie('a', { title: 'One' }), movie('b', { title: 'Two' })])
    expect(createMediaInfo().size).toBe(0)
  })
})

describe('media info: in the catalog', () => {
  const pic = 'data:image/jpeg;base64,AAAA'
  it('a looked-up picture only where neither the files nor the torrent have one', () => {
    const lanterns = entry([['Ada Wren - Paper Lanterns/01 - Harbor.mp3', 8 * MB], ['Ada Wren - Paper Lanterns/02 - Fog.mp3', 8 * MB]])
    const films = entry([['First Light (1931)/First Light (1931).mkv', 2 * GB], ['Salt Roads (1950)/Salt Roads (1950).mkv', 2 * GB]])
    films.files[1].th = 'own'
    const show = entry([['Night Harbor/Season 1/Night Harbor - S01E01.mkv', GB]], { th: 'torrent' })
    const seen = []
    const cat = build([lanterns, films, show], { media: (kind, item) => { seen.push(kind + ':' + item.id); return { th: pic, summary: LONG } } })
    expect(seen.sort()).toEqual(['album:ada-wren~paper-lanterns', 'movie:first-light~1931', 'movie:salt-roads~1950', 'show:night-harbor'])
    const al = cat.albums[0]
    expect(al.info).toMatchObject({ summary: LONG })
    expect(al.th).toBe(pic)
    expect(cat.artists[0].th).toBe(pic)
    expect(cat.movies.find(m => m.title === 'First Light').th).toBe(pic)
    expect(cat.movies.find(m => m.title === 'Salt Roads').th).toBe('own')
    expect(cat.collections[0].th).toBe('own')
    expect(cat.shows[0].th).toBe('torrent')
    expect([...lookedPictures(cat)]).toEqual([pic])
  })
  it('without lookups, nothing changes', () => {
    const e = entry([['First Light (1931).mkv', 2 * GB]])
    expect(build([e]).movies[0].info).toBeUndefined()
    expect(build([e], { media: () => null }).movies[0].info).toBeUndefined()
  })
})

describe('media info: only the library\'s own items are asked about (other bridges merged in)', () => {
  // a remote list as app.js keeps it: checked, made library-shaped, derived with the library's own code
  const remoteEntry = t => { const x = entryOf(t); derive(x); return x }
  const local = [
    entry([['First Light (1931) 720p.mkv', 2 * GB]]),
    entry([['Night Harbor/Season 1/Night Harbor - S01E01.mkv', GB]]),
    entry(['Ada Wren - Paper Lanterns (2019)/01 - Open.mp3'], { n: 'Ada Wren - Paper Lanterns (2019)' })
  ]
  const theirs = [
    remoteEntry({ infoHash: 'c'.repeat(40), name: 'Salt Roads', files: [{ path: 'Salt Roads (1952) 1080p.mkv', length: 4 * GB }] }),
    remoteEntry({ infoHash: 'd'.repeat(40), name: 'First Light', files: [{ path: 'First Light (1931) 1080p.mkv', length: 6 * GB }] }),
    remoteEntry({ infoHash: 'e'.repeat(40), name: 'Fog Bell', files: [{ path: 'Fog Bell/Season 1/Fog Bell - S01E01.mkv', length: GB }] }),
    remoteEntry({ infoHash: 'f'.repeat(40), name: 'Glass Hours - Morning (2015)', files: [{ path: 'Glass Hours - Morning (2015)/01 - Dawn.mp3', length: 8 * MB }] })
  ]
  const m = merge({ local, remotes: [{ id: 'r1', name: 'desk' }], listings: new Map([['r1', { entries: theirs }]]), status: new Map([['r1', 'online']]) })
  const shown = build(m.entries, { prefer: r => canAct(m.origin, r.h) })
  const held = new Set(local.map(e => e.h))
  const has = hh => held.has(hh)
  const titles = l => Object.fromEntries(Object.entries(l).map(([k, xs]) => [k, xs.map(x => x.title).sort()]))

  it('a merged catalog shows the remote-only items, the lookup lists leave them out', () => {
    expect(shown.movies.map(x => x.title).sort()).toEqual(['First Light', 'Salt Roads'])
    expect(shown.shows).toHaveLength(2)
    expect(shown.albums).toHaveLength(2)
    expect(titles(lookupLists(shown, has))).toEqual({ movie: ['First Light'], show: ['Night Harbor'], album: ['Paper Lanterns'] })
  })
  it('an item held here and elsewhere is asked about once, as the library\'s', () => {
    const film = lookupLists(shown, has).movie[0]
    expect(film.versions).toHaveLength(2)
    expect(film.versions[0].parts[0].h).toBe(local[0].h)
  })
  it('the library\'s own catalog passes whole; nothing held, nothing asked', () => {
    const own = build(local)
    expect(titles(lookupLists(own, has))).toEqual(titles({ movie: own.movies, show: own.shows, album: own.albums }))
    expect(lookupLists(shown, () => false)).toEqual({ movie: [], show: [], album: [] })
    expect(lookupLists(null, has)).toEqual({ movie: [], show: [], album: [] })
  })
  it('the queue built from those lists never asks a remote-only title', async () => {
    const asked = []
    const mi = createMediaInfo({ get: async url => { asked.push(decodeURIComponent(new URL(url).searchParams.get('term'))); return { status: 200, json: { resultCount: 0, results: [] } } }, sleep: async () => {} })
    const lists = lookupLists(shown, has)
    await Promise.all(Object.entries(lists).map(([k, xs]) => mi.want(k, xs)))
    expect(asked.length).toBeGreaterThan(0)
    for (const t of ['Salt Roads', 'Fog Bell', 'Morning', 'Glass Hours']) expect(asked.some(q => q.includes(t))).toBe(false)
  })
})
