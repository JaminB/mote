import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

class MemStorage {
  constructor () { this.m = new Map(); this.quota = Infinity }
  getItem (k) { return this.m.has(k) ? this.m.get(k) : null }
  setItem (k, v) { if (String(v).length > this.quota) throw new Error('QuotaExceededError'); this.m.set(k, String(v)) }
  removeItem (k) { this.m.delete(k) }
}
const H = n => String(n).padStart(40, '0')
let lib

beforeEach(async () => {
  vi.stubGlobal('localStorage', new MemStorage())
  vi.resetModules()
  lib = await import('../js/library.js')
  await lib.load()
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('library', () => {
  it('starts empty', () => { expect(lib.all()).toEqual([]); expect(lib.usage()).toEqual({ bytes: 0, count: 0 }) })

  it('persists a compressed blob and reloads it', async () => {
    lib.upsert(H(1), { name: 'Sintel', files: [{ p: 'a.mkv', l: 5 }] })
    expect(await lib.flush()).toBe(true)
    const raw = localStorage.getItem('mote:library:v1')
    expect(raw).not.toContain('Sintel') // compressed, not plain JSON
    vi.resetModules()
    const again = await import('../js/library.js')
    await again.load()
    expect(again.get(H(1)).name).toBe('Sintel')
    expect(again.usage().count).toBe(1)
  })

  it('orders by most recently opened and supports touch/remove/clear', () => {
    vi.useFakeTimers(); vi.setSystemTime(1000)
    lib.upsert(H(1), {}); vi.setSystemTime(2000); lib.upsert(H(2), {})
    expect(lib.all().map(e => e.h)).toEqual([H(2), H(1)])
    vi.setSystemTime(3000); lib.touch(H(1))
    expect(lib.all()[0].h).toBe(H(1))
    lib.touch(H(9)) // unknown: no-op
    lib.remove(H(1)); expect(lib.has(H(1))).toBe(false)
    lib.clear(); expect(lib.all()).toEqual([])
  })

  it('notifies listeners and lets them unsubscribe', () => {
    const fn = vi.fn(); const off = lib.onChange(fn)
    lib.upsert(H(1), {}); expect(fn).toHaveBeenCalledTimes(1)
    off(); lib.upsert(H(2), {}); expect(fn).toHaveBeenCalledTimes(1)
  })

  it('debounces writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    lib.upsert(H(1), { a: 1 }); lib.upsert(H(1), { a: 2 })
    expect(localStorage.getItem('mote:library:v1')).toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(() => expect(localStorage.getItem('mote:library:v1')).not.toBeNull(), { timeout: 2000, interval: 10 })
  })

  it('migrates the pre-rename key once', async () => {
    lib.upsert(H(1), { name: 'Old' }); await lib.flush()
    const blob = localStorage.getItem('mote:library:v1')
    localStorage.removeItem('mote:library:v1'); localStorage.setItem('magnetic:library:v1', blob)
    await lib.load()
    expect(lib.get(H(1)).name).toBe('Old')
    expect(localStorage.getItem('magnetic:library:v1')).toBeNull()
  })

  it('starts fresh (and warns) when the stored blob is corrupt', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem('mote:library:v1', 'not-a-valid-blob!!')
    await lib.load()
    expect(lib.all()).toEqual([]); expect(warn).toHaveBeenCalled()
  })

  it('tracks playback position and forgets finished files', () => {
    lib.upsert(H(1), {})
    lib.setProgress(H(1), 0, 30.9, 100)
    expect(lib.get(H(1)).pos[0]).toEqual([30, 100])
    lib.setProgress(H(1), 0, 95, 100) // within 15 s of the end
    expect(lib.get(H(1)).pos[0]).toBeUndefined()
    lib.setProgress(H(404), 0, 1, 1) // unknown hash: no-op
  })

  it('sheds thumbnails, oldest first, when localStorage is full', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1000)
    const noise = n => Array.from({ length: n }, (_, i) => ((i * 2654435761) >>> 0).toString(36)).join('') // incompressible
    lib.upsert(H(1), { th: noise(1500) }); vi.setSystemTime(2000)
    lib.upsert(H(2), { th: noise(1500) + 'b' })
    localStorage.quota = 3000
    expect(await lib.flush()).toBe(true)
    expect(lib.get(H(1)).th).toBeNull()
    expect(lib.get(H(2)).th).toBeNull() // both had to go to fit
  })

  it('gives up cleanly when nothing more can be shed', async () => {
    lib.upsert(H(1), { name: 'n'.repeat(2000) })
    localStorage.quota = 5
    expect(await lib.flush()).toBe(false)
  })

  it('exports and imports, skipping invalid and duplicate entries', async () => {
    lib.upsert(H(1), { name: 'keep' })
    const text = await lib.exportJSON()
    lib.clear()
    expect(await lib.importJSON(text)).toBe(1)
    expect(await lib.importJSON(text)).toBe(0) // already present
    expect(await lib.importJSON(JSON.stringify([{ h: 'bad' }, null, { h: H(7) }]))).toBe(1)
    await expect(lib.importJSON('not json')).rejects.toThrow()
  })
})
