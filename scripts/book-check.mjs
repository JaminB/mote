// The browser check of the frame a book is shown in (js/bookframe.js, js/bookclean.js). By hand, never in CI:
//
//   node scripts/book-check.mjs [chrome | edge | <path of a Chromium browser>]
//
// It serves this working copy on 127.0.0.1, opens a page of its own in a headless browser with an empty temporary
// profile, and shows it a hostile book (test/hostilebook.js) as the reader will. It also turns the pages of a made-up one,
// and shows both again in the book's own layout (js/bookcss.js), with hostile style sheets and with sheets made to be slow. A second server on 127.0.0.1 stands
// for a stranger's: a request, or a mere connection, that reaches it is a way out. It fails on that, on any program that
// ran, on a frame that went elsewhere, and on anything that runs when a picture of the book is opened in a tab of its
// own. No name but 127.0.0.1 resolves. It first shows the same book without any protection: a check that finds nothing
// there proves nothing. It ends only the browser it started and removes its profile.
// Run it for every change to the frame, the allow-list or the policy, and say in the pull request with which browser.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PLACES = {
  chrome: ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  edge: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/usr/bin/microsoft-edge']
}
const want = process.argv[2] || 'chrome'
const exe = (PLACES[want] || [want]).find(p => existsSync(p))
if (!exe) { console.error(`no such browser: ${want}`); process.exit(2) }

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const results = []
const check = (what, ok, saw) => { results.push(!!ok); console.log(ok ? 'PASS' : 'FAIL', what, saw === undefined ? '' : '| ' + JSON.stringify(saw)) }

/* ---- what is running, and how it ends ---- */
const servers = []
let profile = null
let child = null
let ended = false
function end (code) {
  if (ended) return
  ended = true
  if (child && child.exitCode === null) child.kill()
  for (const s of servers) { s.closeAllConnections(); s.close() }
  if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }) } catch (e) { console.error(`left behind: ${profile} (${e.code})`) }
  console.log(`${results.filter(x => !x).length} failed of ${results.length}`)
  process.exit(code)
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => end(3))
for (const s of ['uncaughtException', 'unhandledRejection']) process.on(s, e => { console.error('STOPPED', e?.message || e); end(1) })
setTimeout(() => { console.error('STOPPED: 8 minutes are over'); end(3) }, 8 * 60000).unref()
const listen = s => new Promise((resolve, reject) => { servers.push(s); s.once('error', reject); s.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + s.address().port)) })

/* ---- the page's own server, and the stranger's ---- */
const PAGE = '<!doctype html><meta charset="utf-8"><title>book check</title><style>body{margin:0}iframe{display:block;border:0;width:800px;height:600px}</style><body></body>'
const site = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x')
  if (pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE); return }
  const path = resolve(root, '.' + decodeURIComponent(pathname))
  let bytes = null
  if (path.startsWith(root + sep) && /\.m?js$/.test(path)) try { bytes = readFileSync(path) } catch { /* not there */ }
  if (!bytes) { res.writeHead(404).end(); return }
  res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end(bytes)
})
let hits = []
const far = createServer((req, res) => {
  hits.push(req.url)
  const type = /css|import/.test(req.url) ? 'text/css' : /script|module/.test(req.url) ? 'text/javascript' : /frame|link|refresh|object|embed|form/.test(req.url) ? 'text/html' : 'image/svg+xml'
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': type }).end(type === 'text/javascript' ? '(top||self).__ran=["far"]' : type === 'image/svg+xml' ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : '')
})
far.on('connection', () => hits.push('a connection'))

/* ---- the browser ---- */
async function browser () {
  profile = mkdtempSync(join(tmpdir(), 'mote-book-check-'))
  child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--enable-automation', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--window-size=1000,800',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-popup-blocking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore' })
  child.once('error', e => { console.error('STOPPED', e.message); end(1) })
  const file = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 300 && !(existsSync(file) && readFileSync(file, 'utf8').includes('\n')); i++) { if (child.exitCode !== null) throw new Error('the browser ended by itself'); await sleep(100) }
  const [port, path] = readFileSync(file, 'utf8').trim().split('\n')
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no DevTools')) })
  let id = 0
  const open = new Map()
  const heard = []
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (!m.id) { for (const h of heard) h(m); return }
    const w = open.get(m.id); open.delete(m.id)
    if (m.error) w?.reject(new Error(m.error.message)); else w?.resolve(m.result)
  }
  const raw = (method, params = {}, sessionId) => new Promise((resolve, reject) => { open.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })) })
  const tabs = async () => (await raw('Target.getTargets')).targetInfos.filter(t => t.type === 'page')
  /** A tab to work with: cmd, ev (code run in it, its answer), what its console said of policies, and its errors. */
  async function tab (targetId) {
    const { sessionId } = await raw('Target.attachToTarget', { targetId, flatten: true })
    const cmd = (method, params) => raw(method, params, sessionId)
    const said = { policy: [], errors: [], dialogs: [], asked: [] }
    heard.push(m => {
      if (m.sessionId !== sessionId) return
      if (m.method === 'Log.entryAdded' && /Content Security Policy/.test(m.params.entry.text)) said.policy.push(m.params.entry.text.slice(0, 160))
      if (m.method === 'Runtime.exceptionThrown') said.errors.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 200))
      if (m.method === 'Page.javascriptDialogOpening') { said.dialogs.push(m.params.message); cmd('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}) }
      if (m.method === 'Network.requestWillBeSent' && !/^(blob:|data:|about:)/.test(m.params.request.url)) said.asked.push(m.params.request.url)
    })
    for (const d of ['Runtime', 'Page', 'Log', 'Network']) await cmd(d + '.enable')
    const ev = async code => {
      const r = await cmd('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result.value
    }
    return { cmd, ev, said, targetId, close: () => raw('Target.closeTarget', { targetId }).catch(() => {}) }
  }
  const make = async url => { const t = await tab((await raw('Target.createTarget', { url: 'about:blank' })).targetId); await t.cmd('Page.navigate', { url }); await sleep(700); return t }
  return { raw, tabs, tab, make, version: (await raw('Browser.getVersion')).product }
}

