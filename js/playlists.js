// Playlists the user makes: the document of one list, and every change to it. Pure: a change takes a
// document and gives back a new one, or says why not (PLAYLIST_TEXT has the sentence).
//
// One library document per list (library.js stores it, sync.js sends it like any other):
//   { h, u, n, c, r, e }
//   h  '_pl' + 12 letters (docs.js isPlaylistId)   u  last-updated stamp   n  name   c  created (ms)
//   r  the torrents its songs come from: info-hashes, each once, in the order they are first used
//   e  the songs in order: [[index into r, file index, title, artist], ...]; title and artist are
//      copies, so a song whose torrent left the library can still be named
// A deleted list is a tombstone { h, u, x: 1 } like a removed torrent.
//
// Pages from before playlists keep these documents without knowing them, but they strip the keys in
// docs.js LOCAL (`t` is one) from every document they send or receive: no key here may ever be one of
// those, nor `x`, which marks a tombstone (tested).
//
// A list from another browser or a file is a stranger's data: cleanPlaylist() caps every field. Fields this
// page does not know are kept, small ones: a later version may have added them, and a change made here must
// not take them from every browser. A row of `e` has these four places and no more.
import { isPlaylistId, LOCAL } from './docs.js'

export const PLAYLIST_LIMITS = {
  lists: 200,
  songs: 1000,
  name: 80, // characters
  title: 80,
  artist: 60,
  more: 4096, // characters of JSON all fields together that this page does not know
  bytes: 240 * 1024, // UTF-8 bytes of one list's JSON: the bridge refuses a document over 256 KiB
  // characters all lists together may take in localStorage, packed; the library needs the rest of about 5
  // million. 150 lists of 100 songs take 0.57 million; one of 1,000 songs from 1,000 torrents 40,000 to 87,000
  stored: 1.25e6
}
export const PLAYLIST_TEXT = {
  name: 'Give the playlist a name.',
  lists: 'You have 200 playlists, the most Mote keeps. Delete one first.',
  full: 'This playlist is full (1,000 songs).',
  space: 'Your playlists take all the room this browser has for them. Remove some songs or delete a playlist first.',
  song: 'That song cannot be added to a playlist.',
  gone: 'This playlist is no longer here.',
  moved: 'This playlist has just changed. Look again and repeat it.',
  readonly: 'This library was written by a newer version of Mote. Reload the page to update it.',
  legacy: 'This browser has no room to keep playlists.'
}
/** A refusal: { ok: false, why, text }. */
export const refuse = why => ({ ok: false, why, text: PLAYLIST_TEXT[why] })

const HEX40 = /^[0-9a-f]{40}$/
const MAX_INDEX = 1e6 // no torrent has as many files
const MAX_TIME = 8.64e15 // the last moment a Date can hold
const te = new TextEncoder()
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const time = v => Number.isInteger(v) && v >= 0 && v <= MAX_TIME
const index = v => Number.isInteger(v) && v >= 0 && v < MAX_INDEX

