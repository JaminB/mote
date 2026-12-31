import { describe, it, expect } from 'vitest'
import { createNetSearch, fetchWords, SEARCH_LIMITS, FIND_TEXT, MEANINGS } from '../js/netsearch.js'
import { statesOf } from '../js/networks.js'
import { createNetworkBridge } from './network-bridge.js'
import { EXAMPLE, SHELF } from './network-facts.js'

// the second test network has no search of its own: here it has one, so that two are asked at once
const BOTH = [EXAMPLE, { ...SHELF, can: ['search', 'browse'], kinds: ['music'] }]
const song = (name, more = {}) => ({ name, size: 1000 + name.length, audio: { bitrate: 1000, duration: 200, rate: 44100, depth: 16 }, ...more })
const sound = ['01 Tide.flac', '02 Lamp.flac', '03 Field.flac']
const person = (who, over = {}) => ({ who, path: ['Ada Wren', 'Paper Lanterns'], free: true, speed: 5, queue: 0, files: sound.map(n => song(n)), ...over })
const SOURCES = { example: [person('one-person'), person('two-person', { free: false, queue: 6 })], shelf: [person('shelf.example.org', { free: null, queue: null })] }
const plugin = (ids = ['example', 'shelf'], enabled = true) => [{ state: 'idle', rec: { id: 'org.example.p', enabled, manifest: { networks: ids.map(id => ({ id, name: id, about: 'x', use: ['search'] })) } } }]

function make ({ sources = SOURCES, drivers = BOTH, plugins = plugin(), facts, batch } = {}) {
  const bridge = createNetworkBridge({ sources, drivers, ...(batch !== undefined && { batch }) })
  const timers = []
  const taken = []; const played = []; const said = []
  let changes = 0
  const find = createNetSearch({
    bridge: bridge.networks,
    facts: facts || (async () => ({ bridge: 'ok', drivers, states: statesOf(bridge.net()) })),
    plugins: () => plugins,
    stopped: () => 'Your proxy is not answering.',
    timers: { setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length }, clearTimeout: t => { if (t) timers[t - 1] = null } },
    changed: () => { changes++ },
    take: item => taken.push(item),
    play: (h, i) => played.push([h, i]),
    say: text => said.push(text)
  })
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 0))
      timers.splice(0, timers.length).forEach(t => t?.f())
    }
  }
  const ready = async (q = 'paper') => { find.model(q); await settle(); find.search(q); await settle(); return find.model(q) }
  return { find, bridge, settle, ready, taken, played, said, timers, changes: () => changes }
}
const posts = b => b.log.filter(x => x.method === 'POST')

describe('the words of a link\'s card', () => {
  it('are searched at once, also where the bridge was not asked yet', async () => {
    const x = make()
    x.find.look(' paper '); await x.settle()
    expect(posts(x.bridge).filter(p => p.path.endsWith('/search')).map(p => p.body.q)).toEqual(['paper', 'paper'])
    x.find.look('lanterns'); await x.settle()
    expect(posts(x.bridge).filter(p => p.path.endsWith('/search')).at(-1).body.q).toBe('lanterns')
  })
  it('are dropped without words or without a plugin, and when the page shows others', async () => {
    const none = make({ plugins: [] }); none.find.look('paper'); const x = make(); x.find.look('  ')
    x.find.look('paper'); x.find.at('other'); await x.settle(); await none.settle()
    expect(posts(none.bridge)).toEqual([]); expect(posts(x.bridge)).toEqual([])
  })
})

describe('when the section shows', () => {
  it('shows nothing without words, a plugin, a network that can be searched or a bridge', async () => {
    const none = make({ plugins: [] })
    expect(none.find.model('paper')).toBeNull()
    expect(make({ plugins: plugin(['example'], false) }).find.model('paper')).toBeNull()
    const a = make()
    expect(a.find.model('')).toBeNull()
    for (const facts of [async () => ({ bridge: 'ok' })]) {
      const x = make({ facts })
      x.find.model('paper'); await x.settle()
      expect(x.find.model('paper')).toBeNull()
    }
    const only = make({ plugins: plugin(['shelf']), drivers: [EXAMPLE, SHELF] })
    only.find.model('paper'); await only.settle()
    expect(only.find.model('paper')).toBeNull()
    expect(none.bridge.log).toEqual([])
  })
  it('asks nothing of a network until the press', async () => {
    const x = make()
    x.find.model('pa'); x.find.model('paper'); await x.settle()
    const m = x.find.model('paper')
    expect(m).toMatchObject({ can: true, searched: false, listening: false, albums: [] })
    x.find.search('   ')
    expect(posts(x.bridge)).toEqual([])
  })
})

