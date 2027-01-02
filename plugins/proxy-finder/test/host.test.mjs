// The plugin in Mote's real host with a scripted bridge: no list and no proxy is ever asked.
import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readPluginDir, runPlugin, fakeDeps } from '../../../test/pluginkit.js'
import { createPluginProxy } from '../../../js/plugin-proxy.js'
import { createActivation } from '../../../js/plugin-api.js'

const DIR = fileURLToPath(new URL('..', import.meta.url))
const FILES = readPluginDir(DIR)
const MIN = 60000
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1e12 }) })
afterEach(() => { vi.useRealTimers() })
// What one step sets off is answered within 20 turns of the event loop; 40 leaves room.
const turn = async () => { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)) }
/** Lets time go by in small steps, so that what waits for an answer goes on in between. */
const pass = async ms => { for (let t = 0; t < ms; t += 5000) { vi.advanceTimersByTime(Math.min(5000, ms - t)); await turn() } }

/** The number of minutes in "... about N minutes" or "N minutes ago". A step more or less of the clock above is no matter. */
const minutes = t => +/(?:about (\d+) minute|(\d+) minutes? ago)/.exec(t)?.slice(1).find(Boolean)
const near = (t, n) => { expect(minutes(t), t).toBeGreaterThanOrEqual(n - 1); expect(minutes(t), t).toBeLessThanOrEqual(n + 1) }

const SITES = { 'raw.githubusercontent.com/monosans': 'monosans', 'api.proxyscrape.com': 'proxyscrape', 'raw.githubusercontent.com/iplocate': 'iplocate', 'raw.githubusercontent.com/proxifly': 'proxifly' }
async function world ({ says = () => ({ is: 'no-answer' }), gate = { can: { test: true }, editable: true }, answer = 'set', lists = true, kept = new Map() } = {}) {
  const w = { calls: [], read: [], asked: [], says, gate, lists, slow: 0, offline: false }
  const activation = createActivation({ now: () => Date.now() })
  const deps = fakeDeps({ activation, now: () => Date.now() })
  // what the plugin kept, for a second world as after a reload
  deps.store = { kv: () => ({ get: async k => kept.has(k) ? JSON.parse(kept.get(k)) : null, set: async (k, v) => { kept.set(k, JSON.stringify(v)) } }) }
  deps.net.fetch = async url => {
    const id = Object.entries(SITES).find(([k]) => String(url).includes(k))[1]
    w.read.push(id)
    if (w.offline) throw new TypeError('Failed to fetch')
    const gone = w.lists !== true && !w.lists.includes(id)
    const r = new Response(gone ? 'no' : readFileSync(DIR + '/fixtures/' + id + '.txt', 'utf8'), { status: gone ? 403 : 200, headers: { 'content-type': 'text/plain' } })
    Object.defineProperty(r, 'url', { value: String(url) })
    return r
  }
  deps.proxy = createPluginProxy({
    now: () => Date.now(),
    activation,
    gate: () => w.gate,
    test: async b => { w.calls.push(b); if (w.slow) await new Promise(resolve => { setTimeout(resolve, w.slow) }); return { results: b.list.map(a => w.says(b.step, a.host, a.port)) } },
    sheet: m => { w.asked.push(m); return { answer: Promise.resolve(answer), close () {} } }
  })
  const r = await runPlugin(FILES, { deps })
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
  expect(t).toContain(ONE + ':1081'); expect(t).toContain('passed once; tried again in about'); expect(t).not.toContain('use this')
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

test('a press while it tests by itself goes before that test, and never says that the bridge did not answer', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(MIN)
  w.slow = 50000; const n = w.calls.length
  for (let i = 0; i < 200 && w.calls.length === n; i++) await pass(5000)
  expect(w.calls.slice(n).map(c => c.step)).toEqual(['check']) // still running
  await w.press('find'); expect(await w.text()).toContain('Waiting for the end of a test')
  w.slow = 0; await pass(2 * MIN)
  expect(w.calls[n + 1].step).toBe('greet'); expect(w.calls[n + 1].list[0]).toEqual({ host: ONE, port: 1081 })
  const t = await w.text(); expect(t).toContain('Done. 1 proxy passed.'); expect(t).toContain('use this'); expect(t).not.toContain('did not answer'); w.close()
})

