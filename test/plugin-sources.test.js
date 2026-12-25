import { describe, it, expect } from 'vitest'
import { providerInput, resultOf, supplied, checkedFields, suppliedLines, createDeclarative } from '../js/plugin-sources.js'
import { validateManifest } from '../js/plugin-manifest.js'
import { checkFixture, runFixture } from '../js/source-fixture.js'
import { validateDefinition } from '../js/source-def.js'
import { consentModel, searchResults } from '../js/plugin-page.js'
import { packageOf, runPlugin, fakeDeps } from './pluginkit.js'

const H = 'c'.repeat(40)
const te = new TextEncoder()
const definition = (over = {}) => ({
  'mote-source': 1,
  id: 'demo',
  name: 'Demo',
  description: 'A lawful test site.',
  kinds: ['movie'],
  requests: {
    search: { url: 'https://example.org/api', query: { q: '{query} {kind}' }, response: 'json' },
    item: { url: 'https://example.org/item/{row.id}', response: 'json' }
  },
  search: { request: 'search', kinds: { '*': '', movie: 'films' }, rows: 'results', fields: { title: 'name', id: 'id', infoHash: 'hash', year: 'year', poster: 'img' } },
  lists: { latest: { request: 'search', label: 'latest films', rows: 'results', fields: { title: 'name', id: 'id', infoHash: 'hash', year: 'year', poster: 'img', summary: 'about', license: 'lic', genres: 'tags', runtime: 'mins', language: 'lang', author: 'by' } } },
  detail: { request: 'item', fields: { infoHash: 'hash', summary: 'about' } },
  ...over
})
const manifest = (over = {}) => ({
  mote: 1,
  id: 'org.example.demo',
  name: 'Demo',
  version: '1.0.0',
  description: 'A data-only plugin.',
  author: 'Tests',
  license: 'MIT',
  files: ['sources/demo.json'],
  permissions: ['net', 'search', 'ui'],
  hosts: ['example.org'],
  contributes: {
    sources: ['sources/demo.json'],
    search: [{ id: 'demo', label: 'demo' }],
    tabs: [{ id: 'browse', label: 'demo', shelves: [{ source: 'demo', list: 'latest' }] }]
  },
  ...over
})
const files = (m = manifest(), d = definition()) => ({ 'plugin.json': m, 'sources/demo.json': d })

// the fake site: answers JSON by path
function net (answers) {
  const asked = []
  return {
    asked,
    fetch: async (url) => {
      asked.push(url)
      const u = new URL(url)
      const a = answers[u.pathname]
      if (a === undefined) return new Response('', { status: 404 })
      return new Response(JSON.stringify(typeof a === 'function' ? a(u) : a), { status: 200, headers: { 'content-type': 'application/json' } })
    }
  }
}

