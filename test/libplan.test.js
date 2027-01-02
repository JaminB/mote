import { describe, it, expect } from 'vitest'
import './intl.js'
import { mergeEntry, whatDiffers, plan, batchOf, touchedHashes, undoOf, undoBatch, kindCounts, kindsLine, fits, previewModel, resultModel, undoneText, pluginRows, zipCheck, entryCheck, askWords, ASK_WORDS, EXPORT_DEFAULTS, exportRows, exportTick, backupNotes, saveLabel, hasPictures, IO_TEXT, TRACKER_CAP } from '../js/libplan.js'
import { PERMISSIONS } from '../js/plugin-manifest.js'

const H = n => String(n).padStart(40, '0')
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ'
const files = n => Array.from({ length: n }, (_, i) => ({ p: 'f' + i + '.mkv', l: 10 }))
const ent = (h, o = {}) => ({ h: H(h), n: 'T' + h, added: 100, opened: 100, u: 1, files: files(3), ...o })
const pay = items => ({ v: 2, items, cols: [] })

describe('mergeEntry', () => {
  it('chooses the base by u, a tie keeps local, and never returns u', () => {
    const local = ent(1, { n: 'local', u: 5, mine: 1 })
    const inc = ent(1, { n: 'file', u: 9, theirs: 2 })
    const before = JSON.stringify([local, inc])
    const m = mergeEntry(local, inc)
    expect(m.n).toBe('file'); expect(m.mine).toBe(1); expect(m.theirs).toBe(2); expect(m).not.toHaveProperty('u')
    expect(mergeEntry(local, { ...inc, u: 5 }).n).toBe('local')
    expect(JSON.stringify([local, inc])).toBe(before)
  })

  it('takes the earliest added and latest opened, unions trackers with a cap', () => {
    const m = mergeEntry(ent(1, { added: 50, opened: 10, tr: ['a', 'b'] }), ent(1, { u: 2, added: 0, opened: 90, tr: ['b', 'c'] }))
    expect([m.added, m.opened]).toEqual([50, 90])
    expect(m.tr).toEqual(['b', 'c', 'a'])
    const many = mergeEntry(ent(1, { tr: Array.from({ length: 40 }, (_, i) => 'x' + i) }), ent(1, { u: 2, tr: Array.from({ length: 40 }, (_, i) => 'y' + i) }))
    expect(many.tr).toHaveLength(TRACKER_CAP)
    expect(mergeEntry(ent(1, { added: undefined }), ent(1, { added: undefined })).added).toBeUndefined()
  })

  it('takes files from the side that has them and combines learned tags', () => {
    expect(mergeEntry(ent(1, { files: undefined }), ent(1)).files).toHaveLength(3)
    expect(mergeEntry(ent(1, { u: 3 }), ent(1, { files: undefined })).files).toHaveLength(3)
    expect(mergeEntry(ent(1, { files: undefined }), ent(1, { files: undefined }))).not.toHaveProperty('files')
    const a = ent(1, { u: 1, files: [{ p: 'a', l: 1, x: { title: 'old', dur: 5 } }, { p: 'b', l: 1 }] })
    const b = ent(1, { u: 2, files: [{ p: 'a', l: 1, x: { title: 'new' } }, { p: 'b', l: 1 }] })
    expect(mergeEntry(a, b).files).toEqual([{ p: 'a', l: 1, x: { dur: 5, title: 'new' } }, { p: 'b', l: 1 }])
    expect(mergeEntry(a, ent(1, { u: 2, files: files(5) })).files).toHaveLength(5) // different lengths: the base's
  })

  it('keeps the newest watch mark and resume point, and drops a resume point a mark finished', () => {
    const a = ent(1, { u: 1, w: { 0: 10, 1: 50 }, pos: { 2: [5, 100, 30], 3: [1, 100, 5] } })
    const b = ent(1, { u: 2, w: { 0: 20, 3: 4 }, pos: { 2: [9, 100, 20], 1: [1, 100, 60] } })
    const m = mergeEntry(a, b)
    expect(m.w).toEqual({ 0: 20, 1: 50, 3: 4 })
    expect(m.pos).toEqual({ 2: [5, 100, 30], 3: [1, 100, 5], 1: [1, 100, 60] })
    const done = mergeEntry(ent(1, { w: { 0: 40 } }), ent(1, { u: 2, pos: { 0: [5, 100, 40] } }))
    expect(done.pos).toBeUndefined()
    expect(done.w).toEqual({ 0: 40 })
  })

  it('merges edits and plugin notes per key, the base first', () => {
    const m = mergeEntry(ent(1, { u: 1, ov: { 0: { type: 'movie', title: 'L' }, 1: { type: 'extra' } }, pa: { 'a.b': { x: 1 }, 'c.d': { y: 1 } } }), ent(1, { u: 2, ov: { 0: { type: 'movie', title: 'F' } }, pa: { 'a.b': { x: 2 } } }))
    expect(m.ov).toEqual({ 0: { type: 'movie', title: 'F' }, 1: { type: 'extra' } })
    expect(m.pa).toEqual({ 'a.b': { x: 2 }, 'c.d': { y: 1 } })
    // a source chosen on one side only is kept like any other edit
    expect(mergeEntry(ent(1, { u: 1, ov: { 0: { use: 'looked' } } }), ent(1, { u: 2, ov: { 1: { type: 'extra' } } })).ov).toEqual({ 0: { use: 'looked' }, 1: { type: 'extra' } })
    // the same file: the newer identify whole, the choice kept from the other side when it has none
    expect(mergeEntry(ent(1, { u: 1, ov: { 0: { use: 'looked' } } }), ent(1, { u: 2, ov: { 0: { type: 'movie', title: 'T' } } })).ov).toEqual({ 0: { type: 'movie', title: 'T', use: 'looked' } })
    expect(mergeEntry(ent(1, { u: 2, ov: { 0: { type: 'movie', use: 'own' } } }), ent(1, { u: 1, ov: { 0: { type: 'extra', title: 'X', use: 'looked' } } })).ov).toEqual({ 0: { type: 'movie', use: 'own' } })
    // a pick likewise: the other side's when the winner has none, the winner's when both have one
    expect(mergeEntry(ent(1, { u: 1, ov: { 0: { pick: 'movie:tt0000001' } } }), ent(1, { u: 2, ov: { 0: { type: 'movie', use: 'own' } } })).ov).toEqual({ 0: { type: 'movie', use: 'own', pick: 'movie:tt0000001' } })
    expect(mergeEntry(ent(1, { u: 1, ov: { 0: { pick: 'movie:tt0000001', use: 'looked' } } }), ent(1, { u: 2, ov: { 0: { pick: 'movie:tt0000002' } } })).ov).toEqual({ 0: { pick: 'movie:tt0000002', use: 'looked' } })
    expect(mergeEntry(ent(1, { u: 1, ov: { 0: { pick: 'movie:tt0000001' } } }), ent(1, { u: 2, ov: { 0: null } })).ov).toEqual({ 0: null })
  })

  it('keeps what two devices did: watched 0-2 on one, 3-4 and a resume point on 5 on the other', () => {
    const A = ent(1, { files: files(6), w: { 0: 10, 1: 11, 2: 12 } })
    const B = ent(1, { files: files(6), w: { 3: 13, 4: 14 }, pos: { 5: [30, 100, 15] } })
    for (const [x, y] of [[{ ...A, u: 1 }, { ...B, u: 2 }], [{ ...A, u: 2 }, { ...B, u: 1 }], [{ ...B, u: 2 }, { ...A, u: 1 }]]) {
      const m = mergeEntry(x, y)
      expect(Object.keys(m.w).sort()).toEqual(['0', '1', '2', '3', '4'])
      expect(m.pos).toEqual({ 5: [30, 100, 15] })
    }
  })
})

