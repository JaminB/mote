// The plugin in Mote's real host with a scripted bridge: no list and no proxy is ever asked.
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readPluginDir, runPlugin, fakeDeps } from '../../../test/pluginkit.js'
import { createPluginProxy } from '../../../js/plugin-proxy.js'
import { createActivation } from '../../../js/plugin-api.js'

const DIR = fileURLToPath(new URL('..', import.meta.url))
const MIN = 60000
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1e12 }) })
afterEach(() => { vi.useRealTimers() })
const turn = async () => { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)) }
/** Lets time go by in small steps, so that what waits for an answer goes on in between. */
const pass = async ms => { for (let t = 0; t < ms; t += 5000) { vi.advanceTimersByTime(Math.min(5000, ms - t)); await turn() } }

const SITES = { 'raw.githubusercontent.com/monosans': 'monosans', 'api.proxyscrape.com': 'proxyscrape', 'raw.githubusercontent.com/iplocate': 'iplocate', 'raw.githubusercontent.com/proxifly': 'proxifly' }
async function world ({ says = () => ({ is: 'no-answer' }), gate = { can: { test: true }, editable: true }, answer = 'set', lists = true } = {}) {
  const w = { calls: [], read: [], asked: [], says, gate, lists }
  const activation = createActivation({ now: () => Date.now() })
  const deps = fakeDeps({ activation, now: () => Date.now() })
  deps.net.fetch = async url => {
    const id = Object.entries(SITES).find(([k]) => String(url).includes(k))[1]
    w.read.push(id)
    if (w.lists !== true && !w.lists.includes(id)) throw new Error('gone')
    const r = new Response(readFileSync(DIR + '/fixtures/' + id + '.txt', 'utf8'), { headers: { 'content-type': 'text/plain' } })
    Object.defineProperty(r, 'url', { value: String(url) })
    return r
  }
  deps.proxy = createPluginProxy({
    now: () => Date.now(),
    activation,
    gate: () => w.gate,
    test: async b => { w.calls.push(b); return { results: b.list.map(a => w.says(b.step, a.host, a.port)) } },
    sheet: m => { w.asked.push(m); return { answer: Promise.resolve(answer), close () {} } }
  })
  const r = await runPlugin(readPluginDir(DIR), { deps, level: 11 })
  w.text = async (path = '') => JSON.stringify(await r.call('view', { tab: 'find', path }))
  w.press = async (event, value) => { await r.call('event', { tab: 'find', path: '', event, value }); await turn() }
  w.close = () => r.close()
  await w.text()
  return w
}
const ONE = '203.0.113.1'; const BAD = '203.0.113.4'
const one = (step, host) => host === ONE ? { greet: { is: 'ok', ms: 100 }, check: { is: 'ok', ms: 350, sites: 2 }, rate: { is: 'ok', ms: 400, kbit: 1500 } }[step]
  : host === BAD ? { is: step === 'greet' ? 'ok' : 'swapped', ms: 5 } : { is: 'no-answer' }

test('nothing is asked before the press, and one round finds what is there', async () => {
  const w = await world({ says: one })
  await pass(20 * MIN)
  expect([w.read, w.calls]).toEqual([[], []])
  await w.press('find'); await pass(MIN)
  expect(w.read).toEqual(['monosans', 'proxyscrape', 'iplocate', 'proxifly'])
  const t = await w.text()
  expect(t).toContain('70 tried'); expect(t).toContain('2 answered'); expect(t).toContain('1 caught tampering'); expect(t).toContain('1 passed'); expect(t).toContain('0 to choose from')
  expect(t).toContain(ONE + ':1081'); expect(t).toContain('passed once; tried again in about 9 minutes'); expect(t).not.toContain('use this')
  expect(t).toContain('Not caught tampering. A test cannot see'); expect(t).not.toContain(BAD)
  for (const c of w.calls) expect(c.list.length).toBeLessThanOrEqual({ greet: 32, check: 8, rate: 1 }[c.step])
  w.close()
})

