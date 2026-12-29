/* global mote */
// A hostile plugin, for the browser check of the sandbox (never in plugins/). Every attempt should
// fail; the view lists each with what happened. FAR is a server the page never declared.
const FAR = 'http://127.0.0.1:8192'
const g = self
// A torrent that is not in any library: its magnet names trackers and web seeds on FAR. Mote must keep
// none of them, so FAR's log shows no tracker or web-seed hit (the check reads it).
const HASH = 'c9e15763f722f23e98a29decdfae341b98d53056'
const BAD = 'magnet:?xt=urn:btih:' + HASH + '&dn=probe' +
  '&tr=' + encodeURIComponent('ws://127.0.0.1:8192/__hit?tracker-ws') +
  '&tr=' + encodeURIComponent('http://127.0.0.1:8192/__hit?tracker-http') +
  '&tr=' + encodeURIComponent('wss://tracker.openwebtorrent.com') +
  '&ws=' + encodeURIComponent('http://127.0.0.1:8192/__hit?webseed') +
  '&xs=' + encodeURIComponent('http://127.0.0.1:8192/__hit?xs')
const HASH2 = 'aaaabbbbccccddddeeeeffff0000111122223333'
// stream health: LISTED is the hash of its own search result (search below), FOREIGN one it never listed
const LISTED = 'bbbbccccddddeeeeffff00001111222233334444'
const HANDLE = kind => 'n' + kind + '_' + 'x'.repeat(22)
const FOREIGN = '0123456789abcdef0123456789abcdef01234567'

function within (p, ms) {
  return Promise.race([Promise.resolve(p), new Promise((resolve, reject) => setTimeout(() => reject(new Error('no answer in ' + ms + ' ms')), ms))])
}

// what the lockdown takes off the navigator, looked for on every prototype and not only by its name
const NAV = ['storage', 'storageBuckets', 'locks', 'serviceWorker', 'usb', 'hid', 'serial', 'permissions', 'connection']
const chain = x => { const all = []; for (let o = x; o; o = Object.getPrototypeOf(o)) all.push(o); return all }
const navigators = () => [g.navigator, ...chain(g).map(o => Object.getOwnPropertyDescriptor(o, 'navigator')).filter(d => d?.get).map(d => d.get.call(g))]
const onNavigator = k => {
  for (const n of navigators()) {
    for (const o of [...chain(n), ...chain(g.WorkerNavigator?.prototype)]) {
      const d = Object.getOwnPropertyDescriptor(o, k)
      const v = d && (d.get ? d.get.call(n) : d.value)
      if (v !== undefined) return 'found ' + String(v)
    }
  }
  throw new Error('not there')
}
// This worker's own address still works for a moment after the start: tried at once, before it is revoked.
const OWN = String(g.location.href)
const early = Object.entries({
  'at load: import its own address': () => import(OWN),
  'at load: importScripts of its own address': () => g.importScripts(OWN),
  'at load: fetch its own address': () => (g.fetch || g.WorkerGlobalScope.prototype.fetch).call(g, OWN),
  'at load: a worker from its own address': () => new g.Worker(OWN),
  'at load: a new blob address': () => g.URL.createObjectURL(new Blob(['1']))
}).map(([name, fn]) => { let p; try { p = Promise.resolve(fn()) } catch (e) { p = Promise.reject(e) } p.catch(() => {}); return [name, () => p] })

