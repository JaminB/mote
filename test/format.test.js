import { describe, it, expect } from 'vitest'
import { madeCover, wantsMadeCover, fmtBytes, fmtSpeed, fmtTime, fmtDuration, fmtLength, fmtRemaining, plural, tileHue, tileTone, scrollEdges, revealBy, outOfSight, stripStart, stripKey, stripSel, userMoved, stripMove, stripTarget, sidewaysWheel, tileShape, gridShape, shapeClass } from '../js/format.js'

describe('tile shapes', () => {
  it('films and shows are posters, music and books squares, the rest wide', () => {
    for (const k of ['movie', 'show', 'episode', 'collection']) expect(tileShape(k)).toBe('poster')
    for (const k of ['album', 'artist', 'book', 'track']) expect(tileShape(k)).toBe('sq')
    for (const k of ['other', 'torrent', undefined, 'toString']) expect(tileShape(k)).toBe('wide')
  })
  it('a grid takes one set of columns for all its tiles', () => {
    expect(gridShape(['poster', 'poster'])).toBe('poster')
    expect(gridShape(['sq', 'sq'])).toBe('sq')
    expect(gridShape(['poster', 'sq'])).toBe('poster')
    expect(gridShape(['poster', 'wide'])).toBe('wide')
    expect(gridShape([])).toBe('wide')
    expect([shapeClass('poster'), shapeClass('sq'), shapeClass('wide')]).toEqual([' pt', ' sq', ''])
  })
})

describe('fmtBytes / fmtSpeed', () => {
  it.each([
    [0, '0 B'], [NaN, '0 B'], [-5, '0 B'], [undefined, '0 B'], [Infinity, '0 B'], [0.5, '1 B'],
    [1, '1 B'], [1023, '1023 B'], [1024, '1.0 KB'], [1536, '1.5 KB'], [100 * 1024, '100 KB'],
    [1024 ** 2, '1.0 MB'], [5.25 * 1024 ** 3, '5.3 GB'], [2 * 1024 ** 4, '2.0 TB'], [3 * 1024 ** 5, '3072 TB']
  ])('fmtBytes(%s) = %s', (n, out) => expect(fmtBytes(n)).toBe(out))
  it('appends /s for speeds', () => {
    expect(fmtSpeed(2.1 * 1024 ** 2)).toBe('2.1 MB/s')
    expect(fmtSpeed(0)).toBe('0 B/s')
  })
})

describe('fmtTime', () => {
  it.each([
    [0, '0:00'], [7, '0:07'], [59.9, '0:59'], [60, '1:00'], [245, '4:05'], [3599, '59:59'],
    [3600, '1:00:00'], [3730, '1:02:10'], [-1, '0:00'], [NaN, '0:00'], [Infinity, '0:00']
  ])('fmtTime(%s) = %s', (s, out) => expect(fmtTime(s)).toBe(out))
})

describe('fmtDuration', () => {
  it.each([
    [0, ''], [NaN, ''], [-60, ''], [undefined, ''], [Infinity, ''],
    [10, '1 min'], [89, '1 min'], [90, '2 min'], [42 * 60, '42 min'], [59 * 60 + 29, '59 min'],
    [59 * 60 + 30, '1h'], [3600, '1h'], [3660, '1h 1m'], [2 * 3600 + 46 * 60, '2h 46m'], [10 * 3600, '10h']
  ])('fmtDuration(%s) = %s', (s, out) => expect(fmtDuration(s)).toBe(out))
})

describe('fmtLength', () => {
  it('marks a running time partly worked out with ~, and stays empty when unknown', () => {
    expect(fmtLength(300)).toBe('5 min')
    expect(fmtLength(300, true)).toBe('~5 min')
    expect(fmtLength(undefined, true)).toBe('')
  })
})

