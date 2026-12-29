import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { NETSET_TEXT as T, readNets, netsOf, netRow, dueWords, stoppedWords, signInModel, kindsOf, firstKind, loginBody, outcomeOf, netError, accountModel, forgetModel, netMarkOf } from '../js/netsettings.js'
import { SENTENCES, saidAt, sentencesAt } from '../js/networks.js'
import { GATE_TEXT, whyWords } from '../js/gate.js'
import { EXAMPLE, SHELF } from './network-facts.js'
import { createNetworkBridge } from './network-bridge.js'

const NOW = 5000
const now = more => ({ id: 'example', on: true, state: 'ready', why: null, whyUser: null, since: 10, retryAt: null, account: { kind: 'kept', user: 'example-owner' }, saved: true, shares: false, ...more })
const net = (more = {}, facts = EXAMPLE) => ({ id: facts.id, name: facts.name, said: false, facts, only: null, now: now({ id: facts.id, ...(facts.account === 'none' && { account: null }), ...more }) })
const gate = more => ({ way: 'closed', why: 'stopped', editable: true, can: { stop: true }, ...more })
const AT = { own: true, gate: { way: 'direct' }, speaks: ['example', 'shelf'], now: NOW }
const row = (n, more) => netRow(n, { ...AT, ...more })
const ids = r => r.acts.map(a => a.id)
const plugin = (id, networks, enabled = true) => ({ id, state: 'idle', rec: { id, enabled, manifest: { networks } } })
const NAMES = [{ id: 'example', name: 'A name', about: 'x', use: ['search'] }]

describe('what the bridge says', () => {
  it('is read field by field', () => {
    const [n] = readNets({ networks: [{ id: 'example', on: true, state: 'refused', why: 'wrong-password', whyUser: 'a\u202eb\n', since: 3, retryAt: 9, account: { kind: 'own', user: 'x', accepted: false }, share: { on: true, saved: false } }] })
    expect(n).toEqual({ id: 'example', on: true, state: 'refused', why: 'wrong-password', whyUser: 'a b', since: 3, retryAt: 9, account: { kind: 'own', user: 'x', waits: true }, saved: false, shares: true })
  })
  it('and what makes no sense is left out', () => {
    for (const v of [null, {}, { networks: 1 }]) expect(readNets(v)).toBe(null)
    expect(readNets({ networks: [null, { id: 'NOT', on: true }, { id: 'example', on: 'yes' }] })).toEqual([])
    expect(readNets({ networks: [{ id: 'example', on: false, state: 'new-word', why: '<b>', since: -1, account: { kind: 'other', user: 4 }, share: { on: true } }] })[0])
      .toMatchObject({ state: 'unavailable', why: null, since: null, account: { kind: null, user: null }, saved: true, shares: false })
  })
  it('a network appears only with a plugin that is on, whatever the bridge has', () => {
    const states = readNets({ networks: [{ id: 'example', on: true, state: 'ready' }, { id: 'shelf', on: true, state: 'ready' }] })
    expect(netsOf([], { drivers: [EXAMPLE, SHELF], states })).toEqual([])
    expect(netsOf([plugin('a', NAMES, false)], { drivers: [EXAMPLE], states })).toEqual([])
    expect(netsOf([plugin('a', NAMES)], { drivers: [EXAMPLE], states })).toMatchObject([{ id: 'example', name: 'Example', said: false, now: { state: 'ready' } }])
    expect(netsOf([plugin('a', NAMES)])).toMatchObject([{ name: 'A name', said: true, facts: null, now: null }])
  })
})