describe('whatDiffers', () => {
  it('names each kind of difference', () => {
    const a = ent(1)
    expect(whatDiffers(a, { ...a, u: 99, th: JPEG })).toEqual([])
    expect(whatDiffers(a, { ...a, n: 'x' })).toEqual(['name'])
    expect(whatDiffers(a, { ...a, files: files(4) })).toEqual(['file list'])
    expect(whatDiffers(a, { ...a, w: { 0: 1 } })).toEqual(['progress'])
    expect(whatDiffers(a, { ...a, ov: { 0: { type: 'movie' } } })).toEqual(['edits'])
    expect(whatDiffers(a, { ...a, tr: ['x'] })).toEqual(['details'])
    expect(whatDiffers(a, { ...a, files: a.files.map((f, i) => i ? f : { ...f, x: { title: 'x' } }) })).toEqual(['details'])
    expect(whatDiffers({ ...a, pos: {} }, a)).toEqual([])
    expect(whatDiffers({ ...a, files: undefined }, { ...a, files: undefined })).toEqual([])
  })
})

describe('plan', () => {
  const kindOf = e => e.kind || 'other'
  const local = pay([ent(1), ent(2, { w: { 0: 5 } }), ent(3), ent(9, { n: 'only here' })])
  const file = pay([ent(1, { u: 0 }), ent(2, { u: 3, w: { 1: 7 } }), ent(3, { u: 2, th: JPEG, files: files(3).map((f, i) => i ? { ...f, tr: 0 } : { ...f, th: JPEG }) }), ent(4, { kind: 'movie' }), ent(5, { n: '', kind: 'series' })])

  it('splits add mode into new, update and same', () => {
    const p = plan(local, file, { kindOf, hasArt: h => h === H(1) })
    expect(p.adds.map(a => [a.h, a.name, a.kind])).toEqual([[H(4), 'T4', 'movie'], [H(5), 'Waiting for metadata ' + H(5).slice(0, 8), 'series']])
    expect(p.adds[0].entry).not.toHaveProperty('u')
    expect(p.same).toBe(1)
    expect(p.updates.map(u => [u.h, u.what, u.takesArt])).toEqual([[H(2), ['progress'], false], [H(3), ['thumbnails'], true]])
    expect(p.updates[0].entry.w).toEqual({ 0: 5, 1: 7 })
    expect(p.updates[1].entry.th).toBe(JPEG)
    expect(p.updates[1].entry.files[1].tr).toBe(0)
    expect(p.removes).toEqual([])
    expect(p.outside).toBe(1)
    expect(p.kinds).toEqual({ movies: 1, shows: 1, music: 0, audiobooks: 0, other: 3 })
    expect(p.total).toBe(5)
    expect(p.cols).toBeUndefined()
    expect(p.mode).toBe('add')
  })

  it('takes no pictures where this browser has some, and an update carries none', () => {
    const p = plan(local, file, { kindOf, hasArt: () => true })
    expect(p.updates.map(u => u.h)).toEqual([H(2)])
    const q = plan(pay([ent(1)]), pay([ent(1, { u: 5, n: 'new', th: JPEG })]), { hasArt: () => true })
    expect(q.updates[0].entry.th).toBeUndefined()
    expect(hasPictures(null)).toBe(false)
  })

  it('leaves parts out of the comparison when they are not taken', () => {
    const p = plan(local, file, { kindOf, parts: { progress: false, art: false } })
    expect(p.updates).toEqual([])
    expect(p.same).toBe(3)
  })

  it('takes collections only into a library that has none', () => {
    const f = { ...file, cols: [{ id: 'c' }] }
    expect(plan(local, f).cols).toEqual([{ id: 'c' }])
    expect(plan({ ...local, cols: [{ id: 'mine' }] }, f).cols).toBeUndefined()
    expect(plan(local, f, { parts: { edits: false } }).cols).toBeUndefined()
  })

  it('replaces: adds, replaced, removes; the file’s entries; pictures here kept unless the file has its own', () => {
    const p = plan(local, file, { mode: 'replace', kindOf })
    expect(p.adds.map(a => a.h)).toEqual([H(4), H(5)])
    expect(p.updates.map(u => u.h)).toEqual([H(1), H(2), H(3)])
    expect(p.removes).toEqual([{ h: H(9), name: 'only here' }])
    expect(p.same).toBe(0)
    expect(p.updates[1].entry.w).toEqual({ 1: 7 })
    expect(p.updates[0].entry).not.toHaveProperty('th')
    expect(p.updates[0].takesArt).toBe(false)
    expect(p.updates[2].entry.th).toBe(JPEG)
    expect(p.updates[2].what).toContain('thumbnails')
    expect(p.cols).toEqual([])
    const kept = plan(local, file, { mode: 'replace', parts: { progress: false, edits: false } })
    expect(kept.updates[1].entry.w).toEqual({ 0: 5 })
    expect(kept.cols).toBeUndefined()
    const ov = plan(pay([ent(1, { ov: { 0: { type: 'movie' } }, pos: { 1: [1, 2, 3] } })]), pay([ent(1)]), { mode: 'replace', parts: { progress: false, edits: false } })
    expect(ov.updates[0].entry.ov).toEqual({ 0: { type: 'movie' } })
    expect(ov.updates[0].entry.pos).toEqual({ 1: [1, 2, 3] })
    expect(plan(local, { ...file, cols: [{ id: 'f' }] }, { mode: 'replace' }).cols).toEqual([{ id: 'f' }])
  })

  it('makes batches and undo records', () => {
    const p = plan(local, file, { mode: 'replace' })
    expect(batchOf(p)).toEqual({ put: [...p.adds.map(a => a.entry), ...p.updates.map(u => u.entry)], remove: [H(9)], cols: [] })
    expect(touchedHashes(p)).toEqual([H(1), H(2), H(3), H(9)])
    const before = { items: [ent(1), ent(2), ent(3), ent(9)], cols: [{ id: 'old' }] }
    const stamps = new Map([[H(1), 10], [H(2), 10], [H(3), 10], [H(9), 10], [H(4), 10], [H(5), 10]])
    const u = undoOf(p, before, stamps)
    expect(u.remove).toEqual([H(4), H(5)])
    expect(u.cols).toEqual([{ id: 'old' }])
    expect(undoOf(plan(local, file), before, stamps).cols).toBeUndefined()
    const now = { [H(1)]: 10, [H(2)]: 11, [H(3)]: 10, [H(9)]: 10, [H(4)]: 10, [H(5)]: undefined }
    const b = undoBatch(u, h => now[h])
    expect(b.put.map(e => e.h)).toEqual([H(1), H(3), H(9)])
    expect(b.remove).toEqual([H(4)])
    expect(b.skipped).toBe(1) // H(2) moved; H(5), removed since, is skipped quietly
    now[H(4)] = 12
    expect(undoBatch(u, h => now[h]).skipped).toBe(2)
  })
})

