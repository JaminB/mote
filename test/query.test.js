import { describe, it, expect } from 'vitest'
import { parse, tokens, fold, normRes, normCodec, normSource, isEmpty } from '../js/query.js'

const NOW = Date.UTC(2026, 11, 18)
const DAY = 86400000
const p = s => parse(s, NOW)

describe('query: text', () => {
  it('folds case and accents, and splits on anything not a letter or digit', () => {
    expect(fold('Amélie')).toBe('amelie')
    expect(tokens('The.Wire.S01E02 — Amélie & 千と千尋')).toEqual(['the', 'wire', 's01e02', 'amelie', '千と千尋'])
    expect(tokens(null)).toEqual([])
  })

  it('plain words, phrases and negation', () => {
    const q = p('alien "the wire" -sample')
    expect(q.terms).toEqual([
      { tokens: ['alien'], phrase: false, field: null, neg: false, raw: 'alien' },
      { tokens: ['the', 'wire'], phrase: true, field: null, neg: false, raw: 'the wire' },
      { tokens: ['sample'], phrase: false, field: null, neg: true, raw: 'sample' }
    ])
    expect(q.filters).toEqual([])
    expect(q.sort).toBeNull()
  })

  it('an unterminated quote runs to the end; empty quotes and a lone dash are nothing', () => {
    expect(p('"blade runner').terms[0]).toMatchObject({ tokens: ['blade', 'runner'], phrase: true })
    expect(p('"" - ').terms).toEqual([])
    expect(isEmpty(p('  '))).toBe(true)
    expect(isEmpty(p('sort:year'))).toBe(true)
    expect(isEmpty(p('x'))).toBe(false)
  })

  it('a word inside quotes with one token is not a phrase', () => {
    expect(p('"alien"').terms[0]).toMatchObject({ tokens: ['alien'], phrase: false })
  })
})

describe('query: fields', () => {
  it('enumerated fields, with aliases and lists', () => {
    expect(p('kind:movies').filters).toEqual([{ field: 'kind', values: ['movie'], neg: false }])
    expect(p('type:tv,film').filters[0].values).toEqual(['show', 'movie'])
    expect(p('-kind:show').filters[0]).toEqual({ field: 'kind', values: ['show'], neg: true })
    expect(p('is:unwatched').filters[0].values).toEqual(['unwatched'])
    expect(p('status:started').filters[0].values).toEqual(['progress'])
    expect(p('disk:keep').filters[0].values).toEqual(['kept'])
  })

  it('resolution, source and codec are normalised', () => {
    expect(p('res:4k,1080').filters[0].values).toEqual(['2160p', '1080p'])
    expect(p('quality:720p').filters[0]).toMatchObject({ field: 'res', values: ['720p'] })
    expect(p('source:WEB-DL').filters[0].values).toEqual(['webdl'])
    expect(p('codec:hevc,h264').filters[0].values).toEqual(['x265', 'x264'])
    expect(normRes('uhd')).toBe('2160p'); expect(normRes('hd')).toBeNull()
    expect(normCodec('H.265')).toBe('x265'); expect(normSource('Blu-Ray')).toBe('bluray')
  })

  it('year ranges', () => {
    expect(p('year:2010').filters[0]).toMatchObject({ min: 2010, max: 2010 })
    expect(p('year:2010..2019').filters[0]).toMatchObject({ min: 2010, max: 2019 })
    expect(p('year:2019..2010').filters[0]).toMatchObject({ min: 2010, max: 2019 })
    expect(p('year:..1999').filters[0]).toMatchObject({ min: -Infinity, max: 1999 })
    expect(p('year:2000..').filters[0]).toMatchObject({ min: 2000, max: Infinity })
    expect(p('year:>2000').filters[0]).toMatchObject({ min: 2001 })
    expect(p('year:>=2000').filters[0]).toMatchObject({ min: 2000 })
    expect(p('year:<2000').filters[0]).toMatchObject({ max: 1999 })
    expect(p('year:<=2000').filters[0]).toMatchObject({ max: 2000 })
  })

  it('sizes, a bare number being gigabytes', () => {
    expect(p('size:>2gb').filters[0]).toMatchObject({ field: 'size', min: 2e9 + 1 })
    expect(p('size:<700mb').filters[0]).toMatchObject({ max: 7e8 - 1 })
    expect(p('size:1.5').filters[0]).toMatchObject({ min: 1.5e9, max: 1.5e9 })
    expect(p('size:1gib..2gib').filters[0]).toMatchObject({ min: 1073741824, max: 2147483648 })
  })

  it('dates: ages count back from now, calendar spans are whole', () => {
    expect(p('added:<30d').filters[0]).toMatchObject({ min: NOW - 30 * DAY, max: Infinity })
    expect(p('added:30d').filters[0]).toMatchObject({ min: NOW - 30 * DAY })
    expect(p('played:>1y').filters[0]).toMatchObject({ min: -Infinity, max: NOW - 365 * DAY })
    expect(p('added:2w').filters[0].min).toBe(NOW - 14 * DAY)
    expect(p('added:12h').filters[0].min).toBe(NOW - 12 * 3600000)
    expect(p('added:2024').filters[0]).toMatchObject({ min: Date.UTC(2024, 0, 1), max: Date.UTC(2025, 0, 1) - 1 })
    expect(p('added:2024-05').filters[0]).toMatchObject({ min: Date.UTC(2024, 4, 1), max: Date.UTC(2024, 5, 1) - 1 })
    expect(p('added:2024-05-02').filters[0]).toMatchObject({ min: Date.UTC(2024, 4, 2), max: Date.UTC(2024, 4, 3) - 1 })
    expect(p('added:>2024-05').filters[0].min).toBe(Date.UTC(2024, 5, 1))
    expect(p('added:2024-01..2024-03').filters[0]).toMatchObject({ min: Date.UTC(2024, 0, 1), max: Date.UTC(2024, 3, 1) - 1 })
    expect(p('date:30d..7d').filters[0]).toMatchObject({ field: 'added', min: NOW - 30 * DAY, max: NOW - 7 * DAY })
  })

  it('text fields search one field only', () => {
    expect(p('artist:"pink floyd"').terms[0]).toEqual({ tokens: ['pink', 'floyd'], phrase: true, field: 'artist', neg: false, raw: 'pink floyd' })
    expect(p('-name:sample').terms[0]).toMatchObject({ field: 'name', neg: true })
    expect(p('path:mkv').terms[0].field).toBe('file')
  })

  it('sort, with a direction', () => {
    expect(p('sort:year').sort).toEqual({ by: 'year', dir: null })
    expect(p('sort:added:asc').sort).toEqual({ by: 'added', dir: 'asc' })
    expect(p('sort:score').sort.by).toBe('relevance')
    expect(p('sort:date').sort.by).toBe('added')
    expect(p('-sort:year').sort).toBeNull()
  })
})

