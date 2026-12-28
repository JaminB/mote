'use strict'
// What was looked up, kept in the plugin's own storage (Mote: 5 MiB, 1 MiB a value) and in memory while it runs.
// Everything is checked again when read: another version may have written it. A value of the wrong shape is left
// out, never thrown on. At most 45 keys: records are spread over a fixed number of them.

const { hash, IMDB, QID, TVM } = require('./match.js')
const { PID } = require('./merge.js')
const { isImage } = require('./sources.js')

const SHARDS = { ix: 4, w: 32, p: 4 }
const LIMITS = { record: 4096, works: 4 * 1024 * 1024, people: 200, titles: 10000, shows: 20, guests: 60, texts: 8, refs: 2 }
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
    miss: p.miss ? 1 : 0,
    at: num(p.at),
    seen: num(p.seen)
  }
}
const PICK = /^(?:tt\d{6,10}|tm\d{1,9})$/
const KEY = /^[msx]\|.{1,240}$/su
const cleanTitle = v => Array.isArray(v) && STATES.includes(v[0]) && (v[0] !== 'ok' || WID.test(v[1]))
  ? { state: v[0], wid: v[0] === 'ok' ? v[1] : null, at: num(v[2]), title: str(v[3], 160), refs: list(v[4]).filter(h => HEX.test(h)).slice(0, LIMITS.refs) }
  : null
function cleanEpisodes (v) {
  const e = {}
  for (const [k, x] of Object.entries(isObj(v) && isObj(v.e) ? v.e : {}).slice(0, 3000)) if (/^\d{1,5}x\d{1,5}$/.test(k) && Array.isArray(x) && Number.isInteger(x[0]) && x[0] > 0) e[k] = [x[0], str(x[1], 160), x[2] ? 1 : 0]
  return { e, at: num(v?.at) }
}
function cleanText (v) {
  const s = list(v?.s).filter(x => isObj(x) && str(x.title, 80)).slice(0, 14).map(x => ({ title: str(x.title, 80), paras: list(x.paras).filter(p => typeof p === 'string' && p).slice(0, 200).map(p => p.slice(0, 2000)) }))
  return { s, at: num(v?.at) }
}

const newest = (map, max) => { while (map.size > max) map.delete(map.keys().next().value) } // the oldest put in goes first
const put = (map, k, v) => { map.delete(k); map.set(k, v) }

