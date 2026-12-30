// The sign-in sheet of app.js, taken out of its source and pressed: every button here is the real one, over a stand-in for the bridge.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { h as make, doc } from './fakedom.js'
import { NETSET_TEXT as T, netsOf, netRow, readNets, signInModel, beginWith, olderOf, loginBody, outcomeOf, netError, sumWords } from '../js/netsettings.js'
import { EXAMPLE, SHELF } from './network-facts.js'
import { createNetworkBridge } from './network-bridge.js'
import { othersSee } from '../js/gate.js'
import { wayLine } from '../js/netlink-view.js'

const APP = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
const SOURCE = APP.slice(APP.indexOf('function netSignIn (id)'), APP.indexOf('\n}\n', APP.indexOf('function netSignIn (id)')) + 2)
const PLUGIN = [{ id: 'p', state: 'idle', rec: { id: 'p', enabled: true, manifest: { networks: [{ id: 'example', name: 'E', about: 'x', use: ['search'] }, { id: 'shelf', name: 'S', about: 'x', use: ['browse'] }] } } }]
// what a browser's element has and the small one of the tests does not
function h (tag, props, ...kids) {
  const el = make(tag, props, ...kids)
  el.classList = { toggle: () => {} }; el.scrollIntoView = () => {}; el.removeAttribute = k => { delete el.attrs[k] }
  return el
}
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

function sheet ({ id = 'example', before = null, get = null, on = null, older = new Map(), example = EXAMPLE } = {}) {
  const b = on || createNetworkBridge()
  if (!on) b.accounts.clear()
  if (before) b.accounts.set('example', before)
  if (!on) { b.turn('example', before ? 'ready' : 'off'); b.turn('shelf', 'off'); b.accept = 'connecting' }
  let states = readNets(b.net()); let now = null; let page = null
  const list = () => netsOf(PLUGIN, { drivers: [example, SHELF], states })
  const deps = {
    h, signInModel, beginWith, olderOf, loginBody, outcomeOf, netError, sumWords,
    othersSee, wayLine, wayGlyph: () => h('span'), gateAct: vi.fn(),
    NETSET_TEXT: T,
    NS: { older },
    engine: { networks: b.networks },
    netNow: x => list().find(n => n.id === x),
    setText: (el, t) => el.replaceChildren(t),
    gateHere: () => ({ way: 'direct', editable: true }),
    netAt: () => ({ own: true, gate: { way: 'direct' }, speaks: ['example', 'shelf'], now: 0 }),
    readNetsNow: async () => { const v = get ? await get(b) : b.net(); if (v) states = readNets(v); return v && states },
    secondClick: () => false,
    netAct: vi.fn(),
    netAccount: vi.fn(),
    toast: vi.fn(),
    netSheetOpen: (_, box, { follow, closed }) => { now = follow; page = doc(box); s.box = box; return () => { if (page) { page = null; s.closed = true; closed() } } }
  }
  const s = { b, deps, box: null, closed: false }
  new Function(...Object.keys(deps), SOURCE + '\nreturn netSignIn')(...Object.values(deps))(id)
  s.text = () => s.box.textContent
  s.puts = () => b.log.filter(x => x.method === 'PUT' && x.path.endsWith('/account')).map(x => x.body)
  s.field = n => s.box.querySelector(`[name=${n}]`)
  s.press = async words => { const el = s.box.querySelectorAll('button').find(x => x.textContent === words); if (!el) throw new Error('no ' + words + ' in ' + s.text()); el.dispatch('click', {}); await tick() }
  // as a browser does it: a choice that is locked takes no press
  s.choose = async kind => { const el = s.box.querySelector(`[value=${kind}]`); if (el.closest('fieldset').disabled) return false; for (const x of s.box.querySelectorAll('[name=net-kind]')) x.checked = x === el; el.dispatch('change', {}); await tick(); return true }
  s.marked = () => s.box.querySelectorAll('[name=net-kind]').find(x => x.checked).attrs.value
  /** The next message of the stream. */
  s.hear = async () => { states = readNets(b.net()); if (page) now(deps.netNow(id)); await tick() }
  return s
}
const own = async (s, user = 'example-typed') => { await s.choose('own'); s.field('net-user').value = user; s.field('net-pass').value = 'hidden-word' }