describe('kinds, fits, words', () => {
  it('buckets kinds and words them', () => {
    const k = kindCounts(['movie', 'video', 'series', 'album', 'music', 'track', 'audiobook', 'images', 'other', undefined])
    expect(k).toEqual({ movies: 2, shows: 1, music: 3, audiobooks: 1, other: 3 })
    expect(kindsLine(k)).toBe('2 movies · 1 show · 3 albums · 1 book · 3 other')
    expect(kindsLine(kindCounts(['ebook', 'audiobook']))).toBe('2 books')
    expect(kindCounts(['episode']).shows).toBe(1) // a lone episode is a show's
    expect(kindsLine(kindCounts(['movie']))).toBe('1 movie')
    expect(kindsLine(kindCounts([]))).toBe('')
  })

  it('estimates whether an import fits', () => {
    const p = n => ({ adds: Array(n) })
    expect(fits({ bytes: 0, count: 0, limit: 1e6 }, p(100))).toBe('ok')
    expect(fits({ bytes: 0, count: 0, limit: 1e6 }, p(2000))).toBe('tight')
    expect(fits({ bytes: 880000, count: 100, limit: 1e6 }, p(3))).toBe('tight')
    expect(fits({ bytes: 1000, count: 100, limit: 1e6 }, p(3))).toBe('ok')
  })

  it('words the export rows and the button', () => {
    const rows = exportRows({ torrents: { n: 214, bytes: 412 * 1024 }, progress: { n: 1203, bytes: 9000 }, edits: { n: 0, bytes: 0 }, art: { n: 388, bytes: 6.1 * 1048576 }, plugins: { n: 3, bytes: 212 * 1024 }, settings: { n: 2, bytes: 300, unmarked: 1 } })
    expect(rows.map(r => [r.label, r.count, r.size, r.off, r.fixed])).toEqual([
      ['torrents and file lists', '214', '412 KB', false, true],
      ['progress and watched', '1,203', '8.8 KB', false, false],
      ['edits', '0', '—', true, false],
      ['thumbnails', '388', '6.1 MB', false, false],
      ['plugins', '3', '212 KB', false, false],
      ['their settings', '2', '300 B', false, false]
    ])
    expect(rows[5]).toMatchObject({ hint: IO_TEXT.settingsHint, needs: 'plugins' })
    expect(EXPORT_DEFAULTS).toEqual({ progress: true, edits: true, marks: true, art: true, plugins: true, settings: false, keys: false })
    for (const w of ['pairings', 'allowed a plugin', 'data a plugin keeps', 'repositories you added']) expect(IO_TEXT.never).toContain(w)
    expect(IO_TEXT.settingsHint).toMatch('Moving to another browser: tick it, or type them again there.')
    expect(IO_TEXT.pluginsLead).toMatch('updates only once you add its repository')
    expect(IO_TEXT.keysHint).toMatch('Moving to another browser: tick it, or type them again there.')
    expect(IO_TEXT.backupSettings).toMatch(/includes your plugins’ settings/)
    expect(saveLabel(null)).toBe('preparing…')
    expect(saveLabel(7025459)).toBe('save file · 6.7 MB')
    expect(IO_TEXT.reading('a.mote')).toBe('Reading a.mote…')
    expect(IO_TEXT.importing(100, 1157)).toBe('Importing 100 of 1,157…')
    expect(IO_TEXT.saved('x.mote')).toBe('Saved x.mote to your downloads.')
    expect(IO_TEXT.buildFailed('no room')).toBe('The file could not be made: no room.')
    expect(IO_TEXT.oneAtATime('b.mote')).toBe('One library file at a time. Opening b.mote.')
    expect(IO_TEXT.settingsBody('radio')).toBe('Replaces radio’s current settings with the ones in the file.')
  })
})

