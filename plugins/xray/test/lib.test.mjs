// The pure parts: matching, the article, merging, the queue, storage and the views.
import { test, expect } from 'vitest'
import { createRequire } from 'node:module'
import { check } from '../../../js/plugin-view.js'
import { MANIFEST } from './world.mjs'
const require = createRequire(import.meta.url)
const { choose, norm, filmKey, showKey, subjectOf } = require('../lib/match.js')
const { parseArticle, castLine, aboutPerson, cut, pieces } = require('../lib/article.js')
const { buildRecord, guestRows, namePid } = require('../lib/merge.js')
const { makeQueue } = require('../lib/queue.js')
const { makeStore, LIMITS } = require('../lib/store.js')
const { indexPeople } = require('../lib/people.js')
const { makeLookup } = require('../lib/lookup.js')
const S = require('../lib/sources.js')
const V = require('../lib/views.js')

const LONG = 'A sentence of some length that fills the section up, so that it is worth reading at all, says the test.'

test('a title is matched only when nothing else could be meant', () => {
  const list = [{ id: 'a', name: 'Sintel', year: 2010 }, { id: 'b', name: 'SINTEL!', year: 1995 }, { id: 'c', name: 'Sintel Two', year: 2010 }]
  expect(choose(list, { title: 'Sintel', year: 2011, kind: 'film' })).toMatchObject({ state: 'ok', hit: { id: 'a' } })
  expect(choose(list, { title: 'Sintel', year: null, kind: 'film' })).toMatchObject({ state: 'ask', list: [{ id: 'a' }, { id: 'b' }] })
  expect(choose(list, { title: 'Sintel Two', year: 1960, kind: 'film' }).state).toBe('ask')
  expect(choose(list, { title: 'Sint', year: 2010, kind: 'film' }).state).toBe('none')
  // an episode's year may be that of a later season
  expect(choose([{ id: 'a', name: 'Pioneer One', year: 2010 }], { title: 'Pioneer One', year: 2012, kind: 'show' }).state).toBe('ok')
  expect(norm("L'Été & Moi: Part-2")).toBe('lete and moi part 2')
})
test('the subject of a panel', () => {
  const at = { h: 'a'.repeat(40), i: 0, at: 'player' }
  expect(subjectOf({ type: 'movie', title: 'Sintel', year: 2010 }, at)).toMatchObject({ kind: 'film', key: filmKey('sintel', 2010) })
  expect(subjectOf({ type: 'episode', title: 'Earthfall', show: 'Pioneer One', season: 1, episode: 1 }, at)).toMatchObject({ kind: 'show', title: 'Pioneer One', key: showKey('Pioneer one'), season: 1 })
  expect(subjectOf({ type: 'episode', show: 'Pioneer One', season: 1, episode: 1 }, { ...at, at: 'item' }).season).toBe(null)
  expect(subjectOf(null, at).kind).toBe('unknown')
  expect(subjectOf({ type: 'movie', title: '!!' }, at).kind).toBe('unknown')
})

