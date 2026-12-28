import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { frontModel, elsewhere, ELSEWHERE, FRONT_TEXT, FRONT_PLUGINS, NARROW } from '../js/front.js'
import { NOTICE_TEXT } from '../js/onboard.js'
import { BUILDS, SOURCE, downloadUrl } from '../js/platform.js'
import { SUGGESTED } from '../js/plugin-repo.js'
import { docsHref, href, parseRoute, pivotOf } from '../js/routes.js'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const ids = m => m.parts.map(p => p.id)
const part = (m, id) => m.parts.find(p => p.id === id)
const win = { platform: 'windows' }

describe('who gets the front page', () => {
  it('no bridge, nothing in the library: all of it, the bridge first', () => {
    const m = frontModel(win)
    expect([m.whole, m.box, ids(m)]).toEqual([true, true, ['bridge', 'plugins', 'open']])
    expect(part(m, 'bridge')).toMatchObject({ state: 'offer', without: FRONT_TEXT.without, decline: true, required: false })
  })
  it('a library, with or without a bridge: none of it', () => {
    for (const x of [{}, { bridge: true }, { declined: true }, { webrtc: false }, { platform: 'ios' }, { looking: true }]) expect(frontModel({ ...win, empty: false, ...x })).toBeNull()
  })
  it('declined: the same page, the bridge down to one line', () => {
    const m = frontModel({ ...win, declined: true })
    expect(part(m, 'bridge')).toMatchObject({ state: 'folded' }); expect(part(m, 'bridge').button).toBeUndefined()
    expect(ids(m)).toEqual(['bridge', 'plugins', 'open'])
  })
  it('a paired bridge: the field, and the plugins until one is installed', () => {
    expect(frontModel({ ...win, bridge: true })).toMatchObject({ whole: false, box: true, parts: [{ id: 'plugins' }] })
    expect(frontModel({ ...win, bridge: true, installed: ['x.y'] }).parts).toEqual([])
    expect(frontModel({ ...win, bridge: true, installed: null }).parts).toEqual([])
  })
  it('one being looked for: only the field; never an offer to install it', () => {
    expect(frontModel({ ...win, looking: true })).toEqual({ whole: false, box: true, parts: [] })
  })
  it('a page that cannot stream: the bridge first and required, no field that could not play', () => {
    for (const x of [{}, { narrow: true }, { declined: true }]) {
      const m = frontModel({ ...win, webrtc: false, ...x })
      expect([m.box, ids(m)[0]]).toEqual([false, 'bridge'])
      expect(part(m, 'bridge')).toMatchObject({ state: 'offer', required: NOTICE_TEXT.required, without: false, decline: false })
    }
  })
  it('#/about: the whole page whatever the library and the bridge are', () => {
    const about = { ...win, about: true, empty: false }
    expect(part(frontModel(about), 'bridge')).toMatchObject({ state: 'offer', decline: false })
    for (const empty of [true, false]) expect(part(frontModel({ ...about, empty, declined: true }), 'bridge').state).toBe('offer')
    expect(part(frontModel({ ...about, bridge: true }), 'bridge')).toMatchObject({ state: 'connected' })
    expect(part(frontModel({ ...about, looking: true }), 'bridge')).toMatchObject({ state: 'looking' })
    expect(frontModel({ ...about, looking: true }).box).toBe(true)
    for (const x of [{ bridge: true }, { looking: true }]) expect(part(frontModel({ ...about, ...x }), 'bridge').button).toBeUndefined()
    expect(part(frontModel({ ...about, webrtc: false }), 'bridge').required).toBe(NOTICE_TEXT.required)
    expect(frontModel({ ...about, webrtc: false, bridge: true }).box).toBe(true)
  })
  it('a narrow window: plugins before the bridge', () => {
    const m = frontModel({ ...win, narrow: true })
    expect(ids(m)).toEqual(['plugins', 'bridge', 'open'])
    expect([part(m, 'bridge').corner, part(frontModel(win), 'bridge').corner]).toEqual([false, FRONT_TEXT.corner]) // the header has no word there
  })
  it('no plugins where they cannot run; an installed one says so', () => {
    expect(ids(frontModel({ ...win, installed: null }))).toEqual(['bridge', 'open'])
    expect(part(frontModel({ ...win, installed: [FRONT_PLUGINS[1].id] }), 'plugins').list.map(p => p.installed)).toEqual([false, true])
  })
})

