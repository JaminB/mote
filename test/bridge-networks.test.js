// js/bridge.js: the calls of the network layer, its line of the events stream, and an item that is no torrent.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { readRange } from '../js/tags.js'

let bridge, made, asked, answer
beforeEach(async () => {
  made = []; asked = []; answer = () => new Response('{}')
  const store = new Map([['mote:bridge', JSON.stringify({ port: 8130, token: 'ab'.repeat(16) })]])
  vi.stubGlobal('localStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) })
  vi.stubGlobal('location', { protocol: 'https:', hostname: 'mote.watch' })
  vi.stubGlobal('EventSource', class { constructor (url) { made.push(this); this.url = url; this.readyState = 0 } close () {} })
  vi.stubGlobal('fetch', async (url, init = {}) => { asked.push([init.method || 'GET', String(url).split('ab'.repeat(16))[1], init.body ? JSON.parse(init.body) : null]); return answer() })
  vi.resetModules(); bridge = await import('../js/bridge.js')
})
afterEach(() => { vi.unstubAllGlobals() })
const start = async () => { const look = bridge.probe(); made[0].onopen(); await look; asked.length = 0 }

describe('the network layer of the bridge', () => {
  it('asks its routes, each with the plugin\'s key in the body', async () => {
    await start()
    const n = bridge.networks; const S = 'ns_' + 'x'.repeat(22)
    await n.search('example', { q: 'words', kind: 'audio', for: 'k' }); await n.results(S, { after: 5, limit: 50, wait: 0 }); await n.browse({ at: 'x', for: 'k' }); await n.items({ files: ['x'], mode: 'warm', for: 'k' })
    answer = () => new Response(null, { status: 204 }); expect(await n.close(S)).toBe(null)
    expect(asked).toEqual([['POST', '/net/example/search', { q: 'words', kind: 'audio', for: 'k' }], ['GET', `/net/search/${S}?after=5&limit=50&wait=0`, null], ['POST', '/net/browse', { at: 'x', for: 'k' }], ['POST', '/net/items', { files: ['x'], mode: 'warm', for: 'k' }], ['DELETE', `/net/search/${S}`, null]])
  })
  it('a refusal has its status and how long to wait', async () => {
    await start()
    answer = () => new Response('{"error":"busy"}', { status: 429, headers: { 'retry-after': '7' } }); expect(await bridge.networks.get().catch(e => e)).toMatchObject({ status: 429, message: 'busy', retry: 7 })
    answer = () => new Response('{"error":"off"}', { status: 409 }); expect(await bridge.networks.get().catch(e => e)).toMatchObject({ status: 409, message: 'off', retry: 0 })
  })
  it('tells the states of the stream, and null when the bridge comes and goes', async () => {
    const heard = []; const off = bridge.onNet(v => heard.push(v)); await start()
    expect(heard).toEqual([null]); const say = x => made[0].onmessage({ data: JSON.stringify(x) })
    say({}); say({ _net: { networks: [] } }); expect(heard).toEqual([null, { networks: [] }]); expect(bridge.live('_net')).toBe(null)
    made[0].onerror(); expect(heard).toHaveLength(3); say({}); expect(heard).toHaveLength(4); say({}); expect(heard.slice(2)).toEqual([null, null])
    off(); say({ _net: {} }); expect(heard).toHaveLength(4)
  })
  it('an item that is no torrent is taken from what the bridge has, and asks nothing', async () => {
    await start()
    const h = 'a'.repeat(40); const item = { infoHash: h, name: 'An Album', net: 'example', files: [{ index: 0, path: 'An Album/a.mp3', length: 5 }, { index: 1, path: 'An Album/b.mp3', length: 6 }] }
    const t = bridge.holdItem(item, () => true)
    expect(t).toMatchObject({ infoHash: h, ready: true, length: 11 }); expect(t.files).toHaveLength(2); expect(bridge.find(h)).toBe(t); expect(bridge.holdItem(item)).toBe(t); expect(asked).toEqual([])
  })
  it('of such an item only a file that may be read is read, whoever asks; a torrent asks nobody', async () => {
    await start()
    const h = 'a'.repeat(40); const files = ['a.mkv', 'a.srt'].map((path, index) => ({ index, path, length: 5 }))
    const chosen = new Set([0]); const refused = { message: 'Press play to fetch this file.', held: true }
    const [film, words] = bridge.holdItem({ infoHash: h, name: 'A', net: 'example', files }, i => chosen.has(i)).files
    answer = () => new Response('12345')
    expect(film.streamURL).toMatch(`/t/${h}/0`); expect(film.downloadURL).toMatch(`/t/${h}/0?dl=1`); expect(await readRange(film, 0, 4)).toHaveLength(5)
    asked.length = 0
    for (const read of [f => f.streamURL, f => f.downloadURL, f => f.stream(), f => f.stream({ peek: true })]) { let e; try { read(words) } catch (x) { e = x } expect(e).toMatchObject(refused) }
    await expect(readRange(words, 0, 4)).rejects.toMatchObject(refused); await expect(readRange(words, 0, 4, 100, null, true)).rejects.toMatchObject(refused); expect(asked).toEqual([])
    chosen.add(1); expect(await readRange(words, 0, 4)).toHaveLength(5); chosen.clear(); expect(() => film.streamURL).toThrow('Press play') // asked at each read
    // nobody said which: none
    expect(() => bridge.holdItem({ infoHash: 'c'.repeat(40), name: 'C', net: 'example', files }).files[0].streamURL).toThrow('Press play')
    const T = 'b'.repeat(40); answer = () => Response.json({ infoHash: T, name: 'T', length: 5, announce: [], files: [files[0]] })
    const t = await bridge.add(new Uint8Array(1)); expect(t.files[0].streamURL).toMatch(`/t/${T}/0`)
  })
  it('the page builds the address of a file\'s bytes in one place, and says there which files may be read', () => {
    const js = new URL('../js/', import.meta.url); const code = f => readFileSync(new URL(f, js), 'utf8')
    const built = readdirSync(js).filter(f => f.endsWith('.js')).flatMap(f => [...code(f).matchAll(/\/t\/\$\{[^}]+\}\/\$\{[^}]+\}(?!\/)/g)].map(m => [f, m[0]])).filter(([, x]) => !x.startsWith('/t/${t.infoHash}/${idx}')) // a page's own address
    expect(built).toEqual([['bridge.js', '/t/${infoHash}/${this._i}']])
    expect(code('app.js').match(/engine\.holdItem\(cacheTorrent\(hash\), i => mayRead\(hash, i\)\)/g)).toHaveLength(1); expect(code('app.js').match(/engine\.holdItem\(/g)).toHaveLength(1)
  })
})

describe('a marked hash that the owner opened as a torrent', () => {
  it('is said so to the bridge, at the add and when the details are fetched again', async () => {
    await start()
    const urls = []
    vi.stubGlobal('fetch', async url => { urls.push(String(url).split('ab'.repeat(16))[1]); return new Response('{"infoHash":"' + 'c'.repeat(40) + '","name":"n","files":[]}') })
    const magnet = h => 'magnet:?xt=urn:btih:' + h.repeat(40)
    await bridge.add(magnet('c'), { torrent: true })
    await bridge.add(magnet('d'), { torrent: true, bg: true })
    await bridge.add(magnet('e'))
    await bridge.details(magnet('c'), undefined, true)
    await bridge.details(magnet('c'))
    await vi.waitFor(() => expect(urls).toHaveLength(5))
    expect(urls.sort()).toEqual(['/t', '/t', '/t?bg=1&torrent=1', '/t?torrent=1', '/t?torrent=1'])
  })
})
