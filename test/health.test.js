import { describe, it, expect } from 'vitest'
import {
  K, BANDS, bandOf, needFor, score, REASON_WORDS, bandWords, label, ageWords, glyph, sortByHealth,
  takesHealth, checkable, checkFacts, createHealthCache, createHealthQueue
} from '../js/health.js'

const H = n => String(n).padStart(40, '0').replace(/[^0-9a-f]/g, '0')
const KIB = 1024
const FILM = 4 * 1024 ** 3 / 7200 // 4 GiB over 2 h: about 583 KiB/s

describe('health: needFor', () => {
  it('a film or episode from its size and length, clamped', () => {
    expect(needFor({ kind: 'video', size: 4 * 1024 ** 3, dur: 7200 })).toBeCloseTo(FILM)
    expect(needFor({ kind: 'video', size: 4 * 1024 ** 3 })).toBeCloseTo(4 * 1024 ** 3 / K.NEED_VIDEO_SECS)
    expect(needFor({ kind: 'video', size: 1e9, episode: true })).toBeCloseTo(1e9 / K.NEED_EPISODE_SECS)
    expect(needFor({ kind: 'video', size: 1e6, dur: 7200 })).toBe(K.NEED_MIN)
    expect(needFor({ kind: 'video', size: 1e12, dur: 60 })).toBe(K.NEED_MAX)
  })
  it('audio from size and length, else a default; no size is the default', () => {
    expect(needFor({ kind: 'audio', size: 3e6, dur: 300 })).toBe(1e4)
    expect(needFor({ kind: 'audio', size: 3e6 })).toBe(K.NEED_AUDIO)
    expect(needFor({ kind: 'audio' })).toBe(K.NEED_AUDIO)
    expect(needFor({ kind: 'video' })).toBe(K.NEED_DEFAULT)
    expect(needFor()).toBe(K.NEED_DEFAULT)
    expect(needFor({ kind: 'video', size: -5 })).toBe(K.NEED_DEFAULT)
    expect(needFor({ kind: 'video', size: NaN })).toBe(K.NEED_DEFAULT)
  })
})

describe('health: bands', () => {
  it.each([[100, 'well'], [75, 'well'], [74, 'should'], [50, 'should'], [49, 'buffer'], [25, 'buffer'], [24, 'unlikely'], [1, 'unlikely'], [0, 'nobody']])('%i is %s', (s, b) => {
    expect(bandOf(s)).toBe(b)
  })
  it('the table is best first and ends at zero', () => {
    expect(BANDS.map(b => b[0])).toEqual([...BANDS.map(b => b[0])].sort((a, b) => b - a))
    expect(BANDS.at(-1)[0]).toBe(0)
  })
})

