// What a review found, each as it went wrong: storage limits, stories told too early, wrong matches, two tabs.
import { test, expect, vi, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { checkMessage } from '../../../js/plugin-rpc.js'
import { world, sintel, pioneer, sites, sparql, statement } from './world.mjs'
const require = createRequire(import.meta.url)
const { norm, subjectOf, choose, filmKey } = require('../lib/match.js')
const { parseArticle, aboutPerson, castLine } = require('../lib/article.js')
const { makeStore, LIMITS } = require('../lib/store.js')
const { makeLookup } = require('../lib/lookup.js')
const { makePass } = require('../lib/pass.js')
const { indexPeople } = require('../lib/people.js')
const S = require('../lib/sources.js')

afterEach(() => { vi.useRealTimers() })
const DAY = 864e5
const E = 'http://www.wikidata.org/entity/'
const using = async (o, fn) => { const w = await world(o); try { await fn(w) } finally { w.close() } }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const memory = () => { const m = new Map(); return { m, get: async k => structuredClone(m.get(k) ?? null), set: async (k, v) => { m.set(k, structuredClone(v)) } } }
const record = (id, o = {}) => ({ id, kind: 'film', t: 'Title ' + id, y: 2010, tt: null, tm: null, wp: '', c: [], more: [], w: [], f: {}, lead: '', sec: [], miss: [], at: 1, seen: 0, ...o })
const title = (wid, o = {}) => ({ state: 'ok', wid, title: 'A', refs: [], ...o })
const LONG = 'A sentence of some length that fills the section up, so that it is worth reading at all, says the test.'

/** A lookup over these sites, with a clock of the test's. */
function bench (over, kv = memory()) {
  const net = sites(over)
  const c = { t: Date.UTC(2026, 5, 1), kv, log: net.log }
  c.store = makeStore(kv, { now: () => c.t })
  const ask = async (source, url) => {
    const a = await net.answer(url).catch(() => { throw new S.SourceError(source, 'failed') })
    if (a.status === 429) throw new S.SourceError(source, 'busy')
    return a.status === 404 ? null : JSON.parse(a.body)
  }
  c.lookup = makeLookup({ ask, store: c.store, settings: () => ({ pictures: true }), changed () {}, now: () => c.t })
  c.idle = async () => { for (let n = 0; n < 60; n++) await new Promise(resolve => setImmediate(resolve)) }
  c.open = async s => { c.lookup.open(s); await c.idle(); return c.lookup.open(s) }
  return c
}
const film = (name, year, imdb = null) => ({ ...subjectOf({ type: 'movie', title: name, year, imdb }, { h: 'a'.repeat(40), i: 0, at: 'player' }), h: 'a'.repeat(40) })
const show = (name, year, s = 1, e = 1) => ({ ...subjectOf({ type: 'episode', show: name, title: name, year, season: s, episode: e }, { h: 'b'.repeat(40), i: 0, at: 'player' }), h: 'b'.repeat(40) })

/* 1: no value may be larger than a message */
test('twenty shows of 900 episodes, long guest lists and thousands of titles all fit through Mote\'s messages', async () => {
  const kv = memory()
  const s = makeStore(kv)
  await s.load()
  for (let n = 1; n <= 20; n++) s.setEpisodes('tm' + n, Array.from({ length: 900 }, (_, i) => ({ id: n * 10000 + i, s: 1 + (i / 20 | 0), n: 1 + i % 20, name: 'An episode with a fairly long name, number ' + i, html: 'x' })))
  for (let n = 1; n <= 60; n++) s.setGuests(n, Array.from({ length: 40 }, (_, i) => ['tm-' + i, 'x'.repeat(100), 'x'.repeat(80), 0, '']))
  for (let n = 0; n < 6000; n++) s.setTitle(`m|${'name '.repeat(20)}${n}|2010`, { state: 'none', wid: null, title: 'name '.repeat(20) + n, refs: ['a'.repeat(40), 'b'.repeat(40)] })
  for (let n = 1; n <= 300; n++) s.setPerson({ id: 'Q' + n, name: 'カ'.repeat(100), lead: 'カ'.repeat(700), known: Array.from({ length: 25 }, (_, i) => ({ id: 'Q' + (i + 1), title: 'カ'.repeat(160) })) })
  for (let n = 1; n <= 2500; n++) s.setWork(record('Q' + n, { lead: 'カ'.repeat(600), seen: n }))
  await s.flush()
  let total = 0
  for (const [k, v] of kv.m) { expect(checkMessage({ t: 'call', id: 1, m: 'storage.set', a: [k, v] }), k).toBe(null); const n = Buffer.byteLength(JSON.stringify(v)); expect(n).toBeLessThan(1024 * 1024); total += n }
  expect(total).toBeLessThan(5 * 1024 * 1024)
  expect(kv.m.size).toBeLessThanOrEqual(45)
  expect(s.episodes.has('tm20')).toBe(true) // the newest stays
  const again = makeStore(kv)
  await again.load()
  expect(again.episodes.has('tm20')).toBe(true)
}, 60000)

/* 2: a story is never in a section that is shown at once */
test('an ending told under another heading is a section of its own, behind a press', () => {
  const a = parseArticle(`Lead.\n== Production ==\n${LONG}\n=== Filming ===\n${LONG}\n=== Alternative endings ===\nTHE-SECRET ${LONG}\n==== First version ====\nTHE-OTHER ${LONG}\n=== Music ===\nThe score. ${LONG}\n== Themes and inspiration ==\nTHE-THEME ${LONG}\n== Symbolism ==\nTHE-SIGN ${LONG}\n== Historical accuracy ==\n${LONG}\n=== Characters ===\nTHE-REAL-ONE ${LONG}\n== The true story ==\n${LONG}\n== Plot and historical basis ==\nTHE-PLOT ${LONG}`)
  const open = JSON.stringify(a.sections.filter(s => s.kind !== 'tells'))
  for (const s of ['SECRET', 'OTHER', 'THEME', 'REAL-ONE', 'PLOT', 'SIGN']) expect(open).not.toContain('THE-' + s)
  expect(open).toContain('The score.')
  const kind = t => a.sections.find(s => s.title === t)?.kind
  expect(['Production', 'Alternative endings', 'Historical accuracy', 'The true story'].map(kind)).toEqual(['read', 'tells', 'real', 'real'])
  expect(a.sections.find(s => s.title === 'Alternative endings').paras.join()).toContain('THE-OTHER')
  // one heading twice: never the open one's name on the other's text
  const b = parseArticle(`Lead.\n== Legacy ==\n${LONG}\n== Plot ==\n${LONG}\n=== Legacy ===\nTHE-SECRET ${LONG}`)
  expect(new Set(b.sections.map(s => s.title)).size).toBe(b.sections.length)
})

/* 3: Mote's IMDb id is better than what a name gave */
test('a film the pass did not find by name is looked up by its IMDb id when it is opened with one', async () => {
  const c = bench([[/cinemeta/, { metas: [] }]])
  await c.lookup.start(film('Sintel', 2010), { fg: false })
  expect(c.store.titles.get(filmKey('Sintel', 2010)).state).toBe('none')
  c.t += 60000
  const o = await c.open(film('Sintel', 2010, 'tt1727587'))
  expect(o.rec?.t).toBe('Sintel')
  // an id nobody knows is asked for once, not at every drawing
  const d = bench([[/cinemeta/, { metas: [] }]])
  await d.open(film('Other', 2010, 'tt7777777'))
  const n = d.log.length
  d.t += 120000
  expect((await d.open(film('Other', 2010, 'tt7777777'))).state).toBe('none')
  expect(d.log.length).toBe(n)
})
test('a record of another film gives way to the id; an episode\'s own id changes nothing', async () => {
  const other = sparql([statement('Q5', 'P577', '2010-01-01T00:00:00Z', 'x'), { i: E + 'Q5', iLabel: 'Sintel' }])
  const c = bench([[/cinemeta/, { metas: [{ imdb_id: 'tt5555555', name: 'Sintel', releaseInfo: '2010' }] }], [/sparql.*tt5555555/, other]])
  expect((await c.open(film('Sintel', 2010))).rec.id).toBe('Q5')
  c.t += 60000
  expect((await c.open(film('Sintel', 2010, 'tt1727587'))).rec.id).toBe('Q925587')
  const d = bench()
  await d.open(show('Pioneer One', null))
  const n = d.log.length
  d.t += 60000
  expect((await d.open({ ...show('Pioneer One', null), imdb: 'tt9999999' })).rec.t).toBe('Pioneer One')
  expect(d.log.length).toBe(n)
})

/* 4: a name is not a person */
test('people of one name stay apart until Wikidata confirmed who one is', () => {
  const work = (id, c) => ({ h: 'h', rec: { id, c, w: [], more: [] } })
  const works = [work('Q1', [['Q5', 'Bo Rich', 'Tom', 0, '']]), work('tm2', [['tm-9', 'Bo Rich', 'Tim', 0, '']]), work('tm3', [['tm-8', 'Bo Rich', 'Tam', 0, '']])]
  const x = indexPeople(works)
  expect(['Q5', 'tm-9', 'tm-8'].map(p => x.find(p, 'Bo Rich').in.size)).toEqual([1, 1, 1])
  const y = indexPeople(works, new Map([['tm-9', 'Q5']]))
  expect(['Q5', 'tm-9', 'tm-8'].map(p => y.find(p, 'Bo Rich').in.size)).toEqual([2, 2, 1])
})
test('a guest with the name of somebody in another title gets no life but their own', () => using({
  over: [[/episodes\/309251\/guestcast/, [{ person: { id: 5, name: 'Halina Reijn' }, character: { name: 'a visitor' } }]], [/tvmaze\.com\/people/, { id: 5, name: 'Halina Reijn', birthday: '1980-01-02', _embedded: { castcredits: [] } }], [/list=search/, { query: { search: [{ title: 'Q540456' }] } }]]
}, async w => {
  await w.panel(sintel).done()
  const p = w.panel(pioneer)
  await p.done()
  await expect.poll(() => p.text()).toContain('a visitor')
  expect(await p.text()).not.toContain('more of yours')
  await p.press('person', 'tm-5')
  const v = await p.done()
  expect(v).toContain('born 1980')
  expect(v).not.toContain('Dutch filmmaker')
  expect(v).not.toContain('"title":"Sintel"')
}))

/* 5, 6: what TVmaze says of episodes changes, and leaves the store */
test('an episode that was not there yesterday is asked for again today, and an empty guest list does not last', async () => {
  let shows = 0
  let guests = 0
  const real = sites()
  const c = bench([
    [/shows\/4908/, async u => { const a = JSON.parse((await real.answer(u)).body); if (++shows === 1) a._embedded.episodes.length = 1; a._embedded.episodes.forEach(e => { e.airdate = '2026-05-31' }); return a }],
    [/guestcast/, () => ++guests === 1 ? [] : [{ person: { id: 5, name: 'Guest Two' }, character: { name: 'x' } }]]
  ])
  const s = show('Pioneer One', null, 1, 2)
  const { rec } = await c.open(s)
  expect(c.lookup.episode(rec, 1, 2)).toBe(null)
  await c.idle()
  expect(shows).toBe(1)
  c.t += 2 * DAY
  c.lookup.episode(rec, 1, 2)
  await c.idle()
  expect(c.lookup.episode(rec, 1, 2).name).toBe('The Man from Mars')
  await c.idle()
  expect(c.lookup.episode(rec, 1, 2).guests).toEqual([])
  c.t += 2 * DAY
  c.lookup.episode(rec, 1, 2)
  await c.idle()
  expect(c.lookup.episode(rec, 1, 2).guests.length).toBe(1)
})
test('what the store let go of is asked for again', async () => {
  const c = bench()
  const { rec } = await c.open(show('Pioneer One', null, 1, 2))
  c.lookup.episode(rec, 1, 2)
  await c.idle()
  expect(c.lookup.episode(rec, 1, 2).guests.length).toBe(1)
  for (let round = 0; round < 2; round++) {
    c.store.episodes.clear()
    c.store.guests.clear()
    c.t += 60000
    for (let n = 0; n < 3; n++) { c.lookup.episode(rec, 1, 2); await c.idle() }
    expect(c.lookup.episode(rec, 1, 2)?.guests.length, 'round ' + round).toBe(1)
  }
})

/* 7: two tabs */
test('two tabs keep each other\'s titles and choices, and a choice taken back stays taken back', async () => {
  const kv = memory()
  const [a, b] = [makeStore(kv), makeStore(kv)]
  await a.load()
  a.setPick('m|old|', 'tt1000000')
  await a.flush()
  await b.load()
  for (let n = 0; n < 200; n++) (n % 2 ? a : b).setTitle(`m|t${n}|`, title('Q' + (n + 1)))
  a.setPick('m|a|', 'tt1000001')
  await a.flush()
  await b.flush()
  b.setPick('m|b|', 'tt1000002')
  await b.flush()
  a.setPick('m|old|', null)
  await a.flush()
  b.setPick('m|c|', 'tt1000003')
  b.setWork(record('Q1'))
  await b.flush()
  a.setWork(record('Q2'))
  await a.flush()
  const c = makeStore(kv)
  await c.load()
  expect([...c.picks.keys()].sort()).toEqual(['m|a|', 'm|b|', 'm|c|'])
  expect(c.titles.size).toBe(200)
  expect(c.works.size).toBe(2)
  expect(b.picks.has('m|old|')).toBe(false)
})
test('a tab that takes the pass over reads first what the other one found', async () => {
  const kv = memory()
  const [a, b] = [makeStore(kv), makeStore(kv)]
  await a.load(); await b.load()
  a.setTitle('m|sintel|2010', title('Q1', { title: 'Sintel', refs: ['a'.repeat(40)] }))
  a.setPass({ who: 'a', at: 0 })
  await a.flush()
  const started = []
  const e = { h: 'a'.repeat(40), added: 1 }
  const p = makePass({
    store: b,
    me: 'b',
    readPass: () => kv.get('pass'),
    query: async t => t.includes('kind:show ') ? [] : [e],
    get: async () => ({ ...e, fileList: [{ kind: 'video', media: true, title: 'Sintel', year: 2010, size: 9, path: 'x' }] }),
    lookup: { busy: () => false, job: () => null, start: async t => { started.push(t.key); b.setTitle(t.key, title('Q1')) } },
    on: () => true,
    sleep: async () => {},
    now: () => 1e9
  })
  await p.begin()
  expect(started).toEqual([])
})

/* 8: a site that asked for a pause is waited for */
test('the pass keeps a title until a busy site answered, and does not try for ever', async () => {
  const run = async busyFor => {
    let t = 0
    const c = bench([[/sparql/, () => t < busyFor ? { status: 429, body: '' } : sparql([{ i: E + 'Q623051', iLabel: 'Pioneer One' }, statement('Q623051', 'P57', 'Q9', 'Dee')])]])
    let slept = 0
    const e = { h: 'b'.repeat(40), added: 1 }
    const p = makePass({
      store: c.store,
      readPass: async () => null,
      query: async q => q.includes('kind:movie title') ? [] : [e],
      get: async () => ({ ...e, fileList: [{ kind: 'video', media: true, title: 'Pioneer One', size: 9, path: 'Pioneer.One.S01E01.mkv' }] }),
      lookup: c.lookup,
      on: () => true,
      sleep: async ms => { t += ms; c.t += ms; if (++slept > 500) throw new Error('for ever') },
      now: () => c.t
    })
    await p.begin()
    return { rec: c.store.works.get('Q623051') || c.store.works.get('tm4908'), left: p.left(), slept }
  }
  const short = await run(10 * 60000)
  expect(short.rec.miss).toEqual([])
  expect(short.rec.w.map(w => w[1])).toEqual(['Dee'])
  const never = await run(Infinity)
  expect(never.left).toBe(0)
  expect(never.slept).toBeLessThan(100)
  expect(never.rec.c.length).toBe(2) // what did arrive is kept
})

/* 9: two shows of one name */
test('two shows of one name are told apart by the year', async () => {
  const at = (id, premiered) => ({ id, name: 'Twin Show', premiered, externals: {}, _embedded: { cast: [], episodes: [] } })
  const c = bench([[/search\/shows/, [{ show: at(1, '1978-01-01') }, { show: at(2, '2004-01-01') }]], [/shows\/1\?/, at(1, '1978-01-01')], [/shows\/2\?/, at(2, '2004-01-01')]])
  expect((await c.open(show('Twin Show', 1978))).rec.id).toBe('tm1')
  expect((await c.open(show('Twin Show', 2004))).rec.id).toBe('tm2')
  expect((await c.open(show('Twin Show', 1979))).rec.id).toBe('tm1') // the other had not begun
  expect((await c.open(show('Twin Show', null))).state).toBe('ask')
  expect((await c.open(show('Twin Show', 2009))).state).toBe('ask')
  // a choice for one year holds for the years that ask as well
  c.lookup.pick(show('Twin Show', 2009), 'tm2')
  await c.idle()
  expect((await c.open(show('Twin Show', 2010))).rec?.id).toBe('tm2')
  expect((await c.open(show('Twin Show', 1978))).rec.id).toBe('tm1')
  // a later year alone is no contradiction, an earlier one is
  const one = [{ id: 'a', name: 'X', year: 2004 }]
  expect(choose(one, { title: 'X', year: 2015, kind: 'show' }).state).toBe('ok')
  expect(choose(one, { title: 'X', year: 1990, kind: 'show' }).state).toBe('ask')
})

/* 10, 11: opening anew, and drawing soon */
test('a revealed story is hidden again as soon as the panel is opened anew, and not before', () => using({}, async w => {
  const p = w.panel(sintel, { opened: 1 })
  await p.done()
  await p.press('tab', 'about')
  await p.press('read', +/"title":"Plot".*?"value":(\d+)/.exec(await p.text())[1])
  await p.press('reveal')
  expect(await p.done()).toContain('THE-ENDING')
  await wait(3200)
  expect(await p.text()).toContain('THE-ENDING') // drawn again late: still the same panel
  const q = w.panel(sintel, { opened: 2 })
  expect(await q.text()).toContain('"title":"Halina Reijn"')
  await q.press('tab', 'about')
  await q.press('read', +/"title":"Plot".*?"value":(\d+)/.exec(await q.text())[1])
  expect(await q.text()).not.toContain('THE-ENDING')
}), 15000)
test('a redraw that is due soon does not wait for a slow one', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.UTC(2026, 5, 1) })
  const turn = async ms => { for (let t = 0; t < ms; t += 50) { vi.advanceTimersByTime(50); for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)) } }
  const w = await world({ settings: null })
  try {
    await w.tab().view()
    await turn(6000) // the pass read the library: the tab is to be drawn again, some time
    const n = w.refreshes()
    await w.panel(sintel).view()
    await turn(600)
    expect(w.refreshes()).toBeGreaterThan(n)
  } finally { w.close() }
})