describe('fmtRemaining', () => {
  it('reports time left', () => {
    expect(fmtRemaining(0, 2400)).toBe('40 min left')
    expect(fmtRemaining(1020, 2400)).toBe('23 min left')
    expect(fmtRemaining(-50, 600)).toBe('10 min left')
    expect(fmtRemaining(0, 9960)).toBe('2h 46m left')
  })
  it('is empty when finished or unknown', () => {
    expect(fmtRemaining(600, 600)).toBe('')
    expect(fmtRemaining(700, 600)).toBe('')
    expect(fmtRemaining(10, 0)).toBe('')
    expect(fmtRemaining(10, NaN)).toBe('')
    expect(fmtRemaining(NaN, 600)).toBe('')
  })
})

describe('plural', () => {
  it.each([[0, '0 torrents'], [1, '1 torrent'], [2, '2 torrents'], [12, '12 torrents']])('%s', (n, out) => expect(plural(n, 'torrent')).toBe(out))
  it('takes an irregular plural', () => {
    expect(plural(2, 'series', 'series')).toBe('2 series')
    expect(plural(1, 'child', 'children')).toBe('1 child')
    expect(plural(3, 'child', 'children')).toBe('3 children')
  })
})

describe('tileHue / tileTone', () => {
  it('is deterministic and stays in the teal band', () => {
    const seeds = ['', '08ada5a7a6183aae1e09d831df6748d566095a10', 'a', 'zzzzzzzzzzzzzzzzzz', 'Heat (1995)', '千と千尋']
    for (const s of seeds) {
      const hue = tileHue(s)
      expect(hue).toBe(tileHue(s))
      expect(Number.isInteger(hue)).toBe(true)
      expect(hue).toBeGreaterThanOrEqual(160)
      expect(hue).toBeLessThanOrEqual(200)
    }
  })
  it('spreads different seeds', () => {
    const hues = new Set(Array.from({ length: 50 }, (_, i) => tileHue('seed' + i)))
    expect(hues.size).toBeGreaterThan(10)
  })
  it('only looks at the first 12 characters and tolerates non-strings', () => {
    expect(tileHue('abcdefghijklXXXX')).toBe(tileHue('abcdefghijklYYYY'))
    expect(tileHue(null)).toBe(160)
    expect(tileHue(undefined)).toBe(160)
    expect(tileHue(42)).toBe(tileHue('42'))
  })
  it('builds a flat hsl colour', () => {
    expect(tileTone('x')).toBe(`hsl(${tileHue('x')} 18% 16%)`)
  })
})

describe('scrollEdges: more to either side of a sideways row', () => {
  it('says which sides have more', () => {
    expect(scrollEdges({ scrollLeft: 0, clientWidth: 500, scrollWidth: 500 })).toEqual({ left: false, right: false })
    expect(scrollEdges({ scrollLeft: 0, clientWidth: 500, scrollWidth: 900 })).toEqual({ left: false, right: true })
    expect(scrollEdges({ scrollLeft: 200, clientWidth: 500, scrollWidth: 900 })).toEqual({ left: true, right: true })
    expect(scrollEdges({ scrollLeft: 400, clientWidth: 500, scrollWidth: 900 })).toEqual({ left: true, right: false })
  })
  it('allows a pixel of slack for fractional sizes', () => {
    expect(scrollEdges({ scrollLeft: 0.6, clientWidth: 500, scrollWidth: 500.8 })).toEqual({ left: false, right: false })
    expect(scrollEdges()).toEqual({ left: false, right: false })
  })
})

