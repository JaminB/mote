import { describe, it, expect } from 'vitest'
import { El } from './fakedom.js'
import { createNetPerson, createNetWriters, personWords, PERSON_TEXT as T } from '../js/netperson.js'
import { netPersonView, netWritersView } from '../js/netperson-view.js'

const hostile = '<img src=x onerror=alert(1)> http://example.org/'
const no = (status, word) => Object.assign(new Error(word), { status })
const who = { net: 'example', at: 'np_' + 'a'.repeat(22), name: 'one-person', profile: true }

function make (answers = {}) {
  const calls = []
  let changes = 0; let hid = 0
  const say = (k, or) => async (...a) => { calls.push([k, ...a]); const v = answers[k] ?? or; if (v instanceof Error) throw v; return typeof v === 'function' ? v(...a) : v }
  const p = createNetPerson({
    bridge: { messages: say('messages', { messages: [] }), about: say('about', { about: 'My records.', cut: false }), hide: say('hide', null) },
    changed: () => { changes++ },
    when: at => 'day ' + at,
    hid: () => { hid++ }
  })
  return { p, calls, changes: () => changes, hid: () => hid }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('what a person wrote', () => {
  it('asks only at the press: what they sent, and about them where the network can', async () => {
    const x = make({ messages: { messages: [{ text: 'share too', at: 7, cut: true }, { text: 5 }] } })
    expect(x.p.model()).toBeNull()
    expect(x.calls).toEqual([])
    x.p.open(who)
    expect(x.p.model().about).toMatchObject({ busy: true })
    await settle()
    expect(x.calls.map(c => c[0])).toEqual(['about', 'messages'])
    expect(x.p.model()).toEqual({ name: 'one-person', hidden: false, problem: null, about: { busy: false, problem: null, text: 'My records.', cut: false }, messages: [{ text: 'share too', cut: true, when: 'day 7' }] })
    const y = make()
    y.p.open({ ...who, profile: false }); await settle()
    expect(y.calls.map(c => c[0])).toEqual(['messages'])
    expect(y.p.model().about).toBeNull()
  })
  it('says why there are no words, and asks again at a press', async () => {
    let fail = true
    const x = make({ about: () => { if (fail) throw no(504, 'no-answer'); return { about: 'here now' } } })
    x.p.open(who); await settle()
    expect(x.p.model().about.problem).toBe('They are not there now.')
    fail = false
    await x.p.again()
    expect(x.p.model().about.text).toBe('here now')
    const y = make({ messages: no(undefined, 'x') })
    y.p.open(who); await settle()
    expect(y.p.model().problem).toBe('The bridge did not answer.')
    for (const [err, words] of [[no(503, 'busy'), 'Somebody else is still being asked.'], [no(404, 'unknown'), 'This is no longer known. Search again.'], [no(429, 'limit'), 'That was pressed too often. Try again in a moment.'], [no(409, 'stopped'), 'Mote is not signed in there right now.'], [no(502, 'else'), 'They did not answer.']]) expect(personWords(err)).toBe(words)
  })
  it('stays hidden when an earlier read answers late', async () => {
    let answer
    const x = make({ messages: () => new Promise(resolve => { answer = resolve }) })
    x.p.open(who); await settle()
    await x.p.hide()
    answer({ messages: [{ text: 'a', at: 1 }], hidden: false }); await settle()
    expect(x.p.model()).toMatchObject({ hidden: true, messages: [] })
  })
  it('hides a person, and says so when it could not', async () => {
    const x = make({ hide: no(500, 'x'), messages: { messages: [{ text: 'a', at: 1 }] } })
    x.p.open(who); await settle()
    await x.p.hide()
    expect(x.p.model()).toMatchObject({ hidden: false, problem: T.unhidden })
    expect(x.hid()).toBe(0)
    const y = make({ messages: { messages: [{ text: 'a', at: 1 }] } })
    y.p.open(who); await settle()
    await y.p.hide()
    expect(y.p.model()).toMatchObject({ hidden: true, about: null, messages: [] })
    expect(y.calls.at(-1)).toEqual(['hide', 'example', who.at])
    expect(y.hid()).toBe(1)
    await y.p.hide(); await y.p.again()
    expect(y.calls.filter(c => c[0] === 'hide')).toHaveLength(1)
  })
  it('drops what comes after it was closed or another was opened', async () => {
    let free
    const x = make({ about: () => new Promise(resolve => { free = resolve }) })
    x.p.open(who)
    x.p.close()
    free({ about: 'late' }); await settle()
    expect(x.p.model()).toBeNull()
  })
})

const h = (tag, props, ...kids) => {
  const el = new El(tag, {}, [])
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'data') el.dataset = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...kids.flat(Infinity))
  return el
}

