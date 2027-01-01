import { afterModalFocus, backdropCloses, backdropSlip, onBackdrop, pressHeld, pressStarts, trapMove } from './keys.js'
// Small DOM helpers. Everything user/torrent-supplied goes through textContent (never innerHTML).

export const $ = (s, r = document) => r.querySelector(s)

export function h (tag, props, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'data') Object.assign(el.dataset, v)
    else if (v === true) el.setAttribute(k, '')
    else el.setAttribute(k, v)
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)))
  }
  return el
}

const PATHS = {
  play: 'M8 5v14l11-7z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  prev: 'M6 6h2v12H6zM9.5 12 18 18V6z',
  next: 'M16 6h2v12h-2zM6 18l8.5-6L6 6z',
  shuffle: 'M10.6 9.2 5.4 4 4 5.4l5.2 5.2zM14.5 4l2 2L4 18.6 5.4 20 18 7.5l2 2V4zM14.8 13.4l-1.4 1.4 3.1 3.1-2 2.1H20v-5.5l-2 2z',
  repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2zM17 17H7v-3l-4 4 4 4v-3h12v-6h-2z',
  queue: 'M3 5h13v2H3zM3 10h13v2H3zM3 15h8v2H3zM14 14v7l6-3.5z',
  more: 'M10 4h4v4h-4zM10 10h4v4h-4zM10 16h4v4h-4z',
  up: 'M12 5l7 7-1.4 1.4L13 8.8V20h-2V8.8l-4.6 4.6L5 12z',
  down: 'M12 19l-7-7 1.4-1.4 4.6 4.6V4h2v11.2l4.6-4.6L19 12z',
  moon: 'M20.4 14.6A8.6 8.6 0 0 1 9.4 3.6a8.6 8.6 0 1 0 11 11z',
  back30: 'M12 5V1L6 6l6 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z',
  ahead30: 'M12 5V1l6 5-6 5V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z',
  download: 'M12 3v10.2l3.6-3.6L17 11l-5 5-5-5 1.4-1.4 3.6 3.6V3zM5 19h14v2H5z',
  share: 'M18 16a3 3 0 0 0-2.4 1.2l-6.5-3.3a3 3 0 0 0 0-1.8l6.5-3.3A3 3 0 1 0 15 7.3L8.6 10.6a3 3 0 1 0 0 2.8L15 16.7a3 3 0 1 0 3-.7z',
  close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4z',
  video: 'M4 6h10a2 2 0 0 1 2 2v2l4-2.5v9L16 14v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z',
  audio: 'M9 3v11.6A3.5 3.5 0 1 0 11 18V8h6V3z',
  image: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm2 11h12l-4-5-3 4-2-2z',
  file: 'M6 2h8l6 6v14H6zM13 3.5V9h5.5z',
  folder: 'M3 5h7l2 2h9v12H3z',
  back: 'M15 5 8 12l7 7-1.4 1.4L5.2 12l8.4-8.4z',
  trash: 'M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z',
  // six dots: a row is moved by it
  grip: 'M8 4h3v3H8zM13 4h3v3h-3zM8 10.5h3v3H8zM13 10.5h3v3h-3zM8 17h3v3H8zM13 17h3v3h-3z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  link: 'M10.6 13.4a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 1.4 1.4 1-1a2 2 0 1 1 2.9 2.9l-3 3a2 2 0 0 1-2.9 0zM13.4 10.6a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1-1.4-1.4-1 1a2 2 0 1 1-2.9-2.9l3-3a2 2 0 0 1 2.9 0z',
  text: 'M5 4h14v3h-1V6h-5v12h2v1H9v-1h2V6H6v1H5z',
  series: 'M3 6h18v12H3zM8 21h8v-1.5H8z',
  disc: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 7a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  plug: 'M7 2h2v5h6V2h2v5h1v6a5 5 0 0 1-4 4.9V22h-2v-4.1A5 5 0 0 1 6 13V7h1z',
  // a screen on a stand, drawn as an outline (the inner rectangle runs the other way, so it is a hole)
  device: 'M3 4h18v12H3zM5 6v8h14V6zM8 19h8v2H8zM11 16h2v3h-2z',
  phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM7 5v13h10V5z',
  remote: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm4 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm-3 9v2h2v-2zm4 0v2h2v-2zm-4 4v2h2v-2zm4 0v2h2v-2z',
  person: 'M12 3a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM3 21c0-4 4-7 9-7s9 3 9 7z',
  check: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
  circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zm0 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12z',
  edit: 'M4 17.2V20h2.8l8.3-8.3-2.8-2.8zM18.7 8.1a1 1 0 0 0 0-1.4l-1.4-1.4a1 1 0 0 0-1.4 0l-1.2 1.2 2.8 2.8z',
  expand: 'M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z',
  collapse: 'M8 4h2v6H4V8h4zM14 4h2v4h4v2h-6zM4 14h6v6H8v-4H4zM14 14h6v2h-4v4h-2z',
  home: 'M12 3 2 12h3v8h5v-5h4v5h5v-8h3z',
  search: 'M10 3a7 7 0 0 1 5.6 11.2l5.6 5.6-1.4 1.4-5.6-5.6A7 7 0 1 1 10 3zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  cc: 'M3 5h18v14H3zM5 7v10h14V7zM7 10h4v1.5H8.5v1h2.5V14H7zM13 10h4v1.5h-2.5v1H17V14h-4z',
  volume: 'M3 9h4l5-4v14l-5-4H3zM15 8.5a4.5 4.5 0 0 1 0 7v-2a2.5 2.5 0 0 0 0-3z',
  muted: 'M3 9h4l5-4v14l-5-4H3zM15.6 9.2l1.4-1.4 2 2 2-2 1.4 1.4-2 2 2 2-1.4 1.4-2-2-2 2-1.4-1.4 2-2z',
  chapprev: 'M4 6h2v12H4zM7 12l6 6V6zM13 12l6 6V6z',
  chapnext: 'M18 6h2v12h-2zM17 12l-6 6V6zM11 12l-6 6V6z'
}
export function icon (name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', PATHS[name] || PATHS.file)
  s.append(p)
  return s
}