describe('a row', () => {
  it('that nothing can be said about yet', () => {
    expect(row(net(), { alive: false })).toMatchObject({ state: 'missing', words: T.silent, acts: [] })
    expect(row(net(), { bridge: 'silent' })).toMatchObject({ words: T.silent })
    expect(row({ ...net(), facts: null })).toMatchObject({ words: T.unread, acts: [] })
    expect(ids(row({ ...net(), facts: null }, { speaks: [] }))).toEqual(['bridge'])
    expect(row({ ...net(), now: null })).toMatchObject({ state: 'checking', words: T.reading })
    expect(row(net({ state: 'unavailable' }))).toMatchObject({ words: T.unread })
  })
  it('off, and not signed in', () => {
    expect(row(net({ on: false, state: 'off', account: null }))).toMatchObject({ state: 'off', words: T.notSignedIn, acts: [{ id: 'signin', label: 'sign in' }] })
    expect(row(net({ state: 'signed-out', account: null }))).toMatchObject({ state: 'missing' })
    expect(ids(row(net({ on: false, state: 'off' })))).toEqual(['on', 'account'])
    expect(row(net({ on: false, state: 'off' }, SHELF))).toMatchObject({ state: 'off', words: T.isOff, acts: [{ id: 'signin', label: 'turn on' }] })
  })
  it('works, with the name', () => {
    expect(row(net())).toMatchObject({ state: 'works', words: 'Signed in as example-owner.', acts: [{ id: 'off', label: 'sign out' }, { id: 'account' }] })
    expect(row(net({ account: { kind: 'fresh', user: 'example-day' } })).words).toBe('Signed in as example-day, a new name since the bridge started.')
    expect(row(net({}, SHELF))).toMatchObject({ state: 'works', words: T.noAccount, acts: [{ id: 'off', label: 'turn off' }] })
  })
  it('connecting, and when Mote tries again', () => {
    expect(row(net({ state: 'connecting' }))).toMatchObject({ state: 'checking', words: 'Signing in as example-owner.' })
    expect(row(net({ state: 'connecting', account: { kind: 'fresh', user: null } })).words).toBe('Signing in with a new name.')
    expect(row(net({ state: 'connecting' }, SHELF)).words).toBe('Connecting.')
    const wait = row(net({ state: 'connecting', why: 'server', retryAt: NOW + 40 }))
    expect(wait).toMatchObject({ state: 'missing', words: 'Example does not answer. Mote tries again in 40 seconds.' }); expect(ids(wait)).toEqual(['again', 'off', 'account'])
    expect(row(net({ state: 'connecting', why: 'full', retryAt: null })).words).toBe('Example is full. Mote tries again in a moment.')
  })
  it('stopped: why, in the words of the gate', () => {
    for (const why of ['stopped', 'vpn-gone', 'proxy-down', 'unreadable', 'starting', 'other']) {
      const g = gate({ why, hold: { name: 'Example VPN' } })
      expect(row(net({ state: 'stopped' }), { gate: g })).toMatchObject({ state: 'stopped', words: whyWords(g).replace(/^Stopped: (.)/, (_, c) => c.toUpperCase()) }); expect(whyWords(g)).not.toBe('')
    }
    expect(row(net({ state: 'stopped' }), { gate: gate({ why: 'choose' }) }).acts[0]).toEqual({ id: 'choose', label: GATE_TEXT.chooseHow })
    expect(ids(row(net({ state: 'stopped' }), { gate: gate({ why: 'choose', editable: false }) }))[0]).toBe('gate')
    expect(stoppedWords({ way: 'proxy' })).toBe(T.noProxy); expect(stoppedWords({ way: 'vpn' })).toBe(T.noVpn); expect(stoppedWords(null)).toBe(T.nothingSent)
    expect(ids(row(net({ state: 'stopped' }), { gate: null }))).toEqual(['off', 'account'])
  })
  it('refused: each reason has its words, and a way on', () => {
    const no = (why, more = {}, f = EXAMPLE) => row(net({ state: 'refused', why, whyUser: 'example-new', ...more }, f))
    expect(no('wrong-password').words).toBe('Example did not take example-new with this password, and does not say which of the two is wrong. If the name is new, somebody else has it. The account before, example-owner, is still kept.')
    expect(no('wrong-password', {}, { ...EXAMPLE, oneAnswer: false, firstSignInMakesAccount: false }).words).toMatch(/^Example did not take the password for example-new\. The account before/)
    expect(no('bad-name').words).toMatch(/A name there has 1 to 30 plain letters/)
    expect(no('elsewhere').words).toMatch(/one place at a time/); expect(no('elsewhere', {}, { ...EXAMPLE, onePlace: false }).words).toMatch(/from another program/)
    expect(no('silent').words).toMatch(/said nothing/); expect(no('no-name').words).toMatch(/does not go on by itself/); expect(no('newer').words).toMatch(/does not know/)
    const many = no('too-many-names', { retryAt: NOW + 3000 }); expect(many.words).toMatch(/goes on by itself in 50 minutes/); expect(ids(many)).toEqual(['signin', 'off', 'account'])
    for (const why of ['wrong-password', 'bad-name', 'elsewhere', 'silent', 'no-name', 'newer']) expect(ids(no(why))).toEqual(['again', 'signin', 'off', 'account'])
    expect(ids(no('wrong-password', { account: null }))).toEqual(['signin', 'off']) // nothing to try again with
    expect(ids(row(net({ state: 'refused', why: 'silent' }, SHELF)))).toEqual(['again', 'off']) // without an account there is one all the same
    expect(no('wrong-password', { whyUser: '\u05d0\u05d1' }).words).toContain('\u2068\u05d0\u05d1\u2069') // a name from right to left turns nothing around it
  })
  it('that could not be saved', () => {
    expect(row(net({ saved: false })).words).toMatch(T.notSavedOn)
    expect(row(net({ on: false, state: 'off', saved: false })).words).toMatch(T.notSavedOff)
    const left = row(net({ on: false, state: 'off', account: null, saved: false })); expect(left).toMatchObject({ state: 'missing' }); expect(left.words).toMatch(T.leftBehind); expect(ids(left)).toEqual(['signin', 'delete'])
  })
  it('on another device: no name, no login, and a plain sentence instead', () => {
    const all = ['off', 'signed-out', 'connecting', 'ready', 'refused', 'stopped'].flatMap(state => [undefined, null].flatMap(account => ['wrong-password', 'bad-name', null].map(why => row(net({ state, why, whyUser: 'example-new', on: state !== 'off', ...(account === null && { account }) }), { own: false }))))
    for (const r of all) { expect(r.words).not.toMatch(/example-(owner|new)/); expect(ids(r).filter(a => ['signin', 'account', 'forget'].includes(a))).toEqual([]) }
    expect(row(net({ on: false, state: 'off', account: null }), { own: false }).words).toMatch(T.elsewhere)
    expect(row(net({ on: false, state: 'off', account: null }), { own: null })).toMatchObject({ words: T.notSignedIn, acts: [] }) // not known yet: no wrong sentence for a moment
    expect(ids(row(net({ on: false, state: 'off' }, SHELF), { own: false }))).toEqual(['signin']) // no account: any page may turn it on
  })
  it('a kind of account this page does not know', () => {
    const f = { ...EXAMPLE, account: 'url-user-pass' }
    expect(row(net({ on: false, state: 'off', account: null }, f))).toMatchObject({ acts: [] }); expect(row(net({ on: false, state: 'off', account: null }, f)).words).toMatch(T.noWay)
  })
  it('says when', () => {
    expect([NaN, -5, 1, 2, 89, 90, 3600, 7200].map(dueWords)).toEqual(['in a moment', 'in a moment', 'in a moment', 'in 2 seconds', 'in 89 seconds', 'in 2 minutes', 'in 60 minutes', 'in 2 hours'])
  })
})

