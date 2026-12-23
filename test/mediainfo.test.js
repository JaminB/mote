import { describe, it, expect, vi } from 'vitest'
import {
  askKey, artistKey, wantsMedia, searchUrl, cinemetaUrl, tvmazeUrl, artUrl, tvmazeArtUrl, posterUrl, plainSummary, pickCinemeta, pickTvmaze, pickAlbum,
  aboutItem, lookedPictures, lookupLists, recordOf, createMediaInfo, mediaFit, mediaParts, shownInfo, posterBackground, needsPicture, askable, sameRecording, MEDIA_LIMITS, MEDIA_TEXT, STORE, RETRY_MISS, RETRY_PART,
  cinemetaMetaUrl, tvmazeShowUrl, appleLookupUrl, readCinemetaMeta, readTvmazeShow, readAlbum, listCinemeta, listTvmaze, listAlbums, candPicture
} from '../js/mediainfo.js'
import { build, pictureOf, deckPicture, dockPicture, lookedPicture, UNKNOWN_SHOW, UNKNOWN_ARTIST, VARIOUS } from '../js/catalog.js'
import { entry, GB } from './fixtures.js'
import { merge, canAct } from '../js/sources.js'
import { entryOf } from '../js/remotes.js'
import { derive } from '../js/library.js'
const MB = 1e6

// Answers shaped like Cinemeta's, TVmaze's and Apple's searches, with invented titles. No network in tests.
const ART = 'https://is1-ssl.mzstatic.com/image/thumb/Music1/v4/aa/bb/cc/x/cover.jpg/100x100bb.jpg'
const LONG = 'A lighthouse keeper finds a letter in the fog and follows it out to sea.'
const album = (collectionId, artistName, collectionName, date, o = {}) => ({ wrapperType: 'collection', collectionType: 'Album', collectionId, artistName, collectionName, releaseDate: date + 'T08:00:00Z', primaryGenreName: 'Folk', artworkUrl100: ART, ...o })
const answer = (...results) => ({ resultCount: results.length, results })
const BIG = ART.replace('100x100bb.jpg', '600x600bb.jpg')
// Cinemeta: { metas: [{ id: 'tt…', type, name, releaseInfo, poster }] }
const POSTER = id => `https://images.metahub.space/poster/medium/${id}/img`
const meta = (id, name, releaseInfo, o = {}) => ({ id, imdb_id: id, type: 'movie', name, releaseInfo, poster: `https://images.metahub.space/poster/small/${id}/img`, background: `https://images.metahub.space/background/medium/${id}/img`, ...o })
const series = (id, name, releaseInfo, o = {}) => meta(id, name, releaseInfo, { type: 'series', ...o })
const metas = (...m) => ({ metas: m })
// TVmaze: [{ score, show: { id, name, premiered, genres, summary, image } }]
const TVM = 'https://static.tvmaze.com/uploads/images/medium_portrait/12/3456.jpg'
const tvshow = (id, name, premiered, o = {}) => ({ score: 0.9, show: { id, name, premiered, genres: ['Drama', 'Mystery'], summary: `<p>${LONG}</p>`, image: { medium: TVM, original: TVM.replace('medium_portrait', 'original_untouched') }, ...o } })

describe('media info: what is asked', () => {
  it('sends a title, and an album\'s artist, and nothing else', () => {
    expect(cinemetaUrl('movie', { title: 'First Light (Director\'s Cut)', year: 1931 })).toBe('https://v3-cinemeta.strem.io/catalog/movie/top/search=First%20Light.json')
    expect(cinemetaUrl('show', { title: 'Night Harbor', year: 2019 })).toBe('https://v3-cinemeta.strem.io/catalog/series/top/search=Night%20Harbor.json')
    expect(tvmazeUrl({ title: 'Night Harbor', year: 2019 })).toBe('https://api.tvmaze.com/search/shows?q=Night%20Harbor')
    expect(searchUrl('album', { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019 })).toBe('https://itunes.apple.com/search?term=Ada%20Wren%20Paper%20Lanterns&media=music&entity=album&limit=25')
    expect(searchUrl('album', { title: 'Paper Lanterns' })).toContain('term=Paper%20Lanterns&')
    // a title cannot leave its place in the address
    expect(cinemetaUrl('movie', { title: 'A/B?c=#d' })).toBe('https://v3-cinemeta.strem.io/catalog/movie/top/search=A%2FB%3Fc%3D%23d.json')
    expect(tvmazeUrl({ title: 'A&q=b' })).toBe('https://api.tvmaze.com/search/shows?q=A%26q%3Db')
    for (const u of [searchUrl('album', { title: 'x', artist: 'y', year: 2001 }), cinemetaUrl('movie', { title: 'x', year: 2001 }), cinemetaUrl('show', { title: 'x', year: 2001 }), tvmazeUrl({ title: 'x', year: 2001 })]) expect(u).not.toContain('2001')
  })
  it('a record answers only the question it was asked', () => {
    expect(askKey('movie', { title: 'The First Light', year: 1931 })).toBe('movie.2|first-light|1931')
    expect(askKey('show', { title: 'Night Harbor' })).toBe('show.2|night-harbor|')
    expect(askKey('album', { title: 'Paper Lanterns', artist: 'The Ada Wren Band', year: 99 })).toBe('album|ada-wren-band|paper-lanterns|')
    expect(askKey('movie', null)).toBe('movie.2||')
    // a subtitle is part of the question: changing only it asks again; no subtitle keeps the key it had
    expect(askKey('movie', { title: 'Salt Roads: First Journey', year: 2001 })).toBe('movie.2|salt-roads:first-journey|2001')
    expect(askKey('movie', { title: 'Salt Roads: Return', year: 2001 })).not.toBe(askKey('movie', { title: 'Salt Roads: First Journey', year: 2001 }))
    expect(askKey('movie', { title: 'Salt Roads - Return', year: 2001 })).toBe(askKey('movie', { title: 'Salt Roads: Return', year: 2001 }))
    expect(artistKey('Simon & Garfunkel')).toBe(artistKey('Simon and Garfunkel'))
    expect(artistKey('The Lanterns')).toBe(artistKey('Lanterns'))
    expect(artistKey('The')).toBe('the')
  })
  it('wants only what it can name and could learn something about', () => {
    expect(wantsMedia('movie', { title: 'First Light', year: 1931 })).toBe(true)
    // a film's own picture (often a frame) gives way to a poster: every film is asked about once
    expect(wantsMedia('movie', { title: 'First Light', th: 'own', about: { summary: 'S' } })).toBe(true)
    expect(wantsMedia('movie', { title: '!!!' })).toBe(false)
    expect(wantsMedia('movie', null)).toBe(false)
    expect(wantsMedia('show', { title: 'Night Harbor', th: 'own' })).toBe(true)
    expect(wantsMedia('show', { title: UNKNOWN_SHOW })).toBe(false)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: 'Ada Wren' })).toBe(true)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: 'Ada Wren', th: 'own', year: 2019, genre: 'Folk' })).toBe(false)
    expect(wantsMedia('album', { title: 'Paper Lanterns', artist: 'Ada Wren', th: 'p', info: { th: 'p' }, year: 2019, genre: 'Folk' })).toBe(true) // its picture came from here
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
  it('takes TVmaze\'s pictures only from its image host, portrait, at a tile\'s size', () => {
    expect(tvmazeArtUrl(TVM)).toBe(TVM)
    expect(tvmazeArtUrl(TVM.replace('medium_portrait', 'original_untouched'))).toBe(TVM)
    expect(tvmazeArtUrl('https://static.tvmaze.com/uploads/images/original_untouched/1/2.png')).toBe('https://static.tvmaze.com/uploads/images/medium_portrait/1/2.png')
    for (const bad of [null, 7, TVM.replace('https:', 'http:'), TVM.replace('static.tvmaze.com', 'static.tvmaze.com.evil.example'), TVM.replace('static.', 'evil.'),
      TVM + '?x=1', TVM + '#x', TVM.replace('/12/', '/../'), TVM.replace('/12/', '/1/2/'), TVM.replace('medium_portrait', 'medium_landscape'), TVM.replace('.jpg', '.svg'),
      TVM.replace('/uploads/images/', '/other/'), 'https://user@static.tvmaze.com/uploads/images/medium_portrait/12/3456.jpg', 'https://static.tvmaze.com:8443/uploads/images/medium_portrait/12/3456.jpg']) expect(tvmazeArtUrl(bad)).toBeUndefined()
  })
  it('keeps a Cinemeta poster\'s address only on exactly its host, path and an IMDb id', () => {
    for (const size of ['small', 'medium', 'large']) expect(posterUrl(`https://images.metahub.space/poster/${size}/tt0012345/img`)).toBe(POSTER('tt0012345'))
    for (const bad of [null, {}, 'http://images.metahub.space/poster/small/tt0012345/img', 'https://images.metahub.space.evil.example/poster/small/tt0012345/img',
      'https://evil.example/poster/small/tt0012345/img', 'https://images.metahub.space/poster/small/tt0012345/img?x=1', 'https://images.metahub.space/poster/small/tt0012345/img#x',
      'https://images.metahub.space/poster/huge/tt0012345/img', 'https://images.metahub.space/background/medium/tt0012345/img', 'https://images.metahub.space/poster/small/../tt0012345/img',
      'https://images.metahub.space/poster/small/tt12/img', 'https://images.metahub.space/poster/small/nm0012345/img', 'https://images.metahub.space/poster/small/tt0012345/img.jpg',
      'https://images.metahub.space/poster/small/tt0012345/img)', "https://images.metahub.space/poster/small/tt0012345/img');x", 'https://a@images.metahub.space/poster/small/tt0012345/img',
      'https://images.metahub.space:444/poster/small/tt0012345/img', 'data:image/jpeg;base64,AAAA', 'javascript:alert(1)']) expect(posterUrl(bad)).toBeUndefined()
  })
  it('reduces a site\'s HTML to plain text', () => {
    expect(plainSummary(`<p>An <b>old</b> road &amp; a <a href="x">long</a> walk home.</p><p>Second part of it.</p>`)).toBe('An old road & a long walk home.\nSecond part of it.')
    const hostile = plainSummary('<p>Plain words around <img src=x onerror="alert(1)"> and <script>alert(2)</script> and <scr<script>ipt>x</script> and &lt;b&gt;bold&lt;/b&gt; too.</p>')
    expect(hostile).not.toMatch(/[<>]/)
    expect(hostile).toContain('Plain words around')
    expect(hostile).not.toContain('alert(2)') // a script's text is not words of the summary
    expect(plainSummary('<p>Fog rolls into a small port town.<style>p { color: red }</style> <SCRIPT type="x">bad()</SCRIPT>Tea &amp; tides.</p>')).toBe('Fog rolls into a small port town. Tea & tides.')
    expect(plainSummary(5)).toBeUndefined()
    // a tag of any length goes; an unclosed script or style takes everything after it
    expect(plainSummary(`<p>Fog over the <a title="${'x'.repeat(900)}">harbor</a> tonight, and rain.</p>`)).toBe('Fog over the harbor tonight, and rain.')
    expect(plainSummary('<p>Fog over the harbor tonight, and rain.</p><script>var a = "<p>never shown words here</p>"')).toBe('Fog over the harbor tonight, and rain.')
    expect(plainSummary('<p>Fog over the harbor tonight, and rain.</p><STYLE>p{}</style')).toBe('Fog over the harbor tonight, and rain.')
    expect(plainSummary('<p>Fog over the harbor tonight, and rain.</p>' + '<script>'.repeat(3000))).toBe('Fog over the harbor tonight, and rain.')
    expect(plainSummary('<p>Short</p>')).toBeUndefined()
  })
})

describe('media info: films (Cinemeta)', () => {
  it('a leading number is part of a film\'s title, not a shelf place', () => {
    expect(mediaParts('300: Rise of Quill')).toEqual({ main: '300', sub: 'rise-of-quill' })
    expect(mediaFit('300: Rise of Quill', 'Rise of Quill')).not.toBe(3)
    expect(mediaFit('300', '300')).toBe(3)
    expect(mediaFit('The Night Harbor', 'Night Harbor')).toBe(3)
    expect(mediaFit('', 'x')).toBe(0)
    expect(mediaFit('Salt Roads: Return', 'Salt Roads')).toBe(1)
    expect(mediaFit('Salt Roads: Return', 'Return')).toBe(2)
    expect(pickCinemeta(metas(meta('tt0000001', 'Rise of Quill', '2014')), { title: '300: Rise of Quill', year: 2014 }, 'movie')).toBeNull()
    expect(pickCinemeta(metas(meta('tt0000001', 'Rise of Quill', '2014'), meta('tt0000002', '300: Rise of Quill', '2014')), { title: '300: Rise of Quill', year: 2014 }, 'movie').poster).toBe(POSTER('tt0000002'))
    expect(askKey('movie', { title: '300: Rise of Quill', year: 2014 })).toBe('movie.2|300:rise-of-quill|2014')
    expect(askKey('movie', { title: '1917' })).toBe('movie.2|1917|')
    expect(wantsMedia('movie', { title: '1917' })).toBe(true)
  })
  it('needs the whole title and the year, and keeps the poster\'s address', () => {
    const json = metas(meta('tt0000001', 'First Light', '1931'), meta('tt0000002', 'First Light', '2015'), meta('tt0000003', 'First Light Returns', '1933'))
    expect(pickCinemeta(json, { title: 'First Light', year: 1931 }, 'movie')).toEqual({ title: 'First Light', year: 1931, poster: POSTER('tt0000001') })
    expect(pickCinemeta(json, { title: 'First Light', year: 2015 }, 'movie').poster).toBe(POSTER('tt0000002'))
    // a year either way, but only when there is one film of that name
    expect(pickCinemeta(metas(meta('tt0000001', 'First Light', '1931')), { title: 'First Light', year: 1932 }, 'movie').year).toBe(1931)
    expect(pickCinemeta(json, { title: 'First Light', year: 1932 }, 'movie')).toBeNull()
    expect(pickCinemeta(json, { title: 'First Light', year: 1960 }, 'movie')).toBeNull()
    expect(pickCinemeta(json, { title: 'First Light Returns', year: 1931 }, 'movie')).toBeNull()
    expect(pickCinemeta(json, { title: 'Light', year: 1931 }, 'movie')).toBeNull()
    expect(pickCinemeta(json, { title: 'An Unrelated Film', year: 1931 }, 'movie')).toBeNull()
  })
  it('without a year, only the one film of that name; two of one name and year are none', () => {
    expect(pickCinemeta(metas(meta('tt0000001', 'Salt Roads', '1950')), { title: 'Salt Roads' }, 'movie').year).toBe(1950)
    expect(pickCinemeta(metas(meta('tt0000001', 'Salt Roads', '1950'), meta('tt0000002', 'Salt Roads', '1990')), { title: 'Salt Roads' }, 'movie')).toBeNull()
    expect(pickCinemeta(metas(meta('tt0000001', 'Salt Roads', '1950'), meta('tt0000002', 'Salt Roads: The Return', '1952')), { title: 'Salt Roads' }, 'movie')).toBeNull()
    expect(pickCinemeta(metas(meta('tt0000001', 'Salt Roads', '1950'), meta('tt0000002', 'Salt Roads', '1950')), { title: 'Salt Roads', year: 1950 }, 'movie')).toBeNull()
    // a remake a year apart: only the exact year counts
    const json = metas(meta('tt0000001', 'Salt Roads', '1950'), meta('tt0000002', 'Salt Roads', '1951'))
    expect(pickCinemeta(json, { title: 'Salt Roads', year: 1950 }, 'movie').poster).toBe(POSTER('tt0000001'))
    expect(pickCinemeta(json, { title: 'Salt Roads', year: 1951 }, 'movie').poster).toBe(POSTER('tt0000002'))
  })
  it('ignores what is not a film, and fields that are not what they say', () => {
    for (const j of [null, {}, { metas: 'x' }, [], metas(null, 7, series('tt0000001', 'Salt Roads', '1950'), meta('nm0000001', 'Salt Roads', '1950'), meta(5, 'Salt Roads', '1950'), meta('tt0000003', 5, '1950'))]) {
      expect(pickCinemeta(j, { title: 'Salt Roads', year: 1950 }, 'movie')).toBeNull()
    }
    const odd = pickCinemeta(metas(meta('tt0000001', 'Salt Roads', 'soon', { poster: 'https://evil.example/poster/small/tt0000001/img' })), { title: 'Salt Roads' }, 'movie')
    expect(odd).toEqual({ title: 'Salt Roads' })
    expect(pickCinemeta(metas(meta('tt0000001', 'Salt Roads', '0001')), { title: 'Salt Roads', year: 1950 }, 'movie')).toBeNull()
  })
  it('a show\'s years: the one it began', () => {
    const json = metas(series('tt0000005', 'Night Harbor', '2005-2013'), series('tt0000006', 'Night Harbor', '2019–'), meta('tt0000007', 'Night Harbor', '2010'))
    expect(pickCinemeta(json, { title: 'Night Harbor', year: 2005 }, 'show')).toEqual({ title: 'Night Harbor', year: 2005, poster: POSTER('tt0000005') })
    expect(pickCinemeta(json, { title: 'Night Harbor', year: 2019 }, 'show').year).toBe(2019)
    expect(pickCinemeta(json, { title: 'Night Harbor', year: 2010 }, 'show')).toBeNull() // the film of that name is not the show
    expect(pickCinemeta(json, { title: 'Night Harbor' }, 'show')).toBeNull()
  })
})

