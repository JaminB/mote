import { describe, it, expect } from 'vitest'
import {
  newRoom, newPad, newInst, newHost, pairLink, parsePair, remoteBase, roomHash, cleanName, isRoom, isId, isKey, isInst,
  checkHost, addPad, dropPad, sweepPads, admit, seenPad, renamePad, checkPhone, addTv, usedTv, hintTv, forgetTv, addedTv, withoutAdded, readPhone, surfOf, cleanLine,
  MAX_PADS, MAX_TVS, MAX_NAME, CLAIM_MS
} from '../js/pad-pair.js'
import { encodeHint } from '../js/pad-meet.js'
import { SHARED_MAX } from '../js/routes.js'

// a fill that counts up, so every value differs and tests are repeatable
const counter = (start = 1) => { let n = start; return a => { for (let i = 0; i < a.length; i++) a[i] = n++ & 255; return a } }
const ROOM = newRoom(counter(1)); const PAD = newPad(counter(40)); const INST = newInst(counter(90)); const INST2 = newInst(counter(120))
const LINK = pairLink('https://example.org/mote/remote/', { room: ROOM, ...PAD })

describe('values', () => {
  it('are base64url of the right length, one spelling each', () => {
    expect(isRoom(ROOM)).toBe(true); expect(isId(PAD.id)).toBe(true); expect(isKey(PAD.key)).toBe(true); expect(isInst(INST)).toBe(true)
    expect(ROOM).toHaveLength(22); expect(PAD.id).toHaveLength(8)
    expect(isRoom(ROOM.slice(0, 21) + 'B')).toBe(false) // unused low bits set: a second spelling of the same bytes
    expect(isRoom(PAD.key + '!')).toBe(false)
    expect(isId(null)).toBe(false)
  })
  it('come from crypto by default', () => {
    expect(newRoom()).not.toBe(newRoom())
    expect(isKey(newPad().key)).toBe(true)
  })
})

