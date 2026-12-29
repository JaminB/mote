import { test, expect } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const M = require('../method.json')
const { parse, merge } = require('../lib/lists.js')
const book = require('../lib/book.js')
const page = require('../lib/page.js')
const MIN = 60000; const HOUR = 60 * MIN; const DAY = 24 * HOUR
const T = 1e12
const at = (n, port = 1080) => ({ host: '203.0.113.' + n, port })
const fixture = id => readFileSync(new URL(`../fixtures/${id}.txt`, import.meta.url), 'utf8')
const all = () => merge(Object.fromEntries(M.sources.map(s => [s.id, parse(fixture(s.id), 1024).list])), M.sources)
const OK = { is: 'ok', ms: 300, sites: 2 }
const less = (over, m = M) => ({ ...m, ...over })
/** A proxy that passed `n` times, 10 minutes apart, with that speed. */
function good (b, n = 2, kbit = 1000, a = at(1), m = M) {
  for (let i = 0; i < n; i++) book.told(b, m, 'check', a, OK, T + i * 10 * MIN)
  book.told(b, m, 'rate', a, { is: 'ok', ms: 1, kbit }, T + n * 10 * MIN)
  return b.found[a.host]
}

test('a list is read line by line, and what is no address is left out', () => {
  expect(parse('203.0.113.1:1080\r\nsocks5://203.0.113.2:4145\n\n# note\nhttp://203.0.113.3:1080\n203.0.113.4:80\n203.0.113.256:1080\n203.0.113:1080\n203.0.113.5:99999\nproxy.example.org:1080\n[::1]:1080\n203.0.113.6:1080 fast\nuser:pw@203.0.113.7:1080\n01.0.113.7:1080', 1024))
    .toEqual({ list: [{ host: '203.0.113.1', port: 1080 }, { host: '203.0.113.2', port: 4145 }], low: ['203.0.113.4:80'] })
  expect(parse('203.0.113.4:80', 80).list).toHaveLength(1)
  for (const s of M.sources) expect(parse(fixture(s.id), 1024).list.length, s.id).toBeGreaterThan(4)
})

test('the lists together: one port for each address, how many name it, and only two of them give any', () => {
  const m = all()
  expect(m.get('203.0.113.1')).toMatchObject({ on: 2, candidate: true })
  expect(m.get('203.0.113.6')).toMatchObject({ on: 2, candidate: true })
  expect(m.get('203.0.113.20')).toMatchObject({ on: 1, candidate: true })
  expect(m.get('192.0.2.1')).toMatchObject({ candidate: false })
  const two = merge({ a: [at(1, 1081), at(1, 1080)], b: [at(1, 1080)] }, [{ id: 'a', gives: 'candidates' }, { id: 'b', gives: 'confirms' }])
  expect([...two.values()]).toEqual([{ ...at(1, 1080), candidate: true, on: 2 }]) // the port that more lists name
})

test('a round takes those that passed, then those on two lists, then others; never what rests, was caught, or only confirms', () => {
  const b = book.open(null, M, T)
  good(b, 1, 1000, at(30))
  b.rests['203.0.113.2'] = T + HOUR; b.rests['192.0.2.1'] = T + MIN; b.caught['203.0.113.3'] = T + HOUR
  const { list, resting, until } = book.choose(b, M, all(), T, () => 0.5)
  expect(list[0]).toEqual({ host: '203.0.113.30', port: 1080 })
  expect(resting).toBe(1); expect(until).toBe(T + HOUR)
  const hosts = list.map(a => a.host)
  for (const no of ['203.0.113.2', '203.0.113.3', '192.0.2.1', '192.0.2.9']) expect(hosts).not.toContain(no)
  expect(new Set(hosts).size).toBe(hosts.length)
  expect(hosts.slice(1, 13).sort()).toEqual(['203.0.113.1', '203.0.113.4', '203.0.113.5', ...[6, 7, 8, 9, 10].map(n => '203.0.113.' + n), ...[1, 2, 3, 4].map(n => '198.51.100.' + n)].sort())
  expect(book.choose(b, less({ round: { size: 7, onLists: 2 } }), all(), T).list).toHaveLength(7)
})

