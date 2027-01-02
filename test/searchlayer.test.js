import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { h } from './fakedom.js'
import { addWord, askAgain, barred, createFind, linkOnly, nextSweep, emptyWords, findView, marked, nextChange, sayings, sourceState, statusLine, stepTo, stillAsking, troubles, wantsDetails, FIND_MAX, FIND_MS, LAYER_TEXT } from '../js/searchlayer.js'

const MOTES = [{ id: 'm1', name: 'Attic' }]
let uid = 0
const copy = (more = {}) => ({ id: 'c' + uid++, here: null, mote: null, size: 1e9, res: null, form: null, lang: null, quality: '1080p', seeds: null, health: null, from: [{ kind: 'plugin', id: 'p', name: 'Finder' }], r: { key: 1, s: 0.9, reason: 'streams well', tier: 2 }, ...more })
const work = (id, more = {}) => { const copies = more.copies || [copy()]; return { id, kind: 'film', title: 'Work ' + id, year: 2000, dur: 0, len: '', by: null, raw: false, copies, r: more.r || copies[0].r, ...more } }
function kit () {
  let t = 1e6
  const find = createFind({ now: () => t })
  find.start({ text: '' }); find.type('long harbor', MOTES)
  return { find, pass: ms => { t += ms }, ids: () => find.view(MOTES).list.map(w => w.id) }
}

describe('a shown card never moves', () => {
  it('sorts itself for the first moment, and then no more', () => {
    const k = kit(); const [a, b, c, d] = 'abcd'.split('').map(x => work(x))
    k.find.results([a, b]); k.pass(500); k.find.results([c, a, b])
    expect(k.ids()).toEqual(['c', 'a', 'b'])
    k.pass(FIND_MS.free); k.find.results([d, b, c, a])
    expect(k.ids()).toEqual(['c', 'a', 'b'])
    expect(k.find.view(MOTES).waiting).toBe(1)
    k.find.sortIn(); expect(k.ids()).toEqual(['d', 'b', 'c', 'a']); expect(k.find.view(MOTES).waiting).toBe(0)
  })
  it.each(['touch', 'pick'])('a %s holds the list at once', how => {
    const k = kit(); const [a, b] = [work('a'), work('b')]
    k.find.results([a]); k.find[how]('a'); k.find.results([b, a])
    expect(k.ids()).toEqual(['a'])
  })
  it('holds for any order of answers', () => {
    let seed = 7; const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    for (let round = 0; round < 60; round++) {
      const k = kit(); const all = Array.from({ length: 12 }, (_, n) => work('w' + n))
      k.find.results(all.slice(0, 4)); k.pass(FIND_MS.free + 1); const was = k.ids()
      for (let i = 0; i < 6; i++) { k.find.results([...all].sort(() => rnd(3) - 1).slice(rnd(5))); expect(k.ids()).toEqual(was) }
    }
  })
  it('an answer that joins a card under another id keeps the card, its id and its place', () => {
    const k = kit(); const c = copy(); k.find.results([work('row:1', { copies: [c] }), work('b')]); k.pass(FIND_MS.free + 1)
    k.find.results([work('b'), work('movie:x', { kind: 'show', copies: [copy(), c] })])
    expect(k.ids()).toEqual(['row:1', 'b']); expect(k.find.view(MOTES).list[0]).toMatchObject({ kind: 'film' }); expect(k.find.view(MOTES).list[0].copies).toHaveLength(2)
  })
  it('a check changes words at once and places after a press', () => {
    const k = kit(); k.find.results([work('a'), work('b')]); k.find.check(); k.find.results([work('b'), work('a')])
    expect(k.ids()).toEqual(['a', 'b']); expect(k.find.view(MOTES).order).toBe(true)
    k.find.sortIn(); expect(k.ids()).toEqual(['b', 'a']); expect(k.find.view(MOTES).order).toBe(false); expect(k.find.checked).toBe(true)
  })
})

