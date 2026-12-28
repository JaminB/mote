import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readPluginDir, runPlugin, fakeDeps } from '../../../test/pluginkit.js'
import { fromFiles } from '../../../js/plugin-package.js'
import { runFixture } from '../../../js/source-fixture.js'
import { sourceLink, linkRules } from '../../../js/plugin-page.js'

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
  it('is a plugin without code that asks for net, search, ui and trackers on archive.org', () => {
    expect(pkg.manifest.main).toBe(null)
    expect(pkg.manifest.permissions).toEqual(['net', 'search', 'ui', 'trackers'])
    expect(pkg.manifest.hosts).toEqual(['archive.org', '*.archive.org'])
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
    const T = 'sintel AND mediatype AND texts'
    const asked = new URL(net.asked[0]).searchParams
    // the words in the title, creator or subject; only items with a torrent, most downloaded first
    expect(asked.get('q')).toBe(`(title:(${T}) OR creator:(${T}) OR subject:(${T})) AND mediatype:(movies OR audio) AND btih:*`)
    expect(asked.getAll('sort[]')).toEqual(['downloads desc'])
    expect(r.more).toBe(false) // 36 found, one page of 50
    expect(r.items[0].fields).toMatchObject({ id: 'Sintel', kind: 'movie', infoHash: '5301d943b64fa79bc6e1ab36fae18dec67995bfb' })
    p.close()
  })
  it('its links keep the Archive\'s two trackers, through the same rule as every plugin link', async () => {
    const net = served(answer('search-sintel-1.json'))
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    const r = await p.call('search', { provider: 'items', query: 'sintel', page: 1 })
    const IA = ['http://bt1.archive.org:6969/announce', 'http://bt2.archive.org:6969/announce']
    expect(r.items[0].fields.trackers).toEqual(IA)
    const granted = { hosts: pkg.manifest.hosts, permissions: pkg.manifest.permissions }
    expect(sourceLink(r.items[0].fields, linkRules(granted))).toMatchObject({ hash: '5301d943b64fa79bc6e1ab36fae18dec67995bfb', name: 'Sintel', trackers: IA })
    // granted without trackers (an older grant): the Archive's trackers are dropped
    expect(sourceLink(r.items[0].fields, linkRules({ ...granted, permissions: ['net', 'search', 'ui'] })).trackers).toEqual([])
    p.close()
  })
  it('searches one kind when the search names it (kind:music -> audio that is not LibriVox)', async () => {
    const net = served(answer('search-sintel-1.json'))
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    await p.call('search', { provider: 'items', query: 'sintel kind:music', page: 1 })
    expect(new URL(net.asked[0]).searchParams.get('q')).toBe('(title:(sintel) OR creator:(sintel) OR subject:(sintel)) AND mediatype:audio AND NOT collection:librivoxaudio AND btih:*')
    p.close()
  })
  it('draws its tab of shelves and opens an item from it through the page', async () => {
    const net = served(answer('list-films-1.json'), answer('list-librivox-1.json'), answer('search-sintel-2.json'))
    const deps = fakeDeps()
    const opened = []
    deps.page = { play: async (f, pid) => { opened.push([f.infoHash, pid]); return true } }
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    let v
    for (let n = 0; n < 100; n++) {
      v = await p.call('view', { tab: 'browse', path: '' })
      if (!JSON.stringify(v).includes('asking ')) break
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(v.children.filter(c => c.type === 'shelf').map(c => c.title)).toEqual(['popular feature films', 'new on LibriVox'])
    const route = v.children.find(c => c.type === 'shelf').children[0].action.route
    const item = await p.call('view', { tab: 'browse', path: route })
    expect(item.children[1]).toMatchObject({ type: 'detail' })
    await p.call('event', { tab: 'browse', event: 'play', value: item.children[1].children[0].children[0].action.value })
    expect(opened).toHaveLength(1)
    expect(opened[0][1]).toBe('io.github.jaminb.archive-search')
    p.close()
  })
})

describe('archive-search: words the Archive\'s query language would choke on', () => {
  const served = () => {
    const asked = []
    return { asked, fetch: async url => { asked.push(url); return new Response('{"response":{"numFound":0,"docs":[]}}', { status: 200, headers: { 'content-type': 'application/json' } }) } }
  }
  it('sends nothing for a search of only operators or brackets, and keeps slashes and long words out of the query syntax', async () => {
    const net = served()
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    expect((await p.call('search', { provider: 'items', query: 'OR ()', page: 1 })).items).toEqual([])
    expect(net.asked).toHaveLength(0)
    await p.call('search', { provider: 'items', query: 'AC/DC', page: 1 })
    expect(new URL(net.asked[0]).searchParams.get('q')).toMatch(/^\(title:\(AC AND DC\) OR /)
    await p.call('search', { provider: 'items', query: 'a'.repeat(196) + ' b', page: 1 })
    expect(new URL(net.asked[1]).searchParams.get('q')).toMatch(/^\(title:\(a{196} AND b\) OR /) // no cut operator
    p.close()
  })
})

describe('archive-search: a single year becomes a clause of its own', () => {
  const served = () => {
    const asked = []
    return { asked, fetch: async url => { asked.push(url); return new Response('{"response":{"numFound":0,"docs":[]}}', { status: 200, headers: { 'content-type': 'application/json' } }) } }
  }
  it('sends "AND year:2010" for one year, and the plain query for a range, a negation or none', async () => {
    const net = served()
    const deps = fakeDeps()
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    const plain = '(title:(sintel) OR creator:(sintel) OR subject:(sintel)) AND mediatype:(movies OR audio) AND btih:*'
    let n = 0
    const q = async query => {
      await p.call('search', { provider: 'items', query, page: 1 })
      return new URL(net.asked[n++]).searchParams.get('q')
    }
    expect(await q('sintel year:2010')).toBe('(title:(sintel) OR creator:(sintel) OR subject:(sintel)) AND mediatype:(movies OR audio) AND year:2010 AND btih:*')
    expect(await q('sintel')).toBe(plain)
    expect(await q('sintel year:2010..2019')).toBe(plain)
    expect(await q('sintel -year:2010')).toBe(plain)
    p.close()
  })
})
