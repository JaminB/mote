import { describe, it, expect } from 'vitest'
import { parseRoute, href, pivotOf, PIVOTS } from '../js/routes.js'

const HASH = '08ada5a7a6183aae1e09d831df6748d566095a10'

describe('parseRoute: the A4 table', () => {
  it.each([
    ['', { view: 'home' }],
    ['#', { view: 'home' }],
    ['#/', { view: 'home' }],
    ['#/movies', { view: 'movies' }],
    ['#/movies/', { view: 'movies' }],
    ['#/movies/heat~1995', { view: 'movie', id: 'heat~1995' }],
    ['#/movies/c/alien', { view: 'collection', id: 'alien' }],
    ['#/shows', { view: 'shows' }],
    ['#/shows/lost', { view: 'show', id: 'lost', season: null }],
    ['#/shows/lost/2', { view: 'show', id: 'lost', season: 2 }],
    ['#/shows/lost/0', { view: 'show', id: 'lost', season: 0 }],
    ['#/music', { view: 'music' }],
    ['#/music/bjork', { view: 'artist', id: 'bjork' }],
    ['#/music/bjork/bjork~homogenic', { view: 'album', artistId: 'bjork', id: 'bjork~homogenic' }],
    ['#/files', { view: 'files' }],
    ['#/videos', { view: 'movies' }]
  ])('%s', (hash, want) => expect(parseRoute(hash)).toEqual({ query: {}, ...want }))
})

describe('parseRoute: unknown and malformed', () => {
  it.each([
    '#/nope', '#view', 'movies', '#/movies/a/b', '#/movies/c/x/y', '#/movies/x/y', '#/shows/lost/two',
    '#/shows/a/1/2', '#/music/a/b/c', '#/files/x', '#/videos/x', '#//movies', '#/movies//x',
    '#/movies/%E0%', '#/music/%zz', '#magnet:%E0%A4%A'
  ])('%s routes home', hash => expect(parseRoute(hash)).toEqual({ view: 'home', query: {} }))
  it('treats no argument as home', () => expect(parseRoute()).toEqual({ view: 'home', query: {} }))
})

describe('parseRoute: torrents', () => {
  it('reads a torrent with and without a file index', () => {
    expect(parseRoute('#/t/' + HASH)).toEqual({ view: 'torrent', hash: HASH, idx: null, query: {} })
    expect(parseRoute('#/t/' + HASH + '/7')).toEqual({ view: 'torrent', hash: HASH, idx: 7, query: {} })
    expect(parseRoute('#/t/' + HASH + '/0').idx).toBe(0)
  })
  it('normalises an upper-case hash', () => {
    expect(parseRoute('#/t/' + HASH.toUpperCase()).hash).toBe(HASH)
  })
  it.each([
    '#/t/', '#/t/abc', '#/t/' + HASH + 'aa', '#/t/' + HASH + '/x', '#/t/' + HASH + '/-1', '#/t/' + HASH + '/1/2', '#/t/' + 'g'.repeat(40)
  ])('rejects %s', hash => expect(parseRoute(hash).view).toBe('home'))
})

describe('parseRoute: legacy hashes', () => {
  it('pairing', () => expect(parseRoute('#b=8080.secret')).toEqual({ view: 'pair', value: '8080.secret', query: {} }))
  it('share', () => expect(parseRoute('#m=AbC-_d')).toEqual({ view: 'share', value: 'AbC-_d', query: {} }))
  it('share, current format: a bare base64url fragment of 27 or more characters', () => {
    const v = 'AbC-_d' + 'x'.repeat(22)
    expect(parseRoute('#' + v)).toEqual({ view: 'share', value: v, v: 2, query: {} })
    expect(parseRoute('#' + 'a'.repeat(40))).toMatchObject({ view: 'share', v: 2 }) // a plain info-hash
    expect(parseRoute('#' + 'x'.repeat(26)).view).not.toBe('share')
    expect(parseRoute('#' + 'x'.repeat(30) + '/y').view).not.toBe('share')
    expect(parseRoute('#/t/' + 'a'.repeat(40)).view).not.toBe('share')
    expect(parseRoute('#b=54321.' + 'a'.repeat(32)).view).toBe('pair')
  })
  it('magnet, encoded or not', () => {
    const uri = 'magnet:?xt=urn:btih:' + HASH + '&dn=Sintel'
    expect(parseRoute('#' + uri)).toEqual({ view: 'magnet', uri, query: {} })
    expect(parseRoute('#magnet:?xt=urn:btih:' + HASH + '&dn=Sintel%20Movie').uri).toBe('magnet:?xt=urn:btih:' + HASH + '&dn=Sintel Movie')
    // like the router before it, a fully encoded "magnet%3A" is not recognised
    expect(parseRoute('#' + encodeURIComponent(uri)).view).toBe('home')
    expect(parseRoute('#MAGNET:?xt=urn:btih:' + HASH).view).toBe('magnet')
  })
})

