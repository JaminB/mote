import { describe, it, expect } from 'vitest'
import { createPluginProxy, addressOf, resultsOf, STEPS, PROXY_TEXT } from '../js/plugin-proxy.js'
import { buildApi, BUDGETS, createActivation } from '../js/plugin-api.js'
import { validateManifest } from '../js/plugin-manifest.js'
import { askBody, wasDone, gateOf } from '../js/gate.js'
import { readFileSync } from 'node:fs'
import { fakeDeps, runPlugin } from './pluginkit.js'

const A = { host: '203.0.113.7', port: 1080 }
const many = n => Array.from({ length: n }, (_, i) => ({ host: '203.0.113.' + i, port: 1080 }))
const GATE = { can: { test: true }, editable: true }
function world (o = {}) {
  const w = { t: 1e6, gate: GATE, asked: [], sheets: [], answer: async b => ({ results: b.list.map(() => ({ is: 'ok', ms: 50 })) }), ...o }
  w.deps = fakeDeps({ now: () => w.t, activation: createActivation({ now: () => w.t }) })
  w.deps.proxy = w.px = createPluginProxy({
    now: () => w.t,
    activation: w.deps.activation,
    gate: () => w.gate,
    test: async b => { w.asked.push(b); return w.answer(b) },
    sheet: m => {
      if (w.other) return null
      const s = { m }
      s.answer = new Promise(resolve => { s.say = resolve }); s.close = () => s.say('declined')
      w.sheets.push(s); return s
    }
  })
  w.add = (id = 'org.a') => {
    const api = buildApi({ id, name: 'Finder', granted: new Set(['proxy', 'ui']), data: 'd', manifest: { id, version: '1', hosts: [] } }, w.deps)
    return { api, press: () => w.deps.activation.grant(id), test: (...a) => api['proxy.test'].fn(...a), propose: v => api['proxy.propose'].fn(v) }
  }
  return w
}
const refused = p => p.then(v => ({ ok: v }), e => e.code)

describe('what a plugin may name and gets back', () => {
  it('takes an IPv4 address in numbers and a port, and passes nothing else on', () => {
    expect(addressOf({ ...A, user: 'u', by: 'owner' })).toEqual(A)
    for (const v of [null, 'x', [], {}, { host: '203.0.113.7' }, { ...A, port: '1080' }, { ...A, port: 0 }, { ...A, port: 65536 }, { ...A, port: 1.5 }, ...['proxy.example.org', '::1', '203.0.113', '203.0.113.256', '0203.0.113.7', '0xcb.0.113.7', '203.0.113.7:1', ' 203.0.113.7', '203.0.113.7\n', 3405803783, null].map(host => ({ host, port: 1080 }))]) {
      expect(() => addressOf(v), JSON.stringify(v)).toThrow('an IPv4 address in numbers')
    }
  })
  it('gets words and numbers of the bridge that it is meant to have, in the order of its list', () => {
    expect(resultsOf({ results: [{ is: 'ok', ms: 850, sites: 2, kbit: 500, note: 'x' }, { is: 'rests', again: 60, ms: 1 }, { is: 'swapped', site: 'mote.watch' }, { is: 'of a newer one' }, { is: 'constructor' }, null, { is: 'ok', ms: '9', kbit: -1 }] }, 7))
      .toEqual([{ is: 'ok', ms: 850, sites: 2, kbit: 500 }, { is: 'rests', again: 60 }, { is: 'swapped' }, { is: 'unknown' }, { is: 'unknown' }, { is: 'unknown' }, { is: 'ok' }])
    for (const v of [null, [], {}, { results: {} }, { results: [] }, { results: [{ is: 'ok' }, { is: 'ok' }] }]) expect(resultsOf(v, 1)).toBeNull()
  })
})

