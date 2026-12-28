'use strict'
// Cast and facts: who is in a film or show, who they play, where else you have them, and what is known about it.
// The manifest's two actions put a button under a playing video and on a film's or show's page; Mote then draws
// exports.view in a panel and sends its presses to exports.event. The "people" tab shows the same people by library.
//
// view and event never wait for the network: they start lookups (lib/lookup.js), return what is known, and
// mote.ui.refresh() has the screen drawn again when more has arrived.

const { subjectOf, place, hash, norm } = require('./lib/match.js')
const { makeQueue } = require('./lib/queue.js')
const { makeNet, imageFile } = require('./lib/sources.js')
const { makeStore } = require('./lib/store.js')
const { makeLookup } = require('./lib/lookup.js')
const { makePass } = require('./lib/pass.js')
const { pieces } = require('./lib/article.js')
const { indexPeople } = require('./lib/people.js')
const V = require('./lib/views.js')

const START_MS = 5000
const LIBRARY_MS = 30000
const PARAS = 6
const AGAIN_MS = 4000 // a request that failed is sent once more after this

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const store = makeStore(mote.storage)
let settings = { ahead: true, pictures: true }
const readSettings = async () => { settings = { ...settings, ...await mote.settings.get().catch(() => null) } }

const lookup = makeLookup({
  ask: makeNet({ fetch: req => mote.net.fetch(req), queue: makeQueue(), sleep, again: AGAIN_MS }),
  store,
  settings: () => settings,
  changed: () => { index = null; refresh() }
})
const pass = makePass({
  query: text => mote.library.query(text, { limit: 100 }),
  get: (h, o) => mote.library.get(h, o),
  readPass: () => mote.storage.get('pass'),
  store,
  lookup,
  on: () => settings.ahead !== false,
  sleep,
  // the tab's first page, while it is being looked at: a redraw that drew nothing means it was left
  moved: () => { index = null; if (page && !page.path && drawn) refresh(4000, () => { drawn = false }) }
})

// Mote starts a plugin when it is first used in a page load, so this is when the library pass can begin.
const ready = Promise.all([store.load(), readSettings()]).then(() => { setTimeout(() => { reading = false; pass.begin() }, START_MS) })
let reading = true
let libraryTimer = null
mote.on('library', () => { libraryTimer ||= setTimeout(() => { libraryTimer = null; pass.begin() }, LIBRARY_MS) })
mote.on('settings', async () => { await readSettings(); pass.begin(); refresh() })

let refreshing = null
let dueAt = 0
let drawn = false // was the tab drawn since the pass last asked for it?
/** Have the screen drawn again in ms; one that is due sooner takes the place of one that waits. */
function refresh (ms = 150, before = () => {}) {
  if (refreshing && dueAt <= Date.now() + ms) return
  clearTimeout(refreshing)
  dueAt = Date.now() + ms
  refreshing = setTimeout(() => { refreshing = null; before(); mote.ui.refresh().catch(() => {}) }, ms)
}

/* ---- the library as people ---- */

let index = null
function library () {
  if (index) return index
  const works = new Map() // record id -> { rec, h, key }
  let unmatched = 0
  for (const [key, t] of store.titles) {
    if (key.startsWith('x|')) continue
    const h = t.refs.find(pass.has)
    if (!h) continue
    if (t.state === 'ask' || t.state === 'none') unmatched++
    const rec = t.state === 'ok' && store.works.get(t.wid)
    if (rec && !works.has(rec.id)) works.set(rec.id, { rec, h, key })
  }
  const same = new Map([...store.people.values()].filter(p => p.q).map(p => [p.id, p.q])) // confirmed when the person was opened
  index = { works, unmatched, people: indexPeople([...works.values()], same) }
  return index
}
const moreOf = id => pid => {
  const p = library().people.find(pid)
  return p ? [...p.in.keys()].filter(x => x !== id).length : 0
}

/* ---- where the user is: one panel, one page of the tab ---- */

// { id, subject, stack: [screen], revealed: Set, back }; a screen is { s: 'title' | 'person' | 'read' | 'fix' | 'credits', ... }
let panel = null
let page = null
const fresh = (id, subject) => ({ id, subject, stack: [{ s: 'title', tab: 'cast', allCast: false }], revealed: new Set() })
const top = st => st.stack[st.stack.length - 1]

