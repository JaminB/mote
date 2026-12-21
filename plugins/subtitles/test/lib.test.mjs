import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { deriveTerms, applyForm, normTitle, imdbIn, shownTitle } = require('../lib/terms.js')
const { toTag, langName, otherLang, LANGUAGES } = require('../lib/lang.js')
const { rankRows, flagsIn } = require('../lib/rank.js')
const { remember, recall, forget, KEEP, MAX_TEXT } = require('../lib/remember.js')
const { buildPanelView, MAX_ROWS } = require('../lib/panel.js')
const manifest = require('../plugin.json')

test('terms: a film, an episode, and a file Mote knows nothing about', () => {
  assert.deepEqual(deriveTerms({ title: 'Sintel', year: 2010, file: 'x/Sintel.2010.mkv', season: null, episode: null, imdb: null }),
    { kind: 'movie', title: 'Sintel', year: 2010, season: null, episode: null, imdb: '', file: 'Sintel.2010.mkv', extra: false, chosen: '', sure: true })
  assert.equal(deriveTerms({ title: 'Sintel', type: 'extra' }).extra, true)
  const e = deriveTerms({ show: 'Pioneer One', title: 'Earthfall', season: 1, episode: 0 })
  assert.deepEqual([e.kind, e.title, e.season, e.episode], ['episode', 'Pioneer One', 1, 0])
  assert.equal(deriveTerms({ file: 'Big_Buck.Bunny.mp4' }).title, 'Big Buck Bunny')
  assert.equal(deriveTerms(undefined).title, '')
})

test('the form overrides the terms, and an old id does not survive a new title or kind', () => {
  const t = deriveTerms({ title: 'Sintel', imdb: 'tt1727587' })
  assert.equal(applyForm(t, { title: 'Sintel' }).imdb, 'tt1727587')
  assert.equal(applyForm(t, { title: 'Sintel', year: '2010' }).imdb, '') // a corrected year means another title
  assert.equal(applyForm(t, { title: 'Other' }).imdb, '')
  assert.equal(applyForm(t, { title: 'Sintel', season: '1', episode: '2' }).imdb, '')
  const byId = applyForm(t, { title: 'https://www.imdb.com/title/tt1748166/', season: '1', episode: '1' })
  assert.deepEqual([byId.imdb, byId.title, byId.kind], ['tt1748166', 'Sintel', 'episode'])
  // the typed id stays in the form, survives being sent again, and goes when a title is typed
  assert.equal(shownTitle(byId), 'tt1748166')
  const again = applyForm(byId, { title: 'tt1748166', season: '1', episode: '1' })
  assert.deepEqual([again.imdb, again.sure], ['tt1748166', false])
  assert.deepEqual([applyForm(byId, { title: 'Sintel', season: '1', episode: '1' }).imdb, applyForm(byId, { title: 'Sintel' }).sure], ['', true])
  assert.deepEqual([applyForm(t, { title: 'x', year: 'soon' }).year, applyForm(t, { title: 'x', season: '1' }).kind], [null, 'movie'])
  assert.equal(imdbIn('tt12'), '')
})

test('titles are compared without case, accents, punctuation or a leading "the"', () => {
  assert.equal(normTitle('The Café & Bar: Part 2'), normTitle('cafe and bar part 2'))
  assert.notEqual(normTitle('Sintel'), normTitle('Sintels'))
  assert.equal(normTitle('映画'), '映画')
})

test('languages: every code has one owner, and the settings only offer known ones', () => {
  const codes = LANGUAGES.flatMap(l => [l.tag.toLowerCase(), ...l.codes])
  assert.equal(new Set(codes).size, codes.length)
  assert.deepEqual([toTag('fra'), toTag('fre'), toTag('pob'), toTag('pt-BR'), toTag('xx'), toTag(null)], ['fr', 'fr', 'pt-BR', 'pt-BR', '', ''])
  assert.equal(langName('de'), 'German')
  for (const o of manifest.contributes.settings[0].options) assert.equal(langName(o.value), o.label)
})

test('a file name that gives another language is noticed', () => {
  assert.equal(otherLang('sintel.he.srt', 'en'), 'he')
  assert.deepEqual(['sintel_en.srt', 'Film.HI.srt', 'Film.VODO.srt', 'x.eng.srt', undefined].map(n => otherLang(n, 'en')), ['', '', '', '', ''])
  assert.equal(otherLang('film.pt.srt', 'pt-BR'), '')
  assert.deepEqual(['Say.No.srt', 'find.it.srt', 'Say.De.srt'].map(n => otherLang(n, 'en')), ['', '', ''])
  const rows = [{ key: 'a', provider: 'stremio', lang: 'en', name: 'sintel', maybe: 'he' }, { key: 'b', provider: 'stremio', lang: 'en', name: 'x', maybe: '' }]
  assert.deepEqual(rankRows(rows, { lang: 'en', file: 'Sintel.mp4', hearing: 'avoid' }).map(r => r.key), ['b', 'a'])
  assert.match(seen({ rows }), /may be Hebrew/)
})

test('marks in names are found, but not inside words', () => {
  assert.deepEqual(flagsIn('Film.2010.SDH.srt'), { hi: true, forced: false })
  assert.deepEqual(flagsIn('Film.en.HI.srt'), { hi: true, forced: false })
  assert.deepEqual(flagsIn('Film.HI.srt', 'hi'), { hi: false, forced: false })
  assert.deepEqual(flagsIn('Film.forced.srt'), { hi: false, forced: true })
  assert.deepEqual(flagsIn('Hi.There.Accent.Reinforced.hi.srt'), { hi: false, forced: false })
})

