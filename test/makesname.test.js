// A network where the bridge makes the name at the owner's first search (facts.makesName, bridge/API.md "Without a sign-in"),
// the page's side: it appears with its plugin only, the first search says so, one notice after the first song. Stand-in bridge.
import { describe, it, expect } from 'vitest'
import { El } from './fakedom.js'
import { createNetSearch, SEARCH_LIMITS, FIND_TEXT, TOLD } from '../js/netsearch.js'
import { netViews } from '../js/netsearch-view.js'
import { factsOf, statesOf, firstWord, sentencesAt, appearing } from '../js/networks.js'
import { readNets, netsOf, netRow, netMarkOf, signInModel, kindsOf, beginWith, firstDue, accountModel, forgetModel, NETSET_TEXT as T } from '../js/netsettings.js'
import { headOf, placesOf } from '../js/sharing.js'
import { panelModel } from '../js/downloads.js'
import { createActivation } from '../js/plugin-api.js'
import { buildApi } from '../js/plugin-api.js'
import { fakeDeps, fakeNetworks } from './pluginkit.js'
import { createNetworkBridge } from './network-bridge.js'
import { EXAMPLE, SHELF } from './network-facts.js'

const MADE = { ...EXAMPLE, makesName: true }
const plugin = (enabled = true) => [{ state: 'idle', rec: { id: 'org.example.p', enabled, manifest: { networks: [{ id: 'example', name: 'Example', about: 'x', use: ['search'] }] } } }]
const sound = { bitrate: 1000, duration: 200, rate: 44100, depth: 16 }
const SOURCES = { example: [{ who: 'a-person', path: ['Ada Wren', 'Paper Lanterns'], free: true, speed: 5, queue: 0, files: [{ name: '01 Tide.flac', size: 10, audio: sound }] }], shelf: [] }

function make ({ drivers = [MADE], plugins = plugin(), own = true, waiting = null, unsearched = false, stands = null } = {}) {
  const bridge = createNetworkBridge({ sources: SOURCES, drivers, unsearched })
  bridge.own = own !== false
  const timers = []
  let said = 0; let on = plugins; let why = waiting; let shown = stands
  const find = createNetSearch({
    bridge: bridge.networks,
    facts: async () => ({ bridge: 'ok', drivers, states: statesOf(bridge.net()) }),
    plugins: () => on,
    stopped: () => 'stopped words',
    timers: { setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length }, clearTimeout: t => { if (t) timers[t - 1] = null } },
    changed: () => {},
    take: () => {},
    play: () => {},
    say: () => {},
    stands: () => shown,
    own: () => own,
    waiting: () => why,
    account: id => readNets(bridge.net()).find(n => n.id === id)?.account || null,
    told: { count: () => said, add: () => { said++ } },
    way: () => ({ text: 'way words', icon: '', hold: false })
  })
  const settle = async (ms = 1000) => {
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 0))
      for (let n = 0; n < timers.length; n++) if (timers[n] && timers[n].ms < ms) { const t = timers[n]; timers[n] = null; t.f() }
    }
  }
  const searches = () => bridge.log.filter(x => x.method === 'POST' && x.path.endsWith('/search')).map(x => x.body)
  const heard = () => find.states(statesOf(bridge.net()))
  return { bridge, find, settle, searches, heard, timers, off: () => { on = plugin(false) }, wait: v => { why = v }, show: v => { shown = v } }
}

describe('the facts and the word `first`', () => {
  it('takes makesName when a bridge says it, and nothing changes when it does not', () => {
    expect(factsOf(MADE)).toEqual(MADE)
    expect(factsOf({ ...EXAMPLE, makesName: false })).toEqual(EXAMPLE)
    expect(factsOf({ ...EXAMPLE, makesName: 'yes' })).toBe(null)
  })
  it('goes only with a plugin that is on, to such a network, in a search for music the owner made', () => {
    expect(firstWord('typed', MADE, true, 'audio')).toBe('typed')
    for (const [how, f, named, kind] of [[null, MADE, true, 'audio'], ['typed', EXAMPLE, true, 'audio'], ['typed', MADE, false, 'audio'], ['typed', MADE, true, 'any'], ['typed', null, true, 'audio']]) expect(firstWord(how, f, named, kind)).toBeUndefined()
  })
  it('says at the install what goes there, and appears with its plugin only', () => {
    const said = sentencesAt('install', MADE).join(' ')
    expect(said).toContain('At your first search for music Mote makes a name there')
    expect(said).toContain('computer’s address')
    expect(said).toContain('nothing of yours is shared until you say so')
    expect(said).not.toContain('Signing in there shares')
    expect(sentencesAt('install', { ...MADE, can: ['search'], shares: [] }).join(' ')).not.toContain('shared until')
    expect(appearing([], { drivers: [MADE] })).toEqual([])
    expect(appearing(plugin(false), { drivers: [MADE] })).toEqual([])
  })
})

