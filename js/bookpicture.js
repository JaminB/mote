// A picture of the book, alone on the paper: built in a frame of its own, as on the page (bookframe.js), so an SVG is
// elements there too and never a file. Looking closer is done to the frame as a whole, from outside: the wheel, two
// fingers, + and -. A press closes it.
import { h } from './ui.js'
import { SHEET } from './bookframe.js'

export const ZOOM = { most: 8, step: 1.4 }

/** The sheet of the picture's frame: Mote's own words and colors, nothing of a book. */
export const pictureSheet = paper => `${SHEET}
html,body{height:100%;overflow:hidden;background:${paper.bg};color:${paper.text}}
body{display:flex;align-items:center;justify-content:center}
body>div{display:contents}
img{width:auto!important;height:auto!important;max-width:100vw!important;max-height:100vh!important;background:${paper.plate};flex:none}
svg{width:100vw!important;height:100vh!important;max-width:none;max-height:none;background:${paper.plate};color:#1e1d1a}`

/** The clean node of a picture as a tree of its own. A drawing with sizes and no viewBox gets one, so that it can grow. */
export function alone (node) {
  const attrs = { ...node.attrs }
  delete attrs.class
  if (node.svg && !attrs.viewBox && +attrs.width > 0 && +attrs.height > 0) attrs.viewBox = `0 0 ${attrs.width} ${attrs.height}`
  const me = { ...node }
  delete me.style
  return { tag: 'div', attrs: {}, children: [{ ...me, attrs }] }
}

/** Where the frame lies: z times as large, moved by x, y (from its top left corner), never away from the window. */
export function zoomed ({ z, x, y }, by, px, py, width, height) {
  const to = Math.max(1, Math.min(ZOOM.most, z * by))
  const k = to / z
  return held({ z: to, x: px - (px - x) * k, y: py - (py - y) * k }, width, height)
}
export const held = ({ z, x, y }, width, height) => ({ z, x: Math.max(width * (1 - z), Math.min(0, x)), y: Math.max(height * (1 - z), Math.min(0, y)) })

/**
 * host: the reader's layer; node: the picture's clean node; source: as for the page's frame; paper: readset.js PAPERS;
 * frame: createFrame; size(): { width, height }; onClose(). -> { close(), zoom(by), fit() }
 */
export function openPicture ({ host, node, source, paper, frame: makeFrame, size, onClose }) {
  let view = { z: 1, x: 0, y: 0 }
  let book = null
  let gone = false
  const label = node.attrs?.alt || node.attrs?.['aria-label'] || 'picture'
  const stage = h('div', { class: 'rpicin' })
  const pane = h('div', { class: 'rpicpane' })
  const cross = h('button', { type: 'button', class: 'rx', 'aria-label': 'close the picture', data: { k: 'pic-close' }, onclick: () => close() }, '×')
  const el = h('div', { class: 'rpic', role: 'dialog', 'aria-label': label, tabindex: '-1' }, stage, pane, cross)
  host.append(el)
  cross.focus()
  const draw = () => { stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})` }
  function close () {
    if (gone) return
    gone = true
    book?.destroy()
    el.remove()
    onClose()
  }
  const zoom = (by, px = size().width / 2, py = size().height / 2) => {
    const { width, height } = size()
    view = zoomed(view, by, px, py, width, height)
    draw()
  }
  pane.addEventListener('wheel', ev => {
    ev.preventDefault()
    zoom(Math.exp(-ev.deltaY * (ev.deltaMode ? 0.05 : 0.002)), ev.clientX, ev.clientY)
  }, { passive: false })
  const fingers = new Map() // pointer -> [x, y]
  let moved = false
  let start = null
  const apart = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 } }
  pane.addEventListener('pointerdown', ev => {
    if (!fingers.size) moved = false
    fingers.set(ev.pointerId, [ev.clientX, ev.clientY])
    start = [ev.clientX, ev.clientY]
    pane.setPointerCapture?.(ev.pointerId)
    if (fingers.size > 1) moved = true
  })
  pane.addEventListener('pointermove', ev => {
    const was = fingers.get(ev.pointerId)
    if (!was) return
    const before = fingers.size === 2 ? apart() : null
    fingers.set(ev.pointerId, [ev.clientX, ev.clientY])
    const { width, height } = size()
    if (before) {
      const now = apart()
      if (before.d > 0) zoom(now.d / before.d, now.x, now.y)
      view = held({ z: view.z, x: view.x + now.x - before.x, y: view.y + now.y - before.y }, width, height)
    } else {
      if (start && Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) > 10) moved = true
      view = held({ z: view.z, x: view.x + ev.clientX - was[0], y: view.y + ev.clientY - was[1] }, width, height)
    }
    draw()
  })
  pane.addEventListener('pointercancel', ev => { fingers.delete(ev.pointerId) })
  pane.addEventListener('pointerup', ev => {
    if (!fingers.delete(ev.pointerId)) return
    if (!fingers.size && !moved) close()
  })
  ;(async () => {
    const made = await makeFrame(stage, { sheet: pictureSheet(paper), onGone: close })
    if (gone) { made.destroy(); return }
    book = made
    await book.show(alone(node), source)
  })().catch(close)
  return { close, zoom, fit () { view = { z: 1, x: 0, y: 0 }; draw(); book?.update() } }
}
