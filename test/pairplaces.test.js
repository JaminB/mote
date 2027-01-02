// **this is the place**: which shown places count, what they bring, and how they are kept, listed and taken away again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { El, doc } from './fakedom.js'
import { createMarkStore } from '../js/markstore.js'
import { MARK_LIMITS, cleanMarks, markId, newMarks, putShown, readTogether, takeAway } from '../js/bookmarks.js'
import { createPairs, recordingKey } from '../js/pairkeep.js'
import { SHOW, fileAt, placesIn } from '../js/pairplaces.js'
import { createPair, halfAt, listenAt, reckon } from '../js/bookspan.js'
import { checkKids } from '../js/pairview.js'
import { createReadListen } from '../js/readlisten.js'
import * as W from '../js/pairwords.js'
import { database } from './markkit.js'
import { seeded, lengths, bookOf, textOf, soundOf, aloud, readBy } from './pairbooks.js'

const EN = ['en', 'en']
const r = seeded(); const L = lengths(r, 14, 0.3, 8000); const S = aloud(r, L)
const facts = bookOf(L); const sec = i => S.slice(0, i).reduce((a, b) => a + b, 0)
const plain = createPair({ facts, v: readBy(S), lang: EN })
const at = (i, more = 3000) => { const c = facts.toc[i][2] + more; return [c, reckon(plain, { c }).T] }
// a row as bookmarks.js keeps it: seconds into the file
const row = (id, c, T, when, v = readBy(S)) => { const f = fileAt(v, T); return [id.padEnd(8, '0'), c, f.file, f.t, when] }
const made = (rows, o = {}) => createPair({ facts, v: readBy(S), lang: EN, shown: rows, ...o })
const ONE = { facts: bookOf(Array(20).fill(35000)), v: soundOf([['', 700000 / 13.9]], { narrator: 'Ada Finch' }), lang: EN }
const one = rows => createPair({ ...ONE, shown: rows })
const used = p => p.places.used.map(x => x.id.replace(/0+$/, '')); const left = p => p.places.left.map(x => x.id.replace(/0+$/, ''))

describe('what a shown place brings', () => {
  it('one in the middle of an 80-minute stretch narrows it on both sides, as it was measured', () => {
    const n = 80 * 60 * 13.9; const two = [['The Lower Gate', n], ['The Long Jetty', n]].map(([t, x]) => [t, Math.round(x)])
    const book = { facts: textOf(two), v: soundOf(two.map(([t, x]) => [t, x / 13.9]), { narrator: 'Ada Finch' }), lang: EN }
    const before = createPair(book); const after = createPair({ ...book, shown: [['aaaaaaaa', Math.round(n / 2), 0, 2400, 9]] })
    const worst = p => Math.max(...Array.from({ length: 79 }, (_, i) => halfAt((p.points.find(x => x.c > i * n / 80).T - p.points.findLast(x => x.c <= i * n / 80).T) / 60, 0.5, true)))
    expect([Math.round(worst(before)), Math.round(worst(after))]).toEqual([79, 49])
    for (const k of [0.25, 0.45, 0.55, 0.75]) expect(reckon(after, { c: n * k }).half).toBeLessThan(reckon(before, { c: n * k }).half)
    expect(reckon(after, { c: Math.round(n / 2) }).half).toBe(0)
  })
  it('two in one chapter leave less than one, and nothing beside the chapter changes', () => {
    const [c, T] = at(5, 2500); const [d, U] = at(5, 5500)
    const p1 = made([row('a', c, T, 1)]); const p2 = made([row('a', c, T, 1), row('b', d, U, 2)])
    const half = p => reckon(p, { c: c + 1500 }).half
    expect(half(plain) > half(p1) && half(p1) > half(p2)).toBe(true)
    expect(reckon(p2, { c: at(7)[0] })).toEqual(reckon(plain, { c: at(7)[0] }))
  })
  it('never the same sentence, however close they lie', () => {
    const [c, T] = at(5, 2500); const p = made([row('a', c, T, 1), row('b', c + 900, T + 900 / plain.rate, 2)])
    const to = listenAt(p, c + 300, c + 500)
    expect([to.exact, W.listenWords(p, to).label]).toEqual(['paragraph', 'in this paragraph'])
  })
  it('lifts a chapter whose lengths do not speak for it', () => {
    const [c, T] = at(3, 2500); const p = made([row('a', c, T, 1)])
    const doubt = { ...p, pairs: p.pairs.map(x => ({ ...x, doubt: true })) }
    expect([reckon(doubt, { c: c + 500 }).degree, reckon(doubt, { c: at(8)[0] }).degree]).toEqual(['about', 'chapter'])
  })
})

