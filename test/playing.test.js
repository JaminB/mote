import { describe, it, expect } from 'vitest'
import { playingModel, sourceWords, playingLayout, stagePlan, dockCover, restAt, onInput, onlyWakes, padOnlyWakes, songMark, COVER_MAX, COVER_BLOW, REST_AFTER } from '../js/playing.js'
import { keyAction } from '../js/keys.js'

const file = { p: 'Ada Wren/01 - Open.wav', m: { title: 'Open', artist: 'Ada Wren', album: 'Salt Roads' } }

describe('what the view says', () => {
  it('a song: its words, and what it plays from', () => {
    expect(playingModel({ file, source: 'Salt Roads' })).toEqual({ source: 'Salt Roads', title: 'Open', artist: 'Ada Wren', album: 'Salt Roads', line: 'Open · Ada Wren' })
  })
  it('a book has no such view', () => expect(playingModel({ book: true, file })).toBeNull())
  it('a song without tags, or of a file list still on its way', () => {
    expect(playingModel({ file: { p: 'x/loose.wav', m: {} } })).toMatchObject({ title: 'loose.wav', artist: '', album: '', line: 'loose.wav' })
    expect(playingModel({ name: 'Ada Wren - Salt Roads' })).toMatchObject({ title: 'Ada Wren - Salt Roads' })
    expect(playingModel()).toBeNull()
  })
})

describe('the bars at the song that plays', () => {
  // a row as songMark reads it: of a song or not, with a number or without
  const row = (song, numbered = song) => {
    const num = { bars: [], append (m) { m.remove = () => num.bars.splice(num.bars.indexOf(m), 1); num.bars.push(m) }, querySelector: () => num.bars[0] ?? null }
    return { num, matches: () => song, querySelector: () => numbered ? num : null }
  }
  it('once at the song that plays, and gone with it', () => {
    const r = row(true)
    songMark(r, true, () => ({})); songMark(r, true, () => ({}))
    expect(r.num.bars).toHaveLength(1)
    songMark(r, false, () => ({})); songMark(r, false, () => ({}))
    expect(r.num.bars).toHaveLength(0)
  })
  it('a row that is no song, or has no number, is left alone', () => {
    for (const r of [row(false), row(false, true), row(true, false)]) {
      for (const now of [false, true]) expect(() => songMark(r, now, () => ({}))).not.toThrow()
      expect(r.num.bars).toHaveLength(0)
    }
  })
})

describe('the layout', () => {
  it('by the window', () => {
    for (const [w, h, lay] of [[1280, 720, 'wide'], [1920, 1080, 'wide'], [1101, 600, 'wide'], [1100, 800, 'tall'], [820, 1180, 'tall'], [390, 844, 'tall'], [360, 500, 'tall'], [844, 390, 'low'], [1280, 500, 'low']]) expect(playingLayout(w, h), w + 'x' + h).toBe(lay)
  })
})

describe('the stage', () => {
  const STAGES = [[1280, 488], [920, 488], [1920, 848], [390, 480], [360, 180], [500, 290], [1024, 560], [820, 900]]
  const wordsOf = p => Object.values(p.lines).filter(Boolean)
  it('the cover is never smaller than in the dock as it was, where the stage has the room', () => {
    for (const [win, stage] of [[[390, 844], [390, 580]], [[844, 390], [450, 342]], [[1280, 720], [1280, 488]], [[1280, 720], [920, 488]], [[1920, 1080], [1920, 848]], [[920, 700], [920, 440]]]) {
      const least = dockCover(...win)
      for (const dpr of [1, 2, 3]) {
        const p = stagePlan({ w: stage[0], h: stage[1], side: 320, dpr, least }); const c = p.cover
        expect(c.size, win + ' @' + dpr).toBeGreaterThanOrEqual(Math.floor(least))
        expect([c.x >= 0, c.y >= 0, c.x + c.size <= stage[0], c.y + c.size <= stage[1]]).toEqual([true, true, true, true])
        for (const l of wordsOf(p)) {
          expect(l.x >= c.x + c.size || l.y >= c.y + c.size).toBe(true)
          expect([l.x < stage[0] * 0.7, l.y + l.size * 1.2 <= stage[1] + 1]).toEqual([true, true])
        }
      }
    }
    expect(dockCover(390, 844)).toBeCloseTo(327.6)
    expect(stagePlan({ w: 390, h: 580, least: 327 }).cover).toBeNull() // no picture, nothing to draw
  })
  it('the cover lies whole inside, never in the middle, never larger than 400 px or 1.5 times its pixels', () => {
    for (const [w, h] of [...STAGES, [40, 20]]) {
      for (const side of [80, 320, 1200]) {
        for (const dpr of [1, 2, 3]) {
          const { cover: c } = stagePlan({ w, h, side, dpr })
          expect(c.size).toBeLessThanOrEqual(COVER_MAX)
          expect(c.size * dpr).toBeLessThanOrEqual(side * COVER_BLOW + dpr)
          expect([c.x >= 0, c.y >= 0, c.x + c.size <= w, c.y + c.size <= h]).toEqual([true, true, true, true])
          if (w > 300) expect(Math.abs(c.x + c.size / 2 - w / 2)).toBeGreaterThan(10)
        }
      }
    }
  })
  it('the words do not lie on the cover or on each other', () => {
    for (const [w, h] of STAGES) {
      for (const side of [0, 320]) {
        const p = stagePlan({ w, h, side, edge: 48 })
        for (const l of wordsOf(p)) {
          expect(l.x).toBeLessThan(w * 0.7)
          expect(l.y + l.size * 1.2, w + 'x' + h).toBeLessThanOrEqual(h + 1)
          if (p.cover) expect(l.x >= p.cover.x + p.cover.size || l.y >= p.cover.y + p.cover.size).toBe(true)
        }
        wordsOf(p).reduce((a, b) => { expect(b.y).toBeGreaterThanOrEqual(a.y + a.size); return b })
      }
    }
  })
  it('its left edge is that of the head and the foot; the cover stands level with the words beside it', () => {
    for (const edge of [16, 48]) {
      const side = stagePlan({ w: 1280, h: 488, side: 320, edge })
      expect(side.cover.x).toBe(edge)
      const { artist, album } = side.lines
      expect(Math.abs((artist.y + album.y + album.size * 1.2) / 2 - (side.cover.y + side.cover.size / 2))).toBeLessThan(5)
      expect(stagePlan({ w: 1280, h: 488, edge }).lines.title.x).toBe(edge)
      const under = stagePlan({ w: 390, h: 580, side: 320, least: 280, edge })
      expect(under.lines.title.x).toBe(edge)
      expect(under.cover.x).toBe(edge)
    }
  })
  it('without a picture the words have the stage', () => {
    const p = stagePlan({ w: 1280, h: 488 })
    expect(p.cover).toBeNull()
    expect(p.lines.title.x).toBeLessThan(100)
    expect(wordsOf(stagePlan({ w: 390, h: 480 }))).toHaveLength(2)
  })
})

