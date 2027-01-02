import { describe, it, expect, vi } from 'vitest'
import { LOCAL, canon, isMarksId, isSingletonId, isPlaylistId, changeKind } from '../js/docs.js'
import { MARK_LIMITS as L, cleanMarks, joinSame, readTogether, afterOthers, newMarks, marksId, markId, quoteOf, bytesOf, setPlace, setFinished, setFresh, addBack, setBook, setAnswer, putMark, takeAway, clearAll, useCopy, copyOffer, sharePlace, toFile, fromFile, takeFile, sizeOf, inProgress, fileOf } from '../js/bookmarks.js'

const T = 1_800_000_000 // seconds
const ms = s => s * 1000
const B = 'b'.repeat(40); const F = 'f'.repeat(32); const G = '0'.repeat(32)
const REC = 'a'.repeat(40) + ':0'
const id = n => '_bm' + n.padEnd(12, 'a')
const doc = (h, at, o = {}) => ({ h: id(h), u: ms(at), k: 1, b: B, i: 2, f: F, ti: 'The Paper Lighthouse', au: 'Mara Quill', e: at, ...o })
const mark = (name, at, c = 10, note) => [name.padEnd(8, '0'), 2, c, c + 5, at, 'the lamp', ...(note ? [note] : [])]
const ids = t => t.m.map(r => r[0].replace(/0+$/, ''))
const clean = d => cleanMarks(d, ms(T))
const orders = list => list.length < 2 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map(r => [x, ...r]))

describe('the document\'s form (stored and synced: it can only be added to)', () => {
  const whole = doc('one', T, {
    c: T - 900, pos: [1200, 5000, T - 5], w: [0, T - 6], j: [[30, T - 7], [20, T - 8]],
    m: [mark('one', T - 9), ['two00000', 1, 40, 40, T - 9, 'the door', 'a note\nof two lines']],
    g: [['gone0000', T - 10]], a: { [REC]: [['shown000', 70, 3, 12.5, T - 11]] }, p: { [REC]: [2, T - 12] }, s: [G, T - 13]
  })
  it('comes back as it is', () => {
    expect(clean(whole)).toEqual(whole)
    expect(canon(clean(clean(whole)))).toBe(canon(whole))
    expect(newMarks({ h: id('one'), b: B, i: 2 })).toEqual({ h: id('one'), u: 0, k: 1, b: B, i: 2, f: '', ti: '', au: '' })
  })
  it('uses no key that other pages take off or read as something else', () => {
    for (const k of [...LOCAL, 'x']) expect(Object.keys(whole)).not.toContain(k)
    expect(isMarksId(whole.h) && isSingletonId(whole.h) && !isPlaylistId(whole.h)).toBe(true)
    expect([isMarksId('_bm'), isMarksId('_bmAaaaaaaaaaaa'), isMarksId('_plaaaaaaaaaaaa'), isMarksId(5)]).toEqual([false, false, false, false])
    expect(changeKind(whole, { ...whole, pos: [1, 2, 3] })).toBe('quiet') // pages turning are sent in the slow batch
    expect(changeKind(whole, { ...whole, w: [1, 2] })).toBe('normal')
  })
  it('ids', () => {
    for (let i = 0; i < 50; i++) { expect(isMarksId(marksId())).toBe(true); expect(markId()).toMatch(/^[0-9A-Za-z]{8}$/) }
    expect(marksId(a => a.fill(0))).toBe('_bmaaaaaaaaaaaa')
    expect(fileOf(whole)).toBe(B + ':2')
  })
  it('what a mark keeps of the words', () => {
    expect(quoteOf('  a\n b\u202e ', 2)).toBe('a b')
    expect(quoteOf('x'.repeat(100), 1)).toHaveLength(80)
    expect(quoteOf('a'.repeat(200) + 'z'.repeat(200), 2)).toBe('a'.repeat(180) + '…' + 'z'.repeat(90))
    expect(quoteOf('y'.repeat(280), 2)).toHaveLength(280)
    expect(quoteOf('y'.repeat(79) + '\u{1F3EE}', 1)).toBe('y'.repeat(79))
    expect(quoteOf(null, 2)).toBe('')
  })
})