describe('the search', () => {
  it('says first that a plugin names the network, and only from the bridge’s own computer', async () => {
    const x = make({ unsearched: true })
    x.find.model('paper'); await x.settle()
    expect(x.bridge.log.filter(r => r.method === 'PUT')).toEqual([])
    x.find.search('paper'); await x.settle()
    expect(x.bridge.log.filter(r => r.method !== 'GET').slice(0, 2)).toMatchObject([{ method: 'PUT', path: '/net/example', body: { search: true } }, { method: 'POST', path: '/net/example/search' }])
    expect(x.find.model('paper').songs.length + x.find.model('paper').albums.length).toBeGreaterThan(0)
    const far = make({ unsearched: true, own: false })
    far.find.model('paper'); await far.settle(); far.find.search('paper'); await far.settle()
    expect(far.find.model('paper').lines.map(l => l.text)).toContain(T.searchThere)
  })
  it('asks by itself at Enter, with no press to make and the line about the name', async () => {
    const x = make()
    x.find.model('pa'); x.find.model('paper'); await x.settle()
    expect(x.find.model('paper')).toMatchObject({ can: true, about: 'from Example · people who share music from their own computers', lines: [] })
    expect(x.searches()).toEqual([])
    x.find.want('paper'); await x.settle()
    expect(x.searches()).toEqual([{ q: 'paper', kind: 'audio', first: 'typed' }])
    const after = x.find.model('paper')
    expect(after.albums.length + after.songs.length).toBeGreaterThan(0)
    expect(after.told.text).toMatch(/^Mote asks there as example-made\d+\. They see that name and what you search\.$/)
    expect(after.told.way).toEqual({ text: 'way words', icon: '', hold: false })
    x.find.search('paper'); await x.settle() // "search again"
    expect(x.searches().at(-1)).toEqual({ q: 'paper', kind: 'audio', first: 'pressed' })
  })
  it('is asked at once at Enter, also before the bridge was heard, and the same where the owner signed in', async () => {
    const x = make()
    x.find.want('paper'); await x.settle()
    expect(x.searches()).toEqual([{ q: 'paper', kind: 'audio', first: 'typed' }])
    const signed = make({ drivers: [EXAMPLE] })
    signed.bridge.turn('example', 'ready')
    signed.find.want('paper'); await signed.settle()
    expect(signed.searches()).toEqual([{ q: 'paper', kind: 'audio' }])
    expect(signed.find.model('paper').about).toBeUndefined()
  })
  // [what, the words the owner typed, the words the page shows when they have stood still (null: none of his), sent]
  it.each([
    ['three characters that stand still', 'sun', 'sun', ['sun']],
    ['two are too few', 'su', 'su', []],
    ['words that changed', 'sun', 'sunny', []],
    ['words that are no longer his: a remote’s, an address’s, another view', 'sun', null, []],
    ['a magnet link', 'magnet:?xt=urn:btih:abc', 'magnet:?xt=urn:btih:abc', []],
    ['a torrent’s id', 'a'.repeat(40), 'a'.repeat(40), []],
    ['another kind of address', 'thing://a/b', 'thing://a/b', []]
  ])('while typing: %s', async (name, typed, shows, sent) => {
    const x = make({ stands: shows })
    x.find.model(typed); await x.settle()
    x.find.typed(typed)
    expect(x.searches()).toEqual([])
    expect(x.timers.filter(t => t?.ms === SEARCH_LIMITS.still)).toHaveLength(/^.{3}/.test(typed) ? 1 : 0)
    await x.settle(SEARCH_LIMITS.still + 1)
    expect(x.searches().map(s => s.q)).toEqual(sent)
    for (const s of x.searches()) expect(s.first).toBe('typed')
  })
  it('waits anew at each key, and never sends for what was not typed here', async () => {
    const x = make({ stands: 'sunny' })
    x.find.model('sunny'); await x.settle()
    x.find.typed('sun'); x.find.typed('sunn'); x.find.typed('sunny')
    expect(x.timers.filter(t => t?.ms === SEARCH_LIMITS.still)).toHaveLength(1)
    x.find.typed(null) // something else put words in the field
    await x.settle(SEARCH_LIMITS.still + 1)
    expect(x.searches()).toEqual([])
    x.find.model('restored words'); await x.settle(SEARCH_LIMITS.still + 1)
    expect(x.searches()).toEqual([])
  })
  it('never sends the same words twice in a row, and ends the search for words that changed', async () => {
    const x = make({ stands: 'paper' })
    x.find.want('paper'); await x.settle()
    x.find.want('paper'); x.find.typed('paper'); await x.settle(SEARCH_LIMITS.still + 1)
    expect(x.searches()).toHaveLength(1)
    x.find.want('lamp'); await x.settle()
    x.find.want('paper'); await x.settle()
    expect(x.searches().map(s => s.q)).toEqual(['paper', 'lamp', 'paper'])
  })
  it('tries again at Enter what was not asked, and never by standing still', async () => {
    for (const error of ['choose', 'connecting']) {
      const x = make({ stands: 'paper' })
      x.find.model('paper'); await x.settle()
      x.bridge.fail = { status: 409, error }
      x.find.want('paper'); await x.settle()
      x.find.typed('paper'); await x.settle(SEARCH_LIMITS.still + 1)
      expect(x.searches()).toHaveLength(1)
      x.find.want('paper'); await x.settle()
      expect(x.searches()).toHaveLength(2)
    }
  })
  it('over the bridge’s limit waits quietly and asks the last words once', async () => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.fail = { status: 429, error: '', retry: 20 }
    x.find.want('paper'); await x.settle()
    expect(x.searches()).toHaveLength(1)
    expect(x.find.model('paper').lines).toEqual([{ word: '', text: FIND_TEXT.asking }]) // no word of the limit
    expect(x.timers.filter(t => t?.ms === 20000)).toHaveLength(1)
    await x.settle(20001)
    expect(x.searches()).toHaveLength(2)
    const gone = make()
    gone.find.model('paper'); await gone.settle()
    gone.bridge.fail = { status: 429, error: '', retry: 20 }
    gone.find.want('paper'); await gone.settle()
    gone.find.at('other'); await gone.settle(20001)
    expect(gone.searches()).toHaveLength(1)
  })
  it('does not try again by itself for a name that could not be made, only at Enter', async () => {
    const x = make({ stands: 'paper' })
    x.find.model('paper'); await x.settle()
    x.bridge.turn('example', 'refused', { why: 'no-name' }); x.heard()
    x.find.typed('paper'); await x.settle(SEARCH_LIMITS.still + 1)
    expect(x.searches()).toEqual([])
    x.find.want('paper'); await x.settle()
    expect(x.searches()).toHaveLength(1)
  })
  it('asks nothing without a plugin that is on, and leaves `first` out once it went off', async () => {
    const none = make({ plugins: [] })
    none.find.want('paper'); await none.settle()
    expect(none.find.model('paper')).toBeNull()
    const off = make()
    off.find.model('paper'); await off.settle()
    off.off()
    off.find.want('paper'); off.find.search('paper'); await off.settle()
    expect([...none.searches(), ...off.searches()]).toEqual([])
  })
  it('says the line about the name in three sessions of the page, however much is searched', async () => {
    const x = make()
    x.find.model('paper'); await x.settle()
    for (let i = 0; i <= TOLD + 1; i++) { x.find.want('paper ' + i); await x.settle() }
    expect(x.find.model('paper ' + (TOLD + 1)).told).toBeTruthy()
  })
  it('makes no name from another computer, and says where', async () => {
    const x = make({ own: false })
    x.find.want('paper'); await x.settle()
    const m = x.find.model('paper')
    expect(x.searches()).toEqual([])
    expect(m.can).toBe(false)
    expect(m.lines).toContainEqual({ word: '', text: T.searchThere })
  })
  it('stays off when the owner turned it off', async () => {
    const x = make()
    await x.bridge.networks.off('example')
    x.find.want('paper'); await x.settle()
    expect(x.searches()).toEqual([])
    expect(x.find.model('paper').lines[0].word).toBe('off')
  })
  it.each([
    ['is not chosen', 'choose', { word: '', text: FIND_TEXT.chooseFirst, choose: true }],
    ['is not found yet', 'starting', { word: FIND_TEXT.lateWord, text: FIND_TEXT.late }]
  ])('asks nothing while the way out %s, and sends nothing later by itself', async (what, why, line) => {
    const x = make({ waiting: why, stands: 'paper' })
    x.find.want('paper'); await x.settle()
    expect(x.searches()).toEqual([])
    expect(x.find.model('paper').lines).toContainEqual(line)
    x.wait(null); x.bridge.turn('example', 'ready'); x.heard(); x.find.poke(); await x.settle(60000)
    expect(x.searches()).toEqual([])
    x.find.want('paper'); await x.settle() // Enter again
    expect(x.searches()).toHaveLength(1)
  })
  it('asks nothing while the gate is closed', async () => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.turn('example', 'stopped'); x.heard()
    x.find.want('paper'); await x.settle()
    x.bridge.turn('example', 'ready'); x.heard(); await x.settle()
    expect(x.searches()).toEqual([])
  })
  it('keeps no words for a choice that the bridge asked for', async () => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.fail = { status: 409, error: 'choose' }
    x.find.want('paper'); await x.settle()
    x.wait('choose')
    expect(x.find.model('paper').lines).toContainEqual({ word: '', text: FIND_TEXT.chooseFirst, choose: true })
    x.wait(null); x.find.poke(); await x.settle()
    expect(x.searches()).toHaveLength(1)
  })
  it('sends once more when the sign-in is done', async () => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.fail = { status: 409, error: 'connecting' }
    x.find.search('paper'); await x.settle()
    expect(x.searches()).toHaveLength(1)
    x.bridge.turn('example', 'ready'); x.heard(); await x.settle()
    expect(x.searches()).toHaveLength(2)
  })
  it.each([
    ['not checked behind a proxy, a stop, or a gate that shut: `first-use` again', b => b.turn('example', 'off', { why: 'first-use' })],
    ['turned off', b => b.turn('example', 'off', { why: null })],
    ['refused', b => b.turn('example', 'refused', { why: 'denied' })]
  ])('does not wait for `ready` alone after `connecting`: %s', async (_, ends) => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.fail = { status: 409, error: 'connecting' }
    x.find.search('paper'); await x.settle()
    expect(x.find.model('paper').lines.map(l => l.word)).not.toContain('none found') // nothing was asked there
    x.bridge.turn('example', 'connecting'); x.heard(); await x.settle()
    ends(x.bridge); x.heard(); await x.settle()
    expect(x.searches()).toHaveLength(1)
    const m = x.find.model('paper')
    expect(m.lines.length).toBeGreaterThan(0)
    expect(m.listening).toBe(false)
    x.bridge.turn('example', 'ready'); x.heard(); await x.settle()
    expect(x.searches()).toHaveLength(1) // the words are not sent later by themselves
  })
  it('gives the wait up when the whole sign-in was missed, but not while it still signs in', async () => {
    for (const still of [false, true]) {
      const x = make()
      x.find.model('paper'); await x.settle()
      x.bridge.turn('example', 'off', { why: 'first-use' }); x.heard()
      x.bridge.fail = { status: 409, error: 'connecting' }
      x.find.search('paper'); await x.settle()
      if (still) { x.bridge.turn('example', 'connecting'); x.heard() }
      await x.settle(SEARCH_LIMITS.connect + 1)
      expect(x.find.model('paper').lines.some(l => l.text === FIND_TEXT.notConnected('Example'))).toBe(!still)
      x.bridge.turn('example', 'ready'); x.heard(); await x.settle()
      expect(x.searches()).toHaveLength(still ? 2 : 1)
    }
  })
  it('says so for a sign-in not checked behind the proxy', async () => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.fail = { status: 409, error: 'unchecked' }
    x.find.search('paper'); await x.settle()
    expect(x.find.model('paper').lines).toContainEqual(expect.objectContaining({ text: FIND_TEXT.notConnected('Example') }))
    expect(x.find.model('paper').can).toBe(true)
  })
  it.each([
    [429, 'too-many-names', 'as many new names as it may'],
    [500, 'not-saved', 'could not write the new name down']
  ])('has its own words for `%s %s` of a first search', async (status, error, says) => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.fail = { status, error }
    x.find.search('paper'); await x.settle()
    expect(x.find.model('paper').lines.map(l => l.text).join(' ')).toContain(says)
  })
  it('says `not yet` when there is no way out', async () => {
    const x = make({ waiting: 'starting' })
    x.bridge.turn('example', 'stopped')
    x.find.model('paper'); await x.settle()
    x.find.search('paper'); await x.settle(60000)
    expect(x.find.model('paper').lines).toContainEqual(expect.objectContaining({ word: FIND_TEXT.lateWord, text: FIND_TEXT.late }))
    const y = make()
    y.find.model('paper'); await y.settle()
    y.bridge.fail = { status: 409, error: 'starting' }
    y.find.search('paper'); await y.settle()
    expect(y.find.model('paper').lines).toContainEqual(expect.objectContaining({ word: FIND_TEXT.lateWord }))
  })
  it('says stopped when the gate shuts in the middle of a first search, and the press stays', async () => {
    const x = make()
    x.find.model('paper'); await x.settle()
    x.bridge.fail = { status: 409, error: 'stopped' } // the state is `first-use` again
    x.find.want('paper'); await x.settle()
    const m = x.find.model('paper')
    expect(m.lines).toEqual([expect.objectContaining({ word: 'stopped', text: 'stopped words', link: true })])
    expect([m.can, m.listening]).toEqual([true, false])
    x.find.search('paper'); await x.settle(60000)
    expect(x.searches()).toHaveLength(2)
    expect([x.find.model('paper').albums.length + x.find.model('paper').songs.length, x.find.model('paper').lines]).toEqual([1, []])
  })
  it('leads to the sign-in where "on" gives signed out, after a record that made no sense', async () => {
    const x = make()
    x.bridge.turn('example', 'signed-out', { why: null }) // what the bridge answers to "on" then
    const [n] = netsOf(plugin(), { drivers: [MADE], states: readNets(x.bridge.net()) })
    const r = netRow(n, { own: true, gate: { way: 'direct' }, speaks: ['example'], now: 5000 })
    expect([r.state, r.words]).toEqual(['missing', T.notSignedIn])
    expect(r.acts[0]).toEqual({ id: 'signin', label: T.signIn })
    expect(beginWith(n).kind).toBe('kept')
    x.find.want('paper'); await x.settle()
    expect(x.searches()).toEqual([])
    expect(x.find.model('paper').lines[0]).toMatchObject({ word: 'signed out', link: true })
  })
  it('draws the heading’s line and turns the network off from it', () => {
    const h = (tag, props, ...kids) => {
      const el = new El(tag)
      for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue
        if (k.startsWith('on')) el.listeners[k.slice(2)] = v
        else if (k === 'data') Object.assign(el.attrs, Object.fromEntries(Object.entries(v).map(([a, b]) => ['data-' + a, String(b)])))
        else el.attrs[k] = String(v)
      }
      el.append(...kids)
      return el
    }
    const calls = []
    const views = netViews(h, { off: id => calls.push(id), about: '/about', search: () => {}, settings: '#' })
    const el = new El('section')
    el.append(views.section({ q: 'x', can: true, lines: [], head: '', albums: [], songs: [], foot: '', about: 'from Example', told: { id: 'example', text: 'Mote asks there.' } }))
    expect(el.textContent).toContain('from Example · about')
    expect(el.textContent).not.toContain('search Example')
    el.all().find(e => e.attrs['data-k'] === 'noff').listeners.click({ detail: 1 })
    expect(calls).toEqual(['example'])
  })
})