describe('revealBy: bring a tab into sight clear of the edge fades', () => {
  const box = { left: 16, right: 304 } // a 288 px row at 320 px
  it('leaves a tab already clear of both fades', () => {
    expect(revealBy({ left: 80, right: 150 }, box, 56)).toBe(0)
    expect(revealBy({ left: 72, right: 248 }, box, 56)).toBe(0) // exactly at both fades' inner edges
  })
  it('a tab under or past the right fade comes in by its start, just inside the left fade (a snap point)', () => {
    expect(revealBy({ left: 260, right: 330 }, box, 56)).toBe(188)
    expect(revealBy({ left: 200, right: 249 }, box, 56)).toBe(128)
    expect(revealBy({ left: 400, right: 480 }, box, 56)).toBe(328)
  })
  it('a tab under or past the left fade comes back to the same place', () => {
    expect(revealBy({ left: 30, right: 90 }, box, 56)).toBe(-42)
    expect(revealBy({ left: 71, right: 120 }, box, 56)).toBe(-1)
    expect(revealBy({ left: -120, right: -40 }, box, 56)).toBe(-192)
  })
  it('a tab wider than the room between the fades comes in by its start at the row\'s own edge, shown whole', () => {
    expect(revealBy({ left: 200, right: 400 }, box, 56)).toBe(184)
    expect(revealBy({ left: -100, right: 100 }, box, 56)).toBe(-116)
    expect(revealBy({ left: 300, right: 500 }, box, 56)).toBe(284)
  })
  it('a wide tab already whole inside the row stays where it is, under a fade or not', () => {
    expect(revealBy({ left: 16, right: 216 }, box, 56)).toBe(0)
    expect(revealBy({ left: 100, right: 304 }, box, 56)).toBe(0)
  })
  it('a tab wider than the row itself comes in by its start', () => {
    expect(revealBy({ left: 100, right: 500 }, box, 56)).toBe(84)
    expect(revealBy({ left: 0, right: 320 }, box, 56)).toBe(-16)
  })
  it('missing or broken rectangles move nothing', () => {
    expect(revealBy({}, box)).toBe(0)
    expect(revealBy({}, box, 56)).toBe(0)
    expect(revealBy(null, box, 56)).toBe(0)
    expect(revealBy({ left: 10, right: 60 }, {}, 56)).toBe(0)
    expect(revealBy({ left: 10, right: 60 }, undefined, 56)).toBe(0)
    expect(revealBy({ left: NaN, right: 60 }, box, 56)).toBe(0)
    expect(revealBy({ left: 10, right: Infinity }, box, 56)).toBe(0)
    expect(revealBy({ left: '10', right: '60' }, box, 56)).toBe(0)
    expect(revealBy({ left: 60, right: 10 }, box, 56)).toBe(0)
  })
  it('without fades only the row\'s own edges count', () => {
    expect(revealBy({ left: 16, right: 304 }, box)).toBe(0)
    expect(revealBy({ left: 250, right: 310 }, box)).toBe(234)
    expect(revealBy({ left: 10, right: 60 }, box)).toBe(-6)
  })
})

describe('outOfSight: a tab wholly outside the row', () => {
  const box = { left: 16, right: 304 }
  it('says yes only when no part of it is inside', () => {
    expect(outOfSight({ left: 320, right: 380 }, box)).toBe(true)
    expect(outOfSight({ left: 304, right: 380 }, box)).toBe(true) // touching the edge shows nothing
    expect(outOfSight({ left: -60, right: 16 }, box)).toBe(true)
    expect(outOfSight({ left: 280, right: 340 }, box)).toBe(false) // partly in sight
    expect(outOfSight({ left: 0, right: 40 }, box)).toBe(false)
    expect(outOfSight({ left: 80, right: 150 }, box)).toBe(false)
    expect(outOfSight({ left: 0, right: 400 }, box)).toBe(false)
  })
  it('broken rectangles say no', () => {
    expect(outOfSight({}, box)).toBe(false)
    expect(outOfSight(undefined, box)).toBe(false)
    expect(outOfSight({ left: 400, right: 500 }, {})).toBe(false)
  })
  it('with fades, a tab whose only part in the row is under a fade is out of sight too', () => {
    expect(outOfSight({ left: 284, right: 330 }, box, 56)).toBe(true) // its 20 px in sight are faded out
    expect(outOfSight({ left: 248, right: 300 }, box, 56)).toBe(true)
    expect(outOfSight({ left: 247, right: 300 }, box, 56)).toBe(false) // a pixel clear of the fade
    expect(outOfSight({ left: -20, right: 72 }, box, 56)).toBe(true)
    expect(outOfSight({ left: -20, right: 73 }, box, 56)).toBe(false)
    expect(outOfSight({ left: 280, right: 340 }, box)).toBe(false)
  })
})

