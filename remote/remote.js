// The remote app: draws the screen and wires the browser to the decisions in js/pad-*.js (every rule there
// is unit-tested; this file is the thin, browser-bound shell, run by hand in Chrome).
import { h, icon, toast, modal } from '../js/ui.js'
import { KNOWN_TRACKERS } from '../js/codec.js'
import { parsePair, checkPhone, addTv, usedTv, forgetTv, cleanName, MAX_NAME } from '../js/pad-pair.js'
import { connectPad } from '../js/pad-client.js'
import {
  HOLD_MS, REPEAT_MS, TEXT_EVERY_MS, SLOW_MS, swipeDir, retryDelay, livePos, nextSkew, takeState, takeText, liveKeys, jump, clock,
  spokenTime, statusLine, failState, phoneName, tapGuard, pointerOwner, undoPairing, launchPair, nopeSays, REFUSED_BUZZ, REMOTE_TEXT
} from '../js/pad-remote.js'
import { installOffer, workerSupported, warmUrls, launchEntry, INSTALL_TEXT } from '../js/pwa.js'
import { detectPlatform } from '../js/platform.js'

const TRACKERS = KNOWN_TRACKERS.filter(t => t.startsWith('wss://'))
const STORE = 'mote:pad'
const bootUrl = location.href // before start() takes the pairing out of the address (launchEntry)
const REPEATS = new Set(['up', 'down', 'left', 'right', 'vol-up', 'vol-down', 'rew', 'ffw'])
const app = document.getElementById('app')
const ARROW = { up: 'M12 7l7 9H5z', down: 'M12 17l7-9H5z', left: 'M7 12l9-7v14z', right: 'M17 12l-9-7v14z' }
const arrow = d => { const s = icon('file'); s.firstChild.setAttribute('d', ARROW[d]); return s }

/* ---- the phone's record (pad-pair.js checkPhone): the one thing this page keeps ---- */
function load () { try { return checkPhone(JSON.parse(localStorage.getItem(STORE))) } catch { return checkPhone(null) } }
// -> saved? A pairing is used only once saved (pairWith): the TV binds it to this install id at once.
function save () { try { localStorage.setItem(STORE, JSON.stringify(S.rec)); return true } catch { return false } }

const S = {
  rec: load(),
  tv: null, // the entry of the Mote this remote drives now
  state: 'idle',
  sess: null,
  gen: 0, // a connection attempt that is no longer the current one ignores its own result
  attempt: 0,
  wasLive: false,
  retryT: 0,
  slowT: 0,
  play: null, skew: null, seq: 0, sentSeq: 0, sentAt: 0,
  typing: null, typedAt: 0, textT: 0, textAt: 0,
  gesture: false, others: [], said: '', saidAt: 0,
  drag: false, dragUntil: 0,
  installEv: null, used: false,
  lock: null, locking: false,
  undo: null, // { room, tvs }: the pairings a new one replaced, until it connects (undoPairing)
  el: {}
}
save() // a first visit keeps its new install id

const myName = () => S.rec.name || phoneName({ ua: navigator.userAgent, platform: navigator.userAgentData?.platform, mobile: navigator.userAgentData?.mobile })
const tvName = () => S.tv?.name || 'Mote'
const live = () => S.state === 'live' && !!S.sess

/* ---- haptics: Android only; iOS has none, and the press paints at once instead ---- */
function buzz (p) { if (S.rec.buzz && navigator.vibrate) try { navigator.vibrate(p) } catch { /* already gone */ } }
const refusedBuzz = () => buzz(REFUSED_BUZZ)

/* ---- the connection ---- */
function setState (st) {
  S.state = st
  if (st !== 'connecting') clearTimeout(S.slowT)
  if (st !== 'live') releaseLock()
  drawStatus()
}