describe('a search', () => {
  it('asks every network that is ready, and makes albums of the rows', async () => {
    const x = make()
    const m = await x.ready()
    expect(posts(x.bridge).map(p => [p.path, p.body])).toEqual([['/net/example/search', { q: 'paper', kind: 'audio' }], ['/net/shelf/search', { q: 'paper', kind: 'audio' }]])
    expect(m).toMatchObject({ searched: true, listening: false, head: '2 people and 1 server answered', moreAlbums: 0 })
    expect(m.albums).toHaveLength(1)
    expect(m.albums[0]).toMatchObject({ title: 'Paper Lanterns', sub: 'Ada Wren · 3 songs · 10 min', others: '2 other copies' })
    expect(m.albums[0].line).toBe('full quality · all 3 songs · starts at once · checked on arrival · from a server · Shelf')
    expect(m.foot).toBe(FIND_TEXT.persons + ' ' + FIND_TEXT.checks)
    expect(x.bridge.searches.size).toBe(0)
  })
  it('names no network while there is one, and a song has its own line', async () => {
    const x = make({ plugins: plugin(['example']), sources: { example: [person('one-person', { files: [song('Tide.flac')] })] } })
    const m = await x.ready()
    expect(m.songs[0]).toMatchObject({ title: 'Tide', sub: 'Ada Wren · Paper Lanterns · 3:20', line: 'full quality · can start now · from one-person', others: '' })
    expect(x.find.label('example')).toBe('')
    expect(make().find.label('example')).toBe('')
  })
  it('shows what has arrived while it listens, and stops at a press', async () => {
    const x = make({ batch: 2 })
    x.find.model('paper'); await x.settle()
    x.find.search('paper'); await x.settle()
    let m = x.find.model('paper')
    expect(m).toMatchObject({ listening: true })
    expect(m.head).toContain(FIND_TEXT.listening)
    expect(m.albums.length + m.songs.length).toBeGreaterThan(0)
    x.find.search('paper') // a second press while it listens asks nothing again
    expect(posts(x.bridge)).toHaveLength(2)
    x.find.stop(); await x.settle()
    m = x.find.model('paper')
    expect(m.listening).toBe(false)
    expect(x.find.running()).toBe(false)
    expect(x.bridge.log.filter(l => l.method === 'DELETE')).toHaveLength(2)
  })
  it('says it listens before anything is there, and closes a search stopped before it had begun', async () => {
    const x = make({ batch: 0 })
    x.find.model('paper'); await x.settle()
    x.find.search('paper')
    expect(x.find.model('paper').lines).toEqual([{ word: '', text: FIND_TEXT.asking }])
    x.find.stop()
    x.find.search('paper'); await x.settle() // nothing comes: asked again, after a wait
    expect(x.bridge.log.filter(l => l.method === 'GET' && l.path.startsWith('/net/search')).length).toBeGreaterThan(2)
    x.find.stop(); await x.settle()
    expect(x.bridge.searches.size).toBe(0)
  })
  it('says that nothing was found', async () => {
    const x = make()
    const m = await x.ready('nothing-there')
    expect(m.lines).toEqual([{ word: 'none found', text: 'No network has “nothing-there” now. People come and go.' }])
    expect(m.foot).toBe('')
  })
  it('words changed in the field: the section offers the search again, and the old one ends at the press', async () => {
    const x = make({ batch: 1 })
    await x.ready()
    expect(x.find.model('lamp')).toMatchObject({ searched: false })
    x.find.search('lamp'); await x.settle()
    expect(x.find.model('lamp').searched).toBe(true)
  })
  it('draws a bounded number, and more at a press', async () => {
    const many = Array.from({ length: 50 }, (_, i) => person(`p${i}`, { path: ['Ada Wren', `Record ${i}`] }))
    const x = make({ sources: { example: many, shelf: [] }, batch: 1000 })
    let m = await x.ready('record')
    expect([m.albums.length, m.moreAlbums]).toEqual([SEARCH_LIMITS.albums, 50 - SEARCH_LIMITS.albums])
    x.find.more('albums')
    m = x.find.model('record')
    expect(m.albums.length).toBe(SEARCH_LIMITS.albums + SEARCH_LIMITS.more)
  })
  it('keeps at most 10,000 rows', async () => {
    const many = Array.from({ length: 30 }, (_, i) => person(`p${i}`, { files: Array.from({ length: 400 }, (_, j) => song(`Tide ${j}.flac`)) }))
    const x = make({ sources: { example: many, shelf: [] }, batch: 20000 })
    await x.ready('tide')
    expect(posts(x.bridge)).toHaveLength(2)
    expect(x.bridge.log.filter(l => l.method === 'GET' && l.path.startsWith('/net/search')).length).toBeLessThan(60)
  })
})