export { fmtBytes, fmtSpeed, fmtTime, fmtDuration, fmtRemaining, plural, tileTone, scrollEdges, revealBy, sidewaysWheel } from './format.js'

// Errors interrupt (role=alert); everything else is read politely by the #toasts live region.
// act: { label, run }, a button, and longer to reach it. stay (then without a label too): it does not go by itself, only by its button or its cross (closed: what then).
export function toast (msg, kind = '', act = null) {
  const t = h('div', { class: 'toast ' + (act ? 'act ' : '') + (act?.stay ? 'stay ' : '') + kind, role: kind === 'bad' ? 'alert' : null }, msg,
    act?.label && h('button', { class: 'link', type: 'button', data: { pad: 'skip' }, onclick: () => { t.remove(); act.run() } }, act.label))
  document.getElementById('toasts').append(t)
  // the focus is on its button: it goes once the focus has moved on
  const gone = () => t.contains(document.activeElement) ? t.addEventListener('focusout', gone, { once: true }) : t.remove()
  if (act?.stay) t.append(h('button', { class: 'ib', type: 'button', 'aria-label': 'Close this message', data: { pad: 'skip' }, onclick: () => { t.remove(); act.closed?.() } }, icon('close')))
  else setTimeout(gone, act ? 10000 : kind === 'bad' ? 7000 : 3800)
  return t
}
// Read by the same live region, never drawn: for a change the screen already shows.
export function say (msg) {
  const t = h('div', { class: 'sr' }, msg)
  document.getElementById('toasts').append(t)
  setTimeout(() => t.remove(), 3800)
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])'
export const focusables = root => [...root.querySelectorAll(FOCUSABLE)].filter(el => !el.closest('[hidden]') && el.getClientRects().length)

