// The page does not offer networks yet, though the released bridge speaks one (NETWORKS_OFFERED): nobody sees anything of it.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { NETWORKS_OFFERED, NO_NETWORKS, PERMISSIONS } from '../js/plugin-manifest.js'
import { readNets, netsOf, netMarkOf, firstDue } from '../js/netsettings.js'
import { sharers } from '../js/sharing.js'
import { createNetSearch } from '../js/netsearch.js'
import { networksOf } from '../js/netitem.js'
import { toAllow } from '../js/networks.js'
import { markDraw, factsNamed } from '../js/marks.js'
import { EXAMPLE } from './network-facts.js'
import { GATE_TEXT, whyWords } from '../js/gate.js'
import { packageOf } from './pluginkit.js'
import { sharedHash, parseRoute } from '../js/routes.js'
import { linkIn } from '../js/motelink.js'
import { handedText } from '../js/handed.js'
import { netHash } from '../js/codec.js'

// what a bridge without a driver answers, as the one in the Play Store app (none_tests.rs)
const NET = { networks: [] }
const app = readFileSync('js/app.js', 'utf8')
const own = () => JSON.parse(readFileSync('mote-plugins.json', 'utf8')).plugins.map(p => JSON.parse(readFileSync(p.path + '/plugin.json', 'utf8')))
const plugins = () => own().map(manifest => ({ state: 'idle', rec: { id: manifest.id, enabled: true, manifest: { networks: [], ...manifest } } }))

describe('no network is offered in this release', () => {
  it('a plugin that names one is refused with a plain sentence, before any dialog', async () => {
    expect(NETWORKS_OFFERED).toBe(false); expect(NO_NETWORKS).not.toMatch(/api|manifest|level/i)
    const files = { 'plugin.json': { mote: 1, id: 'org.example.net', name: 'Song Finder', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', api: 11, main: 'main.js', files: ['main.js'], permissions: ['networks'], networks: [{ id: 'example', name: 'Example', about: 'People who share music.', use: ['search'] }] }, 'main.js': 'export default () => {}' }
    await expect(packageOf(files)).rejects.toThrow(NO_NETWORKS)
    for (const m of own()) { expect(m.permissions, m.id).not.toContain('networks'); expect(m.networks, m.id).toBeUndefined() }
    expect(PERMISSIONS.networks).toBeTruthy() // the words are there for the release that offers it
  })
  it('no row, no mark, nothing to share', () => {
    const states = readNets(NET); const nets = netsOf(plugins(), { drivers: [], states })
    expect(networksOf({ networks: [] })).toEqual([]); expect(nets).toEqual([]); expect(sharers(nets)).toEqual([])
    expect(netMarkOf(nets, { alive: true })).toBeNull()
  })
  it('and no picture of a search is made or asked for', () => {
    expect(app).toContain('const d = NETWORKS_OFFERED ? FIND.picture(q) : null')
    expect(app).toContain('if (NETWORKS_OFFERED && netSong(mine.hash)')
  })
  it('the words of a stop and of a VPN name none', () => {
    const said = [...Object.values(GATE_TEXT).filter(x => typeof x === 'string'), whyWords({ way: 'closed', why: 'stopped' })]
    expect(said.length).toBeGreaterThan(40); expect(said.at(-1)).toMatch(/^You stopped/)
    for (const x of said) expect(x).not.toMatch(/\bnetworks\b/i)
  })
  it('a login there, or being on, shows nothing either: no row, no notice, no word to the bridge', () => {
    const states = readNets({ networks: [{ id: 'example', on: true, state: 'ready', account: { kind: 'kept', user: 'x', auto: true }, first: true }] })
    const nets = netsOf(plugins(), { drivers: [EXAMPLE], states, offered: NETWORKS_OFFERED })
    expect(nets).toEqual([]); expect(netMarkOf(nets, { alive: true })).toBeNull(); expect(firstDue(nets)).toBeUndefined(); expect(toAllow(nets)).toEqual([])
    expect(app).toContain('offered: NETWORKS_OFFERED }')
    expect(app).toContain('(NETWORKS_OFFERED && !!NS.states?.some(keptThere))')
  })
  it('the music page’s Enter asks the bridge nothing', async () => {
    let asked = 0
    const f = createNetSearch({ bridge: {}, facts: async () => { asked++; return { bridge: 'ok', drivers: [], states: [] } }, plugins, stopped: () => '', timers: { setTimeout, clearTimeout }, changed () {}, take () {}, play () {}, say () {} })
    f.want('paper lanterns'); f.poke(); await new Promise(resolve => setTimeout(resolve, 0)); expect(asked).toBe(0); expect(f.label('example')).toBe(''); expect(asked).toBe(0)
  })
  it('no mark, also not for an item that says it came from a network', () => {
    const facts = factsNamed(netsOf(plugins(), { drivers: [EXAMPLE], states: readNets(NET), offered: NETWORKS_OFFERED }))
    const d = markDraw({ on: false, netOf: () => 'example', facts })
    expect(facts.size).toBe(0); expect(d.of(['a'])).toEqual([]); expect(d.net('example')).toBeNull()
    expect(app).toContain('const on = NETWORKS_OFFERED && marking(')
  })
  it('no part under a search, and the bridge is not even asked', async () => {
    let asked = 0
    const f = createNetSearch({ bridge: {}, facts: async () => { asked++; return { bridge: 'ok', drivers: [], states: [] } }, plugins, stopped: () => '', timers: { setTimeout, clearTimeout }, changed () {}, take () {}, play () {}, say () {} })
    expect(f.model('paper lanterns')).toBeNull(); await new Promise(resolve => setTimeout(resolve, 0)); expect(f.model('paper lanterns')).toBeNull(); expect(asked).toBe(0)
  })
  it('the page draws them only of plugins that name one, or of a network that shares', () => {
    expect(app).toMatch(/const netList = \(\) => .*\(namesNets\(\) \|\| NS\.states\?\.some\(n => n\.shares\)\) \? netsOf\(.* : \[\]/)
    expect(app).toContain("t === 'share' ? sharers(netList()).length : true") // the tab "what i share"
    expect(app).toMatch(/return rows\.length > 0 && h\('section', \{ class: 'nets'/)
  })
})

describe('nor a link of one', () => {
  it('a link of an unknown scheme is what it was: no card, no word, no button', async () => {
    const t = 'example://example-person/Music/a.flac'
    expect(sharedHash(t)).toBeNull(); expect(linkIn(t)).toBeNull(); expect(parseRoute(netHash(t)).view).toBe('home')
    expect(await handedText(t)).toBeNull()
  })
  it('a plugin hands in none, and what came from a network is not shared', () => {
    expect(app).toContain('const own = NETWORKS_OFFERED && netLink(link)')
    expect(app).toContain('return NETWORKS_OFFERED ? shareNetLink(hash, idx) : toast(NET_TEXT.share)')
    expect(app).toContain("NETWORKS_OFFERED && r.net && !r.inLibrary && ib('link'")
  })
})