async function connect () {
  if (!S.tv) return
  clearTimeout(S.retryT)
  const g = ++S.gen
  S.sess?.close(); S.sess = null
  if (!navigator.onLine) return setState('offline')
  setState(S.wasLive ? 'lost' : 'connecting')
  clearTimeout(S.slowT)
  if (!S.wasLive) S.slowT = setTimeout(() => { if (g === S.gen && S.state === 'connecting') setState('slow') }, SLOW_MS)
  try {
    const sess = await connectPad({
      tv: S.tv, inst: S.rec.inst, name: myName(), trackers: TRACKERS, RTC: RTCPeerConnection, WebSocket,
      onMessage: m => { if (g === S.gen) heard(m) },
      onClose: () => { if (g === S.gen) lost() }
    })
    if (g !== S.gen) { sess.close(); return }
    S.sess = sess; S.attempt = 0; S.wasLive = true
    if (S.undo?.room === S.tv.room) S.undo = null // the new pairing works: what it replaced is gone for good
    S.rec = usedTv(S.rec, S.tv.room, sess.name, Date.now()); save()
    S.tv = S.rec.tvs[0]
    setState('live')
    drawHead()
    buzz(15)
    say(`Connected to ${tvName()}.`)
    takeLock()
  } catch (e) {
    if (g !== S.gen) return
    const st = failState(e.code)
    if (st === 'asleep' && S.wasLive) return lost()
    S.wasLive = false
    if (undoPairing(st) && S.undo?.room === S.tv.room) return undoPair(st)
    setState(st)
  }
}

// The channel ended: try again a few times, quickly, before saying the TV is not answering.
function lost () {
  S.sess = null
  const d = retryDelay(S.attempt++)
  if (d == null) { S.wasLive = false; S.attempt = 0; return setState('asleep') }
  setState('lost')
  const g = S.gen
  S.retryT = setTimeout(() => { if (g === S.gen) connect() }, d)
}

function retryNow () { S.attempt = 0; connect() }

// A new pairing failed for good: the pairings it replaced come back, and the phone says why on the one it had.
function undoPair (st) {
  const back = S.undo; S.undo = null
  S.rec = checkPhone({ ...S.rec, tvs: back.tvs }); save()
  toast(statusLine(st, tvName()).text, 'bad')
  if (S.rec.tvs.length) switchTo(S.rec.tvs[0]); else { S.tv = null; setState('idle'); pairScreen() }
}

function switchTo (t) {
  S.gen++; S.sess?.close(); S.sess = null; clearTimeout(S.retryT)
  // the skew is this page's clock against the phone's: another page starts from its own first state
  S.tv = t; S.wasLive = false; S.play = null; S.skew = null; S.typing = null; S.others = []; S.gesture = false
  drawPad()
  connect()
}

/* ---- what the TV says ---- */
function heard (m) {
  // removed on the TV while connected: it says so before it closes the channel
  if (m.t === 'no') { S.gen++; S.sess?.close(); S.sess = null; S.wasLive = false; clearTimeout(S.retryT); setState(failState(m.why)); return }
  // an arrow at the edge only ticks; a refusal buzzes and says so
  if (m.t === 'nope') { const say = nopeSays(m); buzz(say.buzz); if (say.toast) toast(say.toast, 'bad'); return }
  if (m.t !== 'state') return
  const now = Date.now()
  if (m.play) S.skew = nextSkew(S.skew, m.play.at, now)
  if (!S.drag && now > S.dragUntil && takeState({ ack: m.ack, sent: S.sentSeq, sentAt: S.sentAt, now })) S.play = m.play
  else if (!m.play) S.play = null
  const wasTyping = S.typing
  S.typing = m.typing
  S.gesture = m.gesture; S.others = m.others
  if (m.focus && m.focus !== S.said && now - S.saidAt > 2000) { S.said = m.focus; S.saidAt = now; say(m.focus) }
  drawTyping(!wasTyping && !!m.typing)
  drawNp(); drawKeys(); drawStatus()
}

