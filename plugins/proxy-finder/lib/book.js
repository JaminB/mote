'use strict'
// What is known of each address, and what follows from it. Every number is method.json's (`m`); times are ms.

const MIN = 60000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const RESTS = 5000 // addresses remembered as tried
// after these nothing is known about the address
const NOTHING = ['rests', 'held', 'not-now', 'busy', 'greet-first']
const MISS = ['no-answer', 'not-socks5', 'needs-login', 'no-route']
// words that come only when somebody was there
const HEARD = ['ok', 'not-socks5', 'needs-login', 'no-route', 'unknown', 'short', 'swapped', 'changed']

const num = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)

/** The saved book, whatever became of it, with what is over left out. */
function open (raw, m, now) {
  const r = isObj(raw) ? raw : {}
  const b = { found: {}, rests: {}, caught: {}, heard: Math.min(num(r.heard), now) }
  for (const k of ['rests', 'caught']) for (const [host, until] of Object.entries(isObj(r[k]) ? r[k] : {})) if (num(until) > now) b[k][host] = until
  for (const [host, p] of Object.entries(isObj(r.found) ? r.found : {})) {
    if (!isObj(p) || !num(p.port) || b.caught[host]) continue
    b.found[host] = {
      host, port: p.port, tests: Array.isArray(p.tests) ? p.tests.slice(-m.score.tests).map(Boolean) : [], passes: num(p.passes), misses: num(p.misses),
      first: num(p.first), counted: num(p.counted), last: num(p.last), good: num(p.good), ms: num(p.ms), kbit: p.kbit == null ? null : num(p.kbit), rated: num(p.rated), silent: num(p.silent)
    }
  }
  tidy(b, m, now)
  return b
}
/** A clock that was set back leaves times ahead of now. They count as none: such a proxy is due at once, and offered once it passed again. */
function settle (b, now) {
  if (b.heard > now) b.heard = 0
  for (const p of Object.values(b.found)) {
    if (p.first > now) p.first = now
    for (const k of ['counted', 'last', 'good', 'rated', 'silent']) if (p[k] > now) p[k] = 0
  }
}
function tidy (b, m, now) {
  settle(b, now)
  for (const p of Object.values(b.found)) if (now - (p.good || p.first) > m.drop.forgetDays * DAY) delete b.found[p.host]
  for (const k of ['rests', 'caught']) for (const h of Object.keys(b[k])) if (b[k][h] <= now) delete b[k][h]
  const all = Object.keys(b.rests)
  for (const h of all.slice(0, Math.max(0, all.length - RESTS))) delete b.rests[h]
}

/** Before the results of one call are told one by one: did anybody in it answer? */
function heard (b, results, now) {
  const any = results.some(r => HEARD.includes(r.is))
  if (any) b.heard = now
  return any
}

/**
 * What the bridge said of one address in one step goes into the book. mute: nobody in that call answered, which is no word about any of
 * them: more likely it is this computer's connection. Only a proxy that was silent before, while others answered since, has a miss then.
 * -> 'pass' | 'on' (try the next step) | 'miss' | 'caught' | null: nothing learned
 */
function told (b, m, step, at, r, now, mute = false) {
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
  if (r.is === 'no-answer') {
    const none = mute && !(p && p.silent && b.heard > p.silent)
    if (p) p.silent = now
    if (none) { if (!p) b.rests[at.host] = now + m.drop.silentMinutes * MIN; return null }
  }
  if (!p) b.rests[at.host] = now + m.drop.restHours * HOUR // whatever it was, it is no proxy for this
  if (p && step === 'rate' && r.is === 'short') p.kbit = 0
  if (r.is !== 'ok' && !MISS.includes(r.is)) return null // ok: with fewer sites than the method wants
  if (p) {
    p.tests = [...p.tests, false].slice(-m.score.tests)
    if (++p.misses >= m.drop.misses) { delete b.found[at.host]; b.rests[at.host] = now + m.drop.restHours * HOUR }
  }
  return 'miss'
}
function passed (b, m, at, r, now) {
  const p = b.found[at.host] || (b.found[at.host] = { host: at.host, port: at.port, tests: [], passes: 0, misses: 0, first: now, counted: 0, last: 0, good: 0, ms: 0, kbit: null, rated: 0, silent: 0 })
  if (now - p.counted >= m.offer.minutesApart * MIN) { p.passes++; p.counted = now }
  p.tests = [...p.tests, true].slice(-m.score.tests)
  Object.assign(p, { misses: 0, silent: 0, last: now, good: now, ms: num(r.ms) })
  return 'pass'
}

const share = p => p.tests.length ? p.tests.filter(Boolean).length / p.tests.length : 0
const fresh = (p, m, now) => p.good <= now && now - p.good <= m.offer.hours * HOUR
const offered = (p, m, now) => p.passes >= m.offer.passes && p.misses === 0 && !p.silent && fresh(p, m, now) && (!m.steps.includes('rate') || num(p.kbit) >= m.offer.kbit)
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
const ranked = (b, m, now) => Object.values(b.found).sort((x, y) => offered(y, m, now) - offered(x, m, now) || score(y, m, now) - score(x, m, now))

/** Which addresses a round tries: those that passed before, those on enough lists, then the others at random. -> { list, resting: how many were tried a short while ago, until: when the first of those may be tried again } */
function choose (b, m, merged, now, random = Math.random) {
  const over = (k, a) => !(b[k][a.host] > now)
  const known = Object.values(b.found).map(p => ({ host: p.host, port: p.port }))
  const others = [...merged.values()].filter(a => a.candidate && over('caught', a) && !b.found[a.host])
  const ready = others.filter(a => over('rests', a)).map(a => ({ a, two: a.on >= m.round.onLists, at: random() })).sort((x, y) => y.two - x.two || x.at - y.at).map(x => ({ host: x.a.host, port: x.a.port }))
  const until = others.reduce((t, a) => over('rests', a) ? t : Math.min(t, b.rests[a.host]), Infinity)
  return { list: [...known, ...ready].slice(0, m.round.size), resting: others.length - ready.length, until }
}
/** Which of the found ones are due for another check, and which for their speed. */
// both after settle()
const dueCheck = (b, m, now) => Object.values(b.found).filter(p => now - p.last >= m.again.minutes * MIN)
const dueRate = (b, m, now) => Object.values(b.found).filter(p => p.misses === 0 && !p.silent && now - p.rated >= m.again.rateMinutes * MIN)

module.exports = { open, tidy, settle, heard, told, score, share, fresh, offered, steady, ranked, choose, dueCheck, dueRate, HEARD, MIN }
