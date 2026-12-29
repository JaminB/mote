// The order music plays in: shuffle, repeat, next, previous. Pure; app.js holds the one order in use and plays what
// is named here, shelves.js (songsOf) lists the songs. Only for songs: an audiobook is never given to this module.
//
// A song is { id, h, i, by }: which entry of the list it is, its file, and whose it is for spreading (its artist; in an
// artist's own songs, the album). In the library a file is one entry and its id is "hash:idx"; a list that may hold a
// file twice has to give each entry an id of its own, since everything here goes by the id.
// An order is a plain value, never changed in place, so a song that never comes leaves the one in use as it was:
//   ctx    where the songs come from: 'album:<id>', 'artist:<id>' or 'music'
//   picks  which recording of an album held twice this order goes through (shelves.js picksOf)
//   seed   a 32-bit number. A song's place comes from the seed and its id alone: a song added lands somewhere, and the
//          others keep their order
//   first  the id of the song this pass began with: the pass goes round from its place
//   heard  the ids this pass has played: whatever changes meanwhile (tags read, songs added), none comes twice and none
//          is left out
//   at     the song of the list where the order stands: the next one follows it
//   now    the song that plays: `at`, or one gone back to
//   lost   set when `now` never came (missed): it is no part of what was heard. The song heard last, or true when not known
//   back   what was played before, oldest first; ahead: the songs gone back from, played again before the order goes on; a
//          queued one is among them only when the queue had no room for it
//
// The queue is apart from the order, since a press begins a new order and the queue outlives it: a plain list of
// { id, h, i, q: true }, first first, the ids unlike any in a list. Its songs play before the order goes on, in the queue's
// own order whatever shuffle says, once, and leave `at` where it is. One gone back from is put back in front, or when the
// queue is full in `ahead`: it plays after the queue.

export const BACK_MAX = 50
export const QUEUE_MAX = 200
export const RESTART_AFTER = 3 // seconds into a song: from there, previous goes to its beginning
const RUN = 2 // songs of one artist in a row, while others can still be put between

export const REPEATS = ['off', 'all', 'one']
/** The stored preference as one of REPEATS. */
export const repeatOf = v => REPEATS.includes(v) ? v : 'off'
/** What a press on repeat turns it to. */
export const cycleRepeat = r => REPEATS[(REPEATS.indexOf(r) + 1) % REPEATS.length]
/** Does previous start this song again, rather than go to the one before? */
export const restarts = seconds => seconds > RESTART_AFTER

const bare = ({ id, h, i, q }) => ({ id: id ?? h + ':' + i, h, i, ...(q && { q }) })
const sameFile = (a, b) => a.h === b.h && a.i === b.i
const ofQueue = list => list.filter(s => s.q)
const inside = songs => song => songs.some(s => s.id === song.id)

// 32 bits from a seed and a text: FNV-1a, then murmur3's finish, so songs that differ in one digit land far apart.
function place (seed, text) {
  let x = 0x811c9dc5 ^ seed
  for (let k = 0; k < text.length; k++) x = Math.imul(x ^ text.charCodeAt(k), 0x01000193)
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return (x ^ (x >>> 16)) >>> 0
}

// The songs by their place, going round from `from`.
const byPlace = (songs, seed, from = 0) => songs
  .map(s => ({ s, at: (place(seed, s.id) - from) >>> 0 }))
  .sort((a, b) => a.at - b.at || (a.s.id < b.s.id ? -1 : 1))
  .map(x => x.s)

/**
 * No artist more than twice in a row: a song that would be the third waits until another's has played. When one
 * artist has so many songs that this cannot be, the longest run allowed is as short as it can be. Nothing else moves,
 * so the order stays the one the places gave. The first song stays first.
 */
function spread (list) {
  const left = new Map() // by -> songs still to come
  for (const s of list) left.set(s.by, (left.get(s.by) || 0) + 1)
  let run = RUN
  for (const [by, n] of left) run = Math.max(run, Math.ceil(n / (list.length - n + (by === list[0].by ? 1 : 0))))
  const taken = new Array(list.length).fill(false)
  const out = []
  let head = 0; let last = null; let row = 0
  let most = null; let look = list.length
  const from = ok => { let k = head; while (taken[k] || !ok(list[k].by)) k++; return k }
  while (out.length < list.length) {
    const rest = list.length - out.length
    // Only an artist with over two thirds of what is left can run out of songs to stand between theirs. One with half
    // or less now cannot get there before a quarter of these have played, so they are counted again only then.
    if (rest <= look) {
      look = rest * 3 / 4
      most = [...left].reduce((a, b) => b[1] > a[1] ? b : a)[0]
    }
    while (taken[head]) head++
    let k = head
    const n = left.get(most)
    if (out.length && n > run * (rest - n)) k = from(by => by === most) // theirs now, or too many are left at the end
    else if (row >= run && list[head].by === last) k = from(by => by !== last)
    const s = list[k]
    taken[k] = true
    left.set(s.by, left.get(s.by) - 1)
    row = s.by === last ? row + 1 : 1
    last = s.by
    out.push(s)
  }
  return out
}

