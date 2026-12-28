import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MemStorage } from './storage.js'
import { b64uEncode, deflate } from '../js/codec.js'
import { MANIFEST } from '../js/db.js'
import { LIST_PREFIX } from '../js/playlist-store.js'
import { LATE_PREFIX, dropLate, readLate, withoutNotes, writeLate } from '../js/late.js'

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

/* ---- a storage with next to no room, and pages that live on beside each other ---- */
const used = () => [...localStorage.m].reduce((n, [, v]) => n + v.length, 0)
const noise = n => { let x = n * 7919 + 1; return Array.from({ length: 40 }, () => { x = (x * 48271) % 2147483647; return x.toString(36) }).join('') } // hardly gets smaller when packed
const songs = n => Array.from({ length: n }, (_, i) => ({ h: H(1), i, title: noise(i).slice(0, 60), artist: noise(i + 500).slice(0, 40) }))
const listKeys = () => [...localStorage.m.keys()].filter(k => k.startsWith(LIST_PREFIX))

describe('with next to no room', () => {
  let a
  beforeEach(async () => {
    globalThis.localStorage = new MemStorage()
    a = await page()
    for (let n = 1; n < 60; n++) a.lib.upsert(H(n), { n: noise(n), files })
    await a.lib.flush()
  })
  const edit = lib => { for (let n = 1; n <= 10; n++) lib.setOverrides([{ h: H(n), i: 0 }], { type: 'movie', title: noise(n + 100).slice(0, 180) }) }
  const title = lib => lib.get(H(10)).ov?.[0]?.title

  it('a note does not stand in the way of the save that makes it needless', async () => {
    edit(a.lib); a.gone = true; a.lib.keepLate(); const note = localStorage.getItem(lateKeys()[0]).length
    expect(note).toBeGreaterThan(3000)
    localStorage.quota = used() + 10000 // the segment is written anew before the old one goes: enough for it, but not beside the note
    const b = await page(); expect(await b.lib.flush()).toBe(true)
    expect(lateKeys()).toEqual([]); expect(title((await page()).lib)).toBe(title(a.lib))
  })

  it('nor does the page\'s own note, when the page stays', async () => {
    edit(a.lib); a.lib.keepLate(); expect(lateKeys()).toHaveLength(1)
    localStorage.quota = used() + 10000
    expect(await a.lib.flush()).toBe(true)
    expect(lateKeys()).toEqual([]); expect(title((await page()).lib)).toBe(title(a.lib))
  })

  it('is back in its place when the save fails even so', async () => {
    edit(a.lib); a.gone = true; a.lib.keepLate(); const [key] = lateKeys(); const text = localStorage.getItem(key)
    localStorage.quota = used() + 1500
    const b = await page(); expect(await b.lib.flush()).toBe(false)
    expect(localStorage.getItem(key)).toBe(text)
    localStorage.quota = Infinity
    expect(title((await page()).lib)).toBe(title(a.lib))
  })

  it('a playlist has the room of its note once the library is saved', async () => {
    await a.lib.createPlaylist('Kitchen', songs(80)); a.gone = true; a.lib.keepLate(); expect(listKeys()).toEqual([])
    localStorage.quota = used() + 17000 // with what a new list has to leave free: too little beside the note
    const b = await page(); expect(await b.lib.flush()).toBe(true)
    expect([listKeys().length, lateKeys()]).toEqual([1, []])
    expect((await (await page()).lib.snapshot()).lists.map(l => l.n)).toEqual(['Kitchen'])
  })

  it.each([50, 300, 1500])('but never while the library is not saved: %i characters free', async free => {
    edit(a.lib); a.lib.setPref('fade', 1); await a.lib.createPlaylist('Kitchen', songs(3)); a.lib.keepLate()
    localStorage.quota = used() + free
    expect(await a.lib.flush()).toBe(false) // and killed right here
    localStorage.quota = Infinity
    const { lib } = await page()
    expect([title(lib), lib.pref('fade')]).toEqual([title(a.lib), 1])
  })

  it('a list without room takes none by a note, neither from another tab nor from the page\'s small keys', async () => {
    localStorage.quota = used() + 20000
    const b = await page()
    await a.lib.createPlaylist('Kitchen', songs(80)); await a.lib.flush(); expect(listKeys()).toEqual([])
    const before = used(); expect(a.lib.keepLate()).toBe(true); expect(used()).toBe(before)
    edit(b.lib); expect(await b.lib.flush()).toBe(true)
  })

  it('a tab that stayed open takes over the note of a closed one when it is in the way', async () => {
    const b = await page(); const told = vi.fn(); b.lib.onChange(told)
    b.lib.setPref('fade', 2)
    edit(a.lib); a.lib.setPref('fade', 1); a.lib.setPref('peek', 0); a.gone = true; a.lib.keepLate()
    localStorage.quota = used() + 10000
    b.lib.upsert(H(20), { n: 'New name' }); told.mockClear()
    expect(await b.lib.flush()).toBe(true); expect(told).toHaveBeenCalled()
    expect(lateKeys()).toEqual([])
    const { lib } = await page()
    for (const l of [b.lib, lib]) expect([l.get(H(20)).n, title(l), l.pref('fade'), l.pref('peek')]).toEqual(['New name', title(a.lib), 2, 0])
  })

  it.each([13000, 16000])('a stored playlist does not make room while a note is there that can: %i characters free', async free => {
    await a.lib.createPlaylist('Kitchen', songs(80)); await a.lib.flush(); expect(listKeys()).toHaveLength(1)
    const b = await page()
    edit(a.lib); a.gone = true; a.lib.keepLate()
    localStorage.quota = used() + free
    b.lib.setWatched(H(30), 0, true); expect(await b.lib.flush()).toBe(true)
    localStorage.quota = Infinity
    const { lib } = await page()
    expect((await lib.snapshot()).lists?.map(l => l.n)).toEqual(['Kitchen'])
    expect([title(lib), !!lib.get(H(30)).w[0]]).toEqual([title(a.lib), true])
  })

  it('says when not all of it could be written down', async () => {
    expect(a.lib.keepLate()).toBe(true) // nothing waits
    localStorage.quota = used() + 300
    a.lib.setPref('fade', 1); expect(a.lib.keepLate()).toBe(true)
    edit(a.lib); expect(a.lib.keepLate()).toBe(false)
    localStorage.quota = 0
    expect(a.lib.keepLate()).toBe(false)
  })

  it('and in the old format, where it writes nothing down, whether a save waits', async () => {
    globalThis.localStorage = new MemStorage()
    localStorage.setItem('mote:library:v1', b64uEncode(await deflate(new TextEncoder().encode(JSON.stringify({ v: 2, items: [{ h: H(1), n: 'One', added: 1, opened: 1, files: [{ p: 'a.mkv', l: 9e8 }] }], cols: [] })))))
    localStorage.quota = used() + 20
    const { lib } = await page(); expect(lib.status().legacy).toBe(true)
    expect(lib.keepLate()).toBe(true)
    localStorage.quota = Infinity; lib.setPref('fade', 1); expect(lib.keepLate()).toBe(false); expect(lateKeys()).toEqual([])
    await lib.flush(); expect(lib.keepLate()).toBe(true)
  })
})

