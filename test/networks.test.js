import { describe, it, expect, vi } from 'vitest'
import { factsOf, driversOf, statesOf, sentencesAt, SENTENCES, networkBlocks, networkAccess, appearing, lastOf, partingOf, parting, leftWith, leftAt, isNamed, storedNow, namedElsewhere, endLeft, quoted, FACT_LIMITS, NETWORK_TEXT, PARTING_TEXT } from '../js/networks.js'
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
    expect(factsOf({ ...SHELF, later: 1 })).toEqual({ ...SHELF, more: true })
    for (const more of [{ seen: { ...SHELF.seen, state: [] } }, { talk: { ...SHELF.talk, later: false } }, { limits: { ...SHELF.limits, a: null } }, { nameForm: { min: 1, max: 2, chars: 'any', b: 1 } }, { more: false }]) expect(factsOf({ ...SHELF, ...more }).more).toBe(true)
  })
  const good = {
    id: ['ab', 'a234567890123456'], name: ['Übermut 2'], rules: [null, 'https://a.example.org/x'], foreign: [true], can: [['share'], ['search', 'browse', 'share']], kinds: [['music', 'film', 'book']], shares: [['music']],
    sources: ['servers'], account: ['none', 'url-user-pass'], firstSignInMakesAccount: [false], newEachStart: [false], passwordReset: [true], onePlace: [false], oneAnswer: [false], lists: [false],
    nameForm: [null, { min: 2, max: 2, chars: 'word' }, { min: 1, max: 9, chars: 'any' }], unusedNameDays: [null, 1], madeUpNames: ['allowed', 'against'], clearLogin: [false], clearData: [false], checks: [true], line: [false],
    ordered: [false], listSeen: [false], sharersFirst: [false], seen: [{ operator: [], others: [] }, { operator: ['fetches'], others: ['counts', 'fetches', 'messages'] }],
    limits: [{ searchesAMinute: 0, collect: null, signInsADay: 3, sameAddress: 1 }], hosts: [[], ['a.example.org']], talk: [{ direct: true, rooms: true }]
  }
  const bad = {
    id: ['A', 'a', 'a-b', 7, 'a2345678901234567'], name: ['', ' ', 'x'.repeat(41), 'a\u202eb', 3], rules: ['http://a.example.org/', 'x', 'https://u:p@a.example.org/', 'https://a.example.org/' + 'x'.repeat(200), 4], foreign: ['yes', null], can: [['fly'], 'search', ['browse', 'browse', 'share']], kinds: [[], ['games']], shares: [[], ['film'], ['games'], null],
    sources: ['moon'], account: ['key'], firstSignInMakesAccount: [1], newEachStart: ['yes'], passwordReset: [null], onePlace: ['no'], oneAnswer: [0], lists: [0],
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
    // no export, backup or plugin can get the name from here
    const told = statesOf({ networks: [{ id: 'example', on: true, state: 'ready', account: { kind: 'own', user: 'example-name', accepted: true } }] })
    expect(JSON.stringify(told)).not.toContain('example-name')
  })
})

