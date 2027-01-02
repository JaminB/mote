// What importing a library file would do, and every word the backup page shows about it. Pure:
// app.js only draws these models (rule 3), library.js applies the batches.
//
// Add mode merges and never removes. Where both sides have a torrent, the copy changed more recently
// (its `u`, docs.js) is the base, and what each side learned per file is combined: watched marks,
// resume points, learned tags, edits, plugin notes. That is finer than the sync's whole-document
// last-writer-wins and needs no question to the user. Replace mode makes the library the file.
import { wins, canon } from './docs.js'
import { select, countParts } from './libfile.js'
import { plural, fmtBytes } from './format.js'
import { marksPlan, takenWords, FILE_TEXT } from './markfile.js'
import { compareVersions, splitSettings, settingsToTake, keysMissing, updatePlan, retypeOf } from './plugin-manifest.js'
import { plainName, sourceText, againWords } from './plugin-page.js'

export const TRACKER_CAP = 50
export const LIST_MAX = 50
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const num = n => n.toLocaleString('en-US')

/* ------------------------------------------------------------------ merging */

const PICTURE_KEYS = ['th']
function withoutArt (e) {
  const r = { ...e }
  for (const k of PICTURE_KEYS) delete r[k]
  if (Array.isArray(r.files)) r.files = r.files.map(f => { const x = { ...f }; delete x.th; delete x.tr; return x })
  return r
}
export const hasPictures = e => !!(e?.th || (Array.isArray(e?.files) && e.files.some(f => f?.th)))
function emptyOut (e) {
  for (const k of ['pos', 'w', 'ov', 'pa']) if (k in e && !(isObj(e[k]) && Object.keys(e[k]).length)) delete e[k]
  if (Array.isArray(e.files)) for (const f of e.files) if ('x' in f && !(isObj(f.x) && Object.keys(f.x).length)) delete f.x
  return e
}
// How two entries compare: without the stamp, pictures and empty containers.
const norm = e => { const r = emptyOut(withoutArt(e)); delete r.u; return r }

// What an item is never changes: where both have it, the one here says whether it is a torrent (netitem.js), so no file makes
// something else of a torrent, or a torrent of something else.
function sameKind (out, local) {
  if (local.nw != null) out.nw = local.nw; else delete out.nw
  return out
}

/** Section 4 of the design: local and incoming are v2 entries of one torrent -> the merged entry, no `u`. */
export function mergeEntry (local, incoming) {
  const inWins = wins(incoming, local)
  const base = structuredClone(inWins ? incoming : local)
  const other = structuredClone(inWins ? local : incoming)
  const out = { ...other, ...base }
  delete out.u
  const pos = [local.added, incoming.added].filter(v => typeof v === 'number' && v > 0)
  if (pos.length) out.added = Math.min(...pos)
  out.opened = Math.max(local.opened || 0, incoming.opened || 0)
  if (Array.isArray(base.tr) || Array.isArray(other.tr)) out.tr = [...new Set([...(base.tr || []), ...(other.tr || [])])].slice(0, TRACKER_CAP)
  if (Array.isArray(base.files) && Array.isArray(other.files) && base.files.length === other.files.length) {
    out.files = base.files.map((f, i) => {
      const x = { ...other.files[i]?.x, ...f.x }
      return Object.keys(x).length ? { ...f, x } : f
    })
  } else out.files = base.files ?? other.files
  if (!out.files) delete out.files
  const w = { ...other.w }
  for (const [k, at] of Object.entries(base.w || {})) if (!(at <= w[k])) w[k] = at
  out.w = w
  const p = { ...other.pos }
  for (const [k, v] of Object.entries(base.pos || {})) if (!(p[k] && p[k][2] > v[2])) p[k] = v
  // finishing a file clears its resume point (library.js setProgress): a mark as new or newer wins
  for (const k of Object.keys(p)) if (w[k] != null && w[k] >= p[k][2]) delete p[k]
  out.pos = p
  // per file: the winner's identify whole; a source choice (use) or a work picked (pick) only it lacks is kept from
  // the other side
  const ov = { ...other.ov }
  for (const [i, o] of Object.entries(base.ov || {})) {
    ov[i] = o
    if (!o || typeof o !== 'object') continue
    for (const k of ['use', 'pick']) if (!o[k] && other.ov?.[i]?.[k]) ov[i] = { ...ov[i], [k]: other.ov[i][k] }
  }
  out.ov = ov
  out.pa = { ...other.pa, ...base.pa }
  return emptyOut(sameKind(out, local))
}

