// The life of a bookmark, a highlight and a note over a stand-in page: a character is a pixel wide, a page is 100 of them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { El, doc } from './fakedom.js'
import { database } from './markkit.js'
import { createMarkStore } from '../js/markstore.js'
import { putMark, takeAway, clearAll, setBook, setPlace, MARK_LIMITS } from '../js/bookmarks.js'
import { createReaderMarks, wordsIn, barPlace, NOTE } from '../js/readmarks.js'
import { MARK_TEXT } from '../js/markwords.js'

const NOW = 1_800_000_000_000
const ID = { b: 'b'.repeat(40), i: 2 }
class Node3 extends El {
  nodeType = 1
  value = ''
  set className (v) { this.attrs.class = v }
  get className () { return this.attrs.class ?? '' }
  get dataset () { return new Proxy({}, { set: (_, k, v) => { this.attrs['data-' + k] = String(v); return true } }) }
  get hidden () { return !!this._hidden }
  set hidden (v) { this._hidden = !!v }
  click () { this.dispatch('click', {}) }
}
let root
beforeEach(() => {
  root = doc()
  root.createElement = t => new Node3(t)
  root.createTextNode = text => ({ nodeType: 3, text, isText: true })
  vi.stubGlobal('document', root)
})
afterEach(() => { vi.unstubAllGlobals() })
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

const p = (...kids) => ({ tag: 'p', attrs: {}, children: kids })
const words = 'The lamp was lit. Nobody came to the door until the rain had stopped and the boats were in again, one by one.'
const tree = { tag: 'div', attrs: {}, children: [p({ text: words, at: 0 }), p({ text: ' The second paragraph. ', at: words.length })] }

async function open ({ db = database(), clock = { t: NOW }, start = 1000, before = () => {} } = {}) {
  const store = createMarkStore({ backend: db, now: () => clock.t })
  await store.load(); before(store); await store.settled()
  const log = { say: [], told: [], went: [], search: [], copy: [] }
  const host = new Node3('div'); const card = new Node3('div'); root.body.append(host, card)
  let onShut = null
  const s = { page: 0, laid: 1, kind: null, facts: { n: 5000, toc: [[0, 'Chapter 1', 0], [0, 'Chapter 2', 900]] } }
  const shut = () => { const run = onShut; onShut = null; s.kind = null; card.replaceChildren(); run?.() }
  const pages = {
    shows: at => Math.floor(at / 100) === s.page && at >= 0 && at < words.length + 23,
    boxes: (a, b) => b <= 0 || a >= 132 ? [] : [{ left: a, top: 40, width: b - a, height: 20 }],
    spot: () => ({ left: 50, top: 60, width: 100, high: 400, x: -100 * s.page, y: 0, slide: !!s.slide }),
    laid: () => s.laid,
    unselect: vi.fn()
  }
  const marks = createReaderMarks({
    store,
    id: ID,
    now: () => clock.t,
    timers: { setTimeout: f => { s.later = f }, clearTimeout () {} },
    naming: (d, seen) => setBook(d, { f: '', n: 5000, ti: 'T', au: '' }, clock.t, seen),
    view: { width: () => 400, height: () => 600 },
    page: () => s.gone ? null : { pages, tree, start, place: s.wordless ? null : start + s.page * 100 },
    facts: () => s.facts,
    goTo: (c, done) => { log.went.push(c); done() },
    search: t => log.search.push(t),
    copy: t => { log.copy.push(t); return s.copies ?? true },
    card: (kind, title, run, ...kids) => { shut(); s.kind = kind; onShut = run; card.replaceChildren(...kids) },
    shut,
    focus: vi.fn(),
    say: t => log.say.push(t),
    told: t => log.told.push(t),
    button: (label, run, { k } = {}) => { const b = new Node3('button'); b.append(label); b.attrs['data-k'] = k; b.addEventListener('click', run); return b },
    lists: vi.fn()
  })
  host.append(...marks.layers, marks.toggle)
  marks.redraw()
  const rows = () => store.read(ID)?.m ?? []
  const press = async (where, k) => { where.querySelector(`[data-k=${k}]`).click(); await flush() }
  return {
    store, db, clock, log, marks, s, card, host, pages, rows, shut, press,
    bar: k => press(marks.bar, k),
    choose: (from, to, touch = false) => marks.chosen({ from, to, touch }),
    drawn: () => marks.layers[0].querySelectorAll('i').map(e => [e.style.left, e.style.width, e.attrs.class ?? '']),
    field: () => card.querySelector('textarea'),
    write: text => { const f = card.querySelector('textarea'); f.value = text; f.dispatch('input') }
  }
}