describe('a wrong one does not spoil the rest', () => {
  it('far from where the chapters have it: left out, and everything stays as it was', () => {
    const [c] = at(5); const [d, U] = at(2)
    const p = made([row('wrong', c, sec(9) + 100, 9), row('good', d, U, 1)])
    expect([used(p), left(p), p.shown]).toEqual([['good'], ['wrong'], 1])
    expect(reckon(p, { c })).toEqual(reckon(plain, { c }))
    expect(W.howWords(p)).toMatch(/Mote reckons also from 1 place you showed it\. A place you showed does not fit and is left out\.$/)
  })
  it('out of order with the others: the one that lies nearer to its chapter stays', () => {
    const [c, T] = at(5, 3000); const p = made([row('good', c, T, 1), row('late', c - 800, T + 40, 2)])
    expect([used(p), left(p)]).toEqual([['good'], ['late']])
  })
  it('two that bear each other out go before the pairing, one alone does not', () => {
    const [c] = at(5, 2500); const T = sec(6) + 1500 / 13.9 + 60; const rows = [row('a', c, T, 1), row('b', c + 2000, T + 2000 / plain.rate, 2)]
    expect(used(made(rows.slice(0, 1)))).toEqual([])
    const p = made(rows)
    expect(used(p)).toEqual(['a', 'b'])
    expect(p.pairs.length).toBeLessThan(plain.pairs.length)
    expect(reckon(p, { c }).T).toBeCloseTo(T, 0)
  })
  it('a recording in one piece: a place that cannot be is left out, and it stays as it was before', () => {
    const p = one([['wrong000', 600000, 0, 3000, 9]])
    expect([p.state, p.reason, left(p), W.standLine(p).act]).toEqual(['apart', 'one-piece', ['wrong'], 'check'])
    const q = one([['wrong000', 600000, 0, 3000, 9], ['good0000', 350000, 0, 350000 / 13.9, 1]])
    expect([q.state, used(q), left(q)]).toEqual(['go', ['good'], ['wrong']])
  })
  it('another edition: none counts, and each can still be taken away', () => {
    const [c, T] = at(5); const p = made([row('a', c, T, 1)], { row: [2, 5] })
    expect([p.shown, left(p), W.placeRows(p)[0].out, W.howWords(p).includes('left out')]).toEqual([0, ['a'], 'not used: another edition', false])
  })
  it('a file of another torrent cannot be named', () => {
    const v = readBy(S); const mixed = { ...v, chapters: v.chapters.map((x, i) => i > 9 ? { ...x, ref: { ...x.ref, h: 'd'.repeat(40) } } : x) }
    expect([fileAt(mixed, sec(3) + 5)?.t, fileAt(mixed, sec(11) + 5)]).toEqual([5, null])
    expect(placesIn([['aaaaaaaa', 5, 9999, 5, 1], ['bbbbbbbb', 5, v.chapters[0].ref.i, 1e6, 1]], v, facts.n)).toEqual([])
  })
})

