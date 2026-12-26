import { describe, it, expect } from 'vitest'
import { moteMark, markFacts, markHold, overDue, MARK_KEEP, MARK_HOLD, MARK_NAME, MARK_STALE, OVER_FOR, OVER_QUIET } from '../js/motemark.js'
import { MOTE_GIVING_FOR } from '../js/stages.js'

describe('moteMark', () => {
  it('is not there when no Mote holds any of it', () => {
    expect(moteMark()).toBeNull()
    expect(moteMark({ name: 'Den' })).toBeNull()
  })
  it('stands by, then sends, by name', () => {
    expect(moteMark({ attached: true, name: 'Den' })).toEqual({ state: 'by', text: 'Den', words: 'Den, holds part of this', said: 'Den holds part of this and is not sending now.' })
    expect(moteMark({ attached: true, giving: true, name: 'Den' })).toEqual({ state: 'giving', text: 'Den', words: 'Den, sending this', said: 'Den is sending this.' })
  })
  it('says "your other Mote" when it cannot be told which', () => {
    for (const name of ['', '   ', null, undefined, 7]) {
      const m = moteMark({ attached: true, giving: true, name })
      expect(m.text).toBe('your other Mote')
      expect(m.said).toBe('Your other Mote is sending this.')
    }
    expect('your other Mote'.length).toBeLessThanOrEqual(MARK_NAME)
  })
  it('cuts a long name to 16 characters, never inside a character, and keeps it whole in the words', () => {
    expect(moteMark({ attached: true, name: 'a'.repeat(16) }).text).toBe('a'.repeat(16))
    const m = moteMark({ attached: true, giving: true, name: 'The upstairs study computer' })
    expect(m.text).toBe('The upstairs st…')
    expect([...m.text]).toHaveLength(MARK_NAME)
    expect(m.words).toBe('The upstairs study computer, sending this')
    expect(m.said).toBe('The upstairs study computer is sending this.')
    expect(moteMark({ attached: true, name: '𝒹'.repeat(20) }).text).toBe('𝒹'.repeat(15) + '…')
    expect(moteMark({ attached: true, name: 'abcdefghijklmn opqrst' }).text).toBe('abcdefghijklmn…') // no space before the ellipsis
  })
})

describe('markHold', () => {
  const run = (steps, playing = false) => { let s = null; const out = []; for (const [t, facts] of steps) { s = markHold(s, facts, t * 1000, playing); out.push(s && (s.giving ? 'giving' : 'by')) } return out }
  const by = { attached: true }; const gives = { attached: true, giving: true }; const none = {}
  it('comes as soon as a Mote holds a piece, and not before', () => {
    expect(run([[0, none], [1, by], [2, gives]])).toEqual([null, 'by', 'giving'])
  })
  it('leaves only 30 s after the Mote let go, counted from when that was seen', () => {
    expect(run([[0, by], [10, none], [10 + MARK_KEEP - 0.1, none], [10 + MARK_KEEP, none]])).toEqual(['by', 'by', 'by', null])
    // back in time: the count starts over
    expect(run([[0, by], [10, none], [30, by], [45, none], [74, none], [75, none]])).toEqual(['by', 'by', 'by', 'by', 'by', null])
  })
  it('leaves at once when playing from your other Motes is turned off, but the bridge has the last word', () => {
    expect(run([[0, gives], [1, { off: true }]])).toEqual(['giving', null])
    // the page read the settings before they were turned on elsewhere: a Mote attached proves them on
    expect(run([[0, { attached: true, off: true }]])).toEqual(['by'])
  })
  it('in the loader sends exactly as long as moteWatch says', () => {
    expect(run([[0, gives], [0.25, by]])).toEqual(['giving', 'by'])
  })
  it('while the film plays, sends until 60 s after the last piece', () => {
    // moteWatch itself already lasts MOTE_GIVING_FOR s after a piece
    const last = MARK_HOLD - MOTE_GIVING_FOR
    expect(run([[0, by], [1, gives], [1 + last - 0.1, by], [1 + last, by]], true)).toEqual(['by', 'giving', 'giving', 'by'])
    expect(run([[0, by], [100, by]], true)).toEqual(['by', 'by']) // never gave: never filled
  })
})