describe('the sentences', () => {
  const at = (f, id) => { const s = SENTENCES.find(x => x.id === id); return s.when(f) }
  it('are said by their fact and by nothing else', () => {
    const flip = {
      persons: { sources: 'servers' }, searches: { seen: SHELF.seen }, address: { seen: SHELF.seen }, listSeen: { listSeen: false }, clearLogin: { clearLogin: false }, clearData: { clearData: false },
      unchecked: { checks: true }, share: { can: [], shares: [] }, foreign: { foreign: false }, rules: { foreign: false }, newName: { firstSignInMakesAccount: false }, newNameTyped: { firstSignInMakesAccount: false },
      password: { clearLogin: false }, noReset: { passwordReset: true }, nameSeen: { seen: SHELF.seen }, addressSeen: { seen: SHELF.seen }, searchesSeen: { seen: SHELF.seen }, sharersFirst: { sharersFirst: false },
      operatorSees: { seen: { ...EXAMPLE.seen, operator: [] } }, othersSee: { seen: { ...EXAMPLE.seen, others: ['name', 'address', 'searches'] } }, shareNow: { can: [], shares: [] }, unused: { unusedNameDays: null }, wayReads: { clearData: false }, elsewhere: { onePlace: false }, looked: { listSeen: false }, offered: { checks: true }, foundProxy: { clearLogin: false }, proxyReads: { clearLogin: false }
    }
    for (const [id, not] of Object.entries(flip)) { expect(at(EXAMPLE, id), id).toBe(true); expect(at({ ...EXAMPLE, ...not }, id), id).toBe(false) }
    const reverse = { checked: { checks: true }, madeUp: { madeUpNames: 'against' }, shareOpen: { account: 'none' }, more: { more: true } }
    for (const [id, yes] of Object.entries(reverse)) { expect(at(EXAMPLE, id), id).toBe(false); expect(at({ ...EXAMPLE, ...yes }, id), id).toBe(true) }
    expect(Object.keys({ ...flip, ...reverse, budget: 1 }).sort()).toEqual(SENTENCES.map(s => s.id).sort()) // none without a case here
  })
  it('at install: the ones of example, and the few of shelf', () => {
    expect(sentencesAt('install', EXAMPLE)).toEqual([
      'What comes from Example comes from single people’s computers.',
      'Whoever is on Example, the maker of this plugin included, can see your name there beside what is searched.',
      'Whoever you fetch from, and that can be the maker of this plugin, sees your address, or your proxy’s or VPN’s.',
      'Whoever runs Example can see your name, your password, your address and what you search.',
      'Others there can see when you are there and a list of what you share.',
      'A person is told who looks at their list.',
      'Example takes your password unencrypted.',
      'Searches and files travel unencrypted: whoever carries your connection can read and change them.',
      'Nothing can check that a file arrived unchanged.',
      'Signing in there shares your kept and cached music, unless you say no at the sign-in.',
      'Example is run by others. They have rules of their own (https://rules.example.org/) and can refuse Mote.'])
    expect(sentencesAt('install', SHELF)).toEqual(['Whoever runs Shelf can see your address, what you search and what you fetch.', 'Files are checked when they arrive.'])
    expect(sentencesAt('install', { ...EXAMPLE, rules: null, shares: ['music', 'film', 'book'], account: 'none' }).slice(-2)).toEqual(['Turning it on shares your kept and cached music, films and books there, unless you say no then.', 'Example is run by others. They have rules of their own and can refuse Mote.'])
  })
  it('every word of what is seen is said somewhere, at install and at the sign-in', () => {
    const f = { ...SHELF, seen: { operator: ['name', 'password', 'address', 'searches', 'fetches'], others: ['name', 'presence', 'address', 'searches', 'list', 'counts', 'fetches', 'messages'] } }
    for (const at of ['install', 'signin']) {
      expect(sentencesAt(at, f)).toContain('Whoever runs Shelf can see your name, your password, your address, what you search and what you fetch.')
      expect(sentencesAt(at, f)).toContain('Others there can see when you are there, a list of what you share, how much you share, what you fetch and what you write there.')
      expect(sentencesAt(at, factsOf({ ...SHELF, later: 1 }))).toContain('Your bridge says more about Shelf than this page can show. Reload the page to see it.')
    }
  })
  it('on the other screens, with what only that moment knows', () => {
    expect(sentencesAt('signin', EXAMPLE)).toHaveLength(14); expect(sentencesAt('signin', SHELF)).toEqual(['Whoever runs Shelf can see your address, what you search and what you fetch.'])
    expect(sentencesAt('signin', { ...EXAMPLE, rules: null, unusedNameDays: 1 }).join()).toMatch(/rules of its own and can refuse Mote.*for 1 day is given up/)
    expect(sentencesAt('typed', EXAMPLE)).toEqual(['If this name is new, it is made now.'])
    expect(sentencesAt('fresh', { ...EXAMPLE, madeUpNames: 'against' })).toHaveLength(1)
    expect(sentencesAt('list', EXAMPLE, { who: 'somebody', you: 'myname' })).toEqual(['somebody can see that myname looked at this list.'])
    expect([1, 5].map(n => sentencesAt('budget', SHELF, { n })[0])).toEqual(['Mote sends only so many searches a minute. Try again in 1 second.', 'Mote sends only so many searches a minute. Try again in 5 seconds.'])
    for (const w of ['share', 'elsewhere', 'offer', 'proxy', 'ownproxy']) { expect(sentencesAt(w, EXAMPLE), w).toHaveLength(1); expect(sentencesAt(w, SHELF), w).toEqual([]) }
  })
})

