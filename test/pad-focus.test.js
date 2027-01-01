import { describe, it, expect } from 'vitest'
import { PAD_TARGETS, PAD_SKIPS, PAD_GROUPS, PAD_UNDER, PAD_RINGS, PAD_SELECT, classify, enterOf, itemKey, routeMemory, afterDraw, landing } from '../js/pad-focus.js'
import { readFileSync } from 'node:fs'
import { parseDocument, selectAll } from '../js/source-dom.js'

// Mote's markup in miniature, each control marked with what a TV remote should make of it (data-want).
const PAGE = `
<header class="top"><div class="bar1">
  <a class="brand" href="#/" data-want="skip">mote</a>
  <input id="q" type="search" data-want="skip">
  <div class="stat"><button class="textbtn" data-want="skip">updated</button><a class="textbtn fetchword" href="#/settings/bridge" data-want="skip">fetching 2</a>
    <button class="textbtn mark" data-want="skip">bridge</button><a class="textbtn mark" href="#/devices/remotes" data-want="skip">remote</a></div>
  <div class="words"><button id="btn-open" class="textbtn" data-pad="no" data-want="skip">open</button>
    <a id="settings-link" class="textbtn" href="#/settings" data-want="skip">settings</a></div>
</div>
<nav id="tabs" class="pivots"><a href="#/" data-want="target">home</a><a href="#/movies" aria-current="page" data-want="target">movies</a></nav>
<nav id="subnav"><div class="stabs"><a href="#/movies?f=all" data-want="target">all</a></div><select data-want="skip"><option>a</option></select></nav>
</header>
<main id="view">
  <a class="back" href="#/movies" data-want="target">movies</a>
  <section class="detail"><div class="dmain"><div class="actions">
    <button class="btn" data-k="play" data-pad-start data-want="target">play</button>
    <button class="btn sec" data-k="share" data-want="skip">share</button>
    <button class="btn sec" data-k="watched" data-want="target">mark watched</button>
    <button class="btn sec" data-k="identify" data-want="skip">edit</button>
    <button class="btn sec" data-k="adopt" data-pad="no" data-want="skip">add to library</button>
    <label class="speed">speed <select class="rate" data-want="skip"></select></label>
  </div>
  <div class="diskline"><span class="cs">not cached</span><span class="dd">4.2 GB</span><div class="dacts"><button class="link" data-k="disk:0" data-want="target">warm</button><button class="link" data-k="disk:1" data-want="target">keep</button></div></div>
  <div class="diskline"><span class="cs">kept</span><div class="dacts"><a class="link" href="#/t/1" data-k="disk:0" data-pad="skip" data-want="skip">files</a></div></div>
  <div class="diskline"><span class="cs">on Den</span><div class="dacts"><button class="link" data-k="disk:0" data-pad="no" data-want="skip">warm</button></div></div>
  <div class="diskbar"><button class="link" data-want="skip">warm all</button></div>
  <div class="diskbar diskline"><div class="dacts"><button class="link" data-k="disk:0" data-want="skip">warm all</button><button class="link" data-k="disk:1" data-want="skip">keep all</button></div></div>
  <p class="small"><button class="link" data-want="skip">look up again</button></p>
  <button class="hline" type="button" data-want="target">stream health 82 · streams well</button>
  <p class="hline" data-want="skip">stream health needs the bridge</p></div></section>
  <section class="shelf"><div class="grid">
    <div class="tile"><a href="#/movies/a" data-want="target"><div class="art"></div><div class="s">2016<span class="hm" role="img" data-want="skip"></span></div></a><button class="ib x" data-want="skip">x</button></div>
  </div></section>
  <div class="list"><div class="row"><div class="rmain"><a class="rt" href="#/t/1/0" data-want="target">Episode 1</a></div>
    <div class="ract"><button class="ib" data-want="skip">mark</button><button class="ib go" data-want="skip">play</button></div></div>
    <div class="row trk"><div class="rmain"><button class="rt" data-want="target">01 · First</button></div><button class="ib more" data-want="target">more</button></div></div>
  <div id="row-menu"><div role="menu"><button class="di" data-want="target">play next</button><button class="di" aria-disabled="true" data-want="target">add to queue</button></div></div>
  <div class="dlg"><div class="queue"><div class="qhead"><button class="btn sec sm" data-k="clear" data-pad="skip" data-want="skip">clear</button></div>
    <div class="row trk" data-q="q1"><span class="qact"><button class="ib" data-want="target">up</button><button class="ib" data-want="target">remove</button></span></div></div></div>
  <div class="actions" data-pad="skip"><button class="btn sec" data-want="skip">remove</button></div>
  <div class="actions"><button class="btn" data-pad-start data-want="target">play</button><button class="btn sec" data-pad="skip" data-want="skip">save all</button></div>
  <div class="drows"><div class="drow"><div class="dacts"><a class="btn" href="#/devices/1" data-want="target">open library</a></div></div></div>
  <ul class="apptabs"><li><a href="#/x/a.b/c" data-want="target">tab</a></li></ul>
  <div data-pv=""><nav class="subpivots ptabs"><a class="ptab" href="#/x/a.b/d" data-want="target">one</a></nav>
    <div class="prow"><button class="btn" data-want="target">go</button><button class="link" data-want="skip">more</button></div>
    <div class="tile"><button class="ptile" data-want="target"><div class="art"></div></button></div>
    <label class="field"><input data-want="skip"></label></div>
  <section class="dsec"><details class="chaps"><summary data-want="target">chapters</summary></details></section>
  <div class="files"><details><summary data-want="target">CD1</summary><div class="tree"></div></details></div>
  <details><summary data-want="skip">access</summary></details>
  <div class="list"><div class="row"><div class="rmain"><span class="rt" data-want="skip">needs its hash</span></div>
    <div class="ract"><button class="btn sm sec" data-want="skip">add</button><button class="btn sm" data-pad="target" data-want="target">open</button></div></div></div>
  <p><button class="btn" data-k="scope-all" data-pad="target" data-pad-start data-want="target">show everything</button></p>
  <p><button class="btn" data-want="skip">an ordinary button in a paragraph</button></p>
  <input data-pad="target" data-want="skip">
  <button class="btn" data-pv="" data-want="target">a plugin view that is one button</button>
  <span data-pad="target" data-want="target">own target</span>
  <div data-pad="skip"><a class="rt" href="#/x" data-pad="target" data-want="target">its own word wins</a></div>
</main>
<div id="dock" class="dock"><div class="ctl"><button class="ib go" data-want="skip">play</button><button class="ib tp" data-want="skip">next</button></div></div>
<div class="dock"><button class="peersb" data-want="skip">peers</button></div>
<div id="dock2" class="dock full"><div class="ctl"><button class="ib go" data-want="skip">mini dock: not full</button></div></div>
<div id="theater"><header><button class="ib" data-want="skip">close</button><button class="peersb" data-want="target">peers</button></header>
  <div class="stage"><div class="loader"><div class="lbox"><div class="lact"><button class="btn sec sm" data-want="target">cancel</button><button class="link" data-want="skip">get the bridge</button><button class="link lpeers" data-want="target">hide peers</button></div></div></div>
    <div class="upnext"><div class="actions"><button class="btn sm" data-want="target">play now</button><button class="btn sec sm" data-want="target">cancel</button></div><button class="link un-auto" data-want="skip">auto</button></div></div>
  <footer><button class="btn sec sm" data-want="target">fix audio</button><span class="pbtns"><button class="btn sec sm" data-want="skip">plugin</button></span></footer></div>
<div id="modal"><div class="dlg"><input class="url" data-want="skip"><button class="btn sm sec" data-want="target">cancel</button>
  <div class="foot" data-pad="no"><button class="btn sm" data-want="skip">open</button></div>
  <div class="cands"><div><button class="cand" data-want="target">a match</button></div></div></div></div>
`
const FULL = '<div id="dock" class="dock full"><div class="info"><button class="peersb" data-want="target">peers</button></div><div class="ctl"><button class="ib tp" data-want="target">back 30</button><button class="ib go" data-want="target">play</button><button class="ib" data-want="skip">share</button><input type="range" data-want="skip"></div><button class="chap" data-want="target">chapters</button><div class="dstate"><button class="link dagain" data-want="target">try again</button></div></div>'

