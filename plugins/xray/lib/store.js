'use strict'
// What was looked up, kept in the plugin's own storage (Mote: 5 MiB, 1 MiB a value) and in memory while it runs.
// Everything is checked again when read: another version may have written it. A value of the wrong shape is left
// out, never thrown on. At most 45 keys: records are spread over a fixed number of them.
//
// Mote stops a plugin whose message is too large, so every value is measured as Mote measures it before it is sent,
// and holds the newest entries that fit. Memory may hold more; what was left out is asked for again another day.
// Two tabs share the storage: a value is read and merged before it is written, the newer entry wins, and what this
// tab let go of does not come back from what the other one wrote earlier.

const { hash, IMDB, QID, TVM } = require('./match.js')
const { PID } = require('./merge.js')
const { isImage } = require('./sources.js')

const KB = 1024
const SHARDS = { ix: 4, w: 32, p: 4, ep: 2 }
// the most one value of each kind takes in the storage; the records get what the others leave of `all`
const VALUE_MAX = { ix: 384 * KB, w: 800 * KB, p: 128 * KB, ep: 250 * KB, txt: 400 * KB, pick: 100 * KB, pass: KB }
const MESSAGE = { weight: 900 * KB, nodes: 90000 } // Mote's own: 1 MiB, 100,000 values
const LIMITS = { record: 4096, all: 4900 * KB, works: 4 * KB * KB, people: 200, titles: 10000, shows: 20, guests: 60, texts: 8, refs: 2, picks: 1000 }
const STATES = ['ok', 'ask', 'none', 'err']
const HEX = /^[0-9a-f]{40}$/

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const list = v => Array.isArray(v) ? v : []
const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : ''
const num = v => Number.isFinite(v) && v >= 0 ? v : 0
const yearOf = v => Number.isInteger(v) && v > 1800 && v < 2300 ? v : null
const WID = /^(?:Q\d{1,12}|tm\d{1,9})$/
const pic = v => isImage(v) ? v : ''

const castRow = r => Array.isArray(r) && PID.test(r[0]) && str(r[1], 100) ? [r[0], str(r[1], 100), str(r[2], 80), r[3] ? 1 : 0, pic(r[4])] : null
const crewRow = r => Array.isArray(r) && PID.test(r[0]) && str(r[1], 100) ? [r[0], str(r[1], 100), list(r[2]).filter(j => typeof j === 'string').slice(0, 5).map(j => j.slice(0, 20)), pic(r[3])] : null

function cleanWork (r) {
  if (!isObj(r) || !WID.test(r.id) || !['film', 'show'].includes(r.kind) || !str(r.t, 160)) return null
  const f = {}
  for (const k of ['based', 'set', 'period', 'filmed', 'awards', 'series']) {
    const v = isObj(r.f) ? r.f[k] : null
    const l = isObj(v) ? list(v.l).filter(x => typeof x === 'string' && x).slice(0, 4).map(x => x.slice(0, 240)) : []
    if (l.length) f[k] = { l, more: num(v.more) }
  }
  return {
    id: r.id,
    kind: r.kind,
    t: str(r.t, 160),
    y: yearOf(r.y),
    tt: IMDB.test(r.tt || '') ? r.tt : null,
    tm: TVM.test(r.tm || '') ? r.tm : null,
    wp: str(r.wp, 240),
    c: list(r.c).slice(0, 24).map(castRow).filter(Boolean),
    more: list(r.more).filter(n => Number.isInteger(n) && n > 0 && n < 1e12).slice(0, 130),
    w: list(r.w).slice(0, 8).map(crewRow).filter(Boolean),
    f,
    lead: str(r.lead, 700),
    sec: list(r.sec).filter(s => Array.isArray(s) && str(s[0], 80) && ['real', 'read', 'tells'].includes(s[1])).slice(0, 14).map(s => [str(s[0], 80), s[1]]),
    miss: list(r.miss).filter(m => typeof m === 'string').slice(0, 4).map(m => m.slice(0, 40)),
    ...(r.np ? { np: 1 } : {}),
    at: num(r.at),
    seen: num(r.seen)
  }
}
/** A record within the limit: the cast gives way from its end, and stays known by number for "in your library". */
function trimWork (r) {
  const out = { ...r, c: [...r.c], more: [...r.more] }
  while (JSON.stringify(out).length > LIMITS.record && out.c.length > 6) {
    const [pid] = out.c.pop()
    if (QID.test(pid) && out.more.length < 130) out.more.unshift(+pid.slice(1))
  }
  while (JSON.stringify(out).length > LIMITS.record && out.more.length) out.more.length = out.more.length >> 1
  while (JSON.stringify(out).length > LIMITS.record && out.sec.length) out.sec = out.sec.slice(0, -1)
  return out
}

