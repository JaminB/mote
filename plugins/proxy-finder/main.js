'use strict'
// Finds free SOCKS5 proxies at a press. method.json says how; the bridge does every test (mote.proxy.test), and Mote's own dialog
// asks before one is used (mote.proxy.propose). Mote stops a plugin whose call takes 10 seconds, so the work runs beside the calls.

const m = require('./method.json')
const { parse, merge } = require('./lib/lists.js')
const { open, tidy, settle, choose, dueCheck, dueRate, HEARD, MIN } = require('./lib/book.js')
const { round, again, Stop } = require('./lib/round.js')
const page = require('./lib/page.js')

const none = () => ({ tried: 0, answered: 0, caught: 0, passed: 0, today: 0 })
// on: those that passed are being tried again by themselves; until: when another press is of use, 0: not known
const s = { book: null, run: null, word: '', counts: none(), lists: [], low: null, on: false, until: 0 }
const read = {} // id -> { at: the last attempt, ok, none: no answer at all came, list, low }, kept over a reload
const NOT_SENT = ['rests', 'held', 'not-now', 'not-allowed', 'busy']
let loading = null
let work = Promise.resolve() // one thing at a time
let loop = null
let quiet = 0 // no tests by themselves before that
let own = false // one of them is running

const refresh = () => mote.ui.refresh().catch(() => {})
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const load = () => (loading = loading || (async () => {
  for (const src of m.sources) {
    const raw = await mote.storage.get('list:' + src.id).catch(() => null)
    if (raw && Number.isFinite(raw.at) && raw.at <= Date.now()) read[src.id] = { at: raw.at, ok: raw.ok === true, none: raw.none === true, ...parse(String(raw.text || ''), m.ports.from) }
  }
  s.book = open(await mote.storage.get('book').catch(() => null), m, Date.now())
})())
const keep = id => {
  const x = read[id]
  const text = [...x.list.map(a => a.host + ':' + a.port), ...x.low].join('\n')
  return mote.storage.set('list:' + id, { at: x.at, ok: x.ok, none: x.none, text }).catch(() => {})
}
const save = () => { tidy(s.book, m, Date.now()); return mote.storage.set('book', s.book).catch(() => {}) }

/** When a list may be asked again. One that never answered was not read, so it need not wait as long. */
const nextRead = x => x.at + (x.none ? m.lists.silentMinutes : m.lists.everyMinutes) * MIN
/** Each list is read once in its time, whatever it answered: the attempt is written down before it is made. */
async function lists (run) {
  s.lists = []
  for (const src of m.sources) {
    if (run.over) throw new Stop('stopped')
    const was = read[src.id] && read[src.id].at <= Date.now() ? read[src.id] : null // ahead of now: the clock was set back
    if (was && Date.now() < nextRead(was)) { if (!was.ok) s.lists.push(src.name); continue }
    const x = read[src.id] = { list: [], low: [], ...read[src.id], at: Date.now(), ok: false, none: false }
    await keep(src.id)
    try {
      const r = await mote.net.fetch({ url: src.url, as: 'text' })
      const got = r.status === 200 ? parse(r.body, m.ports.from) : { list: [] }
      if (got.list.length) Object.assign(x, got, { ok: true })
    } catch (err) { x.none = ['failed', 'limit'].includes(err && err.code) } // any other word is about an answer, a redirect for example
    await keep(src.id)
    if (!x.ok) s.lists.push(src.name)
  }
  s.low = new Set(m.sources.filter(x => x.gives === 'candidates').flatMap(x => read[x.id].low)).size
  return merge(Object.fromEntries(Object.entries(read).map(([id, x]) => [id, x.list])), m.sources)
}

const contextOf = (run, count) => ({
  test: (step, list) => mote.proxy.test(step, list),
  wait,
  now: Date.now,
  alive: () => run ? !run.over : !s.run, // a press goes before a test of its own accord
  book: s.book,
  m,
  count,
  changed: async () => { await save(); await refresh() }
})

async function find (run, begun) {
  run.waits = false
  await begun
  const merged = await lists(run) // nothing is asked after a stop
  if (run.over) throw new Stop('stopped')
  const { list, resting, until } = choose(s.book, m, merged, Date.now())
  s.counts.today = resting
  if (!list.length) {
    s.until = resting ? until : Math.min(...m.sources.map(x => nextRead(read[x.id])))
    return resting ? 'today' : m.sources.every(x => read[x.id].none) ? 'no-answer' : 'no-lists'
  }
  run.of = list.length
  await refresh()
  const passed = new Set()
  let any = false
  await round(contextOf(run, (step, is, what, at) => {
    if (step === 'greet') { run.at++; if (is === 'rests') s.counts.today++; if (!NOT_SENT.includes(is)) s.counts.tried++; if (is === 'ok') s.counts.answered++ }
    if (HEARD.includes(is)) any = true
    if (what === 'caught') s.counts.caught++
    if (what === 'pass') { passed.add(at.host); s.counts.passed = passed.size }
  }), list)
  if (s.counts.tried && !any) { s.until = Date.now() + m.drop.silentMinutes * MIN; return 'silent' }
  if (!s.counts.tried && s.counts.today) return 'today'
  return 'done'
}
const wordOf = err => err instanceof Stop ? err.word : ['unavailable', 'activation', 'limit'].includes(err && err.code) ? err.code : 'failed'

function start () {
  const run = { at: 0, of: 0, over: false, waits: own }
  // begun while the press still counts; the lists come after
  const begun = mote.proxy.test('greet', [])
  begun.catch(() => {})
  Object.assign(s, { run, word: '', until: 0, counts: none() })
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
  s.on = true
  if (loop) return
  const tick = () => {
    const now = Date.now()
    settle(s.book, now)
    if (quiet > now + m.again.minutes * MIN) quiet = 0 // the clock was set back
    if (s.until) refresh() // the minutes on the page count down
    if (!s.run && now >= quiet && (dueCheck(s.book, m, now).length || dueRate(s.book, m, now).length)) {
      own = true
      work = work.then(() => again(contextOf(null, () => {}))).then(() => { if (['held', 'not-now'].includes(s.word)) s.word = '' }, err => {
        const word = wordOf(err)
        if (word === 'stopped') return // a press came: its round tries these too
        quiet = Date.now() + m.again.minutes * MIN
        if (word === 'held' && !s.run) s.word = word
        if (['unavailable', 'activation'].includes(word)) s.on = false // another bridge, for example: from the next press on
      }).then(() => { own = false; return refresh() })
    }
    work.then(() => { loop = s.on ? setTimeout(tick, MIN) : null })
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
  ).then(word => { s.word = word; s.until = 0; return refresh() })
}

exports.view = async function view ({ path }) {
  if (path === 'method') return page.method(m, s.low)
  await load()
  return page.main(s, m, Date.now())
}
exports.event = async function event ({ event, value }) {
  if (event === 'find' && !s.run) { if (s.book) start(); else await load() } else if (event === 'stop' && s.run) { s.run.over = true } else if (event === 'use' && s.book) use(String(value))
}
