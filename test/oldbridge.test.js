import { describe, it, expect, vi } from 'vitest'
import { refuses, refusedWords, NEW_HOST } from '../js/oldbridge.js'
import { lookWords, LOOK_TEXT } from '../js/bridge-wait.js'

const T = 'a'.repeat(32)
const ask = (get, more) => refuses({ host: NEW_HOST, root: 'http://127.0.0.1:50123/', token: T, get, again: 0, ...more })
const no = () => Promise.reject(new TypeError('Failed to fetch'))

describe('a bridge that answers only the old address', () => {
  it('is one that refuses this page and yet answers', async () => {
    const get = vi.fn((url, o) => o.mode === 'no-cors' ? Promise.resolve({ type: 'opaque' }) : no())
    expect(await ask(get)).toBe(true)
    // the token goes to the bridge's own routes, not into the request that is only a knock
    expect(get.mock.calls.map(c => c[0])).toEqual([`http://127.0.0.1:50123/${T}/downloads`, 'http://127.0.0.1:50123/', `http://127.0.0.1:50123/${T}/downloads`])
  })
  it('is not one that was only starting', async () => {
    let n = 0
    const get = vi.fn(() => ++n === 1 ? no() : Promise.resolve({ ok: true }))
    expect(await ask(get)).toBe(false)
    expect(get).toHaveBeenCalledTimes(3)
  })
  it('is not one the page can read, whatever it says', async () => {
    const get = vi.fn(async () => ({ ok: false, status: 404 }))
    expect(await ask(get)).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)
  })
  it('is not one where nothing answers', async () => {
    const get = vi.fn(no)
    expect(await ask(get)).toBe(false)
    expect(get).toHaveBeenCalledTimes(2)
  })
  it('is not one that is only slow', async () => {
    const get = vi.fn((url, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
    expect(await ask(get, { ms: 5 })).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)
  })
  it('is never asked about on another address', async () => {
    const get = vi.fn()
    for (const host of ['jaminb.github.io', 'www.mote.watch', 'localhost', '127.0.0.1', '']) expect(await ask(get, { host })).toBe(false)
    expect(get).not.toHaveBeenCalled()
  })
  it('gets words that say what to do, on each platform', () => {
    expect(refusedWords('windows')).toMatch(/0\.10\.1.*jaminb\.github\.io\/mote.*check for updates/)
    for (const p of ['windows', 'android']) expect(refusedWords(p)).toMatch(/running on this computer, but it does not answer this address\. .*--site/)
    expect(refusedWords(null)).toBe(refusedWords('macos'))
    expect(refusedWords('android')).toMatch(/0\.10\.1.*Termux/)
    expect(refusedWords('android')).not.toMatch(/check for updates/)
  })
  it('says them in place of "looking", but not while something here holds the search back', () => {
    const refused = refusedWords('linux')
    expect(lookWords({ waited: 90000, refused })).toBe(refused)
    expect(lookWords({ waited: 90000, refused, held: true })).toBe(LOOK_TEXT.held)
    expect(lookWords({ refused: '' })).toBe(LOOK_TEXT.line)
  })
})
