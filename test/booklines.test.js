import { describe, it, expect } from 'vitest'
import { build } from '../js/catalog.js'
import * as L from '../js/booklines.js'
import { listening } from '../js/shelves.js'
import { bookTileLine, deckLine } from '../js/labels.js'
import { targetsOf, lineWords } from '../js/disk.js'
import { entry } from './fixtures.js'

const NOW = new Date(2027, 2, 10, 12).getTime(); const sec = NOW / 1000
const T = 'Mara Vell - The Salt Road'
const H = { a: 'a'.repeat(40), b: 'b'.repeat(40) }
const toc = n => Array.from({ length: n }, (_, i) => [0, 'Chapter ' + (i + 1), i * 10000])
const facts = { n: 100000, toc: toc(10), f: 'x' }
const files = (x = {}) => [entry([1, 2, 3].map(i => [`${T}/0${i} - Chapter ${i}.mp3`, 2e7]), { h: H.a, n: T, x: Object.fromEntries([0, 1, 2].map(i => [i, { dur: 6000 }])), ...x })]
const book = ({ heard, read, texts = [[`${T}.epub`, 7e5]], x, listen = true } = {}) => build([...(listen ? files(heard) : []), entry(texts, { h: H.b, n: T, x })], { read: (h, i) => h === H.b && i === 0 && read ? read : null }).books[0]
const text = o => ({ ext: 'epub', size: 7e5, lock: false, title: 'The Salt Road', unit: 'u', reading: { started: false, finished: false, done: 0, c: 0, n: 0, at: 0 }, ...o })

describe('words', () => {
  it('the forms of a book', () => {
    expect([L.formWords(book()), L.formWords(book({ listen: false })), L.formWords(build(files()).books[0])]).toEqual(['to read and to listen', 'to read', 'to listen'])
  })
  it.each([[0, 'today'], [1, 'yesterday'], [3, 'on Sunday'], [20, 'on 18 February'], [90, 'on 10 December 2026']])('%i days ago is %s', (d, w) => expect(L.dayWords(new Date(2027, 2, 10 - d, 9).getTime() / 1000, NOW)).toBe(w))
  it('the time to read', () => { expect([L.readingTime(90000), L.readingTime(0)]).toEqual([3600, 0]) })
  it('what the file says, and why places stay apart in two languages', () => {
    expect(L.fileLine({ publisher: 'Pier Nine', isbn: '9780306406157' }, 'en')).toBe('Pier Nine · English · ISBN 9780306406157')
    expect([L.fileLine({}, ''), L.fileLine({}, '!')]).toEqual(['', ''])
    expect(L.langLine({ forms: { listen: true }, lang: 'en', texts: [{ lang: 'de' }] })).toBe('The book is in German, the recording in English: their places stay apart.')
    expect([L.langLine({ forms: { listen: true }, lang: 'en', texts: [{ lang: 'en' }] }), L.langLine({ forms: { listen: false }, lang: 'de', texts: [{ lang: 'de' }] })]).toEqual(['', ''])
  })
  it('a stored record is checked again', () => {
    expect(L.readDetails({ v: 1, about: 'A', publisher: 5, isbn: '<b>' })).toEqual({ about: 'A', publisher: '', isbn: '' })
    expect([L.readDetails(null), L.readDetails({ v: 2 })]).toEqual([null, null])
  })
  it('pairs', () => {
    expect(L.mayBeLine(1)).toMatch(/^2 books may be one: a recording and a book/)
    expect(L.mayBeLine(3)).toMatch(/^3 books to read/)
    expect(L.pairWords({ title: 'Glass Road', ownFields: { author: 'Ina Holt' } })).toBe('a book to read · there is a recording named “Glass Road” by Ina Holt')
    expect(L.pairWords({ title: 'Glass Road', ownFields: {} })).not.toContain(' by ')
  })
})