describe('the sign-in screen', () => {
  const said = m => [...m.lead, ...m.near, m.nothing, ...(m.more?.lines || []), ...m.kinds.flatMap(k => [k.text, ...k.notes, ...k.more])]
  it('three kinds, with what each means', () => {
    const m = signInModel(net())
    expect(m.kinds.map(k => k.id)).toEqual(['kept', 'fresh', 'own']); expect(m.press).toBe('sign in')
    expect(m.kinds[1]).toMatchObject({ notes: [], more: [T.freshSays, T.freshAddress, T.freshLine] })
    expect(m.kinds[2].notes.join(' ')).toMatch(/unencrypted/); expect(m.kinds[2].text).toBe('If this name is new, it is made now.')
    expect(kindsOf({ ...EXAMPLE, newEachStart: false })).toEqual(['kept', 'own']); expect(kindsOf({ ...EXAMPLE, firstSignInMakesAccount: false })).toEqual(['own']); expect(kindsOf({ ...EXAMPLE, nameForm: null })).toEqual(['kept', 'own'])
    expect(firstKind(net())).toBe('kept'); expect(firstKind(net({ account: { kind: 'own', user: 'x' } }))).toBe('own'); expect(firstKind({ ...net(), now: null })).toBe('kept')
  })
  it('is short: what must be known before the press is in sight, in few lines, and the rest is under a fold', () => {
    const m = signInModel(net({ account: null }))
    for (const k of m.kinds) {
      const inSight = [...m.lead, ...k.notes, ...m.near, m.nothing]
      expect(inSight.length).toBeLessThanOrEqual(4); expect(inSight).toContain('Others there see your address, and whoever carries your connection can read your searches.')
    }
    expect(m.kinds[0].notes).toEqual(['Everyone there sees this name, so do not use your own.'])
    expect(signInModel(net({}, { ...EXAMPLE, clearData: false })).near).toEqual(['Others there see your address.']); expect(signInModel(net({}, { ...EXAMPLE, clearData: false, seen: { operator: [], others: [] } })).near).toEqual([])
    expect(signInModel(net({}, { ...EXAMPLE, madeUpNames: 'against' })).kinds.map(k => k.notes.some(t => /made-up/.test(t)))).toEqual([true, true, false])
  })
  it('leaves out no sentence that is true, but for what is shared: nothing is yet', () => {
    const f = { ...EXAMPLE, more: true, madeUpNames: 'against' }
    const all = said(signInModel(net({}, f)))
    for (const s of saidAt('signin', f)) if (s.id !== 'shareNow') expect(all, s.id).toContain(s.text)
    for (const at of ['typed', 'fresh']) for (const t of sentencesAt(at, f)) expect(all).toContain(t)
    expect(all).toContain(T.nothingShared)
    expect(SENTENCES.filter(s => s.at.includes('signin')).length).toBeGreaterThan(10)
  })
  it('a network without an account: what it sees, and one button', () => {
    const m = signInModel(net({}, SHELF))
    expect(m).toMatchObject({ kinds: [], more: null, press: 'turn on' }); expect(m.lead).toEqual(sentencesAt('signin', SHELF))
  })
  it('the body, with what the bridge takes and nothing else', () => {
    expect(loginBody('fresh', { user: 'x', pass: 'y' }, EXAMPLE)).toEqual({ body: { kind: 'fresh', share: false } })
    expect(loginBody('kept', { user: ' example-name ', pass: 'left over' }, EXAMPLE)).toEqual({ body: { kind: 'kept', share: false, user: 'example-name', make: true } })
    expect(loginBody('own', { user: 'example-name', pass: ' a word ' }, EXAMPLE)).toEqual({ body: { kind: 'own', share: false, user: 'example-name', pass: ' a word ' } })
  })
  it('refuses what the bridge would, and repeats nothing of it', () => {
    const bad = (typed, f = EXAMPLE) => loginBody('own', { user: 'example-name', pass: 'secret-word', ...typed }, f)
    expect(bad({ user: ' ' })).toEqual({ error: T.typeName, field: 'user' }); expect(bad({ pass: '' })).toEqual({ error: T.typePass, field: 'pass' })
    for (const user of ['x'.repeat(31), 'n\u00e4me']) expect(bad({ user })).toMatchObject({ field: 'user' })
    expect(bad({ user: 'a b' }, { ...EXAMPLE, nameForm: { min: 1, max: 9, chars: 'word' } })).toMatchObject({ field: 'user' })
    expect(bad({ user: 'x'.repeat(256) }, { ...EXAMPLE, nameForm: null })).toMatchObject({ field: 'user' }); expect(bad({ user: 'n\u00e4me' }, { ...EXAMPLE, nameForm: null }).body).toBeTruthy()
    for (const pass of ['p'.repeat(129), '\u00e4'.repeat(65), 'secret\nword']) { const r = bad({ pass }); expect(r).toEqual({ error: T.badPass, field: 'pass' }) }
    expect(bad({ pass: 'p'.repeat(128) }).body).toBeTruthy()
  })
  it('how it stands after it was sent', () => {
    const is = (more, floor = 10) => outcomeOf(net(more), floor, AT).is
    expect(is({ since: 9 })).toBe('wait') // the account before
    expect(is({})).toBe('ready'); expect(is({}, null)).toBe('wait'); expect(is({ state: 'connecting' })).toBe('wait'); expect(is({ state: 'connecting', why: 'server' })).toBe('later')
    expect(is({ state: 'stopped' })).toBe('later'); expect(is({ state: 'refused', why: 'bad-name' })).toBe('no'); expect(outcomeOf(null, 0, AT).is).toBe('wait')
  })
  it('counts only for the login that was sent', () => {
    const is = (more, as) => outcomeOf(net(more), 10, AT, as).is; const kept = { kind: 'kept', user: 'example-owner' }
    expect(is({}, kept)).toBe('ready'); expect(is({}, { ...kept, user: 'example-other' })).toBe('other'); expect(is({}, { ...kept, kind: 'own' })).toBe('other'); expect(is({ account: null }, kept)).toBe('other')
    expect(is({ account: { kind: 'fresh', user: 'example-day' } }, { kind: 'fresh', user: undefined })).toBe('ready') // its name is known only now
    expect(is({ state: 'refused', why: 'wrong-password', whyUser: 'example-owner' }, kept)).toBe('no'); expect(is({ state: 'refused', why: 'wrong-password', whyUser: 'example-other' }, kept)).toBe('other')
    expect(is({ state: 'connecting', account: { kind: 'own', user: 'x' } }, kept)).toBe('wait')
  })
})

