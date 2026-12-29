'use strict'
// The plugin's two screens. Every number in them comes from method.json (`m`), so what they say is what the code does.

const { ranked, offered, fresh, steady, score, share, MIN } = require('./book.js')

const BY = { answered: 'how often it answered', speed: 'how fast it is', delay: 'how soon it answers', age: 'how long it has been known here' }
const DOES = {
  greet: 'greet: does a SOCKS5 proxy without a login answer there?',
  check: 'check: does it lead to mote.watch and one.one.one.one, and are their certificates their own? A proxy that opens https connections is caught here.',
  rate: 'speed: how fast does a file of 256 KiB from mote.watch come through it, and is it that file?'
}
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`
const rate = kbit => kbit >= 1000 ? `${kbit / 1000} Mbit/s` : `${kbit} kbit/s`
const speed = kbit => kbit == null ? 'speed not measured yet' : kbit === 0 ? 'very slow' : `at least ${rate(kbit)}`
const ago = ms => {
  const min = Math.floor(ms / MIN)
  return min < 1 ? 'just now' : min < 60 ? `${plural(min, 'minute')} ago` : min < 48 * 60 ? `${plural(Math.floor(min / 60), 'hour')} ago` : `${Math.floor(min / 1440)} days ago`
}
const text = (t, more) => ({ type: 'text', text: t, ...more })
const dim = t => text(t, { tone: 'dim', size: 'small' })

/** Why nothing more is done now, or what came of a round. These are answers, not errors. One that names a time goes when that is over. */
function said (word, s, m, now) {
  if (s.until && s.until <= now) return ''
  const soon = `Try again in about ${plural(Math.ceil((s.until - now) / MIN), 'minute')}.`
  switch (word) {
    case 'done': return s.counts.passed ? `Done. ${plural(s.counts.passed, 'proxy', 'proxies')} passed.` : 'None found this time. That is usual: few of the listed addresses work. Press again to try others.'
    case 'silent': return `Nobody answered at all. That is more likely this computer’s connection than theirs, so nothing counts against them. ${soon}`
    case 'today': return `Every address on the lists was tried already. ${s.until && s.until - now <= 60 * MIN ? soon : 'The lists change through the day: try again later, or tomorrow.'}`
    case 'no-lists': return `The lists could not be read, so no address is known. One that answered is asked again after ${m.lists.everyMinutes} minutes at the earliest. ${soon}`
    case 'no-answer': return `None of the lists answered. That is more likely this computer’s connection than theirs. ${soon}`
    case 'limit': return 'The bridge is still busy with other tests. Try again in a moment.'
    case 'stopped': return 'Stopped.'
    case 'held': return 'No proxy can be tried now: torrents are stopped, wait for your choice of how they connect, or go through a VPN or a proxy. If Mote still asks for that choice, go on without for now, search here, then set the proxy you choose.'
    case 'not-now': return 'No proxy can be tried now: this computer has no connection, or Mote cannot tell which addresses are its own.'
    case 'unavailable': return 'This needs Mote’s bridge, one that can try proxies, and works only in a browser on the computer it runs on.'
    case 'activation': return 'Press the button once more.'
    case 'set': return 'Mote uses that proxy now. While it does, no others are tried.'
    case 'refused': return 'Mote does not use that proxy. Try another one.'
    case 'open': return 'Mote is asking something else already. Answer that first.'
    case 'failed': return 'The bridge did not answer. Try again in a moment.'
    default: return m && word ? String(word) : ''
  }
}

/** on: these are tried again by themselves, which begins with a press */
function row (p, m, now, on) {
  const good = p.tests.filter(Boolean).length
  const can = offered(p, m, now)
  const left = Math.max(1, Math.ceil((p.counted + m.offer.minutesApart * MIN - now) / MIN))
  const why = p.silent ? 'did not answer the last time' : p.misses ? 'did not pass the last time'
    : p.passes < m.offer.passes ? `passed ${p.passes === 1 ? 'once' : plural(p.passes, 'time')}; ${on ? `tried again in about ${plural(left, 'minute')}` : 'press find proxies to try it again'}`
      : p.kbit != null && p.kbit < m.offer.kbit ? 'too slow to be of use'
        : !fresh(p, m, now) ? 'press find proxies to try it again first' : null
  return {
    type: 'item',
    icon: 'link',
    title: `${p.host}:${p.port}`,
    subtitle: [`answered ${good} of ${plural(p.tests.length, 'test')}`, speed(p.kbit), `${p.ms} ms`, p.good ? `last passed ${ago(now - p.good)}` : 'not tried since the clock was set back'].join(' · '),
    meta: [can ? (steady(p, m) ? 'steady' : 'slow') : why].filter(Boolean),
    progress: Math.round(score(p, m, now) * 100) / 100,
    actions: can ? [{ type: 'button', label: 'use this', small: true, action: { event: 'use', value: p.host } }] : []
  }
}

/** s: { book, run: { at, of, waits } | null, word, until, on, counts: { tried, answered, caught, passed, today }, lists: names not read } */
function main (s, m, now) {
  const list = ranked(s.book, m, now)
  const c = s.counts
  const gives = m.sources.filter(x => x.gives === 'candidates').map(x => x.name).join(' and ')
  const kids = [
    { type: 'heading', level: 1, text: 'free proxies' },
    text(`A press reads the lists of ${gives} and has your bridge try up to ${m.round.size} of the addresses on them. Each of those strangers’ computers then sees your address. Nothing is sent before you press.`),
    text(`After that press, those that pass are tried again every ${m.again.minutes} minutes for as long as Mote stays open. Mote uses none of them until you choose one and agree.`),
    { type: 'row', children: s.run
      ? [text(s.run.of ? `Trying addresses: ${s.run.at} of ${s.run.of}.` : s.run.waits ? 'Waiting for the end of a test…' : 'Reading the lists…'), { type: 'button', label: 'stop', style: 'secondary', small: true, action: 'stop' }]
      : [{ type: 'button', label: 'find proxies', action: 'find' }] }
  ]
  if (s.run && s.run.of) kids.push({ type: 'meter', value: s.run.at / s.run.of, label: 'addresses tried' })
  if (said(s.word, s, m, now)) kids.push(text(said(s.word, s, m, now)))
  if (s.lists.length) kids.push(dim(`Not read this time: ${s.lists.join(', ')}.`))
  if (c.tried || c.today) {
    const n = list.filter(p => offered(p, m, now)).length
    kids.push({ type: 'chips', items: [`${c.tried} tried`, `${c.answered} answered`, `${c.caught} caught tampering`, `${c.passed} passed`, `${n} to choose from`, ...(c.today ? [`${c.today} tried already`] : [])] })
  }
  if (list.length) {
    kids.push({ type: 'list', title: 'passed', children: list.slice(0, 300).map(p => row(p, m, now, s.on)) })
    kids.push({ type: 'notice', text: 'Not caught tampering. A test cannot see whether the operator keeps a record or behaves otherwise later. Other ports were not tested.' })
  }
  kids.push({ type: 'link', label: 'how these are chosen', action: { route: 'method' } })
  return { type: 'stack', children: kids }
}

/** low: how many listed addresses were left out for their port, or null before the lists were read. */
function method (m, low = null) {
  const w = m.score.weights
  const sum = Object.values(w).reduce((a, b) => a + b, 0)
  const items = (title, all) => ({ type: 'stack', children: [{ type: 'heading', level: 2, text: title }, ...all.map(t => text('· ' + t, { size: 'small' }))] })
  const from = gives => m.sources.filter(x => x.gives === gives).map(x => x.name).join(', ')
  return { type: 'stack', children: [
    { type: 'back', label: 'free proxies', action: { route: '' } },
    { type: 'heading', level: 1, text: 'how these are chosen' },
    items('the lists', [`addresses come from: ${from('candidates')}`, `these only confirm them: ${from('confirms')}`, `each is read at most every ${m.lists.everyMinutes} minutes, whatever it answered, and only after a press`, `one that gave no answer at all may be asked again after ${plural(m.lists.silentMinutes, 'minute')}`]),
    items('one press', [`up to ${m.round.size} addresses: first those that passed before, then those on ${m.round.onLists} lists or more, then others at random`, ...m.steps.map(s => DOES[s] || s)]),
    items('what you can choose', [
      `it passed ${plural(m.offer.passes, 'time')}, at least ${m.offer.minutesApart} minutes apart, reaching ${plural(m.check.sites, 'site')} of 2 each time`,
      ...(m.steps.includes('rate') ? [`it carries at least ${rate(m.offer.kbit)}`] : []),
      `the last time was not more than ${m.offer.hours} hours ago`,
      `it is tried again every ${m.again.minutes} minutes, its speed every ${m.again.rateMinutes}`,
      `“steady”: it passed ${Math.round(m.steady.share * 100)} % of ${m.steady.tests} tests or more and carries at least ${rate(m.steady.kbit)}. Any other is “slow”`
    ]),
    items('the bar', [`its last ${m.score.tests} tests count`, ...Object.keys(w).map(k => `${Math.round(100 * w[k] / sum)} %: ${BY[k] || k}`)]),
    items('left out', [
      `every address with a port below ${m.ports.from}: Mote tries none there, because other services use those ports. ${low === null ? 'How many that are shows here once the lists were read.' : `On the lists read last: ${low}.`}`,
      `after ${plural(m.drop.misses, 'miss', 'misses')} in a row`,
      `for ${m.drop.restHours} hours: an address where no proxy answered`,
      `for ${m.drop.silentMinutes} minutes: every address, when nobody answered at all. That is more likely your connection, and nothing counts against a proxy then`,
      `for ${m.drop.caughtDays} days: one that was caught tampering`,
      `after ${m.drop.forgetDays} days without passing`
    ])
  ] }
}

module.exports = { main, method, said, share }
