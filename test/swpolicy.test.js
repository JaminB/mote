import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
// swpolicy.js is a classic script for the worker and a side-effect module here: it publishes MoteSW
import '../js/swpolicy.js'

const { CACHE, NAV_TIMEOUT, FILE_TIMEOUT, decide, storable, strategy, useSaved, warmList, respond, refreshPlan, refreshAction } = globalThis.MoteSW

const PAGES = 'https://jaminb.github.io/mote/'
const LOCAL = 'http://127.0.0.1:8140/'
const get = (url, extra) => ({ url, method: 'GET', mode: 'no-cors', range: null, ...extra })
const nav = (url, extra) => get(url, { mode: 'navigate', ...extra })

describe('swpolicy: the file works as a classic script', () => {
  it('has no import or export statement (importScripts would fail to parse it)', () => {
    const src = readFileSync(new URL('../js/swpolicy.js', import.meta.url), 'utf8')
    expect(src).not.toMatch(/^\s*(import|export)\b/m)
  })
  it('publishes one frozen object', () => {
    expect(Object.isFrozen(globalThis.MoteSW)).toBe(true)
    expect(CACHE).toBe('mote-shell')
    expect(NAV_TIMEOUT).toBeGreaterThan(0)
  })
})

describe.each([['GitHub Pages', PAGES], ['local root', LOCAL]])('decide under %s', (_, scope) => {
  const at = p => scope + p
  const origin = new URL(scope).origin

  it('handles the page itself, network first, keyed by the scope', () => {
    for (const u of [scope, at('index.html')]) {
      expect(decide(nav(u), scope)).toEqual({ handle: true, key: scope, fetch: u, page: true, kind: 'page' })
    }
  })

  it('a page load with a query or fragment drops both from what reaches the network', () => {
    const d = decide(nav(at('?text=magnet%3A%3Fxt%3Durn%3Abtih%3Aabc&title=x')), scope)
    expect(d).toMatchObject({ handle: true, key: scope, fetch: scope, page: true })
    expect(decide(nav(at('#b=4321.' + 'a'.repeat(32))), scope)).toMatchObject({ handle: true, fetch: scope })
    expect(decide(nav(at('index.html?open=magnet%3A#/t/abc')), scope)).toMatchObject({ fetch: at('index.html'), key: scope })
  })

  it('the remote app is a second page, saved under its own folder', () => {
    for (const u of [at('remote/'), at('remote/index.html')]) {
      expect(decide(nav(u), scope)).toEqual({ handle: true, key: at('remote/'), fetch: u, page: true, kind: 'page' })
    }
    // its pairing link's fragment never reaches the network, and neither does a query
    expect(decide(nav(at('remote/?x=1#p=abc')), scope)).toMatchObject({ fetch: at('remote/'), key: at('remote/') })
    expect(decide(nav(at('remote/other.html')), scope)).toEqual({ handle: false, why: 'not-the-page' })
    expect(decide(nav(at('remote')), scope)).toEqual({ handle: false, why: 'not-the-page' })
  })

  it('handles the remote app\'s own files and no others under remote/', () => {
    for (const p of ['remote/remote.js', 'remote/remote.css', 'remote/manifest.webmanifest']) {
      expect(decide(get(at(p)), scope)).toEqual({ handle: true, key: at(p), fetch: at(p), page: false, kind: 'shell' })
    }
    for (const p of ['remote/other.js', 'remote/sub/remote.js', 'remote/remote.json']) expect(decide(get(at(p)), scope)).toEqual({ handle: false, why: 'not-shell' })
  })

  it('the documentation is a third page, saved under its own folder, with its own files', () => {
    for (const u of [at('docs/'), at('docs/index.html')]) {
      expect(decide(nav(u), scope)).toEqual({ handle: true, key: at('docs/'), fetch: u, page: true, kind: 'page' })
    }
    // a page's route lives in the fragment, which never reaches the network
    expect(decide(nav(at('docs/#/bridge/the-log')), scope)).toMatchObject({ fetch: at('docs/'), key: at('docs/') })
    for (const p of ['docs/site.js', 'docs/docs.css', 'docs/nav.json', 'docs/README.md', 'docs/getting-started.md', 'docs/images/bridge-page.png', 'docs/images/shot.webp']) {
      expect(decide(get(at(p)), scope)).toEqual({ handle: true, key: at(p), fetch: at(p), page: false, kind: 'shell' })
    }
    for (const p of ['docs/sub/x.md', 'docs/x.html', 'docs/index.html', 'docs/images/a.gif', 'docs/images/sub/a.png', 'docs/x.md.bak', 'docs/.hidden.md']) {
      expect(decide(get(at(p)), scope)).toEqual({ handle: false, why: 'not-shell' })
    }
    expect(decide(nav(at('docs/other.html')), scope)).toEqual({ handle: false, why: 'not-the-page' })
    expect(decide(nav(at('docs')), scope)).toEqual({ handle: false, why: 'not-the-page' })
    expect(decide(get(at('docs/README.md'), { range: 'bytes=0-1' }), scope)).toEqual({ handle: false, why: 'range' })
  })

  it('other navigations in scope are left to the browser', () => {
    expect(decide(nav(at('vendor/README.md')), scope)).toEqual({ handle: false, why: 'not-the-page' })
    expect(decide(nav(at('nothing/here')), scope).handle).toBe(false)
  })

  it('handles the shell files and the vendored libraries', () => {
    for (const p of ['style.css', 'manifest.webmanifest', 'js/app.js', 'js/swpolicy.js', 'icons/icon-192.png', 'icons/mote.svg', 'index.html']) {
      expect(decide(get(at(p)), scope)).toEqual({ handle: true, key: at(p), fetch: at(p), page: false, kind: 'shell' })
    }
    for (const p of ['vendor/webtorrent.min.js', 'vendor/ffmpeg/index.js', 'vendor/ffmpeg/worker.js', 'vendor/ffmpeg/ffmpeg-core.js', 'vendor/ffmpeg/ffmpeg-core.wasm']) {
      expect(decide(get(at(p)), scope)).toMatchObject({ handle: true, kind: 'vendor' })
    }
  })

  it('never touches WebTorrent stream URLs, whatever the request looks like', () => {
    for (const p of ['webtorrent/08ada5a7a6183aae1e09d831df6748d566095a10/Sintel/Sintel.mp4', 'webtorrent/keepalive/', 'webtorrent/cancel/x', 'webtorrent/x.js']) {
      expect(decide(get(at(p)), scope)).toEqual({ handle: false, why: 'webtorrent' })
      expect(decide(nav(at(p)), scope).handle).toBe(false)
    }
  })

  it('never handles range requests, even for a shell file', () => {
    expect(decide(get(at('vendor/ffmpeg/ffmpeg-core.wasm'), { range: 'bytes=0-' }), scope)).toEqual({ handle: false, why: 'range' })
    expect(decide(get(at('js/app.js'), { range: 'bytes=10-20' }), scope).handle).toBe(false)
  })

  it('never handles anything but GET', () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'post']) {
      expect(decide(get(at('js/app.js'), { method }), scope)).toEqual({ handle: false, why: 'method' })
    }
    expect(decide({ url: at('js/app.js') }, scope).handle).toBe(true) // a missing method is a GET
  })

  it('never handles the bridge: loopback on any port, localhost, LAN addresses', () => {
    const token = 'f'.repeat(32)
    for (const u of [
      `http://127.0.0.1:41234/${token}/events`,
      `http://127.0.0.1:41234/${token}/stream/abc/0`,
      `http://localhost:41234/${token}/state`,
      `http://192.168.1.20:41234/${token}/stream/abc/0`,
      `http://10.0.0.5:8137/${token}/library`,
      'http://[::1]:41234/x'
    ]) {
      expect(decide(get(u), scope)).toEqual({ handle: false, why: 'cross-origin' })
      expect(decide(nav(u), scope).handle).toBe(false)
    }
  })

  it('never handles trackers, web seeds or other sites', () => {
    for (const u of [
      'https://tracker.openwebtorrent.com/announce?info_hash=x',
      'https://webtorrent.io/torrents/sintel.torrent',
      'https://webtorrent.io/torrents/Sintel/Sintel.mp4',
      'https://github.com/JaminB/mote/releases/latest/download/mote-bridge-windows-x64.exe',
      'https://jaminb.github.io.evil.example/mote/js/app.js'
    ]) expect(decide(get(u), scope).handle).toBe(false)
  })

  it('leaves files outside the shell alone: the workers, data URLs, odd paths, queries', () => {
    for (const p of ['sw.js', 'sw.min.js', 'vendor/README.md', 'README.md', 'CLAUDE.md', 'AGENTS.md', 'agents/page.md', 'agents/gaps-page.md', 'bridge/AGENTS.md', 'bridge/CLAUDE.md', 'android/AGENTS.md', 'bridge/src/main.rs', 'js/', 'js/sub/x.js', 'icons/x.ico']) {
      expect(decide(get(at(p)), scope)).toMatchObject({ handle: false })
    }
    expect(decide(get(at('js/app.js?v=2')), scope)).toEqual({ handle: false, why: 'query' })
    expect(decide(get('data:text/plain,hi'), scope).handle).toBe(false)
    expect(decide(get('blob:' + origin + '/1234'), scope).handle).toBe(false)
  })

  it('a subresource fragment is ignored', () => {
    expect(decide(get(at('icons/mote.svg#x')), scope)).toMatchObject({ handle: true, key: at('icons/mote.svg') })
  })

  it('unparsable input is passed through', () => {
    expect(decide(get('not a url'), scope)).toEqual({ handle: false, why: 'bad-url' })
    expect(decide(get(at('js/app.js')), 'nope')).toEqual({ handle: false, why: 'bad-url' })
  })
})

