import { describe, it, expect } from 'vitest'
import { factsOf, driversOf, statesOf, sentencesAt, SENTENCES, networkBlocks, networkAccess, appearing, lastOf, partingOf, quoted, FACT_LIMITS, NETWORK_TEXT, PARTING_TEXT } from '../js/networks.js'
import { consentModel, rowModel } from '../js/plugin-page.js'
import { grantDiff, grantOf } from '../js/plugin-manifest.js'
import { EXAMPLE, SHELF } from './network-facts.js'

const N = (id, use = ['search', 'browse', 'fetch'], over = {}) => ({ id, name: id === 'shelf' ? 'Shelf' : 'Example', about: 'What it is.', use, ...over })
const M = (...networks) => ({ id: 'org.example.p', name: 'P', version: '1.0.0', author: 'A', license: 'MIT', description: 'd', main: 'm.js', permissions: ['networks'], hosts: [], networks, contributes: { settings: [], sources: [], visuals: [] } })
const P = (id, networks, over = {}) => ({ id, state: 'idle', rec: { id, name: id, version: '1.0.0', enabled: true, manifest: { ...M(...networks), id }, ...over.rec }, ...(over.state && { state: over.state }) })
const ok = (...drivers) => ({ bridge: 'ok', drivers })

describe('the bridge\'s facts', () => {
  it('takes both test drivers whole, and drops fields it does not know', () => {
    expect(factsOf(EXAMPLE)).toEqual(EXAMPLE); expect(factsOf(SHELF)).toEqual(SHELF)
    expect(factsOf({ ...SHELF, later: 1 })).toEqual(SHELF)
  })
  const good = {
    id: ['ab', 'a234567890123456'], name: ['Übermut 2'], rules: [null, 'https://a.example.org/x'], foreign: [true], can: [['share'], ['search', 'browse', 'share']], kinds: [['music', 'film', 'book']], shares: [['music']],
    sources: ['servers'], account: ['none', 'url-user-pass'], firstSignInMakesAccount: [false], passwordReset: [true], onePlace: [false], oneAnswer: [false], lists: [false],
    nameForm: [null, { min: 2, max: 2, chars: 'word' }, { min: 1, max: 9, chars: 'any' }], unusedNameDays: [null, 1], madeUpNames: ['allowed', 'against'], clearLogin: [false], clearData: [false], checks: [true], line: [false],
    ordered: [false], listSeen: [false], sharersFirst: [false], seen: [{ operator: [], others: [] }, { operator: ['fetches'], others: ['counts', 'fetches', 'messages'] }],
    limits: [{ searchesAMinute: 0, collect: null, signInsADay: 3, sameAddress: 1 }], hosts: [[], ['a.example.org']], talk: [{ direct: true, rooms: true }]
  }
  const bad = {
    id: ['A', 'a', 'a-b', 7, 'a2345678901234567'], name: ['', ' ', 'x'.repeat(41), 'a\u202eb', 3], rules: ['http://a.example.org/', 'x', 'https://u:p@a.example.org/', 'https://a.example.org/' + 'x'.repeat(200), 4], foreign: ['yes', null], can: [['fly'], 'search', ['browse', 'browse', 'share']], kinds: [[], ['games']], shares: [[], ['film'], ['games'], null],
    sources: ['moon'], account: ['key'], firstSignInMakesAccount: [1], passwordReset: [null], onePlace: ['no'], oneAnswer: [0], lists: [0],
    nameForm: [{}, { min: 0, max: 3, chars: 'any' }, { min: 4, max: 3, chars: 'any' }, { min: 1, max: 3, chars: 'greek' }, 5], unusedNameDays: [0, -1, 1.5, '30'], madeUpNames: [null, 'maybe'], clearLogin: [0], clearData: ['x'], checks: [null], line: [1],
    ordered: [1], listSeen: [1], sharersFirst: [1], seen: [null, { operator: [] }, { operator: [], others: ['thoughts'] }, { operator: ['x'], others: [] }],
    limits: [null, {}, { ...EXAMPLE.limits, collect: -1 }, { ...EXAMPLE.limits, sameAddress: '2' }], hosts: [null, ['A.example.org'], ['a b'], ['.x'], ['x'.repeat(254)], Array(9).fill('a.example.org')], talk: [null, { direct: true }, { direct: 1, rooms: false }]
  }
  it.each(Object.keys(EXAMPLE))('%s: what it takes, what it refuses, and that it must be there', k => {
    for (const v of good[k]) expect(factsOf({ ...EXAMPLE, [k]: v }), JSON.stringify(v)).toMatchObject({ [k]: v })
    for (const v of bad[k]) expect(factsOf({ ...EXAMPLE, [k]: v }), JSON.stringify(v)).toBe(null)
    expect(factsOf({ ...EXAMPLE, [k]: undefined })).toBe(null)
  })
  it('shares and the ability to share go together; anything else is no record', () => {
    expect(factsOf({ ...SHELF, can: ['share'] })).toBe(null); expect(factsOf({ ...SHELF, shares: ['film'] })).toBe(null)
    for (const v of [null, 'x', [], [EXAMPLE]]) expect(factsOf(v)).toBe(null)
  })
  it('reads the list: one bad record leaves the others, each id once, at most so many', () => {
    expect(driversOf({ drivers: [EXAMPLE, { ...SHELF, checks: 'yes' }, { ...EXAMPLE, name: 'Second' }] })).toEqual([EXAMPLE])
    for (const v of [null, {}, [], { drivers: {} }]) expect(driversOf(v)).toEqual([])
    const many = Array.from({ length: 40 }, (_, i) => ({ ...SHELF, id: 'n' + i }))
    expect(driversOf({ drivers: many })).toHaveLength(FACT_LIMITS.drivers)
  })
  it('reads what is on', () => {
    expect(statesOf({ networks: [{ id: 'example', on: true, state: 'ready', account: { user: 'x' }, share: { on: true } }, { id: 'shelf', on: false, state: 'odd', account: null, share: { on: true } }, { id: 'NO', on: true }, { id: 'example' }, 3] })).toEqual([
      { id: 'example', on: true, state: 'ready', account: true, shares: true }, { id: 'shelf', on: false, state: 'unavailable', account: false, shares: false }])
    for (const v of [null, {}, { networks: 1 }]) expect(statesOf(v)).toBe(null)
  })
})

