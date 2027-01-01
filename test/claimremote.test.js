import { describe, it, expect } from 'vitest'
import { claimRemote, takesHalf } from '../js/claimremote.js'
import { addTv, checkPhone, newRoom, newPad, readPhone, usedTv } from '../js/pad-pair.js'

const KEY = 'mote:pad'
const memory = (start = null) => {
  let v = start
  return { getItem: () => v, setItem: (k, x) => { v = x }, now: () => v && readPhone(v) }
}
const pairing = () => ({ room: newRoom(), ...newPad() })

describe('the remote half of a code, taken by the app', () => {
  it('is stored before the other side is asked, then kept under its name, and the connection let go', async () => {
    const store = memory(); const pair = pairing(); let closed = 0
    const connect = async ({ tv, inst, name }) => {
      expect(tv).toMatchObject(pair)
      expect(store.now().inst).toBe(inst) // bound to an id that is kept
      expect(name).toBe('')
      return { name: 'Desk', close: () => closed++ }
    }
    expect(await claimRemote({ pair, store, key: KEY, connect })).toBe(true)
    expect(store.now().tvs).toMatchObject([{ room: pair.room, id: pair.id, name: 'Desk' }])
    expect(closed).toBe(1)
  })

  it('that does not connect leaves what was there', async () => {
    const old = pairing()
    const before = usedTv(addTv(checkPhone(null), old, 1), old.room, 'Desk', 1)
    const refuse = async () => { throw new Error('used') }
    for (const pair of [pairing(), { ...pairing(), room: old.room }]) {
      const store = memory(JSON.stringify(before))
      expect(await claimRemote({ pair, store, key: KEY, connect: refuse })).toBe(false)
      expect(store.now()).toEqual(before)
    }
  })

  it('is not asked for where nothing can be kept', async () => {
    let asked = 0
    const store = { getItem: () => { throw new Error('no storage') }, setItem: () => { throw new Error('full') } }
    expect(await claimRemote({ pair: pairing(), store, key: KEY, connect: async () => asked++ })).toBe(false)
    expect(asked).toBe(0)
  })

  it('starts a new record over one that cannot be read', async () => {
    const store = memory('not a record')
    expect(await claimRemote({ pair: pairing(), store, key: KEY, connect: async () => ({ name: 'Desk', close () {} }) })).toBe(true)
    expect(store.now().tvs).toHaveLength(1)
  })
})

describe('whether that half is taken', () => {
  const pair = pairing(); const all = { app: {}, able: true, pair, rooms: [] }
  it('with the library, in the app only, and not for a code of this device itself', () => {
    expect(takesHalf(all)).toBe(true)
    expect(takesHalf({ ...all, whose: 'mine' })).toBe(true)
    for (const no of [{ app: null }, { able: false }, { pair: null }, { rooms: [pair.room] }]) expect(takesHalf({ ...all, ...no })).toBe(false)
  })
  it('never where the owner said that the device is someone else’s', () => {
    expect(takesHalf({ ...all, whose: 'other' })).toBe(false)
    expect(takesHalf({ ...all, whose: 'only' })).toBe(false) // "only see its library"
  })
})
