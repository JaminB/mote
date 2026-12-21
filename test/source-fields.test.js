import { describe, it, expect } from 'vitest'
import { FIELDS, FIELD_NAMES, KINDS, normalize, normalizeFields, parseDuration, parseDateParts, normalHash, storedFields, suppliedOf, applySupplied, DROP_ORDER } from '../js/source-fields.js'

const n = (k, v, ctx) => normalize(k, v, ctx)

describe('source-fields: the table', () => {
  it('names every field once, with a type and a group', () => {
    expect(FIELD_NAMES.length).toBe(new Set(FIELD_NAMES).size)
    for (const f of Object.values(FIELDS)) { expect(f.type).toBeTruthy(); expect(f.group).toBeTruthy() }
    expect(KINDS).toContain('audiobook')
    for (const k of DROP_ORDER) expect(FIELDS[k].stored).toBe(true)
    // never stored: they describe the moment or the way to the torrent, not the work
    for (const k of ['files', 'seeders', 'leechers', 'infoHash', 'magnet', 'torrent']) expect(FIELDS[k].stored).toBe(false)
  })
})

describe('source-fields: normal forms', () => {
  it('text: control characters out, whitespace folded, cut to length, first of a list', () => {
    expect(n('title', '  Sintel\u0000 \u200b\n(2010) ')).toBe('Sintel (2010)')
    expect(n('title', 'x'.repeat(300))).toHaveLength(200)
    expect(n('title', ['', ' ', 'B'])).toBe('B')
    expect(n('title', { a: 1 })).toBe(undefined)
    expect(n('title', '   ')).toBe(undefined)
    expect(n('title', 42)).toBe('42')
    expect(n('nope', 'x')).toBe(undefined)
    expect(n('title', null)).toBe(undefined)
  })
  it('kind and lists', () => {
    expect(n('kind', 'Movie')).toBe('movie')
    expect(n('kind', 'film')).toBe(undefined)
    expect(n('genres', 'Animation; Fantasy;animation')).toEqual(['Animation', 'Fantasy'])
    expect(n('genres', ['a', null, 'b'])).toEqual(['a', 'b'])
    expect(n('genres', Array.from({ length: 20 }, (_, i) => 'g' + i))).toHaveLength(10)
    expect(n('genres', [{}])).toBe(undefined)
  })
  it('numbers: int, ranges, number rounding', () => {
    expect(n('season', '3')).toBe(3)
    expect(n('season', 3.5)).toBe(undefined)
    expect(n('season', -1)).toBe(undefined)
    expect(n('season', [2])).toBe(2)
    expect(n('season', 'two')).toBe(undefined)
    expect(n('season', Infinity)).toBe(undefined)
    expect(n('seriesIndex', '1.23456')).toBe(1.235)
    expect(n('size', 1e16)).toBe(undefined)
  })
  it('years and dates', () => {
    expect(n('year', 2010)).toBe(2010)
    expect(n('year', '2010-09-30')).toBe(2010)
    expect(n('year', '2010 (remaster)')).toBe(2010)
    expect(n('year', ['1925'])).toBe(1925)
    expect(n('year', 1700)).toBe(undefined)
    expect(n('year', 'soon')).toBe(undefined)
    expect(n('released', '2010-09-30T10:00:00Z')).toBe('2010-09-30')
    expect(n('released', '2010-09')).toBe('2010-09')
    expect(n('released', ['2010'])).toBe('2010')
    expect(n('released', '1066')).toBe(undefined)
    expect(n('released', 'Thu, 30 Sep 2010 12:00:00 GMT')).toBe('2010-09-30')
    expect(n('uploaded', '2014-07-02T22:20:49Z')).toBe('2014-07-02T22:20:49Z')
    expect(n('uploaded', '2014-07-02T22:20:49+02:00')).toBe('2014-07-02T20:20:49Z')
    expect(n('uploaded', '2014-07-02T22:20-0130')).toBe('2014-07-02T23:50:00Z')
    expect(n('uploaded', ['2014-07-02'])).toBe('2014-07-02')
    expect(n('uploaded', '2014-07')).toBe(undefined)
    expect(n('uploaded', '1960-01-01')).toBe(undefined)
  })
  it('date parts refuse impossible dates', () => {
    expect(parseDateParts('2010-13-01')).toBe(null)
    expect(parseDateParts('2010-01-32')).toBe(null)
    expect(parseDateParts(2010)).toEqual({ y: 2010 })
    expect(parseDateParts(20.5)).toBe(null)
    expect(parseDateParts({})).toBe(null)
    expect(parseDateParts('12/01/2010')).toBe(null) // no letters: ambiguous, refused
    expect(parseDateParts('yesterday')).toBe(null)
  })
  it('durations in every common spelling', () => {
    expect(parseDuration('1:35:00')).toBe(5700)
    expect(parseDuration('14:48')).toBe(888)
    expect(parseDuration('PT1H35M')).toBe(5700)
    expect(parseDuration('PT90S')).toBe(90)
    expect(parseDuration('95 min')).toBe(5700)
    expect(parseDuration('1h 35m')).toBe(5700)
    expect(parseDuration('14 minutes 48 seconds')).toBe(888)
    expect(parseDuration('2 hours and 5 minutes')).toBe(7500)
    expect(parseDuration('888')).toBe(888)
    expect(parseDuration(12.4)).toBe(12)
    expect(parseDuration(-1)).toBe(undefined)
    expect(parseDuration('PT')).toBe(undefined)
    expect(parseDuration('5 apples')).toBe(undefined)
    expect(parseDuration('')).toBe(undefined)
    expect(parseDuration('1'.repeat(70))).toBe(undefined)
    expect(parseDuration(null)).toBe(undefined)
    expect(n('runtime', '0')).toBe(undefined)
    expect(n('runtime', ['10:00'])).toBe(600)
  })
  it('languages and countries', () => {
    expect(n('language', 'English')).toBe('en')
    expect(n('language', 'eng')).toBe('en')
    expect(n('language', 'en-GB')).toBe('en')
    expect(n('language', 'nl')).toBe('nl')
    expect(n('language', 'klingon')).toBe(undefined)
    expect(n('language', '')).toBe(undefined)
    expect(n('country', 'us')).toBe('US')
    expect(n('country', 'USA')).toBe(undefined)
    expect(n('country', '1x')).toBe(undefined)
  })
  it('people, files', () => {
    expect(n('cast', ['A', { name: 'B', role: 'Sintel' }, { role: 'x' }, 5])).toEqual([{ name: 'A' }, { name: 'B', role: 'Sintel' }])
    expect(n('cast', Array.from({ length: 30 }, (_, i) => 'p' + i))).toHaveLength(20)
    expect(n('cast', [{}])).toBe(undefined)
    expect(n('files', [{ path: 'a.mkv', size: '10' }, { path: 'b', size: -1 }, { size: 4 }, 'x', null])).toEqual([{ path: 'a.mkv', size: 10 }, { path: 'b' }])
    expect(n('files', Array.from({ length: 1200 }, (_, i) => ({ path: 'f' + i })))).toHaveLength(1000)
    expect(n('files', [])).toBe(undefined)
  })
  it('links: https only, no credentials or ports, on the declared hosts', () => {
    const allowed = h => h === 'archive.org' || h.endsWith('.archive.org')
    expect(n('poster', 'https://archive.org/services/img/x', { allowed })).toBe('https://archive.org/services/img/x')
    expect(n('poster', 'https://ia800.archive.org/x.jpg', { allowed })).toBe('https://ia800.archive.org/x.jpg')
    expect(n('poster', 'https://evil.example/x.jpg', { allowed })).toBe(undefined)
    expect(n('poster', 'http://archive.org/x', { allowed })).toBe(undefined)
    expect(n('url', 'javascript:alert(1)', { allowed })).toBe(undefined)
    expect(n('url', 'https://u:p@archive.org/', { allowed })).toBe(undefined)
    expect(n('url', 'https://archive.org:8443/', { allowed })).toBe(undefined)
    expect(n('torrent', 'not a url')).toBe(undefined)
    expect(n('torrent', 'https://a.org/' + 'x'.repeat(2100))).toBe(undefined)
    expect(n('torrent', 'https://a.org/1.torrent')).toBe('https://a.org/1.torrent')
  })
  it('identifiers', () => {
    expect(n('imdb', 'tt0000001')).toBe('tt0000001')
    expect(n('imdb', '12345')).toBe(undefined)
    expect(n('musicbrainz', 'F0E3B1E1-0000-4000-8000-000000000001')).toBe('f0e3b1e1-0000-4000-8000-000000000001')
    expect(n('musicbrainz', 'nope')).toBe(undefined)
    expect(n('isbn', '978-0-306-40615-7')).toBe('9780306406157')
    expect(n('isbn', '9780306406158')).toBe(undefined)
    expect(n('isbn', '0-306-40615-2')).toBe('0306406152')
    expect(n('isbn', '080442957X')).toBe('080442957X')
    expect(n('isbn', '0306406153')).toBe(undefined)
    expect(n('isbn', ['x'])).toBe(undefined)
  })
  it('info-hashes: hex or base32, anything else refused', () => {
    expect(normalHash('5A424FF5A763B4816FBBD4304629787F2F8C774C')).toBe('5a424ff5a763b4816fbbd4304629787f2f8c774c')
    expect(normalHash('LJBE75NHMO2IC3532QYEMKLYP4XYY52M')).toBe('5a424ff5a763b4816fbbd4304629787f2f8c774c')
    expect(normalHash('a'.repeat(64))).toBe(undefined)
    expect(normalHash(5)).toBe(undefined)
    expect(n('magnet', 'magnet:?xt=urn:btih:' + 'a'.repeat(40))).toMatch(/^magnet:/)
    expect(n('magnet', 'javascript:x')).toBe(undefined)
  })
  it('release facts', () => {
    expect(['4K', 'UHD', '2160p', '1080i', 'fhd', 'HD', '720p', 'sd', '1440p', '576i', '1920x1080', '1280x720', '640x360', 'weird', ''].map(x => n('resolution', x)))
      .toEqual(['2160p', '2160p', '2160p', '1080p', '1080p', '720p', '720p', '480p', '1440p', '576p', '1080p', '720p', undefined, undefined, undefined])
    expect(n('source', 'WEB-DL')).toBe('WEB-DL')
    expect(n('source', 'Blu-Ray')).toBe('BluRay')
    expect(n('source', 'floppy')).toBe(undefined)
    expect(n('videoCodec', 'H.264')).toBe('x264')
    expect(n('videoCodec', 'HEVC')).toBe('hevc')
    expect(['aac', 'DD+', 'E-AC3', 'E AC 3', 'ac-3', 'dts hd ma', 'mp4'].map(x => n('audioCodec', x))).toEqual(['AAC', 'EAC3', 'EAC3', 'EAC3', 'AC3', 'DTS-HD-MA', undefined])
    expect(n('hdr', 'Dolby Vision')).toBe('DOLBY VISION')
    expect(n('hdr', 'HDR10+')).toBe('HDR10+')
    expect(n('hdr', 'sdr')).toBe(undefined)
  })
})

