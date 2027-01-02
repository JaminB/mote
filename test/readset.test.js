import { describe, it, expect, vi, afterEach } from 'vitest'
import * as S from '../js/readset.js'

afterEach(() => vi.useRealTimers())

describe('the setting', () => {
  it('is one short string of what differs from Mote’s choice', () => {
    expect([S.packSettings(S.defaults()), S.readSettings(undefined)]).toEqual(['', S.defaults()])
    const set = { ...S.defaults(), size: 0, letters: 'clear', paper: 'black', lines: 'close', margins: 'narrow', cols: 'one', turn: 'long', even: false, foot: 'none', slide: false, forward: true, awake: false }
    const packed = S.packSettings(set)
    expect(packed.length).toBeLessThan(200)
    expect(S.readSettings(packed)).toEqual(set)
    expect(S.readSettings('even=1').even).toBe(true)
    expect(S.motesChoice(set)).toEqual({ ...S.defaults(), foot: 'none', slide: false, forward: true, awake: false })
  })
  it('takes no nonsense from storage', () => {
    for (const bad of [5, {}, 'x'.repeat(300), 'size=9;letters=comic;paper=;even=null;size=null', '__proto__=1;constructor=2;=;;']) expect(S.readSettings(bad)).toEqual(S.defaults())
    expect(S.packSettings({ ...S.defaults(), paper: 'green' })).toBe('')
  })
  it('letters of the book, and its layout for the books it was chosen for, the newest first', () => {
    expect(S.readSettings('letters=own').letters).toBe('own')
    const a = 'a'.repeat(40); const b = 'b1'.repeat(20)
    let s = S.keepOwnLayout(undefined, a, 0, true)
    s = S.keepOwnLayout(s, b, 40, true)
    expect(s).toBe('b1b1b1.14 aaaaaa.0')
    expect([S.hasOwnLayout(s, a, 0), S.hasOwnLayout(s, a, 1), S.hasOwnLayout(s, b, 40), S.hasOwnLayout(null, a, 0), S.hasOwnLayout('aaaaaa.0<', a, 0)]).toEqual([true, false, true, false, false])
    expect([S.keepOwnLayout(s, b, 40, true), S.keepOwnLayout(s, b, 40, false), S.keepOwnLayout('x', a, 0, false)]).toEqual([s, 'aaaaaa.0', ''])
    for (let i = 0; i < 60; i++) s = S.keepOwnLayout(s, a, 999999 - i, true)
    expect([s.length <= 200, s.split(' ').length, S.hasOwnLayout(s, a, 999940), S.hasOwnLayout(s, a, 999999)]).toEqual([true, 16, true, false])
  })
  it('steps through the eight sizes', () => {
    expect([S.SIZES.length, S.SIZES[0], S.SIZES.at(-1)]).toEqual([8, 15, 30])
    expect([S.stepSize(20, 1), S.stepSize(15, -1), S.stepSize(30, 1)]).toEqual([4, 0, 7])
  })
  it('every paper has the same colors', () => {
    for (const p of Object.values(S.PAPERS)) expect(Object.keys(p)).toEqual(Object.keys(S.PAPERS.dark))
  })
})

describe('even edges', () => {
  const wide = { column: 580, size: 20 }; const narrow = { column: 338, size: 18 }
  const rule = (shape, o) => S.evenRule(shape, { lang: 'en', breaks: true, language: 'English', ...o })
  it('are straight by themselves only with room for about 45 letters and a browser that breaks words', () => {
    expect([rule(wide).on, rule(narrow).on, rule(wide, { letters: 'clear', chosen: null }).on]).toEqual([true, false, true])
    expect([rule(narrow, { chosen: true }).on, rule(wide, { chosen: false }).on]).toEqual([true, false])
  })
  it('cannot be turned on where words cannot be broken, and the switch says why', () => {
    expect(rule(wide, { breaks: false, chosen: true })).toEqual({ on: false, can: false, why: 'This browser cannot break English words at the end of a line, so the right edge stays ragged.' })
    expect(rule(wide, { breaks: false, language: '' }).why).toContain('this book’s words')
    expect(rule(wide, { lang: '' }).why).toBe('This book does not say its language, so words cannot be broken, and the right edge stays ragged.')
  })
})