describe('the states', () => {
  it.each([
    ['connecting', 'checking…', 'Signing in to Example. Press Enter when that is done.', undefined],
    ['stopped', 'stopped', 'Your proxy is not answering.', true],
    ['signed-out', 'signed out', 'You are not signed in to Example.', true],
    ['refused', 'signed out', 'Example refused the sign-in.', true],
    ['off', 'off', 'Nothing is asked on Example.', true],
    ['unavailable', 'not answering', 'The bridge says nothing of Example.', undefined]
  ])('%s', async (state, word, text, link) => {
    const x = make({ plugins: plugin(['example']) })
    x.find.model('paper'); await x.settle()
    x.find.states([{ id: 'example', on: true, state }])
    const m = x.find.model('paper')
    expect(m.lines).toEqual([{ id: 'example', word, text, ...(link && { link }) }])
    expect(m.can).toBe(false)
    x.find.search('paper')
    expect(posts(x.bridge)).toEqual([])
  })
  it('redraws only when the states differ, and another bridge forgets everything', async () => {
    const x = make()
    x.find.states([])
    await x.ready()
    const n = x.changes()
    x.find.states(statesOf(x.bridge.net())); x.find.states(null)
    expect(x.changes()).toBe(n)
    x.find.reset()
    expect(x.find.model('paper')).toBeNull()
    expect(x.find.page(1, 'paper')).toBeNull()
    x.find.more('albums'); x.find.stop()
  })
  it.each([
    [{ status: 503, error: 'busy' }, 'not answering', 'Example does not answer.']
  ])('a search refused: %o', async (fail, word, text) => {
    const x = make({ plugins: plugin(['example']) })
    x.find.model('paper'); await x.settle()
    x.bridge.fail = fail
    x.find.search('paper'); await x.settle()
    expect(x.find.model('paper').lines).toEqual([{ id: 'example', word, text }])
  })
  it.each([
    [{ status: 429, error: '', retry: 20 }, 'wait a moment', 'Example takes only so many searches a minute. Try again in 20 seconds.'],
    [{ status: 429, error: '' }, 'wait a moment', 'Example takes only so many searches a minute.']
  ])('over the limit twice: %o', async (fail, word, text) => {
    const x = make({ plugins: plugin(['example']) })
    x.find.model('paper'); await x.settle()
    const real = x.bridge.request.bind(x.bridge)
    x.bridge.request = (method, path, body) => { if (method === 'POST' && path.endsWith('/search')) x.bridge.fail = fail; return real(method, path, body) }
    x.find.search('paper'); await x.settle()
    expect(posts(x.bridge)).toHaveLength(2)
    expect(x.find.model('paper').lines).toEqual([{ id: 'example', word, text }])
  })
})