// The design's fifteen worked examples, recomputed. Where the formula as written differs from the design's
// row, the formula wins: row 5 has no 'busy' (3000 downloading is under 4 x 2500 seeding), row 12 also says 'few'
// (8.6 effective peers is under 10). Every score and band agrees with the design.
const own = (peak, secs, age) => ({ peak, peers: 10, secs, age })
const ROWS = [
  [1, { state: 'fresh', s: 140, l: 12, n: 3, dht: null }, {}, FILM, 97, 'well', []],
  [2, { state: 'fresh', s: 8, l: 2, n: 3, dht: null }, {}, FILM, 34, 'buffer', ['few']],
  [3, { state: 'fresh', s: 3, l: 0, n: 2, dht: null }, {}, 266 * KIB, 18, 'unlikely', ['few']],
  [4, { state: 'fresh', s: 0, l: 0, n: 3, dht: null }, {}, FILM, 0, 'nobody', ['nobody']],
  [5, { state: 'fresh', s: 2500, l: 3000, n: 4, dht: null }, { peak: 4 << 20 }, 6990 * KIB, 40, 'buffer', ['line', 'heavy']],
  [6, { state: 'fresh', s: 5, l: 0, n: 2, dht: null }, {}, 40 * KIB, 75, 'well', ['few']],
  [7, { state: 'fresh', s: 60, l: 5, n: 1, dht: null }, {}, FILM, 88, 'well', ['one']],
  [8, { state: 'fresh', s: 4, l: 1, n: 2, dht: null, own: own(1.9 * 1048576, 100, 86400) }, {}, FILM, 76, 'well', ['few', 'seen']],
  [9, { state: 'fresh', s: 300, l: 20, n: 2, dht: null, own: own(20 * KIB, 90, 7200) }, {}, FILM, 19, 'unlikely', ['stalled']],
  [11, { state: 'fresh', s: 15, l: 3, n: 2, dht: null, piece: 16 << 20 }, {}, 2427 * KIB, 16, 'unlikely', ['pieces']],
  [12, { state: 'fresh', s: 8, l: 2, n: 3, dht: null }, { incomingReached: true, tried: 1000, made: 500 }, FILM, 60, 'should', ['few']],
  [13, { state: 'fresh', s: 140, l: 12, n: 3, dht: null }, { limit: 500 * KIB }, FILM, 20, 'unlikely', ['limit']],
  [14, { state: 'fresh', s: 0, l: 0, n: 0, dht: 30 }, {}, FILM, 59, 'should', ['dhtonly']],
  [15, { state: 'fresh', s: 0, l: 40, n: 2, dht: null }, {}, FILM, 6, 'unlikely', ['noseeds', 'busy']]
]
describe('health: score, the worked examples', () => {
  it.each(ROWS)('example %i', (_, f, me, need, s, band, reasons) => {
    expect(score(f, me, need)).toEqual({ score: s, band, reasons })
  })
  it('example 10: a private torrent that never ran has no score', () => {
    expect(score({ state: 'private', n: 0, own: null }, {}, FILM)).toEqual({ score: null, state: 'private' })
    expect(score({ state: 'private', n: 0, own: own(1e6, 5, 10) }, {}, FILM)).toEqual({ score: null, state: 'private' }) // too short a run to trust
  })
})

describe('health: score, the other branches', () => {
  const base = { state: 'fresh', s: 140, l: 12, n: 3, dht: null }
  it('a private torrent this bridge has run is scored by what it measured', () => {
    const r = score({ state: 'private', n: 0, own: own(2 << 20, 60, 100) }, {}, FILM)
    expect(r.reasons).toEqual(['seen'])
    expect(r.score).toBeGreaterThan(80)
  })
  it('nothing known at all is unknown; pending and off carry no counts', () => {
    expect(score({ state: 'pending', n: 0, dht: null, own: null }, {}, FILM)).toEqual({ score: null, state: 'unknown' })
    expect(score({ state: 'off' }, null, FILM)).toEqual({ score: null, state: 'unknown' })
  })
  it('an old or short observation is ignored', () => {
    const swarm = score(base, {}, FILM).score
    expect(score({ ...base, own: own(1, 10, 100) }, {}, FILM).score).toBe(swarm) // under OBS_MIN_SECS
    expect(score({ ...base, own: own(1, 60, K.OBS_FRESH) }, {}, FILM).score).toBe(swarm) // a week old
  })
  it('measured reach replaces the default once enough was tried, and is bounded', () => {
    const f = { ...base, s: 6, l: 0, n: 2 }
    const none = score(f, { tried: 10, made: 0 }, FILM).score
    expect(score(f, { tried: 1000, made: 0 }, FILM).score).toBeLessThan(none) // clamped to REACH_MIN, not 0
    expect(score(f, { tried: 1000, made: 1000 }, FILM).score).toBeGreaterThan(none) // clamped to REACH_MAX
    expect(score(f, { incoming: true }, FILM).score).toBeGreaterThan(none)
  })
  it('big pieces cost a little, huge ones more; unconfirmed counts cost a lot', () => {
    const f = { ...base, s: 40, l: 10, n: 2 }
    const plain = score(f, {}, 3 << 20).score
    expect(score({ ...f, piece: 8 << 20 }, {}, 3 << 20).reasons).toContain('pieces')
    expect(score({ ...f, piece: 16 << 20 }, {}, 3 << 20).score).toBeLessThan(score({ ...f, piece: 8 << 20 }, {}, 3 << 20).score)
    expect(score({ ...f, piece: 8 << 20 }, {}, 3 << 20).score).toBeLessThan(plain)
    const u = score({ ...base, dht: 0 }, {}, FILM)
    expect(u.reasons).toEqual(['unconfirmed'])
    expect(u.score).toBeLessThan(97)
    expect(score({ ...base, dht: 0, s: 19 }, {}, FILM).reasons).not.toContain('unconfirmed')
  })
  it('a score never leaves 0..100', () => {
    for (const s of [0, 1, 1e3, 1e7]) for (const l of [0, 1e3, 1e7]) {
      const r = score({ state: 'fresh', s, l, n: 4, dht: null }, {}, FILM)
      expect(r.score).toBeGreaterThanOrEqual(0); expect(r.score).toBeLessThanOrEqual(100)
    }
  })
})

