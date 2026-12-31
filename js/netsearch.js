// The owner's search on the networks: one search over all of them, asked by itself for words the owner typed (at Enter, or
// once they stand still), and at "search again"; its rows made into albums and songs
// (copies.js), the words of each state, and the fetch of a copy. What the bridge and the page do is handed in, so this is tested
// with a stand-in; netsearch-view.js draws it. Every name in a row is a stranger's text.
import { groupCopies, copyWords, formatWords, songsWords, QUALITY_WORDS } from './copies.js'
import { appearing, firstWord, isNamed } from './networks.js'
import { peopleOf, keyOf } from './netpicture.js'
import { fmtBytes, fmtTime, plural } from './format.js'
import { NETSET_TEXT } from './netsettings.js'

export const SEARCH_LIMITS = { rows: 10000, albums: 12, songs: 20, copies: 10, more: 30, query: 200, wait: 5000, page: 200, regroup: 700, idle: 500, silent: 10000, connect: 60000, still: 1500, least: 3, slow: 60 }

export const FIND_TEXT = {
  head: 'from networks',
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
  words: 'what the words mean',
  about: 'about',
  off: 'turn off',
  listOf: name => `what ${name} shares`,
  from: (name, kinds, persons) => `from ${name}${persons ? ` · people who share ${kinds} from their own computers` : ''}`,
  made: name => `Mote asks there as ${name}. They see that name and what you search.`,
  lateWord: 'not yet',
  notConnectedWord: 'not connected',
  notConnected: name => `${name} did not connect, so nothing was searched there. Search again.`,
  late: 'Mote is still finding its way out.',
  chooseFirst: 'Nothing was asked. Choose how torrents connect, then press Enter.'
}
const T = FIND_TEXT

export const MEANINGS = [
  ['full', 'Nothing was left out of the sound. Big files. FLAC, ALAC, WAV and the like.'],
  ['high', 'Very hard to tell from full quality. MP3, AAC, Ogg or Opus at 256 kbit/s or more.'],
  ['good', 'Fine for most listening. 160 to 255 kbit/s.'],
  ['low', 'You may hear that something is missing. Below 160 kbit/s.'],
  ['unknown', 'The network did not say. Mote knows once the file is here.']
].map(([k, text]) => [QUALITY_WORDS[k], text])

/** Why a fetch was refused (POST /net/items), in words: the bridge's own word says more than the status. */
export function fetchWords (status, word) {
  if (word === 'no-driver') return NETSET_TEXT.noDriver
  if (word === 'changed') return 'That list has changed. Search again.'
  if (word === 'unknown' || status === 404) return 'The bridge no longer knows that copy. Search again.'
  if (word === 'disk') return 'There is no room on this disk.'
  if (word === 'too-large') return 'That is more than fits in your cache.'
  if (word === 'cache-off') return 'Your cache is off, so only keep works.'
  if (word === 'stopped') return 'Networks are stopped. Nothing was asked.'
  if (['off', 'signed-out', 'refused', 'connecting'].includes(word)) return 'You are not signed in there right now.'
  if (word === 'kind') return 'Mote does not fetch that kind of file.'
  return 'The network did not answer. Try again.'
}

const KINDS_SAID = { music: 'music', film: 'films', book: 'books' }
// a link, a magnet or a torrent's id is opened, never searched for
const ADDRESS = /:\/\/|^magnet:|^[0-9a-f]{40}$|^[a-z2-7]{32}$/i

export const TOLD = 3 // times the line about the made name is shown

const stateLine = (n, state, stopped) => ({
  connecting: { word: 'checking…', text: `Signing in to ${n.name}. Press Enter when that is done.` },
  stopped: { word: 'stopped', text: stopped, link: true },
  'signed-out': { word: 'signed out', text: `You are not signed in to ${n.name}.`, link: true },
  refused: { word: 'signed out', text: `${n.name} refused the sign-in.`, link: true },
  off: { word: 'off', text: `Nothing is asked on ${n.name}.`, link: true },
  unavailable: { word: 'not answering', text: `The bridge says nothing of ${n.name}.` }
}[state])

