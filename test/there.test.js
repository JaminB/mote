import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { checkBook, partsOf, askBodies, thereOf, askedWords, namedWords, thereError, askable, thereLines, thereLink, askNote, lookEvery, FILES } from '../js/there.js'
import { checkListing, mergeListing } from '../js/remotes.js'

const H = n => String(n).repeat(40)
const line = (n, over = {}) => ({ rid: String(n).repeat(16), h: H(n), n: 'A film', f: null, at: n, state: 'fetching', why: null, done: 57, total: 100, ...over })
const book = (wants = [], over = {}) => checkBook({ ask: false, room: null, wants, ...over })
const mote = (over = {}) => ({ id: 'a', name: 'Desk', reach: true, asks: false, room: null, book: book([line(9, { state: 'there' })]), ...over })
const film = partsOf([{ h: H(1), i: 0, l: 500 }], () => 3)

describe('another Mote’s book', () => {
  it('is read strictly', () => {
    for (const bad of [null, [], {}, { ask: 1, wants: [] }, { ask: false, wants: {} }]) expect(checkBook(bad)).toBe(null)
    const b = book([line(1), line(2, { state: 'done' }), line(3, { f: [-1] }), line(4, { f: 'x' }), line(5, { f: [0] })], { room: { of: 10, left: 4, x: 1 } })
    expect(b.lines.map(l => [l.hash, l.files])).toEqual([[H(5), [0]], [H(1), null]])
    expect(b.room).toEqual({ of: 10, left: 4 })
    expect(book([], { room: { of: 'x', left: 1 } }).room).toBe(null)
  })
})

describe('what is asked for', () => {
  it('names the files of the item, and all of a torrent without numbers', () => {
    expect(film).toEqual([{ hash: H(1), files: [0], len: 500 }])
    expect(askBodies(film, 'A film')).toEqual([{ hash: H(1), name: 'A film', files: [0], len: 500 }])
    const all = partsOf([{ h: H(1), i: 1, l: 5 }, { h: H(1), i: 0, l: 5 }], () => 2)
    expect(askBodies(all, 'A film')).toEqual([{ hash: H(1), name: 'A film', len: 10 }])
    expect(askBodies(partsOf(H(2)), 'A film')).toEqual([{ hash: H(2), name: 'A film' }])
  })
  it('is one request for each torrent, by its own name', () => {
    const two = partsOf([{ h: H(1), i: 0, l: 1 }, { h: H(2), i: 4, l: 1 }])
    expect(askBodies(two, 'A show', h => h === H(1) ? 'One' : '').map(b => b.name)).toEqual(['One', 'A show'])
  })
  it('goes in several requests past 64 files, and fetches no other file', () => {
    const bodies = askBodies(partsOf(Array.from({ length: 70 }, (_, i) => ({ h: H(1), i: 2 * i, l: 1 })), () => 200), 'A book')
    expect(bodies.map(b => b.files.length)).toEqual([FILES, 6])
    expect(bodies.flatMap(b => b.files)).toHaveLength(70)
    expect(bodies.some(b => 'len' in b)).toBe(false)
  })
  it('has a name of clean words, at most 120', () => {
    expect(askBodies(film, 'a\u202eb' + 'x'.repeat(300))[0].name).toHaveLength(120)
    expect(askBodies(film, 'a\u202eb')[0].name).toBe('ab')
    expect(askBodies(film, '\u200b')[0].name).toBe(H(1))
  })
  it('takes as many files as the bridge does', () => {
    expect(/FILES_MAX: usize = (\d+)/.exec(readFileSync(new URL('../bridge/src/wants.rs', import.meta.url), 'utf8'))[1]).toBe(String(FILES))
  })
})

