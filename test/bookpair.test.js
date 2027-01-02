import { describe, it, expect } from 'vitest'
import { PAIR, pairBook, readTitle, textParts, soundParts, readHand, putHand, changeHand } from '../js/bookpair.js'
import { cpuTime } from './cpu.js'
import { seeded, lengths, chapter, textOf, bookOf, soundOf, aloud, readBy } from './pairbooks.js'

const EN = ['en', 'en']
const pair = (facts, v, o = {}) => pairBook({ facts, v, lang: EN, ...o })
const same = p => p.pairs.every(q => q.i1 === q.i0 + 1 && q.j1 === q.j0 + 1 && q.i0 === q.j0)
const many = (n, make) => Array.from({ length: n }, (_, k) => make(seeded(k + 1)))

describe('what a title says', () => {
  it('numbers in every form', () => {
    const at = (t, ch, part = null) => expect([t, readTitle(t).ch?.[0] ?? null, readTitle(t).part]).toEqual([t, ch, part])
    for (const t of ['Chapter 12', '12', '12. The Storm', '012 - The Storm', 'XII', 'XII. The Storm', 'Chapter XII', 'Chapter Twelve', 'Twelve', 'Chapter the Twelfth', 'Twelfth Chapter', 'Kapitel 12', 'Zwölftes Kapitel', 'Chapitre douze', 'Capítulo doce', 'Ch. 12: Salt', '12th Chapter', 'Chapter No. 12']) at(t, 12)
    at('Chapter Twenty-One', 21); at('Twenty One', 21); at('Chapter forty-second', 42); at('Chapter XLIX', 49)
    at('Book 2, Chapter 3', 3, 2); at('Part Two', null, 2); at('Book Two: The Lamp', null, 2); at('Second Part', null, 2)
    for (const t of ['I Remember', 'The Second Harbour', 'Twelve Lamps', 'Mix', '', 'Chapter', 'Civil']) at(t, null)
  })
  it('ranges, pieces and names', () => {
    for (const t of ['Chapters 1-3', 'Chapters 1 to 3', 'Chapter 1 – 3', '01-03']) expect(readTitle(t).ch).toEqual([1, 3])
    expect(readTitle('Chapters 1 & 2').ch).toEqual([1, 2])
    expect(readTitle('Chapter 5, part 2')).toMatchObject({ ch: [5, 5], piece: 2, part: null })
    expect(readTitle('Chapter 5 (2 of 3)')).toMatchObject({ ch: [5, 5], piece: 2, words: [] })
    expect(readTitle('Chapter 4: The Lamp and the Salt').words).toEqual(['lamp', 'salt'])
  })
  it('what is beside the story', () => {
    for (const t of ['Title Page', 'Contents', 'Copyright', 'Index', 'Endnotes', 'Also by Mara Vell', 'Inhalt']) expect([t, readTitle(t).kind]).toEqual([t, 'never'])
    for (const t of ['Preface', 'Author’s Note', 'Introduction by Odo Brant', 'Afterword', 'Dedication', 'Vorwort']) expect([t, readTitle(t).kind]).toEqual([t, 'extra'])
    for (const t of ['Opening Credits', 'End Credits', 'Cast', 'Outro']) { expect([t, readTitle(t, true).kind]).toEqual([t, 'credits']); expect(readTitle(t).kind).toBe('body') }
  })
  it('a hostile name is only a name', () => {
    for (const t of ['x'.repeat(1e5), '1'.repeat(1e5), 'chapter '.repeat(1e4), '-'.repeat(1e5), '\u202e\0<img src=x onerror=1>', 'constructor', '__proto__', null, undefined, 5, {}]) expect(readTitle(t, true).words.length).toBeLessThanOrEqual(12)
  })
})