/** The words for what changed from `a` to `b` (both v2 entries, compared without pictures). */
export function whatDiffers (a, b) {
  const x = norm(a); const y = norm(b)
  const diff = k => canon(x[k]) !== canon(y[k])
  const out = []
  if (diff('n')) out.push('name')
  const list = e => Array.isArray(e.files) ? e.files.map(f => [f.p, f.l]) : null
  if (canon(list(x)) !== canon(list(y))) out.push('file list')
  if (diff('pos') || diff('w')) out.push('progress')
  if (diff('ov')) out.push('edits')
  // learned tags count as details only where the file lists are the same (else the list is what changed)
  const sameList = canon(list(x)) === canon(list(y))
  const rest = e => { const r = { ...e, files: sameList && Array.isArray(e.files) ? e.files.map(f => f.x || null) : null }; for (const k of ['n', 'pos', 'w', 'ov']) delete r[k]; return r }
  if (canon(rest(x)) !== canon(rest(y))) out.push('details')
  return out
}

// A file entry's pictures put onto the merged entry (add mode, when this browser has none for it).
function takePictures (merged, incoming) {
  const out = { ...merged }
  if (incoming.th) out.th = incoming.th
  if (Array.isArray(out.files) && Array.isArray(incoming.files) && out.files.length === incoming.files.length) {
    out.files = out.files.map((f, i) => {
      const g = incoming.files[i]
      return g?.th ? { ...f, th: g.th } : Number.isInteger(g?.tr) ? { ...f, tr: g.tr } : f
    })
  }
  return out
}

/* ------------------------------------------------------------------ the plan */

const BUCKET = { movie: 'movies', video: 'movies', series: 'shows', episode: 'shows', album: 'music', music: 'music', track: 'music', audiobook: 'audiobooks', ebook: 'audiobooks' }
/** The catalog's kinds -> the five words of the summary. */
export function kindCounts (kinds) {
  const out = { movies: 0, shows: 0, music: 0, audiobooks: 0, other: 0 }
  for (const k of kinds) out[BUCKET[k] || 'other']++
  return out
}
const KIND_WORDS = { movies: ['movie', 'movies'], shows: ['show', 'shows'], music: ['album', 'albums'], audiobooks: ['book', 'books'], other: ['other', 'other'] }
/** '148 movies · 12 shows · 31 albums': kinds with nothing left out. */
export const kindsLine = k => Object.keys(KIND_WORDS).filter(x => k[x] > 0).map(x => num(k[x]) + ' ' + KIND_WORDS[x][k[x] === 1 ? 0 : 1]).join(' · ')

const nameOf = e => plainName(e.n) || 'Waiting for metadata ' + e.h.slice(0, 8)
const noU = e => { const r = { ...e }; delete r.u; return r }

/**
 * local, file: v2 payloads (local without pictures is enough). opts.mode: 'add' | 'replace';
 * opts.parts: { progress, edits, art } taken from the file (missing = taken), and { marks, back } taken only when asked for
 * (back: marks that were removed here since); marksHere({ b, i }): what is kept of a book here; hasArt(h): this browser
 * has pictures for the torrent; kindOf(entry): its catalog kind.
 */