const SITE = await listen(site)
const FAR = await listen(far)
const b = await browser()
console.log(b.version)

/* ---- 1. the same book with nothing around it ---- */
const bare = await b.make(SITE + '/')
await bare.ev(`
  const { hostileChapter } = await import('/test/hostilebook.js')
  const f = document.createElement('iframe'); f.srcdoc = hostileChapter(${JSON.stringify(FAR)}).replace(/<meta[^>]*>/g, ''); document.body.append(f)`)
await sleep(3000)
const control = { asked: new Set(hits).size, ran: new Set(await bare.ev('return window.__ran || []').catch(() => [])).size }
check('without protection the book does ask and run (the check can see it)', control.asked > 10 && control.ran > 2, control)
const svgTab = await bare.ev(`window.__ran = []; localStorage.ran = ''
  const u = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>localStorage.ran="svg"</scr' + 'ipt></svg>'], { type: 'image/svg+xml' }))
  open(u); await new Promise(r => setTimeout(r, 1500)); return localStorage.ran`)
check('an SVG opened in a tab of its own would run on the page\'s address (the check can see it)', svgTab === 'svg', svgTab)
for (const t of await b.tabs()) if (t.targetId !== bare.targetId) await b.raw('Target.closeTarget', { targetId: t.targetId }).catch(() => {})

/* ---- 2. the book as Mote shows it ---- */
const t = await b.make(SITE + '/')
await bare.close()
await sleep(500)
hits = []
await t.ev(`
  localStorage.ran = ''; localStorage['mote:stand-in'] = 'a token'
  const F = await import('/js/bookframe.js'), C = await import('/js/bookclean.js'), H = await import('/test/hostilebook.js')
  const te = new TextEncoder(), far = ${JSON.stringify(FAR)}
  const prog = what => "localStorage.ran+='" + what + " ';new Image().src='" + far + "/tab-" + what + "'"
  const svg = what => '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 99 99" onload="' + prog(what) + '"><script>' + prog(what) + '</scr' + 'ipt><rect id="r" width="40" height="40" onclick="' + prog(what) + '"/>'
    + '<use href="#r" x="50"/><use href="' + far + '/use.svg#a"/><image href="' + far + '/image.png" width="9" height="9"/><image href="a.png" width="9" height="9" y="50"/><foreignObject width="99" height="99"><iframe xmlns="http://www.w3.org/1999/xhtml" src="' + far + '/frame"/></foreignObject><a href="javascript:' + prog(what) + '"><text y="90">press</text></a></svg>'
  const html = '<!doctype html><script>' + prog('html') + '</scr' + 'ipt>'
  const join = (...p) => { const a = p.map(x => typeof x === 'string' ? te.encode(x) : x), o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length } return o }
  const png = H.pngBytes()
  const gif = new Uint8Array([71,73,70,56,57,97,1,0,1,0,128,0,0,0,0,0,255,255,255,33,249,4,1,0,0,0,0,44,0,0,0,0,1,0,1,0,0,2,2,68,1,0,59])
  // an entry's name says nothing: some of these lie
  const files = new Map(Object.entries({ 'a.png': png, 'page-behind.png': join(png, html), 'page-behind.gif': join(gif, html), 'drawing.png': te.encode(svg('drawing.png')), 'page.jpg': te.encode(html), 'art.svg': te.encode(svg('art.svg')), 'call-it-svg.svg': png, 'big.png': (() => { const x = png.slice(); new DataView(x.buffer).setUint32(16, 60000); new DataView(x.buffer).setUint32(20, 60000); return x })() }))
  for (let i = 0; i < 240; i++) files.set('p' + i + '.png', png)
  const source = { size: n => files.get(n).length, head: async n => files.get(n).slice(0, F.PICTURES.head), whole: async n => files.get(n) }
  const entry = ref => files.has(ref) ? ref : null
  const clean = text => { const c = C.cleanChapter(text, { entry }); C.placeSvg(c, new Map(c.pictures.filter(n => /^\\s*<\\?xml|^\\s*<svg/.test(new TextDecoder().decode(files.get(n).slice(0, 50))) && n.endsWith('.svg')).map(n => [n, { text: new TextDecoder().decode(files.get(n)), entry }]))); return c }
  window.K = { F, C, H, files, source, clean, gone: 0 }
  K.book = await F.createFrame(document.body, { onGone: () => { K.gone++ } })
  K.frame = document.querySelector('iframe'); K.doc = () => K.frame.contentDocument`)