/* ---- sending ---- */
function send (m) {
  if (!live()) return false
  m.s = ++S.seq
  S.sentSeq = m.s; S.sentAt = Date.now()
  S.sess.send(m)
  if (!S.used) { S.used = true; drawHead() } // the install offer waits for the first press that worked
  return true
}

// The phone shows its own press at once and lets the page's later state confirm it (pad-remote takeState).
function guess (k) {
  const p = S.play
  if (!p) return
  const now = Date.now(); const pos = livePos(p, now, S.skew ?? 0)
  const at = now - (S.skew ?? 0)
  if (k === 'toggle') S.play = { ...p, paused: !p.paused, pos, at }
  else if (k === 'rew' || k === 'ffw') S.play = { ...p, pos: Math.max(0, Math.min(p.dur || Infinity, pos + (k === 'rew' ? -1 : 1) * jump(p))), at }
  else if (k === 'mute') S.play = { ...p, muted: !p.muted }
  drawNp()
}

function press (k, repeat = false) {
  if (!live() || !liveKeys(S.play).has(k)) { refusedBuzz(); return false }
  if (!send({ t: 'key', k, r: repeat || undefined })) return false
  buzz(repeat ? 4 : 8)
  guess(k)
  return true
}

/* ---- keys: a press goes out when the finger lands; a held one repeats ---- */
function holdable (btn, k) {
  let t = 0; let r = 0
  const tap = tapGuard(); const own = pointerOwner()
  const stop = () => { clearTimeout(t); clearInterval(r); btn.classList.remove('held') }
  btn.addEventListener('pointerdown', e => {
    if (e.button > 0 || !own.take(e.pointerId)) return
    btn.classList.add('held')
    tap.down() // sent or refused here: the click this touch makes is the same press either way
    if (!press(k)) return stop()
    if (REPEATS.has(k)) t = setTimeout(() => { r = setInterval(() => { if (!press(k, true)) stop() }, REPEAT_MS) }, HOLD_MS)
  })
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, e => { if (own.free(e.pointerId)) stop() })
  btn.addEventListener('pointercancel', () => tap.cancel()) // no click follows a cancelled touch
  // a keyboard or a screen reader activates by click alone; a touch already sent on pointerdown
  btn.addEventListener('click', e => { if (tap.click(e.detail)) press(k) })
  btn.addEventListener('contextmenu', e => e.preventDefault())
  return btn
}

function key (k, label, content, cls = '') {
  const b = h('button', { class: 'key ' + cls, type: 'button', 'aria-label': label, data: { k } }, content)
  S.el.keys.set(k, b)
  return holdable(b, k)
}

// The ring: five buttons, and a flick anywhere inside it is one move that way. A tap on a button inside
// the ring is sent when the finger lifts (it might turn out to be a flick); holding an arrow repeats.
function ring () {
  const el = h('div', { class: 'ring', role: 'group', 'aria-label': 'arrows' })
  const b = (k, label, content) => {
    const btn = h('button', { class: `key ${k === 'ok' ? 'ok' : 'dir ' + k}`, type: 'button', 'aria-label': label, data: { k } }, content)
    btn.addEventListener('click', e => { if (e.detail === 0) press(k) })
    S.el.keys.set(k, btn)
    return btn
  }
  el.append(b('up', 'up', arrow('up')), b('left', 'left', arrow('left')), b('ok', 'ok', 'ok'), b('right', 'right', arrow('right')), b('down', 'down', arrow('down')))
  let start = null; let t = 0; let r = 0
  const own = pointerOwner()
  const stop = () => { clearTimeout(t); clearInterval(r); start?.btn?.classList.remove('held') }
  el.addEventListener('pointerdown', e => {
    if (e.button > 0 || !own.take(e.pointerId)) return
    el.setPointerCapture(e.pointerId)
    const btn = e.target.closest('.key')
    start = { x: e.clientX, y: e.clientY, btn, k: btn?.dataset.k, moved: false, repeated: false }
    btn?.classList.add('held')
    if (start.k && start.k !== 'ok') {
      const s = start
      t = setTimeout(() => { s.repeated = true; press(s.k); r = setInterval(() => { if (!press(s.k, true)) stop() }, REPEAT_MS) }, HOLD_MS)
    }
  })
  el.addEventListener('pointermove', e => {
    if (!own.is(e.pointerId) || !start || start.moved) return
    if (swipeDir(e.clientX - start.x, e.clientY - start.y)) { start.moved = true; stop() }
  })
  el.addEventListener('pointerup', e => {
    if (!own.free(e.pointerId) || !start) return
    const s = start; stop(); start = null
    if (s.repeated) return
    const d = swipeDir(e.clientX - s.x, e.clientY - s.y)
    if (d) press(d)
    else if (s.k) press(s.k)
  })
  el.addEventListener('pointercancel', e => { if (own.free(e.pointerId)) { stop(); start = null } })
  el.addEventListener('contextmenu', e => e.preventDefault())
  return el
}