describe('a stranger\'s document', () => {
  it('is refused whole, or held to types, ranges and caps', () => {
    for (const bad of [null, [], 'x', { ...doc('a', T), k: 2 }, { ...doc('a', T), b: 'x' }, { ...doc('a', T), i: -1 }, { ...doc('a', T), i: 1.5 }, { ...doc('a', T), h: '_cols' }, { h: id('a'), u: 1, x: 1 }, { ...doc('a', T), pad: 'x'.repeat(L.refuse) }]) expect(cleanMarks(bad)).toBe(null)
    const loop = doc('a', T); loop.me = loop
    expect(cleanMarks(loop)).toBe(null)
    const got = clean(doc('a', T, {
      f: 'no', ti: 'a\nb\u202e' + 'x'.repeat(500), au: 7, c: -1, pos: [5, 'x', T], w: [3, T], s: ['x', T],
      j: 'x', m: [null, ['short', 2, 1, 2, T, 'q'], ['aaaaaaaa', 3, 1, 2, T, 'q'], ['aaaaaaaa', 2, 5, 2, T, 'q'], ['bbbbbbbb', 2, 1, 2, T, 7, 9], ['cccccccc', 2, -1, 2, T, 'q'], ['dddddddd', 2, 1, 2, T, 'q\0\u202e', 'n\u0007\r\no' + 'x'.repeat(9000)]],
      g: [['x', T], ['eeeeeeee', 'T'], ['hhhhhhhh', -T]], a: { nowhere: [], [REC]: [['ffffffff', 1, 0, -5, T], ['gggggggg', 1, 0, Infinity, T]] }, p: { [REC]: [7, T], x: [1, T] }
    }))
    expect([got.f, got.ti.length, got.ti.slice(0, 4), got.au]).toEqual(['', 120, 'a bx', ''])
    expect(Object.keys(got).sort()).toEqual(['au', 'b', 'e', 'f', 'h', 'i', 'k', 'm', 'ti', 'u'])
    expect(got.m.map(r => [r[0], r[5], r[6]?.slice(0, 4), r[6]?.length])).toEqual([['aaaaaaaa', 'q', undefined, undefined], ['bbbbbbbb', '', undefined, undefined], ['dddddddd', 'q', 'n\nox', 4000]])
  })
  it('the caps of its lists: the newest stay', () => {
    const got = clean(doc('a', T, {
      m: Array.from({ length: 1100 }, (_, i) => [String(i).padStart(8, '0'), 1, i, i, T - 2000 + i, '']),
      g: Array.from({ length: 1100 }, (_, i) => ['g' + String(i).padStart(7, '0'), T - 2000 + i]),
      a: Object.fromEntries(Array.from({ length: 20 }, (_, k) => ['a'.repeat(38) + String(k).padStart(2, '0') + ':0', Array.from({ length: k ? 1 : 250 }, (_, i) => ['s' + k.toString(36) + String(i).padStart(6, '0'), 1, 0, 1, T - 500 + i])]))
    }))
    expect([got.m.length, got.m[0][0], got.g.length, got.g.at(-1)[0], Object.keys(got.a).length, Object.values(got.a)[0].length]).toEqual([1000, '00000100', 1000, 'g0000100', 16, 200])
  })
  it('small keys a later version added stay, large ones do not, and none of the keys that never may', () => {
    const got = clean(doc('a', T, { zz: { a: 1 }, big: 'x'.repeat(5000), t: 1, fb: 1 }))
    expect([got.zz, 'big' in got, 't' in got, 'fb' in got]).toEqual([{ a: 1 }, false, false, false])
  })
  it('is never one the bridge would refuse, counted as it counts', () => {
    expect(clean(doc('a', T, { ti: 'x', pad: '灯'.repeat(90000) }))).toBe(null)
    expect(bytesOf({ a: '灯' })).toBe(11)
  })
})

describe('the documents of several browsers', () => {
  const phone = doc('phone', T - 10, { pos: [900, 5000, T - 10], w: [1, T - 50], j: [[1, T - 60]], m: [mark('both', T - 30, 10, 'from the phone'), mark('phone', T - 30, 5)], g: [['desk0000', T - 20]], a: { [REC]: [['shownone', 5, 0, 5, T - 40]] }, p: { [REC]: [0, T - 90] } })
  const desk = doc('desk', T - 5, { pos: [300, 5000, T - 15], w: [0, T - 40], j: [[2, T - 70]], m: [mark('both', T - 25, 10, 'from the desktop'), mark('desk', T - 30, 20)], a: { [REC]: [['showntwo', 6, 0, 6, T - 41]] }, p: { [REC]: [1, T - 80] }, s: [G, T - 9] })
  const tablet = doc('tablet', T - 200, { ti: 'Old', m: [mark('old', T - 300, 1)], c: T - 200 })
  it('read the same in every order: the newest of each, and what anybody took away is gone', () => {
    for (const order of orders([phone, desk, tablet].map(clean))) {
      const t = readTogether(order, id('desk'))
      expect(t.place).toEqual([900, 5000, T - 10, F])
      expect(t.own).toEqual([300, 5000, T - 15, F])
      expect(t.other).toEqual(t.place)
      expect([t.w, t.j, t.p, t.s, t.c]).toEqual([[0, T - 40], [[2, T - 70]], { [REC]: [1, T - 80] }, [G, T - 9], T - 200])
      expect(ids(t)).toEqual(['phone', 'both'])
      expect(t.m[1][6]).toBe('from the desktop')
      expect(t.a[REC].map(r => r[0])).toEqual(['shownone', 'showntwo'])
      expect([t.ti, inProgress(t)]).toEqual(['The Paper Lighthouse', true])
    }
  })
  it('at the same moment the document with the greater id holds', () => {
    const a = clean(doc('a', T, { m: [mark('x', T, 1, 'a')], pos: [1, 9, T], p: { [REC]: [0, T] } })); const b = clean(doc('b', T, { m: [mark('x', T, 1, 'b')], pos: [2, 9, T], p: { [REC]: [1, T] } }))
    for (const order of orders([a, b])) { const t = readTogether(order); expect([t.m[0][6], t.place[0], t.p[REC][0], t.own]).toEqual(['b', 2, 1, null]) }
  })
  it('cleared at takes everything up to it, and what names the book', () => {
    const cleared = clearAll(clean(desk), ms(T - 5), T - 5)
    expect(cleared).toEqual({ h: id('desk'), u: ms(T - 5), k: 1, b: B, i: 2, f: '', ti: '', au: '', c: T - 5 })
    const t = readTogether([clean(phone), cleared])
    expect([t.place, t.w, t.m, t.a, t.p, t.ti, inProgress(t)]).toEqual([null, null, [], {}, {}, '', false])
    // an offline phone turns a page afterwards: its new place stays, its old marks do not come back
    const turned = clean(setPlace({ ...clean(phone), u: ms(T) }, 950, 5000, ms(T)))
    const after = readTogether([turned, cleared])
    expect([after.place[0], after.m]).toEqual([950, []])
    expect(afterOthers(turned, [turned, cleared], { now: ms(T) })).toEqual({ ...turned, f: '', ti: '', au: '', e: undefined, j: undefined, m: undefined, g: turned.g, w: undefined, a: undefined, p: undefined })
  })
  it('a finished book is not in progress, and one without a place neither', () => {
    expect([inProgress(readTogether([clean(doc('a', T, { pos: [1, 2, T], w: [1, T] }))])), inProgress(readTogether([clean(doc('a', T))]))]).toEqual([false, false])
  })
})

