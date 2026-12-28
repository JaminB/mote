import { describe, it, expect } from 'vitest'
import { providerInput, resultOf, supplied, checkedFields, suppliedLines, licenseOf, createDeclarative } from '../js/plugin-sources.js'
import { validateManifest } from '../js/plugin-manifest.js'
import { checkFixture, runFixture } from '../js/source-fixture.js'
import { validateDefinition } from '../js/source-def.js'
import { consentModel, searchResults } from '../js/plugin-page.js'
import { check } from '../js/plugin-view.js'
import { createPluginStore } from '../js/plugin-store.js'
import { packageOf, runPlugin, fakeDeps, bencode } from './pluginkit.js'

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

const waitFor = async fn => { for (let n = 0; n < 200; n++) { const v = await fn(); if (v) return v; await new Promise(resolve => setTimeout(resolve, 5)) } throw new Error('waited too long') }
// a tab once every shelf of it is there
const settled = p => waitFor(async () => { const v = await p.call('view', { tab: 'browse', path: '' }); return !JSON.stringify(v).includes('asking ') && v })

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
    expect(c.note).not.toMatch('trackers')
    expect(consentModel({ ...pkg.manifest, permissions: [...pkg.manifest.permissions, 'health'] }, { kind: 'zip' }).note).toMatch('ask public trackers how many people share a title')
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
    deps.page = Object.fromEntries(['open', 'play', 'add'].map(k => [k, async (f, pid) => { acted.push([k, f.title, f.infoHash, pid]); return true }]))
    const p = await runPlugin(await packageOf(files()), { deps })
    const r = await p.call('search', { provider: 'demo', query: 'sintel kind:movie', page: 1 })
    expect(p.host.list()[0].state).toBe('running')
    expect(site.asked[0]).toBe('https://example.org/api?q=sintel+films')
    expect(r.items[0].fields).toMatchObject({ title: 'Sintel sintel films', infoHash: H })
    expect(await p.call('search', { provider: 'demo', query: '-x', page: 1 })).toEqual({ items: [], more: false })
    const early = await p.call('view', { tab: 'browse', path: '' })
    expect(early.children).toEqual([{ type: 'heading', level: 1, text: 'demo' }, expect.objectContaining({ type: 'form', inline: true }), { type: 'shelf', title: 'latest films', about: undefined, waiting: 'asking Demo…' }])
    const v = await settled(p)
    expect(v.children[2]).toMatchObject({ type: 'shelf', title: 'latest films', count: 2 })
    expect(v.children[2].children[0]).toMatchObject({ type: 'tile', image: 'https://example.org/p.jpg', subtitle: '2010 · Colin', action: { route: 'item/demo/latest/s1' } })
    const item = await p.call('view', { tab: 'browse', path: 'item/demo/latest/s1' })
    expect(item.children.map(c => c.type)).toEqual(['back', 'detail', 'text', 'text'])
    expect(item.children[1].children).toEqual([{ type: 'row', children: [
      { type: 'button', label: 'play', icon: 'play', action: { event: 'play', value: { source: 'demo', list: 'latest', key: 's1' } } },
      { type: 'button', label: 'add to library', style: 'secondary', action: { event: 'add', value: { source: 'demo', list: 'latest', key: 's1' } } }
    ] }])
    expect(item.children[1].lines).toEqual(['Colin', '2010 · 15 min · en', 'Animation'])
    const other = await p.call('view', { tab: 'browse', path: 'item/demo/latest/n1' })
    expect(other.children[2]).toMatchObject({ tone: 'dim', text: 'No description.' })
    expect((await p.call('view', { tab: 'browse', path: 'item/demo/latest/gone' })).children[1].text).toMatch('answered 404')
    expect((await p.call('view', { tab: 'browse', path: 'item/demo/nope/s1' })).children[1].text).toBe('Not found.')
    await p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', key: 'n1' } })
    const before = site.asked.length
    await p.call('event', { tab: 'browse', event: 'play', value: { source: 'demo', list: 'latest', key: 'n1' } })
    expect(site.asked).toHaveLength(before) // read once, however often it is pressed
    await p.call('event', { tab: 'browse', event: 'add', value: { source: 'demo', list: 'latest', key: 's1' } })
    expect(await p.call('event', { tab: 'browse', event: 'other' })).toBe(undefined)
    await expect(p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', key: 'no key' } })).rejects.toThrow('no longer listed')
    expect(acted).toEqual([['open', 'NoHash', 'd'.repeat(40), 'org.example.demo'], ['play', 'NoHash', 'd'.repeat(40), 'org.example.demo'], ['add', 'Sintel', H, 'org.example.demo']])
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
    const v = await settled(p)
    expect(v.children.slice(2)).toEqual([{ type: 'empty', text: 'latest films: nothing listed.' }, { type: 'notice', text: 'broken: the site answered 404' }, { type: 'row', children: [{ type: 'button', label: 'try broken again', style: 'secondary', small: true, action: { event: 'more', value: { source: 'demo', list: 'broken' } } }] }])
    await expect(p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', key: 'x' } })).rejects.toThrow('not available here')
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
    const pressed = p.call('event', { tab: 'browse', event: 'open', value: { source: 'demo', list: 'latest', key: 'a1' } })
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
    await p.call('view', { tab: 'browse', path: '' }) // there at once, its shelves still being read
    await waitFor(() => asked)
    p.host.stopRuns()
    gates.shift()?.()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(asked).toBe(1)
    p.close()
  })
  it('draws the screen again as each shelf arrives, and reads on with "more"', async () => {
    const told = []
    const deps = fakeDeps()
    const page = u => ({ total: 3, results: u.searchParams.get('p') === '1' ? [{ name: 'A', id: 'a', hash: H }, { name: 'B', id: 'b', hash: H }] : [{ name: 'B', id: 'b', hash: H }, { name: 'C', id: 'c', hash: H }] })
    const site = net({ '/api': page })
    deps.net = { bridge: () => null, fetch: site.fetch }
    deps.page = { changed: (pid, tab) => told.push([pid, tab]) }
    const d = definition()
    d.requests.search.query = { p: '{page}' }
    delete d.search
    d.lists.latest.paging = { type: 'page', size: 2, total: 'total' }
    const m = manifest(); delete m.contributes.search; m.permissions = ['net', 'ui']
    const p = await runPlugin(await packageOf(files(m, d)), { deps })
    const v = await settled(p)
    expect(told).toEqual([['org.example.demo', 'browse']])
    expect(v.children[2]).toEqual({ type: 'row', children: [{ type: 'button', label: 'more latest films', style: 'secondary', small: true, action: { event: 'more', value: { source: 'demo', list: 'latest' } } }] })
    await p.call('event', { tab: 'browse', event: 'more', value: { source: 'demo', list: 'latest' } })
    await waitFor(() => told.length === 2)
    const all = await settled(p)
    expect(all.children[1].children.map(c => c.title)).toEqual(['A', 'B', 'C']) // B came twice
    expect(all.children).toHaveLength(2)
    p.close()
  })
  it('an address of an item that is not listed asks for that item', async () => {
    const site = net({ '/api': { results: [] }, '/item/z9': { hash: H, about: 'About it', name: 'Zed' } })
    const deps = fakeDeps(); deps.net = { bridge: () => null, fetch: site.fetch }
    const p = await runPlugin(await packageOf(files(manifest(), definition({ detail: { request: 'item', fields: { title: 'name', infoHash: 'hash', summary: 'about' } } }))), { deps })
    for (let n = 0; n < 2; n++) expect((await p.call('view', { tab: 'browse', path: 'item/demo/latest/z9' })).children[1]).toMatchObject({ type: 'detail', title: 'Zed' })
    expect(site.asked.filter(u => u.includes('/item/'))).toHaveLength(1)
    p.close()
  })
  it('says how many share it, where the page knows', async () => {
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: net({ '/api': { results: [{ name: 'A', id: 'a', hash: H }] } }).fetch }
    let n = null
    const asked = []
    deps.page = { sharing: (f, pid, tab) => { asked.push([f.infoHash, pid, tab]); return n } }
    const p = await runPlugin(await packageOf(files()), { deps })
    const said = async v => { n = v; return (await p.call('view', { tab: 'browse', path: 'item/demo/latest/a' })).children[1].children[1]?.text }
    expect(await said(null)).toBe(undefined)
    expect(await said('asking')).toBe('checking who shares this…')
    expect(await said(0)).toMatch('Nobody is sharing this right now')
    expect(await said(1)).toBe('One person is sharing this right now.')
    expect(await said(1200)).toBe('1,200 people are sharing this right now.')
    expect(asked[0]).toEqual([H, 'org.example.demo', 'browse'])
    p.close()
  })
  it('a plugin with code can still use a definition for one provider', async () => {
    const m = manifest({ main: 'main.js', files: ['main.js', 'sources/demo.json'], contributes: { sources: ['sources/demo.json'], search: [{ id: 'mine', label: 'mine', source: 'demo' }] } })
    const pkg = await packageOf({ 'plugin.json': m, 'main.js': 'mote.provide({})', 'sources/demo.json': definition() })
    const d = createDeclarative({ id: 'x', manifest: pkg.manifest, pkg, granted: new Set(['search', 'net']), api: {} })
    expect(d.provides).toEqual(['search', 'resolve'])
  })
})

