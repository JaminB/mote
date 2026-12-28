import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { validateDefinition, parsePath, templateSlots, dateFormatOk, SOURCE_LIMITS, TRANSFORMS_BARE, TRANSFORMS_ARG } from '../js/source-def.js'

const archive = JSON.parse(readFileSync(new URL('../plugins/archive-search/sources/archive.json', import.meta.url), 'utf8'))
const hosts = ['example.org']

// a small, valid definition each test changes one thing in
const base = () => ({
  'mote-source': 1,
  id: 'demo',
  name: 'Demo',
  description: 'A test site.',
  kinds: ['movie'],
  requests: {
    search: { url: 'https://example.org/api/search', query: { q: '{query}', p: '{page}' }, response: 'json' },
    page: { url: 'https://example.org/html/{query}', response: 'html' },
    item: { url: 'https://example.org/item/{row.id}', response: 'json' },
    file: { url: '{row.torrent}', response: 'json' }
  },
  search: {
    request: 'search',
    paging: { type: 'page', max: 3 },
    rows: 'results',
    fields: { title: 'name', id: 'id', torrent: 'link' }
  },
  detail: { request: 'item', fields: { summary: 'description' } }
})
const check = (mut, opts = { hosts }) => { const d = base(); mut(d); return validateDefinition(d, opts) }
const bad = (mut, ...why) => {
  const r = check(mut)
  expect(r.def).toBe(null)
  for (const w of why) expect(r.errors.join(' | ')).toContain(w)
}

describe('source-def: the shipped definition', () => {
  it('the Internet Archive definition is valid on its hosts and not on others', () => {
    const r = validateDefinition(archive, { hosts: ['archive.org', '*.archive.org'], trackers: true })
    expect(r.errors).toEqual([])
    expect(r.def.lists).toEqual({}) // a search only: the shelves are in the definitions beside it
    expect(validateDefinition(archive, { hosts: ['example.org'], trackers: true }).errors[0]).toContain('not one of the plugin\'s declared hosts')
    // it names its trackers, so it needs the permission
    expect(validateDefinition(archive, { hosts: ['archive.org'] }).errors).toEqual(['the field "trackers" needs the plugin to ask for the "trackers" permission and declare its hosts'])
  })
  it('the small base is valid and normalised', () => {
    const r = check(() => {})
    expect(r.errors).toEqual([])
    expect(r.def).toMatchObject({ format: 1, id: 'demo', delay: 0, language: null, search: { limit: 50, paging: { type: 'page', start: 1, max: 3 } } })
    expect(r.def.requests.file.whole).toBe('row.torrent')
    expect(r.def.detail).toHaveLength(1)
    expect(validateDefinition(base()).errors).toEqual([]) // no hosts given: not checked here
  })
})

