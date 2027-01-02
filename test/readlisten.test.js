// The words, the question, **check** and the switch inside the reader, over small stand-ins for the page and the app.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { El, doc } from './fakedom.js'
import { createMarkStore } from '../js/markstore.js'
import { createPairs, heardTo, recordingKey } from '../js/pairkeep.js'
import { createReadListen } from '../js/readlisten.js'
import { mayTurn } from '../js/alongwords.js'
import { askKids, checkKids } from '../js/pairview.js'
import { createPair, compare, readAt, listenAt, reckon } from '../js/bookspan.js'
import * as W from '../js/pairwords.js'
import { bookProgress } from '../js/books.js'
import { seeded, lengths, chapter, bookOf, textOf, soundOf, aloud, readBy } from './pairbooks.js'

class Node3 extends El {
  nodeType = 1
  set className (v) { this.attrs.class = v }
  get className () { return this.attrs.class ?? '' }
  get dataset () { return new Proxy({}, { set: (_, k, v) => { this.attrs['data-' + k] = String(v); return true } }) }
  removeAttribute (k) { delete this.attrs[k] }
  click () { this.dispatch('click', {}) }
}
let root
beforeEach(() => {
  root = doc()
  root.createElement = t => new Node3(t)
  root.createTextNode = text => ({ nodeType: 3, text, isText: true })
  vi.stubGlobal('document', root)
})
afterEach(() => vi.unstubAllGlobals())
const button = (label, run, { k = null } = {}) => { const b = new Node3('button', { 'data-k': k }, [label]); b.addEventListener('click', run); return b }
const press = (box, label) => { const b = box.querySelectorAll('button').find(b => b.textContent === label); if (!b) throw new Error('no ' + label + ' in ' + box.textContent); b.click() }
const change = (box, n) => box.querySelectorAll('button').find(b => b.attrs['data-k'] === 'change:' + n).click()

const EN = ['en', 'en']
const r = seeded(); const L = lengths(r, 14, 0.3, 8000); const S = aloud(r, L)
const facts = bookOf(L); const sec = i => S.slice(0, i).reduce((a, b) => a + b, 0)
const good = createPair({ facts, v: readBy(S), lang: EN })
const NAMES = ['The Lower Gate', 'The Long Jetty', 'The Lamp Room']; const LONG = [66000, 78000, 59000]
const longFacts = textOf(LONG.map((n, i) => [NAMES[i], n])); const longSound = soundOf(LONG.map((n, i) => [NAMES[i], n / 13.9]), { narrator: 'Various' })
const long = createPair({ facts: longFacts, v: longSound, lang: EN })
const few = { facts: bookOf(L.slice(0, 8)), v: readBy(S.slice(0, 8), () => '') }
const blind = createPair({ ...few, lang: EN })
const short = createPair({ facts, v: readBy(S.map(x => x * 0.35)), lang: EN })
const german = createPair({ facts, v: readBy(S), lang: ['de', 'en'] })
const piece = { facts: bookOf(Array(20).fill(35000)), v: soundOf([['', 700000 / 13.9]]), lang: EN }

