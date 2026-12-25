// What the service worker (sw.js) does with each request: pure decisions, unit-tested.
//
// This one file is loaded two ways. sw.js is a classic worker (it must be: it importScripts()
// WebTorrent's vendored worker, and a module worker cannot), and a classic worker cannot import an
// ES module. The tests import it as a module. So it is written to be valid as both: no import or
// export, everything inside one function, and the result published as `globalThis.MoteSW`.
// Do not add import/export here; sw.js would stop parsing.
;(function (g) {
  const CACHE = 'mote-shell' // one cache; each URL's entry is replaced by the next good network copy
  const NAV_TIMEOUT = 3000 // ms a page load waits for the network before using the saved copy
  const FILE_TIMEOUT = 3000 // the same for a file whose page's provenance this worker does not know
  const RECHECKED = 60e3 // ms: a file checked with the server this recently is not checked again by refresh

  // The app shell: what the page itself loads, relative to the scope. Anything else is left alone.
  // vendor/ holds WebTorrent and ffmpeg.wasm; they are stored only once the page has fetched them,
  // never ahead of use (the converter is ~32 MB and only Fix audio needs it).
  const SHELL = [
    /^index\.html$/,
    /^style\.css$/,
    /^manifest\.webmanifest$/,
    /^icons\/[\w.-]+\.(png|svg)$/,
    /^remote\/(?:remote\.(?:js|css)|manifest\.webmanifest)$/, // the remote app (remote/index.html is a page)
    // the documentation (docs/index.html is a page): its script, styles, manifest and Markdown files, and its pictures
    /^docs\/[\w-]+\.(?:js|css|json|md)$/,
    /^docs\/images\/[\w-]+\.(?:png|jpe?g|webp|svg)$/,
    /^js\/[\w.-]+\.js$/,
    /^vendor\/(?:[\w-]+\/)*[\w.-]+\.(m?js|wasm)$/
  ]

  // the pages beside Mote's own, by folder
  const PAGES = ['remote/', 'docs/']

  const pass = why => ({ handle: false, why })

  /**
   * req:   { url, method, mode, range }  (mode: Request.mode; range: the Range header or null)
   * scope: the registration's scope URL, e.g. 'https://jaminb.github.io/mote/' or 'http://127.0.0.1:8140/'
   * -> { handle: false, why }  the worker does not touch it (the browser, or WebTorrent's handler, does)
   *    { handle: true, key, fetch, page, kind }  network-first; key: the Cache Storage key,
   *       fetch: what to ask the network for (a page load drops its query, so data a launch put
   *       there never reaches the server), page: a navigation, kind: 'page' | 'shell' | 'vendor'
   */
  function decide (req, scope) {
    if (String(req.method || 'GET').toUpperCase() !== 'GET') return pass('method')
    let u, s
    try { u = new URL(req.url); s = new URL(scope) } catch { return pass('bad-url') }
    // the bridge (any loopback port, a LAN address), trackers, web seeds, other sites
    if (u.origin !== s.origin) return pass('cross-origin')
    if (!u.pathname.startsWith(s.pathname)) return pass('out-of-scope')
    const rel = u.pathname.slice(s.pathname.length)
    // WebTorrent's stream URLs belong to sw.min.js's handler, whatever else they look like
    if (rel.startsWith('webtorrent/')) return pass('webtorrent')
    if (req.range) return pass('range')
    const base = u.origin + u.pathname
    if (req.mode === 'navigate') {
      // three pages: Mote, and the remote app and the documentation beside it (each saved under its own folder's address)
      const page = rel === '' || rel === 'index.html' ? '' : PAGES.find(p => rel === p || rel === p + 'index.html') ?? null
      if (page === null) return pass('not-the-page')
      return { handle: true, key: s.origin + s.pathname + page, fetch: base, page: true, kind: 'page' }
    }
    if (u.search) return pass('query')
    if (!SHELL.some(re => re.test(rel))) return pass('not-shell')
    return { handle: true, key: base, fetch: base, page: false, kind: rel.startsWith('vendor/') ? 'vendor' : 'shell' }
  }

  // Only a complete, same-origin, successful answer is kept: never a partial (206), an error page,
  // a redirect or an opaque response.
  function storable (res) {
    return !!res && res.status === 200 && res.type === 'basic' && !res.redirected
  }

  /**
   * How to answer a request the worker handles.
   * d: decide()'s answer; loadedFrom: 'cache' | 'network' | undefined, how the page that asked was
   * itself loaded. A page that came from the saved copy keeps taking its files from the saved copy,
   * so one page never mixes files from two deploys; a page that came from the network waits for its
   * files from the network for the same reason. The worker keeps provenance in memory only, so after
   * the browser restarts it a page's provenance is unknown: then a file gets a bounded wait and the
   * saved copy after it. The trade-off: on a stalled network such a page can mix a few saved files
   * with fresh ones, which is better than hanging until the browser gives up on the request.
   * -> { order: 'network' | 'cache', timeout: ms or null (wait as long as the network takes) }
   */
  function strategy (d, loadedFrom) {
    if (d.page) return { order: 'network', timeout: NAV_TIMEOUT }
    if (loadedFrom === 'cache') return { order: 'cache', timeout: null }
    if (loadedFrom === 'network') return { order: 'network', timeout: null }
    return { order: 'network', timeout: FILE_TIMEOUT }
  }

  // A server error with a saved copy at hand: the saved copy is the better answer.
  const useSaved = status => status >= 500

  const attempt = fn => { try { return Promise.resolve(fn()) } catch (e) { return Promise.reject(e) } }

  /**
   * Answers one handled request. All I/O is passed in so the order of steps is tested:
   * io: { fetch() -> Promise<Response>, match(key) -> Promise<Response|undefined>, put(key, res),
   *       wait(ms) -> Promise (a timer), keep(promise) (event.waitUntil) }
   * -> Promise<{ res, from: 'network' | 'cache' }>, rejecting only when the network failed and
   *    nothing is saved (the browser then fails the request as it would without a worker).
   * Storage is optional: a failing cache read is a miss, a failing cache write is ignored, and
   * neither can turn a good network answer into a failure. Only the answer actually given is
   * stored: a late network copy that lost to the timeout is dropped, so a saved page is never
   * replaced behind the files the saved copy was answered with.
   */
  async function respond (d, plan, io) {
    const saved = () => attempt(() => io.match(d.key)).catch(() => undefined)
    const store = res => {
      if (!storable(res)) return
      let copy
      try { copy = res.clone() } catch { return }
      io.keep(attempt(() => io.put(d.key, copy)).catch(() => {}))
    }
    if (plan.order === 'cache') {
      const hit = await saved()
      if (hit) return { res: hit, from: 'cache' }
    }
    const net = attempt(() => io.fetch())
    net.catch(() => {}) // observed below; never an unhandled rejection
    let res = null
    try {
      res = await (plan.timeout ? Promise.race([net, io.wait(plan.timeout).then(() => null)]) : net)
    } catch { /* offline or refused: the saved copy below */ }
    if (res && !useSaved(res.status)) { store(res); return { res, from: 'network' } }
    const hit = await saved()
    if (hit) return { res: hit, from: 'cache' }
    if (res) return { res, from: 'network' } // a server error and nothing saved: pass it on
    const late = await net // nothing saved: wait for the network, or fail as the browser would
    store(late)
    return { res: late, from: 'network' }
  }

  /**
   * After a page loads from the network, every other saved file is checked with the server too, so
   * the saved copy converges on that one deploy (files only some screens import, such as fixaudio.js,
   * would otherwise stay a deploy behind). The cache's own keys are the list: no build step.
   * keys: URLs in the cache; checked: Map url -> ms when last fetched from the network; now: ms
   * -> { refresh: keys to fetch again, drop: keys the policy no longer admits }
   */
  function refreshPlan (keys, scope, checked, now) {
    const refresh = []; const drop = []
    for (const key of keys || []) {
      let page
      // a saved page is the scope itself or one of the folders beside it (decide's pages)
      try { const k = new URL(key).href; const s = new URL(scope).href; page = k === s || PAGES.some(p => k === s + p) } catch { drop.push(key); continue }
      const d = decide({ url: key, method: 'GET', mode: page ? 'navigate' : 'no-cors', range: null }, scope)
      if (!d.handle || d.key !== key) drop.push(key)
      else if (!(now - (checked?.get(key) ?? -Infinity) < RECHECKED)) refresh.push(key)
    }
    return { refresh, drop }
  }

  // What a refresh does with the server's answer: a new copy replaces the saved one, a file the
  // deploy removed is deleted, anything else (an error, offline) keeps the saved one.
  function refreshAction (res) {
    if (storable(res)) return 'put'
    if (res && (res.status === 404 || res.status === 410)) return 'delete'
    return 'keep'
  }

  /**
   * The page was loaded before this worker controlled it (first visit), so nothing it loaded went
   * through the worker. It sends the URLs it used; this picks the ones to store.
   * urls: absolute URLs (the page's own address and its resource entries) -> [{ key, fetch }]
   */
  function warmList (urls, scope) {
    const out = new Map()
    for (const url of urls || []) {
      let page
      try { page = /\/(index\.html)?$/.test(new URL(url).pathname) } catch { continue }
      const d = decide({ url, method: 'GET', mode: page ? 'navigate' : 'no-cors', range: null }, scope)
      if (d.handle && !out.has(d.key)) out.set(d.key, { key: d.key, fetch: d.fetch })
    }
    return [...out.values()]
  }

  g.MoteSW = Object.freeze({ CACHE, NAV_TIMEOUT, FILE_TIMEOUT, decide, storable, strategy, useSaved, respond, refreshPlan, refreshAction, warmList })
})(globalThis)