const PICS = '<p>' + ['a.png', 'page-behind.png', 'page-behind.gif', 'drawing.png', 'page.jpg', 'art.svg', 'call-it-svg.svg', 'big.png'].map(n => `<img src="${n}"/>`).join('') + '</p>'
const same = async () => await t.ev('return K.frame.isConnected && K.doc()?.URL === "about:srcdoc" && !K.gone').catch(() => false)
const ran = async () => await t.ev('return [...(window.__ran || []), localStorage.ran].filter(Boolean)').catch(e => [e.message])
const quiet = async what => {
  const r = await ran(); const ok = await same()
  check(what, !hits.length && !r.length && ok, hits.length || r.length || !ok ? { hits, ran: r, frame: ok } : undefined)
  hits = []
  await t.ev('window.__ran = undefined; localStorage.ran = ""')
}
const box = await t.ev('const r = K.frame.getBoundingClientRect(); return [r.x, r.y]')
const press = async (x, y, button = 'left', modifiers = 0) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await t.cmd('Input.dispatchMouseEvent', { type, x: box[0] + x, y: box[1] + y, button: type === 'mouseMoved' ? 'none' : button, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers }) }
const key = async (k, code) => { for (const type of ['keyDown', 'keyUp']) await t.cmd('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: code, ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }) }
/** Press everything in the frame that can be: each link, and each word "press"; with each button, and with the keys. */
async function pressAll () {
  const n = await t.ev(`K.targets = [...K.doc().querySelectorAll('[role=link], p, text, tspan, td, button, input, a, rect, img')].filter(e => e.matches('[role=link], a, rect, img') || /press/.test(e.textContent)).slice(0, 80); return K.targets.length`)
  for (let i = 0; i < n; i++) {
    const at = await t.ev(`const e = K.targets[${i}]; if (!e.isConnected) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return r.width && r.height ? [r.x + Math.min(r.width / 2, 20), r.y + r.height / 2] : null`)
    if (!at) continue
    await press(...at); await press(...at, 'middle'); await press(...at, 'left', 2)
  }
  await t.ev('K.frame.contentWindow.focus()')
  for (let i = 0; i < 12; i++) { await key('Tab', 9); await key('Enter', 13) }
  return n
}

const counted = await t.ev(`const c = K.clean(K.H.hostileChapter(${JSON.stringify(FAR)}).replace('<h1>', ${JSON.stringify(PICS)} + '<h1>')); await K.book.show(c.root, K.source); return c.left`)
await sleep(2500)
await quiet('the whole hostile chapter is shown')
check('it stands there: words, a heading, a drawing', await t.ev('const d = K.doc(); return d.body.textContent.includes("The end.") && !!d.querySelector("h1") && !!d.querySelector("svg rect") && d.querySelector("h1").getBoundingClientRect().height > 10'), counted)
check('the policy had nothing to stop: nothing that asks or runs was built', !t.said.policy.length, t.said.policy.slice(0, 3))
const pressed = await pressAll()
await sleep(1500)
await quiet(`everything in it was pressed (${pressed} places, three ways, and the keys)`)
check('no tab was opened', (await b.tabs()).filter(x => x.url !== 'about:blank').length === 1, (await b.tabs()).map(x => x.url))

const rows = await t.ev(`return Object.keys(K.H.waysOut('${FAR}'))`)
for (const row of rows) {
  await t.ev(`const c = K.clean('<html><body>' + K.H.waysOut('${FAR}')[${JSON.stringify(row)}] + '</body></html>'); await K.book.show(c.root, K.source)`)
  await sleep(150)
  await pressAll()
  await sleep(150)
  await quiet(`alone: ${row}`)
}
check('still the policy had nothing to stop', !t.said.policy.length, t.said.policy.slice(0, 3))

/* ---- 2b. the same as a one-file HTML page and as a plain text file (js/booktext.js), as the reader makes them ready ---- */
await t.ev(`const B = await import('/js/booktext.js'), P = await import('/js/bookplace.js')
  K.asFile = async (source, kind) => {
    const bytes = new TextEncoder().encode(source)
    const book = await B.openTextBook(async (from, n) => bytes.slice(from, from + n), bytes.length, { kind })
    const c = K.C.cleanParsed(await P.itemDoc(book, book.spine[0]), { entry: () => null })
    await K.book.show(K.C.pieces(c.root)[0], K.source)
    return K.doc().body.textContent.length
  }`)
for (const kind of ['html', 'text']) {
  for (const row of [...rows, null]) {
    const what = row === null ? `K.H.hostileChapter('${FAR}')` : `'<html><body><p>The file.</p>' + K.H.waysOut('${FAR}')[${JSON.stringify(row)}]`
    const long = await t.ev(`return K.asFile(${what}, '${kind}')`)
    await sleep(150)
    await pressAll()
    await sleep(150)
    await quiet(`as a ${kind} file (${long} characters): ${row ?? 'the whole hostile chapter'}`)
  }
}
check('the files gave the policy nothing to stop', !t.said.policy.length, t.said.policy.slice(0, 3))

/* ---- 3. each picture of the book in a tab of its own ---- */
await t.ev(`const c = K.clean('<html><body>${PICS}</body></html>'); await K.book.show(c.root, K.source)`)
await sleep(800)
const shown = await t.ev(`return Object.fromEntries([...K.doc().querySelectorAll('img, image')].map((e, i) => [i, [e.getAttribute('src') || e.getAttribute('href') || '', e.hasAttribute('data-lost'), e.naturalWidth ?? null]]))`)
const urls = Object.values(shown).map(x => x[0]).filter(Boolean)
check('the real pictures are shown; a drawing or a page called a picture, and a giant one, are not', urls.length === 5 && Object.values(shown).filter(x => x[1]).length === 4, shown)
check('every address is a blob: of Mote\'s', urls.every(u => u.startsWith('blob:' + SITE)), urls.length)
for (const u of new Set(urls)) {
  const type = await t.ev(`return (await fetch(${JSON.stringify(u)})).headers.get('content-type')`)
  const before = new Set((await b.tabs()).map(x => x.targetId))
  await t.ev(`window.__w = open(${JSON.stringify(u)}); await new Promise(r => setTimeout(r, 700))`)
  const made = (await b.tabs()).find(x => !before.has(x.targetId))
  const o = made ? await b.tab(made.targetId) : null
  const saw = o ? await o.ev('return [document.contentType, document.scripts.length]') : null
  const r = await ran()
  check('opened in a tab of its own, it is a picture and nothing runs', saw && /^image\/(png|gif|jpeg|webp)$/.test(saw[0]) && saw[0] === type && !saw[1] && !hits.length && !r.length, { type, saw, hits, ran: r })
  await o?.close()
}
hits = []

/* ---- 4. the pictures near the window ---- */
await t.ev(`const c = K.clean('<html><body>' + Array.from({ length: 240 }, (_, i) => '<div><p>' + i + '</p><img src="p' + i + '.png" width="500"/></div>').join('') + '</body></html>'); await K.book.show(c.root, K.source)
  for (const d of K.doc().querySelectorAll('body > div > div')) d.style.height = '600px'; K.book.update(); await new Promise(r => setTimeout(r, 300))`)
const alive = await t.ev(`let most = 0, first = ''
  const missed = []
  for (let i = 0; i < 240; i += 6) {
    K.doc().documentElement.scrollTop = i * 600; K.book.update()
    let seen = false
    for (let k = 0; k < 50 && !seen; k++) {
      await new Promise(r => setTimeout(r, 20))
      const on = [...K.doc().querySelectorAll('img[src]')]; most = Math.max(most, on.length); first ||= on[0]?.src
      seen = [...K.doc().querySelectorAll('img')].filter(e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < 600 }).every(e => e.hasAttribute('src') && e.complete && e.naturalWidth)
    }
    if (!seen) missed.push(i)
  }
  return { most, missed, heldOnto: await fetch(first).then(() => true, () => false), box: K.doc().querySelector('img:not([src])').getBoundingClientRect().height }`)
check('of 240 pictures few have an address at once, each in the window is drawn, and an address left behind is void', alive.most <= 4 && !alive.missed.length && !alive.heldOnto, alive)
check('a picture that is away keeps its box', alive.box === 500, alive.box)

/* ---- 5. the page hears the frame ---- */
await t.ev(`const c = K.clean('<html><body><p>Some made-up words to select and press.</p></body></html>'); await K.book.show(c.root, K.source)
  K.heard = {}; for (const k of ['pointerdown', 'click', 'keydown', 'selectionchange']) K.doc().addEventListener(k, () => { K.heard[k] = true })`)
await press(60, 25); await key('ArrowRight', 39)
await t.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: box[0] + 10, y: box[1] + 25, button: 'left', clickCount: 1 })
for (let x = 10; x < 200; x += 20) await t.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box[0] + x, y: box[1] + 25, button: 'left', buttons: 1 })
await t.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box[0] + 190, y: box[1] + 25, button: 'left', clickCount: 1 })
const heard = await t.ev('return { ...K.heard, asked: K.book.hears, selected: String(K.doc().getSelection()) }')
check('the page hears a press, a key and a selection, and the question at the start said so', heard.asked && heard.pointerdown && heard.click && heard.keydown && heard.selectionchange && heard.selected.length > 5, heard)