describe('one document, in several states', () => {
  const base = clean(doc('me', T - 100, { pos: [1, 50, T - 100], m: [mark('a', T - 100)], j: [[5, T - 100]] }))
  const one = clean(doc('me', T - 50, { pos: [2, 50, T - 50], m: [mark('a', T - 50, 10, 'changed'), mark('b', T - 50)], a: { [REC]: [['shownone', 1, 0, 1, T - 50]] }, p: { [REC]: [1, T - 50] }, w: [1, T - 50] }))
  const two = clean(doc('me', T - 40, { pos: [3, 50, T - 40], g: [['a0000000', T - 60]], p: { [REC]: [0, T - 40] }, j: [[6, T - 40]], s: [G, T - 40] }))
  it('two tabs, a leaving note and an older copy: the same in every order, and twice is once', () => {
    const seen = new Set()
    for (const o of orders([base, one, two])) {
      const all = o.reduce(joinSame)
      seen.add(canon(all))
      expect(canon(joinSame(all, o[0]))).toBe(canon(all))
    }
    expect(seen.size).toBe(1)
    const all = [base, one, two].reduce(joinSame)
    expect([all.pos[0], all.w[0], all.j.map(r => r[0]), ids(all), all.m[0][6], all.p[REC][0], all.a[REC].length, all.s[0], all.u]).toEqual([3, 1, [6, 5], ['a', 'b'], 'changed', 0, 1, G, ms(T - 40)])
  })
  it('a removed mark does not come back with an older copy', () => {
    const removed = takeAway(one, [{ id: 'a0000000', at: T - 50 }], ms(T - 30)).doc
    expect(ids(joinSame(base, { ...removed, u: ms(T - 30) }))).toEqual(['b'])
  })
  it('a cleared one does not get its names or its marks back from an older copy', () => {
    const cleared = clearAll(one, ms(T - 20))
    for (const o of orders([base, one, { ...cleared, u: ms(T - 20) }])) expect(o.reduce(joinSame)).toEqual({ ...cleared, u: ms(T - 20) })
  })
  it('keeps the small keys of a later version', () => {
    expect(joinSame({ ...base, zz: 1, e: T }, two).zz).toBe(1)
  })
})

describe('taken away: when an entry may be dropped', () => {
  const OLD = T - L.keep - 10
  const own = clean(doc('me', T, { g: [['a0000000', OLD], ['b0000000', T - 10]] }))
  const gone = d => (d.g ?? []).map(r => r[0][0]).join('')
  it('only old, and held by nobody, and after a sync: each alone is not enough', () => {
    const all = o => gone(afterOthers(own, [own, ...o.others ?? []], { now: ms(T), synced: o.synced }))
    expect(all({ synced: ms(T) })).toBe('b')
    expect(all({ synced: 0 })).toBe('ba') // a new bridge, no sync finished yet
    expect(all({ synced: ms(OLD) })).toBe('ba') // the last sync was before
    expect(all({ synced: ms(T), others: [clean(doc('year', OLD - 5, { m: [mark('a', OLD - 9)] }))] })).toBe('ba') // somebody was away for a year
    expect(all({ synced: ms(T), others: [clean(doc('year', OLD - 5, { a: { [REC]: [['a0000000', 1, 0, 1, OLD - 9]] } }))] })).toBe('ba')
  })
  it('what another took away goes out of this document, and only what is older', () => {
    const mine = clean(doc('me', T, { m: [mark('a', T - 50), mark('b', T - 5)], a: { [REC]: [['shownone', 1, 0, 1, T - 50]] } }))
    const other = clean(doc('other', T, { g: [['a0000000', T - 20], ['b0000000', T - 20], ['shownone', T - 20]] }))
    const next = afterOthers(mine, [mine, other], { now: ms(T) })
    expect([ids(next), next.a]).toEqual([['b'], undefined])
    const elsewhere = { ...other, i: 3 } // of another file
    expect(afterOthers(mine, [mine, elsewhere], { now: ms(T) })).toEqual(mine)
  })
  it('a browser back after a year at a new and empty bridge loses nothing', () => {
    const back = clean(doc('me', T - 365 * 86400, { m: [mark('a', T - 365 * 86400)], pos: [5, 9, T - 365 * 86400] }))
    expect(afterOthers(back, [back], { now: ms(T), synced: ms(T) })).toEqual(back)
  })
})

