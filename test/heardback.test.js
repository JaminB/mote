import { describe, it, expect } from 'vitest'
import { createHeardBack, backRows, BACK } from '../js/heardback.js'
import { resumePlace, lastHeard } from '../js/listening.js'

const K = 'a'.repeat(40) + ':1'; const at = (T, more) => ({ T, started: true, finished: false, ...more })
/** A browser: the preference, the clock, and the recording's place as the library would have it. */
function browser () {
  const w = { text: undefined, now: 1000, place: null, last: 0 }
  w.back = createHeardBack({ pref: () => w.text, setPref: v => { w.text = v ?? undefined }, now: () => w.now })
  w.reload = () => { w.back = createHeardBack({ pref: () => w.text, setPref: v => { w.text = v ?? undefined }, now: () => w.now }) }
  // what app.js does around it: a place is kept unless a switch waits to be heard
  w.save = T => { if (w.back.pending) return; w.place = T; w.last = w.now; w.back.saved() }
  w.hear = (from, secs) => { for (let i = 0; i <= secs; i++) { w.now++; w.back.heard(i ? 1 : 0, from + i); w.save(from + i) } return from + secs }
  w.play = T => { w.back.plays(K, T, w.last, false); w.save(T) }
  return w
}

describe('the way back to the place heard', () => {
  it('a switch that never sounded leaves the place as it was, over a reload too', () => {
    const w = browser(); w.save(2784)
    w.back.switched(K, at(2784), w.last)
    expect([w.back.pending, w.back.first.T]).toEqual([true, 2784])
    w.save(840); w.back.heard(5, 840); w.save(840) // it stands at the new place, and does not move
    expect([w.place, w.text]).toEqual([2784, undefined])
    w.reload(); w.play(2784)
    expect([w.back.first, w.place]).toEqual([null, 2784])
  })
  it('once it played on, the place is the new one, and the old one is offered after a reload', () => {
    const w = browser(); w.save(2784)
    w.back.switched(K, at(2784), w.last); w.hear(840, 30)
    expect([w.place, w.back.pending, w.back.first.T]).toEqual([870, false, 2784])
    w.reload(); expect(w.back.first).toBe(null)
    w.now += 86400 * 3; w.play(810)
    expect(w.back.first).toMatchObject({ T: 2784, done: false })
    expect(w.back.take().T).toBe(2784)
    expect([w.back.first, w.text]).toEqual([null, undefined])
  })
  it('of a chain it is the first, also with a reload between, or a switch that failed', () => {
    const w = browser(); w.save(2784)
    w.back.switched(K, at(2784), w.last); w.hear(840, 20)
    w.back.switched(K, at(860), w.last); w.hear(770, 5)
    expect(w.back.first.T).toBe(2784)
    w.back.switched(K, at(775), w.last); w.back.switched(K, at(100), w.last)
    expect(w.back.first.T).toBe(2784)
    w.reload(); w.back.switched(K, at(775), w.last); w.hear(100, 3)
    expect(w.back.first.T).toBe(2784)
  })
  it('a finished recording stays finished, or can be again', () => {
    const w = browser()
    w.back.switched(K, { T: 0, started: true, finished: true }, 0); w.hear(840, 5)
    expect(w.text).toMatch(/\|f\|/)
    w.reload(); w.play(840)
    expect(w.back.take()).toMatchObject({ T: null, done: true })
  })
  it('one that was heard on elsewhere since is out of date', () => {
    const w = browser(); w.save(2784)
    w.back.switched(K, at(2784), w.last); w.hear(840, 20)
    w.now += 5000; w.last = w.now // another device
    w.back.switched(K, at(28800), w.last); w.hear(900, 3)
    expect(w.back.first.T).toBe(28800)
    w.reload(); w.now += 100; w.last = w.now; w.play(30000)
    expect([w.back.first, w.text]).toEqual([null, undefined])
  })
  it('it goes after ten minutes of listening; another way of playing on counts as the reader\'s own', () => {
    const w = browser(); w.save(2784)
    w.back.switched(K, at(2784), w.last); w.back.plays(K, 5000, w.last, true)
    expect([w.back.pending, w.back.first.T]).toEqual([false, 2784])
    w.hear(5000, BACK.heard - 1); expect(w.back.first).not.toBe(null)
    w.hear(6000, 2); expect([w.back.first, w.text]).toEqual([null, undefined])
  })
  it('the ten minutes are counted over all visits, and then a switch goes back to the newest place', () => {
    const w = browser(); w.save(2784)
    w.back.switched(K, at(2784), w.last); let T = w.hear(840, 200)
    for (let i = 0; i < 2; i++) { w.reload(); w.now += 3600; w.play(T); expect(w.back.first.T).toBe(2784); T = w.hear(T, 180) }
    w.reload(); w.play(T); T = w.hear(T, 60)
    expect([w.back.first, w.text]).toEqual([null, undefined])
    w.back.switched(K, at(T), w.last); w.hear(100, 3)
    expect(w.back.first.T).toBe(T)
  })
  it('heard on elsewhere while it is paused here: no way back to the old place', () => {
    const w = browser(); w.save(2784)
    w.back.switched(K, at(2784), w.last); w.hear(840, 20)
    expect([w.back.newer(w.last, at(861)), w.back.first.T]).toEqual([false, 2784])
    w.last = w.now + 60
    expect([w.back.newer(w.last, at(9000)), w.back.first, w.text]).toEqual([true, null, undefined])
    // switched, not heard yet: the newer place is the one that is left
    w.now += 100; w.back.switched(K, at(9000), w.last); w.last += 60
    expect([w.back.newer(w.last, at(12000)), w.back.first.T, w.back.newer(w.last, at(12000))]).toEqual([true, 12000, false])
  })
  it('goes with its torrent', () => {
    const w = browser(); w.save(2784)
    w.back.switched('b'.repeat(40) + ':0', at(70), 0); w.hear(5, 3)
    w.back.switched(K, at(2784), w.last); w.hear(840, 3)
    w.back.tidy(h => h[0] !== K[0])
    expect([w.back.first, backRows(w.text).map(r => r.T)]).toEqual([null, [70]])
    w.back.tidy(() => false); expect(w.text).toBe(undefined)
  })
  it('nothing was heard: nothing to go back to. A place nobody knows neither', () => {
    const w = browser()
    for (const was of [{ T: null, started: false, finished: false }, at(null)]) { w.back.switched(K, was, 0); w.hear(840, 3); expect([w.back.first, w.text]).toEqual([null, undefined]) }
    w.back.switched(K, at(50), 0); expect(w.back.heard(1, null)).toBe(false); w.back.clear()
    expect([w.back.key, w.back.first, w.back.settle()]).toEqual([null, null, false])
  })
  it('three recordings at most, in a text that a preference can hold; anything else in it is nothing', () => {
    const w = browser()
    for (let i = 0; i < 5; i++) { w.now += 1e5; w.back.switched(String(i).repeat(40) + ':99999', at(360000), 0); w.hear(5, 3) }
    expect([w.text.length <= 200, backRows(w.text).map(r => r.k[0])]).toEqual([true, ['4', '3', '2'].slice(0, backRows(w.text).length)])
    expect(backRows('x|1|2|0,,' + K + '|-5|3|0,' + K + '|5|9,' + K + '|5|9|12')).toEqual([{ k: K, T: 5, done: false, at: 9, heard: 12 }])
    expect(backRows(null)).toEqual([])
  })
})
it('when it was last heard is the newest of all files', () => {
  const c = [{ dur: 10, pos: [5, 10, 70] }, { dur: 10, w: 90 }]
  expect([lastHeard(c), lastHeard([]), resumePlace(c, 90)]).toEqual([90, 0, { at: 0, t: 0 }])
})
