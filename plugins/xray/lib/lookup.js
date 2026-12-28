'use strict'
// Looking titles and people up: which requests, in which order, and what is kept. A lookup never makes a screen
// wait: it runs on its own, puts what it learns into the store and says so (changed).

const S = require('./sources.js')
const { buildRecord, pictureFiles, guestRows, namePid } = require('./merge.js')
const { parseArticle, aboutPerson } = require('./article.js')
const { choose, place, norm, hash, IMDB, QID } = require('./match.js')

const DAY = 24 * 60 * 60 * 1000
const STALE = 90 * DAY
const AGAIN = 30000 // a failed lookup is tried again when the screen is opened after this long

/** What a source's silence costs, in the words of the screen. */
const WITHOUT = {
  TVmaze: 'so characters and pictures are missing',
  Wikipedia: 'so there is nothing to read yet',
  Wikidata: 'so the crew and the facts are missing',
  'Wikimedia Commons': 'so some pictures are missing'
}

/** deps: { ask (sources.makeNet), store, settings() -> { pictures }, changed(), now } */
function makeLookup ({ ask, store, settings, changed, now = Date.now }) {
  const jobs = new Map() // key -> { fg, running, error, list, partial, done }
  const people = new Map() // pid -> { running, error, done }
  const extra = new Map() // other single requests: name -> { running, error, value }
  let waiting = 0 // lookups the user is waiting for
  const pictures = () => settings().pictures !== false

  const failed = err => err instanceof S.SourceError ? { source: err.source, why: err.why } : { source: 'Wikidata', why: 'failed' }

  /** The title kept for a subject -> { state, rec }, rec null when it is not in the store (any more). */
  function known (key) {
    const t = store.titles.get(key)
    return { t: t || null, rec: t && t.state === 'ok' ? store.works.get(t.wid) || null : null }
  }

  async function findShow (subject, opts) {
    const list = await S.searchShows(ask, subject.title, opts)
    // an id in a file name can be the episode's: it says something only when a show has it
    const byId = subject.imdb && list.find(c => c.imdb === subject.imdb)
    return byId ? { state: 'ok', hit: byId } : choose(list, subject)
  }

  async function findFilms (title, y, opts) {
    const list = await S.searchFilms(ask, title, opts)
    const could = c => norm(c.name) === norm(title) && (!y || (c.year && Math.abs(c.year - y) <= 1))
    return list.some(could) ? list : [...await S.namedFilms(ask, title, opts), ...list]
  }

  /** ids: { tt, tm }. -> { rec } or { none: true }; throws the SourceError when nothing at all can be shown. */
  async function fetchTitle (subject, ids, job) {
    const opts = { first: () => job.fg }
    const kind = subject.kind === 'extra' || subject.kind === 'unknown' ? null : subject.kind
    const errors = []
    job.waits = false // did a site ask for a pause? The library pass then comes back to this title
    const quiet = p => p.catch(err => { errors.push(failed(err)); if (err.why === 'busy' || err.why === 'limit') job.waits = true; return undefined })
    let { tt, tm } = ids
    let [wd, tv] = await Promise.all([tt ? quiet(S.title(ask, tt, opts)) : null, tm ? quiet(S.show(ask, tm, opts)) : null])
    const asShow = () => kind === 'show' || !!tm
    if (!tm && wd && wd.tm && kind !== 'film') { tm = wd.tm; tv = await quiet(S.show(ask, tm, opts)) }
    if (!tm && kind === 'show' && !ids.picked) {
      // an id in a file name can be the episode's; the show is then found by its name
      const r = await quiet(findShow({ ...subject, imdb: null }, opts))
      if (r && r.state === 'ok') {
        tm = r.hit.id
        tv = await quiet(S.show(ask, tm, opts))
        if (tv && tv.imdb && tv.imdb !== tt) { tt = tv.imdb; wd = await quiet(S.title(ask, tt, opts)) }
      }
    }
    if (!tt && tv && tv.imdb) { tt = tv.imdb; wd = await quiet(S.title(ask, tt, opts)) }
    if (!wd && !tv) {
      if (errors.length) throw new S.SourceError(errors[0].source, errors[0].why)
      return { none: true }
    }
    const base = { kind: asShow() ? 'show' : 'film', wd: wd || null, tv: tv || null, name: subject.title, year: subject.year, at: now() }
    const missing = () => [...new Set(errors.map(e => e.source))]
    const finish = more => {
      const rec = buildRecord({ ...base, ...more, miss: missing() })
      rec.tt = tt || null
      if (!pictures()) rec.np = 1
      return rec
    }
    if (base.tv) store.setEpisodes(tm, base.tv.episodes)
    job.partial = finish({ art: null, imgs: null })
    if (job.fg) changed()
    const files = pictures() ? pictureFiles(base.wd, base.tv) : []
    const [text, imgs] = await Promise.all([
      base.wd && base.wd.wp ? quiet(S.article(ask, base.wd.wp, opts)) : '',
      files.length ? quiet(S.images(ask, files, opts)) : null
    ])
    const art = text ? parseArticle(text) : null
    const rec = finish({ art, imgs })
    if (art && job.fg) store.setText(rec.id, art.sections)
    return { rec }
  }

  async function run (asked, job) {
    let subject = asked
    let { key } = subject
    const old = known(key)
    let pick = store.picks.get(key)
    let ids
    if (pick) ids = { [pick.slice(0, 2)]: pick, picked: true }
    else if (subject.imdb) ids = { tt: subject.imdb }
    else {
      const opts = { first: () => job.fg }
      const got = subject.kind === 'show' ? await findShow(subject, opts) : choose(await findFilms(subject.title, subject.year, opts), subject)
      if (subject.kind === 'show' && subject.year && key.split('|').length === 2 && (got.many || got.state === 'ask')) {
        // the name alone is no answer: it is kept as a question, and this year's show under a key of its own
        store.setTitle(key, { state: 'ask', wid: null, title: subject.title, refs: [] })
        subject = place(store, subject)
        key = subject.key
        jobs.set(key, job)
        pick = store.picks.get(key)
      }
      const usual = got.state === 'ask' && usualPick(key, subject, got.list)
      if (usual) { got.state = 'ok'; got.hit = usual }
      if (got.state !== 'ok') {
        job.list = got.list || []
        return remember(subject, { state: got.state, wid: null })
      }
      ids = subject.kind === 'show' ? { tm: got.hit.id, tt: got.hit.imdb } : { tt: got.hit.id }
    }
    const r = await fetchTitle(subject, ids, job)
    if ((store.picks.get(key) || null) !== (pick || null)) return // chosen otherwise meanwhile
    if (r.none) return remember(subject, { state: 'none', wid: null })
    // what is kept and whole is not replaced by something with gaps
    const before = store.works.get(r.rec.id)
    if (before && !before.miss.length && r.rec.miss.length) { remember(subject, { state: 'ok', wid: before.id }); return }
    r.rec.seen = Math.max(before ? before.seen : 0, job.fg ? now() : 0)
    const kept = store.setWork(r.rec)
    remember(subject, { state: 'ok', wid: kept.id })
    if (old.t && old.t.wid && old.t.wid !== kept.id) dropLoose(old.t.wid)
  }
  // what the user chose for this name in another year, where it can be this one
  function usualPick (key, { year }, list) {
    const [k, name, own] = key.split('|')
    const id = k === 's' && own && store.picks.get(k + '|' + name)
    return id && list.find(c => (c.id === id || c.imdb === id) && (!c.year || c.year <= year + 1))
  }
  // a record no title leads to any more
  function dropLoose (wid) {
    if (![...store.titles.values()].some(t => t.wid === wid)) store.dropWork(wid)
  }
  function remember (subject, t) {
    const was = store.titles.get(subject.key)
    const refs = [...new Set([subject.h, ...(was ? was.refs : [])].filter(Boolean))].slice(0, 2)
    return store.setTitle(subject.key, { by: subject.imdb, ...t, title: subject.title, refs })
  }

  /** Start (or join) the lookup of a title. -> a promise that is done when it is over; it never rejects. */
  function start (subject, { fg = true } = {}) {
    let job = jobs.get(subject.key)
    if (job && job.running) { if (fg && !job.fg) { job.fg = true; waiting++ } return job.running }
    job = { fg, error: null, list: null, partial: null, done: 0, running: null, by: subject.imdb }
    jobs.set(subject.key, job)
    if (jobs.size > 200) for (const [k, j] of jobs) if (!j.running && k !== subject.key) { jobs.delete(k); break }
    if (fg) waiting++
    job.running = run(subject, job).catch(err => { job.error = failed(err) }).finally(() => {
      if (job.fg) waiting--
      job.running = null
      job.partial = null
      job.done = now()
      changed(subject.key)
    })
    return job.running
  }

  const cold = j => !j || (!j.running && now() - j.done > AGAIN)

  /** What a screen about this subject shows now; starts what is missing. -> { state, rec, loading, error, list } */
  function open (asked) {
    const subject = place(store, asked)
    const { t, rec } = known(subject.key)
    let job = jobs.get(subject.key)
    if (t && subject.h && !t.refs.includes(subject.h) && t.refs.length < 2) remember(subject, t)
    const picked = store.picks.has(subject.key)
    if ((subject.kind === 'extra' || subject.kind === 'unknown') && !picked) return { state: subject.kind, rec: null, loading: false, error: null, list: null }
    const wants = !t || t.state === 'err' || (t.state === 'ok' && !rec) || (t.state === 'ask' && !(job && job.list)) ||
      (t.state === 'none' && now() - t.at > 30 * DAY) ||
      (rec && (rec.miss.length > 0 || now() - rec.at > STALE || (rec.np && pictures())))
    // Mote's IMDb id is better than a name: it is asked for once where the name found nothing, or another film
    const byId = subject.imdb && t && !picked && t.by !== subject.imdb &&
      (t.state === 'none' || t.state === 'ask' || (subject.kind === 'film' && rec && rec.tt !== subject.imdb))
    if ((wants && cold(job)) || (byId && !(job && job.running) && (cold(job) || job.by !== subject.imdb))) { start(subject); job = jobs.get(subject.key) }
    if (rec && now() - rec.seen > DAY) store.setWork({ ...rec, seen: now() }) // once a day: what is opened is kept longest
    const shown = rec || (job && job.partial) || null
    return {
      state: shown ? 'ok' : t && t.state !== 'err' && t.state !== 'ok' ? t.state : 'new',
      rec: shown,
      loading: !!(job && job.running) && !rec,
      error: job && !job.running && !shown ? job.error : null,
      list: job ? job.list : null
    }
  }

  function again (asked) { const subject = place(store, asked); const j = jobs.get(subject.key); if (!j || !j.running) jobs.delete(subject.key); start(subject) }
  /** The name a year's key belongs to, or null. */
  const nameKey = key => { const p = key.split('|'); return p[0] === 's' && p.length > 2 ? p.slice(0, 2).join('|') : null }
  function unlearn (key) {
    const wid = store.titles.get(key)?.wid
    store.dropTitle(key)
    if (!jobs.get(key)?.running) jobs.delete(key)
    if (wid) dropLoose(wid)
  }
  function choosePick (asked, id) {
    const subject = place(store, asked)
    const name = nameKey(subject.key)
    // also for the other years of that name that would only ask again
    if (name && !store.picks.has(name)) { store.setPick(name, id); unlearn(name) }
    store.setPick(subject.key, id)
    unlearn(subject.key)
    restart(subject)
  }
  function auto (asked) {
    const subject = place(store, asked)
    for (const key of [subject.key, nameKey(subject.key)]) if (key) { store.setPick(key, null); unlearn(key) }
    restart(subject)
  }
  // a lookup under way was for the earlier choice: its end is ignored, and this one follows it
  function restart (subject) {
    const j = jobs.get(subject.key)
    if (j && j.running) j.running.then(() => { jobs.delete(subject.key); open(subject); changed(subject.key) })
    else { jobs.delete(subject.key); if (store.picks.has(subject.key) || subject.kind === 'film' || subject.kind === 'show') start(subject) }
  }

  /** One request a screen needs beside its record. -> { loading, error, value } */
  function once (name, make) {
    let x = extra.get(name)
    if (cold(x) && !(x && x.value !== undefined)) {
      x = { running: null, error: null, value: undefined, done: 0 }
      extra.set(name, x)
      if (extra.size > 60) extra.delete(extra.keys().next().value)
      waiting++
      x.running = make().then(v => { x.value = v }, err => { x.error = failed(err) }).finally(() => { waiting--; x.running = null; x.done = now(); changed() })
    }
    return { loading: !!x.running, error: x.error, value: x.value }
  }
  // for what goes into the store: asked for again when the store let go of it, or it is out of date
  function fill (name, make) {
    const x = extra.get(name)
    if (x && x.value !== undefined && cold(x)) extra.delete(name)
    once(name, async () => { await make(); return true })
  }
  const forget = name => { const x = extra.get(name); if (x && !x.running) extra.delete(name) }

  /** The episode of a show on the screen: -> { name, guests, tells, id } from what is known; asks for the rest, and the next one's guests behind it. */
  function episode (rec, s, n) {
    if (!rec.tm || s == null || n == null) return null
    const show = store.episodes.get(rec.tm)
    const e = show && show.e[`${s}x${n}`]
    const old = (at, soon) => now() - at > (soon ? DAY : STALE)
    // one that is new, or not there yet, may be there tomorrow
    if (!show || old(show.at, !e || e[3])) fill('ep ' + rec.tm, async () => { const tv = await S.show(ask, rec.tm); store.setEpisodes(rec.tm, tv ? tv.episodes : []) })
    if (!e) return null
    const next = show.e[`${s}x${n + 1}`] || show.e[`${s + 1}x1`]
    const load = x => {
      const have = store.guests.get(x[0])
      if (!have || old(have.at, !have.r.length || x[3])) fill('guests ' + x[0], async () => store.setGuests(x[0], guestRows(await S.guests(ask, x[0]), rec)))
    }
    load(e)
    if (next && store.guests.has(e[0])) load(next)
    return { id: e[0], name: e[1], tells: !!e[2], guests: store.guests.get(e[0])?.r || [] }
  }
  const summary = id => once('summary ' + id, () => S.episodeSummary(ask, id))

  /** The article's sections of a record. -> { loading, error, value: [{ title, paras }] } */
  function reading (rec) {
    const have = store.texts.get(rec.id)
    if (have && have.s.length) return { loading: false, error: null, value: have.s }
    return once('text ' + rec.id, async () => {
      const { sections } = parseArticle(await S.article(ask, rec.wp))
      store.setText(rec.id, sections)
      return sections
    })
  }

  const credits = files => once('credits ' + hash(files.join('|')), () => S.credits(ask, files))
  /** Titles of a name, for the user to choose from. kind null: films and shows. */
  const search = (kind, text) => once(`find ${kind} ${norm(text)}`, async () => {
    const opts = {}
    const [f, s] = await Promise.all([kind === 'show' ? [] : findFilms(text, null, opts), kind === 'film' ? [] : S.searchShows(ask, text, opts)])
    const rank = c => norm(c.name) === norm(text) ? 0 : 1
    return [...f.map(c => ({ ...c, imdb: c.id })), ...s].sort((a, b) => rank(a) - rank(b)).slice(0, 10)
  })

  /* ---- people ---- */

  /**
   * What Wikidata has about a person known only by name, or null. One of that name must be the only one, and nothing
   * known may speak against it: a stranger's life under the right name is worse than none.
   */
  async function identify (who, tv) {
    const ids = await S.findPeople(ask, who.name)
    if (ids.length !== 1) return null
    const p = { ...await S.person(ask, ids[0]), q: ids[0] }
    if (!p.known || norm(p.name) !== norm(who.name)) return null
    if (p.known.some(k => who.works.includes(k.id) || (k.imdb && who.works.includes(k.imdb)))) return p
    if (tv && tv.born) return p.born === tv.born ? p : null
    const [born, died] = [p.born, p.died].map(d => d ? +d.slice(0, 4) : null)
    if (!p.jobs.includes('actor') || !born || !who.years.length) return null
    return who.years.every(y => y > born && y - born < 100 && (!died || y <= died + 5)) ? p : null
  }

  /** who: { pid, name, works: [ids of the titles they are in here], years } */
  async function fetchPerson (who) {
    const { pid } = who
    let miss = 0
    let tv = null
    if (pid.startsWith('tm-')) tv = await S.tvPerson(ask, +pid.slice(3)).catch(() => { miss = 1; return null })
    const p = QID.test(pid) ? await S.person(ask, pid) : await identify(who, tv).catch(() => { miss = 1; return null })
    if (!p && !tv && miss) throw new S.SourceError('Wikidata', 'failed')
    const base = { id: pid, name: (p && p.name) || (tv && tv.name) || who.name, born: (p && p.born) || (tv && tv.born) || '', died: (p && p.died) || (tv && tv.died) || '', wp: (p && p.wp) || '', lead: '', img: (tv && tv.img) || '', jobs: p ? p.jobs : [], known: p && p.known.length ? p.known : tv ? tv.known : [], q: (p && p.q) || '', miss, at: now(), seen: now() }
    if (base.wp) {
      store.setPerson(base)
      changed()
      const w = await S.intro(ask, base.wp).catch(() => null)
      if (w) { base.lead = aboutPerson(w.lead); base.img = w.img || base.img } else base.miss = 1
    }
    store.setPerson(base)
  }
  /** -> { rec, loading, error } */
  function person (who) {
    const rec = store.people.get(who.pid) || null
    let job = people.get(who.pid)
    if ((!rec || rec.miss || now() - rec.at > STALE) && cold(job)) {
      job = { running: null, error: null, done: 0 }
      people.set(who.pid, job)
      waiting++
      job.running = fetchPerson(who).catch(err => { job.error = failed(err) }).finally(() => { waiting--; job.running = null; job.done = now(); changed() })
    }
    return { rec, loading: !!(job && job.running), error: job && !job.running ? job.error : null }
  }

  // "try again": the next drawing of the screen asks anew
  const retry = pid => { const j = people.get(pid); if (j && !j.running) people.delete(pid) }

  return { start, open, again, pick: choosePick, auto, episode, summary, reading, credits, search, person, retry, known, forget, busy: () => waiting > 0, job: key => jobs.get(key) }
}

module.exports = { makeLookup, WITHOUT, IMDB, namePid }