describe('health: words', () => {
  it('every reason the model can give has a sentence, and a number shown is the real one', () => {
    const all = new Set(ROWS.flatMap(r => r[6]).concat(['unconfirmed', 'pieces']))
    for (const code of all) expect(typeof REASON_WORDS[code], code).toBe('function')
    const ctx = { f: { s: 1, l: 5000, dht: 30, piece: 16 << 20, own: { peak: 20 * KIB } }, me: { limit: 500 * KIB, peak: 4 << 20 }, need: 6990 * KIB }
    for (const [code, fn] of Object.entries(REASON_WORDS)) expect(fn(ctx), code).toMatch(/^[A-Z].*\.$/)
    expect(REASON_WORDS.few({ f: { s: 1 } })).toContain('1 person has')
    expect(REASON_WORDS.few({ f: { s: 4 } })).toContain('4 people have')
    expect(REASON_WORDS.busy(ctx)).toContain('5,000')
    expect(REASON_WORDS.heavy(ctx)).toContain('6.8 MiB/s')
    expect(REASON_WORDS.line(ctx)).toContain('4.0 MiB/s')
    expect(REASON_WORDS.limit(ctx)).toContain('500 KiB/s')
    expect(REASON_WORDS.stalled(ctx)).toContain('20 KiB/s')
    expect(REASON_WORDS.pieces(ctx)).toContain('16 MiB')
    expect(REASON_WORDS.dhtonly(ctx)).toContain('30')
  })
  it('band words and the aria label', () => {
    expect(bandWords('well')).toBe('streams well')
    expect(bandWords('nobody')).toBe('nobody is sharing it')
    expect(bandWords('x')).toBe('')
    expect(label({ score: 82, band: 'well' })).toBe('stream health 82 of 100, streams well')
    expect(label({ score: null, state: 'unknown' })).toBe('stream health unknown')
    expect(label(null)).toBe('stream health unknown')
  })
  it('age in words', () => {
    expect(ageWords(0)).toBe('just now')
    expect(ageWords(59)).toBe('just now')
    expect(ageWords(120)).toBe('2 min ago')
    expect(ageWords(3 * 3600 + 5)).toBe('3 h ago')
    expect(ageWords(86400)).toBe('1 day ago')
    expect(ageWords(5 * 86400)).toBe('5 days ago')
    expect(ageWords(-1)).toBe('')
    expect(ageWords(undefined)).toBe('')
  })
})

describe('health: glyph and sort', () => {
  it.each([
    ['well', 4, 'text'], ['should', 3, 'text'], ['buffer', 2, 'warn'], ['unlikely', 1, 'bad'], ['nobody', 0, 'bad']
  ])('%s', (band, bars, tone) => {
    const s = BANDS.find(b => b[1] === band)[0]
    expect(glyph({ score: s, band })).toEqual({ bars, tone, title: bandWords(band), state: 'ok' })
  })
  it('stale, checking, private and unknown', () => {
    expect(glyph({ score: 80, band: 'well' }, { stale: true }).state).toBe('stale')
    expect(glyph(null, { checking: true })).toMatchObject({ bars: null, state: 'checking' })
    expect(glyph({ score: null, state: 'private' })).toMatchObject({ bars: null, state: 'private' })
    expect(glyph(null)).toEqual({ bars: null, tone: null, title: '', state: 'unknown' })
    expect(glyph({ score: null, state: 'unknown' }).state).toBe('unknown')
  })
  it('sorts best first, no score last, stable', () => {
    const items = [{ id: 'a', health: 50 }, { id: 'b' }, { id: 'c', health: 90 }, { id: 'd', health: 50 }, { id: 'e', health: null }, { id: 'f', health: 0 }]
    expect(sortByHealth(items).map(x => x.id)).toEqual(['c', 'a', 'd', 'f', 'b', 'e'])
    expect(items[0].id).toBe('a') // not in place
    expect(sortByHealth([{ k: 1 }, { k: 2 }], x => x.k).map(x => x.k)).toEqual([2, 1])
  })
})