describe('plugin-sources: titles written into the definition', () => {
  const X = (over = {}) => ({ id: 'one', title: 'One', year: 1940, infoHash: H, imdb: 'tt0000001', poster: 'https://example.org/one.jpg', license: 'https://creativecommons.org/licenses/by/3.0/', url: 'https://example.org/one', ...over })
  const written = (over = {}, more = {}) => ({ 'mote-source': 1, id: 'demo', name: 'Demo', description: 'Written down.', kinds: ['movie'], lists: { latest: { label: 'chosen', kind: 'movie', about: 'Free to share.', items: [X(), X({ id: 'two', title: 'Two', infoHash: 'd'.repeat(40) })], ...over } }, ...more })
  const m = () => { const x = manifest({ permissions: ['net', 'ui'] }); delete x.contributes.search; return x }
  const open = async (d, page = {}, fetch = async () => { throw new Error('asked') }) => {
    const deps = fakeDeps(); deps.net = { bridge: () => null, fetch }; deps.page = page
    return runPlugin(await packageOf(files(m(), d)), { deps })
  }
  it('is checked like every other field', () => {
    const errs = (over, more) => validateDefinition(written(over, more), { hosts: ['example.org'] }).errors.join(' | ')
    expect(errs()).toBe('')
    expect(errs({ items: [] })).toMatch('1 to 50 titles')
    expect(errs({ items: [5] })).toMatch('an object of standard fields')
    expect(errs({ items: [X({ stars: 5 })] })).toMatch('"stars" is not a standard field')
    expect(errs({ items: [X({ infoHash: 'x' })] })).toMatch('"infoHash" is not a valid value')
    expect(errs({ items: [X({ url: 'https://example.com/one' })] })).toMatch('"url" is not a valid value')
    expect(errs({ items: [{ title: 'One' }] })).toMatch('needs a "title" and an "infoHash"')
    expect(errs({ reuse: 60 })).toMatch('unknown key "reuse"')
    expect(errs({ about: 'x'.repeat(201) })).toMatch('"about"')
    expect(errs({ about: 5 })).toMatch('"about"')
    expect(errs({}, { search: { request: 'none' } })).toMatch('"requests" must name')
  })
  it('asks no site; posters while lookups are on, else the picture given', async () => {
    let on = true
    const p = await open(written(), { posters: () => on })
    const v = await settled(p)
    expect(v.children[1]).toMatchObject({ type: 'shelf', title: 'chosen', about: 'Free to share.', portrait: true, count: 2 })
    expect(v.children[1].children[0]).toMatchObject({ portrait: true, image: 'poster:tt0000001', subtitle: '1940' })
    on = false
    expect((await p.call('view', { tab: 'browse', path: '' })).children[1].children[0].image).toBe('https://example.org/one.jpg')
    p.close()
  })
  it('an item says its license once, in words and linked, and links to its page', async () => {
    const p = await open(written())
    const v = await p.call('view', { tab: 'browse', path: 'item/demo/latest/one' })
    expect(v.children.slice(3)).toEqual([
      { type: 'link', label: 'Creative Commons Attribution 3.0 (CC BY 3.0)', action: { page: 'https://creativecommons.org/licenses/by/3.0/' } },
      { type: 'link', label: 'its page on example.org', action: { page: 'https://example.org/one' } }
    ])
    // the page's check lets Mote's own shelves name posters and link out, never a plugin's code
    const node = check(v, { hosts: ['example.org'], own: true })
    expect(node.children).toHaveLength(5)
    expect(() => check(v, { hosts: ['example.org'] })).toThrow('links out are for Mote')
    p.close()
  })
  it('a press reads today\'s torrent; when the site does not answer, the one written down does', async () => {
    const got = []
    const d = written({}, { requests: { item: { url: 'https://example.org/item/{row.id}', response: 'json' } }, detail: { request: 'item', fields: { infoHash: 'hash' } } })
    const site = net({ '/item/one': { hash: 'e'.repeat(40) } })
    const p = await open(d, { play: async f => { got.push([f.title, f.infoHash]); return true } }, site.fetch)
    for (const key of ['one', 'two', 'one']) await p.call('event', { tab: 'browse', event: 'play', value: { source: 'demo', list: 'latest', key } })
    expect(got).toEqual([['One', 'e'.repeat(40)], ['Two', 'd'.repeat(40)], ['One', 'e'.repeat(40)]])
    expect(site.asked).toHaveLength(2)
    p.close()
  })
  it('a license in words', () => {
    expect(licenseOf('http://creativecommons.org/licenses/by-nc-sa/3.0/us/')).toEqual({ text: 'Creative Commons Attribution-NonCommercial-ShareAlike 3.0 (CC BY-NC-SA 3.0)', href: 'https://creativecommons.org/licenses/by-nc-sa/3.0/' })
    expect(licenseOf('http://creativecommons.org/publicdomain/zero/1.0/').text).toBe('No rights reserved (CC0)')
    expect(licenseOf('http://creativecommons.org/licenses/publicdomain/')).toEqual(licenseOf('https://creativecommons.org/publicdomain/mark/1.0/'))
    expect(licenseOf('Public domain in the United States')).toEqual({ text: 'Public domain in the United States', href: null })
    for (const s of ['https://creativecommons.org.example.org/licenses/by/3.0/', 'https://creativecommons.org/licenses/other/3.0/']) expect(licenseOf(s)).toEqual({ text: s, href: null })
    expect(licenseOf(null)).toEqual({ text: '', href: null })
  })
})