describe('the settings, the notice and the rest', () => {
  const AT = { own: true, gate: { way: 'direct' }, speaks: ['example'], now: 5000 }
  const net = (state, facts = MADE) => netsOf(plugin(), { drivers: [facts], states: readNets({ networks: [{ id: 'example', on: true, state: 'ready', ...state }] }) })[0]
  const row = (state, at) => netRow(net(state), { ...AT, ...at })
  const ids = r => r.acts.map(a => a.id)
  const auto = { kind: 'kept', user: 'example-made', accepted: true, auto: true }

  it('before the first search the row does not read as turned off by the owner', () => {
    const r = row({ on: false, state: 'off', why: 'first-use' })
    expect([r.label, r.words]).toEqual([T.on, T.notYet])
    expect(r.acts.map(a => a.label)).toEqual([T.turnOff, T.ownAccount])
    expect(row({ on: false, state: 'off', why: 'first-use' }, { own: false }).words).toContain(T.searchThere)
    const again = row({ on: false, state: 'off', why: 'first-use', account: auto, share: { on: false } })
    expect(again.words).toContain('signs in there again as')
    expect(ids(again)).toEqual(['off', 'account'])
    expect(netMarkOf([net({ on: false, state: 'off', why: 'first-use' })])).toBe(null)
  })
  it('turned off by the owner, and where no name can be kept', () => {
    const off = row({ on: false, state: 'off' })
    expect([off.words, off.acts[0].label]).toEqual([T.isOff, T.turnOn])
    expect(row({ on: false, state: 'off', why: 'not-kept' }).words).toBe(T.notKept)
    expect(row({ on: false, state: 'off', account: auto }).acts[0].label).toBe(T.turnOn)
  })
  it('connected under the made name, and turned away', () => {
    const r = row({ account: auto, share: { on: false } })
    expect(r.words).toContain('example-made, a name Mote made.')
    expect(r.acts.map(a => a.label)).toContain(T.turnOff)
    expect(row({ account: auto }, { own: false }).words).toContain('Connected.')
    const denied = row({ state: 'refused', why: 'denied', account: auto })
    expect(denied.words).toBe(T.refusesUs('Example'))
    expect(ids(denied)).not.toContain('again')
    expect(accountModel(net({ account: auto })).mayShow).toBe(true)
  })
  it('types only the own account, with nothing shared until ticked; after forget a kept name is offered', () => {
    const fresh = net({ on: false, state: 'off', why: 'first-use' })
    expect(signInModel(fresh).kinds.map(k => k.id)).toEqual(['own'])
    expect(signInModel(fresh).share.on).toBe(false)
    expect(beginWith(fresh)).toEqual({ kind: 'own', user: '' })
    expect(beginWith(fresh, { kind: 'own', user: 'mine' }).user).toBe('mine')
    const forgot = net({ state: 'signed-out' })
    expect(kindsOf(forgot.facts, forgot)).toContain('kept')
    expect(beginWith(forgot).kind).toBe('kept')
    const r = netRow(forgot, AT)
    expect(r.acts.map(a => a.label)).toEqual([T.signIn, T.turnOff])
  })
  it('asks once about sharing, after the first song', () => {
    const due = net({ account: auto, share: { on: false }, first: true })
    expect(firstDue([due])).toBe(due)
    for (const more of [{ first: false }, { share: { on: true } }, { on: false }, { account: { kind: 'own', user: 'x' } }]) expect(firstDue([net({ account: auto, first: true, ...more })])).toBeUndefined()
    expect(firstDue([netsOf(plugin(), { drivers: [EXAMPLE], states: readNets({ networks: [{ id: 'example', on: true, state: 'ready', first: true }] }) })[0]])).toBeUndefined()
  })
  it('“what I share” says it connects at the first search', () => {
    expect(headOf([net({ on: false, state: 'off', why: 'first-use' })], null, { own: true }).text).toBe('Your list is on no network. Example connects at your first search for music.')
  })
  it('a refused row is a person’s, with one line while nothing is shared', () => {
    const item = { infoHash: 'a'.repeat(40), name: 'x', net: 'example', state: 'live', peers: 0, down: 0, up: 0, files: [{ index: 0, path: 'a/b.flac', length: 10, have: 0, mode: 'warm', why: 'refused', status: 'failed', down: 0, eta: null }] }
    const file = netRefused => panelModel({ items: [item] }, { netRefused }).groups[0].files[0]
    expect(file(() => ({ sharers: true }))).toMatchObject({ text: 'Refused by that person.', only: true })
    expect(file(() => ({ sharers: false })).only).toBeUndefined()
    expect(file(() => null).text).toBe('It is not given to you now.')
  })
})

