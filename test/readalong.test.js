// Listening with the pages open: when a page turns by itself, what the bar says for every degree, and what it costs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { El, doc } from './fakedom.js'
import { ALONG, alongStep, beginsWords, mayTurn, playsWords } from '../js/alongwords.js'
import { createReadAlong } from '../js/readalong.js'
import { createPair, readAt } from '../js/bookspan.js'
import { fileAt } from '../js/pairplaces.js'
import { seeded, lengths, bookOf, textOf, soundOf, aloud, readBy } from './pairbooks.js'

const EN = ['en', 'en']
const r = seeded(); const L = lengths(r, 14, 0.3, 8000); const S = aloud(r, L)
const facts = bookOf(L); const sec = i => S.slice(0, i).reduce((a, b) => a + b, 0)
const v = readBy(S); const good = createPair({ facts, v, lang: EN })
const NAMES = ['The Lower Gate', 'The Long Jetty', 'The Lamp Room']; const LONG = [66000, 78000, 59000]
const long = createPair({ facts: textOf(LONG.map((n, i) => [NAMES[i], n])), v: soundOf(LONG.map((n, i) => [NAMES[i], n / 13.9]), { narrator: 'Various' }), lang: EN })
const german = createPair({ facts, v, lang: ['de', 'en'] })
const piece = createPair({ facts: bookOf(Array(20).fill(35000)), v: soundOf([['', 700000 / 13.9]]), lang: EN, shown: [['aaaaaaaa', 350000, 0, 25000, 9]] })
// two places shown close by: the paragraph is known
const spot = (T, n) => { const at = fileAt(v, T); return ['place00' + n, Math.round(readAt(good, T).mid), at.file, at.t, n] }
const near = createPair({ facts, v, lang: EN, shown: [spot(sec(4) + 200, 1), spot(sec(4) + 290, 2)] })
const step = (p, T, c, o) => alongStep({ p, T, page: { c, end: c + 1999 }, room: 2000, led: false, ...o })
const says = w => [w.label, w.text, w.act]

describe('what the bar says', () => {
  const T = sec(4) + 240; const mid = readAt(good, T).mid
  it('in this paragraph: it is washed, and nothing more is said', () => {
    const w = step(near, T, mid - 700, { led: true })
    expect([...says(w), w.span.exact]).toEqual(['in this paragraph', '', null, 'paragraph'])
  })
  it('about here: the pages turn by themselves, or they can follow again', () => {
    expect(says(step(good, T, mid - 700, { led: true }))).toEqual(['about here', 'the pages turn by themselves', null])
    expect(says(step(good, T, mid - 700))).toEqual(['about here', '', 'again'])
    expect(says(step(good, T, mid - 700, { put: true }))).toEqual(['about here', 'the page stays where you put it', null]) // as it was chosen
  })
  it('a span of a page or more: the page stays, also where the pages followed', () => {
    const { from, to } = readAt(good, T)
    expect([mayTurn({ degree: 'about', from, to }, to - from), mayTurn({ degree: 'about', from, to }, to - from + 1), mayTurn({ degree: 'chapter', from: null, to: null }, 1e9), mayTurn(null, 9)]).toEqual([false, true, false, false])
    for (const led of [true, false]) { const w = step(good, T, mid - 9000, { led, room: to - from }); expect([...says(w), w.turn]).toEqual(['about here', 'the page stays where you put it', null, false]) }
  })
  it('by chapter, and at its end the offer to turn', () => {
    const far = long.pairs[1].t0
    expect(says(step(long, far + 3000, 66000 + 100))).toEqual(['by chapter', 'the page stays where you put it', null])
    expect(step(long, far + 2000, 60000).act).toBe(null)
    // at its very start the place is known closely: the chapter is said all the same
    expect(step(long, far + 3, 60000)).toMatchObject({ begins: true, act: 'turn', c: 66000 })
    expect(step(long, far + 3, 60000, { led: true })).toMatchObject({ begins: false, turn: true })
    const w = step(good, sec(5) + 5, facts.toc[5][2] - 2000, { room: 10 })
    expect([w.begins, w.act, w.c]).toEqual([true, 'turn', facts.toc[5][2]])
    expect(step(good, sec(5) + 5, facts.toc[5][2], { room: 10 }).act).toBe(null) // it is open already
    expect(step(good, sec(5) + ALONG.begins + 1, facts.toc[5][2] - 2000, { room: 10 }).act).toBe(null)
    expect([beginsWords('Chapter 2'), beginsWords('')]).toEqual(['Chapter 2 begins.', 'The next chapter begins.'])
  })
  it('what is not in the book, what nobody knows, and two that do not go together', () => {
    const more = createPair({ facts, v: soundOf([['Opening credits', 40], ...S.map((s, i) => ['Chapter ' + (i + 1), s])]), lang: EN })
    expect(says(step(more, 10, 0, { led: true }))).toEqual(['not in the book', 'the page stays where you put it', null])
    expect(says(step(piece, 12500, 0))).toEqual(['far from the place you showed', 'the page stays where you put it', null])
    for (const p of [german, null]) expect(step(p, 100, 0, { led: true })).toMatchObject({ label: '', text: 'the page stays where you put it', act: null, turn: false, span: null })
  })
  it('the part that plays, and how much of it is over', () => {
    expect(playsWords(good, sec(1) + 65)).toEqual({ text: expect.stringMatching(/^Chapter 2 \u00b7 1:05 of \d+:\d\d$/), part: expect.closeTo(65 / S[1], 2) })
    expect(playsWords(piece, 3600).text).toMatch(/^1:00:00 of 13:/)
    expect([playsWords(null, 30, 60), playsWords(null, 30)]).toEqual([{ text: '0:30 of 1:00', part: 0.5 }, { text: '0:30', part: 0 }])
  })
})