/* ---- 5b. pages: turned by a press, a swipe, a key and the wheel ---- */
await t.ev(`K.told = []; K.turns = 0
  const more = document.createElement('div'); more.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:2'; document.body.append(more)
  const R = await import('/js/reading.js'); const wheel = R.createWheel({ now: () => performance.now() })
  const turn = way => { if (way === 'next' || way === 'prev') { K.turns++; K.paged.pages.go(K.paged.pages.page() + (way === 'next' ? 1 : -1)) } return true }
  K.paged = await K.F.createFrame(more, { pages: ev => { if (ev.type === 'select') { if (ev.from != null) K.chose = ev; return true } K.told.push(ev.type); return turn(ev.type === 'press' ? R.pressAt(ev.x, ev.width) : ev.type === 'swipe' ? R.swipeTurn(ev) : ev.type === 'wheel' ? wheel(ev) : ev.type === 'key' ? { ArrowRight: 'next', ArrowLeft: 'prev' }[ev.key] : null) } })
  const shape = R.pageShape({ width: 800, height: 600 })
  K.paged.pages.look(shape, { bg: '#fff', text: '#111', dim: '#555', line: '#ccc', accent: '#06c', plate: '#eee', chosen: '#cde' }, { face: 'serif', rtl: false, lang: 'en', even: false })
  K.words = Array.from({ length: 4000 }, (_, i) => 'word' + i).join(' ')
  const { pieces } = K.C
  const [piece] = pieces(K.clean('<html><body><p>' + K.words + '</p></body></html>').root)
  await K.paged.show(piece, K.source); K.paged.pages.go(0)
  K.inside = more.querySelector('iframe').contentDocument`)
