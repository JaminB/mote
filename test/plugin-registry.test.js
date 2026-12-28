import { describe, it, expect } from 'vitest'
import { subtitlePlugins, contributions, claimOf, leaves, entrySig, toClassify, classifyInput, claimsFrom, remember, memoMoved, CONTRIBUTION_POINTS, RESERVED_POINTS } from '../js/plugin-registry.js'

const c = (over = {}) => ({ search: [], tabs: [], media: [], settings: [], actions: [], ...over })
const plug = (id, contributes, { enabled = true, state = 'idle' } = {}) => ({ state, rec: { id, name: id.toUpperCase(), enabled, manifest: { contributes } } })
const audio = (p, l = 10) => ({ p, l, m: { kind: 'audio' } })
const video = (p, type) => ({ p, l: 10, m: { kind: 'video', type } })

describe('plugin-registry: contributions', () => {
  it('collects what enabled, valid plugins add, attributed and in install order', () => {
    const list = [
      plug('a.x', c({ tabs: [{ id: 't', label: 'tab' }], search: [{ id: 's', label: 'S' }], media: [{ id: 'm', label: 'M', tab: 't', from: ['music'] }], actions: [{ id: 'act', label: 'A', on: 'torrent' }] })),
      plug('b.x', c({ tabs: [{ id: 'u', label: 'U' }] }), { enabled: false }),
      plug('c.x', c({ tabs: [{ id: 'v', label: 'V' }] }), { state: 'invalid' }),
      plug('d.x', c({ search: [{ id: 's', label: 'D' }] }), { state: 'crashed' })
    ]
    const out = contributions(list)
    expect(out.tabs).toEqual([{ pid: 'a.x', name: 'A.X', id: 't', label: 'tab' }])
    expect(out.search.map(s => s.pid)).toEqual(['a.x', 'd.x'])
    expect(out.media).toEqual([{ pid: 'a.x', name: 'A.X', id: 'm', label: 'M', tab: 't', from: ['music'] }])
    expect(out.actions).toEqual([{ pid: 'a.x', name: 'A.X', id: 'act', label: 'A', on: 'torrent' }])
    expect(CONTRIBUTION_POINTS).toContain('media')
    expect(out.visuals).toEqual([])
    const pics = plug('v.x', c({ visuals: ['a.json'] })); pics.rec.sha256 = 'f0'
    expect(contributions([pics, plug('w.x', c({ visuals: ['a.json'] }), { enabled: false })]).visuals).toEqual([{ pid: 'v.x', name: 'V.X', sha: 'f0' }])
    expect(RESERVED_POINTS).toEqual(['cast'])
  })
})

describe('plugin-registry: subtitles', () => {
  it('names the plugins whose subtitles may stay on the video', () => {
    const p = (id, permissions, over) => { const x = plug(id, c(), over); x.rec.granted = { permissions }; return x }
    const S = ['player.subtitles']
    expect([...subtitlePlugins([p('a.x', S), p('b.x', S, { enabled: false }), p('c.x', S, { state: 'invalid' }), p('d.x', ['ui']), p('e.x', S, { state: 'crashed' })])]).toEqual(['a.x', 'e.x'])
  })
})

describe('plugin-registry: media claims', () => {
  const media = [{ pid: 'a.x', id: 'book', from: ['music'] }, { pid: 'b.x', id: 'book', from: ['music', 'movies'] }]
  it('lets the first installed enabled plugin win', () => {
    expect(claimOf({ pa: { 'b.x': { kind: 'book' }, 'a.x': { kind: 'book' } } }, media).pid).toBe('a.x')
    expect(claimOf({ pa: { 'b.x': { kind: 'book' } } }, media).pid).toBe('b.x')
    expect(claimOf({ pa: { 'b.x': { kind: 'other' } } }, media)).toBeNull()
    expect(claimOf({ pa: { 'z.x': { kind: 'book' } } }, media)).toBeNull() // removed or disabled plugin: no claim
    expect(claimOf({}, media)).toBeNull()
    expect(claimOf(null, media)).toBeNull()
  })
  it('moves only the files of the sections the media type takes from', () => {
    const music = leaves({ from: ['music'] })
    expect(music(audio('a.mp3'))).toBe(true)
    expect(music(video('a.mkv'))).toBe(false)
    // an audiobook's chapters are their own section: a claim on music does not take them
    const chapter = { m: { kind: 'audio', type: 'chapter' } }
    expect([music(chapter), leaves({ from: ['audiobooks'] })(chapter)]).toEqual([false, true])
    const both = leaves({ from: ['movies', 'shows'] })
    expect(both(video('a.mkv', 'movie'))).toBe(true)
    expect(both(video('s01e01.mkv', 'episode'))).toBe(true)
    expect(leaves({ from: ['movies'] })(video('s01e01.mkv', 'episode'))).toBe(false)
    expect(both({ p: 'x.txt' })).toBe(false)
    expect(both({ p: 'x.jpg', m: { kind: 'image' } })).toBe(false)
    expect(leaves(null)(audio('a.mp3'))).toBe(false)
  })
})