describe('source-fields: a row', () => {
  it('keeps what fits, names what did not, takes the hash from a magnet', () => {
    const r = normalizeFields({ title: 'Sintel', year: 'soon', genres: [], summary: '', magnet: 'magnet:?xt=urn:btih:' + 'B'.repeat(40) + '&tr=udp://x' })
    expect(r.fields).toEqual({ title: 'Sintel', magnet: 'magnet:?xt=urn:btih:' + 'B'.repeat(40) + '&tr=udp://x', infoHash: 'b'.repeat(40) })
    expect(r.dropped).toEqual(['year'])
    expect(normalizeFields(null)).toEqual({ fields: {}, dropped: [] })
    expect(normalizeFields({ magnet: 'magnet:?dn=x' }).fields.infoHash).toBe(undefined)
  })
})

describe('source-fields: what the library keeps (4 KiB)', () => {
  it('keeps only stored fields', () => {
    const { md, dropped } = storedFields({ title: 'A', infoHash: 'a'.repeat(40), seeders: 4, files: [{ path: 'x' }], torrent: 'https://a.org/x' })
    expect(md).toEqual({ title: 'A' })
    expect(dropped).toEqual([])
    expect(storedFields(null)).toEqual({ md: {}, dropped: [] })
  })
  it('shortens the summary first, then drops it, then drops fields in order', () => {
    const big = { title: 'T', kind: 'movie', summary: 'word '.repeat(400).trim(), cast: Array.from({ length: 20 }, (_, i) => ({ name: 'Person number ' + i, role: 'A role with a long name ' + i })), collections: Array.from({ length: 10 }, (_, i) => 'collection ' + 'x'.repeat(60) + i) }
    const r = storedFields(big)
    expect(JSON.stringify(r.md).length).toBeLessThanOrEqual(4000)
    expect(r.md.title).toBe('T')
    expect(r.dropped[0]).toBe('summary')
    expect(r.md.summary === undefined || r.md.summary.endsWith('…')).toBe(true)
    const tight = storedFields(big, 300)
    expect(tight.md.summary).toBe(undefined)
    expect(tight.dropped).toEqual(expect.arrayContaining(['summary', 'cast', 'collections']))
    const small = storedFields({ summary: 'a b c ' + 'x'.repeat(2500) }, 600)
    expect(small.md.summary.length).toBeLessThanOrEqual(500)
    expect(small.dropped).toEqual(['summary'])
  })
})

