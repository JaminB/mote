// The order music plays in: shuffle, repeat, next, previous. Pure; app.js holds the one order in use and plays what
// is named here, shelves.js (songsOf) lists the songs. Only for songs: an audiobook is never given to this module.
//
// A song is { h, i, by }: its file, and whose it is for spreading (its artist; in an artist's own songs, the album).
// An order is a plain value, never changed in place, so a step that comes to nothing (the torrent does not connect)
// leaves the one in use as it was: { ctx, seed, first, back }
//   ctx    where the songs come from: 'album:<id>', 'artist:<id>' or 'music'
//   seed   a 32-bit number. A song's place comes from the seed and the song alone, so nothing else has to be kept: a
//          song added lands somewhere, and the others keep their order
//   first  "hash:idx" of the song this pass began with: the pass goes round from its place, so it plays every song once
//   back   what was played before, oldest first, each with the seed and first of its pass

export const BACK_MAX = 50
export const RESTART_AFTER = 3 // seconds into a song: from there, previous goes to its beginning
const RUN = 2 // songs of one artist in a row, while others can still be put between

export const REPEATS = ['off', 'all', 'one']
/** The stored preference as one of REPEATS. */
export const repeatOf = v => REPEATS.includes(v) ? v : 'off'
/** What a press on repeat turns it to. */
export const cycleRepeat = r => REPEATS[(REPEATS.indexOf(r) + 1) % REPEATS.length]
/** Does previous start this song again, rather than go to the one before? */
export const restarts = seconds => seconds > RESTART_AFTER

const keyOf = r => r.h + ':' + r.i
const same = (a, b) => a.h === b.h && a.i === b.i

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
  .map(s => ({ s, at: (place(seed, keyOf(s)) - from) >>> 0 }))
  .sort((a, b) => a.at - b.at || (keyOf(a.s) < keyOf(b.s) ? -1 : 1))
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

/** The order around a song somebody pressed. */
export const newOrder = (ctx, seed, ref) => ({ ctx, seed, first: keyOf(ref), back: [] })
/** Shuffle was turned on: a new pass from the song that plays, which goes on; previous still finds what was played. */
export const reshuffle = (order, seed, ref) => ({ ...order, seed, first: keyOf(ref) })
/** Play a whole album, artist or library. -> { ref, order }, null without songs */
export function start (songs, ctx, seed, shuffle) {
  if (!songs.length) return null
  const ref = shuffle ? byPlace(songs, seed)[0] : songs[0]
  return { ref, order: newOrder(ctx, seed, ref) }
}

/** After ref, by a press or because it ended (repeat one is the caller's: that song goes on). -> { ref, order } | null */
export function next (songs, order, ref, { shuffle = false, repeat = 'off' } = {}) {
  const list = passOf(songs, order, shuffle)
  const at = list.findIndex(s => same(s, ref))
  if (at < 0) return null
  const back = [...order.back, { h: ref.h, i: ref.i, seed: order.seed, first: order.first }].slice(-BACK_MAX)
  if (at + 1 < list.length) return { ref: list[at + 1], order: { ...order, back } }
  if (repeat !== 'all') return null
  if (!shuffle) return { ref: list[0], order: { ...order, back } }
  // Round again in a new order, not beginning with the song just heard. Its seed comes from the last one, so going
  // back into the pass before and on again finds the same songs.
  const seed = place(order.seed, 'again')
  const [a, b = a] = byPlace(songs, seed)
  const to = same(a, ref) ? b : a
  return { ref: to, order: { ...order, seed, first: keyOf(to), back } }
}

/** Before ref: what was played, then the order itself. -> { ref, order } | null (nothing before it) */
export function prev (songs, order, ref, { shuffle = false, repeat = 'off' } = {}) {
  const back = [...order.back]
  while (back.length) {
    const was = back.pop()
    const song = songs.find(s => same(s, was)) // one that left the library since is passed over
    if (song && !same(song, ref)) return { ref: song, order: { ...order, seed: was.seed, first: was.first, back } }
  }
  const list = passOf(songs, order, shuffle)
  const at = list.findIndex(s => same(s, ref))
  const to = at > 0 ? list[at - 1] : at === 0 && !shuffle && repeat === 'all' && list.length > 1 ? list.at(-1) : null
  return to && { ref: to, order: { ...order, back } }
}

/** The next n songs as they will play, fewer when the order ends before. */
export function upcoming (songs, order, ref, modes, n) {
  const out = []
  for (let at = { ref, order }; out.length < n;) {
    at = next(songs, at.order, at.ref, modes)
    if (!at) break
    out.push(at.ref)
  }
  return out
}
