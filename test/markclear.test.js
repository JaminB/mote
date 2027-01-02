import { describe, it, expect } from 'vitest'
import { database } from './markkit.js'
import { createMarkStore } from '../js/markstore.js'
import { putMark, setPlace, setFinished, setFresh, setBook, setAnswer, takeAway } from '../js/bookmarks.js'
import { clearMarks, goneBooks, CLEAR_TEXT } from '../js/markclear.js'
import { createDrafts, withDrafts } from '../js/markdraft.js'
import { MemStorage } from './storage.js'

const NOW = 1_800_000_000_000
const SEC = NOW / 1000
const F = { b: 'b'.repeat(40), i: 2 }
const clock = { t: NOW }
const now = () => clock.t
async function browser () { const db = database(); const s = createMarkStore({ backend: db, now }); await s.load(); return { s, db, ids: () => (s.read(F)?.m ?? []).map(r => r[0]) } }
const mark = (x, id, at = now()) => x.s.change(F, (d, seen) => putMark(d, { id: id.padEnd(8, '0'), kind: 2, c0: 1, c1: 9, quote: 'q', note: 'n' }, at, seen).doc)
const give = async (a, b) => { await a.s.settled(); b.s.applyRemote(structuredClone(a.s.syncDocs())) }

describe('a book\'s marks cleared as a whole', () => {
  it('on every device, also what one of them had not sent; the newest place, finished and the name stay', async () => {
    clock.t = NOW; const a = await browser(); const b = await browser()
    a.s.change(F, d => setFresh(setFinished(setPlace(setBook(d, { f: 'a'.repeat(32), n: 900, ti: 'T', au: 'A' }, NOW), 100, 900, NOW), true, NOW), 'a'.repeat(32), NOW)); mark(a, 'one'); await give(a, b)
    clock.t += 1000; b.s.change(F, (d, seen) => setPlace(d, 700, 900, now(), seen)); await give(b, a); mark(b, 'unsent')
    clock.t += 5000
    expect(await clearMarks(a.s, F, { now })).toBe(true)
    const t = a.s.read(F)
    expect([a.ids(), t.place.slice(0, 2), t.w[0], t.ti, t.au, t.f, t.s[0]]).toEqual([[], [700, 900], 1, 'T', 'A', 'a'.repeat(32), 'a'.repeat(32)])
    clock.t += 1000; mark(b, 'after'); await give(a, b); await give(b, a)
    expect([a.ids(), b.ids(), b.s.read(F).place.slice(0, 2)]).toEqual([['after000'], ['after000'], [700, 900]])
    // the offline one comes back with its old state once more, and after a reload
    const again = createMarkStore({ backend: a.db, now }); await a.s.settled(); await again.load(); expect(again.read(F).m.map(r => r[0])).toEqual(['after000'])
  })
  it('that the book and its recording go together, and what was paired by hand, stays with the place and goes with the torrent', async () => {
    clock.t = NOW; const a = await browser(); const rec = 'c'.repeat(40) + ':3'; mark(a, 'one')
    a.s.change(F, d => setAnswer(setPlace(d, 100, 900, NOW), rec, 1, '1-2', NOW)); const was = a.s.read(F).p[rec]
    clock.t += 5000; await clearMarks(a.s, F, { now }); const t = a.s.read(F).p[rec]
    expect([was[0], was[2], t[0], t[2], a.ids()]).toEqual([1, '1-2', 1, '1-2', []])
    await clearMarks(a.s, F, { place: false, now }); expect(a.s.read(F).p).toEqual({})
  })
  it('with the torrent: nothing is left, not even the title; an offline browser that reads on keeps only what is new', async () => {
    clock.t = NOW; const a = await browser(); const b = await browser()
    a.s.change(F, d => setPlace(setBook(d, { f: '', n: 900, ti: 'T', au: 'A' }, NOW), 100, 900, NOW)); mark(a, 'one'); await give(a, b); clock.t += 1000
    await clearMarks(a.s, F, { place: false, now })
    expect(a.s.read(F)).toMatchObject({ m: [], place: null, ti: '', au: '' })
    clock.t += 1000; b.s.change(F, (d, seen) => setPlace(d, 300, 900, now(), seen)); mark(b, 'new'); await give(b, a); await give(a, b)
    for (const x of [a, b]) expect([x.ids(), x.s.read(F).place[0]]).toEqual([['new00000'], 300])
  })
  it('a mark made by a clock that was ahead goes too, and a book without a document gets one', async () => {
    clock.t = NOW; const a = await browser(); mark(a, 'ahead', NOW + 3e9)
    a.s.change(F, d => takeAway(d, [{ id: 'nothere0', at: SEC + 9e6 }], NOW).doc)
    await clearMarks(a.s, F, { now }); expect(a.ids()).toEqual([])
    const b = await browser(); expect([await clearMarks(b.s, F, { place: false, now }), b.s.read(F).c > 0]).toEqual([true, true])
    b.db.fail = new Error('full'); expect(await clearMarks(b.s, F, { place: false, now })).toBe(false)
  })
  it('the words name the count, and the books that are gone are those with marks', () => {
    const m = [['a', 1], ['b', 2, 1, 1, 1, '', 'n'], ['c', 2]]
    expect(CLEAR_TEXT.asks(m, 'The Salt Road')).toBe('1 bookmark, 2 highlights and 1 note in The Salt Road will be removed.')
    expect([CLEAR_TEXT.asks(m), CLEAR_TEXT.asksAll([{ m }, { m }]), CLEAR_TEXT.asksAll([{ m }])]).toEqual(['1 bookmark, 2 highlights and 1 note in this book will be removed.', '2 bookmarks, 4 highlights and 2 notes in 2 books will be removed.', '1 bookmark, 2 highlights and 1 note in 1 book will be removed.'])
    expect([CLEAR_TEXT.kept(1), CLEAR_TEXT.kept(2)]).toEqual(['Marks of 1 book that is no longer in your library are kept.', 'Marks of 2 books that are no longer in your library are kept.'])
    expect(goneBooks([{ b: 'x', m }, { b: 'y', m }, { b: 'z', m: [] }], h => h === 'x').map(t => t.b)).toEqual(['y'])
  })
})

