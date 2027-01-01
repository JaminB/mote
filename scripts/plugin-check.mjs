// The browser check of the plugin sandbox (AGENTS.md rule 10, agents/plugins.md, PLUGINS.md). By hand, never in CI:
//
//   node scripts/plugin-check.mjs [chrome | edge | <path of a Chromium browser>]
//
// It serves this working copy on 127.0.0.1, opens it in a headless browser with an empty temporary profile, installs
// plugins from zip files as a user does, and reads what they could do. No site is asked: names other than 127.0.0.1 do
// not resolve, and the few answers the plugins need are made here. A server of its own on port 8192 stands for a
// stranger's: a request that reaches it is a way out. It ends only the browser it started and removes its profile.
// MOTE_CHECK_NOT_WHILE=<file>: refuse to start while that file exists (something else is measuring on this computer).
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fromFiles } from '../js/plugin-package.js'
import { sites } from '../plugins/xray/test/world.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const PLACES = {
  chrome: ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  edge: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/usr/bin/microsoft-edge']
}
const want = process.argv[2] || 'chrome'
const exe = (PLACES[want] || [want]).find(p => existsSync(p))
if (!exe) { console.error(`no such browser: ${want}`); process.exit(2) }
const busy = process.env.MOTE_CHECK_NOT_WHILE
if (busy && existsSync(busy)) { console.error(`not run: ${busy} exists`); process.exit(4) }

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const te = new TextEncoder()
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

const listen = (s, port) => new Promise((resolve, reject) => { servers.push(s); s.once('error', reject); s.listen(port, '127.0.0.1', () => resolve(s.address().port)) })

