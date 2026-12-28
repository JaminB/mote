import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { validateDefinition } from '../js/source-def.js'
import { createSource, buildRequest, fill, walkPath, parseSize, extractHash, testCondition, RUN_LIMITS } from '../js/source-run.js'
import { parsePath } from '../js/source-def.js'
import { compilePattern } from '../js/source-regex.js'
import { bencode } from './pluginkit.js'

const hosts = ['example.org']
const H = 'a'.repeat(40)
const sha1 = async b => createHash('sha1').update(b).digest('hex')

// a source over a fake site: answers by address (a function may answer anything)
function site (answers) {
  const asked = []
  const fetch = async req => {
    asked.push(req)
    const key = Object.keys(answers).find(k => req.url === k || req.url.startsWith(k + '?'))
    const a = typeof answers[key] === 'function' ? answers[key](req) : answers[key]
    if (a === undefined) return { status: 404, url: req.url, type: 'text/plain', body: '' }
    if (a instanceof Uint8Array) return { status: 200, url: req.url, type: 'application/x-bittorrent', body: a }
    if (a && a.status) return { url: req.url, type: 'text/plain', body: '', ...a }
    const json = typeof a !== 'string'
    return { status: 200, url: req.url, type: json ? 'application/json' : /^\s*<\?xml|<rss/.test(a) ? 'application/xml' : 'text/html', body: json ? JSON.stringify(a) : a }
  }
  return { fetch, asked }
}
function source (json, answers, opts = {}) {
  const r = validateDefinition(json, { hosts: opts.hosts || hosts })
  if (!r.def) throw new Error(r.errors.join('; '))
  const s = site(answers)
  return { src: createSource(r.def, { fetch: s.fetch, hosts: opts.hosts || hosts, sleep: async () => {}, sha1, ...opts.deps }), asked: s.asked }
}
const def = (over = {}) => ({
  'mote-source': 1,
  id: 'demo',
  name: 'Demo',
  description: 'test',
  kinds: ['movie', 'other'],
  requests: { search: { url: 'https://example.org/api', query: { q: '{query}', p: '{page}' }, response: 'json' } },
  search: { request: 'search', paging: { type: 'page', max: 3 }, rows: 'results', fields: { title: 'name', infoHash: 'hash' } },
  ...over
})