describe('health: capability and what may be checked', () => {
  it('takes health when /bridge reports a health object, whatever the version', () => {
    expect(takesHealth({ version: '0.8.0', health: { on: true } })).toBe(true)
    expect(takesHealth({ version: '9.9.9' })).toBe(false)
    expect(takesHealth({ health: null })).toBe(false)
    expect(takesHealth({ health: true })).toBe(false)
    expect(takesHealth(null)).toBe(false)
    expect(takesHealth(undefined)).toBe(false)
  })
  const item = { hash: 'ab'.repeat(20), bridge: true, onDisk: false, trackers: [] }
  it('checkable', () => {
    expect(checkable(item)).toBe(true)
    expect(checkable({ ...item, trackers: undefined })).toBe(true)
  })
  it.each([
    ['in-page mode', { bridge: false }],
    ['a file complete on disk', { onDisk: true }],
    ['a result carrying its own trackers', { trackers: ['udp://tracker.invalid:1'] }],
    ['an uppercase hash', { hash: 'AB'.repeat(20) }],
    ['a short hash', { hash: 'ab'.repeat(19) }],
    ['no hash', { hash: undefined }]
  ])('not checkable: %s', (_, patch) => {
    expect(checkable({ ...item, ...patch })).toBe(false)
  })
  it('nothing is not checkable', () => { expect(checkable(null)).toBe(false) })
})

describe('health: checkFacts', () => {
  const h = 'cd'.repeat(20)
  const good = () => ({
    at: 1798100000,
    me: { reach: 0.21, tried: 2210, made: 464, incoming: false, peak: 11744051, limit: null },
    trackers: { asked: 5, answered: 4 },
    t: { [h]: { state: 'fresh', s: 140, l: 12, c: 5231, n: 4, age: 0, dht: null, piece: 4194304, own: { peak: 1992294, peers: 31, secs: 412, age: 86400 } } }
  })
  it('passes a well-formed answer through', () => {
    const r = checkFacts(good())
    expect(r.t[h]).toEqual({ state: 'fresh', s: 140, l: 12, c: 5231, n: 4, age: 0, dht: null, piece: 4194304, own: { peak: 1992294, peers: 31, secs: 412, age: 86400 } })
    expect(r.me).toEqual({ reach: 0.21, tried: 2210, made: 464, incoming: false, peak: 11744051, limit: null })
    expect(r.trackers).toEqual({ asked: 5, answered: 4 })
    expect(r.at).toBe(1798100000)
  })
  it.each([null, undefined, 5, 'x', [], { t: null }, { t: [] }, {}])('not an answer: %j', v => {
    expect(checkFacts(v)).toBeNull()
  })
  it('drops a key that is not 40 lowercase hex', () => {
    const j = good()
    j.t[h.toUpperCase()] = j.t[h]; j.t['cd'.repeat(19)] = j.t[h]; j.t['__proto__'] = j.t[h]; j.t['cd'.repeat(20) + '0'] = j.t[h]
    expect(Object.keys(checkFacts(j).t)).toEqual([h])
  })
  it.each([
    ['a state outside the list', { state: 'great' }],
    ['no state', { state: undefined }],
    ['a count over the cap', { s: 1e7 + 1 }],
    ['a negative count', { l: -1 }],
    ['a fractional count', { s: 1.5 }],
    ['a string count', { s: '140' }],
    ['NaN', { l: NaN }],
    ['Infinity', { s: Infinity }],
    ['a missing count on a fresh answer', { s: undefined }],
    ['no tracker count on a fresh answer', { n: undefined }]
  ])('drops a torrent with %s', (_, patch) => {
    const j = good(); Object.assign(j.t[h], patch)
    expect(checkFacts(j).t[h]).toBeUndefined()
  })
  it('a pending torrent needs no counts; bad optional parts are dropped, not repaired', () => {
    const j = good()
    j.t[h] = { state: 'pending', s: -4, dht: 'many', piece: 'big', own: { peak: 1, peers: 1, secs: 1e12, age: 1 } }
    const r = checkFacts(j).t[h]
    expect(r).toEqual({ state: 'pending', age: 0, dht: null, own: null })
  })
  it('a dht count over the cap is no count', () => {
    const j = good(); j.t[h].dht = 1e9
    expect(checkFacts(j).t[h].dht).toBeNull()
  })
  it('refuses a bad connection block field by field', () => {
    const j = good()
    j.me = { reach: 7, tried: 1e9, made: 5, incoming: 'yes', peak: -1, limit: 1e13 }
    expect(checkFacts(j).me).toEqual({ reach: null, tried: 0, made: 0, incoming: false, peak: 0, limit: null })
    j.me = { reach: 0.5, tried: 10, made: 20, incoming: true, peak: 1, limit: 512000 }
    expect(checkFacts(j).me).toEqual({ reach: 0.5, tried: 10, made: 0, incoming: true, peak: 1, limit: 512000 }) // made cannot exceed tried
    j.me = 'x'; j.trackers = { asked: 5, answered: -1 }; j.at = 'now'
    const r = checkFacts(j)
    expect(r).toMatchObject({ me: null, trackers: null, at: 0 })
  })
})