describe('plugin-sources: a search in the tab', () => {
  const films = n => ({ label: 'chosen', kind: 'movie', items: Array.from({ length: n }, (_, i) => ({ id: 'f' + i, title: ['Low Tide', 'Déjà Two'][i] || 'Film ' + i, year: 1940 + i, infoHash: String(i).padStart(40, 'a'), imdb: 'tt000000' + i })) })
  const other = { 'mote-source': 1, id: 'quiet', name: 'Quiet', description: 'No search.', kinds: ['album'], requests: { feed: { url: 'https://example.org/feed', response: 'json' } }, lists: { shows: { label: 'shows', kind: 'album', request: 'feed', reuse: 1800, onPress: true, rows: 'results', fields: { id: 'id', title: 'name', artist: 'by', infoHash: 'hash' } } } }
  async function tab ({ list = films(3), fetch, permissions, second, licensed } = {}) {
    const d = definition(); if (licensed) d.search.fields = { ...d.search.fields, license: 'lic' }; d.lists = { chosen: list }; d.detail = { request: 'item', fields: { title: 'name', infoHash: 'hash' } }
    const m = manifest({ permissions: ['net', 'ui', 'search', 'trackers'], files: ['sources/demo.json', 'quiet.json'], contributes: { sources: ['sources/demo.json', 'quiet.json'], search: [{ id: 'demo', label: 'demo' }], tabs: [{ id: 'browse', label: 'demo', shelves: [{ source: 'demo', list: 'chosen' }, { source: 'quiet', list: 'shows' }] }] } })
    const site = net({
      '/api': u => ({ total: u.searchParams.get('q').trim() === 'nothing' ? 0 : 60, results: u.searchParams.get('q').trim() === 'nothing' ? [] : [{ name: 'Found ' + u.searchParams.get('p'), id: 'x' + u.searchParams.get('p'), hash: H, year: 1950 }] }),
      '/item/x9': { name: 'Nine', hash: 'd'.repeat(40) },
      '/feed': { results: [{ name: 'Harbor Hall, low tide', id: '7', by: 'The Glass Hours', hash: 'e'.repeat(40) }] }
    })
    d.requests.search.query = { q: d.requests.search.query.q, p: '{page}' }
    d.search.paging = { type: 'page', size: 1, total: 'total' }
    d.search.fields = { ...d.search.fields, kind: { const: 'movie' }, trackers: { const: ['http://t.example.org/announce'] }, url: { field: 'id', pipe: [{ prefix: 'https://example.org/details/' }] } }
    if (permissions) { m.permissions = permissions; delete m.contributes.search }
    const deps = fakeDeps(); deps.net = { bridge: () => null, fetch: fetch || site.fetch }
    const t = { asked: site.asked, words: [], changed: 0, played: [] }
    deps.page = { words: (pid, id, q) => t.words.push([id, q]), changed: () => t.changed++, play: async f => { t.played.push(f.title); t.last = f; return true } }
    if (second) for (const a of [m.files, m.contributes.sources]) a.push('again.json')
    const pkg = await packageOf({ ...files(m, d), 'quiet.json': JSON.stringify(other), ...(second ? { 'again.json': JSON.stringify({ ...d, id: 'again', name: 'Again', lists: {}, search: { ...d.search, fields: definition().search.fields } }) } : {}) })
    t.p = await runPlugin(pkg, { deps })
    t.view = (q, path = '') => t.p.call('view', { tab: 'browse', path, query: { q } })
    t.event = (event, value, values) => t.p.call('event', { tab: 'browse', event, value, values })
    t.done = q => waitFor(async () => { const v = await t.view(q); return !JSON.stringify(v).includes('asking ') && v })
    return t
  }
  const about = v => v.children.find(c => c.type === 'form').about
  it('the field says that Mote checked nothing found; where the search reads a license, a found page shows it or says there was none', async () => {
    const row = (id, lic) => ({ name: 'Found ' + id, id, hash: H, lic })
    const site = net({ '/api': { total: 4, results: [row('x1', 'https://creativecommons.org/publicdomain/mark/1.0/'), row('x2'), row('x3', '<a href="https://example.net/">free</a>'), row('x4', 'https://example.net/license')] }, '/item/x9': { name: 'Nine', hash: H } })
    const t = await tab({ licensed: true, fetch: site.fetch })
    expect(about(await t.done('low'))).toContain("Mote has not checked what is found on Demo: look at a title's page for its license. Quiet has no search")
    const page = async id => (await t.view('low', 'found/demo/' + id)).children
    expect(await page('x1')).toContainEqual({ type: 'link', label: 'Marked as public domain', action: { page: 'https://creativecommons.org/publicdomain/mark/1.0/' } })
    expect(await page('x2')).toContainEqual({ type: 'text', tone: 'dim', text: 'No license named in the search.' })
    // words of the site: text, and an address that is not Creative Commons is no link
    expect(await page('x3')).toContainEqual({ type: 'text', tone: 'dim', text: '<a href="https://example.net/">free</a>' })
    expect(await page('x4')).toContainEqual({ type: 'text', tone: 'dim', text: 'https://example.net/license' })
    for (const id of ['x3', 'x4']) expect((await page(id)).filter(c => c.type === 'link').map(c => c.label)).toEqual(['its page on example.org'])
    expect(site.asked).toHaveLength(1)
    // read by its id, and the detail here has no license to read: nothing is said of one
    expect(JSON.stringify(await page('x9'))).not.toContain('icense')
    t.p.close()
  })
  it('a search that reads no license: nothing is said of one, neither at the field nor on a found page', async () => {
    const t = await tab()
    const v = await t.done('low')
    expect(about(v)).toContain('Mote has not checked what is found on Demo. Quiet')
    expect(JSON.stringify([v, await t.view('low', 'found/demo/x1')])).not.toContain('icense')
    t.p.close()
  })
  it('two sources, one of which reads a license: the hint to look for it names that one only', async () => {
    const t = await tab({ licensed: true, second: true })
    expect(about(await t.view(''))).toContain("Searches Demo and Again and what is on the shelves here. Mote has not checked what is found on Again. Mote has not checked what is found on Demo: look at a title's page for its license. Quiet")
    t.p.close()
  })
  const texts = v => v.children.map(c => [c.type, c.title || c.text || c.label || (c.children || []).map(x => x.label).join()])
  it('a field over the shelves: what it searches and what it does not; typing asks nothing, Enter puts the words into the address', async () => {
    const t = await tab()
    const v = await t.done('')
    expect(v.children[1]).toEqual({ type: 'form', inline: true, about: 'Searches Demo and what is on the shelves here. Mote has not checked what is found on Demo. Quiet has no search: only what was loaded here is looked through.', submit: { label: 'search', action: 'search' }, children: [{ type: 'input', name: 'q', label: 'search demo', kind: 'search', value: '' }] })
    await t.event('search', undefined, { q: '  low tide ' })
    expect(t.words).toEqual([['browse', 'low tide']])
    expect(t.asked).toEqual([])
    t.p.close()
  })
  it('first the shelves, without a request, then the source; more, and drawing again asks nothing', async () => {
    const t = await tab()
    const early = await t.view('low')
    expect(texts(early)).toEqual([['back', 'all shelves'], ['heading', 'demo'], ['form', 'search demo'], ['shelf', 'chosen'], ['shelf', 'Demo']])
    expect(early.children[3].children.map(x => [x.title, x.action])).toEqual([['Low Tide', { route: 'item/demo/chosen/f0', q: 'low' }]])
    expect(early.children[4].waiting).toBe('asking Demo…')
    let v = await t.done('low')
    expect(v.children[4].children[0]).toMatchObject({ title: 'Found 1', subtitle: 'film · 1950', action: { route: 'found/demo/x1', q: 'low' } })
    await t.view('low')
    expect(t.asked).toHaveLength(1)
    expect(t.asked[0]).toMatch(/\/api\?q=low.*&p=1$/)
    await t.event('more', { source: 'demo', words: 'low' })
    v = await t.done('low')
    expect(v.children[4].children.map(x => x.title)).toEqual(['Found 1', 'Found 2'])
    // a source without a search is never asked: what was loaded by a press is looked through
    await t.event('more', { source: 'quiet', list: 'shows' })
    await waitFor(async () => texts(await t.view('low')).some(x => x[1] === 'shows'))
    const row = (await t.view('low')).children.find(c => c.type === 'list').children[0]
    expect(row).toMatchObject({ title: 'The Glass Hours', action: { route: 'item/quiet/shows/7', q: 'low' } })
    expect(t.asked.filter(u => u.includes('/feed'))).toHaveLength(1)
    t.p.close()
  })
  it('a title that was found: its page, back to the search, played; after a reload asked for by its id', async () => {
    const t = await tab()
    await t.done('low')
    const v = await t.view('low', 'found/demo/x1')
    expect(v.children[0]).toEqual({ type: 'back', label: 'search', action: { route: '', q: 'low' } })
    await t.event('play', v.children[1].children[0].children[0].action.value)
    expect(t.played).toEqual(['Found 1'])
    t.p.close()
    // a new page: the search runs again, and its row has everything the first one had
    const b = await tab()
    const again = await b.view('low', 'found/demo/x1')
    expect(again.children[1].title).toBe('Found 1')
    expect(b.asked).toHaveLength(1)
    const full = { kind: 'movie', trackers: ['http://t.example.org/announce'] }
    await b.event('play', { source: 'demo', words: 'low', key: 'x1' })
    expect(b.last).toMatchObject({ ...full, url: 'https://example.org/details/x1' })
    // one from "more results" is not in that answer: asked for by its id, with what the definition says of every row
    const before = b.asked.length
    expect((await b.view('low', 'found/demo/x9')).children[1].title).toBe('Nine')
    expect(b.asked.slice(before)).toEqual(['https://example.org/item/x9'])
    await b.event('play', { source: 'demo', words: 'low', key: 'x9' })
    expect(b.last).toMatchObject({ ...full, title: 'Nine', url: 'https://example.org/details/x9' })
    b.p.close()
  })
  it('without the permission to search there is no field; words that name nothing ask nothing; an emoji is not cut in two', async () => {
    const no = await tab({ permissions: ['net', 'ui', 'trackers'] })
    expect((await no.done('low')).children.map(c => c.type)).toEqual(['heading', 'shelf', 'heading', 'row'])
    no.p.close()
    const t = await tab()
    await t.view('kind:movie', 'found/demo/x9')
    expect(t.asked).toEqual(['https://example.org/item/x9'])
    const long = 'a'.repeat(199) + '\u{1F3AC} b'
    await t.done(long)
    await t.event('search', undefined, { q: long })
    expect(t.words[0][1].isWellFormed()).toBe(true)
    t.p.close()
  })
  it('a search that finds much stays within what a screen may hold', async () => {
    const row = (p, i) => ({ name: '\u6F6E'.repeat(200), id: `x${p}-${i}`, hash: H, year: 1950, img: 'https://example.org/' + 'p'.repeat(300) + '.jpg' })
    const t = await tab({ fetch: async url => { const p = new URL(url).searchParams.get('p'); return new Response(JSON.stringify({ total: 60, results: Array.from({ length: 50 }, (_, i) => row(p, i)) }), { status: 200, headers: { 'content-type': 'application/json' } }) } })
    const words = '\u6F6E'.repeat(200)
    await t.done(words)
    for (let n = 0; n < 2; n++) { await t.event('more', { source: 'demo', words }); await t.done(words) }
    const v = await t.view(words)
    expect(v.children.find(c => c.type === 'shelf').children).toHaveLength(150)
    expect(JSON.stringify(v)).not.toContain('more than fits')
    expect(() => check(v, { hosts: ['example.org'], own: true })).not.toThrow()
    t.p.close()
  })
  it('two sources and the shelves with more than fits: said, not cut in silence', async () => {
    const reply = p => new Response(JSON.stringify({ total: 60, results: Array.from({ length: 50 }, (_, i) => ({ name: `Low ${p} ${i}`, id: `x${p}-${i}`, hash: H })) }), { status: 200, headers: { 'content-type': 'application/json' } })
    const t = await tab({ list: { ...films(3), items: films(3).items.map(f => ({ ...f, title: 'Low ' + f.title })) }, second: true, fetch: async url => reply(new URL(url).searchParams.get('p')) })
    await t.done('low')
    for (const source of ['demo', 'demo', 'again', 'again']) { await t.event('more', { source, words: 'low' }); await t.done('low') }
    const v = await t.view('low')
    expect(v.children.filter(c => c.type === 'shelf').map(c => c.children.length)).toEqual([3, 150, 147])
    expect(v.children.at(-1).text).toBe('There may be more than fits here. Add a word to narrow the search.')
    t.p.close()
  })
  it('a title of the search: other tabs and sources', async () => {
    const t = await tab()
    expect((await t.view('low', 'item/demo/chosen/f0')).children[0].action).toEqual({ route: '', q: 'low' })
    expect((await t.view('low', 'found/quiet/7')).children[1].text).toBe('Not found.')
    await expect(t.event('play', { source: 'quiet', words: 'low', key: '7' })).rejects.toThrow('no such shelf')
    t.p.close()
  })
  it('nothing found, no words, and a site that fails', async () => {
    const t = await tab()
    expect((await t.done('nothing')).children.at(-1)).toEqual({ type: 'empty', text: 'Demo: nothing found.' })
    expect((await t.view('kind:movie')).children.at(-1).text).toBe('Type a word to search for.')
    t.p.close()
    const bad = await tab({ fetch: async () => new Response(null, { status: 500 }) })
    const v = await bad.done('low')
    expect(texts(v).slice(-2)).toEqual([['notice', 'Demo: the site answered 500'], ['row', 'try again']])
    const n = bad.changed
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(bad.changed).toBe(n) // not asked again by itself
    bad.p.close()
  })
  it('newer words stop the older request, and only the newer answer is told', async () => {
    const gates = []
    const t = await tab({ fetch: url => new Promise(resolve => gates.push(() => resolve(new Response(JSON.stringify({ total: 1, results: [{ name: url, id: 'x1', hash: H }] }), { status: 200, headers: { 'content-type': 'application/json' } })))) })
    await t.view('one'); await waitFor(() => gates.length === 1 && t.changed === 1) // what was kept of the other shelf is read
    await t.view('two')
    gates.shift()(); await waitFor(() => gates.length === 1)
    gates.shift()()
    await t.done('two')
    expect(t.changed).toBe(2)
    t.p.close()
  })
  it('a longer list shows a part of it each day, all of it on a press, and finds the rest', async () => {
    const t = await tab({ list: { ...films(9), show: 4 } })
    const v = await t.done('')
    expect(v.children[2]).toMatchObject({ type: 'shelf', count: 9 })
    expect(v.children[2].children).toHaveLength(4)
    expect(v.children[3].children[0]).toMatchObject({ label: 'show all 9' })
    expect((await t.view('film 8')).children[3].children).toHaveLength(1)
    await t.event('all', { source: 'demo', list: 'chosen' })
    expect((await t.done('')).children[2].children).toHaveLength(9)
    expect(t.asked.filter(u => !u.includes('q=film'))).toEqual([])
    t.p.close()
  })
  it('without a source that has a search there is no field, and words in the address do nothing', async () => {
    const d = definition(); delete d.search
    const m = manifest({ permissions: ['net', 'ui'] }); delete m.contributes.search
    const deps = fakeDeps(); deps.net = { bridge: () => null, fetch: net({ '/api': { results: [] } }).fetch }
    const p = await runPlugin(await packageOf(files(m, d)), { deps })
    const v = await p.call('view', { tab: 'browse', path: '', query: { q: 'low' } })
    expect(v.children.map(c => c.type)).toEqual(['heading', 'shelf'])
    p.close()
  })
})