test('ten minutes later it is offered, by itself, and used only through Mote\'s question', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(MIN); const before = w.calls.length
  await pass(11 * MIN)
  expect(w.calls.slice(before).map(c => [c.step, c.list.map(a => a.host).join()])).toEqual([['check', ONE]])
  const t = await w.text(); expect(t).toContain('use this'); expect(t).toContain('"meta":["slow"]'); expect(w.asked).toEqual([])
  await w.press('use', ONE)
  expect(w.asked).toEqual([{ host: ONE, port: 1081, plugin: 'Proxy Finder', by: 'plugin:io.github.jaminb.proxy-finder' }])
  expect(await w.text()).toContain('Mote uses that proxy now')
  await w.press('use', '203.0.113.99'); expect(w.asked).toHaveLength(1)
  w.close()
})

test('a second press the same day says so in plain words, and asks no list twice in an hour', async () => {
  const w = await world()
  await w.press('find'); await pass(MIN)
  expect(await w.text()).toContain('None found this time')
  const n = w.calls.length
  await w.press('find'); await pass(MIN)
  expect(w.calls).toHaveLength(n); expect(w.read).toHaveLength(4)
  const t = await w.text(); expect(t).toContain('tried today already. The lists change'); expect(t).toContain('70 tried today already')
  w.close()
})

test('when the bridge rests an address it counts as tried today and as nothing worse', async () => {
  const w = await world({ says: () => ({ is: 'rests', again: 3600 }) })
  await w.press('find'); await pass(MIN)
  const t = await w.text(); expect(t).toContain('0 tried'); expect(t).toContain('70 tried today already'); w.close()
})

test('a gate that is held ends the round, and what it cut short is no miss', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(12 * MIN)
  w.says = () => ({ is: 'held' }); const n = w.calls.length
  await pass(35 * MIN)
  expect(w.calls.length - n).toBeLessThanOrEqual(4) // it does not go on asking every minute
  const t = await w.text(); expect(t).toContain('torrents are stopped, or go through a VPN or a proxy'); expect(t).toContain('answered 2 of 2 tests'); expect(t).toContain('use this')
  w.close()
})

test('a bridge that was started again wants a greeting first, and gets it', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(MIN); const before = w.calls.length
  let greeted = false
  w.says = (step, host) => { if (step === 'greet') greeted = true; return greeted ? one(step, host) : { is: 'greet-first' } }
  await pass(11 * MIN)
  expect(w.calls.slice(before).map(c => [c.step, c.list.length])).toEqual([['check', 1], ['greet', 1], ['check', 1]])
  expect(await w.text()).toContain('answered 2 of 2 tests'); w.close()
})

test('without a bridge that can, no list is read', async () => {
  const w = await world({ gate: { can: {}, editable: true } })
  await w.press('find'); await pass(MIN)
  expect([w.read, w.calls]).toEqual([[], []]); expect(await w.text()).toContain('This needs Mote’s bridge'); w.close()
})

test('a list that cannot be read is named, and the others do', async () => {
  const w = await world({ says: one, lists: ['monosans'] })
  await w.press('find'); await pass(MIN)
  const t = await w.text(); expect(t).toContain('Not read this time: ProxyScrape, iplocate/free-proxy-list, proxifly/free-proxy-list.'); expect(t).toContain('40 tried'); w.close()
  const none = await world({ lists: [] }); await none.press('find'); await pass(MIN)
  expect(await none.text()).toContain('The lists could not be read'); expect(none.calls).toEqual([]); none.close()
})

test('stop ends it, and "too many" is waited out', async () => {
  let n = 0
  const w = await world({ says: () => { if (++n === 33) throw Object.assign(new Error(), { status: 429 }); return { is: 'no-answer' } } })
  await w.press('find'); expect(await w.text()).toContain('"label":"stop"')
  await pass(3000); expect(w.calls).toHaveLength(2)
  await w.press('stop'); await pass(MIN)
  expect(w.calls).toHaveLength(2); expect(await w.text()).toContain('Stopped.')
  await w.press('find'); await pass(MIN); expect(await w.text()).toContain('None found this time'); w.close()
})

test('the other screen', async () => {
  const w = await world(); expect(await w.text('method')).toContain('how these are chosen')
  await w.press('find'); await pass(MIN); expect(await w.text('method')).toContain('On the lists read last: 2.'); w.close()
})