describe('the field', () => {
  it('a typed filter word that is in a title does not hide that card; the same chip pressed does', () => {
    const k = kit(); k.find.type('black books', MOTES); const r = { key: 9, tier: 3, s: 1, reason: '' }
    k.find.results([work('a', { kind: 'show', whole: true, free: new Set(['kind:book']), r }), work('b'), work('c', { kind: 'book' })])
    const v = k.find.view(MOTES); expect(v.list.map(w => w.id)).toEqual(['a', 'c']); expect(v.top.id).toBe('a'); expect(v.groups.map(g => g.kind)).toEqual(['show', 'book'])
    k.find.type('black', MOTES); k.find.results([work('a', { kind: 'show', whole: true, free: new Set(['kind:book']), r }), work('c', { kind: 'book' })]); k.find.press('kind:book', MOTES); expect(k.ids()).toEqual(['c'])
  })
  it('weak matches are a group of their own, the last; a long group opens with a press', () => {
    const k = kit(); const weak = { key: 1, tier: 0, s: null, reason: '' }
    k.find.results([work('s', { kind: 'show' }), work('w', { r: weak }), ...Array.from({ length: 70 }, (_, n) => work('b' + n, { kind: 'book' }))])
    const v = k.find.view(MOTES); expect(v.groups.map(g => [g.kind, g.works.length, g.more])).toEqual([['show', 1, 0], ['book', 60, 10], ['weak', 1, 0]])
    k.find.widen('book'); expect(k.find.view(MOTES).groups[1]).toMatchObject({ more: 0 })
  })
  it('other words are another search; a filter typed after them is not', () => {
    const k = kit(); k.find.results([work('a')])
    expect(k.find.type('long harbor 4k', MOTES)).toBe(false); expect(k.find.words(MOTES)).toBe('long harbor')
    expect(k.find.type('long harbo', MOTES)).toBe(true); expect(k.ids()).toEqual([])
  })
  it('the section it was opened in is a filter that one can take away', () => {
    const k = kit(); k.find.start({ text: 'x y', scope: 'kind:music' }); k.find.results([work('a'), work('b', { kind: 'music' })])
    const v = k.find.view(MOTES); expect(v.list.map(w => w.id)).toEqual(['b']); expect(v.every).toEqual({ key: 'kind:music', n: 2 })
    k.find.press('kind:music', MOTES); expect(k.ids()).toEqual(['a', 'b'])
  })
  it('a typed filter goes out of the field with its chip; "show all" takes them all', () => {
    const k = kit(); k.find.type('long harbor 4k', MOTES)
    k.find.results([work('a')]); expect(k.find.view(MOTES)).toMatchObject({ list: [], hidden: 1 })
    expect(k.find.press('res:4k', MOTES)).toBe('long harbor'); expect(k.ids()).toEqual(['a'])
    k.find.type('long harbor 4k', MOTES); expect(k.find.clearFilters(MOTES)).toBe('long harbor')
  })
  it('remembers eight, each once, and nothing of one letter', () => {
    const k = kit(); for (let n = 0; n < 12; n++) { k.find.type('word ' + n, MOTES); k.find.remember() }
    k.find.type('WORD 9', MOTES); k.find.remember(); k.find.type('x', MOTES); k.find.remember()
    expect(k.find.recent()).toHaveLength(FIND_MAX.recent); expect(k.find.recent().slice(0, 3)).toEqual(['WORD 9', 'word 11', 'word 10'])
  })
  it('ends empty, and comes back as it was', () => {
    const k = kit(); k.find.results([work('a'), work('b')]); k.find.pick('b'); k.find.press('now', MOTES); k.find.press('now', MOTES)
    const was = k.find.save(); k.find.end(); expect([k.find.open, k.find.text, k.ids()]).toEqual([false, '', []])
    k.find.restore(was); k.find.results([work('a'), work('b')]); expect(k.find.view(MOTES).cur.id).toBe('b'); expect(k.find.titles()).toHaveLength(2)
  })
  it('a switched-off source makes the list anew', () => {
    const k = kit(); k.find.results([work('a'), work('b')]); k.find.touch(); k.find.anew(); k.find.results([work('b')]); expect(k.ids()).toEqual(['b'])
  })
  it('more chips on demand, and the best one large only when it is meant', () => {
    const k = kit(); expect(k.find.all).toBe(false); k.find.more(); expect(k.find.all).toBe(true)
    k.find.results([work('a', { r: { key: 9, tier: 3, s: 1, reason: '' } })]); expect(k.find.view(MOTES).top.id).toBe('a')
  })
})