/** One line of plain text, at most `max` characters: no control or direction characters, no half characters. */
export function plainText (s, max) {
  if (typeof s !== 'string') return ''
  const line = s.slice(0, max * 8).replace(/\p{Cs}/gu, '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/[\p{Cc}\s]+/gu, ' ').trim()
  return Array.from(line).slice(0, max).join('').trim()
}

/** A new list's id. fill: crypto.getRandomValues, or a stand-in. */
export function playlistId (fill = a => crypto.getRandomValues(a)) {
  return '_pl' + Array.from(fill(new Uint8Array(12)), b => String.fromCharCode(97 + b % 26)).join('')
}

/* ----------------------------------------------------------- songs <-> document */

/** The songs of a list, in order: [{ h, i, title, artist }]. */
export const songsOf = doc => doc.e.map(([r, i, title, artist]) => ({ h: doc.r[r], i, title, artist }))

function songOf (s) {
  const h = typeof s?.h === 'string' ? s.h.toLowerCase() : ''
  if (!HEX40.test(h) || !index(s.i)) return null
  return { h, i: s.i, title: plainText(s.title, PLAYLIST_LIMITS.title), artist: plainText(s.artist, PLAYLIST_LIMITS.artist) }
}

export const docBytes = doc => te.encode(JSON.stringify(doc)).length
// Over the byte limit (names in Chinese or Japanese take three bytes a character) the copies of title and
// artist get shorter; a song or its torrent is never left out for it.
const SHORTER = [[60, 40], [40, 25], [25, 15], [12, 8], [0, 0]]
function fitted (doc) {
  let out = doc
  for (const [title, artist] of SHORTER) {
    if (docBytes(out) <= PLAYLIST_LIMITS.bytes) break
    out = { ...doc, e: doc.e.map(([r, i, t, a]) => [r, i, plainText(t, title), plainText(a, artist)]) }
  }
  return out
}

const NEVER = new Set([...LOCAL, 'h', 'u', 'n', 'c', 'r', 'e', 'x', '__proto__'])
function moreOf (d) {
  const out = {}
  let room = PLAYLIST_LIMITS.more
  for (const [k, v] of Object.entries(d)) {
    if (NEVER.has(k)) continue
    let size = Infinity
    try { size = k.length + (JSON.stringify(v)?.length ?? Infinity) } catch { /* nested too deep: not kept */ }
    if (size <= room) { room -= size; out[k] = v }
  }
  return out
}

function docOf (d, songs) {
  const { h, u, n, c } = d
  const at = new Map()
  const e = songs.map(s => {
    if (!at.has(s.h)) at.set(s.h, at.size)
    return [at.get(s.h), s.i, s.title, s.artist]
  })
  return fitted({ ...moreOf(d), h, u, n, c, r: [...at.keys()], e })
}

/**
 * A list from another browser or a file -> a document this page can use, or null when it is none. Each
 * known field is checked and capped; a song that names no torrent or file is left out. Cleaning a clean
 * document changes nothing.
 */
export function cleanPlaylist (d) {
  if (!isObj(d) || !isPlaylistId(d.h) || d.x) return null
  const songs = []
  const r = Array.isArray(d.r) ? d.r : []
  for (const row of Array.isArray(d.e) ? d.e : []) {
    if (songs.length >= PLAYLIST_LIMITS.songs) break
    const s = Array.isArray(row) && index(row[0]) ? songOf({ h: r[row[0]], i: row[1], title: row[2], artist: row[3] }) : null
    if (s) songs.push(s)
  }
  const u = time(d.u) ? d.u : 0
  return docOf({ ...d, h: d.h, u, n: plainText(d.n, PLAYLIST_LIMITS.name) || 'playlist', c: time(d.c) ? d.c : u }, songs)
}

/** What a page of lists needs to know of one. */
export const playlistInfo = doc => ({ id: doc.h, name: doc.n, created: doc.c, changed: doc.u, songs: doc.e.length })
/** Is this file in the list already? */
export const holds = (doc, h, i) => { const at = doc.r.indexOf(h); return at >= 0 && doc.e.some(s => s[0] === at && s[1] === i) }

/* --------------------------------------------------------------------- changes */

// Each gives { ok: true, doc } with a new document (the same one when nothing changed), or refuse(why).

/** have: how many lists there are. songs: what it starts with. */
export function makePlaylist ({ id, name, songs = [], have = 0, now = Date.now() }) {
  const n = plainText(name, PLAYLIST_LIMITS.name)
  if (!n) return refuse('name')
  if (have >= PLAYLIST_LIMITS.lists) return refuse('lists')
  return addSongs(docOf({ h: id, u: now, n, c: now }, []), songs)
}

export function renamePlaylist (doc, name) {
  const n = plainText(name, PLAYLIST_LIMITS.name)
  if (!n) return refuse('name')
  return { ok: true, doc: n === doc.n ? doc : fitted({ ...doc, n }) }
}

/** Songs at the end, all or none: [{ h, i, title, artist }]. The same song may be in a list twice. */
export function addSongs (doc, songs, at = doc.e.length) {
  if (!songs.length) return { ok: true, doc }
  if (doc.e.length + songs.length > PLAYLIST_LIMITS.songs) return refuse('full')
  const more = songs.map(songOf)
  if (more.includes(null)) return refuse('song')
  const all = songsOf(doc)
  all.splice(at, 0, ...more)
  return { ok: true, doc: docOf(doc, all) }
}

// A row is named by its place and the song expected there ({ at, h, i }), so a press on a list that another
// browser changed meanwhile never hits another song.
const there = (doc, ref) => { const s = Number.isInteger(ref?.at) ? doc.e[ref.at] : null; return !!s && doc.r[s[0]] === ref.h && s[1] === ref.i }

export function removeSongs (doc, refs) {
  if (!refs.every(r => there(doc, r))) return refuse('moved')
  if (!refs.length) return { ok: true, doc }
  const out = new Set(refs.map(r => r.at))
  return { ok: true, doc: docOf(doc, songsOf(doc).filter((_, at) => !out.has(at))) }
}

/** The song at ref to place `to` (its place in the list once it is there). */
export function moveSong (doc, ref, to) {
  if (!there(doc, ref) || !Number.isInteger(to)) return refuse('moved')
  const songs = songsOf(doc)
  const place = Math.max(0, Math.min(songs.length - 1, to))
  if (place === ref.at) return { ok: true, doc }
  songs.splice(place, 0, ...songs.splice(ref.at, 1))
  return { ok: true, doc: docOf(doc, songs) }
}
