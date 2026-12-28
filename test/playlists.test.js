import { describe, it, expect } from 'vitest'
import { PLAYLIST_LIMITS as L, PLAYLIST_TEXT, refuse, plainText, playlistId, songsOf, docBytes, cleanPlaylist, playlistInfo, holds, makePlaylist, renamePlaylist, addSongs, removeSongs, moveSong } from '../js/playlists.js'
import { isPlaylistId, isDocId, isSingletonId, LOCAL, wire } from '../js/docs.js'

const H = n => String(n).padStart(40, '0')
const ID = '_plabcdefghijkl'
const song = (n, i = 0, more = {}) => ({ h: H(n), i, title: 'Song ' + n + '.' + i, artist: 'Band ' + n, ...more })
const make = (songs = [], name = 'Kitchen') => makePlaylist({ id: ID, name, songs, now: 1000 }).doc
const ref = (doc, at) => ({ at, h: songsOf(doc)[at].h, i: songsOf(doc)[at].i })
const names = doc => songsOf(doc).map(s => s.title)

describe('playlists: ids and shape', () => {
  it('makes ids the bridge and older pages take', () => {
    const id = playlistId()
    expect(isPlaylistId(id) && isDocId(id) && isSingletonId(id)).toBe(true)
    expect(playlistId(a => a.fill(27))).toBe('_plbbbbbbbbbbbb')
    for (const no of ['_plabc', '_plabcdefghijklm', '_plabcdefghijkL', '_cols', null]) expect(isPlaylistId(no)).toBe(false)
  })

  it('uses no key that pages strip or read as a deletion', () => {
    const doc = make([song(1), song(2)])
    expect(Object.keys(doc).sort()).toEqual(['c', 'e', 'h', 'n', 'r', 'u'])
    for (const k of Object.keys(doc)) expect([...LOCAL, 'x']).not.toContain(k)
    expect(wire(doc)).toEqual(doc)
  })

  it('names each torrent once and gives the songs back in order', () => {
    const doc = make([song(2, 5), song(1), song(2, 3)])
    expect(doc).toEqual({ h: ID, u: 1000, n: 'Kitchen', c: 1000, r: [H(2), H(1)], e: [[0, 5, 'Song 2.5', 'Band 2'], [1, 0, 'Song 1.0', 'Band 1'], [0, 3, 'Song 2.3', 'Band 2']] })
    expect(songsOf(doc)).toEqual([song(2, 5), song(1), song(2, 3)])
    expect(playlistInfo(doc)).toEqual({ id: ID, name: 'Kitchen', created: 1000, changed: 1000, songs: 3 })
    expect([holds(doc, H(2), 3), holds(doc, H(2), 4), holds(doc, H(9), 0)]).toEqual([true, false, false])
  })
})

describe('playlists: changes', () => {
  it('renames, adds, removes and moves without touching the document it was given', () => {
    const doc = make([song(1), song(2), song(3)])
    const was = JSON.stringify(doc)
    expect(renamePlaylist(doc, '  Rainy \n Tuesday ').doc.n).toBe('Rainy Tuesday')
    expect(renamePlaylist(doc, 'Kitchen').doc).toBe(doc)
    expect(names(addSongs(doc, [song(1), song(4)]).doc)).toEqual(['Song 1.0', 'Song 2.0', 'Song 3.0', 'Song 1.0', 'Song 4.0'])
    expect(addSongs(doc, []).doc).toBe(doc)
    const less = removeSongs(doc, [ref(doc, 0), ref(doc, 2)]).doc
    expect(less.r).toEqual([H(2)]) // torrents nothing comes from any more go with the songs
    expect(removeSongs(doc, []).doc).toBe(doc)
    expect(names(moveSong(doc, ref(doc, 0), 2).doc)).toEqual(['Song 2.0', 'Song 3.0', 'Song 1.0'])
    expect(names(moveSong(doc, ref(doc, 2), -5).doc)).toEqual(['Song 3.0', 'Song 1.0', 'Song 2.0'])
    expect(moveSong(doc, ref(doc, 2), 99).doc).toBe(doc)
    expect(JSON.stringify(doc)).toBe(was)
  })

  it('refuses a row that is no longer the song that was pressed', () => {
    const doc = make([song(1), song(2)])
    for (const bad of [{ at: 0, h: H(2), i: 0 }, { at: 1, h: H(2), i: 7 }, { at: 9, h: H(1), i: 0 }, { at: '0', h: H(1), i: 0 }, { at: 'length', h: H(1), i: 0 }, null]) {
      expect(removeSongs(doc, [bad])).toEqual(refuse('moved'))
      expect(moveSong(doc, bad, 0)).toEqual(refuse('moved'))
    }
    expect(moveSong(doc, ref(doc, 0), 'x').why).toBe('moved')
  })
})

