// The reader's bookmarks, highlights and notes: the ribbon, the small bar over chosen words, the card of a note, the lists
// beside **contents**. What is stored, and which copy of a mark holds, is bookmarks.js's; the words are markwords.js's.
//
// A highlight is drawn over the frame, in boxes the frame measured, never into the book. It is drawn once it is stored:
// where it cannot be, it is taken back out of memory and the page says so, so nothing stands there as if it were kept.
import { h } from './ui.js'
import { plural } from './format.js'
import { putMark, takeAway, markId, MARK_LIMITS } from './bookmarks.js'
import { putRows } from './markfile.js'
import { withDrafts, dropStored, stands } from './markdraft.js'
import { shownText } from './bookfind.js'
import { CLEAR_TEXT } from './markclear.js'
import { PAIR_TEXT } from './pairwords.js'
import { MARK_TEXT, countMarks, countLine, markLine, isBookmark, noteIn, plainNote, notePieces, joinNotes } from './markwords.js'

const LIST = 5000 // characters of a choice that **copy** takes
export const NOTE = { most: MARK_LIMITS.note, count: MARK_LIMITS.note - 200 }

/** The words of a piece between two counts of its chapter, without the room around them. -> { text, from, to } or null. */
export function wordsIn (tree, from, to) {
  const { segs, text } = shownText(tree)
  let out = ''
  const at = [] // the count each unit of `out` stands at
  let end = null
  for (const [n, c, len] of segs) {
    const a = Math.max(0, from - c); const b = Math.min(len, to - c)
    if (b <= a) continue
    if (end != null && n > end) { out += '\n'; at.push(c) }
    out += text.slice(n + a, n + b)
    for (let i = a; i < b; i++) at.push(c + i)
    end = n + len
  }
  const lead = out.length - out.trimStart().length
  const said = out.trim()
  return said ? { text: said, from: at[lead], to: at[lead + said.length - 1] + 1 } : null
}

/** Where the bar stands: above the words with a mouse; under a finger below them, as the system's own menu comes above. */
export function barPlace (box, bar, view, touch) {
  const gap = touch ? 44 : 10
  const fits = y => y >= 8 && y + bar.height <= view.height - 8
  const spots = touch ? [box.bottom + gap, view.height - bar.height - 16] : [box.top - gap - bar.height, box.bottom + gap]
  const top = spots.find(fits) ?? Math.max(8, view.height - bar.height - 16)
  return { top, left: Math.max(8, Math.min((box.left + box.right - bar.width) / 2, view.width - bar.width - 8)) }
}

/**
 * env: store (markstore.js), id { b, i }, naming(doc, seen), now, timers, view { width(), height() }
 *   drafts (markdraft.js); file(): saves the marks as a text file, where that can be done here
 *   page(): { pages (bookframe.js), tree: the open piece, start: characters before its chapter, place: of the open page } or null
 *   facts(): { n, toc } once the book is counted, else null; goTo(c, then), search(text), copy(text)
 *   card(kind, title, onShut, ...kids), shut(), say(text, { label, run }): a line at the foot, with a button where one is given, told(text): for a screen reader
 *   tie(c): null, or what to do when the words at c are **the place** of the recording (readlisten.js)
 *   button(label, run, { go, link, k }), lists(): the sheet with the lists is drawn again if it is open
 */