describe('plugin-sources: search words and rows', () => {
  it('passes plain words, one named kind, and a single year or resolution', () => {
    expect(providerInput('sintel kind:movie -trailer year:2010')).toEqual({ query: 'sintel', kind: 'movie', year: '2010', res: null })
    expect(providerInput('"big buck" kind:music')).toEqual({ query: 'big buck', kind: 'album', year: null, res: null })
    expect(providerInput('x kind:movie,show')).toEqual({ query: 'x', kind: null, year: null, res: null })
    expect(providerInput('emma kind:book').kind).toBe('audiobook')
    expect(providerInput('x kind:weird').kind).toBe(null)
    expect(providerInput(null)).toEqual({ query: '', kind: null, year: null, res: null })
    expect(providerInput('inception year:2010..2019')).toEqual({ query: 'inception', kind: null, year: null, res: null })
    expect(providerInput('inception -year:2010')).toEqual({ query: 'inception', kind: null, year: null, res: null })
    expect(providerInput('inception year:2010 year:2011')).toEqual({ query: 'inception', kind: null, year: null, res: null })
    expect(providerInput('inception year:1799').year).toBe(null)
    expect(providerInput('inception res:1080p')).toEqual({ query: 'inception', kind: null, year: null, res: '1080p' })
    expect(providerInput('inception res:1080p,720p')).toEqual({ query: 'inception', kind: null, year: null, res: null })
    expect(providerInput('inception resolution:4k')).toEqual({ query: 'inception', kind: null, year: null, res: '2160p' })
  })
  it('makes the result row every provider shows', () => {
    expect(resultOf({ title: 'Sintel', kind: 'movie', year: 2010, studio: 'Blender', summary: 'S', infoHash: H, url: 'https://example.org/x', poster: 'https://example.org/p.jpg', size: 5, runtime: 888, resolution: '1080p', seeders: 4 }))
      .toEqual({ title: 'Sintel', subtitle: 'Blender · S', meta: ['film', '1080p', '15 min', '4 seeders'], hash: H, link: 'https://example.org/x', image: 'https://example.org/p.jpg', size: 5, year: 2010, fields: expect.any(Object) })
    expect(resultOf({ title: 'A', released: '1999-01-02', runtime: 5400, thumb: 'https://example.org/t' })).toMatchObject({ year: 1999, meta: ['1 h 30 min'], image: 'https://example.org/t', subtitle: null, hash: null, size: null })
    expect(resultOf(null).title).toBe(undefined)
  })
  it('keeps the stored fields as the plugin\'s note, and checks a plugin\'s own fields', () => {
    expect(supplied({ title: 'A', infoHash: H, seeders: 3 })).toEqual({ note: { md: { title: 'A' } }, dropped: [] })
    expect(checkedFields({ title: ' A ', poster: 'https://evil.test/x.png', year: '2001' }, ['example.org'])).toEqual({ title: 'A', year: 2001 })
  })
  it('labels a stored record for the torrent page', () => {
    expect(suppliedLines({ kind: 'audiobook', author: 'A', narrator: 'N', runtime: 3600, uploaded: '2014-07-02T22:20:49Z', genres: ['x', 'y'], collections: [], url: 'https://example.org/i' }))
      .toEqual([['kind', 'audiobook'], ['runtime', '1 h 0 min'], ['author', 'A'], ['read by', 'N'], ['genres', 'x, y'], ['uploaded', '2014-07-02'], ['page', 'https://example.org/i']])
    expect(suppliedLines({ kind: 'other' })).toEqual([['kind', 'other']])
    expect(suppliedLines(null)).toEqual([])
  })
  it('search results from fields: an item without a hash can be completed', () => {
    const r = searchResults({ items: [{ fields: { title: 'A', id: 'a' } }, { fields: { title: 'B', infoHash: H } }] }, ['example.org'])
    expect(r.items.map(x => [x.title, x.resolvable, !!x.hash])).toEqual([['A', true, false], ['B', false, true]])
  })
})