function cleanPerson (p) {
  if (!isObj(p) || !PID.test(p.id) || !str(p.name, 100)) return null
  const date = v => /^\d{4}-\d\d-\d\d$/.test(v) ? v : ''
  return {
    id: p.id,
    name: str(p.name, 100),
    born: date(p.born),
    died: date(p.died),
    wp: str(p.wp, 240),
    lead: str(p.lead, 700),
    img: pic(p.img),
    jobs: list(p.jobs).filter(j => typeof j === 'string').slice(0, 3).map(j => j.slice(0, 20)),
    known: list(p.known).filter(k => isObj(k) && WID.test(k.id) && str(k.title, 160)).slice(0, 25)
      .map(k => ({ id: k.id, title: str(k.title, 160), as: str(k.as, 80), job: str(k.job, 20), year: yearOf(k.year), imdb: IMDB.test(k.imdb || '') ? k.imdb : null })),
    q: QID.test(p.q || '') ? p.q : '', // who Wikidata confirmed this is, for one known by another id
    miss: p.miss ? 1 : 0,
    at: num(p.at),
    seen: num(p.seen)
  }
}
const PICK = /^(?:tt\d{6,10}|tm\d{1,9})$/
const KEY = /^[msx]\|.{1,240}$/su
const cleanTitle = v => Array.isArray(v) && STATES.includes(v[0]) && (v[0] !== 'ok' || WID.test(v[1]))
  ? { state: v[0], wid: v[0] === 'ok' ? v[1] : null, at: num(v[2]), title: str(v[3], 160), refs: list(v[4]).filter(h => HEX.test(h)).slice(0, LIMITS.refs), by: IMDB.test(v[5] || '') ? v[5] : null }
  : null
function cleanEpisodes (v) {
  const e = {}
  for (const [k, x] of Object.entries(isObj(v) && isObj(v.e) ? v.e : {}).slice(0, 3000)) if (/^\d{1,5}x\d{1,5}$/.test(k) && Array.isArray(x) && Number.isInteger(x[0]) && x[0] > 0) e[k] = [x[0], str(x[1], 100), x[2] ? 1 : 0, ...(x[3] ? [1] : [])]
  return { e, at: num(v?.at) }
}
function cleanText (v) {
  const s = list(v?.s).filter(x => isObj(x) && str(x.title, 80)).slice(0, 14).map(x => ({ title: str(x.title, 80), kind: ['real', 'read'].includes(x.kind) ? x.kind : 'tells', paras: list(x.paras).filter(p => typeof p === 'string' && p).slice(0, 200).map(p => p.slice(0, 2000)) }))
  return { s, at: num(v?.at) }
}