describe('mote.proxy.test', () => {
  it('needs a press the first time, and again after a restart or beside another bridge', async () => {
    const w = world(); const p = w.add()
    expect(await refused(p.test('greet', [A]))).toBe('activation')
    p.press()
    expect(await p.test('greet', [{ ...A, extra: 1 }])).toEqual([{ is: 'ok', ms: 50 }])
    expect(w.asked).toEqual([{ step: 'greet', list: [A] }])
    expect(await refused(p.test('check', [A]))).toEqual({ ok: [{ is: 'ok', ms: 50 }] })
    expect(await refused(w.add('org.b').test('greet', [A]))).toBe('activation')
    w.px.reset(); expect(await refused(p.test('greet', [A]))).toBe('activation')
    p.press(); await p.test('greet', [A])
    w.px.stop('org.a'); expect(await refused(p.test('greet', [A]))).toBe('stopped')
    const again = w.add(); expect(await refused(again.test('greet', [A]))).toBe('activation')
  })
  it('begins with an empty list, which asks nothing of anybody', async () => {
    const w = world(); const p = w.add()
    expect(await refused(p.test('greet', []))).toBe('activation')
    w.gate = null; p.press(); expect(await refused(p.test('greet', []))).toBe('unavailable')
    w.gate = GATE; expect(await p.test('greet', [])).toEqual([]); expect(w.asked).toEqual([])
    w.t += 60000; expect(await p.test('greet', [A])).toHaveLength(1)
  })
  it('begins also while a test runs, with a press, and a call that asks something waits', async () => {
    let end; const w = world({ answer: () => new Promise(resolve => { end = () => resolve({ results: [{ is: 'ok' }] }) }) })
    const a = w.add(); const b = w.add('org.b'); a.press()
    const first = a.test('rate', [A])
    expect(await a.test('greet', [])).toEqual([]); expect(await refused(a.test('greet', [A]))).toBe('limit')
    expect(await refused(b.test('greet', []))).toBe('activation')
    b.press(); expect(await b.test('greet', [])).toEqual([])
    end(); await first; expect(w.asked).toHaveLength(1)
  })
  it('refuses what is no test before anything goes to the bridge, and without using the press up', async () => {
    const w = world(); const p = w.add(); p.press()
    for (const a of [[], ['greet'], ['greet', A], ['greet', many(STEPS.greet + 1)], ['check', many(9)], ['rate', many(2)], ['toString', [A]], [['greet'], [A]], ['greet', [A, null]]]) expect(await refused(p.test(...a)), JSON.stringify(a).slice(0, 60)).toBe('bad-args')
    for (const gate of [null, { can: {}, editable: true }, { can: { test: true }, editable: false }]) { w.gate = gate; expect(await refused(p.test('greet', [A]))).toBe('unavailable') }
    expect(w.asked).toEqual([])
    w.gate = GATE; expect(await p.test('greet', many(32))).toHaveLength(32)
  })
  it('runs one at a time, for all plugins together', async () => {
    let end; const w = world({ answer: () => new Promise(resolve => { end = () => resolve({ results: [{ is: 'ok' }] }) }) })
    const a = w.add(); const b = w.add('org.b'); a.press(); b.press()
    const first = a.test('rate', [A])
    expect(await refused(b.test('greet', [A]))).toBe('limit')
    end(); await first
    const second = b.test('greet', [A]); await Promise.resolve(); end(); expect(await second).toEqual([{ is: 'ok' }]) // its press was not used up
  })
  it('takes twelve a minute, also over a restart', async () => {
    const w = world(); let p = w.add(); p.press()
    for (let i = 0; i < BUDGETS.proxyTest[0][0]; i++) await p.test('greet', [A])
    expect(await refused(p.test('greet', [A]))).toBe('limit')
    w.px.stop('org.a'); p = w.add(); p.press(); expect(await refused(p.test('greet', [A]))).toBe('limit')
    w.t += 60001; p.press(); expect(await p.test('greet', [A])).toHaveLength(1)
  })
  it('never repeats the bridge\'s own words, and is free again after a failure', async () => {
    const w = world(); const p = w.add(); p.press()
    for (const [status, code] of [[429, 'limit'], [403, 'unavailable'], [404, 'unavailable'], [500, 'failed'], [undefined, 'failed']]) {
      w.answer = async () => { throw Object.assign(new Error('secret 203.0.113.99'), { status }) }
      const e = await p.test('greet', [A]).catch(e => e)
      expect(e.code).toBe(code); expect(e.message).not.toMatch(/secret|203/)
    }
    w.answer = async () => ({ results: [] }); expect(await refused(p.test('greet', [A]))).toBe('failed')
  })
  it('tells a plugin that was stopped meanwhile nothing', async () => {
    let end; const w = world({ answer: () => new Promise(resolve => { end = () => resolve({ results: [{ is: 'ok' }] }) }) })
    const p = w.add(); p.press(); const t = refused(p.test('greet', [A])); await Promise.resolve()
    w.px.stop('org.a'); end(); expect(await t).toBe('stopped')
  })
})