describe('previewModel', () => {
  const meta = { legacy: false, made: Date.UTC(2026, 11, 1, 12), parts: ['progress', 'edits', 'art'], newer: false, dropped: { pictures: 0, trackers: 0, plugins: 0 } }
  const p = (o = {}) => ({ mode: 'add', adds: [], updates: [], same: 0, removes: [], outside: 0, kinds: kindCounts([]), total: 0, ...o })
  const item = (i, what) => ({ h: H(i), name: 'N' + i, what })

  it('words add mode', () => {
    const m = previewModel(p({ adds: Array.from({ length: 148 }, (_, i) => item(i)), updates: [item(1, ['progress', 'edits']), item(2, ['progress', 'thumbnails'])], same: 55, outside: 31, total: 212, kinds: kindCounts(['movie', 'series']) }), meta, { fileName: 'mote-library-2026-12-01.mote\u0007', fileBytes: 7025459, fileCounts: { progress: 1180, edits: 1, art: 388 } })
    expect(m.name).toBe('mote-library-2026-12-01.mote')
    expect(m.made).toMatch(/^made .*2026/)
    expect(m.size).toBe('6.7 MB')
    expect(m.total).toBe('212 torrents')
    expect(m.kinds).toBe('1 movie · 1 show')
    expect(m.lead).toBe('in this library it would')
    expect(m.rows.map(r => [r.verb, r.n, r.words])).toEqual([['add', '148', 'new here'], ['update', '2', 'progress on 2 · edits on 1 · thumbnails for 1'], ['leave', '55', 'already the same']])
    expect(m.rows[0].names).toHaveLength(50)
    expect(m.rows[0].more).toBe('and 98 more')
    expect(m.rows[1].names).toEqual(['N1 — progress, edits', 'N2 — progress, thumbnails'])
    expect(m.rows[1].more).toBe(null)
    expect(m.take).toEqual([{ id: 'progress', label: 'progress and watched', count: '1,180 files' }, { id: 'edits', label: 'edits', count: '1 file' }, { id: 'art', label: 'thumbnails', count: '388' }])
    expect(m.modes[1].words).toBe('This library becomes the file. 31 torrents here that are not in the file are removed.')
    expect(m.modes[0].words).toBe(IO_TEXT.modeAdd)
    expect(m.button).toEqual({ label: 'import 150 torrents', disabled: false, danger: false })
    expect(m.backupOffer).toBe(false)
    expect(m.notices).toEqual([])
    expect(m.newer).toBe(null)
    expect(m.left).toBe(null)
  })

  it('says when there is nothing to import, and singulars', () => {
    const m = previewModel(p({ same: 3, total: 3 }), meta)
    expect(m.lead).toBe('Everything in this file is already here.')
    expect(m.button).toEqual({ label: 'nothing to import', disabled: true, danger: false })
    const one = previewModel(p({ adds: [item(1)], total: 1, outside: 1 }), meta)
    expect(one.button.label).toBe('import 1 torrent')
    expect(one.total).toBe('1 torrent')
    expect(one.modes[1].words).toBe('This library becomes the file. 1 torrent here that is not in the file is removed.')
    expect(previewModel(p(), meta).modes[1].words).toBe('This library becomes the file.')
  })

  it('words replace mode with its notices only where this library has the data', () => {
    const r = p({ mode: 'replace', adds: [item(1)], updates: [item(2, [])], removes: [{ h: H(3), name: 'gone' }], outside: 1 })
    const bare = { ...meta, parts: [] }
    const m = previewModel(r, bare, { localParts: { progress: true, edits: true } })
    expect(m.rows.map(x => [x.verb, x.words, !!x.bad])).toEqual([['add', 'new here', false], ['replace', 'with the file’s copy', false], ['remove', 'not in the file', true]])
    expect(m.button).toEqual({ label: 'replace library', disabled: false, danger: true })
    expect(m.backupOffer).toBe(true)
    expect(m.notices).toEqual(['This file has no progress or watched marks. Replacing removes yours.', 'This file has no edits. Replacing removes yours.'])
    expect(previewModel(r, bare, { localParts: {} }).notices).toEqual([])
    expect(previewModel(r, meta, { localParts: { progress: true, edits: true } }).notices).toEqual([])
    expect(previewModel({ ...r, mode: 'add' }, bare, { localParts: { progress: true, edits: true } }).notices).toEqual([])
  })

  it('notes a newer file, an older format, what was left out, storage', () => {
    const m = previewModel(p({ adds: [item(1)] }), { ...meta, legacy: true, newer: true, dropped: { pictures: 3, trackers: 12, plugins: 0 } }, { tight: true, detail: 'memory' })
    expect(m.made).toBe('older format')
    expect(m.newer).toBe(IO_TEXT.newer)
    expect(m.left).toBe('Left out: 3 pictures and 12 trackers that were not usable.')
    expect(m.notices).toEqual([IO_TEXT.noDetail, IO_TEXT.tight])
    expect(previewModel(p(), { ...meta, made: null, dropped: { pictures: 1 } }).left).toBe('Left out: 1 picture that was not usable.')
    expect(previewModel(p(), { ...meta, made: null }).made).toBe('older format')
    expect(previewModel(p(), { ...meta, dropped: { pictures: 1, trackers: 2, plugins: 1 } }).left).toBe('Left out: 1 picture, 2 trackers and 1 plugin that were not usable.')
    expect(previewModel(p(), { ...meta, dropped: undefined }).left).toBe(null)
  })
})