describe('changes', () => {
  const me = clean(doc('me', T - 100))
  it('a place, finished, a way back, what the book is', () => {
    const d = setPlace(me, 40, 0, ms(T))
    expect(d.pos).toEqual([40, 0, T])
    expect(setPlace(d, 41, 0, ms(T)).pos[2]).toBe(T + 1) // newer, also within the same second
    const known = setBook({ ...d, f: '', ti: '' }, { f: G, n: 900, ti: 'Known\n', au: '' }, ms(T))
    expect([known.pos, known.f, known.ti, known.au]).toEqual([[40, 900, T], G, 'Known', 'Mara Quill'])
    expect(setBook(setPlace(me, 40, 800, ms(T)), { f: G, n: 900 }, ms(T)).pos[1]).toBe(800)
    expect([setFinished(me, true, ms(T)).w, setFinished(setFinished(me, true, ms(T)), false, ms(T)).w]).toEqual([[1, T], [0, T + 1]])
    expect(setFresh(me, G, ms(T)).s).toEqual([G, T])
    expect([1, 2, 3, 4, 2].reduce((x, c, i) => addBack(x, c, ms(T + i)), me).j.map(r => r[0])).toEqual([2, 4, 3])
    expect(clean({ ...setPlace(me, 41, 0, ms(T)), u: ms(T) }).pos[2]).toBe(T)
  })
  it('a mark is made, changed (also one from elsewhere), and removed and made again within one second', () => {
    let r = putMark(me, { id: 'a0000000', kind: 2, c0: 1, c1: 9, quote: 'the lamp' }, ms(T))
    expect(r.doc.m).toEqual([['a0000000', 2, 1, 9, T, 'the lamp']])
    r = putMark(r.doc, { id: 'a0000000', kind: 2, c0: 1, c1: 9, quote: 'the lamp', note: 'yes', was: T + 1 }, ms(T))
    expect(r.doc.m).toEqual([['a0000000', 2, 1, 9, T + 2, 'the lamp', 'yes']])
    const gone = takeAway(r.doc, [{ id: 'a0000000', at: T + 2 }], ms(T)).doc
    expect([gone.m, gone.g]).toEqual([undefined, [['a0000000', T + 2]]])
    expect(putMark(gone, { id: 'a0000000', kind: 1, c0: 1 }, ms(T)).doc.m).toEqual([['a0000000', 1, 1, 1, T + 3, '']])
  })
  it('a full document takes no more marks, but always a place, and removing always works', () => {
    let d = me; let n = 0; let r
    for (;; n++) { r = putMark(d, { id: String(n).padStart(8, '0'), kind: 2, c0: n, quote: 'q'.repeat(280), note: 'n'.repeat(4000) }, ms(T)); if (!r.ok) break; d = r.doc }
    expect([r.why, n]).toEqual(['full', 13])
    expect(sizeOf(setPlace(d, 1, 2, ms(T)))).toBeLessThan(L.doc)
    expect(takeAway(d, d.m.map(m => ({ id: m[0], at: m[4] })), ms(T)).doc.m).toBe(undefined)
    const many = { ...me, m: Array.from({ length: 1000 }, (_, i) => [String(i).padStart(8, '0'), 1, i, i, T, '']) }
    expect(putMark(many, { id: 'zzzzzzzz', kind: 1, c0: 1 }, ms(T)).why).toBe('many')
    const all = { ...me, g: Array.from({ length: 1000 }, (_, i) => [String(i).padStart(8, '0'), T]) }
    expect(takeAway(all, [{ id: 'zzzzzzzz', at: T }], ms(T))).toEqual({ ok: false, why: 'gone' })
    expect(takeAway(all, [{ id: '00000001', at: T }], ms(T)).ok).toBe(true)
  })
  it('shown places give way when the document is full', () => {
    const a = Object.fromEntries(Array.from({ length: 16 }, (_, k) => ['a'.repeat(38) + (10 + k) + ':0', Array.from({ length: 200 }, (_, i) => [k.toString(36) + String(i).padStart(7, '0'), 1e7, 0, 1000.5, T - 9000 + i * 16 + k])]))
    const got = clean(doc('me', T, { a }))
    expect(sizeOf(got)).toBeLessThanOrEqual(L.doc)
    expect(got.a['a'.repeat(38) + '25:0'][0][0]).toBe('f0000199')
  })
})

describe('the same words in another copy', () => {
  const there = readTogether([clean(doc('there', T, { b: 'c'.repeat(40), pos: [70, 5000, T - 9], m: [mark('a', T - 9)], w: [0, T - 9], a: { [REC]: [['shownone', 1, 0, 1, T]] }, p: { [REC]: [1, T] } }))])
  it('is offered, not for a short book, not twice, and never over something that is here', () => {
    expect(copyOffer(null, [there], { f: F, n: 5000 })).toEqual({ from: there, place: true, marks: 1 })
    expect(copyOffer(null, [there], { f: F, n: 999 })).toBe(null)
    expect(copyOffer(null, [there], { f: '', n: 5000 })).toBe(null)
    expect(copyOffer(null, [], { f: F, n: 5000 })).toBe(null)
    const here = o => readTogether([clean(doc('me', T, o))], id('me'))
    for (const o of [{ pos: [1, 2, T] }, { m: [mark('z', T)] }, { w: [1, T] }, { s: [F, T] }]) expect(copyOffer(here(o), [there], { f: F, n: 5000 })).toBe(null)
    expect(copyOffer(here({ s: [G, T] }), [there], { f: F, n: 5000 })).not.toBe(null)
    expect(copyOffer(null, [readTogether([clean(doc('x', T))])], { f: F, n: 5000 })).toBe(null)
  })
  it('use them: the place and the marks come, and twice changes nothing', () => {
    const me = clean(doc('me', T))
    const once = useCopy(me, there, ms(T))
    expect([once.pos, ids(once), once.w, Object.keys(once.a), once.p]).toEqual([[70, 5000, T], ['a'], [0, T - 9], [REC], { [REC]: [1, T] }])
    expect(useCopy(once, there, ms(T + 5))).toEqual(once)
  })
})

