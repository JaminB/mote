import { describe, it, expect } from 'vitest'
import { checkSync, linesOf, heldWords, cannot, switchError, TEXT } from '../js/instep.js'

const NOW = 1800000000000
const dev = more => ({ id: 'p0000001', name: 'Laptop', on: true, new: false, asks: true, state: 'ok', last: NOW / 1000 - 120, waits: 0, kept: 0, full: 0, ...more })
const one = more => checkSync({ devices: [dev(more)], held: null }).devices[0]

describe('what the bridge says of keeping in step', () => {
  it('is read as the bridge sends it', () => {
    expect(checkSync({ devices: [dev()], held: null })).toEqual({
      devices: [{ id: 'p0000001', name: 'Laptop', on: true, isNew: false, asks: true, state: 'ok', last: NOW / 1000 - 120, waits: 0, kept: 0, full: 0 }],
      held: null
    })
    expect(checkSync({ devices: [], held: { id: 'ab12ab12ab12ab12', n: 3, gone: 2, from: ['Laptop'], items: ['A', 'B', ''] } }).held)
      .toEqual({ id: 'ab12ab12ab12ab12', n: 3, gone: 2, from: ['Laptop'], items: ['A', 'B'] })
  })
  it('is nothing when it is no such answer', () => {
    for (const bad of [null, undefined, [], {}, { devices: {} }, 'x']) expect(checkSync(bad)).toBe(null)
  })
  it('leaves out rows it cannot tell, and takes odd fields for nothing', () => {
    const rows = checkSync({ devices: [null, 5, dev({ id: '../x' }), dev({ id: 5 }), dev({ state: 'fine' }), dev({ on: 'yes', name: 7, waits: -1, last: 'x', kept: 1.5 })], held: { id: 'ab12ab12ab12ab12', n: 'x' } })
    expect(rows.held).toBe(null)
    expect(rows.devices).toHaveLength(1)
    expect(rows.devices[0]).toMatchObject({ on: false, name: TEXT.noName, waits: 0, last: 0, kept: 0 })
    expect(checkSync({ devices: Array(99).fill(dev()) }).devices).toHaveLength(24)
    expect(checkSync({ devices: [], held: { id: 'ab12ab12ab12ab12', n: 2, gone: 9, from: 'x', items: null } }).held).toEqual({ id: 'ab12ab12ab12ab12', n: 2, gone: 2, from: [], items: [] })
  })
  it('cleans names from other devices', () => {
    expect(one({ name: 'Lap\u202Etop\n' }).name).toBe('Laptop')
    expect(checkSync({ devices: [], held: { id: 'ab12ab12ab12ab12', n: 1, gone: 1, from: ['\u0000'], items: ['x'.repeat(900)] } }).held).toMatchObject({ from: [TEXT.noName], items: ['x'.repeat(120)] })
  })
})

describe('the lines of a device', () => {
  const says = more => linesOf(one(more), NOW)
  it('say when both last had everything, and what waits', () => {
    expect(says()).toEqual(['In step · last in step 2 min ago'])
    expect(says({ waits: 1 })).toEqual(['1 change waits · last in step 2 min ago'])
    expect(says({ state: 'silent', waits: 4 })).toEqual(['No answer · last in step 2 min ago · 4 changes wait'])
    expect(says({ state: 'silent', last: 0 })).toEqual(['No answer'])
  })
  it('say what to do when it does not go', () => {
    expect(says({ state: 'refused', last: 0 })[0]).toContain('0.11.3')
    expect(says({ state: 'clock' })[0]).toContain('clocks')
    expect(says({ state: 'bad' })[0]).toContain('up to date')
    expect(says({ state: 'never' })).toEqual(['Asking it now'])
    expect(says({ state: 'never', asks: false })).toEqual(['Waits until it is turned on there too'])
  })
  it('say what stays here and what did not fit', () => {
    expect(says({ kept: 1, full: 2 }).slice(1)).toEqual(['1 torrent stays here: private, or not known whether it is', '2 things from there did not fit: the library here is full'])
    expect(says({ kept: 3 })[1]).toMatch(/^3 torrents stay here/)
  })
  it('are none for one that is off, and the first step for a new one', () => {
    expect(says({ on: false, state: 'off' })).toEqual([])
    expect(says({ on: true, state: 'off' })).toEqual([])
    expect(says({ on: false, state: 'off', new: true })).toEqual([TEXT.first])
  })
})

describe('the question about removals', () => {
  const held = more => heldWords({ n: 60, gone: 60, from: ['Laptop'], items: ['A', 'B'], ...more })
  it('names who, how many and the first of them', () => {
    expect(held().text).toBe('On Laptop: 60 things removed. That is a lot at once, so nothing went here yet. The files stay either way.')
    expect(held().items).toBe('A, B and 58 more')
    expect(held({ n: 2, gone: 2 }).items).toBe('A, B')
  })
  it('tells a removal from something cleared', () => {
    expect(held({ n: 3, gone: 1 }).text).toContain('1 thing removed, 2 things changed')
    expect(held({ n: 1, gone: 0, from: [], items: [] })).toMatchObject({ items: '' })
    expect(held({ n: 1, gone: 0 }).text).not.toContain('removed')
  })
})

describe('errors', () => {
  it('a bridge that cannot is told from one that failed', () => {
    expect([404, 405, 409, 500, 0].map(cannot)).toEqual([true, true, true, false, false])
  })
  it('say what is wrong', () => {
    expect(switchError(403)).toBe(TEXT.notHere)
    expect(switchError(404)).toContain('no longer')
    expect(switchError(409, 'say first')).toBe('say first')
    expect(switchError(0)).toBe('The bridge did not answer.')
  })
  it('words with a name', () => {
    expect([TEXT.box('A'), TEXT.started('A'), TEXT.stopped('A')].every(t => t.includes('A'))).toBe(true)
  })
})