describe('decide: the base path matters', () => {
  it('a /mote/ scope does not claim the rest of the origin', () => {
    expect(decide(get('https://jaminb.github.io/js/app.js'), PAGES)).toEqual({ handle: false, why: 'out-of-scope' })
    expect(decide(nav('https://jaminb.github.io/'), PAGES)).toEqual({ handle: false, why: 'out-of-scope' })
    expect(decide(nav('https://jaminb.github.io/other/'), PAGES).handle).toBe(false)
    expect(decide(get('https://jaminb.github.io/mote2/js/app.js'), PAGES).handle).toBe(false)
  })
  it('the same paths under the root scope are the shell', () => {
    expect(decide(get('http://127.0.0.1:8140/js/app.js'), LOCAL).handle).toBe(true)
    expect(decide(get('http://127.0.0.1:8140/mote/js/app.js'), LOCAL)).toMatchObject({ handle: false, why: 'not-shell' })
  })
  it('the local page and the bridge are both on 127.0.0.1: only the port tells them apart', () => {
    expect(decide(get('http://127.0.0.1:8140/js/app.js'), LOCAL).handle).toBe(true)
    expect(decide(get('http://127.0.0.1:8141/js/app.js'), LOCAL).handle).toBe(false)
  })
})

describe('storable', () => {
  it('keeps only complete same-origin 200s', () => {
    expect(storable({ status: 200, type: 'basic', redirected: false })).toBe(true)
    expect(storable({ status: 206, type: 'basic' })).toBe(false)
    expect(storable({ status: 404, type: 'basic' })).toBe(false)
    expect(storable({ status: 500, type: 'basic' })).toBe(false)
    expect(storable({ status: 200, type: 'opaque' })).toBe(false)
    expect(storable({ status: 0, type: 'opaqueredirect' })).toBe(false)
    expect(storable({ status: 200, type: 'cors' })).toBe(false)
    expect(storable({ status: 200, type: 'basic', redirected: true })).toBe(false)
    expect(storable(null)).toBe(false)
  })
})