describe('the words', () => {
  it('from the page: how sure, and where it starts', () => {
    const c = facts.toc[2][2] + 3000
    const at = listenAt(good, c, c + 900)
    expect(W.listenWords(good, at)).toMatchObject({ label: 'about here', title: 'Listen from about here', go: 'listen', text: expect.stringMatching(/^Mote paired the chapters and reckons the place inside this one from its length\. The recording starts most likely in the marked lines: at about \d+:\d\d in chapter 3\.$/) })
    expect(W.listenWords(good, { ...at, exact: 'paragraph' })).toMatchObject({ label: 'in this paragraph' })
    const w = W.listenWords(long, listenAt(long, 66000 + 39000, 66000 + 40000))
    expect([w.label, w.title, w.text, w.go, w.other]).toEqual(['by chapter', 'Listen from the start of this chapter', 'Here Mote can only pair chapters. The recording starts at the beginning of The Long Jetty, 26 pages back from here.', 'listen from the start', 'choose the place in the recording'])
  })
  it('a page that is not read aloud, and a part that is not in the book', () => {
    const at = { degree: 'beside', T: sec(3), c: 5, next: good.pairs[3], lost: false }
    expect(W.listenWords(good, at)).toEqual({ label: '', title: 'This page is not read aloud.', text: 'The recording goes on with chapter 4.', go: 'listen from there', other: 'choose the place in the recording', T: sec(3) })
    expect(W.listenWords(good, { ...at, lost: true }).title).toBe('Mote did not find this page in the recording.')
    expect(W.listenWords(good, { ...at, next: null })).toMatchObject({ text: 'Nothing after it is read aloud either.', go: '', T: null })
    expect(W.listenWords(good, { ...at, next: null, lost: true }).text).toBe('')
    expect(W.readWords(good, at, 65)).toEqual({ label: '', title: 'You were listening at 1:05 in chapter 1.', text: 'That part is not in the book. This is where the next one begins.' })
    expect(W.readWords(good, { ...at, next: null, lost: true }, 65).text).toBe('Mote did not find that part in the book. So this page stays.')
  })
  it('from the recording: where it was, and how far in', () => {
    expect(W.readWords(good, readAt(good, sec(0) + 65), 65)).toEqual({ label: 'about here', title: 'You were listening at 1:05 in chapter 1.', text: 'That is most likely in the marked lines.' })
    const T = (66000 + 26000) / 13.9
    expect(W.readWords(long, readAt(long, T), T)).toEqual({ label: 'by chapter', title: 'You were listening in The Long Jetty, about a third of the way in.', text: 'This is the chapter\u2019s start.' })
    expect([0, 0.1, 0.25, 0.5, 0.66, 0.8, 0.99].map(W.shareWords)).toEqual(['just begun', 'a little way in', 'about a quarter of the way in', 'about halfway in', 'about two thirds of the way in', 'about three quarters of the way in', 'near its end'])
  })
  it('far from the one place that was shown Mote only guesses, and says so', () => {
    const p = createPair({ ...piece, shown: [['aaaaaaaa', 350000, 0, 25000, 9]] })
    expect(W.listenWords(p, listenAt(p, 175000))).toMatchObject({ label: 'far from the place you showed', title: 'Mote can only guess here.', text: 'The place you showed is far from this page.', go: '', other: 'choose the place in the recording' })
    expect(W.readWords(p, readAt(p, 12500), 12500)).toMatchObject({ title: 'You were listening at 3:28:20.' })
    expect(W.howWords(p)).toBe('Mote reckons from 1 place you showed it.')
  })
  it('why two are apart, and whether that can be answered', () => {
    expect([W.apartWords(german), W.mayAnswer(german)]).toEqual(['The book is in German, the recording in English.', false])
    expect([W.apartWords(short), W.mayAnswer(short)]).toEqual([expect.stringMatching(/^The recording is a shortened version: \d+ min, where the book would take about \d+h\.$/), true])
    expect(W.apartWords({ ...short, reason: 'lengths' })).toBe('Their lengths do not agree.')
    for (const reason of ['by-hand', 'unknown', 'coverage']) expect(W.apartWords({ ...short, reason })).toMatch(/^[A-Z].*\.$/)
    expect(W.apartCard(short, 2470)).toMatchObject({ title: 'This recording does not follow this book.', text: expect.stringContaining('You can still listen: it goes on at 41:10, where you last heard it.'), go: 'listen at 41:10', again: 'they do go together' })
    expect(W.apartCard(german, 0)).toMatchObject({ go: 'listen from the beginning', again: '' })
    expect(W.apartCard(createPair(piece), 0)).toMatchObject({ title: 'This recording is one piece without chapters, so Mote cannot find this page in it.', go: 'open the recording' })
  })
  it('on the book\'s page', () => {
    expect(W.standLine(good)).toEqual({ tone: 'go', strong: '', text: 'Read and listen go together here: Mote paired 14 of 14 chapters by their names. Inside a chapter the place is an estimate.', act: 'check' })
    expect(W.standLine(blind)).toEqual({ tone: 'ask', strong: 'Do the book and the recording go together?', text: 'The recording has 8 parts without names, the book 8 chapters.', act: 'answer' })
    expect(W.standLine(short)).toMatchObject({ tone: 'apart', strong: 'The book and the recording keep their own places.', act: 'together' })
    expect(W.standLine(german).act).toBe(null)
    expect(W.standLine(createPair(piece))).toMatchObject({ strong: 'The recording is one piece without chapters.', text: 'Mote cannot find a page in it until you have shown it one place.', act: 'show' })
    for (const ask of [['partial'], ['numbers'], ['language'], ['readers']]) expect(W.askWords({ ...blind, ask, lang: ['', 'en'] })).toMatch(/^[A-Z].*\.$/)
  })
  it('which place is further on, and never that an earlier one is', () => {
    const c = i => reckon(good, { T: sec(i) + 200 }).c
    const say = (a, b) => W.furtherWords(compare(good, c(a), sec(b) + 200), good, c(a), sec(b) + 200)
    expect(say(2, 5)).toEqual({ strong: 'You heard further than you read, by about three chapters.', go: 'read', label: 'read from where you heard', text: 'opens the book about there, and the place you read to stays one press away.' })
    expect(say(5, 4)).toMatchObject({ strong: 'You read further than you heard, by about a chapter.', go: 'listen', label: 'listen from where you read' })
    expect([say(5, 5), W.furtherWords(null, good, 0, 0)]).toEqual([null, null])
    expect(W.furtherWords(compare(long, 100, 9000), long, 100, 9000).text).toBe('opens the book at the start of that chapter, and the place you read to stays one press away.')
  })
  it('the rows of check', () => {
    const p = createPair({ facts: textOf([['Title page', 300], ['Contents', 900], ...L.map((n, i) => [chapter(i), n])]), v: soundOf([['Opening Credits', 34], ...S.map((s, i) => [chapter(i), s])]), lang: EN })
    const rows = W.checkRows(p)
    expect(rows.slice(0, 3).map(x => [x.left, x.is, x.right.replace(/\d+:\d\d$/, 'N')])).toEqual([['Title page, Contents', '', 'not read aloud'], ['not in the book', '', 'Opening Credits \u00b7 N'], ['Chapter 1', '=', 'Chapter 1 \u00b7 N']])
    expect(rows).toHaveLength(16)
  })
})