function panelState (arg) {
  const id = [arg.panel, arg.at, arg.h, arg.i, arg.opened].join(' ')
  const subject = place(store, { ...subjectOf(arg.media, arg), h: arg.h })
  // a panel opened again starts at its first screen
  if (!panel || panel.id !== id) panel = fresh(id, subject)
  panel.subject = subject
  return panel
}

/** The subject behind an address of the tab: t/<record id>, or t/k-<number> of a title without one. */
function subjectAt (part) {
  const lib = library()
  const key = part.startsWith('k-') ? [...store.titles.keys()].find(k => 'k-' + hash(k).toString(36) === part) : lib.works.get(part)?.key
  const t = key && store.titles.get(key)
  if (!t || key.startsWith('x|')) return null
  const year = +key.split('|')[2] || null
  return { kind: key.startsWith('m|') ? 'film' : 'show', key, title: t.title, year, imdb: null, season: null, episode: null, epTitle: '', h: t.refs.find(pass.has) || t.refs[0] }
}
function pageState (path) {
  if (page && page.path === path && (page.subject || !path.startsWith('t/'))) return page
  const came = page && page.path !== path ? page : null
  const subject = path.startsWith('t/') ? subjectAt(path.slice(2)) : null
  page = { ...fresh(path, subject), path, query: '' }
  // back to the person this title was opened from
  if (came && came.path.startsWith('p/') && came.name) page.back = V.back(came.name, { route: came.path })
  return page
}

/* ---- screens ---- */

function titleModel (st, tab) {
  const { subject } = st
  const o = lookup.open(subject)
  const { rec } = o
  const rows = rec ? [...rec.c, ...rec.w] : []
  const episode = rec && subject.season != null ? lookup.episode(rec, subject.season, subject.episode) : null
  return {
    subject,
    ...o,
    settling: o.loading,
    episode,
    rows: [...rows, ...((episode && episode.guests) || [])],
    pictures: settings.pictures !== false,
    open: pid => tab ? { route: 'p/' + pid } : { event: 'person', value: pid },
    more: moreOf(rec ? rec.id : null)
  }
}

let asked = '' // the person on the screen, as it was looked up
const jobWords = jobs => (jobs || []).slice(0, 2).join(', ')
/** ctx: { rec, rows } of the title the person was pressed on, or null in the tab. */
function personView (pid, ctx, backTo, tab) {
  const lib = library()
  const row = ctx && ctx.rows.find(r => r[0] === pid)
  const held = lib.people.find(pid)
  const name = (row && row[1]) || (held && held.name) || store.people.get(pid)?.name || ''
  if (!name) return tab ? V.goneScreen() : null
  const works = held ? [...held.in].map(([id, as]) => ({ ...lib.works.get(id), as })) : []
  // the title it was opened from comes first, also before the library was read
  const here = works.filter(w => !ctx || w.rec.id !== ctx.rec.id).sort((a, b) => (b.rec.y || 0) - (a.rec.y || 0))
  const roles = row && [...ctx.rows.filter(r => r[0] === pid)].map(r => Array.isArray(r[2]) ? r[2].join(', ') : r[2] ? 'as ' + r[2] : '').filter(Boolean)
  if (ctx) here.unshift({ rec: ctx.rec, h: ctx.h, as: [...new Set(roles || [])].join(' · ') })
  const all = here.map(w => w.rec)
  const who = { pid, name, works: all.flatMap(r => [r.id, r.tt, r.tm]).filter(Boolean), years: all.map(r => r.y).filter(Boolean) }
  asked = who.pid
  const p = lookup.person(who)
  const jobs = [...new Set(ctx ? ctx.rows.filter(r => r[0] === pid).flatMap(r => Array.isArray(r[2]) ? r[2] : [r[3] === 1 ? 'voice actor' : 'actor']) : (p.rec && p.rec.jobs) || [])]
  return V.personScreen({
    ...p,
    back: backTo,
    name,
    job: jobWords(jobs),
    img: (row && (Array.isArray(row[2]) ? row[3] : row[4])) || (held && held.img) || '',
    pictures: settings.pictures !== false,
    here: here.slice(0, 60).map(w => ({ title: w.rec.t, year: w.rec.y, as: w.as, thumb: w.h ? 'thumb:' + w.h : null, route: tab ? 't/' + w.rec.id : null })),
    known: ((p.rec && p.rec.known) || []).filter(k => !who.works.includes(k.id) && !(k.imdb && who.works.includes(k.imdb))).slice(0, 10)
      .map(k => ({ title: k.title, year: k.year, as: k.as ? 'as ' + k.as : k.job || '' }))
  })
}