describe('resultModel', () => {
  const item = i => ({ h: H(i) })
  it('words both modes and undo', () => {
    expect(resultModel({ mode: 'add', adds: Array(148).fill(item(1)), updates: Array(9).fill(item(2)), removes: [] })).toEqual({ line: 'Imported. 148 added · 9 updated.', note: IO_TEXT.undoNote, undo: true })
    expect(resultModel({ mode: 'add', adds: [item(1)], updates: [], removes: [] }, false)).toEqual({ line: 'Imported. 1 added.', note: null, undo: false })
    expect(resultModel({ mode: 'add', adds: [], updates: [], removes: [] }).line).toBe('Imported. Nothing changed.')
    expect(resultModel({ mode: 'replace', adds: [item(1)], updates: [item(2), item(3)], removes: [item(4)] }).line).toBe('Library replaced. 1 added · 2 replaced · 1 removed.')
    expect(resultModel({ mode: 'replace', adds: [], updates: [], removes: [] }).line).toBe('Library replaced. Nothing changed.')
    expect(undoneText(0)).toBe('Undone. The library is as it was.')
    expect(undoneText(2)).toBe('Undone, except 2 torrents that changed since the import.')
    expect(undoneText(1)).toBe('Undone, except 1 torrent that changed since the import.')
  })
})

