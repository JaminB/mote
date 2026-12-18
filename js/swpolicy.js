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

  // The app shell: what the page itself loads, relative to the scope. Anything else is left alone.
  // vendor/ holds WebTorrent and ffmpeg.wasm; they are stored only once the page has fetched them,
  // never ahead of use (the converter is ~32 MB and only Fix audio needs it).
  const SHELL = [
    /^index\.html$/,
    /^style\.css$/,
    /^manifest\.webmanifest$/,
    /^icons\/[\w.-]+\.(png|svg)$/,
    /^js\/[\w.-]+\.js$/,
    /^vendor\/(?:[\w-]+\/)*[\w.-]+\.(m?js|wasm)$/
  ]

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
      if (rel !== '' && rel !== 'index.html') return pass('not-the-page')
      return { handle: true, key: s.origin + s.pathname, fetch: base, page: true, kind: 'page' }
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
   * so one page never mixes files from two deploys; everything else asks the network first.
   * -> { order: 'network' | 'cache', timeout: ms or null (wait as long as the network takes) }
   */
  function strategy (d, loadedFrom) {
    if (d.page) return { order: 'network', timeout: NAV_TIMEOUT }
    if (loadedFrom === 'cache') return { order: 'cache', timeout: null }
    return { order: 'network', timeout: null }
  }

  // A server error with a saved copy at hand: the saved copy is the better answer.
  const useSaved = status => status >= 500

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

  g.MoteSW = Object.freeze({ CACHE, NAV_TIMEOUT, decide, storable, strategy, useSaved, warmList })
})(globalThis)
