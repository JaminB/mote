import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { frontModel, tileGrid, pluginIn, elsewhere, ELSEWHERE, FRONT_TEXT, FRONT_PLUGINS, FRONT_COLS } from '../js/front.js'
import { NOTICE_TEXT } from '../js/onboard.js'
import { BUILDS, downloadUrl } from '../js/platform.js'
import { BOX_ONLY } from '../js/front.js'
import { docsHref, href, parseRoute, pivotOf } from '../js/routes.js'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const win = { platform: 'windows' }
const bridgeOf = (facts, ...more) => frontModel(facts, ...more).bridge

describe('who gets the front page', () => {
  it('no bridge, nothing in the library: all of it', () => {
    const m = frontModel(win)
    expect([m.whole, m.box, m.plugins.list.length]).toEqual([true, true, FRONT_PLUGINS.length])
    expect(m.bridge).toMatchObject({ state: 'offer', started: true, others: true, decline: true, required: false })
  })
  it('a library, with or without a bridge: none of it', () => {
    for (const x of [{}, { bridge: true }, { declined: true }, { webrtc: false }, { platform: 'ios' }, { looking: true }]) expect(frontModel({ ...win, empty: false, ...x })).toBeNull()
  })
  it('a library home can show nothing of: the field for a link, whatever the bridge is', () => {
    expect(BOX_ONLY).toEqual({ whole: false, box: true, bridge: null, plugins: null })
    expect(read('js/app.js')).toContain('if (!out.length) return drawFront(BOX_ONLY, quiet)')
  })
  it('app.js never makes up a model of its own for the field', () => {
    const calls = [...read('js/app.js').matchAll(/(?<!function )linkBox\(([^,)]*)/g)].map(m => m[1])
    expect(calls.length).toBeGreaterThan(0); expect(new Set(calls)).toEqual(new Set(['m']))
  })
  it('declined: the same page, the bridge without its button', () => {
    const m = frontModel({ ...win, declined: true })
    expect([m.whole, m.bridge.state, m.bridge.button]).toEqual([true, 'folded', undefined])
  })
  it('a paired bridge: the field, and the plugins until one is installed', () => {
    expect(frontModel({ ...win, bridge: true })).toMatchObject({ whole: false, box: true, bridge: null, plugins: { list: FRONT_PLUGINS } })
    for (const installed of [['x.y'], null]) expect(frontModel({ ...win, bridge: true, installed }).plugins).toBeNull()
  })
  it('one being looked for: only the field; never an offer to install it', () => {
    expect(frontModel({ ...win, looking: true })).toEqual({ whole: false, box: true, bridge: null, plugins: null })
  })
  it('a page that cannot stream: the bridge required, no field that could not play', () => {
    for (const x of [{}, { declined: true }, { about: true }]) {
      const m = frontModel({ ...win, webrtc: false, ...x })
      expect(m.box).toBe(false); expect(m.bridge).toMatchObject({ state: 'offer', required: NOTICE_TEXT.required, decline: false })
    }
  })
  it('#/about: the whole page whatever the library and the bridge are', () => {
    const about = { ...win, about: true }
    for (const empty of [true, false]) {
      for (const declined of [true, false]) expect(bridgeOf({ ...about, empty, declined })).toMatchObject({ state: 'offer', decline: false })
      for (const [x, state] of [[{ bridge: true }, 'connected'], [{ looking: true }, 'looking']]) {
        const m = frontModel({ ...about, empty, ...x })
        expect([m.whole, m.box, m.bridge.state, m.bridge.button]).toEqual([true, true, state, undefined])
      }
    }
    expect(frontModel({ ...about, webrtc: false, bridge: true }).box).toBe(true)
  })
  it('no plugins where they cannot run; an installed one says so', () => {
    expect(frontModel({ ...win, installed: null }).plugins).toBeNull()
    expect(frontModel({ ...win, installed: [FRONT_PLUGINS[1].id] }).plugins.list.map(p => p.installed)).toEqual([false, true])
  })
  it('where the library is kept: this device on a phone', () => {
    expect(['windows', null, 'android', 'ios'].map(platform => /on your computer/.test(frontModel({ platform }).lead))).toEqual([true, true, false, false])
    expect(frontModel({ platform: 'ios' }).lead).toContain('on this device')
  })
})

describe('the bridge for each system', () => {
  it('Windows: the file', () => expect(bridgeOf(win).button).toEqual({ text: 'download for Windows', href: downloadUrl('windows') }))
  it.each(['macos', 'linux-x64', 'linux-arm64', 'android'])('%s: the dialog with its lines', id => {
    expect(bridgeOf({ platform: id }).button).toEqual({ text: `install on ${BUILDS[id].label}` })
  })
  it('unknown: the whole list', () => expect(bridgeOf({})).toMatchObject({ button: { text: 'choose your system' }, others: false }))
  it('iPhone and iPad: nothing to install and nothing to decline', () => {
    const p = bridgeOf({ platform: 'ios' })
    expect(p).toMatchObject({ state: 'ios', lead: FRONT_TEXT.ios, remote: FRONT_TEXT.remote }); expect([p.button, p.decline]).toEqual([undefined, undefined])
    expect(bridgeOf({ platform: 'ios', declined: true, webrtc: false })).toMatchObject({ state: 'ios', lead: NOTICE_TEXT.required }) // no promise of WebRTC peers
  })
  it('at mote.watch: where its tab opens, and no search for one that cannot answer there', () => {
    const at = host => bridgeOf({ ...win, host })
    expect(at('mote.watch')).toMatchObject({ place: ELSEWHERE.text, started: false }); expect(bridgeOf({ ...win, host: 'mote.watch', declined: true }).place).toBe(ELSEWHERE.text)
    for (const host of ['jaminb.github.io', 'localhost', 'x.mote.watch', '']) { expect(at(host)).toMatchObject({ place: '', started: true }); expect(elsewhere(host)).toBe('') }
  })
})