describe('source-run: building requests', () => {
  const r = (url, extra = {}) => validateDefinition(def({ requests: { search: { url, response: 'json', ...extra } }, search: { request: 'search', rows: 'r', fields: { title: 't' } } }), { hosts }).def.requests.search
  it('encodes every slot as one path segment and fills query parameters', () => {
    const req = buildRequest(r('https://example.org/s/{query}', { query: { q: '{query}', n: 5 } }), { query: 'a/b?c#d@e:f' }, hosts)
    expect(req.url).toBe('https://example.org/s/a%2Fb%3Fc%23d%40e%3Af?q=a%2Fb%3Fc%23d%40e%3Af&n=5')
    expect(req).toMatchObject({ method: 'GET', body: null, as: 'text', maxBytes: 2 * 1024 * 1024 })
  })
  it('refuses empty, dot-only and over-long slot values', () => {
    const t = r('https://example.org/s/{query}')
    expect(() => buildRequest(t, { query: '' }, hosts)).toThrow('needs a value')
    expect(() => buildRequest(t, { query: '..' }, hosts)).toThrow('cannot be ".."')
    expect(() => buildRequest(t, { query: 'x'.repeat(1001) }, hosts)).toThrow('too long')
    expect(buildRequest(t, { query: ['first', 'second'] }, hosts).url).toBe('https://example.org/s/first')
  })
  it('a whole-address slot must be https on a declared host', () => {
    const w = { whole: 'row.torrent', query: [], headers: {}, method: 'GET', maxBytes: 1024 }
    expect(buildRequest(w, { 'row.torrent': 'https://cdn.example.org/x.torrent' }, ['*.example.org']).url).toBe('https://cdn.example.org/x.torrent')
    for (const bad of ['https://evil.test/x', 'http://example.org/x', 'https://u@example.org/', 'https://example.org:444/', 'javascript:alert(1)', '//evil.test/x', null]) {
      expect(() => buildRequest(w, { 'row.torrent': bad }, hosts)).toThrow()
    }
  })
  it('POST bodies: form and JSON', () => {
    const f = buildRequest(r('https://example.org/s', { method: 'POST', form: { q: '{query}' } }), { query: 'a b' }, hosts)
    expect(f).toMatchObject({ method: 'POST', body: 'q=a+b', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    const j = buildRequest(r('https://example.org/s', { method: 'POST', json: { q: '{query}' } }), { query: 'a"b' }, hosts)
    expect(j).toMatchObject({ body: '{"q":"a\\"b"}', headers: { 'content-type': 'application/json' } })
  })
  it('re-checks the host even for a template it built itself', () => {
    expect(() => buildRequest(r('https://example.org/'), {}, ['other.org'])).toThrow('not one of the plugin\'s declared hosts')
    expect(buildRequest({ url: 'https://example.org', query: [], headers: {} }, {}, hosts).url).toBe('https://example.org/')
  })
  it('fill and walkPath', () => {
    expect(fill('{a}-{b}-{c.d}', { a: 1, b: ['x', 'y'], 'c.d': null })).toBe('1-x-')
    const root = { a: [{ b: 1 }, { b: 2 }, { c: 3 }], o: { x: 1, y: 2 } }
    expect(walkPath(root, root, parsePath('a[*].b'))).toEqual([1, 2])
    expect(walkPath(root, root, parsePath('a[-1].c'))).toEqual([3])
    expect(walkPath(root, root, parsePath('a[9]'))).toEqual([])
    expect(walkPath(root, root, parsePath('o[*]'))).toEqual([1, 2])
    expect(walkPath(root, { z: 1 }, parsePath('$.o.x'))).toEqual([1])
    expect(walkPath(root, root, parsePath('a[*]'), 2)).toHaveLength(2)
    expect(walkPath(root, root, parsePath('toString'))).toEqual([]) // own keys only
    expect(walkPath(root, root, parsePath('a.b'))).toEqual([])
  })
  it('sizes, hashes and conditions', () => {
    expect(['1.4 GB', '700 MiB', '1,234 KB', '12 bytes', '5', '3.5 GiB', '2,5 MB', 1024, -1, 'lots'].map(x => parseSize(x))).toEqual([1503238554, 734003200, 1263616, 12, 5, 3758096384, 2621440, 1024, null, null])
    expect(parseSize('1 GB', true)).toBe(1e9)
    expect(parseSize('1 GiB', true)).toBe(1073741824)
    expect(extractHash('magnet:?xt=urn:btih:' + H.toUpperCase() + '&dn=x')).toBe(H)
    expect(extractHash('hash: ' + H + ' ok')).toBe(H)
    expect(extractHash('x' + H)).toBe(null)
    expect(extractHash('nothing')).toBe(null)
    const rx = (p, f) => compilePattern(p, f)
    const t = (c, v, vars = {}) => testCondition(c, v, vars, rx)
    expect(t({ op: 'present', arg: true }, ['', 'x'])).toBe(true)
    expect(t({ op: 'present', arg: false }, [])).toBe(true)
    expect(t({ op: 'equals', arg: 'Movie' }, 'movie')).toBe(true)
    expect(t({ op: 'in', arg: ['a', 'b'] }, ['', 'B'])).toBe(true)
    expect(t({ op: 'above', arg: 5 }, '1,000 seeds')).toBe(true)
    expect(t({ op: 'below', arg: 5 }, 'none')).toBe(false)
    expect(t({ op: 'contains', arg: '{query}' }, ['Debian 13', 'netinst'], { query: 'debian NETINST' })).toBe(true)
    expect(t({ op: 'contains', arg: '{query}' }, null, { query: 'x' })).toBe(false)
    expect(t({ op: 'matches', arg: '^\\d+$', not: true }, 'abc')).toBe(true)
    expect(t({ op: 'matches', arg: 'x' }, '')).toBe(false)
  })
})

describe('source-run: what a definition says of every row', () => {
  it('constants and what is made from the id; nothing that could depend on the answer', () => {
    const { src } = source(def({ search: { request: 'search', rows: 'results', fields: {
      title: 'name',
      id: 'key',
      infoHash: 'hash',
      studio: { const: 'Example' },
      url: { field: 'id', pipe: [{ prefix: 'https://example.org/details/' }] },
      language: { first: [{ const: 'fr', if: [{ present: true, value: 'french' }] }, { const: 'en' }] },
      year: { const: 1950, if: [{ present: true, value: 'old' }] },
      artist: { first: ['by', { const: 'nobody' }] },
      author: { field: 'artist' }
    } } }), {})
    expect(src.fixed(src.def.search, 'x9')).toEqual({ id: 'x9', studio: 'Example', url: 'https://example.org/details/x9' })
    expect(src.fixed(null, 'x9')).toEqual({ id: 'x9' })
  })
})

describe('source-run: searching', () => {
  it('reads rows and fields, pages, and knows when there is more', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ name: 'Film ' + i, hash: H }))
    const { src, asked } = source(def(), { 'https://example.org/api': rows.length && { results: rows } })
    const r = await src.search({ query: 'film', page: 1 })
    expect(r.items).toHaveLength(50)
    expect(r.more).toBe(true)
    expect(r.items[0]).toEqual({ title: 'Film 0', infoHash: H })
    expect(asked[0].url).toBe('https://example.org/api?q=film&p=1')
    const r3 = await src.search({ query: 'film', page: 3 })
    expect(r3.more).toBe(false) // the definition's max
    expect((await src.search({ query: 'film', page: 4 })).items).toEqual([])
    expect(asked).toHaveLength(2)
  })
  it('a var can turn the year and resolution into clauses, and drop itself when there are none', async () => {
    const vars = {
      yc: { var: 'year', pipe: [{ prefix: ' year:' }], if: [{ present: true, value: { var: 'year' } }] },
      rc: { var: 'res', pipe: [{ prefix: ' res:' }], if: [{ present: true, value: { var: 'res' } }] }
    }
    const { src, asked } = source(def({
      requests: { search: { url: 'https://example.org/api', query: { q: 'a{yc}{rc}b', p: '{page}' }, response: 'json' } },
      search: { request: 'search', vars, rows: 'results', fields: { title: 'name' } }
    }), { 'https://example.org/api': { results: [{ name: 'A' }] } })
    await src.search({ query: 'film', year: '2010', res: '1080p', page: 1 })
    expect(new URL(asked[0].url).searchParams.get('q')).toBe('a year:2010 res:1080pb')
    await src.search({ query: 'film', page: 1 })
    expect(new URL(asked[1].url).searchParams.get('q')).toBe('ab')
  })
  it('a search whose words all fall away (only operators or brackets) asks the site nothing', async () => {
    const vars = { terms: { var: 'query', pipe: [{ replace: { pattern: '\\b(?:AND|OR)\\b|[()]', with: ' ' } }, 'collapse'] } }
    const { src, asked } = source(def({
      requests: { search: { url: 'https://example.org/api', query: { q: '({terms})' }, response: 'json' } },
      search: { request: 'search', vars, rows: 'results', fields: { title: 'name' } }
    }), { 'https://example.org/api': { results: [{ name: 'A' }] } })
    expect(await src.search({ query: 'OR ()' })).toEqual({ items: [], more: false })
    expect(asked).toHaveLength(0)
    expect((await src.search({ query: 'film OR' })).items).toEqual([{ title: 'A' }])
    expect(new URL(asked[0].url).searchParams.get('q')).toBe('(film)')
  })
  it('drops rows without a title and fields that do not fit, and says which', async () => {
    const { src } = source(def({ search: { request: 'search', rows: 'results', fields: { title: 'name', year: 'y', infoHash: 'hash' } } }), { 'https://example.org/api': { results: [{ name: '' }, { name: 'A', y: 'soon', hash: 'nothex' }, 'scalar', { name: 'B', y: 2001 }] } })
    const r = await src.search({ query: 'x' })
    expect(r.items).toEqual([{ title: 'A' }, { title: 'B', year: 2001 }])
    expect(r.dropped).toEqual([['year', 'infoHash'], []])
    expect(r.more).toBe(false)
    expect((await src.search({ query: 'x', page: 2 })).items).toEqual([]) // no paging: one page
  })
  it('kinds and sorts: mapped, and a kind the site does not have asks nothing', async () => {
    const { src, asked } = source(def({
      requests: { search: { url: 'https://example.org/api', query: { q: '{query} {kind}', s: '{sort}' }, response: 'json' } },
      search: { request: 'search', kinds: { '*': 'all', movie: 'type:film' }, sorts: { '*': 'new', top: 'popular' }, rows: 'results', fields: { title: 'name' } }
    }), { 'https://example.org/api': { results: [] } })
    await src.search({ query: 'x' })
    await src.search({ query: 'x', kind: 'movie', sort: 'top' })
    await src.search({ query: 'x', sort: 'weird' })
    expect((await src.search({ query: 'x', kind: 'album' })).items).toEqual([])
    expect(asked.map(a => new URL(a.url).search)).toEqual(['?q=x+all&s=new', '?q=x+type%3Afilm&s=popular', '?q=x+all&s=new'])
  })
  it('offset paging with a total', async () => {
    const { src, asked } = source(def({
      requests: { search: { url: 'https://example.org/api', query: { q: '{query}', o: '{offset}' }, response: 'json' } },
      search: { request: 'search', paging: { type: 'offset', size: 2, start: 0, total: '$.count', max: 5 }, rows: 'results', fields: { title: 'name' } }
    }), { 'https://example.org/api': { count: '5', results: [{ name: 'a' }, { name: 'b' }] } })
    expect((await src.search({ query: 'x', page: 1 })).more).toBe(true)
    expect((await src.search({ query: 'x', page: 3 })).more).toBe(false)
    expect(asked.map(a => new URL(a.url).searchParams.get('o'))).toEqual(['0', '4'])
  })
  it('cursor paging: page n only after page n-1', async () => {
    const { src, asked } = source(def({
      requests: { search: { url: 'https://example.org/api', query: { c: '{cursor}' }, response: 'json' } },
      search: { request: 'search', paging: { type: 'cursor', from: '$.next', max: 3 }, rows: 'results', fields: { title: 'name' } }
    }), { 'https://example.org/api': req => ({ next: new URL(req.url).searchParams.get('c') + 'z', results: [{ name: 'a' }] }) })
    await expect(src.search({ query: 'q', page: 2 })).rejects.toThrow('only be read after page 1')
    expect((await src.search({ query: 'q', page: 1 })).more).toBe(true)
    expect((await src.search({ query: 'q', page: 2 })).more).toBe(true)
    expect((await src.search({ query: 'q', page: 3 })).more).toBe(false)
    expect(asked.map(a => new URL(a.url).searchParams.get('c'))).toEqual(['', 'z', 'zz'])
  })
  it('vars: worked out before the request from the query', async () => {
    const { src, asked } = source(def({
      requests: { search: { url: 'https://example.org/s/{terms}', response: 'json' } },
      search: { request: 'search', vars: { terms: { var: 'query', pipe: ['lower', { replace: { pattern: '\\s+', with: '-' } }] } }, rows: 'results', fields: { title: 'name' } }
    }), { 'https://example.org/s/big-buck-bunny': { results: [{ name: 'x' }] } })
    expect((await src.search({ query: 'Big  Buck Bunny' })).items).toHaveLength(1)
    expect(asked[0].url).toBe('https://example.org/s/big-buck-bunny')
  })
  it('keep: filters rows, scanning past the limit for matches', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ name: i % 100 === 0 ? 'Debian ' + i : 'other ' + i }))
    const { src } = source(def({ search: { request: 'search', rows: 'results', limit: 2, keep: [{ field: 'title', contains: '{query}' }], fields: { title: 'name' } } }), { 'https://example.org/api': { results: rows } })
    expect((await src.search({ query: 'debian' })).items).toEqual([{ title: 'Debian 0' }, { title: 'Debian 100' }])
  })
  it('lists', async () => {
    const { src, asked } = source(def({
      requests: { feed: { url: 'https://example.org/feed', query: { s: '{sort}' }, response: 'json' } },
      search: undefined,
      lists: { latest: { request: 'feed', label: 'latest', sorts: { '*': 'date' }, rows: 'items', fields: { title: 'name' } } }
    }), { 'https://example.org/feed': { items: [{ name: 'a' }] } })
    expect((await src.list('latest')).items).toEqual([{ title: 'a' }])
    expect(asked[0].url).toBe('https://example.org/feed?s=date')
    await expect(src.list('nope')).rejects.toThrow('has no list "nope"')
    await expect(src.search({ query: 'x' })).rejects.toThrow('has no search')
  })
  it('waits the site\'s delay between requests, one at a time', async () => {
    const waits = []
    let t = 0
    const { src } = source(def({ delay: 1000 }), { 'https://example.org/api': { results: [] } }, { deps: { now: () => t, sleep: async ms => { waits.push(ms); t += ms } } })
    await Promise.all([src.search({ query: 'a' }), src.search({ query: 'b' })])
    await src.search({ query: 'c' })
    expect(waits).toEqual([1000, 1000])
  })
  it('a clock stepping back never makes the wait longer than the delay', async () => {
    const waits = []
    let t = 3600000
    const { src } = source(def({ delay: 1000 }), { 'https://example.org/api': { results: [] } }, { deps: { now: () => t, sleep: async ms => { waits.push(ms); t += ms } } })
    await src.search({ query: 'a' })
    t -= 3600000 // the system clock is corrected back an hour
    await src.search({ query: 'b' })
    expect(waits).toEqual([1000])
  })
})