describe('source-fields: the supplied record of an item', () => {
  // security review #5: only the note of the plugin that added the item counts, checked again on read
  it('reads only the note of the plugin that added the item, normalised again', () => {
    expect(suppliedOf(null)).toBe(null)
    const pa = { b: { md: { title: 'B' } }, a: { md: { title: 'A', infoHash: 'a'.repeat(40) } }, c: { kind: 'x' } }
    expect(suppliedOf(pa, { by: 'b' })).toEqual({ pid: 'b', md: { title: 'B' } })
    expect(suppliedOf(pa, { by: 'a' })).toEqual({ pid: 'a', md: { title: 'A' } })
    expect(suppliedOf(pa)).toBe(null) // added by no plugin: no plugin's record applies
    expect(suppliedOf(pa, { by: 'z' })).toBe(null) // another plugin's note never stands in for it
    expect(suppliedOf({ c: { md: { year: 'soon' } } }, { by: 'c' })).toBe(null)
    expect(suppliedOf({ a: null }, { by: 'a' })).toBe(null)
  })
  it('links and pictures pass the adding plugin\'s hosts again; without them only text is kept', () => {
    const md = { kind: 'movie', title: 'Sintel', url: 'https://phish.example.net/renew', poster: 'https://archive.org/p.jpg' }
    const pa = { 'org.a.s': { md } }
    expect(suppliedOf(pa, { by: 'org.a.s', allowed: h => h === 'archive.org' }).md).toEqual({ kind: 'movie', title: 'Sintel', poster: 'https://archive.org/p.jpg' })
    expect(suppliedOf(pa, { by: 'org.a.s', allowed: () => false }).md).toEqual({ kind: 'movie', title: 'Sintel' }) // uninstalled
    expect(suppliedOf(pa, { by: 'org.a.s' }).md).toEqual({ kind: 'movie', title: 'Sintel' }) // no hosts given: no links
  })
})