describe('a plugin’s search', () => {
  it('may be the first only with words the owner typed', async () => {
    const bridge = createNetworkBridge({ sources: SOURCES, drivers: [MADE, SHELF] })
    const deps = fakeDeps({ activation: createActivation() })
    const kit = fakeNetworks(bridge, deps, { newKey: () => 'K'.repeat(22) })
    const p = { id: 'org.a', name: 'Finder', granted: new Set(['networks']), data: 'd', manifest: { id: 'org.a', version: '1', hosts: [], permissions: ['networks'], networks: plugin()[0].rec.manifest.networks, contributes: { media: [] } } }
    const call = (m, ...args) => buildApi(p, deps)['networks.' + m].fn(...args)
    expect((await call('list'))[0].state).toBe('ready')
    deps.activation.grant(p.id)
    await expect(call('search', 'example', 'paper')).rejects.toMatchObject({ code: 'unavailable' })
    await kit.nets.typed('org.a', 'paper', {}, () => call('search', 'example', 'paper'))
    expect(bridge.log.filter(x => x.path.endsWith('/search')).map(x => x.body.first)).toEqual(['typed'])
  })
})

describe('without a plugin that names it', () => {
  const account = o => ({ kind: 'kept', user: 'x', ...o })
  const states = [
    { on: false, state: 'off', why: 'first-use', account: null }, { on: false, state: 'off', why: 'first-use', account: account({ auto: true }) },
    { on: false, state: 'off', account: null }, { on: false, state: 'off', why: 'not-kept', account: null }, { on: false, state: 'off', account: account() },
    { on: true, state: 'off', account: account({ waits: true }) }, { on: true, state: 'signed-out', account: null }, { on: true, state: 'stopped', account: account(), share: { on: true } },
    { on: true, state: 'connecting', account: account() }, { on: true, state: 'ready', account: account({ auto: true }), share: { on: false }, first: true },
    { on: true, state: 'ready', account: account(), share: { on: true, songs: 2 } }, { on: true, state: 'refused', why: 'denied', account: account() },
    { on: true, state: 'refused', why: 'wrong-password', account: account() }, { on: true, state: 'refused', why: 'elsewhere', account: account() }
  ]
  const words = v => typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(words) : []
  const all = plugins => [MADE, EXAMPLE, SHELF].flatMap(f => states.flatMap(s => {
    const n = { id: f.id, name: f.name, said: false, about: null, plugins, facts: f, state: s.state, now: readNets({ networks: [{ id: f.id, ...s }] })[0] }
    const at = [true, false].flatMap(own => [netRow(n, { own }), headOf([n], { albums: 1, songs: 2, bytes: 20, artists: [{}] }, { own }), placesOf([n], own)])
    return words([at, signInModel(n), accountModel(n), forgetModel(n), forgetModel(n, true), netMarkOf([n])])
  }))
  it('no word anywhere says that a search exists', () => {
    expect(all(['org.example.p']).filter(t => /search/i.test(t)).length).toBeGreaterThan(0) // the states do reach such words
    expect([...new Set(all([]).filter(t => /search|look(ed|ing)? for|\bfind/i.test(t)))]).toEqual([])
  })
})

describe('while no network is offered', () => {
  const states = statesOf({ networks: [{ id: 'example', on: true, state: 'ready', account: { kind: 'kept', user: 'x' } }, { id: 'shelf', on: true, state: 'ready', account: null }] })
  it('a login, or being on, shows nothing: only a plugin that names it, or a share, would', () => {
    expect(appearing([], { drivers: [MADE, SHELF], states, offered: false })).toEqual([])
    expect(netsOf([], { drivers: [MADE, SHELF], states, offered: false })).toEqual([])
    expect(netsOf([], { drivers: [MADE, SHELF], states })).toHaveLength(2)
  })
})