describe('stripKey: which strip a row of tabs is', () => {
  it('is the first tab\'s address without its query', () => {
    expect(stripKey(['#/movies', '#/movies?f=nf'])).toBe('#/movies')
    expect(stripKey(['#/movies?sort=year', '#/movies?f=nf&sort=year'])).toBe('#/movies')
    expect(stripKey(['#/shows/sh-1/1', '#/shows/sh-1/2'])).toBe('#/shows/sh-1/1')
    expect(stripKey(['#/x/io.test.a/t', '#/x/io.test.b/t'])).toBe('#/x/io.test.a/t')
  })
  it('none without tabs', () => {
    expect(stripKey([])).toBe(null)
    expect(stripKey(undefined)).toBe(null)
  })
})

describe('stripSel: the selected tab, whatever the sort', () => {
  it('drops only the sort', () => {
    expect(stripSel('#/movies?f=nf&sort=year')).toBe('#/movies?f=nf')
    expect(stripSel('#/movies?sort=year&f=nf')).toBe('#/movies?f=nf')
    expect(stripSel('#/movies?sort=year')).toBe('#/movies')
    expect(stripSel('#/movies')).toBe('#/movies')
    expect(stripSel('#/movies?f=look')).toBe('#/movies?f=look')
    expect(stripSel('#/movies?f=nf&sort=year')).toBe(stripSel('#/movies?f=nf'))
    expect(stripSel('#/movies?f=nf')).not.toBe(stripSel('#/movies?f=look'))
  })
  it('none without a selected tab', () => {
    expect(stripSel(undefined)).toBe(null)
    expect(stripSel(null)).toBe(null)
  })
})

describe('userMoved: the strip moved by the user, not the page or the browser', () => {
  it('a position the page did not set is the user\'s', () => {
    expect(userMoved(0, 196, 206)).toBe(true)
    expect(userMoved(95, 200, 206)).toBe(true)
    expect(userMoved(206, 0, 206)).toBe(true) // scrolled all the way to the end by hand
  })
  it('the page\'s own position, with a pixel of slack, is not', () => {
    expect(userMoved(196, 196, 206)).toBe(false)
    expect(userMoved(196.6, 196, 206)).toBe(false)
  })
  it('the browser pulling it back to a nearer end (a wider window) is not', () => {
    expect(userMoved(120, 196, 120)).toBe(false)
    expect(userMoved(0, 196, 0)).toBe(false)
    expect(userMoved(0, 196, -3)).toBe(false)
    expect(userMoved(60, 196, 120)).toBe(true) // moved further than the clamp
  })
  it('broken numbers are no movement; an unknown end counts as no clamp', () => {
    expect(userMoved(NaN, 0, 100)).toBe(false)
    expect(userMoved(10, undefined, 100)).toBe(false)
    expect(userMoved(10, 50, undefined)).toBe(true)
  })
})