/* ---- kept ---- */
const B = 'a'.repeat(40); const REF = { h: B, i: 99 }; const FILE = { b: B, i: 99 }
async function browser (clock = { t: 1.9e12 }, db = database()) {
  const now = () => (clock.t += 1000)
  const marks = createMarkStore({ backend: db, now }); await marks.load()
  return { marks, pairs: createPairs({ marks, now }), now }
}
const v = readBy(S); const rec = recordingKey(v)
const rowsOf = m => m.read(FILE)?.a[rec] ?? []
describe('how it is kept', () => {
  it('beside the recording, and nothing else is written; undo puts it back', async () => {
    const { marks, pairs } = await browser(); const [c, T] = at(5)
    const got = await pairs.show(v, REF, facts.n, c, T)
    const t = marks.read(FILE)
    expect([rowsOf(marks).map(x => x.slice(0, 4)), t.place, t.own, t.p]).toEqual([[[got.id, c, fileAt(v, T).file, fileAt(v, T).t]], null, null, {}])
    expect(pairs.of(v, REF, facts, EN).shown).toBe(1)
    expect(await got.undo()).toBe(true); expect(rowsOf(marks)).toEqual([])
    expect([await pairs.show(v, REF, facts.n, facts.n + 1, T), await pairs.show(v, REF, facts.n, -1, T)]).toEqual([null, null])
  })
  it('one shown again close by stands for the older; undo brings that back', async () => {
    const { marks, pairs } = await browser(); const [c, T] = at(5)
    await pairs.show(v, REF, facts.n, c, T)
    const again = await pairs.show(v, REF, facts.n, c + 700, T + SHOW.near - 1)
    expect(rowsOf(marks).map(x => x[1])).toEqual([c + 700])
    await again.undo(); expect(rowsOf(marks).map(x => x[1])).toEqual([c])
    await pairs.show(v, REF, facts.n, c + SHOW.same - 1, T + 300); expect(rowsOf(marks)).toHaveLength(1)
    await pairs.show(v, REF, facts.n, ...at(8)); expect(rowsOf(marks)).toHaveLength(2)
  })
  it('in a full row undo brings back the oldest, which had to go', async () => {
    const { marks, pairs, now } = await browser(); const cs = []
    marks.change(FILE, (d, seen) => { for (let i = 0; i < MARK_LIMITS.shown; i++) { cs.push(i * 500); d = putShown(d, rec, { id: markId(), c: i * 500, file: 0, t: i * 2 }, now(), seen).doc } return d })
    const got = await pairs.show(v, REF, facts.n, 110000, sec(13)); expect(rowsOf(marks).some(x => x[1] === 0)).toBe(false)
    await got.undo(); expect(rowsOf(marks).map(x => x[1]).sort((a, b) => a - b)).toEqual(cs)
  })
  it('an answer leaves the chapters paired by hand, and chapters learned later are looked at again', async () => {
    const { marks, pairs } = await browser()
    pairs.answer(v, REF, 1, '3=4.0'); pairs.answer(v, REF, 0); pairs.answer(v, REF, 1); expect(marks.read(FILE).p[rec][2]).toBe('3=4.0')
    pairs.answer(v, REF, 1, ''); expect(marks.read(FILE).p[rec][2]).toBe(undefined)
    const a = pairs.of(v, REF, facts, EN); const moved = { ...v, marks: v.marks.map((m, i) => i === 3 ? { ...m, t: m.t + 9 } : m) }
    expect([pairs.of(v, REF, facts, EN) === a, pairs.of(moved, REF, facts, EN) === a]).toEqual([true, v.marks.length < 4])
  })
  it('what could not be stored is not said to be kept, and does not stay', async () => {
    const { marks, pairs } = await browser(); vi.spyOn(marks, 'kept').mockResolvedValue(false)
    expect(await pairs.show(v, REF, facts.n, ...at(5))).toBe(null)
    expect(rowsOf(marks)).toEqual([])
  })
  it('one of another device is forgotten here, and an older copy does not bring it back', async () => {
    const clock = { t: 1.9e12 }; const a = await browser(clock); const b = await browser(clock)
    await a.pairs.show(v, REF, facts.n, ...at(5)); await a.pairs.show(v, REF, facts.n, ...at(8))
    const old = a.marks.syncDocs().map(d => structuredClone(d))
    b.marks.applyRemote(old); const [gone, stays] = rowsOf(b.marks)
    expect(await b.pairs.forget(v, REF, [gone[0]])).toBe(true)
    b.marks.applyRemote(old); expect(rowsOf(b.marks).map(x => x[0])).toEqual([stays[0]])
    a.marks.applyRemote(b.marks.syncDocs().map(d => structuredClone(d))); expect(rowsOf(a.marks).map(x => x[0])).toEqual([stays[0]])
    expect(await b.pairs.forget(v, REF, ['nothing0'])).toBe(false)
  })
  it('there is an end to them: the oldest goes, and a 17th recording is refused', () => {
    let d = newMarks({ h: '_bm' + 'a'.repeat(12), b: B, i: 9 }); const now = 1.9e12
    for (let i = 0; i < MARK_LIMITS.shown + 1; i++) d = putShown(d, rec, { id: String(i).padStart(8, '0'), c: i, file: 0, t: i }, now + i * 1000).doc
    expect([d.a[rec].length, d.a[rec].some(x => x[0] === '00000000'), cleanMarks(d, now + 1e6).a[rec].length]).toEqual([MARK_LIMITS.shown, false, MARK_LIMITS.shown])
    for (let i = 1; i < MARK_LIMITS.recordings; i++) d = putShown(d, B + ':' + (100 + i), { id: markId(), c: 1, file: 0, t: 1 }, now + 1e6).doc
    expect(putShown(d, B + ':999', { id: markId(), c: 1, file: 0, t: 1 }, now + 2e6)).toEqual({ ok: false, why: 'many' })
    const seen = readTogether([d]); const gone = takeAway(d, [{ id: '00000100', at: d.a[rec].find(x => x[0] === '00000100')[4] }], now + 3e6).doc
    expect([seen.a[rec].length, gone.a[rec].length]).toEqual([200, 199])
  })
})

