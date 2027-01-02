// Listening with the pages open: the bar at the reader's foot while this book's recording plays, and the pages that turn along.
// The sound stays the dock's; here are only its buttons. It looks once a second, and not at all while nobody sees the page. A page
// that turned along is never the place read: that stays where the reader left it until they turn a page by hand.
import { h, icon } from './ui.js'
import { ALONG, ALONG_TEXT, alongStep, beginsWords, mayTurn, playsWords } from './alongwords.js'

/**
 * env: of app.js: sound() -> { on: is it this book's recording in the dock, playing, T, total, rate, rates, coming: it was asked for and is on its way,
 *   trouble: { text: why it does not sound, over: it will not by itself } or null }, along(T): plays without leaving the reader,
 *   toggle(), skip(seconds), setRate(r), pair(facts, lang)
 * page() -> { c, end } or null; room(less): characters on a page, which is to lose so many pixels; known(), lang(), chapter(c); mark(span or null): readlisten.js; go(c, still): turns to a place by
 * itself, a promise, when still() holds once its turn comes; jump(c): the reader's own jump; free(): nothing stands open that a turn would take away; here(): the place open now;
 * fit(had): the bar came or went, had: it took the focus with it; left(c): the pages followed until now, and c is the place they left; seen(): is the page on the screen
 */