export function plan (local, file, { mode = 'add', parts = {}, marksHere = () => null, hasArt = () => false, kindOf = () => 'other' } = {}) {
  const take = { progress: parts.progress !== false, edits: parts.edits !== false, art: parts.art !== false }
  const incoming = select(file, take)
  const here = new Map((local.items || []).map(e => [e.h, e]))
  const inFile = new Set(incoming.items.map(e => e.h))
  const adds = []; const updates = []; let same = 0
  for (const inc of incoming.items) {
    const loc = here.get(inc.h)
    if (!loc) { adds.push({ h: inc.h, name: nameOf(inc), kind: kindOf(inc), entry: noU(inc) }); continue }
    if (mode === 'replace') {
      // the library becomes the file; a part not taken from it stays as it is here
      const entry = sameKind(noU(withoutArt(inc)), loc)
      if (!take.progress) { delete entry.pos; delete entry.w; if (loc.pos) entry.pos = loc.pos; if (loc.w) entry.w = loc.w }
      if (!take.edits) { delete entry.ov; if (loc.ov) entry.ov = loc.ov }
      const art = take.art && hasPictures(inc)
      updates.push({ h: inc.h, name: nameOf(inc), what: [...whatDiffers(loc, entry), ...(art ? ['thumbnails'] : [])], entry: art ? takePictures(entry, inc) : emptyOut(entry), takesArt: art })
      continue
    }
    const merged = mergeEntry(loc, inc)
    const takesArt = take.art && !hasArt(inc.h) && hasPictures(inc)
    const what = whatDiffers(loc, merged)
    if (takesArt) what.push('thumbnails')
    if (!what.length) { same++; continue }
    updates.push({ h: inc.h, name: nameOf(merged), what, entry: takesArt ? takePictures(merged, inc) : withoutArt(merged), takesArt })
  }
  // playlists: by id, the newer copy; replacing takes the file's and removes the rest. A file without any
  // (one from before playlists too) says nothing about them, so it leaves those here alone.
  const mine = new Map((local.lists || []).map(d => [d.h, d]))
  const named = d => ({ h: d.h, name: plainName(d.n), entry: d, ...(mine.has(d.h) ? { here: true } : {}) })
  const lists = { put: [], remove: [], stay: incoming.lists?.length ? 0 : mine.size }
  if (incoming.lists?.length) {
    for (const d of incoming.lists) {
      const loc = mine.get(d.h)
      if (!loc || (canon(noU(loc)) !== canon(noU(d)) && (mode === 'replace' || wins(d, loc)))) lists.put.push(named(d))
      mine.delete(d.h)
    }
    if (mode === 'replace') lists.remove = [...mine.values()].map(named)
  }
  const outside = [...here.values()].filter(e => !inFile.has(e.h)).map(e => ({ h: e.h, name: nameOf(e) }))
  let cols
  if (take.edits && incoming.cols?.length) {
    if (mode === 'replace' || !local.cols?.length) cols = incoming.cols
  } else if (mode === 'replace' && take.edits) cols = []
  return {
    mode,
    adds,
    updates,
    same,
    removes: mode === 'replace' ? outside : [],
    outside: outside.length,
    cols,
    lists,
    books: booksToTake(local.books, incoming.books),
    ...(file.marks?.length && { marks: { ...marksPlan(file.marks, marksHere), on: !!parts.marks, back: !!parts.marks && !!parts.back } }),
    kinds: kindCounts(file.items.map(kindOf)),
    total: file.items.length
  }
}

/** How many marks an import adds. */
export const marksTaken = p => p.marks?.on ? p.marks.fresh + (p.marks.back ? p.marks.gone : 0) : 0

// Where books were left: what the file says that is not here word for word. A file never takes a place away (bookmarks.js takeFile).
function booksToTake (here = [], got = []) {
  const mine = new Map(here.map(b => [b.b + ':' + b.i, canon(b)]))
  return got.filter(b => mine.get(b.b + ':' + b.i) !== canon(b))
}

/** What library.js applyImport takes. */
export const batchOf = p => ({ put: [...p.adds.map(a => a.entry), ...p.updates.map(u => u.entry)], remove: [...p.removes, ...p.lists.remove].map(r => r.h), cols: p.cols, ...(p.lists.put.length ? { lists: p.lists.put.map(l => l.entry) } : {}) })
/** The torrents and playlists undo must copy (with pictures) before the import. */
export const touchedHashes = p => [...p.updates, ...p.removes, ...p.lists.put, ...p.lists.remove].map(x => x.h)
/** before: snapshot({ only: touchedHashes(plan) }); stamps: applyImport's. */
export const undoOf = (p, before, stamps) => ({
  put: before.items,
  lists: before.lists,
  remove: [...p.adds.map(a => a.h), ...p.lists.put.map(l => l.h).filter(h => !before.lists?.some(d => d.h === h))],
  cols: p.cols !== undefined ? before.cols : undefined,
  stamps
})
/**
 * The batch that puts back what an import changed, leaving out every torrent changed since (its stamp
 * moved: something was played or edited). currentU(h): the stamp now, of an entry or its tombstone.
 */
