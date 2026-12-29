// The owner's search on the networks: one search over all of them, asked only at a press, its rows made into albums and songs
// (copies.js), the words of each state, and the fetch of a copy. What the bridge and the page do is handed in, so this is tested
// with a stand-in; netsearch-view.js draws it. Every name in a row is a stranger's text.
import { groupCopies, copyWords, formatWords, songsWords, QUALITY_WORDS } from './copies.js'
import { appearing } from './networks.js'
import { fmtBytes, fmtTime, plural } from './format.js'

export const SEARCH_LIMITS = { rows: 10000, albums: 12, songs: 20, copies: 10, more: 30, query: 200, wait: 5000, page: 200, regroup: 700, idle: 500 }

export const FIND_TEXT = {
  head: 'from networks',
  search: 'search networks',
  stop: 'stop',
  again: 'search again',
  listening: 'still listening…',
  asking: 'listening… Answers come one by one.',
  people: ['person', 'people'],
  servers: ['server', 'servers'],
  albums: 'albums',
  songs: 'songs',
  play: 'play',
  keep: 'keep',
  use: 'use this one',
  picked: 'picked',
  more: 'show more',
  settings: 'networks',
  back: 'all results',
  persons: 'What single people have is as their programs describe it; Mote looks at each file when it is here.',
  checks: 'What a network gives a check value for is checked against it.',
  plays: 'Play starts with the first song while the rest arrives, and holds it in the cache. Keep holds it on this computer for good. Either way it joins your library.',
  rule: 'Mote looks for all the songs first, then the sound, then what can start now, then what can be checked.',
  gone: 'This is no longer here. Search again.',
  words: 'what the words mean'
}
const T = FIND_TEXT

export const MEANINGS = [
  ['full', 'Nothing was left out of the sound. Big files. FLAC, ALAC, WAV and the like.'],
  ['high', 'Very hard to tell from full quality. MP3, AAC, Ogg or Opus at 256 kbit/s or more.'],
  ['good', 'Fine for most listening. 160 to 255 kbit/s.'],
  ['low', 'You may hear that something is missing. Below 160 kbit/s.'],
  ['unknown', 'The network did not say. Mote knows once the file is here.']
].map(([k, text]) => [QUALITY_WORDS[k], text])

/** Why a fetch was refused (POST /net/items), in words. */
export function fetchWords (status, word) {
  if (word === 'changed' || status === 404) return 'That list has changed. Search again.'
  if (word === 'disk') return 'There is no room on this disk.'
  if (word === 'too-large') return 'That is more than fits in your cache.'
  if (word === 'cache-off') return 'Your cache is off, so only keep works.'
  if (word === 'stopped') return 'Networks are stopped. Nothing was asked.'
  if (['off', 'signed-out', 'refused', 'connecting'].includes(word)) return 'You are not signed in there right now.'
  if (word === 'kind') return 'Mote does not fetch that kind of file.'
  return 'The network did not answer. Try again.'
}

const stateLine = (n, stopped) => ({
  connecting: { word: 'checking…', text: `Signing in to ${n.name}. What it has comes when that is done.` },
  stopped: { word: 'stopped', text: stopped },
  'signed-out': { word: 'signed out', text: `You are not signed in to ${n.name}.`, link: true },
  refused: { word: 'signed out', text: `${n.name} refused the sign-in.`, link: true },
  off: { word: 'off', text: `Nothing is asked on ${n.name}.`, link: true },
  unavailable: { word: 'not answering', text: `The bridge says nothing of ${n.name}.` }
}[n.state])

/**
 * deps: bridge { search(id, body), results(sid, {after,limit,wait}), close(sid), items(body) }; facts() -> { bridge, drivers,
 * states } of the bridge; plugins() -> the host's list; stopped() -> why the gate holds; timers { setTimeout, clearTimeout };
 * changed(): draw again; take(item): into the library; play(hash, idx); say(text).
 */
