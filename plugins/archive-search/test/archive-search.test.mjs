import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readPluginDir, runPlugin, fakeDeps } from '../../../test/pluginkit.js'
import { fromFiles } from '../../../js/plugin-package.js'
import { runFixture } from '../../../js/source-fixture.js'

// The Internet Archive plugin is a source definition only (sources/archive.json): no code. Its
// fixtures (answers the Archive gave, saved) are its regression tests, run here and by
// `npm run plugins`; these tests also run it in the real host, as the page does.
const dir = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtures = join(dir, 'fixtures')
const read = async f => new Uint8Array(readFileSync(join(fixtures, f)))
const pkg = (await fromFiles(readPluginDir(dir))).pkg
const answer = name => readFileSync(join(fixtures, 'answers', name), 'utf8')

describe('archive-search: the definition against saved answers', () => {
  for (const name of readdirSync(fixtures).filter(n => n.endsWith('.json'))) {
    it(name, async () => {
      const fx = JSON.parse(readFileSync(join(fixtures, name), 'utf8'))
      const r = await runFixture(pkg.sources[fx.source], fx, pkg.manifest.hosts, read)
      expect(r.problems).toEqual([])
    })
  }
  it('is a plugin without code that asks only for net, search and ui', () => {
    expect(pkg.manifest.main).toBe(null)
    expect(pkg.manifest.permissions).toEqual(['net', 'search', 'ui'])
    expect(Object.keys(pkg.sources)).toEqual(['archive'])
  })
})

describe('archive-search: in the host', () => {
  const served = (...bodies) => {
    const asked = []
    return { asked, fetch: async url => { asked.push(url); return new Response(bodies.shift(), { status: 200, headers: { 'content-type': 'application/json' } }) } }
  }
  it('searches without a sandbox, the user\'s words kept inside their group', async () => {
    const net = served(answer('search-sintel-1.json'))
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    const r = await p.call('search', { provider: 'items', query: 'sintel) OR (mediatype:texts', page: 1 })
    expect(p.sandboxes).toHaveLength(0)
    expect(p.host.list()[0].state).toBe('running')
    expect(new URL(net.asked[0]).searchParams.get('q')).toBe('(sintel AND mediatype AND texts) AND mediatype:(movies OR audio)')
    expect(r.more).toBe(true)
    expect(r.items[0].fields).toMatchObject({ id: 'tweakers001907', kind: 'movie', year: 2010, infoHash: '5a424ff5a763b4816fbbd4304629787f2f8c774c' })
    p.close()
  })
  it('searches one kind when the search names it (kind:music -> audio that is not LibriVox)', async () => {
    const net = served(answer('search-sintel-1.json'))
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    await p.call('search', { provider: 'items', query: 'sintel kind:music', page: 1 })
    expect(new URL(net.asked[0]).searchParams.get('q')).toBe('(sintel) AND mediatype:audio AND NOT collection:librivoxaudio')
    p.close()
  })
  it('draws its tab of shelves and opens an item from it through the page', async () => {
    const net = served(answer('list-films-1.json'), answer('list-librivox-1.json'), answer('search-sintel-2.json'))
    const deps = fakeDeps()
    const opened = []
    deps.page = { open: async (f, pid) => { opened.push([f.infoHash, pid]); return true }, add: async () => true }
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    const v = await p.call('view', { tab: 'browse', path: '' })
    expect(v.children.filter(c => c.type === 'shelf').map(c => c.title)).toEqual(['popular feature films', 'new on LibriVox'])
    const item = await p.call('view', { tab: 'browse', path: 'item/archive/films/0' })
    expect(item.children[1]).toMatchObject({ type: 'detail' })
    await p.call('event', { tab: 'browse', path: 'item/archive/films/0', event: 'open', value: { source: 'archive', list: 'films', n: 0 } })
    expect(opened).toHaveLength(1)
    expect(opened[0][1]).toBe('io.github.jaminb.archive-search')
    p.close()
  })
})