describe('the two lists', () => {
  it('headings without words go to the chapter after them, and a part counts for what is under it', () => {
    const t = textParts(textOf([['Title page', 300], ['Part One', 20], ['Chapter 1', 9000, 1], ['Part Two', 20], ['Chapter 1', 8000, 1]]))
    expect(t.map(x => [x.title, x.c0, x.c1, x.part])).toEqual([['Title page', 0, 300, null], ['Chapter 1', 300, 9320, 1], ['Chapter 1', 9320, 17340, 2]])
  })
  it('a book without contents is its files; words before the first chapter are their own part', () => {
    expect(textParts({ n: 900, toc: [], s: [400, 0, 500] }).map(x => [x.c0, x.c1])).toEqual([[0, 400], [400, 900]])
    expect(textParts({ n: 9000, toc: [[0, 'Chapter 1', 1000]] })[0]).toMatchObject({ before: true, kind: 'never', c1: 1000 })
    expect(textParts({ n: 0, toc: [], s: [] })).toEqual([])
  })
  it('a name Mote gave by counting is none, and without lengths there is no list', () => {
    expect(soundParts(soundOf([['', 100], ['', 200]])).map(a => [a.title, a.t0, a.t1])).toEqual([['', 0, 100], ['', 100, 300]])
    expect(soundParts(soundOf([['', 100], ['', 0]]))).toBe(null)
    expect(soundParts(soundOf([['', 1000]], { marks: [[0, 5, 'Chapter 1'], [0, 400, 'Chapter 2']] })).map(a => [a.title, a.t0, a.t1])).toEqual([['Chapter 1', 0, 400], ['Chapter 2', 400, 1000]])
  })
})

