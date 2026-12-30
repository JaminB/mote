import { describe, it, expect } from 'vitest'
import { netWait, whoWords, lineWords, WAIT_STALL } from '../js/netwait.js'
import { dockState } from '../js/stages.js'

const who = '\u2068lowtide\u2069'
const base = { person: 'lowtide', net: 'Example' }
const probe = (word, text = '', status = 503) => ({ ok: false, status, word, text })
const row = (status, more = {}) => ({ status, place: null, ...more })

// every answer of the bridge for a file that is not here, and what the player says of it
describe('netWait', () => {
  it.each([
    ['in line with a place', { probe: probe('queued', 'in line, place 7') }, 'line', 'in line', `In line at ${who}, 7th.`],
    ['next', { probe: probe('queued', 'in line, place 0') }, 'line', 'in line', `Next in line at ${who}.`],
    ['in line, no place', { probe: probe('queued', 'in line') }, 'line', 'in line', `In line at ${who}.`],
    ['the list says where', { row: row('queued', { place: 3 }), probe: probe('queued', 'in line, place 9') }, 'line', 'in line', `In line at ${who}, 3rd.`],
    ['no answer yet', {}, 'asking', 'asking', `Asking ${who}.`],
    ['the bridge waits for the first word', { probe: { ok: false, status: 0 } }, 'asking', 'asking', `Asking ${who}.`],
    ['asking', { row: row('asking') }, 'asking', 'asking', `Asking ${who}.`],
    ['signing in', { probe: probe('connecting') }, 'signin', 'asking', 'Signing in to Example.'],
    ['off', { probe: probe('off') }, 'off', 'cannot play', 'Example is off.'],
    ['signed out', { probe: probe('signed-out') }, 'off', 'cannot play', 'You are not signed in to Example.'],
    ['refused sign-in', { probe: probe('refused') }, 'off', 'cannot play', 'You are not signed in to Example.'],
    ['no driver', { probe: probe('no-driver') }, 'off', 'cannot play', 'This bridge does not know Example.'],
    ['stopped by the gate', { probe: probe('stopped') }, 'stopped', 'stopped', 'Networks are stopped. Nothing is asked and nothing is sent.'],
    ['stopped in the list', { row: row('stopped') }, 'stopped', 'stopped', 'Networks are stopped. Nothing is asked and nothing is sent.'],
    ['the gate', { closed: true, probe: { ok: true, status: 206 } }, 'stopped', 'stopped', 'Networks are stopped. Nothing is asked and nothing is sent.'],
    ['too many reads', { probe: { ...probe('busy'), busy: true } }, 'busy', 'cannot play', 'The bridge has too many files open at once. Close another player or tab.'],
    ['paused', { row: row('paused') }, 'paused', 'paused', 'Paused under fetching now.'],
    ['not fetching', { probe: probe(null, '', 409) }, 'paused', 'paused', 'The bridge is not fetching this file.'],
    ['forgotten', { probe: probe(null, '', 404) }, 'gone', 'cannot play', 'The bridge no longer has this file.']
  ])('%s', (_, f, kind, label, detail) => expect(netWait({ ...base, ...f })).toMatchObject({ kind, label, detail }))

  it.each([
    ['offline', `${who} is not there now.`, true],
    ['refused', `${who} did not give it to you.`, false],
    ['full', `The line at ${who} is full.`, true],
    ['gone', `${who} does not have it any more.`, false],
    ['unreachable', `${who} cannot be reached.`, true],
    ['changed', `What ${who} sent was not what the list said.`, false],
    ['slow', `${who} has not answered for a while.`, true],
    ['cut', `The connection to ${who} was cut.`, true],
    ['limit', `${who} was asked for too much for now.`, true],
    ['disk', 'There is no room on this disk.', true],
    ['constructor', 'It could not be fetched.', true]
  ])('failed: %s', (why, detail, retry) => expect(netWait({ ...base, row: row('failed', { why }) })).toEqual({ kind: 'failed', label: 'cannot play', detail, retry, wait: false, warn: true }))

  it('nothing to say once its bytes can be had', () => {
    expect(netWait({ ...base, whole: true, row: row('failed') })).toBe(null)
    expect(netWait({ ...base, probe: { ok: true, status: 206 } })).toBe(null)
    expect(netWait({ ...base, probe: { ok: true, status: 206 }, row: row('fetching') })).toBe(null)
  })
  it('in the middle: a short gap says nothing, a long one does, and a place in a line', () => {
    const f = { ...base, row: row('fetching') }
    expect(netWait({ ...f, idle: 0 })).toBe(null)
    expect(netWait({ ...f, idle: WAIT_STALL })).toMatchObject({ kind: 'slow', detail: `No bytes from ${who} for a while.`, retry: true, warn: true })
    expect(netWait({ ...base, row: row('queued', { place: 2 }), idle: 1 })).toMatchObject({ kind: 'line', detail: `In line at ${who}, 2nd.` })
    expect(netWait({ ...base, row: row('failed', { why: 'cut' }), idle: 1 })).toMatchObject({ kind: 'failed' })
  })
  it('no answer ever speaks of converting or of a format', () => {
    for (const word of ['queued', 'off', 'signed-out', 'refused', 'stopped', 'no-driver', 'connecting', 'busy', null]) {
      const w = netWait({ ...base, probe: probe(word, 'in line') })
      expect(w.label + w.detail).not.toMatch(/convert|format|browser/i)
    }
  })
  it('a name is one line, cut, and kept apart', () => {
    expect(whoWords('a\u202eb\nc')).toBe('\u2068a b c\u2069')
    expect(whoWords('x'.repeat(99))).toHaveLength(42)
    expect(whoWords('')).toBe('that person')
    expect(lineWords(11, 'a')).toBe('In line at a, 11th.')
  })
})

describe('the dock while a song of a network is waited for', () => {
  const net = netWait({ ...base, probe: probe('queued', 'in line, place 7') })
  it('says it, whatever the element and the converter hold', () => {
    const facts = { net, loaded: false, convert: { phase: 'failed', want: true } }
    expect(dockState(facts)).toMatchObject({ phase: 'buffer', busy: true, label: 'in line', detail: `In line at ${who}, 7th.`, warn: false })
  })
  it('a failure is said as one, not as a wait', () => {
    expect(dockState({ net: netWait({ ...base, row: row('failed', { why: 'gone' }) }) })).toMatchObject({ phase: 'error', busy: false, label: 'cannot play', warn: true })
  })
  it('without one the dock is as before', () => {
    expect(dockState({ net: null, convert: { phase: 'failed' } })).toEqual(dockState({ convert: { phase: 'failed' } }))
  })
})
