// The switch between reading and listening, inside the reader: **listen from here**, the card that says how sure Mote is, the
// thin line beside the lines the place most likely lies in, and the way in from the recording. It keeps no place: a jump
// here is the reader's own jump, with its way back, and the recording's place is the player's.
import { h } from './ui.js'
import { listenAt, readAt, compare } from './bookspan.js'
import { SHOW } from './pairplaces.js'
import { PAIR_TEXT, listenWords, readWords, apartCard, apartWords, mayAnswer, mayShow, offerText } from './pairwords.js'
import { ALONG_TEXT } from './alongwords.js'
import { askKids } from './pairview.js'

/**
 * env: of app.js, null where the library has no recording of this book:
 *   time(facts, read) -> a promise, once the book's own timing is known: kept from before, or what read() gives,
 *   pair(facts, lang) -> bookspan.js createPair() or null, heard() -> { T, at, finished }, play(T) and open() (both leave the reader),
 *   answer(0, 1 or 2), show(c, T, n: characters of the book) -> a promise of { id, undo() -> a promise of whether } or null: **this is the place**, hears(paused): seconds into the recording in the dock while it plays, or also while it is paused, or null, info { title, kind, sound }, arrive: seconds into the recording the reader came from, or null
 * page() -> { c, end } of the open page; known(): the counted book; lang(); lines(from, to): bookframe.js, in characters of the book;
 * jump(c, done); back(): to the place left by the last jump; own(): the reader's own place [c, , at] or null; since(): when the place the book opened at was read;
 * other(): when a newer place of another device was read that is still to be offered, or 0; answered(at): none from before then is to be offered; chapter(c); along(): readalong.js;
 * card(kind, modal, title, ...kids), shut(), say(kind, text, ...buttons), button, acts, height(): of the window
 */
