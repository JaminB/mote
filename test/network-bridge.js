// A stand-in for the network layer of the bridge, with its two test networks, as different as two can be: `example` (persons, an
// account, a line, music) and `shelf` (servers, no account, check values, films and books, no search). Scripted: what
// arrives and when is said by the test. It answers the routes themselves (request), so a test drives it in the process
// (networks, as js/bridge.js gives the calls) and a browser over HTTP. Every name in it is invented.
import { EXAMPLE, SHELF } from './network-facts.js'

const file = (name, size, more = {}) => ({ name, size, ...more })
const sound = (bitrate, duration) => ({ bitrate, vbr: false, duration, rate: 44100, depth: 16 })
export const SOURCES = {
  example: [
    { who: 'example-person', path: ['Shared', 'Private Folder', 'Music', 'Example Artist', 'Example Album'], free: true, speed: 500000, queue: 0, files: [file('01 Example Song.flac', 30000000, { audio: sound(1000, 240) }), file('02 Second Example.flac', 20000000, { audio: sound(990, 200) }), file('cover.jpg', 200000)] },
    { who: 'other-person', path: ['Music', 'Example Artist'], free: false, speed: null, queue: 7, files: [file('Example Song.mp3', 9000000, { audio: sound(320, 241) }), file('Poor Example.mp3', 3000000, { audio: sound(128, 241) })] }
  ],
  shelf: [
    { who: 'shelf.example.org', path: ['Old Films'], files: [file('Example Film.mp4', 700000000)] },
    { who: 'shelf.example.org', path: ['Books', 'Example Reader'], files: [file('Example Book.m4b', 90000000)] }
  ]
}
const SOUND = /\.(flac|mp3|m4a|m4b|ogg|opus|wav)$/