/* ---- the text bar: the whole value goes, at most every TEXT_EVERY_MS, never keystrokes ---- */
function typebar () {
  const input = h('input', { type: 'search', id: 'say', placeholder: 'search or type…', 'aria-label': 'type on the TV', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'go' })
  const sendText = () => { S.textT = 0; S.textAt = Date.now(); send({ t: 'text', v: input.value.slice(0, 512) }) }
  input.addEventListener('focus', () => { if (live() && !S.typing) send({ t: 'search' }) })
  input.addEventListener('input', () => {
    S.typedAt = Date.now()
    if (!live()) return
    if (!S.textT) S.textT = setTimeout(sendText, Math.max(0, TEXT_EVERY_MS - (Date.now() - S.textAt)))
  })
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    clearTimeout(S.textT); if (live()) sendText()
    send({ t: 'submit' }); buzz(8)
  })
  S.el.say = input
  return h('div', { class: 'typebar' }, input)
}

function drawTyping (appeared) {
  const input = S.el.say
  if (!input) return
  const f = S.typing
  const secret = f?.kind === 'secret'
  input.disabled = secret
  input.placeholder = secret ? REMOTE_TEXT.secret : f?.label || 'search or type…'
  if (secret) input.value = ''
  else if (f && takeText({ typedAt: S.typedAt, now: Date.now() }) && input.value !== f.value) input.value = f.value
  if (!f && document.activeElement === input) input.blur() // the TV's field let go: the keyboard goes too
  if (appeared && !secret) { const bar = input.parentElement; bar.classList.remove('ping'); void bar.offsetWidth; bar.classList.add('ping') }
}

/* ---- now playing ---- */
function nowPlaying () {
  const scrub = h('input', { type: 'range', class: 'scrub', min: 0, max: 1, step: 1, value: 0, 'aria-label': 'place' })
  const big = h('div', { class: 'big', 'aria-hidden': 'true', hidden: true })
  scrub.addEventListener('input', () => { S.drag = true; big.hidden = false; big.textContent = clock(+scrub.value); paint(+scrub.value) })
  const land = () => {
    if (!S.drag) return
    S.drag = false; big.hidden = true; S.dragUntil = Date.now() + 2000
    const to = +scrub.value
    if (S.play && send({ t: 'seek', to })) { S.play = { ...S.play, pos: to, at: Date.now() - (S.skew ?? 0) }; buzz(8) }
    drawNp()
  }
  scrub.addEventListener('change', land)
  scrub.addEventListener('pointerup', () => setTimeout(land, 0))
  const vol = h('input', { type: 'range', min: 0, max: 100, step: 5, value: 100, 'aria-label': 'volume' })
  vol.addEventListener('change', () => { if (send({ t: 'vol', v: +vol.value / 100 })) buzz(8) })
  const more = h('button', { class: 'quiet more', type: 'button', 'aria-expanded': 'false', 'aria-label': 'more' }, '⌃')
  const np = h('section', { class: 'np idle', 'aria-label': 'now playing' },
    h('div', { class: 'tt' }), h('div', { class: 'sub' }), more,
    h('div', { class: 'times' }, h('span', { class: 'cur' }, '0:00'), scrub, h('span', { class: 'dur' }, '–:––')),
    h('div', { class: 'sheet' }, h('div', { class: 'row' }, h('span', { class: 'w' }, 'vol'), vol, key('mute', 'mute', h('span', { class: 'w' }, 'mute')))))
  more.addEventListener('click', () => { const open = np.classList.toggle('open'); more.setAttribute('aria-expanded', String(open)); more.textContent = open ? '⌄' : '⌃' })
  const paint = pos => {
    const d = S.play?.dur || 0
    np.querySelector('.cur').textContent = clock(pos)
    scrub.style.setProperty('--p', d ? `${(pos / d) * 100}%` : '0%')
    scrub.setAttribute('aria-valuetext', spokenTime(pos, d))
  }
  Object.assign(S.el, { np, scrub, vol, big, paint })
  return [np, big]
}

