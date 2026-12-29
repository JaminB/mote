import { describe, it, expect, vi } from 'vitest'
import { checkRequest, createLimiter, readCapped, send, bridgeMessage, NET_LIMITS, HELD_BACK, directSender } from '../js/plugin-net.js'

const HOSTS = ['archive.org', '*.archive.org']
const body = (...parts) => new ReadableStream({ start (c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close() } })

describe('plugin-net: checking a request', () => {
  it('normalises a request to a declared host', () => {
    expect(checkRequest({ url: 'https://archive.org/a?b=1', headers: { Accept: 'application/json', Cookie: 'x', 'X-Evil': 'y', Range: 'bytes=0-1\r\nX: y' }, maxBytes: 1e9, timeoutMs: 1 }, HOSTS)).toEqual({
      url: 'https://archive.org/a?b=1', method: 'GET', headers: { accept: 'application/json' }, body: null, maxBytes: NET_LIMITS.responseMax, timeoutMs: 1000, as: 'text', dropped: ['cookie', 'x-evil', 'range']
    })
    expect(checkRequest({ url: 'https://ia1.archive.org/', method: 'post', body: 'q', as: 'json' }, HOSTS)).toMatchObject({ method: 'POST', body: 'q', as: 'json', maxBytes: NET_LIMITS.response, timeoutMs: NET_LIMITS.timeout })
  })
  it('refuses everything but https to a declared host on the default port', () => {
    const cases = {
      'http://archive.org/': 'only https', 'https://u:p@archive.org/': 'credentials', 'https://archive.org:8443/': 'default https port',
      'https://evil.org/': 'not one of', 'https://127.0.0.1/': 'not one of', 'http://127.0.0.1:6683/token/gate': 'only https', 'https://127.0.0.1:6683/token/gate': 'default https port', 'https://localhost/': 'not one of', 'https://[::1]/': 'not one of',
      'https://archive.org.evil.org/': 'not one of', 'https://2130706433/': 'not one of', 'file:///etc/passwd': 'only https', 'nope': 'not a valid url'
    }
    for (const [url, why] of Object.entries(cases)) expect(() => checkRequest({ url }, HOSTS), url).toThrow(why)
    expect(checkRequest({ url: 'https://archive.org:443/' }, HOSTS).url).toBe('https://archive.org/')
  })
  it('refuses malformed requests', () => {
    expect(() => checkRequest('https://archive.org', HOSTS)).toThrow('fetch needs')
    expect(() => checkRequest({ url: 5 }, HOSTS)).toThrow('needs a url')
    expect(() => checkRequest({ url: 'https://archive.org/' + 'a'.repeat(5000) }, HOSTS)).toThrow('needs a url')
    expect(() => checkRequest({ url: 'https://archive.org/', method: 'PUT' }, HOSTS)).toThrow('GET, HEAD or POST')
    expect(() => checkRequest({ url: 'https://archive.org/', headers: [] }, HOSTS)).toThrow('headers must be an object')
    expect(() => checkRequest({ url: 'https://archive.org/', body: 'x' }, HOSTS)).toThrow('only POST')
    expect(() => checkRequest({ url: 'https://archive.org/', method: 'POST', body: {} }, HOSTS)).toThrow('body must be text')
    expect(() => checkRequest({ url: 'https://archive.org/', method: 'POST', body: 'x'.repeat(NET_LIMITS.body + 1) }, HOSTS)).toThrow('256 KiB')
    expect(() => checkRequest({ url: 'https://archive.org/', as: 'blob' }, HOSTS)).toThrow('as must be')
  })
})

describe('plugin-net: limits', () => {
  it('caps requests per minute and at once', () => {
    let t = 0
    const l = createLimiter({ perMinute: 3, concurrent: 2, now: () => t })
    const a = l.take(); const b = l.take()
    expect(() => l.take()).toThrow('2 requests at once')
    a(); a()
    l.take()
    expect(() => l.take()).toThrow('3 requests a minute')
    t = 60001
    b()
    expect(typeof l.take()).toBe('function')
  })
  it('reads a body up to a cap', async () => {
    expect(await readCapped(null, 5)).toEqual({ bytes: new Uint8Array(), truncated: false })
    const r = await readCapped(body('abc', 'def'), 4)
    expect([new TextDecoder().decode(r.bytes), r.truncated]).toEqual(['abcd', true])
    const all = await readCapped(body('ab', 'c'), 10)
    expect([new TextDecoder().decode(all.bytes), all.truncated]).toEqual(['abc', false])
  })
})