describe('in a library file', () => {
  const t = readTogether([clean(doc('me', T, { pos: [40, 900, T - 9], w: [0, T - 9], j: [[7, T - 9]], a: { [REC]: [['shownone', 1, 0, 1, T]] }, s: [G, T], m: [mark('secret', T)], g: [['gone0000', T]], c: T - 99 })), clean(doc('other', T, { pos: [50, 900, T] }))], id('me'))
  const entry = toFile({ b: B, i: 2, ...t })
  it('holds the place and what goes with it, and never an id, a mark, what was taken away or a clearing', () => {
    expect(entry).toEqual({ b: B, i: 2, f: F, ti: 'The Paper Lighthouse', au: 'Mara Quill', pos: [40, 900, T - 9], w: [0, T - 9], j: [[7, T - 9]], a: { [REC]: [['shownone', 1, 0, 1, T]] }, s: [G, T] })
    expect(toFile({ b: B, i: 2, ...readTogether([clean(doc('me', T, { m: [mark('a', T)] }))]) })).toBe(null)
    expect(toFile({ b: B, i: 2, ...readTogether([clean(doc('o', T, { pos: [5, 9, T] }))], id('me')) }).pos).toEqual([5, 9, T])
  })
  it('is cleaned when it is read: no clearing, no removal, one entry a file', () => {
    const got = fromFile([null, { b: 'x' }, { ...entry, c: T, g: [['gone0000', T]], m: [mark('a', T)], h: id('evil'), u: 5 }, { ...entry, pos: [1, 2, T] }, { b: B, i: 3 }], ms(T))
    expect(got).toEqual([entry])
    expect(fromFile('x')).toEqual([])
  })
  it('a place from a file is the place only where there is none, else a way back', () => {
    const e = { ...entry, pos: [40, 900, T - 500] }
    expect(takeFile(newMarks({ h: id('new'), b: B, i: 2 }), e, null, ms(T))).toMatchObject({ h: id('new'), pos: [40, 900, T - 500], f: F, w: [0, T - 9], j: [[7, T - 9]], s: [G, T] })
    const me = clean(doc('me', T, { pos: [300, 900, T - 1], w: [1, T - 1] }))
    const next = takeFile(me, e, readTogether([me], me.h), ms(T))
    expect([next.pos, next.w, next.j.map(r => r[0])]).toEqual([[300, 900, T - 1], [1, T - 1], [40, 7]])
    const fresh = newMarks({ h: id('new'), b: B, i: 2 }) // another device has a place
    expect(takeFile(fresh, e, readTogether([me], fresh.h), ms(T))).toMatchObject({ j: [[40, T], [7, T - 9]] })
    expect(takeFile(me, { ...e, pos: [300, 900, T], j: undefined, a: undefined, s: undefined, w: undefined }, readTogether([me], me.h), ms(T)).j).toBe(undefined)
  })
})

describe('clocks that are wrong', () => {
  const YEAR = 365 * 86400
  const me = doc('me', T, { c: T - 500, pos: [9, 100, T - 5], w: [0, T - 6], j: [[2, T - 8], [1, T - 9]], m: [mark('a', T - 90), mark('b', T - 80)], g: [['gone0000', T - 70]], s: [G, T - 60] })
  it('a document reads the same whatever the clock and its own stamp say', () => {
    const was = vi.spyOn(Date, 'now')
    for (const at of [0, T - 9 * YEAR, T, T + 9 * YEAR]) {
      was.mockReturnValue(ms(at))
      for (const u of [1, ms(T - 9 * YEAR), ms(T), ms(T + 9 * YEAR)]) expect(cleanMarks({ ...me, u }, ms(at))).toEqual({ ...me, u })
    }
    was.mockRestore()
  })
  it('a change on a start with the clock behind is the newest all the same', () => {
    const early = ms(T - 9 * YEAR)
    const r = putMark(takeAway(clean(me), [{ id: 'a0000000', at: T - 90 }], early).doc, { id: 'b0000000', kind: 2, c0: 1, c1: 2, note: 'the edit' }, early)
    const d = clean({ ...setPlace(r.doc, 50, 100, early), u: early })
    for (const all of [d, joinSame(d, clean(me)), joinSame(clean(me), d)]) expect([all.pos[0], ids(all), all.m[0][6]]).toEqual([50, ['b'], 'the edit'])
  })
  it('after a clock that was ahead: the first page turn and the first bookmark after a clearing stay', () => {
    const cleared = { ...clearAll(clean(me), ms(T + YEAR)), u: ms(T + YEAR) }
    for (const u of [ms(T), ms(T + YEAR) + 1]) { // the bridge lowered it, or not
      const d = clean({ ...putMark(setPlace(clean(cleared), 7, 100, ms(T)), { id: 'new00000', kind: 1, c0: 7 }, ms(T)).doc, u })
      expect([d.pos[0], ids(d)]).toEqual([7, ['new']])
      const t = readTogether([d, clean(doc('old', T, { m: [mark('a', T - 1)] }))], id('me'))
      expect([t.place[0], ids(t)]).toEqual([7, ['new']])
    }
  })
  it('another device\'s times far ahead win until this one says something new about the same thing, and not after', () => {
    const far = clean(doc('zfar', T, { u: ms(T + YEAR), c: T + YEAR, pos: [9, 100, T + YEAR + 5], w: [1, T + YEAR + 5], s: [F, T + YEAR + 5], m: [mark('a', T + YEAR + 5, 10, 'theirs')] }))
    const seen = d => readTogether([d, far], id('me'))
    let d = newMarks({ h: id('me'), b: B, i: 2 })
    d = setPlace(d, 50, 100, ms(T), seen(d)); d = setFinished(d, false, ms(T), seen(d)); d = setFresh(d, G, ms(T), seen(d)); d = addBack(d, 3, ms(T), seen(d))
    d = putMark(d, { id: 'a0000000', kind: 2, c0: 10, note: 'mine' }, ms(T), seen(d)).doc
    d = putMark(d, { id: 'n0000000', kind: 1, c0: 1 }, ms(T), seen(d)).doc
    const t = seen(clean({ ...d, u: ms(T) }))
    expect([t.place[0], t.w[0], t.s[0], t.j[0][0], ids(t), t.m[1][6]]).toEqual([50, 0, G, 3, ['n', 'a'], 'mine'])
    const gone = takeAway(d, [{ id: 'a0000000', at: t.m[1][4] }], ms(T)).doc
    expect(ids(seen(clean(gone)))).toEqual(['n'])
    const back = putMark(newMarks({ h: id('third'), b: B, i: 2 }), { id: 'a0000000', kind: 1, c0: 4 }, ms(T), seen(gone)).doc
    expect(ids(readTogether([back, gone, far]))).toEqual(['n', 'a'])
  })
})