test('the article: what is real, what to read, what tells the story, and the cast', () => {
  const a = parseArticle(`The lead. It has two sentences.\nMore of it.\n== Cast ==\nAda Example as Dr. Tom Taylor: a doctor who is not what he seems\nBo de Vries as herself\nThe crew as a whole was small\n== Historical accuracy ==\n${LONG}\n== Production history ==\n${LONG}\n=== Filming ===\n${LONG}\n== Plot ==\n${LONG}\n=== The true ending ===\n${LONG}\n== Themes ==\n${LONG}\n== References ==\n${LONG}\n== Short ==\nx y`)
  expect(a.lead).toBe('The lead. It has two sentences.')
  expect(a.cast).toEqual([{ name: 'Ada Example', as: 'Dr. Tom Taylor' }, { name: 'Bo de Vries', as: 'themselves' }])
  expect(a.sections.map(s => [s.title, s.kind])).toEqual([['Historical accuracy', 'real'], ['Production history', 'read'], ['Plot', 'tells'], ['Themes', 'tells']])
  expect(a.sections[1].paras).toEqual([LONG, '## Filming', LONG])
  expect(a.sections[2].paras).toEqual([LONG, '## The true ending', LONG]) // told with the plot
  expect(parseArticle('').sections).toEqual([])
  expect(castLine('He was known as the best of them')).toBe(null)
})
test('texts are cut at the end of a sentence', () => {
  expect(cut('One. Two by Mr. Ada. Three goes on.', 25)).toBe('One. Two by Mr. Ada.')
  expect(cut('no full stop in here at all', 12)).toBe('no full…')
  expect(pieces('One two. '.repeat(400)).every(p => p.length <= 1900 && p.endsWith('.'))).toBe(true)
  expect(aboutPerson('Ada Example (born 1 May 1970) is an actor. She sings. She paints.')).toBe('Ada Example (born 1 May 1970) is an actor. She sings.')
})

const p = (q, name, o = {}) => ({ q, name, as: [], voice: false, file: '', ord: null, n: 0, cast: true, jobs: [], ...o })
const wd = (people, o = {}) => ({ q: 'Q1', name: 'Sintel', year: 2010, tm: null, wp: 'Sintel', people, facts: { based: [], set: [], period: [], filmed: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], awards: [], series: [] }, ...o })
test('a film: numbered order, else the article\'s; a character from the article; who the article adds', () => {
  const r = buildRecord({ kind: 'film', at: 1, wd: wd([p('Q3', 'Cy'), p('Q2', 'Bo', { as: ['X', 'Y'] }), p('Q4', 'Dee', { cast: false, jobs: ['writer', 'director'] })]), art: { lead: '', sections: [], cast: [{ name: 'Bo', as: 'no' }, { name: 'Cy', as: 'Tom' }, { name: 'Ada New', as: 'Eve' }] } })
  expect(r.c.map(x => x.slice(0, 3))).toEqual([['Q2', 'Bo', 'X / Y'], ['Q3', 'Cy', 'Tom'], ['n-ada-new', 'Ada New', 'Eve']])
  expect(r.w).toEqual([['Q4', 'Dee', ['director', 'writer'], '']])
  expect(V.factLines(r.f)).toEqual(['filmed in: A, B, C, D and 3 more'])
  expect(buildRecord({ kind: 'film', wd: null, tv: null })).toBe(null)
  expect(namePid('宮崎 駿')).toMatch(/^n-[a-z0-9]+$/)
})
test('a show: TVmaze\'s list, joined to Wikidata by name; the many directors are left out', () => {
  const tv = { tm: 'tm7', name: 'Pioneer One', year: 2010, imdb: null, episodes: [], cast: [{ tv: 1, name: 'Bo B. Rich', as: 'Tom', voice: false, img: 'T1/2.jpg' }, { tv: 1, name: 'Bo B. Rich', as: 'Tim', voice: false, img: '' }, { tv: 2, name: 'Cy', as: '', voice: true, img: '' }] }
  const r = buildRecord({ kind: 'show', at: 1, tv, wd: wd([p('Q2', 'Bo Rich'), p('Q9', 'Not There'), ...[11, 12, 13, 14].map(n => p('Q' + n, 'D' + n, { cast: false, jobs: ['director'] })), p('Q20', 'Eve', { cast: false, jobs: ['creator'] })]) })
  expect(r.c).toEqual([['Q2', 'Bo B. Rich', 'Tom / Tim', 0, 'T1/2.jpg'], ['tm-2', 'Cy', '', 1, '']])
  expect(r.more).toEqual([9])
  expect(r.w.map(x => x[1])).toEqual(['Eve'])
  expect(guestRows([{ tv: 5, name: 'Bo B Rich', as: 'a guard', voice: false, img: '' }], r)[0][0]).toBe('Q2')
})