describe('when the rows leave', () => {
  it('30 s after the last input, while a song sounds', () => {
    expect(restAt({ last: 1000, playing: true })).toBe(1000 + REST_AFTER)
  })
  it('never while paused, loading, or with something open', () => {
    expect(restAt({ last: 1 })).toBeNull()
    for (const k of ['loading', 'over']) expect(restAt({ last: 1, playing: true, [k]: true })).toBeNull()
  })
  it('a key then only brings them back, but play, pause, next and previous do their work', () => {
    const only = ev => onlyWakes(ev, keyAction(ev, { music: true }))
    for (const key of ['s', 'q', 'f', 'Tab', 'Enter', 'Escape', 'ArrowUp', 'Shift', '/']) expect(only({ key }), key).toBe(true)
    for (const ev of [{ key: ' ' }, { key: 'k' }, { key: 'ArrowRight', shiftKey: true }, { key: 'ArrowLeft', shiftKey: true }]) expect(only(ev), ev.key).toBe(false)
    for (const ev of [{ key: 'F11' }, { key: 'MediaPlayPause' }, { key: 'r', ctrlKey: true }, { key: 'l', metaKey: true }, { key: 'd', altKey: true }, {}]) expect(only(ev)).toBe(false)
  })
  it('a tap that brings them back presses nothing, the next one does', () => {
    let at = { rest: true, guard: false }
    const send = (type, detail) => { const r = onInput({ type, detail }, at); at = { rest: at.rest && !r.stir, guard: r.guard }; return r.swallow }
    expect(send('pointerdown')).toBe(false)
    expect(at).toEqual({ rest: false, guard: true })
    expect(['mousedown', 'mouseup'].map(t => send(t, 1))).toEqual([true, true])
    expect(send('click', 1)).toBe(true)
    expect(['pointerdown', 'mousedown', 'mouseup', 'click'].map(t => send(t, 1))).toEqual([false, false, false, false])
  })
  it('a waking press that became no click does not cost the next click', () => {
    expect(onInput({ type: 'click', detail: 0 }, { guard: true })).toMatchObject({ stir: true, swallow: false }) // a screen reader's
    expect(onInput({ type: 'pointerdown' }, { guard: true }).guard).toBe(false)
    for (const type of ['keydown', 'pointercancel', 'contextmenu']) expect(onInput({ type }, { guard: true })).toEqual({ stir: true, guard: false, swallow: false })
  })
  it('a move brings them back and otherwise only counts; so does the focus, unless the page moves it', () => {
    expect(onInput({ type: 'pointermove' }, { rest: true }).stir).toBe(true)
    expect(onInput({ type: 'pointermove' }).stir).toBe(false)
    expect(onInput({ type: 'focusin' }, { rest: true }).stir).toBe(true)
    expect(onInput({ type: 'focusin' }, { rest: true, quiet: true }).stir).toBe(false)
    expect(onInput({ type: 'wheel' }, { rest: true }).stir).toBe(true)
  })
  it('Space on a button only brings them back: nobody sees which button', () => {
    expect(onlyWakes({ key: ' ' }, keyAction({ key: ' ' }, { music: true, onControl: true }))).toBe(true)
  })
  it('the same for a remote', () => {
    expect(['up', 'down', 'left', 'right', 'ok', 'back'].every(padOnlyWakes)).toBe(true)
    expect(['toggle', 'next', 'prev', 'vol-up', 'home', 'fill'].some(padOnlyWakes)).toBe(false)
  })
})

describe('where the music comes from', () => {
  it('names it, and says when a playlist is gone', () => {
    expect(sourceWords({ music: true })).toBe('all your music')
    expect(sourceWords({ from: { title: 'Salt Roads' } })).toBe('Salt Roads')
    expect(sourceWords({ from: { name: 'Ada Wren' } })).toBe('Ada Wren')
    expect(sourceWords({ list: true, from: { name: 'Kitchen' } })).toBe('Kitchen')
    expect(sourceWords({ list: true })).toBe('a deleted playlist')
    expect(sourceWords({})).toBe('its album')
  })
})