/** A search that the bridge refused: its own word first. */
function searchLine (n, e, stopped) {
  const word = e?.message
  // also a 429, and no matter of searches
  if (word === 'too-many-names') return { word: 'wait', text: 'Mote has made as many new names as it may for now. Try again later.' }
  if (word === 'not-saved') return { word: FIND_TEXT.notConnectedWord, text: 'Mote could not write the new name down, so nothing was searched there.' }
  if (e?.status === 429) {
    const secs = Number(e.retry) > 0 ? Math.ceil(e.retry) : null
    return { word: 'wait a moment', text: `${n.name} takes only so many searches a minute.${secs ? ` Try again in ${plural(secs, 'second')}.` : ''}` }
  }
  if (e?.status === 409 && ['connecting', 'stopped', 'signed-out', 'refused', 'off'].includes(word)) return stateLine(n, word, stopped)
  if (word === 'not-this-computer' || (e?.status === 409 && word === 'no-search')) return { word: '', text: NETSET_TEXT.searchThere }
  if (e?.status === 409 && word === 'unchecked') return { word: FIND_TEXT.notConnectedWord, text: FIND_TEXT.notConnected(n.name) }
  if (word === 'no-driver') return { word: 'not answering', text: NETSET_TEXT.noDriver }
  if (word === 'no-search') return { word: '', text: `${n.name} cannot be searched.` }
  return { word: 'not answering', text: `${n.name} does not answer.` }
}

/**
 * deps: bridge { search(id, body), results(sid, {after,limit,wait}), close(sid), items(body) }; facts() -> { bridge, drivers,
 * states } of the bridge; plugins() -> the host's list; stopped() -> why the gate holds; timers { setTimeout, clearTimeout }; now();
 * changed(): draw again; take(item): into the library; play(hash, idx); say(text); stands() -> the words the owner typed that
 * the search page shows now, or null. waiting() -> 'choose' (how torrents connect is not chosen) | 'starting' (no way out yet)
 * | null. For a network where Mote makes the name at the first search (facts.makesName): own() -> is this the bridge's own
 * computer (null: not known); account(id) ->
 * { kind, user } | null; told: { count(), add() }; way() -> gate.js othersSee(), what they see of the address.
 * Where a network has `facts.messages`, bridge.wrote(id) -> { from: [{ at, name }], hidden }: who wrote to the owner, and the handles of whom he hid.
 */