describe('the bridge for each system', () => {
  const offer = platform => part(frontModel({ platform }), 'bridge')
  it('Windows: the download, and platform.js’s steps', () => {
    expect(offer('windows').button).toEqual({ do: 'download', text: 'download for Windows', href: downloadUrl('windows') })
    expect(offer('windows').steps).toBe(BUILDS.windows.steps)
  })
  it.each(['macos', 'linux-x64', 'linux-arm64'])('%s: its own lines to copy', id => {
    const { button, steps } = offer(id)
    expect(button).toEqual({ do: 'copy', text: 'copy the three lines', code: BUILDS[id].steps[0].code }); expect(steps).toBe(BUILDS[id].steps)
  })
  it('Android: the dialog, said to be Termux, or this phone as a remote', () => {
    expect(offer('android')).toMatchObject({ button: { do: 'choose', text: 'set it up in Termux' }, note: 'It runs inside Termux, a terminal app: five lines to paste.', steps: [], remote: FRONT_TEXT.remote })
  })
  it('iPhone and iPad: no button and nothing to decline', () => {
    const p = offer('ios')
    expect(p).toMatchObject({ state: 'ios', lead: FRONT_TEXT.ios, remote: FRONT_TEXT.remote }); expect(p.button).toBeUndefined(); expect(p.decline).toBeUndefined()
    expect(part(frontModel({ platform: 'ios', declined: true, webrtc: false }), 'bridge').state).toBe('ios')
  })
  it('unknown: the whole list', () => expect(offer(null).button).toEqual({ do: 'choose', text: 'choose your system' }))
})

it('at mote.watch: where the bridge’s tab opens, and nothing that a bridge would do here', () => {
  const at = host => part(frontModel({ ...win, host }), 'bridge')
  expect(at('mote.watch')).toMatchObject({ place: ELSEWHERE.text, started: false, corner: false, button: { do: 'download' } })
  for (const host of ['jaminb.github.io', 'localhost', 'x.mote.watch', '']) { expect(at(host)).toMatchObject({ place: '', started: true, corner: FRONT_TEXT.corner }); expect(elsewhere(host)).toBe('') }
})

describe('what it says is so', () => {
  it('every link leads somewhere', () => {
    const pages = [FRONT_TEXT.how, FRONT_TEXT.bridgeHow, FRONT_TEXT.pluginsHow, FRONT_TEXT.privacyLink, FRONT_TEXT.remote.link]
    for (const { page } of pages) { expect(docsHref(page)).toBe('docs/#/' + page); expect(existsSync(new URL(`../docs/${page}.md`, import.meta.url)), page).toBe(true) }
    expect(part(frontModel(), 'open')).toMatchObject({ href: SOURCE.repo, text: SUGGESTED })
    expect(parseRoute(href.about()).view).toBe('about'); expect(pivotOf(parseRoute('#/about'))).toBeNull(); expect(parseRoute('#/about/x').view).toBe('home')
    expect([parseRoute(href.plugins()).view, parseRoute(href.backup()).view, parseRoute(href.bridge()).view]).toEqual(['plugins', 'backup', 'bridge'])
  })
  it('the plugins are the repository’s own, by their own names', () => {
    const own = JSON.parse(read('mote-plugins.json')).plugins
    expect(FRONT_PLUGINS.map(p => p.id)).toEqual(own.map(p => p.id))
    const [archive, subs] = own.map(p => JSON.parse(read(p.path + '/plugin.json')))
    expect(FRONT_PLUGINS.map(p => p.name)).toEqual([archive.name, subs.name])
    expect(archive.main).toBeUndefined() // "contains no code"
    expect(subs.contributes.actions[0].label).toBe(FRONT_PLUGINS[1].text.find(x => x.b).b)
    expect(subs.contributes.settings.find(s => s.key === 'language').options).toHaveLength(20)
    expect(FRONT_TEXT.pluginsAdd).toContain(SUGGESTED)
    expect(part(frontModel(), 'plugins').lead).toMatch(/^Two today/)
  })
  it('the license is MIT for the page, the bridge and both plugins', () => {
    expect(read('bridge/Cargo.toml')).toMatch(/^license = "MIT"$/m)
    expect(read('LICENSE')).toMatch(/MIT License/)
    for (const p of JSON.parse(read('mote-plugins.json')).plugins) expect(JSON.parse(read(p.path + '/plugin.json')).license).toBe('MIT')
  })
  it('it is laid out where the model says it is narrow', () => expect(read('style.css')).toContain(`@media (max-width: ${NARROW}px) { /* front.js NARROW */`))
})
