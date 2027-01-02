import { describe, it, expect } from 'vitest'
import * as R from '../js/reading.js'
import { createSign, SIGN, readLine, otherFormat, FORMATS, START_TEXT } from '../js/bookstart.js'
import { noLeft } from '../js/bookclean.js'

const MB = 1024 * 1024
const says = (over = {}) => { const w = R.wayWords({ have: 0.4 * MB, size: 1.2 * MB, peers: 3, waited: 2, ...over }); return [w.label, w.detail, w.foot + (w.browse ? ' [go on browsing]' : '') + w.after] }

describe('while a book is on its way', () => {
  it('says what is here, and from whom', () => {
    expect(says()).toEqual(['fetching the book', '0.4 of 1.2 MB · from 3 peers', 'It opens when all of it is here. [go on browsing] and Mote tells you.'])
    expect(says({ peers: 1 })[1]).toBe('0.4 of 1.2 MB · from 1 peer')
    expect(says({ peers: 1, from: 'from attic' })[1]).toBe('0.4 of 1.2 MB · from attic')
    expect(says({ peers: 0, have: 0 })[1]).toBe('0 of 1.2 MB')
    expect(says({ size: 0, have: 0, peers: 2 })[1]).toBe('from 2 peers')
    expect(R.wayWords({ have: 1, size: 4 }).part).toBe(0.25)
    expect([R.wayWords({}).part, R.wayWords({ have: 9, size: 3 }).part]).toEqual([null, 1])
  })
  it('says after a while that nobody shares it, and never before', () => {
    expect(says({ peers: 0, have: 0, waited: 7 })[0]).toBe('fetching the book')
    expect(says({ peers: 0, have: 0, waited: 8 })).toEqual(['waiting for peers', '0 of 1.2 MB · nobody shares this torrent right now', 'Mote keeps trying while this is open. [go on browsing]'])
    expect(R.wayWords({ peers: 0, waited: 9 }).detail).toBe('nobody shares this torrent right now')
  })
  it('a file of a network: in line, stopped, coming; the word queue is never used', () => {
    const net = (state, more) => says({ peers: 0, waited: 99, net: { state, ...more } })
    expect(net('line', { place: 7 })).toEqual(['waiting its turn', '7th in line where this file comes from', 'Mote keeps its turn while this is open. [go on browsing]'])
    expect([1, 2, 3, 11, 12, 21, 112].map(place => net('line', { place })[1].split(' ')[0])).toEqual(['1st', '2nd', '3rd', '11th', '12th', '21st', '112th'])
    expect([net('line', { place: 0 })[1], net('line', { place: null })[1]]).toEqual(['next where this file comes from', 'in line where this file comes from'])
    expect(net('stopped')).toEqual(['stopped', '0.4 of 1.2 MB arrived · the place this file comes from ended it', ''])
    expect([R.wayWords({ net: { state: 'stopped' } }).retry, R.wayWords({ net: { state: 'stopped', retry: false } }).retry]).toEqual([true, false])
    expect(net('coming')).toEqual(['fetching the book', '0.4 of 1.2 MB', 'It opens when all of it is here. [go on browsing] and Mote tells you.'])
  })
  it('a bridge that holds back says why', () => expect(says({ held: 'The VPN is not connected.' })).toEqual(['waiting', 'The VPN is not connected.', ' [go on browsing]']))
  it('amounts stand in the larger unit, and whole only when whole', () => {
    expect([R.ofBytes(38 * 1024, 1.2 * MB), R.ofBytes(1.2 * MB, 1.2 * MB), R.ofBytes(5, 300), R.ofBytes(3, 2), R.ofBytes(1024 ** 3, 2 * 1024 ** 3)]).toEqual(['0.0 of 1.2 MB', '1.2 of 1.2 MB', '5 of 300 B', '2 of 2 B', '1.0 of 2.0 GB'])
  })
})