test('offered after two passes ten minutes apart and enough speed, and not before', () => {
  const b = book.open(null, M, T)
  expect(book.told(b, M, 'greet', at(1), { is: 'ok', ms: 9 }, T)).toBe('on')
  expect(b.found).toEqual({})
  expect(book.told(b, M, 'check', at(1), OK, T)).toBe('pass')
  expect(book.told(b, M, 'rate', at(1), { is: 'ok', ms: 9, kbit: 1000 }, T)).toBe('pass')
  const p = b.found['203.0.113.1']
  expect(book.offered(p, M, T + 10 * MIN)).toBe(false)
  book.told(b, M, 'check', at(1), OK, T + 9 * MIN); expect(p.passes).toBe(1); expect(book.offered(p, M, T + 10 * MIN)).toBe(false)
  book.told(b, M, 'check', at(1), OK, T + 10 * MIN); expect(book.offered(p, M, T + 10 * MIN)).toBe(true)
  p.kbit = 250; expect(book.offered(p, M, T + 10 * MIN)).toBe(false)
  p.kbit = null; expect(book.offered(p, M, T + 10 * MIN)).toBe(false); expect(book.offered(p, less({ steps: ['greet', 'check'] }), T + 10 * MIN)).toBe(true)
  p.kbit = 1000; expect(book.offered(p, M, T + 10 * MIN + DAY)).toBe(true); expect(book.offered(p, M, T + 11 * MIN + DAY)).toBe(false)
  p.kbit = 1000; expect(book.offered(p, less({ offer: { ...M.offer, passes: 3 } }), T + 10 * MIN)).toBe(false)
  book.told(b, M, 'check', at(1), { is: 'no-route' }, T + 20 * MIN); expect(book.offered(p, M, T + 10 * MIN)).toBe(false) // not while it does not answer
})

test('one site of the two is no pass, and a miss for one that passed before', () => {
  const b = book.open(null, M, T)
  expect(book.told(b, M, 'check', at(1), { ...OK, sites: 1 }, T)).toBe('miss'); expect(b.found).toEqual({}); expect(b.rests['203.0.113.1']).toBe(T + DAY)
  const p = good(b, 2, 1000, at(2))
  expect(book.told(b, M, 'check', at(2), { ...OK, sites: 1 }, T + 30 * MIN)).toBe('miss'); expect(p).toMatchObject({ tests: [true, true, false], misses: 1 }); expect(book.offered(p, M, T + 30 * MIN)).toBe(false)
  expect(book.told(b, less({ check: { sites: 1 } }), 'check', at(3), { ...OK, sites: 1 }, T)).toBe('pass')
})

test('two misses in a row drop a proxy; a gate that is held, or a rest, is no miss', () => {
  const b = book.open(null, M, T); const p = good(b)
  for (const is of ['held', 'not-now', 'busy', 'rests', 'unknown']) expect(book.told(b, M, 'check', at(1), { is, again: 60 }, T + HOUR), is).toBeNull()
  const last = p.last; expect(book.told(b, M, 'check', at(1), { is: 'greet-first' }, T + 2 * HOUR)).toBe('greet'); expect(p.last).toBe(last) // still due
  expect(p.misses).toBe(0); expect(p.tests).toEqual([true, true])
  book.told(b, M, 'check', at(1), { is: 'no-answer' }, T + HOUR); expect(p.misses).toBe(1)
  book.told(b, M, 'check', at(1), OK, T + HOUR + 10 * MIN); expect(p.misses).toBe(0)
  book.told(b, M, 'check', at(1), { is: 'no-route' }, T + 2 * HOUR); book.told(b, M, 'check', at(1), { is: 'no-answer' }, T + 3 * HOUR)
  expect(b.found).toEqual({}); expect(b.rests['203.0.113.1']).toBe(T + 27 * HOUR)
})