describe('plugin-sources: a plugin made only of definitions', () => {
  it('the manifest: no main, only net/search/ui, tabs of shelves only, net required', () => {
    expect(validateManifest(manifest()).errors).toEqual([])
    const errs = m => validateManifest(m).errors.join(' | ')
    expect(errs(manifest({ permissions: ['net', 'search', 'ui', 'library.read'] }))).toMatch('needs code')
    expect(errs(manifest({ permissions: ['search', 'ui'] }))).toMatch('net')
    expect(errs(manifest({ contributes: { sources: ['sources/demo.json'], tabs: [{ id: 'x', label: 'x' }] } }))).toMatch('only have tabs made of "shelves"')
    expect(errs(manifest({ contributes: { search: [{ id: 'demo', label: 'demo' }] } }))).toMatch('"main" must name the entry script')
    expect(errs(manifest({ contributes: { sources: ['sources/other.json'] } }))).toMatch('not in "files"')
    expect(errs(manifest({ contributes: { sources: ['demo.js'] } }))).toMatch('must be .json files')
    expect(errs(manifest({ contributes: { sources: ['sources/demo.json', 'sources/demo.json'] } }))).toMatch('twice')
    expect(errs(manifest({ main: 'main.js', files: ['main.js'], contributes: { search: [{ id: 'a', label: 'a', source: 'demo' }] } }))).toMatch('needs "contributes.sources"')
    expect(errs(manifest({ contributes: { sources: ['sources/demo.json'], tabs: [{ id: 'b', label: 'b', shelves: [] }] } }))).toMatch('1 to 6')
    expect(errs(manifest({ contributes: { sources: ['sources/demo.json'], tabs: [{ id: 'b', label: 'b', shelves: [{ source: 'Bad Id', list: 'x' }] }] } }))).toMatch('each "contributes.tabs.shelves" entry')
    expect(errs(manifest({ main: 'main.js', files: ['main.js'], permissions: ['ui'], contributes: { tabs: [{ id: 'b', label: 'b', shelves: [{ source: 'demo', list: 'x' }] }] } }))).toMatch('needs "contributes.sources"')
  })
  it('the package: every definition valid on the plugin\'s hosts, and what the manifest names exists', async () => {
    const pkg = await packageOf(files())
    expect(Object.keys(pkg.sources)).toEqual(['demo'])
    expect(pkg.manifest.main).toBe(null)
    const refused = async (f, why) => { await expect(packageOf(f)).rejects.toThrow(why) }
    await refused(files(manifest({ hosts: ['example.com'] })), 'not one of the plugin\'s declared hosts')
    await refused(files(manifest(), { ...definition(), script: 'x' }), 'unknown key "script"')
    await refused(files(manifest({ contributes: { sources: ['sources/demo.json'], search: [{ id: 'other', label: 'o' }] } })), 'needs a source definition with the id "other"')
    await refused(files(manifest(), definition({ search: undefined })), 'has no "search"')
    await refused(files(manifest({ contributes: { sources: ['sources/demo.json'], tabs: [{ id: 'b', label: 'b', shelves: [{ source: 'nope', list: 'latest' }] }] } })), 'not one of the plugin\'s source definitions')
    await refused(files(manifest({ contributes: { sources: ['sources/demo.json'], tabs: [{ id: 'b', label: 'b', shelves: [{ source: 'demo', list: 'nope' }] }] } })), 'does not have')
    await refused({ 'plugin.json': manifest({ files: ['sources/demo.json', 'sources/two.json'], contributes: { sources: ['sources/demo.json', 'sources/two.json'] } }), 'sources/demo.json': definition(), 'sources/two.json': definition() }, 'already has the id "demo"')
    await refused({ 'plugin.json': manifest(), 'sources/demo.json': te.encode('{' + ' '.repeat(70 * 1024) + '}') }, 'larger than 64 KiB')
  })
  it('may ask for trackers; a definition that names trackers needs that permission and hosts', async () => {
    const tr = definition({ search: { ...definition().search, fields: { ...definition().search.fields, trackers: { const: ['https://t.example.org/announce'] } } } })
    const m = manifest({ permissions: ['net', 'search', 'ui', 'trackers'] })
    expect(validateManifest(m).errors).toEqual([])
    const pkg = await packageOf(files(m, tr))
    expect(pkg.sources.demo.search.fields.trackers.const).toEqual(['https://t.example.org/announce'])
    await expect(packageOf(files(manifest(), tr))).rejects.toThrow('the field "trackers" needs the plugin to ask for the "trackers" permission')
    const c = consentModel(pkg.manifest, { kind: 'zip' })
    expect(JSON.stringify(c)).toContain('trackers on the sites listed below')
  })
  it('the consent dialog says it has no code', async () => {
    const pkg = await packageOf(files())
    const c = consentModel(pkg.manifest, { kind: 'zip' })
    expect(c.dataOnly).toBe(true)
    expect(c.note).toMatch('contains no code')
  })
  it('runs in the host without a sandbox: search, tab, item, open, add, resolve', async () => {
    const site = net({
      '/api': u => ({ results: [{ name: 'Sintel ' + u.searchParams.get('q').trim(), id: 's1', hash: H, year: 2010, img: 'https://example.org/p.jpg', about: 'Open movie', lic: 'CC-BY', tags: ['Animation'], mins: '888', lang: 'en', by: 'Colin' }, { name: 'NoHash', id: 'n1' }] }),
      '/item/n1': { hash: 'd'.repeat(40), about: 'More' },
      '/item/s1': { about: 'S' }
    })
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: site.fetch }
    const acted = []
    deps.page = { open: async (f, pid) => { acted.push(['open', f.title, f.infoHash, pid]); return true }, add: async (f, pid) => { acted.push(['add', f.title, f.infoHash, pid]); return true } }
    const p = await runPlugin(await packageOf(files()), { deps })
    const r = await p.call('search', { provider: 'demo', query: 'sintel kind:movie', page: 1 })
    expect(p.host.list()[0].state).toBe('running')
    expect(site.asked[0]).toBe('https://example.org/api?q=sintel+films')
    expect(r.items[0].fields).toMatchObject({ title: 'Sintel sintel films', infoHash: H })
    expect(await p.call('search', { provider: 'demo', query: '-x', page: 1 })).toEqual({ items: [], more: false })
    const v = await p.call('view', { tab: 'browse', path: '' })
    expect(v.children[1]).toMatchObject({ type: 'shelf', title: 'latest films', count: 2 })
    expect(v.children[1].children[0]).toMatchObject({ type: 'tile', image: 'https://example.org/p.jpg', subtitle: '2010 · Colin', action: { route: 'item/demo/latest/0' } })
    const item = await p.call('view', { tab: 'browse', path: 'item/demo/latest/0' })
    expect(item.children.map(c => c.type)).toEqual(['back', 'detail', 'text', 'text'])
    expect(item.children[1].lines).toEqual(['Colin', '2010 · 15 min · en', 'Animation'])
    const other = await p.call('view', { tab: 'browse', path: 'item/demo/latest/1' })
    expect(other.children[2]).toMatchObject({ tone: 'dim', text: 'No description.' })
    expect((await p.call('view', { tab: 'browse', path: 'item/demo/latest/9' })).children[1].text).toMatch('no longer listed')
    expect((await p.call('view', { tab: 'browse', path: 'item/demo/nope/0' })).children[1].text).toBe('Not found.')
    await p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', n: 1 } })
    await p.call('event', { tab: 'browse', event: 'add', value: { source: 'demo', list: 'latest', n: 0 } })
    expect(await p.call('event', { tab: 'browse', event: 'other' })).toBe(undefined)
    await expect(p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', n: 7 } })).rejects.toThrow('no longer listed')
    expect(acted).toEqual([['open', 'NoHash', 'd'.repeat(40), 'org.example.demo'], ['add', 'Sintel', H, 'org.example.demo']])
    expect(await p.call('resolve', { provider: 'demo', fields: { title: 'X', id: 'n1' } })).toMatchObject({ infoHash: 'd'.repeat(40), summary: 'More' })
    await expect(p.call('resolve', { provider: 'demo', fields: { title: 'X', id: 's1' } })).rejects.toThrow('gives no torrent')
    await expect(p.call('view', { tab: 'nope', path: '' })).rejects.toThrow('no such tab')
    await expect(p.call('search', { provider: 'nope', query: 'x' })).rejects.toThrow('no such search provider')
    expect(p.sandboxes).toHaveLength(0)
    p.close()
  })
  it('a shelf whose list fails says so; an empty one says nothing is listed', async () => {
    const site = net({ '/api': { results: [] } })
    const m = manifest({ contributes: { sources: ['sources/demo.json'], search: [{ id: 'demo', label: 'demo' }], tabs: [{ id: 'browse', label: 'demo', shelves: [{ source: 'demo', list: 'latest' }, { source: 'demo', list: 'broken' }] }] } })
    const d = definition({ requests: { ...definition().requests, gone: { url: 'https://example.org/gone', response: 'json' } }, lists: { ...definition().lists, broken: { request: 'gone', label: 'broken', rows: 'r', fields: { title: 't' } } } })
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: site.fetch }
    const p = await runPlugin(await packageOf(files(m, d)), { deps })
    const v = await p.call('view', { tab: 'browse', path: '' })
    expect(v.children.slice(1)).toEqual([{ type: 'empty', text: 'latest films: nothing listed.' }, { type: 'notice', text: 'broken: the site answered 404' }])
    await expect(p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', n: 0 } })).rejects.toThrow('not available here')
    p.close()
  })
  it('needs its permissions', async () => {
    const pkg = await packageOf(files())
    const d = createDeclarative({ id: 'x', manifest: pkg.manifest, pkg, granted: new Set(['ui']), api: {} })
    await expect(d.search({ provider: 'demo', query: 'x' })).rejects.toThrow('"search" was not granted')
    const d2 = createDeclarative({ id: 'x', manifest: pkg.manifest, pkg, granted: new Set(['search']), api: {} })
    await expect(d2.search({ provider: 'demo', query: 'x' })).rejects.toThrow('"net" was not granted')
    expect(() => d2.source('nope')).toThrow('no source definition')
    expect(d2.provides).toEqual(['search', 'view', 'event', 'resolve'])
  })
  // security review #9: a newer search stops the one before it; stopping the plugin stops them all
  it('a newer search for the same provider, or stopping the plugin, stops a search still running', async () => {
    const gates = []
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: () => new Promise(resolve => gates.push(() => resolve(new Response(JSON.stringify({ results: [{ name: 'A', hash: H }] }), { status: 200, headers: { 'content-type': 'application/json' } })))) }
    const p = await runPlugin(await packageOf(files()), { deps })
    const first = p.call('search', { provider: 'demo', query: 'one', page: 1 })
    await new Promise(resolve => setTimeout(resolve, 20))
    const second = p.call('search', { provider: 'demo', query: 'two', page: 1 })
    await new Promise(resolve => setTimeout(resolve, 20))
    gates.shift()()
    await expect(first).rejects.toThrow('stopped')
    await new Promise(resolve => setTimeout(resolve, 20))
    gates.shift()()
    expect((await second).items).toHaveLength(1)
    const third = p.call('search', { provider: 'demo', query: 'three', page: 1 })
    await new Promise(resolve => setTimeout(resolve, 20))
    p.host.stop(p.id)
    gates.shift()?.()
    await expect(third).rejects.toThrow('stopped')
    // leaving the screen stops runs without stopping the plugin
    const fourth = p.call('search', { provider: 'demo', query: 'four', page: 1 })
    await new Promise(resolve => setTimeout(resolve, 20))
    p.host.stopRuns()
    gates.shift()?.()
    await expect(fourth).rejects.toThrow('stopped')
    p.close()
  })
  // CodeRabbit on 572b795: the interpreter was made after verification even if the plugin was stopped meanwhile
  it('a plugin turned off while its interpreter is being prepared makes no interpreter and no request', async () => {
    const deps = fakeDeps()
    let asked = 0
    deps.net = { bridge: () => null, fetch: async () => { asked++; return new Response('{}', { status: 200 }) } }
    const p = await runPlugin(await packageOf(files()), { deps })
    p.host.stop(p.id)
    const pending = p.call('search', { provider: 'demo', query: 'one', page: 1 })
    await p.host.setEnabled(p.id, false)
    await expect(pending).rejects.toThrow(/stopped|turned off/)
    expect(asked).toBe(0)
    expect(p.host.get(p.id).local).toBeFalsy()
    p.close()
  })
  // CodeRabbit on 572b795: an Open that timed out still opened later; a stopped view went on to its next shelf
  it('an Open past its deadline does not act when the slow detail arrives', async () => {
    const gates = []
    const deps = fakeDeps()
    const json = o => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    deps.net = { bridge: () => null, fetch: url => new URL(url).pathname === '/api' ? json({ results: [{ name: 'A', id: 'a1' }] }) : new Promise(resolve => gates.push(() => resolve(json({ hash: H })))) }
    const acted = []
    deps.page = { open: async f => { acted.push(f.title); return true }, add: async () => true }
    const timers = { setTimeout: (fn, ms) => setTimeout(fn, ms >= 10000 ? 30 : ms), clearTimeout: t => clearTimeout(t) }
    const p = await runPlugin(await packageOf(files()), { deps, timers })
    const pressed = p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', n: 0 } })
    await expect(pressed).rejects.toThrow('took longer')
    gates.shift()?.()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(acted).toEqual([])
    p.close()
  })
  it('a view stopped while its first shelf loads asks for no further shelf', async () => {
    const gates = []
    let asked = 0
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: () => { asked++; return new Promise(resolve => gates.push(() => resolve(new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } })))) } }
    const d = definition({ lists: { ...definition().lists, other: { ...definition().lists.latest, label: 'other' } } })
    const m = manifest({ contributes: { ...manifest().contributes, tabs: [{ id: 'browse', label: 'demo', shelves: [{ source: 'demo', list: 'latest' }, { source: 'demo', list: 'other' }] }] } })
    const p = await runPlugin(await packageOf(files(m, d)), { deps })
    const v = p.call('view', { tab: 'browse', path: '' })
    await new Promise(resolve => setTimeout(resolve, 20))
    p.host.stopRuns()
    gates.shift()?.()
    await expect(v).rejects.toThrow('stopped')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(asked).toBe(1)
    p.close()
  })
  it('a plugin with code can still use a definition for one provider', async () => {
    const m = manifest({ main: 'main.js', files: ['main.js', 'sources/demo.json'], contributes: { sources: ['sources/demo.json'], search: [{ id: 'mine', label: 'mine', source: 'demo' }] } })
    const pkg = await packageOf({ 'plugin.json': m, 'main.js': 'mote.provide({})', 'sources/demo.json': definition() })
    const d = createDeclarative({ id: 'x', manifest: pkg.manifest, pkg, granted: new Set(['search', 'net']), api: {} })
    expect(d.provides).toEqual(['search', 'resolve'])
  })
})