describe('playlists: limits', () => {
  it('every refusal has a sentence', () => {
    for (const why of Object.keys(PLAYLIST_TEXT)) expect(refuse(why)).toEqual({ ok: false, why, text: expect.stringMatching(/^[A-Z].*\.$/) })
  })
  it('200 lists', () => {
    expect(makePlaylist({ id: ID, name: 'a', have: L.lists - 1 }).ok).toBe(true)
    expect(makePlaylist({ id: ID, name: 'a', have: L.lists })).toEqual(refuse('lists'))
  })
  it('1,000 songs, all or none', () => {
    const doc = make(Array.from({ length: L.songs - 1 }, (_, i) => song(1, i)))
    expect(addSongs(doc, [song(2)]).doc.e).toHaveLength(L.songs)
    expect(addSongs(doc, [song(2), song(3)])).toEqual(refuse('full'))
    expect(makePlaylist({ id: ID, name: 'a', songs: Array.from({ length: L.songs + 1 }, (_, i) => song(1, i)) })).toEqual(refuse('full'))
  })
  it('names: 80 characters, never none', () => {
    expect(Array.from(make([], '\u{1F3B5}'.repeat(100)).n)).toHaveLength(80)
    for (const no of ['', ' \n\t ', '\u202e', null, 5]) {
      expect(makePlaylist({ id: ID, name: no })).toEqual(refuse('name'))
      expect(renamePlaylist(make(), no)).toEqual(refuse('name'))
    }
  })
  it('a song needs a torrent and a file; its title and artist are capped', () => {
    for (const no of [null, {}, song(1, -1), song(1, 1.5), song(1, 1e6), song(1, '0'), { ...song(1), h: 'nope' }]) expect(addSongs(make(), [song(1), no])).toEqual(refuse('song'))
    expect(songsOf(make([song(1, 0, { title: 'a'.repeat(200), artist: 'b'.repeat(200) })]))[0]).toEqual({ h: H(1), i: 0, title: 'a'.repeat(80), artist: 'b'.repeat(60) })
    expect(songsOf(make([{ h: 'A'.repeat(40), i: 0 }]))[0]).toEqual({ h: 'a'.repeat(40), i: 0, title: '', artist: '' })
  })
  it('stays under 240 KiB by shortening titles and artists, never by losing a song', () => {
    const full = ch => make(Array.from({ length: L.songs }, (_, i) => song(i + 1, i * 900, { title: ch.repeat(80), artist: ch.repeat(60) })))
    const plain = full('a')
    expect(docBytes(plain)).toBeLessThan(L.bytes)
    expect(songsOf(plain)[999].title).toHaveLength(80) // plain letters all fit
    for (const ch of ['\u97f3', '"', '\u{1F3B5}']) {
      const doc = full(ch)
      expect(docBytes(doc)).toBeLessThanOrEqual(L.bytes)
      expect(doc.r).toHaveLength(L.songs)
      expect(doc.e.map(s => s[1])).toEqual(plain.e.map(s => s[1]))
      expect(songsOf(doc)[0].title.length).toBeGreaterThan(0)
      expect(cleanPlaylist(doc)).toEqual(doc) // the next browser changes nothing more
    }
  })
})

describe('playlists: a list from a stranger', () => {
  it('is no list at all', () => {
    for (const no of [null, [], 'x', {}, { h: '_cols' }, { h: H(1) }, { h: ID, u: 1, x: 1 }]) expect(cleanPlaylist(no)).toBeNull()
  })
  it('wrong types become an empty list', () => {
    expect(cleanPlaylist({ h: ID, u: 'x', n: {}, c: -1, r: 'no', e: {} })).toEqual({ h: ID, u: 0, n: 'playlist', c: 0, r: [], e: [] })
    expect(cleanPlaylist({ h: ID, u: 7, c: 1e99 })).toMatchObject({ u: 7, c: 7 })
  })
  it('keeps the songs that make sense, joins hashes named twice and drops those not used', () => {
    const d = { h: ID, u: 5, n: 'a\u0000b\u202ec', c: 4, r: [H(1), 'nope', H(1), H(3), H(2)], e: [[0, 1, 'One', 'A'], [1, 0, 'bad', ''], [2, 2, 5, null], [9, 0], [-1, 0], ['constructor', 0], [4, -1], 'x', null, [4, 0, 'Two\ud800', 'B\n']] }
    expect(cleanPlaylist(d)).toEqual({ h: ID, u: 5, n: 'a bc', c: 4, r: [H(1), H(2)], e: [[0, 1, 'One', 'A'], [0, 2, '', ''], [1, 0, 'Two', 'B']] })
  })
  it('keeps small fields it does not know, through every change; never one that pages strip', () => {
    const d = { ...make([song(1), song(2)]), mood: { a: [1] }, t: [1], fb: 1, big: 'x'.repeat(5000), __proto__: null }
    const c = cleanPlaylist(d)
    expect(c).toEqual({ ...make([song(1), song(2)]), mood: { a: [1] } })
    expect(renamePlaylist(c, 'b').doc.mood).toEqual({ a: [1] })
    expect(addSongs(c, [song(3)]).doc.mood).toEqual({ a: [1] })
    expect(removeSongs(c, [ref(c, 0)]).doc.mood).toEqual({ a: [1] })
    let deep = []
    for (let i = 0; i < 2e5; i++) deep = [deep]
    expect(cleanPlaylist({ ...d, deep })).not.toHaveProperty('deep')
    const many = cleanPlaylist({ ...d, ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['k' + i, 'y'.repeat(50)])) })
    expect(JSON.stringify(many).length).toBeLessThan(L.more + 1500)
  })
  it('caps a huge one', () => {
    const d = { h: ID, u: 5, n: 'x'.repeat(1e6), c: 4, r: [H(1)], e: Array.from({ length: 5000 }, (_, i) => [0, i, 't'.repeat(500), 'a'.repeat(500)]) }
    const c = cleanPlaylist(d)
    expect([c.n.length, c.e.length, c.e[0][2].length, c.e[0][3].length]).toEqual([80, 1000, 80, 60])
    expect(cleanPlaylist(c)).toEqual(c)
  })
  it('text: one line, no half characters', () => {
    expect(plainText('  a\t\u2028b  ', 10)).toBe('a b')
    expect(plainText('\u{1F3B5}\u{1F3B5}', 1)).toBe('\u{1F3B5}')
    expect(plainText('abc def', 4)).toBe('abc')
    expect(plainText(undefined, 4)).toBe('')
  })
})
