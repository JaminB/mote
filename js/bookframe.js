// Where a book's clean tree (bookclean.js) becomes something on the screen: the only module that touches the frame's
// document. A book is a stranger's HTML, so three things hold it, each without the others:
//
//   the frame   sandbox="allow-same-origin" and nothing else: no program runs in it, no form, window, download or way to
//               the page around it. Its origin is Mote's, which gives a book nothing, as nothing of it can act; it lets
//               Mote's own code reach in to build and to measure. Never `allow-scripts` beside it: a program in the
//               frame could then take the sandbox off.
//   its policy  nothing is asked of any network: pictures and fonts only as `data:` or `blob:`, styles only Mote's own.
//   the tree    built here element by element from the allow-list's result. The browser never parses a book's text, so
//               nothing can mean one thing when checked and another when shown.
//
// Strings and numbers come out of the frame, never a node: what is drawn in Mote's page is made there.
// scripts/book-check.mjs tries all of it in a real browser; run it for every change here, in bookclean.js or the policy.
import { blobType, pictureInfo } from './bookclean.js'

export const SANDBOX = 'allow-same-origin'
/** Pictures: held at once, at most (decoded pixels, bytes); the start of a file that is read for its size; one file. */
export const PICTURES = { pixels: 80e6, bytes: 64 * 1024 * 1024, head: 64 * 1024, file: 32 * 1024 * 1024 }
const START_TIMEOUT = 8000
const SVG_NS = 'http://www.w3.org/2000/svg'

export const framePolicy = nonce => ["default-src 'none'", 'img-src data: blob:', 'font-src data: blob:', `style-src 'nonce-${nonce}'`, "base-uri 'none'", "form-action 'none'"].join('; ')

// What a chapter needs to stand at all. Paper, letters and pages come with the reader.
export const SHEET = `html,body{margin:0}
img{display:inline-block;box-sizing:border-box;max-width:100%;height:auto;object-fit:contain;overflow:hidden}
svg{max-width:100%;overflow:hidden}
table,pre{max-width:100%}
li[data-more]{list-style:none}
.wait,img[data-lost]{background:rgb(128 128 128 / .16)}
img[data-lost]{min-width:3em;min-height:3em}`

/** The frame's whole document. sheet: Mote's own style sheet, never a word of a book. `target` sends a link that should not be there to a new window, which the sandbox refuses. */
export function frameHtml (nonce, sheet = SHEET) {
  if (!/^[0-9a-f]{32}$/.test(nonce) || /<\/style/i.test(sheet)) throw new Error('not a sheet for the book\'s frame')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${framePolicy(nonce)}"><base target="_blank"><style nonce="${nonce}">${sheet}</style></head><body></body></html>`
}

/** The one place where bytes of a book become a file for the browser. Its type is told by blobType: never SVG, never what the book says. */
export function bookBlob (bytes, env = globalThis) {
  const type = blobType(bytes)
  return type ? new env.Blob([bytes], { type }) : null
}

/**
 * Which pictures have an address now. boxes: [{ name, left, top, right, bottom, pixels, bytes }] as they lie to the
 * window; view: { width, height }. A box counts when it is within one page of the window, the nearest first, as long as
 * there is room; one name counts once. -> a Set of names.
 */
export function picturesNear (boxes, view, room = PICTURES) {
  const near = new Map()
  for (const b of boxes) {
    const x = Math.max(b.left - view.width, -b.right, 0)
    const y = Math.max(b.top - view.height, -b.bottom, 0)
    if (x > view.width || y > view.height) continue
    const far = x + y
    if (!(near.get(b.name)?.far <= far)) near.set(b.name, { ...b, far })
  }
  const out = new Set()
  let { pixels, bytes } = room
  for (const b of [...near.values()].sort((a, c) => a.far - c.far)) {
    if (b.pixels > pixels || b.bytes > bytes) continue
    pixels -= b.pixels; bytes -= b.bytes
    out.add(b.name)
  }
  return out
}

/** A clean node -> a node of the frame's document. each(element, clean): called for every picture. */
function build (doc, n, each) {
  if (n.text != null) return doc.createTextNode(n.text)
  const el = n.svg ? doc.createElementNS(SVG_NS, n.tag) : doc.createElement(n.tag)
  for (const [k, v] of Object.entries(n.attrs)) el.setAttribute(k, v)
  for (const [k, v] of Object.entries(n.style ?? {})) el.style.setProperty(k, v)
  for (const c of n.children) el.append(build(doc, c, each))
  if (n.pic != null) each(el, n)
  return el
}

/** A link that should not be there leads nowhere: the sandbox lets a middle press open a tab, and `target="_self"` move the frame. Mote's own links have no address. */
function holdLinks (doc) {
  for (const type of ['click', 'auxclick', 'submit']) doc.addEventListener(type, ev => ev.preventDefault(), true)
}

/** Does a listener of the page hear an event of the frame? A browser may let none through where no program may run. */
function hearsIn (doc, env) {
  let heard = false
  doc.addEventListener('mote-ask', () => { heard = true }, { once: true })
  doc.dispatchEvent(new env.Event('mote-ask'))
  return heard
}

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/**
 * The frame for a book. env: the page's { document, crypto, URL, Blob, Event, setTimeout, clearTimeout }; parent: the
 * element of Mote's page that holds it. onGone(): the frame shows something else than Mote wrote, or nothing: it was
 * removed. -> a promise of
 *   { hears,               whether the page's listeners hear the frame's events (asked once, here)
 *     show(tree, source),  one piece in place of the last; resolves when the size of every picture is known
 *     update(),            pictures near the window get their address, the others lose it; after every turn or resize
 *     pictures(),          the names that have an address now
 *     destroy() }
 * source: { head(name), whole(name), size(name) }: the first PICTURES.head bytes of an entry, all of them (both
 * promises), and how many it says it has.
 */
