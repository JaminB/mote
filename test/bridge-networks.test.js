// js/bridge.js: the calls of the network layer, its line of the events stream, and an item that is no torrent.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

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
    const t = bridge.holdItem(item)
    expect(t).toMatchObject({ infoHash: h, ready: true, length: 11 }); expect(t.files).toHaveLength(2); expect(bridge.find(h)).toBe(t); expect(bridge.holdItem(item)).toBe(t); expect(asked).toEqual([])
  })
})