const VIEW = '<div id="dock" class="dock full pv"><div class="pvhead"><div class="pvvis"><button data-want="target">cover</button><button data-want="target">words</button></div><button class="ib" data-want="target">queue</button><button class="ib" data-want="target">leave</button></div><aside class="pvqueue"><div class="queue"><div class="row trk"><span class="qact"><button class="ib" data-want="target">up</button></span></div><button class="btn sec sm" data-pad="skip" data-want="skip">clear</button></div></aside><div class="ctl"><button class="ib mode tp" data-want="target">shuffle</button><button class="ib go" data-want="target">play</button></div><div class="pvmore"><button class="ib" data-want="target">more</button></div></div>'

const up = n => { const out = []; for (let p = n; p && p.tag && p.tag !== '#document'; p = p.parent) out.push(p); return out }
const attr = (n, k) => n.attrs?.[k]
function facts (doc, n) {
  const hits = sels => sels.some(s => selectAll(doc, s).includes(n))
  return {
    pad: attr(n, 'data-pad') || '',
    no: up(n).some(p => attr(p, 'data-pad') === 'no'),
    skipped: up(n).some(p => attr(p, 'data-pad') === 'skip'),
    bySkip: hits(PAD_SKIPS),
    field: ['input', 'select', 'textarea', 'video'].includes(n.tag),
    byTarget: hits(PAD_TARGETS),
    mayPress: true
  }
}
const verdicts = html => { const doc = parseDocument(html); return selectAll(doc, '[data-want]').map(n => [n, classify(facts(doc, n)), attr(n, 'data-want')]) }

