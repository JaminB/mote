import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { stremio, gestdown, searchAll, pickTitle, decode } = require('../lib/providers.js')
const { deriveTerms } = require('../lib/terms.js')
const { hosts } = require('../plugin.json')

// Trimmed from real answers for openly licensed titles.
const SERIES = { metas: [{ id: 'tt1748166', name: 'Pioneer One', releaseInfo: '2010' }] }
const SUBS = {
  subtitles: [
    { id: '3691121', url: 'https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/1952341864', lang: 'eng', subtitleFileName: 'Pioneer.One.S01E01.Xvid-VODO.srt', movieReleaseName: 'Pioneer.One.S01E01.Xvid-VODO' },
    { id: '1', url: 'https://elsewhere.example/file/1', lang: 'eng', subtitleFileName: 'x.srt' },
    { id: '2', url: 'https://subs5.strem.io.example/file/1', lang: 'eng', subtitleFileName: 'x.srt' },
    { id: '3', url: 'https://subs5.strem.io/en/3', lang: 'fre', subtitleFileName: 'x.fr.SDH.srt' },
    { id: '4', url: 'https://subs5.strem.io/en/4', lang: 'zzz', subtitleFileName: 'x' },
    null
  ]
}
const SHOWS = { shows: [{ id: '6afutMULBanLfdKn5RfBiZ', name: 'Pioneer One' }] }
const GEST = {
  matchingSubtitles: [
    { subtitleId: '3FdNiCrQALG46RCNShahzz', version: 'VODO', completed: true, hearingImpaired: true, downloadUri: '/subtitles/download/3FdNiCrQALG46RCNShahzz', qualities: ['720p'] },
    { subtitleId: 'b', version: 'half', completed: false, downloadUri: '/subtitles/download/b' },
    { subtitleId: 'c', version: 'odd', completed: true, downloadUri: '@evil.example/x' }
  ]
}
const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHello\n'

function net (routes) {
  const calls = []
  return {
    calls,
    async fetch (req) {
      assert.ok(hosts.includes(new URL(req.url).hostname), 'only declared hosts: ' + req.url)
      calls.push(req.url)
      const hit = Object.entries(routes).find(([k]) => req.url.includes(k))
      if (!hit) return { status: 404, body: '"not found"' }
      if (hit[1] instanceof Error) throw hit[1]
      if (typeof hit[1] === 'number') return { status: hit[1], body: '<html>' }
      return { status: 200, truncated: false, body: req.as === 'bytes' ? new TextEncoder().encode(hit[1]) : JSON.stringify(hit[1]) }
    }
  }
}
const episode = deriveTerms({ show: 'Pioneer One', season: 1, episode: 1 })
const film = x => ({ ...deriveTerms({ title: 'Sintel', year: 2010 }), ...x })

test('an episode: title to id to list, and only files on the approved host', async () => {
  const ctx = net({ '/catalog/series/top/search=Pioneer%20One.json': SERIES, '/subtitles/series/tt1748166:1:1.json': SUBS })
  const { rows } = await stremio.search(episode, 'en', ctx)
  assert.deepEqual(rows.map(r => [r.key, r.lang, r.hi]), [['stremio:3691121', 'en', false], ['stremio:3', 'fr', true]])
})

test('a known id skips the title search', async () => {
  const ctx = net({ '/subtitles/movie/tt1727587.json': { subtitles: [] } })
  await stremio.search(film({ imdb: 'tt1727587' }), 'en', ctx)
  assert.equal(ctx.calls.length, 1)
})

test('a title is taken only when exactly one fits; anything else is asked', () => {
  const metas = [{ id: 'tt0000001', name: 'Sintel', releaseInfo: '1999' }, { id: 'tt0000002', name: 'Sintel', releaseInfo: '2011' }, { id: 'tt0000003', name: 'Sintel 2', releaseInfo: '2010' }, { id: 'bad', name: 'Sintel' }]
  assert.deepEqual(pickTitle(metas, film()), { id: 'tt0000002' })
  assert.deepEqual(pickTitle(metas, film({ year: null })).candidates.map(c => c.id), ['tt0000001', 'tt0000002', 'tt0000003'])
  // same name, wrong year: another film
  assert.equal(pickTitle(metas.slice(0, 1), film()).id, undefined)
  const near = [{ id: 'tt0000004', name: 'Sintel', releaseInfo: '2010' }, metas[1]]
  assert.deepEqual(pickTitle(near, film()), { id: 'tt0000004' })
  assert.deepEqual(pickTitle(SERIES.metas, { ...episode, year: 2014 }), { id: 'tt1748166' })
  assert.deepEqual(pickTitle(undefined, film()), { candidates: [], ambiguous: false })
  assert.deepEqual(pickTitle([{ id: ['tt0000001'], name: 'Sintel' }, { id: 'tt0000002', name: { a: 1 }, releaseInfo: {} }], film()).candidates, [{ id: 'tt0000002', name: '', year: null }])
})

test('Gestdown: finished episodes only, and only its own download addresses', async () => {
  const ctx = net({ '/shows/search/Pioneer%20One': SHOWS, '/subtitles/get/6afutMULBanLfdKn5RfBiZ/1/1/en': GEST })
  const { rows } = await gestdown.search(episode, 'en', ctx)
  assert.deepEqual(rows.map(r => [r.name, r.hi, r.url]), [['VODO 720p', true, 'https://api.gestdown.info/subtitles/download/3FdNiCrQALG46RCNShahzz']])
  assert.deepEqual((await gestdown.search(film(), 'en', net({}))).rows, [])
  assert.deepEqual((await gestdown.search(episode, 'en', net({}))).rows, []) // 404: no such show
})