describe('plugin-sources: a list its site is asked for rarely', () => {
  const T0 = Date.parse('2026-12-28T12:00:00Z')
  const feed = (...ids) => ({ results: ids.map(id => ({ name: 'Harbor Hall ' + id, id, by: 'The Glass Hours', tor: `https://example.org/${id}.torrent` })) })
  const rare = (over = {}, top = {}) => ({
    'mote-source': 1,
    id: 'demo',
    name: 'Demo',
    description: 'Shows.',
    kinds: ['album'],
    requests: { feed: { url: 'https://example.org/feed', response: 'json' } },
    lists: { latest: { label: 'shows', kind: 'album', about: 'Live.', request: 'feed', reuse: 1800, onPress: true, bridge: true, rows: 'results', fields: { id: 'id', title: 'name', artist: 'by', kind: { const: 'album' }, torrent: 'tor' }, ...over } },
    ...top
  })
  const m = () => { const x = manifest({ permissions: ['net', 'ui'] }); delete x.contributes.search; return x }
  const torrent = bencode({ announce: 'http://t.example.org/announce', info: { name: 'show', 'piece length': 16384, length: 5, pieces: 'x'.repeat(20) } })
  function world (over, top) {
    const w = { t: T0, asked: [], status: {}, body: feed('1', '2'), bridge: true, played: [], store: createPluginStore(null), tabs: [] }
    const lock = (() => { let tail = Promise.resolve(); return (name, fn) => { const run = tail.then(fn); tail = run.catch(() => {}); return run } })()
    const fetch = async (url, o) => {
      const path = new URL(url).pathname
      w.asked.push(path)
      w.since = o?.headers?.['if-modified-since'] || null
      if (w.offline) throw new TypeError('network')
      const status = w.status[path] || 200
      if (status !== 200) return new Response(null, { status })
      return path === '/feed' ? new Response(JSON.stringify(w.body), { status, headers: { 'content-type': 'application/json' } }) : new Response(w.file || torrent, { status })
    }
    // one more tab of the browser, or the same one after a reload: the store is all they share
    w.tab = async () => {
      const pkg = await packageOf(files(m(), rare(over, top)))
      const deps = { ...fakeDeps(), now: () => w.t }
      deps.net = { bridge: () => null, fetch }
      const { buildApi } = await import('../js/plugin-api.js')
      const plugin = { id: 'org.example.demo', name: 'Demo', manifest: pkg.manifest, pkg, granted: new Set(pkg.manifest.permissions) }
      const told = []
      const d = createDeclarative({ ...plugin, api: buildApi(plugin, { ...deps, store: w.store }) }, { page: { bridge: () => w.bridge, changed: () => told.push(1), play: async f => { w.played.push(f.infoHash); return true } }, now: () => w.t, sleep: async () => {}, notes: w.notes, lock })
      const view = path => d.view({ tab: 'browse', path: path || '' })
      const texts = async () => { let v; await waitFor(async () => { v = await view(); return !JSON.stringify(v).includes('asking ') }); return v.children.slice(1).flatMap(c => c.type === 'heading' ? [c.text, c.about] : [c]).map(c => typeof c === 'string' ? c : c.type === 'list' ? c.children.map(x => x.title + ' / ' + x.subtitle) : c.type === 'row' ? '[' + c.children[0].label + ']' : c.text) }
      return { d, view, texts, more: () => d.event({ tab: 'browse', event: 'more', value: { source: 'demo', list: 'latest' } }), play: key => d.event({ tab: 'browse', event: 'play', value: { source: 'demo', list: 'latest', key } }) }
    }
    const kept = new Map()
    w.notes = { get: async k => kept.has(k) ? JSON.parse(kept.get(k)) : null, set: async (k, v) => { kept.set(k, JSON.stringify(v)) } }
    return w
  }
  const read = async (w, tab) => { const n = w.asked.length; await tab.more(); await waitFor(() => w.asked.length > n); return tab.texts() }
  it('the format: seconds, one page, and a press only with it', () => {
    const errs = over => validateDefinition(rare(over), { hosts: ['example.org'] }).errors.join(' | ')
    expect(errs({})).toBe('')
    expect(errs({ reuse: 5 })).toMatch('60 to 86400 seconds')
    expect(errs({ reuse: '1800' })).toMatch('60 to 86400 seconds')
    expect(errs({ reuse: undefined })).toMatch('"onPress" needs "reuse"')
    expect(errs({ onPress: 1 })).toMatch('"onPress" must be true or false')
    expect(errs({ paging: { type: 'page' } })).toMatch('has one page')
    expect(validateDefinition(definition({ search: { ...definition().search, reuse: 60 } })).errors.join()).toMatch('unknown key "reuse"')
  })
  it('opening the tab asks nothing; the press does, once, for every tab and reload', async () => {
    const w = world(); const a = await w.tab()
    expect(await a.texts()).toEqual(['shows', 'Live.', '[show shows]'])
    expect(w.asked).toEqual([])
    const rows = ['The Glass Hours / Harbor Hall 1', 'The Glass Hours / Harbor Hall 2']
    expect(await read(w, a)).toEqual(['shows', 'Live.', rows, expect.stringMatching(/^Read \d+:\d\d [AP]M\.$/)])
    const b = await w.tab()
    expect((await b.texts())[2]).toEqual(rows)
    await b.more(); await a.more()
    expect((await b.texts())[2]).toEqual(rows)
    expect(w.asked).toEqual(['/feed'])
    w.t += 31 * 60000
    expect((await b.texts()).at(-1)).toBe('[look for newer ones]')
    expect(w.asked).toEqual(['/feed'])
    w.body = feed('3')
    expect((await read(w, b))[2]).toEqual(['The Glass Hours / Harbor Hall 3'])
    expect(w.asked).toEqual(['/feed', '/feed'])
  })
  it('a busy site is named with the time it may be asked again, and no press asks sooner', async () => {
    const w = world(); const a = await w.tab()
    w.status['/feed'] = 429
    const said = await read(w, a)
    expect(said.slice(0, 2)).toEqual(['shows', 'Live.'])
    expect(said[2]).toMatch(/^Demo: the site answered 429\. It can be asked again at \d+:\d\d [AP]M\.$/)
    expect(said).toHaveLength(3)
    await a.more(); await (await w.tab()).more()
    await new Promise(resolve => setTimeout(resolve, 20))
    w.t += 119 * 60000
    expect(await a.texts()).toHaveLength(3)
    expect(w.asked).toHaveLength(1)
    w.t += 2 * 60000
    expect((await a.texts()).at(-1)).toBe('[show shows]')
  })
  it('one .torrent for each show, on a press only, also after a reload', async () => {
    const w = world(); const a = await w.tab()
    await read(w, a)
    const item = await a.view('item/demo/latest/1')
    expect(item.children[1]).toMatchObject({ title: 'Harbor Hall 1', lines: ['The Glass Hours'] })
    expect(w.asked).toEqual(['/feed'])
    await Promise.all([a.play('1'), a.play('1')]); await a.play('1')
    await (await w.tab()).play('1')
    expect(w.asked).toEqual(['/feed', '/1.torrent'])
    expect(w.played).toHaveLength(4)
    expect(new Set(w.played).size).toBe(1)
  })
  it('a .torrent that failed is not asked for again soon; a busy site rests all of them', async () => {
    const w = world(); const a = await w.tab()
    await read(w, a)
    w.status['/1.torrent'] = 404
    await expect(a.play('1')).rejects.toThrow('answered 404')
    await expect(a.play('1')).rejects.toThrow('Demo did not give this one. Try again at')
    await expect((await w.tab()).play('1')).rejects.toThrow('did not give this one') // also after a reload
    w.status['/2.torrent'] = 503
    await expect(a.play('2')).rejects.toThrow('answered 503')
    await expect((await w.tab()).play('2')).rejects.toThrow('Demo asked for a pause')
    expect(w.asked).toEqual(['/feed', '/1.torrent', '/2.torrent'])
    w.t += 121 * 60000; w.status = {}
    await a.play('1')
    expect(w.asked).toHaveLength(4)
  })
  it('an answer nobody can read counts as asked; no answer at all does not', async () => {
    const w = world(); const a = await w.tab()
    w.offline = true
    await read(w, a)
    w.offline = false; w.body = 'no rows'
    w.t += 6 * 60000
    await read(w, a)
    w.t += 29 * 60000
    await a.more(); await new Promise(resolve => setTimeout(resolve, 20))
    expect(w.asked).toHaveLength(2)
  })
  it('asks "since" only through the bridge: in a browser the header makes a preflight', async () => {
    for (const bridge of [true, false]) {
      const w = world({ bridge: false }); w.bridge = bridge; const a = await w.tab()
      await read(w, a)
      w.t += 31 * 60000
      await read(w, a)
      expect(w.since, String(bridge)).toBe(bridge ? new Date(T0).toUTCString() : null)
    }
  })
  it('a page instead of the .torrent, or one too large, waits as an error of the site does', async () => {
    for (const [file, why] of [['<html>are you a robot?</html>', 'not a .torrent'], ['x'.repeat(2 * 1024 * 1024 + 1), 'larger than 2 MiB']]) {
      const w = world(); const a = await w.tab()
      await read(w, a)
      w.file = file
      await expect(a.play('1')).rejects.toThrow(why)
      w.file = null
      w.t += 59 * 60000
      await expect(a.play('1')).rejects.toThrow('did not give this one')
      expect(w.asked).toEqual(['/feed', '/1.torrent'])
      w.t += 2 * 60000
      await a.play('1')
      expect(w.played).toHaveLength(1)
    }
  })
  it('an address asks nothing: a show that is not kept is no longer listed', async () => {
    const w = world(); const a = await w.tab()
    expect((await a.view('item/demo/latest/1')).children[1].text).toBe('This item is no longer listed.')
    await expect(a.play('1')).rejects.toThrow('no longer listed')
    expect(w.asked).toEqual([])
  })
  it('without the bridge it says so and asks nothing', async () => {
    const w = world(); w.bridge = false; const a = await w.tab()
    expect((await a.texts()).at(-1)).toBe('Demo can only be read through the bridge.')
    await a.more()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(w.asked).toEqual([])
  })
  it('one with pictures is drawn as tiles, and asked for again by a later look at the tab', async () => {
    const w = world({ onPress: false, show: 4, fields: { ...rare().lists.latest.fields, poster: { const: 'https://example.org/p.jpg' } } })
    w.body = feed('1', '2', '3', '4', '5', '6')
    const a = await w.tab()
    const shelf = async () => waitFor(async () => { const v = await a.view(); return !JSON.stringify(v).includes('asking ') && v.children[1] })
    expect((await a.view()).children[1]).toMatchObject({ type: 'shelf', waiting: 'asking Demo…' })
    const s = await shelf()
    expect(s).toMatchObject({ type: 'shelf', title: 'shows', about: 'Live.', square: true, count: 6 })
    expect(s.children).toHaveLength(4)
    w.t += 31 * 60000
    await a.view(); await waitFor(() => w.asked.length === 2); await shelf()
    await a.view()
    expect(w.asked).toEqual(['/feed', '/feed'])
    expect(validateDefinition(rare({ show: 4 }), { hosts: ['example.org'] }).errors.join()).toMatch('"show" needs')
    expect(validateDefinition(rare({ onPress: false, show: 3 }), { hosts: ['example.org'] }).errors.join()).toMatch('must be 4 to 50')
  })
  it('a list that is not for a press is read when the tab opens, still only when it is old enough', async () => {
    const w = world({ onPress: false })
    expect((await (await w.tab()).texts())[2]).toHaveLength(2)
    await (await w.tab()).texts()
    expect(w.asked).toEqual(['/feed'])
  })
  it('an address of a title that is not kept is asked for by its id, but not while the site has a pause, whichever tab met it', async () => {
    const requests = { feed: { url: 'https://example.org/feed', response: 'json' }, item: { url: 'https://example.org/item/{row.id}', response: 'json' } }
    const w = world({ onPress: false }, { requests, detail: { request: 'item', fields: { title: 'name' } } })
    const a = await w.tab(); await a.texts()
    await a.view('item/demo/latest/99')
    expect(w.asked).toEqual(['/feed', '/item/99'])
    w.t += 31 * 60000
    w.status['/feed'] = 503
    const b = await w.tab(); await b.texts()
    expect((await a.view('item/demo/latest/98')).children[1].text).toMatch('no longer listed')
    expect(w.asked).toEqual(['/feed', '/item/99', '/feed'])
  })
  it('an empty answer says so, and the day when it was read on another one', async () => {
    const w = world(); w.body = feed(); const a = await w.tab()
    expect((await read(w, a))[2]).toMatch(/^Nothing listed\. Read \d/)
    w.t += 2 * 86400000
    expect((await a.texts())[2]).toMatch(/Read [A-Z][a-z]+day, \d/)
    w.t += 20 * 86400000
    expect((await a.texts())[2]).toMatch(/Read December \d+, \d/)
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