describe('source-def: refused, with the reason', () => {
  it('the top level', () => {
    expect(validateDefinition([]).errors).toEqual(['a source definition must be a JSON object'])
    bad(d => { d.script = 'x' }, 'unknown key "script"')
    bad(d => { d['mote-source'] = 2 }, '"mote-source" must be 1')
    bad(d => { d.id = 'Bad Id' }, '"id"')
    bad(d => { d.name = '' }, '"name" must be some text')
    bad(d => { d.name = 'x'.repeat(41) }, 'longer than 40')
    bad(d => { d.description = 'a\u202eb' }, 'control, direction')
    bad(d => { d.language = 'English' }, '"language"')
    bad(d => { d.kinds = ['film'] }, '"kinds"')
    bad(d => { d.delay = 61000 }, '"delay"')
    bad(d => { d.requests = {} }, 'at least one request')
    bad(d => { for (let i = 0; i < 9; i++) d.requests['r' + i] = { url: 'https://example.org/', response: 'json' } }, 'more than 8 requests')
    bad(d => { d.requests.Bad = { url: 'https://example.org/', response: 'json' } }, '"Bad" is not a short lowercase name')
    bad(d => { delete d.search }, 'needs "search" or at least one list')
    bad(d => { d.lists = [] }, '"lists" must be an object')
    expect(check(d => { d.language = 'en-GB'; d.delay = 500 }).def).toMatchObject({ language: 'en-GB', delay: 500 })
  })
  it('requests: addresses, hosts and slots', () => {
    bad(d => { d.requests.search.url = 'http://example.org/' }, 'must be https://<host>/<path>')
    bad(d => { d.requests.search.url = 'https://example.org/a?x=1' }, 'no ?query')
    bad(d => { d.requests.search.url = 'https://other.org/' }, 'not one of the plugin\'s declared hosts')
    bad(d => { d.requests.search.url = 'https://127.0.0.1/' }, 'the host "127.0.0.1"')
    bad(d => { d.requests.search.url = 'https://example.org/{query' }, 'not a {slot}')
    bad(d => { d.requests.search.url = 'https://example.org/../x' }, '. or .. path segments')
    bad(d => { d.requests.search.url = 'https://{query}/x' }, 'must be https://<host>')
    bad(d => { d.requests.search.url = 'https://example.org@evil.example/' }, 'must be https://<host>')
    bad(d => { d.requests.search.url = '{query}' }, 'must be https://<host>') // a whole slot is a row field only
    bad(d => { d.requests.search.url = 5 }, '"url" must be an address template')
    bad(d => { d.requests.search.extra = 1 }, 'unknown key "extra"')
    bad(d => { d.requests.search.method = 'PUT' }, 'GET or POST')
    bad(d => { d.requests.search.form = { a: 1 } }, 'only a POST request')
    bad(d => { Object.assign(d.requests.search, { method: 'POST', form: { a: '1' }, json: { b: '2' } }) }, 'not both')
    bad(d => { d.requests.search.query = [] }, '"query" must be an object')
    bad(d => { d.requests.search.query = Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['k' + i, 'v'])) }, 'more than 32 parameters')
    bad(d => { d.requests.search.query = { '': 'x' } }, 'bad parameter name')
    bad(d => { d.requests.search.query = { a: {} } }, 'must be text (a template) or a number')
    bad(d => { d.requests.search.query = { a: '{x}}' } }, 'not a {slot}')
    bad(d => { d.requests.search.headers = { cookie: 'a=b' } }, 'header "cookie" is not allowed')
    bad(d => { d.requests.search.headers = { Authorization: 'x' } }, 'not allowed')
    bad(d => { d.requests.search.headers = { accept: 'a\r\nx: y' } }, 'short line of text')
    bad(d => { d.requests.search.headers = 'x' }, '"headers" must be an object')
    bad(d => { d.requests.search.response = 'binary' }, '"response" must be one of')
    bad(d => { d.requests.search.maxBytes = 9 * 1024 * 1024 }, '"maxBytes"')
    bad(d => { d.requests.page.maxBytes = 4 * 1024 * 1024 }, 'read up to 2 MiB')
    bad(d => { d.requests.search.query.x = '{secret}' }, 'uses {secret}')
    bad(d => { d.requests.search.query.x = '{row.id}' }, 'only available in "detail"')
    const ok = check(d => { Object.assign(d.requests.search, { method: 'POST', json: { q: '{query}', n: 5, b: true, many: ['a', 'b'] }, headers: { Accept: 'application/json' } }) })
    expect(ok.errors).toEqual([])
    expect(ok.def.requests.search.json).toEqual([['q', '{query}'], ['n', '5'], ['b', 'true'], ['many', 'a'], ['many', 'b']])
    expect(ok.def.requests.search.headers).toEqual({ accept: 'application/json' })
    expect(check(d => { Object.assign(d.requests.search, { method: 'POST', form: { q: '{query}' } }) }).errors).toEqual([])
  })
  it('queries, lists, vars and paging', () => {
    bad(d => { d.search = 'x' }, 'search: must be an object')
    bad(d => { d.search.label = 'x' }, 'unknown key "label"')
    bad(d => { d.search.request = 'nope' }, '"request" must name one of')
    bad(d => { d.lists = { a: { request: 'search', rows: 'r', fields: { title: 't' } } } }, '"label" must be a short name')
    bad(d => { d.lists = { a: { request: 'search', label: 'A', kind: 'film', rows: 'r', fields: { title: 't' } } } }, '"kind" must be one of')
    bad(d => { d.lists = { A: { request: 'search', label: 'A', rows: 'r', fields: { title: 't' } } } }, '"A" is not a short lowercase name')
    bad(d => { d.lists = Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['l' + i, { request: 'search', label: 'L', rows: 'r', fields: { title: 't' } }])) }, 'more than 8 lists')
    bad(d => { d.search.vars = [] }, '"vars" must be an object')
    bad(d => { d.search.vars = { query: { const: 'x' } } }, 'var "query" must be a simple name')
    bad(d => { d.search.vars = { a: 'x' } }, 'a var is { "var": … }')
    bad(d => { d.search.vars = { a: { path: 'x' } } }, 'vars are made from')
    bad(d => { d.search.vars = Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['v' + i, { const: 1 }])) }, 'more than 16 vars')
    bad(d => { d.search.vars = { year: { const: 'x' } } }, 'var "year" must be a simple name')
    bad(d => { d.search.vars = { res: { const: 'x' } } }, 'var "res" must be a simple name')
    bad(d => { d.search.kinds = [] }, '"kinds" must be an object')
    bad(d => { d.search.kinds = { film: 'x' } }, '"kinds" key "film"')
    bad(d => { d.search.sorts = { 'Top!': 'x' } }, '"sorts" key "Top!"')
    bad(d => { d.search.sorts = { top: 5 } }, '"sorts.top" must be text')
    bad(d => { d.search.paging = 1 }, 'paging: must be an object')
    bad(d => { d.search.paging = { type: 'page', jump: 2 } }, 'unknown key "jump"')
    bad(d => { d.search.paging = { type: 'scroll' } }, '"type" must be one of')
    bad(d => { d.search.paging = { type: 'page', start: 2 } }, '"start" must be 0 or 1')
    bad(d => { d.search.paging = { type: 'page', size: 0 } }, '"size"')
    bad(d => { d.search.paging = { type: 'offset' } }, 'offset paging needs "size"', 'needs the request to use {offset}')
    bad(d => { d.search.paging = { type: 'page', max: 1000 } }, '"max" must be between 1 and 20')
    bad(d => { d.search.paging = { type: 'next' } }, 'next paging needs "from"')
    bad(d => { d.search.paging = { type: 'page', from: 'x' } }, '"from" is only for cursor and next')
    bad(d => { d.search.paging = { type: 'cursor', from: { field: 'title' } } }, 'cursor paging needs the request to use {cursor}')
    bad(d => { d.search.limit = 1000 }, '"limit" must be between 1 and 100')
    bad(d => { d.search.fields = Object.fromEntries(['title', 'id', 'year', 'summary', 'genres', 'runtime', 'studio', 'language', 'license', 'size', 'url', 'poster', 'collections', 'released', 'uploaded', 'directors', 'cast', 'writers', 'artist', 'author', 'narrator', 'album', 'country', 'tagline', 'originalTitle', 'sortTitle', 'contentRating', 'network', 'show', 'season', 'episode', 'episodeTitle', 'track'].map(k => [k, 'x'])) }, 'must have 1 to 32 fields')
    const ok = check(d => {
      d.search.vars = { terms: { var: 'query', pipe: ['lower'] }, both: { first: [{ var: 'terms' }, { const: 'x' }] } }
      d.search.kinds = { '*': '', movie: 'mediatype:movies' }
      d.search.sorts = { '*': 'date', top: 'downloads' }
      d.requests.search.query = { q: '{terms} {kind}', p: '{page}', s: '{sort}' }
      d.lists = { latest: { request: 'search', label: 'latest', kind: 'movie', vars: { terms: { const: '*' } }, rows: 'results', fields: { title: 'name' }, limit: 20 } }
    })
    expect(ok.errors).toEqual([])
    expect(ok.def.lists.latest).toMatchObject({ label: 'latest', kind: 'movie', limit: 20 })
    expect(check(d => { d.requests.search.query = { c: '{cursor}' }; d.search.paging = { type: 'cursor', from: '$.next', total: '$.count' } }).errors).toEqual([])
    expect(check(d => { d.requests.search.query = { o: '{offset}' }; d.search.paging = { type: 'offset', size: 50, start: 0 } }).errors).toEqual([])
    expect(check(d => { d.requests.search.query = { q: '{query}' }; d.search.vars = { p: { var: 'page' } }; d.requests.search.query.p = '{p}' }).errors).toEqual([])
    expect(check(d => {
      d.search.vars = { yc: { var: 'year', pipe: [{ prefix: ' AND year:' }], if: [{ present: true, value: { var: 'year' } }] } }
      d.requests.search.query = { q: '{query}{yc}{year}{res}', p: '{page}' }
    }).errors).toEqual([])
  })
  it('rows', () => {
    bad(d => { delete d.search.rows }, 'is required: where the rows are')
    bad(d => { d.search.rows = 5 }, 'must be a path or selector')
    bad(d => { d.search.rows = { path: 'a', x: 1 } }, 'unknown key "x"')
    bad(d => { d.search.rows = { select: 'li' } }, 'a json answer\'s rows are a "path"')
    bad(d => { d.search.rows = 'a..b' }, 'empty step')
    bad(d => { d.requests.search.response = 'text' }, 'a text answer has no rows')
    bad(d => { d.search.request = 'page'; d.search.rows = { path: 'x' } }, 'rows are a "select"')
    bad(d => { d.search.request = 'page'; d.search.rows = 'li:hover' }, ':hover')
    expect(check(d => { delete d.search.paging; d.search.request = 'page'; d.search.rows = 'li.row'; d.search.fields = { title: 'a', id: 'b', url: { select: 'a', attr: 'href' } } }).errors).toEqual([])
  })
  it('fields and values', () => {
    bad(d => { d.search.fields = [] }, 'must be an object of standard fields')
    bad(d => { d.search.fields.score = 'x' }, '"score" is not a standard field')
    bad(d => { delete d.search.fields.title }, 'must have a "title"')
    bad(d => { d.search.fields.year = 5 }, 'must be a path, a selector or an object')
    bad(d => { d.search.fields.year = { path: 'y', eval: 'x' } }, 'unknown key "eval"')
    bad(d => { d.search.fields.year = { path: 'y', const: 1 } }, 'not path and const')
    bad(d => { d.search.fields.year = { pipe: [] } }, 'needs a path, select')
    bad(d => { d.search.fields.year = { select: 'b' } }, '"select" and "attr" read an html or xml answer')
    bad(d => { d.search.request = 'page'; d.search.rows = 'li'; d.search.fields = { title: { path: 'x' } } }, '"path" reads a json answer')
    bad(d => { d.search.request = 'page'; d.search.rows = 'li'; d.search.fields = { title: { select: 'a', attr: 'on click' } } }, '"attr" must be an attribute name')
    bad(d => { d.search.request = 'page'; d.search.rows = 'li'; d.search.fields = { title: { select: 'a[' } } }, 'a name was expected')
    bad(d => { d.search.fields.year = { path: 'y', all: true } }, '"all" goes with "select"')
    bad(d => { d.search.fields.year = { path: 'y', attr: 'x' } }, '"attr" goes with "select"')
    bad(d => { d.search.fields.year = { const: {} } }, '"const" must be short text')
    bad(d => { d.search.fields.year = { var: 'nope' } }, '"var" must name one of')
    bad(d => { d.search.fields.year = { field: 'summary' } }, '"field" must name a field listed before')
    bad(d => { d.search.fields.year = { first: ['a'] } }, '"first" must list 2 to 6')
    bad(d => { d.search.fields.year = { each: { rows: 'x', fields: {} } } }, 'only for cast and files')
    bad(d => { d.search.fields.cast = { each: 'x' } }, '"each" must be { rows, fields }')
    bad(d => { d.search.fields.cast = { each: { rows: 'c', fields: { age: 'a' }, more: 1 } } }, 'unknown key "each.more"', 'are name and role')
    bad(d => { d.search.fields.cast = { each: { rows: 'c', fields: 'x' } } }, '"each.fields" must be an object')
    bad(d => { d.search.fields.cast = { each: { rows: 'c', fields: { name: { each: {} } } } } }, '"each" makes a list')
    bad(d => { d.search.fields.year = { path: 'y', if: [] } }, '"if" must be a list')
    bad(d => { d.search.paging = { type: 'next', from: { field: 'title' } }; d.requests.search.query = { q: '{query}' } }, '"field" is not available here')
    const ok = check(d => {
      d.search.fields = {
        title: { first: ['name', { path: 'alt', pipe: ['trim'] }] },
        id: 'id',
        year: { field: 'title', pipe: [{ match: { pattern: '\\((\\d{4})\\)', group: 1 } }] },
        cast: { each: { rows: 'people', fields: { name: 'n', role: 'r' } } },
        files: { each: { rows: 'files', fields: { path: 'p', size: 's' } } },
        kind: { const: 'movie' },
        summary: { path: 'd', if: [{ present: true }, { field: 'id', matches: '^x' }] }
      }
    })
    expect(ok.errors).toEqual([])
    expect(ok.def.search.fields.cast.each.fields.name.path.steps).toEqual([{ key: 'n' }])
  })
  it('conditions (keep, if, test, filter)', () => {
    bad(d => { d.search.keep = {} }, 'must be a list of conditions')
    bad(d => { d.search.keep = Array(9).fill({ field: 'id', present: true }) }, 'more than 8 conditions')
    bad(d => { d.search.keep = ['x'] }, 'a condition must be an object')
    bad(d => { d.search.keep = [{ field: 'id' }] }, 'exactly one test')
    bad(d => { d.search.keep = [{ field: 'id', present: true, equals: 1 }] }, 'exactly one test')
    bad(d => { d.search.keep = [{ field: 'id', present: true, also: 1 }] }, 'unknown key "also"')
    bad(d => { d.search.keep = [{ field: 'id', value: 'x', present: true }] }, 'not both')
    bad(d => { d.search.keep = [{ present: true }] }, 'a condition tests a "field"')
    bad(d => { d.search.keep = [{ field: 'year', present: true }] }, '"year" is not one')
    bad(d => { d.search.keep = [{ field: 'id', present: 'yes' }] }, '"present" must be true or false')
    bad(d => { d.search.keep = [{ field: 'id', above: 'x' }] }, '"above" must be a number')
    bad(d => { d.search.keep = [{ field: 'id', equals: [] }] }, '"equals" must be text')
    bad(d => { d.search.keep = [{ field: 'id', in: [] }] }, '"in" must be a list')
    bad(d => { d.search.keep = [{ field: 'id', contains: 5 }] }, '"contains" must be text')
    bad(d => { d.search.keep = [{ field: 'id', contains: '{nope}' }] }, 'not a var here')
    bad(d => { d.search.keep = [{ field: 'id', contains: '{x' }] }, 'not a {slot}')
    bad(d => { d.search.keep = [{ field: 'id', matches: '(a)\\1' }] }, 'pattern: backreferences')
    bad(d => { d.search.keep = [{ field: 'id', matches: 5 }] }, 'a pattern must be')
    bad(d => { d.search.keep = [{ field: 'id', matches: 'a', flags: 'g' }] }, '"flags" can only be "i"')
    bad(d => { d.search.keep = [{ field: 'id', equals: 'a', flags: 'i' }] }, '"flags" goes with "matches"')
    bad(d => { d.search.keep = [{ field: 'id', equals: 'x'.repeat(501) }] }, 'the text is too long')
    bad(d => { d.search.keep = [{ field: 'id', present: true, not: 'no' }] }, '"not" must be true or false')
    const ok = check(d => { d.search.keep = [{ field: 'id', matches: '^a', flags: 'i', not: true }, { value: 'size', below: 10 }, { field: 'title', contains: '{query}' }, { field: 'id', in: ['a', 1] }] })
    expect(ok.errors).toEqual([])
    expect(ok.def.search.keep[0]).toEqual({ op: 'matches', arg: '^a', not: true, flags: 'i', field: 'id' })
  })
  it('transforms', () => {
    const t = (...pipe) => d => { d.search.fields.year = { path: 'y', pipe } }
    bad(t('eval'), '"eval" is not a transform')
    bad(t('prefix'), 'without an argument')
    bad(t({ trim: true }), 'with an argument')
    bad(t({ a: 1, b: 2 }), 'a transform is a name or')
    bad(t(...Array(17).fill('trim')), 'more than 16 transforms')
    bad(d => { d.search.fields.year = { path: 'y', pipe: 'trim' } }, 'must be a list of transforms')
    bad(t({ split: '' }), 'split: must be text')
    bad(t({ prefix: 5 }), 'prefix: must be text')
    bad(t({ replace: ['a'] }), '[from, to] with literal text')
    bad(t({ replace: 'a' }), '[from, to] or { pattern, with }')
    bad(t({ replace: { pattern: 'a', with: 5 } }), '"with" must be text')
    bad(t({ replace: { pattern: 'a', and: 1 } }), 'unknown key "and"')
    bad(t({ replace: { pattern: '(?=a)' } }), 'pattern: lookahead')
    bad(t({ replace: { pattern: 4 } }), 'a pattern must be')
    bad(t({ match: 5 }), 'a pattern or { pattern')
    bad(t({ match: { pattern: '(a)', group: 2 } }), '"group" must be 0 to 1')
    bad(t({ match: { pattern: 'a', all: 'yes' } }), '"all" must be true or false')
    bad(t({ match: { pattern: 'a', x: 1 } }), 'unknown key "x"')
    bad(t({ match: { pattern: 7 } }), 'a pattern must be')
    bad(t({ match: '(a+)+(' }), 'pattern:')
    bad(t({ pick: 1.5 }), 'must be a position')
    bad(t({ limit: 0 }), 'positive whole number')
    bad(t({ number: { thousands: ',,' } }), 'one character each')
    bad(t({ size: 'iec' }), '"si"')
    bad(t({ date: 'tomorrow' }), 'formats:')
    bad(t({ date: [] }), 'formats:')
    bad(t({ map: {} }), 'an object of up to 100')
    bad(t({ map: { a: {} } }), 'an object of up to 100')
    bad(t({ default: [] }), 'must be text, a number')
    bad(t({ test: { field: 'id', present: true } }), 'unknown key "field"')
    bad(t({ filter: { present: true, equals: 1 } }), 'exactly one test')
    const all = check(t(...TRANSFORMS_BARE.slice(0, 16)))
    expect(all.errors).toEqual([])
    expect(check(t(...TRANSFORMS_BARE.slice(16), { prefix: 'a' }, { suffix: 'b' }, { replace: ['a', 'b'] }, { replace: { pattern: 'a', with: '$1', flags: 'i' } }, { remove: 'x' }, { match: 'a' }, { split: ',' }, { pick: -1 }, { join: ', ' }, { limit: 3 }, { truncate: 10 }, { number: { thousands: ',', decimal: '.' } }, { size: 'si' }, { date: ['DD/MM/YYYY', 'iso'] }, { map: { a: 'movie', '*': null } })).errors).toEqual([])
    expect(check(t({ default: 1 }, { test: { equals: 'x' } }, { filter: { matches: 'a', not: true } })).errors).toEqual([])
    expect(TRANSFORMS_ARG).toContain('filter')
  })
  it('detail steps', () => {
    bad(d => { d.detail = [] }, 'must be one or 2 steps')
    bad(d => { d.detail = [d.detail, d.detail, d.detail] }, 'must be one or 2 steps')
    bad(d => { d.detail = 'x' }, 'detail: must be an object')
    bad(d => { d.detail.then = 1 }, 'unknown key "then"')
    bad(d => { d.detail.request = 'nope' }, '"request" must name one of')
    bad(d => { d.detail.request = 'search' }, 'in "detail" a request can use only {row.<field>}')
    bad(d => { d.requests.item.url = 'https://example.org/item/{row.imdb}' }, '{row.imdb} names a field no listing')
    bad(d => { d.detail.listing = 11 }, '"listing"')
    bad(d => { d.detail = [{ request: 'item', fields: { summary: 'd' } }, { request: 'item', listing: 2, fields: { year: 'y' } }] }, 'on the first step only')
    bad(d => { d.detail.when = 'nope' }, '"when" must name a standard field')
    const ok = check(d => { d.detail = [{ request: 'item', fields: { summary: 'description', url: 'link' }, listing: 3 }, { request: 'file', rows: 'x', fields: { infoHash: 'h' }, when: 'infoHash' }] })
    expect(ok.errors).toEqual([])
    expect(ok.def.detail[0].listing).toBe(3)
    expect(ok.def.detail[1].when).toBe('infoHash')
  })
  it('stops listing after 50 errors', () => {
    const d = base()
    for (let i = 0; i < 80; i++) d['k' + i] = 1
    expect(validateDefinition(d).errors).toHaveLength(50)
  })
})