// A file or folder name cannot hold a colon (Windows), and release names drop apostrophes: the title read from
// it is "Night Harbor Return" where the site says "Night Harbor: Return".
describe('media info: titles read from file names', () => {
  it('a title that lost its separator is the whole title, whatever separator the site uses', () => {
    for (const site of ['Night Harbor: Return', 'Night Harbor - Return', 'Night Harbor — Return', 'Night Harbor – Return', 'The Night Harbor: Return']) {
      expect(mediaFit('Night Harbor Return', site)).toBe(3)
      expect(mediaFit(site, 'Night Harbor Return')).toBe(3)
    }
    expect(mediaFit('Night Harbor: The Return', 'Night Harbor The Return')).toBe(3)
    // a leading number still counts, and a namesake is still another work
    expect(mediaFit('300 Rise of Quill', '300: Rise of Quill')).toBe(3)
    expect(mediaFit('300 Rise of Quill', 'Rise of Quill')).toBe(0)
    expect(mediaFit('Night Harbor Return', 'Night Harbor')).toBe(0)
    expect(mediaFit('Night Harbor Return', 'Night Harbor: Returns')).toBe(0)
    // a title all in brackets has no whole key: two of them are not each other, the same one still is
    expect(mediaFit('(North)', '(South)')).toBe(0)
    expect(mediaFit('[Night Harbor]', '[Night Harbor]')).toBe(3)
  })
  it('films: Cinemeta\'s film with a colon is the file\'s film without one', () => {
    const json = metas(meta('tt0000001', 'Night Harbor: Return', '2019'), meta('tt0000002', 'Riffs: Night Harbor: Return', '2020'), meta('tt0000003', 'Night Harbor: Return LIVE Premiere', '2019'))
    expect(pickCinemeta(json, { title: 'Night Harbor Return', year: 2019 }, 'movie')).toEqual({ title: 'Night Harbor: Return', year: 2019, poster: POSTER('tt0000001') })
    expect(pickCinemeta(json, { title: 'Night Harbor - Return', year: 2019 }, 'movie').poster).toBe(POSTER('tt0000001'))
    expect(pickCinemeta(json, { title: 'Night Harbor Return' }, 'movie').poster).toBe(POSTER('tt0000001'))
    expect(pickCinemeta(json, { title: 'Night Harbor Return', year: 2005 }, 'movie')).toBeNull()
    // the doubts stay doubts: two of the name, or a namesake and no year
    // two of the name that differ only by the separator: the one spelled as the item spells it (as before), else the year
    const two = metas(meta('tt0000001', 'Salt Roads: Return', '1950'), meta('tt0000002', 'Salt Roads Return', '1990'))
    expect(pickCinemeta(two, { title: 'Salt Roads Return' }, 'movie').poster).toBe(POSTER('tt0000002'))
    expect(pickCinemeta(two, { title: 'Salt Roads: Return' }, 'movie').poster).toBe(POSTER('tt0000001'))
    expect(pickCinemeta(two, { title: 'Salt Roads Return', year: 1950 }, 'movie').poster).toBe(POSTER('tt0000001'))
    expect(pickCinemeta(two, { title: 'Salt Roads Return', year: 1970 }, 'movie')).toBeNull()
    expect(pickCinemeta(metas(meta('tt0000001', 'Salt Roads', '1950'), meta('tt0000002', 'Salt Roads: The Return', '1952')), { title: 'Salt Roads' }, 'movie')).toBeNull()
    expect(pickCinemeta(metas(meta('tt0000001', 'Salt Roads', '1950'), meta('tt0000002', 'Salt Roads: The Return', '1952')), { title: 'Salt Roads The Return' }, 'movie').poster).toBe(POSTER('tt0000002'))
  })
  it('shows: TVmaze\'s and Cinemeta\'s show with a colon is the folder\'s show without one', () => {
    const json = [tvshow(7, 'Night Harbor: Return', '2019-03-01'), tvshow(8, 'Night Harbor', '2015-01-01')]
    expect(pickTvmaze(json, { title: 'Night Harbor Return', year: 2019 })).toMatchObject({ title: 'Night Harbor: Return', year: 2019 })
    expect(pickTvmaze(json, { title: 'Night Harbor Return' })).toMatchObject({ year: 2019 })
    expect(pickTvmaze(json, { title: 'Night Harbor' })).toBeNull() // a near namesake and no year: a doubt
    expect(pickCinemeta(metas(series('tt0000005', 'Night Harbor: Return', '2019-')), { title: 'Night Harbor Return', year: 2019 }, 'show').poster).toBe(POSTER('tt0000005'))
  })
  it('albums: Apple\'s album with a colon is the folder\'s album without one, an edition still only by its words', () => {
    const q = { title: 'Paper Lanterns Live at Sea', artist: 'Ada Wren', year: 2019 }
    expect(pickAlbum(answer(album(1, 'Ada Wren', 'Paper Lanterns: Live at Sea', '2019-05-01')), q)).toMatchObject({ title: 'Paper Lanterns: Live at Sea', year: 2019 })
    expect(pickAlbum(answer(album(1, 'Ada Wren', 'Paper Lanterns - Live at Sea (Deluxe Edition)', '2019-05-01')), q)).toMatchObject({ year: 2019 })
    expect(pickAlbum(answer(album(1, 'Ada Wren', 'Paper Lanterns: Live at Sea (Acoustic)', '2019-05-01')), q)).toBeNull()
    expect(pickAlbum(answer(album(1, 'Ada Wren', "Sailor's Lanterns", '2019-05-01')), { ...q, title: 'Sailors Lanterns' })).toMatchObject({ title: "Sailor's Lanterns" })
  })
  it('an apostrophe a release name dropped, a part in words or numerals, an article put last', () => {
    for (const [file, site] of [
      ['Sailors Eleven', "Sailor's Eleven"], ['Sailors Eleven', 'Sailor’s Eleven'], ["Sailor's Eleven", 'Sailor’s Eleven'],
      ['Night Harbor Part 1', 'Night Harbor: Part One'], ['Night Harbor Part 2', 'Night Harbor, Part II'], ['Night Harbor Vol 3', 'Night Harbor: Volume Three'],
      ['Night Harbor Vol. 3', 'Night Harbor Volume 3'], ['Long Night, The', 'The Long Night'], ['Long Night, The (Restored)', 'The Long Night']
    ]) expect([file, site, mediaFit(file, site)]).toEqual([file, site, 3])
    // what is not the same title stays apart
    for (const [file, site] of [
      ['Sailors Eleven', 'Sailor Eleven'], ['Night Harbor Part 1', 'Night Harbor Part 2'], ['Night Harbor Part 1', 'Night Harbor: Part Two'],
      ['Long Night, The', 'Long Night Then'], ['Night Harbor Part One', 'Night Harbor']
    ]) expect([file, site, mediaFit(file, site)]).toEqual([file, site, 0])
    expect(pickCinemeta(metas(meta('tt0000001', "Sailor's Eleven", '1960')), { title: 'Sailors Eleven', year: 1960 }, 'movie').poster).toBe(POSTER('tt0000001'))
    expect(pickTvmaze([tvshow(9, "Sailor's Watch", '2001-01-01')], { title: 'Sailors Watch', year: 2001 })).toMatchObject({ title: "Sailor's Watch" })
  })
  it('only a possessive or "it\'s" closes up: a contraction is not another word', () => {
    expect(mediaFit('Its a Quiet Life', "It's a Quiet Life")).toBe(3)
    for (const [a, b] of [["She'll", 'Shell'], ["He'll", 'Hell'], ["We're", 'Were'], ["I'll Wait", 'Ill Wait'], ["Can't Stop", 'Cant Stop']]) expect([a, b, mediaFit(b, a)]).toEqual([a, b, 0])
    expect(pickCinemeta(metas(meta('tt0000001', "She'll", '2012')), { title: 'Shell', year: 2012 }, 'movie')).toBeNull()
    expect(pickCinemeta(metas(meta('tt0000001', 'Hell', '2011'), meta('tt0000002', "He'll", '1999')), { title: 'Hell' }, 'movie').poster).toBe(POSTER('tt0000001'))
  })
  it('a whole title with its subtitle wins over the bare name the same way with or without the separator', () => {
    const json = metas(meta('tt0000001', 'Night Harbor: Return', '2019'), meta('tt0000002', 'Night Harbor', '2015'))
    for (const title of ['Night Harbor Return', 'Night Harbor - Return', 'Night Harbor: Return']) expect(pickCinemeta(json, { title }, 'movie').poster).toBe(POSTER('tt0000001'))
    // the bare name is still in doubt beside its namesake with a subtitle, and the subtitle alone is still a doubt
    expect(pickCinemeta(json, { title: 'Night Harbor' }, 'movie')).toBeNull()
    expect(pickCinemeta(metas(meta('tt0000001', 'Night Harbor: Return', '2019'), meta('tt0000003', 'Return', '2010')), { title: 'Night Harbor: Return' }, 'movie')).toBeNull()
  })
  it('the title spelled as the item spells it goes before one equal only without its separator', () => {
    const json = metas(meta('tt0000001', 'Paper: Lanterns', '2019'), meta('tt0000002', 'Paper Lanterns', '2012'))
    expect(pickCinemeta(json, { title: 'Paper Lanterns' }, 'movie').poster).toBe(POSTER('tt0000002'))
    expect(pickCinemeta(json, { title: 'Paper: Lanterns' }, 'movie').poster).toBe(POSTER('tt0000001'))
    expect(pickCinemeta(json, { title: 'Paper Lanterns', year: 2019 }, 'movie').poster).toBe(POSTER('tt0000001')) // the year says the other
    const q = { title: 'Paper Lanterns', artist: 'Ada Wren' }
    expect(pickAlbum(answer(album(1, 'Ada Wren', 'Paper: Lanterns', '2019-05-01'), album(2, 'Ada Wren', 'Paper Lanterns', '2012-05-01')), q)).toMatchObject({ year: 2012 })
  })
  it('an album whose name puts its article last is the album', () => {
    expect(sameRecording('The Long Night', 'Long Night, The')).toBe('plain')
    expect(sameRecording('The Long Night (Deluxe)', 'Long Night, The')).toBe('edition')
    expect(pickAlbum(answer(album(1, 'Ada Wren', 'The Long Night', '2019-05-01')), { title: 'Long Night, The', artist: 'Ada Wren', year: 2019 })).toMatchObject({ title: 'The Long Night' })
  })
  it('the question sent and its key are as before: only the matching changed', () => {
    expect(askKey('movie', { title: 'Night Harbor Return', year: 2019 })).toBe('movie.2|night-harbor-return|2019')
    expect(askKey('movie', { title: "Sailor's Eleven", year: 1960 })).toBe('movie.2|sailor-s-eleven|1960')
    expect(cinemetaUrl('movie', { title: 'Sailors Eleven' })).toBe('https://v3-cinemeta.strem.io/catalog/movie/top/search=Sailors%20Eleven.json')
  })
})