test('a call in which nobody answers is no word about anybody in it', () => {
  const b = book.open(null, M, T); const p = good(b); const mute = t => book.told(b, M, 'check', at(1), { is: 'no-answer' }, t, true)
  for (let i = 1; i < 6; i++) expect(mute(T + i * HOUR)).toBeNull()
  expect(p).toMatchObject({ misses: 0, tests: [true, true] }); expect(book.offered(p, M, T + 5 * HOUR)).toBe(false); expect(book.dueCheck(b, M, T + 6 * HOUR)).toEqual([p])
  expect(book.told(b, M, 'greet', at(2), { is: 'no-answer' }, T, true)).toBeNull(); expect(b.rests['203.0.113.2']).toBe(T + 10 * MIN)
  book.told(b, M, 'check', at(1), OK, T + 6 * HOUR); expect(book.offered(p, M, T + 6 * HOUR)).toBe(true)
  // also right after somebody answered: new addresses rest minutes, not a day
  book.heard(b, [OK], T); book.told(b, M, 'greet', at(3), { is: 'no-answer' }, T + 1, true); expect(b.rests['203.0.113.3']).toBe(T + 1 + 10 * MIN)
  book.told(b, M, 'greet', at(4), { is: 'no-answer' }, T + 1); expect(b.rests['203.0.113.4']).toBe(T + 1 + DAY)
  // it alone is silent, and others answered since: gone the second time
  expect(mute(T + 7 * HOUR)).toBeNull(); book.heard(b, [{ is: 'no-answer' }, { is: 'not-socks5' }], T + 8 * HOUR)
  expect(mute(T + 9 * HOUR)).toBe('miss'); expect(mute(T + 10 * HOUR)).toBeNull(); expect(b.found).not.toEqual({})
  book.heard(b, [{ is: 'ok' }], T + 11 * HOUR); expect(mute(T + 11 * HOUR)).toBe('miss'); expect(b.found).toEqual({})
  for (const is of ['no-answer', 'rests', 'held', 'not-now', 'not-allowed', 'busy', 'greet-first']) { book.heard(b, [{ is }], T + DAY); expect(b.heard, is).toBe(T + 11 * HOUR) }
})

test('one that was caught is gone for thirty days, whatever it did before', () => {
  for (const [step, is] of [['check', 'swapped'], ['rate', 'changed']]) {
    const b = book.open(null, M, T); good(b)
    expect(book.told(b, M, step, at(1), { is }, T + HOUR)).toBe('caught')
    expect(b.found).toEqual({}); expect(b.caught['203.0.113.1']).toBe(T + HOUR + 30 * DAY)
    expect(book.open(JSON.parse(JSON.stringify(b)), M, T + 29 * DAY).caught).toHaveProperty(['203.0.113.1'])
    expect(book.open(b, M, T + 31 * DAY).caught).toEqual({})
  }
})

test('what is due: a check after ten minutes, the speed after an hour, and what was asked is not due again at once', () => {
  const b = book.open(null, M, T); const p = good(b)
  expect(book.dueCheck(b, M, p.last + 9 * MIN)).toEqual([]); expect(book.dueCheck(b, M, p.last + 10 * MIN)).toEqual([p])
  expect(book.dueRate(b, M, p.rated + 59 * MIN)).toEqual([]); expect(book.dueRate(b, M, p.rated + HOUR)).toEqual([p])
  book.told(b, M, 'rate', at(1), { is: 'short' }, T + 2 * HOUR); expect(p.kbit).toBe(0); expect(book.dueRate(b, M, T + 2 * HOUR)).toEqual([])
  book.told(b, M, 'check', at(1), { is: 'rests', again: 5 }, T + 2 * HOUR); expect(book.dueCheck(b, M, T + 2 * HOUR)).toEqual([])
})

test('after the clock was set back a time ahead of now counts as none', () => {
  const b = book.open(null, M, T); const p = good(b); const now = T - DAY
  book.settle(b, now); expect(p).toMatchObject({ first: now, counted: 0, last: 0, good: 0, rated: 0 }); expect(b.heard).toBe(0)
  book.tidy(b, M, now); expect(book.dueCheck(b, M, now)).toEqual([p]); expect(book.offered(p, M, now)).toBe(false)
  const page1 = JSON.stringify(page.main({ book: b, run: null, word: '', until: 0, on: true, counts: {}, lists: [] }, M, now)); expect(page1).toContain('not tried since the clock was set back')
  book.told(b, M, 'check', at(1), OK, now); expect(book.offered(p, M, now)).toBe(true)
})

