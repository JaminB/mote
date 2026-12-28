// The sites as the tests see them: answers trimmed from real ones for Sintel and Pioneer One (all else invented),
// and Mote's library with its real search. No test touches the network.
import { fileURLToPath } from 'node:url'
import { runPlugin, fakeDeps, readPluginDir } from '../../../test/pluginkit.js'
import { check } from '../../../js/plugin-view.js'
import { derive } from '../../../js/library.js'
import { parse } from '../../../js/query.js'
import { createIndex } from '../../../js/search.js'
import { playerMedia } from '../../../js/plugin-page.js'
import { readFileSync } from 'node:fs'

const DIR = fileURLToPath(new URL('..', import.meta.url))
export const MANIFEST = JSON.parse(readFileSync(DIR + 'plugin.json', 'utf8'))

const E = 'http://www.wikidata.org/entity/'
const P = 'http://www.wikidata.org/prop/'
const cells = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null).map(([k, value]) => [k, { value: String(value) }]))
export const sparql = rows => ({ results: { bindings: rows.map(cells) } })
const FILE = 'http://commons.wikimedia.org/wiki/Special:FilePath/'
export const statement = (i, p, v, vLabel, more = {}) => ({ i: E + i, iLabel: more.of || undefined, p: P + p, v: /^Q\d+$/.test(v) ? E + v : v, vLabel, ...more.row })