describe('plugin-net: sending directly', () => {
  it('sends without credentials, referrer or redirects and shapes the answer', async () => {
    let seen
    const fetch = async (url, init) => { seen = { url, init }; return { status: 200, url, headers: new Headers({ 'content-type': 'application/json' }), body: body('{"a":1}') } }
    const r = await send(checkRequest({ url: 'https://archive.org/x', as: 'json' }, HOSTS), HOSTS, { bridge: null, fetch })
    expect(r).toEqual({ status: 200, url: 'https://archive.org/x', type: 'application/json', truncated: false, dropped: [], body: { a: 1 } })
    expect(seen.init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', mode: 'cors', cache: 'no-store' })
    const bytes = await send(checkRequest({ url: 'https://archive.org/x', as: 'bytes' }, HOSTS), HOSTS, { bridge: null, fetch })
    expect(bytes.body).toBeInstanceOf(Uint8Array)
  })
  it('leaves the name of the program to the browser, and says so', async () => {
    const seen = []
    const fetch = async (url, init) => { seen.push(init.headers); return { status: 200, url, headers: new Headers(), body: body('x') } }
    const req = checkRequest({ url: 'https://archive.org/x', headers: { 'User-Agent': 'Plugin/1', accept: 'a/b', cookie: 'c' } }, HOSTS)
    expect((await send(req, HOSTS, { bridge: null, fetch })).dropped).toEqual(['cookie', 'user-agent'])
    expect(seen).toEqual([{ accept: 'a/b' }])
    const { bridge, seen: asked } = fakeBridge(() => ok('x'))
    expect((await send(req, HOSTS, { bridge, fetch })).dropped).toEqual(['cookie'])
    expect(asked[0].headers).toEqual({ 'user-agent': 'Plugin/1', accept: 'a/b' })
  })
  it('refuses a final address off the declared hosts and reports failures plainly', async () => {
    const away = async () => ({ status: 200, url: 'https://evil.org/', headers: new Headers(), body: body('x') })
    await expect(send(checkRequest({ url: 'https://archive.org/' }, HOSTS), HOSTS, { fetch: away })).rejects.toThrow("the site redirected outside the plugin's declared hosts")
    const kept = async () => { throw Object.assign(new Error('x'), { held: true }) } // a hold (gate.js)
    await expect(send(checkRequest({ url: 'https://archive.org/' }, HOSTS), HOSTS, { fetch: kept })).rejects.toThrow(HELD_BACK)
    const down = async () => { throw new TypeError('Failed to fetch') }
    await expect(send(checkRequest({ url: 'https://archive.org/' }, HOSTS), HOSTS, { fetch: down })).rejects.toThrow('could not be reached')
    const slow = async () => { const e = new Error('x'); e.name = 'AbortError'; throw e }
    await expect(send(checkRequest({ url: 'https://archive.org/' }, HOSTS), HOSTS, { fetch: slow })).rejects.toThrow('did not answer in time')
    const notJson = async () => ({ status: 200, url: '', headers: new Headers(), body: body('<html>') })
    await expect(send(checkRequest({ url: 'https://archive.org/', as: 'json' }, HOSTS), HOSTS, { fetch: notJson })).rejects.toThrow('not JSON')
    const cut = async () => ({ status: 200, url: 'https://archive.org/', headers: new Headers(), body: body('{"a":', '1}') })
    await expect(send(checkRequest({ url: 'https://archive.org/', as: 'json', maxBytes: 3 }, HOSTS), HOSTS, { fetch: cut })).rejects.toThrow('cut off')
  })
  it('aborts a request that runs past its time', async () => {
    const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => { const e = new Error('a'); e.name = 'AbortError'; reject(e) }))
    await expect(send({ ...checkRequest({ url: 'https://archive.org/' }, HOSTS), timeoutMs: 5 }, HOSTS, { fetch: hang })).rejects.toThrow('did not answer in time')
  })
})

