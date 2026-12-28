// The whole library: reading all of it through library.query (100 at most, no pages), the pass, the people tab.
import { test, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runPlugin, fakeDeps } from '../../../test/pluginkit.js'
import { parse } from '../../../js/query.js'
import { createIndex } from '../../../js/search.js'
import { itemDetail } from '../../../js/plugin-api.js'
import { world, item, sintel, sparql, statement } from './world.mjs'
const require = createRequire(import.meta.url)
const { titlesOf, showInPath } = require('../lib/pass.js')

afterEach(() => { vi.useRealTimers() })
const GB = 1e9
const film = (n, name = `Invented Film ${n}`, o) => item(n, `${name} (2010)`, [[`${name.replace(/ /g, '.')}.2010.1080p.mkv`, GB + n]], o)

/** A small plugin with only the reading in it, in the real host: every call goes through Mote's own checks. */
async function readAll (library) {
  const file = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
  const deps = fakeDeps()
  const index = createIndex()
  const queries = []
  for (const e of library) { deps.lib.items.set(e.h, e); index.put(e) }
  deps.lib.search = text => { queries.push(text); return index.run(parse(text, Date.now()), {}).map(x => x.h) }
  const p = await runPlugin({
    'plugin.json': { mote: 1, id: 'org.example.reader', name: 'Reader', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js', 'lib/pass.js', 'lib/match.js'], permissions: ['ui', 'library.read'], contributes: { tabs: [{ id: 'r', label: 'r' }] } },
    'lib/pass.js': file('lib/pass.js'),
    'lib/match.js': file('lib/match.js'),
    'main.js': `const { enumerate } = require('./lib/pass.js')
      const query = async t => { await new Promise(r => setTimeout(r, 26)); return mote.library.query(t, { limit: 100 }) }
      exports.view = async () => ({ type: 'text', text: JSON.stringify([...(await enumerate(query)).keys()].map(h => parseInt(h, 16))) })`
  }, { deps })
  try { return { found: JSON.parse((await p.call('view', { tab: 'r', path: '' })).text), queries } } finally { p.close() }
}

test('every film and show is found, with 260 added in one month and 230 of them on one day', async () => {
  const day = Date.UTC(2026, 2, 14, 9)
  const library = [
    ...Array.from({ length: 230 }, (_, n) => film(n + 1, undefined, { added: day + n })),
    ...Array.from({ length: 30 }, (_, n) => film(n + 301, undefined, { added: Date.UTC(2026, 2, 1 + n % 28) })),
    film(401, undefined, { added: Date.UTC(2019, 0, 1) }),
    item(402, 'Pioneer One S01', [['Pioneer.One.S01E01.mkv', GB]], { added: day }),
    item(403, 'Some Band - Songs', [['01 - One.mp3', 5e6], ['02 - Two.mp3', 5e6]], { added: day })
  ]
  const { found, queries } = await readAll(library)
  expect(found.sort((a, b) => a - b)).toEqual(library.slice(0, -1).map(e => parseInt(e.h, 16)).sort((a, b) => a - b))
  expect(queries.length).toBeLessThan(140) // sizes one byte apart: the worst case
  expect(Math.max(...queries.map(q => q.length))).toBeLessThanOrEqual(200)
}, 20000)
test('a small library takes one question', async () => {
  const { found, queries } = await readAll([film(1), film(2)])
  expect([found.length, queries.length]).toEqual([2, 1])
})

/** What the pass makes of one torrent, with Mote's real search. */
async function names (e) {
  const index = createIndex()
  index.put(e)
  const query = async text => { expect(text.length).toBeLessThanOrEqual(200); return index.run(parse(text, Date.now()), {}).map(x => ({ h: x.h })) }
  return (await titlesOf({ ...itemDetail(e, 'x', { files: true }), h: e.h }, Math.floor(e.added / 864e5), query)).map(t => [t.kind, t.title, t.year])
}
test('films, episodes and extras of one torrent are told apart', async () => {
  expect(await names(item(1, 'Pioneer.One.S01.720p', [['Pioneer.One.S01.720p/Pioneer.One.S01E01.Earthfall.mkv', GB], ['Pioneer.One.S01.720p/Pioneer.One.S01E02.The.Man.From.Mars.mkv', GB], ['Pioneer.One.S01.720p/Extras/Making of.mkv', GB / 10]])))
    .toEqual([['show', 'Pioneer One', null]])
  // an episode with a title tag is listed under that tag: the show is in the path
  expect(await names(item(2, 'Pioneer One S01E01', [['Pioneer.One.S01E01.mkv', GB, 'Earthfall']]))).toEqual([['show', 'Pioneer One', null]])
  expect((await names(item(3, 'Mixed pack', [['Mixed pack/Sintel.2010.1080p.mkv', GB], ['Mixed pack/Pioneer.One.S01E01.mkv', GB / 2], ['Mixed pack/Pioneer.One.S01E02.mkv', GB / 2]]))).map(t => t.slice(0, 2)).sort())
    .toEqual([['film', 'Sintel'], ['show', 'Pioneer One']])
  expect(await names(item(4, 'Two films', [['Two films/Sintel.2010.mkv', GB], ['Two films/Invented.Film.2012.mkv', GB]]))).toEqual([['film', 'Sintel', 2010], ['film', 'Invented Film', 2012]])
  expect(await names(item(5, 'Sintel (2010)', [['Sintel (2010)/Sintel.2010.mkv', GB], ['Sintel (2010)/sample.mkv', 9e6]]))).toEqual([['film', 'Sintel', 2010]])
})
test('the show a path names', () => {
  for (const [path, show] of [['Pioneer.One.S01E02.720p.mkv', 'Pioneer One'], ['[grp] Pioneer One - 1x02.mkv', 'Pioneer One'], ['Pioneer One/Season 1/02 - The Man From Mars.mkv', 'Pioneer One'], ['Pioneer.One.S01.720p/02.mkv', 'Pioneer One'], ['02.mkv', ''], ['', '']]) expect(showInPath(path)).toBe(show)
})

/* ---- the plugin itself, with the clock moved by hand ---- */

// messages between the page and the plugin are real; only the clock is the test's
async function pass (ms, step = 100) {
  for (let t = 0; t < ms; t += step) {
    vi.advanceTimersByTime(step)
    for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve))
  }
}
const clock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.UTC(2026, 5, 1) })

