// bridge.js inside the Android app. A file of its own: the host object cannot be taken away from a window again.
import { it, expect, vi } from 'vitest'
import { APP_ORIGIN } from '../js/host.js'

it('connects with the app’s pairing, and neither reads nor writes one of its own', async () => {
  const token = 'ab'.repeat(16); const made = []; const store = { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() }
  vi.stubGlobal('localStorage', store)
  vi.stubGlobal('location', { origin: APP_ORIGIN, protocol: 'https:', hostname: 'appassets.androidplatform.net' })
  vi.stubGlobal('top', globalThis)
  vi.stubGlobal('EventSource', class { constructor (url) { made.push(this); this.url = url } close () {} })
  Object.defineProperty(globalThis, 'moteHost', { value: Object.freeze({ v: 1, port: 43117, token, channel: 'play', app: '0.1.0', can: '' }) })
  vi.resetModules()
  const bridge = await import('../js/bridge.js')
  expect(bridge.paired()).toBe(true)
  const up = bridge.probe(); expect(made[0].url).toBe(`http://127.0.0.1:43117/${token}/events`); made[0].onopen(); expect(await up).toBe(true)
  expect(() => bridge.pair('50000', 'c'.repeat(32))).toThrow(/for a browser/)
  bridge.forgetPairing(); expect(bridge.paired()).toBe(true)
  for (const f of Object.values(store)) expect(f).not.toHaveBeenCalled()
})
