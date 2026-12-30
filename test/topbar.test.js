import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { headerModel, gateMark, bridgeMark, remoteMark, NARROW } from '../js/topbar.js'
import { parseDocument, selectAll } from '../js/source-dom.js'

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const ids = items => items.map(x => x.id)
const shown = items => ids(items.filter(x => x.shown))
const item = (m, id) => Object.values(m.groups).flat().find(x => x.id === id)
const ALL_ON = { bridge: true, fetching: 'fetching 2', remotes: ['Phone'], update: true, install: true }

describe('the mark for what the bridge holds back', () => {
  const STOPPED = { word: 'stopped', stopped: true, text: 'You stopped it.', acts: [] }; const VPN = { word: 'VPN', stopped: false, text: 'Through a VPN.', acts: [] }
  it('is not there without a gate', () => {
    for (const narrow of [true, false]) for (const facts of [{}, { bridge: true }, { bridge: true, gate: null }]) expect(item(headerModel({ ...facts, narrow }), 'gate-mark')).toMatchObject({ shown: false, text: '', title: '' })
  })
  it('stands with its word, before the bridge’s mark; on a narrow screen in the second line, first', () => {
    const wide = headerModel({ ...ALL_ON, gate: VPN }); expect(shown(wide.groups.status)).toEqual(['update', 'fetching', 'gate-mark', 'mode', 'remote-mark'])
    expect(item(wide, 'gate-mark')).toMatchObject({ text: 'VPN', title: 'Through a VPN.', is: '' })
    const narrow = headerModel({ ...ALL_ON, gate: STOPPED, narrow: true }); expect(narrow.groups.late[0]).toMatchObject({ id: 'gate-mark', text: 'stopped', is: 'stopped' }); expect(ids(narrow.groups.status)).toEqual(['mode', 'net-mark', 'remote-mark'])
  })
  it('while it is stopped the header does not say that something is fetched', () => {
    for (const narrow of [true, false]) { expect(item(headerModel({ ...ALL_ON, gate: STOPPED, narrow }), 'fetching').shown).toBe(false); expect(item(headerModel({ ...ALL_ON, gate: VPN, narrow }), 'fetching').shown).toBe(true) }
  })
  it('no phone presses it, and its glyph is read by nobody', () => {
    const el = selectAll(parseDocument(read('index.html')), '#gate-mark')[0]
    expect(el.attrs).toMatchObject({ 'data-pad': 'no', type: 'button', 'aria-haspopup': 'dialog' }); expect(el.attrs).toHaveProperty('hidden')
    expect(selectAll(el, '.gglyph')[0].attrs).toMatchObject({ 'aria-hidden': 'true' })
  })
  it('a VPN and a proxy have a drawing each, one that is only likely the tunnel without its mote, all else the square', () => {
    const icon = mark => gateMark(mark).icon
    expect(icon({ ...VPN, icon: 'vpn' })).toBe('vpn'); expect(icon(STOPPED)).toBe(''); expect(icon(null)).toBe('')
    const el = selectAll(parseDocument(read('index.html')), '#gate-mark')[0]; const css = read('style.css')
    for (const c of ['gvpn', 'gproxy']) expect(selectAll(el, '.gglyph .' + c), c).toHaveLength(1)
    for (const i of ['vpn', 'likely', 'proxy']) expect(css, i).toContain(`.gmark[data-icon="${i}"]`.replace('.gmark', ''))
    expect(css).toContain('.gmark[data-icon="likely"] .gmote { display: none; }')
  })
})
describe('headerModel', () => {
  it('with nothing connected: search, the webrtc mark, the words', () => {
    const m = headerModel({ bridge: false })
    expect(m.order).toEqual(['search', 'status', 'words', 'late'])
    expect(shown(m.groups.status)).toEqual(['mode'])
    expect(shown(m.groups.words)).toEqual(['btn-open', 'settings-link', 'help-link'])
    expect(m.groups.late).toEqual([])
  })
  it('says nothing about the bridge until the page has asked for it', () => {
    expect(item(headerModel({ fetching: 'fetching 1' }), 'mode').shown).toBe(false)
    expect(item(headerModel({ fetching: 'fetching 1', bridge: true }), 'mode')).toMatchObject({ shown: true, live: true, text: 'bridge' })
  })
  it('keeps the marks together, before every word', () => {
    const m = headerModel(ALL_ON)
    expect(shown(m.groups.status)).toEqual(['update', 'fetching', 'mode', 'remote-mark'])
    expect(shown(m.groups.words)).toEqual(['btn-open', 'settings-link', 'help-link', 'install'])
  })
  it('narrow: the marks and words on the first line, what comes and goes beside the search field below', () => {
    const m = headerModel({ ...ALL_ON, narrow: true })
    expect(m.order).toEqual(['status', 'words', 'search', 'late'])
    expect(shown(m.groups.status)).toEqual(['mode', 'remote-mark'])
    expect(shown(m.groups.words)).toEqual(['btn-open', 'settings-link', 'help-link'])
    expect(shown(m.groups.late)).toEqual(['fetching', 'update', 'install'])
    expect(shown(headerModel({ narrow: true }).groups.late)).toEqual([])
  })
  it('wide or narrow, holds the same items saying the same things', () => {
    for (const facts of [{}, ALL_ON]) {
      const all = narrow => Object.values(headerModel({ ...facts, narrow }).groups).flat().sort((a, b) => a.id < b.id ? -1 : 1)
      expect(all(true)).toEqual(all(false))
    }
  })
  it('says what is fetched and leads to the bridge page, and is gone when nothing is', () => {
    expect(item(headerModel({ fetching: '3 waiting' }), 'fetching')).toEqual({ id: 'fetching', shown: true, text: '3 waiting', title: 'What the bridge is fetching to warm or keep', href: '#/settings/bridge' })
    expect(item(headerModel(), 'fetching').shown).toBe(false)
  })
  it('says a new version and an install offer only when there is one', () => {
    const on = headerModel({ update: true, install: true })
    expect(item(on, 'update')).toMatchObject({ shown: true, text: 'updated · reload', title: 'A new version of Mote is ready. Reload to use it.' })
    expect(item(on, 'install')).toMatchObject({ shown: true, text: 'install', title: 'Install Mote as an app' })
    expect(item(headerModel(), 'update').shown).toBe(false)
    expect(item(headerModel(), 'install').shown).toBe(false)
  })
})