test('one person under two ids is counted once when a lookup confirmed it, two of one name are not one', () => {
  const work = (id, c) => ({ h: 'h', rec: { id, c, w: [], more: [] } })
  const x = indexPeople([work('Q1', [['Q5', 'Bo Rich', 'Tom', 0, '']]), work('tm2', [['tm-9', 'Bo Rich', 'Tim', 0, '']]), work('Q3', [['Q6', 'Cy', '', 0, '']]), work('Q4', [['Q7', 'Cy', '', 0, '']]), work('tm5', [['n-cy', 'Cy', '', 0, '']])], new Map([['tm-9', 'Q5']]))
  expect(x.find('tm-9')).toMatchObject({ pid: 'Q5' })
  expect([...x.find('Q5').in.keys()]).toEqual(['Q1', 'tm2'])
  expect([...x.find('n-cy').in.keys()]).toEqual(['tm5'])
  expect(x.all.length).toBe(4)
})

test('the queue: two at once, the user first, few enough a minute', async () => {
  let t = 0
  const timers = []
  const q = makeQueue({ now: () => t, later: (fn, ms) => timers.push([t + ms, fn]) })
  const started = []
  const job = (name, first) => q.run(() => { started.push([name, t]) }, () => first)
  const settle = async () => { for (let n = 0; n < 400; n++) await null }
  for (let n = 0; n < 60; n++) job('pass', false)
  await settle()
  expect(started.length).toBe(38)
  job('user', true)
  await settle()
  expect(started[38][0]).toBe('user')
  t = 61000
  while (timers.length) timers.shift()[1]()
  await settle()
  expect(started.length).toBe(61)
  q.pause(5000)
  job('user', true)
  await settle()
  expect(started.length).toBe(61)
})

const memory = (init = {}) => { const m = new Map(Object.entries(init)); return { m, get: async k => structuredClone(m.get(k) ?? null), set: async (k, v) => { m.set(k, structuredClone(v)) } } }
const record = (id, o = {}) => ({ id, kind: 'film', t: 'Title ' + id, y: 2010, tt: null, tm: null, wp: '', c: Array.from({ length: 24 }, (_, n) => ['Q' + (n + 1), 'A Person With A Long Name ' + n, 'a character with a long name ' + n, 0, 'Ca/ab/' + 'x'.repeat(60) + '.jpg']), more: [], w: [], f: {}, lead: 'x'.repeat(600), sec: [], miss: [], at: 1, seen: 0, ...o })
test('storage: few keys, records cut to size, the oldest out first but never a picked one', async () => {
  const kv = memory()
  const s = makeStore(kv, { now: () => 5 })
  await s.load()
  const one = s.setWork(record('Q1'))
  expect(JSON.stringify(one).length).toBeLessThanOrEqual(LIMITS.record)
  expect(one.c.length + one.more.length).toBe(24) // who was cut is still known by number
  s.setTitle('m|a|', { state: 'ok', wid: 'Q1', title: 'A', refs: [] })
  s.setPick('m|a|', 'tt1727587')
  for (let n = 2; n < 1300; n++) { s.setWork(record('Q' + n, { seen: n })); s.setTitle('m|a' + n + '|', { state: 'ok', wid: 'Q' + n, title: 'A', refs: [] }) }
  await s.flush()
  expect(s.works.has('Q1')).toBe(true)
  expect(s.works.has('Q2')).toBe(false)
  expect(s.works.has('Q1299')).toBe(true)
  expect([...kv.m].filter(([k]) => k.startsWith('w')).reduce((n, [, v]) => n + JSON.stringify(v).length, 0)).toBeLessThan(4.2 * 1024 * 1024)
  for (let n = 0; n < 300; n++) s.setPerson({ id: 'Q' + (n + 1), name: 'P' + n, seen: n })
  s.setEpisodes('tm7', [{ id: 9, s: 1, n: 2, name: 'x', html: 'y' }])
  s.setGuests(9, [['Q1', 'A', 'b', 0, '']])
  s.setText('Q1', [{ title: 'Production', paras: ['x'] }])
  s.setPass({ who: 'a', at: 1 })
  await s.flush()
  expect(kv.m.size).toBeLessThanOrEqual(45)
  const again = makeStore(kv)
  await again.load()
  expect([again.works.size, again.people.size, again.picks.size, again.episodes.get('tm7').e, again.guests.get(9).r.length, again.texts.get('Q1').s.length]).toEqual([s.works.size, 200, 1, { '1x2': [9, 'x', 1] }, 1, 1])
})
test('storage: a value of the wrong shape is left out, never thrown on', async () => {
  const keys = [...Array.from({ length: 32 }, (_, n) => 'w' + n), 'ix0', 'ix1', 'ix2', 'ix3', 'p0', 'p1', 'p2', 'p3', 'pick', 'ep0', 'ep1', 'txt', 'pass']
  const good = record('Q1', { c: [['Q2', 'Bo', '', 0, 'https://evil.example/x.png'], ['javascript:', 'x'], null] })
  for (const bad of [7, 'x', [], {}, [null], [[1, 2]], [{ id: 'Q1' }], [['m|a|', ['ok', '../x']], ['s|b', ['ok']]], { shows: { a: 1 }, guests: [[1, 7]] }, { shows: [['tm1', { e: { '1x1': 'z' } }]] }, [good, { ...good, id: 'x' }], [{ id: 'Q9', name: 'P', known: [{}] }]]) {
    const s = makeStore(memory(Object.fromEntries(keys.map(k => [k, bad]))))
    await s.load()
    for (const w of s.works.values()) expect(w.c).toEqual([['Q2', 'Bo', '', 0, '']])
    for (const t of s.titles.values()) expect(t.wid).toBe(null)
  }
  const s = makeStore({ get: async () => { throw new Error('gone') }, set: async () => { throw new Error('full') } })
  await s.load()
  s.setWork(record('Q1'))
  await s.flush()
  expect(s.works.size).toBe(1)
})

