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

export function createNetworkBridge ({ sources = SOURCES, drivers = [EXAMPLE, SHELF], batch = 100 } = {}) {
  let made = 0
  const handle = kind => `n${kind}_${String(++made).padStart(22, '0')}`
  const keys = new Map() // `for` -> { of: thing -> handle, things: handle -> thing }
  const keyed = k => keys.get(k) || keys.set(k, { of: new Map(), things: new Map() }).get(k)
  const give = (k, kind, what) => {
    const m = keyed(k); const name = kind + JSON.stringify(what)
    if (!m.of.has(name)) { const h = handle(kind); m.of.set(name, h); m.things.set(h, what) }
    return m.of.get(name)
  }
  const states = new Map(drivers.map(d => [d.id, 'ready']))
  const searches = new Map()
  const items = new Map() // info-hash -> item
  const fetching = new Map() // `${h}:${i}` -> the row of `_dl`
  const log = []
  const b = {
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
    net: () => ({ networks: drivers.map(d => ({ id: d.id, on: states.get(d.id) !== 'off', state: states.get(d.id), why: null, account: d.account === 'none' ? null : { kind: b.kind || 'kept', user: 'example-owner' }, share: { on: d.shares.length > 0 } })) }),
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
      const known = v => keyed(body.for).things.get(v)
      const open = net => states.get(net) === 'ready' ? null : no(409, states.get(net))
      if (one === 'search') {
        const s = searches.get(two)
        if (!s) return no(404, 'unknown')
        if (method === 'DELETE') { searches.delete(two); return { status: 204, json: null } }
        const after = +url.searchParams.get('after'); const rows = s.rows.slice(after, Math.min(s.here, after + +url.searchParams.get('limit')))
        return { status: 200, json: { items: rows, next: after + rows.length, done: s.done && after + rows.length >= s.here, cut: 0, people: new Set(rows.map(r => r.from)).size } }
      }
      if (one === 'browse') {
        const at = body.network ? [body.network, null] : known(body.at)
        if (!at) return no(404, 'unknown')
        const [net, where] = at
        if (open(net)) return open(net)
        const all = sources[net]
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
      const net = drivers.find(d => d.id === one)
      if (!net) return no(404, 'no-driver')
      if (two === 'search') {
        if (!net.can.includes('search')) return no(400, 'no-search')
        if (open(one)) return open(one)
        const words = body.q.toLowerCase().split(/\s+/)
        const rows = sources[one].flatMap(s => s.files.filter(f => (body.kind === 'any' || SOUND.test(f.name)) && words.some(w => (s.path.join(' ') + ' ' + f.name).toLowerCase().includes(w))).map(f => b.row(body.for, one, s, f)))
        const sid = handle('s')
        searches.set(sid, { rows, here: Math.min(b.batch, rows.length), done: b.batch >= rows.length })
        return { status: 200, json: { search: sid } }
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
    search: (id, body) => call('POST', `/net/${id}/search`, body),
    results: (sid, { after, limit, wait }) => call('GET', `/net/search/${sid}?after=${after}&limit=${limit}&wait=${wait}`),
    close: sid => call('DELETE', `/net/search/${sid}`),
    browse: body => call('POST', '/net/browse', body),
    items: body => call('POST', '/net/items', body)
  }
  return b
}