const texts = new Map() // an author's name at Commons and an episode's summary are HTML: read once by Mote's own parser
const plain = html => { // null while it is being read
  if (!texts.has(html)) {
    texts.set(html, null)
    if (texts.size > 200) texts.delete(texts.keys().next().value)
    mote.parse.text(html).then(t => String(t).slice(0, 6000), () => '').then(t => { texts.set(html, t); refresh() })
  }
  return texts.get(html)
}

function readView (st, s, m) {
  const { rec } = m
  const name = rec.t
  const show = { name, shown: s.shown, revealed: st.revealed.has(s.what), title: '', paras: [], loading: false, error: null }
  if (s.what === 'episode') {
    const e = m.episode
    const got = e ? lookup.summary(e.id) : { loading: true }
    const words = got.value ? plain(got.value) : ''
    const paras = words ? pieces(words) : []
    return V.readScreen({ ...show, title: (e && e.name) || 'this episode', tells: true, loading: got.loading || words === null, error: got.error, paras, source: `TVmaze, "${name}", CC BY-SA 4.0 · tvmaze.com` })
  }
  const sec = rec.sec.find(x => x[0] === s.what)
  const got = lookup.reading(rec)
  const found = got.value && got.value.find(x => x.title === s.what)
  return V.readScreen({ ...show, title: s.what, tells: (!!sec && sec[1] === 'tells') || (!!found && found.kind === 'tells'), loading: got.loading, error: got.error, paras: found ? found.paras : [], source: V.article(rec.wp) })
}

function fixView (st, s, o, first) {
  const { subject } = st
  const kind = subject.kind === 'film' || subject.kind === 'show' ? subject.kind : null
  const got = s.asked ? lookup.search(kind, s.asked) : null
  return V.fixScreen({
    ...o,
    subject,
    back: first ? st.back : V.back('cast & facts', 'back'),
    list: got ? got.value : o.list,
    searching: got ? got.loading : false,
    error: got ? got.error : null,
    asked: s.asked || '',
    message: s.message || '',
    chosen: store.picks.has(subject.key)
  })
}

function screen (st, tab) {
  const s = top(st)
  const m = titleModel(st, tab)
  // nothing to show under this name: the question or the form is the first screen
  const unsure = !m.rec && ['ask', 'none', 'extra', 'unknown'].includes(m.state) && !m.loading && !m.error
  if (s.s === 'fix' || unsure) return fixView(st, s, m, st.stack.length === 1)
  if (m.rec && s.s === 'person') { const v = personView(s.pid, { ...m, h: st.subject.h }, V.back('cast & facts', 'back'), tab); if (v) return v }
  if (m.rec && s.s === 'read') return readView(st, s, m)
  if (m.rec && s.s === 'credits') {
    const seen = [...m.rows.filter(r => r[4] || Array.isArray(r[2])).map(r => [r[1], Array.isArray(r[2]) ? r[3] : r[4]])].filter(([, code], n, l) => code && l.findIndex(x => x[1] === code) === n)
    const files = seen.map(([, code]) => imageFile(code)).filter(Boolean)
    const got = files.length ? lookup.credits(files) : { value: [] }
    const value = (got.value || []).map(c => ({ ...c, author: c.author ? plain(c.author) : '' }))
    return V.creditsScreen({ people: seen, loading: got.loading || value.some(c => c.author === null), error: got.error, value: value.map(c => ({ ...c, author: (c.author || '').slice(0, 120) })) })
  }
  const f = st.stack[0]
  return V.titleScreen({ ...m, tab: f.tab, allCast: f.allCast, back: st.back, h: tab ? st.subject.h : null })
}