test('only checked ids enter an address or a query, only the picture hosts a picture', async () => {
  const asked = []
  const ask = async (_, url) => { asked.push(url); return null }
  for (const [fn, bad] of [[S.title, 'tt1" . ?x'], [S.person, 'Q1 }'], [S.show, 'tm1/../2'], [S.title, null]]) await expect(fn(ask, bad)).rejects.toThrow('not an id')
  expect(await S.guests(ask, '1/x')).toEqual([])
  expect(await S.episodeSummary(ask, -1)).toBe('')
  expect(asked).toEqual([])
  await S.findPeople(async (_, url) => { asked.push(url); return {} }, 'Bo" OR "x')
  expect(decodeURIComponent(asked[0])).toContain('srsearch="Bo  OR  x" haswbstatement')
  for (const code of ['T1/2.jpg?x', 'Thttps://evil.example', 'Ca/ab/../../x', 'Ca/ab/a b', 'Xa/ab/x', null, {}]) expect(S.imageUrl(code)).toBe(null)
  expect(S.imageUrl('T25/64000.jpg')).toBe('https://static.tvmaze.com/uploads/images/medium_portrait/25/64000.jpg')
})

/* ---- who is meant by a name ---- */

const people = (found, person) => {
  const ask = async (_, url) => url.includes('list=search') ? { query: { search: found.map(title => ({ title })) } } : url.includes('sparql') ? person : { query: { pages: [{ extract: 'About them.' }] } }
  const store = makeStore(memory())
  return { store, lookup: makeLookup({ ask, store, settings: () => ({ pictures: true }), changed () {}, now: () => 1e6 }) }
}
const facts = o => ({ results: { bindings: [{ me: { value: 'Bo Rich' }, b: { value: '1970-01-01T00:00:00Z' }, art: { value: 'Bo Rich' }, ...o }, { w: { value: 'http://www.wikidata.org/entity/Q77' }, wLabel: { value: 'Other' }, k: { value: 'cast' }, n: { value: '3' } }] } })
test('a person known by name only: taken from Wikidata when nothing speaks against it, else left as they are', async () => {
  const who = { pid: 'n-bo-rich', name: 'Bo Rich', works: ['Q1'], years: [2010] }
  const look = async (found, person, w = who) => { const { store, lookup } = people(found, person); lookup.person(w); await new Promise(resolve => setTimeout(resolve, 5)); return store.people.get(w.pid)?.wp }
  expect(await look(['Q5'], facts())).toBe('Bo Rich')
  expect(await look(['Q5', 'Q6'], facts())).toBe('')
  expect(await look(['Q5'], facts({ me: { value: 'Bob Rich' } }))).toBe('')
  expect(await look(['Q5'], facts({ dd: { value: '1990-01-01T00:00:00Z' } }))).toBe('') // dead long before
  expect(await look(['Q5'], facts(), { ...who, years: [] })).toBe('')
})

