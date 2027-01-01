// Library items that are no torrent (js/netitem.js): what they are fetched as, and that every way a document takes keeps `nw`,
// also through a page that knows nothing of it (old-page.js).
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { parseMagnet, decodeLink, makeShareUrl } from '../js/codec.js'
import { networkOf, sourceOf, nwFits, networksOf, netNeeds, bringBack, openedOr, chosenFile, unrecorded, recordable, keepItem, NET_TEXT, UNREAD, NW_MAX } from '../js/netitem.js'
import { memoryBackend } from '../js/detail.js'
import { canon, tomb } from '../js/docs.js'
import { pack, unpack, clean } from '../js/libfile.js'
import { plan, batchOf, previewModel } from '../js/libplan.js'
import { trackersToRestore, overview } from '../js/cache.js'
import { wantsPeek } from '../js/peek.js'
import { checkable } from '../js/health.js'
import { itemSummary, itemDetail } from '../js/plugin-api.js'
import { pack as packNow, unpack as unpackNow } from '../js/comeback.js'
import { newOrder, next, queueAdd } from '../js/playorder.js'
import { createSync } from '../js/sync.js'
import { oldPage } from './old-page.js'
import { MemStorage } from './storage.js'

// Read once, while the file is collected: under load a first read can take seconds (a virus scanner), and no test is timed for it.
const APP = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8')
const H = n => String(n).padStart(40, '0')
const NET = H(7); const TOR = H(8)
const NW = { n: 'example', s: 'somebody', d: 'music/An Album', k: 'AAAAAAAAAAAAAAAAAAAAAA' }
const netDoc = (more = {}) => ({ h: NET, u: 1000, n: 'An Album', size: 30, tr: [], added: 10, opened: 10, fc: 2, mf: [[0, '01 - One.mp3', 10], [1, '02 - Two.mp3', 20]], nw: { ...NW }, ...more })
const torDoc = (more = {}) => ({ h: TOR, u: 1000, n: 'A Torrent', size: 5, tr: ['wss://tracker.example.org'], added: 10, opened: 10, fc: 1, mf: [[0, 'a.mkv', 5]], ...more })
const durable = () => ({ ...memoryBackend(), durable: true })

describe('what an item is', () => {
  it('is a torrent without nw, and no torrent with anything in it', () => {
    for (const e of [null, {}, { nw: null }, { nw: undefined }]) expect(networkOf(e)).toBe(null)
    expect(networkOf({ nw: NW })).toBe('example')
    for (const nw of [0, '', 'x', [], {}, { n: 'Not An Id' }, { n: 5 }, { n: 'a' }]) expect(networkOf({ nw })).toBe(UNREAD)
  })
  it('only a torrent ever gets a magnet', () => {
    expect(sourceOf({ h: TOR, n: 'A B', tr: ['wss://t.example.org'] })).toEqual({ magnet: `magnet:?xt=urn:btih:${TOR}&dn=A%20B&tr=wss%3A%2F%2Ft.example.org` })
    expect(sourceOf({ h: TOR })).toEqual({ magnet: 'magnet:?xt=urn:btih:' + TOR })
    expect(sourceOf({ h: NET, tr: ['wss://t.example.org'], nw: NW })).toEqual({ net: 'example' })
    expect(sourceOf({ h: NET, nw: 1 })).toEqual({ net: UNREAD })
    expect(sourceOf({ h: NET, net: 'example' })).toEqual({ net: 'example' }) // the entry without its document
  })
  it('reads the bridge\'s networks, null from a bridge that has none to name', () => {
    expect(networksOf({ networks: ['example', 5, 'No Id'] })).toEqual(['example'])
    expect(networksOf({ networks: [] })).toEqual([])
    for (const x of [null, {}, { networks: 'example' }]) expect(networksOf(x)).toBe(null)
  })
  it('says what is missing', () => {
    const at = { bridge: true, networks: null }
    expect(netNeeds(UNREAD, at)).toBe(NET_TEXT.unread)
    expect(netNeeds('example')).toBe(NET_TEXT.noBridge)
    expect(netNeeds('example', { bridge: true })).toBe(NET_TEXT.asking)
    expect(netNeeds('example', at)).toBe('This needs a newer bridge.')
    expect(netNeeds('example', { bridge: true, networks: ['other'] })).toBe(NET_TEXT.bridge)
    expect(netNeeds('example', { bridge: true, networks: ['example'] })).toBe(NET_TEXT.asking) // nothing is wanting here: no word of a plugin
    expect(netNeeds('example', { bridge: true, networks: [], app: true })).toBe(NET_TEXT.app)
    expect(netNeeds('example', { bridge: true, networks: null, app: true })).toBe(NET_TEXT.bridge)
  })
})