export function createNetSearch (deps) {
  let turn = 0 // another bridge: what was asked of the one before is dropped
  let known = null // { drivers, states }
  let asking = false
  let run = null // the search on screen: { q, gen, rows: Map(id -> []), open, people: Map, lines, sids, groups, shown }
  let gen = 0
  let timer = null
  const ids = new Map() // group key -> the number its page has
  const chosen = new Map() // number -> the copy picked by hand
  const busy = new Set()

  const nets = () => appearing(deps.plugins(), known || {}).filter(n => !n.only && n.facts?.can.includes('search'))
  const declared = () => deps.plugins().some(p => p.rec.enabled !== false && p.rec.manifest.networks?.length)

  async function learn () {
    if (asking || known || !declared()) return
    asking = true
    const mine = turn
    const f = await deps.facts()
    if (mine !== turn) return
    asking = false
    if (f.bridge !== 'ok') return
    known = { drivers: f.drivers || [], states: f.states || [] }
    deps.changed()
  }
  /** `_net` of the bridge's stream, as networks.js statesOf reads it. */
  function states (list) {
    if (!known || !list) return
    const was = JSON.stringify(known.states)
    known.states = list
    if (JSON.stringify(list) !== was) deps.changed()
  }
  function reset () {
    turn++
    stop()
    known = null; asking = false; run = null
    ids.clear(); chosen.clear(); busy.clear()
    deps.changed()
  }

  const count = R => [...R.rows.values()].reduce((n, l) => n + l.length, 0)
  function regroup (R) {
    timer = null
    if (R !== run) return
    R.groups = groupCopies([...R.rows].map(([net, items]) => ({ net, items, lines: nets().find(n => n.id === net)?.facts.line !== false })))
    deps.changed()
  }
  // grouping waits for the next turn of the loop, and while rows keep coming it happens at most now and then
  function later (R, now = false) {
    if (timer != null && !now) return
    if (timer != null) deps.timers.clearTimeout(timer)
    timer = deps.timers.setTimeout(() => regroup(R), now || !R.groups ? 0 : SEARCH_LIMITS.regroup)
  }

  const close = sid => Promise.resolve(deps.bridge.close(sid)).catch(() => {})
  function ended (R, id) {
    if (R !== run || !R.open.delete(id)) return
    const sid = R.sids.get(id)
    if (sid) { R.sids.delete(id); close(sid) }
    if (!R.open.size) later(R, true); else deps.changed()
  }
  async function one (R, n) {
    let sid
    try {
      sid = (await deps.bridge.search(n.id, { q: R.q, kind: 'audio' })).search
      if (R !== run || !R.open.has(n.id)) return close(sid)
      R.sids.set(n.id, sid)
      let after = 0
      for (;;) {
        const r = await deps.bridge.results(sid, { after, limit: SEARCH_LIMITS.page, wait: SEARCH_LIMITS.wait })
        if (R !== run || !R.open.has(n.id)) return
        const items = Array.isArray(r?.items) ? r.items : []
        R.rows.get(n.id).push(...items.slice(0, Math.max(0, SEARCH_LIMITS.rows - count(R))))
        R.people.set(n.id, Number.isSafeInteger(r.people) && r.people >= 0 ? r.people : 0)
        after = Number.isSafeInteger(r.next) ? r.next : after + items.length
        if (items.length) later(R); else deps.changed()
        // a full page may have more behind it, also when the network has finished
        if ((r.done && items.length < SEARCH_LIMITS.page) || count(R) >= SEARCH_LIMITS.rows) break
        // a bridge holds the answer until there is a row: one that does not is not asked again at once
        if (!items.length) await new Promise(resolve => deps.timers.setTimeout(resolve, SEARCH_LIMITS.idle))
      }
    } catch (e) {
      if (R !== run || !R.open.has(n.id)) return
      const secs = Number(e?.retry) > 0 ? Math.ceil(e.retry) : null
      R.lines.push(e?.status === 429
        ? { id: n.id, word: 'wait a moment', text: `${n.name} takes only so many searches a minute.${secs ? ` Try again in ${plural(secs, 'second')}.` : ''}` }
        : { id: n.id, word: 'not answering', text: `${n.name} does not answer.` })
    }
    ended(R, n.id)
  }

  /** The press: nothing is asked without it. */
  function search (text) {
    const q = String(text ?? '').trim().slice(0, SEARCH_LIMITS.query)
    const ready = nets().filter(n => n.state === 'ready')
    if (!q || !ready.length || (run?.q === q && run.open.size)) return
    stop()
    ids.clear(); chosen.clear()
    const R = run = { q, gen: ++gen, rows: new Map(ready.map(n => [n.id, []])), open: new Set(ready.map(n => n.id)), people: new Map(), lines: [], sids: new Map(), groups: null, shown: { albums: SEARCH_LIMITS.albums, songs: SEARCH_LIMITS.songs, copies: SEARCH_LIMITS.copies } }
    deps.changed()
    for (const n of ready) one(R, n)
  }
  /** Ends what is being listened for; what has arrived stays. */
  function stop () {
    if (!run?.open.size) return
    for (const id of [...run.open]) ended(run, id)
  }
  function more (what) {
    if (!run) return
    run.shown[what] += SEARCH_LIMITS.more
    deps.changed()
  }

  const numberOf = key => { if (!ids.has(key)) ids.set(key, ids.size + 1); return ids.get(key) }
  const copyKey = c => `${c.net}\n${c.from || c.fromName}\n${c.files[0].file}`
  const netName = id => nets().find(n => n.id === id)?.name || id
  const several = () => nets().filter(n => n.state === 'ready').length > 1
  const whose = c => [`from ${nets().find(n => n.id === c.net)?.facts.sources === 'servers' ? 'a server' : c.fromName}`, several() ? netName(c.net) : '']
  const pickOf = (g, id) => g.copies.find(c => copyKey(c) === chosen.get(id)) || g.pick
  const lineOf = (c, of) => [...copyWords(c, of), ...whose(c)].filter(Boolean).join(' · ')
  const lengthOf = c => c.files.every(f => f.duration != null) ? c.files.reduce((n, f) => n + f.duration, 0) : null
  const minutes = s => s ? `${Math.max(1, Math.round(s / 60))} min` : ''

  function card (g, album) {
    const id = numberOf((album ? 'a\n' : 's\n') + g.key)
    const c = pickOf(g, id)
    const n = g.copies.length
    const sub = album
      ? [g.artist, g.year, songsWords(c.songs, g.of) && plural(g.of, 'song'), minutes(lengthOf(c))]
      : [g.artist, g.album, g.duration ? fmtTime(g.duration) : '']
    const others = n > 1 ? plural(n - 1, 'other copy', 'other copies') : ''
    return { id, album, title: g.title || c.files[0].name, sub: sub.filter(Boolean).join(' · '), line: lineOf(c, album ? g.of : 1), others, copy: c }
  }

  const answered = R => {
    const sum = kind => nets().filter(n => n.facts.sources === kind).reduce((t, n) => t + (R.people.get(n.id) || 0), 0)
    return [['persons', T.people], ['servers', T.servers]].map(([kind, [word, words]]) => [sum(kind), word, words]).filter(([n]) => n)
      .map(([n, word, words]) => plural(n, word, words)).join(' and ')
  }

  /**
   * What stands under "from networks" for the words in the field: null where nothing shows (no network, no words). Draws from
   * what has arrived; nothing is asked but the bridge's facts, once.
   */
  function model (text) {
    const q = String(text ?? '').trim().slice(0, SEARCH_LIMITS.query)
    if (!q || !declared()) return null
    if (!known) { learn(); return null }
    const all = nets()
    if (!all.length) return null
    const R = run?.q === q ? run : null
    const listening = !!R?.open.size
    const lines = [...all.filter(n => n.state !== 'ready').map(n => ({ id: n.id, ...stateLine(n, deps.stopped()) })), ...(R?.lines || [])]
    const can = all.some(n => n.state === 'ready')
    const out = { q, listening, searched: !!R, can, lines, head: '', albums: [], songs: [], moreAlbums: 0, moreSongs: 0, foot: '' }
    if (!R) return out
    const { albums = [], songs = [] } = R.groups || {}
    const who = answered(R)
    out.head = [who && `${who} answered`, listening ? T.listening : ''].filter(Boolean).join(' · ')
    out.albums = albums.slice(0, R.shown.albums).map(g => card(g, true))
    out.songs = songs.slice(0, R.shown.songs).map(g => card(g, false))
    out.moreAlbums = Math.max(0, albums.length - R.shown.albums)
    out.moreSongs = Math.max(0, songs.length - R.shown.songs)
    const persons = all.some(n => n.facts.sources === 'persons' && R.rows.has(n.id))
    if (!albums.length && !songs.length) {
      if (listening) lines.push({ word: '', text: T.asking })
      else if (!R.lines.length && R.groups) lines.push({ word: 'none found', text: `No network has “${q}” now.${persons ? ' People come and go.' : ''}` })
    } else out.foot = [persons ? T.persons : '', all.some(n => n.facts.checks && R.rows.has(n.id)) ? T.checks : ''].filter(Boolean).join(' ')
    return out
  }

  function find (number) {
    const g = run?.groups
    if (!g) return null
    for (const [list, album] of [[g.albums, true], [g.songs, false]]) {
      for (const x of list) if (ids.get((album ? 'a\n' : 's\n') + x.key) === number) return { x, album }
    }
    return null
  }

  /** The page of one album or song: the picked copy, its songs, and every copy. null when it is not (or no longer) here. */
  function page (number) {
    const found = find(number)
    if (!found) return null
    const { x, album } = found
    const c = pickOf(x, number)
    const of = album ? x.of : 1
    const c0 = card(x, album)
    const words = copyWords(c, of).join(', ')
    const whom = nets().find(n => n.id === c.net)?.facts.sources === 'servers' ? `a copy from ${netName(c.net)}` : `${c.fromName}’s copy`
    const copies = x.copies.slice(0, run.shown.copies).map(k => ({
      key: copyKey(k),
      who: whose(k).filter(Boolean).join(' · ').replace(/^from /, ''),
      line: [...copyWords(k, of), fmtBytes(k.size)].join(' · '),
      picked: k === c
    }))
    return {
      id: number,
      title: c0.title,
      sub: c0.sub,
      picked: `${chosen.has(number) ? 'You picked' : 'Mote picked'} ${whom}: ${words}.`,
      facts: [formatWords(c), fmtBytes(c.size), several() ? `on ${netName(c.net)}` : '', c0.others].filter(Boolean).join(' · '),
      songs: c.files.map((f, i) => ({ no: f.no ?? i + 1, title: f.title || f.name, time: f.duration ? fmtTime(f.duration) : '' })),
      copies,
      more: Math.max(0, x.copies.length - run.shown.copies),
      copy: c
    }
  }
  function use (number, key) {
    if (!find(number)) return
    chosen.set(number, key)
    deps.changed()
  }

  /**
   * Fetches a copy, at the owner's press: one item for each folder it lies in (a set of discs can lie in several). mode 'warm'
   * plays the first song; 'keep' keeps. A second press while the first is on its way does nothing.
   */
  async function fetch (copy, mode) {
    const id = copyKey(copy)
    if (busy.has(id)) return
    busy.add(id)
    const mine = turn
    const folders = new Map()
    for (const f of copy.files) folders.set(f.folder, [...folders.get(f.folder) || [], f])
    let first = null
    try {
      for (const files of folders.values()) {
        const item = await deps.bridge.items({ files: files.map(f => f.file), count: files.length, size: files.reduce((n, f) => n + f.size, 0), mode })
        if (mine !== turn) return
        deps.take(item)
        first ||= item
      }
      if (mode === 'keep') deps.say(`Keeping ${plural(copy.files.length, 'song')}.`)
      else {
        const [song] = copy.files
        const list = first?.files || []
        const named = list.findIndex(f => f.length === song.size && String(f.path).endsWith(song.name))
        deps.play(first.infoHash, named >= 0 ? named : Math.max(0, list.findIndex(f => f.length === song.size)))
      }
    } catch (e) {
      if (mine === turn) deps.say(fetchWords(e?.status, e?.message))
    } finally {
      busy.delete(id)
    }
  }

  /** A network's name for a row of "fetching now": only while there is more than one to tell apart. */
  const label = id => { if (!known) learn(); return several() ? netName(id) : '' }
  return { model, page, search, stop, more, use, fetch, states, reset, label, running: () => !!run?.open.size }
}