// A fake of the bridge's POST /{token}/fetch as bridge/API.md describes it.
function fakeBridge (answer) {
  const seen = []
  const bridge = async req => {
    seen.push(req)
    return answer(req)
  }
  return { bridge, seen }
}
const ok = (text, h = {}) => new Response(text, { status: 200, headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-mote-status': '200', 'x-mote-truncated': '0', ...h } })

describe('plugin-net: sending through the bridge', () => {
  it('posts the checked request and reads the X-Mote headers', async () => {
    const { bridge, seen } = fakeBridge(req => ok('hello', { 'x-mote-url': req.url, 'x-mote-content-type': 'text/plain', 'x-mote-dropped': 'cookie' }))
    const r = await send(checkRequest({ url: 'https://archive.org/a', headers: { 'X-Evil': '1' } }, HOSTS), HOSTS, { bridge })
    expect(seen[0]).toEqual({ url: 'https://archive.org/a', method: 'GET', headers: {}, body: undefined, maxBytes: NET_LIMITS.response, timeoutMs: NET_LIMITS.timeout, hosts: HOSTS })
    expect(r).toEqual({ status: 200, url: 'https://archive.org/a', type: 'text/plain', truncated: false, dropped: ['x-evil', 'cookie'], body: 'hello' })
  })
  it('never sends a body with GET and never asks for compression it cannot decode', async () => {
    const { bridge, seen } = fakeBridge(req => ok('', { 'x-mote-url': req.url }))
    await send(checkRequest({ url: 'https://archive.org/a', method: 'POST', body: 'q=1', headers: { 'Accept-Encoding': 'br' } }, HOSTS), HOSTS, { bridge })
    expect(seen[0]).toMatchObject({ method: 'POST', body: 'q=1', headers: {} })
    await send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge })
    expect(seen[1].body).toBeUndefined()
  })
  it('passes a 3xx the bridge did not follow back as the result', async () => {
    const { bridge } = fakeBridge(req => ok('moved', { 'x-mote-status': '307', 'x-mote-url': req.url }))
    expect(await send(checkRequest({ url: 'https://archive.org/a', method: 'POST', body: 'x' }, HOSTS), HOSTS, { bridge })).toMatchObject({ status: 307, url: 'https://archive.org/a', body: 'moved' })
  })
  it('refuses where the bridge was redirected to when it is not a declared host', async () => {
    const { bridge } = fakeBridge(() => ok('x', { 'x-mote-url': 'https://dn1.example.net/file' }))
    await expect(send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge })).rejects.toThrow("the site redirected outside the plugin's declared hosts")
    const { bridge: http } = fakeBridge(() => ok('x', { 'x-mote-url': 'http://archive.org/' }))
    await expect(send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge: http })).rejects.toThrow('redirected')
    const { bridge: junk } = fakeBridge(() => ok('x', { 'x-mote-url': 'not a url' }))
    await expect(send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge: junk })).rejects.toThrow('bad final address')
    const { bridge: none } = fakeBridge(() => ok('x', { 'x-mote-truncated': '1' }))
    expect(await send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge: none })).toMatchObject({ url: 'https://archive.org/a', truncated: true, status: 200 })
  })
  it('turns the bridge errors (JSON on the plugin routes, text for an oversize body) into plain reasons', async () => {
    const cases = [
      [403, '{"error":"blocked (address)"}', 'public internet address', 'host'],
      [403, '{"error":"blocked (port)"}', 'not allowed', 'host'],
      [403, '{"error":"blocked (hosts): a redirect left the allowed hosts"}', 'a redirect left the declared hosts', 'host'],
      [400, '{"error":"bad maxBytes"}', 'refused the request', 'failed'],
      [413, 'Failed to buffer the request body: length limit exceeded', 'too large', 'failed'],
      [403, '{"error":"blocked (address): 10.0.0.7 nowhere.example does not resolve"}', 'not allowed', 'host'],
      [502, '{"error":"connect 93.184.216.34:443"}', 'could not be reached', 'failed'],
      [504, '', 'did not answer in time', 'failed'],
      [409, '{"error":"x"}', 'answered 409', 'failed']
    ]
    for (const [status, text, why, code] of cases) {
      const { bridge } = fakeBridge(() => new Response(text, { status }))
      const err = await send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge, sleep: async () => {} }).catch(e => e)
      expect(err.message, String(status)).toContain(why)
      // never the bridge's own words: they can name a resolved address or a redirect target
      expect(err.message).not.toMatch(/blocked \(|10\.0\.0\.7|nowhere|93\.184|bad maxBytes|length limit/)
      expect(err.code).toBe(code)
    }
  })
  it('says that the bridge did not answer, and never asks the site directly instead', async () => {
    const req = checkRequest({ url: 'https://archive.org/a' }, HOSTS)
    const fetch = vi.fn()
    const gone = async () => { throw new TypeError('Failed to fetch http://127.0.0.1:1/token') }
    const cut = async () => ok(new ReadableStream({ start (c) { c.enqueue(new Uint8Array([1])); c.error(new TypeError('network error')) } }))
    let n = 0
    const busyThenGone = async () => { if (n++) return gone(); return new Response('', { status: 429 }) }
    for (const bridge of [gone, cut, busyThenGone]) {
      const err = await send(req, HOSTS, { bridge, fetch, sleep: async () => {} }).catch(e => e)
      expect(err).toMatchObject({ code: 'failed', message: 'the bridge did not answer' })
    }
    expect(fetch).not.toHaveBeenCalled()
  })
  it('waits and retries when the bridge is busy (429), then gives up', async () => {
    const waits = []
    let n = 0
    const busyThenOk = async req => ++n < 3 ? new Response('{"error":"too many name lookups still running; retry shortly"}', { status: 429 }) : ok('fine', { 'x-mote-url': req.url })
    const r = await send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge: busyThenOk, sleep: async ms => { waits.push(ms) } })
    expect(r.body).toBe('fine')
    expect(waits).toEqual([300, 1000])
    const always = async () => new Response('{"error":"8 fetches already in flight"}', { status: 429 })
    const err = await send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge: always, sleep: async () => {} }).catch(e => e)
    expect(err.message).toBe('the bridge is busy with other requests; try again shortly')
    const real = await send(checkRequest({ url: 'https://archive.org/a' }, HOSTS), HOSTS, { bridge: (() => { let k = 0; return async req => ++k < 2 ? new Response('', { status: 429 }) : ok('x', { 'x-mote-url': req.url }) })() })
    expect(real.body).toBe('x') // the default wait
  })
  it('reads error bodies defensively', () => {
    expect(bridgeMessage('{"error":"blocked (lan)"}')).toBe('blocked (lan)')
    expect(bridgeMessage('{"other":1}')).toBe('{"other":1}')
    expect(bridgeMessage('  plain text  ')).toBe('plain text')
    expect(bridgeMessage(null)).toBe('')
    expect(bridgeMessage('x'.repeat(400))).toHaveLength(300)
  })
})