function homeView (st) {
  const lib = library()
  const rows = lib.people.all.map(p => ({ pid: p.pid, name: p.name, n: p.in.size, img: p.img }))
  const order = (a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)
  const want = norm(st.query)
  return V.homeScreen({
    titles: lib.works.size,
    left: pass.left(),
    reading,
    unmatched: lib.unmatched,
    most: rows.filter(p => p.n > 1).sort(order).slice(0, 24),
    found: want ? rows.filter(p => norm(p.name).includes(want)).sort(order).slice(0, 40) : null,
    query: st.query,
    ahead: settings.ahead !== false,
    pictures: settings.pictures !== false
  })
}

function tabView (path) {
  drawn = true
  const st = pageState(path)
  if (path === 'missing') {
    const rows = [...store.titles].filter(([k, t]) => !k.startsWith('x|') && (t.state === 'ask' || t.state === 'none') && t.refs.some(pass.has))
      .map(([k, t]) => ({ title: t.title, state: t.state, route: 't/k-' + hash(k).toString(36) })).sort((a, b) => a.title < b.title ? -1 : 1)
    return V.missingScreen({ rows })
  }
  if (path.startsWith('p/')) {
    const pid = path.slice(2)
    st.name = library().people.find(pid)?.name || store.people.get(pid)?.name || ''
    return personView(pid, null, V.back('people', { route: '' }), true)
  }
  if (path.startsWith('t/')) {
    if (!st.subject) return V.goneScreen()
    st.back ||= path.startsWith('t/k-') ? V.back('could not be matched', { route: 'missing' }) : V.back('people', { route: '' })
    return screen(st, true)
  }
  return homeView(st)
}

exports.view = async function view (arg) {
  await ready
  if (arg.tab) return tabView(String(arg.path || ''))
  return screen(panelState(arg), false)
}

/* ---- presses ---- */

function find (st, values) {
  const s = top(st)
  const text = String((values && values.title) || '').trim().slice(0, 160)
  const id = /\btt\d{6,10}\b/.exec(text)
  s.message = ''
  if (id) return pick(st, id[0])
  if (!norm(text)) { s.asked = ''; s.message = 'Enter a title or an IMDb id.'; return }
  s.asked = text
}
function pick (st, id) {
  if (!/^(tt\d{6,10}|tm\d{1,9})$/.test(id)) return
  lookup.pick(st.subject, id)
  st.stack = fresh('', null).stack
}

exports.event = async function event (arg) {
  await ready
  const tab = !!arg.tab
  const path = String(arg.path || '')
  const st = tab ? pageState(path) : panelState(arg)
  if (tab && !st.subject) {
    if (arg.event === 'find') st.query = String((arg.values && arg.values.q) || '').trim().slice(0, 80)
    if (arg.event === 'retry' && path.startsWith('p/')) lookup.retry(asked)
    return
  }
  const s = top(st)
  const go = next => { if (st.stack.length < 20) st.stack.push(next) }
  switch (arg.event) {
    case 'tab': st.stack[0].tab = arg.value === 'about' ? 'about' : 'cast'; break
    case 'allcast': st.stack[0].allCast = true; break
    case 'person': go({ s: 'person', pid: String(arg.value) }); break
    case 'read': {
      const rec = titleModel(st, tab).rec
      const what = arg.value === 'episode' ? 'episode' : rec && rec.sec[arg.value] && rec.sec[arg.value][0]
      if (what) go({ s: 'read', what, shown: PARAS })
      break
    }
    case 'reveal': st.revealed.add(s.what); break
    case 'more': s.shown = (s.shown || PARAS) + PARAS; break
    case 'fix': go({ s: 'fix' }); break
    case 'credits': go({ s: 'credits' }); break
    case 'find': find(st, arg.values); break
    case 'pick': pick(st, String(arg.value)); break
    case 'auto': lookup.auto(st.subject); st.stack = fresh('', null).stack; break
    case 'back': if (st.stack.length > 1) st.stack.pop(); break
    case 'retry': {
      const rec = lookup.known(st.subject.key).rec
      if (s.s === 'read' && rec) lookup.forget('text ' + rec.id)
      else if (s.s === 'person') lookup.retry(asked)
      else lookup.again(st.subject)
    }
  }
}