let memo = {} // the last pass worked out: upcoming asks for the same one again and again
/** Every song once, in the order this pass plays them. */
export function passOf (songs, order, shuffle) {
  if (!shuffle || !songs.length) return songs
  const { seed, first } = order
  if (memo.songs !== songs || memo.seed !== seed || memo.first !== first) memo = { songs, seed, first, list: spread(byPlace(songs, seed, place(seed, first))) }
  return memo.list
}

/** The order around a song that was pressed. */
export function newOrder (ctx, seed, ref, picks = []) {
  const now = bare(ref)
  return { ctx, picks, seed, first: now.id, heard: [now.id], at: now, now, back: [], ahead: [] }
}
/** Shuffle was turned on or off: the order goes on from the song that plays; previous still finds what was played. */
export function reshuffle (order, seed, ref = order.now) {
  const now = [order.now, ...[...order.back].reverse()].find(s => sameFile(ref, s)) || bare(ref)
  // a queued song is not of the list: the order goes on from the last one of the list that was played
  const at = now.q ? order.back.findLast(s => !s.q) || order.at : now
  return { ...order, seed, first: at.id, heard: [at.id], at, now, ahead: ofQueue(order.ahead), lost: false }
}
/** The song `now` did not come: next and previous go on from it, though something else is in the element, if anything. */
export const missed = (order, was) => ({ ...order, lost: (was && (was.lost?.id ? was.lost : was.now)) || true })
/** The order as if a song that never came had not been asked for: at the one heard last. What follows goes on past the lost one. */
export function settled (order) {
  const now = order.lost
  if (!now?.id) return order
  const not = list => list.at(-1)?.id === now.id ? list.slice(0, -1) : list // the step put it there
  return { ...order, now, back: not(order.back), ahead: not(order.ahead), lost: false }
}
/** The song a whole album, artist or library begins with, undefined without songs. */
export const firstOf = (songs, seed, shuffle) => shuffle ? byPlace(songs, seed)[0] : songs[0]
/** Did b come out of a by steps (rather than from another press)? */
export const continues = (a, b) => !!a && !!b && a.picks === b.picks

/**
 * After the song that plays. -> { song, order, queue, gone } | null; song: null when nothing follows and only the queue has
 * changed. Repeat one is not looked at: it is only for a song that
 * ended. has(song): true when it can be played, false when it is gone for good, 'away' when it may come back. Asked of queued
 * songs and of those gone back to, which need not be in the list. queue: without the song taken and those gone for good,
 * gone: how many those are; one that is away is passed over and stays.
 */
export function next (songs, order, { shuffle = false, repeat = 'off' } = {}, has = inside(songs), queue = []) {
  const ahead = [...order.ahead]
  const keep = []; let gone = 0; let rest = queue
  const go = (song, moved) => ({ song, gone, queue: [...keep, ...rest], order: { ...order, ...moved, ahead, now: bare(song), back: [...order.back, order.now].slice(-BACK_MAX) } })
  for (let n = 0; n < queue.length; n++) {
    const to = queue[n]; const there = has(to)
    rest = queue.slice(n + 1)
    if (there === true) return go(to)
    if (there === 'away') keep.push(to); else gone++
  }
  while (ahead.length) {
    const to = ahead.pop(); const there = has(to)
    if (there === true) return go(to)
    if (to.q) { if (there === 'away' && keep.length < QUEUE_MAX) keep.push(to); else gone++ }
  }
  const end = () => gone ? { song: null, gone, queue: keep, order: { ...order, ahead } } : null
  const list = passOf(songs, order, shuffle)
  const at = list.findIndex(s => s.id === order.at.id)
  if (!shuffle) {
    const to = at < 0 ? null : list[at + 1] || (repeat === 'all' ? list[0] : null)
    return to ? go(to, { at: bare(to) }) : end()
  }
  const heard = new Set(order.heard)
  const fresh = s => !heard.has(s.id)
  // what the pass went past without playing (it was added, or changed its place) comes before the end
  const left = [...list.slice(at + 1), ...list.slice(0, at + 1)].filter(fresh)
  if (left.length) {
    // A pass is spread as a whole. Once it has changed, what is left of it can put a third song of an artist behind two
    // just heard: then another's comes between, and the order goes on from where it stood.
    const [to] = left
    const k = list.indexOf(to)
    const asPlanned = [order.back.at(-1), order.now].every((s, n) => s && list[k - RUN + n]?.id === s.id)
    const other = !asPlanned && [order.back.at(-1), order.now].every(s => s && songs.find(x => sameFile(x, s))?.by === to.by) && left.find(s => s.by !== to.by)
    const s = other || to
    return go(s, { at: other ? order.at : bare(to), heard: [...order.heard, s.id] })
  }
  if (repeat !== 'all' || !list.length) return end()
  // round again in a new order, not beginning with the song just heard
  const seed = place(order.seed, 'again')
  const [a, b = a] = byPlace(songs, seed)
  const first = a.id === order.now.id ? b : a
  return go(first, { seed, first: first.id, heard: [first.id], at: bare(first) })
}