describe('source-run: HTML and XML answers', () => {
  it('reads rows by selector, attributes, every match, and relative links', async () => {
    const html = '<ul><li class="r"><a href="/t/1">One</a><b>1.5 GB</b><i>x</i><i>y</i></li><li class="r"><a href="https://example.org/t/2">Two</a></li></ul>'
    const { src } = source(def({
      requests: { search: { url: 'https://example.org/find', query: { q: '{query}' }, response: 'html' } },
      search: { request: 'search', rows: 'li.r', fields: { title: 'a', url: { select: 'a', attr: 'href', pipe: ['url'] }, size: { select: 'b', pipe: ['size'] }, genres: { select: 'i', all: true }, id: { attr: 'class' } } }
    }), { 'https://example.org/find': html })
    const r = await src.search({ query: 'x' })
    expect(r.items).toEqual([
      { title: 'One', url: 'https://example.org/t/1', size: 1610612736, genres: ['x', 'y'], id: 'r' },
      { title: 'Two', url: 'https://example.org/t/2', id: 'r' }
    ])
  })
  it('reads RSS', async () => {
    const rss = '<?xml version="1.0"?><rss><channel><item><title>Debian</title><link>https://example.org/d.torrent</link><pubDate>Tue, 10 Jun 2025 10:00:00 GMT</pubDate></item></channel></rss>'
    const { src } = source(def({
      requests: { feed: { url: 'https://example.org/feed.xml', response: 'xml' } },
      search: { request: 'feed', rows: 'item', fields: { title: 'title', torrent: 'link', uploaded: { select: 'pubDate', pipe: [{ date: 'rfc2822' }] } } }
    }), { 'https://example.org/feed.xml': rss })
    expect((await src.search({ query: '' })).items).toEqual([{ title: 'Debian', torrent: 'https://example.org/d.torrent', uploaded: '2025-06-10T10:00:00Z' }])
  })
})