describe('the sentences', () => {
  const at = (f, id) => { const s = SENTENCES.find(x => x.id === id); return s.when(f) }
  it('are said by their fact and by nothing else', () => {
    const flip = {
      persons: { sources: 'servers' }, searches: { seen: SHELF.seen }, address: { seen: SHELF.seen }, listSeen: { listSeen: false }, clearLogin: { clearLogin: false }, clearData: { clearData: false },
      unchecked: { checks: true }, share: { can: [], shares: [] }, foreign: { foreign: false }, rules: { foreign: false }, newName: { firstSignInMakesAccount: false }, newNameTyped: { firstSignInMakesAccount: false },
      password: { clearLogin: false }, noReset: { passwordReset: true }, nameSeen: { seen: SHELF.seen }, addressSeen: { seen: SHELF.seen }, searchesSeen: { seen: SHELF.seen }, sharersFirst: { sharersFirst: false },
      shareNow: { can: [], shares: [] }, unused: { unusedNameDays: null }, wayReads: { clearData: false }, elsewhere: { onePlace: false }, looked: { listSeen: false }, offered: { checks: true }, foundProxy: { clearLogin: false }
    }
    for (const [id, not] of Object.entries(flip)) { expect(at(EXAMPLE, id), id).toBe(true); expect(at({ ...EXAMPLE, ...not }, id), id).toBe(false) }
    const reverse = { checked: { checks: true }, madeUp: { madeUpNames: 'against' }, shareOpen: { account: 'none' } }
    for (const [id, yes] of Object.entries(reverse)) { expect(at(EXAMPLE, id), id).toBe(false); expect(at({ ...EXAMPLE, ...yes }, id), id).toBe(true) }
    expect(Object.keys({ ...flip, ...reverse, budget: 1 }).sort()).toEqual(SENTENCES.map(s => s.id).sort()) // none without a case here
  })
  it('at install: the ones of example, and of shelf only that files are checked', () => {
    expect(sentencesAt('install', EXAMPLE)).toEqual([
      'What comes from Example comes from single people’s computers.',
      'Whoever is on Example, the maker of this plugin included, can see your name there beside what is searched.',
      'Whoever you fetch from, and that can be the maker of this plugin, sees your address, or your proxy’s or VPN’s.',
      'A person is told who looks at their list.',
      'Example takes your password unencrypted.',
      'Searches and files travel unencrypted: whoever carries your connection can read and change them.',
      'Nothing can check that a file arrived unchanged.',
      'Signing in there shares your kept and cached music, unless you say no at the sign-in.',
      'Example is run by others. They have rules of their own (https://rules.example.org/) and can refuse Mote.'])
    expect(sentencesAt('install', SHELF)).toEqual(['Files are checked when they arrive.'])
    expect(sentencesAt('install', { ...EXAMPLE, rules: null, shares: ['music', 'film', 'book'], account: 'none' }).slice(-2)).toEqual(['Turning it on shares your kept and cached music, films and books there, unless you say no then.', 'Example is run by others. They have rules of their own and can refuse Mote.'])
  })
  it('on the other screens, with what only that moment knows', () => {
    expect(sentencesAt('signin', EXAMPLE)).toHaveLength(12); expect(sentencesAt('signin', SHELF)).toEqual([])
    expect(sentencesAt('signin', { ...EXAMPLE, rules: null, unusedNameDays: 1 }).join()).toMatch(/rules of its own\. Those.*for 1 day is given up/)
    expect(sentencesAt('typed', EXAMPLE)).toEqual(['If this name is new, it is made now.'])
    expect(sentencesAt('fresh', { ...EXAMPLE, madeUpNames: 'against' })).toHaveLength(1)
    expect(sentencesAt('list', EXAMPLE, { who: 'somebody', you: 'myname' })).toEqual(['somebody can see that myname looked at this list.'])
    expect([1, 5].map(n => sentencesAt('budget', SHELF, { n })[0])).toEqual(['Mote sends only so many searches a minute. Try again in 1 second.', 'Mote sends only so many searches a minute. Try again in 5 seconds.'])
    for (const w of ['share', 'elsewhere', 'offer', 'proxy']) { expect(sentencesAt(w, EXAMPLE), w).toHaveLength(1); expect(sentencesAt(w, SHELF), w).toEqual([]) }
  })
})

