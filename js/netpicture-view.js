// The band above a network search's results: the canvas of netpicture.js, the one line of words under it, the legend,
// and pointing, by pointer or keyboard. The elements stay for as long as the search does, so what a screen reader
// follows is never made anew. h makes an element (ui.js), so this is tested without a page; app.js draws the canvas.
import { PICTURE_TEXT as T, REACH, REACH_TOUCH, hit, neighbour, holders, say, sentence } from './netpicture.js'

/** on: model() the picture's state; now() ms; paint() draw it again; lights(find or null) marks a row; go(find) shows it. */
export function netBand (h, on) {
  const canvas = h('canvas', { class: 'npicc', tabindex: '0', role: 'application', 'aria-label': T.label, data: { k: 'npic', pad: 'target' } })
  const line = h('p', { class: 'npsay' })
  const key = h('p', { class: 'npkey', 'aria-hidden': 'true' }, Object.entries(T.key).map(([k, text]) => h('span', {}, h('i', { class: 'npi ' + k }), text)))
  const told = h('p', { class: 'sr', role: 'status' })
  const dot = h('p', { class: 'sr', 'aria-live': 'polite' })
  const el = h('div', { class: 'npic' }, canvas, line, key, told, dot)
  let pointed = null // { key } a dot, or { find } a row
  let people = 0
  let said = ''; let shown = ''

  const part = p => typeof p === 'string' ? p : h('bdi', {}, p.name)
  function words () {
    const M = on.model()
    const s = say(M, pointed?.key ?? null)
    const sig = JSON.stringify(s)
    if (sig !== shown) {
      shown = sig
      line.replaceChildren(...[s.stopped && h('b', { class: 'npstop' }, T.stopped), ...s.parts.map(part)].filter(Boolean))
    }
    const t = sentence(M, people)
    if (t !== said) told.replaceChildren(said = t)
  }
  function light () {
    const M = on.model()
    M.lit = pointed?.key != null ? new Set([pointed.key]) : pointed?.find != null ? holders(M, pointed.find) : null
  }
  const findOf = k => on.model().people.get(k)?.find ?? null
  function point (what, aloud = false) {
    if (pointed?.key === what?.key && pointed?.find === what?.find) return
    pointed = what
    light(); words()
    if (aloud) dot.replaceChildren(line.textContent)
    on.lights(what?.key != null ? findOf(what.key) : null)
    on.paint()
  }
  const under = ev => hit(on.model(), ev.offsetX, ev.offsetY, ev.pointerType === 'touch' ? REACH_TOUCH : REACH, on.now())
  const go = () => { const find = pointed?.key != null ? findOf(pointed.key) : null; if (find != null) on.go(find) }
  /** A key of the keyboard or a remote's arrow. -> was it the picture's? */
  function press (name) {
    if (name === 'Escape') { if (pointed?.key == null) return false; point(null); return true }
    if (name === 'Enter' || name === ' ') { if (pointed?.key == null) return false; go(); return true }
    const k = neighbour(on.model(), pointed?.key ?? null, name)
    if (k == null) return false
    point({ key: k }, true)
    return true
  }
  canvas.addEventListener('pointermove', ev => { const k = under(ev); point(k == null ? null : { key: k }); canvas.style.cursor = k == null ? '' : 'pointer' })
  canvas.addEventListener('pointerleave', () => { if (canvas.ownerDocument?.activeElement !== canvas) point(null) })
  canvas.addEventListener('blur', () => point(null))
  // a remote's ok is a click with no place: it goes to the dot pointed at
  canvas.addEventListener('click', ev => {
    if (ev.detail === 0) return void go()
    const k = under(ev)
    if (k != null) { point({ key: k }); go() }
  })
  canvas.addEventListener('keydown', ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || !press(ev.key)) return
    ev.preventDefault(); ev.stopPropagation()
  })

  return {
    el,
    canvas,
    press,
    /** The model changed; count: the bridge's own number of who answered. */
    update (count = 0) {
      people = count
      if (pointed?.key != null && !on.model().people.has(pointed.key)) pointed = null
      light(); words()
    },
    /** A row is pointed at or has the focus (null: none). */
    find (n) {
      if (n == null) { if (pointed?.find != null) point(null) } else if (pointed?.key == null || canvas.ownerDocument?.activeElement !== canvas) point({ find: n })
    },
    pointed: () => pointed
  }
}

/** Fills el anew around one child that stays where it is, so that it keeps the focus and is not said again. */
export function fillAround (el, children, keep) {
  const at = children.indexOf(keep)
  if (at < 0 || keep.parentNode !== el) return void el.replaceChildren(...children)
  for (const c of [...el.childNodes]) if (c !== keep) c.remove()
  keep.before(...children.slice(0, at))
  keep.after(...children.slice(at + 1))
}