describe('the sources', () => {
  it('says what a plugin said, as plain bounded text', () => {
    expect(troubles([{ name: 'Finder', state: 'failed', err: 'the site\nis\u202e down' }, { name: 'Late', state: 'late' }, { name: 'B', state: 'done', soon: true }])).toEqual(['Finder could not search: the site is down', 'B: more may still come…'])
    expect(troubles([{ name: 'F', state: 'failed', err: 'x'.repeat(1e5) }])[0].length).toBeLessThan(260)
    expect(troubles([{ name: 'F', state: 'failed', err: {} }])).toEqual([])
  })
  const rec = { at: 0, loading: true }
  it('each state', () => {
    expect([null, rec, { ...rec, got: true }, { ...rec, err: 'x' }, { off: true }].map(r => sourceState(r, 1))).toEqual(['idle', 'asking', 'done', 'failed', 'off'])
    expect([FIND_MS.slow, FIND_MS.late].map(t => sourceState(rec, t))).toEqual(['slow', 'late'])
    expect([nextChange([rec], 1), nextChange([rec], FIND_MS.slow), nextChange([null, { ...rec, got: true }], 1)]).toEqual([FIND_MS.slow - 1, FIND_MS.late - FIND_MS.slow, null])
  })
  it('the same words again only after ten minutes, unless it failed', () => {
    expect([askAgain(null, 1), askAgain(rec, 1), askAgain(rec, FIND_MS.again), askAgain({ at: 0, err: 'x' }, 1)]).toEqual([true, false, true, true])
  })
  it('the card chosen by itself gives way to one that fits better, a picked one stays', () => {
    const r = tier => ({ key: tier, s: 0.9, reason: '', tier }); const weak = work('weak', { r: r(0) }); const good = work('good', { r: r(3) })
    const run = pick => { const f = createFind({ now: () => 0 }); f.start({ text: 'good' }); f.results([weak]); expect(f.view().cur.id).toBe('weak'); if (pick) f.pick('weak'); f.results([good, weak]); f.sortIn(); return f.view().cur.id }
    expect([run(false), run(true)]).toEqual(['good', 'weak'])
  })
  it('answers go ten minutes after they came, and it is known when the next one does', () => {
    const map = new Map([['a', { at: 0 }], ['b', { at: 5000 }], ['c', { at: 9000 }]])
    expect(nextSweep(map, 1000)).toEqual({ old: [], wait: FIND_MS.again - 1000 })
    expect(nextSweep(map, FIND_MS.again + 5000)).toEqual({ old: ['a', 'b'], wait: 4000 })
    expect(nextSweep(new Map(), 1)).toEqual({ old: [], wait: null })
  })
  it('a press on "check the sources" is for the words that went out', () => {
    const f = createFind({ now: () => 0 }); f.start({ text: 'harbor' }); f.check(); expect(f.checked).toBe(true)
    f.type('harbor ', MOTES); f.type('harbor on attic', MOTES); expect(f.checked).toBe(true)
    f.type('harbor on attic 4k', MOTES); expect(f.checked).toBe(false)
    f.check(); f.press('res:4k', MOTES); expect(f.checked).toBe(false)
    f.type('harbor 4k', MOTES); f.check(); f.clearFilters(MOTES); expect(f.checked).toBe(false)
  })
  it('a card keeps its id when a part of another one goes its own way, and its group while the order stands', () => {
    const [a, b] = [copy(), copy()]; const r = tier => ({ key: 1, s: 0.9, reason: '', tier })
    const f = createFind({ now: () => 0 }); f.start({ text: 'kites' }); f.results([work('p', { copies: [a, b] }), work('w', { r: r(0) })]); f.touch()
    f.results([work('new', { copies: [b] }), work('p', { copies: [a] }), work('w')]); f.view()
    expect(f.view().waiting).toBe(1); expect(f.view().groups.map(g => [g.kind, g.works.map(w => w.id)])).toEqual([['film', ['p']], ['weak', ['w']]])
    f.sortIn(); expect(f.view().groups.map(g => [g.kind, g.works.map(w => w.id)])).toEqual([['film', ['new', 'p', 'w']]])
  })
  it('the card one comes back to is waited for, unless another is picked', () => {
    const run = pick => { const f = createFind({ now: () => 0 }); f.restore({ text: 'kites', on: [], scope: null, cur: 'b' }); f.results([]); f.view(); f.results([work('a')]); expect(f.view().cur.id).toBe('a'); if (pick) f.pick('a'); f.results([work('a'), work('b')]); f.sortIn(); return f.view().cur.id }
    expect([run(false), run(true)]).toEqual(['b', 'a'])
  })
  it('"in library" is what the library says', () => {
    const held = new Set(['a']); const has = h => held.has(h); const row = (inLib, x = {}) => ({ inLib, lib: false, row: { x } })
    expect(addWord(row(true, { hash: 'a' }), undefined, has)).toBeNull()
    expect(addWord(row(false, { hash: 'a' }), { hash: 'a' }, has)).toBe('add') // it was added and taken away
    const r = row(false, { resolvable: true })
    expect([undefined, 'fetching…', { hash: 'a' }, { hash: 'b' }].map(d => addWord(r, d, has))).toEqual(['add', 'fetching…', 'in library', 'add'])
    expect(addWord(row(false, { link: 'https://site.example/' }), undefined, has)).toBeNull()
  })
  it('a remote opens no network\'s row and no row that is a link only', () => {
    const row = x => ({ lib: false, row: { x } })
    const all = [row({ hash: 'a' }), row({ resolvable: true }), row({ link: 'https://site.example/' }), row({}), row({ net: {}, hash: 'a' }), { lib: true }]
    expect(all.map(barred)).toEqual([false, false, true, true, true, false]); expect(all.map(linkOnly)).toEqual([false, false, true, true, false, false])
  })
  it('one quiet word, or none', () => {
    const s = (...l) => statusLine(l.map((state, n) => ({ name: 'P' + n, state })))?.text
    expect([s('done'), s('asking'), s('asking', 'asking'), s('slow', 'asking'), s('slow', 'slow'), s('failed', 'slow'), s('late', 'failed')]).toEqual([undefined, '1 plugin still answers', '2 plugins still answer', 'P0 is slow', '2 plugins are slow', 'P0 could not search', '2 plugins did not answer'])
    expect(stillAsking([{ state: 'late' }])).toBe(false); expect(stillAsking([{ state: 'slow' }])).toBe(true)
  })
  it('lines only where somebody can do something', () => {
    expect(sayings({ plugins: 1 })).toEqual([])
    expect(sayings({ offline: true, gate: { text: 'g', label: 'l' }, vpn: ['Attic', 'Desk'], notes: ['n'], asks: [{ id: 'a', text: 't', label: 'x' }] }).map(s => s.act)).toEqual(['again', 'motes', 'gate', 'plugins', 'ask', undefined])
  })
  it('nothing found: why, and what now', () => {
    expect(emptyWords({ hidden: 9 }).acts[0].label).toBe('show all 9'); expect(emptyWords({ hidden: 0 }, { asking: true }).small).toBe(LAYER_TEXT.plugins)
    const e = emptyWords({ hidden: 0 }, { motes: 2, plugins: 1, near: 'The Long Harbor' })
    expect(e.small).toBe('Asked your library, 2 Motes and 1 plugin.'); expect(e.acts.map(a => a.id)).toEqual(['near', 'link', 'plugins']); expect(emptyWords({ hidden: 0 }).small).toBe('Asked your library.')
  })
  it('details for eight at most, never for a bare name', () => {
    const list = Array.from({ length: 20 }, (_, n) => work('w' + n, { raw: n === 1 })); const v = { cur: list[3], list }
    const got = wantsDetails(v, w => w.id === 'w0'); expect(got.map(w => w.id)).toEqual(['w3', 'w2', 'w4', 'w5', 'w6', 'w7', 'w8'])
  })
})

