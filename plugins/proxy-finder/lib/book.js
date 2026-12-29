'use strict'
// What is known of each address, and what follows from it. Every number is method.json's (`m`); times are ms.

const MIN = 60000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const KEPT = 20 // tests of one proxy that count
const RESTS = 5000 // addresses remembered as tried
// after these nothing is known about the address
const NOTHING = ['rests', 'held', 'not-now', 'busy', 'greet-first']
const MISS = ['no-answer', 'not-socks5', 'needs-login', 'no-route']

const num = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/** The saved book, whatever became of it, with what is over left out. */
function open (raw, m, now) {
  const b = { found: {}, rests: {}, caught: {} }
  const r = isObj(raw) ? raw : {}
  for (const k of ['rests', 'caught']) for (const [host, until] of Object.entries(isObj(r[k]) ? r[k] : {})) if (num(until) > now) b[k][host] = until
  for (const [host, p] of Object.entries(isObj(r.found) ? r.found : {})) {
    if (!isObj(p) || !num(p.port) || b.caught[host]) continue
    b.found[host] = {
      host, port: p.port, tests: Array.isArray(p.tests) ? p.tests.slice(-KEPT).map(Boolean) : [], passes: num(p.passes), misses: num(p.misses),
      first: num(p.first), counted: num(p.counted), last: num(p.last), good: num(p.good), ms: num(p.ms), kbit: p.kbit == null ? null : num(p.kbit), rated: num(p.rated)
    }
  }
  tidy(b, m, now)
  return b
}
function tidy (b, m, now) {
  for (const p of Object.values(b.found)) if (now - p.good > m.drop.forgetDays * DAY) delete b.found[p.host]
  for (const k of ['rests', 'caught']) for (const h of Object.keys(b[k])) if (b[k][h] <= now) delete b[k][h]
  const all = Object.keys(b.rests)
  for (const h of all.slice(0, Math.max(0, all.length - RESTS))) delete b.rests[h]
}

/** What the bridge said of one address in one step goes into the book. -> 'pass' | 'on' (try the next step) | 'miss' | 'caught' | null: nothing learned */
function told (b, m, step, at, r, now) {
  const p = b.found[at.host]
  if (r.is === 'swapped' || r.is === 'changed') {
    b.caught[at.host] = now + m.drop.caughtDays * DAY
    delete b.found[at.host]
    return 'caught'
  }
  if (r.is === 'rests') b.rests[at.host] = Math.max(num(b.rests[at.host]), now + num(r.again) * 1000)
  // asked, and so not due again at once, whatever came of it
  if (p && !['held', 'not-now', 'greet-first'].includes(r.is)) p[step === 'rate' ? 'rated' : 'last'] = now
  if (r.is === 'greet-first') return 'greet'
  if (NOTHING.includes(r.is)) return null
  if (r.is === 'ok') {
    if (step === 'greet') return 'on'
    if (step === 'rate') { if (p) p.kbit = num(r.kbit); return 'pass' }
    if (num(r.sites) >= m.check.sites) return passed(b, m, at, r, now)
  }
  if (!p) b.rests[at.host] = now + m.drop.restHours * HOUR // whatever it was, it is no proxy for this
  if (p && step === 'rate' && r.is === 'short') p.kbit = 0
  if (!MISS.includes(r.is)) return null
  if (p) {
    p.tests = [...p.tests, false].slice(-KEPT)
    if (++p.misses >= m.drop.misses) { delete b.found[at.host]; b.rests[at.host] = now + m.drop.restHours * HOUR }
  }
  return 'miss'
}
function passed (b, m, at, r, now) {
  const p = b.found[at.host] || (b.found[at.host] = { host: at.host, port: at.port, tests: [], passes: 0, misses: 0, first: now, counted: 0, last: 0, good: 0, ms: 0, kbit: null, rated: 0 })
  if (now - p.counted >= m.offer.minutesApart * MIN) { p.passes++; p.counted = now }
  p.tests = [...p.tests, true].slice(-KEPT)
  Object.assign(p, { misses: 0, last: now, good: now, ms: num(r.ms) })
  return 'pass'
}

const share = p => p.tests.length ? p.tests.filter(Boolean).length / p.tests.length : 0
const offered = (p, m) => p.passes >= m.offer.passes && p.misses === 0 && (!m.steps.includes('rate') || num(p.kbit) >= m.offer.kbit)
const steady = (p, m) => p.tests.length >= m.steady.tests && share(p) >= m.steady.share && num(p.kbit) >= m.steady.kbit
/** 0 to 1, by the weights of the method. */
function score (p, m, now) {
  const w = m.score.weights
  const full = m.score.full
  const part = v => Math.max(0, Math.min(1, v))
  const sum = w.answered + w.speed + w.delay + w.age
  return (w.answered * share(p) + w.speed * part(num(p.kbit) / full.kbit) + w.delay * part(1 - p.ms / full.ms) + w.age * part((now - p.first) / (full.days * DAY))) / sum
}
/** Those that passed: first what can be used, then by score. */
const ranked = (b, m, now) => Object.values(b.found).sort((x, y) => offered(y, m) - offered(x, m) || score(y, m, now) - score(x, m, now))

/** Which addresses a round tries: those that passed before, those on enough lists, then the others at random. -> { list, resting: how many were tried a short while ago } */
function choose (b, m, merged, now, random = Math.random) {
  const free = a => !b.caught[a.host]
  const known = Object.values(b.found).map(p => ({ host: p.host, port: p.port }))
  const others = [...merged.values()].filter(a => a.candidate && free(a) && !b.found[a.host])
  const ready = others.filter(a => !b.rests[a.host]).map(a => ({ a, two: a.on >= m.round.onLists, at: random() })).sort((x, y) => y.two - x.two || x.at - y.at).map(x => ({ host: x.a.host, port: x.a.port }))
  return { list: [...known, ...ready].slice(0, m.round.size), resting: others.length - ready.length }
}
/** Which of the found ones are due for another check, and which for their speed. */
const dueCheck = (b, m, now) => Object.values(b.found).filter(p => now - p.last >= m.again.minutes * MIN)
const dueRate = (b, m, now) => Object.values(b.found).filter(p => p.misses === 0 && now - p.rated >= m.again.rateMinutes * MIN)

module.exports = { open, tidy, told, score, share, offered, steady, ranked, choose, dueCheck, dueRate, MIN }