describe('what cannot be read', () => {
  const card = (r, f) => { const c = R.cannotRead(r, f); return [c.title, c.text, c.buttons.map(b => b.label).join(' | ')] }
  it('each reason has its title, sentence and buttons', () => {
    expect(card('locked:adobe')).toEqual(['This book is locked by its seller.', 'The file is protected with Adobe’s lock. Mote does not open locked books and does not unlock them. The program or device of the shop it came from can read it.', 'show the file'])
    expect(card('locked:apple')[1]).toContain('Apple’s lock')
    expect(card('locked')[1]).toContain('a lock Mote does not know')
    expect(card('locked:toString')[1]).toContain('a lock Mote does not know')
    expect(card('format', { ext: 'azw3' })).toEqual(['Mote cannot read this kind of book yet.', 'This is a Kindle file (.azw3). Mote reads EPUB, plain text and HTML. You can save a copy and open it with another program.', 'save a copy | show the file'])
    expect(card('incomplete', { size: 1.2 * MB, have: 1.2 * MB - 38 * 1024 })).toEqual(['This file is not all here yet.', '38.0 KB of 1.2 MB are missing.', 'try again | show the file'])
    expect(card('incomplete')[1]).toBe('Some of it has not arrived.')
    expect(card('chapter', { chapter: 7 })).toEqual(['This file is not a whole book.', 'Chapter 7 is not in the file. The rest can be read.', 'read the rest | show the file'])
    expect(card('damaged')[1]).toContain('list of chapters')
    expect(card('not-epub')[1]).toBe('It is not an EPUB inside, whatever its name says.')
    expect(card('fixed-layout')[2]).toBe('open it so | show the file')
    expect(card('too-large', { size: 1.4 * 1024 ** 3 })[1]).toBe('It has 1.4 GB; Mote opens books up to 1 GB. You can save a copy and open it with another program.')
    expect(card('too-large', { letters: true })[1]).toContain('more text')
    expect(card('read')[2]).toBe('try again | show the file')
    for (const r of ['locked', 'format', 'incomplete', 'chapter', 'damaged', 'not-epub', 'fixed-layout', 'too-large', 'read']) expect(card(r).join(' ')).not.toMatch(/error|invalid|failed/i)
  })
  it('an error is one of the reasons', () => {
    const of = (code, started) => R.reasonOf(Object.assign(new Error('x'), { code }), started)
    expect([of('locked:adobe'), of('damaged'), of('damaged', false), of('missing'), of('incomplete'), of('too-large'), of('what'), R.reasonOf(null), R.reasonOf(Object.assign(new Error('x'), { name: 'AbortError', code: 20 }))])
      .toEqual(['locked:adobe', 'damaged', 'not-epub', 'damaged', 'incomplete', 'too-large', 'read', 'read', 'read'])
  })
  it('another format is told by its name alone', () => {
    expect(Object.keys(FORMATS).every(otherFormat)).toBe(true)
    expect([otherFormat('epub'), otherFormat('toString')]).toEqual([false, false])
  })
})

describe('about this file', () => {
  const left = (over) => { const l = noLeft(); for (const [k, w, n] of over) l[k][w] = n; return l }
  it('says what was left out, in numbers', () => {
    expect(R.leftWords(noLeft())).toEqual([])
    expect(R.leftWords(left([['programs', 'here', 1], ['pictures', 'net', 2], ['media', 'gone', 1]])).join(' ')).toBe('1 program in the book was not run. 2 pictures are not shown: the book wanted them from the internet. Sound and video inside the book are not played.')
    expect(R.leftWords(left([['programs', 'net', 2], ['pictures', 'gone', 1], ['pictures', 'here', 1], ['forms', 'here', 1], ['frames', 'net', 1]]))).toEqual(['2 programs in the book were not run.', '1 picture is not shown: it is not in the file.', '1 picture is not shown: it is damaged or of a kind Mote does not show.', 'Fields to fill in are not shown.', 'Other pages it wanted to show inside its own are left out.'])
  })
  it('names the file, what it says of itself and the promise', () => {
    const rows = R.aboutRows({ file: 'The Paper Lighthouse.epub', size: 1.2 * MB, version: 3, torrent: 'Lantern books', details: { title: 'The Paper Lighthouse', authors: ['Ada Vell'], year: 1951 }, language: 'English', left: null })
    expect(rows.map(r => r.text)).toEqual(['The Paper Lighthouse.epub · 1.2 MB · EPUB 3', 'The Paper Lighthouse · Ada Vell · English · 1951', R.READ_TEXT.promise])
    expect(rows.map(r => r.note)).toEqual(['from the torrent “Lantern books”', '', 'Mote is still looking through the book for what it left out.'])
    const bare = R.aboutRows({ file: 'a', size: 1, version: 2, details: { title: '', authors: [] }, language: '', left: noLeft() })
    expect([bare[0].note, bare[1].text, bare[2].note]).toEqual(['', 'nothing', ''])
  })
})