describe('what goes together', () => {
  it('chapters with names: all of them, with nothing to ask', () => {
    for (const p of many(30, r => { const l = lengths(r, 12 + Math.floor(r.next() * 50)); return pair(bookOf(l), readBy(aloud(r, l))) })) {
      expect([p.verdict, p.reason, p.ask, p.by, same(p), p.pairs.length === p.T.length]).toEqual(['good', null, [], 'names', true, true])
    }
  })
  it('the same for many readers, whose paces differ', () => {
    const paces = [9, 10, 12, 13, 14, 15, 17]
    let wrong = 0; let all = 0
    for (const p of many(30, r => { const l = lengths(r, 30); return pair(bookOf(l), readBy(aloud(r, l, { rate: i => paces[(i * 5) % 7] }))) })) { expect(p.verdict).toBe('good'); all += p.pairs.length; wrong += p.pairs.filter(q => q.i0 !== q.j0).length }
    expect(wrong / all).toBeLessThan(0.01)
  })
  it('without names: by order and length, and not asked about where those follow each other closely over many chapters', () => {
    for (const p of many(30, r => { const l = lengths(r, 30); return pair(bookOf(l), readBy(aloud(r, l), () => '')) })) expect([p.verdict, p.ask, p.by, same(p)]).toEqual(['good', [], 'order', true])
    for (const p of many(30, r => { const l = lengths(r, 9); return pair(bookOf(l), readBy(aloud(r, l), () => '')) })) expect([p.verdict === 'none', p.ask]).not.toEqual([false, []])
  })
  it('front and back matter on both sides has no partner', () => {
    const r = seeded(); const l = lengths(r, 20); const s = aloud(r, l)
    const p = pair(textOf([['Title page', 300], ['Contents', 2000], ['Dedication', 90], ...l.map((n, i) => [chapter(i), n]), ['Notes', 20000], ['Index', 30000]]), soundOf([['Opening Credits', 34], ...s.map((x, i) => [chapter(i), x]), ['End Credits', 50]]))
    expect([p.verdict, p.chapters, p.paired]).toEqual(['good', 20, 20])
    expect(p.pairs.every(q => p.T[q.i0].title === p.A[q.j0].title)).toBe(true)
  })
  it('several chapters in a file, by ranges, by the first number, and without names', () => {
    for (const name of [(a, b) => `Chapters ${a + 1}-${b}`, a => chapter(a), () => '']) {
      const r = seeded(3); const l = lengths(r, 36); const s = aloud(r, l); const sizes = [1, 3, 2, 4, 1, 2, 3, 2]
      const files = []; const groups = []
      for (let i = 0, k = 0; i < l.length; k++) { const to = Math.min(l.length, i + sizes[k % 8]); files.push([name(i, to), s.slice(i, to).reduce((a, b) => a + b)]); groups.push([i, to]); i = to }
      const p = pair(bookOf(l), soundOf(files))
      expect([p.verdict, p.pairs.map(q => [q.i0, q.i1])]).toEqual(['good', groups])
    }
  })
  it('several files to a chapter', () => {
    const r = seeded(5); const l = lengths(r, 14, 0.4, 60000); const s = aloud(r, l)
    const p = pair(bookOf(l), soundOf(s.flatMap((x, i) => [1, 2, 3].map(k => [`Chapter ${i + 1}, part ${k}`, x / 3]))))
    expect([p.verdict, p.paired, p.pairs.every(q => q.j1 - q.j0 === 3 && q.j0 === 3 * q.i0)]).toEqual(['good', 14, true])
  })
  it('one file missing, one chapter missing', () => {
    for (const cut of ['audio', 'text']) {
      const r = seeded(9); const l = lengths(r, 25); const s = aloud(r, l); const k = 11
      const no = i => chapter(i + (i >= k))
      const less = x => x.filter((_, i) => i !== k)
      const p = cut === 'audio' ? pair(bookOf(l), readBy(less(s), no)) : pair(bookOf(less(l), no), readBy(s))
      expect([cut, p.verdict, p.pairs.every(q => p.T[q.i0].title === p.A[q.j0].title), p.pairs.length]).toEqual([cut, 'good', true, 24])
    }
  })
  it('half a recording is part of the book, not a shortened one', () => {
    const r = seeded(4); const l = lengths(r, 40)
    expect(pair(bookOf(l), readBy(aloud(r, l).slice(0, 22)))).toMatchObject({ verdict: 'partial', reason: null, ask: expect.arrayContaining(['partial']) })
  })
  it('parts that begin to count again, against a recording that counts on', () => {
    const r = seeded(6); const l = lengths(r, 20)
    const p = pair(textOf(l.map((n, i) => [`Book ${i < 9 ? 1 : 2}, Chapter ${i < 9 ? i + 1 : i - 8}`, n])), readBy(aloud(r, l)))
    expect([p.verdict, same(p)]).toEqual(['good', true])
  })
  it('numbers shifted by one are asked about, and the lengths hold', () => {
    const r = seeded(8); const l = lengths(r, 24)
    const p = pair(bookOf(l), readBy([35, ...aloud(r, l)]))
    expect([p.verdict, p.ask.includes('numbers'), p.pairs.filter(q => q.i0 === q.j0 - 1).length > 21]).toEqual(['good', true, true])
  })
  it('chapters marked inside one file', () => {
    const r = seeded(2); const l = lengths(r, 12); const s = aloud(r, l); let t = 0
    const p = pair(bookOf(l), soundOf([['', s.reduce((a, b) => a + b)]], { marks: s.map((x, i) => { const m = [0, t, chapter(i)]; t += x; return m }) }))
    expect([p.verdict, same(p)]).toEqual(['good', true])
  })
  it('an unknown language is asked about only where the lengths leave a doubt', () => {
    const r = seeded(); const l = lengths(r, 12); const s = aloud(r, l)
    for (const lang of [['', 'en'], ['en', ''], ['', '']]) {
      expect(pair(bookOf(l), readBy(s), { lang })).toMatchObject({ verdict: 'good', ask: [] })
      expect(pair(bookOf(l.slice(0, 6)), readBy(s.slice(0, 6), () => ''), { lang })).toMatchObject({ ask: ['language', 'names'] })
    }
  })
  // 240 books, a spread of lengths to a test; the bounds are for all of them together, and so hold for each part too
  describe('both together, so that the numbers come out even: nearly always asked about, and a true pair hardly ever', () => {
    const SPREADS = [0.1, 0.2, 0.35, 0.5]
    const done = new Map()
    const counted = sd => {
      if (done.has(sd)) return done.get(sd)
      const c = { wrong: 0, asked: 0 }
      for (let s = 1; s <= 60; s++) {
        const r = seeded(s * 31 + 3); const n = 12 + Math.floor(r.next() * 30); const l = lengths(r, n, sd); const d = aloud(r, l).map((x, i) => [x, i])
        const p = pair(bookOf(l), readBy(d.map(x => x[0])), { lang: ['', ''] })
        if (p.ask.length) c.asked++
        d.splice(Math.floor(r.next() * n), 1); d.splice(Math.floor(r.next() * n), 0, [1000, -1])
        const q = pair(bookOf(l), readBy(d.map(x => x[0])), { lang: ['', ''] })
        if (q.verdict !== 'none' && !q.ask.length && q.pairs.filter(x => d[x.j0][1] !== x.i0).length > 2) c.wrong++
      }
      done.set(sd, c)
      return c
    }
    const bounded = c => expect([c.wrong <= 10, c.asked <= 5, c]).toEqual([true, true, c])
    it.each(SPREADS)('lengths spread by %s', sd => bounded(counted(sd)))
    it('all of them together', () => {
      bounded(SPREADS.map(counted).reduce((a, c) => ({ wrong: a.wrong + c.wrong, asked: a.asked + c.asked })))
    })
  })
  it.each(['interlude', 'left out'])('a part counted as a chapter, or a chapter left out and the rest counted on: asked about, and the lengths pair them (%s)', kind => {
    for (const n of [12, 24, 40]) {
      for (const sd of [0.2, 0.3, 0.5]) {
        for (let k = 1; k <= 12; k++) {
          const r = seeded(k * 7919 + n); const l = lengths(r, n, sd); const s = aloud(r, l, { noise: 0.03 }); const at = n / 2
          const mid = kind === 'interlude'
          const facts = textOf([...l.slice(0, at).map((x, i) => [chapter(i), x]), ...(mid ? [['Interlude', 7000]] : []), ...l.slice(at).map((x, i) => [chapter(at + i), x])])
          const p = pair(facts, readBy(mid ? [...s.slice(0, at), 520, ...s.slice(at)] : s.filter((_, i) => i !== at)))
          if (p.verdict !== 'none') expect([kind, n, sd, k, p.ask.includes('numbers')]).toEqual([kind, n, sd, k, true])
          if (p.verdict === 'good' && n > 12) expect(p.pairs.filter(q => q.i0 !== q.j0 + (!mid && q.j0 >= at ? 1 : 0)).length).toBeLessThan(4)
        }
      }
    }
  })
})