describe('its drawing', () => {
  const pressed = []
  const view = netPersonView(h, { again: () => pressed.push('again'), hide: () => pressed.push('hide'), close: () => pressed.push('close') })
  const draw = m => new El('div', {}, view({ name: 'one-person', hidden: false, problem: null, about: null, messages: [], ...m }))
  it('puts a stranger’s words in as text, and makes nothing of them', () => {
    const el = draw({ name: hostile, about: { text: hostile, cut: true }, messages: [{ text: hostile, when: 'day 1', cut: false }] })
    const said = el.all().filter(e => e.getAttribute('class') === 'nsaid')
    expect(said.map(e => e.textContent)).toEqual([hostile, hostile])
    expect(said.every(e => e.getAttribute('dir') === 'auto')).toBe(true)
    expect(el.all().some(e => ['A', 'IMG', 'IFRAME', 'INPUT', 'TEXTAREA'].includes(e.tagName))).toBe(false)
    expect(el.textContent).toContain(T.more)
    expect(el.textContent).toContain(T.answer)
  })
  it('shows what there is and no more, with its presses', () => {
    const bare = draw({})
    expect(bare.textContent).not.toContain(T.sent)
    expect(bare.textContent).not.toContain(T.about)
    expect(draw({ about: { busy: true } }).textContent).toContain(T.asking)
    expect(draw({ about: { text: '' } }).textContent).toContain(T.nothing)
    const el = draw({ about: { problem: 'no' } })
    for (const b of el.all().filter(e => e.tagName === 'BUTTON')) b.dispatch('click', { detail: 1 })
    expect(pressed).toEqual(['again', 'close', 'hide'])
    const gone = draw({ hidden: true })
    expect(gone.textContent).toContain(T.hidden)
    expect(gone.all().filter(e => e.tagName === 'BUTTON')).toHaveLength(1)
    expect(draw({ problem: 'x' }).all().some(e => e.getAttribute('role') === 'alert')).toBe(true)
  })
})

describe('who wrote, in the network’s row', () => {
  const one = { at: 'np_1', name: 'one-person' }
  function make (answer) {
    const asked = []
    let changes = 0
    const w = createNetWriters({ wrote: async id => { asked.push(id); const v = answer(); if (v instanceof Error) throw v; return v }, changed: () => { changes++ } })
    return { w, asked, changes: () => changes }
  }
  it('asks only when something was written, and again when that number is another', async () => {
    const x = make(() => ({ from: [one, { at: 'np_2' }, { name: 'nobody' }] }))
    x.w.heard('example')
    x.w.heard('example', 0)
    expect(x.asked).toEqual([])
    expect(x.w.of('example')).toBeNull()
    x.w.heard('example', 3)
    x.w.heard('example', 3)
    await settle()
    expect(x.asked).toEqual(['example'])
    expect(x.w.of('example')).toEqual({ from: [one], open: false })
    x.w.heard('example', 4); await settle()
    expect(x.asked).toHaveLength(2)
    x.w.heard('example', 0)
    expect(x.w.of('example')).toBeNull()
  })
  it('opens and shuts the names, asking anew as they open', async () => {
    let from = [one]
    const x = make(() => ({ from }))
    x.w.toggle('example')
    x.w.heard('example', 1); await settle()
    x.w.toggle('example'); await settle()
    expect(x.w.of('example').open).toBe(true)
    expect(x.asked).toHaveLength(2)
    x.w.toggle('example')
    expect(x.w.of('example').open).toBe(false)
    expect(x.asked).toHaveLength(2)
    // the last one was hidden: no line
    from = []
    x.w.reread(); await settle()
    expect(x.w.of('example')).toBeNull()
    x.w.reset()
    x.w.reread()
    expect(x.asked).toHaveLength(3)
  })
  it('takes the latest answer alone, whichever comes first', async () => {
    const waiting = []
    const w = createNetWriters({ wrote: () => new Promise(resolve => waiting.push(resolve)), changed: () => {} })
    w.heard('example', 1)
    w.heard('example', 2)
    waiting[1]({ from: [one] })
    waiting[0]({ from: [] })
    await settle()
    expect(w.of('example').from).toEqual([one])
  })
  it('tries again after an answer that did not come', async () => {
    let fail = true
    const x = make(() => fail ? new Error('x') : {})
    x.w.heard('example', 2); await settle()
    fail = false
    x.w.heard('example', 2); await settle()
    expect(x.asked).toHaveLength(2)
    expect(x.w.of('example')).toBeNull()
  })
  it('draws one line, and under it the names as text', () => {
    const got = []
    const on = { toggle: () => got.push('toggle'), pick: w => got.push(w) }
    const press = el => { for (const b of el.all().filter(e => e.tagName === 'BUTTON')) b.dispatch('click', { detail: 1 }) }
    const shut = netWritersView(h, 'example', { from: [one], open: false }, on)
    expect(shut.textContent).toContain('1 person wrote to you')
    expect(shut.all().some(e => e.tagName === 'LI')).toBe(false)
    press(shut)
    const two = netWritersView(h, 'example', { from: [one, { at: 'np_2', name: hostile }], open: true }, on)
    expect(two.textContent).toContain('2 people wrote to you')
    expect(two.all().some(e => e.tagName === 'IMG' || e.tagName === 'A')).toBe(false)
    press(two)
    expect(got).toEqual(['toggle', 'toggle', one, { at: 'np_2', name: hostile }])
  })
})
