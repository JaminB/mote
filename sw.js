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
const loadedFrom = new Map() // client id -> 'network' | 'cache': how that page's HTML was answered (memory only)
const checked = new Map() // url -> ms when it was last fetched from the network
let refreshing = 0 // ms when the last refresh started

function remember (id, how) {
  if (!id) return
  loadedFrom.set(id, how)
  if (loadedFrom.size > 64) loadedFrom.delete(loadedFrom.keys().next().value)
}

// A response to a page load must not be marked as redirected (the browser refuses it).
const clean = res => res.redirected ? new Response(res.body, res) : res
// Storage is optional: every cache operation may fail (quota, a cleared profile) and P.respond
// treats a failure as a miss or a skipped write, never as a failed request.
const open = () => caches.open(P.CACHE)

async function answer (ev, d) {
  const plan = P.strategy(d, loadedFrom.get(ev.clientId))
  const { res, from } = await P.respond(d, plan, {
    // cache: 'no-cache' revalidates with the server (usually a 304), so a deploy is seen on the next
    // load instead of after the HTTP cache's max-age
    fetch: () => fetch(d.fetch, { cache: 'no-cache', credentials: 'same-origin' }).then(r => { checked.set(d.key, Date.now()); return r }),
    match: key => open().then(c => c.match(key)),
    put: (key, r) => open().then(c => c.put(key, r)),
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    keep: p => ev.waitUntil(p)
  })
  if (d.page) {
    remember(ev.resultingClientId, from)
    if (from === 'network') ev.waitUntil(refresh())
  }
  return clean(res)
}

// After a page loaded from the network: bring every other saved file to that deploy (P.refreshPlan).
// Late enough that the page's own requests go first; at most once a minute.
async function refresh () {
  if (Date.now() - refreshing < 60e3) return
  refreshing = Date.now()
  await new Promise(resolve => setTimeout(resolve, 5000))
  try {
    const cache = await open()
    const { refresh: todo, drop } = P.refreshPlan((await cache.keys()).map(r => r.url), self.registration.scope, checked, Date.now())
    for (const key of drop) await cache.delete(key)
    for (const key of todo) {
      let res = null
      try { res = await fetch(key, { cache: 'no-cache', credentials: 'same-origin' }); checked.set(key, Date.now()) } catch { continue }
      const act = P.refreshAction(res)
      if (act === 'put') await cache.put(key, res)
      else if (act === 'delete') await cache.delete(key)
    }
  } catch { /* storage unavailable: nothing to bring up to date */ }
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
    let cache
    try { cache = await open() } catch { return } // no storage: nothing to warm
    for (const { key, fetch: url } of P.warmList(ev.data.urls, self.registration.scope)) {
      try {
        if (await cache.match(key)) continue
        const res = await fetch(url, { credentials: 'same-origin' })
        if (P.storable(res)) await cache.put(key, res)
      } catch { /* offline again, or storage full: the next visit stores it */ }
    }
  })())
})
