'use strict'
// The library pass: every film and show in the library is looked up once, slowly, behind whatever the user does.
//
// Mote's library.query answers at most 100 items and has no pages, so the library is read in parts: by the day an
// item was added (`added:<day>..<day>`), halved while a part comes back full, and within one full day by size.
// A file list does not say whether a video is a film, an episode or an extra, and an episode with a title tag is
// listed under that tag, not under its show. Mote's own search knows, so each name is confirmed by asking for it as
// that kind (`kind:movie title:"…"`, `kind:show show:"…"`); a name it does not confirm is left for the panel, which is told.

const { filmKey, showKey, place, norm } = require('./match.js')

const DAY = 24 * 60 * 60 * 1000
const FULL = 100 // library.query's most
const LAST_DAY = 47481 // 2099-12-31: a clock may have been wrong
const TITLE_MS = 6000
const RETRY = 30 * DAY
const GAPS = 7 * DAY // a record a site was missing for is asked for again after this
const TRIES = 4 // of one title while a site asks for a pause
const HEX = /^[0-9a-f]{40}$/

const day = n => new Date(n * DAY).toISOString().slice(0, 10)

/** query(text) -> items of at most FULL. -> Map(hash -> day added); every film and show, however many. */
async function enumerate (query, from = 0, to = LAST_DAY) {
  const found = new Map()
  const take = async (text, split) => {
    const items = await query('kind:movie,show ' + text)
    for (const e of items) if (HEX.test(e.h)) found.set(e.h, Math.floor((e.added || 0) / DAY))
    if (items.length >= FULL) await split()
  }
  const days = (a, b) => take(`added:${day(a)}..${day(b)}`, async () => {
    if (a === b) return sizes(a, 0, 2 ** 50)
    const mid = (a + b) >> 1
    await days(a, mid)
    await days(mid + 1, b)
  })
  // an import or a restore can put hundreds of items on one day
  const sizes = (d, a, b) => take(`added:${day(d)} size:${a}b..${b}b`, async () => {
    if (a >= b) return
    const mid = Math.floor((a + b) / 2)
    await sizes(d, a, mid)
    await sizes(d, mid + 1, b)
  })
  await days(from, to)
  return found
}