test('off: nothing is asked until a title is opened; the tab says so', async () => {
  clock()
  const w = await world({ library: [film(1, 'Sintel')] })
  try {
    expect(await w.tab().text()).toContain("Nothing looked up yet. Open cast & facts on a film or show, or turn on look up the whole library in this plugin's settings.")
    await pass(60000, 1000)
    expect(w.log).toEqual([])
  } finally { w.close() }
})

test('on: every title is looked up behind the screen, slowly, and the tab shows whom you have', async () => {
  clock()
  const over = [
    [/cinemeta/, url => { const n = /Film%20(\d+)/.exec(url)?.[1]; return { metas: [n ? { imdb_id: 'tt100000' + n, name: 'Invented Film ' + n, releaseInfo: '2010' } : { imdb_id: 'tt1727587', name: 'Sintel', releaseInfo: '2010' }] } }],
    [/sparql.*tt10000/, url => { const n = /tt100000(\d)/.exec(url)[1]; return sparql([statement('Q90' + n, 'P161', 'Q540456', 'Halina Reijn'), statement('Q90' + n, 'P577', '2010-01-01T00:00:00Z', 'x'), { i: 'http://www.wikidata.org/entity/Q90' + n, iLabel: 'Invented Film ' + n }]) }]
  ]
  const w = await world({ settings: null, over, library: [film(1, 'Sintel', { added: Date.UTC(2026, 4, 30) }), ...[2, 3, 4, 5, 6, 7, 8, 9].map(n => film(n)), item(20, 'Unknown thing', [['Unknown.Thing.2011.mkv', GB]])] })
  const at = []
  let most = 0
  let open = 0
  const fetch = w.deps.net.fetch
  w.deps.net.fetch = async (...a) => { at.push(Date.now()); most = Math.max(most, ++open); try { return await fetch(...a) } finally { open-- } }
  try {
    const home = w.tab()
    expect(await home.text()).toContain('Looking up your library…')
    expect(at).toEqual([])
    await pass(12000)
    expect(at.length).toBeGreaterThan(2)
    await pass(120000)
    // never more than 40 requests in any minute, never more than 2 at once
    expect(Math.max(...at.map(t => at.filter(x => x >= t && x < t + 60000).length))).toBeLessThanOrEqual(40)
    expect(most).toBeLessThanOrEqual(2)
    const v = await home.text()
    expect(v).toContain('The cast and crew of 9 films and shows in your library.')
    expect(v).toContain('1 could not be matched')
    expect(v).toMatch(/most in your library.*Halina Reijn.*9 titles/)
    // the person, and from there a title of theirs and back
    const who = await w.tab('p/Q540456').text()
    expect(who).toMatch(/"text":"in your library","count":9/)
    expect(who).toContain('"route":"t/Q925587"')
    const t = await w.tab('t/Q925587').text()
    expect(t).toContain('"label":"Halina Reijn"') // back to where it came from
    expect(t).toContain(`"open":"${'1'.padStart(40, '0')}"`)
    expect(t).toContain('in 8 more of yours')
    // the panel says so too, and says nothing where there is nothing
    const p = await w.panel(sintel).text()
    expect(p).toContain('"in 8 more of yours"')
    expect(p.split('more of yours').length).toBe(2)
    // finding a person, and what could not be matched
    await home.press('find', null, { q: 'reijn' })
    expect(await home.text()).toMatch(/"title":"people".*Halina Reijn/)
    await home.press('find', null, { q: 'xyz' })
    expect(await home.text()).toContain('Nobody called xyz in your library.')
    const missing = await w.tab('missing').text()
    expect(missing).toMatch(/Unknown Thing.*no title found/i)
    const route = /"route":"(t\/k-[a-z0-9]+)"/.exec(missing)[1]
    expect(await w.tab(route).text()).toContain('Nothing found for')
    expect((await w.kv().keys?.() ?? []).length).toBeLessThanOrEqual(45)
    // a torrent taken out of the library: its people count for one title less
    expect(await w.tab('t/Q1').text()).toContain('That is not in your library any more.')
  } finally { w.close() }
})

test('without a network the pass waits instead of calling every title unknown', async () => {
  clock()
  const w = await world({ settings: null, over: [[/./, new Error('offline')]], library: [film(1), film(2)] })
  try {
    await w.tab().view()
    await pass(4 * 60000, 1000)
    expect(w.log.length).toBeLessThanOrEqual(2)
    expect(await w.tab().text()).not.toContain('could not be matched')
  } finally { w.close() }
})