/* ---- shown ---- */
class Node3 extends El {
  nodeType = 1
  set className (x) { this.attrs.class = x }
  get className () { return this.attrs.class ?? '' }
  get dataset () { return new Proxy({}, { set: (_, k, x) => { this.attrs['data-' + k] = String(x); return true } }) }
  click () { this.dispatch('click', {}) }
}
let root
beforeEach(() => { root = doc(); root.createElement = t => new Node3(t); root.createTextNode = text => ({ nodeType: 3, text, isText: true }); vi.stubGlobal('document', root) })
afterEach(() => vi.unstubAllGlobals())
const button = (label, run, { k = null } = {}) => { const b = new Node3('button', { 'data-k': k }, [label]); b.addEventListener('click', run); return b }
const press = (box, label) => { const b = box.querySelectorAll('button').find(b => b.textContent === label); if (!b) throw new Error('no ' + label + ' in ' + box.textContent); return b.click() }
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

describe('**check** lists them', () => {
  it('each with its place in both and **forget**; those left out are said', async () => {
    const { pairs } = await browser(); await pairs.show(v, REF, facts.n, ...at(5)); await pairs.show(v, REF, facts.n, at(2)[0], sec(9) + 50)
    const look = () => pairs.of(v, REF, facts, EN)
    const box = new Node3('div', {}, checkKids({ look, hand () {}, apart () {}, forget: ids => pairs.forget(v, REF, ids), button, shut () {} })); root.body.append(box)
    expect(box.querySelector('h3').textContent).toBe('places you showed')
    const list = () => box.querySelectorAll('.pairrow').map(x => x.textContent).filter(t => t.endsWith('forget'))
    expect(list()).toEqual([expect.stringMatching(/^Chapter 3, \d+ %does not fit, left out/), expect.stringMatching(/^Chapter 6, \d+ %=/)])
    press(box, 'forget'); await flush(); expect(list()).toHaveLength(1)
    press(box, 'forget'); await flush(); expect([list(), look().shown, box.querySelector('h3')]).toEqual([[], 0, null])
  })
  it('one piece has no chapters to list, and the first eight places are enough', async () => {
    const { pairs } = await browser(); for (let i = 1; i <= 10; i++) await pairs.show(ONE.v, REF, ONE.facts.n, i * 60000, i * 60000 / 13.9)
    const box = new Node3('div', {}, checkKids({ look: () => pairs.of(ONE.v, REF, ONE.facts, EN), hand () {}, apart () {}, forget: async () => false, button, shut () {} })); root.body.append(box)
    expect([box.querySelectorAll('.pairrow').length, box.textContent.includes('keep them apart')]).toEqual([8, false])
    press(box, '2 more'); expect(box.querySelectorAll('.pairrow')).toHaveLength(10)
    press(box, 'forget'); await flush(); expect(box.textContent).toContain('could not be kept')
  })
})