describe('source-run: transforms', () => {
  const run = async (value, pipe, field = 'title') => {
    const { src } = source(def({ search: { request: 'search', rows: 'results', fields: { title: { const: 'T' }, ...(field === 'title' ? {} : {}), [field === 'title' ? 'summary' : field]: { path: 'v', pipe } } } }), { 'https://example.org/api': { results: [{ v: value }] } }, { deps: { now: () => Date.UTC(2025, 0, 10) } })
    const r = await src.search({ query: 'x' })
    return r.items[0]?.[field === 'title' ? 'summary' : field]
  }
  it('text transforms', async () => {
    expect(await run('  a  b ', ['trim'])).toBe('a b')
    expect(await run('a \n b', ['collapse'])).toBe('a b')
    expect(await run('Ab', ['lower'])).toBe('ab')
    expect(await run('Ab', ['upper'])).toBe('AB')
    expect(await run('<p>Hi &amp; <b>bye</b></p>', ['text'])).toBe('Hi & bye')
    expect(await run('b', [{ prefix: 'a' }, { suffix: 'c' }])).toBe('abc')
    expect(await run('a(b)c', [{ remove: '()' }])).toBe('abc')
    expect(await run('a-b', [{ replace: ['-', '+'] }])).toBe('a+b')
    expect(await run('Doe, John', [{ replace: { pattern: '^(\\w+), (\\w+)$', with: '$2 $1' } }])).toBe('John Doe')
    expect(await run('Sintel (2010)', [{ match: '\\((\\d{4})\\)' }])).toBe('2010')
    expect(await run('Sintel', [{ match: { pattern: 'x' } }])).toBe(undefined)
    expect(await run('abcdef', [{ truncate: 3 }])).toBe('abc')
  })
  it('list transforms', async () => {
    expect(await run('a, b, , c', [{ split: ',' }, { join: '|' }])).toBe('a|b|c')
    expect(await run(['a', 'b', 'c'], [{ pick: -1 }])).toBe('c')
    expect(await run(['a', 'b'], [{ pick: 5 }, { default: 'none' }])).toBe('none')
    expect(await run('x', [{ pick: 0 }])).toBe('x')
    expect(await run('x', [{ pick: 2 }, { default: 'd' }])).toBe('d')
    expect(await run(['a', 'b'], ['first'])).toBe('a')
    expect(await run(['a', 'b'], ['last'])).toBe('b')
    expect(await run('x', ['first', 'last'])).toBe('x')
    expect(await run(['a', 'a', 'b'], ['unique', { join: '' }])).toBe('ab')
    expect(await run(['a', '', 'b'], ['compact', { limit: 1 }, { join: '' }])).toBe('a')
    expect(await run(['a', 'b'], ['count', { prefix: 'n=' }])).toBe('n=2')
    expect(await run('', ['count'])).toBe('0')
    expect(await run('t1 t22 t333', [{ match: { pattern: 't(\\d+)', all: true } }, { join: ',' }])).toBe('1,22,333')
    expect(await run(['ab', 'cd', 'ae'], [{ filter: { matches: '^a' } }, { join: ',' }])).toBe('ab,ae')
    expect(await run(['a'], [{ join: ',' }, { join: ';' }])).toBe('a')
    expect(await run('x', ['unique', 'compact', { limit: 2 }])).toBe('x')
  })
  it('numbers, sizes, dates, durations', async () => {
    expect(await run('1.234,5 views', [{ number: { thousands: '.', decimal: ',' } }], 'seriesIndex')).toBe(1234.5)
    expect(await run('none', ['number'], 'seeders')).toBe(undefined)
    expect(await run('1,500 MB', [{ size: 'si' }], 'size')).toBe(1.5e9)
    expect(await run('30/09/2010', [{ date: 'DD/MM/YYYY' }], 'released')).toBe('2010-09-30')
    expect(await run('Sep 30, 2010 14:05', [{ date: 'MMM D, YYYY HH:mm' }], 'uploaded')).toBe('2010-09-30T14:05:00Z')
    expect(await run('30 September 2010', [{ date: 'D MMMM YYYY' }], 'released')).toBe('2010-09-30')
    expect(await run('13/13/2010', [{ date: 'DD/MM/YYYY' }], 'released')).toBe(undefined)
    expect(await run('nope', [{ date: 'DD/MM/YYYY' }], 'released')).toBe(undefined)
    expect(await run(1285804800, [{ date: 'epoch' }], 'released')).toBe('2010-09-30')
    expect(await run('1285804800000', [{ date: 'epoch-ms' }], 'released')).toBe('2010-09-30')
    expect(await run('2010-09-30', ['date'], 'released')).toBe('2010-09-30')
    expect(await run('2 days ago', [{ date: 'relative' }], 'uploaded')).toBe('2025-01-08T00:00:00Z')
    expect(await run('an hour ago', [{ date: 'relative' }], 'uploaded')).toBe('2025-01-09T23:00:00Z')
    expect(await run('yesterday', [{ date: 'relative' }], 'uploaded')).toBe('2025-01-09T00:00:00Z')
    expect(await run('today', [{ date: 'relative' }], 'uploaded')).toBe('2025-01-10T00:00:00Z')
    expect(await run('whenever', [{ date: ['relative', 'iso', 'rfc2822', 'epoch'] }], 'uploaded')).toBe(undefined)
    expect(await run('1h 30m', ['duration'], 'runtime')).toBe(5400)
    expect(await run(90, ['duration'], 'runtime')).toBe(90)
  })
  it('links, hashes, maps, tests', async () => {
    expect(await run('/x', ['url'], 'url')).toBe('https://example.org/x')
    expect(await run('ftp://example.org/x', ['url'], 'url')).toBe(undefined)
    expect(await run('http://[bad', ['url'], 'url')).toBe(undefined)
    expect(await run('magnet:?xt=urn:btih:' + H, ['infohash'], 'infoHash')).toBe(H)
    expect(await run('Movies', [{ map: { movies: 'movie', '*': 'other' } }], 'kind')).toBe('movie')
    expect(await run('Films', [{ map: { Films: 'movie' } }], 'kind')).toBe('movie')
    expect(await run('Docs', [{ map: { '*': 'other' } }], 'kind')).toBe('other')
    expect(await run('movie', [{ map: { x: 'y' } }], 'kind')).toBe('movie')
    expect(await run('abc', [{ test: { matches: '^a' } }, { map: { true: 'yes', false: 'no' } }])).toBe('yes')
  })
  it('values: first, field, each, if', async () => {
    const { src } = source(def({
      search: {
        request: 'search',
        rows: 'results',
        fields: {
          title: { first: ['missing', 'alt'] },
          kind: { path: 'type', pipe: [{ map: { film: 'movie', '*': 'other' } }] },
          directors: { path: 'by', if: [{ field: 'kind', equals: 'movie' }] },
          author: { path: 'by', if: [{ field: 'kind', equals: 'audiobook' }] },
          summary: { field: 'title', pipe: [{ prefix: 'About ' }] },
          cast: { each: { rows: 'people', fields: { name: 'n', role: 'r' } } },
          genres: { path: 'tags', if: [{ present: true }, { value: 'tags', above: -1, not: true }] }
        }
      }
    }), { 'https://example.org/api': { results: [{ alt: 'Sintel', type: 'film', by: 'Colin', people: [{ n: 'Halina', r: 'Sintel' }, { n: 'Thom' }], tags: ['a'] }] } })
    expect((await src.search({ query: 'x' })).items[0]).toEqual({ title: 'Sintel', kind: 'movie', directors: ['Colin'], summary: 'About Sintel', cast: [{ name: 'Halina', role: 'Sintel' }, { name: 'Thom' }], genres: ['a'] })
  })
})

