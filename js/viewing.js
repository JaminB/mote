// What this page is looking at, for the bridge's viewing lease (PUT /viewing, bridge/API.md). The bridge
// fetches a streamed file only while some page watches it, so it never sits seeding: a player that is
// showing a file "watches" it; one that has been paused a while, ended, or is paused in a hidden tab holds
// it "idle". A page showing a title's page also names, in "next", the file pressing play would read (at
// most MAX_NEXT), so a bridge from 0.8.0 keeps that torrent running and fetches the file's head before the
// press (hot start); it never adds, keeps or counts anything for it. Pure; app.js gathers the players and
// the open page, and bridge.js sends what this decides.
import { newerRelease } from './bridgeinfo.js'

export const HEARTBEAT_MS = 20000
export const PAUSE_GRACE_MS = 5 * 60000
export const MAX_ENTRIES = 8 // the bridge refuses more (viewers.rs)
export const MAX_NEXT = 2 // viewers.rs MAX_NEXT: the bridge refuses more
export const MAX_INDEX = 100000 // viewers.rs MAX_INDEX: a file index past it makes the bridge refuse the whole lease

/** One random id per page load: 16 hex digits. rand(n) fills n bytes (crypto.getRandomValues). */
export function newClientId (rand = n => crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(rand(8), b => b.toString(16).padStart(2, '0')).join('')
}

/** Seconds before the end from which the next song is named: a bridge fetches up to 64 MB for it, and many a song is left before its end. */
const NAME_SONG = 90
export const songNear = ({ at, duration, rate }) => (duration - at) / (rate || 1) <= NAME_SONG

const HASH = /^[0-9a-f]{40}$/

/** The dock's file for the lease: only what is in the audio element. A song that came back after a reload (kept) holds nothing before play. */
export const dockFile = ({ play }) => play ? { hash: play.hash, idx: play.idx } : null

/**
 * players: [{ hash, idx, playing, pausedFor, ended, hidden }] -> { watch, idle }: lists of [hash, idx],
 * deduplicated, a file watched by one player never idle because of another, at most MAX_ENTRIES each.
 * shown: [{ h, i }] the files the open title's page would play, first first, then, near its end (songNear), the song after the one
 * that plays -> `next` (only when there is one): never a file a player holds, at most MAX_NEXT.
 */
export function leaseFor (players = [], shown = []) {
  const watch = []; const idle = []
  const has = (list, h, i) => list.some(([a, b]) => a === h && b === i)
  for (const p of players) {
    if (!p || !HASH.test(p.hash || '') || !Number.isInteger(p.idx) || p.idx < 0) continue
    const resting = p.ended || (!p.playing && (p.hidden || (p.pausedFor || 0) >= PAUSE_GRACE_MS))
    const list = resting ? idle : watch
    if (!has(list, p.hash, p.idx)) list.push([p.hash, p.idx])
  }
  const out = {
    watch: watch.slice(0, MAX_ENTRIES),
    idle: idle.filter(([h, i]) => !has(watch, h, i)).slice(0, MAX_ENTRIES)
  }
  const next = []
  for (const r of shown) {
    if (!r || !HASH.test(r.h || '') || !Number.isInteger(r.i) || r.i < 0 || r.i > MAX_INDEX) continue
    if (has(watch, r.h, r.i) || has(idle, r.h, r.i) || has(next, r.h, r.i)) continue
    next.push([r.h, r.i])
  }
  if (next.length) out.next = next.slice(0, MAX_NEXT)
  return out
}

/** Does this bridge version take `next` (0.8.0)? An older one refuses the whole lease with it. */
export const takesNext = version => /^\d+\.\d+\.\d+/.test(version || '') && !newerRelease(version, 'bridge-v0.8.0')

/** The body of PUT /viewing: `next` only for a bridge that takes it, and only when there is one. */
export function leaseBody (client, lease, next) {
  const body = { client, watch: lease.watch, idle: lease.idle }
  if (next && lease.next?.length) body.next = lease.next
  return body
}
/** A body that holds nothing (a release). */
export const bodyEmpty = b => !b.watch.length && !b.idle.length && !b.next?.length

/**
 * A file a player watches is still missing data: background work (covers, file details) waits.
 * fractionOf(hash, idx) -> 0..1, or undefined when unknown (unknown counts as missing).
 */
export function streamingIncomplete (players, fractionOf) {
  return leaseFor(players).watch.some(([h, i]) => !((fractionOf(h, i) ?? 0) >= 1))
}

const key = (list = []) => list.map(([h, i]) => h + ':' + i).sort().join(',')
export const sameLease = (a, b) => !!a && !!b && key(a.watch) === key(b.watch) && key(a.idle) === key(b.idle) && key(a.next) === key(b.next)
export const emptyLease = () => ({ watch: [], idle: [] })
export const isEmpty = l => !l || (!l.watch.length && !l.idle.length && !l.next?.length)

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
 * Is the viewer's wish that this player plays? For the app around the page, which lets it go on out of sight: a film still being
 * found counts, one that failed or was paused while it was held does not. wantPlay: remembered until the loader is done; seek: { resume }
 * while a place is being buffered; player: the converter's, whose own pause is not the viewer's.
 */
export function wishes ({ failed = false, phase = 'playing', wantPlay = false, seek = null, player = null, paused = true, ended = false } = {}) {
  if (failed) return false
  if (phase === 'start') return !!wantPlay
  if (seek) return !!seek.resume
  if (player?.holding) return !!player.want
  return !paused && !ended
}

/**
 * What the app around the page is told, and shows with a button: does something play or is wished to, or is it paused and can be played on
 * (held)? Neither when it ended, failed or was closed. opening: a song on its way to the dock, { held: paused meanwhile }; film: the
 * theater's, as for wishes(); dock: { on, failed, ended }. Each null when there is none. -> { playing, held, on: what play goes on with,
 * 'film' | 'opening' | 'dock' | null }. An open film comes first: a song that was held on its way arrives paused in the dock beside it.
 */
export function toldOf ({ opening = null, film = null, dock = null } = {}) {
  const playing = (!!opening && !opening.held) || (!!dock?.on && !dock.failed) || (!!film && wishes(film))
  const can = x => !!x && !x.failed && !x.ended
  const on = playing ? null : can(film) ? 'film' : opening ? 'opening' : !film && can(dock) ? 'dock' : null
  return { playing, held: !!on, on }
}

/**
 * Sends leases one at a time and remembers only what the bridge accepted. send(lease) resolves to 'ok',
 * 'unsupported' (an older bridge: nothing to retry) or 'failed'. After a failure the bridge may hold
 * either lease, so the next update() sends whatever is wanted then, an empty one included.
 */
export function createLeaseSender ({ send, clock = Date.now }) {
  let last = null; let sentAt = 0; let doubt = false; let busy = false; let next = emptyLease(); let gen = 0; let away = false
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
    update (lease) { if (away) return; next = lease; return pump() },
    /** The bridge may hold a lease of this page. */
    holds: () => busy || doubt || !isEmpty(last),
    /**
     * The page let go by other means (pagehide): whatever is in flight no longer counts, and nothing more is sent. The
     * browser says "hidden" only after pagehide, while a song still counts as playing: that took the lease again.
     */
    released () { away = true; gen++; busy = false; doubt = false; last = emptyLease(); next = emptyLease() },
    /**
     * The page is here after all: shown again (pageshow), or in sight (hidden false). Not only a page the browser kept: one
     * that lives on after pagehide must keep the bridge fetching what it plays.
     */
    back (hidden = false) { if (!hidden) away = false }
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