describe('a setting in a note, and pages that stayed', () => {
  let a, b
  beforeEach(async () => {
    globalThis.localStorage = new MemStorage()
    a = await page(); a.lib.setPref('fade', 4); await a.lib.flush(); b = await page()
  })
  it('gives way when another page changed it after that', async () => {
    a.gone = true; a.lib.setPref('fade', 1); a.lib.keepLate()
    b.lib.setPref('fade', 2); await b.lib.flush()
    expect((await page()).lib.pref('fade')).toBe(2)
  })
  it('also when that was between the change and the note', async () => {
    a.gone = true; a.lib.setPref('fade', 1)
    b.lib.setPref('fade', 2); await b.lib.flush()
    a.lib.keepLate()
    expect((await page()).lib.pref('fade')).toBe(2)
  })
  it('counts when only something else was saved meanwhile, and of two notes the later one', async () => {
    a.gone = true; a.lib.setPref('fade', 1); a.lib.keepLate()
    b.lib.setPref('shuffle', 1); await b.lib.flush()
    expect((await page()).lib.pref('fade')).toBe(1)
    const [c, d] = [await page(), await page()]; await c.lib.flush(); await d.lib.flush()
    vi.useFakeTimers({ toFake: ['Date'] })
    c.gone = d.gone = true
    vi.setSystemTime(2e12); c.lib.setPref('fade', 6); c.lib.keepLate(); vi.setSystemTime(2e12 + 5); d.lib.setPref('fade', 8); d.lib.keepLate()
    vi.useRealTimers()
    expect((await page()).lib.pref('fade')).toBe(8)
  })
  // b, open all along, takes the note of a over and has no room to save it
  async function takenOver () {
    a.lib.setPref('fade', 1); a.gone = true; a.lib.keepLate()
    localStorage.quota = [...localStorage.m].reduce((n, [, v]) => n + v.length, 0)
    b.lib.setPref('shuffle', 1); b.lib.upsert(H(1), { n: 'One', files }); expect(await b.lib.flush()).toBe(false); expect(b.lib.pref('fade')).toBe(1)
    localStorage.quota = Infinity; a.gone = false
  }
  it('taken over from a page that goes on: what that one saves later stands', async () => {
    await takenOver()
    a.lib.setPref('fade', 6); await a.lib.flush()
    b.lib.setPref('peek', 0); await b.lib.flush()
    expect([b.lib.pref('fade'), (await page()).lib.pref('fade')]).toEqual([6, 6])
  })
  it('or writes down later, with room to save and without', async () => {
    for (const again of [false, true]) {
      globalThis.localStorage = new MemStorage()
      a = await page(); a.lib.setPref('fade', 4); await a.lib.flush(); b = await page()
      await takenOver(); a.gone = true; a.lib.setPref('fade', 6); a.lib.keepLate()
      if (again) { localStorage.quota = [...localStorage.m].reduce((n, [, v]) => n + v.length, 0); await b.lib.flush(); localStorage.quota = Infinity }
      await b.lib.flush()
      expect((await page()).lib.pref('fade')).toBe(6)
    }
  })
  it('not written down a second time by the page that took it over', async () => {
    await takenOver()
    a.gone = true; a.lib.setPref('fade', 6); a.lib.keepLate(); await new Promise(resolve => setTimeout(resolve, 5))
    b.gone = true; b.lib.keepLate(); expect(lateKeys()).toHaveLength(2)
    const { lib } = await page()
    expect([lib.pref('fade'), lib.pref('shuffle')]).toEqual([6, 1])
  })
  it('changed again after another page saved the first change for it', async () => {
    a.lib.setPref('fade', 1); a.gone = true; a.lib.keepLate()
    const c = await page(); await c.lib.flush(); expect(lateKeys()).toEqual([])
    a.lib.setPref('fade', 6); a.lib.keepLate()
    expect((await page()).lib.pref('fade')).toBe(6)
  })
  it('chosen here, it is not taken from a note', async () => {
    await takenOver(); b.lib.setPref('fade', 2)
    a.gone = true; a.lib.setPref('fade', 6); a.lib.keepLate(); await b.lib.flush()
    expect((await page()).lib.pref('fade')).toBe(2)
  })
  it('changed again while it was being saved: that one is in the note', async () => {
    let go; const held = new Promise(resolve => { go = resolve })
    a.lib.configure({ lock: async fn => { const r = await fn(); await held; return r } }); await a.lib.load()
    a.lib.setPref('fade', 1); const saving = a.lib.flush()
    await new Promise(resolve => setTimeout(resolve, 20)); a.lib.setPref('fade', 6); go(); await saving
    a.gone = true; a.lib.keepLate()
    expect((await page()).lib.pref('fade')).toBe(6)
  })
})