describe('source-def: paths, slots, date formats', () => {
  it('parses the documented path forms', () => {
    expect(parsePath('a.b[0].c')).toEqual({ root: false, steps: [{ key: 'a' }, { key: 'b' }, { index: 0 }, { key: 'c' }] })
    expect(parsePath('$.items[*]["odd key\\"x"][-1]')).toEqual({ root: true, steps: [{ key: 'items' }, { all: true }, { key: 'odd key"x' }, { index: -1 }] })
    expect(parsePath('$')).toEqual({ root: true, steps: [] })
    expect(parsePath('$a')).toEqual({ root: true, steps: [{ key: 'a' }] })
    expect(parsePath('@id')).toEqual({ root: false, steps: [{ key: '@id' }] })
    for (const [p, why] of [['', 'some text'], ['a[', 'bad [ ]'], ['a.', 'empty step'], ['a..b', 'empty step'], ['a b', 'is not a path'], ['a!', 'is not a path'], ['!', 'is not a path'], [Array(17).fill('a').join('.'), 'more than 16 steps'], ['a[*][*][*]', 'more than 2 [*]']]) {
      expect(() => parsePath(p)).toThrow(why)
    }
  })
  it('finds slots and refuses stray braces', () => {
    expect(templateSlots('/a/{query}/{row.id}')).toEqual(['query', 'row.id'])
    expect(() => templateSlots('{a.b.c}')).toThrow('not a {slot}')
    expect(() => templateSlots('{ query }')).toThrow()
  })
  it('date formats', () => {
    expect(dateFormatOk('iso')).toBe(true)
    expect(dateFormatOk('DD MMM YYYY HH:mm')).toBe(true)
    expect(dateFormatOk('DD/MM')).toBe(false)
    expect(dateFormatOk('YYYY x')).toBe(false)
    expect(dateFormatOk(5)).toBe(false)
    expect(dateFormatOk('Y'.repeat(41))).toBe(false)
  })
  it('limits are what the documentation says', () => {
    expect(SOURCE_LIMITS).toMatchObject({ rows: 100, pages: 20, fanout: 10, detailSteps: 2, delay: 60000, bytes: 65536 })
  })
})