export function undoBatch (undo, currentU) {
  let skipped = 0
  const put = []; const remove = []; const lists = []
  for (const e of undo.put) { if (currentU(e.h) === undo.stamps.get(e.h)) put.push(e); else skipped++ }
  for (const d of undo.lists || []) { if (currentU(d.h) === undo.stamps.get(d.h)) lists.push(d); else skipped++ }
  for (const h of undo.remove) {
    const u = currentU(h)
    if (u === undo.stamps.get(h)) remove.push(h)
    else if (u !== undefined) skipped++ // removed since: nothing to undo, quietly
  }
  return { put, remove, cols: undo.cols, ...(lists.length ? { lists } : {}), skipped }
}

/** Will this import fit in the index's storage? usage: library.js usage(). -> 'ok' | 'tight' */
export function fits (usage, p) {
  const per = usage.count ? Math.max(600, usage.bytes / usage.count) : 600
  const lists = p.lists?.put.length ? JSON.stringify(p.lists.put.map(l => l.entry)).length * 0.6 : 0 // packed, about
  return usage.bytes + p.adds.length * per + lists > 0.9 * usage.limit ? 'tight' : 'ok'
}

/* -------------------------------------------------------------------- words */

export const IO_TEXT = {
  intro: 'A library file holds your torrents, where you stopped, your edits, your marks in books, thumbnails and plugins. Keep it as a copy, or open it in another browser to move.',
  shared: ' Browsers paired with the same bridge already share this library.',
  never: 'Never in the file: the pairings with a bridge or a remote, what you allowed a plugin, the data a plugin keeps, the repositories you added, this browser’s settings, anything on disk.',
  reads: 'Reads .mote files and older mote-library.json files. Nothing changes until you have seen what is in the file.',
  nothing: 'Nothing to export yet.',
  settingsHint: 'Settings can hold keys you typed in. Leave this out of a file you give to someone else. Moving to another browser: tick it, or type them again there.',
  tooBig: 'This file would be too large to import again (64 MB at most). Leave out thumbnails.',
  readOnly: 'This library was written by a newer version of Mote. Reload the page to update it, then import.',
  changed: 'The library changed while this was open. The numbers are updated: check them and press again.',
  tight: 'This browser may not have room for all of it. If it does not fit, nothing is changed.',
  noDetail: 'File lists and thumbnails are not kept between visits here, so only part of this file will stay.',
  newer: 'Made by a newer version of Mote: anything this version does not know is left out.',
  backup: 'save a backup of this library first',
  keysHint: 'Writes the keys you typed in as they are: whoever has the file can use them. Moving to another browser: tick it, or type them again there. Asked again for each file.',
  backupMarks: 'It includes your bookmarks, highlights and notes.',
  backupKeys: 'Keys your plugins mark as secret are left out.',
  backupSettings: 'It includes your plugins’ settings, which can hold keys you typed in: keep that file to yourself.',
  backupFailed: 'The backup could not be made, so nothing was replaced.',
  full: 'Not imported: this browser’s storage is full. Nothing was changed. Leave out thumbnails, or remove torrents first.',
  fullStuck: 'Not imported: this browser’s storage is full. Reload the page; what was saved before is still there.',
  undoBooks: 'It does not take back the places in books.',
  undoMarks: 'It does not take back the marks in books.',
  undoBoth: 'It does not take back the places and marks in books.',
  undoNote: 'Undo stays here until you reload or leave Mote.',
  pluginsLead: 'Plugins are never installed with an import. Review each one. It gets updates only once you add its repository under plugins.',
  settingsTitle: 'use the file’s settings?',
  modeAdd: 'Nothing here is removed. Where both have a torrent, the newer copy is kept and progress from both is combined.',
  oneAtATime: name => `One library file at a time. Opening ${name}.`,
  reading: name => `Reading ${name}…`,
  importing: (n, total) => `Importing ${num(n)} of ${num(total)}…`,
  saved: name => `Saved ${name} to your downloads.`,
  buildFailed: msg => `The file could not be made: ${msg}.`,
  settingsBody: (name, keys = false) => `Replaces ${name}’s current settings with the ones in the file.` + (keys ? ' A key you typed in here stays.' : '')
}