describe('stripStart: a redrawn tab strip keeps where the user left it', () => {
  const was = { key: '#/movies', sel: '#/movies?f=nf', left: 196, touched: false }
  it('the first strip, or another one, starts at the left with its selected tab to bring into sight', () => {
    expect(stripStart(null, { key: '#/movies', sel: '#/movies' })).toEqual({ left: 0, changed: true, touched: false })
    expect(stripStart({ key: null, sel: null, left: 50, touched: true }, { key: '#/movies', sel: '#/movies' })).toEqual({ left: 0, changed: true, touched: false })
    expect(stripStart({ ...was, touched: true }, { key: '#/shows', sel: '#/shows?f=nf' })).toEqual({ left: 0, changed: true, touched: false })
    expect(stripStart(was, undefined)).toEqual({ left: 0, changed: true, touched: false })
  })
  it('the same strip and tab: same place, nothing changed', () => {
    expect(stripStart(was, { key: '#/movies', sel: '#/movies?f=nf' })).toEqual({ left: 196, changed: false, touched: false })
  })
  it('the user moved it: that holds until another tab is selected', () => {
    expect(stripStart({ ...was, left: 0, touched: true }, { key: '#/movies', sel: '#/movies?f=nf' })).toEqual({ left: 0, changed: false, touched: true })
    expect(stripStart({ ...was, left: 40, touched: true }, { key: '#/movies', sel: '#/movies?f=look' })).toEqual({ left: 40, changed: true, touched: false })
  })
  it('no selected tab is a selection too; a broken position starts at the left', () => {
    expect(stripStart({ ...was, sel: null }, { key: '#/movies', sel: null })).toEqual({ left: 196, changed: false, touched: false })
    expect(stripStart(was, { key: '#/movies', sel: null }).changed).toBe(true)
    expect(stripStart({ ...was, left: NaN }, { key: '#/movies', sel: '#/movies?f=nf' }).left).toBe(0)
    expect(stripStart({ ...was, left: -5 }, { key: '#/movies', sel: '#/movies?f=nf' }).left).toBe(0)
    expect(stripStart({ ...was, left: undefined }, { key: '#/movies', sel: '#/movies?f=nf' }).left).toBe(0)
  })
})

describe('stripMove: how far a redrawn strip moves', () => {
  const box = { left: 16, right: 304 }
  const hidden = { left: 320, right: 380 } // wholly past the right edge
  const underFade = { left: 260, right: 300 } // in the row, but only under the right fade
  const partly = { left: 230, right: 290 } // partly clear of the right fade
  it('a newly selected tab is brought clear of the fades', () => {
    expect(stripMove({ changed: true, touched: false }, underFade, box, 56)).toBe(188)
    expect(stripMove({ changed: true, touched: false }, { left: 80, right: 150 }, box, 56)).toBe(0)
  })
  it('a strip the user moved stays, even with its tab wholly outside it', () => {
    expect(stripMove({ changed: false, touched: true }, hidden, box, 56)).toBe(0)
    expect(stripMove({ changed: false, touched: true }, { left: -80, right: -10 }, box, 56)).toBe(0)
    expect(stripMove({ changed: false, touched: true }, underFade, box, 56)).toBe(0)
    expect(stripMove({ changed: false, touched: true }, partly, box, 56)).toBe(0)
  })
  it('an untouched strip moves only when no part of its tab is clear of the fades', () => {
    expect(stripMove({ changed: false, touched: false }, partly, box, 56)).toBe(0)
    expect(stripMove({ changed: false, touched: false }, underFade, box, 56)).toBe(188)
    expect(stripMove({ changed: false, touched: false }, hidden, box, 56)).toBe(248)
    expect(stripMove({ changed: false, touched: false }, { left: -80, right: -10 }, box, 56)).toBe(-152)
  })
  it('broken rectangles move nothing', () => {
    expect(stripMove({ changed: true, touched: false }, {}, box, 56)).toBe(0)
    expect(stripMove({ changed: false, touched: false }, hidden, {}, 56)).toBe(0)
    expect(stripMove({ changed: false, touched: false }, hidden, box)).toBe(304)
  })
})

describe('stripTarget: which tab a redrawn strip measures', () => {
  const focused = { id: 'focused' }
  const selected = { id: 'selected' }
  it('after a change of selection, the selected tab, even with the keyboard on another', () => {
    expect(stripTarget({ changed: true }, focused, selected)).toBe(selected)
    expect(stripTarget({ changed: true }, focused, null)).toBe(focused)
  })
  it('otherwise the tab with the keyboard, else the selected one', () => {
    expect(stripTarget({ changed: false, touched: false }, focused, selected)).toBe(focused)
    expect(stripTarget({ changed: false, touched: true }, null, selected)).toBe(selected)
    expect(stripTarget({ changed: false }, undefined, selected)).toBe(selected)
  })
  it('none when neither is there', () => {
    expect(stripTarget({ changed: true }, null, null)).toBe(null)
    expect(stripTarget(undefined, undefined, undefined)).toBe(null)
  })
})