describe('source-def: a source\'s own trackers', () => {
  const withTrackers = d => { d.search.fields.trackers = { const: ['https://tracker.example.org/announce', 'udp://t2.example.org:6969'] } }
  it('are accepted only when the plugin has the trackers permission and declares hosts', () => {
    expect(check(withTrackers, { hosts, trackers: true }).errors).toEqual([])
    expect(check(withTrackers, { hosts, trackers: true }).def.search.fields.trackers.const).toHaveLength(2)
    for (const opts of [{ hosts }, { hosts, trackers: false }, { hosts: [], trackers: true }, { trackers: true }]) {
      expect(check(withTrackers, opts).errors.join(' | ')).toContain('the field "trackers" needs the plugin to ask for the "trackers" permission')
    }
  })
  it('are refused in a list or a detail step too, and read from the answer as well as constant', () => {
    expect(check(d => { d.detail.fields.trackers = 'announce' }, { hosts }).errors.join()).toContain('"trackers" permission')
    expect(check(d => { d.lists = { latest: { request: 'search', label: 'latest', rows: 'results', fields: { title: 'name', trackers: 'tr' } } } }, { hosts }).errors.join()).toContain('"trackers" permission')
    expect(check(d => { d.search.fields.trackers = 'announce' }, { hosts, trackers: true }).errors).toEqual([])
  })
  it('a constant list: 1 to 8 short texts', () => {
    const c = v => check(d => { d.search.fields.trackers = { const: v } }, { hosts, trackers: true }).errors.join(' | ')
    expect(c([])).toContain('a list of up to 8 short texts')
    expect(c(Array(9).fill('https://t.example.org/a'))).toContain('a list of up to 8 short texts')
    expect(c(['https://t.example.org/a', 3])).toContain('a list of up to 8 short texts')
    expect(c(['x'.repeat(SOURCE_LIMITS.text + 1)])).toContain('a list of up to 8 short texts')
    expect(c([''])).toContain('a list of up to 8 short texts')
    expect(c({ a: 1 })).toContain('"const" must be short text')
  })
})

