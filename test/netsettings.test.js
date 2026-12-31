import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { NETSET_TEXT as T, readNets, netsOf, netRow, dueWords, stoppedWords, signInModel, sumWords, kindsOf, firstKind, loginBody, outcomeOf, netError, accountModel, forgetModel, netMarkOf, readSeen } from '../js/netsettings.js'
import { SENTENCES, saidAt, sentencesAt } from '../js/networks.js'
import { GATE_TEXT, whyWords } from '../js/gate.js'
import { EXAMPLE, SHELF } from './network-facts.js'
import { createNetworkBridge } from './network-bridge.js'

const NOW = 5000
const now = more => ({ id: 'example', on: true, state: 'ready', why: null, whyUser: null, since: 10, retryAt: null, account: { kind: 'kept', user: 'example-owner' }, saved: true, leftSaved: true, share: { on: false, why: null, songs: 0 }, shares: false, ...more })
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
    expect(n).toEqual({ id: 'example', on: true, state: 'refused', why: 'wrong-password', whyUser: 'a b', since: 3, retryAt: 9, account: { kind: 'own', user: 'x', waits: true }, saved: false, leftSaved: true, share: { on: true, why: null, songs: 0 }, shares: true })
  })
  it('and what makes no sense is left out', () => {
    for (const v of [null, {}, { networks: 1 }]) expect(readNets(v)).toBe(null)
    expect([0, 7, 'x'].map(wrote => readNets({ networks: [{ id: 'example', on: true, wrote }] })[0].wrote)).toEqual([undefined, 7, undefined])
    expect(readNets({ networks: [null, { id: 'NOT', on: true }, { id: 'example', on: 'yes' }] })).toEqual([])
    expect(readNets({ networks: [{ id: 'example', on: false, state: 'new-word', why: '<b>', since: -1, account: { kind: 'other', user: 4 }, share: { on: true } }] })[0])
      .toMatchObject({ state: 'unavailable', why: null, since: null, account: { kind: null, user: null }, saved: true, shares: false })
  })
  it('a network appears with a plugin that is on, or with what the bridge keeps of it', () => {
    const states = readNets({ networks: [{ id: 'example', on: true, state: 'ready' }, { id: 'shelf', on: true, state: 'ready' }] })
    expect(netsOf([], { drivers: [EXAMPLE, SHELF], states })).toMatchObject([{ id: 'example', plugins: [] }, { id: 'shelf', plugins: [] }]) // on there
    const off = readNets({ networks: [{ id: 'example', on: false, state: 'off', account: null }] })
    expect(netsOf([], { drivers: [EXAMPLE], states: off })).toEqual([])
    expect(netsOf([plugin('a', NAMES, false)], { drivers: [EXAMPLE], states: off })).toEqual([])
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
    expect(row(net())).toMatchObject({ state: 'works', words: 'Signed in as example-owner. Nothing of yours is shared.', acts: [{ id: 'off', label: 'sign out' }, { id: 'share' }, { id: 'account' }] })
    expect(row(net({ account: { kind: 'fresh', user: 'example-day' } })).words).toMatch(/^Signed in as example-day, a new name since the bridge started\./)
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
    expect(stoppedWords({ way: 'proxy' })).toBe(T.foundProxy); for (const way of ['vpn', 'direct']) expect(stoppedWords({ way })).toBe(T.nothingSent); expect(stoppedWords(null)).toBe(T.nothingSent)
    expect(ids(row(net({ state: 'stopped' }), { gate: null }))).toEqual(['off', 'account'])
  })
  it('refused: each reason has its words, and a way on', () => {
    const no = (why, more = {}, f = EXAMPLE) => row(net({ state: 'refused', why, whyUser: 'example-new', ...more }, f))
    expect(no('wrong-password').words).toBe('Example did not take example-new with this password, and does not say which of the two is wrong. If the name is new, somebody else has it. The account before, example-owner, is still kept.')
    expect(no('wrong-password', {}, { ...EXAMPLE, oneAnswer: false, firstSignInMakesAccount: false }).words).toMatch(/^Example did not take the password for example-new\. The account before/)
    expect(no('bad-name').words).toMatch(/A name there has 1 to 30 plain letters/)
    expect(no('elsewhere').words).toMatch(/one place at a time/); expect(no('elsewhere', {}, { ...EXAMPLE, onePlace: false }).words).toMatch(/from another program/)
    expect(no('silent').words).toMatch(/said nothing/); expect(no('home').words).toMatch(/in your own home.*through a VPN or a proxy/); expect(no('no-name').words).toMatch(/does not go on by itself/); expect(no('newer').words).toMatch(/does not know/)
    const many = no('too-many-names', { retryAt: NOW + 3000 }); expect(many.words).toMatch(/goes on by itself in 50 minutes/); expect(ids(many)).toEqual(['signin', 'off', 'account'])
    for (const why of ['wrong-password', 'bad-name', 'elsewhere', 'silent', 'home', 'no-name', 'newer']) expect(ids(no(why))).toEqual(['again', 'signin', 'off', 'account'])
    expect(ids(no('wrong-password', { account: null }))).toEqual(['signin', 'off']) // nothing to try again with
    expect(ids(row(net({ state: 'refused', why: 'silent' }, SHELF)))).toEqual(['again', 'off']) // without an account there is one all the same
    expect(no('wrong-password', { whyUser: '\u05d0\u05d1' }).words).toContain('\u2068\u05d0\u05d1\u2069') // a name from right to left turns nothing around it
  })
  it('how sharing stands, with a switch of its own', () => {
    const is = (share, more = {}, at) => row(net({ share: { songs: 0, why: null, ...share }, ...more }), at)
    expect(is({ on: true, songs: 1 })).toMatchObject({ state: 'works', words: 'Signed in as example-owner. Sharing 1 song.' }); expect(ids(is({ on: true }))).toEqual(['off', 'unshare', 'account'])
    expect(is({ on: true, why: 'unnamed' }).words).toMatch(T.unnamed); expect(is({ on: true, why: 'left-unread' }).words).toMatch(T.leftUnread); expect(is({ on: true, why: 'newer' }).words).toMatch(/does not know/)
    const lost = is({ on: true, why: 'left-unreadable' }); expect(lost).toMatchObject({ state: 'missing' }); expect(ids(lost)).toEqual(['looked', 'off', 'unshare', 'account'])
    // another device may share less, never more
    expect(ids(is({ on: true, why: 'left-unreadable' }, {}, { own: false }))).toEqual(['off', 'unshare']); expect(ids(is({ on: false }, {}, { own: false }))).toEqual(['off'])
    expect(ids(is({ on: true }, { state: 'stopped' }))).toEqual(['gate', 'off', 'unshare', 'account']); expect(ids(is({ on: false }, { state: 'stopped' }))).toEqual(['gate', 'off', 'account'])
    expect(row(net({}, { ...EXAMPLE, can: ['search'], shares: [] })).words).toBe('Signed in as example-owner.')
  })
  it('what was left out of sharing and is not on the disk is another matter than the login', () => {
    const is = more => row(net({ leftSaved: false, ...more }))
    expect(is({}).words).toContain(T.leftNotSaved); expect(is({}).words).not.toContain(T.notSavedOn)
    const off = is({ on: false, state: 'off' }); expect(off.words).toContain(T.leftNotSaved); expect(off.words).not.toContain(T.notSavedOff)
    const out = is({ on: false, state: 'off', account: null }); expect(out).toMatchObject({ state: 'off' }); expect(out.words).toContain(T.leftNotSaved); expect(out.words).not.toContain(T.leftBehind); expect(ids(out)).toEqual(['signin'])
    const both = is({ saved: false }).words; expect(both).toContain(T.notSavedOn); expect(both).toContain(T.leftNotSaved)
    expect(readNets({ networks: [{ id: 'example', on: true, state: 'ready', share: { on: true, saved: true, leftSaved: false } }] })[0]).toMatchObject({ saved: true, leftSaved: false })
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
  const said = m => [...m.lead, ...m.near, m.nothing, ...(m.more?.lines || []), ...(m.share ? [...m.share.lines, m.share.right, ...m.share.more.lines] : []), ...m.kinds.flatMap(k => [k.text, ...k.notes, ...k.more])]
  it('three kinds, with what each means', () => {
    const m = signInModel(net())
    expect(m.kinds.map(k => k.id)).toEqual(['kept', 'fresh', 'own']); expect(m.press).toBe('sign in and share')
    expect(m.kinds[1]).toMatchObject({ notes: [], more: [T.freshSays, T.freshAddress, T.freshLine] })
    expect(m.kinds[2].notes.join(' ')).toMatch(/unencrypted/); expect(m.kinds[2].text).toBe('If this name is new, it is made now.')
    expect(kindsOf({ ...EXAMPLE, newEachStart: false })).toEqual(['kept', 'own']); expect(kindsOf({ ...EXAMPLE, firstSignInMakesAccount: false })).toEqual(['own']); expect(kindsOf({ ...EXAMPLE, nameForm: null })).toEqual(['kept', 'own'])
    expect(firstKind(net())).toBe('kept'); expect(firstKind(net({ account: { kind: 'own', user: 'x' } }))).toBe('own'); expect(firstKind({ ...net(), now: null })).toBe('kept')
  })
  it('is short: what must be known before the press is in sight, in few lines, and the rest is under two folds', () => {
    const m = signInModel(net({ account: null }))
    for (const k of m.kinds) {
      const inSight = [...m.lead, ...k.notes, ...m.share.lines, m.share.right, ...m.near]
      expect(inSight.length).toBeLessThanOrEqual(6); expect(inSight).toEqual(expect.arrayContaining([T.shareWhat, T.shareRight, 'Whoever carries your connection can read your searches.']))
    }
    expect(m.kinds[0].notes).toEqual(['Everyone there sees this name, so do not use your own.'])
    expect(signInModel(net({}, { ...EXAMPLE, clearData: false })).near).toEqual([]); expect(m.address).toBe(true); expect(signInModel(net({}, { ...EXAMPLE, seen: { operator: [], others: [] } })).address).toBe(false)
    expect(signInModel(net({}, { ...EXAMPLE, madeUpNames: 'against' })).kinds.map(k => k.notes.some(t => /made-up/.test(t)))).toEqual([true, true, false])
  })
  it('says who reads the password when it goes through the owner’s proxy', () => {
    const reads = 'Whoever runs your proxy can read the password.'
    expect(signInModel(net({ via: 'proxy' })).near.at(-1)).toBe(reads)
    for (const n of [net({ via: 'vpn' }), net(), net({ via: 'proxy' }, { ...EXAMPLE, clearLogin: false }), net({ via: 'proxy' }, SHELF)]) expect(said(signInModel(n))).not.toContain(reads)
  })
  it('leaves out no sentence that is true', () => {
    const f = { ...EXAMPLE, more: true, madeUpNames: 'against' }
    const all = said(signInModel(net({}, f)))
    for (const s of saidAt('signin', f).filter(s => s.id !== 'addressSeen')) expect(all, s.id).toContain(s.text) // the address is a line of its own, by the way things go (gate.js othersSee)
    for (const at of ['typed', 'fresh']) for (const t of sentencesAt(at, f)) expect(all).toContain(t)
    expect(all).not.toContain(T.nothingShared); expect(signInModel(net({}, { ...EXAMPLE, can: ['search'], shares: [] }))).toMatchObject({ share: null, nothing: T.nothingShared, press: 'sign in' })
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
  it('sharing: said before the sign-in, on by itself, and as it was left after that', () => {
    const m = signInModel(net({ account: null })).share
    expect(m).toMatchObject({ on: true, label: 'Share my music there' }); expect(m.lines).toEqual(['Anyone on Example can then see the list and fetch the files.', T.shareWhat]); expect(m.more.lines).toEqual([T.shareLater, T.shareUntold, T.shareNever, T.shareApart])
    expect(T.shareWhat).toMatch(/only tried once/); expect(T.shareNever).toMatch(/private torrent/)
    expect(signInModel(net()).share.on).toBe(false); expect(signInModel(net({ share: { on: true } })).share.on).toBe(true)
    for (const k of ['kept', 'fresh', 'own']) { const typed = { user: 'example-name', pass: 'x' }; expect(loginBody(k, typed, EXAMPLE, true).body.share).toBe(true); expect(loginBody(k, typed, EXAMPLE).body.share).toBe(false); expect(loginBody(k, typed, { ...EXAMPLE, can: ['search'] }, true).body.share).toBe(false) }
  })
  it('how much that is', () => {
    const sum = { albums: 1, songs: 2431, bytes: 0, left: 0, why: null }
    expect(sumWords(sum)).toBe('Now that is 1 album, 2,431 songs, 0 B.'); expect(sumWords({ ...sum, albums: 2, songs: 1 })).toMatch(/2 albums, 1 song,/); expect(sumWords({ ...sum, songs: 0 })).toMatch(/Nothing is there/)
    expect(sumWords({ ...sum, why: 'unnamed' })).toBe(T.unnamed); expect(sumWords({ ...sum, why: 'left-unread' })).toBe(T.leftUnread); expect(sumWords({ ...sum, why: 'left-unreadable' })).toBe(T.leftLost)
    for (const v of [null, {}, { ...sum, songs: '5' }, { ...sum, bytes: -1 }]) expect(sumWords(v)).toBe('')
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
    expect(no(409, 'unchecked').text).toMatch(/check your proxy in time. Nothing was sent to Example/)
    expect(no(409, 'stopped').text).toBe(`${whyWords(gate())} Nothing was sent to Example.`)
    expect(no(429, 'limit', { retry: 300 }).text).toMatch(/in 5 minutes/); expect(no(429, 'limit').text).toMatch(/in 60 seconds/)
    expect(no(403, 'not-this-computer').text).toBe(T.elsewhere)
    expect(no(0, '').text).toMatch(/does not know whether/); expect(no(0, '', { what: 'show' }).text).toMatch(/Try again/); expect(netError(null, net()).text).toMatch(/did not answer/)
    expect(no(404, 'no-account', { what: 'show' }).text).toBe('There is no password to show.'); expect(no(409, 'signed-out').text).toBe(T.notSignedIn)
    for (const [status, word] of [[409, 'cache-off'], [409, 'off'], [400, 'user'], [400, 'pass'], [400, 'share'], [404, 'no-driver'], [500, 'no-random']]) expect(no(status, word).text.length).toBeGreaterThan(10)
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
    expect(netMarkOf([quiet, gives, shelf])).toMatchObject({ word: 'sharing', is: 'on', stop: ['example'] }); expect(netMarkOf([gives]).lines[0]).toMatch(/can see what you share/)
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
    expect(outcomeOf(look(b), look(b).now.since, AT)).toMatchObject({ is: 'ready', text: `Signed in as ${user}. Nothing of yours is shared.` })
    expect((await b.networks.show('example')).pass).toBeTruthy(); expect(JSON.stringify(row(look(b)))).not.toMatch(/made-by/)
    await b.networks.off('example'); expect(ids(row(look(b)))).toEqual(['on', 'account']); await b.networks.on('example'); expect(row(look(b)).state).toBe('works')
  })
  it('sharing goes off and on without a new sign-in', async () => {
    const b = createNetworkBridge({ drivers: [EXAMPLE] })
    await b.networks.account('example', loginBody('fresh', {}, EXAMPLE, true).body); expect(row(look(b)).words).toMatch(/Sharing 21 songs/); expect(sumWords(await b.networks.sum('example'))).toMatch(/2 albums, 21 songs/)
    await b.networks.share('example', false); expect(row(look(b)).words).toMatch(/Nothing of yours is shared/); expect(netMarkOf([look(b)]).stop).toEqual([])
    await b.networks.forget('example'); expect(netError(await b.networks.share('example', true).catch(e => e), look(b), { what: 'share' }).text).toBe(T.notSignedIn)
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

describe('the address the network sees', () => {
  const answer = seenAt => ({ networks: [{ id: 'example', on: true, state: 'ready', since: 10, account: { kind: 'kept', user: 'x' }, seenAt }] })
  it('is read where the bridge says it', () => {
    expect(readSeen(answer({ ip: '203.0.113.7', public: true }))).toEqual({ example: { ip: '203.0.113.7', since: 10 } })
    for (const v of [null, undefined, {}, { ip: '<b>' }, { ip: 5 }]) expect(readSeen(answer(v))).toEqual({})
    expect(readSeen(null)).toEqual({})
  })
  it.each([
    ['direct', 'They see 203.0.113.7.'],
    ['vpn', 'They see 203.0.113.7, your VPN’s.'],
    ['proxy', 'They see 203.0.113.7, your proxy’s.']
  ])('stands in the row, going %s', (via, words) => {
    const seen = readSeen(answer({ ip: '203.0.113.7' }))
    expect(row(net({ via }), { seen }).words).toContain(words)
    // not on another device, and not for an older sign-in
    expect(row(net({ via }), { seen, own: false }).words).not.toContain('203.0.113.7')
    expect(row(net({ via, since: 11 }), { seen }).words).not.toContain('203.0.113.7')
  })
})
