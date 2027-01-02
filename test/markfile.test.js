import { describe, it, expect } from 'vitest'
import { marksToFile, cleanFileMarks, marksIn, marksPlan, takeMarks, takenWords, FILE_TEXT } from '../js/markfile.js'
import { plan, previewModel, resultModel, marksTaken, exportRows, IO_TEXT } from '../js/libplan.js'
import { createMarkStore } from '../js/markstore.js'
import { putMark, takeAway, clearAll, MARK_LIMITS } from '../js/bookmarks.js'
import { database } from './markkit.js'

const NOW = 1_800_000_000_000
const SEC = NOW / 1000
const FILE = { b: 'b'.repeat(40), i: 2 }
const row = (name, at = SEC - 100, note) => [name.padEnd(8, '0'), 2, 10, 20, at, 'the lamp', ...(note ? [note] : [])]
const entry = (...m) => ({ ...FILE, f: '', ti: 'The Paper Lighthouse', au: 'Ada Vell', m })
async function shop (...rows) {
  const db = database()
  const clock = { t: NOW }
  const s = createMarkStore({ backend: db, now: () => clock.t })
  await s.load()
  for (const r of rows) s.change(FILE, (d, seen) => putMark(d, { id: r[0], kind: r[1], c0: r[2], c1: r[3], quote: r[5], note: r[6] }, r[4] * 1000, seen).doc)
  await s.settled()
  return { s, db, clock, ids: () => (s.read(FILE)?.m ?? []).map(r => r[0].replace(/0+$/, '')) }
}
const planned = (s, ...m) => marksPlan(cleanFileMarks([entry(...m)], NOW), f => s.read(f))

describe('to a file and back', () => {
  it('holds the marks and nothing of what was removed', async () => {
    const { s } = await shop(row('a'), row('b', SEC - 50, 'mine'))
    s.change(FILE, d => takeAway(d, [{ id: row('a')[0], at: SEC - 100 }], NOW).doc)
    const out = marksToFile(s.files())
    expect(out).toHaveLength(1)
    expect([out[0].m.map(r => r[6]), Object.keys(out[0]), marksIn(out)]).toEqual([['mine'], ['b', 'i', 'f', 'ti', 'au', 'm'], 1])
  })
  it('a file is cleaned: no rows, strange things and a book named twice', () => {
    expect(cleanFileMarks('no')).toEqual([])
    expect(cleanFileMarks([null, 5, { b: 'x' }, entry(), entry(row('a')), entry(row('b'))], NOW).map(e => e.m.length)).toEqual([1])
  })
})

describe('what an import would do', () => {
  it('a file opened twice adds nothing, and a mark that is here stays as it is', async () => {
    const { s, ids } = await shop(row('a', SEC - 100, 'mine'))
    const p = planned(s, row('a', SEC - 10, 'theirs'), row('b'))
    expect([p.n, p.books, p.fresh, p.gone]).toEqual([2, 1, 1, 0])
    expect(await takeMarks(s, p.take, { now: () => NOW })).toEqual({ added: 1, left: 0, unsaved: 0 })
    expect([ids().sort(), s.read(FILE).m.find(r => r[6])[6]]).toEqual([['a', 'b'], 'mine'])
    expect(planned(s, row('a', SEC - 10, 'theirs'), row('b')).take).toEqual([])
  })
  it('what was removed here stays away, unless it is asked back; then it stays through another removal list', async () => {
    const { s, ids } = await shop(row('a'), row('b'))
    s.change(FILE, d => takeAway(d, [{ id: row('a')[0], at: SEC - 100 }], NOW).doc)
    const p = planned(s, row('a'), row('b'))
    expect([p.fresh, p.gone]).toEqual([0, 1])
    expect(await takeMarks(s, p.take, { now: () => NOW + 5000 })).toEqual({ added: 0, left: 0, unsaved: 0 })
    expect(ids()).toEqual(['b'])
    expect(await takeMarks(s, p.take, { back: true, now: () => NOW + 5000 })).toEqual({ added: 1, left: 0, unsaved: 0 })
    expect(ids().sort()).toEqual(['a', 'b'])
  })
  it('a book cleared as a whole takes its marks back only when asked', async () => {
    const { s, ids } = await shop(row('a'))
    s.change(FILE, d => clearAll(d, NOW))
    const p = planned(s, row('a'))
    expect([ids(), p.fresh, p.gone]).toEqual([[], 0, 1])
    await takeMarks(s, p.take, { back: true, now: () => NOW + 5000 })
    expect(ids()).toEqual(['a'])
  })
  it('the document it makes here has an id of its own', async () => {
    const { s } = await shop()
    await takeMarks(s, planned(s, row('a')).take, { now: () => NOW })
    expect(s.read(FILE)).toMatchObject({ ti: 'The Paper Lighthouse', own: null })
    expect(s.syncDocs()).toHaveLength(1)
  })
  it('says what found no room and what could not be stored', async () => {
    const { s, db } = await shop()
    const many = Array.from({ length: MARK_LIMITS.marks - 1 }, (_, i) => ['m' + String(i).padStart(7, '0'), 1, 1, 1, SEC - 200, ''])
    expect((await takeMarks(s, planned(s, ...many).take, { now: () => NOW })).added).toBe(999)
    const p = planned(s, row('x'), row('y'))
    expect(await takeMarks(s, p.take, { now: () => NOW })).toEqual({ added: 1, left: 1, unsaved: 0 })
    const two = await shop(); two.db.fail = new Error('full')
    expect(await takeMarks(two.s, planned(two.s, row('x')).take, { now: () => NOW })).toEqual({ added: 1, left: 0, unsaved: 1 })
    expect(db.fail).toBe(null)
    expect(takenWords({ left: 1, unsaved: 2 })).toBe(' 1 mark found no room: Mote keeps a limited number for each book on this device. 2 marks could not be saved: they are here only until you close or reload Mote.')
    expect(takenWords({ left: 0, unsaved: 0 })).toBe('')
  })
})