/** What an export takes until the user says otherwise. */
export const EXPORT_DEFAULTS = { progress: true, edits: true, marks: true, art: true, plugins: true, settings: false, keys: false }
/** The export rows: label, count and size of each part, and whether it can be chosen. m: measure(). needs: the part it goes with. */
export function exportRows (m) {
  const row = (id, label, part, fixed = false) => ({ id, label, n: part.n, count: part.n ? num(part.n) : '0', size: part.n ? fmtBytes(part.bytes) : '—', off: !part.n, fixed })
  return [
    row('torrents', 'torrents and file lists', m.torrents, true),
    row('progress', 'progress and watched', m.progress),
    row('edits', 'edits', m.edits),
    ...(m.marks?.n ? [{ ...row('marks', FILE_TEXT.label, m.marks), hint: FILE_TEXT.hint }] : []),
    row('art', 'thumbnails', m.art),
    row('plugins', 'plugins', m.plugins),
    { ...row('settings', 'their settings', m.settings), hint: m.settings.unmarked ? IO_TEXT.settingsHint : null, needs: 'plugins' },
    ...(m.keys?.n ? [{ ...row('keys', 'with keys', m.keys), hint: IO_TEXT.keysHint, needs: 'plugins' }] : [])
  ]
}
/**
 * How an export row is drawn. parts: the user's ticks, never changed here: an empty part is only drawn off,
 * so a first plugin installed later is in the file without another press.
 */
export function exportTick (r, parts) {
  const off = r.off || (!!r.needs && !parts[r.needs])
  return { off, on: r.fixed || (!off && !!parts[r.id]) }
}
/** The rows that are drawn: all of them beside torrents, and without any those that hold something. rows: exportRows(). */
export function exportShown (rows) {
  const some = id => rows.some(r => r.id === id && !r.off)
  return rows.filter(r => some('torrents') || (r.id !== 'torrents' && (!r.off || some(r.needs))))
}
/** What goes into the file: exactly what has a tick in a row that is drawn. shown: exportShown(); parts: the user's ticks. */
export const exportParts = (shown, parts) => Object.fromEntries(Object.keys(EXPORT_DEFAULTS).map(id => [id, shown.some(r => r.id === id && exportTick(r, parts).on)]))
/** What the backup before a replace says about what is in it. installed: host.list() rows; marks: are there marks in books. */
export function backupNotes (installed, marks = false) {
  const all = installed.map(p => splitSettings(p.rec))
  return [
    marks && IO_TEXT.backupMarks,
    all.some(s => Object.keys(s.open).length) && IO_TEXT.backupSettings,
    all.some(s => Object.keys(s.keys).length) && IO_TEXT.backupKeys
  ].filter(Boolean)
}
/** The save button's label. bytes: the packed file's length, or null while it is being made. */
export const saveLabel = bytes => bytes == null ? 'preparing…' : 'save file · ' + fmtBytes(bytes)

const list = items => ({ names: items.slice(0, LIST_MAX).map(x => x.text), more: items.length > LIST_MAX ? `and ${num(items.length - LIST_MAX)} more` : null })
const WHAT_WORDS = { name: 'names on', 'file list': 'file lists on', progress: 'progress on', edits: 'edits on', details: 'details on', thumbnails: 'thumbnails for' }