describe('the reading speed', () => {
  const page = 1500 // characters: 250 words
  it('is about 250 until ten turns were seen, then the middle of them', () => {
    const save = vi.fn()
    const s = S.createSpeed({ save })
    for (let i = 0; i < 9; i++) s.turn(page, 30000)
    expect([s.wpm, s.sure, save.mock.calls.length]).toEqual([250, false, 0])
    s.turn(page, 60000)
    expect([s.wpm, s.sure, save.mock.calls]).toEqual([500, true, [[500]]])
    s.turn(page, 6000); expect(s.wpm).toBe(520)
    s.turn(page, 200000); expect(s.wpm).toBe(499)
  })
  it('does not count a turn under 5 seconds or over 5 minutes, or a page with nothing on it', () => {
    const save = vi.fn(); const s = S.createSpeed({ stored: 200, save })
    s.turn(page, 4999); s.turn(page, 300001); s.turn(0, 20000); s.turn(-5, 20000); s.turn(NaN, 20000)
    expect([s.wpm, save.mock.calls.length]).toEqual([200, 0])
    for (const stored of ['x', -1, 5, 1e9]) expect(S.createSpeed({ stored }).sure).toBe(false)
    S.createSpeed({ stored: 200 }).turn(page, 10000)
  })
})

describe('the foot line', () => {
  const state = { chapterLeft: 9000, bookLeft: 375000, page: '212', pct: 12, wpm: 250, sure: true }
  it('has each form', () => {
    expect(S.FOOTS.map(f => S.footWords(f, state))).toEqual(['6 min left in the chapter', '4 h 10 min left in the book', 'page 212 of the print', '12 %', ''])
    expect(S.footWords('chapter', { ...state, sure: false, chapterLeft: 100 })).toBe('under 1 min left in the chapter')
    expect([S.timeWords(60), S.timeWords(120)]).toEqual(['1 h', '2 h'])
    for (const f of S.FOOTS) expect(S.footWords(f, { chapterLeft: null, bookLeft: null, page: null, pct: null, wpm: 250 })).toBe('')
  })
  it('goes round, past the printed page for a book without them', () => {
    expect(['chapter', 'book', 'page', 'pct', 'none'].map(f => S.nextFoot(f, true))).toEqual(['book', 'page', 'pct', 'none', 'chapter'])
    expect([S.nextFoot('book', false), S.nextFoot('page', false)]).toEqual(['pct', 'book'])
  })
  it('finds the printed page and the chapter’s end', () => {
    const pages = [['i', 0], ['1', 50], ['2', 100]]
    expect([S.printPage(pages, 10), S.printPage(pages, 99), S.printPage(pages, 500), S.printPage([['', 0]], 5), S.printPage(undefined, 1)]).toEqual(['i', '1', '2', null, null])
    expect([S.chapterEnd([0, 100, 200], 300, 50), S.chapterEnd([200, 0, 100], 300, 100), S.chapterEnd([0], 300, 10)]).toEqual([100, 200, 300])
  })
})

describe('the contents', () => {
  const toc = [[0, 'Part', 0], [1, 'One', 0], [1, 'Two', 15000], [0, 'End', 30000]]
  it('nests, times each chapter and says where you are', () => {
    expect(S.contentsRows(toc, 45000, 7500, 250).map(r => [r.depth, r.title, r.here, r.note])).toEqual([[0, 'Part', false, '20 min'], [1, 'One', true, 'you are here · 5 min left'], [1, 'Two', false, '10 min'], [0, 'End', false, '10 min']])
    expect(S.contentsRows(toc, 30000, null, 250).map(r => r.note)).toEqual(['20 min', '10 min', '10 min', ''])
  })
  it('puts a tick where each chapter begins, and only the top ones when there are very many', () => {
    expect(S.tickShares(toc, 45000)).toEqual([1 / 3, 2 / 3])
    const many = Array.from({ length: 300 }, (_, i) => [i % 2, 'x', i])
    expect(S.tickShares(many, 300)).toHaveLength(149)
    expect(S.tickShares(toc, 0)).toEqual([])
  })
})