/* 14, 15, 17: text from outside */
test('hostile text takes no time', () => {
  const t = performance.now()
  const n = 20000
  for (const s of ['== ' + ' '.repeat(n), '=='.repeat(n), '== x' + ' '.repeat(n) + '=', '('.repeat(n), '( '.repeat(n), '['.repeat(n) + 'ə', '/'.repeat(n), '(born '.repeat(n / 5), 'Ab '.repeat(n / 3) + ':', '{\\displaystyle'.repeat(n / 14), 'A. '.repeat(n / 3), '. '.repeat(n), ' as '.repeat(n / 4), '“'.repeat(n)]) {
    for (const text of [s, `x\n== Cast ==\n${s}\n== Production ==\n${s}`]) { parseArticle(text); aboutPerson(text) }
    castLine(s)
    require('../lib/pass.js').showInPath(s)
  }
  expect(performance.now() - t).toBeLessThan(3000)
  expect(parseArticle(`x\n==   Production   ==  \n${LONG}`).sections[0].title).toBe('Production')
})
test('marks are part of the letter where they change the word', () => {
  expect(norm('カラス')).not.toBe(norm('ガラス'))
  expect(norm('काला')).not.toBe(norm('कील'))
  expect(norm('Été Ünal Άλφα')).toBe(norm('ete unal αλφα'))
  expect(norm('Ete\u0301')).toBe('ete')
})
test('a name cut in the middle of an emoji can still be asked for', async () => {
  const name = 'a'.repeat(119) + '😀'
  const urls = []
  const ask = async (_, url) => { urls.push(url); return null }
  await S.searchFilms(ask, name)
  await S.searchShows(ask, name)
  expect(urls.length).toBe(2)
})

/* 16: a title that cannot be kept is still an answer */
test('a very long title, and one more than fits, get an answer', async () => {
  const c = bench([[/cinemeta/, { metas: [] }]])
  const long = film('An Invented Name '.repeat(30), 2010)
  expect((await c.open(long)).state).toBe('none')
  for (let n = 0; n < 10050; n++) c.store.titles.set('m|x' + n + '|', { state: 'none', wid: null, at: 1, title: 'x', refs: [] })
  expect((await c.open(film('Other', 2010))).state).toBe('none')
  expect(LIMITS.titles).toBeGreaterThan(1000)
})

/* 18: what was replaced does not come back */
test('a record no title leads to is gone after a reload too', async () => {
  const c = bench([[/cinemeta/, { metas: [{ imdb_id: 'tt5555555', name: 'Sintel', releaseInfo: '2010' }] }], [/sparql.*tt5555555/, sparql([{ i: E + 'Q5', iLabel: 'Sintel' }])]])
  await c.open(film('Sintel', 2010))
  c.lookup.pick(film('Sintel', 2010), 'tt1727587')
  await c.idle()
  await c.store.flush()
  const again = makeStore(c.kv)
  await again.load()
  expect([...again.works.keys()]).toEqual(['Q925587'])
})