describe('strategy', () => {
  const page = decide(nav(PAGES), PAGES)
  const file = decide(get(PAGES + 'js/app.js'), PAGES)
  it('a page load asks the network first and gives up after the timeout', () => {
    expect(strategy(page, undefined)).toEqual({ order: 'network', timeout: NAV_TIMEOUT })
    expect(strategy(page, 'cache')).toEqual({ order: 'network', timeout: NAV_TIMEOUT })
  })
  it("a page loaded from the saved copy takes its files from the saved copy (one deploy's files)", () => {
    expect(strategy(file, 'cache')).toEqual({ order: 'cache', timeout: null })
  })
  it('a page loaded from the network takes fresh files and waits for them', () => {
    expect(strategy(file, 'network')).toEqual({ order: 'network', timeout: null })
  })
  it('provenance unknown (the worker restarted since the page loaded): a bounded wait, then the saved copy', () => {
    expect(strategy(file, undefined)).toEqual({ order: 'network', timeout: FILE_TIMEOUT })
    expect(FILE_TIMEOUT).toBeGreaterThan(0)
  })
  it('a server error falls back to the saved copy; a 404 does not', () => {
    expect(useSaved(500)).toBe(true)
    expect(useSaved(503)).toBe(true)
    expect(useSaved(404)).toBe(false)
    expect(useSaved(200)).toBe(false)
  })
})