describe('health: cache', () => {
  const mk = (opts, t = { v: 0 }) => ({ t, c: createHealthCache({ now: () => t.v, ...opts }) })
  it('keeps an answer fresh, then stale, then forgets it', () => {
    const { t, c } = mk({ fresh: 10, stale: 100 })
    expect(c.set(H(1), { n: 1 })).toBe(true)
    expect(c.get(H(1))).toEqual({ facts: { n: 1 }, fresh: true })
    t.v = 10; expect(c.get(H(1)).fresh).toBe(true)
    t.v = 11; expect(c.get(H(1)).fresh).toBe(false)
    t.v = 100; expect(c.get(H(1))).not.toBeNull()
    t.v = 101; expect(c.get(H(1))).toBeNull()
    expect(c.size).toBe(0)
    expect(c.get(H(2))).toBeNull()
  })
  it('refuses a key that is not a hash and an empty answer', () => {
    const { c } = mk({})
    expect(c.set('nope', { n: 1 })).toBe(false)
    expect(c.set(H(1), null)).toBe(false)
    expect(c.size).toBe(0)
  })
  it('over the cap the least recently used goes first', () => {
    const { c } = mk({ max: 3 })
    for (const n of [1, 2, 3]) c.set(H(n), { n })
    c.get(H(1)) // 1 is used again: 2 is now the oldest
    c.set(H(4), { n: 4 })
    expect(c.size).toBe(3)
    expect(c.has(H(2))).toBe(false)
    expect([1, 3, 4].every(n => c.has(H(n)))).toBe(true)
    c.set(H(1), { n: 11 }) // a new answer for a held hash replaces it and does not grow the cache
    expect(c.size).toBe(3)
    expect(c.get(H(1)).facts.n).toBe(11)
  })
  it('uses the real clock when none is given', () => {
    const c = createHealthCache()
    c.set(H(1), { n: 1 })
    expect(c.get(H(1)).fresh).toBe(true)
  })
})

