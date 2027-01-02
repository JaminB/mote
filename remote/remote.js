// The remote app: draws the screen and wires the browser to the decisions in js/pad-*.js (every rule there
// is unit-tested; this file is the thin, browser-bound shell, run by hand in Chrome).
//
// Two pivots, Zune style: "remote" (the touchpad or the ring, the section strip, search, back and home, a
// mini bar of what plays) and "playing" (the picture, the title, the bar, the transport, subtitles, speed,
// volume). The app goes to "playing" when something starts and back when it stops (pad-remote autoSwitch);
// a tap on a pivot's name or a sideways swipe off the touchpad switches by hand. In landscape and on a tablet
// both show side by side. A Mote that does not answer gets a card of its own, with the other pairings.
//
// One code, two shells (js/pad-mount.js): remote/index.html, which marks its root and is mounted at the end of
// this file, and a layer inside Mote. Nothing runs before mountRemote, and close() takes back all it started.
import { h, icon, toast, modal as openModal, stepLine } from '../js/ui.js'
import { onStep, stepText, stepWords } from '../js/otherstep.js'
import { KNOWN_TRACKERS } from '../js/codec.js'
import { parsePair, checkPhone, readPhone, addTv, usedTv, hintTv, forgetTv, addedTv, withoutAdded, cleanName, surfOf, MAX_NAME } from '../js/pad-pair.js'
import { connectPad } from '../js/pad-client.js'
import { lifetime, headAction, menuRows, isOwn, firstMote, sideBySide, stepKey, otherWindow, turns, remoteAble } from '../js/pad-mount.js'
import {
  HOLD_MS, REPEAT_MS, TEXT_EVERY_MS, SLOW_MS, swipeDir, retryDelay, askTwice, livePos, nextSkew, takeState, takeText, liveKeys, jump, clock,
  modesOf, modeWanted, BOOK_KEYS, bookLine, spokenTime, statusLine, failState, RETRIED, phoneName, tapGuard, pointerOwner, undoPairing, launchPair, nopeSays, pace, hintKeeper, REFUSED_BUZZ, wordsFor, lineWords, REMOTE_HELP, REMOTE_CHECK,
  PIVOTS, IDLE_MS, screenOf, autoSwitch, sectionStrip, touchStart, touchMore, padSteps, isTap, edgeDir, artJoin, keepArt, artFor, playLine, rateLabel, transport
} from '../js/pad-remote.js'
import { installOffer, workerSupported, warmUrls, launchEntry, INSTALL_TEXT } from '../js/pwa.js'
import { detectPlatform } from '../js/platform.js'
import { HOST } from '../js/host.js'

const TRACKERS = KNOWN_TRACKERS.filter(t => t.startsWith('wss://'))
const STORE = 'mote:pad'
const REPEATS = new Set(['up', 'down', 'left', 'right', 'vol-up', 'vol-down', 'rew', 'ffw'])
const ARROW = { up: 'M12 7l7 9H5z', down: 'M12 17l7-9H5z', left: 'M7 12l9-7v14z', right: 'M17 12l-9-7v14z' }
const arrow = d => { const s = icon('file'); s.firstChild.setAttribute('d', ARROW[d]); return s }
const at = rel => new URL(rel, import.meta.url).href // an address beside this file, whichever page mounted it

/* ---- the phone's record (pad-pair.js checkPhone): the one thing this page keeps ---- */
// -> null when what is stored cannot be read: the list in memory is then the good one
function load () { try { return readPhone(localStorage.getItem(STORE)) } catch { return null } }

let current = null // the one mount of this page: two would take the connection from each other

/**
 * The remote, drawn into box, whose size its layout follows (remote.css .rmt-box). shell: 'page' (remote/) | 'app'
 * (a layer inside Mote). own: the rooms of the Mote it is open in, which it never controls. onClose: the user closed
 * it from inside; it is not called for close(). room: the Mote to start with (else the one used last); pair: a pairing link
 * to ask about first. onChange({ room, live }): the record or the connection changed, and which Mote this is on.
 * pair: a pairing link to ask about; sure: that was asked already, so it is paired at once.
 * -> { close, use, ask, forget }. close: ends the connection and takes back all the mount started; box is empty again.
 * use(room), ask(pair), forget(room): as from inside.
 */