describe('keys', () => {
  const manifest = { contributes: { settings: [{ key: 'k', type: 'text', secret: true }, { key: 'l', type: 'text' }] } }
  it('has a row only when there is one, off and with its warning; the settings warn only where nothing is marked', () => {
    const none = { n: 0 }
    const m = { torrents: none, progress: none, edits: none, art: none, plugins: { n: 1, bytes: 1 }, settings: { n: 1, bytes: 1, unmarked: 0 }, keys: { n: 1, bytes: 9 } }
    const rows = exportRows(m)
    expect(rows.slice(5).map(r => [r.id, r.label, r.hint])).toEqual([['settings', 'their settings', null], ['keys', 'with keys', IO_TEXT.keysHint]])
    expect(exportTick(rows[6], EXPORT_DEFAULTS)).toEqual({ off: false, on: false })
    expect(exportTick(rows[6], { plugins: false, keys: true })).toEqual({ off: true, on: false })
    expect(exportRows({ ...m, keys: none })).toHaveLength(6)
  })
  it('the backup says what it holds and what it leaves out', () => {
    expect(backupNotes([])).toEqual([])
    expect(backupNotes([{ rec: { manifest, settings: { k: 'x', l: 'y' } } }])).toEqual([IO_TEXT.backupSettings, IO_TEXT.backupKeys])
    expect(backupNotes([{ rec: { manifest, settings: { k: '' } } }])).toEqual([])
  })
  it('an import row says when a key is missing, and a file’s key is no reason to replace the one here', () => {
    const e = { id: 'io.x.a', name: 'A', version: '1.0.0', sha256: 'a'.repeat(64), settings: {} }
    const checks = new Map([['io.x.a', { ok: true, error: null, manifest: { permissions: [], hosts: [], ...manifest } }]])
    const row = (settings, cur, left, retype) => pluginRows([{ ...e, settings, left }], cur ? [{ id: e.id, rec: { sha256: e.sha256, version: '1.0.0', manifest, settings: cur, retype } }] : [], checks)[0]
    expect(row({}, null, ['k']).keys).toBe('needs its key again')
    expect(row({}, null, ['l', 'nope'])).not.toHaveProperty('keys') // names the package does not mark
    expect(row({})).not.toHaveProperty('keys') // no list: the key may be optional
    expect(row({}, { k: '' }, ['k'])).not.toHaveProperty('keys') // cleared here on purpose
    expect(row({}, { k: '' }, ['k'], ['k']).keys).toBe('needs its key again')
    expect(row({ k: 'x' })).not.toHaveProperty('keys')
    expect(row({ k: 'theirs' }, { k: 'mine' })).toMatchObject({ action: null })
    expect(row({ k: 'theirs' }, { k: 'mine' })).not.toHaveProperty('keys')
    expect(row({ k: 'theirs' }, { k: '' })).toMatchObject({ action: 'settings' })
    // another package of it does not get the key typed in here, and the row says so before the dialog does
    const other = pluginRows([{ ...e, sha256: 'b'.repeat(64) }], [{ id: e.id, rec: { sha256: e.sha256, version: '1.0.0', manifest, settings: { k: 'mine' } } }], checks)[0]
    expect(other).toMatchObject({ keys: 'needs its key again', action: 'review' })
    // an installed version without that field, and a file that says it left the key out
    const older = { id: e.id, rec: { sha256: e.sha256, version: '0.9.0', manifest: { contributes: { settings: [] } }, settings: {} } }
    expect(pluginRows([{ ...e, sha256: 'b'.repeat(64), left: ['k'] }], [older], checks)[0].keys).toBe('needs its key again')
    expect(pluginRows([{ ...e, sha256: 'b'.repeat(64) }], [older], checks)[0]).not.toHaveProperty('keys')
    expect(IO_TEXT.settingsBody('radio', true)).toMatch('A key you typed in here stays.')
  })
})