/* ---- a library with one book, and the reader's part of it ---- */
const HASH = 'a'.repeat(40); const REF = { h: HASH, i: 99 }; const FILE = { b: HASH, i: 99 }
async function kept () {
  let now = 1.9e12
  const marks = createMarkStore({ now: () => (now += 1000) }); await marks.load()
  return { marks, pairs: createPairs({ marks, now: () => (now += 1000) }) }
}
describe('what is kept', () => {
  it('only the answer, beside the recording\'s torrent and first file; neither place is ever written', async () => {
    const { marks, pairs } = await kept(); const { v, facts } = few
    const change = vi.spyOn(marks, 'change')
    expect([pairs.of(v, REF, null), pairs.of(null, REF, facts), pairs.of(v, REF, facts, EN).state]).toEqual([null, null, 'ask'])
    expect(change).not.toHaveBeenCalled()
    pairs.answer(v, REF, 1)
    expect(pairs.of(v, REF, facts, EN).state).toBe('go')
    expect(pairs.of(v, REF, facts, EN)).toBe(pairs.of(v, REF, facts, EN)) // worked out once
    const t = marks.read(FILE)
    expect([t.p, t.place, t.own, t.a]).toEqual([{ [HASH + ':0']: [1, expect.any(Number)] }, null, null, {}])
    for (let i = 0; i < 12; i++) pairs.of(readBy(S, () => '', { from: i * 20 }), REF, facts, EN)
    expect(recordingKey(soundOf([['', 5]], { from: 7 }))).toBe(HASH + ':7')
  })
  it('where a recording was heard to', () => {
    const v = readBy(S); const b = { chapters: v.chapters, versions: [{ lastPlayed: 50 }] }
    expect(heardTo({ ...b, progress: bookProgress(v.chapters) })).toEqual({ T: null, at: 50, started: false, finished: false })
    expect(heardTo({ ...b, progress: { started: true, finished: false, at: 2, t: 10 } }).T).toBeCloseTo(sec(2) + 10)
  })
})

