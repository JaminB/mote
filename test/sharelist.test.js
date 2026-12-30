// "what I share" of app.js, taken out of its source and pressed: the real page and its calls, over a stand-in for the bridge.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { h as make } from './fakedom.js'
import * as sharing from '../js/sharing.js'
import { netsOf, readNets } from '../js/netsettings.js'
import { build } from '../js/catalog.js'
import { entry } from './fixtures.js'
import { EXAMPLE, SHELF } from './network-facts.js'
import { createNetworkBridge } from './network-bridge.js'

const APP = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
const SOURCE = APP.slice(APP.indexOf('const SH = {'), APP.indexOf('function netForget (id'))
const T = sharing.SHARING_TEXT
const A = 'a'.repeat(40); const B = 'b'.repeat(40)
const tick = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
const row = (h, i, state = 'shared') => ({ h, i, as: null, length: 10, state })

function page ({ artist = 'Example Artist' } = {}) {
  const b = createNetworkBridge(); b.accounts.set('example', { kind: 'kept', user: 'x', share: true }); b.turn('example', 'ready')
  b.shared = [row(A, 0), row(A, 1)]
  let cat = build([entry([artist + '/One Example (2001)/01 - A.mp3', artist + '/Two Example (2002)/01 - B.mp3'], { h: A, n: 'x' })])
  const s = { b, toasts: [], changed: null, networks: { ...b.networks } }
  const deps = {
    ...sharing,
    h: make,
    href: { album: () => '#', mote: () => '#' },
    // no plugin of this browser names a network: what the bridge says is all there is
    netList: () => netsOf([], { drivers: [EXAMPLE, SHELF], states: readNets(b.net()) }),
    engine: { alive: () => true, networks: s.networks },
    pageRoute: () => ({ view: 'music', query: { f: 'share' } }),
    refreshSection: () => {},
    localCat: () => cat,
    lib: { onChange: f => { s.changed = f } },
    secondClick: () => false,
    toast: (text, kind) => s.toasts.push([text, kind]),
    readNetsNow: () => {},
    netAt: () => ({ own: b.own }),
    gateHere: () => null,
    netAct: vi.fn(),
    netName: n => n.name
  }
  Object.assign(s, new Function(...Object.keys(deps), SOURCE + '\nreturn { SH, sharingNow, shareView, tellNames }')(...Object.values(deps)))
  s.draw = () => make('div', {}, s.shareView())
  s.rename = artist => { cat = build([entry([artist + '/One Example (2001)/01 - A.mp3', artist + '/Two Example (2002)/01 - B.mp3'], { h: A, n: 'x' })]); s.changed() }
  s.press = async (words, n = 0) => { s.draw().querySelectorAll('button').filter(x => x.textContent === words)[n].dispatch('click', {}); s.atOnce = s.draw().textContent; await tick() }
  return s
}

describe('what I share, pressed', () => {
  afterEach(() => { vi.useRealTimers() })
  it('where no plugin names the network that shares, the names are told and the page has the list and its buttons', async () => {
    const s = page(); s.sharingNow(); await s.tellNames(); s.draw(); await tick()
    expect(s.b.names[A]).toMatchObject({ kind: 'music', artist: 'Example Artist' })
    const el = s.draw(); expect(el.textContent).toMatch(/One Example.*Two Example/); expect(el.textContent).not.toContain(T.none)
    const words = el.querySelectorAll('button').map(x => x.textContent); expect(words).toContain(T.stop); expect(words).toContain(T.leave)
    await s.press(T.leave); expect(s.b.shared.map(r => r.state)).toEqual(['left', 'left']); expect(s.toasts).toEqual([[T.artistOut(2, 'Example Artist'), undefined]])
  })
  it('a reading that failed says so above the old list, and can be tried again', async () => {
    const s = page(); s.draw(); await tick(); const { shared } = s.networks
    s.networks.shared = async () => { throw new Error('x') }
    await s.press(T.leave)
    let text = s.draw().textContent; expect(text).toContain(T.failedOld); expect(text.indexOf(T.failedOld)).toBeLessThan(text.indexOf('One Example'))
    s.networks.shared = shared; await s.press(T.retry); text = s.draw().textContent
    expect(text).not.toContain(T.failedOld); expect(text).toContain('Not shared: you left it out.')
  })
  it('one album of an artist who is left out comes back alone, and the page says what else does', async () => {
    const s = page(); await s.tellNames(); s.draw(); await tick(); await s.press(T.leave); s.toasts.length = 0
    await s.press(T.again, 1); expect(s.b.shared.map(r => r.state)).toEqual(['shared', 'left']); expect(s.toasts).toEqual([[T.artistBack(['Example Artist']), undefined]])
  })
  it('the other songs are not whole yet: the bridge refuses once more, and then they stay out', async () => {
    const s = page(); await s.tellNames(); s.b.shared[1].state = 'part'; s.draw(); await tick(); await s.press(T.leave); s.toasts.length = 0
    await s.press(T.again, 1)
    expect(s.toasts).toEqual([[T.artistBack(['Example Artist']), undefined]]); expect(s.b.shared[0].state).toBe('shared')
    expect(s.b.log.some(x => x.path === `/net/shared/${A}/1` && x.body.share === false)).toBe(true)
  })
  it('a name that was just corrected is told before its artist is left out', async () => {
    const s = page({ artist: 'Exmple Artist' }); await s.tellNames(); s.draw(); await tick()
    s.rename('Example Artist'); await s.press(T.leave)
    expect(s.b.names[A].artist).toBe('Example Artist'); expect(s.b.shared.map(r => r.state)).toEqual(['left', 'left']); expect(s.toasts[0][0]).toBe(T.artistOut(2, 'Example Artist'))
    clearTimeout(s.SH.timer)
  })
  it('a bridge that does not take the names in time: what is here is left out all the same, and nothing more is promised', async () => {
    vi.useFakeTimers()
    for (const names of [() => new Promise(() => {}), async () => { throw new Error('x') }]) {
      const s = page(); s.draw(); await tick(); s.networks.names = names
      s.b.shared.push(row(B, 0))
      await s.press(T.leave); expect(s.atOnce.split(T.leaving)).toHaveLength(2); await vi.advanceTimersByTimeAsync(5000); await tick()
      expect(s.draw().textContent).not.toContain(T.leaving); expect(s.b.shared.map(r => r.state)).toEqual(['left', 'left', 'shared']); expect(s.toasts).toEqual([[T.artistOutHere(2, 'Example Artist'), 'bad']])
    }
  })
})