export function createNetSearch (deps) {
  let turn = 0 // another bridge: what was asked of the one before is dropped
  let known = null // { drivers, states }
  let asking = false
  let silent = null // when the bridge did not answer about its networks
  let run = null // the search on screen: { q, gen, rows: Map(id -> []), open, people: Map, lines, sids, groups, shown }
  let timer = null
  const ids = new Map() // words and group -> the number its page has: never given twice
  const nos = new Map() // copy.key -> a short number, for the buttons
  const chosen = new Map() // number -> the copy.key picked by hand
  const shownAs = new Map() // number -> the copies its group was last seen with, the picked one first
  const busy = new Map() // copy.key -> { also } while it is being fetched
  const owners = new Map() // info-hash of what was asked for from here -> whose it is, for the picture
  let searches = 0 // tells the picture one search from the next
  const wrote = new Map() // network id -> { serial, from: Set, hidden: Set }
  const now = deps.now || Date.now
  let pending = null // words that wait for the facts, or for a sign-in that the search itself began: { q }
  let late = null // words that were not sent, for want of a way out: { q, why }
  let still = null // the timer of words that are still being typed
  let toldNow = false // the line about the made name is counted once for a page
  let retried = null // words that were sent once more already

  const nets = () => appearing(deps.plugins(), known || {}).filter(n => n.plugins.length && n.facts?.can.includes('search'))
  const state = id => known?.states.find(s => s.id === id)
  // where Mote makes the name, may the words be sent: the state is ready, or this search is what connects
  const open = n => n.state === 'ready' || (!!n.facts?.makesName && (state(n.id)?.why === 'first-use' && n.state === 'off' || state(n.id)?.why === 'no-name' && n.state === 'refused'))
  // and a name is made only for the owner, on the computer the bridge runs on
  const elsewhere = n => !!n.facts?.makesName && !state(n.id)?.account && deps.own?.() === false
  const declared = () => deps.plugins().some(p => p.rec.enabled !== false && p.rec.manifest.networks?.length)

  async function learn () {
    if (asking || known || !declared() || (silent != null && now() - silent < SEARCH_LIMITS.silent)) return
    asking = true
    const mine = turn
    const f = await deps.facts()
    if (mine !== turn) return
    asking = false
    if (f.bridge !== 'ok' && f.bridge !== 'old') {
      silent = now()
      deps.changed()
      return
    }
    silent = null
    known = { drivers: f.drivers || [], states: f.states || [] }
    heard()
    deps.changed()
    attempt()
  }
  // asked of an older bridge there is nothing to show (netitem.js tooOldForNets): until it names a network, being another by then
  const older = () => known && !known.drivers.length && !known.states.length
  /** `_net` of the bridge's stream, as networks.js statesOf reads it. */
  function states (list) {
    if (!list) return
    if (!known) { if (silent != null) { silent = null; learn() } return }
    if (older() && list.length) { known = null; learn(); return }
    const was = JSON.stringify(known.states)
    known.states = list
    if (JSON.stringify(list) !== was) { heard(); deps.changed() }
    attempt()
  }
  function reset () {
    turn++
    typed(null)
    stop()
    wrote.clear()
    known = null; asking = false; run = null; silent = null; pending = null; late = null; retried = null
    ids.clear(); nos.clear(); chosen.clear(); shownAs.clear(); busy.clear(); owners.clear()
    deps.changed()
  }

  /** Who wrote, asked of the bridge when it says that something changed. Only for the owner's own screen. */
  function heard () {
    if (deps.own?.() !== true) return
    for (const d of known?.drivers || []) {
      const serial = state(d.id)?.wrote || 0
      if (!(d.messages || d.profile) || !serial || wrote.get(d.id)?.serial === serial) continue
      const mine = turn
      const now = { serial, from: wrote.get(d.id)?.from || new Set(), hidden: wrote.get(d.id)?.hidden || new Set() }
      wrote.set(d.id, now)
      deps.bridge.wrote(d.id).then(r => {
        if (mine !== turn || wrote.get(d.id) !== now) return
        now.from = new Set((r?.from || []).map(w => w?.at)); now.hidden = new Set(r?.hidden)
        deps.changed()
      }, () => { if (wrote.get(d.id) === now) now.serial = null })
    }
  }
  /** Asked anew: handles end when nobody uses them, and one may have been hidden. */
  function reread () {
    for (const w of wrote.values()) w.serial = null
    heard()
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
    attempt()
  }
  /** The sign-in that this search began is not done: the words wait, and are sent once more by themselves. -> do they? */
  function held (R, n, e) {
    if (e?.status !== 409 || !n.facts.makesName) return false
    // how torrents connect is not chosen: nothing is sent later for these words
    if (e.message === 'choose') { late = { q: R.q, why: 'choose' }; R.held = true; return true }
    if (e.message !== 'connecting' || retried === R.q) return false
    const mine = pending = { q: R.q, how: R.how, held: true, id: n.id, run: R, seen: state(n.id)?.state === 'connecting' }
    R.held = true
    // a sign-in can end without `ready`, and the end of it can be missed: then this gives up, unless it still signs in
    deps.timers.setTimeout(() => { if (pending === mine && state(mine.id)?.state !== 'connecting') giveUp() }, SEARCH_LIMITS.connect)
    return true
  }
  async function one (R, n, slowed = false) {
    let sid
    try {
      // asked anew at each search: is the plugin for it still on?
      const first = firstWord(R.how, n.facts, isNamed(n.id, deps.plugins()), 'audio')
      // the bridge searches only where it was told that a plugin names the network; refused, the search says why
      if (state(n.id)?.search !== true) await deps.bridge.allow(n.id, true).catch(() => {})
      sid = (await deps.bridge.search(n.id, { q: R.q, kind: 'audio', ...(first && { first }) })).search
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
      // over the bridge's limit: waited for quietly, and these words are asked once more if they still stand
      if (e?.status === 429 && e.message !== 'too-many-names' && !slowed) {
        await new Promise(resolve => deps.timers.setTimeout(resolve, (Number(e.retry) > 0 ? e.retry : SEARCH_LIMITS.slow) * 1000))
        if (R !== run || !R.open.has(n.id)) return
        return one(R, n, true)
      }
      if (e?.status === 409 && e.message === 'starting') R.lines.push({ id: n.id, word: T.lateWord, text: T.late })
      else if (!held(R, n, e)) R.lines.push({ id: n.id, ...searchLine(n, e, deps.stopped()) })
    }
    ended(R, n.id)
  }

  const words = text => String(text ?? '').trim().slice(0, SEARCH_LIMITS.query)

  /** The words now on screen ('' anywhere else): a search for other words is ended at the bridge. */
  function at (text) {
    const q = words(text)
    if (pending && pending.q !== q) pending = null
    if (late && late.q !== q) late = null
    if (run && run.q !== q) stop()
  }

  /** The owner typed, in the field (null: something else put words there). Asked once they stand still. */
  function typed (text) {
    if (still != null) deps.timers.clearTimeout(still)
    still = null
    const q = words(text)
    if (q.length < SEARCH_LIMITS.least || !declared()) return
    still = deps.timers.setTimeout(() => { still = null; if (words(deps.stands?.()) === q) want(q, { idle: true }) }, SEARCH_LIMITS.still)
  }
  /** The owner's own words, at Enter or standing still: every network that can be asked is, never for the same words twice in a row. */
  function want (text, { idle = false } = {}) {
    if (!idle) typed(null)
    const q = words(text)
    // Enter tries again what was not asked (signing in, or an error); standing still never does
    const failed = !idle && run && !run.open.size && (run.held || run.lines.length > 0)
    if (!q || ADDRESS.test(q) || !declared() || (run?.q === q && !failed)) return
    pending = { q, how: 'typed', idle }
    retried = null
    if (!known) return learn()
    attempt()
  }
  /** The words of a link's card, pressed there: asked as soon as the bridge has said what there is. */
  function look (text) {
    const q = words(text)
    if (!q || !declared()) return
    pending = { q, how: 'pressed' }
    if (!known) return learn()
    attempt()
  }
  /** The sign-in that the words waited for ended without one: said, and the press is there again. Nothing is sent by itself. */
  function giveUp () {
    const { id, run: R } = pending
    pending = null
    const n = nets().find(x => x.id === id)
    if (n) R.lines.push({ id, word: T.notConnectedWord, text: T.notConnected(n.name) })
    deps.changed()
  }
  function attempt () {
    if (!pending || !known) return
    const { q, how, idle, held: connecting } = pending
    // once it is signed in: sent once more, never a second time
    if (connecting) {
      const def = nets().filter(n => n.facts.makesName)
      if (!def.some(n => n.state === 'ready')) {
        // it need not become ready: back to `first-use` (or anything else) ends the wait
        if (def.some(n => n.state === 'connecting')) pending.seen = true
        else if (pending.seen || !def.length) giveUp()
        return
      }
      retried = q; run = null
    }
    pending = null
    search(q, { how, idle })
  }

  /** Asks every network that can be asked. Nothing while there is no way out, and nothing is kept to be sent later. */
  function search (text, { how = 'pressed', idle = false } = {}) {
    const q = words(text)
    if (!q) return
    const why = deps.waiting?.()
    late = null
    if (why && nets().length) {
      late = { q, why }
      return deps.changed()
    }
    // a name that could not be made is tried again at the owner's own key or press, not because words stood still
    const ready = nets().filter(n => open(n) && !elsewhere(n) && !(idle && n.state === 'refused'))
    if (!ready.length) return
    pending = null
    if (run?.q === q && run.open.size) return
    stop()
    reread()
    if (!toldNow && ready.some(n => n.facts.makesName)) { toldNow = true; deps.told?.add() }
    chosen.clear(); shownAs.clear()
    const R = run = { q, how, gen: ++searches, rows: new Map(ready.map(n => [n.id, []])), open: new Set(ready.map(n => n.id)), people: new Map(), lines: [], sids: new Map(), groups: null, shown: { albums: SEARCH_LIMITS.albums, songs: SEARCH_LIMITS.songs, copies: SEARCH_LIMITS.copies } }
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

  const numbered = (map, key) => { if (!map.has(key)) map.set(key, map.size + 1); return map.get(key) }
  const groupId = (g, album) => `${run.q}\n${album ? 'a' : 's'}\n${g.key}`
  const netName = id => nets().find(n => n.id === id)?.name || id
  const several = () => nets().filter(n => n.state === 'ready').length > 1
  const whose = c => [`from ${nets().find(n => n.id === c.net)?.facts.sources === 'servers' ? 'a server' : c.fromName}`, several() ? netName(c.net) : '']
  const pickOf = (g, id) => g.copies.find(c => c.key === chosen.get(id)) || g.pick
  const seen = (g, id) => shownAs.set(id, [pickOf(g, id), ...g.copies].map(c => c.key))
  const lineOf = (c, of) => [...copyWords(c, of), ...whose(c)].filter(Boolean).join(' · ')
  const lengthOf = c => c.files.every(f => f.duration != null) ? c.files.reduce((n, f) => n + f.duration, 0) : null
  const minutes = s => s ? `${Math.max(1, Math.round(s / 60))} min` : ''

  /** Whose list a press on the name opens: a person's, listed by the source's handle, and on the bridge's own computer alone. */
  function personOf (c) {
    const n = nets().find(x => x.id === c.net)
    const may = deps.own?.() === true && n?.state === 'ready' && n.facts.sources === 'persons' && n.facts.can.includes('browse') && c.from
    return may ? { net: c.net, at: c.from, name: c.fromName } : null
  }
  /**
   * What the icon beside a person opens, on the bridge's own computer alone: there is one where they can be asked about
   * themselves, or wrote to the owner. null: none, also for one who is hidden.
   */
  function readOf (c) {
    const n = nets().find(x => x.id === c.net)
    if (deps.own?.() !== true || !c.from || n?.facts.sources !== 'persons') return null
    const w = wrote.get(c.net)
    if (w?.hidden.has(c.from)) return null
    const sent = !!n.facts.messages && !!w?.from.has(c.from)
    const profile = !!n.facts.profile && n.state === 'ready'
    return sent || profile ? { net: c.net, at: c.from, name: c.fromName, profile, wrote: sent } : null
  }
  // the line cut where the name stands: { lead, person, read, name, tail }; nothing when there is nothing to press
  const cut = (c, of) => {
    const person = personOf(c); const read = readOf(c)
    return person || read ? { person, read, name: c.fromName, lead: copyWords(c, of).filter(Boolean).join(' · '), tail: whose(c).slice(1).filter(Boolean).join(' · ') } : {}
  }

  function card (g, album) {
    return draw(g, album, numbered(ids, groupId(g, album)))
  }
  function draw (g, album, id) {
    const c = pickOf(g, id)
    seen(g, id)
    const n = g.copies.length
    const sub = album
      ? [g.artist, g.year, songsWords(c.songs, g.of) && plural(g.of, 'song'), minutes(lengthOf(c))]
      : [g.artist, g.album, g.duration ? fmtTime(g.duration) : '']
    const others = n > 1 ? plural(n - 1, 'other copy', 'other copies') : ''
    return { id, album, title: g.title || c.files[0].name, artist: g.artist, sub: sub.filter(Boolean).join(' · '), line: lineOf(c, album ? g.of : 1), ...cut(c, album ? g.of : 1), others, copy: c, copyId: numbered(nos, c.key) }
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
    const q = words(text)
    if (!q || !declared()) return null
    if (known) heard() // whose computer this is may be known only now
    if (!known) {
      learn()
      // a bridge that has not answered at all is said, not left as a page without the section
      return silent == null ? null : { q, listening: false, searched: false, can: false, lines: [{ word: 'not answering', text: NETSET_TEXT.silent }], head: '', albums: [], songs: [], moreAlbums: 0, moreSongs: 0, foot: '' }
    }
    const all = nets()
    if (!all.length) return null
    const def = all.find(n => n.facts.makesName)
    const R = run?.q === q ? run : null
    const listening = !!R?.open.size
    const lines = [...all.filter(n => !open(n)).map(n => ({ id: n.id, ...stateLine(n, n.state, deps.stopped()) })), ...(R?.lines || []).filter(l => { const n = all.find(x => x.id === l.id); return n && open(n) })]
    if (all.some(elsewhere)) lines.push({ word: '', text: NETSET_TEXT.searchThere })
    if (late?.q === q) {
      if (late.why !== 'choose') lines.push({ word: T.lateWord, text: T.late })
      else if (deps.waiting?.() === 'choose') lines.push({ word: '', text: T.chooseFirst, choose: true })
    }
    const can = all.some(n => open(n) && !elsewhere(n))
    const out = { q, listening, searched: !!R, can, lines, head: '', albums: [], songs: [], moreAlbums: 0, moreSongs: 0, foot: '' }
    if (def) {
      out.about = T.from(def.name, def.facts.kinds.map(k => KINDS_SAID[k]).join(' and '), def.facts.sources === 'persons')
      const a = deps.account?.(def.id)
      if (R?.rows.has(def.id) && a?.kind === 'kept' && a.user && deps.told.count() <= TOLD) out.told = { id: def.id, text: T.made(a.user), way: deps.way() }
    }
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
      else if (!R.lines.length && !R.held && R.groups) lines.push({ word: 'none found', text: `No network has “${q}” now.${persons ? ' People come and go.' : ''}` })
    } else out.foot = [persons ? T.persons : '', all.some(n => n.facts.checks && R.rows.has(n.id)) ? T.checks : ''].filter(Boolean).join(' ')
    return out
  }

  // the group of a number: where the copy picked by hand is now, else the same group, else where the copies it had went. Rows that
  // arrive can move copies between groups (an artist's name heard late), and an open page stays with what it showed
  function find (number, q) {
    const g = run?.groups
    if (!g || run.q !== words(q)) return null
    const all = [...g.albums.map(x => ({ x, album: true })), ...g.songs.map(x => ({ x, album: false }))]
    const holds = key => key != null && all.find(f => f.x.copies.some(c => c.key === key))
    const found = holds(chosen.get(number)) || all.find(f => ids.get(groupId(f.x, f.album)) === number)
    if (found) return found
    for (const key of shownAs.get(number) || []) { const f = holds(key); if (f) return f }
    return null
  }

  /** The page of one album or song under the words q: the picked copy, its songs, and every copy. null when it is not here. */
  function page (number, q) {
    const found = find(number, q)
    if (!found) return null
    const { x, album } = found
    const c = pickOf(x, number)
    const of = album ? x.of : 1
    const c0 = draw(x, album, number)
    const said = copyWords(c, of).join(', ')
    const whom = nets().find(n => n.id === c.net)?.facts.sources === 'servers' ? `a copy from ${netName(c.net)}` : `${c.fromName}’s copy`
    const copies = x.copies.slice(0, run.shown.copies).map(k => ({
      key: k.key,
      id: numbered(nos, k.key),
      who: whose(k).filter(Boolean).join(' · ').replace(/^from /, ''),
      ...cut(k, of),
      line: [...copyWords(k, of), fmtBytes(k.size)].join(' · '),
      picked: k === c
    }))
    return {
      id: number,
      title: c0.title,
      artist: c0.artist,
      sub: c0.sub,
      picked: `${c.key === chosen.get(number) ? 'You picked' : 'Mote picked'} ${whom}: ${said}.`,
      facts: [formatWords(c), fmtBytes(c.size), several() ? `on ${netName(c.net)}` : '', c0.others].filter(Boolean).join(' · '),
      songs: c.files.map((f, i) => ({ no: f.no ?? i + 1, title: f.title || f.name, time: f.duration ? fmtTime(f.duration) : '' })),
      copies,
      more: Math.max(0, x.copies.length - run.shown.copies),
      copy: c,
      copyId: numbered(nos, c.key)
    }
  }
  function use (number, key) {
    if (!run?.groups) return
    chosen.set(number, key)
    deps.changed()
  }

  // one item for each folder a copy lies in (a set of discs can lie in several). -> the first, or null when the bridge changed
  async function items (copy, mode, mine) {
    const folders = new Map()
    for (const f of copy.files) folders.set(f.folder, [...folders.get(f.folder) || [], f])
    let first = null
    for (const files of folders.values()) {
      const item = await deps.bridge.items({ files: files.map(f => f.file), count: files.length, size: files.reduce((n, f) => n + f.size, 0), mode })
      if (mine !== turn) return null
      owners.set(item.infoHash, keyOf(copy))
      deps.take(item)
      first ||= item
    }
    return first
  }
  function playFirst (copy, item) {
    const [song] = copy.files
    const list = item.files || []
    const named = list.findIndex(f => f.length === song.size && String(f.path).endsWith(song.name))
    deps.play(item.infoHash, named >= 0 ? named : Math.max(0, list.findIndex(f => f.length === song.size)))
  }

  /**
   * Fetches a copy as it was drawn, at the owner's press. mode 'warm' plays the first song; 'keep' keeps. The same press again
   * while it is on its way does nothing; the other one is done when this one has come.
   */
  async function fetch (copy, mode) {
    const on = busy.get(copy.key)
    if (on) { if (mode !== on.mode) on.also = mode; return }
    const job = { mode, also: null, who: keyOf(copy) }
    busy.set(copy.key, job)
    const mine = turn
    const kept = () => deps.say(`Keeping ${plural(copy.files.length, 'song')}.`)
    try {
      const item = await items(copy, mode, mine)
      if (!item) return
      if (mode === 'warm') playFirst(copy, item)
      else kept()
      if (job.also === 'warm') playFirst(copy, item)
      if (job.also === 'keep' && await items(copy, 'keep', mine)) kept()
    } catch (e) {
      if (mine === turn) deps.say(fetchWords(e?.status, e?.message))
    } finally {
      if (busy.get(copy.key) === job) busy.delete(copy.key)
    }
  }

  /**
   * What netpicture.js draws of the search for these words (none: whichever is on screen): the people who answered, never
   * a server, and what a fetch and the uploads are told apart by. null: there is none, and nothing is drawn.
   */
  function picture (text) {
    const R = run
    if (!R || (text != null && R.q !== words(text))) return null
    const persons = nets().filter(n => n.facts.sources === 'persons')
    const asked = new Set(persons.filter(n => R.rows.has(n.id)).map(n => n.id))
    if (!asked.size) return null
    const theirs = list => (list || []).map(g => ({ ...g, copies: g.copies.filter(c => asked.has(c.net)) })).filter(g => g.copies.length)
    const stopped = persons.every(n => n.state === 'stopped')
    return {
      id: R.gen,
      list: peopleOf({ albums: theirs(R.groups?.albums), songs: theirs(R.groups?.songs) }, (g, album) => numbered(ids, groupId(g, album))),
      count: [...asked].reduce((t, id) => t + (R.people.get(id) || 0), 0),
      listening: [...asked].some(id => R.open.has(id)),
      state: stopped ? 'stopped' : R.open.size || persons.some(n => n.state === 'ready') ? 'ready' : 'off',
      shared: persons.filter(n => state(n.id)?.shares).map(n => n.id),
      owners,
      asked: [...busy.values()].map(j => j.who)
    }
  }
  /** "show more" as often as it takes until that find is among the rows. */
  function reveal (number) {
    if (!run?.groups) return
    const found = find(number, run.q)
    if (!found) return
    const what = found.album ? 'albums' : 'songs'
    const at = run.groups[what].indexOf(found.x)
    while (at >= run.shown[what]) run.shown[what] += SEARCH_LIMITS.more
    deps.changed()
  }

  /** A network's name for a row of "fetching now": only while there is more than one to tell apart. */
  const label = id => { if (!known) learn(); return several() ? netName(id) : '' }
  return { model, page, picture, reveal, reread, search, typed, want, look, poke: attempt, stop, at, more, use, fetch, states, reset, label, running: () => !!run?.open.size }
}