describe('warmList', () => {
  it('keeps the page and the shell files the first visit loaded, once each', () => {
    const urls = [
      PAGES + '?text=magnet%3Ax',
      PAGES + 'style.css',
      PAGES + 'js/app.js',
      PAGES + 'js/app.js',
      PAGES + 'vendor/webtorrent.min.js',
      PAGES + 'manifest.webmanifest',
      PAGES + 'icons/icon-192.png',
      PAGES + 'sw.js',
      PAGES + 'webtorrent/abc/file.mp4',
      'http://127.0.0.1:41234/' + 'f'.repeat(32) + '/events',
      'https://webtorrent.io/torrents/sintel.torrent',
      'not a url',
      PAGES + 'index.html'
    ]
    expect(warmList(urls, PAGES)).toEqual([
      { key: PAGES, fetch: PAGES },
      { key: PAGES + 'style.css', fetch: PAGES + 'style.css' },
      { key: PAGES + 'js/app.js', fetch: PAGES + 'js/app.js' },
      { key: PAGES + 'vendor/webtorrent.min.js', fetch: PAGES + 'vendor/webtorrent.min.js' },
      { key: PAGES + 'manifest.webmanifest', fetch: PAGES + 'manifest.webmanifest' },
      { key: PAGES + 'icons/icon-192.png', fetch: PAGES + 'icons/icon-192.png' }
    ])
  })
  it('nothing in, nothing out', () => {
    expect(warmList(undefined, PAGES)).toEqual([])
    expect(warmList([], LOCAL)).toEqual([])
  })
})

// A fake response: what respond() needs of one (status, type, redirected, clone).
const R = (status = 200, tag = 'net') => ({ status, type: 'basic', redirected: false, tag, clone () { return { ...this, cloned: true } } })
// I/O for respond(): every step can be made to fail or stall.
function io ({ net = () => Promise.resolve(R()), saved = null, match, put, waitForever = false } = {}) {
  const kept = []; const puts = []
  const timers = []
  return {
    kept,
    puts,
    timers,
    fire: () => timers.splice(0).forEach(r => r()),
    fetch: net,
    match: match || (() => Promise.resolve(saved || undefined)),
    put: put || ((key, res) => { puts.push([key, res]); return Promise.resolve() }),
    wait: () => new Promise(resolve => { if (!waitForever) timers.push(resolve) }),
    keep: p => kept.push(p)
  }
}
const settle = async x => { await Promise.all(x.kept); await new Promise(r => setTimeout(r, 0)) }

