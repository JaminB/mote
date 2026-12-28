import { describe, expect, it } from 'vitest'
import { peersIcon, iconName, panelWords, pictureSide, panelPlace, KNOWN_AFTER, LEAVES_AFTER, MOVES_FOR, MOST, PAD, WORDS } from '../js/peersicon.js'

const f = (o = {}) => ({ key: 'a:0', bridge: true, known: true, whole: false, peers: 0, mote: null, down: 0, ...o })

describe('peersIcon', () => {
  it('is there while something is missing, with the bridge, also before anybody is found', () => {
    expect(peersIcon()(f(), 0)).toEqual({ shown: true, coming: false })
  })
  it('is not there for a file that is whole and shared with nobody', () => {
    const icon = peersIcon()
    for (const t of [0, KNOWN_AFTER, 60000]) expect(icon(f({ whole: true }), t).shown).toBe(false)
  })
  it('is there for a whole file that somebody shares', () => {
    expect(peersIcon()(f({ whole: true, peers: 2 }), 0)).toEqual({ shown: true, coming: false })
    expect(peersIcon()(f({ whole: true, mote: '' }), 0).shown).toBe(true)
  })
  it('without the bridge only shows peers of the page', () => {
    const icon = peersIcon()
    expect(icon(f({ bridge: false }), 0).shown).toBe(false)
    expect(icon(f({ bridge: false }), 60000).shown).toBe(false)
    expect(icon(f({ bridge: false, peers: 1 }), 60001).shown).toBe(true)
  })
  it('does not flash for a file from the disk before the bridge has said so', () => {
    const icon = peersIcon()
    expect(icon(f({ known: false }), 0).shown).toBe(false)
    expect(icon(f({ known: false }), KNOWN_AFTER - 1).shown).toBe(false)
    expect(icon(f({ whole: true }), KNOWN_AFTER).shown).toBe(false)
    const slow = peersIcon()
    slow(f({ known: false }), 0)
    expect(slow(f({ known: false }), KNOWN_AFTER).shown).toBe(true)
  })
  it('stays through a short time with nobody, then goes', () => {
    const icon = peersIcon()
    icon(f({ whole: true, peers: 1 }), 1000)
    expect(icon(f({ whole: true }), 1000 + LEAVES_AFTER - 1).shown).toBe(true)
    expect(icon(f({ whole: true }), 1000 + LEAVES_AFTER).shown).toBe(false)
  })
  it('starts anew with another file', () => {
    const icon = peersIcon()
    expect(icon(f({ peers: 3, down: 9 }), 1000)).toEqual({ shown: true, coming: true })
    expect(icon(f({ key: 'b:0', whole: true }), 1001)).toEqual({ shown: false, coming: false })
  })
  it('moves while data comes and a little longer, never when it is not there', () => {
    const icon = peersIcon()
    expect(icon(f({ down: 5 }), 0).coming).toBe(true)
    expect(icon(f(), MOVES_FOR - 1).coming).toBe(true)
    expect(icon(f(), MOVES_FOR).coming).toBe(false)
    expect(peersIcon()(f({ whole: true, down: 5 }), 0)).toEqual({ shown: false, coming: false })
  })
})

describe('the words', () => {
  it('name the icon by what goes on', () => {
    expect(iconName({ coming: true, whole: true })).toBe('Peers: data is coming in')
    expect(iconName({ whole: true })).toBe('Peers: all of it is here')
    expect(iconName()).toBe('Peers: nothing comes in now')
  })
  it('say who sends', () => {
    expect(panelWords({ peers: 3, down: 2 * 1048576 })).toEqual({ head: 'coming in', detail: '2.0 MB/s from 3 peers' })
    expect(panelWords({ peers: 1, mote: 'Desk', down: 2 * 1048576 }).detail).toBe('2.0 MB/s from Desk and 1 peer')
    expect(panelWords({ peers: 0, mote: '' })).toEqual({ head: 'waiting for data', detail: 'from your other Mote' })
    expect(panelWords({ down: 2 * 1048576 }).detail).toBe('2.0 MB/s') // nobody is counted: nobody is named
  })
  it('say what is missing', () => {
    expect(panelWords({ peers: 1 })).toEqual({ head: 'waiting for data', detail: '1 peer connected' })
    expect(panelWords({ opening: true })).toEqual({ head: 'finding peers', detail: '' })
    expect(panelWords()).toEqual({ head: 'no peers now', detail: '' })
  })
  it('do not say that a whole file still comes in', () => {
    expect(panelWords({ whole: true, peers: 2 })).toEqual({ head: 'all of it is here', detail: '2 peers connected' })
    expect(panelWords({ whole: true, peers: 2, down: 1048576 }).detail).toBe('the rest of the torrent: 1.0 MB/s from 2 peers')
  })
})

describe('the panel', () => {
  const room = { left: 16, top: 60, right: 374, bottom: 700 }
  it('has the loader picture’s size where there is room', () => {
    expect(pictureSide(room)).toBe(MOST)
    expect(pictureSide({ ...room, top: 700 - 150 - 2 * PAD - WORDS })).toBe(150)
    expect(pictureSide({ ...room, right: 16 + 2 * PAD + 131 })).toBe(130)
  })
  it('is only words where a picture would be too small', () => {
    expect(pictureSide({ ...room, top: 700 - 111 - 2 * PAD - WORDS })).toBe(0)
  })
  it('stands at its icon, and never outside its room', () => {
    expect(panelPlace({ room, w: 200, h: 300, x: 200, up: true })).toEqual({ left: 100, top: 400 })
    expect(panelPlace({ room, w: 200, h: 300, x: 370, up: false })).toEqual({ left: 174, top: 60 })
    expect(panelPlace({ room, w: 200, h: 300, x: 20, up: true }).left).toBe(16)
    expect(panelPlace({ room, w: 200, h: 900, x: 20, up: true }).top).toBe(60)
  })
})