describe('arrows and marks', () => {
  const boxes = [0, 1, 2, 3, 4].map(n => ({ x: (n % 3) * 100, y: Math.floor(n / 3) * 200 }))
  it.each([['ArrowDown', -1, 0], ['ArrowUp', -1, null], ['ArrowRight', 0, 1], ['ArrowRight', 4, 4], ['ArrowLeft', 0, 0], ['ArrowDown', 1, 4], ['ArrowDown', 2, 4], ['ArrowDown', 4, 4], ['ArrowUp', 4, 1], ['ArrowUp', 1, -1], ['Tab', 1, null]])('%s from %i', (k, i, to) => expect(stepTo(k, boxes, i)).toBe(to))
  it('no tiles, nowhere', () => expect(stepTo('ArrowDown', [], -1)).toBeNull())
  it('the typed words, also with a mistake in them', () => {
    expect(marked('The Long Harbor', 'long harbour')).toEqual([{ t: 'The ', hit: false }, { t: 'Long', hit: true }, { t: ' ', hit: false }, { t: 'Harbor', hit: true }])
    expect(marked('Café', 'cafe')).toEqual([{ t: 'Café', hit: true }]); expect(marked('', 'x')).toEqual([])
  })
})

describe('drawn', () => {
  function drawn () {
    const on = Object.fromEntries(['close', 'where', 'pick', 'press', 'play', 'chip', 'more', 'sortIn', 'say', 'status', 'check', 'empty', 'mean', 'widen'].map(k => [k, vi.fn()]))
    Object.assign(on, { art: (w, s) => h('span', { class: 'art ' + s }), artKey: () => 'x', tail: () => [], barred: c => !!c.bar, seeds: c => c.seeds == null ? null : c.seeds + ' seeders', page: () => null, acts: (w, c) => [{ k: 'details:' + c.id, label: 'details', to: '#/x' }, { k: 'add:' + c.id, label: c.inLib ? 'in library' : 'add', off: c.inLib, run: () => on.press(c.id) }, { k: 'page', label: 'its page', href: 'https://site.example/' }], rows: () => [], why: () => '', icon: () => h('i') })
    const v = findView(h, on); const k = kit()
    const m = (more = {}) => ({ ...k.find.view(MOTES), text: 'long harbor', page: 'home', status: null, says: [], empty: null, recent: [], deck: [], net: null, more: [], lone: null, canCheck: true, checked: false, ...more })
    return { on, v, k, m, press: (sel, ev) => v.el.querySelector(sel).dispatch('click', ev) }
  }
  it('a stranger\'s name is text, and a tile that did not change stays the same element', () => {
    const d = drawn(); d.k.find.results([work('a', { title: '<b>long</b>' }), work('b')]); d.v.update(d.m())
    const [a, b] = d.v.tiles(); expect(a.textContent).toContain('<b>long</b>'); expect(a.querySelector('b')).toBeNull()
    d.k.find.pick('b'); d.v.update(d.m()); expect(d.v.tiles()).toEqual([a, b]); expect(b.attrs['aria-current']).toBe('true'); expect(a.attrs['aria-current']).toBeUndefined()
    d.v.ring('a'); expect(a.classList.contains('cur')).toBe(true); b.dispatch('focus'); expect(d.on.pick).toHaveBeenCalledWith('b'); a.dispatch('click'); expect(d.on.press).toHaveBeenCalled()
    d.v.paneNow(null); expect(d.v.el.querySelector('.fpane').children).toEqual([])
  })
  it('the chosen card: play, its copies, where from, and one check', () => {
    const d = drawn(); const c1 = copy({ seeds: 4, hash: 'a', row: {} }); const c2 = copy({ lang: 'de', quality: '' }); d.k.find.results([work('a', { copies: [c1, c2] })]); d.v.update(d.m())
    d.press('.fgo .btn'); expect(d.on.play.mock.calls[0][1].id).toBe(c1.id)
    const rows = d.v.el.querySelectorAll('.fver'); expect(rows).toHaveLength(2); expect(rows[1].textContent).toContain('not stated · German'); rows[1].dispatch('click'); expect(d.on.play.mock.calls[1][1].id).toBe(c2.id)
    d.press('[data-k=fcheck]'); expect(d.on.check).toHaveBeenCalled(); d.v.update(d.m({ checked: true })); expect(d.v.el.querySelector('[data-k=fcheck]')).toBeNull()
    expect(d.v.el.querySelectorAll('a')[1].attrs).toMatchObject({ rel: 'noopener noreferrer', target: '_blank', 'data-pad': 'no' })
  })
  it('the sources can be checked when a site gives no counts, never for its own trackers', () => {
    const at = more => { const d = drawn(); d.k.find.results([work('a', { copies: [copy({ hash: 'a', row: {}, ...more })] })]); d.v.update(d.m()); return d.v.el.querySelector('.fnote')?.textContent ?? null }
    expect([at({}), at({ seeds: 3 }), at({ private: true }), at({ hash: null })]).toEqual([LAYER_TEXT.check, LAYER_TEXT.seeds + ' ' + LAYER_TEXT.check, null, null])
  })
  it('every copy has its own line: seeds, details, add, its page; a remote opens no stranger\'s site', () => {
    const d = drawn(); const all = [copy({ seeds: 212, note: '<b>a note</b>' }), copy({ inLib: true }), copy({ bar: true })]; d.k.find.results([work('a', { copies: all })]); d.v.update(d.m({ troubles: ['Finder could not search: <i>down</i>'] }))
    const rows = d.v.el.querySelectorAll('.fcopy'); expect(rows.map(r => r.querySelector('.fline').textContent)).toEqual(['212 seedersdetailsaddits page', 'detailsin libraryits page', 'detailsaddits page'])
    expect(rows[0].querySelector('.fsub').textContent).toBe(' <b>a note</b>'); rows[2].querySelector('button.flink').dispatch('click'); expect(d.on.press).toHaveBeenCalledWith(all[2].id)
    expect(rows.map(r => r.querySelector('button.fver').getAttribute('data-pad'))).toEqual([null, null, 'no']); expect(d.v.el.querySelector('.ftrouble').textContent).toContain('<i>down</i>')
  })
  it('chips, the line of the sources and what waits', () => {
    const d = drawn(); d.k.find.results([work('a'), work('b', { kind: 'music' })]); d.k.pass(FIND_MS.free + 1); d.k.find.results([work('c'), work('a'), work('b', { kind: 'music' })])
    d.v.update(d.m({ status: { text: '1 plugin still answers', turn: true }, more: [{ id: 'x', label: 'more from Finder' }], rest: 3, every: { key: 'kind:film', n: 9 } }))
    expect(d.v.el.querySelector('.fstat').textContent).toBe('1 plugin still answers'); expect(d.v.chips().length).toBe(4)
    d.v.chips()[0].dispatch('click'); d.v.chips()[1].dispatch('click'); d.v.chips().at(-1).dispatch('click'); expect(d.on.chip).toHaveBeenCalledTimes(2); expect(d.on.more).toHaveBeenCalled()
    expect(d.v.el.querySelector('.fmore').textContent).toBe('1 more result'); d.press('.fmore'); expect(d.on.sortIn).toHaveBeenCalled(); d.v.el.querySelector('.fend').children[0].dispatch('click'); expect(d.on.say).toHaveBeenCalledWith('more', 'x')
    d.v.update(d.m({ status: { text: 'Finder did not answer', bad: true, again: true } })); d.press('.fagain'); expect(d.on.status).toHaveBeenCalled()
  })
  it('the start, nothing found, one thing alone', () => {
    const d = drawn(); d.v.update(d.m({ text: '', recent: ['paper kites'], deck: [h('button', { class: 'ftile' })] }))
    expect(d.v.el.classList.contains('start')).toBe(true); d.press('.fwords .fchip'); expect(d.on.mean).toHaveBeenCalledWith('paper kites')
    d.v.update(d.m({ empty: emptyWords({ hidden: 0 }, { near: 'Paper Kites' }), says: sayings({ offline: true, plugins: 1 }) })); d.press('.facts .btn'); expect(d.on.empty).toHaveBeenCalledWith('near', 'Paper Kites'); d.press('.fsay .flink', {}); expect(d.on.say).toHaveBeenCalledWith('again', 'offline', expect.anything())
    d.v.update(d.m({ lone: h('p', { class: 'lone' }) })); expect(d.v.el.querySelector('.lone')).toBeTruthy(); d.press('[data-k=fwhere]'); d.v.veil.dispatch('click'); expect([d.on.where, d.on.close].every(f => f.mock.calls.length === 1)).toBe(true)
  })
  it('a phone\'s large first card, and no endless list', () => {
    const d = drawn(); const r = { key: 9, tier: 3, s: 1, reason: 'plays at once' }; d.k.find.results([work('a', { r, copies: [copy({ r, opens: true })] }), ...Array.from({ length: 70 }, (_, n) => work('w' + n))]); d.v.update(d.m())
    d.press('.ftopgo'); d.press('.ftop .btn'); expect(d.on.press).toHaveBeenCalled(); expect(d.v.el.querySelector('.ftop .btn').textContent).toBe('open')
    expect(d.v.tiles()).toHaveLength(FIND_MAX.group); expect(d.v.el.querySelector('.fend').textContent).toBe('show 11 more'); d.press('.fend .flink'); expect(d.on.widen).toHaveBeenCalledWith('film')
  })
})

