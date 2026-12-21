// What this page is looking at, for the bridge's viewing lease (PUT /viewing, bridge/API.md). The bridge
// fetches a streamed file only while some page watches it, so it never sits seeding: a player that is
// showing a file "watches" it; one that has been paused a while, ended, or is paused in a hidden tab holds
// it "idle". Pure; app.js gathers the players and sends what this decides.

export const HEARTBEAT_MS = 20000
export const PAUSE_GRACE_MS = 5 * 60000
export const MAX_ENTRIES = 8 // the bridge refuses more (viewers.rs)

/** One random id per page load: 16 hex digits. rand(n) fills n bytes (crypto.getRandomValues). */
export function newClientId (rand = n => crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(rand(8), b => b.toString(16).padStart(2, '0')).join('')
}

const HASH = /^[0-9a-f]{40}$/

/**
 * players: [{ hash, idx, playing, pausedFor, ended, hidden }] -> { watch, idle }: lists of [hash, idx],
 * deduplicated, a file watched by one player never idle because of another, at most MAX_ENTRIES each.
 */
export function leaseFor (players = []) {
  const watch = []; const idle = []
  const has = (list, h, i) => list.some(([a, b]) => a === h && b === i)
  for (const p of players) {
    if (!p || !HASH.test(p.hash || '') || !Number.isInteger(p.idx) || p.idx < 0) continue
    const resting = p.ended || (!p.playing && (p.hidden || (p.pausedFor || 0) >= PAUSE_GRACE_MS))
    const list = resting ? idle : watch
    if (!has(list, p.hash, p.idx)) list.push([p.hash, p.idx])
  }
  return {
    watch: watch.slice(0, MAX_ENTRIES),
    idle: idle.filter(([h, i]) => !has(watch, h, i)).slice(0, MAX_ENTRIES)
  }
}

/**
 * A file a player watches is still missing data: background work (covers, file details) waits.
 * fractionOf(hash, idx) -> 0..1, or undefined when unknown (unknown counts as missing).
 */
export function streamingIncomplete (players, fractionOf) {
  return leaseFor(players).watch.some(([h, i]) => !((fractionOf(h, i) ?? 0) >= 1))
}

const key = list => list.map(([h, i]) => h + ':' + i).sort().join(',')
export const sameLease = (a, b) => !!a && !!b && key(a.watch) === key(b.watch) && key(a.idle) === key(b.idle)
export const emptyLease = () => ({ watch: [], idle: [] })
export const isEmpty = l => !l || (!l.watch.length && !l.idle.length)

/**
 * Whether to tell the bridge now: on a change, or when the heartbeat is due (a lease the bridge holds
 * ends after 90 s without one). An empty lease is sent once (a release), then not repeated.
 */
export function shouldSend (last, next, { now, sentAt }) {
  if (!last) return !isEmpty(next)
  if (!sameLease(last, next)) return true
  return !isEmpty(next) && now - sentAt >= HEARTBEAT_MS
}

/**
 * What a theater player is doing. phase: 'start' until the loader let playback begin; fixing: Fix audio is
 * working towards its first sound; holding: its player stopped the video itself to convert more sound.
 * A converted player that is merely there says nothing: then the video's own state counts.
 */
export function playerState ({ hasVideo = true, paused = false, ended = false, phase = 'playing', fixing = false, holding = false } = {}) {
  const working = !!(fixing || holding)
  return { playing: !hasVideo || phase === 'start' || working || !paused, ended: !!ended && !working }
}

/**
 * Sends leases one at a time and remembers only what the bridge accepted. send(lease) resolves to 'ok',
 * 'unsupported' (an older bridge: nothing to retry) or 'failed'. After a failure the bridge may hold
 * either lease, so the next update() sends whatever is wanted then, an empty one included.
 */
export function createLeaseSender ({ send, clock = Date.now }) {
  let last = null; let sentAt = 0; let doubt = false; let busy = false; let next = emptyLease(); let gen = 0
  async function pump () {
    if (busy) return
    busy = true
    const mine = gen
    while (mine === gen && (doubt || shouldSend(last, next, { now: clock(), sentAt }))) {
      const lease = next
      const res = await Promise.resolve(send(lease)).catch(() => 'failed')
      if (mine !== gen) return
      if (res === 'failed') { doubt = true; break }
      doubt = false; last = lease; sentAt = clock()
    }
    if (mine === gen) busy = false
  }
  return {
    update (lease) { next = lease; return pump() },
    /** The bridge may hold a lease of this page. */
    holds: () => busy || doubt || !isEmpty(last),
    /** The page let go by other means (pagehide): whatever is in flight no longer counts. */
    released () { gen++; busy = false; doubt = false; last = emptyLease(); next = emptyLease() }
  }
}

/**
 * How long each player has been paused: remembers when it stopped playing. since: Map key -> ms.
 * Returns the pausedFor for this player and updates the map.
 */
export function pausedFor (since, key, playing, now) {
  if (playing) { since.delete(key); return 0 }
  if (!since.has(key)) since.set(key, now)
  return now - since.get(key)
}
