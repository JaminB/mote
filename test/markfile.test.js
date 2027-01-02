import { describe, it, expect } from 'vitest'
import { marksToFile, cleanFileMarks, marksIn, marksPlan, takeMarks, takenWords, FILE_TEXT } from '../js/markfile.js'
import { plan, previewModel, resultModel, marksTaken, exportRows, exportShown, exportParts, backupNotes, undoneText, EXPORT_DEFAULTS, IO_TEXT } from '../js/libplan.js'
import { measure, pack, select, choosePlugins } from '../js/libfile.js'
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
    expect(cleanFileMarks([null, 5, { b: 'x' }, entry(), entry(row('a')), entry(row('b'))], NOW).map(e => e.m.length)).toEqual([2])
  })
})

describe('a book with more marks than one document holds', () => {
  // three devices, each with its own document, joined when they are read
  async function devices (k, n, note) {
    const s = createMarkStore({ backend: database(), now: () => NOW }); await s.load()
    s.applyRemote(Array.from({ length: k }, (_, j) => ({ h: '_bm' + 'abcdefghijk' + 'lmnop'[j], u: NOW, k: 1, ...FILE, f: '', ti: 'T', au: '', m: Array.from({ length: n }, (_, i) => ['d' + j + String(i).padStart(6, '0'), 2, i * 10, i * 10 + 5, SEC - 5000 + i, 'ж'.repeat(100), ...(note ? [note] : [])]) })))
    await s.settled()
    return s
  }
  const ids = m => m.map(r => r[0]).sort()
  for (const [name, k, n, note] of [['long Cyrillic notes', 3, 72, 'ж'.repeat(700)], ['many marks', 4, 280, '']]) {
    it(name + ': all are in the file, in entries that fit, and all are read again', async () => {
      const s = await devices(k, n, note); const all = s.read(FILE).m; const out = marksToFile(s.files())
      expect([all.length, marksIn(out), out.length > 1]).toEqual([k * n, k * n, true])
      for (const e of out) expect([e.m.length <= MARK_LIMITS.marks, JSON.stringify(e).length < MARK_LIMITS.doc]).toEqual([true, true])
      const dropped = {}
      // and a file with one entry that is too large is read as well
      for (const file of [out, [{ ...FILE, f: '', ti: 'T', au: '', m: all }]]) {
        const back = cleanFileMarks(JSON.parse(JSON.stringify(file)), NOW, dropped)
        expect([back.length, ids(back[0].m), dropped]).toEqual([1, ids(all), {}])
      }
      // one browser's document holds only so many: the rest is counted, and said
      const { s: other } = await shop(); const p = marksPlan(cleanFileMarks(out, NOW), f => other.read(f))
      const r = await takeMarks(other, p.take, { now: () => NOW })
      expect([p.books, p.fresh, r.added + r.left, r.added === other.read(FILE).m.length, r.left > 0, r.unsaved]).toEqual([1, k * n, k * n, true, true, 0])
      expect(takenWords(r)).toContain('found no room')
    })
  }
  it('what cannot be used is counted: a broken row, a row that is too large, a book nobody can name', () => {
    const dropped = {}
    const got = cleanFileMarks([entry(row('a'), ['bad', 2], null, [...row('b').slice(0, 5), 'x', 'y', 'z'.repeat(300000)]), entry(row('a', SEC - 5, 'newer')), { b: 'x', m: [row('c')] }], NOW, dropped)
    expect([got.map(e => e.m.map(r => r[6])), dropped]).toEqual([[['newer']], { marks: 4 }])
    expect(previewModel(plan({ items: [], cols: [] }, { items: [], cols: [], marks: got }), { parts: ['marks'], dropped }, {}).left).toBe('Left out: 4 marks that were not usable.')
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
  it('undo says what of the import stays', () => {
    expect([undoneText(0), undoneText(0, { marks: 2 }), undoneText(2, { books: 1 }), undoneText(0, { books: 1, marks: 1 })]).toEqual(['Undone. The library is as it was.', 'Undone. The library is as it was. The marks in books stay.', 'Undone, except 2 torrents that changed since the import. The places in books stay.', 'Undone. The library is as it was. The places and marks in books stay.'])
  })
  describe('nothing is in the file that is not shown with a tick', () => {
    const strange = entry(['zzzzzzzz', 7, 1, 1, SEC - 9, 'of a later version'])
    const lists = [{ h: '_plaaaaaaaaaaaa', u: 1, n: 'evening', i: [] }]
    const plugin = { id: 'a.b', rec: { id: 'a.b', name: 'x', version: '1', sha256: '0'.repeat(64), bytes: 1, zip: new Uint8Array([1]), enabled: true, settings: {}, manifest: {} } }
    const full = { v: 2, items: [], cols: [{ n: 'shelf' }], lists, books: [{ b: FILE.b, i: 2, pos: [1, 2, 3] }], marks: [entry(row('a', SEC, 'my own words'))] }
    const read = async (snap, plugins, parts = EXPORT_DEFAULTS) => {
      const rows = exportShown(exportRows(await measure(snap, plugins)))
      const on = exportParts(rows, parts)
      const file = JSON.parse(await new Response(new Blob([await pack(select(snap, on), await choosePlugins(plugins, on))]).stream().pipeThrough(new DecompressionStream('gzip'))).text())
      return { rows: rows.map(r => r.id), file }
    }
    it('an empty library with a plugin shows a row for every part it holds, and a tick taken off takes it out', async () => {
      const a = await read(full, [plugin])
      expect(a.rows).toEqual(['progress', 'edits', 'marks', 'plugins', 'settings'])
      expect([a.file.books.length, a.file.cols.length, a.file.lists.length, a.file.marks.length, a.file.plugins.length]).toEqual([1, 1, 1, 1, 1])
      const none = Object.fromEntries(Object.keys(EXPORT_DEFAULTS).map(k => [k, false]))
      const b = await read(full, [plugin], none)
      expect([b.file.books, b.file.cols, b.file.lists, b.file.marks, b.file.plugins]).toEqual([undefined, [], undefined, undefined, undefined])
    })
    it('marks alone have their row, those of a later version too; a collection alone counts as an edit', async () => {
      const empty = { v: 2, items: [], cols: [] }
      expect((await read({ ...empty, marks: full.marks }, [])).rows).toEqual(['marks'])
      expect((await read({ ...empty, marks: [strange] }, [])).rows).toEqual(['marks'])
      expect((await read({ ...empty, cols: full.cols }, [])).rows).toEqual(['edits'])
      expect((await read(empty, [])).rows).toEqual([])
      expect((await read({ ...full, items: [{ h: 'c'.repeat(40), u: 1 }] }, [])).rows).toEqual(['torrents', 'progress', 'edits', 'marks', 'art', 'plugins', 'settings'])
    })
    it('a part without a row is not in the file, whatever the ticks say', () => {
      expect(exportParts([], EXPORT_DEFAULTS)).toEqual({ progress: false, edits: false, marks: false, art: false, plugins: false, settings: false, keys: false })
    })
  })
  it('the copy before a replace says that it holds the marks', () => {
    expect([backupNotes([]), backupNotes([], true)]).toEqual([[], [IO_TEXT.backupMarks]])
  })
  it('the export has a row only where there are some', () => {
    const m = { torrents: { n: 0 }, progress: { n: 0 }, edits: { n: 0 }, art: { n: 0 }, plugins: { n: 0 }, settings: { n: 0 } }
    expect(exportRows(m).some(r => r.id === 'marks')).toBe(false)
    expect(exportRows({ ...m, marks: { n: 22, bytes: 900 } }).find(r => r.id === 'marks')).toMatchObject({ label: 'bookmarks, highlights and notes', count: '22', hint: 'Your notes are your own words. Leave this out when the file is for someone else.' })
  })
})