/** Before the song that plays: what was played, then in album order the song above it. The queue never gets longer than QUEUE_MAX. -> { song, order, queue } | null */
export function prev (songs, order, { shuffle = false, repeat = 'off' } = {}, has = inside(songs), queue = []) {
  const back = [...order.back]
  const again = order.now.q && queue.length < QUEUE_MAX ? { queue: [order.now, ...queue], ahead: order.ahead } : { queue, ahead: [...order.ahead, order.now] }
  const go = (song, ahead, moved) => ({ song, queue: again.queue, order: { ...order, ...moved, ahead, back, now: bare(song) } })
  while (back.length) {
    const was = back.pop()
    if (was.id !== order.now.id && has(was) === true) return go(was, again.ahead)
  }
  if (shuffle) return null
  const at = songs.findIndex(s => s.id === order.now.id)
  const to = at > 0 ? songs[at - 1] : at === 0 && repeat === 'all' && songs.length > 1 ? songs.at(-1) : null
  return to && go(to, ofQueue(order.ahead), { at: bare(to) })
}

/**
 * What a press does, or the end of a song. why: 'next' | 'previous' | 'end'. loading: the song is still on its way, so
 * there is nothing to start again, a press goes on from it, and an end is that of the song before it, which means
 * nothing any more. A song that never played, on its way or missed, does not get into `back`. seconds: how far into it; ended: it had played out.
 * -> null: nothing
 * gone: how many queued songs left because they cannot be played any more.
 *    { again: true, play, order, queue, gone, song }: the same song from its beginning; play: start it, else leave it paused or
 *      playing; song: the entry it is now, when the order went on
 *    { order, queue, gone }: nothing to play, only the queue has changed
 *    { song, order, queue, gone, fresh }: this song; fresh: from its beginning, wherever it was left some other time. In album
 *      order such a song goes on where it was left, as it always did; a queued one starts at its beginning.
 */
export function step (why, { songs, order, queue = [], modes, loading = false, seconds = 0, ended = false, has }) {
  const again = (play, to = { order, queue }) => ({ again: true, play, order: to.order, queue: to.queue, gone: to.gone || 0, ...(to.song && { song: to.song }) })
  if (why === 'end' && loading) return null
  if (why === 'end' && modes.repeat === 'one') return again(true)
  const unheard = loading || !!order.lost
  // after a missed song too: the one before it may have been played on
  if (why === 'previous' && !loading && restarts(seconds)) return again(ended)
  const to = (why === 'previous' ? prev : next)(songs, order, modes, has, queue)
  if (!to) return why === 'previous' && !unheard ? again(ended) : null
  if (!to.song) return { order, queue: to.queue, gone: to.gone }
  if (!unheard && sameFile(to.song, order.now)) return again(true, to)
  if (unheard) to.order = { ...to.order, lost: false, back: why === 'previous' ? to.order.back : order.back }
  return { ...to, fresh: !!to.song.q || modes.shuffle || modes.repeat !== 'off' }
}

/** The songs of a list that may follow by themselves, with the one the order stands at. may(song); the same list when all may. */
export function byItself (songs, order, may) {
  const ok = s => s.id === order.at.id || s.id === order.now.id || may(s)
  return songs.every(ok) ? songs : songs.filter(ok)
}

/** The next n songs of the order as they will play once the queue is empty, fewer when it ends before. */
export function upcoming (songs, order, modes, n, has) {
  const out = []
  while (out.length < n) {
    const to = next(songs, order, modes, has)
    if (!to?.song) break
    out.push(to.song)
    order = to.order
  }
  return out
}

/** A song put at the end of the queue, or in front of it. id: one no other entry ever had. -> the new queue, null when it is full */
export function queueAdd (queue, { h, i }, id, front = false) {
  if (queue.length >= QUEUE_MAX) return null
  const e = { id, h, i, q: true }
  return front ? [e, ...queue] : [...queue, e]
}
export const queueDrop = (queue, id) => queue.filter(e => e.id !== id)
/** One place up (d: -1) or down (1); at the end already, or gone: the same queue. */
export function queueMove (queue, id, d) {
  const at = queue.findIndex(e => e.id === id)
  if (at < 0 || !queue[at + d]) return queue
  const out = [...queue]
  ;[out[at], out[at + d]] = [out[at + d], out[at]]
  return out
}
