import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import './intl.js'
import {
  checkWants, countsOf, nameWords, wantWords, goesWith, whenLine, noticeOf, questionOf, wayOf, pairFetchRow, roomChoices, ROOMS, forWhom,
  changeError, LIMITS, TEXT
} from '../js/wants.js'
import { checkNearby } from '../js/nearby.js'
import { panelModel, checkSnapshot } from '../js/downloads.js'
import { gateOf } from '../js/gate.js'

const H = 'a'.repeat(40)
const rid = n => n.toString(16).padStart(16, '0')
const line = (n, over = {}) => ({ rid: rid(n), pid: 'p0000001', who: 'Pocket phone', h: H, said: 'Sintel', real: null, len: 1e9, at: 1767000000 + n, state: 'fetching', why: null, done: 0, total: null, taken: false, here: false, ...over })
const view = (lines, over = {}) => checkWants({ wait: lines.filter(l => l?.state === 'wait').length, new: 0, wants: lines, left: [], ...over })
const row = over => view([line(1, over)]).rows[0]
const WHY = ['refused', 'private', 'room', 'full', 'nofiles', 'nodetails', 'expired', 'removed', 'cleared', 'off', 'withdrawn']
const ALL = [['wait', null], ['line', 'turn'], ['line', 'held'], ['details', null], ['details', 'held'], ['fetching', null], ['fetching', 'held'], ['there', null], ...WHY.map(w => ['no', w])]

describe('checkWants', () => {
  it('reads what the bridge says, the newest first', () => {
    const v = view([line(1), line(2, { real: 'Sintel (2010)', state: 'there', done: 5, total: 5, here: true })], { new: 2, left: [{ h: H, n: 'Tears of Steel', bytes: 7 }] })
    expect(v).toMatchObject({ wait: 0, new: 2, left: [{ hash: H, name: 'Tears of Steel', bytes: 7 }] })
    expect(v.rows.map(l => l.rid)).toEqual([rid(2), rid(1)])
    expect(v.rows[0]).toEqual({ rid: rid(2), hash: H, state: 'there', why: null, name: 'Sintel (2010)', said: 'Sintel', who: 'Pocket phone', done: 5, total: 5, at: 1767000002, len: 1e9, taken: false, here: true })
  })
  it('refuses a line that is not one of the bridge’s', () => {
    for (const bad of [{ state: 'soon' }, { state: 'constructor' }, { why: 'held', state: 'there' }, { state: 'no' }, { state: 'line' }, { why: 'nope', state: 'no' }, { done: 9, total: 8 }, { total: -1 }, { rid: 'x' }, { rid: rid(1) + '0' }, { rid: null }, { h: H.toUpperCase() }]) {
      expect(view([line(1, bad), line(2)]).rows.map(l => l.rid), JSON.stringify(bad)).toEqual([rid(2)])
    }
    expect(view([null, 7, [], 'x']).rows).toEqual([])
    for (const bad of [null, [], {}, { wants: [] }, { wants: {}, left: [] }, 'x']) expect(checkWants(bad)).toBe(null)
  })
  it('has its bounds', () => {
    const v = view(Array.from({ length: LIMITS.rows + 9 }, (_, n) => line(n)), { left: Array.from({ length: LIMITS.left + 9 }, () => ({ h: H, n: 'x', bytes: 1 })) })
    expect([v.rows.length, v.left.length]).toEqual([LIMITS.rows, LIMITS.left])
  })
  it('takes a hostile name as text, short and in one direction', () => {
    const l = row({ who: '\u202e<img src=x>\n', said: '<b>\u202e' + 'x'.repeat(500), real: '' })
    expect(l.who).toBe('<img src=x>')
    expect(l.said).toBe('<b>' + 'x'.repeat(LIMITS.name - 3))
    expect(row({ who: null }).who).toBe(TEXT.gone)
    expect(row({ who: '\u200b' }).who).toBe(TEXT.gone)
    expect(nameWords(row({ said: '\u200b' }))).toBe(TEXT.noName)
    expect(nameWords(row({ said: 7 }))).toBe(TEXT.noName)
  })
  it('knows a bridge that cannot be asked', () => {
    for (const v of [undefined, null, 3, []]) expect(countsOf(v)).toBe(null)
    expect(countsOf({ wait: 1, new: '2' })).toEqual({ wait: 1, new: 0 })
  })
})