describe('nothing asks about it as a torrent', () => {
  const e = { h: NET, tr: ['wss://tracker.example.org'], nw: NW, net: 'example', files: [{ p: 'a.mp3', l: 5, m: { kind: 'audio' } }] }
  const t = { h: TOR, tr: ['wss://tracker.example.org'], files: [{ p: 'a.mp3', l: 5, m: { kind: 'audio' } }] }
  it('no trackers are given to a bridge for it', () => {
    const held = [{ infoHash: NET, magnet: 'magnet:?xt=urn:btih:' + NET }, { infoHash: TOR, magnet: 'magnet:?xt=urn:btih:' + TOR }]
    expect(trackersToRestore([e, t], held, new Set())).toEqual([{ hash: TOR, magnet: `magnet:?xt=urn:btih:${TOR}&tr=wss%3A%2F%2Ftracker.example.org` }])
  })
  it('nothing reads its tags in the background, and no health is asked', () => {
    expect(wantsPeek(t)).toBe(true); expect(wantsPeek(e)).toBe(false)
    const item = { hash: NET, bridge: true, inLib: true }
    expect(checkable(item)).toBe(true); expect(checkable({ ...item, net: 'example' })).toBe(false)
  })
  it('what only the bridge has is not offered for the library, where it would be a torrent', () => {
    const o = overview({ torrents: [{ infoHash: NET, net: 'example', files: [] }, { infoHash: TOR, files: [] }, { infoHash: H(9), net: 'example', files: [{ length: 5, have: 5, complete: true }] }] })
    expect(o.known.map(r => r.hash)).toEqual([TOR])
    expect(o.rows.map(r => [r.hash, r.net])).toEqual([[H(9), true]])
  })
  it('a plugin hears which network, never who has it or where', () => {
    expect(itemSummary(e, 'org.example.x').net).toBe('example')
    expect(itemSummary(t, 'org.example.x')).not.toHaveProperty('net')
    const said = JSON.stringify(itemDetail(e, 'org.example.x', { files: true }))
    for (const part of [NW.s, NW.d, NW.k]) expect(said).not.toContain(part)
  })
  it('app.js adds nothing new under an id the bridge calls no torrent: an address, library.add, a plugin\'s link', () => {
    const app = APP
    const body = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)))
    expect(body('function refusedNew', '\n}')).toMatch(/!lib\.has\(hash\) && netOf\(hash\) && [^]*toast\(why\)/)
    for (const [from, to] of [['function showTorrent', '\n}'], ['add: (magnet, name, pid', 'annotate:'], ['async function openFromPlugin', '\n}']]) {
      const b = body(from, to)
      expect(b.indexOf('refusedNew('), from).toBeGreaterThan(0); expect(b.indexOf('refusedNew('), from).toBeLessThan(b.indexOf('lib.upsert('))
    }
  })
  it('a song\'s "add it back" makes no torrent of such an id: refused once this visit no longer knows the item, whole when it does', () => {
    const all = new Map(); const known = new Map([[NET, NW]]); const said = []
    const lib = { netOf: h => known.has(h) ? 'example' : null, upsert: (h, e) => all.set(h, { ...e, ...(known.has(h) && { nw: known.get(h) }) }), touch: vi.fn() }
    const refused = h => { if (h !== TOR) said.push(h); return h !== TOR }
    expect(bringBack(NET, { lib, refused })).toBe(true); expect(all.get(NET)).toEqual({ n: '', tr: [], nw: NW }); expect(said).toEqual([])
    known.clear(); all.clear()
    expect(bringBack(NET, { lib, refused })).toBe(false); expect(all.size).toBe(0); expect(said).toEqual([NET])
    expect(bringBack(TOR, { lib, refused, trackers: ['wss://t.example.org'] })).toBe(true); expect(all.get(TOR)).toEqual({ n: '', tr: ['wss://t.example.org'] }); expect(lib.touch).toHaveBeenLastCalledWith(TOR)
  })
  it('S2: what was fetched is kept with where it came from, also over an entry that has none, and never without', () => {
    const all = new Map(); const lib = { has: h => all.has(h), netOf: h => networkOf(all.get(h)), upsert: (h, e) => all.set(h, { ...all.get(h), ...e }) }
    const item = { infoHash: NET, net: 'example', nw: NW }; const keep = x => keepItem(x, { lib, entry: { n: 'An Album' }, by: 'org.a' })
    for (const nw of [undefined, null, 'x', { ...NW, n: 'other' }, { ...NW, d: 'x'.repeat(NW_MAX) }]) { expect(recordable({ ...item, nw })).toBe(false); expect(keep({ ...item, nw })).toBe(false) }
    expect(all.size).toBe(0); expect(keep(item)).toBe(true); expect(all.get(NET)).toEqual({ n: 'An Album', nw: NW, by: 'org.a' })
    all.set(NET, { n: 'bare', tr: ['wss://t.example.org'] }); expect(keep(item)).toBe(true); expect(all.get(NET)).toEqual({ n: 'bare', tr: [], nw: NW })
    expect([unrecorded('example', null), unrecorded('example', 'example'), unrecorded(null, null)]).toEqual([true, false, false])
  })
  it('M3, S3: a file is chosen when it is whole, kept, downloading, or started by the user here', () => {
    expect([null, { mode: 'stream', ready: false }, { mode: 'stream', ready: true }, { mode: 'warm' }, { mode: 'keep' }].map(f => chosenFile(f))).toEqual([false, false, true, true, true])
    expect(chosenFile({ mode: 'stream', ready: false }, true)).toBe(true)
  })
  it('a plugin\'s link that is refused says why, one that is none says that', () => {
    expect(openedOr(true, 'none')).toBe(true)
    expect(() => openedOr(null, 'none')).toThrow(NET_TEXT.state); expect(() => openedOr(false, 'none')).toThrow('none')
  })
  // app.js is not run by a test: its one way to an engine is read
  it('app.js makes a magnet of an item only through sourceOf, and connects only through magnetOf', () => {
    const app = APP
    expect(app).not.toMatch(/buildMagnet/)
    expect(app.match(/engine\.add\([^)]*\)/g)).toEqual(['engine.add(magnetOf(hash)', 'engine.add(bytes)'])
    expect(app.match(/engine\.fetchDetails\([^)]*\)/g)).toEqual(['engine.fetchDetails(magnetOf(hash)'])
    expect(app.match(/connectTorrent\b.*/g)).toEqual(['connectTorrent = createConnector({', 'connectTorrent(hash, how) }'])
    expect(app).toContain('const connect = async (hash, how) => { if (!heldNet(hash)) magnetOf(hash); return connectTorrent(hash, how) }')
  })
})