describe('turning', () => {
  it('a press on a side turns, the middle has the controls', () => {
    expect([0, 99, 100, 199, 200, 299].map(x => R.pressAt(x, 300))).toEqual(['prev', 'prev', 'controls', 'controls', 'next', 'next'])
    expect([0, 150, 299].map(x => R.pressAt(x, 300, true))).toEqual(['next', 'controls', 'prev'])
  })
  it('a finger must go sideways, far or fast enough', () => {
    const s = (dx, dy, ms, rtl) => R.swipeTurn({ dx, dy, ms }, rtl)
    expect([s(-80, 5, 500), s(80, 5, 500), s(-40, 0, 100), s(-40, 0, 500), s(-20, 0, 50), s(-80, 70, 200), s(-80, 5, 500, true), s(80, 5, 500, true)]).toEqual(['next', 'prev', 'next', null, null, null, 'prev', 'next'])
  })
  it('a wheel turns once for each notch, a touchpad once for each gesture', () => {
    let t = 0
    const w = R.createWheel({ now: () => t })
    const at = (ms, ev) => { t = ms; return w(ev) }
    expect([at(0, { dy: 120 }), at(50, { dy: 120 }), at(100, { dy: -120 }), at(150, { dy: 0 })]).toEqual(['next', 'next', 'prev', null])
    expect([at(1000, { dy: 3, mode: 1 })]).toEqual(['next'])
    // a touchpad: small steps, and a long tail of them after the fingers left
    expect([at(2000, { dy: 4 }), at(2010, { dy: 15 }), at(2020, { dy: 10 }), at(2030, { dy: 60 }), at(2150, { dy: 30 }), at(2300, { dy: 9 })]).toEqual([null, null, 'next', null, null, null])
    expect([at(3000, { dx: -30, dy: 2 })]).toEqual(['prev'])
  })
  const does = (act, s) => R.readerDoes(act, s)
  it('what every key does on the page', () => {
    expect(['left', 'right', 'far-left', 'far-right', 'next', 'prev', 'up', 'down', 'ok', 'escape', 'controls', 'else'].map(a => does(a)))
      .toEqual(['prev', 'next', 'chapter-prev', 'chapter-next', 'next', 'prev', 'walk', null, 'show', 'close', 'show', null])
  })
  it('a book from right to left turns the other way; next and back stay what they are', () => {
    expect(['left', 'right', 'far-left', 'far-right', 'next', 'prev'].map(a => does(a, { rtl: true }))).toEqual(['next', 'prev', 'chapter-next', 'chapter-prev', 'next', 'prev'])
  })
  it('with the controls, in them, and with a card', () => {
    expect(['ok', 'down', 'escape', 'controls', 'left'].map(a => does(a, { controls: true }))).toEqual(['hide', 'hide', 'hide', 'hide', 'prev'])
    expect(['left', 'right', 'ok', 'down', 'up', 'escape', 'far-right'].map(a => does(a, { controls: true, walking: true }))).toEqual(['step:-1', 'step:1', 'click', 'hide', 'walk', 'hide', 'chapter-next'])
    expect(['left', 'right', 'up', 'down', 'ok', 'escape', 'next', 'far-left'].map(a => does(a, { card: true }))).toEqual(['step:-1', 'step:1', 'step:-1', 'step:1', 'click', 'shut-card', null, null])
  })
  it('is said as chapter and percent, without a page number', () => {
    expect([R.placeSaid('chapter 12', 41), R.placeSaid('chapter 12', null), R.placeSaid('', 0)]).toEqual(['chapter 12, 41 %', 'chapter 12', '0 %'])
  })
})

describe('the page', () => {
  it('right to left by the language, or by the book where its language does not say; upright lines are shown level', () => {
    expect([R.fromRight({ rtl: false, language: 'he' }), R.fromRight({ rtl: true, language: 'en' }), R.fromRight({ rtl: true, language: 'ja-JP' }), R.fromRight({ rtl: false, language: 'en' })]).toEqual([true, true, false, false])
    expect([R.isVertical({ rtl: true, language: 'zh-Hant' }), R.isVertical({ rtl: false, language: 'ja' }), R.isVertical({ rtl: true, language: 'ar' })]).toEqual([true, false, false])
    expect([R.langTag('pt-BR'), R.langTag('<b>'), R.langTag(undefined)]).toEqual(['pt-BR', '', ''])
  })
  const shape = (width, height) => R.pageShape({ width, height })
  it('fits the window: one column, two when it is wide, larger on a television', () => {
    expect(shape(390, 844)).toMatchObject({ size: 18, cols: 1, width: 338, left: 26, top: 64, foot: 48, high: 732 })
    expect(shape(820, 1180)).toMatchObject({ size: 18, cols: 1, width: 594 })
    expect(shape(1000, 700)).toMatchObject({ size: 20, cols: 1, width: 660 })
    expect(shape(1280, 800)).toMatchObject({ size: 20, cols: 2, gap: 80, column: 552, width: 1184, left: 48 })
    expect(shape(1100, 1400).cols).toBe(1)
    expect(shape(1920, 1080)).toMatchObject({ size: 27, cols: 2, top: 96, foot: 88 })
    expect(shape(800, 360)).toMatchObject({ top: 52, foot: 36 })
    for (let w = 200; w < 2600; w += 37) for (const x of [500, 1000]) { const s = shape(w, x); expect([s.width, s.column, s.left, s.high].every(Number.isInteger)).toBe(true); expect(s.left * 2 + s.width).toBeLessThanOrEqual(w) }
  })
})