describe('source-fixture', () => {
  const def = validateDefinition(definition(), { hosts: ['example.org'] }).def
  const fx = (over = {}) => ({ 'mote-fixture': 1, source: 'demo', run: 'search', input: { query: 'sintel' }, responses: [{ file: 'a.json', url: 'https://example.org/api?q=sintel+' }], expect: { count: 1, more: false, items: [{ title: 'Sintel', year: 2010 }] }, ...over })
  const read = async f => te.encode(f === 'a.json' ? JSON.stringify({ results: [{ name: 'Sintel', year: 2010, hash: H }] }) : JSON.stringify({ hash: H, about: 'x' }))
  it('checks a fixture\'s shape', () => {
    expect(checkFixture(fx()).errors).toEqual([])
    expect(checkFixture([]).errors).toEqual(['a fixture must be a JSON object'])
    const e = checkFixture({ 'mote-fixture': 2, x: 1, run: 'walk', input: 'x', responses: [{ file: '../x' }, { file: 'a', bad: 1 }], expect: { items: [5, { score: 1 }], other: 1 } }).errors.join(' | ')
    for (const w of ['unknown key "x"', '"mote-fixture" must be 1', '"source"', '"run"', '"input" must be an object', 'each response is', 'unknown key "bad"', 'expected rows are objects', '"score" in "expect"', 'unknown key "expect.other"']) expect(e).toContain(w)
    expect(checkFixture(fx({ run: 'list', input: {} })).errors[0]).toMatch('"list"')
    expect(checkFixture(fx({ run: 'detail', input: {} })).errors[0]).toMatch('"fields"')
    expect(checkFixture(fx({ responses: 'x', expect: 'x' })).errors).toHaveLength(2)
  })
  it('runs one, comparing requests and rows', async () => {
    expect((await runFixture(def, fx(), ['example.org'], read)).ok).toBe(true)
    const bad = await runFixture(def, fx({ responses: [{ file: 'a.json', url: 'https://example.org/other' }, { file: 'b.json' }], expect: { count: 2, more: true, items: [{ title: 'Other' }, { title: 'x' }] } }), ['example.org'], read)
    expect(bad.problems).toEqual([
      'request 1 went to https://example.org/api?q=sintel+, the fixture expected https://example.org/other',
      'the fixture has 2 answers, only 1 were asked for',
      'expected 2 rows, got 1',
      'expected more: true, got false',
      'row 1 title: expected "Other", got "Sintel"',
      'row 2 is missing'
    ])
  })
  it('details, lists, expected errors and requests without answers', async () => {
    const d = await runFixture(def, fx({ run: 'detail', input: { fields: { title: 'A', id: 'a' } }, responses: [{ file: 'b.json' }], expect: { fields: { infoHash: H, summary: 'y' } } }), ['example.org'], read)
    expect(d.problems).toEqual(['summary: expected "y", got "x"'])
    const l = await runFixture(def, fx({ run: 'list', input: { list: 'latest' }, responses: [{ file: 'a.json' }], expect: { count: 1 } }), ['example.org'], read)
    expect(l.ok).toBe(true)
    const none = await runFixture(def, fx({ responses: [] }), ['example.org'], read)
    expect(none.problems[0]).toMatch('no answer for')
    const failed = await runFixture(def, fx({ responses: [{ file: 'a.json', status: 500 }], expect: { error: 'answered 500' } }), ['example.org'], read)
    expect(failed.ok).toBe(true)
    const wrong = await runFixture(def, fx({ responses: [{ file: 'a.json', status: 500 }], expect: { error: 'something else' } }), ['example.org'], read)
    expect(wrong.problems[0]).toMatch('got "the site answered 500"')
    const ran = await runFixture(def, fx({ expect: { error: 'x' } }), ['example.org'], read)
    expect(ran.problems[0]).toMatch('but it ran')
    const big = await runFixture(def, fx({ expect: {} }), ['example.org'], async () => new Uint8Array(3 * 1024 * 1024))
    expect(big.problems[0]).toMatch('larger than')
  })
})