describe('source-run: detail', () => {
  const detailDef = (over = {}) => def({
    requests: {
      search: { url: 'https://example.org/api', query: { q: '{query}' }, response: 'json' },
      item: { url: 'https://example.org/item/{row.id}', response: 'json' },
      file: { url: '{row.torrent}', response: 'json' }
    },
    search: { request: 'search', rows: 'results', fields: { title: 'name', id: 'id' } },
    detail: [{ request: 'item', fields: { summary: 'about', torrent: 'file', infoHash: 'hash' } }],
    ...over
  })
  it('follows a row to its page and keeps the listing\'s fields', async () => {
    const { src, asked } = source(detailDef(), { 'https://example.org/api': { results: [{ name: 'A', id: 'a/../b' }] }, 'https://example.org/item/a%2F..%2Fb': { about: 'Text', hash: H } })
    const row = (await src.search({ query: 'x' })).items[0]
    expect(await src.detail(row)).toEqual({ title: 'A', id: 'a/../b', summary: 'Text', infoHash: H })
    expect(asked[1].url).toBe('https://example.org/item/a%2F..%2Fb')
  })
  it('a step with "when" runs only while its field is missing; a step that cannot be built is skipped', async () => {
    const d = detailDef({ detail: [{ request: 'item', rows: 'data', fields: { summary: 'about' }, when: 'summary' }] })
    const { src, asked } = source(d, { 'https://example.org/item/a': { data: [{ about: 'S' }] }, 'https://example.org/item/e': { data: [] } })
    expect(await src.detail({ title: 'A', id: 'a', summary: 'have' })).toEqual({ title: 'A', id: 'a', summary: 'have' })
    expect(asked).toHaveLength(0)
    expect(await src.detail({ title: 'A', id: 'a' })).toEqual({ title: 'A', id: 'a', summary: 'S' })
    expect(await src.detail({ title: 'E', id: 'e' })).toEqual({ title: 'E', id: 'e' }) // no row: nothing added
    expect(await src.detail({ title: 'No id' })).toEqual({ title: 'No id' })
  })
  it('hashes a .torrent file, fetched from a declared host, keeping none of its trackers', async () => {
    const info = { name: 'debian.iso', length: 1000, 'piece length': 16384, pieces: new Uint8Array(20) }
    const file = bencode({ announce: 'udp://tracker.test:80', 'url-list': ['https://seed.test/'], info })
    const want = createHash('sha1').update(bencode(info)).digest('hex')
    const { src, asked } = source(detailDef(), { 'https://example.org/item/a': { file: 'https://example.org/a.torrent' }, 'https://example.org/a.torrent': file })
    const got = await src.detail({ title: 'A', id: 'a' })
    expect(got).toEqual({ title: 'A', id: 'a', torrent: 'https://example.org/a.torrent', infoHash: want, size: 1000, files: [{ path: 'debian.iso', size: 1000 }] })
    expect(asked[1]).toMatchObject({ as: 'bytes', maxBytes: 2 * 1024 * 1024 })
    expect(JSON.stringify(got)).not.toMatch(/tracker|seed/)
  })
  it('says why a .torrent could not be used', async () => {
    const run = async ans => {
      const { src } = source(detailDef(), { 'https://example.org/item/a': { file: 'https://example.org/a.torrent' }, 'https://example.org/a.torrent': ans })
      return src.detail({ title: 'A', id: 'a' }).then(() => null, e => e.message)
    }
    expect(await run({ status: 403 })).toMatch('answered 403')
    expect(await run({ status: 200, body: new Uint8Array(4), truncated: true })).toMatch('larger than 2 MiB')
    expect(await run(new TextEncoder().encode('<html>'))).toMatch('not a .torrent')
    expect(await run({ status: 200, body: 'text' })).toMatch('is empty')
  })
  it('a listing fan-out fetches details for the first n rows only, and a failure keeps the row', async () => {
    const d = detailDef({ detail: [{ request: 'item', listing: 2, fields: { summary: 'about' } }] })
    const rows = Array.from({ length: 5 }, (_, i) => ({ name: 'R' + i, id: 'r' + i }))
    const { src, asked } = source(d, { 'https://example.org/api': { results: rows }, 'https://example.org/item/r0': { about: 'zero' } })
    const r = await src.search({ query: 'x' })
    expect(r.items.map(x => x.summary ?? null)).toEqual(['zero', null, null, null, null])
    expect(asked).toHaveLength(3)
  })
  // security review #9: one search has a total budget and can be stopped
  it('a search stops at its next request once its signal is aborted', async () => {
    const d = detailDef({ detail: [{ request: 'item', listing: 5, fields: { summary: 'about' } }] })
    const rows = Array.from({ length: 5 }, (_, i) => ({ name: 'R' + i, id: 'r' + i }))
    const ctl = new AbortController()
    const answers = { 'https://example.org/api': { results: rows } }
    for (let i = 0; i < 5; i++) answers['https://example.org/item/r' + i] = () => { if (i === 1) ctl.abort(); return { about: 'x' + i } }
    const { src, asked } = source(d, answers)
    await expect(src.search({ query: 'x', signal: ctl.signal })).rejects.toThrow('stopped')
    expect(asked).toHaveLength(3) // the listing and two details, nothing after the abort
    await expect(src.search({ query: 'x', signal: ctl.signal })).rejects.toThrow('stopped') // aborted before it starts
  })
  it('a search ends with what it has when its time or request budget runs out (delay up to 60 s per request)', async () => {
    let t = 0
    const d = detailDef({ delay: 20000, detail: [{ request: 'item', listing: 10, fields: { summary: 'about' } }] })
    const rows = Array.from({ length: 10 }, (_, i) => ({ name: 'R' + i, id: 'r' + i }))
    const answers = { 'https://example.org/api': { results: rows } }
    for (let i = 0; i < 10; i++) answers['https://example.org/item/r' + i] = { about: 'x' + i }
    const { src, asked } = source(d, answers, { deps: { now: () => t, sleep: async ms => { t += ms } } })
    const r = await src.search({ query: 'x' })
    expect(r.items).toHaveLength(10)
    expect(t).toBeLessThanOrEqual(RUN_LIMITS.total)
    expect(asked.length).toBeLessThan(5) // 20 s apart, within 60 s
    expect(r.items.filter(x => x.summary).length).toBe(asked.length - 1)
  })
})