describe('a link is a torrent', () => {
  it('also where its hash would have fitted the mark that once named content', async () => {
    const hash = 'b3c5ec9d831450e1373d84cd495953992bb3b332'
    const magnet = `magnet:?xt=urn:btih:${hash}&dn=Nadia%20Quell%20-%20Low%20Tide.flac&xl=31234567`
    expect(parseMagnet(magnet)).toMatchObject({ hash, name: 'Nadia Quell - Low Tide.flac' })
    expect(sourceOf({ h: hash, n: 'x' })).toEqual({ magnet: `magnet:?xt=urn:btih:${hash}&dn=x` })
    expect(decodeLink((await makeShareUrl({ hash }, 'https://mote.example/')).split('#')[1]).hash).toBe(hash)
  })

  // share dialog (web link and magnet), the disk page's copy, plugins, an exported file: the only ways a link goes out
  it('no way a link goes out makes one of the id of an item that is no torrent', async () => {
    const app = APP
    const open = app.slice(app.indexOf('async function openShare'), app.indexOf('\n}', app.indexOf('async function openShare')))
    expect(open.split('\n')[1].trim()).toBe('if (netOf(hash)) return NETWORKS_OFFERED ? shareNetLink(hash, idx) : toast(NET_TEXT.share)')
    // the network's own link is the bridge's word alone: no magnet, no tracker, no Mote share link is made there
    const own = app.slice(app.indexOf('async function shareNetLink'), app.indexOf('\n}', app.indexOf('async function shareNetLink')))
    expect(own).toContain('engine.networks.linkOf(hash, idx)'); expect(own).not.toMatch(/sourceOf|magnet|makeShareUrl|shareTrackers|x\.mote/i)
    // the web link and "copy magnet" are made in that dialog and nowhere else, and no QR code is made of an item
    expect(app.match(/makeShareUrl\(/g)).toHaveLength(1); expect(open).toContain('makeShareUrl(')
    expect(app.match(/sourceOf\(\{/g)).toHaveLength(2); expect(open).toContain('sourceOf({')
    expect(app).not.toMatch(/encodeLink|encodeShare|buildMagnet/)
    expect(app.match(/encodeQr\([a-z]+\)/g)).toEqual(['encodeQr(url)', 'encodeQr(l)', 'encodeQr(link)', 'encodeQr(link)']) // does it fit, connect, join, pair
    // outside app.js only these make a link: the codec, a link that came in, sourceOf() and a plugin's own magnet reduced
    const makers = readdirSync(new URL('../js/', import.meta.url)).filter(f => f.endsWith('.js') && /\b(encodeLink|encodeShare|makeShareUrl|buildMagnet)\(/.test(readFileSync(new URL('../js/' + f, import.meta.url), 'utf8')))
    expect(makers.sort()).toEqual(['app.js', 'codec.js', 'handed.js', 'netitem.js', 'plugin-page.js'])
    // the disk page copies what the bridge gave, and nothing for such an item
    const [row] = overview({ torrents: [{ infoHash: NET, net: 'example', magnet: 'magnet:?xt=urn:btih:' + NET, files: [{ length: 5, have: 5, complete: true }] }] }).rows
    expect(row.magnet).toBe('')
    expect(app).toContain("r.t.magnet && !r.net && ib('share'")
    // a plugin and an exported file hold the id as an id, in no link
    lib.applyRemote([netDoc()])
    const e = lib.get(NET)
    const file = await unpack(await pack(await lib.snapshot()), { migrate: lib.migrate, cleanOverride: lib.cleanOverride })
    for (const out of [itemDetail(e, 'org.example.x', { files: true }), file.payload]) expect(JSON.stringify(out)).not.toMatch(/magnet:|#magnet|"magnet"/)
  })
})

/* ------------------------------------------------------------------ the library */

let lib; let backend
const load = async () => {
  vi.resetModules()
  const mod = await import('../js/library.js')
  mod.configure({ backend })
  await mod.load()
  return mod
}
beforeEach(async () => {
  vi.stubGlobal('localStorage', new MemStorage())
  backend = durable()
  lib = await load()
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('the library keeps it', () => {
  it('through a save, a load, an edit and a resume point', async () => {
    lib.applyRemote([netDoc(), torDoc()])
    expect(lib.get(NET)).toMatchObject({ net: 'example', nw: NW }); expect(lib.get(TOR)).not.toHaveProperty('net')
    lib.setProgress(NET, 1, 5, 200); lib.setOverride(NET, 0, { type: 'track', title: 'Uno' }); lib.touch(NET)
    await lib.flush()
    lib = await load()
    expect(lib.get(NET)).toMatchObject({ net: 'example', nw: NW, pos: { 1: [5, 200, expect.any(Number)] } })
    const doc = lib.wireDoc(NET)
    expect(doc).toMatchObject({ nw: NW, tr: [] }); expect(doc).not.toHaveProperty('net') // derived, never stored
    expect(lib.netOf(NET)).toBe('example'); expect(lib.netOf(TOR)).toBe(null); expect(lib.netOf(H(1))).toBe(null)
  })
  it('a stored `net` says nothing', () => {
    lib.applyRemote([torDoc({ net: 'example' })])
    expect(lib.get(TOR)).not.toHaveProperty('net')
  })
  it('a nw nobody here can read is kept as it is', () => {
    lib.applyRemote([netDoc({ nw: { n: 'Later Form', x: [1] } })])
    expect(lib.netOf(NET)).toBe(UNREAD); expect(lib.wireDoc(NET).nw).toEqual({ n: 'Later Form', x: [1] })
  })
  it.each([['here', () => lib.remove(NET)], ['on another device', () => lib.applyRemote([tomb(NET, 2000)])], ['by an import', () => lib.applyImport({ remove: [NET] })]])('removed %s and opened again from its old address, it does not come back as a torrent', async (_, remove) => {
    lib.applyRemote([netDoc(), torDoc()])
    await remove()
    expect(lib.has(NET)).toBe(false); expect(lib.netOf(NET)).toBe('example')
    lib.upsert(NET, {})
    expect(lib.get(NET)).toMatchObject({ net: 'example', nw: NW })
    lib.remove(TOR); lib.upsert(TOR, {})
    expect(lib.netOf(TOR)).toBe(null)
  })
  it('sits in a playlist, in the queue and in the song to come back to', async () => {
    lib.applyRemote([netDoc(), torDoc()])
    const { id } = await lib.createPlaylist('mix', [{ h: NET, i: 0, title: 'One', artist: '' }, { h: TOR, i: 0, title: 'x', artist: '' }])
    await lib.flush(); lib = await load()
    expect(lib.playlist(id).songs.map(s => s.h)).toEqual([NET, TOR])
    const order = newOrder('music', 1, { h: NET, i: 1 })
    const queue = queueAdd([], { h: NET, i: 0 }, 'q1')
    const back = unpackNow(packNow({ order, queue }), () => 'q1')
    expect(back.order.now).toMatchObject({ h: NET, i: 1 }); expect(back.queue[0]).toMatchObject({ h: NET, i: 0 })
    // one that cannot be fetched now is passed over and stays in the queue
    const songs = [{ id: TOR + ':0', h: TOR, i: 0 }, { id: TOR + ':1', h: TOR, i: 1 }]
    const to = next(songs, newOrder('music', 1, songs[0]), {}, s => s.h === NET ? 'away' : true, queue)
    expect(to.song.h).toBe(TOR); expect(to.queue).toEqual(queue); expect(to.gone).toBe(0)
  })
})

describe('a copy made anew from the bare id', () => {
  const bare = u => ({ h: NET, u, added: u, opened: u })
  it('does not make a torrent of the item: ours goes on, stamped past it, and is told', () => {
    lib.applyRemote([netDoc()])
    const told = vi.fn(); lib.onStamp(told)
    const u = Date.now() + 5000
    expect(lib.applyRemote([bare(u)]).applied).toEqual([NET])
    expect(lib.wireDoc(NET)).toMatchObject({ nw: NW, n: 'An Album', u: u + 1 })
    expect(told).toHaveBeenCalledWith(NET, 'normal')
    expect(lib.applyRemote([bare(u)]).applied).toEqual([]) // once is enough
  })
  it('a newer copy with nw, a removal, and a torrent\'s bare copy are taken as ever', () => {
    lib.applyRemote([netDoc(), torDoc()])
    lib.applyRemote([netDoc({ u: 2000, n: 'Renamed' }), { h: TOR, u: 2000, n: 'bare', added: 1, opened: 1 }])
    expect(lib.get(NET).n).toBe('Renamed'); expect(lib.get(TOR)).toMatchObject({ n: 'bare', u: 2000 })
    lib.applyRemote([tomb(NET, 3000)])
    expect(lib.has(NET)).toBe(false)
  })
  it('of an item removed here in this visit: it comes back with its nw, stamped past the copy, and is told', () => {
    lib.applyRemote([netDoc(), torDoc()])
    lib.remove(NET); lib.remove(TOR); lib.wireDoc(NET); lib.wireDoc(TOR)
    const told = vi.fn(); lib.onStamp(told)
    const u = Date.now() + 5000
    expect(lib.applyRemote([bare(u), { ...bare(u), h: TOR }])).toMatchObject({ applied: [NET, TOR], arrivedIds: [NET, TOR] })
    expect(lib.wireDoc(NET)).toMatchObject({ nw: NW, u: u + 1, added: u }); expect(lib.netOf(NET)).toBe('example')
    expect(lib.wireDoc(TOR)).toMatchObject({ u }); expect(lib.netOf(TOR)).toBe(null)
    expect(told.mock.calls).toEqual([[NET, 'normal']])
    // an older copy, and a removal, change nothing about it
    lib.remove(NET); lib.wireDoc(NET)
    lib.applyRemote([bare(5)]); expect(lib.has(NET)).toBe(false)
    lib.applyRemote([tomb(NET, u + 9000)]); expect(lib.has(NET)).toBe(false)
  })
  it('through sync: the bridge has the item again, and nothing goes back and forth', async () => {
    const docs = new Map([[NET, bare(Date.now() - 1000)]]); let rev = 1; const pushes = []
    const transport = {
      push: async ({ items }) => {
        pushes.push(items.map(d => d.h))
        const back = []
        for (const d of items) { const cur = docs.get(d.h); if (!cur || d.u > cur.u) { docs.set(d.h, d); rev++ } else if (canon(cur) !== canon(d)) back.push(cur) }
        return { rev, rejected: [], items: back }
      },
      pull: async () => ({ rev, items: [...docs.values()] }),
      get: async () => { throw Object.assign(new Error('none'), { status: 404 }) }
    }
    lib.applyRemote([netDoc()])
    const sync = createSync({ transport, lib, fileLists: false }); lib.onStamp((id, kind) => sync.changed(id, kind))
    await sync.connect({ available: true })
    await sync.flush()
    expect(docs.get(NET)).toMatchObject({ nw: NW, n: 'An Album' })
    expect(sync.pending).toBe(0); expect(pushes).toEqual([[NET], [NET]])
    sync.disconnect()
  })
})

describe('a bare copy made here, on a cold start at its address', () => {
  it('takes the nw, and what else only the other copy knows, stamped past both', () => {
    lib.upsert(NET, {}); lib.touch(NET); lib.setProgress(NET, 1, 5, 200); lib.upsert(TOR, {})
    const mine = lib.wireDoc(NET).u; const tor = lib.wireDoc(TOR)
    const told = vi.fn(); lib.onStamp(told)
    expect(lib.applyRemote([netDoc(), torDoc()])).toMatchObject({ applied: [NET], arrivedIds: [] })
    const now = lib.wireDoc(NET)
    expect(now).toMatchObject({ nw: NW, n: 'An Album', size: 30, pos: { 1: [5, 200, expect.any(Number)] } }); expect(now.u).toBeGreaterThan(mine)
    expect(lib.get(NET)).toMatchObject({ net: 'example', files: [{ p: '01 - One.mp3' }, {}] })
    expect(lib.wireDoc(TOR)).toEqual(tor); expect(told.mock.calls).toEqual([[NET, 'normal']])
    expect(lib.applyRemote([netDoc()]).applied).toEqual([]) // once is enough
    lib.remove(NET); lib.wireDoc(NET); lib.applyRemote([netDoc()]); expect(lib.has(NET)).toBe(false) // a removal stands
  })
})

/* ---------------------------------------------------------------- library files */

describe('library files', () => {
  const fileItem = (more = {}) => ({ h: NET, u: 5, n: 'An Album', size: 30, tr: [], added: 10, opened: 10, files: [{ p: '01 - One.mp3', l: 10 }], nw: { ...NW }, ...more })
  const opts = () => ({ migrate: lib.migrate, cleanOverride: lib.cleanOverride })
  it('goes out and comes in whole', async () => {
    lib.applyRemote([netDoc()])
    const got = await unpack(await pack(await lib.snapshot()), opts())
    expect(got.payload.items[0].nw).toEqual(NW); expect(got.payload.items[0]).not.toHaveProperty('net')
    lib.remove(NET)
    await lib.applyImport(batchOf(plan(await lib.snapshot(), got.payload)))
    expect(lib.get(NET)).toMatchObject({ nw: NW, net: 'example' })
  })
  it('takes no trackers with it; one with a nw no page writes is left out whole, and counted', () => {
    const run = nw => clean({ items: [fileItem({ nw, tr: ['wss://tracker.example.org'] })] }, { cleanOverride: x => x })
    expect(run(NW).payload.items[0]).toMatchObject({ nw: NW, tr: [] }); expect(run(NW).dropped).not.toHaveProperty('items')
    expect(run({ n: 'later', more: 1 }).payload.items[0].nw).toEqual({ n: 'later', more: 1 })
    for (const nw of [1, 'x', [], { n: 'example', d: 'x'.repeat(NW_MAX) }]) { expect(nwFits(nw)).toBe(false); expect(run(nw)).toMatchObject({ payload: { items: [] }, dropped: { items: 1 } }) }
    const plain = run(null).payload.items[0]
    expect(plain).not.toHaveProperty('nw'); expect(plain.tr).toEqual(['wss://tracker.example.org'])
  })
  it('the preview says what was left out', () => {
    const p = plan({ items: [] }, { items: [] })
    expect(JSON.stringify(previewModel(p, { parts: [], dropped: { items: 2 } }))).toContain('2 items')
  })
  it.each(['add', 'replace'])('a file makes nothing else of a torrent, nor a torrent of anything else (%s)', mode => {
    const run = (here, inFile) => batchOf(plan({ items: [here] }, { items: [inFile] }, { mode })).put[0]
    const { nw, ...bare } = fileItem({ u: 9, n: 'Newer' })
    expect(run(bare, fileItem({ u: 99, n: 'Newest' }))).not.toHaveProperty('nw')
    expect(run(fileItem(), bare)).toMatchObject({ nw, n: 'Newer' })
    expect(run(fileItem(), fileItem({ u: 9, n: 'Newer', nw: { ...nw, s: 'another' } })).nw).toEqual(nw)
  })
})

/* -------------------------------------------------- a page that knows nothing of it */

describe('the page of 0.10.2', () => {
  const old = oldPage('bridge-v0.10.2')
  // The first load transforms every file of the old page, just written to the temporary folder: seconds on a busy PC with a virus
  // scanner. Done once here, so that each test is timed for its own loads only.
  beforeAll(async () => { for (const f of ['library.js', 'libfile.js', 'libplan.js', 'playlists.js']) await old.load(f) }, 60000)
  afterAll(() => old.remove())
  const loadOld = async () => {
    const mod = await old.load('library.js')
    mod.configure({ backend })
    await mod.load()
    return mod
  }
  it('is really the older one', async () => {
    const text = JSON.stringify(Object.keys(await loadOld()))
    expect(text).not.toContain('netOf')
  })
  it('loads, plays, edits, saves and syncs the item, and this page finds it whole', async () => {
    lib.applyRemote([netDoc(), torDoc()]); await lib.flush()
    const was = await loadOld()
    expect(was.get(NET).files[0].p).toBe('01 - One.mp3')
    // what opening it there does, and what comes after
    was.upsert(NET, { n: 'An Album', tr: ['wss://tracker.example.org'] }); was.touch(NET)
    was.setProgress(NET, 0, 5, 200); was.setWatched(NET, 1, true); was.setOverride(NET, 0, { type: 'track', title: 'Uno' }); was.learn(NET, 0, { title: 'One', dur: 9 })
    expect(was.syncDocs().find(d => d.h === NET).nw).toEqual(NW)
    expect(await was.flush()).toBe(true)
    lib = await load()
    expect(lib.get(NET)).toMatchObject({ net: 'example', nw: NW, w: { 1: expect.any(Number) }, ov: { 0: { title: 'Uno' } } })
    // its document goes back through the bridge's mirror
    const there = was.wireDoc(NET)
    vi.stubGlobal('localStorage', new MemStorage()); backend = durable(); lib = await load()
    lib.applyRemote([there])
    expect(lib.get(NET)).toMatchObject({ net: 'example', nw: NW })
  })
  it('takes it from the bridge, and from a file, and gives it back', async () => {
    const was = await loadOld()
    was.applyRemote([netDoc()])
    expect(was.wireDoc(NET).nw).toEqual(NW)
    const { unpack: oldUnpack, pack: oldPack } = await old.load('libfile.js')
    const oldPlan = await old.load('libplan.js')
    const file = await oldPack(await was.snapshot())
    const got = await unpack(file, { migrate: lib.migrate, cleanOverride: lib.cleanOverride })
    expect(got.payload.items[0].nw).toEqual(NW)
    was.remove(NET)
    const back = await oldUnpack(await pack(got.payload), { migrate: was.migrate, cleanOverride: was.cleanOverride })
    await was.applyImport(oldPlan.batchOf(oldPlan.plan(await was.snapshot(), back.payload)))
    expect(was.wireDoc(NET).nw).toEqual(NW)
  })
  it('keeps it in a playlist it changes', async () => {
    const P = await old.load('playlists.js')
    const made = P.makePlaylist({ id: '_plabcdefghijkl', name: 'mix', songs: [{ h: NET, i: 0, title: 'One', artist: '' }] }).doc
    const more = P.cleanPlaylist(P.addSongs(made, [{ h: TOR, i: 0, title: 'x', artist: '' }]).doc)
    expect(P.songsOf(more).map(s => s.h)).toEqual([NET, TOR])
    lib.applyRemote([netDoc(), more])
    expect(lib.playlist('_plabcdefghijkl').songs[0]).toMatchObject({ h: NET, i: 0 })
  })
  // Two devices of this page and one of 0.10.2 on one bridge, each with a clock of its own, doing what makes, loses and brings back
  // such items. Ordinary titles must go exactly as last writer wins has them; everything must settle.
  it('at random, with two devices of this page: it settles, and no ordinary title is changed', async () => {
    let filled = 0
    for (let seed = 1; seed <= 60; seed++) {
      let x = seed * 7919; const rnd = n => { x = (x * 48271) % 2147483647; return x % n }
      vi.useFakeTimers({ toFake: ['Date'] }); let clock = 1.8e12
      const at = skew => { clock += 1 + rnd(5000); vi.setSystemTime(clock + skew) }
      const devices = []
      for (const make of [load, load, loadOld]) {
        const storage = new MemStorage(); vi.stubGlobal('localStorage', storage); backend = durable()
        devices.push({ m: await make(), storage, skew: rnd(9000) - 4500, isNew: make === load })
      }
      const bridge = new Map([[NET, netDoc({ u: 1.7e12 })], [TOR, torDoc({ u: 1.7e12 })]])
      const written = new Map([[TOR, bridge.get(TOR)]]) // the newest copy of the ordinary one anybody wrote
      const note = d => { const doc = d.m.wireDoc(TOR); if (doc && doc.u > written.get(TOR).u) written.set(TOR, doc) }
      const docs = d => [NET, TOR].map(h => d.m.wireDoc(h)).filter(Boolean)
      const sync = (d, pushFirst) => {
        vi.stubGlobal('localStorage', d.storage); at(d.skew)
        const push = () => {
          const out = docs(d); const back = []
          for (const c of out) { const cur = bridge.get(c.h); if (!cur || c.u > cur.u) bridge.set(c.h, structuredClone(c)); else if (canon(cur) !== canon(c)) back.push(structuredClone(cur)) }
          d.m.applyRemote(back, new Map(out.map(c => [c.h, c.u])))
        }
        if (pushFirst) push()
        d.m.applyRemote(structuredClone([...bridge.values()])); push()
      }
      for (let step = 0; step < 25; step++) {
        const d = devices[rnd(3)]; vi.stubGlobal('localStorage', d.storage); at(d.skew)
        const h = rnd(2) ? NET : TOR; const had = d.m.has(h)
        const what = rnd(7)
        if (what === 0) d.m.upsert(h, {})
        else if (what === 1 && had) d.m.remove(h)
        else if (what === 2 && had) d.m.setWatched(h, 0, !!rnd(2))
        else if (what === 3 && had) d.m.setProgress(h, 0, 1 + rnd(90), 200)
        else if (what === 4 && had) d.m.touch(h)
        else {
          const bare = d.isNew && d.m.has(NET) && !d.m.netOf(NET) && bridge.get(NET).nw && d.m.wireDoc(NET).u > bridge.get(NET).u // today's page keeps the bare one
          sync(d, rnd(2)); if (bare && d.m.netOf(NET)) filled++
          continue
        }
        note(d)
      }
      const known = devices.some(d => d.isNew && d.m.has(NET) && d.m.netOf(NET))
      for (let i = 0; i < 4; i++) for (const d of devices) sync(d, false)
      const end = canon([...bridge.entries()].sort()); const rest = devices.map(d => canon(docs(d)))
      for (const d of devices) sync(d, true)
      expect(canon([...bridge.entries()].sort()), 'seed ' + seed).toBe(end); expect(devices.map(d => canon(docs(d)))).toEqual(rest)
      for (const h of [NET, TOR]) for (const d of devices) { const doc = d.m.wireDoc(h); if (doc) expect(canon(doc), 'seed ' + seed).toBe(canon(bridge.get(h))) }
      expect(canon(bridge.get(TOR)), 'seed ' + seed).toBe(canon(written.get(TOR)))
      if (known) expect(!!(bridge.get(NET).nw || bridge.get(NET).x), 'seed ' + seed).toBe(true)
    }
    expect(filled).toBeGreaterThan(0) // the case this is about came up
  }, 60000)
})