describe('the tiles', () => {
  it('no hole at the end of a row, at most two rows, and the last leads to the plugins page', () => {
    for (const most of [2, 3, 4]) {
      for (let n = 1; n < 30; n++) {
        const { shown, cols, span } = tileGrid(n, most); const cells = shown + span
        expect([cells % cols, cells / cols <= 2, cols <= most, span <= 2, shown === n || shown === 2 * most - 1], `${n} at ${most}`).toEqual([0, true, true, true, true])
      }
    }
    expect([1, 2, 3, 5, 6, 8, 20].map(n => tileGrid(n, 4))).toEqual([[1, 2, 1], [2, 3, 1], [3, 4, 1], [5, 3, 1], [6, 4, 2], [7, 4, 1], [7, 4, 1]].map(([shown, cols, span]) => ({ shown, cols, span })))
  })
  it('one column on a phone: three plugins and the last tile', () => {
    expect([1, 2, 3, 9].map(n => tileGrid(n, 1))).toEqual([1, 2, 3, 3].map(shown => ({ shown, cols: 1, span: 1 })))
  })
  it('the last tile says how many there are once some are left out', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: 'x.p' + i, name: 'P' + i, tagline: 'x' }))
    expect(frontModel(win).plugins.more).toBe(FRONT_TEXT.other)
    expect(frontModel(win, many).plugins).toMatchObject({ more: 'all 9 plugins', list: many.slice(0, 7) })
  })
  it('a tile has 260 px at every width', () => {
    for (const [w, n] of FRONT_COLS) expect((w - 10 - 2 * (w > 900 ? 48 : 24) - 12 * (n - 1)) / n, w).toBeGreaterThanOrEqual(260) // scrollbar, gutters, gaps
  })
})

describe('a press on a plugin', () => {
  const at = (...plugins) => ({ list: { plugins } })
  it('offers it, or says what went wrong', () => {
    const entry = { id: 'a.b', manifest: {}, errors: [] }
    expect(pluginIn(at(entry), 'a.b')).toEqual({ entry })
    expect(pluginIn(at({ id: 'a.b', manifest: null, errors: ['HTTP 500'] }), 'a.b')).toEqual({ error: 'Could not read that plugin: HTTP 500' })
    expect(pluginIn(at(), 'a.b')).toEqual({ error: FRONT_TEXT.pluginGone })
    expect(pluginIn({ list: null, error: 'offline' }, 'a.b')).toEqual({ error: FRONT_TEXT.repoFailed('offline') })
    expect(pluginIn(undefined, 'a.b')).toEqual({ error: FRONT_TEXT.pluginGone })
  })
})

describe('what it says is so', () => {
  const own = JSON.parse(read('mote-plugins.json')).plugins.map(p => JSON.parse(read(p.path + '/plugin.json')))
  it('every link leads somewhere', () => {
    for (const { page } of [FRONT_TEXT.how, FRONT_TEXT.bridgeHow, FRONT_TEXT.pluginsHow, FRONT_TEXT.privacyLink, FRONT_TEXT.remote.link]) {
      expect(docsHref(page)).toBe('docs/#/' + page); expect(existsSync(new URL(`../docs/${page}.md`, import.meta.url)), page).toBe(true)
    }
    expect(parseRoute(href.about()).view).toBe('about'); expect(pivotOf(parseRoute('#/about'))).toBeNull(); expect(parseRoute('#/about/x').view).toBe('home')
    expect([parseRoute(href.plugins()).view, parseRoute(href.backup()).view, parseRoute(href.bridge()).view]).toEqual(['plugins', 'backup', 'bridge'])
  })
  it('the plugins are the repository’s own, by their own names, a short line each', () => {
    expect(FRONT_PLUGINS.map(p => [p.id, p.name])).toEqual(own.map(p => [p.id, p.name]))
    for (const p of FRONT_PLUGINS) expect(p.tagline.length, p.name).toBeLessThanOrEqual(100) // two lines of a tile, three at the most
    const subs = own.find(p => p.id === 'io.github.jaminb.subtitles')
    expect(subs.contributes.settings.find(s => s.key === 'language').options).toHaveLength(20) // "Twenty languages"
  })
  it('Mote’s own code is MIT; FFmpeg, which comes with it, is not', () => {
    expect(read('LICENSE')).toMatch(/MIT License/); expect(read('bridge/Cargo.toml')).toMatch(/^license = "MIT"$/m)
    for (const p of own) expect(p.license).toBe('MIT')
    expect(read('vendor/README.md')).toMatch(/ffmpeg-core\.js.*GPL-2\.0-or-later/); expect(FRONT_TEXT.credits).toContain('GPL-2.0-or-later')
  })
  it('the sample is credited on #/about and in the docs', () => {
    for (const s of [FRONT_TEXT.credits, read('docs/getting-started.md')]) expect(s).toMatch(/Sintel.* a short film by the Blender Foundation \(CC BY\)/)
  })
})