describe('the question and check', () => {
  it('asks once, with both sides\' facts, and gives the answer that was chosen', () => {
    const done = vi.fn(); const shut = vi.fn()
    const box = new Node3('div', {}, askKids({ p: blind, info: { title: 'The Salt Road', kind: 'EPUB' }, button, done, shut }))
    expect(box.querySelectorAll('dd')[1].textContent).toMatch(/^8 parts without names/)
    expect(box.querySelectorAll('input')).toHaveLength(3)
    press(box, 'go on'); expect(done).toHaveBeenLastCalledWith(1)
    box.querySelectorAll('input')[1].dispatch('change', {}); press(box, 'go on'); expect(done).toHaveBeenLastCalledWith(2)
    press(box, 'not now'); expect(shut).toHaveBeenCalledOnce()
  })
  it('a row is changed, the rest follows, and it can be taken back', async () => {
    const { pairs } = await kept(); const v = readBy(S)
    const look = () => pairs.of(v, REF, facts, EN)
    const box = new Node3('div', {}, checkKids({ look, hand: t => pairs.answer(v, REF, look().answer || 1, t), apart: () => pairs.answer(v, REF, 0), button, shut: () => {} }))
    root.body.append(box)
    const rows = () => box.querySelectorAll('.pairrow').map(x => x.textContent)
    expect(rows()).toHaveLength(8)
    press(box, '6 more'); expect(rows()).toHaveLength(14)
    change(box, 3)
    const pick = box.querySelector('select')
    expect(pick.querySelectorAll('option')).toHaveLength(15)
    pick.dispatch('change', { target: { value: '4' } })
    expect([look().book.by, look().pairs.find(p => p.i0 === 3).j0, W.standLine(look()).text]).toEqual(['hand', 4, expect.stringContaining('as you said')])
    press(box, 'take back my changes')
    expect([look().book.by, look().hand, look().answer]).toEqual(['names', '', 1])
    change(box, 3); box.querySelector('select').dispatch('change', { target: { value: '' } })
    expect(rows().some(x => /^Chapter 4.*not read aloud/.test(x))).toBe(true)
    const lone = W.checkRows(look()).findIndex(x => x.i == null)
    if (lone >= 0) { change(box, lone); box.querySelector('select').dispatch('change', { target: { value: '3' } }); expect(look().pairs.some(p => p.i0 === 3)).toBe(true) }
    press(box, 'keep them apart'); expect(look().reason).toBe('by-hand')
  })
  it('a full row says so, and nothing is changed', () => {
    const hand = vi.fn(); const text = Array.from({ length: 20 }, (_, i) => (99999 + i).toString(36) + '=zz.' + i.toString(36)).join(',')
    const p = { ...good, hand: text, book: { ...good.book, by: 'hand' } }
    const box = new Node3('div', {}, checkKids({ look: () => p, hand, apart: () => {}, button, shut: () => {} }))
    change(box, 0); box.querySelector('select').dispatch('change', { target: { value: '0' } })
    expect([hand.mock.calls.length, box.textContent.includes('There is no room for more changes.')]).toEqual([0, true])
  })
})