describe('what came of a request', () => {
  it('has words for every state and reason', () => {
    const said = ALL.map(([state, why]) => wantWords(row({ state, why })).words)
    expect(new Set(said).size).toBe(ALL.length - 2) // a pause has one word wherever it falls
    for (const w of said) expect(w).toMatch(/^[a-z][^<>]+$/)
    expect(wantWords(row({ done: 57, total: 100 })).words).toBe('downloading · 57 %')
    expect(wantWords(row({ state: 'no', why: 'room' })).words).toBe('not downloaded: larger than what you allow Pocket phone')
  })
  it('says what a request waits for', () => {
    const held = row({ why: 'held', done: 1, total: 4 })
    expect(wantWords(held).words).toBe('waits · 25 % · your own watching and downloads go first')
    expect(wantWords(held, { closed: { word: 'stopped' } }).words).toBe('waits · 25 % · no torrent runs now')
  })
  it('shows one that was taken back, with nothing to press', () => {
    expect(wantWords(row({ state: 'no', why: 'withdrawn' }))).toEqual({ words: 'taken back by Pocket phone', press: [] })
  })
  it('offers what can be done, no before allow', () => {
    const press = over => wantWords(row(over)).press.join()
    expect(press({ state: 'wait' })).toBe('no,allow')
    expect(press({ state: 'line', why: 'turn' })).toBe('remove')
    expect(press({})).toBe('keep,remove')
    expect(press({ state: 'there' })).toBe('play,keep,remove')
    expect(press({ state: 'there', taken: true })).toBe('play,remove')
    expect(press({ state: 'no', why: 'full' })).toBe('remove')
  })
  it('takes no data of the owner’s along with a removal', () => {
    expect(goesWith(row({ state: 'there', done: 5, total: 5, here: true }))).toBe(5)
    expect(goesWith(row({ state: 'there', done: 5, total: 5, taken: true, here: true }))).toBe(0)
    expect(goesWith(row({ state: 'line', why: 'turn', done: 5 }))).toBe(0)
  })
  it('puts the other device’s words in quotes until the real name is known', () => {
    expect(nameWords(row())).toBe('“Sintel”')
    expect(nameWords(row({ real: 'Sintel (2010)' }))).toBe('Sintel (2010)')
    expect(whenLine(row({ at: 1767000000 }), 'in line')).toBe('Pocket phone · 29 Dec · in line')
    expect(whenLine(row({ at: 0 }), 'in line')).toBe('Pocket phone · in line')
  })
})

describe('the notice', () => {
  it('comes for what began since the owner looked, and names who', () => {
    const lines = [line(1, { who: 'Den' }), line(2), line(3, { state: 'no', why: 'withdrawn', who: 'Den' })]
    expect(noticeOf(view(lines, { new: 1 }))).toEqual({ who: 'Pocket phone', n: 1, title: 'Pocket phone downloads on this Mote', text: '1 since you last looked' })
    expect(noticeOf(view(lines, { new: 2 })).title).toBe('Pocket phone and others download on this Mote')
    expect(noticeOf(view(lines))).toBe(null)
    expect(noticeOf(view([], { new: 1 }))).toBe(null)
    expect(noticeOf(null)).toBe(null)
  })
  it('never lies over a film, and goes once it was seen here', () => {
    const v = view([line(1)], { new: 1 })
    for (const o of [{ fullscreen: true }, { film: true }, { seen: 1 }]) expect(noticeOf(v, o)).toBe(null)
    expect(noticeOf(v, { seen: 0 })).not.toBe(null)
  })
})

describe('the question of a device that has to ask each time', () => {
  const waits = [line(1, { state: 'wait' }), line(2, { state: 'wait', who: 'Den', said: 'Tears of Steel' }), line(3)]
  it('comes one at a time, the oldest first, and says how many more', () => {
    expect(questionOf(view(waits), { own: true })).toEqual({ rid: rid(1), who: 'Pocket phone', title: 'Pocket phone asks to download here', said: '“Sintel”', size: '954 MB', later: '', more: 'and 1 more', buttons: ['no', 'allow'] })
    expect(questionOf(view(waits.slice(1)), { own: true })).toMatchObject({ who: 'Den', more: '' })
  })
  it('is not there by default, and not over a film in full screen', () => {
    expect(questionOf(view([line(1), line(2, { state: 'line', why: 'turn' })]), { own: true })).toBe(null)
    expect(questionOf(view(waits), { own: true, fullscreen: true })).toBe(null)
    expect(questionOf(null)).toBe(null)
  })
  it('has no button away from the computer Mote runs on', () => expect(questionOf(view(waits)).buttons).toEqual([]))
  it('says when it starts later, and no size where none was said', () => {
    expect(questionOf(view([line(1, { state: 'wait', len: null })]), { closed: true })).toMatchObject({ later: TEXT.later, size: '' })
  })
})

