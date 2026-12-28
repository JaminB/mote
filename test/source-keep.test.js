import { describe, it, expect } from 'vitest'
import { createKeep, PAUSE, KEEP_MAX } from '../js/source-keep.js'

const MIN = 60000
const T0 = Date.parse('2026-12-28T12:00:00Z')
const busy = status => Object.assign(new Error('the site answered ' + status), { status })
function shared () {
  const m = new Map()
  const s = { m, t: T0, writes: 0, notes: { get: async k => m.has(k) ? JSON.parse(m.get(k)) : null, set: async (k, v) => { s.writes++; m.set(k, JSON.stringify(v)) } } }
  let tail = Promise.resolve()
  s.lock = (name, fn) => { const run = tail.then(fn); tail = run.catch(() => {}); return run } // one for all tabs
  s.tab = () => createKeep({ notes: s.notes, lock: s.lock, now: () => s.t })
  return s
}
const site = (...answers) => { const f = async since => { f.asked.push(since); const a = answers.shift(); if (a instanceof Error) throw a; return a }; f.asked = []; return f }
const rows = (...ids) => ({ items: ids.map(id => ({ id, title: 'Show ' + id })) })

describe('source-keep: a list its site is asked for rarely', () => {
  it('one answer serves every tab and every reload until it is old enough', async () => {
    const s = shared(); const ask = site(rows('1'), rows('2'))
    const a = s.tab()
    expect((await a.ask('k', 1800, ask)).items).toEqual([{ id: '1', title: 'Show 1' }])
    s.t += 29 * MIN
    expect((await a.ask('k', 1800, ask)).items[0].id).toBe('1')
    expect((await s.tab().ask('k', 1800, ask)).items[0].id).toBe('1')
    expect(ask.asked).toEqual([null])
    s.t += MIN
    expect((await s.tab().ask('k', 1800, ask)).items[0].id).toBe('2')
    expect(ask.asked).toEqual([null, T0]) // the second time only for what is new since
  })
  it('several tabs at once ask once', async () => {
    const s = shared(); const ask = site(rows('1'))
    const all = await Promise.all([1, 2, 3].map(() => s.tab().ask('k', 1800, ask)))
    expect(all.map(r => r.items[0].id)).toEqual(['1', '1', '1'])
    expect(ask.asked).toHaveLength(1)
  })
  it('without a lock the tab still asks once', async () => {
    const s = shared(); const ask = site(rows('1'))
    const k = createKeep({ notes: s.notes, now: () => s.t })
    await Promise.all([k.ask('k', 60, ask), k.ask('k', 60, ask)])
    expect(ask.asked).toHaveLength(1)
  })
  it('an answer of "nothing new" keeps the rows and counts as read', async () => {
    const s = shared(); const ask = site(rows('1'), { items: [], same: true })
    await s.tab().ask('k', 1800, ask)
    s.t += 31 * MIN
    expect(await s.tab().ask('k', 1800, ask)).toMatchObject({ items: [{ id: '1' }], at: s.t, until: s.t + 30 * MIN })
  })
  it.each([[busy(404), PAUSE.failed], [busy(200), PAUSE.failed], [Object.assign(new Error('redirected'), { code: 'host' }), PAUSE.failed], [busy(500), PAUSE.failed], [busy(429), PAUSE.busy], [busy(503), PAUSE.busy]])('%s: a longer pause, the old rows stay, nothing is tried again by itself', async (err, times) => {
    const s = shared(); const ask = site(rows('1'), err, rows('2'))
    await s.tab().ask('k', 1800, ask)
    s.t += 30 * MIN
    await expect(s.tab().ask('k', 1800, ask)).rejects.toBe(err)
    const r = await s.tab().read('k')
    expect(r).toMatchObject({ items: [{ id: '1' }], at: T0, err: err.message, until: s.t + times * 30 * MIN })
    expect(s.tab().wait(r, 1800)).toBe(r.until)
    s.t = r.until - 1
    expect((await s.tab().ask('k', 1800, ask)).items[0].id).toBe('1')
    expect(ask.asked).toHaveLength(2)
    s.t++
    expect(await s.tab().ask('k', 1800, ask)).toMatchObject({ items: [{ id: '2' }], err: null })
  })
  it('a site that never answered is asked again after five minutes, not after an hour', async () => {
    const s = shared(); const err = new Error('the bridge did not answer'); const ask = site(err, rows('1'))
    await expect(s.tab().ask('k', 1800, ask)).rejects.toBe(err)
    expect((await s.tab().read('k')).until).toBe(s.t + PAUSE.claim)
    s.t += PAUSE.claim
    expect((await s.tab().ask('k', 1800, ask)).items).toHaveLength(1)
  })
  it.each([429, 503])('a %d for the list also stops its .torrents', async status => {
    const s = shared(); const ask = site(rows('1'), busy(status), rows('1'))
    const say = (t, all) => (all ? 'pause until ' : 'failed until ') + t
    await s.tab().ask('k', 1800, ask)
    await s.tab().mayFetch('k', '1', 1800, say)
    s.t += 30 * MIN
    await expect(s.tab().ask('k', 1800, ask)).rejects.toThrow()
    await expect(s.tab().mayFetch('k', '1', 1800, say)).rejects.toThrow('pause until ' + (s.t + 120 * MIN))
    s.t += 120 * MIN
    await s.tab().mayFetch('k', '1', 1800, say)
  })
  it('keeps no file lists, and nothing too large', async () => {
    const s = shared()
    const files = { items: [{ id: '1', title: 'One', files: [{ path: 'a', size: 1 }] }] }
    expect((await s.tab().ask('k', 1800, site(files))).items).toEqual([{ id: '1', title: 'One' }])
    expect(s.m.get('k')).not.toContain('files')
    await expect(s.tab().ask('big', 1800, site({ items: [{ id: '1', title: 'x'.repeat(KEEP_MAX) }] }))).rejects.toThrow('too large')
    expect(await s.tab().read('big')).toMatchObject({ until: s.t + 60 * MIN, err: 'the answer is too large to keep' })
  })
  it('a tab closed while it asked holds the others back for a while only', async () => {
    const s = shared()
    s.tab().ask('k', 1800, () => new Promise(() => {}))
    await new Promise(resolve => setTimeout(resolve, 5))
    const other = createKeep({ notes: s.notes, now: () => s.t }) // the browser let go of the dead tab's lock
    const ask = site(rows('1'))
    expect((await other.ask('k', 1800, ask))?.items).toBe(undefined)
    expect(ask.asked).toHaveLength(0)
    s.t += PAUSE.claim
    expect((await other.ask('k', 1800, ask)).items).toHaveLength(1)
  })
  it('asks nothing when the pause cannot be written down', async () => {
    const ask = site(rows('1'))
    const k = createKeep({ notes: { get: async () => null, set: async () => { throw new Error('full') } }, now: () => T0 })
    await expect(k.ask('k', 1800, ask)).rejects.toThrow('full')
    expect(ask.asked).toHaveLength(0)
  })
  it('a clock set back does not lock the list for ever', async () => {
    const s = shared(); const ask = site(rows('1'), rows('2'))
    await s.tab().ask('k', 1800, ask)
    s.t -= 24 * 60 * MIN
    expect((await s.tab().ask('k', 1800, ask)).items[0].id).toBe('2')
    expect(ask.asked).toEqual([null, null]) // not "since" a time still to come
  })
  it('an info-hash read from a .torrent stays with its row, also in the next answer', async () => {
    const s = shared(); const ask = site(rows('1', '2'), rows('3', '1'))
    await s.tab().ask('k', 1800, ask)
    await s.tab().learn('k', '1', 'a'.repeat(40))
    await s.tab().learn('k', '9', 'b'.repeat(40))
    s.t += 31 * MIN
    expect((await s.tab().ask('k', 1800, ask)).items.map(f => f.infoHash)).toEqual([undefined, 'a'.repeat(40)])
    await s.tab().learn('none', '1', 'a'.repeat(40))
    expect(await s.tab().read('none')).toBe(null)
  })
  it('a .torrent refused with "too many requests" rests the whole list; another failure only that one', async () => {
    const s = shared(); const ask = site(rows('1', '2'))
    const say = (t, all) => all ? 'pause' : 'not this one'
    await s.tab().ask('k', 1800, ask)
    await s.tab().missed('k', '1', 1800, busy(404))
    await expect(s.tab().mayFetch('k', '1', 1800, say)).rejects.toThrow('not this one')
    await s.tab().mayFetch('k', '2', 1800, say)
    await s.tab().missed('k', '2', 1800, busy(429))
    await expect(s.tab().mayFetch('k', '1', 1800, say)).rejects.toThrow('pause')
    s.t += 31 * MIN
    await s.tab().ask('k', 1800, ask)
    expect(ask.asked).toHaveLength(1)
    s.t += 90 * MIN
    await s.tab().mayFetch('k', '1', 1800, say)
    await s.tab().mayFetch('k', '2', 1800, say)
  })
})