describe('the target table', () => {
  it('reaches what a TV remote should, and nothing a pointer is for', () => {
    const wrong = [...verdicts(PAGE + FULL), ...verdicts(VIEW)].filter(([, got, want]) => got !== want).map(([n, got]) => `${n.tag}.${attr(n, 'class') || ''} "${attr(n, 'data-want')}" got ${got}`)
    expect(wrong).toEqual([])
  })
  it('has nothing of the real header\'s first line: a remote\'s arrows start at the pivots', () => {
    const doc = parseDocument(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))
    const els = selectAll(doc, '.bar1 a, .bar1 button, .bar1 input')
    expect(els.map(n => attr(n, 'id'))).toEqual([undefined, 'scope', 'q', 'update', 'fetching', 'gate-mark', 'mode', 'net-mark', 'remote-mark', 'btn-open', 'settings-link', 'help-link', 'install'])
    for (const n of els) expect(classify(facts(doc, n))).toBe('skip')
    // what a remote may not press at all stays marked so
    expect(els.filter(n => facts(doc, n).no).map(n => attr(n, 'id'))).toEqual(['gate-mark', 'net-mark', 'btn-open', 'help-link'])
  })
  it('is one valid selector each, joined for the page', () => {
    const doc = parseDocument('<p></p>')
    for (const s of [...PAD_TARGETS, ...PAD_SKIPS, ...PAD_GROUPS.map(g => g[0]), ...PAD_UNDER, ...PAD_RINGS.map(r => r[0]), ...PAD_RINGS.map(r => r[1])]) expect(() => selectAll(doc, s)).not.toThrow()
    expect(PAD_SELECT.target.split(', ')).toEqual(PAD_TARGETS)
    expect(PAD_SELECT.skip.split(', ')).toEqual(PAD_SKIPS)
    expect(PAD_SELECT.groups.split(', ')).toEqual(PAD_GROUPS.map(g => g[0]))
    expect(PAD_SELECT.under.split(', ')).toEqual(PAD_UNDER)
    expect(PAD_SELECT.ring.split(', ')).toEqual(PAD_RINGS.map(r => r[0]))
    for (const r of PAD_RINGS) expect(['in', 'up']).toContain(r[2])
    for (const [, e] of PAD_GROUPS) expect(enterOf(null, e)).toBe(e)
  })
})

describe('classify', () => {
  const T = { byTarget: true, mayPress: true }
  it('is default deny', () => {
    expect(classify()).toBe('skip')
    expect(classify({ mayPress: true })).toBe('skip')
    expect(classify(T)).toBe('target')
  })
  it('never targets a hidden, disabled or data-pad="no" control', () => {
    expect(classify({ ...T, hidden: true })).toBe('skip')
    expect(classify({ ...T, disabled: true })).toBe('skip')
    expect(classify({ ...T, no: true })).toBe('skip')
    expect(classify({ ...T, pad: 'no' })).toBe('skip')
    expect(classify({ pad: 'target', mayPress: true, no: true })).toBe('skip')
  })
  it('takes its own data-pad="target" over a skip around it, but not over the press rules', () => {
    expect(classify({ pad: 'target', skipped: true, mayPress: true })).toBe('target')
    expect(classify({ pad: 'target', field: true, mayPress: true })).toBe('skip') // a field never, whatever it says
    expect(classify({ pad: 'target', mayPress: false })).toBe('skip')
  })
  it('skips what a box around it skips, the skip table, and every field', () => {
    expect(classify({ ...T, skipped: true })).toBe('skip')
    expect(classify({ ...T, pad: 'skip' })).toBe('skip')
    expect(classify({ ...T, bySkip: true })).toBe('skip')
    expect(classify({ ...T, field: true })).toBe('skip')
  })
  it('needs the press rules too: a refused view has no targets', () => {
    expect(classify({ byTarget: true, mayPress: false })).toBe('skip')
  })
})