const S = 'Q925587'
export const SINTEL = sparql([
  { i: E + S, iLabel: 'Sintel', art: 'Sintel' },
  { i: E + S, iLabel: 'Sintel', v: E + 'Q540456', n: 21 },
  statement(S, 'P577', '2010-09-27T00:00:00Z', '2010-09-27T00:00:00Z'),
  statement(S, 'P725', 'Q540456', 'Halina Reijn', { row: { img: FILE + 'Halina%20Reijn-66123%20%28cropped%29.jpg', roleLabel: 'Sintel' } }),
  statement(S, 'P725', 'Q762701', 'Thom Hoffman', { row: { roleLabel: 'shaman' } }),
  statement(S, 'P57', 'Q35252985', 'Colin Levy'),
  statement(S, 'P86', 'Q2345373', 'Jan Morgenstern'),
  statement(S, 'P840', 'Q67342243', 'Ishtar')
])
const ARTICLE = `Sintel is a 2010 animated fantasy short film. It was made at the Blender Institute.

== Overview ==
The film was made with Blender, a free program for three-dimensional pictures, and shown first in the autumn of 2010.

== Production ==
${Array.from({ length: 8 }, (_, n) => `Paragraph number ${n + 1} about how the film was made by its small team, told at some length.`).join('\n')}

== Plot ==
THE-ENDING: what happens at the very end of the film is told here, from the first scene to the last one.

== References ==
A list of sources that nobody reads in this panel, long enough to be taken for a section of its own.`
const page = o => ({ query: { pages: [o] } })
const commons = title => ({ title: 'File:' + title, imageinfo: [{ width: 250, thumburl: `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/${encodeURIComponent(title.replace(/ /g, '_'))}/120px-${encodeURIComponent(title.replace(/ /g, '_'))}?utm_source=x`, extmetadata: { Artist: { value: '<a href="x">Ada Photographer</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] })
const person = (id, name, character, image) => ({ person: { id, name, ...(image ? { image: { medium: image } } : {}) }, character: { name: character } })

const PIONEER = {
  id: 4908,
  name: 'Pioneer One',
  premiered: '2010-06-16',
  externals: { imdb: 'tt1748166' },
  _embedded: {
    cast: [person(88920, 'James Rich', 'Tom Taylor', 'https://static.tvmaze.com/uploads/images/medium_portrait/25/64000.jpg'), person(88921, 'Alexandra Blatt', 'Sophie Larson')],
    episodes: [
      { id: 309250, season: 1, number: 1, name: 'Earthfall', summary: '<p>SUMMARY-ONE</p>' },
      { id: 309251, season: 1, number: 2, name: 'The Man from Mars', summary: '<p>SUMMARY-TWO</p>' },
      { id: 309252, season: 1, number: 3, name: 'LATER-TITLE', summary: '<p>SUMMARY-THREE</p>' }
    ]
  }
}
export const PERSON = sparql([
  { me: 'Halina Reijn', b: '1975-11-10T00:00:00Z', art: 'Halina Reijn' },
  { w: E + S, wLabel: 'Sintel', k: 'voice', y: 2010, imdb: 'tt1727587', n: 30, roleLabel: 'Sintel' },
  { w: E + 'Q900001', wLabel: 'An Invented Film', k: 'cast', y: 2006, n: 20, roleLabel: 'Ada' }
])

/** url -> what the site answers (a value, { status, body } or a promise). over: [[pattern, answer]] comes first. */
export function sites (over = []) {
  const log = []
  const all = [...over,
    [/sparql.*tt1727587/, SINTEL],
    [/sparql.*tt1748166/, sparql([{ i: E + 'Q623051', iLabel: 'Pioneer One', art: 'Pioneer One' }, statement('Q623051', 'P8600', '4908', '4908')])],
    [/sparql.*wd%3AQ540456/, PERSON],
    [/sparql/, sparql([])],
    [/list=search/, { query: { search: [] } }],
    [/exintro/, page({ title: 'x', extract: 'Halina Reijn (born 10 November 1975) is a Dutch filmmaker. She was an actress. A third sentence.' })],
    [/en\.wikipedia.*Sintel/, page({ title: 'Sintel', extract: ARTICLE })],
    [/en\.wikipedia/, page({ title: 'x', extract: '' })],
    [/commons/, page(commons('Halina Reijn-66123 (cropped).jpg'))],
    [/search\/shows\?q=Pioneer/, [{ show: PIONEER }]],
    [/search\/shows/, []],
    [/shows\/4908/, PIONEER],
    [/episodes\/309251\/guestcast/, [person(5, 'Guest Two', 'a visitor')]],
    [/episodes\/309252\/guestcast/, [person(6, 'GUEST-THREE', 'LATER')]],
    [/guestcast/, []],
    [/episodes\/309251/, PIONEER._embedded.episodes[1]],
    [/tvmaze\.com\/people/, { id: 5, name: 'Guest Two', birthday: '1980-01-02', _embedded: { castcredits: [] } }],
    [/cinemeta.*Sintel/, { metas: [{ imdb_id: 'tt1727587', name: 'Sintel', releaseInfo: '2010' }] }],
    [/cinemeta/, { metas: [] }]
  ]
  const answer = async url => {
    log.push(String(url))
    const hit = all.find(([re]) => re.test(url))
    let a = await (typeof hit[1] === 'function' ? hit[1](url) : hit[1])
    if (a instanceof Error) throw a
    a = a && a.status ? a : { status: 200, body: a }
    return { status: a.status, body: typeof a.body === 'string' ? a.body : JSON.stringify(a.body) }
  }
  return { log, answer }
}

const plain = html => ({ body: { textContent: String(html).replace(/<[^>]*>/g, '') } })
/** An entry of the library, made as Mote makes it. files: [[path, size, tag title]] */
export function item (n, name, files, { added = Date.UTC(2026, 0, 5), imdb = null } = {}) {
  const e = { h: n.toString(16).padStart(40, '0'), n: name, added, s: files.reduce((s, f) => s + f[1], 0), files: files.map(([p, l, title]) => ({ p, l, ...(title ? { x: { title } } : {}) })) }
  if (imdb) e.imdb = imdb
  derive(e)
  return e
}

/** The plugin in Mote's real host, over these sites and this library. */
export async function world ({ over, library = [], settings = { ahead: false, pictures: true }, timers, now, bridge = null } = {}) {
  const net = sites(over)
  const deps = fakeDeps({ parse: plain })
  deps.net = { bridge: () => bridge, fetch: async url => { const a = await net.answer(url); return new Response(a.body, { status: a.status }) } }
  const index = createIndex()
  const add = e => { deps.lib.items.set(e.h, e); index.put(e) }
  library.forEach(add)
  deps.lib.search = text => index.run(parse(text, Date.now()), {}).map(x => x.h)
  const files = readPluginDir(DIR)
  // the second try of a failed request comes at once here; lib.test.mjs has the real wait
  const main = new TextDecoder().decode(files.get('main.js'))
  const quick = main.replace('const AGAIN_MS = 4000', 'const AGAIN_MS = 1')
  if (quick === main) throw new Error('main.js names its wait otherwise')
  files.set('main.js', new TextEncoder().encode(quick))
  const p = await runPlugin(files, { deps, timers, now })
  if (settings) await p.host.setSettings(p.id, settings)
  const checked = async a => check(await p.call('view', a), { hosts: MANIFEST.hosts, assets: new Set(), thumbs: true, perms: new Set(MANIFEST.permissions) })
  const refreshes = () => deps.calls.filter(c => c[0] === 'refresh').length
  const surface = a => ({
    view: () => checked({ ...a, path: a.path ?? '', query: {} }),
    async text () { return JSON.stringify(await this.view()) },
    press: (event, value = null, values = null) => p.call('event', { ...a, event, value, values }),
    /** drawn until nothing is being looked up any more */
    async done () {
      for (let n = 0; n < 200; n++) {
        const v = JSON.stringify(await this.view())
        if (!v.includes('Looking up')) return v
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      throw new Error('it never settled')
    }
  })
  return {
    ...p,
    log: net.log,
    add,
    deps,
    refreshes,
    panel: (media, o = {}) => surface({ panel: 'facts', at: 'player', h: 'a'.repeat(40), i: 0, showing: null, ...o, media: { type: null, title: null, year: null, show: null, season: null, episode: null, epTitle: null, imdb: null, ...media } }),
    panelOf: (e, i = 0, at = 'item') => surface({ panel: 'facts-item', at, h: e.h, i, showing: null, media: playerMedia(e, i) }),
    tab: (path = '') => surface({ tab: 'people', path }),
    kv: () => deps.store.kv(p.id, p.host.get(p.id).rec.data)
  }
}
export const sintel = { type: 'movie', title: 'Sintel', year: 2010, imdb: 'tt1727587' }
export const pioneer = { type: 'episode', title: 'Pioneer One', show: 'Pioneer One', season: 1, episode: 2 }
