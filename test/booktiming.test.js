// A book's own timing: what is read of it, for which recordings it counts, and what Mote then says.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { openEpub } from '../js/epub.js'
import { countBook } from '../js/bookplace.js'
import { clock, readTiming } from '../js/booktiming.js'
import { TIMING, timingOf } from '../js/timingfit.js'
import { createPair, listenAt, readAt, reckon } from '../js/bookspan.js'
import { alongStep, mayTurn, ALONG_TEXT } from '../js/alongwords.js'
import { listenWords, readWords, standLine } from '../js/pairwords.js'
import { reader, spokenEpub } from './bookkit.js'
import { seeded, soundOf } from './pairbooks.js'

const EN = ['en', 'en']
const WORDS = 'the lamp at the long gate was lit again by nobody and the salt road went quiet under it'.split(' ')
const story = (r, chapters, sentences) => Array.from({ length: chapters }, () => Array.from({ length: Math.round(sentences * (0.6 + 0.8 * r.next())) }, () => 'She said ' + Array.from({ length: 4 + Math.floor(r.next() * 18) }, () => WORDS[Math.floor(r.next() * WORDS.length)]).join(' ') + '.'))
const digest = async b => createHash('sha256').update(b).digest()
async function open (o) {
  const made = spokenEpub(o); const { read, size } = reader(made.bytes)
  const book = await openEpub(read, size); const list = await book.contents()
  const facts = await countBook(book, { ...list, digest })
  return { ...made, book, facts, timing: await readTiming(book, facts) }
}
const r = seeded(3); const TEXT = story(r, 10, 60)
const noise = TEXT.map(c => c.map(() => Math.exp(0.15 * r.wave())))
const secs = (c, s, text) => text.length / 13.9 * noise[c][s]
const plain = await open({ chapters: TEXT, secs })
const named = lens => soundOf(lens.map((x, i) => ['Chapter ' + (i + 1), x]))
const v = named(plain.lens)
const pair = (timing, o = {}) => createPair({ facts: plain.facts, v, lang: EN, timing, ...o })
const begin = plain.lens.map((_, i) => plain.lens.slice(0, i).reduce((a, b) => a + b, 0))
// where a sentence stands in the book
const spot = (c, s) => { const at = plain.timing.rows; let n = 0; for (let i = 0; i < c; i++) n += TEXT[i].length; return at[(n + s) * 6] }