describe('the page of a find', () => {
  it('has the picked copy, its songs and every copy, and another can be picked', async () => {
    const x = make()
    const m = await x.ready()
    const id = m.albums[0].id
    let p = x.find.page(id, 'paper')
    expect(p.picked).toBe('Mote picked a copy from Shelf: full quality, all 3 songs, starts at once, checked on arrival.')
    expect(p.facts).toMatch(/^FLAC, as on a CD · .* · on Shelf · 2 other copies$/)
    expect(p.songs.map(s => [s.no, s.title, s.time])).toEqual([[1, 'Tide', '3:20'], [2, 'Lamp', '3:20'], [3, 'Field', '3:20']])
    expect(p.copies.map(c => [c.who.split(' · ')[0], c.picked])).toEqual([['a server', true], ['one-person', false], ['two-person', false]])
    x.find.use(id, p.copies[2].key)
    p = x.find.page(id, 'paper')
    expect(p.picked).toContain('You picked two-person’s copy: full quality, all 3 songs, 7th in line.')
    expect(x.find.model('paper').albums[0].line).toContain('from two-person')
    x.find.use(99, 'x')
    expect(x.find.page(99, 'paper')).toBeNull()
  })
  it('a song has a page of its own', async () => {
    const x = make({ plugins: plugin(['example']), sources: { example: [person('one-person', { files: [song('Tide.flac', { audio: {} })] })] } })
    const m = await x.ready()
    const p = x.find.page(m.songs[0].id, 'paper')
    expect(p.songs).toEqual([{ no: 1, title: 'Tide', time: '' }])
    expect(p.picked).toBe('Mote picked one-person’s copy: full quality, can start now.')
  })
})

describe('fetching', () => {
  it('play fetches the copy shown and plays its first song; keep only keeps', async () => {
    const x = make()
    const m = await x.ready()
    const copy = m.albums[0].copy
    const two = Promise.all([x.find.fetch(copy, 'warm'), x.find.fetch(copy, 'warm')])
    await two
    const items = posts(x.bridge).filter(p => p.path === '/net/items')
    expect(items).toHaveLength(1)
    expect(items[0].body).toMatchObject({ count: 3, mode: 'warm' })
    expect(x.taken).toHaveLength(1)
    expect(x.played).toEqual([[x.taken[0].infoHash, x.taken[0].files.findIndex(f => f.path.endsWith('01 Tide.flac'))]])
    await x.find.fetch(copy, 'keep')
    expect(x.played).toHaveLength(1)
    expect(x.said).toEqual(['Keeping 3 songs.'])
  })
  it('makes one item for each folder', async () => {
    const discs = [1, 2].map(n => person('one-person', { path: ['Ada Wren', 'Salt Roads', 'CD' + n], files: [song(`0${n} Disc ${n}.flac`)] }))
    const x = make({ plugins: plugin(['example']), sources: { example: discs } })
    const m = await x.ready('salt')
    await x.find.fetch(m.albums[0].copy, 'warm')
    expect(posts(x.bridge).filter(p => p.path === '/net/items')).toHaveLength(2)
    expect(x.played).toHaveLength(1)
  })
  it('says why it was refused', async () => {
    const x = make()
    const m = await x.ready()
    x.bridge.fail = { status: 409, error: 'changed' }
    await x.find.fetch(m.albums[0].copy, 'warm')
    expect(x.said).toEqual(['That list has changed. Search again.'])
    expect(x.taken).toEqual([])
  })
  it('drops an answer that comes after another bridge', async () => {
    const x = make()
    const m = await x.ready()
    const a = x.find.fetch(m.albums[0].copy, 'warm'); x.find.reset(); await a
    x.bridge.fail = { status: 500 }
    const b = x.find.fetch(m.albums[0].copy, 'warm'); x.find.reset(); await b
    expect([x.taken, x.played, x.said]).toEqual([[], [], []])
  })
  it.each([
    [404, 'unknown', /no longer knows/], [404, 'no-driver', /cannot speak/], [409, 'changed', /has changed/], [409, 'connecting', /not signed in/], [507, 'disk', /no room/], [409, 'too-large', /more than fits/], [409, 'cache-off', /cache is off/],
    [409, 'stopped', /stopped/], [409, 'off', /not signed in/], [400, 'kind', /kind of file/], [502, '', /did not answer/]
  ])('%s %s', (status, word, words) => expect(fetchWords(status, word)).toMatch(words))
  it('says nothing that promises', () => expect(JSON.stringify([FIND_TEXT, MEANINGS])).not.toMatch(/safe|anonym|protected|secure/i))
})

// track 01 comes late for both people: the files a copy begins with change, the copy does not
const late = () => {
  const of = (who, names, over) => person(who, { files: names.map(n => song(n)), ...over })
  return { example: [of('alice', ['02 Lamp.flac', '03 Field.flac']), of('bob', ['02 Lamp.flac', '03 Field.flac'], { free: false, queue: 3 }), of('alice', ['01 Tide.flac']), of('bob', ['01 Tide.flac'], { free: false, queue: 3 })] }
}
async function lateSearch () {
  const x = make({ plugins: plugin(['example']), sources: late(), batch: 4 })
  const m = await x.ready()
  const arrive = async () => { x.bridge.arrive([...x.bridge.searches.keys()][0], 9, true); await x.settle() }
  return { ...x, m, arrive }
}