describe('enterOf', () => {
  it('is the box\'s own word, else the table\'s, else nearest', () => {
    expect(enterOf('memory', 'current')).toBe('memory')
    expect(enterOf('bogus', 'current')).toBe('current')
    expect(enterOf(undefined, undefined)).toBe('nearest')
  })
})

describe('landing', () => {
  it('lands only on the view a remote asked for, once it has content', () => {
    expect(landing({ pending: 'home', view: 'home', content: true })).toBe(true)
    expect(landing({ pending: 'search', view: 'search', content: true })).toBe(true)
    expect(landing({ pending: 'search', view: 'search', content: false })).toBe(false) // results still coming
    expect(landing({ pending: 'home', view: 'movies', content: true })).toBe(false)
    expect(landing({ pending: '', view: 'search', content: true })).toBe(false) // a new query cancelled it
    expect(landing()).toBe(false)
  })
})

describe('itemKey', () => {
  it('is the data-k, else the link, else the place in the group', () => {
    expect(itemKey({ k: 'play', href: '#/x' })).toBe('k:play@')
    expect(itemKey({ href: '#/movies/a' })).toBe('h:#/movies/a@')
    // one album on two shelves is two tiles: back lands on the shelf it left
    expect(itemKey({ k: 'album:a', group: '.grid#0' })).not.toBe(itemKey({ k: 'album:a', group: '.grid#1' }))
    expect(itemKey({ href: '#/a', group: '.grid#1' })).toBe('h:#/a@.grid#1')
    expect(itemKey({ group: '.actions#2', index: 3 })).toBe('i:.actions#2:3')
    expect(itemKey()).toBe('i::0')
  })
})

describe('routeMemory', () => {
  it('remembers the last target per route and per group', () => {
    const m = routeMemory()
    m.remember('#/movies', 'grid#0', 'h:#/movies/b')
    m.remember('#/movies', '#tabs#0', 'h:#/movies')
    expect(m.last('#/movies')).toBe('h:#/movies')
    expect(m.groups('#/movies')).toEqual({ 'grid#0': 'h:#/movies/b', '#tabs#0': 'h:#/movies' })
    m.remember('#/movies', null, 'h:back') // on its own: the route's last, no group
    expect(m.last('#/movies')).toBe('h:back')
    expect(m.groups('#/movies')).toEqual({ 'grid#0': 'h:#/movies/b', '#tabs#0': 'h:#/movies' })
  })
  it('knows nothing of a route it never saw, and gives a copy', () => {
    const m = routeMemory()
    expect(m.last('#/')).toBe(null)
    expect(m.groups('#/')).toEqual({})
    m.remember('#/', 'g', 'k:a')
    m.groups('#/').g = 'k:b'
    expect(m.groups('#/')).toEqual({ g: 'k:a' })
  })
  it('ignores what is not a route or a key', () => {
    const m = routeMemory()
    m.remember(null, 'g', 'k:a'); m.remember('#/', 'g', '')
    expect(m.size).toBe(0)
  })
  it('keeps the routes used last, at most cap', () => {
    const m = routeMemory(2)
    m.remember('#/a', 'g', 'k:1'); m.remember('#/b', 'g', 'k:2'); m.remember('#/a', 'g', 'k:3'); m.remember('#/c', 'g', 'k:4')
    expect(m.size).toBe(2)
    expect(m.last('#/b')).toBe(null) // used least lately
    expect(m.last('#/a')).toBe('k:3')
    m.forget('#/a')
    expect(m.last('#/a')).toBe(null)
  })
  it('holds 40 routes by default', () => {
    const m = routeMemory()
    for (let i = 0; i < 50; i++) m.remember('#/' + i, null, 'k:' + i)
    expect(m.size).toBe(40)
    expect(m.last('#/9')).toBe(null)
    expect(m.last('#/10')).toBe('k:10')
  })
})

describe('afterDraw', () => {
  it('leaves focus alone without a remote, or when it survived the redraw', () => {
    expect(afterDraw({ focusLost: true, had: true })).toBe('leave')
    expect(afterDraw({ padMode: true })).toBe('leave')
    expect(afterDraw()).toBe('leave')
  })
  it('puts it back where memory says, else on the start', () => {
    expect(afterDraw({ padMode: true, focusLost: true, had: true })).toBe('restore')
    expect(afterDraw({ padMode: true, focusLost: true })).toBe('start')
  })
  it('lands on the first result after a remote search, focus lost or not', () => {
    expect(afterDraw({ padMode: true, land: true, had: true })).toBe('start')
    expect(afterDraw({ padMode: false, land: true })).toBe('leave')
  })
})