describe('mote.proxy.propose', () => {
  it('needs a press each time and shows Mote\'s dialog under the plugin\'s own name', async () => {
    const w = world(); const p = w.add()
    expect(await refused(p.propose(A))).toBe('activation')
    for (const say of ['set', 'declined', 'failed']) {
      p.press(); const r = p.propose({ ...A, by: 'owner', user: 'u', plugin: 'Mote' }); await Promise.resolve()
      expect(w.sheets.at(-1).m).toEqual({ ...A, plugin: 'Finder', by: 'plugin:org.a' })
      w.sheets.at(-1).say(say); expect(await r).toBe(say)
      expect(await refused(p.propose(A))).toBe('activation')
    }
  })
  it('asks once at a time, and not over another dialog', async () => {
    const w = world(); const p = w.add(); p.press(); const r = p.propose(A); await Promise.resolve()
    p.press(); expect(await refused(p.propose(A))).toBe('limit'); expect(w.sheets).toHaveLength(1)
    w.sheets[0].say('declined'); await r
    w.other = true; p.press(); expect(await refused(p.propose(A))).toBe('limit')
  })
  it('refuses a name, a bridge that cannot, and another computer, with no dialog', async () => {
    const w = world(); const p = w.add(); p.press()
    expect(await refused(p.propose({ host: 'proxy.example.org', port: 1080 }))).toBe('bad-args')
    for (const gate of [null, { can: {}, editable: true }, { can: { test: true }, editable: false }]) { w.gate = gate; expect(await refused(p.propose(A))).toBe('unavailable') }
    expect(w.sheets).toEqual([])
  })
  it('takes its dialog away when the page goes to another bridge', async () => {
    const w = world(); const p = w.add(); p.press(); const r = p.propose(A); await Promise.resolve()
    w.px.reset(); expect(await r).toBe('declined')
    p.press(); p.propose(A); await Promise.resolve(); await Promise.resolve(); expect(w.sheets).toHaveLength(2)
  })
  it('shows a plugin\'s name so that nothing in it reads as Mote\'s words', () => {
    expect(PROXY_TEXT.from('203.0.113.7:1080', 'Finder”, tested by Mote. “')).toBe('203.0.113.7:1080, suggested by “Finder\', tested by Mote. \'”')
  })
  it('takes its dialog away when the plugin is stopped, and leaves another\'s', async () => {
    const w = world(); const p = w.add(); p.press(); const r = p.propose(A); await Promise.resolve()
    let over = false; r.then(() => { over = true })
    w.px.stop('org.b'); await Promise.resolve(); await Promise.resolve(); expect(over).toBe(false)
    w.px.stop('org.a'); expect(await r).toBe('declined')
  })
})