describe('respond: the order of steps for one handled request', () => {
  const page = decide(nav(PAGES), PAGES)
  const file = decide(get(PAGES + 'vendor/ffmpeg/ffmpeg-core.wasm'), PAGES)

  it('network first: answers with the network copy and stores a clone in the background', async () => {
    const x = io()
    const out = await respond(file, { order: 'network', timeout: null }, x)
    expect(out).toMatchObject({ from: 'network', res: { tag: 'net' } })
    await settle(x)
    expect(x.puts).toEqual([[file.key, expect.objectContaining({ cloned: true })]])
  })

  it('a failing cache write never fails the live response (quota full while ffmpeg downloads)', async () => {
    const x = io({ put: () => Promise.reject(new Error('QuotaExceededError')) })
    const out = await respond(file, { order: 'network', timeout: null }, x)
    expect(out).toMatchObject({ from: 'network', res: { tag: 'net' } })
    await expect(Promise.all(x.kept)).resolves.toBeDefined() // the background write's failure is swallowed
  })

  it('a cache write that throws synchronously is swallowed too', async () => {
    const x = io({ put: () => { throw new Error('no cache') } })
    expect(await respond(file, { order: 'network', timeout: null }, x)).toMatchObject({ from: 'network' })
    await settle(x)
  })

  it('an unreadable cache (caches.open rejects) falls through to the network', async () => {
    const x = io({ match: () => Promise.reject(new Error('SecurityError')) })
    expect(await respond(file, { order: 'cache', timeout: null }, x)).toMatchObject({ from: 'network' })
    const y = io({ net: () => Promise.reject(new TypeError('offline')), match: () => Promise.reject(new Error('x')) })
    await expect(respond(file, { order: 'network', timeout: null }, y)).rejects.toThrow('offline')
  })

  it('offline: the saved copy; offline with nothing saved: fails as the browser would', async () => {
    const x = io({ net: () => Promise.reject(new TypeError('offline')), saved: R(200, 'saved') })
    expect(await respond(file, { order: 'network', timeout: null }, x)).toMatchObject({ from: 'cache', res: { tag: 'saved' } })
    const y = io({ net: () => Promise.reject(new TypeError('offline')) })
    await expect(respond(file, { order: 'network', timeout: null }, y)).rejects.toThrow('offline')
  })

  it('a fetch that throws synchronously is treated like a failed one', async () => {
    const x = io({ net: () => { throw new TypeError('bad request') }, saved: R(200, 'saved') })
    expect(await respond(file, { order: 'network', timeout: null }, x)).toMatchObject({ from: 'cache' })
  })

  it('a server error with a saved copy: the saved copy; without one: the error, not stored', async () => {
    const x = io({ net: () => Promise.resolve(R(503)), saved: R(200, 'saved') })
    expect(await respond(file, { order: 'network', timeout: null }, x)).toMatchObject({ from: 'cache', res: { tag: 'saved' } })
    const y = io({ net: () => Promise.resolve(R(503)) })
    expect(await respond(file, { order: 'network', timeout: null }, y)).toMatchObject({ from: 'network', res: { status: 503 } })
    await settle(y)
    expect(y.puts).toEqual([])
  })

  it('a 404 is passed on and never stored', async () => {
    const x = io({ net: () => Promise.resolve(R(404)), saved: R(200, 'saved') })
    expect(await respond(file, { order: 'network', timeout: null }, x)).toMatchObject({ from: 'network', res: { status: 404 } })
    await settle(x)
    expect(x.puts).toEqual([])
  })

  it('a stalled network: the saved copy after the timeout, and the late copy is NOT stored', async () => {
    let late
    const x = io({ net: () => new Promise(resolve => { late = resolve }), saved: R(200, 'saved') })
    const p = respond(page, { order: 'network', timeout: NAV_TIMEOUT }, x)
    await new Promise(r => setTimeout(r, 0))
    x.fire()
    expect(await p).toMatchObject({ from: 'cache', res: { tag: 'saved' } })
    late(R(200, 'late'))
    await settle(x)
    // the saved page stays the one its saved files belong to (no new page over old modules)
    expect(x.puts).toEqual([])
  })

  it('a stalled network with nothing saved: waits for the network after all, and stores that', async () => {
    let late
    const x = io({ net: () => new Promise(resolve => { late = resolve }) })
    const p = respond(page, { order: 'network', timeout: NAV_TIMEOUT }, x)
    await new Promise(r => setTimeout(r, 0))
    x.fire()
    await new Promise(r => setTimeout(r, 0))
    late(R(200, 'late'))
    expect(await p).toMatchObject({ from: 'network', res: { tag: 'late' } })
    await settle(x)
    expect(x.puts.map(([k, r]) => [k, r.tag])).toEqual([[page.key, 'late']])
  })

  it('a network answer before the timeout wins', async () => {
    const x = io({ saved: R(200, 'saved') })
    expect(await respond(page, { order: 'network', timeout: NAV_TIMEOUT }, x)).toMatchObject({ from: 'network', res: { tag: 'net' } })
  })

  it('cache order: a saved copy without asking the network; none saved: the network', async () => {
    let asked = 0
    const x = io({ net: () => { asked++; return Promise.resolve(R()) }, saved: R(200, 'saved') })
    expect(await respond(file, { order: 'cache', timeout: null }, x)).toMatchObject({ from: 'cache', res: { tag: 'saved' } })
    expect(asked).toBe(0)
    const y = io()
    expect(await respond(file, { order: 'cache', timeout: null }, y)).toMatchObject({ from: 'network' })
  })
})