describe('exportTick', () => {
  it('draws an empty part off without losing its tick, and settings only with the plugins', () => {
    const parts = { ...EXPORT_DEFAULTS }
    const [torrents, , , , plugins, settings] = exportRows({ torrents: { n: 0 }, progress: { n: 0 }, edits: { n: 0 }, art: { n: 0 }, plugins: { n: 1, bytes: 1 }, settings: { n: 1, bytes: 1 } })
    expect(exportTick(torrents, parts).on).toBe(true)
    expect(exportTick({ ...plugins, off: true }, parts)).toEqual({ off: true, on: false })
    expect(exportTick(plugins, parts)).toEqual({ off: false, on: true })
    expect(exportTick(settings, parts)).toEqual({ off: false, on: false })
    expect(exportTick(settings, { ...parts, settings: true })).toEqual({ off: false, on: true })
    expect(exportTick(settings, { ...parts, settings: true, plugins: false })).toEqual({ off: true, on: false })
    expect(parts).toEqual(EXPORT_DEFAULTS)
  })
})

describe('plugins in a file', () => {
  const entry = (id, o = {}) => ({ id, name: 'Name ' + id, version: '1.2.0', sha256: 'a'.repeat(64), settings: { k: 1 }, ...o })
  const inst = (id, o = {}) => ({ id, rec: { id, version: '1.2.0', sha256: 'a'.repeat(64), settings: { k: 1 }, ...o } })
  const ok = { ok: true, error: null }
  const man = (id, o = {}) => ({ id, name: 'Name ' + id, version: '1.2.0', permissions: [], hosts: [], contributes: { settings: [{ key: 'k', type: 'number', default: 0 }] }, ...o })

  it('checks a package against what the file says', () => {
    const e = entry('io.x.a')
    const r = { ok: true, pkg: { sha256: 'a'.repeat(64), manifest: { id: 'io.x.a' } } }
    expect(zipCheck(e, r)).toEqual(ok)
    expect(zipCheck({ ...e, error: 'too big' }, r)).toEqual({ ok: false, error: 'too big' })
    expect(zipCheck(e, { ok: false, errors: ['plugin.json is missing'] })).toEqual({ ok: false, error: 'plugin.json is missing' })
    expect(zipCheck(e, null).ok).toBe(false)
    expect(zipCheck(e, { ...r, pkg: { ...r.pkg, sha256: 'b' } }).error).toMatch(/checksum/)
    expect(zipCheck(e, { ...r, pkg: { ...r.pkg, manifest: { id: 'io.x.b' } } }).error).toMatch(/different plugin/)
  })

  it('says what a package asks for, read from the package, and where the file says it came from', () => {
    const manifest = { id: 'io.x.a', name: 'Real name', version: '3.0.0', permissions: ['net', 'ui', 'library.read', 'search', 'open', 'storage'], hosts: ['a.example.org', 'b.example.org'] }
    const c = entryCheck(entry('io.x.a'), { ok: true, pkg: { sha256: 'a'.repeat(64), manifest } })
    expect(c).toEqual({ ok: true, error: null, manifest })
    expect(entryCheck(entry('io.x.a'), null)).not.toHaveProperty('manifest')
    const [r] = pluginRows([entry('io.x.a', { source: { kind: 'repo', address: 'github.com/a/b' } })], [], new Map([['io.x.a', c]]))
    expect([r.name, r.version]).toEqual(['Real name', '3.0.0']) // never the file's words for it
    expect(r.asks).toBe('2 sites · sees your library · opens torrents · adds search results · 2 more')
    expect(r.from).toBe('the file says it came from: repository github.com/a/b')
    expect(pluginRows([entry('io.x.a', { source: {} })], [], new Map([['io.x.a', c]]))[0]).not.toHaveProperty('from')
    expect(askWords({ permissions: [], hosts: [] })).toBe('asks for no access')
    expect(askWords({ permissions: ['net'], hosts: ['a.example.org'] })).toBe('1 site')
    expect(askWords({ permissions: ['net'], hosts: ['*.example.org'] })).toBe('any site under 1 address')
    expect(Object.keys(PERMISSIONS).filter(p => p !== 'net' && !ASK_WORDS[p])).toEqual([])
  })

  it('offers only settings that would change something, by the package’s version', () => {
    const row = (settings, cur, over) => pluginRows([entry('io.x.a', { settings, ...over })], [inst('io.x.a', { settings: cur })], new Map([['io.x.a', { ...ok, manifest: man('io.x.a') }]]))[0]
    expect(row({ k: 2 }, { k: 1 }).action).toBe('settings')
    expect(row({ k: 2 }, { k: 2 }).action).toBe(null)
    expect(row({ k: 'two', other: 'x' }, { k: 1 }).action).toBe(null) // of the wrong type, not declared
    expect(row({}, { k: 1 }, { sha256: 'b'.repeat(64), version: '9.0.0' }).text).toBe('a different copy of 1.2.0')
  })

  it('gives each state its words and action', () => {
    const files = [entry('io.x.new'), entry('io.x.same'), entry('io.x.set', { settings: { k: 2 } }), entry('io.x.up', { version: '2.0.0', sha256: 'b'.repeat(64) }), entry('io.x.down', { version: '1.0.0', sha256: 'b'.repeat(64) }), entry('io.x.copy', { sha256: 'b'.repeat(64) }), entry('io.x.bad'), entry('io.x.unk')]
    const installed = [inst('io.x.same'), inst('io.x.set'), inst('io.x.up'), inst('io.x.down'), inst('io.x.copy')]
    const checks = new Map(files.map(f => [f.id, { ...ok, manifest: man(f.id, { version: f.version }) }]))
    checks.set('io.x.bad', { ok: false, error: 'plugin.json is missing' }); checks.delete('io.x.unk')
    const rows = pluginRows(files, installed, checks)
    expect(rows.map(r => [r.id, r.text, r.action])).toEqual([
      ['io.x.new', 'not installed here', 'review'],
      ['io.x.same', 'installed, same package', null],
      ['io.x.set', 'installed, same package', 'settings'],
      ['io.x.up', 'newer than installed (1.2.0)', 'review'],
      ['io.x.down', 'older than installed (1.2.0)', 'review'],
      ['io.x.copy', 'a different copy of 1.2.0', 'review'],
      ['io.x.bad', 'failed the checks: plugin.json is missing', null],
      ['io.x.unk', 'failed the checks: not checked', null]
    ])
    expect(rows[0]).toMatchObject({ key: 'io:io.x.new', name: 'Name io.x.new', version: '1.2.0' })
    expect(rows[6].failed).toBe(true)
    expect(pluginRows([entry('io.x.s', { settings: undefined })], [inst('io.x.s', { settings: undefined })], new Map([['io.x.s', ok]]))[0].action).toBe(null)
  })
})