describe('the words that were chosen', () => {
  it('are taken without the room around them, and over two paragraphs', () => {
    expect(wordsIn(tree, 3, 9)).toEqual({ text: 'lamp', from: 4, to: 8 })
    expect(wordsIn(tree, words.length - 4, words.length + 5)).toEqual({ text: 'one.\n The'.replace('\n ', '\n '), from: words.length - 4, to: words.length + 4 })
    expect([wordsIn(tree, 3, 4), wordsIn(tree, 900, 950)]).toEqual([null, null])
  })
  it('the bar is above them with a mouse, below them under a finger, and never outside', () => {
    const bar = { width: 200, height: 40 }; const view = { width: 400, height: 600 }
    expect(barPlace({ left: 100, right: 200, top: 300, bottom: 320 }, bar, view, false)).toEqual({ top: 250, left: 50 })
    expect(barPlace({ left: 100, right: 200, top: 30, bottom: 50 }, bar, view, false).top).toBe(60)
    expect(barPlace({ left: 0, right: 20, top: 300, bottom: 320 }, bar, view, true)).toEqual({ top: 364, left: 8 })
    expect(barPlace({ left: 380, right: 400, top: 10, bottom: 590 }, bar, view, true)).toEqual({ top: 544, left: 192 })
    expect(barPlace({ left: 0, right: 9, top: 0, bottom: 600 }, bar, view, false).top).toBe(544)
  })
})

describe('a bookmark', () => {
  it('is set and taken off on the same page; the ribbon says so', async () => {
    const r = await open()
    const ribbon = r.marks.layers[1]
    expect([ribbon.hidden, r.marks.toggle.attrs['aria-pressed']]).toEqual([true, 'false'])
    r.marks.toggle.click(); await flush()
    expect(r.rows().map(x => x.slice(1, 4))).toEqual([[1, 1000, 1000]])
    expect([r.rows()[0][5].startsWith('The lamp'), ribbon.hidden, r.marks.toggle.attrs['aria-pressed'], r.log.told, r.marks.wrote]).toEqual([true, false, 'true', ['bookmarked'], true])
    r.s.page = 1; r.marks.redraw(true); expect(ribbon.hidden).toBe(true)
    r.s.page = 0; r.marks.redraw(true); expect(ribbon.hidden).toBe(false)
    r.clock.t += 5000
    await r.marks.bookmark()
    expect([r.rows(), ribbon.hidden, r.log.told.at(-1)]).toEqual([[], true, 'bookmark taken off'])
    const again = await open({ db: r.db }); expect(again.rows()).toEqual([])
  })
  it('a second press while one is being stored does nothing, and a page without words has none', async () => {
    const r = await open()
    await Promise.all([r.marks.bookmark(), r.marks.bookmark()]); expect(r.rows()).toHaveLength(1)
    r.s.wordless = true; r.marks.redraw(true)
    expect([r.marks.toggle.hidden, await r.marks.bookmark()]).toEqual([true, false])
  })
  it('that cannot be stored is not drawn, is gone again, and it is said', async () => {
    const r = await open(); r.db.fail = new Error('full')
    await r.marks.bookmark()
    expect([r.rows(), r.marks.layers[1].hidden, r.log.say]).toEqual([[], true, [MARK_TEXT.failed]])
    r.db.fail = null
    await r.marks.bookmark(); expect(r.rows()).toHaveLength(1)
    expect((await open({ db: r.db })).rows()).toHaveLength(1)
  })
  it('that cannot be taken off stays, and it is said', async () => {
    const r = await open(); await r.marks.bookmark()
    r.clock.t += 5000; r.db.fail = new Error('full')
    await r.marks.bookmark()
    expect([r.rows().length, r.marks.layers[1].hidden, r.log.say]).toEqual([1, false, [MARK_TEXT.stays]])
    r.db.fail = null; r.clock.t += 5000
    await r.marks.bookmark(); expect(r.rows()).toEqual([])
  })
})

