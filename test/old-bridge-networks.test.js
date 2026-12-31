// Networks are offered (NETWORKS_OFFERED), and a bridge older than 0.11.1 speaks none: beside one the page shows nothing of
// them but one sentence, at a plugin that names one and at a pasted link, with its own way to update.
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { NETWORKS_OFFERED, NO_NETWORKS, validateManifest } from '../js/plugin-manifest.js'
import { readNets, netsOf, netMarkOf } from '../js/netsettings.js'
import { sharers } from '../js/sharing.js'
import { createNetSearch } from '../js/netsearch.js'
import { createNetCard, LINK_TEXT } from '../js/netlink.js'
import { netCardView } from '../js/netlink-view.js'
import { tooOldForNets, networkBlocks, NETS_OLD, NETS_SINCE } from '../js/networks.js'
import { markDraw, factsNamed } from '../js/marks.js'
import { EXAMPLE } from './network-facts.js'
import { GATE_TEXT, whyWords, sayNetworks } from '../js/gate.js'
import { sharedHash, parseRoute } from '../js/routes.js'
import { linkIn } from '../js/motelink.js'
import { handedText } from '../js/handed.js'
import { El } from './fakedom.js'

// what older bridges say of themselves: none at all (404), one before networks, and 0.11.0, which has no driver
const OLD = [null, { version: '0.10.2' }, { version: '0.11.0', networks: [] }]
const LINK = 'example://example-person/Music/a.flac'
const app = readFileSync('js/app.js', 'utf8')
const plugin = { id: 'org.example.net', name: 'Song Finder', version: '1.0.0', permissions: ['networks'], networks: [{ id: 'example', name: 'Example', about: 'People who share music.', use: ['search'] }] }
const plugins = () => [{ state: 'idle', rec: { id: plugin.id, enabled: true, manifest: plugin } }]
const later = () => new Promise(resolve => setTimeout(resolve, 0))
const said = () => [...Object.keys(GATE_TEXT).map(k => GATE_TEXT[k]).filter(x => typeof x === 'string'), whyWords({ way: 'closed', why: 'stopped' })]