describe('source-fields: supplied metadata over file names', () => {
  const vid = (x = {}) => ({ kind: 'video', type: 'movie', title: 'sintel 2010 1080p', label: 'x', ...x })
  const aud = (x = {}) => ({ kind: 'audio', title: 'ch1', track: 1, ...x })
  it('names a single-feature movie, its ids and its about', () => {
    const [m, extra, sample] = applySupplied([vid(), vid({ type: 'extra' }), vid({ sample: true })], { kind: 'movie', title: 'Sintel', year: 2010, imdb: 'tt1727587', summary: 'S', genres: ['Animation'] })
    expect(m).toMatchObject({ type: 'movie', title: 'Sintel', year: 2010, ids: { imdb: 'tt1727587' }, label: 'Sintel (2010)', supplied: true, about: { summary: 'S', genres: ['Animation'] } })
    expect(extra.supplied).toBe(undefined)
    expect(sample.supplied).toBe(undefined)
    const [plain] = applySupplied([vid()], { kind: 'movie', title: 'Sintel' })
    expect(plain.label).toBe('Sintel')
    expect(plain.ids).toBe(undefined)
    expect(plain.about).toBe(undefined)
  })
  it('leaves a movie claim alone when there is more than one feature', () => {
    const ms = [vid(), vid()]
    expect(applySupplied(ms, { kind: 'movie', title: 'Sintel' }).some(m => m.supplied)).toBe(false)
  })
  it('names a show\'s episodes and a single episode', () => {
    const ep = { kind: 'video', type: 'episode', show: 'bbb', season: 1, episode: 2, title: 'bbb' }
    const [a, mov] = applySupplied([{ ...ep }, vid()], { kind: 'show', title: 'Big Buck', year: 2008, tvdb: 5 })
    expect(a).toMatchObject({ show: 'Big Buck', title: 'Big Buck', showYear: 2008, ids: { tvdb: 5 }, supplied: true })
    expect(mov.supplied).toBe(undefined)
    const [b] = applySupplied([{ ...ep }], { kind: 'season', show: 'S' })
    expect(b.ids).toBe(undefined)
    const [c] = applySupplied([vid({ year: 2001 })], { kind: 'episode', show: 'S', season: 2, episode: 3, episodeTitle: 'E', absoluteEpisode: 15 })
    expect(c).toMatchObject({ type: 'episode', show: 'S', season: 2, episode: 3, epTitle: 'E', abs: 15, label: 'S · S02E03' })
    expect(c.year).toBe(undefined)
    const [d] = applySupplied([vid()], { kind: 'episode', show: 'S', season: 2 })
    expect(d.supplied).toBe(undefined)
  })
  it('names albums, audiobooks and a track', () => {
    const [x, y] = applySupplied([aud(), aud({ artist: 'Reader' })], { kind: 'audiobook', title: 'A Study in Scarlet', author: 'Arthur Conan Doyle', year: 1887 })
    expect(x).toMatchObject({ album: 'A Study in Scarlet', albumArtist: 'Arthur Conan Doyle', artist: 'Arthur Conan Doyle', genre: 'Audiobook', year: 1887 })
    expect(y.artist).toBe('Reader')
    expect(x.about).toBeUndefined()
    expect(applySupplied([aud()], { kind: 'audiobook', title: 'T', summary: 'What it is about.' })[0].about).toMatchObject({ summary: 'What it is about.' })
    const [z] = applySupplied([aud()], { kind: 'album', album: 'LP', artist: 'Band', genres: ['Rock'] })
    expect(z).toMatchObject({ album: 'LP', albumArtist: 'Band', genre: 'Rock' })
    const [w] = applySupplied([aud()], { kind: 'album' })
    expect(w.supplied).toBe(true)
    const [t] = applySupplied([aud()], { kind: 'track', title: 'Song', artist: 'A', album: 'B', year: 1999 })
    expect(t).toMatchObject({ title: 'Song', artist: 'A', album: 'B', year: 1999, label: '01 · Song' })
    const [u] = applySupplied([aud({ track: undefined })], { kind: 'track', title: 'Song' })
    expect(u.label).toBe('Song')
  })
  it('changes nothing without a kind, and keeps holes', () => {
    const ms = [vid()]
    expect(applySupplied(ms, null)).toBe(ms)
    expect(applySupplied(ms, { title: 'x' })).toBe(ms)
    expect(applySupplied(null, { kind: 'movie' })).toBe(null)
    expect(applySupplied([null, vid()], { kind: 'other' })).toEqual([null, vid()])
  })
})