test('of its own test only the call that runs is waited for', async () => {
  const w = await world({ says: (step, host) => one(step, host.startsWith('203.0.113.') ? ONE : host) })
  await w.press('find'); for (let i = 0; i < 60 && !(await w.text()).includes('Done.'); i++) await pass(MIN)
  w.slow = 20000; const n = w.calls.length
  for (let i = 0; i < 200 && w.calls.length === n; i++) await pass(5000)
  expect(w.calls[n]).toMatchObject({ step: 'check' }); expect(w.calls[n].list).toHaveLength(8) // the first of several
  await w.press('find'); await pass(25000)
  expect(w.calls.slice(n).map(c => c.step)).toEqual(['check', 'greet']); w.close()
})

test('a stop while it waits asks no list', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(61 * MIN); w.slow = 50000; const n = w.calls.length
  for (let i = 0; i < 200 && w.calls.length === n; i++) await pass(5000)
  await w.press('find'); expect(await w.text()).toContain('Waiting for the end of a test'); await w.press('stop'); await pass(MIN)
  expect(w.read).toHaveLength(4); expect(await w.text()).toContain('Stopped.'); w.close()
})

test('after the clock was set back nothing waits for the old time', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(MIN); const n = w.calls.length
  vi.setSystemTime(Date.now() - 5 * 60 * MIN); await pass(2 * MIN)
  expect(w.calls.length).toBeGreaterThan(n); expect(await w.text()).toContain('last passed')
  await w.press('find'); await pass(MIN); expect(w.read).toHaveLength(8); w.close()
})

test('words that name a time count down and go', async () => {
  const w = await world(); await w.press('find'); await pass(MIN)
  let t = await w.text(); expect(t).toContain('Nobody answered'); near(t, 9); await pass(5 * MIN)
  near(await w.text(), 4); await pass(6 * MIN)
  t = await w.text(); expect(t).not.toContain('Try again'); expect(t).not.toContain('Nobody answered'); w.close()
  const no = await world({ says: one }); await no.press('find'); await pass(MIN); no.says = () => ({ is: 'not-now' }); await no.press('find'); await pass(MIN)
  expect(await no.text()).toContain('this computer has no connection'); no.says = one; await pass(12 * MIN)
  expect(await no.text()).not.toContain('this computer has no connection'); no.close()
})

test('each list is asked once an hour at most, also one that refused, and also after a reload', async () => {
  const kept = new Map()
  const w = await world({ says: one, lists: ['monosans'], kept })
  for (let i = 0; i < 3; i++) { await w.press('find'); await pass(MIN) }
  expect(w.read).toEqual(['monosans', 'proxyscrape', 'iplocate', 'proxifly'])
  expect(await w.text()).toContain('Not read this time: ProxyScrape'); w.close()
  const again = await world({ says: one, kept })
  await again.press('find'); await pass(MIN)
  expect(again.read).toEqual([]); expect(await again.text()).toContain('Not read this time: ProxyScrape')
  await pass(58 * MIN); await again.press('find'); await pass(MIN)
  expect(again.read).toEqual(['monosans', 'proxyscrape', 'iplocate', 'proxifly']); expect(await again.text()).not.toContain('Not read'); again.close()
  const none = await world({ lists: [] }); await none.press('find'); await pass(20 * MIN); await none.press('find'); await pass(MIN)
  expect(none.read).toHaveLength(4); near(await none.text(), 39); none.close()
})

test('a list that gave no answer at all was not read: a minute later a press asks it again', async () => {
  const kept = new Map()
  const w = await world({ says: one, kept }); w.offline = true
  await w.press('find'); await pass(5000)
  expect(w.read).toHaveLength(4); expect(await w.text()).toContain('None of the lists answered'); expect(await w.text()).toContain('Try again in about 1 minute.')
  await w.press('find'); await pass(5000); expect(w.read).toHaveLength(4) // not at once
  w.close(); await pass(MIN)
  const on = await world({ says: one, kept, lists: ['monosans'] }) // also after a reload
  await on.press('find'); await pass(MIN); expect(on.read).toHaveLength(4); expect(await on.text()).toContain('1 passed')
  await pass(5 * MIN); await on.press('find'); await pass(MIN); expect(on.read).toHaveLength(4) // a refusal is an answer
  // offline an hour later: what was read stays, and only then the minute counts again
  await pass(60 * MIN); on.offline = true; await on.press('find'); await pass(MIN); expect(on.read).toHaveLength(8)
  expect(await on.text()).toContain('Not read this time: monosans'); expect(await on.text()).toMatch(/[1-9]\d* tried already/)
  on.offline = false; await pass(MIN); await on.press('find'); await pass(MIN); expect(on.read).toHaveLength(12); on.close()
})