describe('the way back', () => {
  it('offers the newest place until it is pressed or three pages were turned', () => {
    const b = S.createBack()
    expect([b.offer, b.take()]).toEqual([null, null])
    b.jumped(10); b.jumped(20)
    b.turned(); b.turned(); expect(b.offer).toBe(20)
    b.turned(); expect([b.offer, b.list]).toEqual([null, [20, 10]])
    b.jumped(30); expect([b.take(), b.offer, b.take(), b.take(), b.take()]).toEqual([30, null, 20, 10, null])
  })
  it('holds eight, each once', () => {
    const b = S.createBack()
    for (let i = 0; i < 12; i++) b.jumped(i)
    b.jumped(9)
    expect(b.list).toEqual([9, 11, 10, 8, 7, 6, 5, 4])
  })
  it('starts from the places of the book’s document', () => {
    const b = S.createBack(); b.seed([30, 20, 10], true)
    expect([b.offer, b.list]).toEqual([30, [30, 20, 10]])
    b.seed([], true); expect(b.offer).toBe(30)
    const quiet = S.createBack(); quiet.seed([30], false); expect([quiet.offer, quiet.list]).toEqual([null, [30]])
    expect([S.offerStored([5, 100], [9, 99, 120], 9), S.offerStored([5, 100], [9, 99, 300], 9), S.offerStored([9, 100], [9, 99, 100], 9), S.offerStored(undefined, [1, 1, 1], 1), S.offerStored([5, 1], null, 1)]).toEqual([true, false, false, false, false])
  })
})

describe('the screen stays awake', () => {
  const lock = () => ({ release: vi.fn(async () => {}) })
  it('for ten minutes after the last turn', async () => {
    vi.useFakeTimers()
    const got = []; const request = vi.fn(async () => { const l = lock(); got.push(l); return l })
    const a = S.createAwake({ request })
    a.poke(); await vi.advanceTimersByTimeAsync(S.AWAKE_FOR - 1)
    a.poke(); await vi.advanceTimersByTimeAsync(S.AWAKE_FOR - 1)
    expect([request.mock.calls.length, got[0].release.mock.calls.length]).toEqual([1, 0])
    await vi.advanceTimersByTimeAsync(1)
    expect(got[0].release).toHaveBeenCalled()
    a.look(); expect(request).toHaveBeenCalledTimes(1) // the time is over
    a.poke(); await vi.advanceTimersByTimeAsync(0)
    got[1].released = true; a.look(); await vi.advanceTimersByTimeAsync(0)
    expect(request).toHaveBeenCalledTimes(3) // the browser let it go while the page was away
    a.stop(); expect(got[2].release).toHaveBeenCalled()
  })
  it('not where it is turned off, not where the browser cannot, and a refusal is quiet', async () => {
    const request = vi.fn(async () => { throw new Error('low battery') })
    const a = S.createAwake({ request, on: () => false })
    a.poke(); expect(request).not.toHaveBeenCalled()
    S.createAwake().poke()
    const b = S.createAwake({ request }); b.poke(); await Promise.resolve(); b.stop()
    expect(request).toHaveBeenCalledTimes(1)
    let answer; const l = lock()
    const c = S.createAwake({ request: () => new Promise(resolve => { answer = resolve }) })
    c.poke(); c.stop(); answer(l); await Promise.resolve(); await Promise.resolve()
    expect(l.release).toHaveBeenCalled()
  })
})