const plain = s => String(s || '').replace(/["\s]+/g, ' ').trim().slice(0, 120)
/** The show a path names: what stands before S01E02 or 1x02, else the nearest folder that is no season. */
function showInPath (path) {
  const parts = String(path || '').slice(-1000).split('/')
  const file = parts.pop().replace(/^\s*\[[^\]]*\]\s*/, '').replace(/[._]+/g, ' ')
  const m = /^(.*?)[\s(-]*\b(?:s\d{1,3}\s*[ex]\d|\d{1,2}x\d{2}\b)/i.exec(file)
  const tidy = s => s.replace(/[._]+/g, ' ').replace(/[[(].*$/, '').replace(/\b(s\d{1,3}|season \d+|complete|(19|20)\d{2})\b.*$/i, '').replace(/[\s-]+$/, '').trim()
  if (m && tidy(m[1])) return tidy(m[1])
  const folder = parts.reverse().find(f => !/^(season|series|s)\s*\d+$/i.test(f.trim()) && tidy(f))
  return folder ? tidy(folder) : ''
}

/** The films and shows in one torrent. -> [{ kind, key, title, year, h }] */
async function titlesOf (detail, added, query) {
  const videos = (detail.fileList || []).filter(f => f && f.kind === 'video' && f.media && f.title)
  const largest = Math.max(0, ...videos.map(f => f.size || 0))
  const out = new Map()
  const asked = new Map()
  const has = async text => {
    if (!asked.has(text)) asked.set(text, (await query(`${text} added:${day(added)}`)).some(e => e.h === detail.h))
    return asked.get(text)
  }
  for (const f of videos.filter(v => (v.size || 0) >= largest * 0.4)) {
    const name = plain(f.title)
    if (norm(name) && await has(`kind:movie title:"${name}"${f.year ? ' year:' + f.year : ''}`)) {
      const key = filmKey(name, f.year)
      out.set(key, { kind: 'film', key, title: name, year: f.year || null, h: detail.h })
      continue
    }
    const guess = [name, plain(showInPath(f.path))].filter(n => norm(n))
    for (const show of guess) {
      if (!await has(`kind:show show:"${show}"`)) continue
      out.set(showKey(show), { kind: 'show', key: showKey(show), title: show, year: f.year || null, h: detail.h })
      break
    }
    if (out.size >= 60) break // a pack of films: the rest is looked up when it is opened
  }
  return [...out.values()].map(t => ({ ...t, imdb: null }))
}

/**
 * deps: { query, get, store, lookup, on() -> the setting, sleep(ms), now, moved() }.
 * begin() starts it, poke() says the library changed. One tab at a time does the pass: it leaves its mark in the store.
 */
function makePass ({ query, get, store, readPass, lookup, on, sleep, now = Date.now, moved = () => {}, me = Math.random().toString(36).slice(2) }) {
  let present = null // hash -> day added; null until it was read
  let whole = 0 // when all of it was read
  let running = null
  let wanted = false
  const todo = new Map()
  const tries = new Map() // title -> how often a site it needs asked for a pause
  const done = new Set()
  const local = async (fn, ...a) => { await sleep(40); return fn(...a) } // Mote stops a plugin that calls it too fast
  const ask = text => local(query, text)

  async function read () {
    const today = Math.floor(now() / DAY)
    if (present && now() - whole < 30 * 60000) {
      for (const [h, d] of await enumerate(ask, today - 1, LAST_DAY)) present.set(h, d)
      return
    }
    present = await enumerate(ask)
    whole = now()
    // titles whose files are gone; one the partition missed is asked for by itself
    for (const [key, t] of store.titles) {
      const refs = []
      for (const h of t.refs) if (present.has(h) || await local(get, h, {}).then(() => true, () => false)) refs.push(h)
      if (refs.length === t.refs.length && refs.length) { refs.forEach(h => present.has(h) || present.set(h, today)); continue }
      if (refs.length) store.setTitle(key, { ...t, refs })
      else if (!store.picks.has(key)) store.dropTitle(key)
    }
    for (const h of done) if (!present.has(h)) done.delete(h)
  }

  async function walk () {
    for (const [h, d] of [...present].sort((a, b) => b[1] - a[1])) {
      if (done.has(h)) continue
      let detail
      try { detail = await local(get, h, { files: true }) } catch { continue }
      if (!Array.isArray(detail.fileList) || !detail.fileList.length) continue // its files are not known yet
      for (const t of await titlesOf(detail, d, ask)) {
        const { key } = place(store, t)
        const was = store.titles.get(key)
        if (was && !was.refs.includes(h) && was.refs.length < 2) store.setTitle(key, { ...was, refs: [...was.refs, h] })
        // two shows of one name are told apart by the year
        if (due(t)) todo.set(t.kind === 'show' ? `${t.key}|${t.year || ''}` : t.key, t)
      }
      done.add(h)
    }
  }
  const recordOf = t => { const x = store.titles.get(place(store, t).key); return x && x.state === 'ok' ? store.works.get(x.wid) || null : null }
  function due (t) {
    const { key } = place(store, t)
    const was = store.titles.get(key)
    if (!was) return !store.full(key)
    if (was.state === 'none' || was.state === 'err') return now() - was.at > RETRY
    const rec = recordOf(t)
    return !!rec && rec.miss.length > 0 && now() - rec.at > GAPS
  }

  /** Is this tab the one that does the pass? Another one that said so in the last minute is. */
  async function mine () {
    const p = await readPass().catch(() => null)
    if (p && p.who && p.who !== me && now() - p.at < 60000 && p.at <= now()) return false
    if (p && p.who !== me) await store.reload() // what that tab found is not looked up again
    await store.setPass({ who: me, at: now() })
    return true
  }

  async function fetchAll () {
    let fails = 0
    let short = false // the last title went without a site that asked for a pause: the next ones wait for it only once
    while (todo.size && on()) {
      if (wanted) { wanted = false; await read(); await walk() }
      if (lookup.busy()) { await sleep(500); continue }
      if (!await mine()) { await sleep(60000); continue }
      const [key, t] = todo.entries().next().value
      if (tries.has(key) ? recordOf(t)?.miss.length === 0 : !due(t)) { todo.delete(key); tries.delete(key); continue } // opened meanwhile
      const began = now()
      await lookup.start(t, { fg: false })
      const job = lookup.job(t.key)
      if (job && job.error) {
        // no network is not an answer about this title: wait, longer each time, and ask again
        fails++
        if (fails % 3 === 0) { todo.delete(key); tries.delete(key); store.setTitle(place(store, t).key, { state: 'err', wid: null, title: t.title, refs: [t.h] }) }
        await sleep(Math.min(60, 5 * 2 ** Math.min(fails - 1, 4)) * 60000)
        continue
      }
      fails = 0
      if (job && job.waits) {
        // what the other sites said is kept and shown; the rest is asked for again, a few times
        const n = (tries.get(key) || 0) + 1
        moved()
        await sleep(Math.min(30, 5 * 2 ** (n - 1)) * 60000)
        if (n < (short ? 2 : TRIES)) { tries.set(key, n); continue }
        short = true
      } else short = false
      tries.delete(key)
      todo.delete(key)
      moved()
      await sleep(Math.max(0, TITLE_MS - (now() - began)))
    }
  }

  async function go () {
    do {
      wanted = false
      await read()
      moved()
      if (on()) { await walk(); moved() }
    } while (wanted)
    await fetchAll()
  }
  function begin () {
    if (running) { wanted = true; return running }
    running = go().catch(() => {}).finally(() => { running = null; moved(); if (wanted) begin() })
    return running
  }
  return { begin, left: () => on() ? todo.size : 0, has: h => !present || present.has(h) }
}

module.exports = { enumerate, showInPath, titlesOf, makePass, FULL }