function drawNp () {
  const { np, scrub, vol, paint } = S.el
  if (!np) return
  const p = S.play
  np.classList.toggle('idle', !p)
  np.querySelector('.tt').textContent = p ? p.title : REMOTE_TEXT.nothing
  np.querySelector('.sub').textContent = p ? p.sub : ''
  np.querySelector('.times').hidden = !p || !(p.dur > 0)
  np.querySelector('.more').hidden = !p
  if (!p) return
  np.querySelector('.dur').textContent = clock(p.dur)
  scrub.max = String(Math.max(1, Math.floor(p.dur)))
  if (!S.drag) { const pos = livePos(p, Date.now(), S.skew ?? 0); scrub.value = String(Math.floor(pos)); paint(pos) }
  if (document.activeElement !== vol) vol.value = String(Math.round((p.muted ? 0 : p.vol) * 100))
  const tog = S.el.keys.get('toggle')
  if (tog) { tog.replaceChildren(icon(p.paused ? 'play' : 'pause')); tog.setAttribute('aria-label', p.paused ? 'play' : 'pause') }
  for (const k of ['rew', 'ffw']) {
    const b = S.el.keys.get(k)
    b?.replaceChildren(h('span', { class: 'w' }, (k === 'rew' ? '−' : '+') + jump(p)))
    b?.setAttribute('aria-label', `${k === 'rew' ? 'back' : 'ahead'} ${jump(p)} seconds`)
  }
}

function drawKeys () {
  const on = live() ? liveKeys(S.play) : new Set()
  for (const [k, b] of S.el.keys || []) b.setAttribute('aria-disabled', String(!on.has(k)))
}

/* ---- the header and the status line ---- */
function drawHead () {
  const { dot, nm, install } = S.el
  if (!dot) return
  nm.textContent = tvName()
  const offer = installOffer({ prompt: !!S.installEv, standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true, platform: detectPlatform({ ua: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints }) })
  install.hidden = !(S.used && offer === 'button')
}

function drawStatus () {
  const { dot, status, pad } = S.el
  if (!dot) return
  const line = statusLine(S.state, tvName(), { gesture: S.gesture, others: S.others })
  dot.className = 'dot ' + line.dot
  status.replaceChildren(...[
    line.text && h('span', {}, line.text),
    line.retry && h('button', { class: 'link', type: 'button', onclick: retryNow }, 'try again'),
    line.forget && h('button', { class: 'link', type: 'button', onclick: () => askForget(S.tv) }, 'forget'),
    line.forget && h('button', { class: 'link', type: 'button', onclick: () => pairScreen() }, 'pair again')].filter(Boolean))
  pad.classList.toggle('off', S.state !== 'live')
  drawKeys()
  const words = line.text || (S.state === 'live' ? `Connected to ${tvName()}.` : '')
  if (words && words !== S.el.lastSaid) { S.el.lastSaid = words; say(words) }
}

