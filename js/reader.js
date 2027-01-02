// The reader: one book in a layer over Mote. Loaded when a book is opened, never at start. What it says and decides is in
// reading.js, what the numbers mean in bookplace.js, what is kept in bookmarks.js and markstore.js; the book's own words are
// drawn in the frame of bookframe.js. Everything of the page around it (the file, the address, the library) comes as `env`.
//
// A book is a list of items (chapters); each is cut into pieces of a size the browser lays out quickly, and only the open
// piece is in the frame. The next and the one before are made ready in memory.
import { h } from './ui.js'
import { openEpub } from './epub.js'
import { openTextBook } from './booktext.js'
import { createStyles } from './bookcss.js'
import { cleanParsed, pieces, placeSvg, readTo } from './bookclean.js'
import { createFrame, hearPages, PICTURES } from './bookframe.js'
import { countBook, itemDoc, startsOf, itemOf, pieceOf, firstAt, readPlace, percent, chapterAt, chapterStep, createKeeper, readText, writeText, offeredAt } from './bookplace.js'
import { copyOffer, setPlace, setBook, setFinished, setFresh, addBack, useCopy } from './bookmarks.js'
import { otherFormat, textKind, TEXT_FILE_MAX } from './bookstart.js'
import * as R from './reading.js'
import * as S from './readset.js'
import { typePanel, contentsPanel, tabRow } from './readpanels.js'
import { createDrafts } from './markdraft.js'
import { createReaderMarks } from './readmarks.js'
import { createOffer, offerWords } from './otherplace.js'
import { bookLink, LINK_TEXT } from './booklink.js'
import { findLink, noteOf, NOTE_TEXT } from './booknote.js'
import { createFinder, FIND_TEXT } from './bookfind.js'
import { createSearch } from './readsearch.js'
import { openPicture, ZOOM } from './bookpicture.js'
import { createReadListen } from './readlisten.js'
import { createReadAlong } from './readalong.js'
import { readTiming } from './booktiming.js'
import { PAIR_TEXT } from './pairwords.js'

const MAX_FILE = 1024 ** 3
const KEEP = 4 // items held ready

const words = (text, at = null) => ({ tag: 'div', attrs: {}, children: [{ tag: 'p', attrs: {}, children: [{ text, ...(at != null && { at }) }] }] })
const isSvg = (book, name) => book.type(name) === 'image/svg+xml' || (!book.type(name) && /\.svg$/i.test(name))

/**
 * layer: the element it lives in. env:
 *   file { hash, idx, name, ext, title, torrent, size } (the last five may be known later), way() -> the facts of wayWords, with `whole` once it can be read, and `fail`, a sentence
 *   read(start, length, signal), marks (markstore.js), texts (createTexts), sign (bookstart.js createSign), digest or undefined
 *   drafts (markdraft.js); saveMarks({ n, toc } or null): the marks as a text file
 *   told(), tell(): was the first-time card seen; memory: places are not kept; again: without a bridge, what becomes of the book once Mote is closed
 *   opened(title): the first page stands -> a promise of a line to say, or nothing
 *   vertical(): said once; onKey(ev): a key pressed in the book, as the page's own keys are heard -> was it used
 *   start(): fetch what is missing (again); close(), browse(), showFile() (fileWords: what its button says), saveCopy(), onTitle(text), onPlace()
 *   crashed: this book broke the page the last time. view: { width(), height(), still() }, timers, now, frame: a stand-in in tests
 *   lost(text): what has to be said although the reader is gone
 *   copy(text) -> a promise of whether it is on the clipboard; site: the host name Mote is on, which no link of a book may open
 *   prefs { read(), write(text), speed(), setSpeed(n), lay(), setLay(on) }: what this browser chose (lay: this book in its own layout) and how fast it reads; wake(): a screen lock,
 *   where the browser has one; screen { is(), toggle() }: full screen, null where there is none
 *   listen: the book's recording (readlisten.js), null without one
 * moved(): the place or the chapter shown may be another
 * -> { act(name): also 'no' where a press by name is refused and 'edge' where there is nothing to do, told(): what a remote
 * is told of the book, at(): what is on the screen, news(): the marks changed, maybe by another device, openAt(c, how), leave(), destroy() }
 */