describe('a highlight', () => {
  it('is made of chosen words, and drawn once it is stored', async () => {
    const r = await open()
    r.choose(3, 9)
    expect([r.marks.open, r.marks.bar.textContent, r.marks.bar.hidden]).toEqual([true, 'highlightnotecopysearch', false])
    r.marks.bar.querySelector('[data-k=highlight]').click()
    expect([r.drawn(), r.marks.open, r.pages.unselect.mock.calls.length]).toEqual([[], false, 1])
    await flush()
    expect(r.rows().map(x => [x[1], x[2], x[3], x[5]])).toEqual([[2, 1004, 1008, 'lamp']])
    expect(r.drawn()).toEqual([['18px', '4px', '']])
    r.choose(null); expect(r.marks.open).toBe(false)
  })
  it('a press on it shows **note** and **remove**; the next one only puts the bar away', async () => {
    const r = await open(); r.choose(3, 9); await r.bar('highlight')
    expect(r.marks.press(56, 110)).toBe(true); expect(r.marks.bar.textContent).toBe('noteremove')
    expect([r.marks.press(300, 300), r.marks.open, r.marks.press(300, 300), r.marks.press(56, null)]).toEqual([true, false, false, false])
    r.choose(4, 8); expect(r.marks.bar.textContent).toBe('noteremove') // the same words again
    r.clock.t += 5000
    await r.bar('remove'); expect([r.rows(), r.drawn()]).toEqual([[], []])
  })
  it('copy and search', async () => {
    const r = await open(); r.choose(3, 9)
    await r.bar('copy'); expect([r.log.copy, r.marks.bar.textContent]).toEqual([['lamp'], 'highlightnotecopiedsearch'])
    r.s.later(); expect(r.marks.open).toBe(false)
    r.choose(3, 9); r.s.copies = Promise.reject(new Error('no')); await r.bar('copy'); expect(r.marks.bar.textContent).toContain('not copied')
    await r.bar('search'); expect([r.log.search, r.marks.open]).toEqual([['lamp'], false])
  })
  it('two that lie over each other: the press means the shorter one', async () => {
    const r = await open(); r.choose(0, 40); await r.bar('highlight'); r.clock.t += 1000; r.choose(4, 8); await r.bar('highlight')
    r.marks.press(56, 110); r.clock.t += 1000; await r.bar('remove')
    expect(r.rows().map(x => x[3] - x[2])).toEqual([40])
  })
  it('a full room, and a book that can only be cleared as a whole, are said in their words', async () => {
    const r = await open()
    r.store.change(ID, d => ({ ...d, m: Array.from({ length: MARK_LIMITS.marks }, (_, i) => ['m' + String(i).padStart(7, '0'), 1, 1, 1, NOW / 1000 - 50, '']) }))
    r.choose(3, 9); await r.bar('highlight')
    expect([r.log.say, r.rows().length]).toEqual([['This book’s marks fill the room Mote keeps for them on this device. Remove one to add one.'], MARK_LIMITS.marks])
  })
  it('of another device appears, moves with the page, and goes', async () => {
    const r = await open()
    const theirs = d => ({ h: '_bmothersaaaaaa', u: NOW, k: 1, ...ID, f: '', ti: '', au: '', ...d })
    r.store.applyRemote([theirs({ m: [['theirs00', 2, 1010, 1020, NOW / 1000 - 9, 'was lit', 'n']] })]); r.marks.news()
    expect(r.drawn()).toEqual([['24px', '10px', 'n']])
    r.s.slide = true; r.marks.redraw(true); expect(r.marks.layers[0].querySelector('.in').attrs.class).toBe('in slide')
    r.marks.press(62, 110); expect(r.marks.open).toBe(true)
    r.store.change(ID, d => takeAway(d, [{ id: 'theirs00', at: NOW / 1000 - 9 }], NOW).doc); r.marks.news()
    expect([r.drawn(), r.marks.open]).toEqual([[], false])
    r.s.gone = true; r.marks.redraw(); expect(r.marks.layers[0].hidden).toBe(true)
  })
})