function reader ({ p = good, at = facts.toc[2][2] + 3000, known = facts, heard = { T: null, at: 0 }, arrive = null, own = null, lines = null, still = false, other = () => 0, room = 2000 } = {}) {
  const card = new Node3('div'); root.body.append(card)
  const env = { pair: vi.fn(() => p), heard: () => heard, play: vi.fn(), open: vi.fn(), answer: vi.fn(), info: { title: 'The Salt Road', kind: 'EPUB' }, arrive }
  const said = []; const jump = vi.fn((c, done) => done(!still)); const back = vi.fn(); const answered = vi.fn()
  const along = { may: at => mayTurn(at, room), start: vi.fn() }
  const part = createReadListen({
    env, along: () => along, page: () => at == null ? null : { c: at, end: at + 900 }, known: () => known, lang: () => 'en', jump, back, own: () => own, since: () => own?.[2] ?? 0, other, answered, button,
    lines: lines ?? (() => [{ edge: 50, top: 100, height: 60, rtl: false }]),
    chapter: c => facts.toc.findLast(e => e[2] <= c)[1],
    card: (kind, modal, title, ...kids) => { part.shut(); card.attrs = { 'data-kind': kind }; card.replaceChildren(...kids); return card },
    shut: () => { card.replaceChildren(); part.shut() },
    say: (kind, text, ...b) => { said.push([kind, text, b]); card.replaceChildren(text, ...b) },
    acts: (...b) => new Node3('div', {}, b), height: () => 600
  })
  return { part, card, env, along, said, jump, back, answered, marks: () => part.layer.children.length }
}