test('how many tests count is the method\'s number, and the score follows it', () => {
  const of = tests => {
    const m = less({ score: { ...M.score, tests } }); const b = book.open(null, m, T); const p = good(b, 1, 1000, at(1), m)
    book.told(b, m, 'check', at(1), { is: 'no-route' }, T + HOUR)
    for (let i = 1; i < 6; i++) book.told(b, m, 'check', at(1), OK, T + HOUR + i * 10 * MIN)
    return { n: p.tests.length, share: book.share(p), score: book.score(p, m, T + 2 * HOUR) }
  }
  expect(of(3)).toMatchObject({ n: 3, share: 1 }); expect(of(20)).toMatchObject({ n: 7, share: 6 / 7 }); expect(of(3).score).toBeGreaterThan(of(20).score)
})

test('forgotten after seven days, and a spoiled book is an empty one', () => {
  const b = book.open(null, M, T); const p = good(b)
  expect(Object.keys(book.open(b, M, p.good + 7 * DAY).found)).toHaveLength(1)
  expect(book.open(b, M, p.good + 7 * DAY + 1).found).toEqual({})
  for (const raw of [null, 5, 'x', [], { found: [], rests: 'x', caught: null }, { found: { a: null, b: { port: 'x' } }, rests: { c: 'soon' } }]) expect(book.open(raw, M, T)).toEqual({ found: {}, rests: {}, caught: {}, heard: 0 })
})

test('score and order go by the weights; steady needs enough tests', () => {
  const b = book.open(null, M, T); const slow = good(b, 2, 500, at(1)); const fast = good(b, 4, 4000, at(2))
  const now = T + HOUR
  expect(book.ranked(b, M, now).map(p => p.host)).toEqual(['203.0.113.2', '203.0.113.1'])
  expect(book.score(fast, M, now)).toBeGreaterThan(book.score(slow, M, now)); expect(book.score(fast, M, now)).toBeLessThanOrEqual(1)
  expect(book.steady(fast, M)).toBe(true); expect(book.steady(slow, M)).toBe(false); expect(book.steady(fast, less({ steady: { ...M.steady, tests: 5 } }))).toBe(false)
  slow.ms = 0; slow.first = now - 30 * DAY
  const w = { answered: 0, speed: 0, delay: 0, age: 1 }
  expect(book.ranked(b, less({ score: { ...M.score, weights: w } }), now)[0]).toBe(slow)
})

test('the page about the method says the numbers of method.json, whatever they are', () => {
  const was = JSON.stringify(page.method(M))
  const other = less({
    sources: M.sources.map(s => ({ ...s, name: 'list ' + s.id })), lists: { everyMinutes: 61, silentMinutes: 2 }, ports: { from: 1025 }, round: { size: 201, onLists: 3 }, check: { sites: 1 }, offer: { passes: 5, minutesApart: 11, kbit: 1500, hours: 25 },
    again: { minutes: 13, rateMinutes: 62 }, score: { ...M.score, tests: 21, weights: { answered: 1, speed: 1, delay: 1, age: 2 } }, steady: { share: 0.7, tests: 6, kbit: 3500 }, drop: { misses: 3, silentMinutes: 14, restHours: 26, caughtDays: 31, forgetDays: 8 }
  })
  const now = JSON.stringify(page.method(other))
  for (const s of ['list monosans, list proxyscrape', 'list iplocate, list proxifly', 'every 61 minutes', 'asked again after 2 minutes', 'a port below 1025', '201 addresses', '3 lists or more', '5 times, at least 11 minutes apart', '1 site of 2', '1.5 Mbit/s', 'every 13 minutes', 'every 62', '70 % of 6 tests', '3.5 Mbit/s', '20 %: how often', '40 %: how long', '3 misses', '26 hours', 'not more than 25 hours ago', 'for 14 minutes', 'its last 21 tests', '31 days', '8 days']) {
    expect(now).toContain(s); expect(was).not.toContain(s)
  }
  expect(was).toContain('once the lists were read'); expect(JSON.stringify(page.method(M, 12))).toContain('On the lists read last: 12.')
  expect(JSON.stringify(page.method(less({ steps: ['greet', 'check'] })))).not.toContain('256 KiB')
})

test('words for what is no error are no errors', () => {
  const s = { counts: { passed: 0 } }
  expect(page.said('today', s, M)).toMatch('tried already'); expect(page.said('done', s, M)).toMatch('None found this time')
  expect(page.said('held', s, M)).toMatch(/go on without for now, search here, then set/) // js/protect.js names that choice so
  for (const w of ['done', 'today', 'held', 'stopped']) expect(page.said(w, s, M)).not.toMatch(/error|fail|wrong/i)
})