// Every way a definition or a site could try to send Mote somewhere it was not allowed to go, or make
// it work too hard (reported as a table in the change's description).
describe('source-run: hostile definitions and answers', () => {
  it('a slot value cannot change the host: / ? # @ : .. are encoded inside one segment', async () => {
    const { src, asked } = source(def({ requests: { search: { url: 'https://example.org/s/{query}', response: 'json' } }, search: { request: 'search', rows: 'r', fields: { title: 't' } } }), { 'https://example.org/s': { r: [] } })
    for (const q of ['@evil.test', '/../../x', '//evil.test/x', 'x?y=1#z', 'https://evil.test/', ':443@evil.test']) await src.search({ query: q }).catch(() => {})
    for (const a of asked) expect(new URL(a.url).hostname).toBe('example.org')
    expect(asked.map(a => new URL(a.url).pathname.split('/').length)).toEqual(asked.map(() => 3))
    await expect(src.search({ query: '..' })).rejects.toThrow('cannot be ".."')
  })
  it('a // host, an @ or another host in the template is refused when the definition is checked', () => {
    for (const url of ['https://example.org@evil.test/', 'https://evil.test/', '//evil.test/x', 'https://example.org:8443/', 'https://EXAMPLE.org/']) {
      expect(validateDefinition(def({ requests: { search: { url, response: 'json' } }, search: { request: 'search', rows: 'r', fields: { title: 't' } } }), { hosts }).def).toBe(null)
    }
  })
  it('a redirect off the declared hosts is the network layer\'s to refuse (plugin-net); the interpreter re-checks addresses it reads', async () => {
    // a next-page link pointing elsewhere ends the listing instead of being followed
    const d = def({ requests: { search: { url: 'https://example.org/api', response: 'json' } }, search: { request: 'search', paging: { type: 'next', from: '$.next' }, rows: 'r', fields: { title: 't' } } })
    for (const next of ['https://evil.test/p2', 'http://example.org/p2', 'https://u:p@example.org/p2', 'javascript:alert(1)', '//evil.test/p2']) {
      const { src } = source(d, { 'https://example.org/api': { next, r: [{ t: 'a' }] } })
      expect((await src.search({ query: 'x' })).more).toBe(false)
    }
    const { src, asked } = source(d, { 'https://example.org/api': { next: '/api?p=2', r: [{ t: 'a' }] } })
    expect((await src.search({ query: 'x' })).more).toBe(true)
    await src.search({ query: 'x', page: 2 })
    expect(asked[1].url).toBe('https://example.org/api?p=2')
  })
  it('a detail link or .torrent link on another host is not fetched', async () => {
    const d = def({
      requests: { search: { url: 'https://example.org/api', response: 'json' }, page: { url: '{row.url}', response: 'json' } },
      search: { request: 'search', rows: 'r', fields: { title: 't', url: 'u', torrent: 'tor' } },
      detail: { request: 'page', fields: { summary: 's' } }
    })
    const { src, asked } = source(d, { 'https://example.org/api': { r: [{ t: 'a', u: 'https://evil.test/item', tor: 'https://evil.test/x.torrent' }] } })
    const row = (await src.search({ query: 'x' })).items[0]
    expect(row).toEqual({ title: 'a' }) // both links dropped: not on the declared hosts
    await expect(src.detail({ title: 'a', url: 'https://evil.test/item' })).rejects.toThrow('not one of the plugin\'s declared hosts')
    expect(asked).toHaveLength(1)
  })
  it('a picture on another host, a javascript: link, trackers in a magnet', async () => {
    const { src } = source(def({ search: { request: 'search', rows: 'r', fields: { title: 't', poster: 'p', url: 'u', magnet: 'm' } } }), {
      'https://example.org/api': { r: [{ t: 'a', p: 'https://evil.test/i.png', u: 'javascript:alert(1)', m: 'magnet:?xt=urn:btih:' + H + '&tr=udp://tracker.test:80&ws=https://seed.test/' }] }
    })
    const row = (await src.search({ query: 'x' })).items[0]
    expect(row.poster).toBe(undefined)
    expect(row.url).toBe(undefined)
    expect(row.infoHash).toBe(H) // the magnet's trackers stay behind: reduceMagnet in the page keeps the hash and name only
  })
  it('a catastrophic pattern on a long value ends within the budget', async () => {
    const { src } = source(def({ search: { request: 'search', rows: 'r', fields: { title: 't', summary: { path: 's', pipe: [{ match: '(a|aa)*c' }] } } } }), { 'https://example.org/api': { r: [{ t: 'x', s: 'a'.repeat(16000) }] } })
    const t0 = performance.now()
    const r = await src.search({ query: 'x' }).catch(e => e)
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(r instanceof Error ? r.message : r.items[0].title).toMatch(/too much work|x/)
  })
  it('work per answer is on a clock', async () => {
    let t = 0
    const { src } = source(def({ search: { request: 'search', rows: 'r', fields: { title: 't' } } }), { 'https://example.org/api': { r: Array(10).fill({ t: 'a' }) } }, { deps: { clock: () => (t += 200) } })
    await expect(src.search({ query: 'x' })).rejects.toThrow('took too long')
  })
  it('a 5 MiB page and a match-all selector', async () => {
    const page = '<div>' + '<p>x</p>'.repeat(700000) + '</div>'
    expect(page.length).toBeGreaterThan(5 * 1024 * 1024)
    const d = def({ requests: { search: { url: 'https://example.org/p', response: 'html' } }, search: { request: 'search', rows: '*', fields: { title: '*' } } })
    // the network layer stops reading at maxBytes (2 MiB for html) and says the answer was cut
    const { src } = source(d, { 'https://example.org/p': { status: 200, type: 'text/html', body: page.slice(0, 2 * 1024 * 1024), truncated: true } })
    await expect(src.search({ query: 'x' })).rejects.toThrow('larger than 2048 KiB')
    // even if a whole large page arrives, the parser refuses it rather than build a huge tree
    const { src: s2 } = source(d, { 'https://example.org/p': page })
    await expect(s2.search({ query: 'x' })).rejects.toThrow(/larger than|more than/)
    // a page within limits: rows are capped however many elements match
    const { src: s3 } = source(d, { 'https://example.org/p': '<p>x</p>'.repeat(5000) })
    expect((await s3.search({ query: 'x' })).items.length).toBeLessThanOrEqual(RUN_LIMITS.state * 2)
  })
  it('huge page counts and fan-outs are refused when the definition is checked', () => {
    expect(validateDefinition(def({ search: { request: 'search', paging: { type: 'page', max: 1000 }, rows: 'r', fields: { title: 't' } } }), { hosts }).errors.join()).toMatch('"max" must be between 1 and 20')
    expect(validateDefinition(def({ requests: { search: { url: 'https://example.org/api', query: { q: '{query}', p: '{page}' }, response: 'json' }, item: { url: 'https://example.org/i/{row.id}', response: 'json' } }, search: { request: 'search', rows: 'r', fields: { title: 't', id: 'i' } }, detail: { request: 'item', listing: 500, fields: { summary: 's' } } }), { hosts }).errors.join()).toMatch('"listing"')
  })
  it('the wrong kind of answer is refused, never guessed at', async () => {
    const run = async (response, ans) => {
      const { src } = source(def({ requests: { search: { url: 'https://example.org/api', response } }, search: { request: 'search', rows: response === 'json' ? 'r' : 'p', fields: { title: response === 'json' ? 't' : 'p' } } }), { 'https://example.org/api': ans })
      return src.search({ query: 'x' }).then(() => null, e => e.message)
    }
    expect(await run('json', '<html><body>login</body></html>')).toMatch('web page, not JSON')
    expect(await run('json', { status: 200, type: 'text/plain', body: 'nope' })).toMatch('not JSON')
    expect(await run('xml', '<!DOCTYPE html><html></html>')).toMatch('not XML')
    expect(await run('xml', { status: 200, type: 'application/json', body: '<x/>' })).toMatch('not XML')
    expect(await run('xml', { status: 200, type: 'text/plain', body: 'plain' })).toMatch('not XML')
    expect(await run('html', { r: [] })).toMatch('JSON, not a web page')
    expect(await run('json', { status: 500 })).toMatch('answered 500')
  })
})