describe('a note', () => {
  const noted = async o => { const r = await open(o); r.choose(3, 9); await r.bar('note'); return r }
  it('on chosen words makes the highlight first, and is stored by **save**', async () => {
    const r = await noted()
    expect([r.s.kind, r.rows().length, r.card.textContent]).toEqual(['mine', 1, 'lampsaveremove the highlight'])
    r.write('Who lit it?'); r.clock.t += 1000; await r.press(r.card, 'save')
    expect([r.rows()[0][6], r.s.kind, r.drawn()[0][2]]).toEqual(['Who lit it?', null, 'n'])
    expect((await open({ db: r.db })).rows()[0][6]).toBe('Who lit it?')
  })
  it('is kept however the card is closed, and by Escape in the field', async () => {
    const r = await noted(); r.write('one'); r.shut(); await flush(); expect(r.rows()[0][6]).toBe('one')
    r.marks.press(56, 110); await r.bar('note'); expect(r.field().value).toBe('one')
    r.clock.t += 1000; r.write('two')
    const ev = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() }; r.field().dispatch('keydown', { key: 'a' }); r.field().dispatch('keydown', ev); await flush()
    expect([r.rows()[0][6], ev.stopPropagation.mock.calls.length]).toEqual(['two', 1])
    r.marks.press(56, 110); await r.bar('note'); r.clock.t += 1000; r.write(''); r.marks.leave(); await flush(); expect(r.rows()[0][6] ?? '').toBe('')
    r.shut(); r.marks.leave()
  })
  it('counts near its end and stops at 4,000 letters', async () => {
    const r = await noted()
    r.write('x'.repeat(3799)); expect(r.card.textContent).not.toContain('letters')
    r.write('x'.repeat(NOTE.count)); expect(r.card.textContent).toContain('3,800 of 4,000 letters')
    r.write('x'.repeat(4001)); expect(r.card.querySelector('[data-k=save]').disabled).toBe(true)
    r.shut(); await flush(); expect([r.rows()[0][6], r.log.say]).toEqual([undefined, [MARK_TEXT.full]])
    expect(r.field()).toBe(null)
  })
  it('that cannot be stored: it is said, the old one stays, and the text is there when the card is opened again', async () => {
    const r = await noted(); r.write('first'); await r.press(r.card, 'save')
    r.marks.press(56, 110); await r.bar('note'); r.clock.t += 1000; r.write('second'); r.db.fail = new Error('full')
    await r.press(r.card, 'save')
    expect([r.s.kind, r.card.querySelector('.rfail').textContent, r.rows()[0][6]]).toEqual(['mine', MARK_TEXT.failed, 'first'])
    r.shut(); await flush(); expect(r.log.say).toEqual([MARK_TEXT.failed])
    r.marks.press(56, 110); await r.bar('note'); expect(r.field().value).toBe('second')
    r.db.fail = null; r.clock.t += 5000; await r.press(r.card, 'save')
    expect([r.rows()[0][6], (await open({ db: r.db })).rows()[0][6]]).toEqual(['second', 'second'])
  })
  it('two presses on **save** do not take an unstored note for a kept one', async () => {
    const r = await noted(); r.write('x'); r.db.fail = new Error('full')
    r.card.querySelector('[data-k=save]').click(); r.card.querySelector('[data-k=save]').click(); await flush()
    expect([r.s.kind, r.rows()[0][6]]).toEqual(['mine', undefined])
  })
  it('changed elsewhere while the card is open: both texts are in the field, and neither is lost', async () => {
    const r = await noted(); r.write('mine')
    const row = r.rows()[0]
    r.store.change(ID, (d, seen) => putMark(d, { id: row[0], kind: 2, c0: row[2], c1: row[3], quote: row[5], note: 'theirs', was: row[4] }, NOW + 9000, seen).doc)
    r.clock.t += 20000; await r.press(r.card, 'save')
    expect([r.field().value, r.card.querySelector('.rfail').textContent, r.rows()[0][6]]).toEqual(['theirs\n\nmine', MARK_TEXT.meanwhile, 'theirs'])
    await r.press(r.card, 'save'); expect([r.rows()[0][6], r.s.kind]).toEqual(['theirs\n\nmine', null])
  })
  it('on a highlight that was removed elsewhere meanwhile is kept, with its highlight', async () => {
    const r = await noted(); r.write('mine'); const row = r.rows()[0]
    r.shut(); await flush(); r.marks.press(56, 110); await r.bar('note'); r.write('mine, longer')
    r.store.change(ID, d => takeAway(d, [{ id: row[0], at: r.rows()[0][4] }], NOW + 5000).doc); expect(r.rows()).toEqual([])
    r.clock.t += 20000; r.shut(); await flush()
    expect([r.rows().length, r.log.say]).toEqual([1, []])
    expect(r.rows()[0][6]).toBe('mine, longer')
  })
  it('**remove the highlight** takes both away', async () => {
    const r = await noted(); r.write('x'); r.clock.t += 1000; await r.press(r.card, 'remove'); expect([r.rows(), r.s.kind]).toEqual([[], null])
  })
})