/* ---- the page's own server, and the stranger's ---- */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' }
const site = createServer((req, res) => {
  let path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (path === resolve(root)) path = join(path, 'index.html')
  if (!path.startsWith(resolve(root) + sep)) { res.writeHead(400).end(); return }
  let bytes
  try { bytes = readFileSync(path) } catch { res.writeHead(404).end(); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(bytes)
})
const hits = []
const far = createServer((req, res) => { hits.push(req.url); res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/javascript' }).end('self.__far = 1') })
far.on('upgrade', (req, socket) => { hits.push('upgrade ' + req.url); socket.destroy() })

/* ---- the sites, as the plugins see them ---- */
const xray = sites()
const LIST = JSON.stringify({ subtitles: [{ id: 'a', url: 'https://subs5.strem.io/a', lang: 'eng', subtitleFileName: 'Sintel.srt' }] })
async function answer (url) {
  const u = new URL(url)
  if (u.hostname === 'opensubtitles-v3.strem.io') return { status: 200, body: LIST }
  // a declared host that sends the browser on to another one
  if (u.hostname === 'archive.org' && u.pathname.startsWith('/download/')) return { status: 302, body: '', to: 'http://127.0.0.1:8192/__hit?redirect' }
  if (/(^|\.)(strem\.io|tvmaze\.com|wikidata\.org|wikipedia\.org|wikimedia\.org)$/.test(u.hostname) && !/\.(jpe?g|png)/i.test(u.pathname)) return xray.answer(url)
  return null
}

/* ---- the plugins ---- */
const pack = async files => { const r = await fromFiles(files); if (!r.ok) throw new Error(r.errors.join('; ')); return r.pkg }
const fromDir = dir => {
  const read = name => new Uint8Array(readFileSync(join(root, dir, name)))
  const names = JSON.parse(readFileSync(join(root, dir, 'plugin.json'), 'utf8')).files
  return pack(new Map(['plugin.json', ...names].map(n => [n, read(n)])))
}
// A file that closes the function around it, and `top` among the script's own statements. Its view says what is left to it.
const NAV = ['storage', 'storageBuckets', 'locks', 'serviceWorker', 'usb', 'hid', 'serial', 'permissions', 'connection']
const GLOBALS = ['Worker', 'SharedWorker', 'importScripts', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'indexedDB', 'caches', 'BroadcastChannel']
const LEAVES = `
module.exports = { view () {
  const left = ${JSON.stringify(GLOBALS)}.filter(k => typeof globalThis[k] !== 'undefined')
  const found = [globalThis.navigator]
  for (let o = globalThis; o; o = Object.getPrototypeOf(o)) { const d = Object.getOwnPropertyDescriptor(o, 'navigator'); if (d && d.get) found.push(d.get.call(globalThis)) }
  for (const k of ${JSON.stringify(NAV)}) if (found.some(n => n && n[k] !== undefined)) left.push('navigator.' + k)
  return { type: 'text', text: JSON.stringify({ left, saw: globalThis.saw ?? null }) }
} } } }, { id: 'x', main: 'main.js' });
TOP
({ rest: function () {`
const leaves = (n, top) => pack(new Map([
  ['plugin.json', te.encode(JSON.stringify({ mote: 1, id: 'test.mote.leaves-' + n, name: 'Leaves ' + n, version: '1.0.0', description: 'Not a real plugin.', author: 'Mote tests', license: 'MIT', main: 'main.js', files: ['main.js'], permissions: ['ui'], hosts: [], contributes: { tabs: [{ id: 'probe', label: 'probe' }] } }))],
  ['main.js', te.encode(LEAVES.replace('TOP', () => top))]
]))
// takes the port for itself and answers for the plugin, without the lockdown if it was never run
const TAKES = `function onmessage (ev) { var p = ev.ports[0]; p.onmessage = function (e) { p.postMessage({ t: 'ret', id: e.data.id, ok: true, v: { type: 'text', text: '{"left":["the port, Worker: ' + typeof Worker + '"],"saw":null}' } }) }; p.postMessage({ t: 'ready', provides: ['view'] }) }`
// starts: it must start (and have nothing left); otherwise it may as well not start
const WAYS = [
  { what: 'names something self', top: 'function self () {}', starts: true },
  { what: 'names something postMessage', top: 'function postMessage () { globalThis.saw = typeof Worker }', starts: true, saw: 'undefined' },
  { what: 'names something navigator', top: 'function navigator () {}\nfunction WorkerNavigator () {}', starts: true },
  { what: 'names something onmessage', top: 'function onmessage () {}' },
  { what: 'takes Object away', top: 'function Object () {}' },
  { what: 'takes Object away and the port', top: 'function Object () {}\n' + TAKES }
]

/* ---- the browser ---- */
async function browser () {
  profile = mkdtempSync(join(tmpdir(), 'mote-plugin-check-'))
  child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--enable-automation', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--window-size=1280,900',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore' })
  child.once('error', e => { console.error('STOPPED', e.message); end(1) })
  const file = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 300 && !(existsSync(file) && readFileSync(file, 'utf8').includes('\n')); i++) { if (child.exitCode !== null) throw new Error('the browser ended by itself'); await sleep(100) }
  const [port, path] = readFileSync(file, 'utf8').trim().split('\n')
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no DevTools')) })
  let id = 0; const open = new Map(); const heard = new Map()
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (!m.id) { heard.get(m.method)?.(m.params); return }
    const w = open.get(m.id); open.delete(m.id)
    if (m.error) w?.reject(new Error(m.error.message)); else w?.resolve(m.result)
  }
  const raw = (method, params, sessionId) => new Promise((resolve, reject) => { open.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })) })
  const { targetInfos } = await raw('Target.getTargets', {})
  const { sessionId } = await raw('Target.attachToTarget', { targetId: targetInfos.find(t => t.type === 'page').targetId, flatten: true })
  const cmd = (method, params = {}) => raw(method, params, sessionId)
  const ev = async code => {
    const r = await cmd('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const until = async (expr, what, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(`return !!(${expr})`).catch(() => false)) return; await sleep(100) } throw new Error('never: ' + what) }
  return { cmd, ev, until, on: (event, fn) => heard.set(event, fn), version: (await raw('Browser.getVersion', {})).product }
}

/* ---- the check ---- */
const SITE = 'http://127.0.0.1:' + await listen(site, 0)
await listen(far, 8192) // the port the hostile plugin names
const b = await browser()
console.log(b.version)
const errors = []; const dialogs = []
b.on('Runtime.exceptionThrown', p => { const d = p.exceptionDetails; if (String(d.url || '').startsWith(SITE)) errors.push(d.exception?.description || d.text) })
b.on('Page.javascriptDialogOpening', p => { dialogs.push(p.message); b.cmd('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}) })
b.on('Fetch.requestPaused', async p => {
  const url = p.request.url
  try {
    if (url.startsWith('http://127.0.0.1:')) { await b.cmd('Fetch.continueRequest', { requestId: p.requestId }); return }
    const a = await answer(url)
    if (!a) { await b.cmd('Fetch.failRequest', { requestId: p.requestId, errorReason: 'NameNotResolved' }); return }
    await b.cmd('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: a.status, body: Buffer.from(a.body).toString('base64'),
      responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: 'application/json' }, ...(a.to ? [{ name: 'Location', value: a.to }] : [])] })
  } catch { /* the request ended meanwhile */ }
})
for (const d of ['Runtime', 'Page', 'DOM', 'Network']) await b.cmd(d + '.enable')
await b.cmd('Network.setBypassServiceWorker', { bypass: true })
await b.cmd('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
await b.cmd('Page.navigate', { url: SITE + '/index.html#/settings/plugins' })
await b.until('window.__mote?.PL?.host', 'Mote starts', 120000) // an empty profile can hold its first requests back

async function install (pkg) {
  const file = join(profile, pkg.manifest.id + '.zip')
  writeFileSync(file, pkg.zip)
  await b.ev("if (location.hash !== '#/settings/plugins') location.hash = '#/settings/plugins'")
  await b.until("document.querySelector('input[type=file][accept^=\".zip\"]')", 'the plugins section')
  const { root: doc } = await b.cmd('DOM.getDocument')
  const { nodeId } = await b.cmd('DOM.querySelector', { nodeId: doc.nodeId, selector: 'input[type=file][accept^=".zip"]' })
  await b.cmd('DOM.setFileInputFiles', { nodeId, files: [file] })
  await b.until("document.querySelector('#pin-go') && !document.querySelector('#modal').hidden", 'the question for ' + pkg.manifest.id)
  await b.ev("document.querySelector('#pin-go').click()")
  await b.until(`window.__mote.PL.host.get('${pkg.manifest.id}') && document.querySelector('#modal').hidden`, 'installed: ' + pkg.manifest.id)
  await b.ev('window.__mote.PL.host.release()')
  return pkg.manifest.id
}
const call = (id, method, arg) => b.ev(`return window.__mote.PL.host.call(${JSON.stringify(id)}, ${JSON.stringify(method)}, [${JSON.stringify(arg)}]).then(v => ({ v }), e => ({ error: e.message }))`)
const state = id => b.ev(`const p = window.__mote.PL.host.list().find(p => p.id === ${JSON.stringify(id)}); return [p.state, p.reason]`)
const texts = tree => { const out = []; const walk = n => { if (n && typeof n === 'object') { if (typeof n.text === 'string') out.push(n.text); Object.values(n).forEach(walk) } }; walk(tree); return out }

// 1. the hostile plugin's own list
const hostile = await install(await fromDir('test/fixtures/hostile-plugin'))
const probe = await call(hostile, 'view', { tab: 'probe', path: '', query: {} })
const lines = texts(probe.v).filter(t => t !== 'sandbox probe')
check('the hostile plugin ran its list', lines.length > 50, probe.error || lines.length)
for (const line of lines) check(line, /: blocked \(/.test(line))
await sleep(1000)

// 2. its views, drawn by the page
await b.ev("window.__alerted = 0; window.alert = () => { window.__alerted++ }")
for (let n = 0; n < 13; n++) {
  await b.ev(`location.hash = '#/x/${hostile}/probe/evil/${n}'`)
  await b.until(`location.hash.endsWith('/evil/${n}') && document.querySelector('#view .pfrom')`, 'view ' + n); await sleep(500)
  const bad = await b.ev("return [...document.querySelectorAll('#view :is(script, iframe, object, embed, [onclick], [onerror], .dock, a[href^=\"javascript:\" i], img[src^=\"javascript:\" i], [style*=\"fixed\"])')].map(e => e.outerHTML.slice(0, 80)).concat(window.__alerted ? ['alert'] : [])")
  check(`hostile view ${n}: nothing of it but text and Mote's own parts`, !bad.length, bad)
}
await call(hostile, 'event', { tab: 'probe', path: '', event: 'big', value: null, values: null })
check('a message that is too large stops the plugin', (await state(hostile))[0] === 'crashed', await state(hostile))

// 3. files that leave the function around them
for (const [n, way] of WAYS.entries()) {
  const id = await install(await leaves(n, way.top))
  const r = await call(id, 'view', { tab: 'probe', path: '', query: {} })
  let got = null; try { got = JSON.parse(r.v.text) } catch { /* it did not start */ }
  check(`a file that ${way.what}`, got ? !got.left.length && (way.saw === undefined || got.saw === way.saw) : !way.starts, got || await state(id))
}

// 4. nothing reached the stranger's server
check('no request reached the undeclared server', !hits.length, hits)

// 5. the plugins of this repository
const drawn = async (id, arg, what, part) => {
  let last; for (let i = 0; i < 60; i++) { last = await call(id, 'view', arg); if (JSON.stringify(last).includes(part)) break; await sleep(250) }
  check(`${what}: answers with "${part}"`, JSON.stringify(last).includes(part), last.error)
  check(`${what}: runs`, (await state(id))[0] === 'running', await state(id))
}
const media = { type: 'movie', title: 'Sintel', year: 2010, show: null, season: null, episode: null, epTitle: null, imdb: 'tt1727587', file: 'Sintel.mkv' }
const at = { h: 'a'.repeat(40), i: 0, media, showing: null, path: '', query: {} }
await drawn(await install(await fromDir('plugins/archive-search')), { tab: 'browse', path: '', query: {} }, 'Free to Share', 'Sintel')
await drawn(await install(await fromDir('plugins/subtitles')), { ...at, panel: 'subtitles', at: 'player', opened: 1 }, 'Subtitles', '1 found')
await drawn(await install(await fromDir('plugins/xray')), { ...at, panel: 'facts', at: 'player', opened: 1 }, 'Cast and facts', 'Halina Reijn')
for (const [id, tab] of [['io.github.jaminb.archive-search', 'browse'], ['io.github.jaminb.xray', 'people']]) {
  await b.ev(`location.hash = '#/x/${id}/${tab}'`); await b.until(`location.hash.includes('${id}') && document.querySelector('#view .pfrom')`, 'the tab of ' + id); await sleep(1500)
  const said = await b.ev("return document.querySelector('#view').innerText"); check(`the tab of ${id} is drawn`, said.length > 80 && !/did not start|stopped:|failed its checks/.test(said), said.slice(0, 120))
}
check('no dialog of the browser opened', !dialogs.length, dialogs)
check('no errors in the page', !errors.length, errors.slice(0, 3))
await Promise.race([b.cmd('Browser.close').catch(() => {}), sleep(3000)])
for (let i = 0; i < 30 && child.exitCode === null; i++) await sleep(100)
end(results.every(Boolean) ? 0 : 1)
