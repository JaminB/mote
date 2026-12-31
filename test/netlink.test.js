import { describe, it, expect } from 'vitest'
import { createNetCard, linkRefusal, noLinkWords, elsewhereWords, LINK_TEXT as T } from '../js/netlink.js'
import { netCardView } from '../js/netlink-view.js'
import { netLink, netHash, netFromHash, netShareUrl, NET_LINK_MAX } from '../js/codec.js'
import { sharedHash, parseRoute, launchHash } from '../js/routes.js'
import { linkIn, addressLink } from '../js/motelink.js'
import { handedText } from '../js/handed.js'
import { factsOf } from '../js/networks.js'
import { createNetworkBridge } from './network-bridge.js'
import { EXAMPLE, SHELF } from './network-facts.js'
import { El } from './fakedom.js'

const FOLDER = 'example://example-person/Shared/Private%20Folder/Music/Example%20Artist/Example%20Album/'
const FILE = FOLDER + '02%20Second%20Example.flac'
const sleep = () => new Promise(resolve => setTimeout(resolve, 0))

/** A card against a stand-in bridge; what the page would do is noted. */
function card ({ drivers = [EXAMPLE, SHELF], speaks = ['example', 'shelf'], over = {} } = {}) {
  const net = createNetworkBridge({ drivers })
  const did = { taken: [], played: [], said: [], elsewhere: [], pressed: 0, closed: 0 }
  const c = createNetCard({
    connected: () => true,
    info: async () => ({ networks: speaks }),
    read: net.networks.link,
    browse: net.networks.browse,
    items: net.networks.items,
    facts: async () => ({ drivers: drivers.map(factsOf), states: net.net().networks.map(n => ({ id: n.id, account: !!n.account })) }),
    own: () => true,
    way: () => ({ text: 'way words', icon: '', hold: false }),
    named: () => false,
    choose: () => false,
    pressed: () => did.pressed++,
    take: item => did.taken.push(item),
    play: (h, i) => did.played.push([h, i]),
    say: t => did.said.push(t),
    elsewhere: q => did.elsewhere.push(q),
    changed: () => {},
    closed: () => did.closed++,
    ...over
  })
  const asked = () => net.log.filter(l => l.path === '/net/browse' || l.path === '/net/items')
  return { net, c, did, asked }
}
const acts = c => c.model().acts.map(a => a.id)