describe('what came of it', () => {
  it('is said of an item only when all of it was asked for', () => {
    const b = book([line(1, { f: [0, 1] })])
    expect(thereOf(b, film)).toMatchObject({ state: 'fetching', open: ['1'.repeat(16)] })
    expect(thereOf(b, partsOf([{ h: H(1), i: 1, l: 1 }, { h: H(1), i: 2, l: 1 }]))).toBe(null)
    expect(thereOf(b, partsOf(H(1)))).toBe(null)
    expect(thereOf(book([line(1)]), partsOf(H(1)))).toMatchObject({ state: 'fetching' })
    expect(thereOf(b, partsOf([{ h: H(1), i: 0, l: 1 }, { h: H(2), i: 0, l: 1 }]))).toBe(null)
    expect(thereOf(null, film)).toBe(null)
  })
  it('is one word for several requests, the one that is furthest back', () => {
    const parts = partsOf([{ h: H(1), i: 0, l: 1 }, { h: H(2), i: 0, l: 1 }])
    const at = thereOf(book([line(1, { state: 'there', done: 100 }), line(2, { done: 0 })]), parts)
    expect(at).toMatchObject({ state: 'fetching', done: 100, total: 200, open: ['2'.repeat(16)] })
    expect(thereOf(book([line(1), line(2, { state: 'no', why: 'full' })]), parts)).toMatchObject({ state: 'no', why: 'full' })
  })
  it('counts the newest request for the same files', () => {
    const b = book([line(1, { f: [0], state: 'no', why: 'full', at: 5 }), line(1, { rid: 'a'.repeat(16), f: [0], at: 6 })])
    expect(thereOf(b, film)).toMatchObject({ state: 'fetching', at: 6 })
  })
  it('has words and a press for every state', () => {
    const says = (state, why = null, more = {}) => { const { words, press } = askedWords({ state, why, done: 57, total: 100, ...more }, 'Desk'); return [words, press] }
    expect(says('wait')).toEqual(['asked · waiting for a yes on Desk', 'back'])
    expect(says('line', 'turn')).toEqual(['asked · in line', 'back'])
    for (const s of ['line', 'details', 'fetching']) expect(says(s, 'held')).toEqual(['asked · Desk is not downloading now', 'back'])
    expect(says('details')).toEqual(['asked · getting file details', 'back'])
    expect(says('fetching')).toEqual(['downloading on Desk · 57 %', 'back'])
    expect(says('fetching', null, { total: null })).toEqual(['downloading on Desk', 'back'])
    expect(says('there')).toEqual(['there · on Desk', null])
    for (const [why, words, press] of [
      ['refused', 'not downloaded: Desk’s owner said no', 'again'], ['private', 'not downloaded: private torrents are not downloaded for others', null],
      ['full', 'not downloaded: no free room in Desk’s cache or on its disk', 'again'], ['room', 'not downloaded: larger than what Desk allows this device', null],
      ['nofiles', 'not downloaded: the torrent has no such files', null], ['nodetails', 'not downloaded: no file details found', 'again'],
      ['expired', 'not downloaded: nobody answered on Desk', 'again'], ['removed', 'no longer on Desk', 'again'],
      ['cleared', 'no longer on Desk: its owner needed the room', 'again'], ['off', 'Desk no longer takes requests from this device', null]
    ]) expect(says('no', why)).toEqual([words, press])
  })
  it('names the Mote where there are several', () => {
    expect(namedWords('asked · in line', 'Desk', true)).toBe('Desk: asked · in line')
    expect(namedWords('there · on Desk', 'Desk', true)).toBe('there · on Desk')
    expect(namedWords('asked · in line', 'Desk', false)).toBe('asked · in line')
  })
  it('has words for every reason the bridge has', () => {
    const rust = /pub const NOS: \[&str; \d+\] = \[([\s\S]*?)\]/.exec(readFileSync(new URL('../bridge/src/wants.rs', import.meta.url), 'utf8'))[1]
    for (const [, why] of rust.matchAll(/"(\w+)"/g)) expect(book([line(1, { state: 'no', why })]).lines).toHaveLength(1)
  })
  it('says why a request did not go through', () => {
    expect(thereError({ status: 429, why: 'open' }, 'Desk')).toBe('Too many requests are open on Desk.')
    expect(thereError({ status: 429, why: 'burst' }, 'Desk')).toBe('Too many requests at once. Try again in a minute.')
    expect(thereError({ status: 429, why: 'constructor' }, 'Desk')).toBe('Desk is busy. Try again in a moment.')
    expect(thereError({ status: 403 }, 'Desk')).toBe('Desk no longer takes requests from this device.')
    expect(thereError({ status: 409, message: 'private' }, 'Desk')).toMatch(/^Private torrents/)
    expect(thereError({ status: 502, message: 'unreachable' }, 'Desk')).toBe('Desk is not reachable now.')
    expect(thereError({ status: 502, message: 'bad answer' }, 'Desk')).toBe('Desk did not take the request.')
  })
})