function say (text) { if (S.el.live) { S.el.live.textContent = ''; setTimeout(() => { S.el.live.textContent = text }, 50) } }

/* ---- screens ---- */
function drawPad () {
  S.el = { keys: new Map() }
  const dot = h('span', { class: 'dot' })
  const nm = h('span', { class: 'nm' })
  const install = h('button', { class: 'quiet', type: 'button', hidden: true, title: INSTALL_TEXT.title, onclick: installNow }, INSTALL_TEXT.button)
  const status = h('p', { class: 'status' })
  const head = h('header', { class: 'bar' },
    h('button', { class: 'who', type: 'button', 'aria-label': 'choose the Mote', onclick: tvMenu }, dot, nm, h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾')),
    install,
    h('button', { class: 'quiet', type: 'button', 'aria-label': 'menu', onclick: mainMenu }, '⋯'))
  const live = h('div', { class: 'sr', role: 'status', 'aria-live': 'polite' })
  Object.assign(S.el, { dot, nm, install, status, live })
  const pad = h('div', { class: 'pad off' },
    typebar(),
    ring(),
    ...nowPlaying(),
    h('div', { class: 'keys navkeys' }, key('back', 'back', h('span', { class: 'w' }, 'back')), key('home', 'home', h('span', { class: 'w' }, 'home')), key('fill', 'fill the screen', icon('expand'))),
    h('div', { class: 'keys tr' }, key('prev', 'previous', icon('prev')), key('rew', 'back 10 seconds', h('span', { class: 'w' }, '−10')), key('toggle', 'play', icon('play'), 'go'), key('ffw', 'ahead 10 seconds', h('span', { class: 'w' }, '+10')), key('next', 'next', icon('next'))),
    h('div', { class: 'keys vol' }, key('vol-down', 'volume down', h('span', { class: 'w' }, 'vol −')), key('vol-up', 'volume up', h('span', { class: 'w' }, 'vol +'))))
  S.el.pad = pad
  app.replaceChildren(head, status, pad, live)
  drawHead(); drawNp(); drawTyping(false); drawStatus()
}

function tvMenu () {
  const close = modal(h('h3', {}, 'Motes'),
    h('div', { class: 'menu' },
      S.rec.tvs.map(t => h('button', { type: 'button', class: t.room === S.tv?.room ? 'cur' : '', onclick: () => { close(); if (t.room !== S.tv?.room) switchTo(t) } },
        h('span', { class: 'dot ' + (t.room === S.tv?.room && S.state === 'live' ? 'live' : '') }), t.name || 'Mote')),
      h('button', { type: 'button', onclick: () => { close(); pairScreen() } }, '+ ', REMOTE_TEXT.pairHead)),
    h('div', { class: 'acts' }, h('button', { class: 'btn sec', type: 'button', onclick: () => close() }, 'close')))
}

function mainMenu () {
  const platform = detectPlatform({ ua: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints })
  const offer = installOffer({ prompt: !!S.installEv, standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true, platform })
  const close = modal(h('h3', {}, 'remote'),
    h('div', { class: 'menu' },
      navigator.vibrate && h('button', { type: 'button', role: 'switch', 'aria-checked': String(S.rec.buzz), onclick: () => { S.rec.buzz = !S.rec.buzz; save(); close(); toast(S.rec.buzz ? 'Vibrate on.' : 'Vibrate off.') } }, `vibrate: ${S.rec.buzz ? 'on' : 'off'}`),
      h('button', { type: 'button', onclick: () => { close(); askName() } }, `name: ${myName()}`),
      S.tv && h('button', { type: 'button', class: 'danger', onclick: () => { close(); askForget(S.tv) } }, `forget ${tvName()}`),
      offer === 'button' && h('button', { type: 'button', onclick: () => { close(); installNow() } }, INSTALL_TEXT.button),
      offer === 'ios' && h('p', {}, REMOTE_TEXT.iosInstall)),
    h('p', { class: 'pad-note' }, REMOTE_TEXT.volNote),
    h('div', { class: 'acts' }, h('button', { class: 'btn sec', type: 'button', onclick: () => close() }, 'close')))
}

function askName () {
  const input = h('input', { type: 'text', value: S.rec.name, placeholder: myName(), maxlength: MAX_NAME, 'aria-label': REMOTE_TEXT.namePlaceholder, autocomplete: 'off' })
  const close = modal(h('h3', {}, 'Name this phone'), h('p', {}, 'The TV shows this name. It changes there the next time this phone connects.'), input,
    h('div', { class: 'acts' },
      h('button', { class: 'btn sec', type: 'button', onclick: () => close() }, 'cancel'),
      h('button', { class: 'btn', type: 'button', onclick: () => { S.rec.name = cleanName(input.value); save(); close() } }, 'save')))
}

function askForget (t) {
  if (!t) return
  const close = modal(h('h3', {}, REMOTE_TEXT.forgetAsk(t.name || 'this Mote')), h('p', {}, 'This phone stops being its remote. Remove it on the TV too, under devices, remotes.'),
    h('div', { class: 'acts' },
      h('button', { class: 'btn sec', type: 'button', onclick: () => close() }, 'cancel'),
      h('button', { class: 'btn', type: 'button', onclick: () => { close(); forget(t) } }, 'forget')))
}

function forget (t) {
  S.rec = forgetTv(S.rec, t.room); save(); S.undo = null
  if (S.tv?.room !== t.room) return
  S.gen++; S.sess?.close(); S.sess = null; clearTimeout(S.retryT)
  S.tv = null; S.wasLive = false; setState('idle')
  if (S.rec.tvs.length) switchTo(S.rec.tvs[0]); else pairScreen()
}

// No pairing yet, or another one: how to pair, a field for a pasted link, and the Motes already paired.
function pairScreen () {
  S.el = { keys: new Map() }
  const input = h('input', { type: 'text', name: 'l', placeholder: REMOTE_TEXT.pairPlaceholder, 'aria-label': REMOTE_TEXT.pairPlaceholder, autocomplete: 'off', spellcheck: 'false' })
  app.replaceChildren(h('section', { class: 'pair' },
    h('h1', {}, REMOTE_TEXT.title),
    S.rec.tvs.length > 0 && [h('h2', {}, 'paired'), h('ul', { class: 'tvs' }, S.rec.tvs.map(t => h('li', {}, h('button', { type: 'button', onclick: () => switchTo(t) }, h('span', { class: 'nm' }, t.name || 'Mote'), h('span', { class: 'st' }, 'use')))))],
    h('h2', {}, REMOTE_TEXT.pairHead),
    h('p', {}, REMOTE_TEXT.pairHow),
    h('form', { onsubmit: e => { e.preventDefault(); const p = parsePair(input.value); if (!p) { toast(REMOTE_TEXT.pairBad, 'bad'); return } askPair(p) } },
      input, h('button', { class: 'btn', type: 'submit' }, 'pair'))))
}

// A pairing link opened: nothing is contacted until "pair" is pressed (the same as a bridge's join link).
function askPair (p) {
  S.el = { keys: new Map() }
  const name = h('input', { type: 'text', value: S.rec.name, placeholder: myName(), maxlength: MAX_NAME, 'aria-label': REMOTE_TEXT.namePlaceholder, autocomplete: 'off' })
  app.replaceChildren(h('section', { class: 'pair' },
    h('h1', {}, REMOTE_TEXT.pairAsk),
    h('p', {}, 'This phone becomes a remote for the Mote that showed the link. The link works once.'),
    h('h2', {}, 'this phone'), name,
    h('form', { onsubmit: e => { e.preventDefault(); pairWith(p, name.value) } },
      h('button', { class: 'btn sec', type: 'button', onclick: () => S.rec.tvs.length ? switchTo(S.rec.tvs[0]) : pairScreen() }, 'cancel'),
      h('button', { class: 'btn', type: 'submit' }, 'pair'))))
  name.focus()
}

// The pairing is saved (with this phone's install id) before the link is used, or not used at all: the TV binds
// the link to that id at once. What it replaces is kept aside until it connects (undoPair).
function pairWith (p, name) {
  const before = S.rec
  S.rec = addTv({ ...S.rec, name: cleanName(name) }, p, Date.now())
  if (!save()) { S.rec = before; toast(REMOTE_TEXT.unsaved, 'bad'); return }
  S.undo = { room: p.room, tvs: before.tvs }
  switchTo(S.rec.tvs[0])
}

/* ---- the installed app, the screen kept on, coming back ---- */
async function installNow () {
  const ev = S.installEv
  if (!ev) return
  S.installEv = null; drawHead()
  try { await ev.prompt() } catch { /* already gone */ }
}
addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEv = e; drawHead() })
addEventListener('appinstalled', () => { S.installEv = null; drawHead() })