describe('source-run: sizes are read from a short slice', () => {
  it('80k digits then a letter (was 29 s)', () => {
    const a = performance.now()
    expect(parseSize('1'.repeat(80000) + 'x')).toBe(null)
    expect(performance.now() - a).toBeLessThan(50)
    expect(parseSize('1.5 GiB')).toBe(Math.round(1.5 * 1024 ** 3))
    expect(parseSize('1,234 MB')).toBe(1234 * 1024 ** 2)
    expect(parseSize('  700 MB ' + 'x'.repeat(100000))).toBe(700 * 1024 ** 2)
  })
})

// Security review #3: a definition's vars ran with no clock, and list transforms could grow without bound.
describe('source-run: a query, its vars included, has one clock and bounded values', () => {
  const A = 'a'.repeat(500)
  const varsDef = pipe => def({ requests: { search: { url: 'https://example.org/api', query: { q: '{query}', v: '{v}' }, response: 'json' } }, search: { request: 'search', vars: { v: { const: 'a,'.repeat(250), pipe } }, rows: 'results', fields: { title: 'name' } } })
  it('three chained replaces over a split list end with a limit, not the heap (was out of memory in 1.7 s)', async () => {
    const { src, asked } = source(varsDef([{ replace: ['a', 'a,a,a,a,a,a,a,a,a,a'] }, { split: ',' }, { replace: ['a', A] }, { replace: ['a', A] }, { replace: ['a', A] }, 'upper', { limit: 1 }, { truncate: 1 }]), { 'https://example.org/api': { results: [] } })
    const a = performance.now()
    await expect(src.search({ query: 'q' })).rejects.toThrow(/too large|too long|too much/)
    expect(performance.now() - a).toBeLessThan(1500)
    expect(asked).toHaveLength(0)
  })
  it('many passes over a large list hit the clock before the request', async () => {
    let t = 0
    const pipe = [{ replace: ['a', 'a,a,a,a'] }, { split: ',' }, ...Array(12).fill({ remove: 'b' }), { limit: 1 }]
    const { src, asked } = source(varsDef(pipe), {}, { deps: { clock: () => (t += 5) } }) // every look at the clock: 5 ms later
    await expect(src.search({ query: 'q' })).rejects.toThrow('took too long')
    expect(asked).toHaveLength(0)
  })
  it('one value never holds more than 100k characters; ordinary pipes are unchanged', async () => {
    const { src, asked } = source(varsDef([{ replace: ['a', A] }]), { 'https://example.org/api': { results: [] } })
    await src.search({ query: 'q' })
    expect(new URL(asked[0].url).searchParams.get('v')).toHaveLength(100000) // 125,250 characters, cut
    const ok = source(varsDef([{ split: ',' }, { join: '+' }, { prefix: '<' }, { suffix: '>' }]), { 'https://example.org/api': { results: [] } })
    await ok.src.search({ query: 'q' })
    expect(new URL(ok.asked[0].url).searchParams.get('v')).toBe('<' + Array(250).fill('a').join('+') + '>')
  })
})