describe('the chapter', () => {
  const at = (titles, c, o) => L.chapterWords({ toc: titles.map((t, i) => [0, t, i * 10]) }, c, o)
  it('by number where the contents count by themselves, else by name', () => {
    expect(L.chapterWords(facts, 45000)).toBe('chapter 5 of 10')
    expect(L.chapterWords(facts, 45000, { short: true })).toBe('chapter 5')
    expect(at(['Cover', 'I', 'II. The sea', 'III'], 25)).toBe('chapter 2 of 3')
    expect(at(['Kapitel 1', 'Kapitel 2'], 0)).toBe('chapter 1 of 2')
    // two parts that each begin at 1; a name that only looks like a number; a title cut
    expect(at(['Chapter 1', 'Chapter 2', 'Chapter 1'], 20)).toBe('Chapter 1')
    expect(at(['I Remember', 'Chapter 1', 'Chapter 2'], 0)).toBe('I Remember')
    expect(at(['x'.repeat(80)], 0)).toHaveLength(60)
    expect([L.chapterWords(null, 5), at(['A'], -1)]).toEqual(['', ''])
  })
})

describe('the row read', () => {
  const row = (t, o) => { const { line, small, button } = L.readRow(text(t), { now: NOW, ...o }); return [line, small, button] }
  const r = (o = {}) => ({ started: true, finished: false, done: 0.45, c: 45000, n: 100000, at: sec - 86400, ...o })
  it('begun, by what is known', () => {
    expect(row({ reading: r() }, { facts, here: true })).toEqual(['chapter 5 of 10 · 45 %', 'about 35 min left · last read yesterday', 'read'])
    expect(row({ reading: r({ n: 0, at: 0 }) }, { here: true })).toEqual(['begun', '', 'read'])
    expect(row({ reading: r() }, {})[1]).toBe('about 35 min left · last read yesterday · not here')
    expect(row({ reading: r({ n: 1e6 }) }, { here: true })[1]).toMatch(/^about 11h left/)
  })
  it('not begun, finished', () => {
    expect(row({}, { facts, here: true })).toEqual(['not started', 'about 1h 5m · 10 chapters', 'read'])
    expect(row({}, { here: true })[1]).toBe('EPUB · 684 KB')
    expect(row({}, {})).toEqual(['not started', 'not here · 684 KB · it is fetched when you press read', 'read'])
    expect(row({ reading: r({ finished: true }) }, { here: true })).toEqual(['finished', 'read yesterday', 'read'])
  })
  it('a kind Mote cannot read, and a locked one, are saved instead', () => {
    expect(L.readRow(text({ ext: 'pdf' }))).toEqual({ line: 'Mote cannot read this kind of book yet', small: 'PDF · 684 KB', button: 'save a copy', save: true })
    expect(L.readRow(text({ ext: 'mobi' })).small).toMatch(/^this is a Kindle file/)
    expect(L.readRow(text({ lock: true }))).toMatchObject({ line: 'locked by its seller', save: true })
  })
})

describe('the row listen', () => {
  const row = heard => { const { line, small, button } = L.listenRow(book({ heard }), { now: NOW }); return [line, small, button] }
  it('by where it is', () => {
    expect(row()).toEqual(['not started', '5h · 3 chapters', 'listen'])
    expect(row({ pos: { 1: [3000, 6000, sec] } })).toEqual(['2:30:00 of 5:00:00 · chapter 2', '2h 30m left · last heard today', 'listen'])
    expect(row({ w: { 0: sec, 1: sec, 2: sec } })).toEqual(['finished', 'heard today', 'listen again'])
    expect(row({ x: {} })[1]).toBe('3 chapters')
    expect(row({ x: {}, pos: { 1: [3000, 0, sec] } })[0]).toMatch(/%/)
  })
})

describe('the line for the whole book', () => {
  it('has a word for each place, and none before something was begun', () => {
    expect(L.wholeLine(book())).toBe(null)
    const b = book({ heard: { pos: { 0: [600, 6000, 5] } }, read: { place: [95000, 100000, 9] } })
    const w = L.wholeLine(b, { ...facts, toc: toc(10) })
    expect(w.marks.map(m => [m.text, m.below, m.side])).toEqual([['read to here', false, 'r'], ['heard to here', true, 'l']])
    expect(w.ticks).toHaveLength(9)
    expect(w.gap[0] + w.gap[1]).toBeCloseTo(95)
    expect(L.wholeLine(b, null, true)).toMatchObject({ marks: [{ text: 'you are here' }], gap: null })
    const many = L.wholeLine(b, { n: 1e5, toc: Array.from({ length: 100 }, (_, i) => [0, 'x', i * 1000]) })
    expect(many.ticks.length).toBeLessThanOrEqual(20)
    expect(L.wholeLine(book({ read: { place: [5e4, 1e5, 9] } }))).toMatchObject({ ticks: [], fill: 50, gap: null, marks: [{ side: '' }] })
    expect(L.wholeLine(book({ read: { place: [5e4, 0, 9] } }))).toBe(null)
  })
})