export function createReadAlong ({ env, page, room, known, lang, chapter, mark, go, jump, free, here, fit, left, seen, button, timers, now = Date.now }) {
  const pic = (name, label, run, k) => { const b = button('', run, { k }); b.setAttribute('class', 'ric'); b.setAttribute('aria-label', label); b.replaceChildren(icon(name)); return b }
  const play = pic('pause', 'Pause', () => { if (what === 'retry') return acts.retry(); env.toggle(); look() }, 'along-play')
  const line = h('b', {}); const deg = h('span', { class: 'deg' }); const does = h('span', {})
  const act = button('', () => acts[what]?.(), { link: true, k: 'along-act' })
  const skip = by => { const b = button(by < 0 ? '30 \u21ba' : '\u21bb 30', () => { env.skip(by * ALONG.step); look() }, { k: by < 0 ? 'along-back' : 'along-on' }); b.setAttribute('class', 'rw by'); b.setAttribute('aria-label', by < 0 ? '30 seconds back' : '30 seconds on'); return b }
  const rate = h('select', { 'aria-label': 'speed', onchange: () => env.setRate(+rate.value) })
  const cross = button('\u00d7', () => close(), { k: 'along-close' }); cross.setAttribute('class', 'ric'); cross.setAttribute('aria-label', ALONG_TEXT.shut)
  const over = h('i', { class: 'over' })
  const el = h('div', { class: 'ralong', role: 'group', 'aria-label': 'the recording' }, over,
    h('div', { class: 'in' }, play, h('div', { class: 'what' }, line, h('p', {}, deg, does, act)), skip(-1), skip(1), rate, cross))
  el.hidden = true
  const set = (node, text) => { if (node.textContent !== text) node.replaceChildren(text) }

  let led = false // the pages follow
  let put = false // the reader chose that the page stays
  let from = null // the place the pages left when they first turned by themselves
  let aim = null // { T, at }: where the sound was sent
  let shut = false // the bar was closed: it comes again when it is asked for
  let timer = null
  let turning = false
  let turned = -Infinity
  let drawn = null // the span that is marked
  let what = null // what the button does
  let heard = -Infinity // when this recording was last in the dock
  let to = null // where the button leads
  let at = 0 // seconds into the recording: where it was last, or is to begin
  let speeds = ''

  const acts = {
    again () { led = true; look() },
    turn () { const c = to; stop(); jump(c) },
    retry () { send(at) }
  }
  const marks = span => {
    if (!span === !drawn && (!span || (span.exact === drawn.exact && (span.exact === 'sentence' ? span.from === drawn.from : Math.abs(span.from - drawn.from) < ALONG.redraw && Math.abs(span.to - drawn.to) < ALONG.redraw)))) return
    drawn = span; mark(span)
  }
  /** -> the place the pages left, when they had turned by themselves */
  function stop () {
    const was = from
    led = false; from = null; aim = null
    return was
  }
  function show (on) {
    if (on === !el.hidden) return
    const had = !on && el.contains(el.ownerDocument?.activeElement) // asked first: hiding may drop the focus
    el.hidden = !on
    if (!on) marks(null)
    fit(had)
  }
  function hide () {
    const was = stop()
    if (was != null) left(was)
    timers.clearTimeout(timer); timer = null
    show(false)
  }
  function close () { shut = true; hide() }

  /** Looks where the sound is, and does what that asks for. */
  function look () {
    timers.clearTimeout(timer); timer = null
    const s = env.sound()
    if (s.on) heard = now(); else if (!el.hidden && now() - heard < ALONG.gap) { timer = timers.setTimeout(look, 250); return }
    const over = !!s.trouble?.over
    const coming = aim && !s.on && !over && (s.coming || now() - aim.at < ALONG.start)
    if (!s.on && !coming && !(over && aim)) { hide(); return }
    if (shut || (el.hidden && !s.playing && !coming)) return
    if (!seen()) return // the page's own sign that it is seen again looks
    show(true)
    const until = draw(s, coming)
    // once a second, and sooner where the next sentence begins before that
    if (s.playing || coming) timer = timers.setTimeout(look, until == null ? 1000 : Math.max(100, Math.min(1000, Math.ceil((until - s.T) / (s.rate || 1) * 1000) + 20)))
  }
  function draw (s, coming) {
    const facts = known()
    const p = facts ? env.pair(facts, lang()) : null
    const T = coming || !s.on ? null : s.T
    at = T ?? aim?.T ?? at
    if (aim && T != null && (Math.abs(T - aim.T) < ALONG.near || now() - aim.at > ALONG.wait)) aim = null
    const open = page()
    const w = alongStep({ p, T, page: open, room: room(), led, put })
    const bad = s.trouble
    const words = T == null && !bad?.over ? { text: ALONG_TEXT.starts, part: 0 } : playsWords(p, at, s.total)
    const going = !bad?.over && (s.playing || !!coming)
    if (play.getAttribute('aria-label') !== (going ? 'Pause' : 'Play')) { play.setAttribute('aria-label', going ? 'Pause' : 'Play'); play.replaceChildren(icon(going ? 'pause' : 'play')) }
    set(line, words.text)
    over.style.transform = `scaleX(${words.part.toFixed(3)})`
    what = bad ? bad.over ? 'retry' : null : w.act; to = w.c
    set(deg, bad ? bad.text : w.begins ? beginsWords(chapter(w.c)) : w.label)
    deg.setAttribute('class', bad || w.begins ? 'begins' : 'deg')
    set(does, bad ? bad.over ? ' \u00b7 ' : '' : w.begins ? ' ' : (w.label && (w.text || w.act) ? ' \u00b7 ' : '') + w.text)
    const had = act === el.ownerDocument?.activeElement
    set(act, what ? ALONG_TEXT[what] : ''); act.hidden = !what
    if (had && act.hidden) play.focus({ preventScroll: true })
    if (speeds !== s.rates.join() + s.rate) {
      speeds = s.rates.join() + s.rate
      rate.replaceChildren(...s.rates.map(r => h('option', { value: String(r) }, r + '\u00d7'))); rate.value = String(s.rate)
    }
    marks(w.span)
    if (w.turn && !bad && !aim && !turning && free()) turn(w.c)
    return w.until
  }
  async function turn (c) {
    turning = true
    const was = here()
    const went = await go(c, () => led && free()).catch(() => null)
    turning = false
    if (went === null) { stop(); return } // the next page could not be shown: the reader's own turn says why
    if (!went) return
    from ??= was
    turned = now()
    if (!el.hidden) marks(drawn)
  }

  function start (T, turns) {
    shut = false; led = turns; put = !turns; from = null
    send(T)
  }
  function send (T) { aim = { T, at: now() }; env.along(T); look() }

  return {
    el,
    look,
    get open () { return !el.hidden },
    get high () { return el.hidden ? 0 : ALONG.high },
    /** Have pages turned by themselves since the reader turned one? Their time says nothing about how fast somebody reads. */
    get led () { return led || from != null },
    /** May the pages turn from there on? at: bookspan.js listenAt() */
    may: at => mayTurn(at, room(el.hidden ? ALONG.high : 0)),
    /** Plays from T seconds on, with this page open. turns: and the pages turn along. */
    start,
    /** The reader turned or jumped by hand: the sound goes on, the pages do not. -> the place the pages had left, or null */
    hand () {
      const was = stop()
      if (!el.hidden) look()
      return was
    },
    /** A press for the next page that came just as it turned by itself. */
    same: () => led && now() - turned < ALONG.again,
    stop () { timers.clearTimeout(timer); timer = null; led = false }
  }
}