describe('leaving the search and coming back', () => {
  it('what was unfolded is unfolded again', () => {
    const k = kit(); k.find.start({ text: 'work' }); k.find.more(); k.find.widen('film')
    const was = k.find.save(); k.find.end(); k.find.restore(was)
    k.find.results(Array.from({ length: FIND_MAX.group + 5 }, (_, n) => work('w' + n)))
    expect(k.find.all).toBe(true); expect(k.find.view(MOTES).groups[0].more).toBe(0)
  })
  it('a card with a page is a link to it: a new tab is the browser\'s, a plain click chooses', () => {
    const press = vi.fn(); const on = new Proxy({ press, page: w => w.id === 'b' ? null : '#/movie/' + w.id, rows: () => [], tail: () => [], acts: () => [], art: () => h('span'), artKey: () => '', icon: () => h('i'), seeds: () => null, barred: () => false, why: () => '' }, { get: (o, n) => o[n] || (() => null) })
    const v = findView(h, on); const k = kit(); k.find.start({ text: 'work' }); k.find.results([work('a'), work('b')])
    v.update({ ...k.find.view(MOTES), text: 'work', page: 'home', says: [], recent: [], deck: [], more: [], troubles: [] })
    const [a, b] = v.tiles(); expect([a.tagName, a.getAttribute('href'), b.tagName]).toEqual(['A', '#/movie/a', 'BUTTON'])
    const ev = more => ({ preventDefault: vi.fn(), ...more }); const [plain, ctrl, meta, shift] = [ev(), ev({ ctrlKey: true }), ev({ metaKey: true }), ev({ shiftKey: true })]
    for (const e of [ctrl, meta, shift]) { a.dispatch('click', e); expect(e.preventDefault).not.toHaveBeenCalled() }
    expect(press).not.toHaveBeenCalled(); a.dispatch('click', plain); expect(press).toHaveBeenCalledTimes(1); expect(plain.preventDefault).toHaveBeenCalled()
  })
  it('the field keeps its focus ring while the layer is open', () => {
    const css = readFileSync('style.css', 'utf8')
    expect(css).toMatch(/\.qbox input:focus-visible \{ outline: 2px solid var\(--accent\)/)
    expect(css).not.toMatch(/finding[^{}]*input[^{}]*\{[^}]*outline: 0/)
  })
})