describe('the press in the reader', () => {
  function reader ({ p = plain, hears = null, stands = null, arrive = null, kept = { id: 'x', undo: vi.fn(async () => true) }, lines = () => [{ edge: 50, top: 100, height: 60, width: 300, rtl: false }] } = {}) {
    const clock = { t: 1e6 }; const said = []; const card = new Node3('div'); root.body.append(card)
    const env = { pair: vi.fn(() => p), heard: () => ({ T: null, at: 0 }), hears: paused => hears ?? (paused ? stands : null), show: vi.fn(async () => kept), info: {}, arrive, open () {}, play () {} }
    const part = createReadListen({ along: () => ({ may: () => true }), env, page: () => ({ c: at(5)[0], end: at(5)[0] + 900 }), known: () => facts, lang: () => 'en', lines, jump: (c, done) => done(true), back () {}, own: () => null, since: () => 0, other: () => 0, answered () {}, chapter: () => '', button, card: (k, m, t, ...kids) => { card.replaceChildren(...kids); return card }, shut: () => card.replaceChildren(), say: (k, text, ...b) => { said.push(text); card.replaceChildren(...b) }, acts: (...b) => new Node3('div', {}, b), height: () => 600, now: () => clock.t })
    return { part, env, said, card, clock, kept }
  }
  it('is there when something was heard just now, and for no two that cannot be tied', () => {
    expect(reader().part.tie(5)).toBe(null)
    expect(reader({ hears: 40 }).part.tie(5)).toBeTypeOf('function')
    const german = createPair({ facts, v: readBy(S), lang: ['de', 'en'] })
    for (const p of [german, null, made([], { row: [2, 5] }), made([], { row: [0, 5] })]) expect(reader({ p, hears: 40 }).part.tie(5)).toBe(null)
    expect(reader({ p: one([]), hears: 40 }).part.tie(5)).toBeTypeOf('function')
  })
  it('ties the words to what was heard last, once, for ten minutes', async () => {
    const [c, T] = at(5); const p = made([row('x', c, T, 1)]); p.places.used[0].id = 'x'
    const t = reader({ p, arrive: T }); t.part.begin(() => true)
    expect(t.card.textContent).toContain('choose \u201cthis is the place\u201d')
    await t.part.tie(c)()
    expect([t.env.show.mock.calls, t.said]).toEqual([[[c, T, facts.n]], [W.PAIR_TEXT.kept]])
    press(t.card, 'undo'); expect(t.kept.undo).toHaveBeenCalledOnce()
    expect(t.part.tie(c)).toBe(null)
    const late = reader({ arrive: T }); late.part.begin(() => true); late.clock.t += SHOW.for * 1000; expect(late.part.tie(c)).toBe(null)
  })
  it('heard on and paused again meanwhile: the second it stands at; an undo that fails is said', async () => {
    const t = reader({ arrive: 100, stands: 130, kept: { id: 'x', undo: async () => false } }); t.part.begin(() => true)
    await t.part.tie(5)(); expect(t.env.show.mock.calls[0][1]).toBe(130)
    press(t.card, 'undo'); await flush(); expect(t.said.at(-1)).toBe(W.PAIR_TEXT.stuck)
  })
  it('says when it does not fit and when it was not kept', async () => {
    const t = reader({ hears: 40 }); await t.part.tie(5)(); expect(t.said).toEqual([W.PAIR_TEXT.unfit])
    const n = reader({ hears: 40, kept: null }); await n.part.tie(5)(); expect([n.said, n.card.querySelectorAll('button').length]).toEqual([[W.PAIR_TEXT.unkept], 1])
  })
  it('in a paragraph that is washed', () => {
    const [c, T] = at(5); const p = made([row('a', c - 400, T - 400 / plain.rate, 1), row('b', c + 1200, T + 1200 / plain.rate, 2)])
    const lines = vi.fn(() => [{ edge: 50, top: 100, height: 60, width: 300, rtl: false }, { edge: 350, top: 10, height: 60, width: 300, rtl: true }])
    const t = reader({ p, lines }); t.part.listen()
    const [a, b] = t.part.layer.children
    expect([a.attrs.class, a.style.left, a.style.width, b.style.left, lines.mock.calls[0][2]]).toEqual(['wash', '50px', '300px', '50px', true])
  })
})