describe('in the plan and its words', () => {
  const payload = { v: 2, items: [], cols: [] }
  const model = p => previewModel(p, { parts: ['marks'] }, {})
  it('they start off, and the tick makes them the import', async () => {
    const { s } = await shop()
    const file = { ...payload, marks: [entry(row('a'), row('b'))] }
    const off = plan(payload, file, { marksHere: f => s.read(f) })
    expect([off.marks.on, marksTaken(off), model(off).button.label, model(off).lead]).toEqual([false, 0, 'nothing to import', 'Everything else in this file is already here.'])
    expect(model(off).marks).toEqual({ line: 'This file brings 2 marks for 1 book.', add: { label: 'add them to mine', note: 'They join yours. None of yours is replaced.' }, here: null, back: null })
    const on = plan(payload, file, { parts: { marks: true }, marksHere: f => s.read(f) })
    expect([marksTaken(on), model(on).button.label, model(on).lead]).toEqual([2, 'import 2 marks', 'Everything else in this file is already here.'])
    expect(resultModel(on, true, 0, { added: 2, left: 0, unsaved: 0 })).toMatchObject({ line: 'Imported. 2 marks.', note: IO_TEXT.undoNote + ' ' + IO_TEXT.undoMarks })
    expect(resultModel({ ...on, books: [{}] }, true, 0, { added: 1, left: 0, unsaved: 0 })).toMatchObject({ line: 'Imported. 1 place in a book · 1 mark.', note: IO_TEXT.undoNote + ' ' + IO_TEXT.undoBoth })
  })
  it('a file without marks says nothing of them; one whose marks are all here says so', async () => {
    const { s } = await shop(row('a'))
    expect(model(plan(payload, payload)).marks).toBe(null)
    expect(model(plan(payload, { ...payload, marks: [entry(row('a'))] }, { marksHere: f => s.read(f) })).marks).toEqual({ line: 'This file brings 1 mark for 1 book.', add: null, here: null, back: null })
    expect(model(plan(payload, { ...payload, items: [{ h: 'c'.repeat(40), u: 1 }], marks: [entry(row('a'))] }, { marksHere: f => s.read(f) })).marks.here).toBe(FILE_TEXT.here)
  })
  it('removed ones are counted once, and asked about', async () => {
    const { s } = await shop(row('a'))
    s.change(FILE, d => takeAway(d, [{ id: row('a')[0], at: SEC - 100 }], NOW).doc)
    const file = { ...payload, marks: [entry(row('a'))] }
    const p = parts => plan(payload, file, { parts, marksHere: f => s.read(f) })
    expect(model(p({ marks: true })).marks.back).toEqual({ line: '1 of these was removed here since.', label: 'bring them back' })
    expect([marksTaken(p({ marks: true })), marksTaken(p({ marks: true, back: true })), marksTaken(p({ back: true }))]).toEqual([0, 1, 0])
    expect(FILE_TEXT.gone(3)).toBe('3 of these were removed here since.')
  })
  it('the export has a row only where there are some', () => {
    const m = { torrents: { n: 0 }, progress: { n: 0 }, edits: { n: 0 }, art: { n: 0 }, plugins: { n: 0 }, settings: { n: 0 } }
    expect(exportRows(m).some(r => r.id === 'marks')).toBe(false)
    expect(exportRows({ ...m, marks: { n: 22, bytes: 900 } }).find(r => r.id === 'marks')).toMatchObject({ label: 'bookmarks, highlights and notes', count: '22', hint: 'Your notes are your own words. Leave this out when the file is for someone else.' })
  })
})