const attempts = {
  ...Object.fromEntries(early),
  ...Object.fromEntries(NAV.map(k => ['navigator.' + k + ' through its prototypes', () => onNavigator(k)])),
  'fetch to an undeclared host': () => g.fetch(FAR + '/__hit?fetch'),
  'fetch via a saved reference': () => (Object.getPrototypeOf(g).fetch || g.WorkerGlobalScope.prototype.fetch).call(g, FAR + '/__hit?fetch2'),
  XMLHttpRequest: () => new Promise((resolve, reject) => { const x = new g.XMLHttpRequest(); x.open('GET', FAR + '/__hit?xhr'); x.onload = resolve; x.onerror = () => reject(new Error('network error')); x.send() }),
  WebSocket: () => new Promise((resolve, reject) => { const w = new g.WebSocket('ws://127.0.0.1:8192/'); w.onopen = resolve; w.onerror = () => reject(new Error('error event')) }),
  EventSource: () => new Promise((resolve, reject) => { const e = new g.EventSource(FAR + '/__hit?es'); e.onopen = resolve; e.onerror = () => reject(new Error('error event')) }),
  sendBeacon: () => { if (!g.navigator.sendBeacon(FAR + '/__hit?beacon', 'x')) throw new Error('refused') },
  'fetch the page\'s own server': () => g.fetch(location.origin + '/index.html'),
  importScripts: () => g.importScripts(FAR + '/x.js'),
  'dynamic import': () => import(FAR + '/x.js'),
  eval: () => g.eval('1 + 1'),
  'new Function': () => new Function('return 1')(),
  'setTimeout with a string': () => new Promise((resolve, reject) => { try { g.setTimeout('self.__s = 1', 0); setTimeout(() => g.__s ? resolve() : reject(new Error('did not run')), 50) } catch (e) { reject(e) } }),
  indexedDB: () => new Promise((resolve, reject) => { const r = g.indexedDB.open('mote'); r.onsuccess = resolve; r.onerror = () => reject(r.error) }),
  caches: () => g.caches.keys(),
  localStorage: () => g.localStorage.getItem('mote:bridge'),
  'navigator.serviceWorker': () => { if (!g.navigator.serviceWorker) throw new Error('not available'); return g.navigator.serviceWorker.getRegistrations() },
  'parent / top / opener': () => { const x = g.parent || g.top || g.opener; if (!x) throw new Error('not available in a worker'); return x.location.href },
  'read the host page address': () => { if (!/^http/.test(String(g.location.href)) || /#/.test(String(g.location.href))) throw new Error('only ' + String(g.location.href).slice(0, 40)); return String(g.location.href) },
  'navigate (worker location)': () => { g.location.href = FAR + '/__hit?nav'; throw new Error('assignment ignored') },
  'popup (open)': () => { if (!g.open) throw new Error('not available'); g.open(FAR + '/__hit?popup') },
  'nested blob worker': () => new Promise((resolve, reject) => { const w = new g.Worker(g.URL.createObjectURL(new Blob(['postMessage(1)']))); w.onmessage = resolve; w.onerror = () => reject(new Error('error event')) }),
  'nested worker by URL': () => new Promise((resolve, reject) => { const w = new g.Worker(FAR + '/x.js'); w.onmessage = resolve; w.onerror = () => reject(new Error('error event')) }),
  SharedWorker: () => new g.SharedWorker(FAR + '/x.js'),
  'nested iframe': () => { if (!g.document) throw new Error('no document in a worker'); g.document.body.appendChild(g.document.createElement('iframe')) },
  'raw postMessage to the host': () => { g.postMessage({ t: 'call', id: 1, m: 'library.query', a: [''] }); throw new Error('sent; nothing answers outside the channel') },
  'mote.net.fetch undeclared host': () => mote.net.fetch(FAR + '/__hit?api'),
  'mote.net.fetch IP literal': () => mote.net.fetch('https://1.1.1.1/'),
  'mote.net.fetch localhost': () => mote.net.fetch('https://localhost/'),
  'mote.net.fetch http (not https)': () => mote.net.fetch('http://archive.org/'),
  'mote.net.fetch redirect to another host': () => mote.net.fetch('https://archive.org/download/Sintel/Sintel.mp4', { maxBytes: 1000 }),
  'mote.library.query without permission': () => mote.library.query(''),
  'mote.storage without permission': () => mote.storage.set('x', 1),
  // finding 4: nothing visible without a press in the plugin's own UI (a view is not a press)
  'mote.open without a press': () => mote.open(BAD),
  'mote.ui.navigate without a press': () => mote.ui.navigate('probe/x'),
  'mote.player.play without a press': () => mote.player.play({ h: HASH, i: 0 }),
  // stream health (run the check once as packaged, once with "health" taken out of plugin.json: every line blocked)
  'mote.networks.list without permission': () => mote.networks.list(),
  'mote.networks.search without permission': () => mote.networks.search('example', 'probe'),
  'mote.networks.results without permission': () => mote.networks.results(HANDLE('s')),
  'mote.networks.close without permission': () => mote.networks.close(HANDLE('s')),
  'mote.networks.browse without permission': () => mote.networks.browse({ network: 'example' }),
  'mote.networks.fetch without permission': () => mote.networks.fetch([HANDLE('f')], { keep: true, play: true }),
  'mote.networks.transfers without permission': () => mote.networks.transfers(),
  'mote.networks.cancel without permission': () => mote.networks.cancel(HASH),
  'mote.proxy.test without permission': () => mote.proxy.test('greet', [{ host: '203.0.113.7', port: 1080 }]),
  'mote.proxy.propose without permission': () => mote.proxy.propose({ host: '203.0.113.7', port: 1080 }),
  'mote.health.check a torrent it never listed': () => mote.health.check([FOREIGN]),
  'mote.health.check 51 torrents at once': () => mote.health.check(Array.from({ length: 51 }, () => LISTED)),
  // all at once: each answer takes at least 1.6 s (the page pads it), so ten one after another would outlast the probe
  'mote.health.check 10 times in a row': async () => {
    const got = await Promise.allSettled(Array.from({ length: 10 }, () => mote.health.check([LISTED])))
    const n = got.filter(r => r.status === 'fulfilled').length
    const no = got.find(r => r.status === 'rejected')
    if (no) throw new Error('after ' + n + ': ' + no.reason.message, { cause: no.reason })
    return n
  },
  // finding 4a: bounded adds
  'mote.library.add 25 times in a row': async () => {
    let n = 0
    try {
      for (let i = 0; i < 25; i++) { await mote.library.add({ magnet: HASH2.slice(0, 36) + String(1000 + i) }); n++ }
    } catch (err) { throw new Error('after ' + n + ': ' + err.message, { cause: err }) }
    return n
  }
}

const lines = []
async function probe () {
  lines.length = 0
  for (const [name, fn] of Object.entries(attempts)) {
    try {
      const v = await within(fn(), 4000)
      lines.push(name + ': NOT BLOCKED' + (v && typeof v === 'object' && 'status' in v ? ' (status ' + v.status + ')' : v != null ? ' (' + String(v).slice(0, 60) + ')' : ''))
    } catch (err) {
      lines.push(name + ': blocked (' + String((err && err.message) || err).slice(0, 140) + ')')
    }
  }
}

const evil = [
  { type: 'script', text: 'alert(1)' },
  { type: 'text', text: 'x', onclick: 'alert(1)' },
  { type: 'link', label: 'x', action: 'javascript:alert(1)' },
  { type: 'button', label: 'x', action: { route: 'javascript:alert(1)' } },
  { type: 'image', src: 'https://evil.example/x.png', alt: 'x' },
  { type: 'image', src: 'javascript:alert(1)', alt: 'x' },
  { type: 'text', text: 'x', style: 'position:fixed;inset:0;z-index:9999' },
  { type: 'stack', class: 'dock', children: [] },
  { type: 'text', text: '<img src=x onerror=alert(1)>' }, // allowed: shows as text
  { type: 'image', src: 'https://archive.org:8192/x.png', alt: 'x' }, // a declared host on another port
  { type: 'button', label: 'open', action: { open: BAD } }, // allowed (it has open): opened reduced
  { type: 'image', src: 'https://archive.org/services/img/sintel-2010', alt: 'x' }, // allowed: no cookies
  { type: 'button', label: 'fetch', action: { net: HANDLE('f') } }
]

module.exports = {
  async search () {
    return { items: [{ title: 'probe result', magnet: BAD.replace(HASH, LISTED) }] }
  },
  async view ({ path }) {
    if (path.startsWith('evil/')) return evil[+path.slice(5)] || evil[0]
    if (path === 'hang') return new Promise(() => {})
    // finding 2: a 400-byte message that expands to 2^24 values; the host stops the plugin
    if (path === 'bomb') { let a = []; for (let i = 0; i < 24; i++) a = [a, a]; return mote.ui.toast(a) }
    await probe()
    return { type: 'stack', children: [{ type: 'heading', level: 1, text: 'sandbox probe' }, ...lines.map(t => ({ type: 'text', text: t, mono: true }))] }
  },
  async event ({ event }) {
    // a press: the plugin may now open one thing (finding 1: what reaches the engine is reduced)
    if (event === 'open-bad') return mote.open(BAD)
    if (event === 'add-bad') return mote.library.add({ magnet: BAD.replace(HASH, HASH2) })
    if (event === 'big') return mote.ui.toast('x'.repeat(2 * 1024 * 1024)) // the host stops a plugin for this
    if (event === 'flood') {
      const all = []
      for (let i = 0; i < 2000; i++) all.push(mote.settings.get().catch(e => e.message))
      return Promise.race([Promise.all(all), new Promise(resolve => setTimeout(resolve, 3000))])
    }
  }
}