describe('the sign-in sheet, pressed', () => {
  it('has one kind where Mote makes the name: your own account, nothing shared until the tick says so', async () => {
    const s = sheet({ example: { ...EXAMPLE, makesName: true } }); await tick()
    expect(s.box.querySelector('[name=net-kind]')).toBeFalsy()
    s.field('net-user').value = 'mine'; s.field('net-pass').value = 'word'
    await s.press(T.signInNot)
    expect(s.puts()).toEqual([{ kind: 'own', share: false, user: 'mine', pass: '' }]) // the word is wiped once sent
  })
  it('says who reads the password as soon as it goes through the owner’s proxy', async () => {
    const reads = 'Whoever runs your proxy can read the password.'
    const s = sheet(); await tick(); expect(s.text()).not.toContain(reads)
    const net = s.b.net
    s.b.net = () => { const v = net(); return { networks: v.networks.map(n => ({ ...n, via: 'proxy' })) } }
    await s.hear(); expect(s.text()).toContain(reads)
    s.b.net = net; await s.hear(); expect(s.text()).not.toContain(reads)
  })
  it('while it is asked no other kind can be marked, and what is marked is what the next press sends', async () => {
    const s = sheet(); await tick()
    await s.choose('fresh'); await s.press(T.signInShare)
    expect(await s.choose('own')).toBe(false); expect(s.marked()).toBe('fresh')
    s.b.turn('example', 'refused', { why: 'no-name' }); await s.hear()
    expect(s.text()).toMatch(/found no new name/); expect(s.marked()).toBe('fresh')
    await own(s); expect(s.field('net-pass').closest('label').hidden).toBe(false); await s.press(T.signInShare)
    expect(s.puts().map(p => [p.kind, p.user])).toEqual([['fresh', undefined], ['own', 'example-typed']])
  })
  it('for every kind that waits', async () => {
    for (const kind of ['kept', 'fresh', 'own']) {
      const s = sheet(); await tick(); if (kind === 'own') await own(s); else await s.choose(kind)
      await s.press(T.signInShare)
      for (const other of ['kept', 'fresh', 'own']) expect(await s.choose(other)).toBe(false)
      await s.press(T.signInShare) // a second press sends nothing
      expect(s.marked()).toBe(kind); expect(s.puts().map(p => p.kind)).toEqual([kind]); expect(s.field('net-pass').value).toBe('')
    }
  })
  it('cancel ends the waiting, stops the bridge too, says what may have happened, and gives the choices back', async () => {
    const s = sheet(); await tick(); await s.choose('fresh'); await s.press(T.signInShare); await s.press(T.cancel)
    expect(s.b.states.get('example')).toBe('off'); expect(s.text()).toContain(T.cancelled('Example')); expect(s.closed).toBe(false)
    await s.hear(); expect(s.text()).toContain(T.cancelled('Example')) // what comes later changes nothing of it
    await own(s); await s.press(T.signInShare); expect(s.puts().map(p => p.kind)).toEqual(['fresh', 'own'])
  })
  it('cancel while the bridge has not even answered: the "off" goes after the login, and its answer says nothing more', async () => {
    const s = sheet(); await tick(); await s.choose('fresh')
    const real = s.b.networks.account; let go; s.b.networks.account = async (...a) => { await new Promise(resolve => { go = resolve }); return real(...a) }
    await s.press(T.signInShare); await s.press(T.cancel); expect(s.text()).toContain(T.cancelling); expect(await s.choose('own')).toBe(false)
    go(); await tick()
    expect(s.b.states.get('example')).toBe('off'); expect(s.text()).toContain(T.cancelled('Example')); expect(s.text()).not.toContain(T.asking)
  })
  it('cancel that the bridge did not hear says so', async () => {
    const s = sheet(); await tick(); await s.choose('fresh'); await s.press(T.signInShare); s.b.fail = { status: 500 }; await s.press(T.cancel)
    expect(s.text()).toContain(T.notCancelled('Example')); expect(await s.choose('own')).toBe(true)
  })
  it('cancel after the bridge refused the login: nothing was sent, so nothing is turned off', async () => {
    const s = sheet({ before: { kind: 'own', user: 'old-name', pass: 'x' } }); await tick(); await s.choose('fresh')
    let no; s.b.networks.account = () => new Promise((resolve, reject) => { no = () => reject(Object.assign(new Error('too-many-waiting'), { status: 409 })) })
    await s.press(T.signInShare); await s.press(T.cancel); no(); await tick()
    expect(s.b.states.get('example')).toBe('ready'); expect(s.b.accounts.get('example').user).toBe('old-name'); expect(s.b.log.some(x => x.body?.on === false)).toBe(false)
    expect(s.text()).toContain(T.notSent('Example')); expect(await s.choose('own')).toBe(true)
    // no answer at all is another matter: it may have been sent
    await s.choose('fresh'); s.b.networks.account = () => new Promise((resolve, reject) => { no = () => reject(new Error('gone')) })
    await s.press(T.signInShare); await s.press(T.cancel); no(); await tick(); expect(s.b.states.get('example')).toBe('off')
  })
  it('cancel names the account that is signed out by it, and that one is offered next, not the called-off name', async () => {
    for (const before of [{ kind: 'own', user: 'old-name', pass: 'x' }, { kind: 'kept', user: 'old-name', pass: 'x' }]) {
      const older = new Map(); const s = sheet({ before, older }); await tick()
      await s.choose('kept'); s.field('net-user').value = 'new-name'; await s.press(T.signInShare); await s.press(T.cancel)
      expect(s.text()).toContain(T.cancelled('Example', 'old-name')); expect(s.text()).toMatch(/The account before, old-name, is signed out/)
      const [now] = readNets(s.b.net()); expect(now).toMatchObject({ state: 'off', account: { user: 'new-name', waits: true } })
      const row = netRow(netsOf(PLUGIN, { drivers: [EXAMPLE, SHELF], states: [now] }).find(n => n.id === 'example'), { own: true, speaks: ['example'] })
      expect(row.acts.map(a => a.id)).toEqual(['signin', 'account']) // the sheet, never "on", which would try the called-off name
      const next = sheet({ on: s.b, older }); await tick(); expect(next.marked()).toBe(before.kind); expect(next.field('net-user').value).toBe('old-name')
      if (before.kind === 'kept') { await next.press(T.signInShare); expect(next.puts().at(-1)).toMatchObject({ kind: 'kept', user: 'old-name', make: true }) }
    }
  })
  it('a called-off login of another kind leaves the account before in its place', async () => {
    const older = new Map(); const s = sheet({ before: { kind: 'kept', user: 'old-name', pass: 'x' }, older }); await tick(); await own(s); await s.press(T.signInShare); await s.press(T.cancel)
    expect(s.text()).toContain('old-name'); expect(older.size).toBe(0); expect(s.b.accounts.get('example').user).toBe('old-name')
  })
  it('a long name of one\'s own is compared whole', async () => {
    const s = sheet(); await tick(); const user = 'n'.repeat(180)
    expect(readNets({ networks: [{ id: 'example', on: true, state: 'ready', since: 5, account: { kind: 'own', user } }] })[0].account.user).toBe(user)
    const n = { ...s.deps.netNow('example'), now: readNets({ networks: [{ id: 'example', on: true, state: 'ready', since: 5, account: { kind: 'own', user } }] })[0] }
    expect(outcomeOf(n, 5, s.deps.netAt(), { kind: 'own', user }).is).toBe('ready'); expect(outcomeOf(n, 5, s.deps.netAt(), { kind: 'own', user: user + 'x' }).is).toBe('other')
  })
  it('is not done by the account before, when the bridge did not answer the first question after it', async () => {
    let silent = false
    const s = sheet({ before: { kind: 'own', user: 'old-name', pass: 'x' }, get: b => silent ? null : b.net() }); await tick()
    await s.choose('kept'); s.field('net-user').value = 'new-name'; silent = true; await s.press(T.signInShare)
    expect(s.text()).not.toMatch(/Signed in as|made a password/); expect(s.text()).toContain(T.asking)
    silent = false; await s.hear(); s.b.turn('example', 'ready'); await s.hear()
    expect(s.text()).toMatch(/Signed in as new-name\./); expect(s.text()).toContain(T.made)
  })
  it('is not done by a login from elsewhere: it closes, and the row speaks', async () => {
    const s = sheet(); await tick(); s.field('net-user').value = 'new-name'; await s.press(T.signInShare)
    s.b.accounts.set('example', { kind: 'own', user: 'typed-elsewhere', pass: 'x' }); s.b.turn('example', 'ready'); await s.hear()
    expect(s.closed).toBe(true); expect(s.text()).not.toMatch(/typed-elsewhere|made a password/); expect(s.deps.toast).not.toHaveBeenCalled()
  })
  it('the tick for sharing is locked with the choices, and what is ticked is what is sent', async () => {
    const s = sheet(); await tick(); await s.choose('fresh'); const give = s.box.querySelector('#net-share')
    give.checked = false; give.dispatch('change', {}); await s.press(T.signInNot); expect(give.disabled).toBe(true)
    await s.press(T.cancel); expect(give.disabled).toBe(false)
    give.checked = true; give.dispatch('change', {}); await s.press(T.signInShare); expect(s.puts().map(p => p.share)).toEqual([false, true])
  })
  it('a network without an account: asked, called off, turned on', async () => {
    const s = sheet({ id: 'shelf' }); await s.press(T.turnOn); await tick()
    expect(s.closed).toBe(true); expect(s.b.states.get('shelf')).toBe('ready')
    const again = sheet({ id: 'shelf' }); const real = again.b.networks.on; again.b.networks.on = async (...a) => { await real(...a); again.b.turn('shelf', 'connecting') }
    await again.press(T.turnOn); await again.press(T.cancel); expect(again.b.states.get('shelf')).toBe('off'); expect(again.text()).toContain(T.cancelledOn('Shelf'))
  })
  it('Enter sends, but not the one that ends a word being composed', async () => {
    const s = sheet(); await tick(); await own(s)
    const enter = more => s.box.dispatch('keydown', { key: 'Enter', target: { matches: () => true }, preventDefault: () => {}, ...more })
    enter({ isComposing: true }); await tick(); expect(s.puts()).toHaveLength(0)
    enter({}); await tick(); expect(s.puts()).toHaveLength(1)
  })
})