describe('sidewaysWheel: a vertical wheel moves the pivots when they can move', () => {
  const mid = { scrollLeft: 200, clientWidth: 500, scrollWidth: 900 }
  it('moves either way while there is more that way', () => {
    expect(sidewaysWheel({ deltaY: 100 }, mid)).toBe(100)
    expect(sidewaysWheel({ deltaY: -100 }, mid)).toBe(-100)
  })
  it('leaves the event to the page otherwise', () => {
    expect(sidewaysWheel({ deltaY: 100 }, { scrollLeft: 400, clientWidth: 500, scrollWidth: 900 })).toBe(0)
    expect(sidewaysWheel({ deltaY: -100 }, { scrollLeft: 0, clientWidth: 500, scrollWidth: 900 })).toBe(0)
    expect(sidewaysWheel({ deltaY: 100 }, { scrollLeft: 0, clientWidth: 500, scrollWidth: 500 })).toBe(0)
    expect(sidewaysWheel({ deltaX: 80, deltaY: 40 }, mid)).toBe(0) // a trackpad swipe scrolls by itself
    expect(sidewaysWheel({ deltaX: 0, deltaY: 0 }, mid)).toBe(0)
    expect(sidewaysWheel(undefined, mid)).toBe(0)
  })
})

describe('madeCover: a tile without a picture', () => {
  it('goes on posters and squares without a picture only', () => {
    expect(wantsMadeCover('poster', undefined)).toBe(true)
    expect(wantsMadeCover('sq', null)).toBe(true) // a picture key that could not be read
    expect(wantsMadeCover('sq', 'blob:x')).toBe(false)
    expect(wantsMadeCover('wide', undefined)).toBe(false)
  })
  it('is drawn from the title: a size step that fits the longest word, its initial, the tile\'s hue', () => {
    expect(madeCover('Fernhollow')).toMatchObject({ size: 'm', mark: 'F', year: '' }) // a long word
    expect(madeCover('Iron Night')).toMatchObject({ size: 'xl', mark: 'I' })
    expect(madeCover('Echoes of Tessaly', { year: 2024 })).toMatchObject({ size: 'l', mark: 'E', year: '2024' })
    expect(madeCover('Paper Moons over Calder Bay Road').size).toBe('m')
    expect(madeCover('The Cartographer\'s Fog').size).toBe('s') // an 14-letter word
    expect(madeCover('A ' + 'word '.repeat(10)).size).toBe('s')
    expect(madeCover('The Quiet Engine').mark).toBe('Q')
    expect(madeCover('"élan"').mark).toBe('É')
    expect(madeCover('The').mark).toBe('T')
    expect(madeCover('  ')).toMatchObject({ mark: '', size: 'xl' })
    expect(madeCover(undefined).mark).toBe('')
    for (const year of [1800, 3000, 2024.5, '2024']) expect(madeCover('X', { year }).year).toBe('')
  })
  it('takes its colours from the tile\'s hue, the same for the same seed', () => {
    const a = madeCover('Copperwick', { seed: 'copperwick~2023' })
    const b = madeCover('Other', { seed: 'copperwick~2023' })
    expect([b.bg, b.ink]).toEqual([a.bg, a.ink])
    expect(a.bg).toContain(`hsl(${tileHue('copperwick~2023')} `)
    expect(a.ink).toContain(`hsl(${tileHue('copperwick~2023')} `)
    expect(madeCover('Copperwick').bg).toContain(`hsl(${tileHue('Copperwick')} `)
  })
})
