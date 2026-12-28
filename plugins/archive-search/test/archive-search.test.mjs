import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readPluginDir, runPlugin, fakeDeps, bencode } from '../../../test/pluginkit.js'
import { fromFiles } from '../../../js/plugin-package.js'
import { runFixture } from '../../../js/source-fixture.js'
import { sourceLink, linkRules } from '../../../js/plugin-page.js'
import { check } from '../../../js/plugin-view.js'

// Free to Share is source definitions only (sources/*.json): no code. Its
// fixtures (answers the Archive gave, saved, and invented shows in the shape of etree's feed) are its regression tests, run here and by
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
  it('is a plugin without code, and asks only for what its shelves need', () => {
    expect(pkg.manifest.main).toBe(null)
    expect(pkg.manifest.id).toBe('io.github.jaminb.archive-search') // the name changed, the plugin did not
    expect(pkg.manifest.permissions).toEqual(['net', 'search', 'ui', 'trackers', 'health'])
    expect(pkg.manifest.hosts).toEqual(['archive.org', '*.archive.org', 'bt.etree.org', 'tracker.etree.org'])
    expect(Object.keys(pkg.sources)).toEqual(['openmovies', 'classics', 'etree', 'archive'])
  })
  it('says of every film written down why it may be shared, and names its torrent', () => {
    const { classics, prelinger, audiobooks } = pkg.sources.classics.lists
    for (const f of [...pkg.sources.openmovies.lists.open.items, ...classics.items, ...prelinger.items, ...audiobooks.items]) {
      expect(f.license, f.title).toMatch(/^Public domain in the United States|^Given to the public domain by the Prelinger|^https:\/\/creativecommons\.org\/licenses\//)
      expect(f.infoHash, f.title).toMatch(/^[0-9a-f]{40}$/)
      expect(f.imdb || f.poster, f.title).toMatch(/^tt\d+$|^https:\/\/archive\.org\/cors\//)
    }
    for (const l of [classics, prelinger, audiobooks]) expect(l.about).toMatch(/sharing.*looked.*\b20\d\d\b/) // when it was looked at is said
  })
  it('has no title twice', () => {
    const items = Object.values(pkg.sources.classics.lists).flatMap(l => l.items)
    for (const k of ['id', 'title', 'infoHash']) expect(new Set(items.map(f => f[k])).size).toBe(items.length)
  })
  it('reads etree\'s feed on a press only and at most every half hour', () => {
    expect(pkg.sources.etree.lists.concerts).toMatchObject({ onPress: true, reuse: 1800, bridge: true })
    expect(Object.values(pkg.sources.etree.requests).map(r => r.url)).toEqual(['https://bt.etree.org/rss/bt_etree_org.rdf'])
    expect(pkg.sources.etree.search).toBe(null)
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
    expect(asked.get('q')).toBe(`(title:(${T}) OR creator:(${T}) OR subject:(${T})) AND mediatype:(movies OR audio) AND licenseurl:(*publicdomain* OR *creativecommons.org\\/licenses*) AND NOT access-restricted-item:true AND btih:*`)
    expect(asked.getAll('sort[]')).toEqual(['downloads desc'])
    expect(r.more).toBe(true) // 36 found, 20 a page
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
    expect(new URL(net.asked[0]).searchParams.get('q')).toBe('(title:(sintel) OR creator:(sintel) OR subject:(sintel)) AND mediatype:audio AND NOT collection:librivoxaudio AND licenseurl:(*publicdomain* OR *creativecommons.org\\/licenses*) AND NOT access-restricted-item:true AND btih:*')
    p.close()
  })
  it('opens its tab without a request for its titles; a film is played with the torrent the Archive has today', async () => {
    const net = served(answer('classics-detail-1.json'))
    const deps = fakeDeps()
    const played = []
    deps.page = { play: async (f, pid) => { played.push([f.title, f.infoHash, pid]); return true }, posters: () => true, bridge: () => true, changed: () => {} }
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    let v
    for (let n = 0; n < 100; n++) {
      v = await p.call('view', { tab: 'browse', path: '' })
      if (!JSON.stringify(v).includes('asking ')) break
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    check(v, { hosts: pkg.manifest.hosts, own: true })
    expect(v.children.filter(c => c.type === 'shelf').map(c => [c.title, c.portrait])).toEqual([['open movies', true], ['classic films', true], ['Prelinger Archives', undefined], ['audiobooks', undefined]])
    const { classics, prelinger, audiobooks } = pkg.sources.classics.lists
    expect(v.children.filter(c => c.type === 'shelf').slice(1).map(c => c.count)).toEqual([classics, prelinger, audiobooks].map(l => l.items.length))
    // what the README says of the pictures from archive.org
    expect((JSON.stringify(v).match(/https:\/\/archive\.org\/cors\//g) || []).length).toBeLessThanOrEqual(16)
    expect(v.children.find(c => c.title === 'audiobooks').square).toBe(true)
    expect(v.children.at(-1)).toMatchObject({ type: 'row', children: [{ label: 'show live concerts' }] })
    expect(net.asked).toEqual([])
    const item = await p.call('view', { tab: 'browse', path: 'item/classics/classics/suddenly' })
    check(item, { hosts: pkg.manifest.hosts, own: true })
    expect(item.children.at(-2)).toMatchObject({ text: 'Public domain in the United States: its copyright was not renewed' })
    expect(net.asked).toEqual([])
    await p.call('event', { tab: 'browse', event: 'play', value: { source: 'classics', list: 'classics', key: 'suddenly' } })
    expect(net.asked).toEqual(['https://archive.org/metadata/suddenly'])
    expect(played).toEqual([['Suddenly', '70ce9c26def52f376d22d9f38a8e899422a92737', 'io.github.jaminb.archive-search']])
    p.close()
  })
  it('a title the search found, asked for by its id after a reload: its kind, its page and the Archive\'s trackers', async () => {
    const book = JSON.stringify({ metadata: { identifier: 'example_book_librivox', title: 'An Example', mediatype: 'audio', collection: ['librivoxaudio', 'audio_bookspoetry'] }, files: [{ name: 'a_archive.torrent', btih: 'e'.repeat(40) }] })
    const net = served('{"response":{"numFound":0,"docs":[]}}', book, book)
    const deps = fakeDeps()
    let played = null
    deps.page = { play: async f => { played = f; return true }, changed: () => {} }
    deps.net = { bridge: () => null, fetch: net.fetch }
    const p = await runPlugin(pkg, { deps })
    await p.call('event', { tab: 'browse', event: 'play', value: { source: 'archive', words: 'example', key: 'example_book_librivox' } })
    expect(net.asked[1]).toBe('https://archive.org/metadata/example_book_librivox')
    expect(played).toMatchObject({ kind: 'audiobook', title: 'An Example', infoHash: 'e'.repeat(40), url: 'https://archive.org/details/example_book_librivox', trackers: ['http://bt1.archive.org:6969/announce', 'http://bt2.archive.org:6969/announce'] })
    p.close()
  })
  it('a show keeps etree\'s own tracker', async () => {
    const asked = []
    const torrent = bencode({ announce: 'http://tracker.etree.org:6969/announce', info: { name: 'show101', 'piece length': 16384, length: 5, pieces: 'x'.repeat(20) } })
    const deps = fakeDeps()
    const played = []
    deps.page = { play: async f => { played.push(f); return true }, bridge: () => true, changed: () => {} }
    deps.net = { bridge: () => null, fetch: async url => { asked.push(url); return url.endsWith('.rdf') ? new Response(answer('concerts-1.xml'), { status: 200, headers: { 'content-type': 'application/rdf+xml' } }) : new Response(torrent, { status: 200 }) } }
    const p = await runPlugin(pkg, { deps })
    await p.call('event', { tab: 'browse', event: 'more', value: { source: 'etree', list: 'concerts' } })
    await p.call('event', { tab: 'browse', event: 'play', value: { source: 'etree', list: 'concerts', key: '101' } })
    expect(asked).toEqual(['https://bt.etree.org/rss/bt_etree_org.rdf', 'https://bt.etree.org/download.php/101/show101.flac16.torrent'])
    expect(sourceLink(played[0], linkRules({ hosts: pkg.manifest.hosts, permissions: pkg.manifest.permissions })).trackers).toEqual(['http://tracker.etree.org:6969/announce'])
    const item = await p.call('view', { tab: 'browse', path: 'item/etree/concerts/101' })
    expect(item.children[1]).toMatchObject({ title: '2026-07-29 · Harbor Hall · Example City, NY', lines: ['The Glass Hours', '2026'] })
    expect(item.children.at(-1)).toEqual({ type: 'link', label: 'its page on bt.etree.org', action: { page: 'https://bt.etree.org/details.php?id=101' } })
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
    const plain = '(title:(sintel) OR creator:(sintel) OR subject:(sintel)) AND mediatype:(movies OR audio) AND licenseurl:(*publicdomain* OR *creativecommons.org\\/licenses*) AND NOT access-restricted-item:true AND btih:*'
    let n = 0
    const q = async query => {
      await p.call('search', { provider: 'items', query, page: 1 })
      return new URL(net.asked[n++]).searchParams.get('q')
    }
    expect(await q('sintel year:2010')).toBe('(title:(sintel) OR creator:(sintel) OR subject:(sintel)) AND mediatype:(movies OR audio) AND year:2010 AND licenseurl:(*publicdomain* OR *creativecommons.org\\/licenses*) AND NOT access-restricted-item:true AND btih:*')
    expect(await q('sintel')).toBe(plain)
    expect(await q('sintel year:2010..2019')).toBe(plain)
    expect(await q('sintel -year:2010')).toBe(plain)
    p.close()
  })
})