describe('source-def: names and values of the wrong type', () => {
  const evil = { toString: null }
  it('never throws, and an inherited name is not a field or a request', () => {
    const cases = [
      [d => { d.search.request = evil }, '"request" must name one of "requests"'],
      [d => { d.search.request = 'toString' }, '"request" must name one of "requests"'],
      [d => { d.detail.request = 'constructor' }, '"request" must name one of "requests"'],
      [d => { d.requests.search.response = evil }, '"response" must be one of'],
      [d => { d.search.paging.type = evil }, '"type" must be one of'],
      [d => { d.search.paging.type = 'toString' }, '"type" must be one of'],
      [d => { d.search.fields.toString = 'name' }, '"toString" is not a standard field'],
      [d => { d.search.fields.constructor = 'name' }, '"constructor" is not a standard field'],
      [d => { d.search.fields.summary = { field: evil } }, '"field" must name a field listed before this one ("{"toString":null}" is not)'],
      [d => { d.search.keep = [{ field: evil, equals: 'x' }] }, '"field" must name a field this query extracts'],
      [d => { d.detail.when = 'toString' }, '"when" must name a standard field']
    ]
    for (const [mut, why] of cases) {
      let r
      expect(() => { r = check(mut) }).not.toThrow()
      expect(r.errors.join(' | ')).toContain(why)
    }
  })
})