export function createFrame (parent, { sheet = SHEET, onGone = () => {} } = {}, env = globalThis) {
  const frame = env.document.createElement('iframe')
  frame.setAttribute('sandbox', SANDBOX)
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('title', 'the book\'s page')
  frame.setAttribute('tabindex', '-1')
  frame.setAttribute('srcdoc', frameHtml(hex(env.crypto.getRandomValues(new Uint8Array(16))), sheet))

  let doc = null
  let gone = false
  let shown = 0 // counts the pieces: an answer for an older one is dropped
  let source = null
  let boxes = new Map() // name -> { els, info: { type, w, h } | null, bytes }
  const live = new Map() // name -> address, or '' while its bytes are on the way
  let pixelsWait = Promise.resolve()

  function take (name) {
    const url = live.get(name)
    live.delete(name)
    for (const el of boxes.get(name)?.els ?? []) { el.removeAttribute(attr(el)); el.classList.add('wait') }
    if (url) env.URL.revokeObjectURL(url)
  }
  const attr = el => el.namespaceURI === SVG_NS ? 'href' : 'src'
  function lose (name) {
    take(name)
    const box = boxes.get(name)
    if (!box) return
    box.info = null
    for (const el of box.els) { el.classList.remove('wait'); el.setAttribute('data-lost', 'here') }
  }

  /** The box keeps the picture's shape while the picture is away. */
  function shape (el, { w, h }) {
    if (el.namespaceURI === SVG_NS) {
      if (!el.hasAttribute('width') && !el.hasAttribute('height')) { el.setAttribute('width', String(w)); el.setAttribute('height', String(h)) }
      return
    }
    const width = el.getAttribute('width')
    const height = el.getAttribute('height')
    el.style.setProperty('aspect-ratio', width && height ? `${width} / ${height}` : `${w} / ${h}`)
    el.style.setProperty('width', `${width ?? (height ? Math.round(height * w / h) : w)}px`)
  }

  async function measure (name, box, mine) {
    let info = null
    try {
      const claimed = source.size(name)
      if (claimed <= PICTURES.file) {
        const head = await source.head(name)
        if (mine !== shown) return
        info = pictureInfo(head)
        if (info?.more) {
          const all = await source.whole(name)
          if (mine !== shown) return
          info = all.length <= PICTURES.file ? pictureInfo(all, true) : null
        }
        box.bytes = claimed
      }
    } catch { /* not in the file, or damaged: not shown */ }
    if (mine !== shown) return
    box.info = info
    if (info) box.els.forEach(el => shape(el, info))
    else lose(name)
  }

  async function give (name, mine) {
    if (mine !== shown || live.get(name) !== '') return
    const box = boxes.get(name)
    let bytes = null
    try { bytes = await source.whole(name) } catch { /* not shown */ }
    if (mine !== shown || live.get(name) !== '') return // the reader has gone on
    const now = bytes && bytes.length <= box.bytes ? pictureInfo(bytes, true) : null
    // another picture than its first bytes said, or a larger one than was made room for
    if (!now || now.w !== box.info.w || now.h !== box.info.h) { lose(name); return }
    const url = env.URL.createObjectURL(bookBlob(bytes, env))
    live.set(name, url)
    for (const el of box.els) { el.classList.remove('wait'); el.setAttribute(attr(el), url) }
  }

  function update () {
    if (gone || !doc) return
    const root = doc.documentElement
    const view = { width: root.clientWidth, height: root.clientHeight }
    const list = []
    for (const [name, box] of boxes) {
      if (!box.info) continue
      for (const el of box.els) {
        const { left, top, right, bottom } = el.getBoundingClientRect()
        list.push({ name, left, top, right, bottom, pixels: box.info.w * box.info.h, bytes: box.bytes })
      }
    }
    const want = picturesNear(list, view)
    for (const name of [...live.keys()]) if (!want.has(name)) take(name)
    const mine = shown
    for (const name of want) {
      if (live.has(name)) continue
      live.set(name, '')
      pixelsWait = pixelsWait.then(() => give(name, mine)) // one at a time
    }
  }

  function empty () {
    shown++
    for (const name of [...live.keys()]) take(name)
    boxes = new Map()
    doc?.body.replaceChildren()
  }

  function destroy () {
    if (gone) return
    empty()
    gone = true
    doc = null
    frame.remove()
  }

  async function show (tree, from) {
    if (gone) return
    empty()
    source = from
    const mine = shown
    doc.body.append(build(doc, tree, (el, n) => {
      el.classList.add('wait')
      if (!boxes.has(n.pic)) boxes.set(n.pic, { els: [], info: null, bytes: 0 })
      boxes.get(n.pic).els.push(el)
    }))
    for (const [name, box] of boxes) {
      await measure(name, box, mine)
      if (mine !== shown) return
    }
    update()
  }

  return new Promise((resolve, reject) => {
    const timer = env.setTimeout(() => { destroy(); reject(new Error('the book\'s frame did not start')) }, START_TIMEOUT)
    frame.addEventListener('load', () => {
      if (gone) return
      // a second load is a frame that went elsewhere: nothing in it may make it, so nothing of it is kept
      if (doc) { destroy(); onGone(); return }
      env.clearTimeout(timer)
      const inner = frame.contentDocument
      if (inner?.URL !== 'about:srcdoc') { destroy(); reject(new Error('the book\'s frame is not Mote\'s')); return }
      doc = inner
      holdLinks(doc)
      resolve({ hears: hearsIn(doc, env), show, update, pictures: () => [...live].filter(([, url]) => url).map(([name]) => name), destroy })
    })
    parent.append(frame)
  })
}
