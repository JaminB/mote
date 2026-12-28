// CI only: Mote used from outside, as a person does: no test runs in its process, since Android allows an instrumented app more.
// Home, the lock button, Stop in the notification, a swipe, and a film that nobody has. playing.sh runs it after PlayTest,
// whose films are then in the library. The page is asked through the debug build's inspector (a release has none).
//
//   node android/outside.mjs <folder for pictures>
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const out = process.argv[2]
const APP = 'watch.mote.app.debug'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] })
const shell = command => adb('shell', command).trim()
const picture = name => { try { writeFileSync(`${out}/${name}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { timeout: 30000, maxBuffer: 1 << 26 })) } catch { /* only to look at */ } }
const key = name => shell('input keyevent KEYCODE_' + name)
const front = () => shell(`am start -n ${APP}/watch.mote.app.MainActivity`)
const pid = () => { try { return shell('pidof ' + APP) } catch { return '' } }
const serves = () => shell(`dumpsys activity services ${APP}/watch.mote.app.WorkService`).includes('isForeground=true')

async function until (why, ok, seconds = 60) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    let last
    try { if (await ok()) return } catch (e) { last = e }
    if (Date.now() > end) throw new Error(why + (last ? ': ' + last.message : ''))
    await sleep(500)
  }
}

let line = null
/** The value of an expression in the page (a promise is waited for). press: counts as a finger's press. */
async function page (expression, press = false) {
  const p = pid()
  if (!p) throw new Error('the app does not run')
  if (line?.pid !== p || line.ws.readyState !== WebSocket.OPEN) {
    adb('forward', 'tcp:9333', 'localabstract:webview_devtools_remote_' + p)
    const all = await (await fetch('http://127.0.0.1:9333/json', { signal: AbortSignal.timeout(5000) })).json()
    const it = all.find(t => t.type === 'page' && t.url.startsWith('https://appassets.androidplatform.net/'))
    if (!it) throw new Error('no page')
    const ws = new WebSocket(it.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('the inspector does not answer')) })
    const open = new Map(); let n = 0
    ws.onmessage = e => { const m = JSON.parse(e.data); open.get(m.id)?.(m); open.delete(m.id) }
    line = { pid: p, ws, ask: params => new Promise((resolve, reject) => { const id = ++n; const t = setTimeout(() => reject(new Error('no answer from the page')), 20000); open.set(id, m => { clearTimeout(t); resolve(m) }); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params })) }) }
  }
  const { result, error } = await line.ask({ expression, awaitPromise: true, returnByValue: true, userGesture: press })
  if (error || result.exceptionDetails) throw new Error(error?.message || result.exceptionDetails.exception?.description || 'an error in the page')
  return result.result.value
}

const LIB = "import('https://appassets.androidplatform.net/js/library.js')"
const time = () => page("document.querySelector('.theater video')?.currentTime ?? -1")
const place = () => page(`${LIB}.then(m => m.all().find(e => e.n.startsWith('Other.Film'))?.pos?.[0]?.[0] ?? -1)`)
const connected = () => until('the page did not find its bridge', () => page("document.querySelector('#mode .mtext')?.textContent === 'bridge'"))

async function open (name) {
  await page("location.hash = '#/'")
  await sleep(500)
  const hash = await page(`${LIB}.then(m => m.all().find(e => e.n.startsWith('${name}'))?.h)`)
  if (!hash) throw new Error(name + ' is not in the library')
  await page(`location.hash = '#/t/${hash}'`)
  await until('no file to play', () => page("!!document.querySelector('.row .go')"))
  await page("document.querySelector('.row .go').click()", true)
}
/** Opens a film of films.py as from a .torrent file and presses play. */
async function file (name) {
  const torrent = Buffer.from(await (await fetch(`http://127.0.0.1:8081/${name}.torrent`)).arrayBuffer()).toString('base64')
  await page("location.hash = '#/'")
  await sleep(500)
  await page(`(() => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob('${torrent}'), c => c.charCodeAt(0))], 'film.torrent'))
    const i = document.querySelector('#file-input'); i.files = d.files; i.dispatchEvent(new Event('change')) })()`)
  await until('the torrent did not open', () => page("location.hash.startsWith('#/t/') && !!document.querySelector('.row .go')"))
  await page("document.querySelector('.row .go').click()", true)
}
/** [there, whole] of the film that is watched, in bytes. */
const have = () => page('fetch(`http://127.0.0.1:${moteHost.port}/${moteHost.token}/downloads`).then(r => r.json()).then(d => d.items.flatMap(t => t.files).filter(f => f.why === "watching").map(f => [f.have, f.length])[0] ?? [])')
async function play () {
  await open('Other.Film')
  await until('it does not play', async () => await time() > 2)
  await page("document.querySelector('.theater video').loop = true; document.querySelector('.theater video').currentTime = 1")
  await sleep(1000)
}
/** The film is 40 s long and starts again: what it moved in all, seen every two seconds. */
async function moves (seconds) {
  let last = await time(); let moved = 0
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) { await sleep(2000); const t = await time(); moved += t >= last ? t - last : 40 - last + t; last = t }
  if (moved < seconds * 0.8) throw new Error(`it stood still: ${moved.toFixed(1)} s in ${seconds}`)
  return `${moved.toFixed(1)} s in ${seconds}`
}

const paused = () => page("document.querySelector('.theater video').paused")
/** A finger on a button of the notification. */
async function press (name) {
  shell('cmd statusbar expand-notifications')
  await sleep(2000)
  picture('outside-note-' + name)
  shell('uiautomator dump /data/local/tmp/ui.xml')
  const at = new RegExp(`text="${name}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`, 'i').exec(shell('cat /data/local/tmp/ui.xml'))
  if (!at) throw new Error(`no ${name} to press`)
  shell(`input tap ${(+at[1] + +at[3]) / 2} ${(+at[2] + +at[4]) / 2}`)
  await sleep(500)
  shell('cmd statusbar collapse')
}

const checks = {
  // Android refuses the sound to a service that began when the app was already out of sight: at the film's second start it stood still
  async 'left on a slow phone when it has only just begun' () {
    await open('Other.Film')
    await until('it does not play', async () => await time() > 0)
    await page("document.querySelector('.theater video').loop = true")
    const p = pid()
    shell(`kill -STOP ${p}`) // what the app does on the way out comes too late
    try { key('HOME'); await sleep(2000) } finally { shell(`kill -CONT ${p}`) }
    await until('no service', serves, 10)
    const went = await moves(60)
    front()
    await sleep(2000)
    await page("location.hash = '#/'")
    return went
  },
  async 'another app in front for a minute' () {
    await play()
    key('HOME')
    await until('no service', serves, 10)
    const went = await moves(60)
    front()
    await sleep(2000)
    if (!serves()) throw new Error('the service went although it plays')
    return went
  },
  async 'locked for a minute' () {
    key('SLEEP')
    await until('no service', serves, 10)
    const went = await moves(60)
    key('WAKEUP'); shell('wm dismiss-keyguard')
    return went
  },
  async 'a large film that still comes from its peer, locked for a minute' () {
    await file('long')
    await until('it does not play', async () => await time() > 2)
    key('SLEEP')
    await until('no service', serves, 10)
    const [from] = await have(); const at = await time()
    await sleep(60000)
    const [to, whole] = await have(); const off = await time()
    key('WAKEUP'); shell('wm dismiss-keyguard')
    if (off - at < 50) throw new Error(`it stood still: ${at} to ${off}`)
    if (!(to > from + 10e6 && to < whole)) throw new Error(`it did not come meanwhile: ${from} to ${to} of ${whole}`)
    await page("location.hash = '#/'")
    await play()
    return `${at.toFixed(1)} to ${off.toFixed(1)} s, ${(from / 1e6).toFixed(1)} to ${(to / 1e6).toFixed(1)} of ${(whole / 1e6).toFixed(1)} MB`
  },
  async 'paused in the notification, and played on there after two minutes' () {
    key('HOME')
    await until('no service', serves, 10)
    await press('Pause')
    await until('it was not paused', paused, 10)
    await sleep(120000)
    if (!serves()) throw new Error('the service went')
    await press('Play')
    await until('it was not played on', async () => !await paused(), 10)
    return await moves(50) // past the film's end as well
  },
  async 'Stop in the notification' () {
    key('HOME')
    await until('no service', serves, 10)
    await press('Stop')
    await until('the service stayed', () => !serves(), 20)
    front()
    await until('the film was not paused', paused, 15)
    return 'paused, no service'
  },
  async 'swiped away while it plays: the place is kept' () {
    await play()
    // a low place first, so that what is found afterwards cannot be an old one
    await page("document.querySelector('.theater video').currentTime = 2")
    await until('the low place was not kept', async () => { const p = await place(); return p >= 2 && p < 12 }, 30)
    await page("document.querySelector('.theater video').currentTime = 20")
    await sleep(1500)
    const before = pid()
    key('HOME')
    await until('no service', serves, 10)
    await sleep(1000)
    key('APP_SWITCH')
    await sleep(3000)
    picture('outside-recents')
    shell('input swipe 160 320 160 10 150')
    await until('the service stayed', () => !serves(), 120)
    await until('its screen is still there', () => !/\* Hist .*watch\.mote\.app\.MainActivity/.test(shell('dumpsys activity activities')), 10) // it names the last one also when that is gone
    key('HOME')
    front()
    await connected()
    const kept = await place()
    if (kept < 20 || kept > 32) throw new Error('the place is lost: ' + kept) // it plays on until the swipe
    return `at ${kept} s; the process ${pid() === before ? 'stayed' : 'is new'}`
  },
  async 'a film that nobody has does not keep Mote awake' () {
    await file('none')
    await until('no player', () => page("!document.querySelector('#theater').hidden"))
    await sleep(3000)
    picture('outside-nobody')
    key('HOME')
    await until('no service although the user waits for it', serves, 10)
    const from = Date.now()
    await until('it stays for ever', () => !serves(), 400)
    const seconds = Math.round((Date.now() - from) / 1000)
    if (seconds < 240) throw new Error(`it ended after ${seconds} s already`)
    front()
    await connected()
    return `it ended after ${seconds} s`
  }
}

let bad = 0
try {
  shell('am force-stop ' + APP)
  front()
  await connected()
} catch (e) { console.log('FAILED  the start: ' + e.message); process.exit(1) }
for (const [what, of] of Object.entries(checks)) {
  try { console.log(`ok      ${what}: ${await of()}`) } catch (e) {
    let there = false
    try { there = shell('getprop sys.boot_completed') === '1' } catch { /* gone */ }
    if (!there) { console.log('the emulator is gone'); process.exit(1) } // playing.sh decides
    bad++
    console.log(`FAILED  ${what}: ${e.message}`)
    picture('outside-failed-' + bad)
    try { shell('cmd statusbar collapse'); key('WAKEUP'); front(); await connected() } catch { /* the next one says so */ }
  }
}
process.exit(bad ? 1 : 0)