export function mountRemote (box, { shell = 'app', own = () => [], onClose = () => {}, onChange = () => {}, room = '', pair = null, sure = false } = {}) {
  current?.close()
  const { TEXT, w } = wordsFor(shell)
  const life = lifetime()
  // shadowed on purpose: nothing in a mount can start a timer that outlives it
  const { setTimeout, clearTimeout, setInterval, clearInterval, listen } = life
  const bootUrl = location.href // before start() takes the pairing out of the address (launchEntry)
  const root = h('div', { class: 'rmt app' })
  box.classList.add('rmt-box')
  box.replaceChildren(root)
  // Inside Mote the keys go to what has the focus, so a redraw that took the focused control away (or hid it) gives the
  // focus to the box: the arrows go on moving the other Mote. A focus elsewhere on the page is never taken.
  const inBox = () => shell === 'app' && box.contains(document.activeElement)
  function keepFocus (had) {
    const a = document.activeElement
    if (had && !box.hidden && (a === document.body || (box.contains(a) && !a.getClientRects().length))) box.focus({ preventScroll: true })
  }
  function put (...nodes) { const had = inBox(); root.replaceChildren(...nodes); keepFocus(had) }
  const wide = () => sideBySide({ w: box.clientWidth, h: box.clientHeight })

  // -> saved? A pairing is used only once saved (pairWith): the TV binds it to this install id at once.
  function save () { try { localStorage.setItem(STORE, JSON.stringify(S.rec)) } catch { return false } onChange(onNow()); return true }

  const S = {
    rec: load() || checkPhone(null),
    tv: null, // the entry of the Mote this remote drives now
    state: 'idle',
    saw: null, // what the last try that found the Mote but not a way to it saw (pad-link iceSaw)
    sess: null,
    f: 1, // the feature level the phone and that Mote both speak (pad-wire FEATURES)
    gen: 0, // a connection attempt that is no longer the current one ignores its own result
    attempt: 0,
    wasLive: false,
    retryT: 0,
    slowT: 0,
    play: null, skew: null, seq: 0, sentSeq: 0, sentAt: 0,
    tvPlay: null, // the play the TV last said, for autoSwitch (S.play may be the phone's own guess)
    typing: null, typedAt: 0, textT: 0, textAt: 0,
    gesture: false, others: [], said: '', saidAt: 0,
    pivot: 'remote', tvPivot: '', layer: 'page',
    // autoSwitch: the user chose a pivot on this connection; a play was seen on it; since when nothing is open
    byHand: false, seenPlay: false, idleAt: null, idleT: 0,
    arts: [], held: null, // pictures: the few kept in memory (pad-remote keepArt), the one being joined
    drag: false, dragUntil: 0,
    installEv: null, used: false,
    lock: null, locking: false,
    trying: null, // the try to connect under way (pad-mount attempt)
    undo: null, // what a new pairing replaced (pad-pair addedTv) and the Mote used before it, until it connects (undoPairing)
    el: {}
  }

  const myName = () => S.rec.name || phoneName({ ua: navigator.userAgent, platform: navigator.userAgentData?.platform, mobile: navigator.userAgentData?.mobile, other: shell === 'app' ? 'computer' : 'phone' })
  const tvName = () => S.tv?.name || 'Mote'
  // this pairing never connected: a Mote gives its name when it does, and what a new link for a known one replaced is kept until then
  const fresh = () => !!S.tv && (!S.tv.name || !!S.tv.was || S.undo?.room === S.tv.room)
  const live = () => S.state === 'live' && !!S.sess
  const onNow = () => ({ room: S.tv?.room || '', live: live() })

  /* ---- what differs inside Mote ---- */
  const mine = t => isOwn(t, own())
  const first = () => firstMote(S.rec.tvs, own())
  const known = id => S.rec.tvs.find(t => t.room === id && !mine(t))
  const home = () => { const t = known(room) || first(); room = ''; if (t) switchTo(t); else pairScreen() }
  const useWord = t => mine(t) ? TEXT.itself : 'use'

  // A dialog in the page's own #modal, marked as the remote's so that its styles reach it.
  let shut = () => {}
  function modal (...content) {
    const close = openModal(...content)
    const dlg = document.getElementById('modal').firstElementChild
    dlg.classList.add('rmt')
    if (shell === 'app') dlg.dataset.pad = 'no' // names other Motes: nothing for a phone that controls this one
    // what opened it may be gone by now, redrawn under it
    if (shell === 'app') dlg.addEventListener('closed', () => queueMicrotask(() => { if (!life.over() && document.getElementById('modal').hidden) keepFocus(true) }))
    shut = () => { if (dlg.isConnected) close() } // another dialog in its place is not the remote's to close
    return close
  }

  /* ---- haptics: Android only; iOS has none, and the press paints at once instead ---- */
  function buzz (p) { if (S.rec.buzz && navigator.vibrate) try { navigator.vibrate(p) } catch { /* already gone */ } }
  const refusedBuzz = () => buzz(REFUSED_BUZZ)

  /* ---- the connection ---- */
  function setState (st) {
    S.state = st
    if (st !== 'connecting') clearTimeout(S.slowT)
    if (st !== 'live') releaseLock()
    drawStatus()
    onChange(onNow())
  }

  // Ends the connection, or the try to make one: a try that went on would, once through, push out the window that has it.
  function drop () {
    S.gen++
    S.trying?.stop(); S.trying = null
    S.sess?.close(); S.sess = null
    clearTimeout(S.retryT)
  }

  // again: the second offer to a Mote used just now (pad-remote.js askTwice)
  async function connect (again = false) {
    if (!S.tv) return
    drop()
    const g = S.gen
    if (!navigator.onLine) return setState('offline')
    setState(S.wasLive ? 'lost' : 'connecting')
    clearTimeout(S.slowT)
    const soon = S.wasLive || again ? null : askTwice(S.tv.used, Date.now())
    if (!S.wasLive && !soon) S.slowT = setTimeout(() => { if (g === S.gen && S.state === 'connecting') setState('slow') }, SLOW_MS)
    const one = S.trying = life.attempt()
    try {
      const sess = await connectPad({
        tv: S.tv, inst: S.rec.inst, name: myName(), trackers: TRACKERS, RTC: RTCPeerConnection, WebSocket, timers: life, signal: one.signal, ...(soon && { timeoutMs: soon }),
        onMessage: m => { if (g === S.gen) heard(m) },
        onClose: () => { if (g === S.gen) turn.taken() ? yieldNow() : lost() }
      })
      if (g !== S.gen) { sess.close(); return }
      S.sess = sess; S.f = sess.f; S.attempt = 0; S.wasLive = true
      S.byHand = false; S.seenPlay = false; S.idleAt = Date.now(); clearTimeout(S.idleT)
      if (S.undo?.room === S.tv.room) S.undo = null // the new pairing works: what it replaced is gone for good
      S.rec = usedTv(S.rec, S.tv.room, sess.name, Date.now()); save()
      S.tv = S.rec.tvs[0]
      windows?.postMessage(turn.have())
      setState('live')
      drawHead()
      buzz(15)
      say(`Connected to ${tvName()}.`)
      takeLock()
    } catch (e) {
      if (g !== S.gen) return
      const st = failState(e.code)
      if (soon && st === 'asleep') return connect(true)
      S.saw = e.saw || null
      if (RETRIED.has(st) && S.wasLive) return lost(st)
      S.wasLive = false
      if (undoPairing(st) && (S.undo?.room === S.tv.room || S.tv.was)) return undoPair(st)
      giveUp()
      setState(st)
    } finally { one.stop() }
  }

  // The channel ended, or a try to get it back did (st: where): try again a few times, quickly, before saying so.
  function lost (st = 'asleep') {
    S.sess = null
    const d = retryDelay(S.attempt++)
    if (d == null) { S.wasLive = false; S.attempt = 0; giveUp(); return setState(st) }
    setState('lost')
    const g = S.gen
    S.retryT = setTimeout(() => { if (g === S.gen) connect() }, d)
  }

  function retryNow () { S.attempt = 0; connect() }

  // The user asked for the connection here: any other window that has it lets go once it stands here (pad-mount turns).
  const windows = typeof BroadcastChannel === 'function' ? new BroadcastChannel(STORE) : null
  const turn = turns()
  const claim = () => { giveUp(); windows?.postMessage(turn.claim(S.tv.room)) } // what it claimed before is no longer wanted
  const giveUp = () => { const m = turn.giveUp(); if (m) windows?.postMessage(m) }
  function askNow () { claim(); retryNow() }
  function yieldNow () { drop(); S.wasLive = false; setState('elsewhere') }
  if (windows) windows.onmessage = e => { if (S.tv && S.tv.room === turn.room() && S.state !== 'elsewhere' && turn.hear(e.data, live())) yieldNow() }

  // A window that is closed or put to sleep while it tries says nothing more, and another one would wait for it.
  listen(window, 'pagehide', () => { if (!live()) giveUp() })
  listen(document, 'freeze', () => { if (!live()) giveUp() })

  // A new pairing failed for good: what it replaced comes back, in the list as every window has it now, and the phone
  // says why on the Mote it had before. After a reload only the entry knows what it replaced (pad-pair `was`).
  function undoPair (st) {
    const was = S.undo?.room === S.tv.room ? S.undo : { room: S.tv.room, id: S.tv.id, back: [], from: S.tv.room }
    S.undo = null
    giveUp()
    S.rec = withoutAdded(load() || S.rec, was); save()
    const line = lineWords(statusLine(st, tvName(), { fresh: true }), w, tvName())
    toast([line.text, ...(line.steps || []).map(stepLine)], 'bad')
    const t = S.rec.tvs.find(x => x.room === was.from && !mine(x)) || first()
    if (t) switchTo(t); else { S.tv = null; setState('idle'); pairScreen() }
  }

  function switchTo (t) {
    hints.stop()
    drop()
    // the skew is this page's clock against the phone's: another page starts from its own first state
    S.tv = t; S.wasLive = false; S.play = null; S.tvPlay = null; S.skew = null; S.typing = null; S.others = []; S.gesture = false
    S.f = 1; S.tvPivot = ''; S.layer = 'page'; S.book = null; S.arts = []; S.held = null; S.pivot = 'remote'
    drawPad()
    claim()
    connect()
  }

  /* ---- what the TV says ---- */
  // However often that Mote speaks, it costs one refusal on screen at a time and one write a second.
  const buzzDue = pace(150); const toastDue = pace(8000) // the toast stands for 7 s (ui.js)
  const hints = hintKeeper(h => {
    if (!S.tv || (S.tv.h || '') === h) return
    S.rec = hintTv(S.rec, S.tv.room, h); save()
    S.tv = S.rec.tvs.find(t => t.room === S.tv.room) || S.tv
  }, 1000, life)
  function heard (m) {
    // removed on the TV while connected: it says so before it closes the channel
    if (m.t === 'no') { drop(); S.wasLive = false; setState(failState(m.why)); return }
    // an arrow at the edge only ticks; a refusal buzzes and says so
    if (m.t === 'nope') { const say = nopeSays(m); const t = Date.now(); if (buzzDue(t)) buzz(say.buzz); if (say.toast && toastDue(t)) toast(w(say.toast), 'bad'); return }
    // a part of the playing item's picture: joined, checked whole, kept in memory only (pad-remote artJoin)
    if (m.t === 'art') {
      const r = artJoin(S.held, m, S.tvPlay?.art)
      S.held = r.held
      if (r.url) { S.arts = keepArt(S.arts, m.id, r.url); drawArt() }
      return
    }
    // where that Mote's bridge answers now (pad-meet.js): asked at the next connection
    if (m.t === 'at') { hints.give(m.h); return }
    if (m.t !== 'state') return
    const now = Date.now()
    if (m.play) S.skew = nextSkew(S.skew, m.play.at, now)
    if (!S.drag && now > S.dragUntil && takeState({ ack: m.ack, sent: S.sentSeq, sentAt: S.sentAt, now })) S.play = m.play
    else if (!m.play) S.play = null
    const wasTyping = S.typing
    const was = S.tvPlay
    S.tvPlay = m.play
    if (!m.play || m.play.art !== was?.art) S.held = null
    S.typing = m.typing
    S.gesture = m.gesture; S.others = m.others
    S.tvPivot = m.pivot; S.layer = m.layer; S.book = m.book || null
    autoPivot(was, m.play, !wasTyping && m.typing ? m.typing : null, now) // against the quiet as it stood before this state
    if (m.play) S.seenPlay = true
    // something open again ends the quiet; nothing open starts it (and looks again once it has lasted)
    if (m.play) { S.idleAt = null; clearTimeout(S.idleT) } else if (was || S.idleAt == null) {
      S.idleAt = was ? now : S.idleAt ?? now
      clearTimeout(S.idleT); S.idleT = setTimeout(quietSwitch, IDLE_MS + 50)
    }
    if (m.focus && m.focus !== S.said && now - S.saidAt > 2000) { S.said = m.focus; S.saidAt = now; say(m.focus) }
    drawTyping(!wasTyping && !!m.typing)
    drawBook(); drawStrip(); drawNp(); drawKeys(); drawStatus()
  }

  function autoPivot (was, now, typing, t) {
    const pivot = autoSwitch({ pivot: S.pivot, was, now, typing, byHand: S.byHand, first: !S.seenPlay, idle: S.idleAt, t })
    if (pivot !== S.pivot) setPivot(pivot, false)
  }
  // nothing has been open for IDLE_MS: back to "remote" (unless the user chose a pivot)
  function quietSwitch () { if (live() && !S.tvPlay) autoPivot(null, null, null, Date.now()) }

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
  function guess (k, to) {
    const p = S.play
    if (!p) return
    const now = Date.now(); const pos = livePos(p, now, S.skew ?? 0)
    const at = now - (S.skew ?? 0)
    if (k === 'toggle') S.play = { ...p, paused: !p.paused, pos, at }
    else if (k === 'rew' || k === 'ffw') S.play = { ...p, pos: Math.max(0, Math.min(p.dur || Infinity, pos + (k === 'rew' ? -1 : 1) * jump(p))), at }
    else if (k === 'mute') S.play = { ...p, muted: !p.muted }
    else if (k === 'fill') S.play = { ...p, fill: !p.fill }
    else if (k === 'shuffle' || k === 'repeat') S.play = { ...p, [k]: to }
    drawNp()
  }

  function press (k, repeat = false) {
    if (!live() || !liveKeys(S.play, S.f, S.book).has(k)) { refusedBuzz(); return false }
    const to = modeWanted(S.play, k)
    if (!send({ t: 'key', k, r: repeat || undefined, to })) return false
    buzz(repeat ? 4 : 8)
    guess(k, to)
    return true
  }

  /* ---- keys: a press goes out when the finger lands; a held one repeats ---- */
  function holdable (btn, k) {
    let t = 0; let r = 0
    const tap = tapGuard(); const own = pointerOwner()
    const stop = () => { clearTimeout(t); clearInterval(r); btn.classList.remove('held') }
    btn.addEventListener('pointerdown', e => {
      if (e.button > 0) return
      if (!own.take(e.pointerId)) return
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
    ;(S.el.keys.get(k) || S.el.keys.set(k, []).get(k)).push(b)
    return holdable(b, k)
  }
  const keysOf = k => S.el.keys.get(k) || []

  // The ring: five buttons, and a flick anywhere inside it is one move that way. A tap on a button inside
  // the ring is sent when the finger lifts (it might turn out to be a flick); holding an arrow repeats.
  function ring () {
    const el = h('div', { class: 'ring', role: 'group', 'aria-label': 'arrows' })
    const b = (k, label, content) => {
      const btn = h('button', { class: `key ${k === 'ok' ? 'ok' : 'dir ' + k}`, type: 'button', 'aria-label': label, data: { k } }, content)
      btn.addEventListener('click', e => { if (e.detail === 0) press(k) })
      ;(S.el.keys.get(k) || S.el.keys.set(k, []).get(k)).push(btn)
      return btn
    }
    el.append(b('up', 'up', arrow('up')), b('left', 'left', arrow('left')), b('ok', 'ok', 'ok'), b('right', 'right', arrow('right')), b('down', 'down', arrow('down')))
    let start = null; let t = 0; let r = 0
    const own = pointerOwner()
    const stop = () => { clearTimeout(t); clearInterval(r); start?.btn?.classList.remove('held') }
    el.addEventListener('pointerdown', e => {
      if (e.button > 0) return
      if (!own.take(e.pointerId)) return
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

  // The touchpad: a swipe moves one step per STEP_PX along the axis it started on, each step a tick; a tap is
  // ok; a finger held at the edge it moved toward keeps moving that way (pad-remote padSteps, isTap, edgeDir).
  // A screen reader gets the five buttons inside it, drawn for it only.
  function touchpad () {
    const puck = h('span', { class: 'puck', 'aria-hidden': 'true' })
    const hint = h('span', { class: 'r-hint', 'aria-hidden': 'true' }, TEXT.touch)
    const sr = h('div', { class: 'sr', role: 'group', 'aria-label': 'arrows' },
      ...[['up', 'up'], ['left', 'left'], ['ok', 'ok'], ['right', 'right'], ['down', 'down']].map(([k, label]) => {
        const b = h('button', { type: 'button', data: { k } }, label)
        b.addEventListener('click', () => press(k))
        return b
      }))
    const el = h('div', { class: 'touch', data: { k: 'pad' }, 'aria-label': 'touchpad' }, hint, puck, sr)
    let g = null; let t0 = 0; let edgeT = 0; let edgeR = 0; let edge = null
    const own = pointerOwner()
    const flash = dir => { el.dataset.step = dir; el.classList.remove('stepped'); void el.offsetWidth; el.classList.add('stepped') }
    const stopEdge = () => { clearTimeout(edgeT); clearInterval(edgeR); edge = null; el.classList.remove('edging') }
    const step = (dir, repeat = false) => { if (press(dir, repeat)) flash(dir); else stopEdge() }
    const at = e => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, box: { w: r.width, h: r.height } } }
    el.addEventListener('pointerdown', e => {
      if (e.button > 0) return
      if (!own.take(e.pointerId)) { g = touchMore(g); return } // a second finger: a pinch never sends ok
      el.setPointerCapture(e.pointerId)
      g = touchStart(e.clientX, e.clientY); t0 = e.timeStamp
      const p = at(e)
      el.classList.add('down'); puck.style.transform = `translate(${p.x}px, ${p.y}px)`
    })
    el.addEventListener('pointermove', e => {
      if (!own.is(e.pointerId) || !g) return
      const p = at(e)
      puck.style.transform = `translate(${p.x}px, ${p.y}px)`
      const r = padSteps(g, e.clientX, e.clientY); g = r.g
      for (const d of r.moves) step(d)
      const d = edgeDir(g, p, p.box)
      if (d !== edge) {
        stopEdge()
        if (d) {
          edge = d; el.classList.add('edging')
          edgeT = setTimeout(() => { edgeR = setInterval(() => step(edge, true), REPEAT_MS) }, HOLD_MS)
        }
      }
    })
    const end = (e, cancelled) => {
      if (!own.free(e.pointerId) || !g) return
      const was = g; g = null
      stopEdge(); el.classList.remove('down')
      if (!cancelled && isTap(was, e.timeStamp - t0)) { if (press('ok')) flash('ok') }
    }
    el.addEventListener('pointerup', e => end(e, false))
    el.addEventListener('pointercancel', e => end(e, true))
    el.addEventListener('contextmenu', e => e.preventDefault())
    return el
  }

  /* ---- the search bar: the whole value goes, at most every TEXT_EVERY_MS, never keystrokes ---- */
  // While it has the keyboard it takes the screen (the root's class searching); Enter searches on the TV, whose focus then
  // lands on the first result, and the keyboard goes.
  function searchbar () {
    const input = h('input', { type: 'search', id: 'say', placeholder: TEXT.search, 'aria-label': w('type on the TV'), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' })
    const sendText = () => { S.textT = 0; S.textAt = Date.now(); send({ t: 'text', v: input.value.slice(0, 512) }) }
    input.addEventListener('focus', () => { S.typedAt = Date.now(); root.classList.add('searching'); if (live() && !S.typing) send({ t: 'search' }) })
    input.addEventListener('blur', () => root.classList.remove('searching'))
    input.addEventListener('input', () => {
      S.typedAt = Date.now()
      if (!live()) return
      if (!S.textT) S.textT = setTimeout(sendText, Math.max(0, TEXT_EVERY_MS - (Date.now() - S.textAt)))
    })
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      clearTimeout(S.textT); if (live()) sendText()
      if (send({ t: 'submit' })) buzz(8)
      input.blur()
    })
    // cancel: the keyboard goes, and the TV's field lets go too (back there leaves a field)
    const cancel = h('button', { class: 'r-quiet cancel', type: 'button', 'aria-label': 'stop typing', onclick: () => { input.blur(); if (S.typing && S.typing.kind !== 'secret') press('back') } }, icon('close'))
    S.el.say = input
    return h('div', { class: 'typebar' }, h('span', { class: 'glass', 'aria-hidden': 'true' }, icon('search')), input, cancel)
  }

  function drawTyping (appeared) {
    const input = S.el.say
    if (!input) return
    const f = S.typing
    const secret = f?.kind === 'secret'
    input.disabled = secret
    input.placeholder = secret ? TEXT.secret : f?.label || TEXT.search
    if (secret) input.value = ''
    else if (f && takeText({ typedAt: S.typedAt, now: Date.now() }) && input.value !== f.value) input.value = f.value
    if (!f && document.activeElement === input && Date.now() - S.typedAt > 1500) input.blur() // the TV's field let go: the keyboard goes too
    if (appeared && !secret) { const bar = input.parentElement; bar.classList.remove('ping'); void bar.offsetWidth; bar.classList.add('ping') }
  }

  /* ---- the section strip: the TV's own sections by name (go), the one it is in lit ---- */
  function strip () {
    const el = h('nav', { class: 'strip', 'aria-label': 'sections' })
    for (const s of sectionStrip('')) {
      el.append(h('button', {
        type: 'button',
        data: { go: s.to },
        onclick: () => {
          if (!live() || S.f < 2) { refusedBuzz(); return }
          if (send({ t: 'go', to: s.to })) { buzz(8); S.tvPivot = s.to; drawStrip() } // lit at once; the TV's state confirms
        }
      }, s.label))
    }
    S.el.strip = el
    return el
  }
  function drawStrip () {
    const el = S.el.strip
    if (!el) return
    el.hidden = S.f < 2 || !!S.book // a level-1 Mote knows no go; an open book has its own strip
    for (const s of sectionStrip(S.tvPivot, S.layer)) {
      const b = el.querySelector(`[data-go="${s.to}"]`)
      b.setAttribute('aria-current', s.on ? 'page' : 'false')
      b.classList.toggle('rests', s.rests)
    }
  }

  /* ---- a book open on the TV: its own strip where the sections are ---- */
  function bookPad () {
    const [prev, next, ...rest] = BOOK_KEYS.map(({ k, label }) => key(k, label, label))
    const el = h('div', { class: 'bookpad', role: 'group', 'aria-label': 'the book', hidden: true },
      h('p', { class: 'bk' }, h('b', {}), h('span', {})),
      h('div', { class: 'pages' }, prev, next),
      h('div', { class: 'more' }, ...rest))
    S.el.bookpad = el
    return el
  }
  function drawBook () {
    const el = S.el.bookpad
    if (!el) return
    el.hidden = !S.book
    if (S.book) { el.querySelector('b').textContent = S.book.title; el.querySelector('span').textContent = bookLine(S.book) }
  }

  /* ---- the pivots ---- */
  function setPivot (p, mine = true) {
    if (!PIVOTS.includes(p)) return
    S.pivot = p
    if (mine) S.byHand = true // the user's choice wins for the rest of the connection (autoSwitch)
    const { pivots, panes } = S.el
    if (!pivots) return
    for (const b of pivots.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.p === p))
    pivots.dataset.on = p // the one in use leads, the other waits to its right, cut by the screen (Zune)
    panes.dataset.on = p
    if (mine) buzz(6)
  }
  function pivotRow () {
    const el = h('div', { class: 'r-pivots', role: 'tablist' },
      PIVOTS.map(p => h('button', { type: 'button', role: 'tab', data: { p }, 'aria-selected': String(p === S.pivot), onclick: () => setPivot(p) }, p)))
    S.el.pivots = el
    return el
  }
  // A sideways swipe anywhere on a pane but the touchpad, the ring and the bars switches pivot.
  function swipeable (panes) {
    let s = null
    panes.addEventListener('pointerdown', e => {
      if (wide() || e.target.closest('.touch, .ring, input, .strip, .r-sheet')) return
      s = { x: e.clientX, y: e.clientY, id: e.pointerId }
    })
    panes.addEventListener('pointerup', e => {
      if (!s || s.id !== e.pointerId) return
      const dx = e.clientX - s.x; const dy = e.clientY - s.y; s = null
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return
      const i = PIVOTS.indexOf(S.pivot) + (dx < 0 ? 1 : -1)
      if (i >= 0 && i < PIVOTS.length) setPivot(PIVOTS[i])
    })
    panes.addEventListener('pointercancel', () => { s = null })
  }

  /* ---- what plays: the mini bar on the remote pane, the playing card ---- */
  function artBox (cls) {
    const img = h('img', { alt: '', hidden: true, decoding: 'async' })
    const box = h('div', { class: 'r-art ' + cls, 'aria-hidden': 'true' }, img, h('span', { class: 'r-ph' }, icon('video')))
    // a picture that passed artOk can still be broken past its first bytes: the placeholder comes back
    img.addEventListener('error', () => { img.dataset.bad = img.getAttribute('src') || ''; img.hidden = true; box.classList.remove('has') })
    ;(S.el.arts ||= []).push(box)
    return box
  }
  function drawArt () {
    const p = S.play || S.tvPlay
    const found = artFor(S.arts, p?.art)
    for (const box of S.el.arts || []) {
      const img = box.querySelector('img')
      const url = found && img.dataset.bad !== found ? found : null
      if (url) { if (img.src !== url) img.src = url; img.hidden = false } else { img.hidden = true; img.removeAttribute('src') }
      box.dataset.shape = p?.shape || 'square'
      box.querySelector('.r-ph').replaceChildren(icon(p?.kind === 'video' ? 'video' : 'audio'))
      box.classList.toggle('has', !!url)
    }
  }

  function miniBar () {
    const tog = key('toggle', 'play', icon('play'), 'go round')
    const el = h('div', { class: 'mini', hidden: true },
      h('button', { class: 'np', type: 'button', 'aria-label': 'what plays', onclick: () => setPivot('playing') },
        artBox('r-sm'), h('span', { class: 'txt' }, h('span', { class: 'r-tt' }), h('span', { class: 'r-sub' }))),
      tog)
    S.el.mini = el
    return el
  }

  function playCard () {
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
    const vol = h('input', { type: 'range', class: 'vol', min: 0, max: 100, step: 5, value: 100, 'aria-label': 'volume' })
    vol.addEventListener('input', () => vol.style.setProperty('--p', vol.value + '%'))
    vol.addEventListener('change', () => { if (send({ t: 'vol', v: +vol.value / 100 })) buzz(8) })
    const tr = h('div', { class: 'keys tr' })
    const subs = h('button', { class: 'r-chip', type: 'button', data: { k: 'subs' }, onclick: subsMenu }, icon('cc'), h('span', { class: 'w' }, TEXT.subs))
    const speed = h('button', { class: 'r-chip', type: 'button', data: { k: 'speed' }, onclick: speedMenu }, h('span', { class: 'w' }, '1×'))
    const fill = key('fill', 'fill the screen', [icon('expand'), h('span', { class: 'w' }, 'fill')], 'r-chip')
    const modes = ['shuffle', 'repeat'].map(k => key(k, k, [icon(k), h('span', { class: 'w' }, k)], 'r-chip'))
    const card = h('section', { class: 'card idle', 'aria-label': 'now playing' },
      artBox('lg'),
      h('div', { class: 'meta' }, h('h2', { class: 'r-tt' }, TEXT.nothing), h('p', { class: 'r-sub' })),
      h('div', { class: 'times' }, h('span', { class: 'r-cur' }, '0:00'), scrub, h('span', { class: 'dur' }, '–:––')),
      tr,
      h('div', { class: 'extras' }, subs, speed, fill, modes),
      h('div', { class: 'volrow' }, key('mute', 'mute', icon('volume'), 'r-quiet mute'), vol))
    const paint = pos => {
      const d = S.play?.dur || 0
      card.querySelector('.r-cur').textContent = clock(pos)
      scrub.style.setProperty('--p', d ? `${(pos / d) * 100}%` : '0%')
      scrub.setAttribute('aria-valuetext', spokenTime(pos, d))
    }
    Object.assign(S.el, { card, scrub, vol, big, paint, tr, subs, speed, fill, modes })
    return [card, big]
  }

  const TRANSPORT = {
    prev: ['previous', () => icon('prev')],
    next: ['next', () => icon('next')],
    'chap-prev': ['previous chapter', () => icon('chapprev')],
    'chap-next': ['next chapter', () => icon('chapnext')],
    rew: [p => `back ${jump(p)} seconds`, p => h('span', { class: 'w' }, '−' + jump(p))],
    ffw: [p => `ahead ${jump(p)} seconds`, p => h('span', { class: 'w' }, '+' + jump(p))],
    toggle: [p => p?.paused === false ? 'pause' : 'play', p => icon(p?.paused === false ? 'pause' : 'play')]
  }
  // The transport row, drawn again only when its keys change (a book's chapters, the jump's length).
  function drawTransport (p) {
    const { tr } = S.el
    const ks = transport(p, S.f)
    const sig = ks.join() + '|' + jump(p)
    if (tr.dataset.sig === sig) return
    tr.dataset.sig = sig
    for (const k of ['prev', 'next', 'chap-prev', 'chap-next', 'rew', 'ffw']) S.el.keys.set(k, [])
    S.el.keys.set('toggle', keysOf('toggle').filter(b => !tr.contains(b)))
    tr.replaceChildren(...ks.map(k => {
      const [label, content] = TRANSPORT[k]
      return key(k, typeof label === 'function' ? label(p) : label, content(p), k === 'toggle' ? 'go round' : '')
    }))
  }

  function drawNp () {
    const { card, scrub, vol, paint, mini } = S.el
    if (!card) return
    const p = S.play
    card.classList.toggle('idle', !p)
    card.classList.toggle('book', p?.kind === 'book')
    card.querySelector('.r-tt').textContent = p ? p.title : TEXT.nothing
    card.querySelector('.r-sub').textContent = p ? playLine(p) : ''
    card.querySelector('.times').hidden = !p || !(p.dur > 0)
    mini.hidden = !p
    mini.querySelector('.r-tt').textContent = p?.title || ''
    mini.querySelector('.r-sub').textContent = p ? playLine(p) : ''
    drawTransport(p)
    drawArt()
    const { subs, speed, fill, modes } = S.el
    const on = p?.subs?.find(s => s.on)
    subs.hidden = !(S.f >= 2 && p?.kind === 'video' && p.subs?.length)
    subs.querySelector('.w').textContent = on ? on.label : TEXT.subs
    subs.classList.toggle('on', !!on)
    speed.hidden = !(S.f >= 2 && p?.rates?.length)
    speed.querySelector('.w').textContent = rateLabel(p?.rate || 1)
    fill.hidden = p?.kind !== 'video'
    fill.setAttribute('aria-pressed', String(!!p?.fill))
    fill.classList.toggle('on', !!p?.fill)
    const song = modesOf(p, S.f)
    const had = modes.includes(document.activeElement)
    for (const b of modes) {
      const m = song?.[b.dataset.k]
      b.hidden = !m
      if (!m) continue
      b.setAttribute('aria-label', m.label)
      if (b.dataset.k === 'shuffle') b.setAttribute('aria-pressed', String(m.on))
      b.classList.toggle('on', m.on); b.querySelector('.w').textContent = m.word
    }
    card.querySelector('.extras').hidden = subs.hidden && speed.hidden && fill.hidden && !song
    if (had && !song) keysOf('toggle').find(b => S.el.tr.contains(b))?.focus({ preventScroll: true })
    if (!p) return
    card.querySelector('.dur').textContent = clock(p.dur)
    scrub.max = String(Math.max(1, Math.floor(p.dur)))
    if (!S.drag) { const pos = livePos(p, Date.now(), S.skew ?? 0); scrub.value = String(Math.floor(pos)); paint(pos) }
    if (document.activeElement !== vol) { vol.value = String(Math.round((p.muted ? 0 : p.vol) * 100)); vol.style.setProperty('--p', vol.value + '%') }
    for (const b of keysOf('mute')) { b.replaceChildren(icon(p.muted ? 'muted' : 'volume')); b.setAttribute('aria-pressed', String(p.muted)) }
    for (const b of keysOf('toggle')) { b.replaceChildren(icon(p.paused ? 'play' : 'pause')); b.setAttribute('aria-label', p.paused ? 'play' : 'pause') }
  }

  // A sheet of choices (subtitles, speeds): a press sends at once, the sheet goes.
  function choices (title, items) {
    const close = modal(h('h3', {}, title),
      h('div', { class: 'menu r-sheet' }, items.map(it => h('button', { type: 'button', class: it.on ? 'r-cur' : '', 'aria-pressed': String(!!it.on), onclick: () => { close(); it.pick() } }, it.label))),
      h('div', { class: 'r-acts' }, h('button', { class: 'r-btn sec', type: 'button', onclick: () => close() }, 'close')))
  }
  function subsMenu () {
    const subs = S.play?.subs || []
    const pick = i => () => {
      if (!send({ t: 'sub', i })) return refusedBuzz()
      buzz(8)
      S.play = { ...S.play, subs: subs.map((s, j) => ({ ...s, on: j === i })) }; drawNp()
    }
    choices(TEXT.subs, [{ label: TEXT.subsOff, on: !subs.some(s => s.on), pick: pick(-1) }, ...subs.map((s, i) => ({ label: s.label, on: s.on, pick: pick(i) }))])
  }
  function speedMenu () {
    const p = S.play
    choices(TEXT.speed, (p?.rates || []).map(v => ({
      label: rateLabel(v),
      on: v === p.rate,
      pick: () => { if (!send({ t: 'rate', v })) return refusedBuzz(); buzz(8); S.play = { ...S.play, rate: v }; drawNp() }
    })))
  }

  function drawKeys () {
    const on = live() ? liveKeys(S.play, S.f, S.book) : new Set()
    for (const [k, bs] of S.el.keys || []) for (const b of bs) b.setAttribute('aria-disabled', String(!on.has(k)))
  }

  /* ---- the header, the status line, the card when the Mote does not answer ---- */
  const offer = () => installOffer({ prompt: !!S.installEv, standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true, platform: detectPlatform({ ua: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints }) })
  // the way out, inside Mote only: the page of its own has none
  const closer = () => shell === 'app' && h('button', { class: 'r-quiet out', type: 'button', 'aria-label': TEXT.close, data: { k: 'close' }, onclick: leave }, icon('close'))

  function drawHead () {
    const { dot, nm, install } = S.el
    if (!dot) return
    nm.textContent = tvName()
    if (!install) return
    install.hidden = headAction({ shell, used: S.used, offer: offer() }) !== 'install'
  }

  function drawStatus () {
    const { dot, status, pad, down } = S.el
    if (!dot) return
    const had = inBox()
    const line = lineWords(statusLine(S.state, tvName(), { gesture: S.gesture, others: S.others, saw: S.saw, fresh: fresh(), mobile: navigator.connection?.type === 'cellular' }), w, tvName())
    dot.className = 'r-dot ' + line.dot
    const screen = screenOf({ state: S.state, paired: !!S.tv })
    status.replaceChildren(...(screen === 'down' ? [] : [line.text && h('span', {}, line.text), ...(line.steps || []).map(stepLine)].filter(Boolean)))
    pad.classList.toggle('off', S.state !== 'live')
    pad.hidden = screen === 'down'
    down.hidden = screen !== 'down'
    if (screen === 'down') drawDown(line)
    keepFocus(had)
    drawKeys(); drawStrip()
    const words = [line.text || (S.state === 'live' ? `Connected to ${tvName()}.` : ''), ...(line.steps || []).map(stepText)].filter(Boolean).join(' ')
    if (words && words !== S.el.lastSaid) { S.el.lastSaid = words; say(words) }
  }

  // "Living room is not answering. Mote must be open on it. [try again]", and the other Motes this phone drives.
  function drawDown (line) {
    const { down } = S.el
    const others = S.rec.tvs.filter(t => t.room !== S.tv?.room)
    down.replaceChildren(
      h('div', { class: 'downcard', role: 'alert' },
        h('span', { class: 'r-dot ' + line.dot, 'aria-hidden': 'true' }),
        h('h2', {}, line.text),
        line.note && h('p', {}, line.note),
        line.steps && h('p', {}, line.steps.map(stepLine)),
        line.detail && h('p', { class: 'saw' }, line.detail),
        h('div', { class: 'r-acts' },
          line.retry && h('button', { class: 'r-btn', type: 'button', data: { k: 'retry' }, onclick: askNow }, line.again || 'try again'),
          line.check && h('a', { class: 'help', href: at(REMOTE_CHECK), target: '_blank', rel: 'noopener' }, TEXT.check),
          line.forget && h('button', { class: 'r-btn', type: 'button', onclick: () => pairScreen() }, 'pair again'),
          line.forget && h('button', { class: 'r-btn sec', type: 'button', onclick: () => askForget(S.tv) }, 'forget'))),
      h('h3', {}, TEXT.pairedHere),
      h('ul', { class: 'tvs' },
        h('li', {}, h('button', { type: 'button', class: 'r-cur', onclick: askNow }, h('span', { class: 'r-dot ' + line.dot }), h('span', { class: 'r-nm' }, tvName()), h('span', { class: 'r-st' }, 'this one'))),
        others.map(t => h('li', {}, h('button', { type: 'button', disabled: mine(t), onclick: () => switchTo(t) }, h('span', { class: 'r-dot' }), h('span', { class: 'r-nm' }, t.name || 'Mote'), h('span', { class: 'r-st' }, useWord(t))))),
        h('li', {}, h('button', { type: 'button', onclick: () => pairScreen() }, h('span', { class: 'r-nm' }, '+ ' + TEXT.pairHead)))))
  }

  function say (text) { const el = S.el.live; if (el) { el.textContent = ''; setTimeout(() => { el.textContent = text }, 50) } } // el: the screen may be another by then

  /* ---- screens ---- */
  function drawPad () {
    S.el = { keys: new Map() }
    root.classList.remove('searching')
    const dot = h('span', { class: 'r-dot' })
    const nm = h('span', { class: 'r-nm' })
    const install = shell === 'page' ? h('button', { class: 'r-quiet', type: 'button', hidden: true, title: INSTALL_TEXT.title, onclick: installNow }, INSTALL_TEXT.button) : null
    const status = h('p', { class: 'status', role: 'status' })
    const head = h('header', { class: 'r-bar' },
      h('button', { class: 'r-who', type: 'button', 'aria-label': 'choose the Mote', onclick: tvMenu }, dot, nm, h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾')),
      install,
      h('button', { class: 'r-quiet', type: 'button', 'aria-label': 'menu', onclick: mainMenu }, '⋯'),
      closer())
    const liveEl = h('div', { class: 'sr', role: 'status', 'aria-live': 'polite' })
    Object.assign(S.el, { dot, nm, install, status, live: liveEl })
    const surface = surfOf(S.rec) === 'ring' ? ring() : touchpad()
    const remotePane = h('section', { class: 'pane remote', role: 'tabpanel', 'aria-label': 'remote' },
      surface,
      strip(),
      bookPad(),
      h('div', { class: 'keys navrow' }, key('back', 'back', [icon('back'), h('span', { class: 'w' }, 'back')]), searchbar(), key('home', 'home', [icon('home'), h('span', { class: 'w' }, 'home')])),
      h('p', { class: 'searchnote' }, TEXT.searchNote),
      miniBar())
    const [card, big] = playCard()
    const playPane = h('section', { class: 'pane playing', role: 'tabpanel', 'aria-label': 'playing' }, card)
    const panes = h('div', { class: 'panes', data: { on: S.pivot } }, remotePane, playPane)
    swipeable(panes)
    const down = h('section', { class: 'offline', hidden: true, 'aria-label': 'not connected' })
    const pad = h('div', { class: 'pad off' }, pivotRow(), status, panes, big)
    Object.assign(S.el, { pad, panes, down })
    put(head, pad, down, liveEl)
    setPivot(S.pivot, false)
    drawHead(); drawBook(); drawNp(); drawTyping(false); drawStatus()
  }

  function tvMenu () {
    const close = modal(h('h3', {}, 'Motes'),
      h('div', { class: 'menu' },
        S.rec.tvs.map(t => h('button', { type: 'button', class: t.room === S.tv?.room ? 'r-cur' : '', disabled: mine(t), onclick: () => { close(); if (t.room !== S.tv?.room) switchTo(t) } },
          h('span', { class: 'r-dot ' + (t.room === S.tv?.room && S.state === 'live' ? 'live' : '') }), t.name || 'Mote', mine(t) && ` (${TEXT.itself})`)),
        h('button', { type: 'button', onclick: () => { close(); pairScreen() } }, '+ ', TEXT.pairHead)),
      h('div', { class: 'r-acts' }, h('button', { class: 'r-btn sec', type: 'button', onclick: () => close() }, 'close')))
  }

  function mainMenu () {
    const surf = surfOf(S.rec)
    const row = {
      surf: () => h('button', { type: 'button', data: { k: 'surf' }, onclick: () => { S.rec.surf = surf === 'ring' ? 'pad' : 'ring'; save(); close(); if (S.tv) drawPad() } },
        `move with: ${surf === 'ring' ? TEXT.surfRing : TEXT.surfPad}`),
      vibrate: () => h('button', { type: 'button', role: 'switch', 'aria-checked': String(S.rec.buzz), onclick: () => { S.rec.buzz = !S.rec.buzz; save(); close(); toast(S.rec.buzz ? 'Vibrate on.' : 'Vibrate off.') } }, `vibrate: ${S.rec.buzz ? 'on' : 'off'}`),
      name: () => h('button', { type: 'button', onclick: () => { close(); askName() } }, `name: ${myName()}`),
      forget: () => h('button', { type: 'button', class: 'danger', onclick: () => { close(); askForget(S.tv) } }, `forget ${tvName()}`),
      install: () => h('button', { type: 'button', onclick: () => { close(); installNow() } }, INSTALL_TEXT.button),
      'install-ios': () => h('p', {}, TEXT.iosInstall),
      phones: () => h('a', { href: '#/devices/remotes' }, TEXT.phones),
      'own-app': () => h('a', { href: at('./'), target: '_blank', rel: 'noopener' }, TEXT.ownApp),
      help: () => h('a', { href: at(REMOTE_HELP), target: '_blank', rel: 'noopener' }, TEXT.help)
    }
    const close = modal(h('h3', {}, 'remote'),
      h('div', { class: 'menu' }, menuRows({ shell, offer: offer(), vibrate: !!navigator.vibrate, paired: !!S.tv }).map(k => row[k]())),
      h('p', { class: 'pad-note' }, TEXT.volNote),
      h('div', { class: 'r-acts' }, h('button', { class: 'r-btn sec', type: 'button', onclick: () => close() }, 'close')))
  }

  function askName () {
    const input = h('input', { type: 'text', value: S.rec.name, placeholder: myName(), maxlength: MAX_NAME, 'aria-label': TEXT.namePlaceholder, autocomplete: 'off' })
    const close = modal(h('h3', {}, w('Name this phone')), h('p', {}, w('The TV shows this name, changed the next time this phone connects.')), input,
      h('div', { class: 'r-acts' },
        h('button', { class: 'r-btn sec', type: 'button', onclick: () => close() }, 'cancel'),
        h('button', { class: 'r-btn', type: 'button', onclick: () => { S.rec.name = cleanName(input.value); save(); close() } }, 'save')))
  }

  function askForget (t) {
    if (!t) return
    const close = modal(h('h3', {}, TEXT.forgetAsk(t.name || 'this Mote')), h('p', {}, w('This phone stops being its remote.'), stepLine(stepWords(onStep(t.name, 'devices, remotes', ['press “remove” beside ', { name: myName(), else: 'this phone' }], 'the TV'), w))),
      h('div', { class: 'r-acts' },
        h('button', { class: 'r-btn sec', type: 'button', onclick: () => close() }, 'cancel'),
        h('button', { class: 'r-btn', type: 'button', onclick: () => { close(); forget(t) } }, 'forget')))
  }

  function forget (t) {
    const before = S.rec
    S.rec = forgetTv(before, t.room)
    if (!save()) { S.rec = before; toast(TEXT.notForgotten, 'bad'); return }
    if (S.undo?.room === t.room) S.undo = null // what another pairing replaced stays known
    if (S.tv?.room !== t.room) { if (S.el.down && !S.el.down.hidden) drawStatus(); return }
    drop()
    S.tv = null; S.wasLive = false; setState('idle')
    home()
  }

  // No pairing yet, or another one: how to pair, a field for a pasted link, and the Motes already paired.
  function pairScreen () {
    S.el = { keys: new Map() }
    root.classList.remove('searching')
    const input = h('input', { type: 'text', name: 'l', placeholder: TEXT.pairPlaceholder, 'aria-label': TEXT.pairPlaceholder, autocomplete: 'off', spellcheck: 'false' })
    put(h('section', { class: 'pair' },
      closer(),
      h('h1', {}, TEXT.title),
      S.rec.tvs.length > 0 && [h('h2', {}, 'paired'), h('ul', { class: 'tvs' }, S.rec.tvs.map(t => h('li', {}, h('button', { type: 'button', disabled: mine(t), onclick: () => switchTo(t) }, h('span', { class: 'r-nm' }, t.name || 'Mote'), h('span', { class: 'r-st' }, useWord(t))))))],
      h('h2', {}, TEXT.pairHead),
      h('p', {}, stepLine(TEXT.pairStep), TEXT.pairHow),
      h('p', {}, h('a', { class: 'help', href: at(REMOTE_HELP), target: '_blank', rel: 'noopener' }, TEXT.help)),
      h('form', { onsubmit: e => { e.preventDefault(); const p = parsePair(input.value); if (!p) { toast(TEXT.pairBad, 'bad'); return } askPair(p) } },
        input, h('button', { class: 'r-btn', type: 'submit' }, 'pair'))))
  }

  // A pairing link opened: nothing is contacted until "pair" is pressed (the same as a bridge's join link).
  function askPair (p) {
    if (mine(p)) { toast(TEXT.ownLink, 'bad'); return } // a Mote is never its own remote
    S.el = { keys: new Map() }
    root.classList.remove('searching')
    const name = h('input', { type: 'text', value: S.rec.name, placeholder: myName(), maxlength: MAX_NAME, 'aria-label': TEXT.namePlaceholder, autocomplete: 'off', form: 'r-pairing' }) // Enter in it pairs
    put(h('section', { class: 'pair' },
      closer(),
      h('h1', {}, TEXT.pairAsk),
      h('p', {}, w('This phone becomes a remote for the Mote that showed the link. The link works once.')),
      h('h2', {}, w('this phone')), name,
      h('form', { id: 'r-pairing', onsubmit: e => { e.preventDefault(); pairWith(p, name.value) } },
        h('button', { class: 'r-btn sec', type: 'button', onclick: home }, 'cancel'),
        h('button', { class: 'r-btn', type: 'submit' }, 'pair'))))
    name.focus()
  }

  // The pairing is saved (with this phone's install id) before the link is used, or not used at all: the TV binds
  // the link to that id at once. What it replaces is kept aside until it connects (undoPair).
  function pairWith (p, name) {
    const before = S.rec
    S.rec = addTv({ ...S.rec, name: cleanName(name) }, p, Date.now())
    if (!save()) { S.rec = before; toast(TEXT.unsaved, 'bad'); return }
    S.undo = { ...addedTv(before, S.rec, p), from: firstMote(before.tvs, own())?.room }
    switchTo(S.rec.tvs[0])
  }

  /* ---- the installed app, the screen kept on, coming back ---- */
  async function installNow () {
    const ev = S.installEv
    if (!ev) return
    S.installEv = null; drawHead()
    try { await ev.prompt() } catch { /* already gone */ }
  }
  if (shell === 'page') listen(window, 'beforeinstallprompt', e => { e.preventDefault(); S.installEv = e; drawHead() })
  if (shell === 'page') listen(window, 'appinstalled', () => { S.installEv = null; drawHead() })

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

  listen(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'visible') return releaseLock()
    if (!S.tv) return
    if (live()) takeLock()
    else if (!['gone', 'used', 'fake', 'elsewhere'].includes(S.state)) retryNow()
  })
  listen(window, 'online', () => { if (S.tv && !live() && S.state !== 'elsewhere') retryNow() })
  listen(window, 'offline', () => { if (S.tv && !live() && S.state !== 'elsewhere') setState('offline') })

  // The record is shared by every window of this browser (remote/ and Mote): a pairing made, renamed or forgotten in
  // another one counts here at once, and this one never writes back a copy that misses it.
  listen(window, 'storage', e => {
    if (e.key !== STORE && e.key !== null) return
    const next = otherWindow({ rec: load() || S.rec, tv: S.tv })
    S.rec = next.rec
    if (next.gone) { drop(); S.undo = null; S.tv = null; S.wasLive = false; setState('idle'); shut(); return home() }
    if (S.tv) { S.tv = next.tv; drawHead() }
    const field = root.querySelector('.pair [name="l"]')
    if (field && !field.value) pairScreen() // the list of paired Motes; never over a link being typed
    else if (S.el.down && !S.el.down.hidden) drawStatus()
  })

  // Inside Mote there may be a keyboard: the arrows and Enter are the touchpad's own steps. At remote/ nothing changes.
  // A held key steps as often as a held button, not as often as the keyboard repeats.
  if (shell === 'app') {
    const stepDue = pace(REPEAT_MS)
    listen(box, 'keydown', e => {
      const at = e.target
      const k = S.el.panes && !S.el.pad.hidden && stepKey(e, { field: at.matches('input, textarea'), control: at.matches('button, a[href]') })
      if (!k) return
      e.preventDefault()
      if (stepDue(Date.now()) || !e.repeat) press(k, e.repeat)
    })
  }

  // the bar moves by the phone's own clock between the page's messages
  setInterval(() => { if (S.play && !S.play.paused && !S.drag) drawNp() }, 500)

  /* ---- start ---- */
  // Only at remote/: the worker, and the pairing link in the address, which inside Mote is Mote's own.
  function bootPage () {
    // the same service worker as the page (one scope, ../), so the remote opens offline too; none inside the Android app
    if (!HOST && workerSupported({ serviceWorker: 'serviceWorker' in navigator, secure: window.isSecureContext })) {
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
    return p
  }
  function start () {
    if (!remoteAble(window)) {
      put(h('section', { class: 'pair' }, closer(), h('h1', {}, TEXT.title), h('p', {}, TEXT.insecure)))
      return
    }
    const p = shell === 'page' ? bootPage() : null
    if (p) return askPair(p)
    if (pair && !mine(pair)) return sure ? pairWith(pair, S.rec.name) : ask(pair) // before anything is contacted
    home()
    if (pair) ask(pair)
  }
  // The installed remote focused by another pairing link (launch_handler focus-existing): it asks about that
  // one here. The visit's first entry repeats the address start() already read (bootUrl).
  let firstLaunch = true
  if (shell === 'page' && 'launchQueue' in window) {
    window.launchQueue.setConsumer(params => {
      const what = launchEntry({ targetURL: params.targetURL || null }, bootUrl, firstLaunch)
      firstLaunch = false
      if (life.over()) return
      const p = what.url && launchPair(what.url, location.origin)
      if (!p) return
      ask(p)
    })
  }
  // A pairing link opened in the remote. One with this very Mote is refused, and nothing else changes. Else the
  // connection ends, and none is made behind the question: "cancel" goes back to the Mote used last.
  function ask (p) {
    if (!mine(p)) { hints.stop(); drop(); giveUp(); S.tv = null; S.wasLive = false; setState('idle') }
    askPair(p)
  }

  // Everything back as it was before the mount: the connection and one still being made, timers, listeners, the
  // screen lock, an open dialog of the remote's own.
  function close () {
    if (life.over()) return
    drop()
    giveUp()
    windows?.close()
    if (current === me) current = null
    releaseLock()
    life.end()
    shut()
    box.replaceChildren(); box.classList.remove('rmt-box')
    if (window.__remote?.S === S) delete window.__remote
  }
  function leave () { close(); onClose() }

  // the headless check reaches the state here, never in a real browser
  if (navigator.webdriver) window.__remote = { S, setState, life }
  const me = {
    close,
    ask: (p, sure = false) => { if (sure && !mine(p)) pairWith(p, S.rec.name); else ask(p) },
    use: id => { const t = known(id); if (t && (t.room !== S.tv?.room || !live() || !S.el.pad)) switchTo(t) },
    forget: id => { const t = known(id); if (t) forget(t) }
  }
  current = me
  save() // a first visit keeps its new install id
  start()
  return me
}

// remote/index.html marks its root. Without the mark, a page saved before there was one: the same root, unmarked.
const page = document.querySelector('[data-shell="page"]') || document.querySelector('main#app')
if (page) { page.classList.remove('rmt', 'app'); document.documentElement.classList.add('rmt-page'); mountRemote(page, { shell: 'page' }) }