/** A value's size: `weight` and `nodes` as Mote counts a message (plugin-rpc.js checkMessage), `bytes` as it is stored. */
function measure (v) {
  let weight = 0
  let nodes = 0
  const walk = x => {
    nodes++
    if (typeof x === 'string') weight += x.length * 2 + 2
    else {
      weight += 8
      if (Array.isArray(x)) x.forEach(walk)
      else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { weight += k.length * 2 + 2; walk(y) }
    }
  }
  walk(v)
  const json = JSON.stringify(v)
  let bytes = json.length
  for (let i = 0; i < json.length; i++) { const c = json.charCodeAt(i); if (c > 0x7f) bytes += c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 1 : 2 }
  return { weight, nodes, bytes }
}
/** The last (newest) entries of a list that fit in one value of so many bytes. */
function fit (entries, max) {
  let [weight, nodes, bytes] = [100, 10, 100]
  let from = entries.length
  while (from > 0) {
    const m = measure(entries[from - 1])
    weight += m.weight; nodes += m.nodes; bytes += m.bytes + 1
    if (weight > MESSAGE.weight || nodes > MESSAGE.nodes || bytes > max) break
    from--
  }
  return entries.slice(from)
}

const newest = (map, max) => { while (map.size > max) map.delete(map.keys().next().value) } // the oldest put in goes first
const put = (map, k, v) => { map.delete(k); map.set(k, v) }
const pairs = v => list(v).filter(x => Array.isArray(x) && typeof x[0] === 'string')
const kindOf = k => /^[a-z]+/.exec(k)[0]
const RECENT = 30 * 24 * 60 * 60 * 1000