describe('the lists', () => {
  it('are in the order of the book, lead there and say how many', async () => {
    const r = await open(); expect(r.marks.list('bookmarks')[0].textContent).toBe(MARK_TEXT.noBookmarks); expect(r.marks.list('highlights')[0].textContent).toBe(MARK_TEXT.noHighlights)
    r.choose(20, 30); await r.bar('highlight'); r.clock.t += 1000; r.choose(3, 9); await r.bar('highlight'); await r.marks.bookmark()
    const el = new Node3('div'); el.append(...r.marks.list('highlights'))
    expect(el.querySelectorAll('.q').map(e => e.textContent)).toEqual(['lamp', words.slice(20, 30).trim()])
    expect(el.textContent).toContain('2 highlights'); expect(el.textContent).toContain('chapter 2')
    el.querySelectorAll('button')[0].click()
    expect([r.log.went, r.marks.bar.textContent, root.activeElement.textContent]).toEqual([[1004], 'noteremove', 'note'])
    r.marks.shutBar()
    const b = new Node3('div'); b.append(...r.marks.list('bookmarks')); b.querySelectorAll('button')[0].click()
    expect([r.log.went.at(-1), r.marks.open]).toEqual([1000, false])
    r.s.facts = null; expect(r.marks.list('bookmarks')[0].querySelector('button').attrs.disabled).toBe('')
  })
})

describe('three browsers', () => {
  const copyTo = (a, b) => b.store.applyRemote(structuredClone(a.store.syncDocs()))
  it('keep each other\'s marks, and one that was removed comes back from none of them', async () => {
    const clock = { t: NOW }
    const [a, b, c] = [await open({ clock }), await open({ clock }), await open({ clock })]
    a.choose(3, 9); await a.bar('highlight'); clock.t += 1000
    b.choose(20, 30); await b.bar('highlight'); clock.t += 1000
    for (const [x, y] of [[a, b], [b, a], [a, c], [b, c]]) copyTo(x, y)
    expect([a, b, c].map(x => x.rows().length)).toEqual([2, 2, 2])
    c.marks.news(); c.marks.press(56, 110); await c.bar('remove'); clock.t += 1000
    copyTo(c, a); expect(a.rows()).toHaveLength(1)
    copyTo(a, b); copyTo(c, b); copyTo(b, a); copyTo(b, c); copyTo(a, c)
    expect([a, b, c].map(x => x.rows().map(y => y[2]))).toEqual([[1020], [1020], [1020]].map(() => a.rows().map(y => y[2])))
    expect(a.rows()).toHaveLength(1)
  })
  it('a second tab with an older page does not write over them', async () => {
    const db = database(); const clock = { t: NOW }
    const a = await open({ db, clock }); const b = await open({ db, clock })
    a.choose(3, 9); await a.bar('highlight'); clock.t += 1000
    b.store.change(ID, (d, seen) => setPlace(d, 50, 5000, clock.t, seen)); await b.store.settled()
    b.choose(20, 30); await b.bar('highlight')
    expect((await open({ db, clock })).rows()).toHaveLength(2)
  })
  it('clearing a book takes them all', async () => {
    const r = await open(); r.choose(3, 9); await r.bar('highlight'); r.clock.t += 1000
    r.store.change(ID, d => clearAll(d, r.clock.t)); r.marks.news(); expect([r.rows(), r.drawn()]).toEqual([[], []])
  })
})