describe('a pairing that only the lengths made, where the reader said yes', () => {
  // the recording is cut every so many minutes, whatever the chapters are
  const SECS = S.map(x => x - 20); const all = SECS.reduce((a, b) => a + b, 0); const N = 9
  const cutByTime = soundOf(Array.from({ length: N }, () => ['', all / N]), { narrator: 'Ada Finch' })
  const heard = c => { const i = facts.toc.findLastIndex(e => e[2] <= c); return SECS.slice(0, i).reduce((a, b) => a + b, 0) + (c - facts.toc[i][2]) / L[i] * SECS[i] }
  const shown = (...of) => of.map(([f, off = 0], i) => { const c = Math.round(f * facts.n); const at = fileAt(cutByTime, heard(c) + off); return ['place00' + i, c, at.file, at.t, i + 1] })
  const yes = rows => createPair({ facts, v: cutByTime, lang: EN, row: [1, 1], shown: rows })
  it('several places that bear each other out go before it', () => {
    expect([yes([]).book.reason != null, yes([]).state]).toEqual([true, 'go'])
    for (const fs of [[0.2, 0.8], [0.15, 0.5, 0.85], [0.1, 0.3, 0.45, 0.7, 0.9]]) expect([fs.length, yes(shown(...fs.map(f => [f]))).places.left.length]).toEqual([fs.length, 0])
    const p = yes(shown([0.15], [0.5], [0.85])); const c = Math.round(facts.n * 0.6)
    expect([reckon(p, { c }).degree, Math.abs(reckon(p, { c }).T - heard(c)) < 60]).toEqual(['about', true])
  })
  it('a wrong one among them is left out all the same', () => {
    const p = yes(shown([0.15], [0.4, 900], [0.5], [0.85]))
    expect([p.places.used.map(x => x.id), p.places.left.map(x => x.id)]).toEqual([['place000', 'place002', 'place003'], ['place001']])
  })
})

describe('several books in one recording', () => {
  // the book is the one in the middle: what the whole recording takes says nothing about the pace it is read at
  const r = seeded(5); const [A, B, C] = [0, 1, 2].map(() => lengths(r, 12, 0.35, 14000))
  const secs = [...A, ...B, ...C].map(n => n / 13.9 * Math.exp(0.04 * r.wave()))
  const book = bookOf(B); const before = secs.slice(0, 12).reduce((a, b) => a + b, 0)
  const place = (v, i, k, when) => { const T = before + secs.slice(12, 12 + i).reduce((a, b) => a + b, 0) + B[i] / 2 / (B[i] / secs[12 + i]); return row('r' + k, book.toc[i][2] + Math.round(B[i] / 2), T, when, v) }
  const names = { named: i => `Book ${1 + Math.floor(i / 12)} Chapter ${i % 12 + 1}`, nameless: () => '', whole: null }
  for (const [how, name] of Object.entries(names)) {
    const v = name ? soundOf(secs.map((s, i) => [name(i), s])) : soundOf([['', secs.reduce((a, b) => a + b, 0)]])
    it('right places count, ' + how, () => {
      const rows = [1, 4, 7, 10].map((i, k) => place(v, i, k, 10 + k))
      for (const answer of name ? [null, [1, 1]] : [null]) {
        const p = createPair({ facts: book, v, lang: EN, row: answer, shown: rows })
        expect([p.state, left(p)]).toEqual(['go', []])
        const c = book.toc[6][2]
        expect(Math.abs(reckon(p, { c }).T - before - secs.slice(12, 18).reduce((a, b) => a + b, 0))).toBeLessThan(120)
      }
    })
    it('and one that is wrong does not, ' + how, () => {
      const rows = [1, 4, 7, 10].map((i, k) => place(v, i, k, 10 + k)); const f = fileAt(v, before / 2)
      const p = createPair({ facts: book, v, lang: EN, row: name && [1, 1], shown: [...rows, ['wrong000', book.toc[6][2], f.file, f.t, 99]] })
      expect(left(p)).toEqual(['wrong'])
    })
  }
})