describe('query: what does not parse is text', () => {
  it.each([
    ['foo:bar', ['foo', 'bar']],
    ['kind:spaceship', ['kind', 'spaceship']],
    ['year:abc', ['year', 'abc']],
    ['year:99', ['year', '99']],
    ['year:..', ['year']],
    ['year:a..2000', ['year', 'a', '2000']],
    ['year:2000..b', ['year', '2000', 'b']],
    ['size:3parsecs', ['size', '3parsecs']],
    ['added:2024-13', ['added', '2024', '13']],
    ['added:2024-02-40', ['added', '2024', '02', '40']],
    ['added:yesterday', ['added', 'yesterday']],
    ['res:hd', ['res', 'hd']],
    ['codec:,', ['codec']],
    ['sort:loudness', ['sort', 'loudness']],
    ['sort:year:up', ['sort', 'year', 'up']],
    ['kind:', ['kind']],
    ['"a:b"', ['a', 'b']]
  ])('%s', (q, toks) => {
    const r = p(q)
    expect(r.filters).toEqual([])
    expect(r.terms.flatMap(t => t.tokens)).toEqual(toks)
  })
})

describe('query: review fixes', () => {
  it('a quoted value with a line break is text, never an exception', () => {
    expect(() => p('year:"a\nb"')).not.toThrow()
    expect(p('year:"a\nb"').filters).toEqual([])
    expect(p('added:"2024\n05"').filters).toEqual([])
    expect(p('played:"3\nd"').filters).toEqual([])
  })
  it('a range with more than two ends is text', () => {
    expect(p('year:2000..2001..2002').filters).toEqual([])
    expect(p('size:1..2..3').filters).toEqual([])
    expect(p('year:2019..2010').filters[0]).toMatchObject({ min: 2010, max: 2019 })
  })
  it('a calendar date that does not exist is text; a leap day is a date', () => {
    expect(p('added:2024-02-30').filters).toEqual([])
    expect(p('added:2023-02-29').filters).toEqual([])
    expect(p('added:2024-04-31').filters).toEqual([])
    expect(p('added:2024-02-29').filters[0]).toMatchObject({ min: Date.UTC(2024, 1, 29), max: Date.UTC(2024, 2, 1) - 1 })
  })
  it('a sort with more than two parts is text', () => {
    expect(p('sort:year:asc:garbage').sort).toBeNull()
    expect(isEmpty(p('sort:year:asc:garbage'))).toBe(false)
    expect(p('sort:year:asc').sort).toEqual({ by: 'year', dir: 'asc' })
  })
})

describe('query: health', () => {
  it('a range over a whole score, 0 to 100', () => {
    expect(p('health:>70').filters[0]).toEqual({ field: 'health', min: 71, max: Infinity, neg: false })
    expect(p('health:50..75').filters[0]).toMatchObject({ min: 50, max: 75 })
    expect(p('health:<25').filters[0]).toMatchObject({ max: 24 })
    expect(p('-health:0').filters[0]).toMatchObject({ min: 0, max: 0, neg: true })
  })
  it('a score that cannot exist is text', () => {
    for (const v of ['health:101', 'health:-5', 'health:high', 'health:1.5', 'health:0001']) expect(p(v).filters).toEqual([])
  })
  it('sort:health, with a direction', () => {
    expect(p('sort:health').sort).toEqual({ by: 'health', dir: null })
    expect(p('sort:health:asc').sort).toEqual({ by: 'health', dir: 'asc' })
  })
})