export function createReaderMarks (env) {
  const { store, id, drafts, now = Date.now, timers = globalThis } = env
  const inner = h('div', { class: 'in' })
  const over = h('div', { class: 'rmarks', 'aria-hidden': 'true' }, inner)
  const ribbon = h('i', { class: 'rribbon', 'aria-hidden': 'true', hidden: true })
  const bar = h('div', { class: 'rsel', role: 'toolbar', 'aria-label': 'chosen words', hidden: true })
  const toggle = h('button', { type: 'button', class: 'ric rbm', 'aria-label': 'bookmark', 'aria-pressed': 'false', data: { k: 'bookmark' }, onclick: () => { bookmark() } }, h('i', {}))
  const waiting = new Set() // ids that are being stored: not drawn yet
  let drawn = [] // [{ row, boxes }]
  let mine = [] // the rows as they were drawn last
  let sig = ''
  let held = null // what the bar is about: { from, to, text } of chosen words, or { row }
  let note = null // the open card: { mark, field, was: the note its text was written over }
  let wrote = false

  const rows = () => (store.read(id)?.m ?? []).filter(r => !waiting.has(r[0]))
  const find = mark => (store.read(id)?.m ?? []).find(r => r[0] === mark)

  /* ------------------------------------------------------------- changes */

  /** make(doc, seen) -> { ok, doc } or { ok: false, why }. -> a promise of null, or why it is not stored. */
  async function change (make, undo) {
    let out = null
    store.change(id, (d, seen) => { out = make(env.naming(d, seen), seen); return out.ok ? out.doc : null })
    if (out && !out.ok) return out.why
    if (out && await store.kept(id)) { wrote = true; return null }
    if (out) store.change(id, undo)
    return 'failed'
  }
  const said = why => MARK_TEXT[why] ?? MARK_TEXT.full
  /** Why a mark is not stored; the way out is a file of its own. */
  const sayWhy = (text, why) => env.say(text, ['failed', 'gone', 'full', 'many'].includes(why) && env.file && rows().length ? { label: MARK_TEXT.file, run: () => env.file() } : undefined)
  const away = things => d => { const r = takeAway(d, things, now()); return r.ok ? r.doc : null }

  async function make (kind, c0, c1, quote) {
    const mark = markId()
    waiting.add(mark)
    const why = await change((d, seen) => putMark(d, { id: mark, kind, c0, c1, quote }, now(), seen), d => away([{ id: mark, at: d.m?.find(r => r[0] === mark)?.[4] }])(d))
    waiting.delete(mark)
    redraw()
    if (why) sayWhy(said(why), why)
    return why ? null : mark
  }
  async function remove (list) {
    const why = await change(d => takeAway(d, list.map(r => ({ id: r[0], at: r[4] })), now()), (d, seen) => putRows(d, list, now(), seen, true))
    redraw()
    if (why) sayWhy(why === 'failed' ? MARK_TEXT.stays : said(why), why)
    else {
      for (const r of list) drafts.drop(id, r[0])
      tryAgain() // there is room now
    }
    return !why
  }
  /** texts: the note, and what has no room in it, each a mark of its own on the same words. All of it or nothing. -> a promise of null or why it is not stored. */
  function putNote (row, texts) {
    const ids = [row[0], ...texts.slice(1).map(() => markId())]
    return change((d, seen) => {
      let out = { ok: true, doc: d }
      for (let i = 0; i < ids.length && out.ok; i++) out = putMark(out.doc, { id: ids[i], kind: row[1], c0: row[2], c1: row[3], quote: row[5], note: texts[i], was: row[4] }, now(), seen)
      return out
    }, (d, seen) => {
      const more = (d.m ?? []).filter(r => ids.indexOf(r[0]) > 0).map(r => ({ id: r[0], at: r[4] }))
      return putRows((more.length && away(more)(d)) || d, [row], now(), seen, true)
    })
  }

  /* ------------------------------------------------------------- bookmarks */

  const canMark = () => { const p = env.page(); return !!p && p.place != null && env.facts()?.n !== 0 }
  const hereMarked = (all = rows()) => {
    const p = env.page()
    return p ? all.filter(r => isBookmark(r) && (r[2] === p.place || p.pages.shows(r[2] - p.start))) : []
  }
  async function putBack (list) {
    const why = await change((d, seen) => ({ ok: true, doc: putRows(d, list, now(), seen, true) }), d => away(list.map(r => ({ id: r[0], at: d.m?.find(x => x[0] === r[0])?.[4] })))(d))
    redraw()
    if (why) env.say(said(why))
  }
  let busy = false
  async function bookmark () {
    if (busy || !canMark()) return false
    busy = true
    const p = env.page()
    const on = hereMarked()
    if (on.length) {
      if (await remove(on)) {
        env.told('bookmark taken off')
        // one that stands at the beginning of this page comes back with a second press, as it was
        if (on.length > 1 || on[0][2] !== p.place) env.say(`${plural(on.length, 'bookmark')} taken off.`, { label: 'undo', run: () => { putBack(on) } })
      }
    } else {
      const words = wordsIn(p.tree, p.place - p.start, p.place - p.start + 400)?.text ?? ''
      if (await make(1, p.place, p.place, words)) env.told('bookmarked')
    }
    busy = false
    return true
  }

  /* ------------------------------------------------------------- drawn over the page */

  function place () {
    const p = env.page()
    over.hidden = !p
    if (!p) return
    const s = p.pages.spot()
    over.setAttribute('style', `left:${s.left - 14}px;top:${s.top}px;width:${s.width + 28}px;height:${s.high}px`)
    inner.setAttribute('class', s.slide ? 'in slide' : 'in')
    inner.setAttribute('style', `transform:translate(${s.x}px,${s.y}px)`)
    const on = hereMarked(mine).length > 0
    ribbon.hidden = !on
    toggle.setAttribute('aria-pressed', String(on))
    toggle.hidden = !canMark()
  }
  /** The boxes are measured again when the lines may lie elsewhere, and when the marks are others. moved: the page was only scrolled. */
  function redraw (moved = false) {
    const p = env.page()
    if (!p) { place(); return }
    if (!moved) mine = rows()
    const now2 = [p.start, p.pages.laid(), ...mine.map(r => [r[0], r[4], r.length])].join()
    if (sig !== now2) {
      sig = now2
      drawn = mine.filter(r => r[1] === 2).map(row => ({ row, boxes: p.pages.boxes(row[2] - p.start, row[3] - p.start) })).filter(x => x.boxes.length)
      inner.replaceChildren(...drawn.flatMap(({ row, boxes }) => boxes.map(b => h('i', { class: noteIn(row) ? 'n' : null, style: { left: b.left + 14 + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' } }))))
    }
    place()
  }

  /* ------------------------------------------------------------- the bar */

  function shutBar () {
    if (!held) return false
    const inside = bar.contains(bar.ownerDocument?.activeElement)
    held = null
    bar.hidden = true
    bar.replaceChildren()
    if (inside) env.focus()
    return true
  }
  /** The part of the boxes that is on the open page, in the window's own measure. */
  function inWindow (boxes) {
    const s = env.page().pages.spot()
    const seen = boxes.map(b => ({ left: s.left + s.x + b.left, top: s.top + s.y + b.top, right: s.left + s.x + b.left + b.width, bottom: s.top + s.y + b.top + b.height }))
      .filter(b => b.right > s.left - 14 && b.left < s.left + s.width + 14 && b.bottom > s.top && b.top < s.top + s.high)
    if (!seen.length) return null
    return { left: Math.min(...seen.map(b => b.left)), right: Math.max(...seen.map(b => b.right)), top: Math.min(...seen.map(b => b.top)), bottom: Math.max(...seen.map(b => b.bottom)) }
  }
  function showBar (about, boxes, touch, ...buttons) {
    held = about
    bar.replaceChildren(...buttons.map(([label, run, k, pad]) => h('button', { type: 'button', data: { k, ...(pad && { pad }) }, onclick: run }, label)))
    bar.hidden = false
    const view = { width: env.view.width(), height: env.view.height() }
    const at = barPlace(inWindow(boxes) ?? { left: 0, right: view.width, top: view.height, bottom: view.height }, { width: bar.offsetWidth || 0, height: bar.offsetHeight || 0 }, view, touch)
    Object.assign(bar.style, { left: Math.round(at.left) + 'px', top: Math.round(at.top) + 'px' })
  }
  const release = () => { env.page()?.pages.unselect(); shutBar() }

  /** Words were chosen in the book, or none any more. */
  function chosen ({ from, to, touch }) {
    const p = env.page()
    const words = p && from != null ? wordsIn(p.tree, from, to) : null
    if (!words) { if (held && !held.row) shutBar(); return }
    const c0 = p.start + words.from; const c1 = p.start + words.to
    const tie = env.tie?.(c0)
    const same = rows().find(r => r[1] === 2 && r[2] === c0 && r[3] === c1)
    if (same) { aboutRow(same, touch, tie); return }
    const keep = async () => { release(); return make(2, c0, c1, words.text) }
    const copy = async () => {
      const done = await Promise.resolve(env.copy(words.text.slice(0, LIST))).catch(() => false)
      if (held?.text !== words.text) return
      const b = bar.querySelector('[data-k=copy]')
      b.replaceChildren(done ? 'copied' : 'not copied')
      timers.setTimeout(() => { if (held?.text === words.text) release() }, 900)
    }
    showBar({ text: words.text }, p.pages.boxes(words.from, words.to), touch,
      ['highlight', () => { keep() }, 'highlight'],
      ['note', async () => { const mark = await keep(); if (mark) openNote(mark) }, 'note'],
      ['copy', copy, 'copy'],
      ['search', () => { release(); env.search(words.text.replace(/\s+/g, ' ').slice(0, 200)) }, 'search'],
      ...tieButton(tie))
  }
  const tieButton = tie => tie ? [[PAIR_TEXT.tie, () => { release(); tie() }, 'tie']] : []
  function aboutRow (row, touch = false, tie = null) {
    const p = env.page()
    showBar({ row }, p.pages.boxes(row[2] - p.start, row[3] - p.start), touch,
      ['note', () => { release(); openNote(row[0]) }, 'note'],
      ['remove', () => { release(); const r = find(row[0]); if (r) remove([r]) }, 'remove', 'no'],
      ...tieButton(tie))
  }
  /** A press on the page at x, y. -> was it on a highlight, or did it only put the bar away */
  function press (x, y, touch = false) {
    if (shutBar()) return true
    const s = env.page()?.pages.spot()
    if (!s || y == null) return false
    const px = x - s.left - s.x; const py = y - s.top - s.y
    const hit = drawn.filter(({ boxes }) => boxes.some(b => px >= b.left && px <= b.left + b.width && py >= b.top && py <= b.top + b.height))
      .sort((a, b) => (a.row[3] - a.row[2]) - (b.row[3] - b.row[2]))[0]
    if (!hit) return false
    aboutRow(hit.row, touch)
    return true
  }

  /* ------------------------------------------------------------- a note */

  function openNote (mark) {
    const draft = drafts.get(id, mark)
    const row = find(mark) ?? draft?.row
    if (!row) return
    const was = draft?.was ?? plainNote(noteIn(row))
    const field = h('textarea', { class: 'rfield', rows: '4', maxlength: String(NOTE.most), 'aria-label': 'your note', data: { k: 'note' } })
    field.value = draft?.text ?? noteIn(row)
    const left = h('span', { class: 'small rleft', role: 'status' })
    const why = h('p', { class: 'small rfail', role: 'alert', hidden: true })
    const save = env.button('save', () => { settle() }, { go: true, k: 'save' })
    const mine = { mark, field, was, row, from: draft?.text }
    const drop = env.button('remove the highlight', () => { mine.over = true; drafts.drop(id, mark); env.shut(); const r = find(mark); if (r) remove([r]) }, { link: true, k: 'remove' })
    drop.setAttribute('data-pad', 'no') // what is gone is gone: not from a remote
    const count = () => {
      const n = field.value.length
      left.replaceChildren(n >= NOTE.count ? `${n.toLocaleString('en-US')} of ${NOTE.most.toLocaleString('en-US')} letters` : '')
      save.disabled = n > NOTE.most
    }
    const fail = text => { why.replaceChildren(text); why.hidden = false }
    async function settle () {
      const got = await keepNote(mine)
      if (note !== mine) return
      count()
      if (got) fail(said(got)); else env.shut() // what did not fit is in the field, and waits once the card is closed
    }
    field.addEventListener('input', count)
    field.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); env.shut() } })
    count()
    // closed in any way, what was written is kept: only **remove the highlight** throws it away. Where the note was changed
    // elsewhere meanwhile, both texts are
    env.card('mine', 'your note', () => {
      if (note === mine) note = null
      if (!mine.over) leaveNote(mine)
    },
    h('p', { class: 'rquote' }, row[5]), field, left, why,
    h('div', { class: 'acts' }, save, drop))
    note = mine
  }
  /**
   * **save**: stores what stands in the field. Where the note was changed elsewhere since this text was begun, neither replaces the
   * other: both are put into the field, and what is saved is the reader's next press. -> a promise of null (kept, or nothing to
   * keep), 'meanwhile' or 'now' (look again), or why not
   */
  function keepNote (mine) {
    // one after the other: a second asking must not take the first one's unstored text for a kept one
    const run = mine.busy ? mine.busy.then(() => putDown(mine)) : putDown(mine)
    const busy = run.finally(() => { if (mine.busy === busy) mine.busy = null })
    return (mine.busy = busy)
  }
  /** The card or the page goes: what is in the field is stored at once, since nobody may come back to it, with what was written elsewhere. */
  const leaveNote = mine => putDown(mine, true).then(got => {
    if (!got) return
    if (MARK_TEXT[got] && !['failed', 'gone', 'full'].includes(got)) { env.say(said(got)); return }
    const what = got === 'failed' ? MARK_TEXT.unsaved : MARK_TEXT.noRoom
    if (mine.waits) env.say(what + MARK_TEXT.waits); else env.say(what + MARK_TEXT.memory, { label: MARK_TEXT.copy, run: () => { env.copy(mine.whole) } })
  })
  /** The notes that wait. Those from before the book's marks were cleared, on any device, are gone with them. */
  const waiters = () => drafts.of(id, store.read(id)?.c ?? 0)
  /** They are tried again: when the book is opened, and when a mark was removed. One whose highlight is gone is left for the reader to open. */
  let trying = false
  async function tryAgain () {
    if (trying) return
    trying = true
    for (const d of waiters()) {
      const row = find(d.row[0])
      if (!row || note?.mark === row[0]) continue
      // emptied since, and perhaps it was this text that was emptied: it waits for the reader, who finds it in the list
      if (!d.no && row[4] > d.row[4] && !noteIn(row)) continue
      const got = await putDown({ mark: row[0], field: { value: d.text }, was: d.was, row, from: d.text }, true)
      if (got === 'kept' || got === 'parts') env.say(said(got)); else if (!got) env.say(MARK_TEXT.fits)
    }
    trying = false
  }
  /** What was typed is written down before it is stored, and until it is. */
  function wait (mine, text, row, no = false) { // no: it is known that it is not stored
    mine.whole = text
    mine.waits = drafts.set(id, { text, was: mine.was, row: row.slice(0, 6), at: Math.max(Math.floor(now() / 1000), (store.read(id)?.c ?? 0) + 1), ...(no && { no: 1 }) })
  }
  /** Its waiting copy goes, but not one that another tab wrote meanwhile. */
  function letGo (mine) {
    const d = drafts.get(id, mine.mark)
    if (d && (d.text === mine.whole || d.text === mine.from)) drafts.drop(id, mine.mark)
  }
  async function putDown (mine, leaving = false) {
    const { mark, field } = mine
    const typed = plainNote(field.value)
    const row = find(mark) ?? null
    const there = row ? plainNote(noteIn(row)) : mine.was
    if (typed === there || typed === mine.was) { letGo(mine); return null }
    // all of it stands already: this tab said before that it goes, or went before it could take the draft away
    if (row && typed.length > NOTE.most && stands(rows(), { text: typed, row })) {
      field.value = mine.was = there
      drafts.drop(id, mark)
      return null
    }
    const other = there !== mine.was && there
    let text = typed
    if (other && !typed) { // emptied, but not of this text
      letGo(mine)
      if (leaving) return 'still'
      field.value = mine.was = there
      return 'now'
    }
    if (other) {
      field.value = text = joinNotes(there, typed, mine.was, row[4])
      mine.was = there
      if (text === there) { drafts.drop(id, mark); return leaving ? null : 'now' }
      if (!leaving) { wait(mine, text, row, true); return 'meanwhile' }
    }
    const texts = notePieces(text, NOTE.most)
    const before = mine.was
    // one that was removed elsewhere meanwhile is made again: the reader has just written in it
    mine.row = row ?? mine.row
    wait(mine, text, mine.row)
    // in memory it stands already: what is typed until it is stored was written over this, and a second asking finds nothing new
    mine.was = texts[0]
    if (texts.length > 1) field.value = texts[0]
    const why = await putNote(mine.row, texts)
    if (!why) { if (drafts.get(id, mark)?.text === text) drafts.drop(id, mark) } else {
      mine.was = before
      const d = drafts.get(id, mark)
      if (!mine.over && (!d || d.text === text)) wait(mine, text, mine.row, true) // a newer text may wait by now
      if (texts.length > 1) field.value = field.value === texts[0] ? text : [field.value, ...texts.slice(1)].join('\n\n')
    }
    redraw()
    return why ?? (texts.length > 1 ? 'parts' : other ? 'kept' : null)
  }

  /* ------------------------------------------------------------- the lists */

  /** tab: 'bookmarks' or 'highlights'. */
  function list (tab) {
    const { rows: known, waits } = withDrafts(rows(), waiters())
    const all = known.filter(r => isBookmark(r) === (tab === 'bookmarks'))
    if (!all.length) return [h('p', { class: 'small' }, tab === 'bookmarks' ? MARK_TEXT.noBookmarks : MARK_TEXT.noHighlights)]
    const facts = env.facts()
    return [h('ul', { class: 'rl rml' }, ...all.map(r => {
      const line = markLine(r, facts, { now: now(), waits: waits.has(r[0]) })
      return h('li', {}, h('button', { type: 'button', disabled: !facts || null, data: { k: 'mark-' + r[0] }, onclick: () => { env.shut(); if (waits.has(r[0])) { env.goTo(r[2], () => openNote(r[0])) } else go(r[2], r[0]) } },
        h('span', { class: 'q' }, line.words), line.note && h('span', { class: 'nt' }, line.note), h('small', {}, line.small)))
    })), h('p', { class: 'small' }, countLine(countMarks(all)), env.file && ' · ', env.file && env.button(CLEAR_TEXT.save, () => env.file(), { link: true, k: 'marks-file' }))]
  }
  /** To a place, and at a highlight its bar: so it can be read, noted and removed there. */
  function go (c, mark = null) {
    env.goTo(c, () => { const row = mark && find(mark); if (row && !isBookmark(row)) { aboutRow(row); bar.querySelector('button').focus() } })
  }

  return {
    layers: [over, ribbon, bar],
    bar,
    toggle,
    bookmark,
    chosen,
    press,
    list,
    go,
    shutBar,
    redraw,
    get open () { return !!held || !!note },
    /** Something was made here: then the document is to be named once the book is counted. */
    get wrote () { return wrote },
    /** The stored marks may be others. */
    news () {
      dropStored(store, drafts, [id])
      redraw()
      if (held?.row && !find(held.row[0])) shutBar()
      env.lists()
    },
    /** The first page stands: what had to wait the last time is tried again. */
    start () { tryAgain() },
    /** The page goes: what stands in an open note is kept. */
    leave () { if (note) leaveNote(note) }
  }
}
