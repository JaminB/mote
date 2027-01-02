// The reader's bookmarks, highlights and notes: the ribbon, the small bar over chosen words, the card of a note, the lists
// beside **contents**. What is stored, and which copy of a mark holds, is bookmarks.js's; the words are markwords.js's.
//
// A highlight is drawn over the frame, in boxes the frame measured, never into the book. It is drawn once it is stored:
// where it cannot be, it is taken back out of memory and the page says so, so nothing stands there as if it were kept.
import { h } from './ui.js'
import { putMark, takeAway, markId, MARK_LIMITS } from './bookmarks.js'
import { putRows } from './markfile.js'
import { shownText } from './bookfind.js'
import { MARK_TEXT, countMarks, countLine, markLine, isBookmark, noteIn } from './markwords.js'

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
 *   page(): { pages (bookframe.js), tree: the open piece, start: characters before its chapter, place: of the open page } or null
 *   facts(): { n, toc } once the book is counted, else null; goTo(c, then), search(text), copy(text)
 *   card(kind, title, onShut, ...kids), shut(), say(text): a line at the foot, told(text): for a screen reader
 *   button(label, run, { go, link, k }), lists(): the sheet with the lists is drawn again if it is open
 */
export function createReaderMarks (env) {
  const { store, id, now = Date.now, timers = globalThis } = env
  const inner = h('div', { class: 'in' })
  const over = h('div', { class: 'rmarks', 'aria-hidden': 'true' }, inner)
  const ribbon = h('i', { class: 'rribbon', 'aria-hidden': 'true', hidden: true })
  const bar = h('div', { class: 'rsel', role: 'toolbar', 'aria-label': 'chosen words', hidden: true })
  const toggle = h('button', { type: 'button', class: 'ric rbm', 'aria-label': 'bookmark', 'aria-pressed': 'false', data: { k: 'bookmark' }, onclick: () => { bookmark() } }, h('i', {}))
  const waiting = new Set() // ids that are being stored: not drawn yet
  const drafts = new Map() // id -> a note's text that could not be kept: it is there when the card is opened again
  let drawn = [] // [{ row, boxes }]
  let mine = [] // the rows as they were drawn last
  let sig = ''
  let held = null // what the bar is about: { from, to, text } of chosen words, or { row }
  let note = null // the open card: { mark, field, was: the note it was opened with }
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
  const said = why => why === 'failed' ? MARK_TEXT.failed : why === 'gone' ? MARK_TEXT.gone : MARK_TEXT.full
  const away = things => d => { const r = takeAway(d, things, now()); return r.ok ? r.doc : null }

  async function make (kind, c0, c1, quote) {
    const mark = markId()
    waiting.add(mark)
    const why = await change((d, seen) => putMark(d, { id: mark, kind, c0, c1, quote }, now(), seen), d => away([{ id: mark, at: d.m?.find(r => r[0] === mark)?.[4] }])(d))
    waiting.delete(mark)
    redraw()
    if (why) env.say(said(why))
    return why ? null : mark
  }
  async function remove (list) {
    const why = await change(d => takeAway(d, list.map(r => ({ id: r[0], at: r[4] })), now()), (d, seen) => putRows(d, list, now(), seen, true))
    redraw()
    if (why) env.say(why === 'failed' ? MARK_TEXT.stays : said(why))
    return !why
  }
  /** -> a promise of null or why the note is not stored. */
  const putNote = (row, text) => change(
    (d, seen) => putMark(d, { id: row[0], kind: row[1], c0: row[2], c1: row[3], quote: row[5], note: text, was: row[4] }, now(), seen),
    (d, seen) => putRows(d, [row], now(), seen, true))

  /* ------------------------------------------------------------- bookmarks */

  const canMark = () => { const p = env.page(); return !!p && p.place != null && env.facts()?.n !== 0 }
  const hereMarked = (all = rows()) => {
    const p = env.page()
    return p ? all.filter(r => isBookmark(r) && (r[2] === p.place || p.pages.shows(r[2] - p.start))) : []
  }
  let busy = false
  async function bookmark () {
    if (busy || !canMark()) return false
    busy = true
    const p = env.page()
    const on = hereMarked()
    if (on.length) { if (await remove(on)) env.told('bookmark taken off') } else {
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
    bar.replaceChildren(...buttons.map(([label, run, k]) => h('button', { type: 'button', data: { k }, onclick: run }, label)))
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
    const same = rows().find(r => r[1] === 2 && r[2] === c0 && r[3] === c1)
    if (same) { aboutRow(same, touch); return }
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
      ['search', () => { release(); env.search(words.text.replace(/\s+/g, ' ').slice(0, 200)) }, 'search'])
  }
  function aboutRow (row, touch = false) {
    const p = env.page()
    showBar({ row }, p.pages.boxes(row[2] - p.start, row[3] - p.start), touch,
      ['note', () => { release(); openNote(row[0]) }, 'note'],
      ['remove', () => { release(); const r = find(row[0]); if (r) remove([r]) }, 'remove'])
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
    const row = find(mark)
    if (!row) return
    const was = noteIn(row)
    const field = h('textarea', { class: 'rfield', rows: '4', maxlength: String(NOTE.most), 'aria-label': 'your note', data: { k: 'note' } })
    field.value = drafts.get(mark) ?? was
    const left = h('span', { class: 'small rleft', role: 'status' })
    const why = h('p', { class: 'small rfail', role: 'alert', hidden: true })
    const save = env.button('save', () => { settle() }, { go: true, k: 'save' })
    const mine = { mark, field, was, row }
    const count = () => {
      const n = field.value.length
      left.replaceChildren(n >= NOTE.count ? `${n.toLocaleString('en-US')} of ${NOTE.most.toLocaleString('en-US')} letters` : '')
      save.disabled = n > NOTE.most
    }
    const fail = text => { why.replaceChildren(text); why.hidden = false }
    async function settle () {
      const got = await keepNote(mine)
      if (note !== mine) return
      if (got === 'both') { count(); fail(MARK_TEXT.meanwhile) } else if (got) fail(said(got)); else env.shut()
    }
    field.addEventListener('input', count)
    field.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); env.shut() } })
    count()
    // closed in any way, what was written is kept: only **remove the highlight** throws it away
    env.card('mine', 'your note', () => {
      if (note === mine) note = null
      if (!mine.over) keepOrSay(mine)
    },
    h('p', { class: 'rquote' }, row[5]), field, left, why,
    h('div', { class: 'acts' }, save, env.button('remove the highlight', () => { mine.over = true; drafts.delete(mark); env.shut(); const r = find(mark); if (r) remove([r]) }, { link: true, k: 'remove' })))
    note = mine
  }
  /**
   * Stores what stands in the field. Where the note was changed elsewhere since the card was opened, neither text replaces the
   * other: both are put into the field. -> a promise of null (kept, or nothing to keep), 'both', or why not
   */
  function keepNote (mine) {
    // one after the other: a second asking must not take the first one's unstored text for a kept one
    const run = mine.busy ? mine.busy.then(() => putDown(mine)) : putDown(mine)
    const busy = run.finally(() => { if (mine.busy === busy) mine.busy = null })
    return (mine.busy = busy)
  }
  const keepOrSay = mine => keepNote(mine).then(got => { if (got) env.say(got === 'both' ? MARK_TEXT.meanwhile : said(got)) })
  async function putDown (mine) {
    const text = mine.field.value.replace(/\r\n?/g, '\n').trim()
    const row = find(mine.mark) ?? null
    const there = row ? noteIn(row) : mine.was
    if (text === there || (text === mine.was && !drafts.has(mine.mark))) { drafts.delete(mine.mark); return null }
    if (there !== mine.was && there && text) {
      mine.field.value = there + '\n\n' + text
      mine.was = there
      drafts.set(mine.mark, mine.field.value)
      return 'both'
    }
    if (text.length > NOTE.most) { drafts.set(mine.mark, text); return 'full' }
    // one that was removed elsewhere meanwhile is made again: the reader has just written in it
    mine.row = row ?? mine.row
    drafts.set(mine.mark, text)
    const why = await putNote(mine.row, text)
    if (!why) { if (drafts.get(mine.mark) === text) drafts.delete(mine.mark); mine.was = text }
    redraw()
    return why
  }

  /* ------------------------------------------------------------- the lists */

  /** tab: 'bookmarks' or 'highlights'. */
  function list (tab) {
    const all = rows().filter(r => isBookmark(r) === (tab === 'bookmarks'))
    if (!all.length) return [h('p', { class: 'small' }, tab === 'bookmarks' ? MARK_TEXT.noBookmarks : MARK_TEXT.noHighlights)]
    const facts = env.facts()
    return [h('ul', { class: 'rl rml' }, ...all.map(r => {
      const line = markLine(r, facts, { now: now() })
      return h('li', {}, h('button', { type: 'button', disabled: !facts || null, data: { k: 'mark-' + r[0] }, onclick: () => { env.shut(); go(r[2], r[0]) } },
        h('span', { class: 'q' }, line.words), line.note && h('span', { class: 'nt' }, line.note), h('small', {}, line.small)))
    })), h('p', { class: 'small' }, countLine(countMarks(all)))]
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
      redraw()
      if (held?.row && !find(held.row[0])) shutBar()
      env.lists()
    },
    /** The page goes: what stands in an open note is kept. */
    leave () { if (note) keepOrSay(note) }
  }
}