// Security review #4: values nested ~2600 deep overflowed the validator's stack.
describe('source-def: values are nested at most 16 deep', () => {
  const nested = n => { let v = { const: 'a' }; for (let i = 0; i < n; i++) v = { first: [v, { const: 'b' }] }; return v }
  it('refuses deeper nesting with a reason, quickly, and keeps 16', () => {
    const a = performance.now()
    const r = check(d => { d.search.vars = { v: nested(2600) } })
    expect(performance.now() - a).toBeLessThan(200)
    expect(r.def).toBe(null)
    expect(r.errors.join(' ')).toMatch('nested more than 16 deep')
    expect(check(d => { d.search.vars = { v: nested(15) } }).errors).toEqual([])
  })
})

// Security review #10: `\` and escaped dots or slashes in a fixed path become / and .. once parsed.
describe('source-def: a fixed path says exactly what it means', () => {
  it('refuses backslashes and escaped . / \\ in the url template', () => {
    for (const url of ['https://example.org/a\\..\\x', 'https://example.org/a/%2e%2e/admin', 'https://example.org/a/%2E./x', 'https://example.org/a%2fb', 'https://example.org/a%5Cb', 'https://example.org/\\\\other.example.com/x']) {
      expect(check(d => { d.requests.search.url = url }).errors.join(' '), url).toMatch(/backslash|escaped/)
    }
    expect(check(d => { d.requests.search.url = 'https://example.org/a%20b/c' }).errors).toEqual([])
  })
})