describe('what a device may', () => {
  const pair = over => checkNearby({ available: true, pairs: [{ pid: 'p0000001', name: 'Pocket phone', ip: '192.168.1.9', made: 5, ...over }] }).pairs[0]
  const on = { own: true }
  it('is off, with no question and no limit, until the owner says more', () => {
    expect(pair()).toMatchObject({ fetch: false, fetchAsk: false, fetchRoom: null })
    expect(pair({ fetch: 1, fetchAsk: 'true', fetchRoom: 7 })).toMatchObject({ fetch: false, fetchAsk: false, fetchRoom: null })
    expect(pairFetchRow(pair(), on)).toMatchObject({ box: { on: false }, more: null, locked: '' })
    const m = pairFetchRow(pair({ fetch: true }), on)
    expect(m).toMatchObject({ box: { on: true }, more: { ask: { on: false }, room: { value: '' } } })
    expect(m.more.room.choices[0]).toEqual({ value: '', label: 'no limit' })
  })
  it('says what the press means, before it and after', () => {
    const before = pairFetchRow(pair(), on).sentence
    expect(before).toBe(pairFetchRow(pair({ fetch: true }), on).sentence)
    expect(before).toBe('Whatever torrent Pocket phone chooses then starts here at once, without asking you. This Mote joins those torrents under its own address and uploads while it downloads. They use free room in this Mote’s cache. They never push out anything you keep, are watching or have not watched yet. Old things you have watched may go to make room. Everything it asks for is listed under “asked of this Mote”.')
  })
  it('says that it waits for a yes where that is set', () => {
    const { sentence } = pairFetchRow(pair({ fetch: true, fetchAsk: true }), on)
    expect(sentence).toMatch(/^Whatever torrent Pocket phone chooses waits for your yes\. /)
    expect(sentence).not.toMatch(/without asking/)
    expect(pairFetchRow(pair({ fetchAsk: true }), on).sentence).toMatch(/without asking/) // off: what the press would do
  })
  it('names the way torrents leave this Mote', () => {
    const gate = over => gateOf({ gate: { v: 1, way: 'direct', can: { stop: true }, editable: true, ...over } })
    expect(wayOf(null)).toBe('direct')
    expect(wayOf(gate())).toBe('direct')
    expect(wayOf(gate({ way: 'vpn' }))).toBe('vpn')
    expect(wayOf(gate({ way: 'proxy' }))).toBe('proxy')
    expect(pairFetchRow(pair(), { ...on, way: 'vpn' }).sentence).toContain('joins those torrents through your VPN')
    expect(pairFetchRow(pair(), { ...on, way: 'proxy' }).sentence).toContain('joins those torrents through your proxy')
  })
  it('is not offered to a device that was not acknowledged', () => expect(pairFetchRow(pair({ new: true }), on)).toBe(null))
  it('is locked away from the computer Mote runs on', () => expect(pairFetchRow(pair()).locked).toBe(TEXT.elsewhere))
  it('has the limits the bridge takes', () => {
    const rust = /const ROOMS: \[u64; 6\] = \[([\s\S]*?)\]/.exec(readFileSync(new URL('../bridge/src/nearby.rs', import.meta.url), 'utf8'))[1]
    expect(rust.match(/\d+/g).filter(n => n !== '30').map(Number)).toEqual(ROOMS.map(n => n / 2 ** 30))
    expect(roomChoices().map(c => c.value)).toEqual(['', ...ROOMS.map(String)])
    expect(pair({ fetchRoom: ROOMS[1] }).fetchRoom).toBe(ROOMS[1])
  })
})

describe('around it', () => {
  it('names the device in "fetching now"', () => {
    expect(forWhom(['Pocket phone', 'Den', 'Den', 7, '\u202e'])).toBe('for Pocket phone, Den')
    for (const v of [null, undefined, 'x', []]) expect(forWhom(v)).toBe('')
    const snap = checkSnapshot({ at: 1, streamFirst: false, starved: false, quiet: false, down: 0, up: 0, held: 0, items: [{ infoHash: H, name: 'Sintel', state: 'live', peers: 0, down: 0, up: 0, have: 0, length: 9, eta: null, more: 0, files: [] }, { infoHash: 'b'.repeat(40), name: 'x', state: 'resolving', since: 3, files: [] }] })
    const lines = asked => panelModel(snap, { asked }).groups.map(g => g.line)
    expect(lines(() => 'for Den').every(l => l.startsWith('for Den · '))).toBe(true)
    expect(lines(() => '')).toEqual(lines())
  })
  it('says why a change was not taken', () => {
    expect(changeError(403)).toBe(TEXT.elsewhere)
    expect(changeError(404)).toBe(TEXT.over)
    expect([changeError(500, 'x'), changeError(0)]).toEqual(['x', 'The bridge did not answer.'])
  })
  it('takes the data along only when told', () => {
    const src = readFileSync(new URL('../js/bridge.js', import.meta.url), 'utf8')
    expect(src).toContain("remove: (id, data = false) => pcall('/wants/' + encodeURIComponent(id) + (data ? '?data=1' : ''), { method: 'DELETE' })")
  })
  it('promises nothing', () => {
    expect(readFileSync(new URL('../js/wants.js', import.meta.url), 'utf8').replace('it is a private torrent', '').replace(/^.*'?private'?[,:].*$/gm, '')).not.toMatch(/\b(safe|private|anonymous)\b/i)
  })
})