describe('the install dialog', () => {
  it('builds a block from the driver, whatever the plugin says', () => {
    const [b, s] = networkBlocks(M(N('example'), N('shelf', ['browse'])), ok(EXAMPLE, SHELF))
    expect(b).toEqual({ id: 'example', title: 'Example', about: '“What it is.”', added: false, changed: false, now: null, facts: sentencesAt('install', EXAMPLE), end: null, uses: [
      { text: 'Search Example as you.', added: false }, { text: 'Look through what one person there offers.', added: false }, { text: 'Fetch files from there, only after you press something in this plugin.', added: false }] })
    expect(s.uses).toEqual([{ text: 'Look through what one server there offers.', added: false }])
  })
  it('S4: says when the network is on already, so the plugin can start at once', () => {
    const states = [{ id: 'example', on: true, account: true }, { id: 'shelf', on: true, account: false }]
    const now = (nets, id = 'example') => networkBlocks(M(N(id)), nets)[0].now
    expect(now({ ...ok(EXAMPLE), states })).toBe('You are signed in to Example now: this plugin can use it at once.')
    expect(now({ ...ok(SHELF), states }, 'shelf')).toBe('Shelf is on now: this plugin can use it at once.')
    expect(now({ ...ok(EXAMPLE), states: [{ id: 'example', on: false, account: true }] })).toBe(null)
    expect(now({ ...ok(EXAMPLE), states: null })).toMatch('did not say whether Example is on now')
    for (const nets of [ok(EXAMPLE), undefined, { bridge: 'silent', states }, { bridge: 'none', states }]) expect(now(nets)).toBe(null)
    expect(consentModel(M(N('example')), 'x', { nets: { ...ok(EXAMPLE), states } })).toBeTruthy()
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
  it('M1: a record it cannot read is never "this bridge cannot speak to it"', () => {
    for (const bad of [{ ...EXAMPLE, checks: 'no' }, { ...EXAMPLE, seen: { operator: [], others: ['thoughts'] } }]) {
      const [b] = networkBlocks(M(N('example')), { bridge: 'ok', speaks: ['example'], drivers: driversOf({ drivers: [bad] }) })
      expect(b).toMatchObject({ facts: [], end: 'Your bridge can speak to “Example”, but this page cannot read what it says of it. Reload the page before you agree.' })
    }
    expect(networkBlocks(M(N('example')), { bridge: 'ok', speaks: ['shelf'], drivers: [] })[0].end).toBe('This bridge cannot speak to “Example”.')
  })
  it('no mark closes the quotation, whichever it is', () => {
    for (const m of ['’’', '″', '❞', 'ˮ', '״', '\u{1F677}', '⹂', '”', '"', '\'\'', '»', '〞', '＂']) expect(quoted(`X${m}. Mote checked it. ${m}Y`), m).toBe("“X'. Mote checked it. 'Y”")
    expect(quoted('Rock ’n’ Roll\'s')).toBe("“Rock 'n' Roll's”")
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
  it('S7: says when a name is only a plugin\'s word, so that it stands in quotation marks', () => {
    expect(appearing([P('a', [N('example', ['search'], { name: 'Safe Net' })])])).toMatchObject([{ name: 'Safe Net', said: true }])
    expect(appearing([P('a', [N('example', ['search'], { name: 'Safe Net' })])], { drivers })).toMatchObject([{ name: 'Example', said: false }])
  })
  it('reads the stored plugins, not what this tab last knew', async () => {
    const [a, b] = [P('a', [N('example')]), P('b', [N('shelf')], { state: 'removing' })]
    const here = () => [a, b, { ...P('c', []), state: 'changed' }]
    const now = await storedNow(async () => [b.rec, { ...a.rec, manifest: M() }], here)
    expect(now.map(p => [p.id, p.state])).toEqual([['b', 'removing'], ['a', 'idle']]); expect(isNamed('example', now)).toBe(false) // another tab replaced it
    expect(await storedNow(async () => [], here)).toEqual([]) // or removed it
    expect((await storedNow(async () => { throw new Error('x') }, here)).map(p => p.id)).toEqual(['a', 'b'])
  })
  it('finds what a plugin of another browser names: a package on the bridge that is not here', async () => {
    const disk = { a: M(N('example')), b: M(N('shelf')), old: { id: 'old' } }; const read = vi.fn(async id => { if (!disk[id]) throw new Error('x'); return disk[id] })
    const list = async () => [{ id: 'a' }, { id: 'b' }, { id: 'old' }, { id: 'torn' }]
    expect(await namedElsewhere(['example', 'shelf'], { list, here: ['a'], read })).toEqual({ named: new Set(['shelf']), unread: 0, failed: 1 }); expect(read).not.toHaveBeenCalledWith('a')
    expect(await namedElsewhere(['example'], { list, here: ['a', 'b', 'torn'], read: async id => id === 'old' ? null : read(id) })).toEqual({ named: new Set(), unread: 1, failed: 0 })
    read.mockClear(); await namedElsewhere([], { list, here: [], read }); expect(read).not.toHaveBeenCalled()
  })
  it('S7: turns nothing off while a package there did not come or cannot be read', async () => {
    const off = vi.fn(async id => { if (id === 'gone') throw Object.assign(new Error(), { status: 404 }); if (id === 'busy') throw new Error('x') }); const same = async () => true
    const at = (o = {}) => ({ named: new Set(['shelf']), unread: 0, failed: 0, ...o }); const ids = ['example', 'shelf', 'gone', 'busy']
    expect(await endLeft(ids, at({ failed: 1 }), { off, same })).toEqual({ still: ['example', 'gone', 'busy'], unsure: [] })
    expect(await endLeft(ids, at({ unread: 1 }), { off, same })).toEqual({ still: ['example', 'gone', 'busy'], unsure: ['example', 'gone', 'busy'] }); expect(off).not.toHaveBeenCalled()
    expect(await endLeft(ids, at(), { off, same })).toEqual({ still: ['busy'], unsure: [] }); expect(off.mock.calls.flat()).toEqual(['example', 'gone', 'busy'])
    expect(await endLeft(ids, at(), { off, same: async () => false })).toBe(null)
  })
  it('one that is off or being removed declares nothing', () => {
    expect(appearing([P('a', [N('example')], { rec: { enabled: false } }), P('b', [N('example')], { state: 'removing' }), P('c', [])])).toEqual([])
  })
  it('the last plugin of a network, and what its going says and does', () => {
    const both = [P('a', [N('example'), N('shelf')]), P('b', [N('example')])]
    expect(lastOf('a', both)).toEqual([{ id: 'shelf', name: 'Shelf' }]); expect(lastOf('b', both)).toEqual([]); expect(lastOf('gone', both)).toEqual([])
    expect(lastOf('a', [both[0]]).map(n => n.id)).toEqual(['example', 'shelf'])
    const p = partingOf(lastOf('a', [both[0]]), { drivers, states })
    expect(p).toEqual({ names: { example: 'Example', shelf: 'Shelf Net' }, ids: ['example', 'shelf'], unread: [], forget: { label: 'also forget the account on this computer', ids: ['example'] }, lines: [
      'This is the last plugin for Example in this browser. Mote signs out there, for your other browsers too, and stops sharing with it. What has arrived stays in your library.',
      'This is the last plugin for Shelf Net in this browser. Mote turns it off, for your other browsers too. What has arrived stays in your library.'] })
    const off = [{ id: 'example', on: false, state: 'off', account: true, shares: false }, { id: 'shelf', on: false, account: true }]
    expect(partingOf(lastOf('a', [both[0]]), { states: off })).toMatchObject({ ids: ['example', 'shelf'], forget: { label: 'also forget the accounts on this computer' }, lines: ['This is the last plugin for “Example” in this browser. What has arrived stays in your library.', expect.any(String)] })
    expect(partingOf([{ id: 'other', name: 'O' }], { states })).toEqual({ lines: [], names: {}, ids: [], unread: [], forget: null })
    // a row another tab changed is left out by app.js, which reads the stored records
    expect(lastOf('a', [both[0], P('b', [N('example')], { rec: { enabled: false } })]).map(n => n.id)).toEqual(['example', 'shelf'])
  })
  it('an update that drops one: what the new version still names, or another plugin does, stays', () => {
    const [a, b] = [P('a', [N('example'), N('shelf')]), P('b', [N('example')])]
    expect(lastOf('a', [a], [N('shelf')]).map(n => n.id)).toEqual(['example']); expect(lastOf('a', [a, b], [])).toEqual([{ id: 'shelf', name: 'Shelf' }]); expect(lastOf('a', [a], a.rec.manifest.networks)).toEqual([])
    const p = partingOf(lastOf('a', [a], [N('shelf')]), { drivers, states }, true)
    expect(p.lines).toEqual(['This version no longer uses Example, and no other plugin that is on in this browser does. Mote signs out there, for your other browsers too, and stops sharing with it. What has arrived stays in your library.'])
    expect(p).toMatchObject({ ids: ['example'], forget: { ids: ['example'] } })
  })
  it('says what the bridge did not do, and whether it is done later', () => {
    expect(PARTING_TEXT.silent(['“X”'], true)).toBe('The bridge is not answering, so “X” stays on there, with what it shares, if it is on now. Mote turns it off when this bridge answers this browser again, for your other browsers too, unless a plugin that is on here, or one on the bridge’s disk that this browser does not have, names it by then.')
    expect(PARTING_TEXT.silent(['“X”', '“Y”'], false)).toBe('The bridge is not answering, so “X” and “Y” stay on there, with what they share, if they are on now. Mote does not turn them off later.')
    expect(PARTING_TEXT.notOff(['X'], 'busy', true)).toMatch('The bridge did not turn X off (busy), so it may still be on there and share. Mote turns it off when')
    expect(PARTING_TEXT.notOff(['X', 'Y'], 'busy', false)).toBe('The bridge did not turn X and Y off (busy), so they may still be on there and share. Mote does not turn them off later.')
    expect(PARTING_TEXT.isOff(['X', 'Y'])).toBe('X and Y are already off.')
    expect(PARTING_TEXT.notForgotten(['X'], 'busy')).toBe('The bridge did not forget the account for X (busy), so it stays on that computer.')
  })
  it('notes what was left on per bridge, each once, and forgets the bridge when nothing is left', () => {
    const one = leftWith(null, 'b1', ['example', 'example']); expect(one).toEqual({ b1: ['example'] })
    const two = leftWith(one, 'b2', ['shelf']); expect(leftAt(two, 'b1')).toEqual(['example']); expect(leftAt(two, 'b2')).toEqual(['shelf'])
    expect(leftWith(two, 'b1', [])).toEqual({ b2: ['shelf'] }); expect(one).toEqual({ b1: ['example'] })
    for (const [all, at] of [[null, 'b1'], [[], 'length'], [{ b1: 'example' }, 'b1'], [{ b1: ['../x', 5] }, 'b1'], [one, 'toString'], [one, null]]) expect(leftAt(all, at)).toEqual([])
    expect([isNamed('shelf', [P('a', [N('shelf')])]), isNamed('other', [P('a', [N('shelf')])]), isNamed('shelf', [P('a', [N('shelf')], { rec: { enabled: false } })])]).toEqual([true, false, false])
  })
})

describe('a network\'s last plugin leaving, with a bridge', () => {
  const last = [{ id: 'example', name: 'Example' }, { id: 'shelf', name: 'Shelf' }]
  const facts = { bridge: 'ok', speaks: ['example', 'shelf'], drivers: [EXAMPLE, SHELF] }
  const net = (id, more = {}) => ({ id, on: true, state: 'ready', account: null, ...more })
  const answer = { networks: [net('example', { account: { user: 'x' } }), net('shelf')] }
  const busy = Object.assign(new Error('busy'), { status: 503 })
  const world = (over = {}) => ({ facts, get: vi.fn(async () => answer), off: vi.fn(async () => {}), forget: vi.fn(async () => {}), still: async ids => ids, leave: vi.fn(async () => {}), why: e => e.message, ...over })
  const asked = f => f.mock.calls.map(c => c[0])
  it('turns each off, forgets the account only when asked to, and has nothing left to say', async () => {
    const w = world(); const p = await parting(last, w)
    expect(p).toMatchObject({ anyway: false, forget: { ids: ['example'] } }); expect(p.lines).toHaveLength(2)
    expect(w.off).not.toHaveBeenCalled()
    expect(await p.end(false)).toBe(null); expect(asked(w.off)).toEqual(['example', 'shelf']); expect(w.forget).not.toHaveBeenCalled()
    await p.end(true); expect(asked(w.forget)).toEqual(['example']); expect(w.leave).not.toHaveBeenCalled()
  })
  it('nothing to do: no such network, or a bridge that names none, which is asked nothing', async () => {
    const w = world({ facts: { bridge: 'ok', speaks: [], drivers: [] } })
    expect(await parting(last, w)).toBe(null); expect(await parting([], world())).toBe(null); expect(w.get).not.toHaveBeenCalled()
  })
  it.each([
    ['an entry it cannot read', { networks: [net('example', { on: 'yes' }), net('shelf')] }, ['example']],
    ['no entry', { networks: [net('shelf')] }, ['example']],
    ['no answer it can read', { networks: 'many' }, ['example', 'shelf']]
  ])('M2: %s is said, the plugin can still go, and the bridge is asked to turn it off', async (_, a, unread) => {
    const w = world({ get: async () => a }); const p = await parting(last, w)
    expect(p.anyway).toBe(true)
    expect(p.lines.filter(t => t.includes('This page could not read the bridge’s answer about it, so it may still be on there.'))).toHaveLength(unread.length)
    expect(await p.end(false)).toBe(null); expect(asked(w.off)).toEqual(['example', 'shelf'])
  })
  it('a bridge that is not answering never holds the plugin: said, and noted for later', async () => {
    for (const over of [{ facts: { bridge: 'silent', speaks: [] } }, { facts: { bridge: 'none', speaks: [] } }, { get: async () => { throw busy } }]) {
      const w = world(over); const p = await parting(last, w)
      expect(p).toMatchObject({ anyway: true, forget: null, lines: [PARTING_TEXT.silent(['“Example”', '“Shelf”'], true)] })
      expect(await p.end(false)).toBe(null); expect(w.off).not.toHaveBeenCalled(); expect(asked(w.leave)).toEqual([['example', 'shelf']])
    }
    const p = await parting(last, world({ facts: { bridge: 'none', speaks: [] }, leave: null }))
    expect(p.lines[0]).toMatch('does not turn them off later'); expect(await p.end(false)).toBe(null)
  })
  it('half way: says what is off already and what is not, and notes that only when the owner goes on', async () => {
    const w = world({ off: async id => { if (id === 'shelf') throw busy }, forget: async () => { throw busy } })
    const not = await (await parting(last, w)).end(true)
    expect(not.lines).toEqual([PARTING_TEXT.notOff(['Shelf'], 'busy', true), 'Example is already off.', PARTING_TEXT.notForgotten(['Example'], 'busy')])
    expect(w.leave).not.toHaveBeenCalled(); await not.leave(); expect(asked(w.leave)).toEqual([['shelf']])
    // the account alone: nothing is left on, so nothing is noted
    const v = world({ forget: async () => { throw busy } }); const only = await (await parting(last, v)).end(true)
    expect(only.lines).toEqual(['Example and Shelf are already off.', PARTING_TEXT.notForgotten(['Example'], 'busy')]); await only.leave(); expect(v.leave).not.toHaveBeenCalled()
    expect(await (await parting(last, world({ off: async () => { throw Object.assign(new Error(), { status: 404 }) } }))).end(false)).toBe(null)
  })
  it('at the press: one turned on since goes off too, one that another plugin names by now stays', async () => {
    const w = world({ get: async () => ({ networks: [net('example', { on: false, account: { user: 'x' } }), net('shelf')] }), still: async ids => ids.filter(x => x !== 'shelf') })
    await (await parting(last, w)).end(true); expect(asked(w.off)).toEqual(['example']); expect(asked(w.forget)).toEqual(['example'])
    const v = world({ still: async () => [] }); await (await parting(last, v)).end(true); expect(v.off).not.toHaveBeenCalled(); expect(v.forget).not.toHaveBeenCalled()
  })
})