describe('places in books', () => {
  const book = (i, c) => ({ b: 'b'.repeat(40), i, f: '', ti: i ? 'Short Tides' : '', au: '', pos: [c, 1000, 1700000000] })
  const meta = { legacy: false, made: 0, parts: [], newer: false, dropped: {} }
  const made = (mine, theirs, mode = 'add') => plan({ ...pay([]), books: mine }, { ...pay([]), books: theirs }, { mode })
  it('what is the same here is not taken again', () => {
    expect(made([book(1, 5)], [book(1, 5), book(2, 9)]).books).toEqual([book(2, 9)])
    expect([made([book(1, 5)], [book(1, 6)]).books.length, made(undefined, undefined).books]).toEqual([1, []])
  })
  it('are said before the import, on its button, and after it with what undo does not do', () => {
    const one = previewModel(made([], [book(0, 5)]), meta); const two = previewModel(made([], [book(0, 5), book(1, 5)]), meta)
    expect([one.button.label, two.button.label]).toEqual(['import 1 place in a book', 'import 2 places in books'])
    expect(two.rows.find(r => r.key === 'books')).toMatchObject({ n: '2', words: 'places in books', names: ['a book without a title', 'Short Tides'] })
    const after = resultModel(made([], [book(0, 5), book(1, 5)]))
    expect([after.line, after.note]).toEqual(['Imported. 2 places in books.', IO_TEXT.undoNote + ' ' + IO_TEXT.undoBooks])
  })
})