// A lock that arrives after the connection ended (or another began, or the page was hidden) is let go at once:
// releaseLock ran while it was still on its way.
async function takeLock () {
  if (S.lock || S.locking || !navigator.wakeLock || document.visibilityState !== 'visible') return
  const g = S.gen; S.locking = true
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (g !== S.gen || !live() || document.visibilityState !== 'visible') { lock.release().catch(() => {}); return }
    S.lock = lock
    lock.addEventListener('release', () => { if (S.lock === lock) S.lock = null })
  } catch { /* already gone */ } finally { S.locking = false }
}
function releaseLock () { S.lock?.release().catch(() => {}); S.lock = null }

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return releaseLock()
  if (!S.tv) return
  if (live()) takeLock()
  else if (S.state !== 'gone' && S.state !== 'used' && S.state !== 'fake') retryNow()
})
addEventListener('online', () => { if (S.tv && !live()) retryNow() })
addEventListener('offline', () => { if (S.tv && !live()) setState('offline') })

// the bar moves by the phone's own clock between the page's messages
setInterval(() => { if (S.play && !S.play.paused && !S.drag) drawNp() }, 500)

/* ---- start ---- */
function start () {
  if (!window.isSecureContext || typeof RTCPeerConnection !== 'function' || !crypto?.subtle) {
    app.replaceChildren(h('section', { class: 'pair' }, h('h1', {}, REMOTE_TEXT.title), h('p', {}, REMOTE_TEXT.insecure)))
    return
  }
  // the same service worker as the page (one scope, ../), so the remote opens offline too
  if (workerSupported({ serviceWorker: 'serviceWorker' in navigator, secure: window.isSecureContext })) {
    const controlled = !!navigator.serviceWorker.controller
    navigator.serviceWorker.register('../sw.js', { scope: '../', updateViaCache: 'none' }).then(async () => {
      // a first visit loaded before the worker controlled it: it is told what was loaded, as the page does
      const urls = warmUrls({ controlled, page: location.href, entries: performance.getEntriesByType('resource') })
      if (urls.length) (await navigator.serviceWorker.ready).active?.postMessage({ type: 'mote:warm', urls })
    }).catch(() => {})
  }
  // #p=…: the fragment leaves the address at once, so a reload or a shared screenshot does not carry it
  const p = location.hash.includes('p=') ? parsePair(location.hash) : null
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  if (p) return askPair(p)
  if (S.rec.tvs.length) return switchTo(S.rec.tvs[0])
  pairScreen()
}
start()
// The installed remote focused by another pairing link (launch_handler focus-existing): it asks about that
// one here. The visit's first entry repeats the address start() already read (bootUrl).
let firstLaunch = true
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(params => {
    const what = launchEntry({ targetURL: params.targetURL || null }, bootUrl, firstLaunch)
    firstLaunch = false
    const p = what.url && launchPair(what.url, location.origin)
    if (!p) return
    S.gen++; S.sess?.close(); S.sess = null; clearTimeout(S.retryT)
    askPair(p)
  })
}
