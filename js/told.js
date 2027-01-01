// What linked Motes ended, and whether a linked Mote heard of a change made here (bridge/API.md, "Ask me now"), for the owner:
// the card, the line on the devices page, the word after a switch. Pure: app.js fetches (GET /told) and draws.
//
// Names come from other Motes: they are read strictly, cleaned, and always drawn as text.
import { cleanName, cleanText } from './remotes.js'

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const get = (o, k) => plain(o) && Object.hasOwn(o, k) ? o[k] : undefined
const num = v => Number.isSafeInteger(v) && v >= 0 ? v : 0
const id = v => typeof v === 'string' && /^[0-9a-z]{1,16}$/.test(v) ? v : null
const named = v => cleanName(typeof v === 'string' ? cleanText(v.slice(0, 256), 256) : '') || TEXT.noName
const STATES = ['asking', 'told', 'later']
const MAX = { news: 48, told: 64 }

export const TEXT = {
  noName: 'A device without a name',
  here: 'this Mote',
  region: 'A change on another device',
  ok: 'ok',
  offHere: 'turn it off here too',
  told: name => `${name} was told.`,
  later: name => `${name} did not answer. It hears this when it is back.`
}

// short: in a line of several; whole: on a card, with what it means
const WORDS = {
  stream: { short: (n, here) => `${n} stopped ${here} from playing its files`, more: '' },
  fetch: { short: (n, here) => `${n} stopped downloads from ${here}`, more: '' },
  sync: { short: (n, here) => `${n} stopped keeping in step with ${here}`, more: 'Both libraries stay as they are.' },
  plugins: { short: n => `${n} no longer shows its plugins`, more: '' },
  sharing: { short: n => `${n} stopped sharing`, more: 'It can be used again when it shares again.' },
  link: { short: n => `${n} unlinked itself`, more: 'Your library stays as it is.' }
}

/** GET /told -> { name, news, told } (name: this Mote's own), or null for no such answer. */
export function checkTold (json) {
  const news = get(json, 'news'); const told = get(json, 'told')
  if (!Array.isArray(news) || !Array.isArray(told)) return null
  const one = x => {
    const what = get(x, 'what'); const n = get(x, 'n')
    if (!Number.isSafeInteger(n) || n < 0 || typeof what !== 'string' || !Object.hasOwn(WORDS, what)) return null
    return { n, what, pair: id(get(x, 'pair')), name: named(get(x, 'name')), at: num(get(x, 'at')), missed: get(x, 'missed') === true, here: get(x, 'here') === true }
  }
  const row = x => {
    const pair = id(get(x, 'pair')); const state = get(x, 'state')
    return pair && STATES.includes(state) ? { pair, name: named(get(x, 'name')), state, change: num(get(x, 'change')) } : null
  }
  return { name: cleanName(typeof get(json, 'name') === 'string' ? cleanText(get(json, 'name').slice(0, 256), 256) : ''), news: news.slice(0, MAX.news).map(one).filter(Boolean), told: told.slice(0, MAX.told).map(row).filter(Boolean) }
}

/**
 * What the events say of it (`_told`): { run, word, ask }. GET /told is read when `word` changed and `ask` is set: not of a
 * bridge that just started and has nothing to say. run: another one after each start of the bridge. word '': it has nothing of it.
 */
export function wordOf (v) {
  if (!plain(v)) return { run: '', word: '', ask: false }
  const run = typeof v.run === 'string' ? v.run.slice(0, 32) : ''
  return { run, word: `${run}:${num(v.rev)}:${num(v.news)}`, ask: !!(num(v.rev) || num(v.news)) }
}

// What can be turned off here in the same way: playing by any page, the other two only on this Mote's own computer. Plugins
// have one setting for all.
const CAN = { stream: () => true, fetch: own => own, sync: own => own }

/** The card for what a Mote ended while this one ran, the oldest first. null: none. */
export function cardOf (data, { own = false } = {}) {
  const all = (data?.news || []).filter(x => !x.missed)
  const x = all[0]
  if (!x) return null
  const w = WORDS[x.what]
  const off = x.here && x.pair && CAN[x.what]?.(own) ? { what: x.what, pair: x.pair } : null
  return { n: x.n, title: w.short(x.name, data.name || TEXT.here) + '.', text: w.more, off, count: all.length > 1 ? `1 of ${all.length}` : '' }
}

const inRow = list => list.length < 3 ? list.join(', and ') : list.slice(0, -1).join(', ') + ', and ' + list.at(-1)

/** The line for what ended while this Mote was off: all of it in one. null: nothing did. */
export function missedLine (data) {
  const all = (data?.news || []).filter(x => x.missed)
  if (!all.length) return null
  const me = data.name || TEXT.here
  return { ns: all.map(x => x.n), text: `While ${me} was off: ${inRow(all.map(x => WORDS[x.what].short(x.name, me)))}.` }
}

// A press that led to no change for anybody (the same switch twice) waits for no answer after this.
const PRESS = 30000
/** A press in this page, for the device `pair` (null: for all): what it changed is newer than what is known now. */
export const toldPress = (data, pair, now) => ({ pair, after: Math.max(0, ...(data?.told || []).map(x => x.change)), at: now })

/**
 * How the presses of this page went with the Motes that were to be told -> { texts, waits }: what to say now, and what is still
 * waited for. The first newer change a press finds is its own; one made in another tab is not waited for, so nothing is said of it.
 */
export function answersOf (data, waits, now) {
  const texts = []; const left = []; const rows = data?.told || []
  const own = new Set(waits.map(w => w.change))
  const all = waits.flatMap(w => {
    if (w.change) return [w]
    const found = rows.filter(x => x.change > w.after && (!w.pair || x.pair === w.pair) && !own.has(x.change))
    for (const x of found) own.add(x.change)
    return found.length ? found.map(x => ({ change: x.change })) : now - w.at < PRESS ? [w] : []
  })
  for (const w of all) {
    const x = w.change && rows.find(r => r.change === w.change)
    if (!w.change) left.push(w)
    else if (x?.state === 'asking') left.push(w)
    else if (x?.state === 'later') { if (!w.later) texts.push(TEXT.later(x.name)); left.push({ ...w, later: true }) } else if (x) texts.push(TEXT.told(x.name))
  }
  return { texts, waits: left }
}