/** kv: mote.storage. -> the store, once load() is done. A write that fails is tried again with the next one. */
function makeStore (kv, { now = Date.now } = {}) {
  const s = { titles: new Map(), picks: new Map(), works: new Map(), people: new Map(), episodes: new Map(), guests: new Map(), texts: new Map(), pass: {} }
  const sizes = new Map()
  const dirty = new Set()
  let writing = null

  const shard = (k, id) => k + hash(id) % SHARDS[k]
  const part = (k, map, make) => { // k: 'w7' -> the entries of that shard
    const [, name] = /^([a-z]+)/.exec(k)
    return [...map].filter(([id]) => shard(name, id) === k).map(([id, v]) => make(v, id))
  }
  const VALUE = {
    ix: k => part(k, s.titles, (v, id) => [id, [v.state, v.wid, v.at, v.title, v.refs]]),
    w: k => part(k, s.works, v => v),
    p: k => part(k, s.people, v => v),
    pick: () => [...s.picks],
    ep: () => ({ shows: [...s.episodes], guests: [...s.guests] }),
    txt: () => [...s.texts],
    pass: () => s.pass
  }

  async function load () {
    const all = [...Object.entries(SHARDS).flatMap(([k, n]) => Array.from({ length: n }, (_, i) => k + i)), 'pick', 'ep', 'txt', 'pass']
    const got = {}
    for (const k of all) got[k] = await kv.get(k).catch(() => null)
    const pairs = v => list(v).filter(x => Array.isArray(x) && typeof x[0] === 'string')
    for (let i = 0; i < SHARDS.ix; i++) for (const [k, v] of pairs(got['ix' + i])) { const t = KEY.test(k) && cleanTitle(v); if (t) s.titles.set(k, t) }
    for (let i = 0; i < SHARDS.w; i++) for (const v of list(got['w' + i])) { const w = cleanWork(v); if (w) keep(w) }
    for (const p of [0, 1, 2, 3].flatMap(i => list(got['p' + i])).map(cleanPerson).filter(Boolean).sort((a, b) => a.seen - b.seen)) s.people.set(p.id, p)
    for (const [k, v] of pairs(got.pick)) if (KEY.test(k) && PICK.test(v)) s.picks.set(k, v)
    for (const [k, v] of pairs(got.ep?.shows).slice(-LIMITS.shows)) if (TVM.test(k)) s.episodes.set(k, cleanEpisodes(v))
    for (const x of list(got.ep?.guests).slice(-LIMITS.guests)) if (Array.isArray(x) && Number.isInteger(x[0])) s.guests.set(x[0], list(x[1]).map(castRow).filter(Boolean).slice(0, 40))
    for (const [k, v] of pairs(got.txt).slice(-LIMITS.texts)) if (WID.test(k)) s.texts.set(k, cleanText(v))
    s.pass = isObj(got.pass) ? got.pass : {}
    return s
  }
  function keep (w) { s.works.set(w.id, w); sizes.set(w.id, JSON.stringify(w).length) }

  function save (...keys) {
    for (const k of keys) dirty.add(k)
    writing ||= (async () => {
      while (dirty.size) {
        const k = dirty.values().next().value
        dirty.delete(k)
        try { await kv.set(k, VALUE[/^[a-z]+/.exec(k)[0]](k)) } catch { dirty.add(k); break }
      }
      writing = null
    })()
    return writing
  }

  // the titles opened longest ago go first, never one the user picked
  function evict () {
    let total = [...sizes.values()].reduce((a, b) => a + b, 0)
    if (total <= LIMITS.works) return []
    const picked = new Set([...s.picks.keys()].map(k => s.titles.get(k)?.wid))
    const gone = []
    for (const w of [...s.works.values()].filter(x => !picked.has(x.id)).sort((a, b) => a.seen - b.seen || a.at - b.at)) {
      if (total <= LIMITS.works) break
      total -= sizes.get(w.id)
      sizes.delete(w.id)
      s.works.delete(w.id)
      gone.push(shard('w', w.id))
    }
    return gone
  }

  return Object.assign(s, {
    load,
    flush: () => writing || Promise.resolve(),
    setTitle (key, t) {
      const c = cleanTitle([t.state, t.wid, t.at ?? now(), t.title, t.refs])
      if (!c || !KEY.test(key)) return null
      if (!s.titles.has(key) && s.titles.size >= LIMITS.titles) return c // looked up when it is opened, and not remembered
      s.titles.set(key, c)
      save(shard('ix', key))
      return c
    },
    dropTitle (key) { if (s.titles.delete(key)) save(shard('ix', key)) },
    setPick (key, v) { if (v == null) s.picks.delete(key); else if (KEY.test(key) && PICK.test(v)) s.picks.set(key, v); return save('pick') },
    setWork (w) {
      const c = cleanWork(w)
      if (!c) return null
      const t = trimWork(c)
      keep(t)
      save(shard('w', t.id), ...evict())
      return t
    },
    setPerson (p) {
      const c = cleanPerson(p)
      if (!c) return null
      put(s.people, c.id, c)
      const keys = [shard('p', c.id)]
      while (s.people.size > LIMITS.people) { const k = s.people.keys().next().value; s.people.delete(k); keys.push(shard('p', k)) }
      save(...keys)
      return c
    },
    setEpisodes (tm, episodes) {
      const e = {}
      for (const x of episodes) e[`${x.s}x${x.n}`] ||= [x.id, x.name, x.html ? 1 : 0]
      put(s.episodes, tm, cleanEpisodes({ e, at: now() }))
      newest(s.episodes, LIMITS.shows)
      save('ep')
    },
    setGuests (id, rows) { put(s.guests, id, rows); newest(s.guests, LIMITS.guests); save('ep') },
    setText (wid, sections) { put(s.texts, wid, cleanText({ s: sections, at: now() })); newest(s.texts, LIMITS.texts); save('txt') },
    setPass (v) { s.pass = v; return save('pass') }
  })
}

module.exports = { makeStore, trimWork, cleanWork, LIMITS, SHARDS }