describe('pairLink / parsePair', () => {
  it('carries where the bridge answers, and drops a hint that does not hold', () => {
    const h = encodeHint({ port: 6683, ips: ['192.168.1.20'] })
    const link = pairLink('https://a.b/remote/', { room: ROOM, ...PAD, h })
    expect(link).toBe(LINK.replace(/^[^#]*/, 'https://a.b/remote/') + '&h=' + h)
    expect(parsePair(link)).toEqual({ room: ROOM, ...PAD, h })
    expect(parsePair(`open ${link} there`)).toEqual({ room: ROOM, ...PAD, h })
    expect(parsePair(link + 'A')).toEqual({ room: ROOM, ...PAD })
    expect(pairLink('x', { room: ROOM, ...PAD, h: null })).not.toContain('&')
    // the code as a remote before 0.10 reads it: up to the first character that is not of it
    const old = /(?:^|[^A-Za-z0-9_.-])([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{8})\.([A-Za-z0-9_-]{22})(?![A-Za-z0-9_.-])/
    expect(old.exec(' ' + link.slice(link.indexOf('#p=') + 3)).slice(1)).toEqual([ROOM, PAD.id, PAD.key])
  })
  it('the phone keeps the hint with the pairing, takes a new one, and forgets it', () => {
    const h = encodeHint({ port: 6683, ips: ['192.168.1.20'] }); const h2 = encodeHint({ port: 6683, ips: ['10.0.0.4'] })
    let r = checkPhone(JSON.parse(JSON.stringify(addTv(null, { room: ROOM, ...PAD, h }, 1))))
    expect(r.tvs[0].h).toBe(h)
    r = usedTv(r, ROOM, 'Den', 2)
    expect(r.tvs[0].h).toBe(h)
    expect(hintTv(r, ROOM, h2).tvs[0]).toEqual({ ...r.tvs[0], h: h2 })
    expect(hintTv(r, newRoom(), h2)).toEqual(r)
    expect('h' in hintTv(r, ROOM, '').tvs[0]).toBe(false)
    expect('h' in addTv(r, { room: ROOM, ...PAD }, 3).tvs[0]).toBe(false)
    expect('h' in checkPhone({ ...r, tvs: [{ ...r.tvs[0], h: 'x' }] }).tvs[0]).toBe(false)
  })
  it('round-trips, in the fragment', () => {
    expect(LINK).toBe(`https://example.org/mote/remote/#p=${ROOM}.${PAD.id}.${PAD.key}`)
    expect(parsePair(LINK)).toEqual({ room: ROOM, ...PAD })
    expect(pairLink(LINK, { room: ROOM, ...PAD })).toBe(LINK)
  })
  it('finds the code inside text, bare or as #p=', () => {
    expect(parsePair(`open ${LINK} on the phone`)).toEqual({ room: ROOM, ...PAD })
    expect(parsePair(`#p=${ROOM}.${PAD.id}.${PAD.key}`)).toEqual({ room: ROOM, ...PAD })
    expect(parsePair(`${ROOM}.${PAD.id}.${PAD.key}`)).toEqual({ room: ROOM, ...PAD })
  })
  it('refuses damaged, longer or non-canonical codes', () => {
    expect(parsePair(LINK.slice(0, -1))).toBeNull()
    expect(parsePair(LINK + 'x')).toBeNull()
    expect(parsePair(LINK.replace('#p=', '#p=x'))).toBeNull()
    expect(parsePair(`${ROOM}.${PAD.id}.${PAD.key.slice(0, 21)}B`)).toBeNull()
    expect(parsePair('')).toBeNull()
    expect(parsePair(null)).toBeNull()
  })
  it('reads only the first SHARED_MAX characters', () => {
    expect(parsePair(' '.repeat(SHARED_MAX) + LINK)).toBeNull()
  })
})

describe('remoteBase', () => {
  it('is remote/ beside the page', () => {
    expect(remoteBase('https://example.org/mote/')).toBe('https://example.org/mote/remote/')
    expect(remoteBase('https://example.org/mote/index.html?x=1#/movies')).toBe('https://example.org/mote/remote/')
    expect(remoteBase('http://127.0.0.1:8137/')).toBe('http://127.0.0.1:8137/remote/')
  })
})

describe('roomHash', () => {
  it('is 20 bytes, fixed per room, and not the room', async () => {
    const a = await roomHash(ROOM)
    expect(a).toHaveLength(20)
    expect(await roomHash(ROOM)).toEqual(a)
    expect(await roomHash(newRoom(counter(2)))).not.toEqual(a)
  })
})

describe('cleanName', () => {
  it('keeps one trimmed line of at most MAX_NAME characters', () => {
    expect(cleanName('  Living\nroom \t TV ')).toBe('Living room TV')
    expect(cleanName('a\u202ebc')).toBe('a bc')
    expect([...cleanName('é'.repeat(40))]).toHaveLength(MAX_NAME)
    expect(cleanName(null)).toBe('')
    expect(cleanName('x'.repeat(MAX_NAME - 1) + ' y')).toBe('x'.repeat(MAX_NAME - 1))
  })
})

describe('the page record', () => {
  const now = 1e12
  const host = addPad(newHost(counter(1)), PAD, now)
  it('starts with a new room and takes pads up to MAX_PADS', () => {
    expect(host.pads).toEqual([{ id: PAD.id, key: PAD.key, name: '', added: now, seen: 0, inst: '' }])
    let r = newHost(counter(3))
    for (let i = 0; i < MAX_PADS; i++) r = addPad(r, newPad(counter(10 + i * 30)), now)
    expect(r.pads).toHaveLength(MAX_PADS)
    expect(addPad(r, newPad(counter(200)), now)).toBeNull()
    expect(addPad({ v: 2 }, PAD, now)).toBeNull()
  })
  it('drops malformed and duplicate entries, and caps the list', () => {
    const pads = [PAD, { ...PAD }, { id: 'bad', key: PAD.key }, null, ...Array.from({ length: 8 }, (_, i) => newPad(counter(50 + i * 30)))]
    const r = checkHost({ v: 1, room: ROOM, pads: pads.map(p => p && { ...p, name: ' a\nb ', added: -1, seen: 'x', inst: 'nope' }) })
    expect(r.pads).toHaveLength(MAX_PADS)
    expect(r.pads[0]).toEqual({ id: PAD.id, key: PAD.key, name: 'a b', added: 0, seen: 0, inst: '' })
    expect(checkHost({ v: 1, room: ROOM })).toEqual({ v: 1, room: ROOM, pads: [] })
    expect(checkHost({ v: 1, room: 'x' })).toBeNull()
    expect(checkHost(null)).toBeNull()
  })
  it('admits the first phone once within the claim window, then only that phone', () => {
    expect(admit(host, PAD.id, INST, now + 1)).toBe('claim')
    expect(admit(host, PAD.id, INST, now + CLAIM_MS)).toBe('used') // ran out
    expect(admit(host, PAD.id, 'bad', now + 1)).toBe('used')
    expect(admit(host, 'AAAAAAAA', INST, now)).toBe('gone')
    const claimed = seenPad(host, PAD.id, INST, 'Pixel', now + 5)
    expect(claimed.pads[0]).toMatchObject({ inst: INST, name: 'Pixel', seen: now + 5 })
    expect(admit(claimed, PAD.id, INST, now + 10 * CLAIM_MS)).toBe('ok')
    expect(admit(claimed, PAD.id, INST2, now)).toBe('used')
  })
  it('keeps the old name when the phone gives none, and ignores a bad install id', () => {
    const named = seenPad(host, PAD.id, INST, 'Pixel', now)
    expect(seenPad(named, PAD.id, INST, '', now).pads[0].name).toBe('Pixel')
    expect(seenPad(host, PAD.id, 'bad', 'x', now)).toEqual(host)
    expect(seenPad(null, PAD.id, INST, 'x', now)).toBeNull()
  })
  it('replaces an older pairing of the same phone', () => {
    const second = newPad(counter(150))
    let r = seenPad(host, PAD.id, INST, 'Pixel', now)
    r = addPad(r, second, now)
    r = seenPad(r, second.id, INST, 'Pixel', now + 1)
    expect(r.pads.map(p => p.id)).toEqual([second.id])
  })
  it('keeps the owner\'s rename when the phone connects again under its own name', () => {
    let r = seenPad(host, PAD.id, INST, 'Pixel', now)
    expect(seenPad(r, PAD.id, INST, 'Pixel 9', now + 1).pads[0].name).toBe('Pixel 9') // not renamed: the phone's own follows
    r = renamePad(r, PAD.id, 'Kitchen')
    expect(r.pads[0]).toMatchObject({ name: 'Kitchen', renamed: true })
    r = checkHost(JSON.parse(JSON.stringify(seenPad(r, PAD.id, INST, 'Pixel', now + 2)))) // stored and read back
    expect(r.pads[0]).toMatchObject({ name: 'Kitchen', renamed: true, seen: now + 2 })
    r = renamePad(r, PAD.id, '  ') // cleared: the phone's own name comes back
    expect(r.pads[0].renamed).toBeUndefined()
    expect(seenPad(r, PAD.id, INST, 'Pixel', now + 3).pads[0].name).toBe('Pixel')
    expect(checkHost({ v: 1, room: ROOM, pads: [{ ...PAD, name: 'x', renamed: 'yes' }] }).pads[0].renamed).toBeUndefined()
    expect(renamePad(r, 'AAAAAAAA', 'x')).toEqual(r)
  })
  it('renames, removes and sweeps out unused links that ran out', () => {
    expect(renamePad(host, PAD.id, ' Kitchen ').pads[0].name).toBe('Kitchen')
    expect(renamePad(null, PAD.id, 'x')).toBeNull()
    expect(dropPad(host, PAD.id).pads).toEqual([])
    expect(sweepPads(host, now + CLAIM_MS - 1).pads).toHaveLength(1)
    expect(sweepPads(host, now + CLAIM_MS).pads).toHaveLength(0)
    expect(sweepPads(seenPad(host, PAD.id, INST, '', now), now + 99 * CLAIM_MS).pads).toHaveLength(1)
  })
})

describe('the phone record', () => {
  it('always has an install id', () => {
    const r = checkPhone(null, counter(7))
    expect(isInst(r.inst)).toBe(true)
    expect(r).toMatchObject({ v: 1, name: '', buzz: true, tvs: [] })
    expect(checkPhone({ v: 1, buzz: false }).buzz).toBe(false)
    expect(checkPhone({ v: 1, buzz: 'no' }).buzz).toBe(true)
    expect(checkPhone({ v: 1, inst: INST, name: ' me ', tvs: [] }).inst).toBe(INST)
    expect(checkPhone({ v: 1, inst: INST, name: ' me ' }).name).toBe('me')
  })
  it('adds a page first, replaces one of the same room, and caps the list', () => {
    let r = checkPhone({ v: 1, inst: INST })
    r = addTv(r, { room: ROOM, ...PAD }, 1)
    r = usedTv(r, ROOM, 'Living room', 2)
    const fresh = newPad(counter(170))
    r = addTv(r, { room: ROOM, ...fresh }, 3)
    expect(r.tvs).toEqual([{ room: ROOM, ...fresh, name: 'Living room', used: 3, was: { ...PAD, name: 'Living room', used: 2 } }])
    expect(checkPhone(JSON.parse(JSON.stringify(r)))).toEqual(r)
    expect(usedTv(r, ROOM, '', 4).tvs).toEqual([{ room: ROOM, ...fresh, name: 'Living room', used: 4 }]) // it connected
    for (let i = 0; i < MAX_TVS + 2; i++) r = addTv(r, { room: newRoom(counter(i * 20 + 5)), ...PAD }, 10 + i)
    expect(r.tvs).toHaveLength(MAX_TVS)
    expect(r.tvs.some(t => t.room === ROOM)).toBe(false) // the least recently used made room
  })
  describe('a pairing taken back', () => {
    const room = i => newRoom(counter(i * 20 + 7)); const [A, B, C] = [1, 2, 3].map(room)
    const list = (...x) => x.reduce((r, [room, used, name = '']) => usedTv(addTv(r, { room, ...PAD }, used), room, name, used), checkPhone({ v: 1, inst: INST }))
    const add = (r, room, used) => { const p = { room, ...newPad(counter(200)) }; const n = addTv(r, p, used); return [n, addedTv(r, n, p)] }
    const rooms = r => r.tvs.map(t => t.room)
    it('leaves what another window paired and renamed meanwhile', () => {
      const [r, was] = add(list([C, 1, 'Den']), A, 5)
      const now = usedTv(addTv(r, { room: B, ...PAD }, 6), C, 'Attic', 2)
      const back = withoutAdded(now, was)
      expect(rooms(back)).toEqual([B, C]); expect(back.tvs[1].name).toBe('Attic')
    })
    it('gives back the older pairing with the same Mote', () => {
      const old = list([A, 1, 'Den'], [B, 2]); const [r, was] = add(old, A, 5)
      expect(withoutAdded(r, was)).toEqual(old)
    })
    it('and one it pushed out, unless its place was taken since', () => {
      const full = list(...Array.from({ length: MAX_TVS }, (_, i) => [room(10 + i), i + 1])); const [r, was] = add(full, A, 50)
      expect(rooms(r)).not.toContain(room(10)); expect(withoutAdded(r, was)).toEqual(full)
      const taken = { ...r, tvs: [...r.tvs, addTv(null, { room: B, ...PAD }, 60).tvs[0]].slice(-MAX_TVS) }
      if (!rooms(taken).includes(A)) taken.tvs[0] = r.tvs[0]
      const back = withoutAdded(taken, was); expect(back.tvs.length).toBeLessThanOrEqual(MAX_TVS); expect(rooms(back)).toContain(B)
    })
    it('the pairing that worked, however two windows that both paired with it are refused', () => {
      const old = list([A, 1, 'Den']); const one = { room: A, ...newPad(counter(200)) }; const two = { room: A, ...newPad(counter(210)) }
      const r1 = addTv(old, one, 5); const r2 = addTv(r1, two, 6); const w1 = addedTv(old, r1, one); const w2 = addedTv(r1, r2, two)
      for (const order of [[w1, w2], [w2, w1]]) expect(order.reduce(withoutAdded, r2)).toEqual(old)
      const same = addTv(r1, one, 6) // the same link in both
      expect(withoutAdded(withoutAdded(same, w1), addedTv(r1, same, one))).toEqual(old)
    })
    it('none that never connected', () => {
      const r1 = addTv(null, { room: A, ...PAD }, 1); const p = { room: A, ...newPad(counter(200)) }; const r2 = addTv(r1, p, 2)
      expect(rooms(withoutAdded(r2, addedTv(r1, r2, p)))).toEqual([])
    })
    it('nothing, when that Mote was forgotten or paired anew elsewhere', () => {
      const [r, was] = add(list([A, 1]), A, 5)
      expect(rooms(withoutAdded(forgetTv(r, A), was))).toEqual([])
      const anew = addTv(r, { room: A, ...newPad(counter(90)) }, 7); expect(withoutAdded(anew, was)).toEqual(anew)
    })
  })
  it('readPhone: a new record when nothing is stored, null when it cannot be read', () => {
    const r = addTv({ v: 1, inst: INST }, { room: ROOM, ...PAD }, 1)
    expect(readPhone(JSON.stringify(r))).toEqual(r)
    expect(readPhone(null).tvs).toEqual([])
    for (const bad of ['', '{"v":1,', '7', '{"v":2}', '{"v":1,"inst":3}', '[]']) expect(readPhone(bad), bad).toBeNull()
  })
  it('readPhone: a damaged install id is replaced, and the pairings and the name stay', () => {
    const r = addTv({ v: 1, inst: INST, name: 'me' }, { room: ROOM, ...PAD }, 1)
    for (const inst of [undefined, 3, 'x']) {
      const got = readPhone(JSON.stringify({ ...r, inst }))
      expect(got).toEqual({ ...r, inst: got.inst }); expect(isInst(got.inst)).toBe(true)
    }
  })
  it('moves a used page first, and forgets one', () => {
    const other = newRoom(counter(33))
    let r = addTv(addTv({ v: 1, inst: INST }, { room: ROOM, ...PAD }, 1), { room: other, ...PAD }, 2)
    expect(r.tvs.map(t => t.room)).toEqual([other, ROOM])
    r = usedTv(r, ROOM, '', 5)
    expect(r.tvs.map(t => t.room)).toEqual([ROOM, other])
    expect(usedTv(r, newRoom(counter(99)), 'x', 6)).toEqual(r)
    expect(forgetTv(r, ROOM).tvs.map(t => t.room)).toEqual([other])
  })
  it('drops malformed and duplicate pages', () => {
    const r = checkPhone({ v: 1, inst: INST, tvs: [{ room: ROOM, ...PAD }, { room: ROOM, ...PAD }, { room: 'x' }, null] })
    expect(r.tvs).toHaveLength(1)
    const many = Array.from({ length: 12 }, (_, i) => ({ room: newRoom(counter(i * 20 + 1)), ...PAD }))
    expect(checkPhone({ v: 1, inst: INST, tvs: many }).tvs).toHaveLength(MAX_TVS)
  })
})

describe('the phone\'s surface (surf)', () => {
  it('starts a new install on the touchpad', () => {
    expect(checkPhone(null).surf).toBe('pad')
    expect(checkPhone({ v: 2 }).surf).toBe('pad') // nothing usable: a new install
    expect(surfOf(checkPhone(null))).toBe('pad')
  })
  it('loads a record from before surf existed unchanged: it keeps the ring it had', () => {
    const old = { v: 1, inst: INST, name: 'kitchen phone', buzz: false, tvs: [{ room: ROOM, id: PAD.id, key: PAD.key, name: 'Living room', used: 1700000000000 }] }
    const r = checkPhone(JSON.parse(JSON.stringify(old)))
    expect(r).toEqual(old)
    expect(JSON.stringify(checkPhone(JSON.parse(JSON.stringify(r))))).toBe(JSON.stringify(r)) // and saved again as it was
    expect(surfOf(r)).toBe('ring')
  })
  it('keeps a choice made, and drops one it does not know', () => {
    expect(checkPhone({ v: 1, inst: INST, surf: 'ring' }).surf).toBe('ring')
    expect(checkPhone({ v: 1, inst: INST, surf: 'pad' }).surf).toBe('pad')
    expect('surf' in checkPhone({ v: 1, inst: INST, surf: 'wheel' })).toBe(false)
    expect(surfOf({ surf: 'wheel' })).toBe('ring')
    expect(surfOf(null)).toBe('ring')
    expect(addTv(checkPhone({ v: 1, inst: INST, surf: 'ring' }), { room: ROOM, ...PAD }, 5).surf).toBe('ring')
  })
  it('cleans a line to any length', () => {
    expect(cleanLine(' a\n\u202eb ', 10)).toBe('a b')
    expect(cleanLine('x'.repeat(80), 64)).toHaveLength(64)
  })
})