describe('the note itself', () => {
  const s = () => new MemStorage(); const none = { prefs: {}, docs: {}, lists: {} }
  const full = { prefs: { fade: [0, 4] }, docs: { [H(1)]: { n: 'x'.repeat(500) } }, lists: { _plaaaaaaaaaaaa: { n: 'y'.repeat(300) } } }
  it('is not written for nothing, and holds what fits', () => {
    const st = s()
    expect(writeLate(st, 'mote:late:a', none)).toEqual({ wrote: false, all: true })
    const kept = quota => { st.quota = quota; const r = writeLate(st, 'mote:late:a', full); const l = readLate(st)[0]; return [r.wrote, r.all, ...['prefs', 'docs', 'lists'].map(k => l ? Object.keys(l[k]).length : 0)] }
    expect(kept(2000)).toEqual([true, true, 1, 1, 1])
    expect(kept(700)).toEqual([true, false, 1, 1, 0])
    expect(kept(500)).toEqual([true, false, 1, 0, 1])
    expect(kept(100)).toEqual([true, false, 1, 0, 0])
    st.m.clear(); expect(kept(10)).toEqual([false, false, 0, 0, 0])
  })
  it('is read oldest first', () => {
    const st = s()
    writeLate(st, 'mote:late:b', { ...none, prefs: { fade: [2, null] } }, 20); writeLate(st, 'mote:late:a', { ...none, prefs: { fade: [1, null] } }, 10)
    expect(readLate(st).map(l => [l.key, l.prefs.fade[0]])).toEqual([['mote:late:a', 1], ['mote:late:b', 2]])
  })
  it('goes when nobody can read it; one of a newer version waits 30 days for its page', () => {
    const st = s(); const day = 86400e3; const newer = JSON.stringify({ v: 2, at: 0, prefs: {} })
    for (const [k, text] of Object.entries({ c: '{', d: 'null', e: '{"v":1}', f: '{"at":1}', g: newer })) st.setItem('mote:late:' + k, text)
    st.setItem('mote:late:h', JSON.stringify({ v: 1, at: 1, prefs: [] })); st.setItem('mote:other', '{')
    expect(readLate(st, 30 * day)).toMatchObject([{ key: 'mote:late:h', prefs: {}, docs: {}, lists: {} }])
    expect([...st.m.keys()]).toEqual(['mote:late:g', 'mote:late:h', 'mote:other'])
    readLate(st, 31 * day); expect([...st.m.keys()]).toEqual(['mote:late:h', 'mote:other'])
  })
  it('stays when its page wrote it anew', () => {
    const st = s(); writeLate(st, 'mote:late:a', full, 10)
    const [l] = readLate(st); writeLate(st, 'mote:late:a', full, 20)
    dropLate(st, l); expect(st.length).toBe(1)
    dropLate(st, readLate(st)[0]); expect(st.length).toBe(0)
  })
  it('makes room for a write only when storage is full, and only when there is one', () => {
    const st = s(); st.setItem('mote:late:a', 'x'.repeat(50)); st.quota = 80
    expect(() => withoutNotes(st, ['mote:late:a'], () => { throw new Error('other') })).toThrow('other'); expect(st.length).toBe(1)
    expect(() => withoutNotes(st, ['mote:late:b'], () => st.setItem('k', 'y'.repeat(60)))).toThrow(/quota/)
    expect(() => withoutNotes(st, ['mote:late:a'], () => st.setItem('k', 'y'.repeat(90)))).toThrow(/quota/); expect(st.getItem('mote:late:a')).toHaveLength(50)
    // one that does not go back does not keep the others from it, nor hide what went wrong
    const two = s(); two.setItem('mote:late:a', 'x'.repeat(40)); two.setItem('mote:late:b', 'z')
    expect(() => withoutNotes(two, ['mote:late:a', 'mote:late:b'], () => { two.quota = 20; two.setItem('k', 'y'.repeat(60)) })).toThrow(/quota/)
    expect([...two.m.keys()]).toEqual(['mote:late:b'])
    withoutNotes(st, ['mote:late:a'], () => st.setItem('k', 'y'.repeat(20))); expect(st.length).toBe(2)
    withoutNotes(st, ['mote:late:a'], () => st.setItem('k', 'y'.repeat(60))); expect([...st.m.keys()]).toEqual(['k'])
  })
})