export function createReadListen ({ env, page, known, lang, lines, jump, back, own, since, other, answered, chapter, along, card, shut, say, button, acts, height, now = Date.now }) {
  const layer = h('div', { class: 'rspans', 'aria-hidden': 'true' })
  let marked = null // { from, to }
  let steady = null // the same, of what plays while the pages are open: a card's own marks go before it
  const markOf = span => span?.from != null ? { from: span.from, to: Math.max(span.from + 1, span.to), whole: span.exact === 'paragraph', each: span.exact === 'sentence' } : null
  let came = null // { T, at }: where the recording was heard to, when the reader came from there
  let held = null // what begin() has to look at again, once the other device's place was answered
  /** The lines are marked where they stand now. -> the side of the window the card has to leave free, or null */
  function draw () {
    const marks = marked ?? steady
    const found = marks ? lines(marks.from, marks.to, marks.each ? 'each' : marks.whole) : []
    const wash = marks?.whole || marks?.each
    layer.replaceChildren(...found.map(l => {
      const el = h('i', wash ? { class: 'wash' } : {})
      el.style.left = Math.round(wash ? (l.rtl && !marks.each ? l.edge - l.width : l.edge) : l.rtl ? l.edge + 8 : l.edge - 10) + 'px'
      if (wash) el.style.width = Math.round(l.width) + 'px'
      el.style.top = Math.round(l.top) + 'px'
      el.style.height = Math.round(l.height) + 'px'
      return el
    }))
    if (!found.length) return null
    const top = Math.min(...found.map(l => l.top)); const end = Math.max(...found.map(l => l.top + l.height))
    return top > height() - end ? 'top' : 'bottom'
  }
  function show (kind, w, span, buttons) {
    marked = markOf(span)
    const side = draw()
    const keep = marked // a card that is shut for this one takes its own marks away, not these
    const el = card(kind, false, null, w.label && h('p', { class: 'rdeg' }, w.label), h('p', { class: 'rtit' }, w.title), w.text && h('p', {}, w.text), acts(...buttons))
    marked = keep; draw()
    el.setAttribute('aria-label', w.title)
    if (side) el.setAttribute('data-side', side)
    el.querySelector('button')?.focus({ preventScroll: true })
  }
  const no = (label = 'not now') => button(label, shut, { link: true, k: 'not' })
  const ask = (p, then) => {
    const el = card('pair', true, PAIR_TEXT.ask, ...askKids({ p, info: env.info, button, shut, done: a => { env.answer(a); shut(); then() } }))
    el.querySelector('input')?.focus()
  }
  // the pairing as it is now, asked about first where it has to be; null when there is nothing more to do
  function ready (again) {
    const facts = known()
    if (!facts) { say('count', PAIR_TEXT.counting); return null }
    const p = env.pair(facts, lang())
    if (p?.state === 'ask') { ask(p, again); return null }
    return p
  }

  function listen () {
    const at = page()
    const p = at && ready(listen)
    if (!p) return
    if (p.state === 'apart') {
      const w = apartCard(p, env.heard().T ?? 0)
      const go = p.reason === 'one-piece' ? () => env.open() : () => env.play(null)
      show('listen', w, null, [button(w.go, go, { go: true, k: 'go' }), w.again && button(w.again, () => ask(p, listen), { k: 'again' }), no()].filter(Boolean))
      return
    }
    const to = listenAt(p, at.c, at.end)
    const w = listenWords(p, to)
    const turns = along().may(to)
    const open = ['about', 'chapter'].includes(to.degree) && button(to.exact === 'sentence' ? ALONG_TEXT.follow : turns ? ALONG_TEXT.listen : ALONG_TEXT.stay, () => { shut(); along().start(to.T, turns) }, { k: 'along' })
    show('listen', w, to, [w.go && button(w.go, () => env.play(to.T), { go: true, k: 'go' }), open, w.other && button(w.other, () => env.open(), { k: 'other', go: !w.go }), no()].filter(Boolean))
  }

  /** The book is opened where the recording was heard to. */
  function arrive (T) {
    came = { T, at: now() }
    const p = ready(() => arrive(T))
    if (!p) return
    if (p.state === 'apart') {
      const w = p.reason === 'one-piece'
        ? { title: 'This recording is one piece without chapters, so Mote cannot find its place in the book.', text: PAIR_TEXT.find }
        : { title: 'This recording does not follow this book.', text: apartWords(p) + ' This page is where you last read.' }
      show('arrive', w, null, [button('close', shut, { k: 'not' }), mayAnswer(p) && button(PAIR_TEXT.together, () => ask(p, () => arrive(T)), { link: true, k: 'again' })].filter(Boolean))
      return
    }
    const to = readAt(p, T)
    const w = readWords(p, to, T)
    if (mayShow(p) && to.exact !== 'sentence') w.text += ' ' + PAIR_TEXT.find
    if (to.degree === 'guess' || (to.degree === 'beside' && !to.next)) { show('arrive', w, null, [button('close', shut, { k: 'not' })]); return }
    const had = own()
    jump(to.c, moved => show('arrive', w, to, [moved && had && button('back to where you last read', () => { shut(); back() }, { k: 'back' }), button('close', shut, { link: moved && !!had, k: 'not' })].filter(Boolean)))
  }

  /** c: the first of the words that were chosen. -> what **this is the place** does, null where nothing was heard just now or the two cannot be tied */
  function tie (c) {
    const T = env.hears?.() ?? (came && now() - came.at < SHOW.for * 1000 ? env.hears?.(true) ?? came.T : null)
    const p = T != null && known() ? env.pair(known(), lang()) : null
    if (!mayShow(p)) return null
    return async () => {
      const kept = await env.show(c, T, known().n)
      if (kept) came = null // one sentence was heard last
      shut()
      const fits = kept && env.pair(known(), lang()).places.used.some(x => x.id === kept.id)
      say('place', !kept ? PAIR_TEXT.unkept : fits ? PAIR_TEXT.kept : PAIR_TEXT.unfit, button('fine', shut), ...(kept ? [button('undo', async () => { shut(); if (!await kept.undo()) say('place', PAIR_TEXT.stuck, button('fine', shut)) }, { link: true, k: 'undo' })] : []))
    }
  }

  return {
    layer,
    /** Is this a card that speaks of the page that is open? No page turns under it by itself. */
    stands: kind => kind === 'listen' || kind === 'arrive',
    tie,
    listen,
    draw,
    /** The lines the sound is in, marked while no card marks its own; null: none. */
    mark (span) { steady = markOf(span); if (!marked) draw() },
    /** The card went. */
    shut () { marked = null; draw() },
    /** The book is counted. wanted(): may the place from the recording be offered. */
    begin (wanted) {
      held = null
      if (env.arrive != null) { answered(env.heard().at); arrive(env.arrive); return }
      const at = page(); const facts = known()
      const heard = wanted() && at && facts && env.heard()
      // only what was heard later, and further on: an earlier place is no progress
      if (!heard || heard.T == null || heard.finished || !(heard.at > since())) return
      const p = env.pair(facts, lang())
      if (p?.state !== 'go' || compare(p, at.c, heard.T)?.is !== 'heard') return
      const to = readAt(p, heard.T)
      if (to.degree === 'beside' && !to.next) return
      // one offer at a time, the newer place first
      if (other() > heard.at) { held = wanted; return }
      say('form', offerText(chapter(to.c)), button('read from there', () => { answered(heard.at); shut(); arrive(heard.T) }, { go: true, k: 'go' }), button(PAIR_TEXT.stay, shut, { link: true, k: 'not' }))
    },
    /** The other device's place was answered with staying here, or was this very page. */
    again () { if (held) this.begin(held) },
    /** It was gone to. */
    forget () { held = null }
  }
}