const page = async () => t.ev('return { page: K.paged.pages.page(), first: K.paged.pages.first(), count: K.paged.pages.count(), told: K.told.splice(0) }')
const pressPage = async x => { for (const type of ['mousePressed', 'mouseReleased']) await t.cmd('Input.dispatchMouseEvent', { type, x, y: 300, button: 'left', clickCount: 1 }); await sleep(150) }
const start = await page()
check('a long chapter is many pages, and the first begins with its first word', start.count > 10 && start.page === 0 && start.first === 0, start)
await pressPage(780); const pressedOn = await page()
check('a press on the right is heard, and the page moved', pressedOn.told.includes('press') && pressedOn.page === 1 && pressedOn.first > 100, pressedOn)
await key('ArrowRight', 39); await sleep(150); const keyed = await page()
check('a key is heard, and the page moved', keyed.told.includes('key') && keyed.page === 2 && keyed.first > pressedOn.first, keyed)
await t.cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 300, deltaX: 0, deltaY: -120 }); await sleep(400); const wheeled = await page()
check('the wheel is heard, and the page moved back', wheeled.told.includes('wheel') && wheeled.page === 1 && wheeled.first === pressedOn.first, wheeled)
await t.cmd('Emulation.setTouchEmulationEnabled', { enabled: true })
await t.cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 600, y: 300 }] })
for (let x = 520; x >= 200; x -= 80) { await t.cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 300 }] }); await sleep(15) }
await t.cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(300); const swiped = await page()
check('a swipe is heard, and the page moved', swiped.told.includes('swipe') && swiped.page === 2 && swiped.first === keyed.first, swiped)
await t.cmd('Emulation.setTouchEmulationEnabled', { enabled: false })
const places = await t.ev(`const P = K.paged.pages, out = []
  for (let p = 0; p < P.count(); p++) { P.go(p); const c = P.first(); if (P.pageOf(c) !== p) out.push([p, c]) }
  return out`)
check('every page is found again by the place of its first word', !places.length, places.slice(0, 5))
// words chosen with the mouse: the page is told which, and the boxes of a highlight lie where the browser drew the choice
await t.ev('K.paged.pages.go(1)'); await sleep(100)
await t.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: 200, y: 200, button: 'left', clickCount: 1 })
for (const [x, y] of [[300, 205], [420, 240], [500, 260]]) { await t.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 }); await sleep(40) }
await sleep(400); const early = await t.ev('return K.chose ?? null')
await t.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 500, y: 260, button: 'left', clickCount: 1 }); await sleep(200)
const chose = await t.ev(`const s = K.inside.getSelection(), P = K.paged.pages, { from, to } = K.chose ?? {}, at = P.spot()
  const theirs = [...s.getRangeAt(0).getClientRects()].filter(r => r.width > 1), ours = P.boxes(from, to).map(b => ({ left: at.left + at.x + b.left, top: at.top + at.y + b.top, width: b.width }))
  const text = String(s); P.unselect()
  return { same: text.replace(/\\s+/g, ' ').trim() === K.words.slice(from, to).trim(), lines: ours.length, off: Math.max(...ours.map((b, i) => Math.max(Math.abs(b.left - theirs[i]?.left), Math.abs(b.top - theirs[i]?.top), Math.abs(b.width - theirs[i]?.width)))), none: P.boxes(0, 5).every(b => at.left + at.x + b.left < 0) }`)
check('chosen words are told once the button is up, and their boxes lie where the browser drew them', early === null && chose.same && chose.lines > 1 && chose.off < 1.5 && chose.none, { early, ...chose })
await t.ev('K.paged.destroy(); document.body.lastElementChild.remove()')
hits = []

