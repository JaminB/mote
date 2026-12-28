// Which song the dock is about. app.js keeps the facts in S; they change together here, and nowhere else but to null:
//   opening  { hash, idx, order, kept, held }: asked for, not there yet. order: null for a book; kept: what it took the place of;
//            held: paused meanwhile, so that it arrives without playing
//   kept     { order, from }: came back after a reload, nothing in the element. from: seconds, when not the saved place
//   play     { hash, idx }: in the element, with its order in `order` (null for a book, or until it is asked for)
// Each function changes s in place: an opening is known by its identity.
import { continues, missed } from './playorder.js'
import { without } from './comeback.js'
import { renamed } from './listview.js'

/** -> { from: 'opening' | 'kept' | 'play', h, i, order } | null. A book on its way is not a song: what it follows still counts. */
export function about ({ opening, kept, play, order }) {
  if (opening?.order) return { from: 'opening', h: opening.hash, i: opening.idx, order: opening.order }
  if (kept) return { from: 'kept', h: kept.order.now.h, i: kept.order.now.i, order: kept.order }
  return play ? { from: 'play', h: play.hash, i: play.idx, order } : null
}

export function setOrder (s, order) {
  if (s.opening?.order) s.opening.order = order
  else if (s.kept) s.kept.order = order
  else s.order = order
}

/** A file was asked for. o: { hash, idx, at, order }. */
export function asked (s, o) {
  s.opening = { ...o, kept: s.kept || s.opening?.kept || null }
  s.kept = null
}

/** Pause, or play after it, while what was asked for is on its way. */
export function hold (s, yes) { if (s.opening) s.opening.held = yes }

/** Play for what was held on its way: it comes and plays. -> was there any? */
export function letCome (s) {
  if (!s.opening?.held) return false
  hold(s, false)
  return true
}

/** A file is in the element, also one that was never announced (a link to a torrent not known yet): nothing else is left. */
export function plays (s, play, order = null) {
  s.opening = s.kept = null
  s.play = play
  s.order = order
}

/**
 * What was asked for did not come, or was stopped: next and previous go on from it, not to it again. A bridge that is not
 * up yet does not cost the song that came back; Stop does.
 */
export function failed (s, stopped = false) {
  const { order, kept } = s.opening
  s.opening = null
  if (continues(s.order, order)) s.order = missed(order, s.order)
  if (!kept || s.play || stopped) return
  s.kept = continues(kept.order, order) && order.now.id !== kept.order.now.id ? { order: missed(order, kept.order) } : kept
}

// Everything here that holds an order.
const holders = s => [s, s.opening, s.kept, s.opening?.kept].filter(x => x?.order)

/** A playlist changed: its entries' new ids, in every order here that goes through it. idsOf(ctx) -> Map | null, asked once each. */
export function rename (s, idsOf) {
  const maps = new Map()
  for (const o of holders(s)) {
    const { ctx } = o.order
    if (!maps.has(ctx)) maps.set(ctx, idsOf(ctx))
    if (maps.get(ctx)) o.order = renamed(o.order, maps.get(ctx))
  }
}

/** The song of before the reload, unless something was asked for already. */
export function cameBack (s, order) {
  if (!s.play && !s.opening) s.kept = { order }
}

/**
 * The torrents of the songs here that are in the library, has(h). One that was among them and is not in the library any more
 * was removed after its songs were put here; one a linked Mote has, put here after that, never is: leave tells them apart.
 */
export function heldOf (s, has) {
  const held = new Set()
  for (const list of [s.queue, ...holders(s).map(({ order: o }) => [o.now, o.at, ...o.back, ...o.ahead])]) {
    for (const { h } of list) if (!held.has(h) && has(h)) held.add(h)
  }
  return held
}

/**
 * Torrents left the library: their songs leave every order and the queue. The song that plays or is on its way stays what
 * it is. -> { queued: how many left the queue, dropped: the song that came back is gone } | null when nothing changed.
 */
export function leave (s, gone) {
  let changed = false; let dropped = false
  const { queue } = without({ order: null, queue: s.queue }, gone) || s
  const queued = s.queue.length - queue.length
  s.queue = queue
  // -> does the song itself stay?
  const strip = holder => {
    const left = holder?.order && without({ order: holder.order, queue: [] }, gone)
    if (!left) return true
    changed = true
    if (left.order) holder.order = left.order
    return !!left.order
  }
  strip(s); strip(s.opening)
  if (s.opening && !strip(s.opening.kept)) s.opening.kept = null
  if (!strip(s.kept)) { s.kept = null; dropped = true }
  return changed || queued ? { queued, dropped } : null
}
