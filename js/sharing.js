// "what I share": the one list of music for every network that can fetch from this computer, with the reason beside each album, and the
// names the page gives the bridge for it. Pure: app.js draws it (`shareView`) and asks the bridge. Tested in test/sharing.test.js.
import { slug, sortTitle } from './naming.js'
import { kindOf } from './infer.js'
import { natural, UNKNOWN_ARTIST } from './catalog.js'
import { fmtBytes, isolate } from './format.js'
import { NETSET_TEXT, stoppedWords } from './netsettings.js'

const count = n => n.toLocaleString('en')
const many = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`
const and = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1)

export const SHARING_TEXT = {
  tab: 'what i share',
  head: 'what i share',
  labels: { sharing: 'sharing', off: 'off', stopped: 'stopped', out: 'signed out', none: 'nothing to do here', waits: 'checking…', silent: 'not known' },
  empty: 'Nothing to share yet: no music is here. What you keep or play is shared as it arrives.',
  noneOfIt: 'Nothing of what is here is shared now. The list says why.',
  off: 'Nobody can see or fetch your music. You can still fetch.',
  none: 'None of your networks can fetch from you. Nothing of yours is shared.',
  later: 'What you keep or play from now on joins the list by itself.',
  right: 'You are responsible for having the right to share what you share.',
  stop: 'stop sharing',
  stopHere: 'stop here',
  share: 'share my music',
  toSettings: 'networks',
  where: 'where, and what they see',
  sees: 'Anyone there can see the list and fetch the songs.',
  not: 'Nothing of yours is shared there.',
  asRead: 'the list as others read it',
  never: 'Never a place on your disk.',
  leave: 'leave out',
  again: 'share again',
  songs: 'songs',
  vouch: 'share them too',
  vouchOne: 'share this too',
  vouchWhy: 'Mote cannot tell where this came from, or whether another Mote asked for it. If you know that others may have it, you can share it too.',
  changed: 'Something came or went meanwhile. Look at the list and press again.',
  elsewhere: 'To share something again, go to the computer the bridge runs on.',
  loading: 'Reading the list…',
  failed: 'The bridge did not send the list.',
  retry: 'try again',
  unsaved: 'This could not be saved. After a restart it would be shared again.',
  unsavedAgain: 'This could not be saved. After a restart it would be left out again.',
  namesFull: 'The bridge has no room for more names, so some of your music is not on the list.',
  artistOut: (n, name) => `${many(n, 'song')} left out. Later music by ${isolate(name)} stays out too.`,
  artistBack: name => `New music by ${isolate(name)} is shared again too.`
}
const T = SHARING_TEXT

/* ---- the names ---- */

const same = s => s.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ')
const two = n => String(n).padStart(2, '0')
/**
 * What of the library is music, and how it is called there -> Map of info-hash to what `PUT /net/shared/names` takes. Only what the
 * library itself calls music; what has sound and is something else, as an audiobook, is said to be none. Never the torrent's own
 * name, a whole path or a file's name with its ending (the bridge drops those too): where the library knows no better, there is none.
 */
export function namesOf (cat) {
  const out = new Map()
  for (const [h, e] of cat.entries) {
    const songs = {}; let sound = false
    const own = new Set([e.n, ...e.files.flatMap(f => [f.p, f.p.split('/').pop()])].filter(Boolean).map(same))
    const ok = s => typeof s === 'string' && s.trim() && !own.has(same(s)) ? s.trim() : null
    e.files.forEach((f, i) => {
      if (kindOf(f.p) !== 'audio') return
      sound = true
      const hit = cat.byRef.get(h + ':' + i)
      if (hit?.kind !== 'album') return
      const al = hit.item; const m = f.m
      const no = m.track ? (al.discs.length > 1 ? `${m.disc || 1}-` : '') + two(m.track) : ''
      const who = al.compilation && ok(m.artist)
      const title = ok(m.title)
      songs[i] = {
        title: [no, [who, title].filter(Boolean).join(' - ')].filter(Boolean).join(' ') || `Song ${i + 1}`,
        album: ok(al.title),
        year: al.year >= 1000 && al.year <= 9999 ? +al.year : null,
        artist: al.artist === UNKNOWN_ARTIST ? null : al.artist // also when a torrent is named like it: leaving out goes by this name
      }
    })
    if (!sound) continue
    const all = Object.values(songs)
    if (!all.length) { out.set(h, { kind: null }); continue }
    // what is true of every song is said once; where they differ, as in a discography, each says its own
    const one = k => all.every(s => s[k] === all[0][k]); const item = { kind: 'music' }; const apart = []
    for (const k of ['artist', 'album', 'year']) { item[k] = one(k) ? all[0][k] : null; if (!one(k)) apart.push(k) }
    item.files = Object.fromEntries(Object.entries(songs).map(([i, s]) => [i, apart.length ? Object.fromEntries(['title', ...apart].filter(k => s[k] !== null).map(k => [k, s[k]])) : s.title]))
    out.set(h, item)
  }
  return out
}
const BATCH = 200 * 1024 // the bridge takes 256 KiB at once
/** What the bridge has not been told yet, in calls small enough -> [{ body, told: [[h, its text]] }]. sent: Map h -> the text it was told. */
export function nameCalls (names, sent) {
  const bytes = new TextEncoder(); const out = []; let size = Infinity
  for (const [h, v] of names) {
    const text = JSON.stringify(v)
    if (sent.get(h) === text) continue
    const n = bytes.encode(text).length + 48
    if (size + n > BATCH) { out.push({ body: {}, told: [] }); size = 0 }
    const call = out.at(-1)
    call.body[h] = v; call.told.push([h, text]); size += n
  }
  return out
}

/* ---- the list ---- */

// why not, of a whole album and of some of its songs
const WHY = {
  left: ['Not shared: you left it out.', n => `${n} left out`],
  part: ['Not shared yet: it is not whole.', n => `${n} not whole yet`],
  private: ['Never shared: from a private torrent.', n => `${n} from a private torrent`],
  tracker: ['Never shared: its torrent uses a tracker that is not on a public list.', n => `${n} from a torrent with a tracker of its own`],
  untold: ['Not shared yet: Mote cannot tell where it came from.', n => `${n} from where Mote cannot tell`],
  asked: ['Not shared until you play or keep it: another Mote asked for it.', n => `${n} that another Mote asked for`],
  unsure: ['Not shared: the bridge cannot read what you left out.', n => `${n} not shared for now`],
  other: ['Not shared: the bridge does not take it for music.', n => `${n} that the bridge does not take for music`]
}
const wordOf = state => Object.hasOwn(WHY, state) ? state : 'other'
/** The line under an album or beside a song. */
export function whyLine (songs) {
  const by = new Map(); for (const s of songs) by.set(s.state, (by.get(s.state) || 0) + 1)
  const shared = by.get('shared') || 0
  if (shared === songs.length) return many(shared, 'song')
  if (!shared && by.size === 1) return WHY[wordOf(songs[0].state)][0]
  return `${count(shared)} of ${many(songs.length, 'song')}. ${[...by].filter(([k]) => k !== 'shared').map(([k, n]) => WHY[wordOf(k)][1](n)).join(', ')}.`.replace(/\. (\d+) /, ': $1 ')
}
/**
 * rows: every file of music here, as `GET /net/{id}/shared` has them; cat: the library's own catalog, for the names.
 * -> { artists: [{ key, name, albums: [{ key, id, artistId, title, year, songs: [{ h, i, title, state }], line, shared, left }], shared, left }], albums, songs, bytes, list }
 */
export function shareList (cat, rows) {
  const artists = new Map(); const all = { albums: 0, songs: 0, bytes: 0, list: [] }
  for (const r of rows) {
    const hit = cat.byRef.get(r.h + ':' + r.i)
    const al = hit?.kind === 'album' ? hit.item : null
    // others' names of it are all there is, when the library does not know it
    const said = !al && r.as ? r.as.split('\\') : null
    if (!al && (!said || said.length < 4)) continue
    const name = al ? al.artist : said[1]; const title = al ? al.title : said[2]
    const file = al && cat.entries.get(r.h).files[r.i]
    const ak = slug(name) || name
    const a = artists.get(ak) || artists.set(ak, { key: ak, name, albums: new Map() }).get(ak)
    const k = al ? al.id : 'as:' + title
    const b = a.albums.get(k) || a.albums.set(k, { key: ak + '/' + k, id: al?.id ?? null, artistId: al?.artistId ?? null, title, year: al?.year ?? null, songs: [] }).get(k)
    b.songs.push({ h: r.h, i: r.i, title: al ? file.m.title || `Song ${r.i + 1}` : said.at(-1).replace(/\.\w+$/, ''), no: al ? (file.m.disc || 0) * 1000 + (file.m.track || 0) : r.i, state: r.state })
    if (r.state === 'shared') { all.songs++; all.bytes += r.length || 0; if (r.as) all.list.push(r.as) }
  }
  const tell = songs => ({ shared: songs.filter(s => s.state === 'shared').length, left: songs.filter(s => s.state === 'left').length })
  all.artists = [...artists.values()].sort((a, b) => natural(sortTitle(a.name), sortTitle(b.name))).map(a => {
    const albums = [...a.albums.values()].sort((x, y) => (x.year || 0) - (y.year || 0) || natural(x.title, y.title)).map(b => {
      b.songs.sort((x, y) => x.no - y.no)
      return { ...b, line: whyLine(b.songs), ...tell(b.songs) }
    })
    all.albums += albums.filter(b => b.shared).length
    return { ...a, albums, ...tell(albums.flatMap(b => b.songs)) }
  })
  all.list.sort(natural)
  return all
}
/** What can be pressed for songs: leave them out, or share them again (only on the bridge's own computer). */
export const pressOf = ({ songs, shared, left }, own) => !shared && left ? own ? 'again' : null : shared || songs.some(s => s.state === 'part' || s.state === 'asked') ? 'leave' : null
/** Songs as the bridge takes them: a whole item where all its music is among them, else file by file -> [[h] | [h, i]] */
export function thingsOf (songs, rows) {
  const by = new Map(); for (const s of songs) by.set(s.h, [...by.get(s.h) || [], s.i])
  const total = new Map(); for (const r of rows) total.set(r.h, (total.get(r.h) || 0) + 1)
  return [...by].flatMap(([h, is]) => is.length === total.get(h) ? [[h]] : is.map(i => [h, i]))
}
/**
 * The calls for a press. what: { artist } with { songs } for all of an artist, or { songs } alone; share: put back.
 * names: what the bridge is told (`namesOf`): a song that it does not know under that artist, as one of a torrent named like the artist,
 * is left out by itself, or it would go on being shared.
 * artistLeft: the bridge said that the artist as a whole is left out: then the others by it are left out one by one first, so that nothing
 * but what was pressed is shared again. -> [{ artist, share } | { at: [h, i?], share }]
 */
export function callsFor ({ songs, artist = null, all = [] }, share, rows, { artistLeft = false, names = new Map() } = {}) {
  const each = (list, on) => thingsOf(list, rows).map(at => ({ at, share: on }))
  const named = artist && slug(artist) !== slug(UNKNOWN_ARTIST)
  const told = s => { const it = names.get(s.h); const own = it?.files?.[s.i]; return own === undefined ? null : own.artist || it.artist }
  if (named && !artistLeft) return [{ artist, share }, ...each(share ? songs : songs.filter(s => told(s) !== artist), share)]
  if (!artistLeft || !named) return each(songs, share)
  const mine = new Set(songs.map(s => s.h + ':' + s.i))
  return [...each(all.filter(s => !mine.has(s.h + ':' + s.i)), false), { artist, share: true }, ...each(songs, true)]
}

/** How many songs a press left out: what the bridge says of the artist, and those that went one by one. done: [{ call, answer }] */
export function tookOf (done, rows) {
  let n = 0
  for (const { call, answer } of done) {
    if (call.share) continue
    if (call.artist) n += Number.isSafeInteger(answer?.took) && answer.took > 0 ? answer.took : 0
    else n += rows.filter(r => r.h === call.at[0] && (call.at.length < 2 || r.i === call.at[1]) && ['shared', 'untold'].includes(r.state)).length
  }
  return n
}

/* ---- the head ---- */

/** The networks that can fetch from here and appear. */
export const sharers = nets => nets.filter(n => !n.only && n.facts?.can.includes('share') && n.now)
/** How sharing stands, over all networks -> { is, word, text, act: { id, label, ids } | null } */
export function headOf (nets, list, { alive = true, gate = null, own = false } = {}) {
  const say = (is, text, act = null) => ({ is, word: T.labels[is], text, act })
  if (!alive) return say('silent', NETSET_TEXT.silent)
  const can = sharers(nets)
  if (!can.length) return say('none', T.none)
  const names = of => and(of.map(n => isolate(n.name)))
  const on = can.filter(n => n.now.shares)
  const stop = on.length ? { id: 'unshare', label: T.stop, ids: on.map(n => n.id) } : null
  const ready = on.filter(n => n.now.state === 'ready')
  if (ready.length) {
    const why = ready.map(n => n.now.share?.why).find(Boolean)
    if (why === 'left-unreadable') return say('stopped', NETSET_TEXT.leftLost, own ? { id: 'looked', label: NETSET_TEXT.looked, ids: [ready[0].id] } : stop)
    if (why === 'left-unread') return say('stopped', NETSET_TEXT.leftUnread, stop)
    if (!list) return say('sharing', `With anyone signed in to ${names(ready)}.`, stop)
    if (!list.songs) return say('sharing', list.artists.length ? T.noneOfIt : T.empty, stop)
    return say('sharing', `${many(list.albums, 'album')}, ${many(list.songs, 'song')}, ${fmtBytes(list.bytes)}, with anyone signed in to ${names(ready)}.`, stop)
  }
  if (on.some(n => n.now.state === 'stopped')) return say('stopped', `${stoppedWords(gate)} Nobody can see or fetch your music now.`, stop)
  if (on.some(n => n.now.state === 'connecting')) return say('waits', `Your list is on no network yet: ${names(on)} is not connected.`, stop)
  const inThere = can.filter(n => n.now.on && (n.now.account || n.facts.account === 'none'))
  if (!inThere.length) return say('out', `Your list is on no network. You are not signed in to ${names(can)}.`)
  return on.length
    ? say('waits', `Your list is on no network yet: ${names(on)} did not take the sign-in.`, stop)
    : say('off', T.off, own ? { id: 'share', label: T.share, ids: inThere.map(n => n.id) } : null)
}
/** Network by network. A switch of its own only where there is more than one: the head has the other. -> [{ id, name, said, text, act }] */
export function placesOf (nets, own) {
  const can = sharers(nets)
  return can.map(n => ({
    id: n.id,
    name: n.name,
    said: n.said,
    text: n.now.shares ? T.sees : T.not,
    act: can.length < 2 ? null : n.now.shares ? { id: 'unshare', label: T.stopHere } : own && n.now.on && n.now.state === 'ready' ? { id: 'share', label: T.share } : null
  }))
}
/** What would be shared too if the owner said so; `all` stands for exactly these songs, so that nothing goes along that was not shown. -> { text, all } | null */
export function vouchOf (sum, own) {
  const u = sum?.untold
  if (!own || typeof u?.all !== 'string' || ![u.songs, u.albums].every(Number.isSafeInteger) || u.songs < 1 || u.albums < 0) return null
  return { text: `${u.albums ? many(u.albums, 'album') + ', ' : ''}${many(u.songs, 'song')} from before: share them too?`, all: u.all }
}
/** The same for one album: exactly its songs that wait, torrent by torrent. -> [{ h, files }] */
export function vouchCalls (songs) {
  const by = new Map(); for (const s of songs) if (s.state === 'untold') by.set(s.h, [...by.get(s.h) || [], s.i])
  return [...by].map(([h, files]) => ({ h, files }))
}
/** Why the bridge did not do it. */
export function shareError (err) {
  const no = { 'left-full': 'The list of what you left out is full. Leave out whole artists or albums, or stop sharing.', changed: T.changed, 'artist-left': 'The artist is left out as a whole. Share the artist again first.', private: 'It is from a private torrent, so it is never shared.', tracker: 'Its torrent uses a tracker that is not on a public list, so it is never shared.', asked: 'Another Mote asked for it. It can be shared once you play or keep it.', 'left-unreadable': NETSET_TEXT.leftLost, 'not-this-computer': T.elsewhere, 'not-saved': 'The bridge could not read or write its list, so nothing was changed. Look whether the disk is full.' }
  return Object.hasOwn(no, err?.message) ? no[err.message] : 'The bridge did not do it. Try again.'
}