describe('which Motes can be asked', () => {
  const at = (over = {}) => ({ here: true, remotes: [{ id: 'a', name: 'Desk', via: 'nearby' }], listings: new Map([['a', { fetch: true }]]), status: new Map([['a', 'online']]), books: new Map(), ...over })
  it('one whose list says so', () => expect(askable(at())).toEqual([{ id: 'a', name: 'Desk', reach: true, asks: false, room: null, book: null }]))
  it('an older bridge here shows nothing', () => expect(askable(at({ here: false }))).toEqual([]))
  it('an older Mote there shows nothing', () => {
    expect(askable(at({ listings: new Map([['a', { fetch: false }]]) }))).toEqual([])
    expect(askable(at({ listings: new Map() }))).toEqual([])
  })
  it('never one known by a link', () => expect(askable(at({ remotes: [{ id: 'a', name: 'Desk', via: 'link' }] }))).toEqual([]))
  it('the list says it with fetch: 1 and nothing else, also when nothing else changed', () => {
    const l = fetch => checkListing({ v: 1, name: 'Desk', torrents: [], ...(fetch !== undefined && { fetch }) })
    expect(l(1).fetch).toBe(true)
    for (const no of [undefined, true, '1', 2]) expect(l(no).fetch).toBe(false)
    const same = checkListing({ v: 1, same: true, fetch: 1 })
    expect(mergeListing(l(undefined), same).fetch).toBe(true)
    expect(mergeListing(l(1), checkListing({ v: 1, same: true })).fetch).toBe(false)
    // out of reach it is still named, as not reachable
    expect(mergeListing(l(1), null).fetch).toBe(true)
  })
})

describe('the choice', () => {
  it('starts at once, or asks its owner first', () => {
    expect(thereLines([mote()], film)).toEqual([{ id: 'on:a', mote: 'a', label: 'download on Desk', detail: 'starts there at once', disabled: false }])
    expect(thereLines([mote({ asks: true })], film)[0].detail).toBe('asks its owner first')
    expect(thereLines([mote({ book: null })], film)[0].detail).toBe('') // not known yet
    expect(thereLines([mote({ room: { of: 2 ** 31, left: 2 ** 30 } })], film)[0].detail).toMatch(/^starts there at once · .* left$/)
  })
  it('is there and cannot be pressed while the Mote is not reachable', () => {
    expect(thereLines([mote({ reach: false })], film)[0]).toMatchObject({ detail: 'Desk is not reachable now', disabled: true })
  })
  it('takes back what is on its way, and is done with what is there', () => {
    expect(thereLines([mote({ book: book([line(1)]) })], film)[0]).toMatchObject({ id: 'back:a', label: 'take back from Desk', detail: 'downloading on Desk · 57 %', disabled: false })
    expect(thereLines([mote({ book: book([line(1, { state: 'there' })]) })], film)[0]).toMatchObject({ id: 'on:a', detail: 'there · on Desk', disabled: true })
    expect(thereLines([mote({ book: book([line(1, { state: 'no', why: 'full' })]) })], film)[0]).toMatchObject({ id: 'on:a', disabled: false })
  })
  it('has at most three, then the rest', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map(id => mote({ id, name: id }))
    expect(thereLines(many, film).map(l => l.id)).toEqual(['on:a', 'on:b', 'on:c', 'onMore'])
    expect(thereLines(many, film, { all: true })).toHaveLength(5)
    expect(thereLines([], film)).toEqual([])
    expect(thereLines(many, [])).toEqual([])
  })
  it('is one link on a page: the press itself with one Mote, the choice with more', () => {
    expect(thereLink([mote()], film)).toMatchObject({ id: 'on:a', label: 'download on Desk' })
    expect(thereLink([mote(), mote({ id: 'b' })], film)).toMatchObject({ id: 'onAny' })
    expect(thereLink([mote({ reach: false })], film)).toBe(null)
    expect(thereLink([mote({ book: book([line(1)]) })], film)).toBe(null)
  })
  it('says once what the other owner sees, and always how it downloads while a VPN or a proxy is used here', () => {
    const fresh = mote({ book: book() })
    expect(askNote([fresh])).toBe('Desk’s owner sees what you ask for. Desk downloads over its own connection.')
    expect(askNote([mote()])).toBe('')
    expect(askNote([mote()], { way: 'vpn' })).toBe('Desk downloads over its own connection, not through this device’s VPN.')
    expect(askNote([fresh], { way: 'proxy' })).toBe('Desk’s owner sees what you ask for. Desk downloads over its own connection, not through this device’s proxy.')
    expect(askNote([mote()], { closed: true })).toBe('Desk downloads over its own connection.')
    expect(askNote([])).toBe('')
    expect(askNote([fresh, mote()])).toBe('The other Mote’s owner sees what you ask for. It downloads over its own connection.')
    expect(askNote([mote(), mote()], { way: 'vpn' })).toBe('The other Mote downloads over its own connection, not through this device’s VPN.')
  })
  it('looks more often while something runs that somebody sees', () => {
    expect(lookEvery({ open: true, watching: true })).toBeLessThan(lookEvery({ watching: true }))
    expect(lookEvery({ open: true })).toBeLessThan(lookEvery())
  })
})