describe('a network\'s own link', () => {
  it('is told by its scheme and never split', () => {
    for (const t of [FILE, '  ' + FILE + '  ', 'EXAMPLE://a/b c', 'ed2k://|file|x|1|y|/']) expect(netLink(t), t).toBe(t.trim())
    for (const t of ['', null, 'example:a', 'https://a.example.org/x', 'HTTP://x', 'magnet:?xt=urn:btih:' + 'a'.repeat(40), 'file:///C:/x', 'mote://x', 'data://x', 'blob://x', 'content://x', 'javascript://x', 'see ' + FILE, 'example://a/b\nmore', 'x://a', 'example://' + 'é'.repeat(NET_LINK_MAX / 2)]) expect(netLink(t), String(t).slice(0, 30)).toBeNull()
  })
  it('goes into Mote\'s web link as it is and comes out again', () => {
    for (const l of [FILE, 'example://a/Ünicode folder/']) expect(netFromHash(netHash(l).slice(3))).toBe(l)
    for (const v of ['', '!!', netHash('https://a.example.org').slice(3), '_w']) expect(netFromHash(v)).toBeNull()
    expect(netShareUrl(FILE, 'https://mote.example/app/index.html#/music')).toBe('https://mote.example/app/' + netHash(FILE))
  })
  it('is found where a magnet is: a paste, shared text, a launch, an address', async () => {
    const hash = netHash(FILE)
    expect(sharedHash(FILE, true)).toBe(hash)
    expect(sharedHash('example://a/' + 'b'.repeat(40), true)).toBe(netHash('example://a/' + 'b'.repeat(40))) // not an info-hash in a name
    expect(linkIn(FILE, true)).toEqual({ kind: 'share', value: hash })
    expect(linkIn(encodeURIComponent(FOLDER), true).value).toMatch(/^#l=/)
    expect(linkIn('https://mote.example/' + hash, true)).toEqual({ kind: 'share', value: hash })
    expect(parseRoute(hash, true)).toEqual({ view: 'netlink', value: hash.slice(3), query: {} })
    expect(parseRoute('#open=' + encodeURIComponent(FILE), true).view).toBe('netlink')
    expect(launchHash('?title=A%20song&text=' + encodeURIComponent(FILE), true).hash).toBe(hash)
    expect(await handedText(FILE, true)).toEqual({ net: FILE, target: hash })
    expect(addressLink(hash)).toBeNull()
  })
  it('is nothing to a page that does not offer networks', async () => {
    for (const t of [FILE, FOLDER]) {
      expect(sharedHash(t, false)).toBeNull(); expect(linkIn(t, false)).toBeNull(); expect(await handedText(t, false)).toBeNull()
      expect(launchHash('?text=' + encodeURIComponent(t), false).hash).toBeNull()
      expect(parseRoute('#open=' + encodeURIComponent(t), false).view).toBe('home')
    }
    expect(parseRoute(netHash(FILE), false).view).toBe('home'); expect(linkIn('https://mote.example/' + netHash(FILE), false)).toBeNull()
  })
})

describe('the card', () => {
  it('only shows: nothing is asked of a network before the press, also when it is signed in', async () => {
    const { net, c, asked } = card()
    await c.open(FILE)
    expect(net.states.get('example')).toBe('ready')
    expect(asked()).toEqual([]); expect(net.log.map(l => l.path)).toEqual(['/net/link'])
    const m = c.model()
    expect(m.title).toBe('02 Second Example.flac')
    expect(m.lines).toEqual(['A file of “example-person” on Example.', 'Opening it connects to that person; they and Example see your name there.'])
    expect(m.way.text).toBe('way words')
    expect(acts(c)).toEqual(['cancel', 'open'])
    c.poke(); await sleep()
    expect(asked()).toEqual([])
  })
  it('says where a name is made, and the first press is the one that says so', async () => {
    const { net, c } = card({ drivers: [{ ...EXAMPLE, makesName: true }] })
    net.turn('example', 'off', { why: 'first-use' })
    await c.open(FOLDER)
    expect(c.model().lines.join()).toContain('Mote makes a name for you there.'); expect(c.model().lines[0]).toMatch(/^A folder/)
    await c.press()
    expect(net.log.find(l => l.path === '/net/browse').body).toEqual({ link: FOLDER, first: 'pressed' })
    expect(c.model().files.map(f => f.picked)).toEqual([true, true, true])
  })
  it('lists the folder with the linked file marked, and plays that one', async () => {
    const { c, did, net } = card()
    await c.open(FILE); await c.press()
    expect(did.pressed).toBe(1)
    const m = c.model()
    expect(m.files.map(f => [f.name, f.linked, f.picked])).toEqual([['01 Example Song.flac', false, false], ['02 Second Example.flac', true, true], ['cover.jpg', false, false]])
    expect(acts(c)).toEqual(['cancel', 'keep', 'play'])
    await c.fetch('warm')
    expect(net.log.at(-1).body).toMatchObject({ count: 1, size: 20000000, mode: 'warm' })
    expect(did.taken).toHaveLength(1); expect(did.played).toEqual([[did.taken[0].infoHash, 1]])
    expect(c.model()).toBeNull(); expect(did.closed).toBe(1)
  })
  it('keeps what is ticked and says how much', async () => {
    const { c, did } = card()
    await c.open(FOLDER); await c.press()
    const [a, , cover] = c.model().files
    c.pick(cover.file, false); c.pick(a.file, false)
    await c.fetch('keep')
    expect(did.said).toEqual(['Keeping 1 file.']); expect(did.played).toEqual([])
    const only = card(); await only.c.open(FOLDER); await only.c.press()
    for (const f of only.c.model().files) only.c.pick(f.file, f.name === 'cover.jpg')
    expect(acts(only.c)).toEqual(['cancel', 'keep'])
    only.c.pick(only.c.model().files[2].file, false)
    expect(acts(only.c)).toEqual(['cancel']); await only.c.fetch('keep'); expect(only.did.taken).toEqual([])
  })
  it('shows a file on a later page, and takes more pages', async () => {
    const { c, net } = card()
    net.page = 1
    await c.open(FILE); await c.press()
    expect(c.model().files.map(f => f.name)).toEqual(['02 Second Example.flac', '01 Example Song.flac'])
    expect(c.model().more).toBe(true)
    await c.more()
    expect(c.model().files.map(f => f.name)).toContain('02 Second Example.flac')
  })
  it('a link from a plugin shows only for a network it names, and says nothing else either way', async () => {
    const yes = card(); await yes.c.open(FILE, { nets: ['example'] })
    expect(yes.c.model().title).toBe('02 Second Example.flac'); expect(yes.asked()).toEqual([])
    for (const [link, nets] of [[FILE, ['shelf']], ['example://a', ['example']], ['other://a/b', ['example']]]) {
      const no = card()
      const r = no.c.open(link, { nets }); expect(no.c.model()).toBeNull(); await r
      expect(no.c.model()).toBeNull(); expect(no.c.shown).toBe(false); expect(no.did.said).toEqual([T.notOpened]); expect(no.asked()).toEqual([])
    }
  })
  it('on another device says where to open it, with no press there', async () => {
    const { c, asked } = card({ over: { own: () => false } })
    await c.open(FILE)
    expect(c.model().problem).toBe(T.there); expect(acts(c)).toEqual(['cancel']); expect(c.model().acts[0].label).toBe(T.close)
    await c.press(); expect(asked()).toEqual([])
    const unsaid = card({ over: { own: () => null } }); await unsaid.c.open(FILE)
    expect(acts(unsaid.c)).toEqual(['cancel']); expect(unsaid.c.model().busy).toBe(T.reading)
  })
  it('says what is missing before there is anything to open', async () => {
    let connected = false
    const none = card({ over: { connected: () => connected } })
    await none.c.open(FILE); expect(none.c.model().problem).toBe(T.noBridge); expect(none.net.log).toEqual([])
    connected = true; await none.c.poke(); expect(acts(none.c)).toEqual(['cancel', 'open'])
    let fail = true
    const late = card({ over: { info: async () => { if (fail) throw new Error(''); return { networks: ['example'] } } } })
    await late.c.open(FILE); fail = false; await late.c.again(); expect(acts(late.c)).toEqual(['cancel', 'open'])
    await late.c.again(); expect(late.asked()).toHaveLength(1)
    late.c.close(); expect(late.c.again()).toBeNull()
    for (const [over, words] of [[{ info: async () => ({}) }, T.oldBridge], [{ info: async () => null }, T.oldBridge], [{ info: async () => ({ version: '0.11.1', networks: [] }) }, T.cannot], [{ facts: async () => ({}) }, T.silent]]) {
      const x = card({ over }); await x.c.open(FILE); expect(x.c.model().problem).toBe(words); expect(x.asked()).toEqual([])
    }
    const down = card({ over: { info: async () => { throw new Error('') } } }); await down.c.open(FILE)
    expect(acts(down.c)).toEqual(['cancel', 'again'])
    for (const [link, words] of [['other://a/b', T.cannot], ['example://a', 'This link is damaged.']]) {
      const x = card(); await x.c.open(link); expect(x.c.model().problem).toBe(words); expect(x.c.model().acts).toHaveLength(1)
    }
    const mine = card(); mine.net.accounts.set('example', { kind: 'own', user: 'example-person' }); await mine.c.open(FILE)
    expect(mine.c.model().problem).toBe('This link names your own account there.')
    const what = card(); await what.c.open('shelf://a/b')
    expect(what.c.model().problem).toBe(T.kind); expect(acts(what.c)).toEqual(['cancel']); await what.c.press(); expect(what.asked()).toEqual([])
  })
  it('a person who is not there: try again, and elsewhere only where a plugin that is on names the network', async () => {
    const gone = 'example://nobody-here/Music/Example%20Album/01%20First%20Song.flac'
    const without = card(); await without.c.open(gone); await without.c.press()
    expect(without.c.model().problem).toBe('“nobody-here” is not there now. Try again later.')
    expect(acts(without.c)).toEqual(['cancel', 'open']); expect(without.c.model().acts[1].label).toBe(T.again)
    expect(without.c.model().elsewhere).toBeNull()
    const before = without.asked().length; await sleep(); expect(without.asked()).toHaveLength(before) // nothing asks by itself
    const named = card({ over: { named: () => true } }); await named.c.open(gone); await named.c.press()
    expect(named.c.model().elsewhere).toBe('First Song')
    expect(named.did.elsewhere).toEqual([])
    named.c.look(' my words '); expect(named.did.elsewhere).toEqual(['my words']); expect(named.c.model()).toBeNull()
  })
  it('a dead link: the folder is there and the file is not', async () => {
    const { c } = card()
    await c.open(FOLDER + 'Gone.flac'); await c.press()
    expect(c.model().problem).toBe(T.gone); expect(c.model().files.some(f => f.picked)).toBe(false); expect(acts(c)).toEqual(['cancel'])
    const nowhere = card(); await nowhere.c.open('example://example-person/Gone/'); await nowhere.c.press()
    expect(nowhere.c.model().problem).toBe('That is not there any more.')
  })
  it('a choice of how torrents connect comes first, and the press stays the owner\'s', async () => {
    let again
    const { c, asked } = card({ over: { choose: fn => { again = fn; return true } } })
    await c.open(FILE); await c.press(); expect(asked()).toEqual([])
    c.close(); await again(); expect(asked()).toEqual([]); expect(acts(c)).toEqual(['cancel', 'open'])
  })
  it('a second press while one is on its way does nothing, and a closed card drops the answer', async () => {
    const { c, asked } = card()
    await c.open(FILE)
    const p = c.press(); c.press(); c.close(); await p
    expect(asked()).toHaveLength(1); expect(c.model()).toBeNull()
  })
  it('has a short sentence of its own for every refusal of the bridge', () => {
    const words = ['link', 'no-driver', 'own', 'not-saved', 'no-list', 'not-this-computer', 'off', 'signed-out', 'refused', 'connecting', 'choose', 'starting', 'stopped', 'unchecked', 'too-many-names', 'busy', 'unreachable', 'no-answer', 'changed', 'unknown', 'disk', 'too-large', 'cache-off', 'kind']
    const said = words.map(w => linkRefusal({ status: 409, message: w }, { name: 'Example', who: 'a' }).text)
    const other = [{ status: 429 }, { status: 404 }, { status: 500 }, {}].map(e => linkRefusal(e).text)
    expect(new Set([...said.slice(0, -8), ...other]).size).toBeGreaterThan(15)
    expect(new Set(said).size).toBe(said.length - 1) // unreachable and no-answer are one thing to a person
    const all = [...said, ...other, ...['own', 'no-link', 'unknown', 'no-driver', 'x'].map(w => noLinkWords({ status: 409, message: w })), noLinkWords({})]
    for (const s of all) expect(s).not.toMatch(/\b(driver|scheme|route|handle|search)/i)
  })
  it('no word of it speaks of a search, or names a network', () => {
    const said = Object.values(T).map(v => typeof v === 'function' ? v('x') : v)
    for (const s of said) expect(s).not.toMatch(/search/i)
  })
  it('makes the words to look for from the folder and the file', () => {
    expect(elsewhereWords({ name: '01 - First_Song.flac', folder: false }, null)).toBe('First Song')
    expect(elsewhereWords({ name: '01 First.flac', folder: false }, { path: ['Music', 'Ada Wren'], name: 'Low Tide' })).toBe('Ada Wren Low Tide First')
    expect(elsewhereWords({ name: 'Low Tide', folder: true }, { path: ['Ada Wren'], name: 'Low Tide' })).toBe('Ada Wren Low Tide')
  })
})

describe('the card as it is drawn', () => {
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
  const note = n => (...a) => calls.push([n, ...a])
  const draw = netCardView(h, { act: note('act'), into: note('into'), more: note('more'), pick: note('pick'), look: note('look') })
  const box = kids => { const el = new El('div'); el.append(kids); return el }
  const by = (el, k) => el.all().find(e => e.attrs['data-k'] === k)
  const hostile = '<img src=x onerror=alert(1)>‮'
  const model = over => ({ title: hostile, lines: ['a', 'b'], busy: null, problem: null, files: null, folders: [], more: false, elsewhere: null, acts: [{ id: 'cancel', label: 'cancel' }], ...over })

  it('has names as text, the linked file marked, and every press refused to a remote', () => {
    const el = box(draw(model({ files: [{ file: 'f1', name: hostile, size: '1 MB', picked: true, linked: true }], folders: [{ folder: 'd1', name: 'Sub' }], more: true, problem: 'p', busy: 'b', elsewhere: 'words', acts: [{ id: 'cancel', label: 'cancel' }, { id: 'keep', label: 'keep' }, { id: 'play', label: 'play', main: true }] })))
    expect(el.querySelectorAll('img')).toHaveLength(0); expect(el.textContent).toContain(hostile)
    expect(el.querySelector('li.linked').textContent).toContain(T.linked)
    const buttons = el.all().filter(e => e.tagName === 'BUTTON' || (e.tagName === 'INPUT' && e.attrs.type === 'checkbox'))
    expect(buttons.length).toBeGreaterThan(6)
    for (const b of buttons) expect(b.attrs['data-pad'], b.textContent).toBe(b.attrs['data-k'] === 'nl-cancel' ? undefined : 'no')
    calls.length = 0
    for (const k of ['nl-d0', 'nl-more', 'nl-look', 'nl-cancel', 'nl-keep', 'nl-play']) by(el, k).listeners.click({})
    by(el, 'nl-f0').listeners.change({ target: { checked: false } })
    expect(calls.map(c => c[0])).toEqual(['into', 'more', 'look', 'act', 'act', 'act', 'pick'])
  })
  it('keeps the words that stand in the field', () => {
    expect(by(box(draw(model({ elsewhere: 'a' }), 'mine')), 'nl-words').attrs.value).toBe('mine')
    expect(by(box(draw(model({}))), 'nl-words')).toBeUndefined()
  })
})

describe('which schemes count', () => {
  it.each([
    // [text, the schemes of the drivers (null: not known), a network's link?]
    ['example://a/b', null, true],
    ['other://a/b', null, true],
    ['example://a/b', ['example'], true],
    ['other://a/b', ['example'], false],
    ['example://a/b', [], false],
    ['xhttps://h/#m=abc', null, false],
    ['xmote://a', null, false],
    ['xmagnet://a', null, false],
    ['note://see https://h/#m=abc', null, false]
  ])('%s with %o', (text, schemes, yes) => {
    expect(netLink(text, schemes) !== null).toBe(yes)
  })
})

describe('one person’s list, from a search result', () => {
  const who = async (x, name = 'example-person') => {
    const { items } = await (async () => {
      const { search } = await x.net.networks.search('example', { q: 'example', kind: 'audio' })
      return x.net.networks.results(search, { after: 0, limit: 200, wait: 0 })
    })()
    const row = items.find(r => r.fromName === name)
    return { net: 'example', at: row.from, name }
  }
  it('opens at once in the same card, asks by the handle alone, and says they are told', async () => {
    const x = card()
    const p = await who(x)
    await x.c.person(p)
    expect(x.asked().map(l => l.body)).toEqual([{ at: p.at }])
    const m = x.c.model()
    expect(m.title).toBe('example-person')
    expect(m.lines[0]).toBe('What “example-person” shares on Example.')
    expect(m.lines.join()).toContain('can see that you looked at this list')
    expect(m.way.text).toBe('way words')
    expect(m.folders.length).toBeGreaterThan(0)
    expect(acts(x.c)).toEqual(['cancel'])
    expect(x.c.model().acts[0].label).toBe(T.close) // nothing is ticked, so there is nothing to cancel
    await x.c.into(m.folders[0].folder)
    expect(x.c.model().files.length).toBeGreaterThan(0)
    expect(x.c.model().acts[0].label).toBe(T.cancel)
    expect(x.c.model().up).toBe(true)
    expect(acts(x.c)).toContain('play')
    const before = x.asked().length
    x.c.back()
    expect(x.c.model().folders.length).toBe(m.folders.length)
    expect(x.c.model().up).toBe(false)
    expect(x.asked()).toHaveLength(before)
  })
  it('ticks no more than 200 files, which is what one item takes', async () => {
    const files = Array.from({ length: 210 }, (_, i) => ({ file: 'nf_' + i, name: i + '.flac', size: 1 }))
    const net = createNetworkBridge({ drivers: [EXAMPLE] })
    const x = card({ over: { browse: async body => body.at === 'np_x' ? { folder: 'nd_top', folders: [{ folder: 'nd_big', name: 'Big', files: 210 }], files: [] } : { folder: 'nd_big', folders: [], files, next: null }, items: net.networks.items } })
    await x.c.person({ net: 'example', at: 'np_x', name: 'a' })
    await x.c.into('nd_big')
    const ticked = () => x.c.model().files.filter(f => f.picked).length
    expect(ticked()).toBe(200)
    expect(x.c.model().lines).toContain('At most 200 files at a time.')
    x.c.pick('nf_205', true)
    expect(ticked()).toBe(200)
    x.c.pick('nf_0', false); x.c.pick('nf_205', true)
    expect(ticked()).toBe(200)
  })
  it('is not there on another device, and says what went wrong in its own words', async () => {
    const far = card({ over: { own: () => false } })
    await far.c.person({ net: 'example', at: 'np_x', name: 'a' })
    expect(far.c.model()).toBeNull(); expect(far.asked()).toEqual([])
    const lost = card()
    await lost.c.person({ net: 'example', at: 'np_' + 'x'.repeat(22), name: 'a' })
    expect(lost.c.model().problem).toBe('The bridge no longer knows this folder. Search again.')
    expect(lost.c.model().elsewhere).toBeNull()
  })
})
