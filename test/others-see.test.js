// The one line about what the other end sees of this computer's address (gate.js othersSee), and how it is drawn.
import { describe, it, expect, vi } from 'vitest'
import { h } from './fakedom.js'
import { othersSee, markOf, GATE_TEXT, SEEN_TEXT } from '../js/gate.js'
import { wayLine } from '../js/netlink-view.js'

const gate = over => ({ way: 'direct', why: null, editable: true, likely: false, hold: null, proxy: null, silent: false, saved: true, offer: [], can: { stop: true, vpn: true, proxy: true }, ...over })
const one = { id: 'v', name: 'Example VPN', kind: 'tunnel', v6: false, usable: true }

describe('what others see of the address', () => {
  it.each([
    ['held to a VPN', gate({ way: 'vpn', hold: one }), 'Protected by Example VPN: they see its address, not yours.', 'vpn', false],
    ['held to a VPN with no name', gate({ way: 'vpn' }), 'Protected by your VPN: they see its address, not yours.', 'vpn', false],
    ['the owner’s proxy', gate({ way: 'proxy', proxy: { host: 'p.example', by: 'owner' } }), 'Through your proxy: they see its address, not yours.', 'proxy', false],
    ['a plugin’s proxy', gate({ way: 'proxy', proxy: { host: 'p.example', by: 'plugin:org.example.p' } }), SEEN_TEXT.found, 'proxy', false],
    ['a VPN seems on, one to hold to', gate({ likely: true, offer: [one] }), SEEN_TEXT.likely, 'likely', true],
    ['a VPN seems on, none to hold to', gate({ likely: true }), SEEN_TEXT.likely, 'likely', false],
    ['a VPN seems on, on another device', gate({ likely: true, offer: [one], editable: false }), SEEN_TEXT.likely, 'likely', false],
    ['neither', gate(), 'No VPN or proxy: they see your address.', '', false]
  ])('%s', (_, g, text, icon, hold) => expect(othersSee(g)).toEqual({ text, icon, hold }))

  it('never says protected unless the bridge says this goes through a VPN', () => {
    const closed = [gate({ way: 'closed', why: 'vpn-gone', hold: one }), gate({ way: 'closed', why: 'starting', hold: one }), gate({ way: 'closed', why: 'stopped', saved: false }), gate({ why: 'choose', way: 'closed' })]
    for (const g of closed) expect(othersSee(g).text).toBe(markOf(g).text)
    for (const g of [null, gate({ way: 'vpn', hold: one, silent: true })]) expect(othersSee(g).text).toBe(GATE_TEXT.notKnown)
    for (const g of [...closed, null, gate(), gate({ likely: true, hold: one }), gate({ way: 'proxy', hold: one })]) expect(othersSee(g).text).not.toMatch(/protected/i)
  })

  it('is drawn with the header’s drawing, and the press where there is one', () => {
    const hold = vi.fn()
    const el = wayLine(h, othersSee(gate({ likely: true, offer: [one] })), { glyph: () => h('span', { class: 'gglyph' }), hold })
    expect(el.querySelector('.gglyph')).toBeTruthy()
    const b = el.querySelector('button'); expect(b.textContent).toBe(GATE_TEXT.holdTo); b.dispatch('click', {}); expect(hold).toHaveBeenCalled()
    const bare = wayLine(h, othersSee(gate()), { glyph: () => h('span', { class: 'gglyph' }) })
    expect(bare.querySelector('.gglyph')).toBeFalsy(); expect(bare.querySelector('button')).toBeFalsy()
    expect(wayLine(h, null, {})).toBeFalsy()
  })
})