describe('what a later version adds under k 1', () => {
  const more = doc('me', T, {
    zz: { tone: 1 }, pos: [5, 9, T, 'x'], w: [1, T, { how: 1 }], j: [[1, T, 7]], s: [G, T, 0],
    m: [['aaaaaaaa', 2, 1, 2, T, 'q', '', 3], ['bbbbbbbb', 2, 2, 3, T, 'q', 'note', 4, [5]], ['cccccccc', 7, 3, 4, T, 'q', 'of a new kind']],
    g: [['dddddddd', T, 1]], a: { [REC]: [['eeeeeeee', 1, 0, 1, T, 'by ear']] }, p: { [REC]: [1, T, 0.5] }
  })
  it('stays, and is joined and sent on', () => {
    expect(clean(more)).toEqual(more)
    expect(joinSame(clean(more), clean({ ...more, u: ms(T - 5), m: [], g: [] }))).toEqual(more)
    const t = readTogether([clean(more)], id('me'))
    expect([t.place, t.m.map(r => r[0][0]), t.strange.map(r => r[0][0])]).toEqual([[5, 9, T, F], ['a', 'b'], ['c']])
  })
  it('a mark that is changed here keeps it', () => {
    const r = putMark(clean(more), { id: 'bbbbbbbb', kind: 2, c0: 2, c1: 3, quote: 'q' }, ms(T)).doc
    expect(r.m[1]).toEqual(['bbbbbbbb', 2, 2, 3, T + 1, 'q', '', 4, [5]])
    const other = putMark(newMarks({ b: B, i: 2 }), { id: 'aaaaaaaa', kind: 2, c0: 1, note: 'n' }, ms(T), readTogether([clean(more)])).doc
    expect(other.m[0].slice(6)).toEqual(['n', 3])
  })
  it('within the caps; a row that holds more keeps what this version knows', () => {
    const loop = []; loop.push(loop)
    for (const big of ['x'.repeat(L.extra), loop]) expect(cleanMarks({ ...more, m: [['aaaaaaaa', 2, 1, 2, T, 'q', 'n', 'x'.repeat(L.extra)]], pos: [5, 9, T, big === loop ? 'x'.repeat(L.extra) : big] })).toMatchObject({ m: [['aaaaaaaa', 2, 1, 2, T, 'q', 'n']], pos: [5, 9, T] })
    expect(clean({ ...more, m: [['aaaaaaaa', 100, 1, 2, T, 'q'], ['bbbbbbbb', 1.5, 1, 2, T, 'q'], ['cccccccc', 0, 1, 2, T, 'q']] }).m).toBe(undefined)
  })
})

describe('room, as the bridge counts it', () => {
  const full = (h, at, n = 15) => { // as many of the longest notes as there is room for, in letters of three bytes
    let d = { ...newMarks({ h: id(h), b: h[0].repeat(40).replace(/[^a-f]/g, 'c'), i: 0 }), f: F, u: ms(at) }
    for (let i = 0; i < n; i++) { const r = putMark(d, { id: h.padEnd(5, '0') + String(i).padStart(3, '0'), kind: 2, c0: i, c1: i + 1, quote: '灯'.repeat(280), note: '灯'.repeat(4000) }, ms(at)); if (!r.ok) break; d = r.doc }
    return d
  }
  it('another copy\'s marks come while there is room, the newest first, and never make a document nobody takes', () => {
    let d = full('mine', T)
    const had = d.m.length
    for (let k = 0; k < 6; k++) d = useCopy(d, readTogether([full('copy' + k, T - 100 * k - 50)]), ms(T))
    expect(d.m.length).toBe(had)
    expect(bytesOf(d)).toBeLessThanOrEqual(L.bytes)
    const some = useCopy(full('mine', T, 9), readTogether([full('copy', T - 50, 0), { ...full('copy', T - 50), m: full('copy', T - 50).m.map((r, i) => [...r.slice(0, 4), T - 50 + i, ...r.slice(5)]) }]), ms(T))
    expect(some.m.length).toBe(had)
    expect(some.m.filter(r => r[0].startsWith('copy')).map(r => r[2])).toEqual([9, 10, 11, 12].slice(-(had - 9)))
    expect(clean({ ...some, u: ms(T) })).not.toBe(null)
  })
  it('two full states joined stay one the bridge takes and this page reads; the oldest marks give way', () => {
    const a = full('mine', T); const b = { ...full('tab', T - 500), h: a.h, b: a.b, i: a.i }
    const g = Array.from({ length: L.gone }, (_, i) => ['g' + String(i).padStart(7, '0'), T])
    const all = joinSame({ ...a, g }, b)
    expect(bytesOf(all)).toBeLessThanOrEqual(L.bytes)
    expect(bytesOf(all)).toBeGreaterThan(L.bytes - 14000)
    expect(all.m.filter(r => r[4] === T)).toHaveLength(a.m.length)
    expect([clean(all), joinSame(b, { ...a, g }), joinSame(all, b)]).toEqual([all, all, all])
  })
  it('a copy that is asked for comes also after a clearing here', () => {
    const d = { ...newMarks({ h: id('me'), b: B, i: 2 }), c: T }
    const got = useCopy(d, readTogether([full('copy', T - 50, 2)]), ms(T))
    expect([got.m.length, got.m[0][4]]).toEqual([2, T + 1])
  })
})

describe('a place from a backup', () => {
  it('keeps its own time, so a phone that read on since has the newer one', () => {
    const me = newMarks({ h: id('zzz'), b: B, i: 2 })
    const got = takeFile(me, { b: B, i: 2, f: F, ti: '', au: '', pos: [40, 900, T - 9000] }, null, ms(T))
    const phone = clean(doc('phone', T, { pos: [300, 900, T - 100] }))
    expect(readTogether([got, phone], me.h).place[0]).toBe(300)
    const cleared = takeFile({ ...me, c: T - 50 }, { b: B, i: 2, f: F, ti: '', au: '', pos: [40, 900, T - 9000] }, null, ms(T))
    expect(cleared.pos).toEqual([40, 900, T - 49])
  })
})