describe('the page by what was chosen', () => {
  const shape = (set, w = 1280, h = 800) => R.pageShape({ width: w, height: h }, set)
  it('size, lines, margins, columns and one long page', () => {
    expect([shape({}, 390, 844).size, shape({}).size, shape({}, 1920, 1080).size, shape({ size: 7 }).size]).toEqual([18, 20, 27, 30])
    expect([shape({ lines: 'close' }).lead, shape({ lines: 'open' }).lead, shape({}).lead]).toEqual([1.35, 1.75, 1.55])
    const columns = ['narrow', 'normal', 'wide'].map(margins => shape({ margins }, 390, 844).column)
    expect(columns).toEqual([364, 338, 286])
    expect([shape({}).cols, shape({ cols: 'one' }).cols, shape({ turn: 'long' }).cols, shape({}).two, shape({}, 900, 700).two]).toEqual([2, 1, 1, true, false])
  })
  it('a press on either side can turn forward', () => {
    expect([R.pressAt(10, 300, false, true), R.pressAt(290, 300, true, true), R.pressAt(150, 300, false, true)]).toEqual(['next', 'next', 'controls'])
  })
})

describe('the sign of a book that broke the page', () => {
  const store = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) } }
  const key = 'a'.repeat(40) + ':3'
  it('stays until the page stands and the counting is done', () => {
    const s = store(); const sign = createSign(s)
    sign.on(key); expect(s.m.get(SIGN)).toBe(key)
    sign.done('page'); expect(s.m.get(SIGN)).toBe(key)
    sign.done('count'); expect(s.m.size).toBe(0)
    sign.on(key); sign.done('count'); sign.done('page'); expect(s.m.size).toBe(0)
  })
  it('goes when the reader is closed or the page goes', () => { const s = store(); const sign = createSign(s); sign.on(key); sign.off(); expect(s.m.size).toBe(0); sign.done('page') })
  it('is found once, and only as what it is', () => {
    const s = store(); s.m.set(SIGN, key)
    const sign = createSign(s)
    expect([sign.found(), sign.found()]).toEqual([key, null])
    s.m.set(SIGN, '<b>'); expect(sign.found()).toBe(null)
  })
  it('without a storage nothing is remembered and nothing breaks', () => {
    const sign = createSign(null); sign.on(key); sign.done('page'); sign.off(); expect(sign.found()).toBe(null)
  })
})

describe('a book in a list of files, and what is said once', () => {
  it('how far it is read', () => {
    expect([readLine(null), readLine({ place: [41, 100, 1], w: null }), readLine({ place: [100, 100, 1] }), readLine({ place: [5, 0, 1] }), readLine({ place: [5, 9, 1], w: [1, 2] }), readLine({ place: null, w: [0, 2] })]).toEqual(['', '41 % read', '99 % read', 'begun', 'finished', ''])
    expect(START_TEXT.here('Short Tides')).toBe('“Short Tides” is here.')
  })
  it('the lines at the foot', () => {
    expect(R.fromCopy({ place: true, marks: 14 })).toBe('You have read these words before, in another copy of this book: a place and 14 marks.')
    expect([R.fromCopy({ place: true, marks: 0 }), R.fromCopy({ place: false, marks: 1 })].map(s => s.split(': ')[1])).toEqual(['a place.', '1 mark.'])
    expect([R.fromOther('chapter 3'), R.fromOther('')]).toEqual(['This device had no place in this book, so it opened where another device was: chapter 3.', 'This device had no place in this book, so it opened where another device was.'])
  })
})