function madeWords (meta) {
  if (meta.legacy || !meta.made) return 'older format'
  return 'made ' + new Date(meta.made).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * Every string of the preview. meta: unpack()'s, with `dropped`; fileCounts: countParts() of the
 * file; localParts: { progress, edits } this library has data for; status: { detail, readOnly }.
 */
export function previewModel (p, meta, { fileName = '', fileBytes = 0, fileCounts = { progress: 0, edits: 0, art: 0 }, localParts = {}, tight = false, detail = 'idb' } = {}) {
  const rows = []
  const pls = p.lists || { put: [], remove: [], stay: 0 }
  const updWords = Object.keys(WHAT_WORDS).map(w => [w, p.updates.filter(u => u.what.includes(w)).length]).filter(([, n]) => n).map(([w, n]) => WHAT_WORDS[w] + ' ' + num(n)).join(' · ')
  if (p.adds.length) rows.push({ verb: 'add', n: num(p.adds.length), words: 'new here', ...list(p.adds.map(a => ({ text: a.name }))) })
  if (p.mode === 'replace') {
    if (p.updates.length) rows.push({ verb: 'replace', n: num(p.updates.length), words: 'with the file’s copy', ...list(p.updates.map(u => ({ text: u.name }))) })
    if (p.removes.length) rows.push({ verb: 'remove', n: num(p.removes.length), words: 'not in the file', bad: true, ...list(p.removes.map(r => ({ text: r.name }))) })
  } else {
    if (p.updates.length) rows.push({ verb: 'update', n: num(p.updates.length), words: updWords, ...list(p.updates.map(u => ({ text: u.name + ' — ' + u.what.join(', ') }))) })
    if (p.same) rows.push({ verb: 'leave', n: num(p.same), words: 'already the same', names: null, more: null })
  }
  // a key of their own: another row can have the same verb
  const few = items => plural(items.length, 'playlist').replace(/^\d+ /, '')
  const fresh = pls.put.filter(l => !l.here); const over = pls.put.filter(l => l.here)
  if (fresh.length) rows.push({ key: 'lists', verb: 'add', n: num(fresh.length), words: few(fresh) + ' new here', ...list(fresh.map(l => ({ text: l.name }))) })
  if (over.length) rows.push({ key: 'overlists', verb: 'replace', n: num(over.length), words: few(over) + (p.mode === 'replace' ? ' with the file’s copy' : ' with the file’s newer copy'), ...list(over.map(l => ({ text: l.name }))) })
  if (pls.remove.length) rows.push({ key: 'nolists', verb: 'remove', n: num(pls.remove.length), words: few(pls.remove) + ' not in the file', bad: true, ...list(pls.remove.map(l => ({ text: l.name }))) })
  const n = p.adds.length + p.updates.length
  const pl = pls.put.length
  const books = p.books?.length || 0
  if (books) rows.push({ key: 'books', verb: 'add', n: num(books), words: books === 1 ? 'place in a book' : 'places in books', ...list(p.books.map(b => ({ text: b.ti || 'a book without a title' }))) })
  const marks = marksTaken(p)
  const nothing = p.mode === 'add' && n === 0 && !pl && !books && !marks
  const dropped = meta.dropped || {}
  const left = [dropped.pictures && plural(dropped.pictures, 'picture'), dropped.trackers && plural(dropped.trackers, 'tracker'), dropped.plugins && plural(dropped.plugins, 'plugin'), dropped.lists && plural(dropped.lists, 'playlist'), dropped.items && plural(dropped.items, 'item'), dropped.marks && plural(dropped.marks, 'mark').replace(/^\d+/, num(dropped.marks))].filter(Boolean)
  const notices = []
  if (p.mode === 'replace' && localParts.progress && !meta.parts.includes('progress')) notices.push('This file has no progress or watched marks. Replacing removes yours.')
  // a file's edits can be playlists alone: then what replaces the edits here is still nothing
  const onlyLists = fileCounts.lists > 0 && !fileCounts.edits && !!p.cols && !p.cols.length
  if (p.mode === 'replace' && localParts.edits && (onlyLists || !meta.parts.includes('edits'))) notices.push('This file has no edits. Replacing removes yours.')
  if (detail !== 'idb') notices.push(IO_TEXT.noDetail)
  if (tight) notices.push(IO_TEXT.tight)
  const take = [
    fileCounts.progress > 0 && { id: 'progress', label: 'progress and watched', count: plural(fileCounts.progress, 'file').replace(/^\d+/, num(fileCounts.progress)) },
    (fileCounts.edits > 0 || fileCounts.lists > 0) && { id: 'edits', label: 'edits', count: [fileCounts.edits > 0 && plural(fileCounts.edits, 'file').replace(/^\d+/, num(fileCounts.edits)), fileCounts.lists > 0 && plural(fileCounts.lists, 'playlist')].filter(Boolean).join(' · ') },
    fileCounts.art > 0 && { id: 'art', label: 'thumbnails', count: num(fileCounts.art) }
  ].filter(Boolean)
  const stay = pls.stay ? ` Your ${plural(pls.stay, 'playlist')} ${pls.stay === 1 ? 'stays' : 'stay'}.` : ''
  const removeWords = (p.outside === 0 ? 'This library becomes the file.' : `This library becomes the file. ${plural(p.outside, 'torrent').replace(/^\d+/, num(p.outside))} here that ${p.outside === 1 ? 'is' : 'are'} not in the file ${p.outside === 1 ? 'is' : 'are'} removed.`) + stay
  return {
    name: plainName(fileName).slice(0, 80),
    made: madeWords(meta),
    size: fmtBytes(fileBytes),
    newer: meta.newer ? IO_TEXT.newer : null,
    total: plural(p.total, 'torrent').replace(/^\d+/, num(p.total)),
    kinds: kindsLine(p.kinds),
    left: left.length ? `Left out: ${left.length > 1 ? left.slice(0, -1).join(', ') + ' and ' + left.at(-1) : left[0]} that ${left.length === 1 && /^1 /.test(left[0]) ? 'was' : 'were'} not usable.` : null,
    lead: nothing || (p.mode === 'add' && !rows.length) ? (marks || (p.marks && !p.marks.on && p.marks.fresh + p.marks.gone) ? 'Everything else in this file is already here.' : 'Everything in this file is already here.') : 'in this library it would',
    rows,
    take,
    // drawn apart from what is taken unasked: its ticks start off
    marks: p.marks
      ? {
          line: FILE_TEXT.brings(p.marks),
          add: p.marks.fresh || p.marks.gone ? { label: FILE_TEXT.add, note: FILE_TEXT.note } : null,
          here: nothing || p.marks.fresh || p.marks.gone ? null : FILE_TEXT.here,
          back: p.marks.gone ? { line: FILE_TEXT.gone(p.marks.gone), label: FILE_TEXT.back } : null
        }
      : null,
    modes: [
      { id: 'add', label: 'add to this library', words: IO_TEXT.modeAdd },
      { id: 'replace', label: 'replace this library', words: removeWords }
    ],
    backupOffer: p.mode === 'replace',
    notices,
    button: p.mode === 'replace'
      ? { label: 'replace library', disabled: false, danger: true }
      : nothing ? { label: 'nothing to import', disabled: true, danger: false } : { label: 'import ' + [(n || !(pl || books || marks)) && plural(n, 'torrent').replace(/^\d+/, num(n)), pl && plural(pl, 'playlist'), !n && !pl && books && plural(books, 'place') + (books === 1 ? ' in a book' : ' in books'), !n && !pl && marks && plural(marks, 'mark').replace(/^\d+/, num(marks))].filter(Boolean).join(' and '), disabled: false, danger: false }
  }
}

/** The line after an import. undoable: the undo record is kept. waiting: applyImport's, playlists there was no room to store. marks: markfile.js takeMarks's. */
export function resultModel (p, undoable = true, waiting = 0, marks = null) {
  const part = (n, w) => n ? num(n) + ' ' + w : null
  const pl = [p.lists?.put.length || p.lists?.remove.length ? 'playlists changed' : null, part(p.books?.length, p.books?.length === 1 ? 'place in a book' : 'places in books'), part(marks?.added, marks?.added === 1 ? 'mark' : 'marks')].filter(Boolean).join(' · ') || null
  const line = p.mode === 'replace'
    ? 'Library replaced. ' + ([part(p.adds.length, 'added'), part(p.updates.length, 'replaced'), part(p.removes.length, 'removed'), pl].filter(Boolean).join(' · ') || 'Nothing changed') + '.'
    : 'Imported. ' + ([part(p.adds.length, 'added'), part(p.updates.length, 'updated'), pl].filter(Boolean).join(' · ') || 'Nothing changed') + '.'
  const lost = waiting ? ` This browser has no room to store ${plural(waiting, 'playlist')}: ${waiting === 1 ? 'it is' : 'they are'} here only until you close or reload Mote.` : ''
  const stays = p.books?.length && marks?.added ? IO_TEXT.undoBoth : p.books?.length ? IO_TEXT.undoBooks : marks?.added ? IO_TEXT.undoMarks : ''
  return { line: line + lost + (marks ? takenWords(marks) : ''), note: undoable ? [IO_TEXT.undoNote, stays].filter(Boolean).join(' ') : null, undo: undoable }
}
/** The line after an undo. skipped: undoBatch's. */
export function undoneText (skipped, { books = 0, marks = 0 } = {}) {
  const stay = [books && 'places', marks && 'marks'].filter(Boolean).join(' and ')
  return (skipped ? `Undone, except ${plural(skipped, 'torrent')} that changed since the import.` : 'Undone. The library is as it was.') + (stay && ` The ${stay} in books stay.`)
}

/* ------------------------------------------------------------------ plugins */

/** A file's plugin entry checked through fromZip (r): the package it says it is? -> { ok, error } */
export function zipCheck (entry, r) {
  if (entry.error) return { ok: false, error: entry.error }
  if (!r?.ok) return { ok: false, error: r?.errors?.[0] || 'the package could not be read' }
  if (r.pkg.sha256 !== entry.sha256) return { ok: false, error: 'the package does not match its checksum' }
  if (r.pkg.manifest.id !== entry.id) return { ok: false, error: 'the package is a different plugin' }
  return { ok: true, error: null }
}

/** zipCheck with, for a package that passed, its manifest: what it asks for is read there, not from the file's words. */
export function entryCheck (entry, r) {
  const c = zipCheck(entry, r)
  return c.ok ? { ...c, manifest: r.pkg.manifest } : c
}

// What a plugin asks for in a few words, the weightiest first. `net` is said by its sites.
export const ASK_WORDS = {
  'library.write': 'adds to your library',
  'library.read': 'sees your library',
  'player.control': 'controls playback',
  'cache.write': 'fetches files to disk',
  networks: 'uses networks through your bridge',
  proxy: 'tests free proxies, which see your address',
  open: 'opens torrents',
  trackers: 'uses its own trackers',
  health: 'asks public trackers',
  'cache.read': 'sees what is on disk',
  'player.read': 'sees what is playing',
  media: 'sorts your library',
  'player.subtitles': 'shows subtitles',
  search: 'adds search results',
  storage: 'keeps its own data',
  ui: 'adds its own screens',
  visuals: 'adds pictures to the music player'
}
const ASK_MAX = 3
/** "2 sites · sees your library · 1 more". The consent dialog says all of it. */
export function askWords (manifest) {
  const { permissions = [], hosts = [] } = manifest
  const words = Object.keys(ASK_WORDS).filter(p => permissions.includes(p)).map(p => ASK_WORDS[p])
  // a wildcard is every site under a name, so the count is only the least it may reach
  const sites = hosts.length ? (hosts.some(x => x.startsWith('*.')) ? 'any site under ' + plural(hosts.length, 'address', 'addresses') : plural(hosts.length, 'site')) : null
  const more = words.length - ASK_MAX
  return [sites, ...words.slice(0, ASK_MAX), more > 0 && `${more} more`].filter(Boolean).join(' · ') || 'asks for no access'
}

/**
 * The rows of "plugins in this file". installed: host.list() rows; checks: Map(id -> entryCheck()).
 * keys: said when a key has to be typed in again after this; asks: what it may do; from: where the file says it came from (its word only, so it is worded so).
 * action: 'review' (the consent dialog), 'settings' (use the file's settings) or null.
 */
export function pluginRows (filePlugins, installed, checks) {
  return filePlugins.map(e => {
    const base = { id: e.id, key: 'io:' + e.id, name: plainName(e.name).slice(0, 80), version: plainName(e.version).slice(0, 32) }
    const c = checks.get(e.id)
    if (!c?.ok) return { ...base, text: 'failed the checks: ' + (c?.error || 'not checked'), action: null, failed: true }
    // what the package says of itself: the file's own words for it are a stranger's
    const m = c.manifest
    if (m) Object.assign(base, { name: plainName(m.name).slice(0, 80), version: m.version, asks: askWords(m) })
    const from = sourceText(e.source)
    if (from !== 'unknown source') base.from = 'the file says it came from: ' + from
    const cur = installed.find(p => p.id === e.id)?.rec
    // another package of an installed plugin does not get the keys typed in here (carrySettings)
    const plan = m && cur && cur.sha256 !== e.sha256 ? updatePlan(cur, m, { kind: 'library' }, e) : null
    const again = plan ? [...plan.lost, ...plan.absent] : cur ? retypeOf(cur, [], cur.settings || {}, m) : keysMissing(m, e.settings, e.left)
    if (again.length) base.keys = againWords(again.length)
    if (!cur) return { ...base, text: 'not installed here', action: 'review' }
    if (cur.sha256 === e.sha256) {
      const differ = !!m && Object.keys(settingsToTake(m, e.settings, cur)).length > 0
      return { ...base, text: 'installed, same package', action: differ ? 'settings' : null }
    }
    const cmp = compareVersions(base.version, cur.version)
    const text = cmp > 0 ? `newer than installed (${cur.version})` : cmp < 0 ? `older than installed (${cur.version})` : `a different copy of ${cur.version}`
    return { ...base, text, action: 'review' }
  })
}

export { countParts }
