// The moments around watching: what comes next when a video ends, the short countdown before it plays, and
// where a film or episode resumes after a while away. Decisions only; app.js holds the player and the clock.
import { refOf, natural } from './catalog.js'
import { versionFor } from './shelves.js'
import { rewindFor } from './listening.js'
import { episodeCode } from './labels.js'

/** Seconds the up-next card counts down before the next episode or part plays. */
export const COUNTDOWN = 10

const same = (a, b) => !!a && !!b && a.h === b.h && a.i === b.i
// Numeric order for "what comes next": specials (season 0) only follow specials.
const numeric = (a, b) => a.season - b.season || natural(a.date, b.date) || (a.episode ?? 0) - (b.episode ?? 0)

// The next episode's file: the version from the same torrent, else one of the same resolution, else the best.
function stickTo (ep, from, res) {
  const vs = ep.versions
  const v = vs.find(x => x.parts.some(p => p.h === from.h)) || (res && vs.find(x => x.resolution === res)) || versionFor(ep, null)
  return v.parts[0]
}

/**
 * What follows the file at ref when it ends: the next part of the same film, else the next episode of the
 * same show (never an extra or an unrelated file; after a special only another special), else the next film of
 * its collection, offered but never played by itself (auto: false). -> { kind, item, ref, auto, … } or null.
 */
export function upNext (cat, ref) {
  const hit = refOf(cat, ref?.h, ref?.i)
  if (!hit) return null
  if (hit.kind === 'episode') {
    const cur = hit.item
    const v = versionFor(cur, ref)
    const at = v.parts.findIndex(p => same(p, ref))
    // an episode in parts plays its own next part first
    if (at >= 0 && at < v.parts.length - 1) return { kind: 'part', item: cur, show: hit.show, ref: v.parts[at + 1], n: at + 2, of: v.parts.length, auto: true }
    const order = [...hit.show.episodes].sort(numeric)
    // after a special only another special; after an episode never a special
    const next = order.slice(order.indexOf(cur) + 1).find(ep => (cur.season === 0) === (ep.season === 0))
    return next ? { kind: 'episode', item: next, show: hit.show, ref: stickTo(next, ref, v.resolution), auto: true } : null
  }
  if (hit.kind === 'movie') {
    const mv = hit.item
    const v = versionFor(mv, ref)
    const at = v.parts.findIndex(p => same(p, ref))
    if (at >= 0 && at < v.parts.length - 1) return { kind: 'part', item: mv, ref: v.parts[at + 1], n: at + 2, of: v.parts.length, auto: true }
    const col = mv.collection && cat.byId?.get('collection:' + mv.collection)
    const movies = col?.movies || []
    const next = movies[movies.indexOf(mv) + 1]
    return next && movies.includes(mv) ? { kind: 'movie', item: next, collection: col, ref: next.versions[0].parts[0], auto: false } : null
  }
  return null
}

/** May the count to it run? on: the autonext preference; may(h, i): is it a file that may play without a press (netitem.js chosenFile)? */
export const playsAlone = (next, on, may) => on && may(next.ref.h, next.ref.i)

/** The card's line: "next · S01 E03 · Fog", "next · part 2 of 8", "next in Trilogy · Second Light (1932)". */
export function upNextLine (x) {
  if (!x) return ''
  if (x.kind === 'part') return `next · part ${x.n} of ${x.of}`
  if (x.kind === 'movie') return `next in ${x.collection?.name || 'the collection'} · ${x.item.title}${x.item.year ? ` (${x.item.year})` : ''}`
  return ['next', episodeCode(x.item), x.item.title].filter(Boolean).join(' · ')
}

/**
 * The up-next card from the moment a video ends (now, ms). auto: whether the next plays by itself (the
 * `autonext` preference is not 0, and the next is an episode or a part).
 */
export function startCountdown (next, now, { auto = true } = {}) {
  if (!next) return null
  return { next, until: now + COUNTDOWN * 1000, auto: auto && next.auto !== false, cancelled: false }
}

/** Any key or pointer press stops the count; the card stays, with play now. */
export const cancelCountdown = s => s && !s.cancelled ? { ...s, cancelled: true } : s

/** -> { show, left (whole seconds, null when not counting), fire (play the next now) }. */
export function countdown (s, now) {
  if (!s) return { show: false, left: null, fire: false }
  if (s.cancelled || !s.auto) return { show: true, left: null, fire: false }
  const left = Math.max(0, Math.ceil((s.until - now) / 1000))
  return { show: true, left, fire: left === 0 }
}

/**
 * Where a video resumes: a few seconds before the saved place after a long time away (the same rule as a
 * book's, listening.js rewindFor), so the thread is easy to pick up. t, d: seconds; awayMs: since it was left.
 */
export function resumeAt (t, d, awayMs) {
  if (!(t > 0)) return t
  const back = rewindFor(awayMs / 1000)
  const at = Math.max(0, t - back)
  return Number.isFinite(d) && at > d ? t : at
}