describe('a copy stays the one that was picked while rows arrive', () => {
  it('the pick by hand holds, and the press fetches that person', async () => {
    const x = await lateSearch()
    const id = x.m.albums[0].id
    const before = x.find.page(id, 'paper')
    x.find.use(id, before.copies[1].key)
    await x.arrive()
    const p = x.find.page(id, 'paper')
    expect(p.songs).toHaveLength(3)
    expect(p.picked).toMatch(/^You picked bob’s copy/)
    expect(p.copyId).toBe(before.copies[1].id)
    expect(x.find.model('paper').albums[0].copyId).toBe(p.copyId)
    await x.find.fetch(p.copy, 'warm')
    const files = posts(x.bridge).find(q => q.path === '/net/items').body.files
    expect(files).toEqual(p.copy.files.map(f => f.file))
    expect(p.copy.fromName).toBe('bob')
  })
  it('a press while the same copy is on its way asks nothing again, though more of it has come', async () => {
    const x = await lateSearch()
    const early = x.m.albums[0].copy
    await x.arrive()
    const grown = x.find.model('paper').albums[0].copy
    expect(grown.files).toHaveLength(3)
    await Promise.all([x.find.fetch(early, 'warm'), x.find.fetch(grown, 'warm')])
    expect(posts(x.bridge).filter(q => q.path === '/net/items')).toHaveLength(1)
  })
  it('keep while play still fetches keeps it; play while keep fetches plays it', async () => {
    for (const [first, second] of [['warm', 'keep'], ['keep', 'warm']]) {
      const x = make({ plugins: plugin(['example']) })
      const copy = (await x.ready()).albums[0].copy
      await Promise.all([x.find.fetch(copy, first), x.find.fetch(copy, second)])
      expect(posts(x.bridge).filter(q => q.path === '/net/items').map(q => q.body.mode)).toEqual(first === 'warm' ? ['warm', 'keep'] : ['keep'])
      expect([x.played.length, x.said]).toEqual([1, ['Keeping 3 songs.']])
    }
  })
})

describe('words, pages and pages left', () => {
  it('leaving the search or changing the words ends it at the bridge; the same words do not', async () => {
    for (const words of ['', 'lamp']) {
      const x = make({ batch: 0 })
      x.find.model('paper'); await x.settle()
      x.find.search('paper'); await x.settle()
      x.find.at(' paper ')
      expect(x.find.running()).toBe(true)
      x.find.at(words); await x.settle()
      expect([x.find.running(), x.bridge.searches.size]).toEqual([false, 0])
    }
  })
  it('a number belongs to its words', async () => {
    const x = make()
    const one = (await x.ready('paper')).albums[0].id
    const two = (await x.ready('lamp')).songs[0].id
    expect(two).not.toBe(one)
    expect(x.find.page(one, 'paper')).toBeNull()
    expect(x.find.page(two, 'paper')).toBeNull()
    expect(x.find.page(one, 'lamp')).toBeNull()
    expect((await x.ready('paper')).albums[0].id).toBe(one)
  })
  it('an open page stays when artists heard later move its copies', async () => {
    const nameless = person('one-person', { path: ['Paper Lanterns'] })
    const ada = person('two-person'); const cobb = person('three-person', { path: ['Cobb Lane', 'Paper Lanterns'] })
    // one artist joins the rows that had none; then a second one of that name takes them away again
    for (const [rows, batch, before, albums] of [[[nameless, ada], 3, 1, 1], [[nameless, ada, cobb], 6, 2, 3]]) {
      const x = make({ plugins: plugin(['example']), sources: { example: rows }, batch })
      const id = (await x.ready()).albums[0].id
      expect(x.find.page(id, 'paper').copies).toHaveLength(before)
      x.bridge.arrive([...x.bridge.searches.keys()][0], 99, true); await x.settle()
      expect(x.find.page(id, 'paper')).not.toBeNull()
      expect(x.find.model('paper').albums.length).toBe(albums)
    }
  })
  it('says that the bridge is silent, asks again later and takes its word when it is back', async () => {
    let answer = 'silent'; let t = 0; let asked = 0
    const bridge = createNetworkBridge({ drivers: BOTH })
    const find = createNetSearch({ bridge: bridge.networks, facts: async () => { asked++; return { bridge: answer, drivers: BOTH, states: statesOf(bridge.net()) } }, plugins: () => plugin(), now: () => t, changed: () => {}, stopped: () => '', timers: {} })
    const tick = () => new Promise(resolve => setTimeout(resolve, 0))
    expect(find.model('paper')).toBeNull()
    await tick()
    expect(find.model('paper').lines).toEqual([{ word: 'not answering', text: 'The bridge is not answering.' }])
    expect(asked).toBe(1)
    t = SEARCH_LIMITS.silent; find.model('paper'); await tick()
    expect(asked).toBe(2)
    answer = 'ok'; find.states([]); await tick()
    expect(find.model('paper')).toMatchObject({ can: true, lines: [] })
  })
  it.each([
    [{ status: 409, error: 'stopped' }, 'stopped', 'Your proxy is not answering.'],
    [{ status: 409, error: 'signed-out' }, 'signed out', 'You are not signed in to Example.'],
    [{ status: 404, error: 'no-driver' }, 'not answering', 'This bridge cannot speak to it. A newer one may.'],
    [{ status: 400, error: 'no-search' }, '', 'Example cannot be searched.']
  ])('a search refused with the bridge’s word: %o', async (fail, word, text) => {
    const x = make({ plugins: plugin(['example']) })
    x.find.model('paper'); await x.settle()
    x.bridge.fail = fail
    x.find.search('paper'); await x.settle()
    expect(x.find.model('paper').lines[0]).toMatchObject({ word, text })
  })
})