describe('what the bridge would not do', () => {
  const no = (status, message, more = {}) => netError({ status, message, retry: more.retry }, net(), { gate: gate(), ...more })
  it('is said, and leads on', () => {
    // the last one is tried again only when the account in use is one that waits
    expect(no(409, 'too-many-waiting').acts.map(a => a.id)).toEqual(['forget']); expect(no(409, 'too-many-waiting').text).toMatch(/answered\. Sign in with/)
    const waits = kind => netError({ status: 409, message: 'too-many-waiting' }, net({ account: { kind, user: 'x', waits: true } })); expect(waits('kept').acts.map(a => a.id)).toEqual(['again', 'forget']); expect(waits('own').acts.map(a => a.id)).toEqual(['forget'])
    expect(no(500, 'not-saved').text).toMatch(/sent nothing to Example/); expect(no(500, 'not-saved', { what: 'forget' })).toEqual({ text: T.notForgotten, acts: [{ id: 'forget', label: T.again }] })
    expect(no(409, 'stopped').text).toBe(`${whyWords(gate())} Nothing was sent to Example.`)
    expect(no(429, 'limit', { retry: 300 }).text).toMatch(/in 5 minutes/); expect(no(429, 'limit').text).toMatch(/in 60 seconds/)
    expect(no(403, 'not-this-computer').text).toBe(T.elsewhere)
    expect(no(0, '').text).toMatch(/does not know whether/); expect(no(0, '', { what: 'show' }).text).toMatch(/Try again/); expect(netError(null, net()).text).toMatch(/did not answer/)
    expect(no(404, 'no-account', { what: 'show' }).text).toBe('There is no password to show.'); expect(no(409, 'signed-out').text).toBe(T.notSignedIn)
    for (const [status, word] of [[409, 'cache-off'], [409, 'off'], [400, 'user'], [400, 'pass'], [404, 'no-driver'], [500, 'no-random']]) expect(no(status, word).text.length).toBeGreaterThan(10)
  })
  it('and nothing the bridge or a stranger wrote is shown word for word', () => {
    expect(no(400, 'secret-word <b>').text).not.toMatch(/secret/)
  })
})