describe('when a page turns by itself', () => {
  it('on once the middle of the span is past the page, back only when all of it is before', () => {
    const T = sec(4) + 240; const { mid, to } = readAt(good, T)
    const at = (c, end) => alongStep({ p: good, T, page: { c, end }, room: 2000, led: true }).turn
    expect([at(mid - 1000, mid + 1), at(mid - 1000, mid - 1), at(mid + 1, mid + 1900), at(to, to + 1900), at(to + 1, to + 1900)]).toEqual([false, true, false, false, true])
    expect(alongStep({ p: good, T, page: null, room: 2000, led: true }).turn).toBe(true) // a page without words
  })
  it('each page once, never back, through the whole book', () => {
    let c = 0; let turns = 0; let back = 0
    for (let T = 0; T < sec(14) - 1; T++) { const w = step(good, T, c, { led: true }); if (w.turn) { const to = Math.floor(w.c / 2000) * 2000; turns++; if (to <= c) back++; c = to } }
    expect([back, turns, c]).toEqual([0, Math.floor((facts.n - 1) / 2000), Math.floor((facts.n - 1) / 2000) * 2000])
  })
})

class Node3 extends El {
  nodeType = 1
  set className (v) { this.attrs.class = v }
  get className () { return this.attrs.class ?? '' }
  get dataset () { return new Proxy({}, { set: () => true }) }
  click () { this.dispatch('click', {}) }
}
beforeEach(() => {
  const root = doc()
  root.createElement = t => new Node3(t); root.createElementNS = (_, t) => new Node3(t)
  root.createTextNode = text => ({ nodeType: 3, text, isText: true })
  vi.stubGlobal('document', root)
})
afterEach(() => vi.unstubAllGlobals())