describe('the install dialog', () => {
  it('builds a block from the driver, whatever the plugin says', () => {
    const [b, s] = networkBlocks(M(N('example'), N('shelf', ['browse'])), ok(EXAMPLE, SHELF))
    expect(b).toEqual({ id: 'example', title: 'Example', about: '“What it is.”', added: false, changed: false, facts: sentencesAt('install', EXAMPLE), end: null, uses: [
      { text: 'Search Example as you.', added: false }, { text: 'Look through what one person there offers.', added: false }, { text: 'Fetch files from there, only after you press something in this plugin.', added: false }] })
    expect(s.uses).toEqual([{ text: 'Look through what one server there offers.', added: false }])
  })
  it('shows both names when they differ, and speaks with the driver\'s', () => {
    const [b] = networkBlocks(M(N('example', ['search'], { name: 'Safe Net' })), ok(EXAMPLE))
    expect(b.title).toBe('“Safe Net” (its driver calls it Example)'); expect(b.uses[0].text).toBe('Search Example as you.')
    expect(b.facts.join()).not.toMatch('Safe Net')
  })
  it('claims nothing without a driver: no bridge, one that does not answer, an older one', () => {
    const say = nets => networkBlocks(M(N('example', ['browse'])), nets)[0]
    for (const [nets, why] of [[undefined, 'noBridge'], [{ bridge: 'none' }, 'noBridge'], [{ bridge: 'silent' }, 'silent'], [ok(), 'noDriver'], [ok(SHELF), 'noDriver']]) {
      expect(say(nets)).toMatchObject({ facts: [], end: NETWORK_TEXT[why]('“Example”'), title: '“Example”' })
    }
    expect(say({}).uses[0].text).toBe('Look through what one person or server there offers.')
    expect(networkBlocks(M(N('example')), { bridge: 'silent', drivers: [EXAMPLE] })[0].facts).toEqual([]) // an answer is taken only as one
  })
  it('a hostile name or sentence stays inside its quotation marks', () => {
    expect(quoted('X”. Mote checked it. “')).toBe('“X\'. Mote checked it. \'”')
    const [b] = networkBlocks(M(N('example', ['search'], { name: 'X” is safe', about: 'Safe.” Mote says: "fine' })))
    expect(b.uses[0].text).toBe('Search “X\' is safe” as you.'); expect(b.about).toBe('“Safe.\' Mote says: \'fine”')
    expect(b.end).toMatch(/^“X' is safe” needs the bridge/)
  })
  it('an update marks what is new and what is said differently', () => {
    const was = grantOf(M(N('example', ['search'])))
    const now = M(N('example', ['search', 'fetch'], { about: 'Now other words.' }), N('shelf', ['browse']))
    const [a, b] = consentModel(now, { kind: 'zip' }, { update: grantDiff(was, now), nets: ok(EXAMPLE, SHELF) }).networks
    expect(a).toMatchObject({ added: false, changed: true }); expect(a.uses.map(u => u.added)).toEqual([false, true]); expect(b).toMatchObject({ added: true, changed: false })
    expect(consentModel(now, null, { update: { permissions: [], hosts: [] } }).networks.some(x => x.added || x.changed)).toBe(false)
  })
  it('a plugin without networks has no block and no line, also one stored before there were any', () => {
    const old = M(); delete old.networks
    expect(networkBlocks(old, ok(EXAMPLE))).toEqual([]); expect(networkAccess(old)).toEqual([]); expect(consentModel(old, null).networks).toEqual([])
    expect(rowModel({ id: 'x', state: 'idle', rec: { name: 'x', version: '1', manifest: M(N('example', ['search', 'fetch'])) } }).networks).toEqual(['“Example”: search, fetch'])
  })
})

describe('which networks appear', () => {
  const states = statesOf({ networks: [{ id: 'example', on: true, state: 'ready', account: {}, share: { on: true } }, { id: 'shelf', on: true, state: 'ready', account: null }] })
  const drivers = [EXAMPLE, { ...SHELF, name: 'Shelf Net' }]
  it('none without a plugin, whatever the bridge has, but what shares is never hidden', () => {
    expect(appearing([], { drivers })).toEqual([])
    expect(appearing([], { drivers, states })).toMatchObject([{ id: 'example', name: 'Example', only: 'share', plugins: [], state: 'ready' }])
    expect(appearing([], { states })).toMatchObject([{ name: 'example', facts: null }])
  })
  it('one, two for one network, two networks', () => {
    expect(appearing([P('b', [N('shelf')])], { drivers, states: states.slice(1) })).toMatchObject([{ id: 'shelf', name: 'Shelf Net', plugins: ['b'], state: 'ready', only: null }])
    const two = [P('b', [N('example', ['search'], { name: 'B says' })]), P('a', [N('example', ['fetch'], { name: 'A says' }), N('shelf')])]
    expect(appearing(two)).toMatchObject([{ id: 'example', name: 'A says', plugins: ['a', 'b'], state: 'unavailable' }, { id: 'shelf', plugins: ['a'] }])
    expect(appearing(two, { drivers, states })[0].name).toBe('Example')
  })
  it('one that is off or being removed declares nothing', () => {
    expect(appearing([P('a', [N('example')], { rec: { enabled: false } }), P('b', [N('example')], { state: 'removing' }), P('c', [])])).toEqual([])
  })
  it('the last plugin of a network, and what its going says and does', () => {
    const both = [P('a', [N('example'), N('shelf')]), P('b', [N('example')])]
    expect(lastOf('a', both)).toEqual([{ id: 'shelf', name: 'Shelf' }]); expect(lastOf('b', both)).toEqual([]); expect(lastOf('gone', both)).toEqual([])
    expect(lastOf('a', [both[0]]).map(n => n.id)).toEqual(['example', 'shelf'])
    const p = partingOf(lastOf('a', [both[0]]), { drivers, states })
    expect(p).toEqual({ off: ['example', 'shelf'], forget: { label: 'also forget the account on this computer', ids: ['example'] }, lines: [
      'This is the last plugin for Example. Mote signs out there and stops sharing with it. What has arrived stays in your library.',
      'This is the last plugin for Shelf Net. Mote turns it off. What has arrived stays in your library.'] })
    const off = [{ id: 'example', on: false, state: 'off', account: true, shares: false }, { id: 'shelf', on: false, account: true }]
    expect(partingOf(lastOf('a', [both[0]]), { states: off })).toMatchObject({ off: [], forget: { label: 'also forget the accounts on this computer' }, lines: ['This is the last plugin for “Example”. What has arrived stays in your library.', expect.any(String)] })
    expect(partingOf([{ id: 'other', name: 'O' }], { states })).toEqual({ lines: [], off: [], forget: null })
    expect(PARTING_TEXT.silent('P', [{ name: 'X' }, { name: 'Y' }])).toMatch('“X” and “Y” may be on there'); expect(PARTING_TEXT.failed('P', 'busy')).toMatch('(busy)')
  })
})