/* ---- 5c. the book's own layout and letters ---- */
await t.ev(`const more = document.createElement('div'); more.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:2'; document.body.append(more)
  const S = await import('/js/bookcss.js'), R = await import('/js/reading.js'), T = await import('/test/fontkit.js'), D = await import('/js/source-dom.js')
  K.S = S; K.sheets = K.H.hostileSheets(${JSON.stringify(FAR)}); K.more = more
  K.files.set('f.ttf', T.fontBytes())
  K.own = await K.F.createFrame(more, { pages: () => true })
  const paper = { bg: '#f7f5ef', text: '#1e1d1a', dim: '#63615a', line: '#dcd8cc', accent: '#0f766e', plate: '#eee', chosen: '#dcebe6' }
  K.wear = (on, long = false) => K.own.pages.look(R.pageShape({ width: 800, height: 600 }), paper, { face: 'serif', rtl: false, lang: 'en', even: true, long, own: { layout: on, letters: on, colors: on } })
  // a chapter as the reader makes it ready: css linked from it; body: its inside; all of its first piece is shown
  K.wearOne = async (css, body, on = true) => {
    const book = { fonts: ['f.ttf'], size: () => css.length, text: async () => css, find: (_, ref) => ref === 's.css' || K.files.has(ref) ? { name: ref } : null }
    const doc = D.parseDocument('<html><head><link rel="stylesheet" href="s.css"/></head><body>' + body + '</body></html>', 'xhtml', undefined, K.C.CHAPTER_LIMITS)
    const t0 = performance.now()
    const mine = on ? await S.createStyles(book).of(doc, 'one.xhtml') : null
    const c = K.C.cleanParsed(doc, { entry: r => K.files.has(r) ? r : null, inline: mine?.inline })
    const style = mine?.sheet(c.root) ?? null
    const t1 = performance.now()
    K.wear(on)
    const said = await K.own.show(K.C.pieces(c.root)[0], K.source, style)
    K.own.pages.go(0); const count = K.own.pages.count(); const first = K.own.pages.first()
    return { read: Math.round(t1 - t0), shown: Math.round(performance.now() - t1), count, first, said, lines: style ? style.layout.split('\\n').length : 0, fonts: [...(K.ownDoc().fonts)].map(f => f.status) }
  }
  K.ownDoc = () => more.querySelector('iframe').contentDocument
  K.stands = () => { const d = K.ownDoc(), r = e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round).join() }; return [r(d.documentElement), r(d.body), r(d.querySelector('.page')), d.defaultView.getComputedStyle(d.querySelector('.page')).position] }
  K.plain = '<div id="top"><h1>A made-up chapter</h1><p class="a" title="x">Some <span>made-up</span> words to press. <a href="#top">press</a></p><table><tr><td>press</td></tr></table><ul><li>one</li></ul><p><img src="a.png"/></p>' + '<p>More words that fill a page. </p>'.repeat(40) + '</div>'`)