describe('the account', () => {
  it('a password is offered for a name that is kept, and for no other', () => {
    expect(accountModel(net())).toEqual({ title: 'Example', user: 'example-owner', text: T.kept, mayShow: true })
    for (const kind of ['fresh', 'own', null]) expect(accountModel(net({ account: { kind, user: 'x' } })).mayShow).toBe(false)
    expect(accountModel(net({ account: null }))).toBe(null); expect(accountModel(undefined)).toBe(null)
  })
  it('what is lost with it', () => {
    expect(forgetModel(net()).lines.join(' ')).toMatch(/show the password first.*stays at Example/)
    expect(forgetModel(net({ account: { kind: 'fresh', user: 'x' } })).lines).toHaveLength(1)
    expect(forgetModel(net({ account: { kind: 'own', user: 'x' } })).lines.join(' ')).not.toMatch(/show the password/)
    expect(forgetModel(net(), true)).toMatchObject({ title: 'forget all these names?', done: T.forgot })
    const left = forgetModel(net({ account: null }), 'left'); expect(left).toMatchObject({ yes: 'delete', done: T.deleted }); expect(left.lines.join(' ')).not.toMatch(/signs out|show the password|names/)
  })
})

describe('the mark', () => {
  it('one state for all networks together', () => {
    const shelf = net({}, SHELF); const quiet = net(); const gives = net({ shares: true })
    expect(netMarkOf([])).toBe(null); expect(netMarkOf([shelf])).toBe(null); expect(netMarkOf([net({ on: false, state: 'off' })])).toBe(null)
    expect(netMarkOf([shelf, quiet])).toMatchObject({ word: 'not sharing', is: '', lines: ['Example: nothing of yours is shared.'] })
    expect(netMarkOf([quiet, gives, shelf])).toMatchObject({ word: 'sharing', is: 'on' }); expect(netMarkOf([gives]).lines[0]).toMatch(/can see what you share/)
    expect(netMarkOf([net({ shares: true, state: 'stopped' })], { gate: gate() })).toMatchObject({ word: 'sharing stopped', is: 'stopped', text: `${whyWords(gate())} Nobody can see or fetch what you share.` })
    expect(netMarkOf([net({ shares: true, state: 'connecting' })])).toMatchObject({ word: 'not sharing', lines: ['Example: sharing waits until you are connected there.'] })
    expect(netMarkOf([gives], { alive: false })).toMatchObject({ word: 'not known', lines: [] })
    expect(netMarkOf([{ ...gives, facts: null, only: 'share' }])).toMatchObject({ word: 'sharing' }) // no plugin here names it: still said
  })
})