describe('source-run: what a .torrent supplies goes through the same checks', () => {
  it('its size and files are normalised and capped like any field', async () => {
    const info = { length: 2e15, name: 'x'.repeat(900), pieces: new Uint8Array(20) }
    const d = def({ requests: { search: { url: 'https://example.org/api', response: 'json' }, file: { url: '{row.torrent}', response: 'json' } }, search: { request: 'search', rows: 'r', fields: { title: 't', torrent: 'u' } } })
    const { src } = source(d, { 'https://example.org/api': { r: [{ t: 'A', u: 'https://example.org/a.torrent' }] }, 'https://example.org/a.torrent': bencode({ info }) })
    const row = (await src.search({ query: 'x' })).items[0]
    const full = await src.detail(row)
    expect(full.infoHash).toMatch(/^[0-9a-f]{40}$/)
    expect(full.size).toBeUndefined() // past the field's maximum
    expect(full.files[0].path.length).toBeLessThanOrEqual(500)
  })
})

// CodeRabbit on 572b795: a timestamp out of Date's range threw instead of trying the next format
describe('source-run: dates out of range', () => {
  it('epoch, relative and token dates that cannot be dates give nothing, and the next format is tried', async () => {
    const d = def({ search: { request: 'search', rows: 'r', fields: { title: 't', uploaded: { path: 'when', pipe: [{ date: ['epoch', 'YYYY-MM-DD'] }] }, released: { path: 'day', pipe: [{ date: 'DD/MM/YYYY' }] } } } })
    const { src } = source(d, { 'https://example.org/api': { r: [{ t: 'A', when: '9000000000000', day: '29/02/2023' }, { t: 'B', when: '2024-01-02', day: '29/02/2024' }] } })
    const r = await src.search({ query: 'x' })
    expect(r.items[0].uploaded).toBeUndefined()
    expect(r.items[0].released).toBeUndefined()
    expect(r.items[1]).toMatchObject({ uploaded: '2024-01-02', released: '2024-02-29' })
    const rel = def({ search: { request: 'search', rows: 'r', fields: { title: 't', uploaded: { path: 'when', pipe: [{ date: 'relative' }] } } } })
    const { src: s2 } = source(rel, { 'https://example.org/api': { r: [{ t: 'A', when: '99999999999999 years ago' }] } })
    expect((await s2.search({ query: 'x' })).items[0].uploaded).toBeUndefined()
  })
})

// CodeRabbit on 572b795
describe('source-run: paging decisions and stopping', () => {
  it('a page is full by what the site sent, before keep or bad titles drop rows', async () => {
    const { src } = source(def({
      search: { request: 'search', paging: { type: 'page', size: 2, max: 5 }, rows: 'r', keep: [{ field: 'title', matches: '^ok' }], fields: { title: 't' } }
    }), { 'https://example.org/api': { r: [{ t: 'ok one' }, { t: 'dropped' }] } })
    const r = await src.search({ query: 'x' })
    expect(r.items).toHaveLength(1)
    expect(r.more).toBe(true)
  })
  it('a page read again without a continuation forgets the one it gave before', async () => {
    let give = true
    const { src } = source(def({
      requests: { search: { url: 'https://example.org/api', query: { c: '{cursor}' }, response: 'json' } },
      search: { request: 'search', paging: { type: 'cursor', from: '$.next', max: 3 }, rows: 'results', fields: { title: 'name' } }
    }), { 'https://example.org/api': () => ({ ...(give ? { next: 'tok' } : {}), results: [{ name: 'a' }] }) })
    expect((await src.search({ query: 'q', page: 1 })).more).toBe(true)
    give = false
    expect((await src.search({ query: 'q', page: 1 })).more).toBe(false)
    await expect(src.search({ query: 'q', page: 2 })).rejects.toThrow('only be read after page 1')
  })
  it('a stopped detail ends even when it needs no request', async () => {
    const { src } = source(def(), { 'https://example.org/api': { results: [] } })
    const ctl = new AbortController()
    ctl.abort()
    await expect(src.detail({ title: 'A', infoHash: 'c'.repeat(40) }, { signal: ctl.signal })).rejects.toThrow('stopped')
    expect(await src.detail({ title: 'A', infoHash: 'c'.repeat(40) })).toMatchObject({ title: 'A' })
  })
})

describe('source-run: a case-blind pattern stays case-blind', () => {
  it('keep with flags "i" matches FILM (CodeRabbit on 572b795)', async () => {
    const { src } = source(def({ search: { request: 'search', rows: 'r', keep: [{ field: 'title', matches: '^film$', flags: 'i' }], fields: { title: 't' } } }), { 'https://example.org/api': { r: [{ t: 'FILM' }, { t: 'other' }] } })
    expect((await src.search({ query: 'x' })).items.map(x => x.title)).toEqual(['FILM'])
    const { src: strict } = source(def({ search: { request: 'search', rows: 'r', keep: [{ field: 'title', matches: '^film$' }], fields: { title: 't' } } }), { 'https://example.org/api': { r: [{ t: 'FILM' }, { t: 'film' }] } })
    expect((await strict.search({ query: 'x' })).items.map(x => x.title)).toEqual(['film'])
  })
})