// CodeRabbit on 572b795: a detail fixture that expected rows passed whatever came out
describe('source-fixture: expectations fit the run', () => {
  const fx = (run, expect, input) => ({ 'mote-fixture': 1, source: 'demo', run, input: input || (run === 'detail' ? { fields: { title: 't' } } : run === 'list' ? { list: 'latest' } : { query: 'q' }), responses: [], expect })
  it('detail fixtures expect fields (or an error); search and list fixtures expect rows (or an error)', () => {
    for (const k of ['items', 'count', 'more']) expect(checkFixture(fx('detail', { [k]: k === 'items' ? [{ title: 'x' }] : k === 'count' ? 1 : true })).errors.join(), k).toMatch('detail')
    expect(checkFixture(fx('search', { fields: { title: 'x' } })).errors.join()).toMatch('fields')
    expect(checkFixture(fx('list', { fields: { title: 'x' } })).errors.join()).toMatch('fields')
    for (const run of ['search', 'list', 'detail']) expect(checkFixture(fx(run, { error: 'x' })).errors, run).toEqual([])
    expect(checkFixture(fx('detail', { fields: { title: 'x' } })).errors).toEqual([])
    expect(checkFixture(fx('search', { count: 1, more: false, items: [{ title: 'x' }] })).errors).toEqual([])
  })
})