test('while this computer is offline nothing is lost, and nothing waits a day', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(12 * MIN); expect(await w.text()).toContain('use this')
  w.says = () => ({ is: 'no-answer' })
  await pass(25 * MIN); let t = await w.text(); expect(t).toContain(ONE); expect(t).toContain('did not answer the last time'); expect(t).not.toContain('use this')
  await w.press('find'); await pass(MIN); expect(await w.text()).toContain('Nobody answered at all') // only the found one was left to try
  w.says = one; await pass(12 * MIN)
  t = await w.text(); expect(t).toContain('use this'); expect(t).toMatch(/answered (\d) of \1 tests/); w.close()
  const fresh = await world(); await fresh.press('find'); await pass(MIN)
  expect(await fresh.text()).toContain('Nobody answered at all'); const n = fresh.calls.length
  await fresh.press('find'); await pass(MIN); expect(fresh.calls).toHaveLength(n); near(await fresh.text(), 8)
  fresh.says = one; await pass(11 * MIN); await fresh.press('find'); await pass(MIN); expect(await fresh.text()).toContain('1 passed'); fresh.close()
})

test('only what was really tried counts as tried', async () => {
  for (const [is, words] of [['held', 'No proxy can be tried now'], ['not-now', 'No proxy can be tried now'], ['not-allowed', 'None found this time']]) {
    const w = await world({ says: () => ({ is }) }); await w.press('find'); await pass(MIN)
    const t = await w.text(); expect(t, is).not.toMatch(/[1-9]\d* tried"/); expect(t, is).toContain(words); w.close()
  }
})

test('after a reload it promises no test before a press, and says how old a pass is', async () => {
  const kept = new Map()
  const w = await world({ says: one, kept }); await w.press('find'); await pass(MIN); w.close()
  const r = await world({ says: one, kept }); await pass(30 * MIN)
  expect(r.calls).toEqual([]); let t = await r.text()
  expect(t).toContain('passed once; press find proxies to try it again'); near(t, 31); expect(t).not.toContain('tried again in about')
  await r.press('find'); await pass(MIN); expect(await r.text()).toContain('use this'); r.close()
  vi.advanceTimersByTime(26 * 60 * MIN); await turn() // every instance is closed, so nothing goes on in between: one jump, not 18,720 steps
  const old = await world({ says: one, kept }); t = await old.text()
  expect(t).toContain('last passed 26 hours ago'); expect(t).toContain('press find proxies to try it again first'); expect(t).not.toContain('use this')
  await old.press('find'); await pass(MIN); expect(await old.text()).toContain('use this'); old.close()
})

test('a second press the same day says so in plain words, and asks no list twice in an hour', async () => {
  const w = await world({ says: (step, host) => ({ is: host === ONE ? 'needs-login' : 'no-answer' }) })
  await w.press('find'); await pass(MIN)
  expect(await w.text()).toContain('None found this time')
  const n = w.calls.length
  await w.press('find'); await pass(MIN)
  expect(w.calls).toHaveLength(n); expect(w.read).toHaveLength(4)
  const t = await w.text(); expect(t).toContain('tried already. Try again in about'); expect(t).toContain('70 tried already')
  w.close()
})

test('when the bridge rests an address it counts as tried already and as nothing worse', async () => {
  const w = await world({ says: () => ({ is: 'rests', again: 3600 }) })
  await w.press('find'); await pass(MIN)
  const t = await w.text(); expect(t).toContain('0 tried'); expect(t).toContain('70 tried already'); w.close()
})

test('a gate that is held ends the round, and what it cut short is no miss', async () => {
  const w = await world({ says: one })
  await w.press('find'); await pass(12 * MIN)
  w.says = () => ({ is: 'held' }); const n = w.calls.length
  await pass(35 * MIN)
  expect(w.calls.length - n).toBeLessThanOrEqual(4) // it does not go on asking every minute
  const t = await w.text(); expect(t).toContain('torrents are stopped, wait for your choice'); expect(t).toContain('answered 2 of 2 tests'); expect(t).toContain('use this')
  w.says = one; await pass(15 * MIN); expect(await w.text()).not.toContain('No proxy can be tried now') // the hold is over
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
  const w = await world({ says: () => { if (++n === 33) throw Object.assign(new Error(), { status: 429 }); return { is: 'needs-login' } } })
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
