import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseRoute, href, pivotOf, PIVOTS, DEVICE_TABS, sharedHash, launchHash, SHARED_MAX, pluginPathOk, canonicalHash, docsHref } from '../js/routes.js'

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
    ['#/playlist/_plabcdefghijkl', { view: 'playlist', id: '_plabcdefghijkl' }],
    ['#/files', { view: 'files' }],
    ['#/videos', { view: 'movies' }]
  ])('%s', (hash, want) => expect(parseRoute(hash)).toEqual({ query: {}, ...want }))
})

describe('parseRoute: unknown and malformed', () => {
  it.each([
    '#/nope', '#/playlist', '#/playlist/x', '#/playlist/_plABCDEFGHIJKL', '#/playlist/_plabcdefghijkl/x', '#view', 'movies', '#/movies/a/b', '#/movies/c/x/y', '#/movies/x/y', '#/shows/lost/two',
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
    expect(href.playlist('_plabcdefghijkl')).toBe('#/playlist/_plabcdefghijkl')
    expect(pivotOf(parseRoute('#/playlist/_plabcdefghijkl'))).toBe('music')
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

describe('audiobook routes', () => {
  it('the list, a book and its link back', () => {
    expect(parseRoute('#/audiobooks?f=authors&sort=added')).toEqual({ view: 'audiobooks', query: { f: 'authors', sort: 'added' } })
    expect(parseRoute(href.book('jane-austen~emma'))).toEqual({ view: 'book', id: 'jane-austen~emma', query: {} })
    expect(parseRoute('#/audiobooks/a/b')).toEqual({ view: 'home', query: {} })
  })
})

describe('pivots', () => {
  it('lists the six sections with files last', () => {
    expect(PIVOTS.map(p => p[0])).toEqual(['home', 'movies', 'shows', 'music', 'audiobooks', 'files'])
    for (const [id, , link] of PIVOTS) expect(pivotOf(parseRoute(link))).toBe(id)
  })
  it.each([
    ['#/movies/x', 'movies'], ['#/movies/c/x', 'movies'], ['#/videos', 'movies'], ['#/shows/x/1', 'shows'],
    ['#/music/a', 'music'], ['#/music/a/b', 'music'], ['#/audiobooks/x', 'audiobooks'], ['#/t/' + HASH, 'files'], ['#/t/' + HASH + '/1', 'files'],
    ['#b=1.2', 'home'], ['#m=x', 'home'], ['#/nope', 'home']
  ])('%s belongs to %s', (hash, pivot) => expect(pivotOf(parseRoute(hash))).toBe(pivot))
  it('copes with nothing', () => expect(pivotOf(undefined)).toBe('home'))
})

describe('sharedHash: what shared text opens', () => {
  const magnet = 'magnet:?xt=urn:btih:' + HASH + '&dn=Sintel&tr=wss%3A%2F%2Ftracker.btorrent.xyz'
  it('a magnet link, alone or inside a sentence, round-trips through the router unchanged', () => {
    for (const text of [magnet, 'look at this ' + magnet + ' nice', '"' + magnet + '"']) {
      const hash = sharedHash(text)
      expect(hash.startsWith('#magnet:')).toBe(true)
      expect(parseRoute(hash)).toEqual({ view: 'magnet', uri: magnet, query: {} })
    }
  })
  it('a Mote share link keeps only its fragment (any host: the link is all in the fragment)', () => {
    const b64 = 'CKrapaYYOq4eCdgx32dI1mYJWhA'
    expect(sharedHash('https://jaminb.github.io/mote/#' + b64)).toBe('#' + b64)
    expect(sharedHash('watch https://jaminb.github.io/mote/#' + b64 + ' tonight')).toBe('#' + b64)
    expect(sharedHash('http://127.0.0.1:8137/#m=abcDEF_-')).toBe('#m=abcDEF_-')
    expect(parseRoute(sharedHash('https://jaminb.github.io/mote/#' + b64))).toMatchObject({ view: 'share', v: 2 })
    expect(sharedHash('https://example.com/#short')).toBeNull()
  })
  it('a bare info-hash', () => {
    expect(parseRoute(sharedHash('hash: ' + HASH.toUpperCase()))).toEqual({ view: 'magnet', uri: 'magnet:?xt=urn:btih:' + HASH, query: {} })
    expect(sharedHash(HASH + 'ff')).toBeNull()
  })
  it('anything else opens nothing', () => {
    for (const t of ['', null, undefined, 'hello', 'https://example.com/page', 'magnet:', 'magnet:x']) expect(sharedHash(t)).toBeNull()
  })
})

describe('launchHash: launch data moves from the query to the fragment', () => {
  const magnet = 'magnet:?xt=urn:btih:' + HASH + '&dn=Sintel'
  it('share target text/url/title', () => {
    const r = launchHash('?title=Sintel&text=' + encodeURIComponent(magnet))
    expect(r).toEqual({ hash: sharedHash(magnet), search: '' })
    expect(launchHash('?url=' + encodeURIComponent('https://jaminb.github.io/mote/#CKrapaYYOq4eCdgx32dI1mYJWhA'))).toEqual({ hash: '#CKrapaYYOq4eCdgx32dI1mYJWhA', search: '' })
  })
  it('a protocol handler forced into the query', () => {
    expect(launchHash('?open=' + encodeURIComponent(magnet)).hash).toBe(sharedHash(magnet))
  })
  it('other query keys stay; launch keys go even when they point at nothing', () => {
    expect(launchHash('?x=1&text=hello')).toEqual({ hash: null, search: '?x=1' })
    expect(launchHash('?text=')).toEqual({ hash: null, search: '' })
  })
  it('no launch data: nothing to do', () => {
    expect(launchHash('')).toBeNull()
    expect(launchHash('?x=1')).toBeNull()
    expect(launchHash(undefined)).toBeNull()
  })
})

describe('parseRoute: #open= (the magnet: protocol handler)', () => {
  const magnet = 'magnet:?xt=urn:btih:' + HASH + '&dn=Sintel&tr=wss%3A%2F%2Ftracker.btorrent.xyz'
  it('opens the magnet exactly as #magnet: does', () => {
    expect(parseRoute('#open=' + encodeURIComponent(magnet))).toEqual({ view: 'magnet', uri: magnet, query: {} })
  })
  it('a share link handed over the same way', () => {
    expect(parseRoute('#open=' + encodeURIComponent('https://jaminb.github.io/mote/#CKrapaYYOq4eCdgx32dI1mYJWhA'))).toMatchObject({ view: 'share' })
  })
  it('anything else, or bad encoding, is home', () => {
    expect(parseRoute('#open=hello')).toEqual({ view: 'home', query: {} })
    expect(parseRoute('#open=%E0%A4%A')).toEqual({ view: 'home', query: {} })
    expect(parseRoute('#open=')).toEqual({ view: 'home', query: {} })
  })
})

describe('sharedHash: hostile input stays cheap', () => {
  it('many URLs without a share fragment are rejected in linear time', () => {
    const t0 = performance.now()
    expect(sharedHash('https://x/'.repeat(20000))).toBeNull()
    expect(parseRoute('#open=' + encodeURIComponent('https://x/'.repeat(20000)))).toEqual({ view: 'home', query: {} })
    expect(sharedHash('https://x/ '.repeat(20000))).toBeNull()
    expect(sharedHash('https://a#'.repeat(20000))).toBeNull()
    expect(performance.now() - t0).toBeLessThan(250)
  })
  it('text past the cap is not read', () => {
    const b64 = 'CKrapaYYOq4eCdgx32dI1mYJWhA'
    expect(sharedHash('x'.repeat(SHARED_MAX - 60) + ' https://jaminb.github.io/mote/#' + b64)).toBe('#' + b64)
    expect(sharedHash('x'.repeat(SHARED_MAX) + ' https://jaminb.github.io/mote/#' + b64)).toBeNull()
  })
  it('token boundaries: quotes, trailing punctuation, a second fragment character', () => {
    const b64 = 'CKrapaYYOq4eCdgx32dI1mYJWhA'
    expect(sharedHash('"https://h/#' + b64 + '".')).toBe('#' + b64)
    expect(sharedHash('(https://h/#' + b64 + '),')).toBe('#' + b64)
    expect(sharedHash('https://h/#' + b64 + '=')).toBeNull()
    expect(sharedHash('https://h/#' + b64 + 'é')).toBe('#' + b64)
    expect(sharedHash('xhttps://h/#m=abc')).toBe('#m=abc')
    // with networks offered it reads the same: a web or Mote link with something stuck before it is no network's link
    expect(sharedHash('xhttps://h/#m=abc', true)).toBe('#m=abc')
    expect(sharedHash('https://h/#nope https://h/#' + b64)).toBe('#' + b64)
  })
})

describe('backup', () => {
  it('is a tab of settings, under no pivot, with no sub-paths or query; the old address opens it', () => {
    expect(parseRoute('#/backup')).toEqual({ view: 'backup', query: {} })
    expect(parseRoute(href.backup())).toEqual({ view: 'backup', query: {} })
    expect(parseRoute('#/backup?q=x')).toEqual({ view: 'backup', query: {} })
    expect(href.backup()).toBe('#/settings/backup')
    expect(parseRoute('#/settings/backup?q=x')).toEqual({ view: 'backup', query: {} })
    expect(parseRoute('#/settings/backup/x').view).toBe('home')
    expect(parseRoute('#/backup/x')).toEqual({ view: 'home', query: {} })
    expect(pivotOf(parseRoute('#/backup'))).toBeNull()
  })
})

describe('plugins', () => {
  it('lives under settings, and plugin tabs under #/x/<id>/<tab> in the apps pivot', () => {
    expect(parseRoute('#/settings')).toEqual({ view: 'plugins', query: {} })
    expect(parseRoute('#/settings/plugins')).toEqual({ view: 'plugins', query: {} })
    expect(href.plugins()).toBe('#/settings/plugins')
    expect(href.settings()).toBe('#/settings')
    expect(parseRoute(href.plugins())).toEqual({ view: 'plugins', query: {} })
    expect(parseRoute(href.settings())).toEqual({ view: 'plugins', query: {} })
    expect(parseRoute('#/x/org.example.books/shelf')).toEqual({ view: 'plugin', pid: 'org.example.books', tab: 'shelf', path: '', query: {} })
    expect(parseRoute('#/x/org.example.books/shelf/book/abc')).toMatchObject({ path: 'book/abc' })
    // a plugin tab called as one of the settings tabs: each has an address of its own
    for (const t of ['network', 'backup', 'playback']) {
      expect(parseRoute('#/settings/' + t).view).toBe(t)
      expect(parseRoute(`#/x/org.example.${t}/${t}`)).toEqual({ view: 'plugin', pid: 'org.example.' + t, tab: t, path: '', query: {} })
    }
    expect(parseRoute(href.plugin('org.a.b', 'tab', 'a_b/c-1.x'))).toMatchObject({ pid: 'org.a.b', tab: 'tab', path: 'a_b/c-1.x' })
    expect(href.plugin('org.a.b', 'tab')).toBe('#/x/org.a.b/tab')
    expect(pivotOf(parseRoute('#/x/org.a.b/tab/1'))).toBe('apps')
    expect(pivotOf(parseRoute('#/settings/plugins'))).toBeNull()
  })
  it('still opens the old #/plugins, so a load there holds every plugin (safe start)', () => {
    expect(parseRoute('#/plugins')).toEqual({ view: 'plugins', query: {} })
    // app.js holds plugins when the first route's view is 'plugins': every form of the section must say so
    for (const h of ['#/plugins', '#/settings', '#/settings/', '#/settings/plugins', '#/settings/plugins?q=x']) expect(parseRoute(h).view, h).toBe('plugins')
  })
  it('no other settings tab reads as the plugins section, so a load there starts them as any view does', () => {
    for (const h of ['#/settings/bridge', '#/bridge', '#/settings/network', '#/settings/backup', '#/backup']) expect(parseRoute(h).view, h).not.toBe('plugins')
  })
  it('refuses malformed plugin routes', () => {
    for (const h of ['#/plugins/x', '#/x', '#/x/org.a.b', '#/x/Org/tab', '#/x/org.a.b/Tab', '#/x/org.a.b/tab/..', '#/x/org.a.b/tab/a%2Fb', '#/x/org.a.b/tab/1/2/3/4/5/6/7/8/9', '#/x/org.a.b/tab/<x>', '#/settings/nope', '#/settings/plugins/x', '#/settings/bridge/x']) {
      expect(parseRoute(h).view, h).toBe('home')
    }
  })
})

describe('apps', () => {
  it('is one pivot for every plugin tab', () => {
    expect(href.apps()).toBe('#/apps')
    expect(parseRoute('#/apps')).toEqual({ view: 'apps', query: {} })
    expect(parseRoute('#/apps/')).toEqual({ view: 'apps', query: {} })
    expect(pivotOf(parseRoute('#/apps'))).toBe('apps')
  })
  it.each(['#/apps/x', '#/apps/x/y'])('%s is home', h => expect(parseRoute(h).view).toBe('home'))
})

describe('canonicalHash: the old forms move to the new ones', () => {
  it.each([
    ['#/plugins', '#/settings/plugins'],
    ['#/plugins/', '#/settings/plugins'],
    ['#/plugins?q=x', '#/settings/plugins?q=x'],
    ['#/bridge', '#/settings/bridge'],
    ['#/bridge?sort=a', '#/settings/bridge?sort=a'],
    ['#/backup', '#/settings/backup'],
    ['#/backup/', '#/settings/backup'],
    ['#/bridges', '#/devices'],
    ['#/on/a1b2c3d4', '#/devices/a1b2c3d4'],
    ['#/on/a1b2c3d4/', '#/devices/a1b2c3d4']
  ])('%s -> %s, the same view', (old, now) => {
    expect(canonicalHash(old)).toBe(now)
    expect(parseRoute(now)).toEqual(parseRoute(old))
  })
  it.each([
    '', '#', '#/', '#/devices', '#/settings', '#/settings/plugins', '#/apps', '#/movies', '#/plugins/x', '#/on/A1B2C3D4',
    '#/on/a1b2c3d4/x', '#/bridges/x', '#b=1.2', '#j=1.2.3.4', '#m=abc', '#magnet:?xt=urn:btih:' + HASH, '#' + 'A'.repeat(27), null, undefined
  ])('%j is left alone', h => expect(canonicalHash(h)).toBeNull())
  it('every link the page builds is already canonical', () => {
    for (const h of [href.plugins(), href.bridge(), href.network(), href.backup(), href.bridges(), href.on('a1b2c3d4'), href.apps(), href.devices(), href.devices('nearby'), href.settings()]) expect(canonicalHash(h), h).toBeNull()
  })
})

describe('routes: a plugin\'s own path, the same rule wherever it is made or read', () => {
  it('takes up to eight segments of up to 64 safe characters', () => {
    expect(pluginPathOk('')).toBe(true)
    expect(pluginPathOk('book/3')).toBe(true)
    expect(pluginPathOk('a/'.repeat(7) + 'a')).toBe(true)
    expect(pluginPathOk('a/'.repeat(8) + 'a')).toBe(false)
    expect(pluginPathOk('x'.repeat(64))).toBe(true)
    expect(pluginPathOk('x'.repeat(65))).toBe(false)
    for (const bad of ['../x', 'a/./b', 'a//b', '/a', 'a/', 'a b', 'a%2Fb', 5, null]) expect(pluginPathOk(bad), String(bad)).toBe(false)
  })
  it('every path it accepts survives the trip through a link', () => {
    for (const p of ['book/3', 'a/'.repeat(7) + 'a', 'x'.repeat(64), 'a.b~c-d_e']) {
      expect(parseRoute(href.plugin('org.example.x', 'books', p))).toMatchObject({ view: 'plugin', path: p })
    }
  })
})

describe('bridge', () => {
  it('network, how it connects, is a tab of its own', () => {
    expect(href.network()).toBe('#/settings/network')
    expect(parseRoute('#/settings/network')).toEqual({ view: 'network', query: {} })
    expect(parseRoute('#/settings/network/x').view).toBe('home')
    expect(href.playback()).toBe('#/settings/playback')
    expect([href.reading(), parseRoute(href.reading()).view, parseRoute('#/settings/reading/x').view]).toEqual(['#/settings/reading', 'reading', 'home'])
    expect(parseRoute('#/settings/playback/x').view).toBe('home')
    expect(pivotOf(parseRoute('#/settings/network'))).toBeNull()
  })
  it('has its own page under settings, under no pivot', () => {
    expect(href.bridge()).toBe('#/settings/bridge')
    expect(parseRoute('#/settings/bridge')).toEqual({ view: 'bridge', query: {} })
    expect(parseRoute('#/bridge')).toEqual({ view: 'bridge', query: {} })
    expect(parseRoute(href.bridge())).toEqual({ view: 'bridge', query: {} })
    expect(parseRoute('#/bridge/x')).toEqual({ view: 'home', query: {} })
    expect(pivotOf(parseRoute('#/bridge'))).toBeNull()
    expect(pivotOf(parseRoute(href.bridge()))).toBeNull()
  })
})

describe('other bridges', () => {
  const KEY = '3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40'
  const CODE = '192.168.1.20.6683.' + KEY

  it('opens the devices view, its panes and one bridge by its id', () => {
    expect(href.devices()).toBe('#/devices')
    expect(href.bridges()).toBe('#/devices')
    expect(href.devices('nearby')).toBe('#/devices/nearby')
    expect(href.devices('sharing')).toBe('#/devices/sharing')
    expect(href.on('a1b2c3d4')).toBe('#/devices/a1b2c3d4')
    expect(parseRoute('#/devices')).toEqual({ view: 'bridges', tab: 'libraries', query: {} })
    expect(parseRoute('#/devices/nearby')).toEqual({ view: 'bridges', tab: 'nearby', query: {} })
    expect(parseRoute('#/devices/sharing')).toEqual({ view: 'bridges', tab: 'sharing', query: {} })
    for (const t of DEVICE_TABS) expect(parseRoute(href.devices(t))).toEqual({ view: 'bridges', tab: t, query: {} })
    expect(parseRoute(href.on('a1b2c3d4'))).toEqual({ view: 'on', id: 'a1b2c3d4', query: {} })
  })

  it('still opens the old forms', () => {
    expect(parseRoute('#/bridges')).toEqual({ view: 'bridges', tab: 'libraries', query: {} })
    expect(parseRoute('#/on/a1b2c3d4')).toEqual({ view: 'on', id: 'a1b2c3d4', query: {} })
  })

  it.each([
    '#/on', '#/on/A1B2C3D4', '#/on/a1b2c3d', '#/on/a1b2c3d4e', '#/on/../x', '#/on/a1b2c3d4/x', '#/bridges/x',
    '#/devices/x/y', '#/devices/A1B2C3D4', '#/devices/a1b2c3d', '#/devices/libraries', '#/devices/nearby/x', '#/devices/a1b2c3d4/x', '#/devices/x'
  ])('%s is home', h => {
    expect(parseRoute(h).view).toBe('home')
  })

  it('underlines the devices pivot for every bridge and the devices view', () => {
    expect(pivotOf({ view: 'on', id: 'a1b2c3d4' })).toBe('devices')
    expect(pivotOf({ view: 'bridges', tab: 'nearby' })).toBe('devices')
    expect(pivotOf(parseRoute('#/devices/sharing'))).toBe('devices')
  })

  it('an old join link made on the bridges page opens the same join dialog', () => {
    // a page before this one handed out links on #/bridges: the fragment is replaced, never kept
    expect(parseRoute('#j=' + CODE)).toEqual({ view: 'join', value: CODE, query: {} })
    expect(canonicalHash('#j=' + CODE)).toBeNull()
  })

  it('takes a join link only as a join link, never as a share link', () => {
    expect(parseRoute('#j=' + CODE)).toEqual({ view: 'join', value: CODE, query: {} })
    expect(sharedHash('https://example.org/mote/#j=' + CODE)).toBe(null)
    expect(launchHash('?text=' + encodeURIComponent('https://example.org/#j=' + CODE))).toEqual({ hash: null, search: '' })
    expect(parseRoute('#' + CODE).view).toBe('home')
  })
})

describe('docsHref: the app\'s links into docs/', () => {
  it.each([
    [[], 'docs/'],
    [['bridge'], 'docs/#/bridge'],
    [['bridge', 'settings'], 'docs/#/bridge/settings'],
    [['getting-started', ''], 'docs/#/getting-started'],
    [['bridge', 'Bad Anchor'], 'docs/#/bridge'],
    [['../x'], 'docs/'],
    [['Bridge'], 'docs/'],
    [['a/b'], 'docs/']
  ])('%j -> %s', (args, want) => expect(docsHref(...args)).toBe(want))
})

describe('this device as a remote (#/remote)', () => {
  it('is a view of its own, under no pivot', () => {
    expect(parseRoute(href.remote())).toEqual({ view: 'remote', query: {} })
    expect(parseRoute('#/remote/')).toEqual({ view: 'remote', query: {} })
    expect(pivotOf(parseRoute('#/remote'))).toBeNull()
  })
  it('the installed Mote offers it as a shortcut', () => {
    const m = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'))
    expect(m.shortcuts).toEqual([{ name: 'Remote', url: './' + href.remote() }])
  })
  it('has nothing under it', () => expect(parseRoute('#/remote/x').view).toBe('home'))
})

describe('an ebook (#/read/<hash>/<index>)', () => {
  it('has an address, under no pivot', () => {
    expect(parseRoute(href.read(HASH, 3))).toEqual({ view: 'read', hash: HASH, idx: 3, query: {} })
    expect(parseRoute('#/read/' + HASH.toUpperCase() + '/0').hash).toBe(HASH)
    expect(pivotOf(parseRoute(href.read(HASH, 3)))).toBeNull()
  })
  it.each(['#/read', '#/read/' + HASH, '#/read/x/1', '#/read/' + HASH + '/x', '#/read/' + HASH + '/1/2', '#/read/' + HASH + '/-1'])('%s is not one', hash => expect(parseRoute(hash).view).toBe('home'))
})