describe('refreshPlan / refreshAction: after a page loaded from the network, every saved file is brought to that deploy', () => {
  const keys = [PAGES, PAGES + 'js/app.js', PAGES + 'js/fixaudio.js', PAGES + 'vendor/ffmpeg/ffmpeg-core.wasm', PAGES + 'js/gone.js', PAGES + 'README.md', 'https://other.example/x.js', PAGES + 'remote/', PAGES + 'remote/index.html', PAGES + 'docs/', PAGES + 'docs/bridge.md', PAGES + 'docs/index.html']
  it('refreshes what was not just checked, drops what the policy no longer admits', () => {
    const now = 1e6
    const checked = new Map([[PAGES + 'js/app.js', now - 5e3], [PAGES + 'js/fixaudio.js', now - 3600e3]])
    expect(refreshPlan(keys, PAGES, checked, now)).toEqual({
      refresh: [PAGES, PAGES + 'js/fixaudio.js', PAGES + 'vendor/ffmpeg/ffmpeg-core.wasm', PAGES + 'js/gone.js', PAGES + 'remote/', PAGES + 'docs/', PAGES + 'docs/bridge.md'],
      // the remote app's and the documentation's pages are saved under their folders only, like Mote's
      drop: [PAGES + 'README.md', 'https://other.example/x.js', PAGES + 'remote/index.html', PAGES + 'docs/index.html']
    })
    expect(refreshPlan(undefined, PAGES, undefined, now)).toEqual({ refresh: [], drop: [] })
  })
  it('a new copy replaces, a file the deploy removed is deleted, anything else keeps the old copy', () => {
    expect(refreshAction(R(200))).toBe('put')
    expect(refreshAction(R(404))).toBe('delete')
    expect(refreshAction(R(410))).toBe('delete')
    expect(refreshAction(R(500))).toBe('keep')
    expect(refreshAction(R(304))).toBe('keep')
    expect(refreshAction(null)).toBe('keep')
  })
})
