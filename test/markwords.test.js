import { describe, it, expect, vi } from 'vitest'
import { countMarks, countLine, stayWords, newestMarks, markLine } from '../js/markwords.js'
import { marksSection } from '../js/markview.js'
vi.mock('../js/ui.js', async () => ({ h: (await import('./fakedom.js')).h }))

const NOW = new Date(2026, 11, 20, 12).getTime()
const SEC = NOW / 1000
const rows = [['a', 1, 10, 10, SEC - 50, 'It was late'], ['b', 2, 500, 520, SEC - 10, 'the lamp', 'why?'], ['c', 2, 900, 910, SEC - 86400 * 9, 'a door'], ['d', 2, 950, 960, SEC - 30, 'a key'], ['z', 7, 1, 1, SEC, '']]
const facts = { n: 1000, toc: [[0, 'Chapter 1', 0], [0, 'Chapter 2', 400]] }

describe('marks in words', () => {
  it('counts what it knows', () => {
    expect(countMarks(rows)).toEqual({ bookmarks: 1, highlights: 3, notes: 1, total: 4 })
    expect(countMarks(null).total).toBe(0)
    expect(countLine(countMarks(rows))).toBe('1 bookmark, 3 highlights, 1 with a note')
    expect(countLine({ bookmarks: 2, highlights: 0, notes: 0 })).toBe('2 bookmarks')
  })
  it('says what stays when a torrent is removed, and only what is true', () => {
    expect(stayWords({ bookmarks: 3, highlights: 14, notes: 5 })).toBe('Its 3 bookmarks, 14 highlights and 5 notes stay, and are there again when you add the book again.')
    expect(stayWords({ bookmarks: 1, highlights: 0, notes: 0 })).toBe('Its 1 bookmark stays, and is there again when you add the book again.')
    expect(stayWords({ bookmarks: 0, highlights: 1, notes: 1 }, 2)).toBe('Its 1 highlight and 1 note stay, and are there again when you add the books again.')
    expect(stayWords({ bookmarks: 0, highlights: 0, notes: 0 })).toBe('')
  })
  it('one row of a list', () => {
    expect(markLine(rows[1], facts, { now: NOW, kind: true })).toEqual({ words: 'the lamp', note: 'why?', small: 'highlight · chapter 2 · today' })
    expect(markLine(rows[0], { n: 1000, toc: [] }, { now: NOW })).toEqual({ words: 'It was late…', note: '', small: '1 % · today' })
    expect(markLine(rows[2], null, { now: NOW }).small).toBe('11 December')
    expect(markLine(['e', 1, 0, 0, SEC, ''], null, { now: NOW }).words).toBe('bookmark')
    expect(markLine(['e', 1, 0, 0, SEC, 'word '.repeat(15) + 'broke'], null, { now: NOW }).words).toBe('word '.repeat(15).trim() + '…')
    expect(newestMarks(rows.slice(0, 4)).map(r => r[0])).toEqual(['b', 'd', 'a'])
  })
})

describe('your marks, on the page of a book', () => {
  const make = (files, whole = new Set()) => { const open = vi.fn(); const again = vi.fn(); const save = vi.fn(); const clear = vi.fn(); return { whole, open, again, save, clear, el: marksSection({ files, whole, open, again, save, clear, now: NOW }) } }
  it('is not there without marks', () => { expect([make([]).el, make([{ key: 'k', rows: [rows[4]] }]).el]).toEqual([null, null]) })
  it('shows the newest three, and all of them in the order of the book', () => {
    const files = [{ key: 'k', name: 'x', rows, facts }]
    const r = make(files)
    expect(r.el.querySelectorAll('.q').map(e => e.textContent)).toEqual(['the lamp', 'a key', 'It was late…'])
    expect(r.el.textContent).toContain('1 bookmark, 3 highlights, 1 with a note · all of them')
    r.el.querySelectorAll('button')[0].dispatch('click'); expect(r.open).toHaveBeenCalledWith('k', 500)
    r.el.querySelectorAll('.link')[0].dispatch('click')
    expect([r.again.mock.calls.length, [...r.whole]]).toEqual([1, ['k']])
    const all = make(files, r.whole)
    expect(all.el.querySelectorAll('.q').map(e => e.textContent)).toEqual(['It was late…', 'the lamp', 'a door', 'a key'])
    all.el.querySelectorAll('.link')[0].dispatch('click'); expect(r.whole.size).toBe(0)
  })
  it('names the files where two of them have marks', () => {
    const r = make([{ key: 'k', name: 'One (EPUB)', rows: [rows[0]], facts }, { key: 'l', name: 'Two (EPUB)', rows: [rows[1]], facts: null }])
    expect(r.el.textContent).toContain('One (EPUB)'); expect(r.el.textContent).toContain('Two (EPUB)')
    expect(r.el.querySelectorAll('.link').map(e => e.textContent)).toEqual(['save as a text file', 'clear them', 'save as a text file', 'clear them'])
    r.el.querySelectorAll('.link')[2].dispatch('click'); r.el.querySelectorAll('.link')[1].dispatch('click')
    expect([r.save.mock.calls, r.clear.mock.calls]).toEqual([[['l']], [['k']]])
  })
  it('a note that waits for room says so', () => {
    expect(make([{ key: 'k', rows: [rows[1]], facts, waits: new Set(['b']) }]).el.textContent).toContain('today · not stored yet')
  })
})