describe('the name in a result', () => {
  const found = async (over = {}) => {
    const bridge = createNetworkBridge({ sources: SOURCES, drivers: [{ ...EXAMPLE, ...over.facts }] })
    const timers = []
    const find = createNetSearch({ bridge: bridge.networks, facts: async () => ({ bridge: 'ok', drivers: [{ ...EXAMPLE, ...over.facts }], states: statesOf(bridge.net()) }), plugins: () => plugin(['example']), stopped: () => '', own: () => over.own !== false, timers: { setTimeout: f => timers.push(f), clearTimeout () {} }, changed () {}, take () {}, play () {}, say () {} })
    find.want('paper')
    for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 0)); timers.splice(0).forEach(f => f()) }
    return find.model('paper').albums[0]
  }
  it('can be pressed for that person’s list, by the handle in the row', async () => {
    const a = await found()
    expect(a.person).toMatchObject({ net: 'example', name: a.copy.fromName, at: a.copy.from })
    expect(a.lead + ' · from ' + a.person.name).toBe(a.line)
  })
  it.each([
    ['another device', { own: false }],
    ['a network that lists nobody', { facts: { can: ['search'], shares: [] } }],
    ['a server', { facts: { sources: 'servers' } }]
  ])('is plain words on %s', async (what, over) => {
    expect((await found(over)).person).toBeUndefined()
  })
})

describe('the picture of a search', () => {
  it('is none before a search, for other words and where no people were asked', async () => {
    const x = make()
    expect(x.find.picture('paper')).toBeNull()
    await x.ready('paper')
    expect(x.find.picture('other')).toBeNull()
    const only = make({ plugins: plugin(['shelf']) })
    await only.ready('paper')
    expect(only.find.picture('paper')).toBeNull()
    expect(() => only.find.reveal(1)).not.toThrow()
  })
  it('holds the people, never a server, and the number of each one\'s find', async () => {
    const x = make()
    const m = await x.ready('paper')
    const d = x.find.picture('paper')
    expect(d.list.map(p => p.name).sort()).toEqual(['one-person', 'two-person'])
    expect(d).toMatchObject({ count: 2, listening: false, state: 'ready', asked: [] })
    expect(d.list[0].find).toBe(m.albums[0].id)
    expect(x.find.picture().id).toBe(d.id)
  })
  it('knows whom a press asked, and whose the item is once it is there', async () => {
    const x = make({ plugins: plugin(['example']) })
    const m = await x.ready('paper')
    const copy = m.albums[0].copy
    const going = x.find.fetch(copy, 'keep')
    expect(x.find.picture().asked).toHaveLength(1)
    await going
    const d = x.find.picture()
    expect(d.asked).toEqual([])
    expect([...d.owners.values()]).toEqual([d.list.find(p => p.name === copy.fromName).key])
  })
  it('says stopped where the gate stops every network of people', async () => {
    const x = make()
    await x.ready('paper')
    x.find.states(statesOf(x.bridge.net()).map(s => ({ ...s, state: 'stopped' })))
    expect(x.find.picture().state).toBe('stopped')
    x.find.states(statesOf(x.bridge.net()).map(s => ({ ...s, state: 'off', shares: s.id === 'example' })))
    expect(x.find.picture()).toMatchObject({ state: 'off', shared: ['example'] })
  })
  it('shows more rows until a find that was beyond them is there', async () => {
    const many = Array.from({ length: SEARCH_LIMITS.albums + 3 }, (_, i) => person('p' + i, { path: ['Ada Wren', 'Paper Lanterns ' + i] }))
    const x = make({ sources: { example: many, shelf: [] } })
    const m = await x.ready('paper')
    const beyond = x.find.picture().list.map(p => p.find).find(n => !m.albums.some(a => a.id === n))
    x.find.reveal(beyond)
    expect(x.find.model('paper').albums.some(a => a.id === beyond)).toBe(true)
    x.find.reveal(9999)
  })
})

