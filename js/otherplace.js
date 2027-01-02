// The place another device has in a book: when it is offered in the reader, what is said of it there and on the book's page.
// A place is offered whether it is further on or further back, once, and never while a page is being turned; nothing moves
// by itself. Pure; loaded with the page.
import { percent } from './bookstart.js'
import { chapterWords, dayWords } from './booklines.js'
import { readState } from './texts.js'

const PAGE = 1800 // characters a page has, about, where none is laid out
const NOTE = 600 // ms a page has to stand before something is said on it
const AGAIN = 1000

/** 'just now', '5 minutes ago', 'an hour ago', 'yesterday', 'on Friday'. at: unix seconds; one that is ahead is just now. */
export function agoWords (at, now = Date.now()) {
  const min = Math.floor((now / 1000 - at) / 60)
  if (min < 1) return 'just now'
  if (min < 60) return min === 1 ? 'a minute ago' : min + ' minutes ago'
  const hours = Math.floor(min / 60)
  return hours === 1 ? 'an hour ago' : hours < 24 ? hours + ' hours ago' : dayWords(at, now)
}

// where a place stands in the book as it is counted here; one counted in other words is the same share of it
const inBook = ([c, n], total) => n && total && n !== total ? Math.round(Math.min(1, c / n) * total) : c
/** 'chapter 3'; with the percent where both places are in one chapter, and that alone in a book without chapters. */
function named (facts, c, beside) {
  const name = chapterWords(facts, c, { short: true })
  const pct = percent(c, facts.n) + ' %'
  return !name ? pct : name === chapterWords(facts, beside, { short: true }) ? name + ', ' + pct : name
}

/** The card in the reader. facts: { n, toc }; here, c: this page's place and the other one; at: when that was. */
export function offerWords (facts, here, c, at, now = Date.now()) {
  const where = named(facts, c, here)
  const ago = agoWords(at, now)
  const when = ago[0].toUpperCase() + ago.slice(1) + '.'
  return {
    title: c > here ? `On another device you went further: ${where}.` : `On another device you went back to ${where}.`,
    text: c > here ? when + ' This page stays where it is until you choose.' : when,
    go: 'go to ' + where,
    stay: 'stay here'
  }
}

/**
 * The book's page, where this device's place and the newest of the others differ. t: markstore.js read(); facts: { n, toc }
 * or null. -> { reading: what this device read, since **read** opens that, other: 'on another device: chapter 3 · an hour ago' } or null.
 */
export function twoPlaces (t, facts, now = Date.now()) {
  if (!t?.own || !t.other || t.w?.[0]) return null
  const n = facts?.n || t.own[1] || t.other[1]
  const here = inBook(t.own, n); const c = inBook(t.other, n)
  if (!n || Math.abs(c - here) < PAGE) return null
  return { reading: readState({ place: t.own }), other: `on another device: ${named({ n, toc: facts?.toc ?? [] }, c, here)} · ${agoWords(t.other[2], now)}` }
}

/**
 * Offers each newer place of another device once. read(): markstore.js read() of the book; on(): is it wanted; free(): may
 * something be said now; show(place [c, n, at, f]): says it, or finds that it is this very page; tell(at): it was offered.
 * -> { start(since): places up to then are known already, news(): something changed, turned(),
 * due(): when the place that waits was read there, 0 without one; drop(at): one from then or before is no longer said, stop() }
 */
export function createOffer ({ read, on, free, show, tell, timers = globalThis }) {
  let since = Infinity // before start() nothing is new
  let due = null
  let timer = null
  const wait = ms => { timers.clearTimeout(timer); timer = timers.setTimeout(look, ms) }
  function look () {
    timer = null
    if (!due) return
    if (!on()) { due = null; return }
    if (!free()) { wait(AGAIN); return }
    const place = due
    due = null // also when a page was turned here while it waited: that page does not answer it
    tell(place[2])
    show(place)
  }
  function news () {
    const { own, other: o } = read() ?? {}
    if (!on() || !o || !(o[2] > since) || own?.[2] >= o[2]) return
    since = o[2]
    due = o
    wait(NOTE)
  }
  return {
    start (at) { since = at; news() },
    news,
    /** The page is turned or scrolled: what waits is said once the next one stands. */
    turned () { if (due) wait(NOTE) },
    due: () => on() && due ? due[2] : 0,
    drop (at) { if (due && due[2] <= at) due = null },
    stop () { timers.clearTimeout(timer); due = null; since = Infinity }
  }
}
