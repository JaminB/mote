'use strict'
// Finds free SOCKS5 proxies at a press. method.json says how; the bridge does every test (mote.proxy.test), and Mote's own dialog
// asks before one is used (mote.proxy.propose). Mote stops a plugin whose call takes 10 seconds, so the work runs beside the calls.

const m = require('./method.json')
const { parse, merge } = require('./lib/lists.js')
const { open, tidy, choose, dueCheck, dueRate, MIN } = require('./lib/book.js')
const { round, again, Stop } = require('./lib/round.js')
const page = require('./lib/page.js')

const none = () => ({ tried: 0, answered: 0, caught: 0, passed: 0, today: 0 })
const s = { book: null, run: null, word: '', counts: none(), lists: [], low: null }
const read = {} // id -> { at, list }
let loading = null
let work = Promise.resolve() // one thing at a time
let loop = null
let quiet = 0 // no tests by themselves before that

const refresh = () => mote.ui.refresh().catch(() => {})
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const load = () => (loading = loading || mote.storage.get('book').catch(() => null).then(raw => { s.book = open(raw, m, Date.now()) }))
const save = () => { tidy(s.book, m, Date.now()); return mote.storage.set('book', s.book).catch(() => {}) }

async function lists () {
  s.lists = []
  for (const src of m.sources) {
    const was = read[src.id]
    if (was && Date.now() - was.at < m.lists.everyMinutes * MIN) continue
    try {
      const r = await mote.net.fetch({ url: src.url, as: 'text' })
      const got = r.status === 200 ? parse(r.body, m.ports.from) : { list: [] }
      if (!got.list.length) throw new Error('nothing in it')
      read[src.id] = { at: Date.now(), gives: src.gives, ...got }
    } catch { s.lists.push(src.name) }
  }
  s.low = new Set(Object.values(read).filter(x => x.gives === 'candidates').flatMap(x => x.low)).size
  return merge(Object.fromEntries(Object.entries(read).map(([id, x]) => [id, x.list])), m.sources)
}

const contextOf = (run, count) => ({
  test: (step, list) => mote.proxy.test(step, list),
  wait,
  now: Date.now,
  alive: () => !run || !run.over,
  book: s.book,
  m,
  count,
  changed: async () => { await save(); await refresh() }
})

async function find (run, begun) {
  await begun
  const merged = await lists()
  if (run.over) throw new Stop('stopped')
  const { list, resting } = choose(s.book, m, merged, Date.now())
  s.counts.today = resting
  if (!list.length) return resting ? 'today' : 'no-lists'
  run.of = list.length
  await refresh()
  const passed = new Set()
  await round(contextOf(run, (step, is, what, at) => {
    if (step === 'greet') { run.at++; if (is === 'rests') s.counts.today++; else s.counts.tried++; if (is === 'ok') s.counts.answered++ }
    if (what === 'caught') s.counts.caught++
    if (what === 'pass') { passed.add(at.host); s.counts.passed = passed.size }
  }), list)
  return 'done'
}
const wordOf = err => err instanceof Stop ? err.word : ['unavailable', 'activation'].includes(err && err.code) ? err.code : 'failed'

function start () {
  const run = { at: 0, of: 0, over: false }
  // begun while the press still counts; the lists come after
  const begun = mote.proxy.test('greet', [])
  begun.catch(() => {})
  Object.assign(s, { run, word: '', counts: none() })
  work = work.then(() => find(run, begun)).catch(wordOf).then(word => {
    s.run = null
    s.word = word
    quiet = 0
    if (!['unavailable', 'activation'].includes(word)) keepOn()
    return refresh()
  })
}

/** From the first press on: those that passed are tried again when they are due. */
function keepOn () {
  if (loop) return
  const tick = () => {
    const now = Date.now()
    if (!s.run && now >= quiet && (dueCheck(s.book, m, now).length || dueRate(s.book, m, now).length)) {
      work = work.then(() => again(contextOf(null, () => {}))).catch(err => { quiet = Date.now() + m.again.minutes * MIN; if (wordOf(err) === 'held') s.word = 'held' }).then(refresh)
    }
    work.then(() => { loop = setTimeout(tick, MIN) })
  }
  loop = setTimeout(tick, MIN)
}

function use (host) {
  const p = s.book.found[host]
  if (!p) return
  // the user takes as long as he likes: never waited for in event()
  mote.proxy.propose({ host: p.host, port: p.port }).then(
    r => ({ set: 'set', failed: 'refused' })[r] || '',
    err => err && err.code === 'limit' ? 'open' : wordOf(err)
  ).then(word => { s.word = word; return refresh() })
}

exports.view = async function view ({ path }) {
  if (path === 'method') return page.method(m, s.low)
  await load()
  return page.main(s, m, Date.now())
}
exports.event = async function event ({ event, value }) {
  if (event === 'find' && !s.run) { if (s.book) start(); else await load() } else if (event === 'stop' && s.run) { s.run.over = true } else if (event === 'use' && s.book) use(String(value))
}