describe('media info: shows (TVmaze)', () => {
  it('takes the show by its whole name and the year it began, as plain text', () => {
    const json = [tvshow(7, 'Night Harbor', '2019-03-01'), tvshow(8, 'Night Harbor Nights', '2019-01-01')]
    expect(pickTvmaze(json, { title: 'Night Harbor', year: 2019 })).toEqual({ title: 'Night Harbor', year: 2019, genre: 'Drama, Mystery', summary: LONG, art: TVM })
    expect(pickTvmaze(json, { title: 'Night Harbor' }).year).toBe(2019) // one show of that name: no year needed
    expect(pickTvmaze(json, { title: 'Night Harbor', year: 2005 })).toBeNull()
    expect(pickTvmaze(json, { title: 'Harbor', year: 2019 })).toBeNull()
    expect(pickTvmaze(json, { title: 'Fog Bell', year: 2019 })).toBeNull()
  })
  it('an original and its remake: only the year tells them apart', () => {
    const json = [tvshow(1, 'Night Harbor', '1959-10-02'), tvshow(2, 'Night Harbor', '2019-04-01')]
    expect(pickTvmaze(json, { title: 'Night Harbor' })).toBeNull()
    expect(pickTvmaze(json, { title: 'Night Harbor', year: 1959 })).toMatchObject({ year: 1959 })
    expect(pickTvmaze(json, { title: 'Night Harbor', year: 1960 })).toBeNull() // a year off, with two of that name
    expect(pickTvmaze([tvshow(1, 'Star Atlas', '1980-09-28'), tvshow(2, 'Star Atlas: A New Voyage', '2014-03-09')], { title: 'Star Atlas' })).toBeNull()
  })
  it('a stranger\'s fields are checked: hostile HTML, odd pictures, odd shapes', () => {
    const hostile = tvshow(3, 'Glass Hours', '2001-01-01', { summary: '<img src=x onerror=alert(1)><p>Glass Hours <script>alert(1)</script>is a <b>quiet</b> show about clocks.</p>', genres: ['Drama', 5, '<b>x</b>'], image: { medium: 'https://evil.example/a.jpg', original: 'javascript:alert(1)' } })
    const r = pickTvmaze([hostile], { title: 'Glass Hours' })
    expect(r.summary).not.toMatch(/[<>]/)
    expect(r.summary).toContain('is a quiet show about clocks.')
    expect(r.art).toBeUndefined()
    expect(pickTvmaze([tvshow(3, 'Glass Hours', 'later', { genres: 'x', summary: null, image: null })], { title: 'Glass Hours' })).toEqual({ title: 'Glass Hours' })
    for (const j of [null, {}, { show: 1 }, [null, 5, { show: null }, { show: { id: 'x', name: 'Glass Hours' } }, { show: { id: 3, name: 7 } }]]) expect(pickTvmaze(j, { title: 'Glass Hours' })).toBeNull()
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
  it('adds what the files did not say, and credits where it came from', () => {
    const info = { year: 1931, genre: 'Drama', summary: LONG, th: 'p', from: 'tvmaze' }
    expect(aboutItem('movie', { title: 'x' })).toBeNull()
    expect(aboutItem('movie', { year: 1931, info })).toEqual({ line: 'Drama', summary: LONG, credit: 'from TVmaze', own: true })
    expect(aboutItem('movie', { info, about: { genres: ['Drama'], summary: 'own' } })).toEqual({ line: '1931', summary: '', credit: 'from TVmaze', own: true })
    expect(aboutItem('movie', { year: 1931, info: { th: 'p', from: 'apple' }, th: 'p' })).toEqual({ line: '', summary: '', credit: 'from Apple', own: true })
    expect(aboutItem('movie', { year: 1931, info: { poster: POSTER('tt0000001'), from: 'cinemeta' }, th: POSTER('tt0000001') })).toEqual({ line: '', summary: '', credit: 'from Cinemeta', own: true })
    expect(aboutItem('movie', { year: 1931, info: { th: 'p', from: 'apple' }, th: 'own' })).toEqual({ line: '', summary: '', credit: '', own: true })
    expect(aboutItem('show', { year: 2019, info: { ...info, from: 'tvmaze,cinemeta' } })).toEqual({ line: 'Drama', summary: LONG, credit: 'from TVmaze and Cinemeta', own: true })
    expect(aboutItem('show', { info: { ...info, from: 'nobody' } })).toEqual({ line: '1931 · Drama', summary: LONG, credit: '', own: true })
    expect(aboutItem('album', { year: 2019, genre: 'Rock', info })).toMatchObject({ line: '' })
    expect(aboutItem('album', { year: 2019, info })).toMatchObject({ line: 'Drama' })
    expect(aboutItem('other', { year: 2019, info })).toMatchObject({ line: '' })
  })
  it('knows which pictures came from a lookup', () => {
    const P = POSTER('tt0000001')
    const cat = { movies: [{ th: 'a', info: { th: 'a' } }, { th: 'own', info: { th: 'b' } }, { th: P, info: { poster: P } }], shows: [{ th: 'c' }], albums: [{ th: 'd', info: { th: 'd' } }] }
    expect([...lookedPictures(cat)]).toEqual(['a', P, 'd'])
    expect(lookedPictures(null).size).toBe(0)
  })
  it('the visible line says what is sent and where', () => {
    for (const w of [/Cinemeta/, /TVmaze/, /Apple/, /images\.metahub\.space/, /title/]) expect(MEDIA_TEXT.on).toMatch(w)
    expect(MEDIA_TEXT.on).not.toMatch(/year/)
    expect(STORE).toBe('info')
  })
})

describe('media info: which picture shows', () => {
  it('a poster drawn by address has the item\'s own picture under it, for when it cannot load', () => {
    const P = POSTER('tt0000001')
    expect(posterBackground(P, 'data:image/jpeg;base64,AAAA')).toBe(`url("${P}"), url("data:image/jpeg;base64,AAAA")`)
    expect(posterBackground(P, 'blob:http://127.0.0.1:8720/0b1c-22')).toBe(`url("${P}"), url("blob:http://127.0.0.1:8720/0b1c-22")`)
    expect(posterBackground(P)).toBe(`url("${P}")`)
    for (const under of ['https://evil.example/a.jpg', 'data:image/svg+xml;base64,AAAA', 'data:image/jpeg;base64,AA")', 'blob:x) url(y', P, 5]) expect(posterBackground(P, under)).toBe(`url("${P}")`)
    for (const th of ['data:image/jpeg;base64,AAAA', 'https://evil.example/poster/medium/tt0000001/img', POSTER('tt0000001').replace('medium', 'small'), null]) expect(posterBackground(th, 'data:image/jpeg;base64,AAAA')).toBeNull()
  })
  it('nothing looked up is shown while lookups are turned off', () => {
    const rec = { poster: POSTER('tt0000001') }
    expect(shownInfo(rec, true)).toBe(rec)
    expect(shownInfo(rec, false)).toBeNull()
    expect(shownInfo(undefined, true)).toBeNull()
  })
  const P = POSTER('tt0000001')
  it('a film or a show: the looked-up poster before its own picture or a frame; an album its own cover first', () => {
    expect(pictureOf('movie', 'frame', { poster: P })).toBe(P)
    expect(pictureOf('show', 'frame', { th: 'kept', poster: P })).toBe('kept') // a copy kept here before an address
    expect(pictureOf('movie', 'frame', { summary: 'S' })).toBe('frame') // no poster found: the frame stays
    expect(pictureOf('movie', undefined, null)).toBeUndefined()
    expect(pictureOf('album', 'cover', { th: 'kept' })).toBe('cover')
    expect(pictureOf('album', '', { th: 'kept' })).toBe('kept')
    expect(lookedPicture(null)).toBeUndefined()
  })
  it('a "continue" tile: an episode shows its show\'s poster, a film its own, before the frame', () => {
    const show = { kind: 'show', th: P, info: { poster: P } }
    expect(deckPicture({ file: 'frame', item: { kind: 'episode', th: 'ep' }, show })).toBe(P)
    expect(deckPicture({ file: 'frame', item: { kind: 'episode', th: 'ep' }, show: { th: 'own' } })).toBe('frame')
    expect(deckPicture({ file: undefined, item: { kind: 'episode' }, show: { th: 'own' } })).toBe('own')
    expect(deckPicture({ file: 'frame', item: { kind: 'movie', th: 'kept', info: { th: 'kept' } } })).toBe('kept')
    expect(deckPicture({ file: 'frame', item: { kind: 'movie', th: 'frame' } })).toBe('frame')
    expect(deckPicture({ file: undefined, item: { kind: 'book', th: 'cover', info: { th: 'other' } } })).toBe('cover')
    expect(deckPicture({})).toBeUndefined()
  })
  it('the dock and the full-screen player: an album\'s looked-up cover for every track, as its page shows it', () => {
    const pic = 'data:image/jpeg;base64,AAAA'
    const e = entry([['Ada Wren - Paper Lanterns/01 - Harbor.wma', 8 * MB], ['Ada Wren - Paper Lanterns/02 - Fog Line.wma', 8 * MB], ['Ada Wren - Paper Lanterns/03 - Tide Clock.wma', 8 * MB]])
    const cat = build([e], { media: kind => kind === 'album' ? { th: pic, from: 'apple' } : null })
    const al = cat.albums[0]
    expect(al.th).toBe(pic)
    for (let i = 0; i < 3; i++) expect(dockPicture({ file: e.files[i], hit: cat.byRef.get(e.h + ':' + i), entry: e })).toBe(al.th)
    // a track's own cover first, then the album's own, then the torrent's picture
    expect(dockPicture({ file: { th: 'own' }, hit: { kind: 'album', item: al }, entry: e })).toBe('own')
    const plain = build([e])
    expect(dockPicture({ file: e.files[0], hit: plain.byRef.get(e.h + ':0'), entry: { th: 'torrent' } })).toBe('torrent')
    expect(dockPicture({ file: e.files[0], hit: { kind: 'other', item: { th: 'x' } } })).toBeUndefined()
    // a book keeps its cover; its file's picture only without one
    expect(dockPicture({ book: { th: 'cover' }, file: { th: 'file' } })).toBe('cover')
    expect(dockPicture({ book: {}, file: { th: 'file' } })).toBe('file')
    expect(dockPicture({ book: {} })).toBeUndefined()
  })
})

describe('media info: stored records', () => {
  const good = { v: 1, at: 5, k: 'movie.2|x|', title: 'T', year: 1931, genre: 'Drama', summary: 'S', th: 'data:image/jpeg;base64,AAAA', from: 'apple' }
  it('are checked again on the way out', () => {
    expect(recordOf(good)).toEqual(good)
    expect(recordOf({ ...good, part: 1 })).toEqual({ ...good, part: 1 })
    expect(recordOf({ v: 1, at: 5, k: 'movie|x|', miss: 1, title: 'x' })).toEqual({ v: 1, at: 5, k: 'movie|x|', miss: 1 })
    expect(recordOf({ ...good, title: ' ', year: 1, genre: 5, summary: 7, th: 'data:image/png;base64,AAAA', extra: 'x' })).toEqual({ v: 1, at: 5, k: 'movie.2|x|', from: 'apple' })
    expect(recordOf({ ...good, th: 'javascript:alert(1)' }).th).toBeUndefined()
    expect(recordOf({ ...good, art: BIG }).art).toBe(BIG)
    expect(recordOf({ ...good, art: TVM }).art).toBe(TVM)
    expect(recordOf({ ...good, art: 'https://evil.example/image/thumb/a/600x600bb.jpg' }).art).toBeUndefined()
    expect(recordOf({ ...good, th: 'data:image/jpeg;base64,' + 'A'.repeat(MEDIA_LIMITS.art) }).th).toBeUndefined()
    expect(recordOf({ ...good, summary: 'x'.repeat(5000) }).summary).toHaveLength(2000)
    for (const from of ['tvmaze', 'cinemeta', 'tvmaze,cinemeta']) expect(recordOf({ ...good, from }).from).toBe(from)
  })
  it('keep a poster\'s address only when it is still exactly Cinemeta\'s', () => {
    expect(recordOf({ ...good, poster: POSTER('tt0000001') }).poster).toBe(POSTER('tt0000001'))
    for (const bad of ['https://evil.example/poster/medium/tt0000001/img', 'http://images.metahub.space/poster/medium/tt0000001/img', 'https://images.metahub.space/poster/medium/tt0000001/img?a', 'javascript:alert(1)', 5]) {
      expect(recordOf({ ...good, poster: bad }).poster).toBeUndefined()
    }
  })
  it('a title cased anew (infer.js title) asks the same question and keeps its item id: nothing is asked again or lost', async () => {
    // before: every word capitalised ("Echoes Of Tessaly"); now small words stay small
    const before = { title: 'Echoes Of Tessaly', year: 2024 }
    const cat = build([entry([['echoes.of.tessaly.2024.1080p.mkv', 2 * GB]])])
    const mv = cat.movies[0]
    expect(mv.title).toBe('Echoes of Tessaly')
    for (const kind of ['movie', 'show']) expect(askKey(kind, mv)).toBe(askKey(kind, before))
    expect(askKey('album', { title: 'Paper Moons Over Calder', artist: 'Ada Wren' })).toBe(askKey('album', { title: 'Paper Moons over Calder', artist: 'Ada Wren' }))
    expect(mediaFit('Night Shift At Kessler\'s', 'Night Shift at Kessler\'s')).toBe(3)
    // a record stored under the old spelling's question still answers the item
    const old = { v: 1, at: 5, k: askKey('movie', before), poster: POSTER('tt0000001'), from: 'cinemeta' }
    const m = new Map([['movie:' + mv.id, old]])
    const mi = createMediaInfo({ store: { get: async k => m.get(k), keys: async () => [...m.keys()] }, get: vi.fn() })
    await mi.load()
    expect(mv.id).toBe('echoes-of-tessaly~2024')
    expect(mi.get('movie', mv)?.poster).toBe(POSTER('tt0000001'))
  })
  it('anything else is not a record', () => {
    for (const bad of [null, 'x', { ...good, v: 2 }, { ...good, at: 'x' }, { ...good, k: '' }, { ...good, k: 5 }, { ...good, k: 'x'.repeat(401) }, { ...good, from: 'openlibrary' }, { ...good, from: 'toString' }, { ...good, from: undefined }]) expect(recordOf(bad)).toBeNull()
  })
})

describe('media info: looking up', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const ok = json => ({ status: 200, json })
  const movie = (id, o = {}) => ({ id, title: 'First Light', year: 1931, ...o })
  const FILMS = metas(meta('tt0000001', 'First Light', '1931'))
  const cinemeta = (json = FILMS) => vi.fn(async () => ok(json))
  // one answer per host, as the sites would give it
  const sites = ({ tv = [tvshow(7, 'Night Harbor', '2019-03-01')], cm = metas(series('tt0000009', 'Night Harbor', '2019-')), apple = answer(album(1, 'Ada Wren', 'Paper Lanterns', '2019-05-01')), films = FILMS } = {}) =>
    vi.fn(async url => ok(url.startsWith('https://api.tvmaze.com/') ? tv : url.includes('/catalog/series/') ? cm : url.startsWith('https://itunes.apple.com/') ? apple : films))
  const make = o => createMediaInfo({ sleep: async () => {}, now: () => 1e12, ...o })
  const PIC = 'data:image/jpeg;base64,AAAA'
  const harbor = (o = {}) => ({ id: 'night-harbor', title: 'Night Harbor', year: 2019, ...o })
  const lanterns = (o = {}) => ({ id: 'ada-wren~paper-lanterns', title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019, ...o })

  it('a miss said by the matcher before titles that lost their colon matched is asked again once; what was found stays', async () => {
    const t = 1e12
    const film = movie('r', { title: 'Night Harbor Return', year: 2019 })
    const store = memory([
      ['movie:r', { v: 1, at: t - 1000, k: askKey('movie', film), miss: 1 }],
      ['movie:a', { v: 1, at: t - 1000, k: askKey('movie', movie('a')), poster: POSTER('tt0000001'), year: 1931, from: 'cinemeta' }],
      ['show:night-harbor', { v: 1, at: t - 1000, k: askKey('show', harbor()), miss: 1 }],
      ['album:ada-wren~paper-lanterns', { v: 1, at: t - 1000, k: askKey('album', lanterns()), miss: 1 }]
    ])
    const get = sites({ films: metas(meta('tt0000004', 'Night Harbor: Return', '2019'), meta('tt0000001', 'First Light', '1931')) })
    const mi = createMediaInfo({ get, store, art: async () => PIC, sleep: async () => {}, now: () => t })
    await mi.load()
    expect(mi.get('movie', movie('a'))).toMatchObject({ poster: POSTER('tt0000001') })
    await Promise.all([mi.want('movie', [film, movie('a')]), mi.want('show', [harbor()]), mi.want('album', [lanterns()])])
    // the three old misses are asked again, the record found is not
    expect(get.mock.calls.map(c => new URL(c[0]).host).sort()).toEqual(['api.tvmaze.com', 'itunes.apple.com', 'v3-cinemeta.strem.io'])
    expect(mi.get('movie', film)).toMatchObject({ title: 'Night Harbor: Return', poster: POSTER('tt0000004') })
    expect(mi.get('show', harbor())).toMatchObject({ from: 'tvmaze' })
    // a miss said now is kept for its month, and says which matcher said it
    const none = memory([['movie:r', { v: 1, at: t - 1000, k: askKey('movie', film), miss: 1 }]])
    const nobody = vi.fn(async () => ok(metas()))
    const mi2 = createMediaInfo({ get: nobody, store: none, sleep: async () => {}, now: () => t })
    await mi2.load(); await mi2.want('movie', [film])
    expect(none.m.get('movie:r')).toEqual({ v: 1, at: t, k: askKey('movie', film), miss: 2 })
    const mi3 = createMediaInfo({ get: nobody, store: none, sleep: async () => {}, now: () => t + 1000 })
    await mi3.load(); await mi3.want('movie', [film])
    expect(nobody).toHaveBeenCalledTimes(1)
    expect(mi3.state('movie', film)).toBe('miss')
    expect(recordOf({ v: 1, at: 5, k: 'movie|x|', miss: 2 })).toEqual({ v: 1, at: 5, k: 'movie|x|', miss: 2 })
    // a later matcher's (a newer page's) is kept; anything else is an older one's
    expect(recordOf({ v: 1, at: 5, k: 'movie|x|', miss: 7 })).toEqual({ v: 1, at: 5, k: 'movie|x|', miss: 7 })
    expect(recordOf({ v: 1, at: 5, k: 'movie|x|', miss: 'x' })).toEqual({ v: 1, at: 5, k: 'movie|x|', miss: 1 })
  })
  it('a miss of this matcher (2) holds for films, shows and albums: books\' own generation (3) asks again only books', async () => {
    const t = 1e12
    const film = movie('r', { title: 'Night Harbor Return', year: 2019 })
    const store = memory([
      ['movie:r', { v: 1, at: t - 1000, k: askKey('movie', film), miss: 2 }],
      ['show:night-harbor', { v: 1, at: t - 1000, k: askKey('show', harbor()), miss: 2 }],
      ['album:ada-wren~paper-lanterns', { v: 1, at: t - 1000, k: askKey('album', lanterns()), miss: 2 }]
    ])
    const get = vi.fn(async () => ok(metas()))
    const mi = createMediaInfo({ get, store, sleep: async () => {}, now: () => t })
    await mi.load()
    await Promise.all([mi.want('movie', [film]), mi.want('show', [harbor()]), mi.want('album', [lanterns()])])
    expect(get).not.toHaveBeenCalled()
    expect([mi.state('movie', film), mi.state('show', harbor()), mi.state('album', lanterns())]).toEqual(['miss', 'miss', 'miss'])
    expect(recordOf({ v: 1, at: 5, k: 'movie|x|', miss: 3 })).toEqual({ v: 1, at: 5, k: 'movie|x|', miss: 3 })
    // asked again by hand, nobody knows it still: a later matcher's miss keeps its generation
    await mi.again('movie', [film]).done
    expect(get).toHaveBeenCalled()
    expect(store.m.get('movie:r')).toMatchObject({ miss: 2 })
    store.m.set('movie:r', { v: 1, at: t - 1000, k: askKey('movie', film), miss: 5 })
    const later = createMediaInfo({ get, store, sleep: async () => {}, now: () => t })
    await later.load()
    await later.again('movie', [film]).done
    expect(store.m.get('movie:r')).toMatchObject({ miss: 5, at: t })
  })

  it('finds a film\'s poster once, keeps its address, and says so', async () => {
    const get = cinemeta(); const store = memory(); const onChange = vi.fn(); const art = vi.fn(async () => PIC)
    const mi = make({ get, store, onChange, art })
    // its own picture (a frame) does not stop the poster
    await mi.want('movie', [movie('first-light~1931', { th: 'frame' })])
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe(cinemetaUrl('movie', { title: 'First Light' }))
    expect(art).not.toHaveBeenCalled() // Cinemeta's poster is never fetched by the page, only shown
    expect(onChange).toHaveBeenCalledWith('movie', 'first-light~1931')
    const rec = mi.get('movie', movie('first-light~1931'))
    expect(rec).toEqual({ v: 1, at: 1e12, k: 'movie.2|first-light|1931', id: 'movie:tt0000001', title: 'First Light', year: 1931, poster: POSTER('tt0000001'), from: 'cinemeta' })
    expect(store.m.get('movie:first-light~1931')).toEqual(rec)
    await mi.want('movie', [movie('first-light~1931')])
    expect(get).toHaveBeenCalledTimes(1)
    // a later visit reads it back and asks nothing
    const again = make({ get: cinemeta(), store })
    await again.load()
    expect(again.get('movie', movie('first-light~1931'))).toEqual(rec)
    expect(again.get('movie', null)).toBeNull()
  })
  it('a film or show looked up at Apple before (no picture, or nothing found) is asked again; an album\'s record stays', async () => {
    const t = 1e12
    const store = memory([
      ['movie:a', { v: 1, at: t - 1000, k: 'movie|first-light|1931', miss: 1 }],
      ['movie:b', { v: 1, at: t - 1000, k: 'movie|second-light|1931', title: 'Second Light', summary: LONG, from: 'apple' }],
      ['show:s', { v: 1, at: t - 1000, k: 'show|night-harbor|2019', summary: LONG, th: PIC, from: 'apple' }],
      ['album:ada-wren~paper-lanterns', { v: 1, at: t - 1000, k: 'album|ada-wren|paper-lanterns|2019', year: 2019, genre: 'Folk', th: PIC, from: 'apple' }]
    ])
    const get = sites({ films: metas(meta('tt0000001', 'First Light', '1931'), meta('tt0000002', 'Second Light', '1931')) })
    const mi = createMediaInfo({ get, store, art: async () => PIC, sleep: async () => {}, now: () => t })
    await mi.load()
    // the old film and show records answer another question: not shown, asked again
    expect(mi.get('movie', movie('b', { title: 'Second Light' }))).toBeNull()
    expect(mi.get('show', harbor({ id: 's' }))).toBeNull()
    // an album's record from Apple is still its own
    expect(mi.get('album', lanterns())).toMatchObject({ genre: 'Folk', from: 'apple' })
    await Promise.all([mi.want('movie', [movie('a'), movie('b', { title: 'Second Light' })]), mi.want('show', [harbor({ id: 's' })]), mi.want('album', [lanterns({ th: PIC, info: { th: PIC }, genre: 'Folk' })])])
    expect(get.mock.calls.map(c => new URL(c[0]).host).sort()).toEqual(['api.tvmaze.com', 'v3-cinemeta.strem.io', 'v3-cinemeta.strem.io'])
    expect(store.m.get('movie:a')).toMatchObject({ k: 'movie.2|first-light|1931', poster: POSTER('tt0000001'), from: 'cinemeta' })
    expect(store.m.get('movie:b')).toMatchObject({ k: 'movie.2|second-light|1931', poster: POSTER('tt0000002') })
    expect(store.m.get('movie:b').summary).toBeUndefined() // the old question's words are not this one's
    expect(store.m.get('show:s')).toMatchObject({ k: 'show.2|night-harbor|2019', th: PIC, from: 'tvmaze' })
  })
  it('a show: TVmaze\'s words and picture, kept small; Cinemeta not asked', async () => {
    const get = sites(); const art = vi.fn(async () => PIC)
    const mi = make({ get, art })
    await mi.want('show', [harbor({ th: 'frame' })])
    expect(get.mock.calls.map(c => c[0])).toEqual([tvmazeUrl({ title: 'Night Harbor' })])
    expect(art).toHaveBeenCalledWith(TVM)
    expect(mi.get('show', harbor())).toMatchObject({ title: 'Night Harbor', year: 2019, genre: 'Drama, Mystery', summary: LONG, art: TVM, th: PIC, from: 'tvmaze' })
  })
  it('a show TVmaze has no picture for: Cinemeta\'s poster beside TVmaze\'s words, matched by the year TVmaze gave', async () => {
    const get = sites({ tv: [tvshow(7, 'Night Harbor', '2019-03-01', { image: null })], cm: metas(series('tt0000009', 'Night Harbor', '2019-'), series('tt0000008', 'Night Harbor', '1990-1994')) })
    const mi = make({ get, art: vi.fn(async () => PIC) })
    await mi.want('show', [harbor({ year: undefined })])
    expect(get.mock.calls.map(c => c[0])).toEqual([tvmazeUrl({ title: 'Night Harbor' }), cinemetaUrl('show', { title: 'Night Harbor' })])
    expect(mi.get('show', harbor({ year: undefined }))).toMatchObject({ summary: LONG, year: 2019, poster: POSTER('tt0000009'), from: 'tvmaze,cinemeta' })
  })
  it('a show TVmaze does not know: Cinemeta alone; neither: a miss', async () => {
    const mi = make({ get: sites({ tv: [] }) })
    await mi.want('show', [harbor()])
    expect(mi.get('show', harbor())).toMatchObject({ poster: POSTER('tt0000009'), from: 'cinemeta' })
    const mi2 = make({ get: sites({ tv: [tvshow(7, 'Night Harbor', '2019-03-01', { image: null })], cm: metas() }) })
    await mi2.want('show', [harbor()])
    expect(mi2.get('show', harbor())).toMatchObject({ summary: LONG, from: 'tvmaze' })
    expect(mi2.get('show', harbor()).poster).toBeUndefined()
    const mi3 = make({ get: sites({ tv: [], cm: metas() }) })
    await mi3.want('show', [harbor()])
    expect(mi3.get('show', harbor())).toBeNull()
  })
  it('an album: Apple, and its picture only when it has none of its own', async () => {
    const art = vi.fn(async () => PIC)
    const mi = make({ get: sites(), art })
    await mi.want('album', [lanterns({ th: 'own' })])
    expect(art).not.toHaveBeenCalled()
    expect(mi.get('album', lanterns())).toMatchObject({ genre: 'Folk', art: BIG, from: 'apple' })
    expect(mi.get('album', lanterns()).th).toBeUndefined()
    const mi2 = make({ get: sites(), art })
    await mi2.want('album', [lanterns()])
    expect(art).toHaveBeenCalledWith(BIG)
    expect(mi2.get('album', lanterns()).th).toBe(PIC)
  })
  it('a record of another question is not this item\'s', async () => {
    const mi = make({ get: cinemeta() })
    await mi.want('movie', [movie('m')])
    expect(mi.get('movie', movie('m'))).not.toBeNull()
    expect(mi.get('movie', movie('m', { title: 'Other Light' }))).toBeNull()
    expect(mi.get('show', movie('m'))).toBeNull()
  })
  it('each host on its own clock: Apple\'s gap holds with films between, and films do not wait for it', async () => {
    let t = 0
    const calls = []
    const base = sites({ films: metas() })
    const get = vi.fn(async url => { calls.push([new URL(url).host, t]); return base(url) })
    const mi = createMediaInfo({ get, sleep: async ms => { t += ms }, now: () => t })
    const al = n => ({ id: n, title: 'Album ' + n, artist: 'Ada Wren', th: 'own', year: 2019 })
    const p = mi.want('album', [al('A')]); mi.want('movie', [movie('C', { title: 'Film C' })]); mi.want('album', [al('B')]); mi.want('movie', [movie('D', { title: 'Film D' })])
    await p
    const at = host => calls.filter(c => c[0] === host).map(c => c[1])
    const apple = at('itunes.apple.com'); const films = at('v3-cinemeta.strem.io')
    expect([apple.length, films.length]).toEqual([2, 2])
    expect(apple[1] - apple[0]).toBeGreaterThanOrEqual(MEDIA_LIMITS.gaps['itunes.apple.com'])
    expect(films[1] - films[0]).toBeGreaterThanOrEqual(MEDIA_LIMITS.gaps['v3-cinemeta.strem.io'])
    expect(films[0]).toBeLessThan(apple[1]) // a film went between the albums without waiting for Apple
  })
  it('a picture that did not arrive: only the picture is asked for again, a day later', async () => {
    let t = 1e12; let fail = true
    const art = vi.fn(async () => { if (fail) throw new Error('down'); return PIC })
    const get = sites(); const store = memory()
    const visit = () => createMediaInfo({ get, art, store, sleep: async () => {}, now: () => t })
    const mi = visit()
    await mi.want('show', [harbor()])
    expect(mi.get('show', harbor())).toMatchObject({ part: 1, summary: LONG, art: TVM })
    expect(mi.get('show', harbor()).th).toBeUndefined()
    await mi.want('show', [harbor()]) // not again this visit
    expect([get.mock.calls.length, art.mock.calls.length]).toEqual([1, 1])
    // the next visit, the same day: nothing
    const same = visit(); await same.load(); await same.want('show', [harbor()])
    expect([get.mock.calls.length, art.mock.calls.length]).toEqual([1, 1])
    // a day later the picture alone is asked for; the search is not repeated
    t += RETRY_PART + 1; fail = false
    const later = visit(); await later.load(); await later.want('show', [harbor()])
    expect([get.mock.calls.length, art.mock.calls.length]).toEqual([1, 2])
    expect(art).toHaveBeenLastCalledWith(TVM)
    const rec = later.get('show', harbor())
    expect(rec).toMatchObject({ th: PIC, summary: LONG, year: 2019, at: t })
    expect(rec.part).toBeUndefined()
    expect(store.m.get('show:night-harbor')).toEqual(rec)
  })
  it('no picture there (404, or not a picture): a show takes Cinemeta\'s poster, and the picture is never asked again', async () => {
    let t = 1e12
    const art = vi.fn(async () => null); const get = sites(); const store = memory()
    const visit = () => createMediaInfo({ get, art, store, sleep: async () => {}, now: () => t })
    const mi = visit()
    await mi.want('show', [harbor()])
    const rec = mi.get('show', harbor())
    expect(rec).toMatchObject({ summary: LONG, poster: POSTER('tt0000009'), from: 'tvmaze,cinemeta' })
    expect(rec.art).toBeUndefined()
    expect(rec.part).toBeUndefined()
    expect(get.mock.calls.map(c => new URL(c[0]).host)).toEqual(['api.tvmaze.com', 'v3-cinemeta.strem.io'])
    t += RETRY_PART * 40
    const later = visit(); await later.load(); await later.want('show', [harbor()])
    expect([get.mock.calls.length, art.mock.calls.length]).toEqual([2, 1])
    // Cinemeta has none either: TVmaze's words, no picture, nothing asked again
    const mi2 = make({ get: sites({ cm: metas() }), art })
    await mi2.want('show', [harbor()])
    expect(mi2.get('show', harbor())).toMatchObject({ summary: LONG, from: 'tvmaze' })
    expect(mi2.get('show', harbor()).part).toBeUndefined()
    // an album's picture that is not there: no picture, no retry
    const mi3 = make({ get: sites(), art })
    await mi3.want('album', [lanterns()])
    expect(mi3.get('album', lanterns())).toMatchObject({ genre: 'Folk' })
    expect(mi3.get('album', lanterns()).art).toBeUndefined()
    expect(mi3.get('album', lanterns()).part).toBeUndefined()
  })
  it('Cinemeta busy after TVmaze answered: TVmaze is not asked again, only Cinemeta', async () => {
    let n = 0
    const base = sites({ tv: [tvshow(7, 'Night Harbor', '2019-03-01', { image: null })] })
    const get = vi.fn(async url => url.includes('cinemeta') && ++n === 1 ? { status: 429, json: null } : base(url))
    const sleep = vi.fn(async () => {})
    const mi = make({ get, sleep })
    await mi.want('show', [harbor()])
    expect(get.mock.calls.map(c => new URL(c[0]).host)).toEqual(['api.tvmaze.com', 'v3-cinemeta.strem.io', 'v3-cinemeta.strem.io'])
    expect(sleep).toHaveBeenCalledWith(MEDIA_LIMITS.busyMs)
    expect(mi.get('show', harbor())).toMatchObject({ summary: LONG, poster: POSTER('tt0000009'), from: 'tvmaze,cinemeta' })
  })
  it('Cinemeta failing after TVmaze answered: TVmaze\'s words now, the rest another day', async () => {
    const base = sites({ tv: [tvshow(7, 'Night Harbor', '2019-03-01', { image: null })] })
    const get = vi.fn(async url => url.includes('cinemeta') ? { status: 500, json: null } : base(url))
    const mi = make({ get })
    await mi.want('show', [harbor()])
    expect(mi.get('show', harbor())).toMatchObject({ summary: LONG, from: 'tvmaze', part: 1 })
  })
  it('each host fails on its own: a broken Cinemeta stops films, not albums or shows TVmaze has pictures for', async () => {
    const base = sites()
    const get = vi.fn(async url => url.includes('cinemeta') ? { status: 500, json: null } : base(url))
    const mi = make({ get, art: async () => 'data:image/jpeg;base64,AAAA' })
    const films = ['a', 'b', 'c', 'd', 'e'].map(id => movie(id, { title: 'Film ' + id }))
    await Promise.all([mi.want('movie', films), mi.want('album', [lanterns()]), mi.want('show', [harbor()])])
    expect(get.mock.calls.filter(c => c[0].includes('cinemeta'))).toHaveLength(MEDIA_LIMITS.failures)
    expect(mi.get('album', lanterns())).not.toBeNull()
    expect(mi.get('show', harbor())).toMatchObject({ from: 'tvmaze' })
    expect(mi.size).toBe(2) // the films not asked yet wait for resume()
    get.mockImplementation(base)
    await mi.resume()
    expect(mi.size).toBe(0)
  })
  it('a busy host holds up only its own items', async () => {
    let t = 0
    const order = []
    const base = sites({ films: metas() })
    const get = vi.fn(async url => { order.push([new URL(url).host, t]); return url.includes('itunes') && order.filter(o => o[0] === 'itunes.apple.com').length === 1 ? { status: 429, json: null } : base(url) })
    const mi = createMediaInfo({ get, sleep: async ms => { t += ms }, now: () => t })
    const p = mi.want('album', [lanterns({ th: 'own' })]); mi.want('movie', [movie('c', { title: 'Film C' }), movie('d', { title: 'Film D' })])
    await p
    const films = order.filter(o => o[0] === 'v3-cinemeta.strem.io').map(o => o[1])
    const apple = order.filter(o => o[0] === 'itunes.apple.com').map(o => o[1])
    expect(films).toHaveLength(2)
    expect(Math.max(...films)).toBeLessThan(MEDIA_LIMITS.busyMs) // the films went while Apple was waited for
    expect(apple[1]).toBeGreaterThanOrEqual(MEDIA_LIMITS.busyMs)
    expect(mi.get('album', lanterns())).not.toBeNull()
  })
  it('a picture that fails again keeps the one it had', async () => {
    const t = 1e12
    const art = vi.fn(async () => { throw new Error('down') })
    const store = memory([['show:night-harbor', { v: 1, at: t - RETRY_PART * 2, k: 'show.2|night-harbor|2019', summary: LONG, art: TVM, th: PIC, from: 'tvmaze', part: 1 }]])
    const mi = createMediaInfo({ get: sites(), art, store, sleep: async () => {}, now: () => t })
    await mi.load(); await mi.want('show', [harbor()])
    expect(art).toHaveBeenCalledTimes(1)
    expect(mi.get('show', harbor())).toMatchObject({ part: 1, th: PIC, summary: LONG, at: t })
  })
  it('a search asked again that finds nothing does not wipe what was found', async () => {
    const t = 1e12
    const get = vi.fn(async () => ok(metas()))
    // a part record without a picture address has to search again
    const store = memory([['movie:m', { v: 1, at: t - RETRY_PART * 2, k: 'movie.2|first-light|1931', year: 1931, poster: POSTER('tt0000001'), from: 'cinemeta', part: 1 }]])
    const mi = createMediaInfo({ get, store, sleep: async () => {}, now: () => t })
    await mi.load(); await mi.want('movie', [movie('m')])
    expect(get).toHaveBeenCalledTimes(1)
    expect(mi.get('movie', movie('m'))).toMatchObject({ poster: POSTER('tt0000001'), year: 1931, at: t, part: 1 })
    expect(store.m.get('movie:m').miss).toBeUndefined()
    // a record for another question is not kept over a miss
    const other = memory([['movie:m', { v: 1, at: t - RETRY_PART * 2, k: 'movie.2|other|1931', year: 1931, from: 'cinemeta', part: 1 }]])
    const mi2 = createMediaInfo({ get, store: other, sleep: async () => {}, now: () => t })
    await mi2.load(); await mi2.want('movie', [movie('m')])
    expect(other.m.get('movie:m')).toEqual({ v: 1, at: t, k: 'movie.2|first-light|1931', miss: 2 })
  })
  it('back online, the queue carries on from where it stopped', async () => {
    let online = false
    const get = cinemeta()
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
    const get = vi.fn(async () => ok(metas()))
    const onChange = vi.fn()
    const mi = createMediaInfo({ get, onChange, sleep: async () => {}, now: () => t })
    await mi.want('movie', [movie('s')])
    expect(mi.get('movie', movie('s'))).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    const mi2 = createMediaInfo({ get, sleep: async () => {}, now: () => t, store: memory([['movie:s', { v: 1, at: t, k: 'movie.2|first-light|1931', miss: 2 }]]) })
    await mi2.load()
    await mi2.want('movie', [movie('s')])
    expect(get).toHaveBeenCalledTimes(1)
    t += RETRY_MISS + 1
    await mi2.want('movie', [movie('s')])
    expect(get).toHaveBeenCalledTimes(2)
  })
  it('turned off: asks nothing more, from that moment', async () => {
    let on = true
    const get = vi.fn(async () => { on = false; return ok([tvshow(7, 'Night Harbor', '2019-03-01')]) })
    const art = vi.fn(async () => PIC)
    const mi = make({ get, art, enabled: () => on })
    await mi.want('show', [harbor(), harbor({ id: 'b', title: 'Fog Bell' })])
    expect(get).toHaveBeenCalledTimes(1)
    expect(art).not.toHaveBeenCalled() // the picture was the next request
    expect(mi.size).toBe(2)
    mi.stop()
    expect(mi.size).toBe(0)
    on = false
    await mi.want('movie', [movie('c')])
    expect(get).toHaveBeenCalledTimes(1)
  })
  it('turned off while waiting for a host\'s turn: that request is not made', async () => {
    let on = true; let t = 0
    const get = vi.fn(async () => ok(metas()))
    const mi = createMediaInfo({ get, enabled: () => on, now: () => t, sleep: async ms => { t += ms; on = false } })
    await mi.want('movie', [movie('a', { title: 'Film A' }), movie('b', { title: 'Film B' })])
    expect(get).toHaveBeenCalledTimes(1)
    expect(mi.size).toBe(1)
  })
  it('a busy site is waited for, a broken one left for the visit after a few failures', async () => {
    const sleep = vi.fn(async () => {})
    let n = 0
    const busy = vi.fn(async () => (++n === 1 ? { status: 429, json: null } : ok(FILMS)))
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
    const get = vi.fn(async () => ok(metas()))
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
    const mi = createMediaInfo({ get: cinemeta(), store: full, sleep: async () => {}, now: () => t })
    await mi.want('movie', [movie('a')])
    expect(mi.get('movie', movie('a'))).not.toBeNull() // known for this visit
    const store = memory([['movie:a', { v: 1, at: t, k: 'movie.2|first-light|1931', from: 'cinemeta' }], ['show:b', { v: 1, at: t, k: 'show.2|b|', from: 'tvmaze' }], ['books-x', { v: 1 }], ['movie:junk', 'x'], [5, {}]])
    const mi2 = createMediaInfo({ get: cinemeta(), store, sleep: async () => {}, now: () => t })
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
    const del = createMediaInfo({ get: cinemeta(), now: () => t, sleep: async () => {}, store: { ...memory(), del: async () => { throw new Error('x') } } })
    await del.want('movie', [movie('z')])
    t += 30 * 86400e3
    await del.prune(new Set())
  })
  it('uses a real clock by default', async () => {
    const mi = createMediaInfo({ get: vi.fn(async () => ok(metas())), limits: { ...MEDIA_LIMITS, gaps: { 'v3-cinemeta.strem.io': 1 } } })
    await mi.want('movie', [movie('a', { title: 'One' }), movie('b', { title: 'Two' })])
    expect(createMediaInfo().size).toBe(0)
  })
})

describe('media info: in the catalog', () => {
  const pic = 'data:image/jpeg;base64,AAAA'
  const P = POSTER('tt0000001')
  it('a film\'s or a show\'s poster wins over its frame and the torrent\'s picture; an album keeps its own cover', () => {
    const lanterns = entry([['Ada Wren - Paper Lanterns/01 - Harbor.mp3', 8 * MB], ['Ada Wren - Paper Lanterns/02 - Fog.mp3', 8 * MB]])
    const own = entry([['Glass Hours - Morning/01 - Dawn.mp3', 8 * MB]], { x: { 0: { th: 'cover' } } })
    const films = entry([['First Light (1931)/First Light (1931).mkv', 2 * GB], ['Salt Roads (1950)/Salt Roads (1950).mkv', 2 * GB]])
    films.files[1].th = 'frame'
    const show = entry([['Night Harbor/Season 1/Night Harbor - S01E01.mkv', GB]], { th: 'torrent' })
    show.files[0].th = 'still'
    const found = { 'movie:salt-roads~1950': { poster: P }, 'show:night-harbor': { th: pic, summary: LONG } }
    const seen = []
    const cat = build([lanterns, own, films, show], { media: (kind, item) => { seen.push(kind + ':' + item.id); return found[kind + ':' + item.id] || (kind === 'album' ? { th: pic } : { summary: LONG }) } })
    expect(seen).toHaveLength(5)
    expect(cat.albums.find(a => a.title === 'Paper Lanterns').th).toBe(pic)
    expect(cat.albums.find(a => a.title !== 'Paper Lanterns').th).toBe('cover')
    expect(cat.movies.find(m => m.title === 'First Light').th).toBeUndefined() // nothing found, nothing of its own
    expect(cat.movies.find(m => m.title === 'Salt Roads').th).toBe(P) // the poster, not the frame
    expect(cat.collections[0].th).toBe(P)
    expect(cat.shows[0].th).toBe(pic) // the show's poster, not the torrent's picture
    expect(cat.shows[0].episodes[0].th).toBe('still') // an episode keeps its own still
    // the own picture stays known, to draw under a poster that cannot load
    expect(cat.movies.find(m => m.title === 'Salt Roads').ownTh).toBe('frame')
    expect(cat.collections[0].ownTh).toBe('frame')
    expect(cat.shows[0].ownTh).toBe('still')
    expect(cat.movies.find(m => m.title === 'First Light').ownTh).toBeUndefined()
    expect([...lookedPictures(cat)].sort()).toEqual([P, pic].sort())
  })
  it('no poster found: the frame stays', () => {
    const e = entry([['First Light (1931).mkv', 2 * GB]])
    e.files[0].th = 'frame'
    expect(build([e], { media: () => ({ summary: LONG }) }).movies[0].th).toBe('frame')
  })
  it('without lookups, nothing changes', () => {
    const e = entry([['First Light (1931).mkv', 2 * GB]])
    expect(build([e]).movies[0].info).toBeUndefined()
    expect(build([e], { media: () => null }).movies[0].info).toBeUndefined()
  })
  it('a film\'s own cover (a known cover, not a frame) goes before the poster; the choice of source wins', () => {
    const e = entry([['First Light (1931)/First Light (1931).mkv', 2 * GB], ['Salt Roads (1950)/Salt Roads (1950).mkv', 2 * GB]])
    e.files[0].th = 'cover'; e.files[1].th = 'frame'
    const media = () => ({ poster: P })
    const cover = (h, i) => h === e.h && i === 0
    let cat = build([e], { media, cover })
    const first = cat.movies.find(m => m.title === 'First Light'); const salt = cat.movies.find(m => m.title === 'Salt Roads')
    expect([first.th, first.cover, first.pic]).toEqual(['cover', true, { own: 'cover', looked: P }])
    expect(first.ownTh).toBeUndefined()
    expect([salt.th, salt.cover, salt.ownTh]).toEqual([P, false, 'frame'])
    // the user's choice, from any of its files
    const chosen = entry([['First Light (1931)/First Light (1931).mkv', 2 * GB], ['Salt Roads (1950)/Salt Roads (1950).mkv', 2 * GB]], { ov: { 0: { use: 'looked' }, 1: { use: 'own' } } })
    chosen.files[0].th = 'cover'; chosen.files[1].th = 'frame'
    cat = build([chosen], { media, cover: (h, i) => h === chosen.h && i === 0 })
    expect(cat.movies.find(m => m.title === 'First Light')).toMatchObject({ th: P, use: 'looked' })
    expect(cat.movies.find(m => m.title === 'Salt Roads')).toMatchObject({ th: 'frame', use: 'own' })
    // a show: its first episode's picture, a cover; an album with use looked: the looked-up picture
    const show = entry([['Night Harbor/Season 1/Night Harbor - S01E01.mkv', GB]], { ov: {} })
    show.files[0].th = 'still'
    expect(build([show], { media, cover: () => true }).shows[0]).toMatchObject({ th: 'still', cover: true })
    expect(build([show], { media }).shows[0]).toMatchObject({ th: P, cover: false })
    const al = entry([['Ada Wren - Paper Lanterns/01 - Harbor.mp3', 8 * MB]], { x: { 0: { th: 'own' } }, ov: { 0: { use: 'looked' } } })
    expect(build([al], { media: () => ({ th: pic }) }).albums[0]).toMatchObject({ th: pic, use: 'looked', pic: { own: 'own', looked: pic } })
    // a known cover goes before a frame, whichever part or episode it is
    const parts = entry([['Glass Hours (1926)/Glass Hours (1926) Part 1.mkv', 700 * MB], ['Glass Hours (1926)/Glass Hours (1926) Part 2.mkv', 700 * MB]])
    parts.files[0].th = 'frame'; parts.files[1].th = 'cover'
    expect(build([parts], { media, cover: (h, i) => i === 1 }).movies[0]).toMatchObject({ th: 'cover', cover: true })
    const eps = entry([['Night Harbor/Season 1/Night Harbor - S01E01.mkv', GB], ['Night Harbor/Season 1/Night Harbor - S01E02.mkv', GB]])
    eps.files[0].th = 'frame'; eps.files[1].th = 'cover'
    expect(build([eps], { media, cover: (h, i) => i === 1 }).shows[0]).toMatchObject({ th: 'cover', cover: true })
    expect(build([eps], { media }).shows[0]).toMatchObject({ th: P, cover: false })
    // a "continue" tile shows what the page decided
    const top = build([e], { media, cover }).movies.find(m => m.title === 'First Light')
    expect(deckPicture({ file: 'frame', item: top })).toBe('cover')
  })
})

describe('which picture shows: every kind, every choice', () => {
  const P = POSTER('tt0000001')
  const cases = [
    // kind, own, cover, use -> shown
    ['movie', 'cover', true, undefined, 'cover'], ['movie', 'frame', false, undefined, P], ['movie', undefined, false, undefined, P],
    ['movie', 'cover', true, 'own', 'cover'], ['movie', 'frame', false, 'own', 'frame'], ['movie', undefined, false, 'own', P],
    ['movie', 'cover', true, 'looked', P], ['movie', 'frame', false, 'looked', P], ['movie', undefined, false, 'looked', P],
    ['show', 'cover', true, undefined, 'cover'], ['show', 'frame', false, undefined, P], ['show', 'frame', false, 'own', 'frame'], ['show', 'cover', true, 'looked', P],
    ['album', 'cover', true, undefined, 'cover'], ['album', 'frame', false, undefined, 'frame'], ['album', undefined, false, undefined, P],
    ['album', 'cover', true, 'own', 'cover'], ['album', 'cover', true, 'looked', P], ['album', undefined, false, 'looked', P],
    ['book', 'cover', true, undefined, 'cover'], ['book', 'frame', false, undefined, 'frame'], ['book', undefined, false, undefined, P],
    ['book', 'cover', true, 'own', 'cover'], ['book', 'cover', true, 'looked', P], ['book', 'frame', false, 'looked', P]
  ]
  it.each(cases)('%s, own %s (cover %s), use %s -> %s', (kind, own, cover, use, shown) => {
    expect(pictureOf(kind, own, { poster: P }, { use, cover })).toBe(shown)
  })
  it('nothing looked up: its own whatever was chosen', () => {
    expect(pictureOf('movie', 'frame', null, { use: 'looked' })).toBe('frame')
    expect(pictureOf('movie', undefined, null, { use: 'looked' })).toBeUndefined()
    expect(pictureOf('book', undefined, null)).toBeUndefined()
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
    const mi = createMediaInfo({ get: async url => { asked.push(decodeURIComponent(url)); return { status: 200, json: url.includes('tvmaze') ? [] : url.includes('cinemeta') ? { metas: [] } : { resultCount: 0, results: [] } } }, sleep: async () => {} })
    const lists = lookupLists(shown, has)
    await Promise.all(Object.entries(lists).map(([k, xs]) => mi.want(k, xs)))
    expect(asked.length).toBeGreaterThan(0)
    for (const t of ['Salt Roads', 'Fog Bell', 'Morning', 'Glass Hours']) expect(asked.some(q => q.includes(t))).toBe(false)
  })
})

describe('media info: looking up again', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const ok = json => ({ status: 200, json })
  const T = 1e12
  const DAY = 86400e3
  const FILMS = metas(meta('tt0000001', 'First Light', '1931'))
  const movie = (id, o = {}) => ({ id, title: 'First Light', year: 1931, ...o })
  const PIC = 'data:image/jpeg;base64,AAAA'
  const sites = ({ tv = [tvshow(7, 'Night Harbor', '2019-03-01')], cm = metas(series('tt0000009', 'Night Harbor', '2019-')), apple = answer(album(1, 'Ada Wren', 'Paper Lanterns', '2019-05-01')), films = FILMS } = {}) =>
    vi.fn(async url => ok(url.startsWith('https://api.tvmaze.com/') ? tv : url.includes('/catalog/series/') ? cm : url.startsWith('https://itunes.apple.com/') ? apple : films))
  const make = o => createMediaInfo({ sleep: async () => {}, now: () => T, ...o })
  const harbor = (o = {}) => ({ id: 'night-harbor', title: 'Night Harbor', year: 2019, ...o })
  const lanterns = (o = {}) => ({ id: 'ada-wren~paper-lanterns', title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019, ...o })

  it('asks again now a miss of two days ago, a record whose picture did not arrive, and a failure of this visit', async () => {
    const store = memory([
      ['movie:a', { v: 1, at: T - 2 * DAY, k: 'movie.2|first-light|1931', miss: 2 }],
      ['show:night-harbor', { v: 1, at: T - 1000, k: 'show.2|night-harbor|2019', title: 'Night Harbor', art: TVM, part: 1, from: 'tvmaze' }]
    ])
    const get = sites(); const art = vi.fn(async () => PIC); const onSettle = vi.fn()
    const mi = make({ get, store, art, onSettle })
    await mi.load()
    // the regular queue leaves them: a miss is asked again after a month, a picture after a day
    await mi.want('movie', [movie('a')]); await mi.want('show', [harbor()])
    expect(get).not.toHaveBeenCalled()
    expect(mi.state('movie', movie('a'))).toBe('miss')
    expect(mi.state('show', harbor())).toBe('part')
    expect(mi.missing('movie', [movie('a')])).toHaveLength(1)
    const r = mi.again('movie', [movie('a')])
    expect(r).toMatchObject({ queued: 1, left: 0 })
    expect(mi.state('movie', movie('a'))).toBe('queued')
    expect(mi.missing('movie', [movie('a')])).toHaveLength(1) // listed, saying so, until it settles
    await r.done
    expect(mi.missing('movie', [movie('a')])).toEqual([])
    expect(get.mock.calls.map(c => c[0])).toEqual([cinemetaUrl('movie', { title: 'First Light' })]) // the title only, as always
    expect(mi.get('movie', movie('a'))).toMatchObject({ poster: POSTER('tt0000001'), from: 'cinemeta' })
    expect(mi.state('movie', movie('a'))).toBe('found')
    expect(onSettle).toHaveBeenCalledWith('movie', 'a')
    // a part: asked whole again (not only its picture), forced
    await mi.again('show', [harbor()]).done
    expect(get.mock.calls.at(-1)[0]).toBe(tvmazeUrl({ title: 'Night Harbor' }))
    expect(mi.get('show', harbor())).toMatchObject({ th: PIC })
    expect(mi.get('show', harbor()).part).toBeUndefined()
    // a failure of this visit
    const broken = vi.fn(async () => ({ status: 500, json: null }))
    const mi2 = make({ get: broken, onSettle })
    await mi2.want('movie', [movie('b')])
    expect(mi2.state('movie', movie('b'))).toBe('failed')
    expect(onSettle).toHaveBeenCalledWith('movie', 'b')
    await mi2.want('movie', [movie('b')])
    expect(broken).toHaveBeenCalledTimes(1) // not again this visit, unless asked
    await mi2.again('movie', [movie('b')]).done
    expect(broken).toHaveBeenCalledTimes(2)
  })

  it('nobody knows it now: a good record found before for the same question stays', async () => {
    const store = memory([['movie:a', { v: 1, at: T - DAY, k: 'movie.2|first-light|1931', title: 'First Light', poster: POSTER('tt0000001'), from: 'cinemeta' }]])
    const mi = make({ get: sites({ films: metas() }), store })
    await mi.load()
    await mi.again('movie', [movie('a')]).done
    expect(mi.get('movie', movie('a'))).toMatchObject({ poster: POSTER('tt0000001'), at: T })
  })

  it('past the visit\'s cap only what was asked for again goes on, and it is not counted', async () => {
    const get = vi.fn(async () => ok(metas()))
    const limits = { ...MEDIA_LIMITS, perVisit: 3 }
    const mi = make({ get, limits })
    const films = n => Array.from({ length: n }, (_, i) => movie('f' + i, { title: 'Film ' + i }))
    await mi.want('movie', films(5))
    expect(get).toHaveBeenCalledTimes(3) // the cap
    expect(mi.size).toBe(2)
    // parked past the cap: not "looking up", so it is "no details" with its button
    expect(mi.state('movie', films(5)[4])).toBe('idle')
    expect(mi.missing('movie', films(5)).map(f => f.id)).toContain('f4')
    const extra = [movie('x1', { title: 'Extra One' }), movie('x2', { title: 'Extra Two' })]
    const r = mi.again('movie', extra)
    expect(mi.forced('movie')).toBe(2)
    expect(mi.forced('show')).toBe(0)
    await r.done
    expect(get).toHaveBeenCalledTimes(5) // the two asked for again, not the regular ones
    expect(mi.size).toBe(2)
    expect(mi.forced()).toBe(0)
    // and the regular ones still stop at the cap
    await mi.want('movie', films(8))
    expect(get).toHaveBeenCalledTimes(5)
  })

  it('at most limits.again a press; the rest is left for the next', async () => {
    const get = vi.fn(async () => ok(metas()))
    const mi = make({ get, enabled: () => false })
    const films = Array.from({ length: 5 }, (_, i) => movie('f' + i, { title: 'Film ' + i }))
    const r = mi.again('movie', films, { limit: 3 })
    expect([r.queued, r.left]).toEqual([3, 2])
    expect(mi.size).toBe(3)
    // lookups off: nothing sent, they stay queued
    await r.done
    expect(get).not.toHaveBeenCalled()
    expect(mi.size).toBe(3)
    // already asked for again: not queued twice; the rest go now
    expect(mi.again('movie', films, { limit: 3 })).toMatchObject({ queued: 2, left: 0 })
    expect(mi.size).toBe(5)
    expect(MEDIA_LIMITS.again).toBe(200)
  })

  it('refuses what has no name to ask, and kinds it does not know', async () => {
    const get = vi.fn(async () => ok(metas()))
    const mi = make({ get })
    expect(mi.again('movie', [movie('n', { title: '' }), null]).queued).toBe(0)
    expect(mi.again('show', [harbor({ title: UNKNOWN_SHOW })]).queued).toBe(0)
    expect(mi.again('album', [lanterns({ artist: VARIOUS, year: undefined })]).queued).toBe(0)
    expect(mi.again('album', [lanterns({ artist: UNKNOWN_ARTIST })]).queued).toBe(0)
    expect((await mi.again('book', [movie('b')]).done)).toBeUndefined()
    expect(mi.state('show', harbor({ title: UNKNOWN_SHOW }))).toBe('none')
    expect(get).not.toHaveBeenCalled()
  })

  it('a host left for the visit after its failures is asked again after a press; a "too many requests" wait still holds', async () => {
    let n = 0
    const get = vi.fn(async () => (++n <= MEDIA_LIMITS.failures ? { status: 500, json: null } : ok(FILMS)))
    const mi = make({ get })
    const films = ['a', 'b', 'c', 'd'].map(id => movie(id))
    await mi.want('movie', films)
    expect(get).toHaveBeenCalledTimes(MEDIA_LIMITS.failures)
    expect(mi.state('movie', films[3])).toBe('idle') // parked behind the host, which is down: a press can take it
    await mi.again('movie', [films[0]]).done
    expect(get).toHaveBeenCalledTimes(MEDIA_LIMITS.failures + 2) // the one asked again, and the one left waiting
    // busy: see the next test
  })
  it('new work for another host does not wait out a host\'s "too many requests" wait', async () => {
    let t = 0
    const waits = []
    const sleep = vi.fn(ms => new Promise(resolve => waits.push(() => { t += ms; resolve() })))
    const get = vi.fn(async url => url.includes('cinemeta') ? { status: 429, json: null } : ok(answer(album(1, 'Ada Wren', 'Paper Lanterns', '2019-05-01'))))
    const mi = createMediaInfo({ get, sleep, now: () => t, art: async () => PIC })
    const p = mi.want('movie', [movie('a')])
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledWith(MEDIA_LIMITS.busyMs))
    mi.again('album', [lanterns()])
    await vi.waitFor(() => expect(get.mock.calls.some(([u]) => u.startsWith('https://itunes.apple.com/'))).toBe(true))
    expect(get.mock.calls.filter(([u]) => u.includes('cinemeta'))).toHaveLength(1) // Cinemeta still waits
    expect(t).toBeLessThan(MEDIA_LIMITS.busyMs)
    mi.stop()
    for (const w of waits.splice(0)) w()
    await p
  })
  it('a press on an item being asked for again already asks nothing more; a waiting one takes the picture its user now wants', async () => {
    let release
    const get = vi.fn(() => new Promise(resolve => { release = () => resolve(ok(FILMS)) }))
    const mi = make({ get })
    const r = mi.again('movie', [movie('a')])
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(mi.again('movie', [movie('a')]).queued).toBe(0) // in flight
    release(); await r.done
    expect(get).toHaveBeenCalledTimes(1)
    // an album waiting without its picture (it had its own) gets it once its user chose what is looked up
    const art = vi.fn(async () => PIC)
    const mi2 = make({ get: sites(), art, limits: { ...MEDIA_LIMITS, perVisit: 0 } })
    await mi2.want('album', [lanterns({ th: 'own' })]) // parked: the visit's cap
    expect(mi2.size).toBe(1)
    await mi2.want('album', [lanterns({ th: 'own', use: 'looked' })])
    expect(mi2.size).toBe(1) // the same entry, its place kept
    await mi2.again('album', [lanterns({ th: 'own', use: 'looked' })]).done
    expect(art).toHaveBeenCalled()
  })
  it('a press does not cut a "too many requests" wait short', async () => {
    let t = 0
    const waits = []
    // the queue's waits are held here until the test lets them go, moving the clock on
    const sleep = vi.fn(ms => new Promise(resolve => waits.push(() => { t += ms; resolve() })))
    const at = []
    let m = 0
    const busy = vi.fn(async () => { at.push(t); return ++m === 1 ? { status: 429, json: null } : ok(FILMS) })
    const mi = createMediaInfo({ get: busy, sleep, now: () => t })
    const p = mi.want('movie', [movie('a')])
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledWith(MEDIA_LIMITS.busyMs))
    expect(mi.again('movie', [movie('b')]).queued).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(busy).toHaveBeenCalledTimes(1) // nothing asked before the wait is over
    const drain = setInterval(() => waits.shift()?.(), 1)
    await p
    clearInterval(drain)
    expect(busy).toHaveBeenCalledTimes(3)
    expect(at.slice(1).every(x => x >= MEDIA_LIMITS.busyMs)).toBe(true)
  })
  it('asked for again of a host that goes down: they could not be asked, and their buttons come back', async () => {
    const get = vi.fn(async () => ({ status: 500, json: null }))
    const onSettle = vi.fn()
    const mi = make({ get, onSettle })
    const films = ['a', 'b', 'c', 'd', 'e'].map(id => movie(id))
    await mi.want('movie', []) // the view asked first
    const r = mi.again('movie', films)
    expect(mi.forced('movie')).toBe(5)
    await r.done
    expect(get).toHaveBeenCalledTimes(MEDIA_LIMITS.failures)
    expect(mi.forced('movie')).toBe(0)
    expect(films.map(f => mi.state('movie', f))).toEqual(Array(5).fill('failed'))
    expect(onSettle).toHaveBeenCalledWith('movie', 'e')
    expect(mi.size).toBe(0)
    // a later press asks again
    get.mockImplementation(async () => ok(FILMS))
    await mi.again('movie', [films[4]]).done
    expect(mi.state('movie', films[4])).toBe('found')
  })

  it('before the first want, an item not known yet is about to be asked; a record already known shows as it is', async () => {
    const store = memory([['movie:a', { v: 1, at: T, k: 'movie.2|first-light|1931', miss: 1 }]])
    const mi = make({ get: sites(), store })
    await mi.load()
    expect(mi.state('movie', movie('a'))).toBe('miss')
    expect(mi.state('movie', movie('b', { title: 'Other' }))).toBe('queued')
    await mi.want('movie', [])
    expect(mi.state('movie', movie('b', { title: 'Other' }))).toBe('idle')
    // found without a picture on either side; with one of its own it is found
    const bare = make({ get: sites({ films: metas(meta('tt0000001', 'First Light', '1931', { poster: undefined })) }) })
    await bare.want('movie', [movie('c')])
    expect(bare.state('movie', movie('c'))).toBe('nopic')
    expect(bare.state('movie', movie('c', { th: 'frame' }))).toBe('found')
    expect(bare.state('movie', movie('c', { pic: { own: undefined }, th: 'x' }))).toBe('nopic')
  })

  it('an album whose user chose what was looked up wants it, and its picture, whatever it has', async () => {
    const own = lanterns({ th: 'own', genre: 'Folk' })
    expect(wantsMedia('album', own)).toBe(false) // it has all a lookup could give
    expect(wantsMedia('album', { ...own, use: 'looked' })).toBe(true)
    const art = vi.fn(async () => PIC)
    const store = memory()
    const mi = make({ get: sites(), art, store })
    await mi.want('album', [lanterns({ th: 'own' })])
    expect(art).not.toHaveBeenCalled() // it had its own cover then
    const found = mi.get('album', lanterns())
    expect(needsPicture('album', { ...own, use: 'looked', info: found })).toBe(true)
    expect(needsPicture('album', { ...own, info: found })).toBe(false)
    expect(needsPicture('movie', { use: 'looked', info: {} })).toBe(false)
    // Apple gave no picture, or it could not be fetched lately: not asked for it on every visit
    expect(needsPicture('album', { ...own, use: 'looked', info: { ...found, art: undefined } })).toBe(false)
    expect(needsPicture('album', { ...own, use: 'looked', info: { ...found, part: 1 } })).toBe(false)
    // a later visit: its record is fresh, still it is asked for the picture
    const get2 = sites()
    const mi2 = make({ get: get2, art, store })
    await mi2.load()
    await mi2.want('album', [{ ...own, use: 'looked', info: found }])
    expect(art).toHaveBeenCalledWith(BIG)
    expect(get2).not.toHaveBeenCalled() // its picture alone: no search
    expect(mi2.get('album', lanterns()).th).toBe(PIC)
  })
  it('an album that brings all its own details: not asked, not missing, but a press or the choice asks about it', async () => {
    const own = lanterns({ th: 'own', genre: 'Folk' })
    const get = sites()
    const mi = make({ get })
    await mi.want('album', [own])
    expect(get).not.toHaveBeenCalled()
    expect(askable('album', own)).toBe(true)
    expect(askable('album', lanterns({ artist: UNKNOWN_ARTIST }))).toBe(false)
    expect(askable('album', lanterns({ artist: VARIOUS, year: undefined }))).toBe(false)
    expect(mi.state('album', own)).toBe('own')
    expect(mi.missing('album', [own])).toEqual([])
    expect(mi.again('album', [lanterns({ artist: UNKNOWN_ARTIST })]).queued).toBe(0)
    await mi.again('album', [own]).done
    expect(get).toHaveBeenCalledTimes(1)
    expect(mi.state('album', own)).toBe('found')
    expect(mi.missing('album', [own])).toEqual([])
  })

  it('what the page says of it, with what was looked up first or its own', () => {
    const info = { year: 1931, genre: 'Drama', summary: LONG, poster: POSTER('tt0000001'), from: 'cinemeta' }
    const item = { year: 1930, about: { genres: ['Comedy'], summary: 'Own words of a source.' }, info, th: 'cover' }
    expect(aboutItem('movie', item)).toEqual({ line: '', summary: '', credit: '', own: true })
    expect(aboutItem('movie', { ...item, use: 'looked', th: info.poster })).toEqual({ line: 'Drama', summary: LONG, credit: 'from Cinemeta', own: false })
    // the record lacks them: its own fill the gaps, shown here (the page shows none of its own then)
    expect(aboutItem('movie', { ...item, use: 'looked', info: { poster: info.poster, from: 'cinemeta' } })).toEqual({ line: 'Comedy', summary: 'Own words of a source.', credit: '', own: false })
    expect(aboutItem('album', { genre: 'Folk', use: 'looked', info: { from: 'apple' } })).toMatchObject({ line: 'Folk' })
    expect(aboutItem('show', { use: 'looked', info: { from: 'tvmaze' } })).toMatchObject({ line: '', summary: '' })
  })
})

