import { describe, it, expect } from 'vitest'
import { checkSync, linesOf, cannot, switchError, checkSeen, removalNews, linked, TEXT } from '../js/instep.js'

const NOW = 1800000000000
const dev = more => ({ id: 'p0000001', name: 'Laptop', on: true, new: false, asks: true, state: 'ok', last: NOW / 1000 - 120, waits: 0, kept: 0, full: 0, removed: 0, ...more })
const one = more => checkSync({ devices: [dev(more)] }).devices[0]

describe('what the bridge says of keeping in step', () => {
  it('is read as the bridge sends it', () => {
    expect(checkSync({ devices: [dev({ removed: 4 })] })).toEqual({
      devices: [{ id: 'p0000001', name: 'Laptop', on: true, isNew: false, asks: true, state: 'ok', last: NOW / 1000 - 120, waits: 0, kept: 0, full: 0, removed: 4 }]
    })
  })
  it('is nothing when it is no such answer', () => {
    for (const bad of [null, undefined, [], {}, { devices: {} }, 'x']) expect(checkSync(bad)).toBe(null)
  })
  it('leaves out rows it cannot tell, and takes odd fields for nothing', () => {
    const rows = checkSync({ devices: [null, 5, dev({ id: '../x' }), dev({ id: 5 }), dev({ state: 'fine' }), dev({ on: 'yes', name: 7, waits: -1, last: 'x', kept: 1.5, removed: '9' })] })
    expect(rows.devices).toHaveLength(1)
    expect(rows.devices[0]).toMatchObject({ on: false, name: TEXT.noName, waits: 0, last: 0, kept: 0, removed: 0 })
    expect(checkSync({ devices: Array(99).fill(dev()) }).devices).toHaveLength(24)
  })
  it('cleans names from other devices', () => {
    expect(one({ name: 'Lap\u202Etop\n' }).name).toBe('Laptop')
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
    expect([1, 24].map(TEXT.removed)).toEqual(['1 thing was removed from there in the last 30 days.', '24 things were removed from there in the last 30 days.'])
  })
})

describe('the message after a removal', () => {
  const rows = (...more) => checkSync({ devices: more.map(dev) }).devices
  const kept = o => checkSeen(JSON.stringify(o))
  const desk = removed => ({ name: 'Desk', removed })
  it('is none at the first reading of a device, which is only kept', () => {
    expect(removalNews(rows(desk(5)), kept({}))).toEqual({ seen: { p0000001: 5 }, says: [] })
  })
  it('says a rise since the last reading, once', () => {
    const r = removalNews(rows(desk(2)), kept({ p0000001: 0 }))
    expect(r.says).toEqual([{ name: 'Desk', n: 2, ids: ['p0000001'], text: 'Desk removed 2 things.', button: 'put back' }])
    expect(removalNews(rows(desk(2)), kept(r.seen)).says).toEqual([])
  })
  it('says how much the button puts back when that is more than was just removed', () => {
    expect(removalNews(rows(desk(5)), kept({ p0000001: 4 })).says[0]).toMatchObject({ text: 'Desk removed 1 thing.', button: 'put back all 5' })
  })
  it('adds further removals to the standing message, and follows a count that went down', () => {
    const more = removalNews(rows(desk(3)), kept({ p0000001: 2 }), new Map([['Desk', 2]]))
    expect(more.says[0]).toMatchObject({ n: 3, text: 'Desk removed 3 things.' })
    expect(removalNews(rows(desk(1)), kept({ p0000001: 3 }), new Map([['Desk', 3]])).says[0].n).toBe(1)
    expect(removalNews(rows(desk(0)), kept({ p0000001: 3 }), new Map([['Desk', 3]])).says).toEqual([])
  })
  it('says nothing new of a count that only went down', () => {
    expect(removalNews(rows(desk(1)), kept({ p0000001: 3 })).says).toEqual([])
  })
  it('adds up the rows of one name, and puts back from each that has something', () => {
    const r = removalNews(rows(desk(1), { id: 'p0000002', ...desk(2) }, { id: 'p0000003', ...desk(0) }), kept({ p0000001: 0, p0000002: 0, p0000003: 0 }))
    expect(r.says).toEqual([{ name: 'Desk', n: 3, ids: ['p0000001', 'p0000002'], text: 'Desk removed 3 things.', button: 'put back' }])
  })
  it('names a device without a name', () => {
    expect(TEXT.gone(TEXT.noName, 1)).toBe('A device without a name removed 1 thing.')
  })
  it('reads what is kept strictly', () => {
    for (const bad of [null, 'x', '[1]', '5']) expect(checkSeen(bad).size).toBe(0)
    expect([...checkSeen('{"p1":2,"P!":1,"p3":-1,"p4":"2","__proto__":3}')]).toEqual([['p1', 2]])
  })
  it('asks nothing of somebody with no linked Mote', () => {
    for (const no of [null, {}, { share: { on: false }, remotes: { count: 0 } }]) expect(linked(no)).toBe(false)
    expect(linked({ share: { on: true } })).toBe(true)
    expect(linked({ remotes: { count: 1 } })).toBe(true)
  })
})