describe('with the bridge\u2019s own answers', () => {
  const look = b => netsOf([plugin('a', NAMES)], { drivers: [EXAMPLE], states: readNets(b.net()) })[0]
  it('from not signed in to a name that is kept, shown and forgotten', async () => {
    const b = createNetworkBridge({ drivers: [EXAMPLE] })
    await b.networks.forget('example'); expect(row(look(b)).words).toBe(T.notSignedIn)
    const { user } = await b.networks.name('example')
    await b.networks.account('example', loginBody('kept', { user }, EXAMPLE).body)
    expect(outcomeOf(look(b), look(b).now.since, AT)).toMatchObject({ is: 'ready', text: `Signed in as ${user}.` })
    expect((await b.networks.show('example')).pass).toBeTruthy(); expect(JSON.stringify(row(look(b)))).not.toMatch(/made-by/)
    await b.networks.off('example'); expect(ids(row(look(b)))).toEqual(['on', 'account']); await b.networks.on('example'); expect(row(look(b)).state).toBe('works')
  })
  it('each kind of login fits the route, and another device is refused', async () => {
    const b = createNetworkBridge({ drivers: [EXAMPLE] })
    for (const k of ['kept', 'fresh', 'own']) await b.networks.account('example', loginBody(k, { user: 'example-name', pass: 'a word' }, EXAMPLE).body)
    b.accept = ['refused', { why: 'wrong-password', whyUser: 'example-name' }]
    await b.networks.account('example', loginBody('own', { user: 'example-name', pass: 'a word' }, EXAMPLE).body); expect(row(look(b)).words).toMatch(/did not take example-name/)
    b.own = false
    const err = await b.networks.show('example').catch(e => e); expect(netError(err, look(b), { what: 'show' }).text).toBe(T.elsewhere)
  })
})

describe('where a password goes in app.js', () => {
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
  const part = (from, to) => app.slice(app.indexOf(from), app.indexOf(to))
  const signIn = part('function netSignIn', '/** The account that is there: its name')
  const account = part('function netAccount', "$('#net-mark').onclick")
  it('out of its field as it is sent and when the screen closes, and into nothing else', () => {
    expect(signIn).toMatch(/pass\.value = ''; wait\(true\)/); expect(signIn).toMatch(/closed: \(\) => \{ open = false; pass\.value = '' \}/); expect(signIn).toMatch(/if \(kind !== 'own'\) pass\.value = ''/)
    expect(signIn.match(/pass\.value(?! = '')/g)).toHaveLength(1) // read once, for the request
    expect(signIn + account).not.toMatch(/localStorage|sessionStorage|setPref|console\.|clipboard|copyText|<form|h\('form'/)
  })
  it('one that is shown goes by itself, with the screen, and with the tab', () => {
    expect(account).toMatch(/setTimeout\(hide, 30000\)/); expect(account).toMatch(/closed: \(\) => \{ open = false; hide\(\)/); expect(account).toMatch(/if \(document\.hidden\) hide\(\)/); expect(account).toMatch(/if \(!open \|\| document\.hidden\) return/)
  })
})