describe('what does not', () => {
  it('two known languages: before anything else, also when it was paired by hand', () => {
    const r = seeded(); const l = lengths(r, 30)
    expect(pair(bookOf(l), readBy(aloud(r, l)), { lang: ['de', 'en'], hand: '0=0.0' })).toMatchObject({ verdict: 'none', reason: 'language', pairs: [] })
  })
  it('a recording in one piece, and one whose length is not known', () => {
    expect(pair(bookOf([9000, 8000]), soundOf([['', 1300]]))).toMatchObject({ verdict: 'none', reason: 'one-piece', pairs: [] })
    expect(pair(bookOf([9000, 8000]), soundOf([['', 1300], ['', 0]]))).toMatchObject({ verdict: 'none', reason: 'unknown' })
  })
  it('a shortened recording', () => {
    for (const p of many(20, r => { const l = lengths(r, 40); return pair(bookOf(l), readBy(aloud(r, l, { noise: 0.2 }).map(x => x * 0.35))) })) expect([p.verdict, p.reason]).toEqual(['none', 'shortened'])
  })
  it('every wrong book without names or of the same number of chapters; of the others few are asked about, and none is taken', () => {
    for (const sd of [0.3, 0.5]) {
      for (const [names, n] of [[() => '', 30], [chapter, 30], [() => '', 0], [chapter, 0]]) {
        const got = many(40, r => { const a = lengths(r, n || 12 + Math.floor(r.next() * 50), sd); const b = lengths(r, n || 12 + Math.floor(r.next() * 50), sd); return pair(bookOf(a), readBy(aloud(r, b), names)) }).filter(p => p.verdict !== 'none')
        expect([got.length <= (names === chapter && !n ? 2 : 0), got.every(p => p.ask.includes('partial'))]).toEqual([true, true])
      }
    }
  }, 60000)
  it('a wrong book whose chapters are all about as long is refused or asked about, nearly always', () => {
    const sure = many(80, r => pair(bookOf(lengths(r, 30, 0.15)), readBy(aloud(r, lengths(r, 30, 0.15))))).filter(p => p.verdict !== 'none' && !p.ask.length)
    expect(sure.length).toBeLessThanOrEqual(1)
  }, 60000)
  it('nothing to pair at all', () => {
    expect(pair({ n: 0, toc: [], s: [] }, soundOf([['', 100], ['', 100]])).reason).toBe('coverage')
    expect(pair(bookOf(lengths(seeded(), 200)), soundOf([['', 100], ['', 100]])).verdict).toBe('none')
  })
  it('far too long a recording', () => {
    const r = seeded(); const l = lengths(r, 20)
    expect(pair(bookOf(l), readBy(aloud(r, l).map(x => x * 2.5)))).toMatchObject({ verdict: 'none', reason: 'lengths' })
  })
})