describe('overDue', () => {
  const run = steps => { let s = null; return steps.map(([t, facts]) => { s = overDue(s, facts, t * 1000); return s.on }) }
  const fill = { fill: true }
  it('shows for 4 s when playback starts with a Mote sending', () => {
    expect(run([[0, { ...fill, giving: true }], [OVER_FOR - 0.1, { ...fill, giving: true }], [OVER_FOR, { ...fill, giving: true }], [60, { ...fill, giving: true }]])).toEqual([true, true, false, false])
    expect(run([[0, fill], [1, { ...fill, giving: true }]])).toEqual([false, false]) // it began a moment later: the next pause says it
  })
  it('shows while paused', () => {
    expect(run([[0, fill], [20, { ...fill, paused: true }], [500, { ...fill, paused: true }], [501, fill]])).toEqual([false, true, true, false])
  })
  it('shows again only after 5 minutes without a piece', () => {
    const g = { ...fill, giving: true }
    expect(run([[0, g], [10, fill], [OVER_QUIET - 1, g]])).toEqual([true, false, false])
    expect(run([[0, g], [10, fill], [OVER_QUIET, g], [OVER_QUIET + OVER_FOR, g]])).toEqual([true, false, true, false])
    expect(run([[0, fill], [OVER_QUIET, g]])).toEqual([false, true])
  })
  it('is never there while the header is', () => {
    expect(run([[0, { giving: true }], [1, { giving: true, paused: true }], [OVER_QUIET * 3, { giving: true }]])).toEqual([false, false, false])
    expect(overDue(null, undefined, 0).on).toBe(false)
  })
})

describe('markFacts: what the mark goes by', () => {
  const on = { attached: true, pieces: 4, bytes: 4 }
  const T = 100000
  it('a Mote holds part of the torrent, and maybe sends', () => {
    expect(markFacts({ fromMotes: on, at: T }, T)).toEqual({ attached: true, giving: false, off: false, whole: false })
    expect(markFacts({ fromMotes: on, at: T, giving: true }, T)).toMatchObject({ attached: true, giving: true })
    for (const fromMotes of [null, undefined, { attached: false }, { attached: 'yes' }, 5]) expect(markFacts({ fromMotes, at: T }, T).attached).toBe(false)
  })
  it('an answer older than MARK_STALE s is a bridge that went away; a live one is never old', () => {
    expect(MARK_STALE).toBe(15)
    expect(markFacts({ fromMotes: on, at: T }, T + 14999).attached).toBe(true)
    expect(markFacts({ fromMotes: on, at: T }, T + 15000).attached).toBe(false)
    expect(markFacts({ fromMotes: { ...on, live: true }, at: 0 }, T).attached).toBe(true)
  })
  it('the setting counts only once it is known', () => {
    expect(markFacts({ on: null, fromMotesOn: undefined }, T).off).toBe(false)
    expect(markFacts({ on: true, fromMotesOn: false }, T).off).toBe(true)
    expect(markFacts({ on: true, fromMotesOn: true }, T).off).toBe(false)
  })
  it('a file whole on disk gets nothing from anyone: no mark, though the Mote sends another file of the torrent', () => {
    const f = markFacts({ fromMotes: on, at: T, giving: true, whole: true }, T)
    expect(f).toEqual({ attached: false, giving: false, off: false, whole: true })
    expect(markHold(null, f, T)).toBeNull()
    expect(markHold(null, f, T, true)).toBeNull()
  })
  it('a file that becomes whole while it plays: hollow at once, then gone', () => {
    const playing = markHold(null, markFacts({ fromMotes: on, at: T, giving: true }, T), T, true)
    expect(playing.giving).toBe(true)
    const f = markFacts({ fromMotes: on, at: T, giving: true, whole: true }, T)
    const m = markHold(playing, f, T + 1000, true)
    expect(m).toMatchObject({ giving: false, lostAt: T + 1000 })
    expect(markHold(m, f, T + 1000 + MARK_KEEP * 1000, true)).toBeNull()
  })
})