describe('parseRoute: query', () => {
  it('reads sort and filter', () => {
    expect(parseRoute('#/movies?sort=added&f=unwatched')).toEqual({ view: 'movies', query: { sort: 'added', f: 'unwatched' } })
    expect(parseRoute('#/shows/lost/1?sort=title').query).toEqual({ sort: 'title' })
    expect(parseRoute('#/?f=x').query).toEqual({ f: 'x' })
  })
  it('ignores unknown and empty keys', () => {
    expect(parseRoute('#/movies?zzz=1&sort=&f=').query).toEqual({})
    expect(parseRoute('#/movies?').query).toEqual({})
  })
  it('does not let a ? inside an encoded id start the query', () => {
    expect(parseRoute(href.movie('what?~2001'))).toEqual({ view: 'movie', id: 'what?~2001', query: {} })
  })
})

describe('href', () => {
  it('builds every route', () => {
    expect(href.home()).toBe('#/')
    expect(href.movie('heat~1995')).toBe('#/movies/heat~1995')
    expect(href.collection('alien')).toBe('#/movies/c/alien')
    expect(href.show('lost')).toBe('#/shows/lost')
    expect(href.show('lost', 0)).toBe('#/shows/lost/0')
    expect(href.artist('bjork')).toBe('#/music/bjork')
    expect(href.album('bjork', 'bjork~homogenic')).toBe('#/music/bjork/bjork~homogenic')
    expect(href.torrent(HASH)).toBe('#/t/' + HASH)
    expect(href.torrent(HASH, 0)).toBe('#/t/' + HASH + '/0')
    expect(href.disk()).toBe('#/files/disk')
  })
  it('reads the cached-and-kept overview under files, and nothing else there', () => {
    expect(parseRoute(href.disk())).toEqual({ view: 'disk', query: {} })
    expect(pivotOf(parseRoute(href.disk()))).toBe('files')
    expect(parseRoute('#/files/disk/x').view).toBe('home')
  })
  it('builds list routes with a query', () => {
    expect(href.list('movies')).toBe('#/movies')
    expect(href.list('home')).toBe('#/')
    expect(href.list('movies', { sort: 'added', f: 'unwatched', other: 'x' })).toBe('#/movies?sort=added&f=unwatched')
    expect(href.list('shows', { sort: '', f: null })).toBe('#/shows')
    expect(href.list('music', { f: 'a b&c' })).toBe('#/music?f=a+b%26c')
    expect(parseRoute(href.list('music', { f: 'a b&c' })).query).toEqual({ f: 'a b&c' })
  })
  it.each(['a~b', 'a/b', '100%', 'x#y', 'two words', 'Amélie~2001', '千と千尋', '~/%#? '])('round-trips id %j', id => {
    expect(parseRoute(href.movie(id))).toMatchObject({ view: 'movie', id })
    expect(parseRoute(href.collection(id))).toMatchObject({ view: 'collection', id })
    expect(parseRoute(href.show(id, 3))).toMatchObject({ view: 'show', id, season: 3 })
    expect(parseRoute(href.artist(id))).toMatchObject({ view: 'artist', id })
    expect(parseRoute(href.album(id, id + '!'))).toMatchObject({ view: 'album', artistId: id, id: id + '!' })
  })
})

describe('search', () => {
  it('reads and builds the search route, the query kept verbatim', () => {
    expect(parseRoute('#/search?q=year%3A2010..2019%20alien')).toEqual({ view: 'search', query: { q: 'year:2010..2019 alien' } })
    expect(href.search('kind:movie "the wire"')).toBe('#/search?q=kind%3Amovie+%22the+wire%22')
    expect(parseRoute(href.search('kind:movie "the wire"')).query.q).toBe('kind:movie "the wire"')
    expect(href.search('')).toBe('#/search')
    expect(parseRoute('#/search/x')).toEqual({ view: 'home', query: {} })
  })
  it('underlines no pivot', () => expect(pivotOf(parseRoute('#/search'))).toBeNull())
})

describe('pivots', () => {
  it('lists the five sections with files last', () => {
    expect(PIVOTS.map(p => p[0])).toEqual(['home', 'movies', 'shows', 'music', 'files'])
    for (const [id, , link] of PIVOTS) expect(pivotOf(parseRoute(link))).toBe(id)
  })
  it.each([
    ['#/movies/x', 'movies'], ['#/movies/c/x', 'movies'], ['#/videos', 'movies'], ['#/shows/x/1', 'shows'],
    ['#/music/a', 'music'], ['#/music/a/b', 'music'], ['#/t/' + HASH, 'files'], ['#/t/' + HASH + '/1', 'files'],
    ['#b=1.2', 'home'], ['#m=x', 'home'], ['#/nope', 'home']
  ])('%s belongs to %s', (hash, pivot) => expect(pivotOf(parseRoute(hash))).toBe(pivot))
  it('copes with nothing', () => expect(pivotOf(undefined)).toBe('home'))
})
