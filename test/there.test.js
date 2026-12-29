import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { checkBook, partsOf, askBodies, thereOf, toAsk, queuedOf, itemWords, sendAgain, askedWords, namedWords, thereError, askable, thereLines, thereLink, askNote, lookDue, FILES } from '../js/there.js'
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
  it('is said of an item with how much of it was asked for', () => {
    const b = book([line(1, { f: [0, 1] })])
    expect(thereOf(book([line(1, { f: [0] })]), film)).toMatchObject({ state: 'fetching', open: ['1'.repeat(16)], asked: 1, of: 1, missing: [], again: [], larger: false })
    expect(thereOf(b, partsOf([{ h: H(1), i: 1, l: 1 }, { h: H(1), i: 2, l: 1 }]))).toMatchObject({ asked: 1, of: 2, missing: [{ hash: H(1), files: [2], len: 0 }] })
    expect(thereOf(b, partsOf(H(1)))).toBe(null)
    expect(thereOf(book([line(1)]), partsOf(H(1)))).toMatchObject({ state: 'fetching' })
    expect(thereOf(b, partsOf([{ h: H(1), i: 0, l: 1 }, { h: H(1), i: 1, l: 1 }, { h: H(2), i: 0, l: 7 }]))).toMatchObject({ asked: 1, of: 2, missing: [{ hash: H(2), files: [0], len: 7 }] })
    expect(thereOf(null, film)).toBe(null)
    expect(thereOf(b, partsOf(H(3)))).toBe(null)
  })
  it('never takes back a larger request from a part of it', () => {
    const season = partsOf(Array.from({ length: 8 }, (_, i) => ({ h: H(1), i, l: 1 })), () => 8)
    expect(season[0].files).toBe(null)
    const files = partsOf(Array.from({ length: 8 }, (_, i) => ({ h: H(1), i, l: 1 })), () => 9)
    for (const [asked, whole] of [[line(1), season], [line(1, { f: [0, 1, 2, 3, 4, 5, 6, 7] }), files]]) {
      const m = mote({ book: book([asked]) })
      expect(thereOf(m.book, film)).toMatchObject({ larger: true, open: [] })
      expect(itemWords(m, film)).toEqual({ words: 'part of what you asked of Desk', presses: [], see: true })
      expect(thereLines([m], film)).toMatchObject([{ id: 'see:a', label: 'part of what you asked of Desk', disabled: false }])
      expect(thereLink([m], film)).toBe(null)
      expect(itemWords(m, whole)).toMatchObject({ words: 'downloading on Desk · 57 %', presses: ['back'] })
      expect(thereOf(m.book, whole).open).toHaveLength(1)
    }
    // what came of it is said, and nothing of it is open
    expect(itemWords(mote({ book: book([line(1, { state: 'there' })]) }), film)).toMatchObject({ words: 'on Desk', presses: [] })
  })
  it('sends only what the book does not have', () => {
    const id = n => n.toString(16).padStart(40, '0')
    const parts = partsOf(Array.from({ length: 33 }, (_, n) => ({ h: id(n), i: 0, l: 1 })))
    const m = mote({ book: book(parts.slice(0, 30).map((p, n) => line(1, { rid: id(n).slice(-16), h: p.hash, f: [0] }))) })
    const at = thereOf(m.book, parts)
    expect(toAsk(at, parts).map(p => p.hash)).toEqual([30, 31, 32].map(id))
    expect(at.open).toHaveLength(30)
    expect(itemWords(m, parts)).toMatchObject({ words: '30 of 33 asked', presses: ['back'] })
    expect(thereLines([m], parts).map(l => [l.id, l.label])).toEqual([['back:a', 'take back from Desk'], ['on:a', 'download the rest on Desk']])
    expect(thereLink([m], parts)).toMatchObject({ id: 'on:a', label: 'download the rest on Desk' })
    const goes = { ...m, queue: askBodies(toAsk(at, parts), 'A show') }
    expect(itemWords(goes, parts)).toMatchObject({ words: '30 of 33 asked · the rest goes by itself', presses: ['back'] })
    expect(thereLink([goes], parts)).toBe(null)
    expect(queuedOf(goes.queue, parts.slice(31))).toHaveLength(2)
    expect(queuedOf(goes.queue, film)).toEqual([])
    expect(itemWords({ ...mote({ book: book() }), queue: goes.queue }, parts)).toMatchObject({ presses: ['back'] })
    expect(toAsk(null, parts)).toBe(parts)
    expect(toAsk(thereOf(book([line(1, { state: 'no', why: 'room' })]), film), film)).toBe(film)
  })
  it('names each torrent by its own name also when one is left', () => {
    expect(askBodies(film, 'A show', () => 'Episode 9', true)[0].name).toBe('Episode 9')
  })
  it('says a failed part beside what runs, with both presses', () => {
    const parts = partsOf([{ h: H(1), i: 0, l: 1 }, { h: H(2), i: 0, l: 1 }])
    const m = mote({ book: book([line(1, { f: [0] }), line(2, { state: 'no', why: 'full' })]) })
    expect(itemWords(m, parts)).toEqual({ words: 'downloading on Desk · 57 % · 1 of 2 not downloaded', presses: ['back', 'again'], see: false })
    expect(toAsk(thereOf(m.book, parts), parts)).toEqual([parts[1]])
    expect(thereLines([m], parts).map(l => l.id)).toEqual(['back:a', 'on:a'])
    expect(thereLink([m], parts)).toBe(null) // its press stands beside the words
    expect(itemWords(mote({ book: book([line(1, { state: 'there' }), line(2, { state: 'no', why: 'private' })]) }), parts)).toMatchObject({ words: '1 of 2 on Desk · 1 of 2 not downloaded', presses: [] })
  })
  it('says that a Mote is away, and that it is being asked', () => {
    expect(itemWords(mote({ reach: false, book: book([line(1)]) }), film)).toEqual({ words: 'Desk is not reachable now', presses: [], see: false })
    expect(itemWords(mote({ reach: false, book: book([line(1, { state: 'there' })]) }), film).words).toBe('on Desk')
    expect(itemWords(mote(), film)).toBe(null)
    expect(thereLines([mote({ busy: true })], film)).toMatchObject([{ detail: 'asking Desk…', disabled: true }])
  })
  it('knows which refusals pass by themselves', () => {
    const ms = [{ status: 429, why: 'burst' }, { status: 429, why: 'open' }, { status: 429, why: 'constructor' }, { status: 502, message: 'unreachable' }].map(sendAgain)
    expect(ms.every(x => x >= 3000)).toBe(true)
    for (const e of [{ status: 403 }, { status: 404 }, { status: 409, message: 'private' }, { status: 502, message: 'bad answer' }, undefined]) expect(sendAgain(e)).toBe(0)
  })
  it('is one word for several requests, the one that is furthest back', () => {
    const parts = partsOf([{ h: H(1), i: 0, l: 1 }, { h: H(2), i: 0, l: 1 }])
    const at = thereOf(book([line(1, { state: 'there', done: 100 }), line(2, { done: 0, f: [0] })]), parts)
    expect(at).toMatchObject({ state: 'fetching', done: 100, total: 200, open: ['2'.repeat(16)] })
    expect(thereOf(book([line(1), line(2, { state: 'no', why: 'full' })]), parts)).toMatchObject({ state: 'fetching', failed: 1, again: [{ hash: H(2), files: [0] }] })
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
    expect(says('there')).toEqual(['on Desk', null])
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
    expect(namedWords('on Desk', 'Desk', true)).toBe('on Desk')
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
    expect(thereError({ status: 409, message: 'maybe private' }, 'Desk')).toMatch(/may be private/)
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
    expect(thereLines([mote({ book: book([line(1, { f: [0] })]) })], film)[0]).toMatchObject({ id: 'back:a', label: 'take back from Desk', detail: 'downloading on Desk · 57 %', disabled: false })
    expect(thereLines([mote({ book: book([line(1, { state: 'there' })]) })], film)[0]).toMatchObject({ id: 'on:a', detail: 'already there', disabled: true })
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
    expect(askNote([fresh, mote()])).toBe('Their owners see what you ask for. Each downloads over its own connection.')
    expect(askNote([mote(), mote()], { way: 'vpn' })).toBe('The other Motes download over their own connection, not through this device’s VPN.')
  })
  it('looks once when a place is opened, and again only while something there is not finished', () => {
    expect(lookDue({ place: 'on' })).toBe(true)
    expect(lookDue({ place: 'on', seen: 'on', since: 1e9 })).toBe(false)
    expect(lookDue({ place: 'on', seen: 'on', since: 3000, open: true })).toBe(true)
    expect(lookDue({ place: 'item #/a', seen: 'on', since: 3000 })).toBe(true)
    for (const o of [{ open: true }, { place: '', seen: 'on', open: true }, { place: 'on', since: 2999 }, { place: 'on', seen: 'on', since: 2999, open: true }, undefined]) expect(lookDue(o)).toBe(false)
  })
})