describe('other files', () => {
  it('say what they are and whether a place fits them', () => {
    const one = text()
    const row = (o, more) => L.otherRow(text(o), one, more)
    expect(row({ ext: 'mobi' })).toEqual({ title: 'The Salt Road (MOBI)', small: 'MOBI · 684 KB · not here · Mote cannot read this kind of book yet' })
    expect(row({ unit: 'v' }, { f: '1', mine: '2' })).toEqual({ title: 'The Salt Road', small: 'EPUB · 684 KB · not here · another edition: its pages and yours do not share a place' })
    expect(row({ unit: 'v' }, { f: '1', mine: '1', here: true }).small).toBe('EPUB · 684 KB · here · the same words: your place fits it too')
    expect(row({ unit: 'v' }).small).toMatch(/another copy, with a place of its own$/)
    expect(row({}).small).toBe('EPUB · 684 KB · not here')
    expect(row({ lock: true }).small).toMatch(/locked by its seller$/)
  })
})

describe('tiles, continue, search', () => {
  const read = { place: [45000, 100000, sec] }
  it('in the form used last', () => {
    const b = book({ heard: { pos: { 1: [3000, 6000, sec - 50] } }, read })
    expect([b.last, L.farWords(b), L.farShare(b), bookTileLine(b)]).toEqual(['read', '45%', 0.45, 'Mara Vell · 45%'])
    expect(L.foundWords(b, facts)).toBe('to read and to listen · chapter 5 of 10')
    const [x] = listening({ books: [b] })
    expect([deckLine(x, facts), deckLine(x)]).toEqual(['reading · chapter 5', 'reading · 45 %'])
    const h = book({ heard: { pos: { 1: [3000, 6000, sec + 50] } }, read })
    expect([h.last, L.farWords(h), L.farShare(h), deckLine(listening({ books: [h] })[0])]).toEqual(['listen', '50%', 0.5, 'listening · 2h 30m left'])
    expect(L.bookDeckLine({ next: true, item: { seriesIndex: 2 } })).toBe('next up · book 2')
    expect([L.bookDeckLine({ done: 0.5 }), L.bookDeckLine({ done: 0 })]).toEqual(['listening · 50 %', 'listening'])
    const over = book({ read: { place: [1, 2, 3], w: [1, sec] } })
    expect([L.farWords(over), L.farShare(over), L.foundWords(over)]).toEqual(['finished', null, 'to read and to listen'])
    expect([L.farWords(book()), L.farShare(book())]).toEqual(['', null])
  })
})

describe('on the disk', () => {
  it('a book means the recording and the file that is read, not the other files', () => {
    const b = book({ texts: [[`${T}.epub`, 7e5], [`${T}.mobi`, 9e5]] })
    expect(targetsOf(b, 'book').map(r => [r.h[0], r.i])).toEqual([['a', 0], ['a', 1], ['a', 2], ['b', 0]])
    expect(targetsOf(book({ listen: false }), 'book')).toHaveLength(1)
  })
  it('the line names both', () => {
    const st = { state: 'kept', size: 9, units: 1, place: '' }
    expect(lineWords({ ...st, place: 'copying to the keep folder' }, undefined, null, { parts: 'the book 1 KB' }).words).toBe('the book 1 KB · copying to the keep folder')
    expect(lineWords(st, undefined, null, { parts: L.sizesLine(book()), without: 'plays and opens without peers' }).words).toBe('the book 684 KB, the recording 57.2 MB · plays and opens without peers')
    expect(lineWords(st, undefined, null, { without: 'opens without peers' }).words).toBe('9 B · opens without peers')
  })
})

describe('the line for ebooks that are not listed', () => {
  it('says how many, why, and what to do', () => {
    expect(L.unshownLine(1)).toBe('1 ebook is not listed here: this browser had no room for it and keeps no file lists between visits. Open the torrent under files to see it again.')
    expect(L.unshownLine(3)).toMatch(/^3 ebooks are not listed here.*room for them.*see them again\.$/)
  })
})