describe('a note that waits', () => {
  const row = ['mark0001', 2, 5, 9, SEC - 50, 'q']
  const draft = (o = {}) => ({ text: 'mine', was: '', row, at: SEC, ...o })
  it('is over a reload, in the second storage where the first is full, in memory where both are', () => {
    const one = new MemStorage(); const two = new MemStorage(); const d = createDrafts([null, one, two])
    expect([d.set(F, draft()), one.length, createDrafts([one, two]).of(F)]).toEqual([true, 1, [draft()]])
    one.quota = 10; expect(d.set(F, draft({ text: 'longer' }))).toBe(true); expect([d.get(F, 'mark0001').text, d.of(F).length]).toEqual(['longer', 1])
    two.quota = 10; expect([d.set(F, draft({ text: 'longer still' })), d.get(F, 'mark0001').text, createDrafts([one, two]).get(F, 'mark0001').text]).toEqual([false, 'longer still', 'longer'])
  })
  it('only what is its own is read, and only of this book', () => {
    const s = new MemStorage(); const d = createDrafts([s]); d.set(F, draft()); d.set({ ...F, i: 21 }, draft())
    const k = [...s.m.keys()][0]; expect(d.of(F)).toHaveLength(1)
    for (const bad of ['{', 'null', '{"text":5}', JSON.stringify(draft({ row: ['other000', 2, 5, 9, SEC, 'q'] })), JSON.stringify(draft({ row: null }))]) { s.m.set(k, bad); expect(d.of(F)).toEqual([]) }
    d.clear(F); expect(s.length).toBe(1); d.drop({ ...F, i: 21 }, 'mark0001'); expect(s.length).toBe(0)
    const shut = { get length () { throw new Error('no') }, getItem () { throw new Error('no') }, setItem () { throw new Error('no') }, removeItem () { throw new Error('no') } }
    const m = createDrafts([shut]); expect([m.set(F, draft()), m.of(F, SEC - 1).length, m.of(F, SEC).length, m.of(F).length]).toEqual([false, 1, 0, 0])
  })
  it('stands in the book\'s rows, with what was written elsewhere', () => {
    const got = withDrafts([[...row, 'theirs'], ['mark0000', 1, 1, 1, SEC, '']], [draft(), draft({ row: ['mark0002', 2, 3, 4, SEC, 'r'] })])
    expect(got.rows.map(r => [r[0], r[6]])).toEqual([['mark0000', undefined], ['mark0002', 'mine'], ['mark0001', 'mine\n\nFrom another device or tab, 15 January 2027:\ntheirs']])
    expect([...got.waits]).toEqual(['mark0001', 'mark0002'])
    expect(withDrafts([[...row, 'old']], [draft({ was: 'old' })]).rows[0][6]).toBe('mine')
  })
})