describe('plugin-registry: classifying', () => {
  const m = { from: ['music'] }
  const e1 = { h: '1', n: 'Book', files: [audio('01.mp3'), audio('02.mp3'), { p: 'cover.jpg', l: 1, m: { kind: 'image' } }] }
  const e2 = { h: '2', n: 'Film', files: [video('a.mkv', 'movie')] }
  const e3 = { h: '3', n: 'Waiting' } // no file list yet
  const e4 = { h: '4', n: 'Sample', files: [{ p: 's.mp3', l: 1, m: { kind: 'audio', sample: true } }] }

  it('asks only about entries in its sections it has not seen in this shape', () => {
    expect(toClassify([e1, e2, e3, e4], m, null, '1.0.0').map(e => e.h)).toEqual(['1'])
    const memo = remember(null, '1.0.0', [e1])
    expect(toClassify([e1], m, memo, '1.0.0')).toEqual([])
    expect(toClassify([{ ...e1, files: [...e1.files, audio('03.mp3')] }], m, memo, '1.0.0')).toHaveLength(1) // changed
    expect(toClassify([e1], m, memo, '1.1.0')).toHaveLength(1) // new version: look again
    expect(toClassify([e1, { ...e1, h: '5' }], m, null, '1', 1)).toHaveLength(1)
    expect(remember(memo, '1.0.0', [{ ...e1, h: '9' }]).seen).toHaveProperty('1')
    expect(remember(memo, '2.0.0', []).seen).toEqual({})
    expect(remember({ version: '1.0.0' }, '1.0.0', []).seen).toEqual({})
    expect(toClassify([e1], m, { version: '1.0.0' }, '1.0.0')).toHaveLength(1)
  })
  it('signs an entry by what a classifier sees', () => {
    expect(entrySig(e1)).toBe('3|2|20|Book|f')
    expect(entrySig({ ...e1, partial: true })).toMatch(/\|p$/)
    expect(entrySig({})).toBe('0|0|0||f')
  })
  it('asks again once tags arrive: titles, artists, albums and durations are part of what it saw', () => {
    const memo = remember(null, '1.0.0', [e1])
    const tagged = { ...e1, files: [{ ...e1.files[0], m: { ...e1.files[0].m, album: 'A Book', artist: 'Someone', dur: 3600 } }, ...e1.files.slice(1)] }
    expect(toClassify([tagged], m, memo, '1.0.0')).toHaveLength(1)
    expect(toClassify([tagged], m, remember(memo, '1.0.0', [tagged]), '1.0.0')).toHaveLength(0)
    expect(entrySig(tagged)).not.toBe(entrySig(e1))
    expect(entrySig({ ...e1 })).toBe(entrySig(e1)) // unchanged input stays memoised
  })
  it('hands a classifier names and media files only', () => {
    const files = [{ p: 'a/01 - One.mp3', l: 5, m: { kind: 'audio', title: 'One', artist: 'X', album: 'B', track: 1, dur: 60, cover: 'data:...' } }, { p: 'c.jpg', l: 1, m: { kind: 'image' } }, null]
    expect(classifyInput({ h: '1', n: 'B', size: 6, files, pa: { 'other.x': {} } })).toEqual({
      h: '1', name: 'B', size: 6, files: [{ i: 0, path: 'a/01 - One.mp3', size: 5, kind: 'audio', title: 'One', artist: 'X', album: 'B', track: 1, dur: 60 }]
    })
    expect(classifyInput({ h: '2', files: [{ p: 'x.mp3', l: 1, m: { kind: 'audio' } }] })).toEqual({ h: '2', name: null, size: 0, files: [{ i: 0, path: 'x.mp3', size: 1, kind: 'audio', title: null, artist: null, album: null, track: null, dur: null }] })
    expect(classifyInput({ h: '3' }).files).toEqual([])
    const lots = Array.from({ length: 600 }, (_, i) => audio(i + '.mp3'))
    expect(classifyInput({ h: '4', files: lots }).files).toHaveLength(500)
  })
  it('turns answers into claims for asked items and own media ids only', () => {
    const r = claimsFrom([
      { h: '1', kind: 'book', data: { author: 'X' } },
      { h: '1', kind: 'book' }, // asked once
      { h: '2', kind: null },
      { h: '3', kind: 'game' },
      { h: '9', kind: 'book' }, // not asked
      { h: '4', kind: 'book', data: [1] },
      { h: '5', kind: 'book', data: { big: 'x'.repeat(5000) } },
      null,
      { h: '6', kind: 'book', data: { n: 1n } }
    ], ['1', '2', '3', '4', '5', '6'], ['book'])
    expect(r).toEqual([{ h: '1', value: { author: 'X', kind: 'book' } }, { h: '4', value: { kind: 'book' } }])
    expect(claimsFrom('junk', ['1'], ['book'])).toEqual([])
  })
})

describe('plugin-registry: a classifying run stops when a round changes nothing', () => {
  it('compares the memo before and after a round', () => {
    expect(memoMoved(null, { version: '1', seen: { a: 'x' } })).toBe(true)
    expect(memoMoved({ version: '1', seen: { a: 'x' } }, { version: '1', seen: { a: 'x' } })).toBe(false) // only refused notes: stop
    expect(memoMoved({ version: '1', seen: { a: 'x' } }, { version: '1', seen: { a: 'y' } })).toBe(true)
    expect(memoMoved({ version: '1', seen: { a: 'x' } }, { version: '2', seen: { a: 'x' } })).toBe(true)
    expect(memoMoved(null, null)).toBe(false)
  })
})