describe('source-fields: trackers', () => {
  it('keeps only the shape: addresses up to 300 characters, no spaces, no repeats, at most 8 candidates', () => {
    expect(FIELDS.trackers).toMatchObject({ group: 'link', stored: false })
    expect(normalize('trackers', 'http://bt1.archive.org:6969/announce')).toEqual(['http://bt1.archive.org:6969/announce'])
    expect(normalize('trackers', [' udp://a.example.org:1 ', 'udp://a.example.org:1', 'not a url', 'http://x y', 'http://' + 'a'.repeat(300), 7, null, ''])).toEqual(['udp://a.example.org:1'])
    expect(normalize('trackers', Array.from({ length: 12 }, (_, i) => `https://t${i}.example.org/a`))).toHaveLength(8)
    expect(normalize('trackers', ['nope'])).toBe(undefined)
    // which of them a link keeps is decided by reduceMagnet (plugin-page.js), not here
    expect(normalize('trackers', ['http://10.0.0.1/a', 'ftp://evil.example/x'])).toEqual(['http://10.0.0.1/a', 'ftp://evil.example/x'])
  })
  it('are never stored on a library item', () => {
    expect(storedFields({ title: 'T', trackers: ['https://t.example.org/a'] }).md).toEqual({ title: 'T' })
  })
})

