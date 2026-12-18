// The one service worker for this scope. Only one worker can control a scope, and two jobs need it:
//
// 1. WebTorrent's stream server. sw.min.js is vendored and never edited; it is loaded first, so its
//    fetch listener runs first and answers every <scope>webtorrent/ URL. It also calls skipWaiting()
//    on install and clients.claim() on activate, so a new version of this file takes over at once.
// 2. The app shell offline. js/swpolicy.js decides (pure, unit-tested) which requests are handled;
//    it never handles WebTorrent's URLs, range requests, non-GET requests, or anything cross-origin
//    (the bridge, trackers, web seeds), so those reach the network (or sw.min.js) untouched and
//    nothing of a torrent is ever written to Cache Storage.
//
// Everything this file adds is glue: the decisions live in js/swpolicy.js.
/* global MoteSW */
importScripts('sw.min.js', 'js/swpolicy.js')

const P = MoteSW
const loadedFrom = new Map() // client id -> 'network' | 'cache': how that page's HTML was answered

function remember (id, how) {
  if (!id) return
  loadedFrom.set(id, how)
  if (loadedFrom.size > 64) loadedFrom.delete(loadedFrom.keys().next().value)
}

// A response to a page load must not be marked as redirected (the browser refuses it).
const clean = res => res.redirected ? new Response(res.body, res) : res

async function answer (ev, d) {
  const cache = await caches.open(P.CACHE)
  const plan = P.strategy(d, loadedFrom.get(ev.clientId))
  if (plan.order === 'cache') {
    const hit = await cache.match(d.key)
    if (hit) return hit
  }
  // cache: 'no-cache' revalidates with the server (usually a 304), so a deploy is seen on the next
  // load instead of after the HTTP cache's max-age
  const net = fetch(d.fetch, { cache: 'no-cache', credentials: 'same-origin' }).then(async res => {
    if (P.storable(res)) await cache.put(d.key, res.clone())
    return res
  })
  ev.waitUntil(net.catch(() => {})) // finish storing even after the page has its answer
  let res = null
  try {
    res = await (plan.timeout ? Promise.race([net, new Promise(resolve => setTimeout(resolve, plan.timeout, null))]) : net)
  } catch { /* offline or refused: the saved copy below */ }
  if (res && !P.useSaved(res.status)) {
    if (d.page) remember(ev.resultingClientId, 'network')
    return clean(res)
  }
  const hit = await cache.match(d.key)
  if (hit) {
    if (d.page) remember(ev.resultingClientId, 'cache')
    return hit
  }
  if (res) return clean(res)
  if (d.page) remember(ev.resultingClientId, 'network')
  return clean(await net) // nothing saved yet: wait for the network, or fail as the browser would
}

self.addEventListener('fetch', ev => {
  const r = ev.request
  const d = P.decide({ url: r.url, method: r.method, mode: r.mode, range: r.headers.get('range') }, self.registration.scope)
  if (d.handle) ev.respondWith(answer(ev, d))
})

// The first visit loads the page before this worker controls it; the page then sends the URLs it
// used, and the shell files among them are stored so the next visit works offline.
self.addEventListener('message', ev => {
  if (ev.data?.type !== 'mote:warm') return
  ev.waitUntil((async () => {
    const cache = await caches.open(P.CACHE)
    for (const { key, fetch: url } of P.warmList(ev.data.urls, self.registration.scope)) {
      if (await cache.match(key)) continue
      try {
        const res = await fetch(url, { credentials: 'same-origin' })
        if (P.storable(res)) await cache.put(key, res)
      } catch { /* offline again: the next visit stores it */ }
    }
  })())
})