function bar (o = {}) {
  let t = 0; let job = null; let c = 0; let seen = true
  const s = { on: true, playing: true, T: 0, total: sec(14), rate: 1, rates: [1, 1.2] }
  const env = { sound: vi.fn(() => s), along: vi.fn(), toggle: vi.fn(), skip: vi.fn(), setRate: vi.fn(), pair: vi.fn(() => good) }
  const mark = vi.fn(); const left = vi.fn(); const jump = vi.fn(); const fit = vi.fn()
  const go = vi.fn(async (to, still) => { if (!still()) return false; c = Math.floor(to / 2000) * 2000; return true })
  const button = (label, run, { k } = {}) => { const b = new Node3('button', { 'data-k': k }, [label]); b.addEventListener('click', run); return b }
  const part = createReadAlong({ env, page: () => ({ c, end: c + 1999 }), room: () => 2000, known: () => facts, lang: () => 'en', chapter: () => 'Chapter 2', mark, go, jump, left, fit, free: () => true, here: () => c, seen: () => seen, button, timers: { setTimeout: (fn, ms) => { job = { fn, ms }; return 1 }, clearTimeout: () => { job = null } }, now: () => t, ...o })
  return { part, s, env, mark, left, jump, fit, go, get c () { return c }, see (on) { seen = on }, get waits () { return job?.ms ?? null }, tick: async (ms = 1000) => { t += ms; const was = job; job = null; was?.fn(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }, $: k => part.el.querySelector(`[data-k=${k}]`), text: () => part.el.querySelector('.what').textContent }
}

describe('the bar', () => {
  it('looks once a second while it plays, and not at all when it is paused or nobody sees the page', async () => {
    const b = bar(); b.part.look(); expect([b.part.open, b.waits]).toEqual([true, 1000])
    b.see(false); await b.tick(); expect(b.waits).toBe(null)
    b.see(true); b.part.look(); expect(b.waits).toBe(1000)
    b.s.playing = false; await b.tick(); expect([b.waits, b.part.open]).toEqual([null, true])
  })
  it('waits for a recording that is still to start, and no page turns for where it was before', async () => {
    const b = bar(); b.s.on = false; b.part.start(sec(3), true)
    expect([b.env.along.mock.calls, b.text()]).toEqual([[[sec(3)]], expect.stringContaining('starting\u2026')])
    b.s.on = true; b.s.T = 20; await b.tick(); expect(b.go).not.toHaveBeenCalled()
    b.s.T = sec(3) + 1; await b.tick(); expect(b.go).toHaveBeenCalledOnce()
    const never = bar(); never.s.on = false; never.part.start(5, true); await never.tick(ALONG.start + 1); expect(never.part.open).toBe(false)
  })
  it('says that a recording cannot be played, before it began and after, and lets it be tried again there', async () => {
    const b = bar(); b.s.on = false; b.part.start(sec(3) + 9, true)
    b.s.trouble = { text: 'cannot play', over: true }; b.s.playing = false; await b.tick()
    expect([b.text(), b.$('along-play').attrs['aria-label'], b.go.mock.calls]).toEqual([expect.stringMatching(/^Chapter 4 \u00b7 0:09 of [\d:]+cannot play \u00b7 try again$/), 'Play', []])
    await b.tick(ALONG.start + 1); b.part.look(); expect(b.part.open).toBe(true) // it stands until somebody does something
    b.s.trouble = null; b.$('along-act').click()
    expect([b.env.along.mock.calls, b.text()]).toEqual([[[sec(3) + 9], [sec(3) + 9]], expect.stringContaining('starting\u2026')])
    b.s.on = b.s.playing = true; b.s.T = sec(3) + 9; await b.tick(); expect(b.go).toHaveBeenCalledOnce() // the pages turn along as before
    b.s.T = sec(3) + 20; b.s.trouble = { text: 'cannot play', over: true }; await b.tick()
    expect(b.text()).toContain('cannot play \u00b7 try again')
    b.$('along-act').click(); expect(b.env.along).toHaveBeenLastCalledWith(sec(3) + 20)
    b.$('along-close').click(); b.part.look(); expect(b.part.open).toBe(false)
  })
  it('a failure of a book that is not listened to with the pages brings no bar', () => {
    const b = bar(); Object.assign(b.s, { on: false, playing: false, trouble: { text: 'cannot play', over: true } }); b.part.look(); expect(b.part.open).toBe(false)
  })
  it('says what it waits for, for as long as it is on its way', async () => {
    const b = bar(); b.s.on = b.s.playing = false; b.s.coming = true; b.part.start(5, true); await b.tick(ALONG.start + 1)
    expect(b.text()).toContain('starting\u2026')
    b.s.trouble = { text: 'finding peers', over: false }; await b.tick()
    expect([b.text(), b.$('along-act').hidden]).toEqual([expect.stringMatching(/starting\u2026finding peers$/), true])
    b.s.on = b.s.playing = true; b.s.coming = false; b.s.T = 5; await b.tick(); expect(b.text()).toMatch(/0:05 of [\d:]+finding peers$/)
    b.s.trouble = null; await b.tick(); expect(b.text()).toContain('about here')
  })
  it('stays between two files, and goes when something else plays', async () => {
    const b = bar(); b.part.start(0, true); b.s.on = false; await b.tick(); expect(b.part.open).toBe(true)
    b.s.on = true; b.s.T = sec(1); await b.tick(); expect(b.go).toHaveBeenCalledOnce()
    b.s.on = false; await b.tick(); await b.tick(ALONG.gap); expect([b.part.open, b.left.mock.calls, b.mark.mock.calls.at(-1)]).toEqual([false, [[0]], [null]])
  })
  it('its buttons are the dock\u2019s', () => {
    const b = bar(); b.part.look()
    for (const k of ['along-play', 'along-back', 'along-on']) b.$(k).click()
    b.part.el.querySelector('select').value = '1.2'; b.part.el.querySelector('select').dispatch('change', {})
    expect([b.env.toggle.mock.calls.length, b.env.skip.mock.calls, b.env.setRate.mock.calls]).toEqual([1, [[-30], [30]], [[1.2]]])
  })
  it('**turn to it** is the reader\u2019s own jump', () => {
    const b = bar({ room: () => 10 }); b.s.T = sec(1) + 3; b.part.look()
    expect(b.text()).toContain('Chapter 2 begins. turn to it')
    b.$('along-act').click(); expect(b.jump).toHaveBeenCalledWith(facts.toc[1][2])
  })
  it('a page that cannot be shown ends the following, and nothing else', async () => {
    const b = bar({ go: () => Promise.reject(new Error('gone')) }); b.part.start(0, true); b.s.T = 200; await b.tick(); await b.tick()
    expect([b.part.open, b.part.led, b.text()]).toEqual([true, false, expect.stringContaining('follow again')])
  })
  it('two hours: a look reads the pairing and little else; the lines are measured again only when they moved', async () => {
    const b = bar(); b.part.start(0, true); const secs = Math.floor(sec(14)) - 1
    for (let T = 1; T < secs; T++) { b.s.T = T; await b.tick() }
    expect([b.env.sound.mock.calls.length <= secs + 1, b.go.mock.calls.length]).toEqual([true, Math.floor((facts.n - 1) / 2000)])
    expect(b.mark.mock.calls.length).toBeLessThan(secs * 0.6)
  })
})