describe('the horizon: times nobody can have written', () => {
  const END = T + L.horizon
  const mine = () => newMarks({ h: id('me'), b: B, i: 2 })
  const FAR = [END - 1, END, END + 1, 9999999950, 9999999999, 1e10, Number.MAX_SAFE_INTEGER]
  const at = (d, s) => cleanMarks(structuredClone(d), ms(s))
  /** Fifty changes, five seconds apart, each stored and read again; the last one has to hold. */
  const fifty = (change, holds, far) => {
    let d = mine()
    for (let i = 1; i <= 50; i++) {
      const now = T + i * 5; const others = far.map(x => at(x, now))
      d = at({ ...change(d, i, ms(now), readTogether([d, ...others], d.h)), u: ms(now) }, now + 1)
      holds(readTogether([d, ...far.map(x => at(x, now + 1))], d.h), i, d)
    }
  }
  it('a place', () => {
    for (const t of FAR) fifty((d, i, now, seen) => setPlace(d, i, 100, now, seen), (r, i) => expect([t, r.place?.[0], r.own?.[0]]).toEqual([t, i, i]), [doc('z', T, { pos: [99, 100, t] })])
  })
  it('a clearing', () => {
    for (const t of FAR) fifty((d, i, now, seen) => setPlace(d, i, 100, now, seen), (r, i) => expect([t, r.place?.[0]]).toEqual([t, i]), [doc('z', T, { c: t })])
    const cleared = clearAll(at(doc('me', T, { pos: [1, 2, END + 9], m: [mark('a', END + 9)] }), T), ms(T))
    expect(cleared.c).toBe(T)
  })
  it('finished, and the answer about another copy', () => {
    for (const t of FAR) fifty((d, i, now, seen) => setFresh(setFinished(d, i % 2, now, seen), G, now, seen), (r, i) => expect([t, r.w[0], r.s[0]]).toEqual([t, i % 2, G]), [doc('z', T, { w: [0, t], s: [F, t] }), doc('y', T, { w: [1, t] })])
  })
  it('what was taken away, and a mark', () => {
    for (const t of FAR) {
      for (const o of [{ g: [['a0000000', t]] }, { m: [mark('a', t, 10, 'theirs')] }]) fifty((d, i, now, seen) => putMark(d, { id: 'a0000000', kind: 2, c0: 1, note: 'n' + i }, now, seen).doc ?? d, (r, i) => expect([t, r.m[0]?.[6]]).toEqual([t, 'n' + i]), [doc('z', T, o)])
      const theirs = at(doc('z', T, { m: [mark('a', t)] }), T + 5)
      const gone = takeAway(mine(), [{ id: 'a0000000', at: theirs.m[0][4] }], ms(T + 5)).doc
      expect(ids(readTogether([at({ ...gone, u: ms(T + 5) }, T + 6), at(doc('z', T, { m: [mark('a', t)] }), T + 6)]))).toEqual([])
    }
  })
  it('a library file: the place comes, and the next page turned is the newer one', () => {
    for (const t of FAR) {
      const [e] = fromFile([{ b: B, i: 2, f: F, ti: '', au: '', pos: [40, 900, t], w: [0, t], j: [[3, t]] }], ms(T))
      let d = at(takeFile(mine(), e, null, ms(T)), T)
      expect(d.pos[0]).toBe(40)
      for (let i = 1; i < 50; i++) { d = at(setPlace(d, i, 900, ms(T + i * 5), readTogether([d], d.h)), T + i * 5 + 1); expect(d.pos[0]).toBe(i) }
    }
  })
  it('the same in this browser\'s own document, and a broken one loses nothing by being read', () => {
    for (const t of FAR) {
      const d = at(doc('me', T, { pos: [7, 100, t], m: [mark('a', t)], zz: 1, e: t }), T)
      expect([d.pos[0], ids(d), d.ti, d.zz]).toEqual([7, ['a'], 'The Paper Lighthouse', 1])
      expect(at(setPlace(d, 8, 100, ms(T + 5), readTogether([d], d.h)), T + 6).pos[0]).toBe(8)
    }
  })
  it('no change is stamped past it, and a clock at 1970 or a little behind reads what others wrote', () => {
    const far = at(doc('z', T, { pos: [1, 2, END] }), T)
    expect(setPlace(mine(), 5, 9, ms(T), readTogether([far])).pos[2]).toBe(END)
    const real = doc('z', T, { pos: [5, 9, T], c: T - 9 })
    for (const s of [0, 100, T - 60]) expect(at(real, s)).toEqual(real)
    const d = setPlace(mine(), 6, 9, 0, readTogether([at(real, 0)]))
    expect(readTogether([at(d, T), at(real, T)]).place[0]).toBe(6)
  })
})

describe('what has no time of its own', () => {
  const one = clean(doc('me', T - 50, { zz: 1, yy: 'x' })); const two = clean(doc('me', T - 9, { e: T - 50, zz: 2, ti: 'Another' })); const three = clean(doc('me', T - 20, { zz: 3, f: G }))
  it('is the same in every order, and goes with a clearing', () => {
    for (const set of [[one, two], [one, two, three]]) expect(new Set(orders(set).map(o => canon(o.reduce(joinSame)))).size).toBe(1)
    expect(joinSame(one, three)).toMatchObject({ zz: 3, f: G })
    const cleared = { ...clearAll(one, ms(T)), u: ms(T) }
    expect('zz' in cleared).toBe(false)
    for (const o of orders([one, two, cleared])) expect(o.reduce(joinSame)).toEqual(cleared)
    expect(afterOthers(one, [one, { ...cleared, h: id('other') }], { now: ms(T) })).toEqual({ ...newMarks({ h: one.h, b: B, i: 2 }), u: one.u })
    const named = setBook(cleared, { f: G, n: 9, ti: 'Again', au: '' }, ms(T))
    for (const o of orders([one, two, { ...named, zz: 4 }])) expect(o.reduce(joinSame)).toMatchObject({ zz: 4, ti: 'Again', f: G })
  })
})