test('ranking: language only, same release first, forced last, hearing impaired as asked', () => {
  const row = (key, name, x) => ({ key, name, lang: 'en', hi: false, forced: false, ...x })
  const rows = [row('other', 'Film.2010.DVDRip-ABC'), row('hi', 'Film.2010.1080p.WEB-XYZ', { hi: true }), row('forced', 'Film.2010.1080p.WEB-XYZ', { forced: true }), row('same', 'Film.2010.1080p.WEB-XYZ'), row('fr', 'Film', { lang: 'fr' })]
  const keys = hearing => rankRows(rows, { lang: 'en', file: 'Film.2010.1080p.WEB-XYZ.mkv', hearing }).map(r => r.key)
  assert.deepEqual(keys('avoid'), ['same', 'other', 'hi', 'forced'])
  assert.deepEqual(keys('prefer'), ['hi', 'same', 'other', 'forced'])
  assert.deepEqual(keys('allow'), ['hi', 'same', 'other', 'forced'])
})

function store (max = Infinity) {
  const m = new Map()
  return {
    m,
    async get (k) { return m.has(k) ? structuredClone(m.get(k)) : null },
    async set (k, v) {
      const rest = [...m].filter(([x]) => x !== k && x !== 'order').length
      if (k !== 'order' && rest >= max) throw new Error('storage is full')
      m.set(k, structuredClone(v))
    },
    async delete (k) { m.delete(k) },
    async keys () { return [...m.keys()] }
  }
}

test('remembering keeps the newest, makes room when storage is full, and leaves out huge files', async () => {
  const kv = store()
  for (let i = 0; i < KEEP + 2; i++) await remember(kv, 'h', i, { text: 't' + i })
  assert.equal(await recall(kv, 'h', 0), null)
  assert.equal((await recall(kv, 'h', KEEP + 1)).text, 't' + (KEEP + 1))
  assert.equal(kv.m.size, KEEP + 1)
  await forget(kv, 'h', KEEP + 1)
  assert.equal(await recall(kv, 'h', KEEP + 1), null)
  const small = store(2)
  for (let i = 0; i < 4; i++) await remember(small, 'h', i, { text: 't' })
  assert.deepEqual(await small.get('order'), ['sub:h:3', 'sub:h:2'])
  // too long to keep: the older choice for that file must not come back in its place
  await remember(kv, 'h', 5, { text: 'old' })
  assert.equal(await remember(kv, 'h', 5, { text: 'x'.repeat(MAX_TEXT + 1) }), false)
  assert.equal(await recall(kv, 'h', 5), null)
  // entries another tab's write dropped from the order are still cleaned up
  await kv.set('order', [])
  for (let i = 20; i < 20 + KEEP; i++) await remember(kv, 'h', i, { text: 't' })
  assert.equal(kv.m.size, KEEP + 1)
  await assert.rejects(remember(store(0), 'h', 1, { text: 't' }), /full/)
})

const state = x => ({ terms: deriveTerms({ title: 'Sintel' }), lang: 'en', hearing: 'avoid', searching: false, searched: true, rows: [], candidates: [], errors: [], message: '', active: null, saved: null, ...x })
const seen = x => JSON.stringify(buildPanelView(state(x)))

test('the panel says what happened in each state', () => {
  assert.match(seen({ searching: true, searched: false }), /Searching for subtitles/)
  assert.match(seen(), /No subtitles found/)
  assert.doesNotMatch(seen({ errors: ['X failed.'] }), /No subtitles found/)
  assert.match(seen({ errors: ['X failed.'] }), /X failed/)
  assert.match(seen({ rows: [{ key: 'a', provider: 'stremio', lang: 'fr', name: 'n', hi: false, forced: false }] }), /Nothing in English. Found in: French/)
  assert.match(seen({ candidates: [{ id: 'tt1234567', name: 'Other', year: null }] }), /which one is it.*year unknown/)
  const sub = { key: 'a', label: 'Sintel.en', offset: -0.5 }
  assert.match(seen({ saved: sub }), /use again/)
  const on = seen({ active: sub, saved: sub, rows: [{ key: 'a', provider: 'stremio', lang: 'en', name: 'n', hi: true, forced: false }] })
  assert.match(on, /0\.5 s earlier\)/)
  assert.match(on, /hearing impaired.*"showing"/)
  assert.doesNotMatch(on, /use again/)
})

test('the form gives way to the results until the user asks for it', () => {
  const rows = [{ key: 'a', provider: 'stremio', lang: 'en', name: 'n', hi: false, forced: false }]
  assert.match(seen(), /"form"/)
  assert.doesNotMatch(seen({ rows }), /"form"/)
  assert.match(seen({ rows }), /Sintel · English.*change search/)
  assert.match(seen({ rows, terms: deriveTerms({ show: 'Pioneer One', season: 1, episode: 2 }) }), /Pioneer One · S1 E2 · English/)
  assert.match(seen({ rows, editing: true }), /"form"/)
  // a first search must not put up a form its results would take away again
  assert.doesNotMatch(seen({ searching: true, searched: false }), /"form"/)
  assert.match(seen({ rows, downloading: 'a' }), /downloading\.\.\./)
  assert.match(seen({ rows, terms: { ...deriveTerms({ title: 'Sintel' }), chosen: 'picked' } }), /other titles/)
})

test('the panel lists a bounded number of rows', () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ key: 'k' + i, provider: 'stremio', lang: 'en', name: 'n' + i, hi: false, forced: false }))
  const list = buildPanelView(state({ rows })).children.at(-1)
  assert.equal(list.children.length, MAX_ROWS)
  assert.match(list.title, /best 40 of 60/)
})