describe('media info: picked by hand (matchpick.js)', () => {
  const memory = (init = []) => { const m = new Map(init); return { m, get: async k => m.get(k), put: async (k, v) => { m.set(k, v) }, del: async k => { m.delete(k) }, keys: async () => [...m.keys()] } }
  const ok = json => ({ status: 200, json })
  const T = 1e12
  const FILMS = metas(meta('tt0000001', 'First Light', '1931'))
  const movie = (id, o = {}) => ({ id, title: 'First Light', year: 1931, ...o })
  const PIC = 'data:image/jpeg;base64,AAAA'
  const page = (id, name, o = {}) => ({ meta: { ...meta(id, name, '1950'), description: '<b>A ferry</b> &amp; its keeper.  A long winter on the water.', genre: ['Drama', 'Mystery', 'Sea', 'Fourth'], ...o } })
  const TVSHOW = { id: 77, name: 'Night Harbor', premiered: '2011-04-01', ended: '2019-06-01', status: 'Ended', genres: ['Drama', 'Crime', 'Thriller'], network: { name: 'Channel Nine' }, summary: '<p>Fog.</p> <script>x</script>A coast guard story at night.', image: { medium: TVM } }
  // every by-id page and search the tests need, and nothing else
  const sites = (o = {}) => vi.fn(async url => {
    const u = new URL(url)
    if (u.pathname.startsWith('/meta/movie/')) return o.meta ? o.meta(u.pathname) : ok(page(u.pathname.slice(12, -5), 'Picked Film'))
    if (u.pathname.startsWith('/meta/series/')) return ok({ meta: { ...page(u.pathname.slice(13, -5), 'Picked Show').meta, type: 'series' } })
    if (u.host === 'api.tvmaze.com' && u.pathname.startsWith('/shows/')) return o.show ? o.show(u.pathname) : ok({ ...TVSHOW, id: +u.pathname.slice(7) })
    if (u.pathname === '/lookup') return ok(answer({ wrapperType: 'artist', artistId: 1 }, album(+u.searchParams.get('id'), 'Ada Wren', 'Salt Roads (Deluxe)', '2015-02-01')))
    if (u.host === 'api.tvmaze.com') return ok(o.tv ?? [tvshow(7, 'Night Harbor', '2019-03-01')])
    if (u.pathname.includes('/catalog/series/')) return ok(o.cm ?? metas(series('tt0000009', 'Night Harbor', '2019-')))
    if (u.host === 'itunes.apple.com') return ok(answer(album(1, 'Ada Wren', 'Paper Lanterns', '2019-05-01')))
    return ok(o.films ?? FILMS)
  })

  it('the question is the pick: the title and year no longer count; another kind\'s pick is none', () => {
    const k = askKey('movie', { title: 'First Light', year: 1931, pick: 'movie:tt0000002' })
    expect(k).toBe('movie.2|=movie:tt0000002')
    expect(askKey('movie', { title: 'Other', pick: 'movie:tt0000002' })).toBe(k)
    expect(askKey('show', { pick: 'show:tm77' })).toBe('show.2|=show:tm77')
    expect(askKey('album', { title: 'A', artist: 'B', pick: 'album:5' })).toBe('album|=album:5')
    expect(askKey('movie', { title: 'First Light', year: 1931, pick: 'show:tm77' })).toBe('movie.2|first-light|1931')
    expect(askKey('movie', { title: 'First Light', year: 1931, pick: 'movie:tt1' })).toBe('movie.2|first-light|1931')
    // a show without a name can be picked, and then asked about
    expect(askable('show', { title: UNKNOWN_SHOW, pick: 'show:tm77' })).toBe(true)
    expect(askable('show', { title: UNKNOWN_SHOW, pick: 'movie:tt0000001' })).toBe(false)
    expect(wantsMedia('album', { title: 'A', artist: UNKNOWN_ARTIST, pick: 'album:5', use: 'looked', th: 'own', year: 2001, genre: 'x' })).toBe(true)
  })

  it('by-id addresses carry the id and nothing else, and refuse anything that is not one', () => {
    expect(cinemetaMetaUrl('movie', 'tt0000002')).toBe('https://v3-cinemeta.strem.io/meta/movie/tt0000002.json')
    expect(cinemetaMetaUrl('show', 'tt0000002')).toBe('https://v3-cinemeta.strem.io/meta/series/tt0000002.json')
    expect(tvmazeShowUrl('77')).toBe('https://api.tvmaze.com/shows/77')
    expect(appleLookupUrl('5')).toBe('https://itunes.apple.com/lookup?id=5&entity=album')
    for (const f of [() => cinemetaMetaUrl('movie', 'tt1/../x'), () => cinemetaMetaUrl('movie', 'nm0000002'), () => tvmazeShowUrl('7?x=1'), () => tvmazeShowUrl(''), () => appleLookupUrl('5&term=x')]) expect(f).toThrow()
  })

  it('by-id readers: that work or null; HTML reduced to text, three genres', () => {
    const f = readCinemetaMeta(page('tt0000002', 'Picked Film'), 'movie', 'tt0000002')
    expect(f).toEqual({ title: 'Picked Film', year: 1950, genre: 'Drama, Mystery, Sea', summary: 'A ferry & its keeper. A long winter on the water.', poster: POSTER('tt0000002') })
    expect(readCinemetaMeta(page('tt0000002', 'Picked Film', { releaseInfo: undefined, year: 1951 }), 'movie', 'tt0000002').year).toBe(1951)
    expect(readCinemetaMeta(page('tt0000002', 'Picked Film'), 'movie', 'tt0000003')).toBeNull()
    expect(readCinemetaMeta(page('tt0000002', 'Picked Film'), 'show', 'tt0000002')).toBeNull() // a film is not a series
    expect(readCinemetaMeta(null, 'movie', 'tt0000002')).toBeNull()
    expect(readCinemetaMeta({ meta: { ...page('tt0000002', 'X').meta, poster: 'https://evil.example/p.jpg', genre: 'Drama' } }, 'movie', 'tt0000002')).toEqual({ title: 'X', year: 1950, summary: 'A ferry & its keeper. A long winter on the water.' })
    const s = readTvmazeShow(TVSHOW, '77')
    expect(s).toEqual({ title: 'Night Harbor', year: 2011, genre: 'Drama, Crime, Thriller', summary: 'Fog.\nA coast guard story at night.', art: TVM })
    expect(readTvmazeShow(TVSHOW, '78')).toBeNull()
    expect(readTvmazeShow([TVSHOW], '77')).toBeNull()
    const al = readAlbum(answer({ wrapperType: 'artist' }, album(5, 'Ada Wren', 'Salt Roads - Single', '2015-02-01')), '5')
    expect(al).toMatchObject({ title: 'Salt Roads', year: 2015, genre: 'Folk', art: BIG })
    expect(readAlbum(answer(album(5, 'Ada Wren', 'Salt Roads', '2015-02-01')), '6')).toBeNull()
    expect(readAlbum(answer(album('5', 'Ada Wren', 'Salt Roads', '2015-02-01')), '5')).toBeNull()
  })

  it('the picker\'s lists drop what is not what it says, cap and dedupe', () => {
    const many = Array.from({ length: 20 }, (_, n) => meta('tt00000' + String(n).padStart(2, '0'), 'Echo ' + n, String(1950 + n)))
    const cm = listCinemeta(metas(meta('tt0000001', 'Echo', '1931'), meta('tt0000001', 'Echo again', '1931'), series('tt0000002', 'A show', '2001'), meta('nm0000003', 'Person', '1931'),
      meta('tt0000004', 'x'.repeat(500), '1931', { poster: 'https://evil.example/p.jpg' }), { ...meta('tt0000005', 5, '1931') }, null, 'x', ...many), 'movie')
    expect(cm).toHaveLength(MEDIA_LIMITS.candidates)
    expect(cm[0]).toEqual({ pick: 'movie:tt0000001', title: 'Echo', year: 1931, art: POSTER('tt0000001'), from: 'cinemeta' })
    expect(cm[1]).toEqual({ pick: 'movie:tt0000004', title: 'x'.repeat(MEDIA_LIMITS.text), year: 1931, from: 'cinemeta' })
    expect(listCinemeta(metas(series('tt0000002', 'A show', '2001-')), 'show')).toEqual([{ pick: 'show:tt0000002', title: 'A show', year: 2001, art: POSTER('tt0000002'), from: 'cinemeta' }])
    expect(listCinemeta({ metas: 'x' }, 'movie')).toEqual([])
    const tv = listTvmaze([{ show: TVSHOW }, { show: { ...TVSHOW } }, { show: { ...TVSHOW, id: 78, name: 'Day Harbor', ended: null, status: 'Running', network: null, webChannel: { name: 'Stream' }, image: { medium: 'https://evil.example/x.jpg' } } },
      { show: { ...TVSHOW, id: 79, premiered: null } }, { show: { ...TVSHOW, id: -1 } }, { show: { ...TVSHOW, id: 80, name: null } }, null, { show: null }])
    expect(tv).toEqual([
      { pick: 'show:tm77', title: 'Night Harbor', year: 2011, when: '2011–2019', line: 'Channel Nine · Drama, Crime', art: TVM, from: 'tvmaze' },
      { pick: 'show:tm78', title: 'Day Harbor', year: 2011, when: '2011–', line: 'Stream · Drama, Crime', from: 'tvmaze' },
      { pick: 'show:tm79', title: 'Night Harbor', line: 'Channel Nine · Drama, Crime', art: TVM, from: 'tvmaze' }])
    expect(listTvmaze([{ show: { id: 1, name: 'Bare', premiered: '2001-01-01', ended: '2001-05-01' } }])).toEqual([{ pick: 'show:tm1', title: 'Bare', year: 2001, when: '2001', from: 'tvmaze' }])
    expect(listTvmaze('x')).toEqual([])
    expect(listTvmaze([{ show: { ...TVSHOW, id: 1234567890 } }])).toEqual([]) // longer than a pick may be
    expect(listAlbums(answer(album(1234567890123, 'Ada Wren', 'Long', '2015-02-01')))).toEqual([])
    const al = listAlbums(answer(album(5, 'Ada Wren', 'Salt Roads', '2015-02-01', { trackCount: 12 }), album(5, 'Ada Wren', 'Salt Roads', '2015-02-01'), album(6, 'Ada Wren', 'One', '2016-02-01', { trackCount: 1, artworkUrl100: 'https://evil.example/a/100x100bb.jpg' }),
      { ...album(7, 'Ada Wren', 'Song', '2016-02-01'), wrapperType: 'track' }, album(8, 7, 'No artist', 'x')))
    expect(al).toEqual([
      { pick: 'album:5', title: 'Salt Roads', year: 2015, line: 'Ada Wren · 12 tracks', art: ART.replace('100x100bb.jpg', '200x200bb.jpg'), from: 'apple' },
      { pick: 'album:6', title: 'One', year: 2016, line: 'Ada Wren · 1 track', from: 'apple' },
      { pick: 'album:8', title: 'No artist', art: ART.replace('100x100bb.jpg', '200x200bb.jpg'), from: 'apple' }])
  })

  it('a candidate\'s picture: only an address a check gives back as it is', () => {
    expect(candPicture(POSTER('tt0000001'))).toBe(POSTER('tt0000001'))
    expect(candPicture(TVM)).toBe(TVM)
    expect(candPicture(ART)).toBe(ART)
    expect(candPicture('https://covers.openlibrary.org/b/id/12-M.jpg?default=false')).toBe('https://covers.openlibrary.org/b/id/12-M.jpg?default=false')
    for (const bad of [null, 5, 'https://images.metahub.space/poster/small/tt0000001/img', TVM.replace('medium_portrait', 'original_untouched'), 'https://covers.openlibrary.org/b/id/12-L.jpg', 'https://covers.openlibrary.org/b/id/12-M.jpg?default=false&x', 'https://evil.example/x.jpg', 'javascript:alert(1)']) expect(candPicture(bad)).toBeUndefined()
  })

  it('records keep a valid id and drop another; an older record loads unchanged', () => {
    const base = { v: 1, at: 5, k: 'movie.2|x|', title: 'T', from: 'cinemeta' }
    expect(recordOf({ ...base, id: 'movie:tt0000001' })).toEqual({ ...base, id: 'movie:tt0000001' })
    for (const bad of ['movie:tt1', 'x', 5, 'movie:tt0000001/x']) expect(recordOf({ ...base, id: bad })).toEqual(base)
    expect(recordOf(base)).toEqual(base)
  })

  it('a picked film is asked for by its id, on want and on look up again, never by its name', async () => {
    const get = sites(); const store = memory()
    const mi = createMediaInfo({ get, store, sleep: async () => {}, now: () => T })
    const it = movie('m', { pick: 'movie:tt0000002' })
    await mi.want('movie', [it])
    expect(get.mock.calls.map(c => c[0])).toEqual(['https://v3-cinemeta.strem.io/meta/movie/tt0000002.json'])
    expect(mi.get('movie', it)).toMatchObject({ k: 'movie.2|=movie:tt0000002', id: 'movie:tt0000002', title: 'Picked Film', year: 1950, genre: 'Drama, Mystery, Sea', poster: POSTER('tt0000002'), from: 'cinemeta' })
    expect(mi.state('movie', it)).toBe('found')
    await mi.want('movie', [it]) // known: nothing asked
    expect(get).toHaveBeenCalledTimes(1)
    await mi.again('movie', [it]).done
    expect(get.mock.calls.map(c => c[0])).toEqual(Array(2).fill('https://v3-cinemeta.strem.io/meta/movie/tt0000002.json'))
    // another pick asks again; back to automatic asks the name again, and the picked record is not the item's
    await mi.want('movie', [{ ...it, pick: 'movie:tt0000003' }])
    expect(get.mock.calls.at(-1)[0]).toBe('https://v3-cinemeta.strem.io/meta/movie/tt0000003.json')
    const auto = movie('m')
    expect(mi.get('movie', auto)).toBeNull()
    await mi.want('movie', [auto])
    expect(get.mock.calls.at(-1)[0]).toBe(cinemetaUrl('movie', auto))
    expect(mi.get('movie', auto)).toMatchObject({ id: 'movie:tt0000001', title: 'First Light' })
    // a later visit, from the stored record of the pick: nothing asked
    const again = createMediaInfo({ get, store, sleep: async () => {}, now: () => T })
    await again.load()
    expect(again.get('movie', auto)).toMatchObject({ id: 'movie:tt0000001' })
    expect(again.get('movie', { ...it, pick: 'movie:tt0000003' })).toBeNull() // one record an item: the question it answers now
  })

  it('a picked id the site no longer knows is a miss under the pick\'s question', async () => {
    const get = sites({ meta: () => ({ status: 404, json: null }) })
    const mi = createMediaInfo({ get, sleep: async () => {}, now: () => T })
    const it = movie('m', { pick: 'movie:tt0000002' })
    await mi.want('movie', [it])
    expect(mi.state('movie', it)).toBe('miss')
    expect(mi.get('movie', it)).toBeNull()
    // another work's page answered for it: no match either
    const wrong = createMediaInfo({ get: sites({ meta: () => ok(page('tt0000009', 'Other')) }), sleep: async () => {}, now: () => T })
    await wrong.want('movie', [it])
    expect(wrong.state('movie', it)).toBe('miss')
  })

  it('a picked show at TVmaze: its page; without a picture, Cinemeta\'s poster by the picked name; a Cinemeta pick', async () => {
    const art = vi.fn(async () => PIC)
    const get = sites()
    const mi = createMediaInfo({ get, art, sleep: async () => {}, now: () => T })
    const s = { id: 'nh', title: UNKNOWN_SHOW, pick: 'show:tm77' }
    await mi.want('show', [s])
    expect(get.mock.calls.map(c => c[0])).toEqual(['https://api.tvmaze.com/shows/77'])
    expect(mi.get('show', s)).toMatchObject({ id: 'show:tm77', title: 'Night Harbor', art: TVM, th: PIC, from: 'tvmaze' })
    const bare = sites({ show: p => ok({ ...TVSHOW, id: +p.slice(7), image: null }), cm: metas(series('tt0000009', 'Night Harbor', '2011-')) })
    const mi2 = createMediaInfo({ get: bare, art, sleep: async () => {}, now: () => T })
    await mi2.want('show', [s])
    expect(bare.mock.calls.map(c => c[0])).toEqual(['https://api.tvmaze.com/shows/77', cinemetaUrl('show', { title: 'Night Harbor' })])
    expect(mi2.get('show', s)).toMatchObject({ id: 'show:tm77', title: 'Night Harbor', poster: POSTER('tt0000009'), from: 'tvmaze,cinemeta' })
    // its picture gone (404): Cinemeta's poster, asked by the picked show's name
    const gone = sites({ cm: metas(series('tt0000009', 'Night Harbor', '2011-')) })
    const mi3 = createMediaInfo({ get: gone, art: async () => null, sleep: async () => {}, now: () => T })
    await mi3.want('show', [s])
    expect(gone.mock.calls.map(c => c[0])).toEqual(['https://api.tvmaze.com/shows/77', cinemetaUrl('show', { title: 'Night Harbor' })])
    expect(mi3.get('show', s)).toMatchObject({ id: 'show:tm77', poster: POSTER('tt0000009') })
    const cm = { id: 'nh', title: 'Night Harbor', pick: 'show:tt0000005' }
    await mi.want('show', [cm])
    expect(get.mock.calls.at(-1)[0]).toBe('https://v3-cinemeta.strem.io/meta/series/tt0000005.json')
    expect(mi.get('show', cm)).toMatchObject({ id: 'show:tt0000005', title: 'Picked Show', from: 'cinemeta' })
  })

  it('a picked album: Apple\'s lookup by its id, its cover fetched', async () => {
    const art = vi.fn(async () => PIC)
    const get = sites()
    const mi = createMediaInfo({ get, art, sleep: async () => {}, now: () => T })
    const al = { id: 'a', title: 'Salt Roads', artist: 'Ada Wren', th: 'own', year: 2015, genre: 'Folk', pick: 'album:5', use: 'looked' }
    await mi.want('album', [al])
    expect(get.mock.calls.map(c => c[0])).toEqual(['https://itunes.apple.com/lookup?id=5&entity=album'])
    expect(mi.get('album', al)).toMatchObject({ id: 'album:5', title: 'Salt Roads (Deluxe)', th: PIC, from: 'apple' })
    // automatic finds keep the work's id too
    const auto = { id: 'b', title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019 }
    await mi.want('album', [auto])
    expect(mi.get('album', auto)).toMatchObject({ id: 'album:1' })
    const show = { id: 'nh', title: 'Night Harbor', year: 2019 }
    await mi.want('show', [show])
    expect(mi.get('show', show)).toMatchObject({ id: 'show:tm7' })
    const only = createMediaInfo({ get: sites({ tv: [] }), art, sleep: async () => {}, now: () => T })
    await only.want('show', [show])
    expect(only.get('show', show)).toMatchObject({ id: 'show:tt0000009', from: 'cinemeta' })
  })

  describe('a picked item\'s host waiting or down (the queue never spins)', () => {
    // enabled() is asked before every request and on every turn of the queue: a bound on it stops a queue that spins
    const bounded = () => { let n = 0; const f = vi.fn(() => ++n < 2000); return f }
    it('a show picked at Cinemeta waits for Cinemeta when it is busy, then is asked once', async () => {
      let t = T
      let busy = true
      const get = vi.fn(async url => { if (busy) { busy = false; return { status: 429, json: null } } return sites()(url) })
      const enabled = bounded()
      const mi = createMediaInfo({ get, enabled, sleep: async ms => { t += ms }, now: () => t })
      const s = { id: 'nh', title: 'Night Harbor', pick: 'show:tt0000005' }
      await mi.want('show', [s])
      expect(enabled.mock.calls.length).toBeLessThan(50)
      expect(get.mock.calls.map(c => c[0])).toEqual(Array(2).fill('https://v3-cinemeta.strem.io/meta/series/tt0000005.json'))
      expect(t - T).toBeGreaterThanOrEqual(MEDIA_LIMITS.busyMs)
      expect(mi.get('show', s)).toMatchObject({ id: 'show:tt0000005' })
    })
    it('a show picked at Cinemeta while Cinemeta is down stays waiting for resume; nothing spins', async () => {
      const get = vi.fn(async () => { throw new Error('offline') })
      const enabled = bounded()
      const mi = createMediaInfo({ get, enabled, sleep: async () => {}, now: () => T })
      for (let n = 0; n < 3; n++) await mi.candidates('movie', { title: 'Echo' })
      const s = { id: 'nh', title: 'Night Harbor', pick: 'show:tt0000005' }
      await mi.want('show', [s])
      expect(enabled.mock.calls.length).toBeLessThan(50)
      expect(get).toHaveBeenCalledTimes(3)
      expect(mi.state('show', s)).toBe('idle') // not asked: its host is down
      expect(mi.size).toBe(1)
    })
    it('a show picked at TVmaze without a picture: TVmaze is asked once while Cinemeta waits', async () => {
      let t = T
      let cmBusy = true
      const real = sites({ show: p => ok({ ...TVSHOW, id: +p.slice(7), image: null }), cm: metas(series('tt0000009', 'Night Harbor', '2011-')) })
      const get = vi.fn(async url => { if (cmBusy && url.includes('cinemeta')) { cmBusy = false; return { status: 429, json: null } } return real(url) })
      const enabled = bounded()
      const mi = createMediaInfo({ get, enabled, sleep: async ms => { t += ms }, now: () => t })
      const s = { id: 'nh', title: UNKNOWN_SHOW, pick: 'show:tm77' }
      await mi.want('show', [s])
      expect(enabled.mock.calls.length).toBeLessThan(50)
      expect(get.mock.calls.map(c => c[0])).toEqual(['https://api.tvmaze.com/shows/77', cinemetaUrl('show', { title: 'Night Harbor' }), cinemetaUrl('show', { title: 'Night Harbor' })])
      expect(mi.get('show', s)).toMatchObject({ id: 'show:tm77', poster: POSTER('tt0000009'), from: 'tvmaze,cinemeta' })
    })
    it('whatever an item waits for, a queue whose every item waits sleeps instead of spinning', async () => {
      // a film's host busy from the picker: the queue sleeps until then, never asks inside the wait
      let t = T
      const get = vi.fn(async () => ({ status: 429, json: null }))
      const enabled = bounded()
      const mi = createMediaInfo({ get, enabled, sleep: async ms => { t += ms }, now: () => t })
      await mi.candidates('movie', { title: 'Echo' })
      get.mockImplementation(sites())
      await mi.want('movie', [movie('m')])
      expect(enabled.mock.calls.length).toBeLessThan(50)
      expect(get).toHaveBeenCalledTimes(2)
      expect(t - T).toBeGreaterThanOrEqual(MEDIA_LIMITS.busyMs)
    })
    it('a picker search waiting its turn does not follow a 429 the queue was just given', async () => {
      let t = T
      const tick = () => new Promise(resolve => setTimeout(resolve, 0))
      // the queue's answer arrives while the picker waits its turn
      const get = vi.fn(async () => { await tick(); return { status: 429, json: null } })
      // a sleep lets everything else that is ready run first, as a real one would
      const mi = createMediaInfo({ get, sleep: ms => new Promise(resolve => setTimeout(() => { t += ms; resolve() }, 0)), now: () => t })
      const q = mi.want('movie', [movie('m')])
      await tick()
      expect(get).toHaveBeenCalledTimes(1) // the queue's request is out
      const c = await mi.candidates('movie', { title: 'Echo' })
      expect(c).toMatchObject({ error: 'busy', list: [] })
      expect(get.mock.calls.filter(([u]) => u.includes('Echo'))).toEqual([]) // the picker asked nothing
      get.mockImplementation(sites())
      await q
      expect(mi.get('movie', movie('m'))).toMatchObject({ title: 'First Light' })
    })
    it('back to automatic from another tab (a want, no press) asks the automatic question again', async () => {
      const get = sites()
      const mi = createMediaInfo({ get, sleep: async () => {}, now: () => T })
      await mi.want('movie', [movie('m')])
      await mi.want('movie', [movie('m', { pick: 'movie:tt0000002' })])
      expect(mi.get('movie', movie('m', { pick: 'movie:tt0000002' }))).toMatchObject({ id: 'movie:tt0000002' })
      const n = get.mock.calls.length
      await mi.want('movie', [movie('m')]) // the pick cleared by sync
      expect(get.mock.calls.length).toBe(n + 1)
      expect(mi.get('movie', movie('m'))).toMatchObject({ id: 'movie:tt0000001' })
    })
    it('a pick that arrives (by sync) for an item waiting in the queue is what it asks', async () => {
      let release
      const gate = new Promise(resolve => { release = resolve })
      const real = sites()
      const get = vi.fn(async url => { await gate; return real(url) })
      const mi = createMediaInfo({ get, sleep: async () => {}, now: () => T })
      const first = mi.want('movie', [movie('a', { title: 'A' }), movie('m')])
      const picked = movie('m', { pick: 'movie:tt0000002' })
      mi.want('movie', [picked])
      release()
      await first
      expect(get.mock.calls.map(c => c[0])).toContain('https://v3-cinemeta.strem.io/meta/movie/tt0000002.json')
      expect(mi.get('movie', picked)).toMatchObject({ id: 'movie:tt0000002' })
    })
  })

  describe('the picker\'s search', () => {
    it('sends the name typed only (an album its artist too), never the year; lists the answers', async () => {
      const get = sites({ films: metas(meta('tt0000001', 'Echo', '1931'), meta('tt0000002', 'Echo', '1990')) })
      const mi = createMediaInfo({ get, sleep: async () => {}, now: () => T })
      const r = await mi.candidates('movie', { title: 'Echo', year: 1990 })
      expect(get.mock.calls.map(c => c[0])).toEqual([cinemetaUrl('movie', { title: 'Echo' })])
      expect(get.mock.calls[0][0]).not.toContain('1990')
      expect(r).toEqual({ site: 'cinemeta', list: listCinemeta(metas(meta('tt0000001', 'Echo', '1931'), meta('tt0000002', 'Echo', '1990')), 'movie') })
      const al = await mi.candidates('album', { title: 'Paper Lanterns', artist: 'Ada Wren', year: 2019 })
      expect(get.mock.calls[1][0]).toBe(searchUrl('album', { title: 'Paper Lanterns', artist: 'Ada Wren' }))
      expect(al.site).toBe('apple')
      expect(al.list[0].pick).toBe('album:1')
      // not counted in the visit's lookups, and it leaves the queue alone
      expect(mi.size).toBe(0)
    })
    it('a show: TVmaze, Cinemeta when TVmaze knows none, or when asked for', async () => {
      const get = sites({ tv: [] })
      const mi = createMediaInfo({ get, sleep: async () => {}, now: () => T })
      const r = await mi.candidates('show', { title: 'Night Harbor' })
      expect(get.mock.calls.map(c => new URL(c[0]).host)).toEqual(['api.tvmaze.com', 'v3-cinemeta.strem.io'])
      expect(r).toMatchObject({ site: 'cinemeta', list: [{ pick: 'show:tt0000009' }] })
      const both = createMediaInfo({ get: sites(), sleep: async () => {}, now: () => T })
      expect(await both.candidates('show', { title: 'Night Harbor' })).toMatchObject({ site: 'tvmaze', list: [{ pick: 'show:tm7' }] })
      const asked = sites()
      const cm = createMediaInfo({ get: asked, sleep: async () => {}, now: () => T })
      expect(await cm.candidates('show', { title: 'Night Harbor' }, { site: 'cinemeta' })).toMatchObject({ site: 'cinemeta' })
      expect(asked.mock.calls.map(c => new URL(c[0]).host)).toEqual(['v3-cinemeta.strem.io'])
    })
    it('turned off: nothing is sent', async () => {
      const get = vi.fn()
      const mi = createMediaInfo({ get, enabled: () => false })
      expect(await mi.candidates('movie', { title: 'Echo' })).toEqual({ list: [], site: 'cinemeta', error: 'off' })
      expect(await mi.candidates('show', { title: 'Echo' })).toMatchObject({ site: 'tvmaze', error: 'off' })
      expect(await mi.candidates('album', { title: 'Echo' })).toMatchObject({ site: 'apple', error: 'off' })
      expect(get).not.toHaveBeenCalled()
    })
    it('a failure counts toward the host\'s; three leave it down; try again forgets them', async () => {
      let fail = true
      const get = vi.fn(async () => { if (fail) throw new Error('offline'); return ok(FILMS) })
      const mi = createMediaInfo({ get, sleep: async () => {}, now: () => T })
      for (let n = 0; n < 3; n++) expect(await mi.candidates('movie', { title: 'Echo' })).toMatchObject({ error: 'failed', site: 'cinemeta' })
      expect(await mi.candidates('movie', { title: 'Echo' })).toMatchObject({ error: 'down' })
      expect(get).toHaveBeenCalledTimes(3)
      // the queue leaves the host too
      await mi.want('movie', [movie('m')])
      expect(get).toHaveBeenCalledTimes(3)
      expect(mi.state('movie', movie('m'))).toBe('idle') // not asked: the host is down
      fail = false
      expect(await mi.candidates('movie', { title: 'Echo' }, { retry: true })).toMatchObject({ list: [{ pick: 'movie:tt0000001' }] })
      const answered = vi.fn(async () => ({ status: 500, json: null }))
      expect(await createMediaInfo({ get: answered, sleep: async () => {}, now: () => T }).candidates('movie', { title: 'Echo' })).toMatchObject({ error: 'failed' })
    })
    it('busy (429): says until when; try again does not end that wait, and the queue waits too', async () => {
      let t = T
      const get = vi.fn(async () => ({ status: 429, json: null }))
      const mi = createMediaInfo({ get, sleep: async ms => { t += ms }, now: () => t })
      expect(await mi.candidates('movie', { title: 'Echo' })).toEqual({ list: [], site: 'cinemeta', error: 'busy', until: T + MEDIA_LIMITS.busyMs })
      expect(await mi.candidates('movie', { title: 'Echo' }, { retry: true })).toEqual({ list: [], site: 'cinemeta', error: 'busy', until: T + MEDIA_LIMITS.busyMs })
      expect(get).toHaveBeenCalledTimes(1)
      t += MEDIA_LIMITS.busyMs
      get.mockImplementation(async () => ok(FILMS))
      expect((await mi.candidates('movie', { title: 'Echo' })).list).toHaveLength(1)
    })
    it('the picker and the queue take turns at a host: never two requests within one gap', async () => {
      let t = 0
      const at = []
      const get = vi.fn(async () => { at.push(t); return ok(FILMS) })
      // the clock moves only while someone sleeps, a little at a time, as a real one would
      const mi = createMediaInfo({ get, sleep: async ms => { await Promise.resolve(); t += ms }, now: () => t })
      const q = mi.want('movie', [movie('a', { title: 'A' }), movie('b', { title: 'B' })])
      const c1 = mi.candidates('movie', { title: 'Echo' })
      const c2 = mi.candidates('movie', { title: 'Echo two' })
      await Promise.all([q, c1, c2])
      expect(at).toHaveLength(4)
      const sorted = [...at].sort((a, b) => a - b)
      for (let n = 1; n < sorted.length; n++) expect(sorted[n] - sorted[n - 1]).toBeGreaterThanOrEqual(MEDIA_LIMITS.gaps['v3-cinemeta.strem.io'])
    })
  })
})