export function mountReader (layer, env) {
  const { file, timers = globalThis, now = Date.now, frame: makeFrame = createFrame } = env
  const id = { b: file.hash, i: file.idx }
  const key = file.hash + ':' + file.idx
  const over = new AbortController()
  let gone = false
  let book = null
  let list = { contents: [], pages: [] }
  let frame = null
  let known = null // what countBook found, once it is done
  let sums = [] // characters of each item, as far as counted
  let pos = null // { item, piece, pieces }: what the frame shows
  let anchor = null // the character of the item the open page begins with; null: a page without text
  let shape = null
  let even = { on: false, can: false, why: '' }
  let work = Promise.resolve()
  let waiting = 0
  let owed = false // a turn whose place could not be counted yet
  let moved = false // a page was turned or jumped to since opening
  let doubt = null // the stored place, while the count has yet to say whether it is this book's
  let ended = false
  let atEnd = false // the last page of the book is open
  let agreed = { fixed: false, holes: false }
  let uiTimer = null
  let restTimer = null
  let tick = null
  const prefs = env.prefs ?? {}
  let set = S.readSettings(prefs.read?.())
  let lay = !!prefs.lay?.()
  let styles = null // the book's style sheets, asked for only while its layout or its letters are used
  const letters = () => set.letters === 'own' && !book?.fonts.length ? 'serif' : set.letters
  const own = () => ({ layout: lay, letters: letters() === 'own', colors: set.paper === 'paper' })
  const speed = S.createSpeed({ stored: prefs.speed?.(), save: n => prefs.setSpeed?.(n) })
  const ways = S.createBack()
  const awake = S.createAwake({ request: env.wake, timers, on: () => set.awake })
  const seen = layer.ownerDocument ?? globalThis.document
  const onSeen = () => { if (seen.visibilityState === 'visible') { awake.look(); along?.look() } }
  seen?.addEventListener?.('visibilitychange', onSeen)
  let since = null // when the open page came, and where it begins: for the reading speed
  let from = null
  let dragging = null // the place the line is dragged to, while it is
  const canBreak = new Map() // language -> does this browser break its words
  let settle = null // one long page: the wait until a scroll is over
  let picture = null // a picture of the book, open alone
  let finder = null // the book's search, made at the first one
  let counted // settles when the whole book is counted
  const whenCounted = new Promise(resolve => { counted = resolve })
  let stepping = false // from one hit to the next: the way back stays where the search began
  let offered = 0 // the newest place of another device that was offered before
  let asked = null // { c, link, done }: a place the book is to be opened at, apart from the reader's own
  let held = null // the reader's own page, while a share link's place is shown and nothing was read from there
  layer.setAttribute('data-paper', set.paper)

  /* ------------------------------------------------------------- what stands around the book */

  const button = (label, run, { go = false, link = false, k = null } = {}) => h('button', { type: 'button', class: link ? 'rlk' : go ? 'rbtn go' : 'rbtn', onclick: run, data: k ? { k } : {} }, label)
  const stage = h('div', { class: 'rstage', onclick: ev => { if (ev.target === stage && shown?.kind === 'end') shutCard() } }) // the page is not there then
  const headLine = h('div', { class: 'rhead', 'aria-hidden': 'true' })
  // the way back stands where the chapter's name does, until it is pressed or three pages were turned
  const backBtn = () => { const b = button('', () => act('way'), { k: 'way' }); b.setAttribute('class', 'rway2'); b.hidden = true; return b }
  const formBtn = () => { const b = button('', () => cycleFoot(), { k: 'foot' }); b.setAttribute('class', 'rform'); return b }
  const footName = h('span', { class: 'rname', 'aria-hidden': 'true' }); const footForm = formBtn(); const footBack = backBtn()
  const footLine = h('div', { class: 'rfoot' }, footName, footBack, footForm)
  const barTitle = h('b', {}); const barChapter = h('span', {})
  const more = button('\u22ef', () => showMore(), { k: 'about' })
  more.setAttribute('aria-label', 'more')
  const back = button('\u2039', () => env.close(), { k: 'close' })
  back.setAttribute('aria-label', 'close the book')
  for (const b of [back, more]) b.setAttribute('class', 'ric')
  const words2 = long => [env.listen && button(long ? PAIR_TEXT.listen : PAIR_TEXT.short, () => act('listen'), { k: 'listen' }), button('contents', () => act('contents'), { k: 'contents' }), button('search', () => act('search'), { k: 'search' }), button('type', () => act('type'), { k: 'type' })].filter(Boolean).map(b => { b.setAttribute('class', 'rw'); return b })
  const notes = createReaderMarks({
    store: env.marks,
    id,
    naming: (d, seen) => naming(d, seen),
    now,
    timers,
    view: env.view,
    page: () => { const start = pos && !gone ? startNow() : null; return start == null ? null : { pages: frame.pages, tree: pos.tree, start, place: anchor == null ? null : placeNow() } },
    facts: () => known,
    goTo: (c, done) => { unmark(); then(async () => { await jumpTo(c); if (!gone) done() }) },
    search: text => { search.ask(text); showSearch() },
    copy: text => env.copy?.(text),
    card: (kind, title, run, ...kids) => { showCard(kind, true, title, ...kids); closing = run },
    shut: () => shutCard(),
    focus: () => layer.focus({ preventScroll: true }),
    drafts: env.drafts ?? createDrafts([]),
    file: env.saveMarks && (() => env.saveMarks(known)),
    say (text, act) {
      if (gone) { env.lost?.(text, act); return }
      park()
      lines.unshift({ kind: 'mark', text, buttons: [button('fine', shutCard), ...(act ? [button(act.label, () => { shutCard(); act.run() }, { link: true, k: act.label === 'undo' ? 'undo' : 'act' })] : [])] })
      if (shown && !shown.modal) shutCard(); else nextLine()
    },
    told: text => setText(said, text),
    button,
    tie: c => aloud?.tie(c),
    lists: () => { if (shown?.kind === 'contents' && tab !== 'contents') drawContents() }
  })
  const top = h('div', { class: 'rbar t', role: 'toolbar', 'aria-label': 'book' }, h('div', { class: 'in' }, back, h('div', { class: 'bk' }, barTitle, barChapter), h('span', { class: 'sp' }), h('div', { class: 'rwords wide' }, ...words2(true)), notes.toggle, more))
  // the line for the whole book: a range the finger drags, over what is drawn
  const fill = h('i', { class: 'fill' }); const knob = h('i', { class: 'kn' }); const ticks = h('span', { class: 'tr' }); const was = h('i', { class: 'was', hidden: true })
  const drawing = h('span', { class: 'rdraw', 'aria-hidden': 'true' }, ticks, fill, was, knob)
  const range = h('input', { type: 'range', min: '0', max: '1000', step: '1', 'aria-label': 'place in the whole book' })
  const bubble = h('span', { class: 'rbubble', 'aria-hidden': 'true', hidden: true })
  const line = h('div', { class: 'rsl' }, drawing, range, bubble)
  range.addEventListener('input', () => { timers.clearTimeout(uiTimer); uiTimer = null; drag(+range.value / 1000) })
  range.addEventListener('change', () => drop())
  range.addEventListener('pointerup', () => layer.focus({ preventScroll: true })) // the arrows turn pages again
  const metaName = h('span', { class: 'rname' }); const metaForm = formBtn(); const metaBack = backBtn(); const metaPrint = h('span', { class: 'rprint' }); const metaNum = h('span', {}); const metaPct = h('span', {}, metaPrint, metaNum)
  const prevChapter = button('previous chapter', () => act('chapter-prev'), { link: true, k: 'chapter-prev' })
  const foot = h('div', { class: 'rbar b' }, h('div', { class: 'in' }, line, h('div', { class: 'rmeta' }, h('span', { class: 'lead' }, metaName, metaBack, metaForm), metaPct),
    h('div', { class: 'rchap' }, prevChapter, button('next chapter', () => act('chapter-next'), { link: true, k: 'chapter-next' })),
    h('div', { class: 'rwords narrow' }, ...words2(false))))
  const said = h('p', { class: 'sr', role: 'status', 'aria-live': 'polite' })
  const card = h('div', { class: 'rcard', role: 'group', hidden: true })
  const mid = h('div', { class: 'rmid' })
  const bars = [top, foot]
  for (const b of bars) b.hidden = true
  const aloud = env.listen && createReadListen({
    env: env.listen,
    page: () => openPage(),
    known: () => known,
    lang: () => book.details.language ?? '',
    lines: (from, to, whole) => { const c = startsOf(sums.slice(0, pos.item))[pos.item]; return frame.pages.lines(from - c, to - c, whole) },
    now,
    jump: (c, done) => { unmark(); then(async () => { const was = placeNow(); const to = itemOf(known.s, c); if (to && !(to.item === pos.item && to.at >= frame.pages.first() && to.at <= (frame.pages.last() ?? -1))) await jumpTo(c); if (!gone) done(placeNow() !== was) }) },
    back: () => act('way'),
    own: () => env.marks.read(id)?.own ?? null,
    since: () => { const t = env.marks.read(id); return (t?.own ?? t?.place)?.[2] ?? 0 },
    other: () => offer.due(),
    answered: at => offer.drop(at),
    chapter: c => chapterOf(c),
    along: () => along,
    card: (...of) => { controls(false); showCard(...of); return card },
    shut: () => shutCard(),
    say: (...of) => sayLine(...of),
    button,
    acts: (...of) => acts(...of),
    height: () => env.view.height()
  })
  // the recording plays while the pages are open
  const along = env.listen && createReadAlong({
    env: env.listen,
    page: () => openPage(),
    room: (less = 0) => { const n = (pos.piece < pos.pieces - 1 ? pos.firsts[pos.piece + 1] : sums[pos.item] ?? 0) - pos.firsts[pos.piece]; const p = openPage(); return Math.max(n / Math.max(1, frame.pages.count()), p ? p.end - p.c + 1 : 0) * (1 - less / shape.high) },
    known: () => known,
    lang: () => book.details.language ?? '',
    chapter: c => chapterOf(c),
    mark: span => { if (pos) aloud.mark(span) },
    go: (c, still) => new Promise((resolve, reject) => then(() => still() && !gone ? turnTo(c).then(() => resolve(true), err => { if (!gone) console.warn('reader', err); reject(err) }) : resolve(false), true)),
    jump: c => { unmark(); then(() => jumpTo(c)) },
    free: () => !!pos && !shown?.modal && !aloud.stands(shown?.kind) && !picture && dragging == null && !notes.open && settle == null,
    here: () => placeNow(),
    fit: had => { layer.style.setProperty('--r-along', along.high + 'px'); if (had) rescue(); fit() },
    left: c => { ways.jumped(c); drawPlace() },
    seen: () => !!pos && !gone && seen?.visibilityState !== 'hidden',
    button,
    timers,
    now
  })
  layer.replaceChildren(stage, ...(aloud ? [aloud.layer] : []), ...notes.layers, headLine, footLine, mid, top, foot, ...(along ? [along.el] : []), card, said)
  const setText = (el, text) => { if (el.textContent !== text) el.replaceChildren(text) }

  let shown = null // the card: { kind, modal }
  let saying = null // the line that stands in it
  let closing = null // what is to be done when it goes
  const closed = () => { const run = closing; closing = null; run?.() }
  const SHEETS = ['type', 'contents', 'search']
  /** Another card takes the place of the line that stands there: the line comes again once that one is closed. */
  function park () {
    if (!shown || !saying) return
    const line = saying; const at = placeNow()
    saying = null
    if (line.kind === 'offer') closing = null // it was not answered
    lines.unshift({ ...line, holds: () => line.kind === 'offer' || line.kind === 'mark' || placeNow() === at })
  }
  function showCard (kind, modal, title, ...kids) {
    park()
    closed()
    notes.shutBar()
    if (!modal && card.contains(layer.ownerDocument?.activeElement)) layer.focus({ preventScroll: true })
    shown = { kind, modal }; saying = null
    aloud?.shut()
    card.removeAttribute?.('data-side')
    card.setAttribute('class', 'rcard' + (SHEETS.includes(kind) ? ' sheet ' + kind : kind === 'note' ? ' note' : kind === 'mine' ? ' mine' : modal ? ' big' : ''))
    card.setAttribute('data-kind', kind)
    if (kind === 'end') layer.setAttribute('data-end', '') // a page of its own, after the last one: it covers no words
    card.setAttribute('role', modal ? 'dialog' : 'group')
    if (title) card.setAttribute('aria-label', title); else card.removeAttribute?.('aria-label')
    card.replaceChildren(...[title && h('h3', {}, title), ...kids].filter(Boolean))
    card.hidden = false
    // the sheet of type begins on the size that is chosen, not on its cross
    if (modal) {
      controls(false)
      const first = kind === 'search' || kind === 'mine'
        ? card.querySelector(kind === 'mine' ? 'textarea' : 'input')
        : [...card.querySelectorAll('button')].find(b => (kind === 'type' && b.getAttribute('aria-pressed') === 'true') || (kind === 'out' && b.getAttribute('data-k') === 'no'))
      ;(first ?? card.querySelector('button'))?.focus()
    }
  }
  function shutCard () {
    if (!shown) return
    const inside = card.contains(layer.ownerDocument?.activeElement)
    shown = null; saying = null
    aloud?.shut()
    layer.removeAttribute('data-end')
    card.hidden = true
    card.replaceChildren()
    if (inside) layer.focus({ preventScroll: true })
    closed()
    nextLine()
  }
  const acts = (...list) => h('div', { class: 'acts' }, ...list)
  // one line at the foot at a time, in this order
  const lines = []
  const sayLine = (kind, text, ...buttons) => { lines.push({ kind, text, buttons }); nextLine() }
  const cover = () => { if (shown?.modal || !saying) shutCard() } // before another card: a line that stands there is only put by
  function nextLine () {
    if (shown || !lines.length || !pos) return
    const next = lines.shift()
    if (next.holds && !next.holds()) { nextLine(); return }
    if (next.holds && next.redo) { Promise.resolve().then(() => then(() => { if (!gone) { next.redo(); nextLine() } }, true)); return } // after the jump that closed the card: its words are for the page that is open then
    showCard(next.kind, false, null, h('p', {}, next.text), next.buttons.length ? acts(...next.buttons) : null)
    saying = next
    // what the recording offers waits behind a newer place of another device, until that was answered
    if (next.kind === 'offer') closing = () => aloud?.again()
  }

  const shows = () => !top.hidden
  function controls (on, { walk = false } = {}) {
    timers.clearTimeout(uiTimer); uiTimer = null
    if (on === shows() && !walk) return
    if (on && !pos) return
    const inside = bars.some(b => b.contains(layer.ownerDocument?.activeElement))
    for (const b of bars) b.hidden = !on
    layer.setAttribute('data-ui', on ? 'on' : 'off')
    if (walk) prevChapter.focus()
    else if (!on && inside) layer.focus({ preventScroll: true })
  }
  // brought by the mouse: they go a while after it left them
  const leaveLater = () => { timers.clearTimeout(uiTimer); uiTimer = timers.setTimeout(() => controls(false), R.AWAY) }
  for (const b of bars) {
    b.addEventListener('pointerenter', () => { timers.clearTimeout(uiTimer); uiTimer = null })
    b.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') leaveLater() })
  }

  /* ------------------------------------------------------------- before the page */

  /** A whole screen of words: on its way, or why it cannot be read. */
  function screen (kind, ...kids) {
    mid.setAttribute('data-kind', kind)
    mid.replaceChildren(h('div', { class: 'rbox' }, ...kids))
    mid.hidden = false
  }
  const closeCross = () => { const b = button('×', () => env.close(), { k: 'close' }); b.setAttribute('class', 'rx'); b.setAttribute('aria-label', 'close'); return b }
  let drawn = '' // the words on the waiting screen: drawn again only when others stand there, so that a focus stays
  function showWay (facts) {
    const w = facts.fail ? { label: 'stopped', detail: facts.fail, foot: '', warn: true, retry: true, part: null } : R.wayWords(facts)
    const shape = [w.label, w.foot, w.warn, w.retry].join('|')
    if (drawn !== shape) {
      drawn = shape
      const box = [closeCross(), h('h2', {}, file.title), h('p', { class: 'way' + (w.warn ? ' warn' : ''), role: 'status' }, h('b', {}, w.label), h('span', { class: 'num' })),
        w.part != null && !w.warn && h('div', { class: 'rway' }, h('i', {})),
        w.retry && acts(button('try again', () => begin(), { k: 'retry' })),
        w.foot && h('p', { class: 'small' }, w.foot + ' ', w.browse && button(R.READ_TEXT.browse, () => env.browse(), { link: true, k: 'browse' }), w.after),
        env.again && h('p', { class: 'small' }, env.again)]
      screen('way', ...box)
    }
    setText(mid.querySelector('.num'), w.detail)
    const bar = mid.querySelector('.rway i')
    if (bar && w.part != null) bar.style.width = (w.part * 100).toFixed(1) + '%'
  }
  const toFile = env.fileWords || 'show the file'
  const DOES = { file: () => env.showFile(), save: () => env.saveCopy(), retry: () => { begin() }, rest: () => { agreed.holes = true; begin() }, so: () => { agreed.fixed = true; begin() } }
  function showWhy (reason, facts = {}) {
    drawn = ''
    env.sign.off()
    const c = R.cannotRead(reason, { ext: file.ext, size: file.size, ...facts })
    screen('why', closeCross(), h('h2', {}, c.title), h('p', {}, c.text), acts(...c.buttons.map((b, i) => button(b.id === 'file' ? toFile : b.label, DOES[b.id], { go: b.go, link: i > 0, k: b.id }))))
    mid.querySelector('.acts button').focus()
  }

  /* ------------------------------------------------------------- opening */

  const opened = now()
  function wait () {
    if (gone || unfit()) return
    const facts = env.way()
    if (facts.whole && !facts.fail) { load().catch(failed); return }
    if (facts.fail || now() - opened >= R.OPENING_AFTER) showWay(facts)
    tick = timers.setTimeout(wait, 500)
  }
  // told by its name or its size, which may be known only once the torrent's details are here
  function unfit () {
    const why = otherFormat(file.ext) ? 'format' : file.size > MAX_FILE ? 'too-large' : null
    if (why) showWhy(why)
    else if (textKind(file.ext) && file.size > TEXT_FILE_MAX) { showWhy('too-large', { letters: true }); return true }
    return !!why
  }
  function begin () {
    timers.clearTimeout(tick)
    drawn = ''
    picture?.close(); search.stop(); search.clear(); finder = null
    frame?.destroy(); frame = null; pos = null; book = null; work = Promise.resolve(); waiting = 0
    layer.focus({ preventScroll: true })
    if (unfit()) return
    mid.replaceChildren()
    env.start()
    wait()
  }
  let zipped = true
  function failed (err) {
    if (gone || err?.name === 'AbortError') return
    console.warn('reader', err)
    picture?.close()
    frame?.destroy(); frame = null; pos = null
    controls(false)
    const reason = R.reasonOf(err, zipped)
    const big = file.size > MAX_FILE
    showWhy(reason, { letters: reason === 'too-large' && !big, have: 0 })
  }
  const read = (start, length) => env.read(start, length, over.signal)
  const soon = fn => timers.setTimeout(fn, 0)

  async function load () {
    env.sign.on(key)
    const late = timers.setTimeout(() => { if (!pos && !gone) { drawn = ''; screen('opening', closeCross(), h('p', { class: 'way', role: 'status' }, h('b', {}, R.READ_TEXT.opening))) } }, R.OPENING_AFTER)
    try {
      const kind = textKind(file.ext)
      if (!kind) {
        const start = await read(0, Math.min(2, file.size))
        zipped = start[0] === 0x50 && start[1] === 0x4b
      }
      const b = kind ? await openTextBook(read, file.size, { kind }) : await openEpub(read, file.size)
      if (gone) return
      if (b.reason && !(b.reason === 'fixed-layout' && agreed.fixed)) return showWhy(b.reason)
      const hole = b.spine.findIndex(s => s.linear && !s.there)
      if (hole >= 0 && !agreed.holes && !env.marks.read(id)?.place) return showWhy('chapter', { chapter: hole + 1 })
      book = b
      styles = createStyles(book)
      const title = book.details.title || file.title
      headLine.replaceChildren(title); barTitle.replaceChildren(title)
      env.onTitle(title)
      list = await book.contents()
      const stored = await env.texts.read(key)
      const have = readText(stored, book.spine.length)
      offered = have ? offeredAt(stored) : 0
      if (gone) return
      // also where the file says it is there: a chapter without text that counts is no reason to stop
      frame = await makeFrame(stage, { pages: heard, onGone: () => failed(Object.assign(new Error('the frame went elsewhere'), { code: 'read' })) })
      if (gone) { frame.destroy(); return }
      if (!frame.hears) plate()
      if (have) { known = have; sums = have.s; counted() }
      await place(have)
    } finally { timers.clearTimeout(late) }
  }

  // where the frame tells nothing (an old browser), a clear pane above it takes the presses
  function plate () {
    const pane = h('div', { class: 'rplate' })
    stage.append(pane)
    hearPages(pane, heard, { size: () => ({ width: env.view.width(), height: env.view.height() }), hit: (x, y) => frame.pages.linkAt(x, y), shot: (_, x, y) => frame.pages.shotAt(x, y) })
  }

  /** Finds the page the book opens at, and shows it. Nothing is written by that. */
  async function place (have) {
    const t = env.marks.read(id)
    const from = t?.own ?? t?.place ?? null
    // the other lines wait for the count; this one does not need it
    let counting = null
    let to = { item: firstItem(), at: 0 }
    if (from) {
      if (have) {
        const r = readPlace(from, from[3], known)
        to = itemOf(known.s, r.c) ?? to
        if (r.about) lines.push({ kind: 'about', text: R.READ_TEXT.about, buttons: [] })
      } else {
        // counted up to there first. What the whole count says of it is heard later (settled)
        doubt = from
        let reached
        const there = new Promise(resolve => { reached = resolve })
        counting = count(s => { const at = itemOf(s, from[0], false); if (at) reached(at) }).then(() => reached(itemOf(known.s, readPlace(from, from[3], known).c)))
        to = (await Promise.race([there, counting.then(() => there)])) ?? to
        if (gone) return
      }
    }
    await go(to.item, { at: to.at })
    if (gone) return
    // the ways back of the book's document; the newest is offered when no page was turned since that jump
    const j = t?.j ?? []
    ways.seed(j.map(r => r[0]), S.offerStored(j[0], t?.own, from?.[0] ?? 0))
    awake.poke()
    drawPlace()
    drawn = ''
    mid.hidden = true; mid.replaceChildren()
    env.sign.done('page')
    // it stands: only now is it a book that was opened (the page may keep it, and says here when it cannot)
    Promise.resolve(env.opened?.(book.details.title || file.title)).then(said => { if (said && !gone) sayLine('kept', said, button('fine', shutCard)) }, () => {})
    keeper.open(placeNow() ?? from?.[0] ?? 0)
    opening(t, from)
    notes.redraw()
    notes.start()
    offer.start(Math.max(from?.[2] ?? 0, offered))
    // a mark the book was opened at is what the reader wants to see
    const led = !!asked
    if (aloud) whenCounted.then(timed).then(() => { if (!gone && pos) { along.look(); aloud.begin(() => set.form && !moved && !led && !along.open) } })
    if (asked) { const to = asked; asked = null; if (have) lead(to); else whenCounted.then(() => { if (!gone) lead(to) }) }
    if (have) env.sign.done('count'); else await (counting ?? count())
  }

  /** What is said once the first page stands, one line after the other. */
  function opening (t, from) {
    if (env.memory) lines.push({ kind: 'memory', text: R.READ_TEXT.memory, buttons: [] })
    if (from && !t.own) {
      const name = chapterName()
      sayLine('other', R.fromOther(name), button('start at the beginning', () => { shutCard(); jump({ item: firstItem(), at: 0 }) }, { link: true }), button('fine', shutCard))
    }
    if (!env.told()) {
      sayLine('hint', R.READ_TEXT.hint, button('fine', () => { env.tell(); shutCard() }))
    }
    if (R.isVertical({ rtl: book.rtl, language: lang }) && !env.vertical?.()) sayLine('vertical', R.READ_TEXT.vertical, button('fine', shutCard))
    nextLine()
    if (known) offerCopy()
  }
  const kept = b => { b.setAttribute('data-pad', 'no'); return b } // the owner's own to press: not a remote's
  function offerCopy () {
    const offer = copyOffer(env.marks.read(id), env.marks.copies(id, known.f), known)
    if (!offer || moved) return
    sayLine('copy', R.fromCopy(offer),
      button('use them', () => {
        env.marks.change(id, (d, seen) => useCopy(naming(d, seen), offer.from, now(), seen))
        shutCard()
        held = null // the copy's place is the reader's now
        const p = env.marks.read(id)?.place
        if (p) jump(itemOf(known.s, readPlace(p, p[3], known).c), { quiet: true })
      }, { go: true }),
      kept(button('start fresh', () => { env.marks.change(id, (d, seen) => setFresh(naming(d, seen), known.f, now(), seen)); shutCard() }, { link: true })))
  }

  /* ------------------------------------------------------------- the place on another device */

  const offer = createOffer({
    read: () => env.marks.read(id),
    on: () => set.other,
    free: () => !gone && !!pos && !!known && !shown && !lines.length && !notes.open && !picture && dragging == null && !waiting,
    tell: async at => { offered = at; const r = await env.texts.read(key); if (r && offeredAt(r) < at) env.texts.write(key, { ...r, offered: at }) },
    show: function show (place) {
      const { c } = readPlace(place, place[3], known)
      const here = placeNow()
      const to = itemOf(known.s, c)
      if (here == null || !to || Math.abs(c - here) < 2 || (to.item === pos.item && frame.pages.shows(to.at))) { aloud?.again(); return }
      const w = offerWords(known, here, c, place[2], now())
      lines.push({ kind: 'offer', text: w.title + ' ' + w.text, redo: () => show(place), buttons: [button(w.go, () => { aloud?.forget(); shutCard(); unmark(); then(() => jumpTo(c)) }, { go: true, k: 'go' }), button(w.stay, shutCard, { link: true, k: 'stay' })] })
      nextLine()
    },
    timers
  })

  /* ------------------------------------------------------------- counting */

  const naming = (d, seen) => setBook(d, { f: known?.f ?? '', n: known?.n ?? 0, ti: book.details.title || file.title, au: book.details.authors.join(', ') }, now(), seen)
  async function count (each = () => {}) {
    const got = await countBook(book, {
      contents: list.contents,
      pages: list.pages,
      digest: env.digest,
      signal: over.signal,
      pause: () => new Promise(resolve => soon(resolve)),
      each: s => { sums = s; each(s); if (owed && pos && s.length > pos.item) { owed = false; keep() } }
    })
    if (gone) return
    known = got; sums = got.s
    env.sign.done('count')
    env.texts.write(key, writeText(got, now()))
    settled()
    counted()
  }
  /** What the book says of its own timing is there, where it says something. */
  async function timed () {
    if (gone || !book.timings.length) return
    along.look() // not waited for
    await env.listen.time(known, () => readTiming(book, known, { signal: over.signal, pause: () => new Promise(resolve => soon(resolve)) })).catch(err => { if (!gone) console.warn('reader', err) })
  }
  /** The whole book is counted. */
  function settled () {
    if (!pos) return
    if (doubt) {
      const r = readPlace(doubt, doubt[3], known)
      doubt = null
      if (r.about && !moved) { jump(itemOf(known.s, r.c), { quiet: true, still: true }); sayLine('about', R.READ_TEXT.about) }
    }
    const t = env.marks.read(id)
    if (t?.own || notes.wrote || (t && !t.f)) env.marks.change(id, naming) // a place or a mark written before gets its total
    drawPlace()
    notes.redraw()
    offerCopy()
  }

  /* ------------------------------------------------------------- items and pieces */

  const ready = new Map() // item -> a promise of { trees, firsts, ids, style, blank }
  const firstItem = () => Math.max(0, book.spine.findIndex(s => s.linear && s.there))
  function prepare (i) {
    if (ready.has(i)) return ready.get(i)
    const p = make(i)
    p.catch(() => ready.delete(i))
    ready.set(i, p)
    for (const k of [...ready.keys()]) if (ready.size > KEEP && Math.abs(k - (pos?.item ?? i)) > 1 && k !== i) ready.delete(k)
    return p
  }
  async function make (i) {
    const item = book.spine[i]
    const entry = ref => book.find(item.name, ref)?.name ?? null
    let root
    let style = null
    if (item.there && /^image\//.test(book.type(item.name))) root = { tag: 'div', attrs: {}, children: [{ tag: 'img', attrs: {}, pic: item.name, children: [] }] } // a page that is a picture
    else {
      const doc = await itemDoc(book, item, () => over.signal.throwIfAborted())
      if (!doc) root = words(R.READ_TEXT.missing)
      else {
        const mine = lay || own().letters ? await styles.of(doc, item.name) : null
        root = (await withDrawings(cleanParsed(doc, { entry, inline: mine?.inline }))).root
        style = mine?.sheet(root) ?? null
      }
    }
    const trees = pieces(root)
    let last = 0
    const firsts = trees.map(t => (last = firstAt(t, last)))
    const ids = new Map()
    let full = false
    trees.forEach((t, n) => walk(t, x => {
      if (x.attrs?.id && !ids.has(x.attrs.id)) ids.set(x.attrs.id, n)
      if (x.pic != null || x.svg || x.tag === 'img' || (x.text != null && x.text.trim())) full = true
    }))
    return { trees, firsts, ids, style, blank: !full }
  }
  function walk (n, see) { see(n); for (const c of n.children ?? []) walk(c, see) }
  async function withDrawings (chapter) {
    const files = new Map()
    for (const name of chapter.pictures) {
      if (!isSvg(book, name)) continue
      let text = ''
      try { text = await book.text(name) } catch (err) { if (err.code === 'incomplete') throw err }
      files.set(name, { text, entry: ref => book.find(name, ref)?.name ?? null })
    }
    if (files.size) placeSvg(chapter, files)
    return chapter
  }
  const source = { size: name => book.size(name), head: name => book.head(name, PICTURES.head), whole: name => book.bytes(name, PICTURES.file) }

  /** The item after (1) or before (-1) that is turned to, with something in it; null at the book's end. */
  async function beside (i, by) {
    for (let k = i + by; k >= 0 && k < book.spine.length; k += by) if (book.spine[k].linear && !(await prepare(k)).blank) return k
    return null
  }

  /* ------------------------------------------------------------- the page */

  let lang = ''
  let rtl = false
  function look () {
    lang = R.langTag(book.details.language)
    rtl = R.fromRight({ rtl: book.rtl, language: book.details.language ?? '' })
    shape = R.pageShape({ width: env.view.width(), height: env.view.height() - (along?.high ?? 0) }, set)
    if (!canBreak.has(lang)) canBreak.set(lang, frame.pages.breaks(lang))
    even = S.evenRule(shape, { lang, breaks: canBreak.get(lang), language: languageName(lang), letters: letters(), chosen: set.even })
    const { face, track } = S.LETTERS[letters()]
    frame.pages.look(shape, S.PAPERS[set.paper], { face, track, rtl, lang, even: even.on, long: set.turn === 'long', own: own() })
    layer.setAttribute('data-paper', set.paper)
    line.setAttribute('dir', rtl ? 'rtl' : 'ltr'); range.setAttribute('dir', rtl ? 'rtl' : 'ltr')
    for (const [k, v] of Object.entries({ '--r-left': shape.left, '--r-width': shape.width, '--r-top': shape.top, '--r-foot': shape.foot })) layer.style.setProperty(k, v + 'px')
  }

  /** Shows a page: to: { at }, { id }, { end: true } or nothing (the start) of an item. */
  async function go (i, { at = null, id: name = null, end = false, piece = null, slide = false } = {}) {
    const item = await prepare(i)
    if (gone) return
    const n = piece ?? (end ? item.trees.length - 1 : name != null && item.ids.has('b-' + name) ? item.ids.get('b-' + name) : at != null ? pieceOf(item.firsts, at) : 0)
    if (!shape) look()
    const seen = await frame.show(item.trees[n], source, item.style)
    if (gone) return
    if (seen === 'hidden' && lay) {
      setLay(false)
      look()
      sayLine('lay', S.SETTINGS_TEXT.hides)
      return go(i, { at, id: name, end, piece, slide })
    }
    pos = { item: i, piece: n, pieces: item.trees.length, firsts: item.firsts, tree: item.trees[n] }
    notes.shutBar()
    const p = frame.pages
    p.go(end ? p.count() - 1 : name != null ? p.pageOfId(name) ?? 0 : at != null ? p.pageOf(at) : 0, slide)
    arrived(at)
    endSeen()
    // the neighbours, when this page has been drawn
    soon(() => { for (const by of [1, -1]) if (!gone && book?.spine[i + by]) prepare(i + by).catch(() => {}) })
  }
  /** Another page stands there. at: the character asked for, which stays the page's own while nothing is turned. */
  function arrived (at = null) {
    const first = frame.pages.first()
    anchor = at != null && first != null ? Math.max(at, first) : first
    atEnd = false
    frame.update()
    since = now(); from = placeNow()
    markHits()
    aloud?.draw()
    drawPlace()
    notes.redraw()
  }
  function markHits () {
    if (!pos) return
    const { ranges, chosen } = search.marked(pos.item)
    frame.pages.mark(ranges, chosen)
  }
  /** The place of the open page in the whole book; null while it is not counted so far. */
  function placeNow () {
    const start = startNow()
    return start == null ? null : start + (anchor ?? pos.firsts[pos.piece] ?? 0)
  }
  /** The open page: { c: its first character, end: its last }, in the whole book. */
  function openPage () {
    const c = placeNow(); const end = pos && frame.pages.last()
    return c == null ? null : { c, end: Math.max(c, end == null ? c + 1500 : startNow() + end) }
  }
  /** The characters before the open chapter. */
  const startNow = () => !pos || sums.length < pos.item ? null : startsOf(sums.slice(0, pos.item))[pos.item]
  // the last page is all of the book, wherever its first word stands
  async function endSeen () {
    const at = pos; const page = frame.pages.page()
    const last = await atLast().catch(() => false) // what is wrong with the next chapter is said when it is turned to
    if (last && !gone && pos === at && frame.pages.page() === page) { atEnd = true; drawPlace() }
    return atEnd
  }
  const atLast = async () => pos && pos.piece === pos.pieces - 1 && frame.pages.page() >= frame.pages.count() - 1 && (await beside(pos.item, 1)) == null

  // a control that had the focus and is gone (the way back, the bar of the recording): the focus stays on one that is there
  // Asked about the element that had it before anything was hidden: a browser may drop the focus at once.
  const focused = () => layer.ownerDocument?.activeElement
  const rescue = () => (shows() ? prevChapter : layer).focus({ preventScroll: true })
  function hold (had) { if (had && had !== layer && layer.contains(had) && had.closest?.('[hidden]')) rescue() }
  const chapterName = () => {
    const c = placeNow()
    const e = known?.toc.length && c != null ? chapterAt(known.toc, c) : null
    return (e ? e[1] : list.contents.filter(x => x.at >= 0 && x.at <= pos.item).at(-1)?.title) ?? ''
  }
  const pct = () => known && placeNow() != null ? atEnd && known.n ? 100 : percent(placeNow(), known.n) : null
  /** The chapters' first places: of the list, or, in a book without one, of the files that have text. */
  const chapterStarts = () => known.toc.length ? known.toc.map(e => e[2]) : startsOf(known.s).slice(0, -1).filter((_, i) => known.s[i])
  function footState () {
    const c = placeNow()
    const here = known && c != null
    return {
      chapterLeft: here ? (atEnd ? 0 : S.chapterEnd(chapterStarts(), known.n, c) - c) : null,
      bookLeft: here ? (atEnd ? 0 : known.n - c) : null,
      page: here ? S.printPage(known.pages, c) : null,
      pct: pct(),
      wpm: speed.wpm,
      sure: speed.sure
    }
  }
  const chapterOf = c => (known?.toc.length ? chapterAt(known.toc, c)?.[1] : null) ?? ''
  function drawPlace () {
    if (!pos) return
    env.moved?.()
    const had = focused()
    const name = chapterName(); const p = pct(); const state = footState()
    const form = set.foot === 'page' && !known?.pages.length ? 'chapter' : set.foot
    const words = S.footWords(form, state)
    const to = ways.offer
    const where = to != null && known ? chapterOf(to) : ''
    const offer = to == null ? '' : `\u2039 back to ${where || (known ? S.footWords('pct', { pct: percent(to, known.n) }) : 'the place')}, where you were`
    for (const el of [footName, barChapter, metaName]) setText(el, name)
    for (const el of [footName, metaName]) el.hidden = !!offer
    for (const el of [footBack, metaBack]) { setText(el, offer); el.hidden = !offer }
    for (const el of [footForm, metaForm]) {
      // the bar says the time left; the percent stands beside it
      setText(el, el === metaForm && (form === 'pct' || form === 'none') ? S.footWords('chapter', state) : words)
      el.setAttribute('aria-label', 'at the foot: ' + (words || 'nothing') + '. Press for the next.')
    }
    // a narrow window leaves the printed page out (style.css)
    setText(metaPrint, form !== 'page' && state.page != null ? `page ${state.page} of the print${p == null ? '' : ' \u00b7 '}` : '')
    setText(metaNum, p == null ? '' : p + ' %')
    line.hidden = p == null
    hold(had)
    if (p == null) return
    if (dragging == null) {
      const share = atEnd ? 100 : known.n ? placeNow() / known.n * 100 : 0
      put(share)
      range.value = String(Math.round(share * 10))
      range.setAttribute('aria-valuetext', [name, p + ' %'].filter(Boolean).join(', '))
    }
    was.hidden = to == null
    if (to != null && known.n) was.style.left = (to / known.n * 100).toFixed(2) + '%'
    if (!ticks.children.length) ticks.append(...S.tickShares(known.toc, known.n).map(x => { const i = h('i', {}); i.style.left = (x * 100).toFixed(2) + '%'; return i }))
  }
  function put (share) { fill.style.width = knob.style.left = share.toFixed(2) + '%' }
  function cycleFoot () {
    change('foot', S.nextFoot(set.foot, !!known?.pages.length))
  }

  /* ------------------------------------------------------------- the line, the list of chapters, the way back */

  /** The thumb is dragged: it says where it is, and the page stays until it is let go. */
  function drag (share) {
    if (!known) return
    dragging = Math.round(share * known.n)
    put(share * 100)
    const name = chapterOf(dragging)
    setText(bubble, [name, percent(dragging, known.n) + ' %'].filter(Boolean).join(' \u00b7 '))
    bubble.style.left = (Math.min(82, Math.max(18, (rtl ? 1 - share : share) * 100))).toFixed(2) + '%'
    bubble.hidden = false
  }
  function drop () {
    const c = dragging
    dragging = null; bubble.hidden = true
    if (c != null) { unmark(); then(() => jumpTo(c)) }
  }
  /** To a place of the whole book. keep: false for going back, which leaves no new way back. */
  async function jumpTo (c, { keep = true, link = false } = {}) {
    const to = known && itemOf(known.s, c)
    if (!to) return
    const was = placeNow()
    await go(to.item, { at: to.at })
    if (gone) return
    // the page may begin before the place does: then its own first word would lead back to where it was
    if (placeNow() !== c) { anchor = to.at; from = placeNow() }
    landed(was, keep, link)
  }
  /**
   * To a place that was asked for from outside. A share link's (link) is a stranger's number, and shows without being read:
   * the reader's own place is written only once they go on from there. done(): it stands.
   */
  function lead ({ c, link, done }) {
    then(async () => {
      if (link) {
        if (!(c > 0) || c === Infinity) return
        keeper.leave() // what they read themselves and still waits
      }
      await jumpTo(link ? Math.min(Math.floor(c), known.n) : c, { link })
      if (!gone) done?.()
    }, true)
  }
  /** The reader goes on from a link's page: the place they left is one of the book's ways back, as after any jump. */
  function onward () {
    const c = held
    held = null
    if (c != null && env.marks.read(id)?.place) env.marks.change(id, (d, seen) => addBack(naming(d, seen), c, now(), seen))
  }
  /** A page turns by itself, with the recording: to the one with this place. It is not the place read, and nothing is written. */
  async function turnTo (c) {
    const to = itemOf(known.s, c)
    if (!to || !pos) return
    notes.shutBar()
    const { firsts } = await prepare(to.item)
    if (gone) return
    if (to.item === pos.item && pieceOf(firsts, to.at) === pos.piece) { frame.pages.go(frame.pages.pageOf(to.at), set.slide && !env.view.still()); arrived(); endSeen() } else {
      await go(to.item, { at: to.at })
      if (gone) return
      anchor = frame.pages.first(); from = placeNow(); drawPlace()
    }
    awake.poke()
  }
  /** A jump arrived: the place left is a way back, and this one is kept after a while. */
  function landed (was, keep = true, link = false) {
    moved = true
    const left = along?.hand()
    if (left != null) ways.jumped(left)
    const c = placeNow()
    if (link) {
      if (was != null && was !== c) { ways.jumped(was); held ??= was }
      if (c != null) keeper.open(c)
    } else if (held != null && c === held) {
      held = null; keeper.open(c) // back where they were: nothing to write
    } else if (was != null && c != null && was !== c) {
      onward()
      if (keep) ways.jumped(was)
      keeper.jump(c, { keep })
    } else if (c == null) owed = true
    awake.poke()
    drawPlace()
    announce()
  }

  function tocRows () {
    if (known?.toc.length) return S.contentsRows(known.toc, known.n, placeNow(), speed.wpm)
    return known ? [] : list.contents.filter(e => e.at >= 0).map(e => ({ title: e.title, depth: e.depth, item: e.at, id: e.hash }))
  }
  const TABS = ['contents', 'bookmarks', 'highlights']
  let tab = TABS[0]
  function showContents () {
    tab = TABS[0]
    showCard('contents', true, null, ...contentsKids())
    card.setAttribute('aria-label', 'contents')
    const here = card.querySelector('.now') ?? card.querySelector('[data-k=tab-contents]')
    here?.focus()
    here?.scrollIntoView?.({ block: 'center' })
  }
  /** Drawn again in its place, with the focus where it was. */
  function drawContents (k = null) {
    k ??= layer.ownerDocument?.activeElement?.getAttribute?.('data-k')
    const inside = card.contains(layer.ownerDocument?.activeElement)
    card.replaceChildren(...contentsKids())
    if (inside) ([...card.querySelectorAll('button')].find(b => b.getAttribute('data-k') === k) ?? card.querySelector('button')).focus()
  }
  const contentsKids = () => [closeSheet(), tabRow(TABS, tab, name => { tab = name; drawContents('tab-' + name) }), ...(tab === TABS[0] ? chapters() : notes.list(tab))]
  function chapters () {
    const rows = tocRows()
    const pick = i => {
      const r = rows[i]
      shutCard()
      unmark()
      if (r.c != null) then(() => jumpTo(r.c)); else jump({ item: r.item, ...(r.id && { id: r.id }) })
    }
    return contentsPanel(rows, pick)
  }
  const closeSheet = () => { const b = button('\u00d7', () => shutCard(), { k: 'shut' }); b.setAttribute('class', 'rshut'); b.setAttribute('aria-label', 'close'); return b }

  /* ------------------------------------------------------------- type and paper */

  function showType () {
    if (!pos) return
    showCard('type', true, 'type', ...typeKids())
  }
  const typeKids = () => [closeSheet(), ...typePanel({ set: { ...set, letters: letters() }, px: shape.size, even, two: shape.two, lay, fonts: book.fonts.length > 0, change, layOut: on => apply(set, on), reset: () => apply(S.motesChoice(set), false) })]
  function setLay (on) { lay = on; ready.clear(); prefs.setLay?.(on) }
  function change (key, value) { apply({ ...set, [key]: value }) }
  /** A choice: kept, and the page changes behind the panel with the same words on it. */
  function apply (next, on = lay) {
    const was = own()
    set = next
    if (on !== lay) setLay(on)
    prefs.write?.(S.packSettings(set))
    if (!set.awake) awake.stop()
    layer.setAttribute('data-paper', set.paper)
    if (!pos || !frame) return
    if (own().layout !== was.layout || own().letters !== was.letters) redress(); else refit()
    if (shown?.kind === 'type') {
      const k = layer.ownerDocument?.activeElement?.getAttribute?.('data-k')
      card.replaceChildren(h('h3', {}, 'type'), ...typeKids())
      if (k) ([...card.querySelectorAll('button')].find(b => b.getAttribute('data-k') === k && !b.disabled) ?? card.querySelector('button'))?.focus()
    }
  }
  /** The same words in the book's own layout or letters, or out of them: the chapter is made ready again. */
  function redress () {
    ready.clear()
    look()
    then(() => { if (pos) return go(pos.item, anchor != null ? { at: anchor } : { piece: pos.piece }) }, true)
  }
  /** The same first word under another look: nothing is turned and nothing written. */
  function refit () {
    const at = anchor
    look()
    frame.pages.go(at != null ? frame.pages.pageOf(at) : frame.pages.page())
    anchor = at
    atEnd = false
    frame.update()
    markHits()
    aloud?.draw()
    drawPlace()
    notes.shutBar()
    notes.redraw()
    endSeen()
  }

  /* ------------------------------------------------------------- more, and full screen */

  function showMore () {
    if (!book) return
    const file = env.saveMarks && env.marks.read(id)?.m.length
    if (!env.screen && !file) return showAbout()
    showCard('more', true, 'more', acts(
      env.screen && button(env.screen.is() ? 'leave full screen' : 'full screen', () => { shutCard(); env.screen.toggle() }, { k: 'full' }),
      button('about this file', () => showAbout(), { k: 'file-about' }),
      file ? button('save my marks as a text file', () => { shutCard(); env.saveMarks(known) }, { k: 'marks-file' }) : null,
      button('close', shutCard, { link: true })))
  }

  /* ------------------------------------------------------------- turning */

  const keeper = createKeeper({
    write: c => { env.marks.change(id, (d, seen) => setPlace(naming(d, seen), c, known?.n ?? 0, now(), seen)); env.onPlace() },
    back: c => env.marks.change(id, (d, seen) => addBack(naming(d, seen), c, now(), seen)),
    timers,
    now
  })
  function keep () { const c = placeNow(); if (c == null) owed = true; else keeper.turn(c) }

  /** One thing after the other; a key that is held down does not pile up turns. */
  function then (fn, always = false) {
    if (waiting > 2 && !always) return
    waiting++
    work = work.then(fn).catch(failed).finally(() => { waiting-- })
  }
  const jump = (to, { quiet = false, still = false, keep = true } = {}) => to && then(async () => {
    const was = placeNow()
    await go(to.item, to)
    const c = placeNow()
    if (quiet || was == null || c == null) {
      if (!still) moved = true
      if (c != null) keeper.open(c)
      announce()
    } else if (!still) landed(was, keep)
  })
  const announce = () => setText(said, R.placeSaid(chapterName(), pct()))

  async function turn (by) {
    if (!pos) return
    controls(false)
    notes.shutBar()
    if (shown && !shown.modal) { if (shown.kind === 'hint') env.tell(); shutCard() }
    unmark()
    const p = frame.pages
    const slide = set.slide && !env.view.still()
    const start = from; const then0 = since
    if (p.move(by, slide)) arrived()
    else if (by > 0 && pos.piece < pos.pieces - 1) await go(pos.item, { piece: pos.piece + 1 })
    else if (by < 0 && pos.piece > 0) await go(pos.item, { piece: pos.piece - 1, end: true })
    else {
      const next = await beside(pos.item, by)
      if (gone) return
      if (next == null) { if (by > 0) showEnd(); return }
      await go(next, { end: by < 0 })
    }
    if (gone) return
    if (by > 0 && !along?.led) { const c = placeNow(); if (start != null && c != null) speed.turn(c - start, now() - then0) }
    ways.turned()
    await turned(by)
  }
  /** Another page was turned to, or scrolled to. */
  async function turned (by) {
    moved = true
    onward()
    offer.turned()
    awake.poke()
    // the pages had followed the recording: the place they left stays one press away
    const left = along?.hand(); const c = placeNow()
    if (left != null && c != null) { ways.jumped(left); keeper.jump(c) } else keep()
    drawPlace()
    const last = atEnd || await endSeen()
    if (gone) return
    announce()
    if (by > 0 && last) finish(true)
  }
  /** One long page is scrolled: once it rests, that counts as a turn. */
  function scrolled () {
    const start = from; const then0 = since; const was = placeNow()
    const first = frame.pages.first()
    anchor = first
    atEnd = false
    frame.update()
    aloud?.draw()
    drawPlace()
    notes.shutBar()
    notes.redraw(true)
    offer.turned()
    if (settle != null) return
    settle = timers.setTimeout(() => {
      settle = null
      if (gone || !pos) return
      const c = placeNow()
      if (c != null && start != null && !along?.led) speed.turn(c - start, now() - then0)
      from = c; since = now()
      if (c !== was) ways.turned()
      turned(c != null && was != null && c >= was ? 1 : -1)
    }, 500)
  }
  function finish (yes) {
    const was = !!env.marks.read(id)?.w?.[0]
    if (was !== yes) env.marks.change(id, (d, seen) => setFinished(naming(d, seen), yes, now(), seen))
    env.onPlace()
  }
  function showEnd () {
    ended = true
    const done = !!env.marks.read(id)?.w?.[0]
    showCard('end', true, book.details.title || file.title,
      h('p', {}, done ? 'finished' : 'This is the end of the book.'),
      acts(done ? button('not finished', () => { finish(false); showEnd() }) : button('mark finished', () => { finish(true); showEnd() }, { go: true }),
        button(toFile, () => env.showFile(), { link: true }), button('back to the page', shutCard, { link: true })))
  }
  async function chapter (by) {
    if (known) {
      const c = chapterStep(chapterStarts(), placeNow() ?? 0, by)
      if (c != null) await jumpTo(c)
      return
    }
    const next = await beside(pos.item, by)
    if (next == null) return
    const was = placeNow()
    await go(next)
    landed(was)
  }

  /* ------------------------------------------------------------- links of the book, and about the file */

  function follow ({ to, out }) {
    if (out) return askOut(out)
    const t = readTo(to)
    if (!t || !pos) return
    const name = t.name || book.spine[pos.item].name
    const item = book.spine.findIndex(s => s.name === name)
    if (item < 0) return
    const leap = () => { unmark(); jump({ item, ...(t.id ? { id: t.id } : {}) }) }
    then(async () => {
      const here = pos
      const link = findLink((await prepare(here.item)).trees[here.piece], to)
      const note = link && t.id ? noteOf({ link, trees: (await prepare(item)).trees, id: t.id }) : null
      if (gone || pos !== here) return
      if (!note) { leap(); return }
      showCard('note', true, note.label,
        h('div', { class: 'rnote' }, ...note.parts.map(p => h('p', {}, p)), note.cut && h('p', { class: 'small' }, NOTE_TEXT.more)),
        acts(button(NOTE_TEXT.go, () => { shutCard(); leap() }, { k: 'notes' })))
    })
  }
  /** A link to the web is asked about; one that leads inward is said once, and nothing else. */
  function askOut (address) {
    const to = bookLink(address, [env.site])
    if (!to) return
    if (to.never) {
      if (shown?.kind !== 'never') showCard('never', false, null, h('p', { role: 'status' }, LINK_TEXT.never))
      return
    }
    const copy = button(LINK_TEXT.copy, async () => {
      const done = await Promise.resolve(env.copy?.(to.href)).catch(() => false)
      setText(copy, done ? LINK_TEXT.copied : LINK_TEXT.failed)
    }, { k: 'copy' })
    const open = h('a', { class: 'rbtn go', href: to.href, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer', onclick: () => shutCard() }, LINK_TEXT.open)
    const row = acts(open, copy, button(LINK_TEXT.no, shutCard, { link: true, k: 'no' }))
    // a phone used as a remote cannot answer: its ok comes here as a name, and act() holds it off this row
    row.setAttribute('data-owner', '')
    showCard('out', true, LINK_TEXT.ask(to.host), h('p', { class: 'mono' }, to.href), row)
  }

  /* ------------------------------------------------------------- a picture alone */

  function showPicture (node) {
    controls(false)
    picture = openPicture({
      host: layer, node, source, paper: S.PAPERS[set.paper], frame: makeFrame,
      size: () => ({ width: env.view.width(), height: env.view.height() }),
      onClose: () => { picture = null; layer.focus({ preventScroll: true }) }
    })
  }

  /* ------------------------------------------------------------- search */

  /** An item's words as the reader shows them. */
  async function wordsOf (i) {
    const item = book.spine[i]
    const doc = await itemDoc(book, item, () => over.signal.throwIfAborted())
    return doc ? cleanParsed(doc, { entry: ref => book.find(item.name, ref)?.name ?? null }).root : null
  }
  const search = createSearch({
    timers,
    async finder (reading) {
      if (!known) { reading(); await whenCounted }
      if (gone || !book) return null
      finder ??= createFinder({ count: book.spine.length, total: known.n, load: wordsOf, now, pause: () => new Promise(resolve => soon(resolve)) })
      return finder
    },
    notes: () => env.marks.read(id)?.m ?? [],
    place: hit => hit.note ? hit.c : startsOf(sums.slice(0, hit.item))[hit.item] + hit.at,
    here: () => placeNow() ?? 0,
    chapter: c => chapterOf(c) || (list.contents.filter(x => x.at >= 0 && x.at <= (itemOf(known.s, c)?.item ?? 0)).at(-1)?.title ?? ''),
    go: hit => goHit(hit),
    shut: () => shutCard()
  })
  function goHit (hit) {
    shutCard()
    const to = hit.note ? itemOf(known.s, hit.c) : hit
    if (!to) return
    then(async () => {
      // on the page already: marked, and nothing is turned
      if (pos.item === to.item) {
        const item = await prepare(to.item)
        if (pieceOf(item.firsts, to.at) === pos.piece && frame.pages.pageOf(to.at) === frame.pages.page()) { markHits(); return }
      }
      const was = placeNow()
      await go(to.item, { at: to.at })
      if (gone) return
      markHits()
      landed(was, !stepping)
      stepping = true
    })
  }
  function unmark () {
    stepping = false
    if (search.on()) { search.clear(); markHits() }
  }
  function showSearch () {
    if (pos) showCard('search', true, FIND_TEXT.title, closeSheet(), ...search.panel())
  }

  function showAbout () {
    if (!book) return
    const rows = R.aboutRows({ file: file.name, size: file.size, version: book.version, format: book.format, torrent: file.torrent, details: book.details, language: languageName(book.details.language), left: known?.left })
    showCard('about', true, 'about this file', h('dl', {}, ...rows.map(r => h('div', {}, h('dt', {}, r.name), h('dd', {}, r.text, r.note && h('small', {}, r.note))))),
      env.again && h('p', { class: 'small' }, env.again),
      acts(button(toFile, () => env.showFile()), button('save a copy', () => env.saveCopy()), button('close', shutCard, { link: true })))
  }

  /* ------------------------------------------------------------- what is pressed */

  const wheel = R.createWheel({ now })
  function heard (ev) {
    if (gone || !pos) return false
    switch (ev.type) {
      case 'press': {
        if (shown?.modal || shown?.kind === 'never') { shutCard(); return true }
        if (shows()) { controls(false); return true }
        if (notes.press(ev.x, ev.y)) return true
        const does = R.pressAt(ev.x, ev.width, rtl, set.forward)
        // a picture is opened by a press on it; one that fills the page leaves its sides for turning
        if (ev.picture && (does === 'controls' || !ev.big)) showPicture(ev.picture); else act(does)
        return true
      }
      case 'swipe': { const t = R.swipeTurn(ev, rtl); if (t && !shown?.modal) act(t); return true }
      case 'wheel': { const t = wheel(ev); if (t && !shown?.modal) act(t); return true }
      case 'link': if (shows()) controls(false); follow(ev); return true
      case 'key': return env.onKey(ev)
      case 'select': if (!shown?.modal) notes.chosen(ev); return true
      case 'shifted': aloud?.draw(); notes.shutBar(); notes.redraw(); return true
      case 'moved': if (ev.scrolled) scrolled(); else arrived(); return true
      case 'move': {
        const near = ev.y < R.EDGE || ev.y > ev.height - R.EDGE
        if (!near) { timers.clearTimeout(restTimer); restTimer = null; if (shows() && !uiTimer) leaveLater() } else if (!shows() && !restTimer && !shown) restTimer = timers.setTimeout(() => { restTimer = null; controls(true) }, 250)
        return true
      }
    }
    return false
  }

  // a line at the foot holds the arrows only while the focus is in it
  const inCard = () => !!shown && (shown.modal || card.contains(layer.ownerDocument?.activeElement))
  const stepFocus = by => {
    const all = (inCard() ? [card] : notes.bar.contains(layer.ownerDocument?.activeElement) ? [notes.bar] : [...bars, ...(along?.open ? [along.el] : [])]).flatMap(b => [...b.querySelectorAll('button, a, select, input')]).filter(b => !b.disabled && !b.hidden && b.offsetParent !== null && b.getAttribute('type') !== 'range')
    const at = all.indexOf(layer.ownerDocument?.activeElement)
    all[at < 0 ? 0 : (at + by + all.length) % all.length]?.focus()
  }
  // a remote cannot open a list to choose from: ok goes to its next choice
  function nextOption (el) {
    const all = [...el.querySelectorAll('option')].map(o => o.getAttribute('value'))
    el.value = all[(all.indexOf(el.value) + 1) % all.length]
    el.dispatchEvent(new Event('change'))
  }
  /** What a key, a remote's button, a press or a button asks for. -> was there something to do */
  function act (name) {
    if (name === 'close') { env.close(); return true }
    if (picture) {
      if (name === 'escape' || name === 'ok') picture.close()
      else if (name === 'larger' || name === 'smaller') picture.zoom(name === 'larger' ? ZOOM.step : 1 / ZOOM.step)
      return true
    }
    const active = layer.ownerDocument?.activeElement
    const walking = [...bars, card, notes.bar, ...(along ? [along.el] : [])].some(b => !b.hidden && b.contains(active))
    if (!pos) { // the screens before the page
      if (name === 'escape') { env.close(); return true }
      const all = [...mid.querySelectorAll('button')]
      if (name === 'ok' && all.includes(active)) { active.click(); return true }
      if (['up', 'down', 'left', 'right'].includes(name) && all.length) { const at = all.indexOf(active); all[(at + (name === 'up' || name === 'left' ? -1 : 1) + all.length) % all.length].focus(); return true }
      return false
    }
    if (name === 'prev' && shown?.kind === 'end') { shutCard(); return true }
    if (name === 'contents' || name === 'type' || name === 'search') {
      if (shown?.kind === name) shutCard(); else { cover(); ({ type: showType, contents: showContents, search: showSearch })[name]() }
      return true
    }
    if (name === 'listen') { if (!aloud) return 'edge'; cover(); aloud.listen(); return true }
    if (name === 'escape' && !shown?.modal && notes.shutBar()) { if (pos) frame.pages.unselect(); return true }
    if (name === 'escape' && aloud?.stands(shown?.kind)) { shutCard(); return true }
    if (name === 'hit-prev') return !shown?.modal && search.step(-1)
    if (name === 'ok' && !shown?.modal && !walking && search.step(1)) return true
    if (name === 'bookmark') { if (shown?.modal) return false; notes.bookmark(); return true }
    // Escape takes the marks of a search away before it does anything else
    if (name === 'escape' && !shown?.modal && search.on()) { unmark(); return true }
    if (shown?.kind === 'note' && (name === 'up' || name === 'down')) {
      const text = card.querySelector('.rnote')
      if (text && text.scrollHeight > text.clientHeight) { text.scrollTop += (name === 'up' ? -1 : 1) * Math.max(40, text.clientHeight - 40); return true }
    }
    if (name === 'way') {
      const c = ways.take()
      if (c != null) { if (shown?.modal) shutCard(); unmark(); then(() => jumpTo(c, { keep: false })) }
      drawPlace()
      return c != null
    }
    if (name === 'larger' || name === 'smaller') { change('size', S.stepSize(shape.size, name === 'larger' ? 1 : -1)); return true }
    if (name === 'full') { env.screen?.toggle(); return !!env.screen }
    const does = ['prev', 'next', 'chapter-prev', 'chapter-next'].includes(name) && !walking && !shown?.modal ? name : name.startsWith('chapter-') ? name : R.readerDoes(name, { rtl, card: !!shown?.modal || (['up', 'down', 'escape'].includes(name) && inCard()), controls: shows(), walking })
    switch (does) {
      case 'next': if (!along?.same()) then(() => turn(1)); return true
      case 'prev': then(() => turn(-1)); return true
      case 'chapter-next': then(() => chapter(1)); return true
      case 'chapter-prev': then(() => chapter(-1)); return true
      case 'show': controls(true); return true
      case 'walk': { const first = shown && card.querySelector('button'); if (first) first.focus(); else controls(true, { walk: true }); return true }
      case 'hide': controls(false); return true
      case 'step:1': stepFocus(1); return true
      case 'step:-1': stepFocus(-1); return true
      // a press that comes by a name (a remote's ok) does not answer what is the owner's own to answer, nor take anything away
      case 'click': {
        const kept = active?.closest?.('[data-owner], [data-pad="no"]')
        if (kept && kept !== layer) return 'no'
        if (active?.tagName === 'SELECT') nextOption(active); else active?.click?.()
        return true
      }
      case 'shut-card': if (shown?.kind === 'hint') env.tell(); shutCard(); return true
      case 'close': env.close(); return true
    }
    return false
  }

  /** The window is another one: the same first word on another page. */
  function fit () {
    if (!pos || !frame) return
    picture?.fit()
    then(async () => {
      if (!pos) return
      refit()
      if (shown?.kind === 'type') card.replaceChildren(h('h3', {}, 'type'), ...typeKids())
    })
  }

  function languageName (tag) { try { return tag ? new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) : '' } catch { return '' } }

  // the last page's sign was found: nothing of the book is read until somebody asks for it
  if (env.crashed) {
    screen('crashed', closeCross(), h('h2', {}, file.title), h('p', {}, R.READ_TEXT.crashed), acts(button('try again', () => begin(), { k: 'retry' }), button(toFile, () => env.showFile(), { link: true, k: 'file' })))
    mid.querySelector('.acts button').focus()
  } else begin()

  return {
    act,
    fit,
    /** What a remote is told of the open book: these three and nothing else. */
    told: () => pos ? { title: book.details.title || file.title, chapter: chapterName(), pct: pct() } : null,
    /** What is on the screen, for the page around it and for the checks. */
    at: () => ({ open: !!pos, item: pos?.item, piece: pos?.piece, page: pos ? frame.pages.page() : null, place: placeNow(), percent: pct(), counted: !!known, card: shown?.kind ?? null, controls: shows(), ended }),
    controlled: () => !pos || shows() || !!shown?.modal || !notes.bar.hidden,
    /** What is kept of the book changed: here, in another tab or on another device. */
    news () { if (gone || !pos) return; notes.news(); offer.news() },
    /** To a place, once the book is open: the reader's own place stays the way back. how: { link, done }, as lead takes them. */
    openAt (c, how) { const to = { c, ...how }; if (pos && known) lead(to); else asked = to },
    /** The recording in the dock began, stopped or went elsewhere. */
    sound () { if (pos && !gone) along?.look() },
    /** The page may go away: the open page is kept now. */
    leave () { keeper.leave(); notes.leave() },
    destroy () {
      if (gone) return
      keeper.leave()
      notes.leave()
      offer.stop()
      gone = true
      env.sign.off()
      over.abort()
      for (const t of [uiTimer, restTimer, tick, settle]) timers.clearTimeout(t)
      awake.stop()
      pos = null
      along?.stop(); layer.style.setProperty('--r-along', '0px') // the next book has the same layer
      for (const a of ['data-end', 'data-ui']) layer.removeAttribute(a) // or its page would be hidden
      search.stop()
      picture?.close()
      seen?.removeEventListener?.('visibilitychange', onSeen)
      frame?.destroy()
      layer.replaceChildren()
    }
  }
}