describe('what the browser itself asks for plugins', () => {
  const req = () => checkRequest({ url: 'https://archive.org/' }, HOSTS)
  const hang = (url, { signal }) => new Promise((resolve, reject) => { if (signal.aborted) reject(signal.reason); signal.addEventListener('abort', () => reject(signal.reason)) })
  it('not past a hold, asked after the bridge had its say', async () => {
    let held = false; const fetch = vi.fn(async () => new Response('x'))
    const d = directSender({ known: async () => { held = true }, may: () => !held, fetch })
    await expect(d.send('https://archive.org/')).rejects.toMatchObject({ held: true, message: HELD_BACK }); expect(fetch).not.toHaveBeenCalled()
  })
  it('leaves nothing on the page\'s own signal, and works where AbortSignal.any is missing', async () => {
    const add = vi.spyOn(AbortSignal.prototype, 'addEventListener'); const any = AbortSignal.any
    try {
      const d = directSender({ may: () => true, fetch: async () => new Response('x') }); await d.send('https://archive.org/', { signal: new AbortController().signal }); expect(add).not.toHaveBeenCalled()
      AbortSignal.any = undefined; const old = directSender({ may: () => true, fetch: hang }); const got = old.send('https://archive.org/').catch(e => e); await Promise.resolve(); old.end(); expect(await got).toMatchObject({ held: true })
      const c = new AbortController(); c.abort(new Error('mine')); expect((await old.send('https://archive.org/', { signal: c.signal }).catch(e => e)).message).toBe('mine')
    } finally { AbortSignal.any = any; add.mockRestore() }
  })
  it('a hold ends what is under way, and says why; the next one starts afresh', async () => {
    const d = directSender({ may: () => true, fetch: hang })
    const a = send(req(), HOSTS, { fetch: d.send }).catch(e => e); const b = d.send('https://archive.org/x').catch(e => e); await Promise.resolve()
    d.end(); expect((await a).message).toBe(HELD_BACK); expect(await b).toMatchObject({ held: true })
    const ok = directSender({ may: () => true, fetch: async (u, { signal }) => { expect(signal.aborted).toBe(false); return new Response('y') } }); ok.end(); expect(await (await ok.send('https://archive.org/')).text()).toBe('y')
  })
  it('also a body that is still being read', async () => {
    const fetch = async (url, { signal }) => ({ status: 200, url, headers: new Headers(), body: new ReadableStream({ start (c) { c.enqueue(new Uint8Array(1)); signal.addEventListener('abort', () => c.error(signal.reason)) } }) })
    const d = directSender({ may: () => true, fetch }); const got = send(req(), HOSTS, { fetch: d.send }).catch(e => e); await new Promise(resolve => setTimeout(resolve)); d.end()
    expect((await got).message).toBe(HELD_BACK)
  })
  it('the caller\'s own end stays the caller\'s', async () => {
    const d = directSender({ may: () => true, fetch: hang }); const c = new AbortController(); const got = d.send('https://archive.org/', { signal: c.signal }).catch(e => e); await Promise.resolve()
    c.abort(new Error('mine')); expect((await got).message).toBe('mine'); expect((await d.send('https://archive.org/', { signal: c.signal }).catch(e => e))).toBeInstanceOf(Error)
  })
})
