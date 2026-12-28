import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { about, setOrder, asked, hold, letCome, plays, failed, cameBack, leave, heldOf, rename } from '../js/docksong.js'
import { newOrder, next, queueAdd, passOf, upcoming } from '../js/playorder.js'
import { pack, unpack, hearAgain } from '../js/comeback.js'
import { entriesOf, everyEntry, idsAfter, keepPlace, spareNo, standAt } from '../js/listview.js'

const H = n => n.toString(16).padStart(40, '0')
const list = [1, 2, 3, 4].map(k => ({ id: H(k) + ':0', h: H(k), i: 0, by: 'a' }))
const from = n => newOrder('music', 1, list[n])
const file = s => ({ hash: s.h, idx: s.i })
const empty = () => ({ opening: null, kept: null, play: null, order: null, queue: [] })
const back = n => { const s = empty(); cameBack(s, from(n)); return s }

describe('which song the dock is about', () => {
  it('nothing, the one that came back, the one asked for, the one that plays', () => {
    const s = empty()
    expect(about(s)).toBeNull()
    cameBack(s, from(0))
    expect(about(s)).toMatchObject({ from: 'kept', h: H(1), order: s.kept.order })
    const order = from(1)
    asked(s, { ...file(list[1]), at: 1, order })
    expect(about(s)).toMatchObject({ from: 'opening', h: H(2), order })
    expect(s.kept).toBeNull()
    plays(s, file(list[1]), order)
    expect(about(s)).toEqual({ from: 'play', h: H(2), i: 0, order })
  })
  it('a pause holds what is on its way, play lets it go, and the next one asked for is not held', () => {
    const s = empty()
    hold(s, true); expect(s.opening).toBeNull()
    asked(s, { ...file(list[1]), order: from(1) }); const o = s.opening
    hold(s, true); expect(s.opening).toBe(o); expect(o.held).toBe(true); expect(about(s).h).toBe(H(2))
    hold(s, false); expect(o.held).toBe(false)
    hold(s, true); asked(s, { ...file(list[1]), order: from(1) }); expect(s.opening.held).toBeFalsy()
  })
  it('every play button lets what was held come, once, and touches nothing else', () => {
    const s = empty(); expect(letCome(s)).toBe(false)
    asked(s, { ...file(list[1]), order: from(1) }); expect(letCome(s)).toBe(false)
    hold(s, true); expect(letCome(s)).toBe(true); expect(s.opening.held).toBe(false); expect(letCome(s)).toBe(false)
    // app.js: the dock's button and a remote (toggleDock), a headset and a book's page (resumeDock), a plugin, the notification
    const app = readFileSync('js/app.js', 'utf8')
    expect(app).toMatch(/const toggleDock = \(\) => \{ if \(playComing\(\)\) return; /)
    expect(app).toMatch(/function resumeDock \(\) \{\n {2}if \(playComing\(\)\) return\n/)
    expect(app).toMatch(/resume: \(\) => \{ if \(!S\.play && !S\.opening\?\.held\) return false; resumeDock\(\)/)
    expect(app).toMatch(/'dock-toggle': \(\) => \{ if \(SB && onItsWay\(\) && !S\.opening\.held\) return false/)
    expect(app.match(/letCome\(/g)).toHaveLength(1)
    // the dock of a song on its way: its button can be pressed while the song is held, and only then
    const drawn = app.slice(app.indexOf('function drawOpening () {')).split('\n}\n')[0]
    expect(drawn).toContain("S.opening.held ? ib('play', 'Play when it is there', playComing, { cls: 'go' }) : ib('play', 'Loading', null, { cls: 'go', disabled: true })")
    expect(app.slice(app.indexOf('function rest (')).split('\n}\n')[0]).toMatch(/DO\.hold\(S, true\); renderDock\(\)/) // drawn again when it is held
  })
  it('what is opened again stays paused if it was', () => {
    const app = readFileSync('js/app.js', 'utf8')
    expect(app).toMatch(/for \(const x of again\) openAgain\(x\)/)
    const again = app.slice(app.indexOf('function openAgain (x) {')).split('\n}\n')[0]
    expect(again).toMatch(/openFile\(x\.hash, x\.idx, x\.order\)[^]*wantPlay = false[^]*x\.held\) DO\.hold\(S, true\)/)
  })
  it('a file played without having been announced ends the song that came back', () => {
    const s = back(0)
    plays(s, { hash: H(9), idx: 2 })
    expect(s.kept).toBeNull()
    expect(about(s)).toEqual({ from: 'play', h: H(9), i: 2, order: null })
  })
  it('a song asked for before the old one could come back stays', () => {
    const s = empty()
    asked(s, { ...file(list[1]), order: from(1) })
    cameBack(s, from(0))
    expect([s.kept, about(s).h]).toEqual([null, H(2)])
    plays(s, file(list[1]), s.opening.order)
    cameBack(s, from(0))
    expect(s.kept).toBeNull()
  })
  it('a book on its way leaves the song it follows', () => {
    const s = empty(); const order = from(0)
    plays(s, file(list[0]), order)
    asked(s, { hash: H(9), idx: 0, order: null })
    expect(about(s)).toMatchObject({ from: 'play', h: H(1) })
  })
  it('the order is set where it is read', () => {
    const s = back(0); const [a, b, c] = [from(1), from(2), from(3)]
    setOrder(s, a); expect(about(s).order).toBe(a)
    asked(s, { ...file(list[1]), order: a })
    setOrder(s, b); expect(about(s).order).toBe(b)
    plays(s, file(list[1]), b)
    setOrder(s, c); expect(about(s).order).toBe(c)
  })
})

describe('what was asked for did not come', () => {
  it('the song in the element stays, and next goes on past the lost one', () => {
    const s = empty(); const order = from(0)
    plays(s, file(list[0]), order)
    asked(s, { ...file(list[1]), order: next(list, order).order })
    failed(s)
    expect(about(s)).toMatchObject({ from: 'play', h: H(1), order: { now: { h: H(2) }, lost: { h: H(1) } } })
  })
  it('another press that failed changes nothing', () => {
    const s = empty(); const order = from(0)
    plays(s, file(list[0]), order)
    asked(s, { ...file(list[2]), order: from(2) })
    failed(s)
    expect(s.order).toBe(order)
  })
  it('the song that came back is there again, but not after Stop', () => {
    const s = back(0); const { kept } = s
    asked(s, { ...file(list[0]), order: kept.order })
    asked(s, { ...file(list[0]), order: kept.order }) // pressed twice
    failed(s)
    expect(s.kept).toBe(kept)
    asked(s, { ...file(list[1]), order: next(list, kept.order).order })
    failed(s)
    expect(s.kept.order).toMatchObject({ now: { h: H(2) }, lost: { h: H(1) } })
    asked(s, { ...file(list[1]), order: s.kept.order })
    failed(s, true)
    expect(about(s)).toBeNull()
  })
})

describe('torrents that left the library', () => {
  const gone = h => h === H(2)
  it('nothing of theirs, nothing said', () => {
    expect(leave(empty(), gone)).toBeNull()
    expect(leave(back(0), gone)).toBeNull()
  })
  it('their songs leave the queue and every order', () => {
    const s = empty(); const order = { ...from(0), back: [list[1]] }
    s.queue = queueAdd(queueAdd([], list[1], 'q1'), list[2], 'q2')
    plays(s, file(list[0]), order)
    asked(s, { ...file(list[2]), order: { ...from(2), ahead: [list[1]] } })
    const { opening } = s
    expect(leave(s, gone)).toEqual({ queued: 1, dropped: false })
    expect([s.queue.length, s.order.back, s.opening.order.ahead]).toEqual([1, [], []])
    expect(s.opening).toBe(opening)
    expect(s.order.picks).toBe(order.picks) // still the same order for `continues`
  })
  it('the song that came back leaves with its torrent, also from behind the one on its way', () => {
    const s = back(1)
    expect(leave(s, gone)).toEqual({ queued: 0, dropped: true })
    expect(about(s)).toBeNull()
    const t = back(1)
    asked(t, { ...file(list[0]), order: from(0) })
    expect(leave(t, gone)).toEqual({ queued: 0, dropped: false })
    failed(t)
    expect(t.kept).toBeNull()
  })
  it('one a linked Mote still has: queued before the removal it leaves, queued after it stays', () => {
    const s = empty(); const lib = new Set([H(1), H(2)]); const has = h => lib.has(h)
    s.queue = queueAdd([], list[1], 'q1')
    const held = heldOf(s, has)
    lib.delete(H(2))
    const removed = was => h => was.has(h) && !has(h)
    expect(leave(s, removed(held))).toEqual({ queued: 1, dropped: false })
    s.queue = queueAdd([], list[1], 'q2')
    expect(leave(s, removed(heldOf(s, has)))).toBeNull()
    expect(s.queue).toHaveLength(1)
  })
  it('held: every song of the queue and the orders, of the torrents that are here', () => {
    const s = back(0)
    asked(s, { ...file(list[1]), order: { ...from(1), back: [list[2]] } })
    s.queue = queueAdd([], list[3], 'q1')
    expect([...heldOf(s, h => h !== H(3))].sort()).toEqual([H(1), H(2), H(4)])
    expect(heldOf(empty(), () => true).size).toBe(0)
  })
  it('a song that plays stays the one that plays', () => {
    const s = empty()
    plays(s, file(list[1]), from(1))
    expect(leave(s, gone)).toEqual({ queued: 0, dropped: false })
    expect(about(s).h).toBe(H(2))
  })
})

describe('an order that goes through a playlist', () => {
  const CTX = 'playlist:p'
  const songs = text => [...text].map(c => ({ h: H(c.charCodeAt(0) - 64), i: 0, artist: 'artist ' + c }))
  const at = (text, n) => newOrder(CTX, 7, entriesOf(songs(text))[n])
  const id = (c, n = 0) => H(c.charCodeAt(0) - 64) + ':0#' + n
  const change = (was, now, edit) => ctx => ctx === CTX ? idsAfter(songs(was), songs(now), edit, () => spareNo(4294967295)) : null
  const stored = (order, list) => {
    const pass = o => passOf(everyEntry(songs(list)), o, true)
    const got = unpack(pack({ order, queue: [] }, () => ({ pass: pass(order), picks: [] })), () => 'new')
    return got && hearAgain(got.order, got.odd, pass(got.order))
  }

  it('its new ids reach the order that plays, the one on its way, and the one that came back, also behind that', () => {
    const change1 = change('ABAC', 'BAC', { out: [0] })
    const s = empty()
    cameBack(s, at('ABAC', 2))
    rename(s, change1)
    expect(about(s).order.now.id).toBe(id('A'))

    const later = back(0) // an order of all music: no list of ours
    s.kept = { order: at('ABAC', 2) }
    asked(s, { ...file(list[1]), order: at('ABAC', 3) })
    rename(s, change1)
    expect([s.opening.kept.order.now.id, s.opening.order.now.id]).toEqual([id('A'), id('C')])
    failed(s) // the bridge was not up: the song that came back is there again, and knows its place
    expect(about(s)).toMatchObject({ from: 'kept', order: { now: { id: id('A') } } })

    plays(s, file(list[0]), at('ABAC', 2))
    rename(s, change1)
    expect(s.order.now.id).toBe(id('A'))
    const other = later.kept.order
    rename(later, change1)
    expect(later.kept.order).toBe(other)
  })
  it('asks once for a list, and the order that plays still leads to the one on its way', () => {
    const s = empty(); const order = at('ABAC', 0); let asks = 0
    plays(s, file(list[0]), order)
    asked(s, { ...file(list[1]), order: next(entriesOf(songs('ABAC')), order).order })
    rename(s, ctx => { asks++; return change('ABAC', 'BAC', { out: [0] })(ctx) })
    expect(asks).toBe(1)
    failed(s)
    expect(s.order).toMatchObject({ now: { id: id('B') }, lost: { h: H(1) } })
  })
  it('after a reload it goes on, and follows a change of the list from then on', () => {
    const s = empty()
    cameBack(s, stored(at('ABAC', 2), 'ABAC'))
    expect(s.kept.order.now.id).toBe(id('A', 1))
    rename(s, change('ABAC', 'BAC', { out: [0] }))
    const { order } = s.kept
    expect(next(entriesOf(songs('BAC')), order, {}, () => true).song.id).toBe(id('C'))
  })
  it('a song taken out while it played comes back too: its id can be read again', () => {
    const s = empty()
    plays(s, file(list[1]), next(entriesOf(songs('ABC')), at('ABC', 0)).order)
    rename(s, change('ABC', 'AC', { out: [1] }))
    const order = stored(s.order, 'AC')
    expect(order.now).toEqual(s.order.now)
    // the list is not stored, so its place is not known any more: on from the song before it
    const now = keepPlace([], entriesOf(songs('AC')), order.at).songs
    expect(next(now, standAt(now, order), {}, () => true).song.id).toBe(id('C'))
  })
  it('shuffled, a song of a linked library that was heard is not played again when that library answers late', () => {
    const text = 'ABCDEFGH'; const all = entriesOf(songs(text)).map(e => ({ ...e, by: e.id }))
    for (let n = 0; n < all.length; n++) {
      let order = at(text, n)
      for (let k = 0; k < 4; k++) order = next(all, order, { shuffle: true }).order
      const again = stored(order, text)
      expect([...again.heard].sort()).toEqual([...order.heard].sort())
      const left = upcoming(all, again, { shuffle: true }, 20)
      expect(left.map(x => x.id).sort()).toEqual(all.map(x => x.id).filter(x => !order.heard.includes(x)).sort())
    }
  })
})