describe('the switch in the reader', () => {
  it('**listen from here** plays only after the card was answered, and marks the lines meanwhile', () => {
    const t = reader(); t.part.listen()
    expect([t.card.textContent.startsWith('about here'), t.marks(), t.env.play.mock.calls.length, t.card.attrs['data-side']]).toEqual([true, 1, 0, 'bottom'])
    press(t.card, 'not now'); expect([t.marks(), t.env.play.mock.calls.length]).toEqual([0, 0])
    t.part.listen(); press(t.card, 'listen')
    expect(t.env.play.mock.calls[0][0]).toBeCloseTo(listenAt(good, facts.toc[2][2] + 3000, facts.toc[2][2] + 3900).T)
  })
  it('the pages may stay open: they turn only where the span is under a page', () => {
    const t = reader(); t.part.listen(); press(t.card, 'listen, and the pages turn')
    expect([t.along.start.mock.calls[0][1], t.env.play.mock.calls.length, t.card.children.length]).toEqual([true, 0, 0])
    const wide = reader({ room: 100 }); wide.part.listen(); press(wide.card, 'listen, and the page stays'); expect(wide.along.start.mock.calls[0][1]).toBe(false)
    const far = reader({ p: long, at: 66000 + 39000 }); far.part.listen(); press(far.card, 'listen, and the page stays'); expect(far.along.start).toHaveBeenCalledWith(66000 / 13.9, false)
    const none = reader({ p: german }); none.part.listen(); expect(none.card.textContent).not.toContain('the page')
  })
  it('a card marks its own lines; what plays is marked again once it is gone', () => {
    const lines = vi.fn(() => [{ edge: 50, top: 100, height: 60, rtl: false }]); const t = reader({ lines })
    t.part.mark({ from: 10, to: 20 }); t.part.listen(); expect(lines.mock.calls.at(-1)[0]).toBeGreaterThan(20)
    press(t.card, 'not now'); expect(lines.mock.calls.at(-1).slice(0, 2)).toEqual([10, 20])
    t.part.mark(null); expect(t.marks()).toBe(0)
  })
  it('the card stands on the other side of the lines', () => {
    const t = reader({ lines: () => [{ edge: 300, top: 420, height: 90, rtl: true }] }); t.part.listen()
    expect([t.card.attrs['data-side'], t.part.layer.children[0].style.left]).toEqual(['top', '308px'])
    const no = reader({ lines: () => [] }); no.part.listen(); expect(no.card.attrs).not.toHaveProperty('data-side')
  })
  it('by chapter, one piece and apart', () => {
    const t = reader({ p: long, at: 66000 + 39000 }); t.part.listen(); expect(t.marks()).toBe(0)
    press(t.card, 'choose the place in the recording'); expect(t.env.open).toHaveBeenCalledOnce()
    const one = reader({ p: createPair(piece) }); one.part.listen(); press(one.card, 'open the recording'); expect(one.env.open).toHaveBeenCalledOnce()
    const two = reader({ p: german }); two.part.listen(); expect(two.card.textContent).not.toContain('they do go together'); press(two.card, 'listen from the beginning'); expect(two.env.play).toHaveBeenCalledWith(null)
    const cut = reader({ p: short, heard: { T: 430, at: 5 } }); cut.part.listen(); press(cut.card, 'they do go together'); press(cut.card, 'go on'); expect(cut.env.answer).toHaveBeenCalledWith(1)
  })
  it('asks first where it has to, and goes on after the answer', () => {
    const t = reader({ p: blind }); t.part.listen()
    expect(t.card.textContent).toContain('whether both hold the same words')
    t.env.pair.mockReturnValue(good); press(t.card, 'go on')
    expect([t.env.answer.mock.calls, t.card.textContent.startsWith('about here')]).toEqual([[[1]], true])
  })
  it('says that it still counts, and does nothing without a page or a recording', () => {
    const t = reader({ known: null }); t.part.listen(); expect(t.said[0][1]).toMatch(/still counting/)
    for (const o of [{ at: null }, { p: null }]) { const n = reader(o); n.part.listen(); expect(n.card.children).toHaveLength(0) }
  })
  it('from the recording: to the start of the span, with the way back to the reader\'s own place', () => {
    const t = reader({ arrive: sec(5) + 200, own: [500, 1, 1] }); t.part.begin(() => true)
    expect([t.jump.mock.calls[0][0], t.card.textContent]).toEqual([readAt(good, sec(5) + 200).c, expect.stringContaining('You were listening at 3:20 in chapter 6.')])
    press(t.card, 'back to where you last read'); expect([t.back.mock.calls.length, t.marks()]).toEqual([1, 0])
    for (const o of [{}, { own: [500, 1, 1], still: true }]) { const n = reader({ arrive: 200, ...o }); n.part.begin(() => true); expect(n.card.textContent).not.toContain('back to where') }
  })
  it('from the recording where no place is known: the page stays', () => {
    for (const p of [german, short, createPair(piece), createPair({ ...piece, shown: [['aaaaaaaa', 350000, 0, 25000, 9]] })]) { const t = reader({ p, arrive: 12500 }); t.part.begin(() => true); expect([t.jump.mock.calls.length, t.card.querySelectorAll('button').length > 0]).toEqual([0, true]) }
    const t = reader({ p: short, arrive: 100 }); t.part.begin(() => true); press(t.card, 'they do go together'); t.env.pair.mockReturnValue(good); press(t.card, 'go on'); expect(t.jump).toHaveBeenCalledOnce()
  })
  it('waits behind a newer place of another device', () => {
    let at = 30; const own = [facts.toc[2][2] + 3000, 1, 10]; const heard = { T: sec(7) + 200, at: 20 }
    const t = reader({ heard, own, other: () => at }); t.part.begin(() => true); expect(t.said).toEqual([])
    at = 0; t.part.again(); t.part.again(); expect(t.said).toHaveLength(1)
    press(t.card, 'read from there'); expect(t.answered).toHaveBeenCalledWith(20)
    at = 30; const gone = reader({ heard, own, other: () => at }); gone.part.begin(() => true); gone.part.forget(); at = 0; gone.part.again(); expect(gone.said).toEqual([])
  })
  it('offers a place that was heard later and lies further on, and no other', () => {
    const own = [facts.toc[2][2] + 3000, 1, 10]
    const t = reader({ heard: { T: sec(7) + 200, at: 20 }, own }); t.part.begin(() => true)
    expect(t.said[0][1]).toBe('You heard further than this: chapter 8.')
    press(t.card, 'read from there'); expect(t.jump).toHaveBeenCalledOnce()
    for (const [o, on] of [[{ heard: { T: sec(7) + 200, at: 5 }, own }, true], [{ heard: { T: 50, at: 20 }, own }, true], [{ heard: { T: null, at: 20 }, own }, true], [{ heard: { T: sec(7), at: 20, finished: true }, own }, true], [{ heard: { T: sec(7) + 200, at: 20 }, own }, false], [{ p: blind, heard: { T: sec(7) + 200, at: 20 } }, true]]) { const n = reader(o); n.part.begin(() => on); expect(n.said).toEqual([]) }
  })
})