describe('the icon beside a person', () => {
  const talks = [{ ...EXAMPLE, profile: true, messages: true }, BOTH[1]]
  const only = [{ ...EXAMPLE, messages: true }, BOTH[1]]
  // the search with an owner's own computer, and a bridge that says who wrote
  async function searched (drivers, { own = true, wrote = 0, from = () => [], hidden = () => [] } = {}) {
    const bridge = createNetworkBridge({ sources: SOURCES, drivers })
    const asked = []
    const states = () => statesOf({ networks: statesOf(bridge.net()).map(s => ({ ...s, account: null, wrote })) })
    let rows = []
    const timers = []
    const find = createNetSearch({
      bridge: {
        ...bridge.networks,
        results: async (...a) => { const r = await bridge.networks.results(...a); rows = rows.concat(r.items); return r },
        wrote: async id => { asked.push(id); return { from: from(rows).map(at => ({ at, name: 'somebody' })), hidden: hidden(rows) } }
      },
      facts: async () => ({ bridge: 'ok', drivers, states: states() }),
      plugins: () => plugin(['example']),
      own: () => own,
      stopped: () => '',
      timers: { setTimeout: f => { timers.push(f); return timers.length }, clearTimeout: t => { if (t) timers[t - 1] = null } },
      changed: () => {},
      take: () => {},
      play: () => {},
      say: () => {}
    })
    const settle = async () => { for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 0)); timers.splice(0).forEach(f => f?.()) } }
    find.model('paper'); await settle(); find.search('paper'); await settle()
    const model = async () => { find.reread(); await settle(); return find.model('paper') }
    return { find, asked, model }
  }
  const reads = m => [...m.albums, ...m.songs].map(c => c.read).filter(Boolean)
  const firstFrom = rows => rows.slice(0, 1).map(r => r.from)

  it('is there where a person can be asked about themselves', async () => {
    const x = await searched(talks)
    const [r] = reads(await x.model())
    expect(r).toMatchObject({ net: 'example', profile: true, wrote: false })
    expect(r.at).toMatch(/^np_/)
    expect(x.asked).toEqual([])
  })
  it('without that, only for one who wrote', async () => {
    expect(reads((await searched(only)).find.model('paper'))).toEqual([])
    const x = await searched(only, { wrote: 3, from: firstFrom })
    const all = reads(await x.model())
    expect(x.asked).toContain('example')
    expect(all.length).toBeGreaterThan(0)
    expect(all.every(r => r.wrote && !r.profile)).toBe(true)
  })
  it('is not there for one who is hidden, without the facts, or on another computer', async () => {
    const hid = await searched(talks, { wrote: 1, hidden: rows => rows.map(r => r.from) })
    expect(reads(await hid.model())).toEqual([])
    const plain = await searched(BOTH, { wrote: 1, from: firstFrom })
    expect(reads(await plain.model())).toEqual([])
    expect(plain.asked).toEqual([])
    const away = await searched(talks, { own: false, wrote: 1, from: firstFrom })
    expect(reads(await away.model())).toEqual([])
    expect(away.asked).toEqual([])
  })
})
