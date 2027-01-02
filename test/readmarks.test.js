// The life of a bookmark, a highlight and a note over a stand-in page: a character is a pixel wide, a page is 100 of them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { El, doc } from './fakedom.js'
import { database } from './markkit.js'
import { createMarkStore } from '../js/markstore.js'
import { putMark, takeAway, clearAll, setBook, setPlace, MARK_LIMITS } from '../js/bookmarks.js'
import { createReaderMarks, wordsIn, barPlace, NOTE } from '../js/readmarks.js'
import { MARK_TEXT, plainNote, joinNotes } from '../js/markwords.js'
import { dropStored } from '../js/markdraft.js'
import { createDrafts } from '../js/markdraft.js'
import { MemStorage } from './storage.js'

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
const LABEL = 'From another device or tab, 15 January 2027:\n'
const both = (mine, theirs) => mine + '\n\n' + LABEL + theirs
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

const p = (...kids) => ({ tag: 'p', attrs: {}, children: kids })
const words = 'The lamp was lit. Nobody came to the door until the rain had stopped and the boats were in again, one by one.'
const tree = { tag: 'div', attrs: {}, children: [p({ text: words, at: 0 }), p({ text: ' The second paragraph. ', at: words.length })] }

async function open ({ db = database(), storage = new MemStorage(), clock = { t: NOW }, start = 1000, before = () => {} } = {}) {
  const store = createMarkStore({ backend: db, now: () => clock.t })
  await store.load(); before(store); await store.settled()
  const log = { say: [], undo: [], acts: [], files: [], told: [], went: [], search: [], copy: [] }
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
    drafts: createDrafts([storage]),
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
    say: (t, act) => { log.say.push(t); if (act?.label === 'undo') log.undo.push(act.run); else if (act) log.acts.push(act) },
    file: () => log.files.push(1),
    told: t => log.told.push(t),
    button: (label, run, { k } = {}) => { const b = new Node3('button'); b.append(label); b.attrs['data-k'] = k; b.addEventListener('click', run); return b },
    lists: vi.fn(),
    tie: c => s.tie?.(c) ?? null
  })
  host.append(...marks.layers, marks.toggle)
  marks.redraw()
  const rows = () => store.read(ID)?.m ?? []
  const press = async (where, k) => { where.querySelector(`[data-k=${k}]`).click(); await flush() }
  return {
    store, db, storage, clock, log, marks, s, card, host, pages, rows, shut, press,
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

describe('this is the place', () => {
  it('stands in the bar only where the words can be tied to a recording, and gets where they begin', async () => {
    const t = await open(); t.choose(3, 9); await flush(); expect(t.marks.bar.querySelector('[data-k=tie]')).toBe(null)
    const run = vi.fn(); t.s.tie = vi.fn(() => run); t.choose(3, 9); await flush()
    expect([t.s.tie.mock.calls, t.marks.bar.querySelector('[data-k=tie]').textContent]).toEqual([[[1004]], 'this is the place'])
    await t.bar('tie'); expect([run.mock.calls.length, t.marks.bar.hidden, t.rows()]).toEqual([1, true, []])
    t.choose(3, 9); await t.bar('highlight'); t.choose(3, 9); await flush(); await t.bar('tie'); expect(run).toHaveBeenCalledTimes(2)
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
  it('several on one page: a press takes them off, and **undo** brings all of them back', async () => {
    const r = await open()
    await r.marks.bookmark(); r.s.page = 1; r.marks.redraw(); await r.marks.bookmark(); r.s.page = 0
    r.pages.shows = () => true; r.marks.redraw(); r.clock.t += 5000
    await r.marks.bookmark()
    expect([r.rows(), r.log.say, r.log.undo.length]).toEqual([[], ['2 bookmarks taken off.'], 1])
    r.clock.t += 5000; r.log.undo[0](); await flush()
    expect(r.rows().map(x => x[2])).toEqual([1000, 1100])
    expect((await open({ db: r.db })).rows()).toHaveLength(2)
    r.clock.t += 5000; await r.marks.bookmark(); r.db.fail = new Error('full'); r.log.undo[1](); await flush()
    expect([r.rows(), r.log.say.at(-1)]).toEqual([[], MARK_TEXT.failed])
  })
  it('one that stands elsewhere on the page can be brought back too: a second press would put it here', async () => {
    const r = await open(); await r.marks.bookmark(); r.s.page = 1; r.pages.shows = () => true; r.marks.redraw(); r.clock.t += 5000
    await r.marks.bookmark(); expect([r.rows(), r.log.say]).toEqual([[], ['1 bookmark taken off.']])
    r.clock.t += 5000; r.log.undo[0](); await flush(); expect(r.rows()[0][2]).toBe(1000)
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
    r.shut(); await flush(); expect([r.rows().map(x => x[6].length).sort(), r.log.say]).toEqual([[1, 4000], [MARK_TEXT.parts]])
    expect(r.field()).toBe(null)
  })
  it('that cannot be stored: it is said, the old one stays, and the text is there when the card is opened again', async () => {
    const r = await noted(); r.write('first'); await r.press(r.card, 'save')
    r.marks.press(56, 110); await r.bar('note'); r.clock.t += 1000; r.write('second'); r.db.fail = new Error('full')
    await r.press(r.card, 'save')
    expect([r.s.kind, r.card.querySelector('.rfail').textContent, r.rows()[0][6]]).toEqual(['mine', MARK_TEXT.failed, 'first'])
    r.shut(); await flush(); expect(r.log.say).toEqual([MARK_TEXT.unsaved + MARK_TEXT.waits])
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
    expect([r.field().value, r.card.querySelector('.rfail').textContent, r.rows()[0][6]]).toEqual([both('mine', 'theirs'), MARK_TEXT.meanwhile, 'theirs'])
    await r.press(r.card, 'save'); expect([r.rows()[0][6], r.s.kind]).toEqual([both('mine', 'theirs'), null])
  })
  it('on a highlight that was removed elsewhere meanwhile is kept, with its highlight', async () => {
    const r = await noted(); r.write('mine'); const row = r.rows()[0]
    r.shut(); await flush(); r.marks.press(56, 110); await r.bar('note'); r.write('mine, longer')
    r.store.change(ID, d => takeAway(d, [{ id: row[0], at: r.rows()[0][4] }], NOW + 5000).doc); expect(r.rows()).toEqual([])
    r.clock.t += 20000; r.shut(); await flush()
    expect([r.rows().length, r.log.say]).toEqual([1, []])
    expect(r.rows()[0][6]).toBe('mine, longer')
  })
  // another device, or another tab, writes the note of the first mark
  const elsewhere = (r, text, at = NOW + 9000) => { const row = r.rows()[0]; r.store.change(ID, (d, seen) => putMark(d, { id: row[0], kind: 2, c0: row[2], c1: row[3], quote: row[5], note: text, was: row[4] }, at, seen).doc) }
  const again = async r => { r.marks.press(56, 110); await r.bar('note') }
  it('changed elsewhere, then the card is closed or the tab goes: both texts are stored at once', async () => {
    for (const go of ['shut', 'leave']) {
      const r = await noted(); r.write('mine'); elsewhere(r, 'theirs'); r.clock.t += 20000
      if (go === 'shut') r.shut(); else r.marks.leave()
      expect(r.rows()[0][6]).toBe(both('mine', 'theirs')) // without waiting: a page that goes has no later
      await flush()
      expect([(await open({ db: r.db })).rows()[0][6], r.log.say]).toEqual([both('mine', 'theirs'), [MARK_TEXT.kept]])
      if (go === 'leave') { r.clock.t += 1000; await r.press(r.card, 'save'); expect(r.rows()[0][6]).toBe(both('mine', 'theirs')) }
    }
  })
  it('both too long for one note: the rest is a note of its own on the same words', async () => {
    const r = await noted(); const mine = 'm'.repeat(2500); const theirs = 't'.repeat(3000); r.write(mine); elsewhere(r, theirs); r.clock.t += 20000
    await r.press(r.card, 'save'); expect(r.card.querySelector('[data-k=save]').disabled).toBe(true)
    r.shut(); await flush()
    expect([r.rows().map(x => x[6]).sort(), new Set(r.rows().map(x => x.slice(1, 4).join())).size, r.log.say]).toEqual([[LABEL + theirs, mine], 1, [MARK_TEXT.parts]])
    const f = await noted(); f.write(mine); elsewhere(f, theirs); f.clock.t += 20000; f.db.fail = new Error('full'); f.shut(); await flush()
    expect([f.rows().map(x => x[6]), f.log.say]).toEqual([[theirs], [MARK_TEXT.unsaved + MARK_TEXT.waits]])
    await again(f); expect(f.field().value).toBe(both(mine, theirs))
  })
  it('emptied while it was changed elsewhere: the other text stays until it is seen and emptied too', async () => {
    const r = await noted(); r.write('old'); await r.press(r.card, 'save'); r.clock.t += 1000
    await again(r); r.write(''); elsewhere(r, 'theirs'); r.clock.t += 20000
    await r.press(r.card, 'save')
    expect([r.field().value, r.card.querySelector('.rfail').textContent, r.rows()[0][6]]).toEqual(['theirs', MARK_TEXT.now, 'theirs'])
    r.write(''); await r.press(r.card, 'save'); expect(r.rows()[0][6] ?? '').toBe('')
    const s = await noted(); s.write('old'); await s.press(s.card, 'save'); s.clock.t += 1000
    await again(s); s.write(''); elsewhere(s, 'theirs'); s.clock.t += 20000; s.shut(); await flush()
    expect([s.rows()[0][6], s.log.say]).toEqual(['theirs', [MARK_TEXT.still]])
  })
  it('a text that could not be stored does not replace what was written elsewhere until the card is opened again', async () => {
    const r = await noted(); r.write('first'); await r.press(r.card, 'save'); await again(r); r.clock.t += 1000
    r.write('second'); r.db.fail = new Error('full'); r.shut(); await flush(); r.db.fail = null
    elsewhere(r, 'theirs', NOW + 30000); r.clock.t += 60000; await again(r)
    expect(r.field().value).toBe('second')
    await r.press(r.card, 'save'); expect([r.field().value, r.rows()[0][6]]).toEqual([both('second', 'theirs'), 'theirs'])
    await r.press(r.card, 'save'); expect(r.rows()[0][6]).toBe(both('second', 'theirs'))
  })
  it('more is written while the first text is being stored, and the tab goes: no text of another device is seen in it', async () => {
    const r = await noted(); r.write('one'); r.card.querySelector('[data-k=save]').click(); r.clock.t += 1000; r.write('one and two'); r.marks.leave(); await flush()
    expect([r.rows()[0][6], r.log.say]).toEqual(['one and two', []])
  })
  it('a tab becomes a space, and a right-to-left mark is no change from elsewhere', async () => {
    const r = await noted(); r.write('one\ttwo\u200f'); await r.press(r.card, 'save'); expect(r.rows()[0][6]).toBe('one two')
    await again(r); r.clock.t += 1000; r.write('\u200fone\ttwo three'); await r.press(r.card, 'save')
    expect([r.rows()[0][6], r.s.kind, r.log.say]).toEqual(['one two three', null, []])
    const odd = 'a\tb\u000bc\u0085d\r\ne\u202ef\ufeff\ud800g\u0007'
    const stored = putMark(r.store.syncDocs()[0], { id: 'aaaaaaaa', kind: 2, c0: 1, c1: 2, note: plainNote(odd) }, NOW).doc.m.find(x => x[0] === 'aaaaaaaa')[6]
    expect([plainNote(odd), stored]).toEqual(['a b c d\nefg', 'a b c d\nefg'])
  })
  // a book with no room but for what stands
  const fill = (r, n) => { r.store.change(ID, d => { let out = d; for (let i = 0; i < n; i++) { const got = putMark(out, { id: 'full' + String(i).padStart(4, '0'), kind: 1, c0: 4000, c1: 4000, note: 'x'.repeat(3900) }, NOW + 1000); if (!got.ok) break; out = got.doc } return out }) }
  it('no room, changed elsewhere, and the book is left: what was typed is kept in this browser until it fits, and it is said where', async () => {
    const r = await noted(); r.write('mine ' + 'm'.repeat(3000)); fill(r, 20); elsewhere(r, 'theirs'); r.clock.t += 20000
    r.marks.leave(); await flush()
    expect([r.rows().find(x => x[1] === 2)[6], r.log.say]).toEqual(['theirs', [MARK_TEXT.noRoom + MARK_TEXT.waits]])
    // another day: it is in the list, in its card, and in the store as soon as a mark makes room
    const s = await open({ db: r.db, storage: r.storage, clock: { t: r.clock.t + 1000 } }); s.marks.start(); await flush()
    const el = new Node3('div'); el.append(...s.marks.list('highlights'))
    expect([el.textContent.includes('mine mmm'), el.textContent.includes('theirs'), el.textContent.includes('not stored yet')]).toEqual([true, true, true])
    s.clock.t += 1000; s.s.page = 30; s.pages.shows = at => at === 3000; await s.marks.bookmark(); await flush()
    const note = s.rows().find(x => x[1] === 2)[6]
    expect([note.startsWith('mine mmm'), note.endsWith('theirs'), s.log.say.at(-1), s.storage.length]).toEqual([true, true, MARK_TEXT.fits, 0])
    expect((await open({ db: r.db })).rows().find(x => x[1] === 2)[6]).toBe(note)
  })
  it('a waiting note whose highlight was removed elsewhere is listed and opens; one of a book that was cleared since is gone', async () => {
    const r = await noted(); r.write('mine'); r.db.fail = new Error('full'); r.shut(); await flush(); r.db.fail = null
    const row = r.rows()[0]; r.store.change(ID, d => takeAway(d, [{ id: row[0], at: row[4] }], NOW + 5000).doc); r.clock.t += 10000
    r.marks.start(); await flush(); expect(r.rows()).toEqual([])
    const el = new Node3('div'); el.append(...r.marks.list('highlights')); el.querySelectorAll('button')[0].click()
    expect(r.field().value).toBe('mine'); await r.press(r.card, 'save'); expect([r.rows()[0][6], r.storage.length]).toEqual(['mine', 0])
    r.marks.press(56, 110); await r.bar('note'); r.write('later'); r.db.fail = new Error('full'); r.shut(); await flush(); r.db.fail = null
    expect(r.storage.length).toBe(1); r.store.change(ID, d => clearAll(d, NOW + 90000)); r.marks.news(); await flush(); expect([r.storage.length, r.marks.list('highlights')[0].textContent]).toEqual([0, MARK_TEXT.noHighlights])
  })
  it('where the browser keeps nothing at all it is said, and the note can be copied', async () => {
    const storage = new MemStorage(); storage.quota = 0
    const r = await noted({ storage }); r.write('mine'); r.db.fail = new Error('full'); r.shut(); await flush()
    expect([r.log.say, r.log.acts.map(a => a.label)]).toEqual([[MARK_TEXT.unsaved + MARK_TEXT.memory], ['copy the note']])
    r.log.acts[0].run(); expect(r.log.copy).toEqual(['mine'])
  })
  it('two texts too long for one note, and a tab that says twice that it goes, then a reload: the second note is there once', async () => {
    const r = await noted(); r.write('m'.repeat(2500)); elsewhere(r, 't'.repeat(3000)); r.clock.t += 20000
    r.marks.leave(); r.marks.leave(); await flush(); r.marks.leave(); await flush()
    expect(r.rows()).toHaveLength(2)
    // the tab was gone before the text that waited could be taken away
    const text = both('m'.repeat(2500), 't'.repeat(3000))
    const storage = new MemStorage(); createDrafts([storage]).set(ID, { text, was: '', row: r.rows().find(x => x[6][0] === 'm').slice(0, 6), at: NOW / 1000 })
    const s = await open({ db: r.db, storage }); s.marks.start(); await flush()
    expect([s.rows().length, storage.length]).toEqual([2, 0])
  })
  it('edited again and again on two devices: a paragraph that both have stands once', async () => {
    const at = NOW / 1000
    let here = 'plan\n\none'; let there = 'plan\n\ntwo'; let was = 'plan'
    for (let i = 0; i < 4; i++) {
      const text = joinNotes(there, here, was, at)
      const paras = text.replaceAll(LABEL, '').split('\n\n')
      expect([new Set(paras).size, paras.length, text.split(LABEL).length]).toEqual([paras.length, 3, 2])
      was = text; here = text.replace(/one\S*/, 'one' + i); there = text.replace(/two\S*/, 'two' + i)
    }
    expect(joinNotes('a\n\nb', 'a', '', at)).toBe('a\n\nb')
    expect(joinNotes('a', 'b', 'a\n\nb', at)).toBe(both('b', 'a')) // each took the other's away: neither goes
  })
  it('a paragraph that one text has twice on purpose stays twice; what the other took out of it does not come back', () => {
    const at = NOW / 1000; const verse = 'a\n\n***\n\nb\n\n***\n\nc'
    expect(joinNotes(verse + '\n\nT', verse + '\n\nM', verse, at)).toBe(both(verse + '\n\nM', 'T'))
    expect(joinNotes('x\n\nx', 'x', 'x\n\nx', at)).toBe('x')
    expect(joinNotes('x\n\nx', 'x\n\nM', 'x', at)).toBe(both('x\n\nM', 'x'))
  })
  // the page dies between the text being stored and its waiting copy being taken away; then the phone; then the book again
  const died = async (note, { prune = true, was = '' } = {}) => {
    const r = await noted(); if (was) { r.write(was); await r.press(r.card, 'save'); await again(r); r.clock.t += 1000 }
    r.write('typed here'); r.marks.leave(); const keys = [...r.storage.m]; expect(keys).toHaveLength(1); await flush(); expect(r.rows()[0][6]).toBe('typed here')
    const storage = new MemStorage(); for (const [k, v] of keys) storage.setItem(k, v)
    if (prune) await dropStored(r.store, createDrafts([storage]))
    r.clock.t += 60000; elsewhere(r, note, r.clock.t); await flush()
    const s = await open({ db: r.db, storage, clock: { t: r.clock.t + 60000 } }); s.marks.start(); await flush()
    return s
  }
  it('a stored text whose waiting copy was left behind does not come back over what the phone wrote, or emptied', async () => {
    for (const note of ['from the phone', '']) { const s = await died(note); expect([s.rows()[0][6] ?? '', s.storage.length, s.log.say]).toEqual([note, 0, []]) }
  })
  it('where that could not be seen in time: both texts, and an emptied note stays empty, its text waits for the reader', async () => {
    expect((await died('from the phone', { prune: false })).rows()[0][6]).toBe(both('typed here', 'from the phone'))
    for (const was of ['', 'old']) { const s = await died('', { prune: false, was }); expect([s.rows()[0][6] ?? '', s.storage.length]).toEqual(['', 1]) }
  })
  it('a text that was never stored comes into a note that was emptied meanwhile', async () => {
    const r = await noted(); r.write('old'); await r.press(r.card, 'save'); await again(r); r.clock.t += 1000
    r.write('never stored'); r.db.fail = new Error('full'); r.shut(); await flush(); r.db.fail = null
    r.clock.t += 60000; elsewhere(r, '', r.clock.t); await flush(); r.clock.t += 60000; r.marks.start(); await flush()
    expect([r.rows()[0][6], r.storage.length]).toEqual(['never stored', 0])
  })
  it('a write that failed once does not keep a waiting note from being tried again', async () => {
    const r = await noted(); r.write('mine'); r.db.fail = new Error('full'); r.shut(); await flush(); r.db.fail = null
    r.marks.start(); await flush(); expect([r.rows()[0][6], r.storage.length]).toEqual(['mine', 0])
  })
  it('opened and closed while its text is being stored, and that fails: the text still waits', async () => {
    const r = await noted(); r.write('mine'); r.db.fail = new Error('full'); r.shut(); r.marks.press(56, 110); r.bar('note'); r.shut(); await flush()
    expect([r.rows()[0][6], createDrafts([r.storage]).of(ID).map(d => d.text)]).toEqual([undefined, ['mine']])
  })
  it('an older save that fails does not put its text over a newer one that waits', async () => {
    const r = await noted(); fill(r, 14); await flush(); r.write('one'); r.db.fail = new Error('full'); r.card.querySelector('[data-k=save]').click()
    r.write('two ' + 'x'.repeat(3900)); r.shut(); await flush()
    expect(createDrafts([r.storage]).of(ID).map(d => d.text.slice(0, 4))).toEqual(['two '])
  })
  it('closed unchanged, a note does not throw away what another tab has waiting', async () => {
    const r = await noted(); const row = r.rows()[0].slice(0, 6)
    createDrafts([r.storage]).set(ID, { text: 'the other tab', was: '', row, at: NOW / 1000, no: 1 }); r.shut(); await flush()
    expect(createDrafts([r.storage]).of(ID).map(d => d.text)).toEqual(['the other tab'])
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