// Keep Tab and Shift+Tab inside an open dialog and the question from another bridge (#askbar), which lies
// over every dialog. A dialog in #modal goes before the theater under it. Returns the uninstaller.
export function trapFocus (root) {
  const m = document.getElementById('modal'); const bar = document.getElementById('askbar')
  const onKey = e => {
    if (e.key !== 'Tab' || (!m.hidden && !m.contains(root))) return
    const asks = focusables(bar); const list = [...asks, ...focusables(root)]
    if (!list.length) { e.preventDefault(); return }
    const at = document.activeElement
    const to = trapMove({ shift: e.shiftKey, inside: root.contains(at) || bar.contains(at), onRoot: at === root, at: list.indexOf(at), bar: asks.length, own: list.length - asks.length })
    if (to === null) return
    e.preventDefault()
    list[to].focus()
  }
  // on the document: the question is not inside the dialog
  document.addEventListener('keydown', onKey)
  return () => document.removeEventListener('keydown', onKey)
}

let dlgSeq = 0
export function modal (...content) {
  const m = document.getElementById('modal')
  const opener = document.activeElement
  const dlg = h('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-owns': 'askbar', tabindex: '-1', onclick: e => e.stopPropagation() }, ...content)
  const title = dlg.querySelector('h1, h2, h3')
  if (title) { if (!title.id) title.id = 'dlg-title-' + (++dlgSeq); dlg.setAttribute('aria-labelledby', title.id) }
  m.untrap?.()
  // a dialog's own clean-up ('closed'), whether it is closed or another takes its place
  m.firstElementChild?.dispatchEvent(new Event('closed'))
  m.replaceChildren(dlg)
  m.untrap = trapFocus(dlg)
  let open = true
  const close = () => {
    if (!open) return
    open = false
    m.untrap?.(); m.untrap = null
    dlg.dispatchEvent(new Event('closed'))
    m.hidden = true; m.replaceChildren()
    const th = document.getElementById('theater')
    const alive = !!opener && opener !== document.body && document.contains(opener)
    const to = afterModalFocus(!!th && !th.hidden, !!th && alive && th.contains(opener), alive)
    if (to === 'theater') th.focus()
    else if (to === 'opener') opener.focus()
  }
  // pointerdown/pointerup bubble here from the dialog too (only its clicks are stopped); keys.js decides
  let down = null; let up = null
  const born = performance.now() // 'slip' on the dialog: it guards itself against the click that opened it (keys.js)
  const at = e => ({
    id: e.pointerId,
    type: e.pointerType,
    onBackdrop: onBackdrop({ isBackdropTarget: e.target === m, hitInDialog: dlg.contains(document.elementFromPoint(e.clientX, e.clientY)) }),
    t: e.timeStamp,
    x: e.clientX,
    y: e.clientY
  })
  m.onpointerdown = e => { if (!e.isPrimary || !pressStarts(down, up, e.pointerId)) return; down = at(e); up = null }
  m.onpointerup = e => { if (e.isPrimary && e.pointerId === down?.id) up = at(e) }
  m.onpointercancel = e => { if (e.pointerId === down?.id) down = up = null }
  m.onclick = e => {
    const slip = dlg.classList.contains('slip') && backdropSlip(e.detail, e.timeStamp - born)
    const shut = !slip && backdropCloses({ down, up, pointer: e.detail > 0 })
    if (!pressHeld(down, up)) down = up = null
    if (shut) close()
  }
  m.hidden = false
  const first = focusables(dlg)[0]
  if (first) first.focus()
  return close
}

// A step on another device (otherstep.js), on a line of its own.
export function stepLine (s) {
  return h('span', { class: 'onstep' },
    h('b', {}, icon(s.icon || 'device'), ' On ', s.name ? h('bdi', {}, s.name) : s.other, ':'), ' ',
    s.parts.map(p => typeof p === 'string' ? p : h('bdi', {}, p.name)), '.')
}