describe('reading it', () => {
  it('every sentence: its characters, its file and its time', () => {
    const { timing } = plain
    expect([timing.rows.length / 6, timing.files.length, timing.f]).toEqual([TEXT.flat().length, 10, plain.facts.f])
    expect([...timing.rows.slice(6, 12)]).toEqual([spot(0, 1), spot(0, 1) + TEXT[0][1].length, 0, Math.round(plain.at[0][1][0] * 100), Math.round(plain.at[0][1][1] * 100), 1])
    expect(timingOf(structuredClone(timing), plain.facts)).toEqual(timing)
  })
  it('a book that says nothing of it costs nothing', async () => {
    const { bytes } = spokenEpub({ chapters: [['One.']] }); const { read, size } = reader(bytes); const b = await openEpub(read, size)
    expect(b.timings).toEqual(['OEBPS/c0.smil'])
    expect(await readTiming({ ...b, timings: [] }, { s: [1] }, { now: () => 7 })).toMatchObject({ at: 7, files: [], rows: new Int32Array(0) })
  })
  it('times as they are written', () => {
    expect(['0:01:02.5', '1:02.5', '62.5s', '62.5', '200ms', '1.5min', '1h', 'npt=62.5s'].map(clock)).toEqual([62.5, 62.5, 62.5, 62.5, 0.2, 90, 3600, 62.5])
    for (const x of ['', null, '-4s', '1e9', 'abc', '1:2:3:4', '9999999h', '1'.repeat(99), '5:00s', '0x10', 'Infinity', 'NaN']) expect(clock(x)).toBe(null)
  })
  it('what is no sentence is not called one: a paragraph, and more than that', async () => {
    const long = 'word '.repeat(200) + '.'
    const b = await open({ chapters: [['One is here. Two is here.', 'Only one is here.', long, 'word '.repeat(1500)]], tag: 'p' })
    expect([...b.timing.rows].filter((_, i) => i % 6 === 5)).toEqual([2, 1, 2, 0])
    const s = await open({ chapters: [['She met Mr. Finch. He left.', long]] })
    expect([...s.timing.rows].filter((_, i) => i % 6 === 5)).toEqual([1, 0])
  })
  it('the sound it names is never looked for: an address, a way out of the book and a file that is not there are no more than names', async () => {
    const asked = []
    const spy = async sound => {
      const { bytes } = spokenEpub({ chapters: TEXT.slice(0, 2), secs, sound }); const { read, size } = reader(bytes)
      const b = await openEpub(read, size); const facts = await countBook(b, { ...await b.contents(), digest })
      return readTiming(new Proxy(b, { get: (t, k) => ['bytes', 'head', 'text'].includes(k) ? (name, ...of) => { asked.push(name); return t[k](name, ...of) } : t[k] }), facts)
    }
    for (const bad of [() => 'https://sound.example/a.mp3', () => '//sound.example/a.mp3', () => '../../../../a.mp3', () => 'file:///c:/a.mp3', () => '']) expect((await spy(bad)).files).toEqual([])
    expect((await spy(c => `gone/${c}.mp3`)).files).toHaveLength(2)
    expect(asked.every(x => /^OEBPS\/c\d\.(?:smil|xhtml)$/.test(x))).toBe(true)
  })
  it('a text outside the book, an id that is not there, a file that is no list: left out', async () => {
    const some = (c, pars) => c === 0 ? '<smil><body>' + pars.slice(0, -2).join('') + pars.at(-2).replace('c0.xhtml', '../../x.xhtml') + pars.at(-1).replace(/#s\d+/, '#nobody') + '</body></smil>' : c === 1 ? 'no list at all <<<' : null
    const b = await open({ chapters: TEXT.slice(0, 3), secs, smil: some })
    expect(b.timing.rows.length / 6).toBe(TEXT[0].length - 2 + TEXT[2].length)
  })
  it('one entry that lies costs itself; where many do, nothing is believed', async () => {
    const lie = n => (c, s, a, b) => s % n === 3 ? [(a + 40) + 's', (b + 40) + 's'] : [a + 's', b + 's']
    const few = await open({ chapters: TEXT, secs, par: (c, s, a, b) => c === 2 && s === 9 ? ['900s', '1100s'] : [a + 's', b + 's'] })
    expect(few.timing.rows.length / 6).toBe(TEXT.flat().length - 1)
    expect(few.timing.files[2]).toBe(1100) // and its file is no longer as long as the recording's
    expect(pair(few.timing).timed).toBe(null)
    expect((await open({ chapters: TEXT, secs, par: lie(9) })).timing.rows.length / 6).toBeGreaterThan(TEXT.flat().length * 0.8)
    expect((await open({ chapters: TEXT, secs, par: (c, s, a) => [(5000 - a) + 's', (5000 - a + 2) + 's'] })).timing.files).toEqual([])
  })
  it('a record that was changed, or is another book\u2019s, is none', () => {
    const { timing, facts } = plain; const bad = f => { const x = structuredClone(timing); f(x); return timingOf(x, facts) }
    for (const f of [x => { x.v = 2 }, x => { x.f = 'e'.repeat(32) }, x => { x.n++ }, x => { x.rows[6] = -1 }, x => { x.rows[7] = facts.n + 9 }, x => { x.rows[8] = 99 }, x => { x.rows[9] = 1e9 }, x => { x.rows = [...x.rows] }, x => { x.rows = x.rows.slice(1) }, x => { x.files = [] }, x => { x.files[0] = NaN }, x => { x.files[0] = 1 }]) expect(bad(f)).toBe(null)
    expect([timingOf(null, facts), timingOf(timing, null)]).toEqual([null, null])
  })
})

describe('for which recordings it counts', () => {
  it('as long in total and in each file: every sentence is known', () => {
    const p = pair(plain.timing); expect([p.state, p.timed.kind]).toEqual(['go', 1])
    for (const [c, s] of [[0, 0], [3, 7], [9, 20]]) {
      const at = reckon(p, { c: spot(c, s) + 4 })
      expect(at).toMatchObject({ degree: 'about', exact: 'sentence', c0: spot(c, s), t0: expect.closeTo(begin[c] + plain.at[c][s][0], 1) })
      expect(readAt(p, at.T)).toMatchObject({ exact: 'sentence', from: spot(c, s), to: spot(c, s) + TEXT[c][s].length, until: expect.closeTo(begin[c] + plain.at[c][s][1], 1) })
    }
  })
  it('as long in total and not by chapter: another reading, and it is as if the book said nothing', () => {
    const other = plain.lens.map((x, i) => x + (i % 2 ? -6 : 6)); const o = { v: named(other) }
    expect(other.reduce((a, b) => a + b, 0)).toBeCloseTo(plain.lens.reduce((a, b) => a + b, 0), 6)
    const p = pair(plain.timing, o); const q = pair(null, o)
    expect([p.timed, reckon(p, { c: spot(4, 9) })]).toEqual([null, reckon(q, { c: spot(4, 9) })])
  })
  it('every chapter within two seconds an hour: one that is not ends it, however many are', () => {
    const off = (s, by = () => 0) => pair(plain.timing, { v: named(plain.lens.map((x, i) => i === 4 ? x + s : x + by(i))) }).timed != null
    expect([off(0.9), off(-0.9), off(1.1), off(30)]).toEqual([true, true, false, false])
    expect(off(0.5, () => 0.5)).toBe(true) // each is near: the total does not count
  })
  it('credits in files of their own, and a bonus: the total need not agree', () => {
    const more = soundOf([['Opening Credits', 34], ...plain.lens.map((x, i) => ['Chapter ' + (i + 1), x]), ['End Credits', 51], ['Interview with the author', 900]])
    const p = pair(plain.timing, { v: more })
    expect(reckon(p, { c: spot(3, 7) + 1 })).toMatchObject({ exact: 'sentence', t0: expect.closeTo(34 + begin[3] + plain.at[3][7][0], 1) })
    expect(readAt(p, 10).exact).toBe(undefined)
    expect(pair(plain.timing, { v: named(plain.lens.map((x, i) => i ? x : x + 20)) }).timed).toBe(null) // spoken inside the first chapter: every sentence of it is off
  })
  it('four chapters that agree, not three', async () => {
    const of = async n => { const b = await open({ chapters: TEXT.slice(0, n), secs }); return createPair({ facts: b.facts, v: named(b.lens), lang: EN, row: [1, 1], timing: b.timing }).timed != null }
    expect([await of(3), await of(4)]).toEqual([false, true])
  })
  it('files that hold several chapters, chapters marked in one file, and one sound file in the book', async () => {
    const sum = (i, k) => plain.lens.slice(i, k).reduce((a, b) => a + b, 0)
    const two = soundOf([0, 2, 4, 6, 8].map(i => [`Chapters ${i + 1}-${i + 2}`, sum(i, i + 2)]))
    const marks = soundOf([['All', sum(0, 10)]], { marks: begin.map((t, i) => [0, t, 'Chapter ' + (i + 1)]) })
    const one = await open({ chapters: TEXT, secs, one: true }); expect(one.timing.files).toHaveLength(1)
    const c = spot(5, 8) + 2; const T = begin[5] + plain.at[5][8][0]
    for (const t of [plain.timing, one.timing]) for (const x of [two, marks, v]) expect(reckon(pair(t, { v: x, row: [1, 1] }), { c })).toMatchObject({ exact: 'sentence', t0: expect.closeTo(T, 1) })
    expect(pair(one.timing, { v: named(plain.lens.map((x, i) => x + (i % 2 ? -6 : 6))) }).timed).toBe(null)
  })
  describe('in one piece the lengths are too little', () => {
    const total = plain.lens.reduce((a, b) => a + b, 0); const v = soundOf([['', total]], { narrator: 'Ada Finch' })
    const show = (c, s, off = 0, n = c) => ['place00' + n, spot(c, s), 0, begin[c] + plain.at[c][s][0] + off, n]
    const timed = (shown, x = v) => pair(plain.timing, { v: x, shown }).timed != null
    it('the same total says nothing: no sentence is named', () => {
      const p = pair(plain.timing, { v }); expect([p.state, p.reason, p.timed]).toEqual(['apart', 'one-piece', null])
      expect(pair(plain.timing, { v: soundOf([['', total + 1]]) }).timed).toBe(null)
    })
    it('two places the reader showed, apart from each other and from the ends, bear it out', () => {
      expect(timed([show(2, 10), show(6, 10, 1.5)])).toBe(true)
      expect(timed([show(2, 10)])).toBe(false)
      expect(timed([show(4, 10, 0, 1), show(4, 40, 0, 2)])).toBe(false) // close together
      expect(timed([show(0, 2), show(9, 30)])).toBe(false) // at the ends, where two readings of one length agree
      expect(timed([show(2, 10), show(6, 10, 9)])).toBe(false)
      expect(timed([show(2, 10), show(6, 10), show(7, 10, 9)])).toBe(false) // all of them
      expect(timed([show(2, 10, 10), show(6, 10, 10)], soundOf([['', total + 10]]))).toBe(false) // an opening of ten seconds
    })
  })
  it('never over what the lengths rule out, two languages, or the reader\u2019s word', () => {
    expect(pair(plain.timing, { lang: ['de', 'en'] })).toMatchObject({ state: 'apart', reason: 'language', timed: null })
    expect(pair(plain.timing, { row: [0, 1] })).toMatchObject({ state: 'apart', reason: 'by-hand', timed: null })
    expect(pair(plain.timing, { row: [2, 1] }).timed).toBe(null)
    // a book that is far too long for its recording, whatever its timing says
    const rows = plain.timing.rows.map((x, i) => i % 6 === 3 || i % 6 === 4 ? Math.round(x / 4) : x); const short = { ...plain.timing, rows, files: plain.timing.files.map(x => x / 4) }
    const p = pair(short, { v: named(plain.lens.map(x => x / 4)) }); expect([p.state, p.timed]).toEqual(['apart', null])
    expect(pair(short, { v: named(plain.lens.map(x => x / 4)), row: [1, 1] }).timed).toBe(null)
  })
  it('a list as long as the recording that has the words elsewhere is a lie', () => {
    // the first half of the book is said to take a twentieth of the time
    const { rows, files } = plain.timing; const all = []; const n = rows.length / 6; const total = files.reduce((a, b) => a + b, 0)
    for (let i = 0; i < n; i++) { const f = x => x < 0.5 ? x / 10 : 0.05 + (x - 0.5) * 1.9; all.push(rows[i * 6], rows[i * 6 + 1], 0, Math.round(f(i / n) * total * 100), Math.round(f((i + 1) / n) * total * 100), 1) }
    expect(pair({ ...plain.timing, files: [total], rows: Int32Array.from(all) }, { v: soundOf([['', total]]) })).toMatchObject({ state: 'apart', reason: 'one-piece', timed: null })
  })
  it('places the reader showed speak against it when they agree, and one slip does not', () => {
    const show = (c, s, off, n) => ['place00' + n, spot(c, s), c, plain.at[c][s][0] + off, n]
    expect(pair(plain.timing, { shown: [show(3, 30, 70, 1)] }).timed).not.toBe(null)
    expect(pair(plain.timing, { shown: [show(3, 30, 70, 1), show(6, 30, 70, 2)] }).timed).toBe(null)
  })
  it('beside what it speaks of: a part that is not read aloud, and words it leaves out', async () => {
    const more = [...TEXT.slice(0, 5), ['She wrote ' + 'a list of names '.repeat(400)], ...TEXT.slice(5)]
    const quiet = (c, pars) => '<smil>' + (c === 5 ? '' : (c === 7 ? [...pars.slice(0, 10), ...pars.slice(30)] : pars).join('')) + '</smil>'
    const b = await open({ chapters: more, smil: quiet }); const sound = b.lens.filter((_, i) => i !== 5)
    const p = createPair({ facts: b.facts, v: soundOf(sound.map((x, i) => ['Chapter ' + (i < 5 ? i + 1 : i + 2), x])), lang: EN, timing: b.timing })
    expect(p.timed).not.toBe(null)
    expect(reckon(p, { c: b.facts.toc[5][2] + 3000 })).toMatchObject({ degree: 'beside', lost: false })
    const from = sound.slice(0, 6).reduce((x, y) => x + y, 0); const T = from + b.at[7][20][0]; const at = reckon(p, { T })
    expect([at.degree, at.exact, at.lo.by, at.hi.by]).toEqual(['about', undefined, 'timing', 'timing'])
    expect(at.T - at.lo.T).toBeLessThan(at.hi.T - at.lo.T); expect(Math.abs(at.T - T)).toBeLessThan(1)
  })
})

describe('what is said and done', () => {
  const p = pair(plain.timing)
  it('the book\u2019s page, the card and the arrival', () => {
    expect(standLine(p)).toMatchObject({ tone: 'go', text: 'Read and listen go together here, sentence by sentence: the book itself says which words are spoken when.' })
    const c = spot(3, 7) + 5; const to = listenAt(p, c, c + 900)
    expect(to).toMatchObject({ from: spot(3, 8), to: spot(3, 8) + TEXT[3][8].length }) // the first that begins on the page
    expect(listenAt(p, c, c + 3).from).toBe(spot(3, 7))
    expect(listenWords(p, to)).toMatchObject({ label: 'at the same sentence', title: 'Listen from the marked sentence', text: expect.stringMatching(/^This book says itself which words are spoken when\. The recording starts at \d:\d\d in chapter 4\.$/), go: 'listen' })
    expect(readWords(p, readAt(p, to.T), to.T)).toEqual({ label: '', title: 'You were listening here.', text: '' })
    expect(mayTurn(to, 1)).toBe(true)
  })
  it('the text follows, sentence by sentence, and a page turns when the words are past it', () => {
    const T = begin[3] + plain.at[3][7][0] + 0.2; const at = readAt(p, T)
    const w = alongStep({ p, T, page: { c: at.from - 50, end: at.to + 50 }, room: 900, led: true })
    expect(w).toMatchObject({ label: 'at the same sentence', text: ALONG_TEXT.follows, turn: false, span: { from: at.from, to: at.to, exact: 'sentence' }, until: at.until })
    expect(alongStep({ p, T, page: { c: 0, end: at.from - 1 }, room: 900, led: true }).turn).toBe(true)
    let back = 0; let none = 0; let last = -1
    for (let t = 0; t < p.total - 0.1; t += 0.7) { const x = readAt(p, t); if (x.exact !== 'sentence') none++; if (x.from < last) back++; last = x.from }
    expect([back, none]).toEqual([0, 0])
  })
  it('a timing by the paragraph says so', async () => {
    const two = TEXT.map(c => c.flatMap((s, i) => i % 2 ? [] : [s + ' ' + (c[i + 1] ?? 'And so on it went.')]))
    const b = await open({ chapters: two, tag: 'p' }); const q = createPair({ facts: b.facts, v: named(b.lens), lang: EN, timing: b.timing })
    expect([q.timed.kind, standLine(q).text]).toEqual([2, expect.stringContaining('paragraph by paragraph')])
    const to = listenAt(q, b.timing.rows[60] + 3, b.timing.rows[60] + 900)
    expect(listenWords(q, to)).toMatchObject({ label: 'in this paragraph', text: expect.stringMatching(/^This book says itself .* tinted paragraph/) })
  })
})

describe('a huge one', () => {
  const list = n => ({ chapters: Array.from({ length: 8 }, () => Array.from({ length: n / 8 }, () => 'She went on.')), secs: () => 1 })
  const time = async f => { const t = performance.now(); await f(); return performance.now() - t }
  const best = async f => Math.min(await time(f), await time(f), await time(f))
  // a book of `n` timing files that hold `body`; size: what the directory says of them
  const lists = (n, body, size = body.length) => { const read = []; return { read, timings: Array.from({ length: n }, (_, i) => 'o' + i), size: () => size, find: () => ({ name: 'a', hash: 'x' }), text: async name => { if (name === 'a') return '<html><body><p id="x">One.</p></body></html>'; read.push(name); return body }, spine: [{ name: 'a', type: 'application/xhtml+xml', there: true }] } }
  const looked = async b => { const r = await readTiming(b, { s: [4], n: 4, f: 'f'.repeat(32) }); return [r.rows.length, b.read.length] }
  it('no more than 100,000 entries are read', async () => {
    const b = lists(30, '<smil>' + '<par><text src="a#x"/><audio src="s.mp3" clipBegin="1s" clipEnd="2s"/></par>'.repeat(9000) + '</smil>')
    b.size = () => 1000; await looked(b)
    expect(b.read.length).toBe(Math.ceil(TIMING.entries / 9000))
  }, 60000)
  it('files too large, too many, or too large together: none is read', async () => {
    for (const b of [lists(3, '<a/>', TIMING.input + 1), lists(TIMING.lists + 1, '<a/>'), lists(9, '<a/>', TIMING.input)]) expect(await looked(b)).toEqual([0, 0])
  })
  it('one made of marks ends it all, before it is parsed', async () => {
    for (const x of ['<', ' =', 'a b ', '</', '\n<']) {
      const b = lists(8, '<smil ' + x.repeat(TIMING.marks + 9)); // the next is not read
      expect(await looked(b)).toEqual([0, 1])
    }
  })
  it('a book that was looked through for nothing is known as such', async () => {
    const r = await readTiming(lists(3, '<'.repeat(500000)), plain.facts); expect(timingOf(structuredClone(r), plain.facts)).toEqual(r)
    expect([pair(r).timed, timingOf({ ...r, files: [3] }, plain.facts), timingOf(r, { ...plain.facts, f: 'e'.repeat(32) })]).toEqual([null, null, null])
    await expect(readTiming({ ...lists(1, ''), text: async () => { throw Object.assign(new Error('gone'), { code: 'incomplete' }) } }, plain.facts)).rejects.toThrow('gone')
    expect((await readTiming({ ...lists(1, ''), text: async () => { throw Object.assign(new Error('bad'), { code: 'damaged' }) } }, plain.facts)).files).toEqual([])
  })
  it('reading and fitting grow with the length and not faster', async () => {
    const make = async n => { const b = await open(list(n)); return { read: () => readTiming(b.book, b.facts), fit: () => createPair({ facts: b.facts, v: named(b.lens), lang: EN, timing: b.timing }), timing: b.timing } }
    const [a, b] = [await make(4000), await make(16000)]
    expect([b.timing.rows.length, b.fit().timed?.n]).toEqual([16000 * 6, 16000])
    expect(await best(b.read)).toBeLessThan(40 + 12 * await best(a.read)) // four times as much; its square would be sixteen
    expect(await best(b.fit)).toBeLessThan(40 + 12 * await best(a.fit))
    const looks = x => { const p = x.fit(); return () => { for (let i = 0; i < 20000; i++) readAt(p, i % p.total) } } // one look is a search, not a walk
    expect(await best(looks(b))).toBeLessThan(40 + 3 * await best(looks(a)))
  }, 120000)
})
