// Did the page start? One file of the app that does not arrive (a network adapter that changes, as when a VPN or
// Tailscale goes on or off, makes the browser drop every request under way) and nothing of it runs: the header stands
// there and stays empty. So this is a classic script of its own, before the app: it loads the page again by itself, a few
// times, and then says so. The app calls moteBoot.started() once its first view stands. No import or export here (as in
// swpolicy.js): a module would fail along with the others.
;(function (g) {
  const AGAIN = [500, 2000, 5000] // ms before each load by itself, after a file failed
  const SLOW = 15000 // ms without a start before the page says so; a slow line may still bring the rest
  const QUIET = 8000 // ms in which nothing at all arrived: the browser has lost the requests, the line is not just slow
  const KEY = 'mote:boot' // sessionStorage: loads by itself in a row, in this tab
  const TEXT = { failed: 'Mote could not load all of its files. ', slow: 'Mote is taking long to start. ', again: 'try again' }

  /**
   * win: the window; say(text, again): draw the words with a button; stands(): does the page show a view? Then it started,
   * whatever else it says: a saved app.js from before this file never calls started().
   */
  function watch (win, say, stands = () => false) {
    let over = false
    const running = () => { if (!over && stands()) { over = true; store(s => s.removeItem(KEY)) } return over }
    const store = f => { try { return f(win.sessionStorage) } catch { return null } } // storage is optional
    const reload = () => win.location.reload()
    const tries = () => { const n = Number(store(s => s.getItem(KEY))); return Number.isInteger(n) && n > 0 ? n : 0 }
    const press = () => { store(s => s.removeItem(KEY)); reload() }
    // counted, so that it ends; without storage it is never done by itself. -> whether it will load again
    const byItself = ms => { const n = tries(); return n < AGAIN.length && !!store(s => { s.setItem(KEY, String(n + 1)); return true }) && (win.setTimeout(reload, ms ?? AGAIN[n]), true) }
    const quiet = () => { try { return win.performance.now() - Math.max(0, ...win.performance.getEntriesByType('resource').map(e => e.responseEnd)) } catch { return 0 } }
    let slow = null
    const look = waited => {
      slow = win.setTimeout(() => {
        if (running()) return
        if (quiet() >= QUIET && byItself(0)) { over = true; return }
        if (waited + 5000 >= SLOW) say(TEXT.slow, press); else look(waited + 5000)
      }, 5000)
    }
    look(0)
    // the element's own error: its file or one it imports did not load. It does not bubble, so it is caught on its way down.
    const onError = ev => {
      const el = ev.target
      if (el?.tagName !== 'SCRIPT' || el.type !== 'module' || running()) return
      over = true
      win.clearTimeout(slow)
      if (!byItself()) say(TEXT.failed, press)
    }
    win.addEventListener('error', onError, true)
    return { started () { over = true; win.clearTimeout(slow); win.removeEventListener('error', onError, true); store(s => s.removeItem(KEY)) } }
  }

  // The words stand in the page's own main element; the first view that is drawn takes their place.
  function draw (doc) {
    return (text, again) => {
      const main = doc.querySelector('main')
      if (!main) return
      const p = doc.createElement('p'); p.className = 'quietline'; p.setAttribute('role', 'status'); p.textContent = text
      const b = doc.createElement('button'); b.type = 'button'; b.className = 'link'; b.textContent = TEXT.again; b.onclick = again
      p.append(b); main.replaceChildren(p)
    }
  }

  // both pages leave their main element empty for the app
  const standing = doc => () => !!doc.querySelector('main')?.firstElementChild

  g.MoteBootWatch = Object.freeze({ standing, AGAIN, SLOW, QUIET, KEY, TEXT, watch, draw })
  if (g.document?.querySelector) g.moteBoot = watch(g, draw(g.document), standing(g.document))
})(globalThis)