export function createNetworkBridge ({ sources = SOURCES, drivers = [EXAMPLE, SHELF], batch = 100, unsearched = false } = {}) {
  let made = 0
  const handle = kind => `n${kind}_${String(++made).padStart(22, '0')}`
  const keys = new Map() // `for` -> { of: thing -> handle, things: handle -> thing }
  const keyed = k => keys.get(k) || keys.set(k, { of: new Map(), things: new Map() }).get(k)
  const give = (k, kind, what) => {
    const m = keyed(k); const name = kind + JSON.stringify(what)
    if (!m.of.has(name)) { const h = handle(kind); m.of.set(name, h); m.things.set(h, what) }
    return m.of.get(name)
  }
  // where the bridge makes the name (makesName) nothing is connected, and no login is there, until a search says `first`
  const states = new Map(drivers.map(d => [d.id, d.makesName ? 'off' : 'ready']))
  // `search` of each network: what a page last said of it. A test of something else has it said already
  const allowed = new Set(unsearched ? [] : drivers.map(d => d.id))
  const searches = new Map()
  const items = new Map() // info-hash -> item
  const fetching = new Map() // `${h}:${i}` -> the row of `_dl`
  const log = []
  // accounts: scripted too. waiting: names with a made password that wait; accept: what the network does with the next login
  const accounts = new Map(drivers.filter(d => d.account !== 'none' && !d.makesName).map(d => [d.id, { kind: 'kept', user: 'example-owner', pass: 'made-by-the-bridge' }]))
  const more = new Map(drivers.map(d => [d.id, d.makesName ? { why: 'first-use' } : {}])) // what else GET /net says of it
  let clock = 1000
  // links of `example`, as bridge/API.md says: example://<who>/<folder>/…/<file>, a folder with a `/` at its end
  const escape = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  const unescape = s => { try { return decodeURIComponent(s) } catch { return s } }
  const linkOf = (who, path, name) => `example://${[who, ...path].map(escape).join('/')}/${name ? escape(name) : ''}`
  function readLink (text) {
    const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(String(text))
    if (!m) return { status: 400, error: 'link' }
    const d = drivers.find(x => x.link?.scheme === m[1].toLowerCase())
    if (!d) return { status: 404, error: 'no-driver' }
    const folder = m[2].endsWith('/')
    const parts = m[2].replace(/\/$/, '').split('/').map(unescape)
    if (parts.length < 2 || parts.some(p => !p || p === '.' || p === '..')) return { status: 400, error: 'link' }
    const [who, ...path] = parts
    if ([...accounts].some(([id, a]) => id === d.id && a.user === who)) return { status: 409, error: 'own' }
    const name = folder ? null : path.pop()
    return { network: d.id, says: d.link.says, folder, from: d.link.says === 'what' ? null : who, name: name || path.at(-1) || who, link: linkOf(who, path, name), who, path, file: name }
  }
  const b = {
    accounts,
    more,
    uploading: [], // GET /net/{id}/uploads `now`: { id, as, sent, length, speed }
    sum: { albums: 2, songs: 21, bytes: 600000000, left: 0, why: null }, // GET /net/{id}/shared/summary
    shared: [], // GET /net/{id}/shared: { h, i, as, length, state }; what a test puts here is what is there
    leftArtists: new Set(),
    /** What nobody can tell of; `all` stands for exactly these songs. */
    untold () { const r = b.shared.filter(x => x.state === 'untold'); const hs = new Set(r.map(x => x.h)); return { items: hs.size, albums: hs.size, songs: r.length, bytes: r.reduce((n, x) => n + x.length, 0), all: r.map(x => x.h.slice(0, 4) + x.i).join('-') } },
    names: {}, // what the page told, by item
    own: true, // the page is on the bridge's own computer
    accept: 'ready', // or 'connecting', or [state, more]
    /** The network answers, or its state changes: `since` goes on. */
    turn (id, state, say = {}) { if (state === 'ready') delete accounts.get(id)?.asked; states.set(id, state); more.set(id, { ...say, since: ++clock }) },
    log,
    moved: [],
    fail: null, // the next answer: { status, error, retry }
    batch, // rows that have arrived when a search begins
    states,
    sources,
    searches,
    items,
    row: (k, net, s, f) => ({ file: give(k, 'f', [net, s.path, f.name]), from: give(k, 'p', [net, s.who]), folder: give(k, 'd', [net, s.path]), name: f.name, path: s.path, size: f.size, ext: f.name.split('.').pop(), audio: f.audio || { bitrate: null, vbr: null, duration: null, rate: null, depth: null }, free: s.free ?? null, speed: s.speed ?? null, queue: s.queue ?? null, checked: net === 'shelf', fromName: s.who }),
    /** Rows that arrive later; done: nothing more does. */
    arrive (sid, n = Infinity, done = false) { const s = searches.get(sid); s.here = Math.min(s.rows.length, s.here + n); s.done ||= done },
    /** GET /net, and `_net` of the stream. */
    net: () => ({ networks: drivers.map(d => ({ id: d.id, on: states.get(d.id) !== 'off', state: states.get(d.id), why: null, whyUser: null, since: 1000, retryAt: null, via: 'direct', search: allowed.has(d.id), account: accounts.has(d.id) ? { kind: b.kind || accounts.get(d.id).kind, user: accounts.get(d.id).user, accepted: !accounts.get(d.id).asked, ...(accounts.get(d.id).auto && { auto: true }) } : null, share: { on: (accounts.has(d.id) || d.account === 'none') && (accounts.get(d.id)?.share ?? d.shares.length > 0), saved: true, why: null, files: 21 }, ...more.get(d.id) })) }),
    /** `_dl` of the stream. */
    dl () {
      const by = new Map()
      for (const [k, f] of fetching) { const h = k.slice(0, 40); by.set(h, [...by.get(h) || [], f]) }
      return { at: 1, down: 0, up: 0, held: 0, moved: b.moved, items: [...by].map(([h, files]) => ({ infoHash: h, name: items.get(h).name, net: items.get(h).net, state: 'live', peers: 1, down: 0, up: 0, have: 0, length: 1, more: 0, files })) }
    },
    /** One file of the bridge's list: { status, have, place, why, down, eta }; 'whole' or 'dropped' takes it off the list. */
    file (h, i, next) {
      const f = items.get(h).files[i]
      if (next === 'whole') { f.have = f.length; f.complete = true } else if (next === 'dropped') f.mode = 'stream'
      if (typeof next === 'string') return fetching.delete(h + ':' + i)
      Object.assign(fetching.get(h + ':' + i), next)
      if (next.have != null) f.have = next.have
    },
    request (method, path, body = {}) {
      log.push({ method, path, body })
      const no = (status, error, retry = 0) => ({ status, retry, json: { error } })
      if (b.fail) { const f = b.fail; b.fail = null; return no(f.status, f.error || '', f.retry) }
      const url = new URL('http://x' + path)
      const [, , one, two] = url.pathname.split('/')
      if (url.pathname === '/net/drivers') return { status: 200, json: { drivers } }
      if (url.pathname === '/net') return { status: 200, json: b.net() }
      if (url.pathname === '/net/link') {
        const r = readLink(body.link)
        if (r.error) return no(r.status, r.error)
        return { status: 200, json: Object.fromEntries(['network', 'says', 'folder', 'from', 'name', 'link'].map(k => [k, r[k]])) }
      }
      const up = /^\/net\/([a-z0-9]+)\/uploads$/.exec(url.pathname)
      if (up) return { status: 200, json: { now: b.uploading, waiting: 0, today: { songs: 0, people: 0 }, week: { songs: 0, people: 0 } } }
      const linked = /^\/t\/([0-9a-f]{40})(?:\/(\d+))?\/link$/.exec(url.pathname)
      if (linked) {
        const item = items.get(linked[1])
        if (!item) return no(404, 'unknown')
        const path = item.nw.d.split('/'); const f = linked[2] === undefined ? null : item.files[+linked[2]]?.path.split('/').pop()
        if ([...accounts].some(([id, a]) => id === item.net && a.user === item.nw.s)) return no(409, 'own')
        if (!drivers.find(d => d.id === item.net)?.link) return no(409, 'no-link')
        return { status: 200, json: { network: item.net, says: 'where', folder: !f, from: item.nw.s, name: f || path.at(-1), link: linkOf(item.nw.s, path, f) } }
      }
      const known = v => keyed(body.for).things.get(v)
      const open = net => states.get(net) === 'ready' ? null : no(409, states.get(net))
      if (one === 'search') {
        const s = searches.get(two)
        if (!s) return no(404, 'unknown')
        if (method === 'DELETE') { searches.delete(two); return { status: 204, json: null } }
        const after = +url.searchParams.get('after'); const rows = s.rows.slice(after, Math.min(s.here, after + +url.searchParams.get('limit')))
        return { status: 200, json: { items: rows, next: after + rows.length, done: s.done && after + rows.length >= s.here, cut: 0, people: new Set(rows.map(r => r.from)).size } }
      }
      if (one === 'browse' && body.link !== undefined) {
        if (!b.own) return no(403, 'not-this-computer')
        const r = readLink(body.link)
        if (r.error) return no(r.status, r.error)
        const net = drivers.find(d => d.id === r.network)
        if (r.says === 'what') return no(400, 'no-list')
        if (body.first !== undefined && body.first !== 'pressed') return no(400, 'first')
        if (body.first && net.makesName && states.get(net.id) !== 'ready') {
          if (states.get(net.id) === 'off' && more.get(net.id).why !== 'first-use') return no(409, 'off')
          if (!accounts.has(net.id)) accounts.set(net.id, { kind: 'kept', user: 'example-made' + ++made, pass: 'made-by-the-bridge', auto: true, share: false })
          b.turn(net.id, 'ready')
        }
        if (open(net.id)) return open(net.id)
        const all = sources[net.id].filter(x => x.who === r.who)
        if (!all.length) return no(502, 'unreachable')
        const s = all.find(x => x.path.join('/') === r.path.join('/'))
        if (!s) return no(404, 'gone')
        const files = s.files.map(f => b.row(body.for, net.id, s, f))
        const page = b.page || 500
        return { status: 200, json: { folder: give(body.for, 'd', [net.id, s.path]), from: give(body.for, 'p', [net.id, s.who]), fromName: s.who, name: s.path.at(-1), path: s.path.slice(0, -1), folders: [], files: files.slice(0, page), next: page < files.length ? 'x' + page : null, linked: files.find(f => f.name === r.file) || null } }
      }
      if (one === 'browse') {
        const at = body.network ? [body.network, null] : known(body.at)
        if (!at) return no(404, 'unknown')
        const [net, where] = at
        if (open(net)) return open(net)
        // a source's handle: that person's folders alone
        const all = typeof where === 'string' ? sources[net].filter(x => x.who === where) : sources[net]
        const inside = Array.isArray(where) ? all.filter(s => s.path.join('/') === where.join('/')) : []
        const s = inside[0] || all[0]
        const list = { folder: give(body.for, 'd', [net, inside.length ? where : ['']]), from: give(body.for, 'p', [net, s.who]), fromName: s.who, name: inside.length ? s.path.at(-1) : b.topName || '', path: inside.length ? s.path.slice(0, -1) : [], next: null, folders: [] }
        const files = inside.flatMap(x => x.files.map(f => b.row(body.for, net, x, f)))
        const from = body.after ? parseInt(body.after.slice(1)) : 0; const page = b.page || 500
        if (!inside.length) list.folders = all.map(x => ({ folder: give(body.for, 'd', [net, x.path]), name: x.path.at(-1), files: x.files.length }))
        return { status: 200, json: { ...list, files: files.slice(from, from + page), next: from + page < files.length ? 'x' + (from + page) + (b.cursor || '') : null } }
      }
      if (one === 'items') {
        const asked = body.folder ? [known(body.folder)] : (body.files || []).map(known)
        if (!asked.length || asked.some(x => !x)) return no(404, 'unknown')
        const [net, where] = asked[0]
        if (open(net)) return open(net)
        if (asked.some(x => x[1].join() !== where.join())) return no(400, 'one-folder')
        const s = sources[net].find(x => x.path.join() === where.join())
        const meant = body.folder ? s.files : s.files.filter(f => asked.some(x => x[2] === f.name))
        if (body.count !== meant.length || body.size !== meant.reduce((n, f) => n + f.size, 0)) return no(409, 'changed')
        const h = [...net + where.join()].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(40, 'a')
        const list = [...s.files].sort((x, y) => x.name < y.name ? -1 : 1)
        const item = items.get(h) || { infoHash: h, name: s.path.at(-1), magnet: '', net, state: 'live', length: list.reduce((n, f) => n + f.size, 0), files: list.map((f, index) => ({ index, path: s.path.at(-1) + '/' + f.name, length: f.size, mode: 'stream', have: 0 })), nw: { n: net, s: s.who, d: s.path.join('/'), k: 'k'.repeat(22) } }
        items.set(h, item)
        for (const f of item.files) {
          if (!body.folder && !asked.some(x => x[2] === f.path.split('/').pop())) continue
          if (body.mode !== 'stream') f.mode = body.mode
          if (f.have < f.length && !fetching.has(h + ':' + f.index)) fetching.set(h + ':' + f.index, { index: f.index, path: f.path, length: f.length, have: 0, mode: f.mode, why: body.mode, status: 'asking', down: 0, eta: null })
        }
        return { status: 200, json: structuredClone(item) }
      }
      if (one === 'shared') {
        const three = url.pathname.split('/')[4]
        if (two === 'names') { Object.assign(b.names, body); return { status: 200, json: { taken: Object.keys(body).length, saved: true } } }
        if (two === 'vouch') {
          if (!b.own) return no(403, 'not-this-computer')
          const waits = b.shared.filter(r => r.state === 'untold' && (!body.h || (r.h === body.h && (!body.files || body.files.includes(r.i)))))
          if (body.h ? body.files && waits.length !== body.files.length : body.all !== b.untold().all) return no(409, 'changed')
          for (const r of waits) r.state = 'shared'
          return { status: 200, json: { items: new Set(waits.map(r => r.h)).size, songs: waits.length } }
        }
        if (two === 'looked') { b.sum.why = null; return { status: 204, json: null } }
        if (body.share === true && !b.own) return no(403, 'not-this-computer')
        // a song is its own artist's and its album's; capitals and spaces do not matter
        const form = s => s.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ')
        const by = r => { const it = b.names[r.h]; return [it?.files?.[r.i]?.artist, it?.artist].filter(Boolean).map(form) }
        const out = r => by(r).some(a => b.leftArtists.has(a))
        if (two === 'artist') {
          const a = form(body.artist)
          if (a === 'unknown artist') return no(409, 'no-artist')
          if (body.share) b.leftArtists.delete(a); else b.leftArtists.add(a)
          const its = b.shared.filter(r => by(r).includes(a)); const took = its.filter(r => ['shared', 'untold'].includes(r.state)).length
          for (const r of its) if (['shared', 'left', 'untold'].includes(r.state) && !r.alone) r.state = out(r) ? 'left' : 'shared'
          return { status: 200, json: { saved: true, ...(!body.share && { took }) } }
        }
        const meant = b.shared.filter(r => r.h === two && (three === undefined || r.i === +three))
        if (body.share && (three === undefined ? meant.length && meant.every(out) : meant.some(out))) return no(409, 'artist-left')
        for (const r of meant) if (['shared', 'left', 'untold'].includes(r.state)) { r.alone = !body.share; r.state = r.alone || out(r) ? 'left' : 'shared' }
        return { status: 200, json: { saved: true } }
      }
      const net = drivers.find(d => d.id === one)
      if (!net) return no(404, 'no-driver')
      if (two === 'search') {
        if (!net.can.includes('search')) return no(400, 'no-search')
        if (!allowed.has(one)) return no(409, 'no-search')
        if (body.first && net.makesName && states.get(one) !== 'ready') {
          if (states.get(one) === 'off' && more.get(one).why !== 'first-use') return no(409, 'off')
          if (!accounts.has(one) && !b.own) return no(403, 'not-this-computer')
          if (!accounts.has(one)) accounts.set(one, { kind: 'kept', user: 'example-made' + ++made, pass: 'made-by-the-bridge', auto: true, share: false })
          b.turn(one, 'ready')
        }
        if (open(one)) return open(one)
        const words = body.q.toLowerCase().split(/\s+/)
        const rows = sources[one].flatMap(s => s.files.filter(f => (body.kind === 'any' || SOUND.test(f.name)) && words.some(w => (s.path.join(' ') + ' ' + f.name).toLowerCase().includes(w))).map(f => b.row(body.for, one, s, f)))
        const sid = handle('s')
        searches.set(sid, { rows, here: Math.min(b.batch, rows.length), done: b.batch >= rows.length })
        return { status: 200, json: { search: sid } }
      }
      if (method === 'PUT' && !two) {
        if (body.asked === true) { if (!b.own) return no(403, 'not-this-computer'); delete more.get(one).first; return { status: 200, json: b.net().networks.find(n => n.id === one) } }
        if (typeof body.search === 'boolean') {
          if (!b.own) return no(403, 'not-this-computer')
          if (body.search && !net.can.includes('search')) return no(400, 'search')
          if (body.search) allowed.add(one); else allowed.delete(one)
        }
        if (net.makesName && body.on === true && !accounts.has(one)) {
          b.turn(one, 'off', { why: 'first-use' })
          return { status: 200, json: b.net().networks.find(n => n.id === one) }
        }
        if (body.on === true && net.account === 'none' && body.seen !== true) return no(400, 'seen')
        if (typeof body.share === 'boolean') { if (!accounts.has(one)) return no(409, 'signed-out'); accounts.get(one).share = body.share }
        // signed out: a typed login that was not taken is forgotten, a name with a made password stays
        if (body.on === false && accounts.get(one)?.asked && accounts.get(one).kind !== 'kept') { const { was } = accounts.get(one); if (was) accounts.set(one, was); else accounts.delete(one) }
        if (typeof body.on === 'boolean') b.turn(one, !body.on ? 'off' : net.account !== 'none' && !accounts.has(one) ? 'signed-out' : 'ready')
        return { status: 200, json: b.net().networks.find(n => n.id === one) }
      }
      if (two === 'shared' && !url.pathname.endsWith('/summary')) {
        const from = +(url.searchParams.get('after') || 0); const to = from + +url.searchParams.get('limit')
        return { status: 200, json: { items: b.shared.slice(from, to).map(({ h, i, as, length, state }) => ({ h, i, as, length, state })), next: to < b.shared.length ? String(to) : null } }
      }
      if (two === 'shared') return net.shares.length ? { status: 200, json: { ...b.sum, untold: b.untold() } } : no(400, 'share')
      if (two === 'signin') { if (['off', 'signed-out', 'stopped'].includes(states.get(one))) return no(409, states.get(one)); b.turn(one, 'ready'); return { status: 202, json: { state: 'connecting' } } }
      if (two === 'account') {
        const three = url.pathname.split('/')[4]
        if (!b.own) return no(403, 'not-this-computer')
        if (three === 'name') return { status: 200, json: { user: 'example-name' + ++made } }
        if (three === 'show') return accounts.get(one)?.kind === 'kept' ? { status: 200, json: { pass: accounts.get(one).pass } } : no(404, 'no-account')
        if (method === 'DELETE') { accounts.delete(one); b.turn(one, 'off'); return { status: 204, json: null } }
        const fits = { own: ['kind', 'pass', 'share', 'user'], kept: ['kind', 'make', 'share', 'user'], fresh: ['kind', 'share'] }[body.kind]
        if (Object.keys(body).sort().join() !== fits?.join()) return no(400, 'key')
        if (states.get(one) === 'stopped') return no(409, 'stopped')
        const now = accounts.get(one); const was = now?.asked ? now.was : now
        accounts.set(one, { asked: true, was, kind: body.kind, user: body.user || 'example-fresh' + ++made, pass: body.pass || 'made-by-the-bridge', share: body.share })
        const [state, say] = [b.accept].flat()
        b.turn(one, state, say)
        return { status: 202, json: { state: 'connecting' } }
      }
      return no(404, 'unknown')
    }
  }
  const call = async (method, path, body) => {
    const r = b.request(method, path, body)
    if (r.status >= 300) throw Object.assign(new Error(r.json?.error || ''), { status: r.status, retry: r.retry })
    return structuredClone(r.json)
  }
  // the calls as js/bridge.js names them
  b.networks = {
    drivers: () => call('GET', '/net/drivers'),
    get: () => call('GET', '/net'),
    on: (id, seen) => call('PUT', `/net/${id}`, { on: true, ...(seen && { seen: true }) }),
    off: id => call('PUT', `/net/${id}`, { on: false }),
    account: (id, body) => call('PUT', `/net/${id}/account`, body),
    name: id => call('POST', `/net/${id}/account/name`),
    show: id => call('POST', `/net/${id}/account/show`),
    share: (id, on) => call('PUT', `/net/${id}`, { share: on }),
    allow: (id, search) => call('PUT', `/net/${id}`, { search }),
    asked: id => call('PUT', `/net/${id}`, { asked: true }),
    sum: id => call('GET', `/net/${id}/shared/summary`),
    looked: () => call('POST', '/net/shared/looked'),
    shared: (id, after = '', limit = 500) => call('GET', `/net/${id}/shared?after=${after}&limit=${limit}`),
    leave: (at, share) => call('PUT', '/net/shared/' + at.join('/'), { share }),
    leaveArtist: (artist, share) => call('PUT', '/net/shared/artist', { artist, share }),
    vouch: what => call('POST', '/net/shared/vouch', what),
    names: body => call('PUT', '/net/shared/names', body),
    again: id => call('POST', `/net/${id}/signin`),
    uploads: id => call('GET', `/net/${id}/uploads`),
    forget: id => call('DELETE', `/net/${id}/account`),
    search: (id, body) => call('POST', `/net/${id}/search`, body),
    results: (sid, { after, limit, wait }) => call('GET', `/net/search/${sid}?after=${after}&limit=${limit}&wait=${wait}`),
    close: sid => call('DELETE', `/net/search/${sid}`),
    browse: body => call('POST', '/net/browse', body),
    link: link => call('POST', '/net/link', { link }),
    linkOf: (h, i = null) => call('GET', `/t/${h}${i == null ? '' : '/' + i}/link`),
    items: body => call('POST', '/net/items', body)
  }
  return b
}