describe('a bridge too old for networks', () => {
  afterEach(() => sayNetworks(false))
  it('is told by its answer: older than 0.11.1 and naming no network', () => {
    expect(NETWORKS_OFFERED).toBe(true); expect(NETS_SINCE).toBe('0.11.1'); expect(NETS_OLD).toBe('needs bridge 0.11.1 or newer')
    for (const info of OLD) expect(tooOldForNets(info), JSON.stringify(info)).toBe(true)
    for (const info of [{ version: '0.11.1' }, { version: '0.11.1', networks: [] }, { version: '1.0.0' }, { version: '0.11.0', networks: ['example'] }]) expect(tooOldForNets(info), JSON.stringify(info)).toBe(false)
  })
  it('a plugin that names one installs, and the dialog says the one sentence and claims nothing of the network', () => {
    expect(validateManifest({ mote: 1, ...plugin, description: 'd', author: 'a', license: 'MIT', api: 11, main: 'main.js', files: ['main.js'] }).errors).not.toContain(NO_NETWORKS)
    const [b] = networkBlocks(plugin, { bridge: 'old' })
    expect(b.end).toBe('“Example” needs bridge 0.11.1 or newer.'); expect(b.old).toBe(true)
    expect([b.facts, b.points, b.now, b.address, b.made]).toEqual([[], [], null, false, false])
  })
  it('its row on the plugins page says it with the page’s own way to update, and the settings draw no network', () => {
    expect(app).toContain("if (tooOldForNets(info)) return { bridge: 'old', speaks: [] }")
    expect(app).toContain("row.enabled && row.networks.length > 0 && NS.bridge === 'old' && h('p', { class: 'notice' }, `Its network ${NETS_OLD}. `")
    expect(app).toContain('onclick: pressUpdate }, NL_TEXT.update)')
    expect(app).toMatch(/const netList = \(\) => .*NS\.bridge !== 'old' && \(NS\.bridge \|\| NS\.speaks\.length\) && \(namesNets\(\)/)
    expect(app).toContain("if (id === 'update') { NETCARD.close(); return pressUpdate() }")
  })
  it('no row, no mark, nothing to share, no mark on an item', () => {
    for (const info of OLD) {
      const nets = netsOf(plugins(), { drivers: [], states: readNets(info), offered: true })
      expect(nets.filter(n => n.facts)).toEqual([]); expect(sharers(nets)).toEqual([]); expect(netMarkOf(nets, { alive: true })).toBeNull()
      const d = markDraw({ on: false, netOf: () => 'example', facts: factsNamed(nets.filter(n => n.facts)) })
      expect(d.of(['a'])).toEqual([])
    }
  })
  it('no part under a search, until a newer bridge names a network', async () => {
    let answer = { bridge: 'old', speaks: [] }; let asked = 0
    const f = createNetSearch({ bridge: {}, facts: async () => { asked++; return answer }, plugins, stopped: () => '', timers: { setTimeout, clearTimeout }, changed () {}, take () {}, play () {}, say () {} })
    expect(f.model('paper lanterns')).toBeNull(); await later(); expect(f.model('paper lanterns')).toBeNull(); expect(asked).toBe(1)
    f.states([]); expect(asked).toBe(1)
    answer = { bridge: 'ok', drivers: [EXAMPLE], states: [] }
    f.states([{ id: 'example', on: false, state: 'off', account: false, shares: false, search: false }]); await later()
    expect(asked).toBe(2); expect(f.model('paper lanterns')).not.toBeNull()
  })
  it('a pasted link: one sentence and the press that updates, and the bridge is asked nothing of it', async () => {
    for (const info of OLD) {
      let asked = 0
      const c = createNetCard({ connected: () => true, info: async () => info, read: async () => { asked++ }, facts: async () => ({}), own: () => true, way: () => null, changed () {}, closed () {}, say () {} })
      await c.open(LINK)
      const m = c.model()
      expect(m.problem).toBe('Opening this link needs bridge 0.11.1 or newer.'); expect(m.acts).toEqual([{ id: 'cancel', label: LINK_TEXT.close, main: false }, { id: 'update', label: 'update the bridge', main: true }]); expect(asked).toBe(0)
      const pressed = []
      const h = (tag, attrs, ...kids) => { const el = new El(tag); Object.assign(el, { attrs, kids }); return el }
      const all = x => [x].flat(Infinity).filter(Boolean).flatMap(e => e?.kids ? [e, ...all(e.kids)] : [])
      all(netCardView(h, { act: id => pressed.push(id) })(m)).find(e => e.attrs?.data?.act === 'update').attrs.onclick({ detail: 1 })
      expect(pressed).toEqual(['update'])
    }
  })
  it('a plugin that hands in a link learns no more than that it was not opened', async () => {
    const out = []
    const c = createNetCard({ connected: () => true, info: async () => OLD[2], facts: async () => ({}), changed () {}, closed () {}, say: t => out.push(t) })
    await c.open(LINK, { nets: ['example'] })
    expect(c.model()).toBeNull(); expect(out).toEqual([LINK_TEXT.notOpened])
  })
  it('the words of a stop and of a VPN name networks only beside a bridge that speaks one', () => {
    expect(said().length).toBeGreaterThan(40); expect(said().at(-1)).toMatch(/^You stopped/)
    for (const x of said()) expect(x).not.toMatch(/\bnetworks\b/i)
    sayNetworks(true)
    expect(GATE_TEXT.stopped).toMatch(/^Torrents, networks and plugin requests are stopped/); expect(said().at(-1)).toBe('You stopped torrents, networks and plugin requests.')
    expect(app).toContain('sayNetworks(NS.states?.length)')
  })
  it('a pasted link of a network is now read as one', async () => {
    expect(sharedHash(LINK)).toMatch(/^#l=/); expect(linkIn(LINK)).not.toBeNull(); expect(parseRoute(sharedHash(LINK)).view).toBe('netlink')
    expect(await handedText(LINK)).not.toBeNull()
  })
})