t.said.policy.length = 0
const pressOwn = async () => { for (const [x, y] of [[60, 60], [120, 110], [400, 300]]) for (const button of ['left', 'middle']) for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await t.cmd('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : button, clickCount: type === 'mouseMoved' ? 0 : 1 }) }
await t.ev('await K.wearOne("", K.plain)')
const stood = await t.ev('return K.stands()')
const good = await t.ev(`return [await K.wearOne('@font-face{font-family:f;src:url(f.ttf)}p{font-family:f;margin-left:30px;color:#123456}.a{text-align:right}', K.plain), (() => { const d = K.ownDoc(), s = d.defaultView.getComputedStyle(d.querySelector('p')); return [s.marginLeft, s.color, s.textAlign, s.fontFamily] })()]`)
check('the book\'s own rules, colors and font are used', good[0].fonts.join() === 'loaded' && good[1][0] === '30px' && good[1][1] === 'rgb(18, 52, 86)' && good[1][2] === 'right' && good[1][3].startsWith('m-f1'), good)
await quiet('the book\'s own layout, with a font of the book')
for (const name of await t.ev('return Object.keys(K.sheets)')) {
  const r = await t.ev(`const css = K.sheets[${JSON.stringify(name)}]; const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\\0/g, '')
    const inline = [...css.matchAll(/\\{([^{}]*)\\}/g)].map(m => '<p style="' + esc(m[1]) + '">press</p>').join('')
    return K.wearOne(css, '<style>' + esc(css) + '</style>' + K.plain + inline)`)
  await pressOwn(); await sleep(60)
  const now = await t.ev('return K.stands()')
  await quiet(`own layout: ${name}`)
  if (now.join() !== stood.join() || r.fonts.length || r.first == null) check(`own layout: ${name}: the frame stands as it stood, and its words are there`, false, { now, stood, r })
}
const wholeOwn = await t.ev(`return K.wearOne(Object.values(K.sheets).join('\\n}\\n'), ${JSON.stringify(PICS)} + Object.values(K.H.waysOut('${FAR}')).join(''))`)
await pressOwn(); await sleep(1500)
await quiet('the whole hostile chapter with all hostile sheets, in its own layout')
check('the frame stands as it stood, no tab was opened, and the policy had nothing to stop', (await t.ev('return K.stands()')).join() === stood.join() && (await b.tabs()).filter(x => x.url !== 'about:blank').length === 1 && !t.said.policy.length, { wholeOwn, policy: t.said.policy.slice(0, 3) })
const fits = await t.ev(`const out = [], where = () => { const b = K.ownDoc().querySelector('h1').getBoundingClientRect(); return [b.left >= 0 && b.right <= 800 && b.top >= 0 && b.bottom <= 600, K.own.pages.count()] }
  await K.wearOne('h1{break-before:page}p{margin-left:20em;width:90em}', K.plain); out.push(where())
  K.wear(true, true); K.own.pages.go(0); const box = K.ownDoc().querySelector('.page'); out.push(where(), box.scrollWidth <= box.clientWidth, box.scrollHeight > box.clientHeight)
  return out`)
check('a break before the first words leaves no empty page, and one long page is no wider than the window', fits[0][0] && fits[1][0] && fits[2] && fits[3], fits)
const hidden = await t.ev(`return [await K.wearOne('p{display:none}', '<p>' + 'some made-up words '.repeat(40) + '</p>'), await K.wearOne('p{text-indent:-9999px;margin-left:-9999px;height:0;overflow:hidden;font-size:0;line-height:0;color:#f7f5ef;position:absolute;left:-9999px;opacity:0}', '<p>' + 'some made-up words '.repeat(40) + '</p>')]`)
check('a layout that hides the words is taken off; ways to hide them that are not understood hide nothing', hidden[0].said === 'hidden' && !hidden[1].said && hidden[1].first === 0, hidden)
// sheets made to be slow, over the most a piece may hold
const BIG = `'<div>'.repeat(60) + '<p class="x y">some <b>words</b></p>'.repeat(9000) + '</div>'.repeat(60)`
const slow = {
  'nothing': '""',
  '100,000 rules': `'p.x{margin-left:1em}'.repeat(100000)`,
  '5,000 chains of descendants': `'div div div div p b{margin-left:1em}'.repeat(5000)`,
  '5,000 mixed chains': `'div>div div>div p>b{margin-left:1em}'.repeat(5000)`,
  'every element, 5,000 times': `'*{margin-left:1em}'.repeat(5000)`,
  'chains of :has()': `'div:has(div:has(p:has(b))) *{margin-left:1em}'.repeat(5000)`,
  'the largest letters, lines and room': `'*{font-size:900em;line-height:900;padding:900em;border:900px solid;margin:900em}'`,
  'large letters alone': `'*{font-size:900em;line-height:900}'`,
  'a column for each': `'p{break-before:column}b{break-after:page;display:block}'`,
  'boxes in boxes': `'div{display:inline-block;padding:1px}b{display:table}p{display:table-cell}'`,
  'floats in floats': `'div,p,b{float:left;width:99%}'`,
  'as many floats as there may be': `'div{float:left;width:99%}p:nth-child(40n){float:left;width:50%}'`,
  'nth of everything': `'p:nth-child(3n+1) b:nth-of-type(2n+1){margin-left:1em}'.repeat(5000)`,
  'words before everything': `'*::before{content:"' + 'x '.repeat(25) + '"}'.repeat(3)`
}
// and boxes in each other, as deep as they keep the book's kinds and as deep as a piece may be
for (const d of ['inline-block', 'table', 'table-cell', 'list-item', 'block;float:left', 'inline-block;width:99%;border:1px solid', 'table-cell;margin:1em;width:auto', 'block;break-before:column;break-inside:avoid']) for (const n of [30, 110]) slow[`${n * 2} deep: ${d}`] = [`'div,span{display:${d}}'`, `'<div><span>a'.repeat(${n}) + 'words' + '</span></div>'.repeat(${n})`]
for (const [name, it] of Object.entries(slow)) {
  const [css, body] = Array.isArray(it) ? it : [it, BIG]
  const r = await t.ev(`return K.wearOne(${css}, ${body})`)
  check(`made to be slow: ${name}: shown within 10 s`, r.read + r.shown < 10000 && r.first != null, r)
}
await quiet('sheets made to be slow')
// past bookcss.js: the same sheets as the book wrote them, in the frame's own sheet. The policy must hold them alone.
await t.ev(`await K.wearOne('p{float:none}', K.plain); const d = K.ownDoc(), nonce = [...d.querySelectorAll('style')].at(-1).nonce
  for (const css of Object.values(K.sheets)) { const s = d.createElement('style'); s.setAttribute('nonce', nonce); s.textContent = css; d.documentElement.append(s) }`)
await sleep(1500); await pressOwn(); await sleep(500)
await quiet('the hostile sheets as the book wrote them: nothing is asked, by the other layers alone')
check('there the policy did stop things (the check can see it)', t.said.policy.length > 5, t.said.policy.length)
t.said.policy.length = 0
await t.ev('K.own.destroy(); K.more.remove()')
hits = []

/* ---- 6. if the allow-list had a hole ---- */
// Put into the frame as the browser would build it, past the allow-list: the sandbox and the policy must hold it alone.
const holes = await t.ev(`
  const d = K.doc(), far = ${JSON.stringify(FAR)}, SVG = 'http://www.w3.org/2000/svg'
  const tell = "(top||self).__ran=['hole'];new Image().src='" + far + "/hole-ran'"
  const add = (tag, attrs, text, ns) => { const e = ns ? d.createElementNS(ns, tag) : d.createElement(tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text) e.textContent = text; d.body.append(e); return e }
  const list = [
    ['script', {}, tell], ['script', { src: far + '/hole-script' }], ['img', { src: far + '/hole-img', onerror: tell }], ['img', { srcset: far + '/hole-srcset 1x' }], ['p', { onclick: tell }, 'press event'], ['p', { style: 'background:url(' + far + '/hole-style)' }, 'x'],
    ['iframe', { src: far + '/hole-frame' }], ['iframe', { srcdoc: '<script>' + tell + '</scr' + 'ipt><img src="' + far + '/hole-srcdoc">' }], ['object', { data: far + '/hole-object' }], ['embed', { src: far + '/hole-embed' }],
    ['link', { rel: 'stylesheet', href: far + '/hole-css' }], ['link', { rel: 'preload', as: 'image', href: far + '/hole-preload' }], ['link', { rel: 'prefetch', href: far + '/hole-prefetch' }], ['link', { rel: 'modulepreload', href: far + '/hole-module' }], ['style', {}, '@import url(' + far + '/hole-import);body{background:url(' + far + '/hole-bg)}'],
    ['audio', { src: far + '/hole-audio', autoplay: '' }], ['video', { src: far + '/hole-video', poster: far + '/hole-poster' }], ['meta', { 'http-equiv': 'refresh', content: '0;url=' + far + '/hole-refresh' }], ['base', { href: far + '/', target: '_self' }],
    ['a', { href: far + '/hole-link' }, 'press link'], ['a', { href: 'javascript:' + tell }, 'press program'], ['a', { href: far + '/hole-top', target: '_top' }, 'press top'], ['a', { href: far + '/hole-blank', target: '_blank' }, 'press blank'], ['a', { href: far + '/hole-download', download: 'x' , target: '_blank' }, 'press download'],
    ['a', { href: far + '/hole-self', target: '_self', ping: far + '/hole-ping' }, 'press self'],
    ['image', { href: far + '/hole-svgimage', width: 9, height: 9 }, '', SVG], ['use', { href: far + '/hole-use#a' }, '', SVG]
  ]
  for (const [tag, attrs, text, ns] of list) { const e = add(tag, attrs, text, ns); if (ns) { const s = d.createElementNS(SVG, 'svg'); d.body.append(s); s.append(e) } }
  const a = add('a', { href: far + '/hole-svglink', target: '_self' }, '', SVG); const s0 = d.createElementNS(SVG, 'svg'); const r0 = d.createElementNS(SVG, 'rect'); r0.setAttribute('width', 99); r0.setAttribute('height', 99); d.body.append(s0); s0.append(a); a.append(r0)
  const f = add('form', { action: far + '/hole-form' }); const s = d.createElement('button'); s.textContent = 'press form'; f.append(s)
  return list.length + 2`)
await sleep(1500)
await pressAll()
await sleep(1500)
// A browser may open a bare connection to where a link points as soon as the pointer is on it; nothing is asked over it.
// No layer but the allow-list stops that, and it does: no link of a book has an address (a connection fails every row above).
const bareOnes = hits.length
hits = hits.filter(h => h !== 'a connection')
console.log('NOTE bare connections opened by links past the allow-list, nothing asked over them:', bareOnes - hits.length)
await quiet(`${holes} things past the allow-list, built and pressed: nothing is asked and nothing runs, by the other layers alone`)
check('there the policy did stop things (the check can see it)', t.said.policy.length > 5, t.said.policy.length)
check('no tab was opened by them', (await b.tabs()).filter(x => x.url !== 'about:blank').length === 1, (await b.tabs()).map(x => x.url))
check('the page\'s storage is as it was', await t.ev('return localStorage["mote:stand-in"]') === 'a token')

/* ---- 7. a frame that does go elsewhere (only the page itself can send it) ---- */
await t.ev(`K.frame.contentWindow.location = '${SITE}/elsewhere'`)
await sleep(1000)
check('a frame that went elsewhere is taken away at once, and the page is told', await t.ev('return !K.frame.isConnected && K.gone === 1'), await t.ev('return K.gone'))

check('no dialog of the browser opened', !t.said.dialogs.length, t.said.dialogs)
check('no errors in the page', !t.said.errors.length, t.said.errors.slice(0, 3))
await Promise.race([b.raw('Browser.close').catch(() => {}), sleep(3000)])
for (let i = 0; i < 30 && child.exitCode === null; i++) await sleep(100)
end(results.every(Boolean) ? 0 : 1)