test('the backup is asked only when the first has nothing in the language, or fails', async () => {
  const routes = { '/catalog/series/': SERIES, '/subtitles/series/': SUBS, '/shows/search/': SHOWS, '/subtitles/get/': GEST }
  const first = net(routes)
  await searchAll(episode, 'en', first)
  assert.ok(!first.calls.some(u => u.includes('gestdown')))
  const other = await searchAll(episode, 'de', net(routes))
  assert.deepEqual([...new Set(other.rows.map(r => r.provider))], ['stremio', 'gestdown'])
  const failed = await searchAll(episode, 'en', net({ ...routes, '/subtitles/series/': 429 }))
  assert.deepEqual(failed.rows.map(r => r.provider), ['gestdown'])
  assert.match(failed.errors[0], /OpenSubtitles \(Stremio\) is limiting requests/)
})

test('failures are reported, never thrown', async () => {
  const down = await searchAll(episode, 'en', net({ '/catalog/': 503, '/shows/': new Error('the site could not be reached') }))
  assert.match(down.errors[0], /answered with an error \(503\)/)
  assert.match(down.errors[1], /Gestdown: the site could not be reached/)
  const odd = await searchAll(film(), 'en', { fetch: async () => ({ status: 200, body: '<html>' }) })
  assert.match(odd.errors[0], /could not be read/)
})

test('the backup never guesses between shows of one name, nor for an id the user gave', async () => {
  const two = { metas: [{ id: 'tt0000001', name: 'Pioneer One', releaseInfo: '1978' }, ...SERIES.metas] }
  const ctx = net({ '/catalog/series/': two, '/shows/search/': SHOWS, '/subtitles/get/': GEST })
  const out = await searchAll(episode, 'en', ctx)
  assert.deepEqual([out.rows.length, out.candidates.length], [0, 2])
  assert.ok(!ctx.calls.some(u => u.includes('gestdown')))
  const typed = net({ '/shows/search/': SHOWS, '/subtitles/get/': GEST })
  assert.deepEqual((await searchAll({ ...episode, imdb: 'tt0000002', chosen: 'typed', sure: false }, 'en', typed)).rows, [])
})

test('a long list in one language does not push out another, and odd rows do not spoil the rest', async () => {
  const row = (id, lang) => ({ id, url: 'https://subs5.strem.io/' + id, lang, subtitleFileName: 'x' })
  const subtitles = [{ id: { toString: 1, valueOf: 1 }, url: 'https://subs5.strem.io/x', lang: 'eng' }, { ...row('l', {}) }, ...Array.from({ length: 700 }, (_, i) => row('e' + i, 'eng')), row('s', 'spa')]
  const { rows } = await stremio.search(film({ imdb: 'tt1727587' }), 'es', net({ '/subtitles/movie/': { subtitles } }))
  assert.equal(rows.filter(r => r.lang === 'es').length, 1)
  assert.equal(rows.filter(r => r.lang === 'en').length, 200)
})

test('candidates are dropped once the backup has rows', async () => {
  const out = await searchAll(episode, 'en', net({ '/catalog/series/': { metas: [{ id: 'tt0000009', name: 'Pioneers' }] }, '/shows/search/': SHOWS, '/subtitles/get/': GEST }))
  assert.equal(out.rows.length, 1)
  assert.deepEqual(out.candidates, [])
})

test('downloads: text, refused when too large or an error', async () => {
  const row = { url: 'https://subs5.strem.io/en/3' }
  assert.equal(await stremio.download(row, net({ '/en/3': SRT })), SRT)
  await assert.rejects(stremio.download(row, net({})), /404/)
  // more text than Mote takes would stop the plugin
  assert.equal((await stremio.download(row, net({ '/en/3': 'x'.repeat(400000) }))).length, 400000)
  await assert.rejects(stremio.download(row, net({ '/en/3': 'x'.repeat(400001) })), /too large/)
  let asked
  await stremio.download(row, { fetch: async req => { asked = req; return { status: 200, body: new Uint8Array() } } })
  assert.deepEqual([asked.as, asked.maxBytes, asked.timeoutMs], ['bytes', 1500000, 20000])
  await assert.rejects(gestdown.download(row, { fetch: async () => ({ status: 200, truncated: true, body: new Uint8Array() }) }), /too large/)
})

test('files that are not UTF-8 are read too', () => {
  assert.equal(decode(new TextEncoder().encode('é')), 'é')
  assert.equal(decode(Uint8Array.of(0x63, 0xe9)), 'cé')
  const russian = new TextEncoder().encode('Привет, как дела')
  assert.equal(decode(Uint8Array.of(...russian, 0xff), 'ru'), 'Привет, как дела\ufffd') // one damaged byte
  assert.equal(decode(Uint8Array.of(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2), 'ru'), 'Привет')
  assert.equal(decode(Uint8Array.of(0xff, 0xfe, 0x61, 0)), 'a')
  assert.equal(decode(Uint8Array.of(0xfe, 0xff, 0, 0x61)), 'a')
})