test('the largest screens are ones Mote draws', () => {
  const x = n => 'x'.repeat(n)
  const ok = v => check(v, { hosts: MANIFEST.hosts, assets: new Set(), thumbs: true, perms: new Set(MANIFEST.permissions) })
  const row = n => ['Q' + n, x(100), x(80), 1, 'T1/' + n + '.jpg']
  const rec = { ...record('Q1'), t: x(160), c: Array.from({ length: 24 }, (_, n) => row(n + 1)), w: Array.from({ length: 8 }, (_, n) => ['Q' + n, x(100), ['director', 'writer'], 'T2/1.jpg']), f: { awards: { l: [x(240), x(240), x(240)], more: 9 }, set: { l: [x(240)], more: 2 }, period: { l: ['1912'], more: 0 } }, sec: Array.from({ length: 14 }, (_, n) => [x(78) + n, 'tells']) }
  const guests = Array.from({ length: 40 }, (_, n) => row(n + 50))
  const m = { subject: { kind: 'show', title: x(160), season: 1, episode: 2, epTitle: '' }, rec, episode: { name: x(160), guests, tells: true }, pictures: true, allCast: true, open: pid => ({ event: 'person', value: pid }), more: () => 3, back: null, h: null }
  for (const tab of ['cast', 'about']) ok(V.titleScreen({ ...m, tab }))
  ok(V.titleScreen({ ...m, rec: null, error: { source: 'Wikidata' }, tab: 'cast' }))
  ok(V.homeScreen({ titles: 2, left: 3, unmatched: 1, ahead: true, pictures: true, query: '', found: null, most: Array.from({ length: 24 }, (_, n) => ({ pid: 'Q' + n, name: x(100), n: 4, img: 'T1/1.jpg' })) }))
  ok(V.missingScreen({ rows: Array.from({ length: 400 }, (_, n) => ({ title: x(160), state: 'ask', route: 't/k-' + n })) }))
  ok(V.fixScreen({ back: null, subject: m.subject, state: 'ask', list: Array.from({ length: 10 }, (_, n) => ({ id: 'tt100000' + n, name: x(160), year: 2010 })) }))
  ok(V.readScreen({ name: 'a', title: x(80), paras: Array.from({ length: 200 }, () => x(1900)), shown: 200, source: x(300) }))
  ok(V.personScreen({ back: null, name: x(100), rec: { name: x(100), id: 'Q1', wp: x(240), lead: x(700), born: '1970-01-01', died: '2010-01-01', known: [] }, here: Array.from({ length: 60 }, () => ({ title: x(160), as: x(80), year: 2010, thumb: 'thumb:' + 'a'.repeat(40) })), known: [], pictures: true }))
})
test('no label or action changes while a title is still arriving', () => {
  const m = { subject: { kind: 'film', title: 'Sintel', year: 2010 }, tab: 'cast', pictures: true, open: pid => ({ event: 'person', value: pid }), more: () => 0, episode: null }
  const labels = v => [...JSON.stringify(v).matchAll(/"label":"[^"]*"/g)].map(x => x[0])
  const rec = { ...record('Q1'), c: [['Q2', 'Bo', 'X', 0, '']] }
  expect(labels(V.titleScreen({ ...m, rec, settling: true }))).toEqual(labels(V.titleScreen({ ...m, rec, settling: false })))
})

test('a failed request is sent once more after 4 s, and what failed is told apart', async () => {
  const { makeNet } = require('../lib/sources.js')
  let t = 0
  let answers = []
  const waits = []
  const make = () => makeNet({ fetch: async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a }, queue: { run: job => job(), pause () {} }, now: () => t, sleep: async ms => { waits.push(ms); t += ms } })
  const ok = { status: 200, body: '{"a":1}' }
  const no = message => Object.assign(new Error(message), { code: 'failed' })
  const ask = async (list, net = make()) => { answers = [...list, ok]; waits.length = 0; const r = await net('Wikidata', 'https://x').catch(e => e.why); return [r, waits.length] }
  const gone = no('the bridge did not answer')
  expect(await ask([gone])).toEqual([{ a: 1 }, 1])
  expect(waits).toEqual([4000])
  expect(await ask([gone, gone])).toEqual(['bridge', 1])
  expect(await ask([no('the site could not be reached'), no('the site could not be reached')])).toEqual(['failed', 1])
  expect(await ask([{ status: 502 }])).toEqual([{ a: 1 }, 1])
  expect(await ask([{ status: 500 }, { status: 500 }])).toEqual(['error', 1])
  // a second try would only take as long, say the same, or be what the site asked not to get
  expect(await ask([no('the site did not answer in time')])).toEqual(['slow', 0])
  expect(await ask([{ status: 400 }])).toEqual(['broken', 0])
  expect(await ask([{ status: 401 }])).toEqual(['refused', 0])
  expect(await ask([{ status: 403, body: '<html>' }])).toEqual(['refused', 0])
  expect(await ask([{ status: 200, body: 'no' }])).toEqual(['broken', 0])
  expect(await ask([{ status: 200, body: '{}', truncated: true }])).toEqual(['broken', 0])
  expect(await ask([{ status: 429 }])).toEqual(['busy', 0])
  expect(await ask([Object.assign(new Error('x'), { code: 'limit' })])).toEqual(['limit', 0])
  // after a second failure the next ones are told at once, for half a minute
  const net = make()
  expect(await ask([gone, gone], net)).toEqual(['bridge', 1])
  expect(await ask([gone], net)).toEqual(['bridge', 0])
  t += 30000
  expect(await ask([gone], net)).toEqual([{ a: 1 }, 1])
})

test('every request names the plugin, its version and where to ask', async () => {
  const { makeNet } = require('../lib/sources.js')
  const { version } = require('../plugin.json')
  let seen
  await makeNet({ fetch: async req => { seen = req; return { status: 200, body: '{}' } }, queue: { run: job => job(), pause () {} } })('Wikidata', 'https://x')
  expect(seen.headers).toEqual({ 'user-agent': `Mote-CastAndFacts/${version} (https://mote.watch)` })
})

test('every reason has words of its own, and only an unknown one blames the connection', () => {
  const V = require('../lib/views.js')
  const said = why => JSON.stringify(V.creditsScreen({ people: [], loading: false, error: { source: 'Wikidata', why }, value: [] }))
  const all = ['bridge', 'slow', 'error', 'refused', 'broken', 'busy', 'limit'].map(said)
  expect(new Set(all).size).toBe(7)
  for (const s of all) expect(s).not.toContain('Check the connection')
  for (const why of ['failed', undefined, 'toString']) expect(said(why)).toContain('Could not reach Wikidata. Check the connection.')
})
