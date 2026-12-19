import { describe, it, expect } from 'vitest'
import { createChannel, sizeOf, checkMessage, PluginError, RPC_LIMITS } from '../js/plugin-rpc.js'

// A port pair that delivers synchronously-queued messages to the other side.
function pair () {
  const a = { sent: [], onmessage: null, closed: false, postMessage (m) { if (JSON.stringify(m).includes('"bad":true')) throw new Error('clone'); this.sent.push(m) }, close () { this.closed = true } }
  return a
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function setup ({ api = {}, granted = [], limits, now } = {}) {
  const port = pair()
  const events = { ready: null, fatal: null }
  const ch = createChannel({
    port,
    api,
    granted: new Set(granted),
    hooks: { onReady: p => { events.ready = p }, onFatal: r => { events.fatal = r } },
    limits: limits || RPC_LIMITS,
    now: now || (() => 0)
  })
  const send = d => port.onmessage?.({ data: d })
  return { port, ch, events, send }
}

describe('plugin-rpc: sizes', () => {
  it('measures values and stops early', () => {
    expect(sizeOf(null)).toBe(4)
    expect(sizeOf(true)).toBe(4)
    expect(sizeOf(1)).toBe(8)
    expect(sizeOf('ab')).toBe(6)
    expect(sizeOf(1n)).toBe(16)
    expect(sizeOf(Symbol.iterator)).toBe(8)
    expect(sizeOf(new Uint8Array(10))).toBe(10)
    expect(sizeOf(new ArrayBuffer(10))).toBe(10)
    expect(sizeOf(new Map([['a', 1]]))).toBe(8 + 4 + 8)
    expect(sizeOf(new Set(['a']))).toBe(8 + 4)
    const o = { a: 'x' }
    o.self = o
    expect(sizeOf(o)).toBe(4 + 4 + 10 + 8)
    expect(sizeOf(['x'.repeat(100), 'y'.repeat(100)], 10)).toBeLessThan(400)
  })
})

describe('plugin-rpc: calls from the plugin', () => {
  it('answers allowed calls and refuses unknown or ungranted ones', async () => {
    const api = { 'a.b': { perm: null, fn: (x, y) => x + y }, 'c.d': { perm: 'net', fn: () => 1 }, und: { perm: null, fn: () => undefined } }
    const { port, send } = setup({ api })
    send({ t: 'call', id: 1, m: 'a.b', a: [1, 2] })
    send({ t: 'call', id: 2, m: 'c.d', a: [] })
    send({ t: 'call', id: 3, m: 'nope', a: [] })
    send({ t: 'call', id: 4, m: 'toString', a: [] })
    send({ t: 'call', id: 5, m: 'und', a: [] })
    await tick()
    expect(port.sent).toEqual([
      { t: 'ret', id: 2, ok: false, e: { code: 'permission', message: 'permission "net" was not granted' } },
      { t: 'ret', id: 3, ok: false, e: { code: 'unknown', message: 'no such host call: nope' } },
      { t: 'ret', id: 4, ok: false, e: { code: 'unknown', message: 'no such host call: toString' } },
      { t: 'ret', id: 1, ok: true, v: 3 },
      { t: 'ret', id: 5, ok: true, v: null }
    ])
  })
  it('turns thrown errors into answers', async () => {
    const api = { p: { perm: null, fn: () => { throw new PluginError('limit', 'slow down') } }, q: { perm: null, fn: () => { throw new Error('plain') } }, r: { perm: null, fn: () => { throw 'str' } } }  
    const { port, send } = setup({ api })
    send({ t: 'call', id: 1, m: 'p', a: [] })
    send({ t: 'call', id: 2, m: 'q', a: [] })
    send({ t: 'call', id: 3, m: 'r', a: [] })
    await tick()
    expect(port.sent.map(m => m.e)).toEqual([{ code: 'limit', message: 'slow down' }, { code: 'failed', message: 'plain' }, { code: 'failed', message: 'str' }])
  })
  it('answers with more than a plugin may send: a fetched page can exceed the message limit', async () => {
    expect(RPC_LIMITS.result).toBeGreaterThan(8 * 1024 * 1024 * 2) // the largest response, escaped as JSON
    const api = { page: { perm: null, fn: () => 'x'.repeat(300) } }
    const { port, send } = setup({ api, limits: { ...RPC_LIMITS, message: 150, result: 1000 } })
    send({ t: 'call', id: 1, m: 'page', a: [] })
    await tick()
    expect(port.sent[0]).toMatchObject({ t: 'ret', id: 1, ok: true })
  })
  it('refuses a result that is too large, or one that cannot be sent', async () => {
    const api = { big: { perm: null, fn: () => 'x'.repeat(100) }, odd: { perm: null, fn: () => ({ bad: true }) } }
    const { port, send } = setup({ api, limits: { ...RPC_LIMITS, result: 150 } })
    send({ t: 'call', id: 1, m: 'big', a: [] })
    send({ t: 'call', id: 2, m: 'odd', a: [] })
    await tick()
    expect(port.sent).toEqual([
      { t: 'ret', id: 1, ok: false, e: { code: 'limit', message: 'the result is too large' } },
      { t: 'ret', id: 2, ok: false, e: { code: 'failed', message: 'the result could not be sent' } }
    ])
  })
  it('limits calls in flight', async () => {
    let release
    const api = { wait: { perm: null, fn: () => new Promise(resolve => { release = resolve }) } }
    const { port, send } = setup({ api, limits: { ...RPC_LIMITS, inFlight: 1 } })
    send({ t: 'call', id: 1, m: 'wait', a: [] })
    send({ t: 'call', id: 2, m: 'wait', a: [] })
    await tick()
    expect(port.sent[0].e.message).toBe('too many calls at once')
    release(1)
    await tick()
    expect(port.sent[1]).toEqual({ t: 'ret', id: 1, ok: true, v: 1 })
  })
  it('cuts off a plugin that floods, sends junk or oversized messages', () => {
    const flood = setup({ limits: { ...RPC_LIMITS, burst: 3, perSecond: 1 } })
    for (let i = 1; i <= 4; i++) flood.send({ t: 'ready', provides: [] })
    expect(flood.events.fatal).toBe('it sent too many messages')
    expect(flood.port.closed).toBe(true)
    expect(flood.port.onmessage).toBeNull()

    const cases = [
      [{ t: 'call', id: 0, m: 'x', a: [] }, 'malformed call'],
      [{ t: 'call', id: 1, m: 5, a: [] }, 'malformed call'],
      [{ t: 'call', id: 1, m: 'x', a: [1, 2, 3, 4, 5, 6, 7] }, 'malformed call'],
      [{ t: 'call', id: 1, m: 'x'.repeat(65), a: [] }, 'malformed call'],
      [{ t: 'zap' }, 'does not understand'],
      ['text', 'does not understand'],
      [[], 'does not understand'],
      [{ t: 'ret', id: 1, ok: true, v: 'x'.repeat(RPC_LIMITS.message) }, 'too large'],
      [{ t: 'fatal', message: 'boom' }, 'it failed to start: boom'],
      [{ t: 'fatal' }, 'it failed to start: ']
    ]
    for (const [msg, why] of cases) {
      const s = setup()
      s.send(msg)
      expect(s.events.fatal, JSON.stringify(msg).slice(0, 60)).toContain(why)
      s.send({ t: 'ready', provides: [] }) // ignored after the cut
      expect(s.events.ready).toBeNull()
    }
  })
  it('refills the flood budget over time', () => {
    let t = 0
    const s = setup({ limits: { ...RPC_LIMITS, burst: 2, perSecond: 1 }, now: () => t })
    s.send({ t: 'ret', id: 9 }); s.send({ t: 'ret', id: 9 })
    t = 1000
    s.send({ t: 'ret', id: 9 })
    expect(s.events.fatal).toBeNull()
  })
  it('a wall clock stepping back does not drain the budget (and kill the plugin)', () => {
    let t = 100000
    const s = setup({ limits: { ...RPC_LIMITS, burst: 3, perSecond: 40 }, now: () => t })
    s.send({ t: 'ret', id: 9 })
    t -= 5000 // the system clock is corrected backwards
    s.send({ t: 'ret', id: 9 })
    expect(s.events.fatal).toBeNull()
  })
  it('reports ready with the plugin\'s exported names', () => {
    const s = setup()
    s.send({ t: 'ready', provides: ['search', 5, 'view'] })
    expect(s.events.ready).toEqual(['search', 'view'])
    const t = setup()
    t.send({ t: 'ready' })
    expect(t.events.ready).toEqual([])
  })
})

describe('plugin-rpc: calls to the plugin', () => {
  it('resolves and rejects with the plugin\'s answer, ignoring late or unknown answers', async () => {
    const { port, ch, send } = setup()
    const a = ch.request('search', ['q'])
    const b = ch.request('view', [])
    expect(port.sent).toEqual([{ t: 'call', id: 1, m: 'search', a: ['q'] }, { t: 'call', id: 2, m: 'view', a: [] }])
    send({ t: 'ret', id: 1, ok: true, v: [1] })
    send({ t: 'ret', id: 2, ok: false, e: { message: 'broke' } })
    send({ t: 'ret', id: 77, ok: true })
    send({ t: 'ret', id: 'x', ok: true })
    expect(await a).toEqual([1])
    await expect(b).rejects.toThrow('broke')
    const c = ch.request('x')
    send({ t: 'ret', id: 3, ok: false, e: 'junk' })
    await expect(c).rejects.toThrow('failed')
  })
  it('stops a plugin that does not answer in time', async () => {
    const { ch, events } = setup()
    await expect(ch.request('slow', [], 5)).rejects.toThrow('did not answer in time')
    expect(events.fatal).toBe('it did not answer in time')
    expect(ch.closed).toBe(true)
    await expect(ch.request('again')).rejects.toThrow('not running')
  })
  it('rejects waiting requests when closed and drops events that cannot be sent', async () => {
    const { port, ch } = setup()
    const p = ch.request('x')
    ch.notify('library', { a: 1 })
    ch.notify('library', { bad: true })
    expect(port.sent.at(-1)).toEqual({ t: 'event', name: 'library', data: { a: 1 } })
    ch.close('bye')
    ch.close('twice')
    await expect(p).rejects.toThrow('the plugin stopped: bye')
    ch.notify('x', 1)
    expect(port.sent.at(-1).t).toBe('event')
  })
  it('reports a request it could not send', async () => {
    const { ch } = setup()
    await expect(ch.request('x', [{ bad: true }].map(() => ({})), 50).then(() => 0, () => 0)).resolves.toBe(0)
    const s = setup()
    s.port.postMessage = () => { throw new Error('DataCloneError') }
    await expect(s.ch.request('x', [])).rejects.toThrow('could not send to the plugin')
  })
})

describe('plugin-rpc: messages are walked as trees, not graphs', () => {
  // a = [a, a] nested 24 deep: ~400 bytes as a graph, 2^24 values once expanded
  const bomb = (n = 24) => { let a = ['x']; for (let i = 0; i < n; i++) a = [a, a]; return a }
  it('refuses a shared-structure bomb in bounded time', () => {
    expect(sizeOf(bomb())).toBeLessThan(1000) // what the old check measured
    const t0 = performance.now()
    expect(checkMessage({ t: 'call', id: 1, m: 'ui.toast', a: [bomb()] })).toBe('too many values')
    expect(performance.now() - t0).toBeLessThan(500)
  })
  it('stops the plugin that sends one, before any host call runs', async () => {
    let called = 0
    const api = { 'ui.toast': { perm: null, fn: v => { called++; return String(v) } } }
    const { send, events } = setup({ api })
    const t0 = performance.now()
    send({ t: 'call', id: 1, m: 'ui.toast', a: [bomb()] })
    await tick()
    expect(performance.now() - t0).toBeLessThan(500)
    expect(called).toBe(0)
    expect(events.fatal).toBe('it sent a message that is not plain data (too many values)')
  })
  it('accepts plain data and bytes, refuses everything else', () => {
    expect(checkMessage({ a: [1, 'x', null, undefined, true, { b: new Uint8Array(4) }], c: new ArrayBuffer(2), d: Object.create(null) })).toBe(null)
    let deep = 1
    for (let i = 0; i < 70; i++) deep = [deep]
    expect(checkMessage(deep)).toBe('nested too deeply')
    expect(checkMessage(new Map())).toBe('not plain data')
    expect(checkMessage([new Set()])).toBe('not plain data')
    expect(checkMessage(new Date(0))).toBe('not plain data')
    expect(checkMessage(new Uint16Array(2))).toBe('not plain data')
    expect(checkMessage(10n)).toBe('not plain data')
    expect(checkMessage([1, , 3])).toBe('a sparse or decorated list') // eslint-disable-line no-sparse-arrays
    expect(checkMessage(Object.assign([1], { x: 2 }))).toBe('a sparse or decorated list')
    expect(checkMessage('x'.repeat(RPC_LIMITS.message))).toBe('too large')
    expect(checkMessage(['x'.repeat(RPC_LIMITS.message / 2), 'y'.repeat(10)])).toBe('too large')
  })
})