/** kv: mote.storage. -> the store, once load() is done. A write that fails is tried again with the next one. */
function makeStore (kv, { now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const s = { titles: new Map(), picks: new Map(), works: new Map(), people: new Map(), episodes: new Map(), guests: new Map(), texts: new Map(), pass: {} }
  const chosen = new Map() // key -> [id or null, when]: a choice taken back is kept, so that no other tab brings it back
  const gone = new Map() // kind and id -> when this tab let go of it
  const sizes = new Map() // record id -> bytes
  const lens = new Map() // storage key -> bytes, of all but the records
  const dirty = new Set()
  let writing = null

  const shard = (k, id) => k + hash(String(id)) % SHARDS[k]
  const part = (k, map, make) => [...map].filter(([id]) => shard(kindOf(k), id) === k).map(([id, v]) => make(v, id)) // the entries of that shard
  const leave = (k, id) => { put(gone, k + id, now()); newest(gone, 5000) }
  const left = (k, id, at) => gone.has(k + id) && gone.get(k + id) >= at

  const VALUE = {
    ix: k => fit(part(k, s.titles, (v, id) => [id, [v.state, v.wid, v.at, v.title, v.refs, v.by]]).filter(([id]) => KEY.test(id)), VALUE_MAX.ix),
    w: k => fit(part(k, s.works, v => v).sort((a, b) => a.seen - b.seen || a.at - b.at), VALUE_MAX.w),
    p: k => fit(part(k, s.people, v => v), VALUE_MAX.p),
    pick: () => fit([...chosen].map(([k, [v, at]]) => [k, v, at]), VALUE_MAX.pick),
    ep: k => ({ shows: fit(part(k, s.episodes, (v, id) => [id, v]), VALUE_MAX.ep * 0.7), guests: fit(part(k, s.guests, (v, id) => [id, v.r, v.at]), VALUE_MAX.ep * 0.3) }),
    txt: () => fit([...s.texts], VALUE_MAX.txt),
    pass: () => s.pass
  }
  /** What the storage holds under a key, taken in where it is newer than what is here. */
  const TAKE = {
    ix (v) {
      for (const [k, x] of pairs(v)) {
        const t = KEY.test(k) && cleanTitle(x)
        const mine = s.titles.get(k)
        if (t && !left('ix', k, t.at) && (mine ? t.at > mine.at : s.titles.size < LIMITS.titles)) s.titles.set(k, t)
      }
    },
    w (v) {
      for (const x of list(v)) {
        const w = cleanWork(x)
        const mine = w && s.works.get(w.id)
        if (w && !left('w', w.id, w.at) && (!mine || w.at > mine.at)) keep(mine ? { ...w, seen: Math.max(w.seen, mine.seen) } : w)
      }
    },
    p (v) {
      for (const p of list(v).map(cleanPerson).filter(Boolean)) if (!left('p', p.id, p.at) && !(s.people.get(p.id)?.at >= p.at)) s.people.set(p.id, p)
    },
    pick (v) {
      for (const [k, id, at] of pairs(v)) {
        if (!KEY.test(k) || !(id === null || PICK.test(id)) || (chosen.has(k) && chosen.get(k)[1] >= num(at))) continue
        // chosen in another tab: what was found here for the earlier choice no longer counts
        if (chosen.has(k) && chosen.get(k)[0] !== id) s.titles.delete(k)
        chosen.set(k, [id, num(at)])
        if (id) s.picks.set(k, id); else s.picks.delete(k)
      }
    },
    ep (v) {
      for (const [k, x] of pairs(v?.shows)) if (TVM.test(k) && !(s.episodes.get(k)?.at >= num(x?.at))) s.episodes.set(k, cleanEpisodes(x))
      for (const x of list(v?.guests)) if (Array.isArray(x) && Number.isInteger(x[0]) && !(s.guests.get(x[0])?.at >= num(x[2]))) s.guests.set(x[0], { r: list(x[1]).map(castRow).filter(Boolean).slice(0, 40), at: num(x[2]) })
      newest(s.episodes, LIMITS.shows)
      newest(s.guests, LIMITS.guests)
    },
    txt (v) { for (const [k, x] of pairs(v).slice(-LIMITS.texts)) if (WID.test(k) && !s.texts.has(k)) s.texts.set(k, cleanText(x)) },
    pass (v) { if (isObj(v)) s.pass = v }
  }

  async function load () {
    const all = [...Object.entries(SHARDS).flatMap(([k, n]) => Array.from({ length: n }, (_, i) => k + i)), 'pick', 'txt', 'pass']
    for (const k of all) {
      const v = await kv.get(k).catch(() => null)
      if (v == null) continue
      TAKE[kindOf(k)](v)
      if (kindOf(k) !== 'w') lens.set(k, measure(v).bytes)
    }
    const people = [...s.people.values()].sort((a, b) => a.seen - b.seen)
    s.people.clear()
    for (const p of people) s.people.set(p.id, p)
    return s
  }
  function keep (w) { s.works.set(w.id, w); sizes.set(w.id, measure(w).bytes + 1) }

  // Mote stops a plugin that calls it too often: 40 values at once, then five a second
  let free = 40
  let last = Date.now()
  async function turn () {
    free = Math.min(40, free + (Date.now() - last) / 200)
    last = Date.now()
    if (free < 1) await sleep(200)
    else free--
  }
  const MERGED = ['ix', 'w', 'p', 'pick']
  function save (...keys) {
    for (const k of keys) dirty.add(k)
    writing ||= (async () => {
      while (dirty.size) {
        const k = dirty.values().next().value
        dirty.delete(k)
        const kind = kindOf(k)
        try {
          await turn()
          if (MERGED.includes(kind)) TAKE[kind](await kv.get(k))
          const v = VALUE[kind](k)
          if (kind !== 'w') lens.set(k, measure(v).bytes)
          // the records make room first, or the storage would refuse this one
          const room = evict().filter(x => x !== k)
          if (room.length) { for (const x of [...room, k]) { dirty.delete(x); dirty.add(x) } if (kind !== 'w') continue }
          await kv.set(k, kind === 'w' ? VALUE.w(k) : v)
        } catch { dirty.add(k); break }
      }
      writing = null
    })()
    return writing
  }

  // the titles opened longest ago go first, never one the user picked
  function evict () {
    const max = Math.min(LIMITS.works, LIMITS.all - [...lens.values()].reduce((a, b) => a + b, 0))
    let total = [...sizes.values()].reduce((a, b) => a + b, 0)
    if (total <= max) return []
    const picked = new Set([...s.picks.keys()].map(k => s.titles.get(k)?.wid))
    const out = new Set()
    for (const w of [...s.works.values()].filter(x => !picked.has(x.id)).sort((a, b) => a.seen - b.seen || a.at - b.at)) {
      if (total <= max) break
      total -= sizes.get(w.id)
      out.add(forget(w.id))
    }
    return [...out]
  }
  const forget = id => { sizes.delete(id); s.works.delete(id); leave('w', id); return shard('w', id) }

  /** Is there no room for one more title? The library pass then leaves the rest for when they are opened. */
  const full = key => !s.titles.has(key) && (s.titles.size >= LIMITS.titles || (lens.get(shard('ix', key)) || 0) > VALUE_MAX.ix * 0.97)

  return Object.assign(s, {
    load,
    full,
    /** What another tab found since: the titles and the choices. */
    async reload () { for (const k of ['pick', ...Array.from({ length: SHARDS.ix }, (_, i) => 'ix' + i)]) TAKE[kindOf(k)](await kv.get(k).catch(() => null)) },
    flush: () => writing || Promise.resolve(),
    /** Always known until the plugin stops; kept beyond that when there is room. */
    setTitle (key, t) {
      const c = cleanTitle([t.state, t.wid, t.at ?? now(), t.title, t.refs, t.by])
      if (!c) return null
      while (!s.titles.has(key) && s.titles.size >= LIMITS.titles) {
        const old = [...s.titles.keys()].find(k => !s.picks.has(k))
        if (old === undefined) break
        s.titles.delete(old)
        leave('ix', old)
        save(shard('ix', old))
      }
      gone.delete('ix' + key)
      s.titles.set(key, c)
      save(shard('ix', key))
      return c
    },
    dropTitle (key) { if (s.titles.delete(key)) { leave('ix', key); save(shard('ix', key)) } },
    setPick (key, v) {
      if (!KEY.test(key) || !(v == null || PICK.test(v)) || (v == null && !chosen.has(key))) return save()
      put(chosen, key, [v ?? null, Math.max(now(), (chosen.get(key)?.[1] || 0) + 1)])
      if (v == null) s.picks.delete(key); else s.picks.set(key, v)
      // of too many, those taken back go first
      while (chosen.size > LIMITS.picks) { const k = [...chosen.keys()].find(x => chosen.get(x)[0] === null) ?? chosen.keys().next().value; chosen.delete(k); s.picks.delete(k) }
      return save('pick')
    },
    setWork (w) {
      const c = cleanWork(w)
      if (!c) return null
      const t = trimWork(c)
      gone.delete('w' + t.id)
      keep(t)
      save(shard('w', t.id), ...evict())
      return t
    },
    dropWork (id) { if (s.works.has(id)) save(forget(id)) },
    setPerson (p) {
      const c = cleanPerson(p)
      if (!c) return null
      gone.delete('p' + c.id)
      put(s.people, c.id, c)
      const keys = [shard('p', c.id)]
      while (s.people.size > LIMITS.people) { const k = s.people.keys().next().value; s.people.delete(k); leave('p', k); keys.push(shard('p', k)) }
      save(...keys)
      return c
    },
    setEpisodes (tm, episodes) {
      const e = {}
      // the last mark: it is new or still to come, so what is known of it changes
      for (const x of episodes) e[`${x.s}x${x.n}`] ||= [x.id, x.name, x.html ? 1 : 0, x.date && !(Date.parse(x.date) < now() - RECENT) ? 1 : 0]
      put(s.episodes, tm, cleanEpisodes({ e, at: now() }))
      newest(s.episodes, LIMITS.shows)
      save(shard('ep', tm))
    },
    setGuests (id, rows) { put(s.guests, id, { r: rows, at: now() }); newest(s.guests, LIMITS.guests); save(shard('ep', id)) },
    setText (wid, sections) { put(s.texts, wid, cleanText({ s: sections, at: now() })); newest(s.texts, LIMITS.texts); save('txt') },
    setPass (v) { s.pass = v; return save('pass') }
  })
}

module.exports = { makeStore, trimWork, cleanWork, measure, LIMITS, SHARDS }