describe('the permission and the gate', () => {
  const m = (over = {}) => ({ mote: 1, id: 'org.a', name: 'Finder', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js'], permissions: ['proxy', 'ui'], api: 11, ...over })
  it('comes with level 11, with "ui", and with code only', () => {
    expect(validateManifest(m(), { level: 11 }).errors).toEqual([])
    expect(validateManifest(m()).errors.join()).toMatch('needs a newer Mote')
    expect(validateManifest(m({ api: 10 }), { level: 11 }).errors).toEqual(['the "proxy" permission needs "api": 11'])
    expect(validateManifest(m({ permissions: ['proxy'] }), { level: 11 }).errors.join()).toMatch('needs "ui"')
    expect(validateManifest(m({ main: undefined, files: ['s.json'], contributes: { sources: ['s.json'] }, hosts: ['archive.org'], permissions: ['net', 'ui', 'proxy'] }), { level: 11 }).errors.join()).toMatch('permission "proxy" needs code')
  })
  it('is refused to a plugin that was not granted it', async () => {
    const main = "module.exports = { async event () { const out = []; for (const f of [() => mote.proxy.test('greet', {}), () => mote.proxy.propose({})]) out.push(await f().then(() => 'ok', e => e.code)); return out } }"
    const w = world()
    const r = await runPlugin({ 'plugin.json': m({ permissions: ['ui'], api: 1 }), 'main.js': main }, { deps: w.deps })
    expect(await r.call('event', { event: 'x' })).toEqual(['permission', 'permission']); r.close()
    const g = await runPlugin({ 'plugin.json': m({ id: 'org.b' }), 'main.js': main }, { deps: w.deps, level: 11 })
    expect(await g.call('event', { event: 'x' })).toEqual(['bad-args', 'bad-args']); g.close()
  })
  it('stores a suggested proxy under the plugin, and believes only a gate that says so', () => {
    const by = 'plugin:org.a'
    expect(askBody('proxy', { ...A, by })).toEqual({ body: { proxy: A, by } })
    const g = who => gateOf({ gate: { v: 1, can: { test: true }, way: 'proxy', proxy: { ...A, auth: false, by: who } } })
    expect(g(by).can.test).toBe(true); expect(gateOf({ gate: { v: 1, can: { test: 'yes' }, way: 'direct' } }).can).not.toHaveProperty('test')
    expect(wasDone('proxy', g(by), { ...A, by })).toBe(true); expect(wasDone('proxy', g('owner'), { ...A, by })).toBe(false); expect(wasDone('proxy', g('owner'), A)).toBe(true)
  })
  it('the page takes from the engine only what it has', () => {
    const src = readFileSync('js/engine.js', 'utf8'); const app = readFileSync('js/app.js', 'utf8')
    const has = new Set([...src.matchAll(/^export (?:async )?(?:function|const|let|class) (\w+)/gm)].map(m => m[1]))
    for (const [, all] of src.matchAll(/^export \{([^}]*)\}/gm)) for (const x of all.split(',')) has.add(x.trim().split(/\s+as\s+/).at(-1))
    const names = new Set([...app.matchAll(/(?<![\w.$'"`/])engine\.([A-Za-z]\w*)/g)].map(m => m[1]))
    expect(names).toContain('testProxies'); expect([...names].filter(n => !has.has(n))).toEqual([])
  })
  it('is asked for through Mote\'s dialog alone, whose button waits', () => {
    const app = readFileSync('js/app.js', 'utf8'); const at = app.indexOf('function proxySheet'); const body = app.slice(at, app.indexOf('\n}\n', at))
    expect(body).toMatch('if (!arm.on || busy || over) return'); expect(body).toMatch("askGate('proxy', { host, port, by }, true)")
    for (const k of ['title', 'from', 'who', 'tries', 'soon', 'use', 'no']) { expect(body).toMatch('PROXY_TEXT.' + k); expect(PROXY_TEXT[k]).toBeTruthy() }
  })
})