describe('health: queue', () => {
  // timers run by hand: advance(ms) fires what is due, in order
  function clock () {
    let now = 0; let id = 0; const q = new Map()
    return {
      set: (fn, ms) => { q.set(++id, { fn, at: now + ms }); return id },
      clear: i => q.delete(i),
      async advance (ms) {
        const end = now + ms
        for (;;) {
          const due = [...q].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
          if (!due) break
          q.delete(due[0]); now = due[1].at; due[1].fn()
          await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
        }
        now = end
      }
    }
  }
  const setup = (answer, opts = {}) => {
    const ck = clock(); const calls = []; const got = []
    const ask = async list => { calls.push(list); return answer(list, calls.length) }
    const q = createHealthQueue({ ask, got: (h, f) => got.push([h, f.state]), timers: ck, ...opts })
    return { ck, calls, got, q }
  }
  const fresh = list => Object.fromEntries(list.map(h => [h, { state: 'fresh' }]))

  it('batches what arrives within the wait into requests of at most 50, one at a time', async () => {
    let open = 0; let most = 0
    const { ck, calls, q } = setup(async list => { open++; most = Math.max(most, open); await Promise.resolve(); open--; return fresh(list) })
    for (let i = 1; i <= 120; i++) q.want(H(i))
    await ck.advance(149); expect(calls).toHaveLength(0)
    await ck.advance(1000)
    expect(calls.map(c => c.length)).toEqual([50, 50, 20])
    expect(most).toBe(1)
    expect(q.size).toBe(0)
  })
  it('a second request waits for the one in flight', async () => {
    let release
    const { ck, calls, q } = setup(list => new Promise(r => { release = () => r(fresh(list)) }))
    q.want(H(1)); await ck.advance(150)
    q.want(H(2)); await ck.advance(5000)
    expect(calls).toHaveLength(1) // H(2) waits
    release(); await ck.advance(0); await Promise.resolve()
    await ck.advance(150)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual([H(2)])
  })
  it('asks about a hash once however often it is wanted, and not hashes that are not hashes', async () => {
    const { ck, calls, q } = setup(fresh)
    expect(q.want(H(1))).toBe(true)
    expect(q.want(H(1))).toBe(false)
    expect(q.want('nope')).toBe(false)
    await ck.advance(1000)
    expect(calls).toEqual([[H(1)]])
    expect(q.want(H(1))).toBe(true) // answered: may be asked again later
  })
  it('a pending hash is asked again once, after the repoll, and then let go', async () => {
    const { ck, calls, got, q } = setup(list => Object.fromEntries(list.map(h => [h, { state: 'pending' }])))
    q.want(H(1))
    await ck.advance(150); expect(calls).toHaveLength(1)
    await ck.advance(1999); expect(calls).toHaveLength(1)
    await ck.advance(1); await ck.advance(200); expect(calls).toHaveLength(2)
    await ck.advance(60000); expect(calls).toHaveLength(2) // not a third time
    expect(got).toEqual([[H(1), 'pending'], [H(1), 'pending']])
    expect(q.size).toBe(0)
  })
  it('a pending hash that scrolled away during the repoll is not asked again', async () => {
    const { ck, calls, q } = setup(list => Object.fromEntries(list.map(h => [h, { state: 'pending' }])))
    q.want(H(1)); await ck.advance(150)
    q.drop(H(1)); await ck.advance(60000)
    expect(calls).toHaveLength(1)
  })
  it('an ask that rejects does not wedge the queue', async () => {
    const { ck, calls, got, q } = setup((list, n) => { if (n === 1) throw new Error('down'); return fresh(list) })
    q.want(H(1)); await ck.advance(150)
    expect(calls).toHaveLength(1)
    expect(q.size).toBe(0) // freed: the next sighting asks again
    q.want(H(2)); q.want(H(1)); await ck.advance(1000)
    expect(calls[1]).toEqual([H(2), H(1)])
    expect(got.map(g => g[0])).toEqual([H(2), H(1)])
  })
  it('hashes scrolled away before the gather are dropped', async () => {
    const { ck, calls, q } = setup(fresh)
    q.want(H(1)); q.want(H(2)); q.want(H(3))
    q.drop(H(2))
    await ck.advance(150)
    expect(calls).toEqual([[H(1), H(3)]])
    q.want(H(4)); q.drop(H(4)); await ck.advance(1000)
    expect(calls).toHaveLength(1) // nothing left to ask: no empty request
  })
  it('a hash the bridge left out of its answer is let go', async () => {
    const { ck, got, q } = setup(() => ({}))
    q.want(H(1)); await ck.advance(150)
    expect(got).toEqual([])
    expect(q.size).toBe(0)
  })
  it('works with the real timers, too', async () => {
    const got = []
    const q = createHealthQueue({ ask: async l => fresh(l), got: (h, f) => got.push(f.state), wait: 1 })
    q.want(H(1))
    await new Promise(r => setTimeout(r, 30))
    expect(got).toEqual(['fresh'])
  })
})