describe('the marks', () => {
  it('bridge: live and leads to its page, or leads to how to get one', () => {
    expect(bridgeMark({ bridge: true })).toEqual({ id: 'mode', shown: true, live: true, text: 'bridge', title: 'Bridge: TCP peers, trackers and the DHT', href: '#/settings/bridge', guide: false })
    expect(bridgeMark()).toEqual({ id: 'mode', shown: true, live: false, text: 'webrtc', title: 'WebRTC peers only. Select for bridge setup.', href: null, guide: true })
    expect(bridgeMark({ looking: true })).toEqual({ id: 'mode', shown: true, live: false, text: 'looking…', title: 'Looking for the bridge. Select for bridge setup.', href: null, guide: true })
    expect(bridgeMark({ bridge: true, looking: true }).text).toBe('bridge')
  })
  it('remote: only while a phone is connected, naming each', () => {
    expect(remoteMark()).toMatchObject({ shown: false, live: false, title: '' })
    expect(remoteMark({ remotes: ['Phone'] })).toEqual({ id: 'remote-mark', shown: true, live: true, text: 'remote', title: 'Phone is connected', href: '#/devices/remotes' })
    expect(remoteMark({ remotes: ['Phone', 'Tablet'] })).toMatchObject({ shown: true, text: '2 remotes', title: 'Phone, Tablet are connected' })
  })
  it('remote: a Mote this device controls keeps it there, and a press opens the remote', () => {
    const at = { id: 'remote-mark', shown: true, href: '#/remote' }
    expect(remoteMark({ control: { name: 'Den', live: false } })).toEqual({ ...at, live: false, text: 'remote', title: 'Open the remote for Den' })
    expect(remoteMark({ control: { name: '', live: false } }).title).toBe('Open the remote for another Mote')
    expect(remoteMark({ control: { name: 'Den', live: true } })).toEqual({ ...at, live: true, text: 'Den', title: 'This device controls Den' })
    expect(remoteMark({ control: { name: '', live: true } }).text).toBe('remote')
  })
  it('remote: both ways at once, the title names both', () => {
    expect(remoteMark({ control: { name: 'Den', live: true }, remotes: ['Phone'] })).toMatchObject({ live: true, text: 'Den', title: 'This device controls Den. Phone is connected', href: '#/remote' })
    expect(remoteMark({ control: { name: 'Den', live: false }, remotes: ['Phone', 'Tablet'] })).toMatchObject({ live: false, text: 'remote', title: 'Open the remote for Den. Phone, Tablet are connected', href: '#/remote' })
  })
  it('remote: a long name is cut at 12 characters, never inside one', () => {
    const text = n => remoteMark({ control: { name: n, live: true } }).text
    expect(text('Twelve chars')).toBe('Twelve chars')
    expect(text('The living room')).toBe('The living…')
    expect([...text('\u{1F4FA}'.repeat(13))].length).toBe(12)
  })
})

describe('index.html and style.css', () => {
  const doc = parseDocument(read('index.html'))
  it('the page is written in the wide order, so nothing moves on a desktop', () => {
    const m = headerModel(ALL_ON)
    const want = m.order.flatMap(id => m.groups[id] ? [id, ...ids(m.groups[id])] : [id])
    const have = selectAll(doc, '.bar1 [id]').map(n => n.attrs.id).filter(id => want.includes(id))
    expect(have).toEqual(want)
  })
  it('where the bridge mark has no word, webrtc is a hollow dot, not only another colour', () => {
    const css = read('style.css')
    const narrow = css.slice(css.indexOf(`@media (max-width: ${NARROW}px) {\n  .bar1 { flex-wrap`))
    expect(narrow.slice(0, narrow.indexOf('\n}'))).toMatch(/\.mark \.dot:not\(\.live\) \{ background: none; border: /)
  })
  it('style.css breaks the header into two lines at the same width', () => {
    expect(read('style.css')).toMatch(new RegExp(`@media \\(max-width: ${NARROW}px\\) \\{\\s*\\.bar1 \\{ flex-wrap: wrap`))
  })
})

describe('the mark for all networks together', () => {
  it('is there only when it has something to say, beside the bridge\u2019s mark at any width', () => {
    for (const narrow of [true, false]) {
      expect(item(headerModel({ bridge: true, narrow }), 'net-mark')).toMatchObject({ shown: false, text: '' })
      const m = headerModel({ ...ALL_ON, narrow, net: { word: 'sharing', is: 'on', text: 'Others can fetch what you share.' } })
      expect(item(m, 'net-mark')).toMatchObject({ shown: true, text: 'sharing', title: 'Others can fetch what you share.', is: 'on' }); expect(ids(m.groups.status)).toContain('net-mark')
    }
  })
  it('is drawn as the marks beside it, and is no remote\u2019s to press', () => {
    const el = selectAll(parseDocument(read('index.html')), '#net-mark')[0]
    expect(el.attrs['data-pad']).toBe('no'); expect(el.attrs.class.split(' ')).toContain('mark')
  })
})
