import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MemStorage } from './storage.js'
import { MANIFEST } from '../js/db.js'
import { LATE_PREFIX, dropLate, readLate, writeLate } from '../js/late.js'

const H = n => n.toString(16).padStart(2, '0').repeat(20)
const files = [{ p: 'One/a.mkv', l: 9e8 }, { p: 'One/b.mkv', l: 9e8 }]
const lateKeys = () => [...localStorage.m.keys()].filter(k => k.startsWith(LATE_PREFIX))
// a page of its own on the same storage; `gone`: its lock is never granted any more, as in a page that is being closed
async function page () {
  vi.resetModules()
  const lib = await import('../js/library.js')
  const p = { lib, gone: false }
  lib.configure({ backend: null, lock: fn => p.gone ? new Promise(() => {}) : fn() })
  await lib.load()
  return p
}

describe('what a page that is going still has to save', () => {
  let a
  beforeEach(async () => {
    globalThis.localStorage = new MemStorage()
    a = await page()
    a.lib.upsert(H(1), { n: 'One', files }); a.lib.upsert(H(2), { n: 'Two', files })
    a.lib.setPref('fade', 4); a.lib.setPref('peek', 0); await a.lib.flush()
  })

  it('is there at the next start: a setting, a mark, a name, a title removed, a playlist', async () => {
    const { id } = await a.lib.createPlaylist('Kitchen', [])
    a.gone = true
    a.lib.setPref('fade', 0); a.lib.setPref('peek', null)
    a.lib.setWatched(H(1), 0, true)
    a.lib.setOverrides([{ h: H(1), i: 1 }], { type: 'movie', title: 'Another name' })
    a.lib.remove(H(2))
    a.lib.keepLate()
    const b = await page()
    expect(b.lib.pref('fade')).toBe(0); expect(b.lib.pref('peek')).toBeUndefined()
    expect(b.lib.get(H(1)).w[0]).toBeGreaterThan(0)
    expect(b.lib.get(H(1)).ov[1].title).toBe('Another name')
    expect(b.lib.has(H(2))).toBe(false)
    expect((await b.lib.snapshot()).lists.map(l => l.h)).toEqual([id])
    // saved by that start, and only then gone
    await b.lib.flush(); expect(lateKeys()).toEqual([])
    const c = await page()
    expect(c.lib.pref('fade')).toBe(0); expect(c.lib.has(H(2))).toBe(false); expect(c.lib.get(H(1)).ov[1].title).toBe('Another name')
  })

  it('never touches the library\'s own keys, and is written only when something waits', async () => {
    const put = vi.spyOn(localStorage, 'setItem')
    a.lib.keepLate(); expect(put).not.toHaveBeenCalled()
    a.gone = true; a.lib.setWatched(H(1), 0, true); a.lib.keepLate()
    expect(put.mock.calls.map(c => c[0])).toEqual(lateKeys())
    expect(lateKeys()).toHaveLength(1)
  })

  it('asks for no lock: a page that is closed could keep it', async () => {
    const { lib } = a; const asked = vi.fn(fn => fn())
    lib.configure({ lock: asked }); await lib.load(); asked.mockClear()
    lib.setPref('fade', 0); lib.setWatched(H(1), 0, true); lib.keepLate()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(asked).not.toHaveBeenCalled(); expect(lateKeys()).toHaveLength(1)
    await lib.flush(); expect(lateKeys()).toEqual([])
  })

  it('goes away when the page stays and saves after all', async () => {
    a.lib.setPref('fade', 0); a.lib.keepLate(); const done = a.lib.flush()
    expect(lateKeys()).toHaveLength(1)
    await done; expect(lateKeys()).toEqual([])
    expect((await page()).lib.pref('fade')).toBe(0)
  })

  it('keeps what changed while the page saved', async () => {
    a.lib.setWatched(H(1), 0, true); a.lib.keepLate(); const done = a.lib.flush()
    a.lib.setPref('fade', 0); await done
    expect((await page()).lib.pref('fade')).toBe(0)
  })

  it('gives way to what another page changed later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 1000)
    const b = await page()
    a.gone = true; a.lib.setOverrides([{ h: H(1), i: 0 }], { type: 'movie', title: 'Earlier' }); a.lib.keepLate()
    vi.setSystemTime(Date.now() + 1000)
    b.lib.setOverrides([{ h: H(1), i: 0 }], { type: 'movie', title: 'Later' }); await b.lib.flush()
    vi.useRealTimers()
    expect((await page()).lib.get(H(1)).ov[0].title).toBe('Later')
  })

  it('does not take away a setting another page changed', async () => {
    const b = await page()
    a.lib.setPref('fade', 8); await a.lib.flush()
    b.lib.setPref('shuffle', 1); await b.lib.flush()
    const c = await page()
    expect([c.lib.pref('fade'), c.lib.pref('shuffle'), c.lib.pref('peek')]).toEqual([8, 1, 0])
  })

  it('is not taken over while the library is read only', async () => {
    a.gone = true; a.lib.setPref('fade', 0); a.lib.keepLate()
    const m = localStorage.getItem(MANIFEST); localStorage.setItem(MANIFEST, JSON.stringify({ ...JSON.parse(m), v: 99 }))
    await page(); expect(lateKeys()).toHaveLength(1)
    localStorage.setItem(MANIFEST, m)
    expect((await page()).lib.pref('fade')).toBe(0)
  })
})

describe('the note itself', () => {
  const s = () => new MemStorage(); const none = { prefs: {}, docs: {}, lists: {} }
  it('is not written for nothing, and holds the settings alone when there is no room for more', () => {
    const st = s()
    expect(writeLate(st, 'mote:late:a', none)).toBe(false)
    st.quota = 200
    expect(writeLate(st, 'mote:late:a', { ...none, prefs: { fade: 0 }, docs: { [H(1)]: { n: 'x'.repeat(500) } } })).toBe(true)
    expect(readLate(st)[0]).toMatchObject({ prefs: { fade: 0 }, docs: {} })
    st.quota = 0
    expect(writeLate(st, 'mote:late:b', { ...none, prefs: { fade: 0 } })).toBe(false)
  })
  it('is read oldest first; one that is damaged or newer is left alone', () => {
    const st = s()
    writeLate(st, 'mote:late:b', { ...none, prefs: { fade: 2 } }, 20); writeLate(st, 'mote:late:a', { ...none, prefs: { fade: 1 } }, 10)
    st.setItem('mote:late:c', '{'); st.setItem('mote:late:d', JSON.stringify({ v: 2, at: 1 })); st.setItem('mote:late:e', JSON.stringify({ v: 1, prefs: [] })); st.setItem('mote:late:f', 'null')
    expect(readLate(st).map(l => [l.key, l.prefs.fade])).toEqual([['mote:late:e', undefined], ['mote:late:a', 1], ['mote:late:b', 2]])
    expect(st.length).toBe(6)
  })
  it('stays when its page wrote it anew', () => {
    const st = s(); writeLate(st, 'mote:late:a', { ...none, prefs: { fade: 1 } }, 10)
    const [l] = readLate(st); writeLate(st, 'mote:late:a', { ...none, prefs: { fade: 2 } }, 20)
    dropLate(st, l); expect(st.length).toBe(1)
    dropLate(st, readLate(st)[0]); expect(st.length).toBe(0)
  })
})