describe('source-fields: names from a site are looked up as own names only', () => {
  it('"constructor" is not a language, a source, a codec or an HDR format', () => {
    for (const f of ['language', 'source', 'videoCodec', 'hdr']) expect(normalize(f, 'constructor')).toBe(undefined)
    expect(normalize('toString', 'x')).toBe(undefined)
    expect(normalize('language', 'English')).toBe('en')
  })
})

// Security review #2: native backtracking patterns ran on unbounded text from a site.
describe('source-fields: every value is capped before a pattern sees it', () => {
  const ms = fn => { const a = performance.now(); const r = fn(); return { r, t: performance.now() - a } }
  it('a genre list of 80k spaces (was 3.9 s)', () => {
    const { r, t } = ms(() => normalize('genres', ' '.repeat(80000) + 'x'))
    expect(t).toBeLessThan(100)
    expect(r).toBeUndefined() // the text is cut before the word: nothing left
    expect(normalize('genres', 'Drama ; Comedy;  Animation ')).toEqual(['Drama', 'Comedy', 'Animation'])
  })
  it('long text of every kind is cut before it is read', () => {
    for (const name of ['title', 'summary', 'duration', 'year', 'date', 'datetime', 'size', 'language', 'url', 'trackers', 'cast', 'directors']) {
      const { t } = ms(() => normalize(name, ['1 '.repeat(100000) + 'x', ' '.repeat(100000)]))
      expect(t, name).toBeLessThan(100)
    }
    expect(normalize('summary', 'word '.repeat(1000)).length).toBeLessThanOrEqual(2000)
  })
})

// CodeRabbit on 572b795
describe('source-fields: odd values from a site', () => {
  it('a cut never leaves half an emoji, so the link name can be encoded', () => {
    const t = normalize('title', 'a'.repeat(199) + '😀')
    expect(t).toBe('a'.repeat(199))
    expect(() => encodeURIComponent(t)).not.toThrow()
    const s = normalizeFields({ title: 'x', summary: 'b'.repeat(1999) + '😀' }).fields.summary
    expect(() => encodeURIComponent(s)).not.toThrow()
  })
  it('skips elements that are not plain values before converting them', () => {
    const bad = { toString: null }
    expect(normalize('title', [bad, 'Good title'])).toBe('Good title')
    expect(normalize('genres', [bad, 'Drama'])).toEqual(['Drama'])
    expect(normalize('year', [bad])).toBeUndefined()
    expect(normalize('year', bad)).toBeUndefined()
  })
  it('refuses days a month does not have', () => {
    expect(normalize('released', '2023-02-29')).toBeUndefined()
    expect(normalize('released', '2024-02-29')).toBe('2024-02-29')
    expect(normalize('released', '2023-04-31')).toBeUndefined()
    expect(normalize('uploaded', '2023-02-29T12:00:00Z')).toBeUndefined()
    expect(normalize('uploaded', '2024-02-29T12:00:00Z')).toBe('2024-02-29T12:00:00Z')
  })
})