describe('changed by hand', () => {
  const r = seeded(); const l = lengths(r, 12); const facts = bookOf(l); const v = readBy(aloud(r, l))
  it('is kept as a short row and read back; what is no row is nothing', () => {
    const text = putHand(putHand('', { c: 36, file: 2, sec: 36 }), { c: 72, file: null, sec: null })
    expect(text).toBe('10=2.10,20')
    expect(readHand(text)).toEqual([{ c: 36, file: 2, sec: 36 }, { c: 72, file: null, sec: null }])
    expect(readHand(putHand('', { c: null, file: 3, sec: 0 }))).toEqual([{ c: null, file: 3, sec: 0 }])
    for (const bad of [null, 5, {}, '', ',,', '=', 'x=y', '<b>', 'z'.repeat(500)]) expect(readHand(bad)).toEqual([])
  })
  it('the later change of one thing takes the place of the earlier, and a full row takes no more', () => {
    expect(putHand('10=2.0', { c: 36, file: 3, sec: 0 })).toBe('10=3.0')
    expect(putHand('10=2.0', { c: 72, file: 2, sec: 0 })).toBe('20=2.0')
    let text = ''; let n = 0
    for (; n < 99; n++) { const next = putHand(text, { c: 1e6 + n, file: 10 + n, sec: 5 }); if (next == null) break; text = next }
    expect([n > 10, text.length <= PAIR.hand]).toEqual([true, true])
  })
  it('what was said holds, and the rest follows it', () => {
    const p = pair(facts, v)
    const hand = changeHand(p, '', { i: 4, j: 5 })
    const q = pair(facts, v, { hand })
    expect([q.by, q.verdict !== 'none', q.pairs.find(x => x.i0 === 4)]).toMatchObject(['hand', true, { j0: 5, conf: 1, byHand: true }])
    const out = pair(facts, v, { hand: changeHand(p, '', { i: 4, j: null }) })
    expect(out.pairs.some(x => x.i0 <= 4 && x.i1 > 4)).toBe(false)
    const free = pair(facts, v, { hand: changeHand(p, '', { i: null, j: 4 }) })
    expect(free.pairs.some(x => x.j0 <= 4 && x.j1 > 4)).toBe(false)
  })
  it('a change that an earlier one contradicts takes it away; one about a chapter that is gone is left alone', () => {
    const p = pair(facts, v)
    const first = changeHand(p, '', { i: 4, j: 5 })
    expect(readHand(changeHand(p, first, { i: 6, j: 3 }))).toHaveLength(1)
    expect(readHand(changeHand(p, first, { i: 6, j: 8 }))).toHaveLength(2)
    expect(pair(facts, v, { hand: '7=63.0' }).verdict).toBe('good')
  })
})

describe('thousands of chapters, and hostile ones, within a time', () => {
  const name = i => 'Chapter ' + (i + 1) + ' ' + 'salt '.repeat(20)
  function made (r, n, m) {
    const l = lengths(r, n)
    return { n, m, facts: bookOf(l, name), v: readBy(n === m ? aloud(r, l) : lengths(r, m, 0.4, 900), chapter) }
  }
  const r = seeded()
  const cases = [[2000, 2000], [6000, 900], [6000, 3], [3, 5000], [9000, 9000]].map(([n, m]) => made(r, n, m))
  // Not a number of milliseconds, which another machine misses: against the same with a quarter as much, on this one. Linear work
  // takes four times as long; a table of all by all, which PAIR.cells forbids, sixteen times.
  const quarter = x => x > 3 ? x / 4 : x
  // the better of two: the first run of anything is slow, and a sweep of the memory may fall into one
  const best = fn => Math.min(cpuTime(fn), cpuTime(fn))
  it.each(cases)('$n chapters against $m parts', ({ n, m, facts, v }) => {
    const less = made(seeded(), quarter(n), quarter(m))
    const small = best(() => { pair(less.facts, less.v) })
    let p
    const took = best(() => { p = pair(facts, v) })
    expect([n, m, took, took < 9 * Math.max(small, 80)]).toEqual([n, m, took, true])
    if (n === 2000) expect(p.verdict).toBe('good')
  }, 120000)
})