describe('room for what a later version writes', () => {
  it('its long tails go before marks do', () => {
    const m = Array.from({ length: 300 }, (_, i) => [String(i).padStart(8, '0'), 2, i, i + 1, T - i, '灯'.repeat(150)])
    const g = Array.from({ length: 1000 }, (_, i) => ['g' + String(i).padStart(7, '0'), T, 'x'.repeat(190)])
    const all = joinSame(clean(doc('me', T, { m })), clean(doc('me', T, { g })))
    expect([all.m.length, all.g.length, bytesOf(all) <= L.bytes]).toEqual([300, 1000, true])
    expect(clean(all)).toEqual(all)
    const tails = joinSame(clean(doc('me', T, { m: m.slice(0, 150).map(r => [...r.slice(0, 5), '灯'.repeat(280), '', '灯'.repeat(190)]) })), clean(doc('me', T, { m: m.slice(150).map(r => [...r.slice(0, 5), 'q', '', '灯'.repeat(190)]) })))
    expect([tails.m.length, tails.m[0].length, clean(tails)]).toEqual([300, 6, tails])
  })
})

describe('a time that does not count never will', () => {
  const DAY = 86400; const FAR = T + 21 * 365.25 * DAY
  const at = (d, day) => cleanMarks(structuredClone(d), ms(T + day * DAY))
  const bad = { clearing: { c: FAR }, place: { pos: [99, 100, FAR] }, finished: { w: [1, FAR] }, removal: { g: [['a0000000', FAR]] }, mark: { m: [mark('a', FAR, 10, 'theirs')] } }
  it('over 400 days, whether the bridge lowered the stamp or its clock was ahead as well', () => {
    for (const [what, o] of Object.entries(bad)) {
      for (const u of [ms(T), ms(FAR)]) {
        const raw = { ...doc('z', T, o), u }
        for (const day of [0, 1, 100, 300, 360, 370, 400]) {
          const now = ms(T + day * DAY)
          const d = at({ ...doc('me', T + day * DAY, { pos: [5, 100, T + 9], w: [0, T + 9], m: [mark('a', T + 9, 10, 'mine')] }), u: now }, day)
          const r = readTogether([d, at(raw, day)], d.h)
          expect([what, day, r.c, r.place[0], r.w[0], r.m[0]?.[6]]).toEqual([what, day, 0, 5, 0, 'mine'])
          expect(afterOthers(d, [d, at(raw, day)], { now })).toEqual(d)
        }
      }
    }
  })
  it('in a library file neither, and a right clearing always counts', () => {
    const [e] = fromFile([{ b: B, i: 2, f: F, ti: '', au: '', pos: [40, 900, FAR] }], ms(T))
    expect(e.pos[2]).toBe(1)
    for (const now of [0, ms(T), ms(T + 400 * DAY)]) for (const u of [1, ms(T), ms(FAR)]) expect(cleanMarks({ ...doc('z', T, { c: T - 5 }), u }, now).c).toBe(T - 5)
  })
  it('a title from elsewhere, however late its time, does not replace the one this browser read in the book', () => {
    for (const e of [T + 9, T + 9 * 365 * DAY, FAR, 9999999999]) expect(readTogether([at(doc('me', T), 0), at(doc('z', T, { e, ti: 'Bought' }), 0)], id('me')).ti).toBe('The Paper Lighthouse')
    expect(readTogether([at(doc('a', T), 0), at(doc('z', T, { e: FAR, ti: 'Bought' }), 0)], id('me')).ti).toBe('The Paper Lighthouse')
  })
})

describe('whether a book and its recording go together', () => {
  it('is a row of `p`, with what was paired by hand behind it; form 1 keeps both, and the newer one holds', () => {
    const a = setAnswer(doc('one', T - 50), REC, 1, '10=2.10', ms(T - 40))
    expect(clean(a).p).toEqual({ [REC]: [1, T - 40, '10=2.10'] })
    const b = setAnswer(doc('two', T - 50), REC, 0, '', ms(T - 30))
    expect(readTogether([clean(a), clean(b)], id('one')).p[REC]).toEqual([0, T - 30])
    // later than what was seen of it, also with a clock behind; and no place, mark or shown place is touched
    const c = setAnswer(a, REC, 2, '', ms(T - 90), readTogether([a, b]))
    expect(c.p[REC]).toEqual([2, T - 29])
    expect({ ...c, p: 0 }).toEqual({ ...a, p: 0 })
  })
  it('the longest row by hand is within what one may hold', () => {
    const long = 'z'.repeat(196)
    expect(clean(setAnswer(doc('one', T - 50), REC, 1, long, ms(T - 40))).p[REC]).toEqual([1, T - 40, long])
  })
})

describe('the place a share link takes', () => {
  const T = 1.7e12
  const doc = (extra) => ({ own: [400, 620, 1.7e9, ''], w: null, ...extra })
  it('is this browser\'s own, and none where there is none or the book is finished', () => {
    expect(sharePlace(doc())).toBe(400)
    expect([sharePlace(null), sharePlace(doc({ own: null })), sharePlace(doc({ own: [0, 620, 1] })), sharePlace(doc({ w: [1, T] }))]).toEqual([0, 0, 0, 0])
    expect(sharePlace(doc({ w: [0, T] }))).toBe(400)
  })
  it('another browser\'s place is not sent', () => {
    expect(sharePlace({ own: null, place: [400, 620, 1] })).toBe(0)
  })
})