// CodeRabbit on 572b795
describe('source-def: paging and flags', () => {
  const base = (search, url = { url: 'https://example.org/api', query: { q: '{query}' }, response: 'json' }) => ({ 'mote-source': 1, id: 'x', name: 'x', description: 'x', kinds: ['movie'], requests: { search: url }, search })
  it('a paging var must reach the request, directly or through a var the request uses', () => {
    const paged = vars => ({ request: 'search', vars, paging: { type: 'page', size: 10 }, rows: 'r', fields: { title: 't' } })
    expect(validateDefinition(base(paged({ p: { var: 'page' } })), { hosts: ['example.org'] }).errors.join()).toMatch('paging needs the request to use')
    expect(validateDefinition(base(paged({ p: { var: 'page' } }), { url: 'https://example.org/api', query: { q: '{query}', n: '{p}' }, response: 'json' }), { hosts: ['example.org'] }).errors).toEqual([])
    expect(validateDefinition(base(paged({ p: { var: 'page' }, n: { var: 'p' } }), { url: 'https://example.org/api', query: { q: '{query}', n: '{n}' }, response: 'json' }), { hosts: ['example.org'] }).errors).toEqual([])
    expect(validateDefinition(base(paged({}), { url: 'https://example.org/api', query: { q: '{query}', n: '{page}' }, response: 'json' }), { hosts: ['example.org'] }).errors).toEqual([])
  })
  it('keeps the i flag of a condition', () => {
    const r = validateDefinition(base({ request: 'search', rows: 'r', fields: { title: 't' }, keep: [{ field: 'title', matches: '^film$', flags: 'i' }, { field: 'title', matches: '^x' }] }), { hosts: ['example.org'] })
    expect(r.def.search.keep[0].flags).toBe('i')
    expect(r.def.search.keep[1].flags).toBeUndefined()
  })
})
