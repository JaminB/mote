// Where a book's clean tree (bookclean.js) becomes something on the screen: the only module that touches the frame's
// document. A book is a stranger's HTML, so three things hold it, each without the others:
//
//   the frame   sandbox="allow-same-origin" and nothing else: no program runs in it, no form, window, download or way to
//               the page around it. Its origin is Mote's, which gives a book nothing, as nothing of it can act; it lets
//               Mote's own code reach in to build and to measure. Never `allow-scripts` beside it: a program in the
//               frame could then take the sandbox off.
//   its policy  nothing is asked of any network: pictures and fonts only as `data:` or `blob:`, styles only Mote's own.
//               The book's own layout, when it is chosen, is a sheet that bookcss.js wrote: no word of it is the book's.
//   the tree    built here element by element from the allow-list's result. The browser never parses a book's text, so
//               nothing can mean one thing when checked and another when shown.
//
// Strings and numbers come out of the frame, never a node: what is drawn in Mote's page is made there.
//
// With `pages` a piece is laid out as columns and turned through: the text stands in one box of the size of a page, and the
// box moves sideways under a window of the same size. Places in it are counts of characters (bookplace.js), found by asking
// the browser where a character lies; that depends on nothing but what is on the screen now.
// scripts/book-check.mjs tries all of it in a real browser; run it for every change here, in bookclean.js or the policy.
import { blobType, pictureInfo } from './bookclean.js'
import { stillPicture } from './bookstill.js'
import { FONT_LIMITS, OWN_SHEET, isSound } from './bookcss.js'

export const SANDBOX = 'allow-same-origin'
/** Pictures: held at once, at most (decoded pixels, bytes); the start of a file that is read for its size; one file. */
export const PICTURES = { pixels: 80e6, bytes: 64 * 1024 * 1024, head: 64 * 1024, file: 32 * 1024 * 1024 }
const START_TIMEOUT = 8000
const FONT_WAIT = 3000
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

// The pages: everything that depends on the window or the paper is a variable, which look() sets.
export const PAGE_SHEET = `html,body{height:100%;overflow:hidden;background:var(--bg);color:var(--text);touch-action:none;-webkit-text-size-adjust:100%}
.page{position:fixed;top:var(--top);left:calc(var(--left) - 14px);width:var(--width);height:var(--high);padding:0 14px;overflow:hidden}
.page.wait{visibility:hidden;background:none}
.flow{letter-spacing:var(--track,normal);height:100%;columns:var(--cols);column-gap:var(--gap);column-fill:auto;font:400 var(--size)/var(--lead) var(--face);font-variant-numeric:oldstyle-nums;font-kerning:normal;widows:2;orphans:2;hyphens:manual;text-align:start;text-wrap:pretty;overflow-wrap:break-word}
.flow.even{text-align:justify;hyphens:auto}
.flow.slide{transition:transform 240ms cubic-bezier(.2,.6,.2,1)}
html.long,html.long body{touch-action:pan-y}
.page.long{left:0;right:0;width:auto;padding:0;overflow-y:auto;-webkit-mask-image:linear-gradient(transparent,#000 .6em,#000 calc(100% - 1.4em),transparent);mask-image:linear-gradient(transparent,#000 .6em,#000 calc(100% - 1.4em),transparent);overscroll-behavior:contain;scrollbar-width:none;touch-action:pan-y}
.page.long .flow{height:auto;width:var(--width);margin:0 auto;columns:auto}
p{margin:0;text-indent:1.4em}
h1,h2,h3,h4,h5,h6{font-weight:400;line-height:1.2;margin:1.6em 0 1.1em;text-align:start;hyphens:manual;text-wrap:balance;break-after:avoid;break-inside:avoid}
h1,h2{font-size:1.6em}h3{font-size:1.3em}h4,h5,h6{font-size:1.05em;font-weight:600}
h1:first-child,h2:first-child,h3:first-child{margin-top:.6em}
h1+p,h2+p,h3+p,h4+p,h5+p,h6+p,hr+p,blockquote p,figcaption p,li>p:first-child,td p,div:first-child>p:first-child{text-indent:0}
blockquote{margin:1em 2em}ul,ol{margin:.8em 0;padding-inline-start:1.6em}dl,figure,table,pre{margin:1em 0}dd{margin-inline-start:1.6em}
hr{border:0;height:1px;width:5em;margin:1.6em auto;background:var(--line)}
figure{text-align:center}figcaption{font-size:.85em;color:var(--dim)}
table{border-collapse:collapse;font-size:.9em;text-indent:0;text-align:start}
.box.wide{max-height:var(--high);overflow:auto;overscroll-behavior:contain;break-inside:avoid;margin:1em 0;scrollbar-width:thin;scrollbar-color:var(--line) transparent;touch-action:pan-x pan-y}
.box.wide>table{max-width:none;margin:0}
.box.wide.more{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 2.2em),#0003);mask-image:linear-gradient(90deg,#000 calc(100% - 2.2em),#0003)}
.box.wide.less{-webkit-mask-image:linear-gradient(270deg,#000 calc(100% - 2.2em),#0003);mask-image:linear-gradient(270deg,#000 calc(100% - 2.2em),#0003)}
.box.wide.more.less{-webkit-mask-image:linear-gradient(90deg,#0003,#000 2.2em calc(100% - 2.2em),#0003);mask-image:linear-gradient(90deg,#0003,#000 2.2em calc(100% - 2.2em),#0003)}
::highlight(mote-hit){background:var(--chosen)}
::highlight(mote-cur){background:var(--accent);color:var(--bg)}th,td{padding:.25em .7em;border-bottom:1px solid var(--line);vertical-align:top}
pre,code{font-family:ui-monospace,Consolas,monospace;font-size:.85em;white-space:pre-wrap;text-align:start;hyphens:none}
img,svg{max-height:var(--high);break-inside:avoid;vertical-align:middle}
img.plate,svg{background:var(--plate);color:#1e1d1a}
.lost{display:inline-block;padding:1em 1.4em;background:rgb(128 128 128 / .16);color:var(--dim);font-size:.8em;text-indent:0}
sup,sub{line-height:0}rt{font-size:.5em}
[role=link]{color:var(--accent);cursor:pointer}[role=link]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
::selection{background:var(--chosen)}
.try{position:absolute;visibility:hidden;width:1px;font-size:20px;white-space:normal;overflow-wrap:normal}`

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

/** A picture that is not shown, as a pale box that says so. */
function lostBox (doc) {
  const el = doc.createElement('span')
  el.setAttribute('class', 'lost')
  el.append(doc.createTextNode('not shown'))
  return el
}

/**
 * A clean node -> a node of the frame's document. each(element, clean): called for every picture. marks: what the pages
 * need: { texts, ids, shots: element -> the clean node of a picture, wides: the box around each table }. box: of the table
 * this stands in.
 */
function build (doc, n, each, marks = null, box = null) {
  if (n.text != null) {
    const t = doc.createTextNode(n.text)
    if (marks && n.at != null && n.text.trim()) marks.texts.push({ node: t, at: n.at, len: n.text.length, box })
    return t
  }
  if (marks && n.tag === 'img' && !n.svg && n.attrs['data-lost'] != null) return lostBox(doc)
  const el = n.svg ? doc.createElementNS(SVG_NS, n.tag) : doc.createElement(n.tag)
  for (const [k, v] of Object.entries(n.attrs)) el.setAttribute(k, v)
  for (const [k, v] of Object.entries(n.style ?? {})) el.style.setProperty(k, v)
  // a table gets a box of its own, which scrolls when the table is wider than the column
  const wide = marks && !n.svg && n.tag === 'table' ? doc.createElement('div') : null
  for (const c of n.children) el.append(build(doc, c, each, marks, wide ?? box))
  if (marks && n.attrs.id) marks.ids.set(n.attrs.id, el)
  if (marks && ((n.tag === 'img' && !n.svg) || (n.svg && n.tag === 'svg'))) marks.shots.set(el, n)
  if (n.pic != null) each(el, n)
  if (!wide) return el
  wide.setAttribute('class', 'box')
  wide.append(el)
  marks.wides.push(wide)
  return wide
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

/**
 * Listens on a document (or on a plate above the frame, where the frame lets nothing through) and says what was done:
 *   { type: 'press', x, width }   a plain press, not one that selected text or ended a drag
 *   { type: 'link', to, out }     a link of the book was pressed
 *   { type: 'swipe', dx, dy, ms } | { type: 'wheel', dx, dy, mode } | { type: 'key', key, shiftKey, ctrlKey, altKey, metaKey }
 *   { type: 'move', y, height }   the mouse moved
 * size(): { width, height } of what x and y are measured in. chosen(): is text selected? hit(x, y): the link at a point, for a plate.
 * shot(target, x, y): the picture pressed there, or null; a press on one is { type: 'press', x, width, picture, big }.
 * free(dx, dy, target, shift): may the wheel scroll by itself (one long page not at its end, a wide table)?
 */
export function hearPages (target, tell, { size, chosen = () => false, hit = null, shot = null, free = null, timers = globalThis }) {
  let scrolled = -Infinity
  const linkOf = ev => hit ? hit(ev.clientX, ev.clientY) : linkAt(ev.target)
  let down = null
  let moved = false
  // Chrome sends no click for a tap soon after a swipe (it takes it for the end of a scroll), so a tap that is not followed
  // by its click counts without it. The click is waited for first: one that came after the page had answered could land on
  // what the answer put there.
  let owed = null
  let paid = -Infinity
  const press = ev => {
    const link = linkOf(ev)
    if (link) tell({ type: 'link', ...link }); else tell({ type: 'press', x: ev.clientX, width: size().width, ...shot?.(ev.target, ev.clientX, ev.clientY) })
  }
  target.addEventListener('pointerdown', ev => {
    moved = false
    down = ev.isPrimary === false ? null : { x: ev.clientX, y: ev.clientY, t: ev.timeStamp, touch: ev.pointerType !== 'mouse' }
  })
  target.addEventListener('pointerup', ev => {
    if (!down) return
    const dx = ev.clientX - down.x; const dy = ev.clientY - down.y
    moved = Math.hypot(dx, dy) > 10
    const ms = ev.timeStamp - down.t
    if (moved && down.touch && !chosen()) tell({ type: 'swipe', dx, dy, ms })
    if (!moved && down.touch && ms < 400) {
      timers.clearTimeout(owed)
      const tap = { clientX: ev.clientX, clientY: ev.clientY, target: ev.target }
      owed = timers.setTimeout(() => { owed = null; paid = ev.timeStamp; if (!chosen()) press(tap) }, 80)
    }
    down = null
  })
  target.addEventListener('pointercancel', () => { down = null })
  target.addEventListener('click', ev => {
    timers.clearTimeout(owed); owed = null
    if (ev.timeStamp - paid < 700) { paid = -Infinity; return }
    if (moved || chosen()) { moved = false; return }
    press(ev)
  })
  target.addEventListener('pointermove', ev => { if (ev.pointerType === 'mouse') tell({ type: 'move', y: ev.clientY, height: size().height }) })
  target.addEventListener('wheel', ev => {
    if (ev.ctrlKey) return // the browser's own zoom
    if (free?.(ev.deltaX, ev.deltaY, ev.target, ev.shiftKey)) { scrolled = ev.timeStamp; return }
    ev.preventDefault()
    // what a touchpad still sends after it reached the end turns no chapter
    if (ev.timeStamp - scrolled < 400) { scrolled = ev.timeStamp; return }
    tell({ type: 'wheel', dx: ev.deltaX, dy: ev.deltaY, mode: ev.deltaMode })
  }, { passive: false })
  target.addEventListener('keydown', ev => {
    const { key, shiftKey, ctrlKey, altKey, metaKey } = ev
    const link = key === 'Enter' && linkOf(ev)
    if (link) { ev.preventDefault(); tell({ type: 'link', ...link }); return }
    if (tell({ type: 'key', key, shiftKey, ctrlKey, altKey, metaKey })) ev.preventDefault()
  })
}
/** What a link of the book says, as text; the element itself stays in here. */
function linkAt (el) {
  const a = el?.closest?.('[data-to],[data-out]')
  return a ? { to: a.getAttribute('data-to'), out: a.getAttribute('data-out') } : null
}

/** A press on a picture -> { picture: its clean node, big: it fills most of the window }, or {} (a small one is words). */
function shotAt (shots, el, size) {
  for (; el; el = el.parentNode) {
    const node = shots.get(el)
    if (!node) continue
    if (node.attrs['data-lost'] != null || el.getAttribute('data-lost') != null) return {} // not there, or did not draw
    const r = el.getBoundingClientRect()
    if (r.right - r.left < SHOT.least && r.bottom - r.top < SHOT.least) return {}
    const { width, height } = size()
    return { picture: node, big: r.right - r.left > width * SHOT.big && r.bottom - r.top > height * SHOT.big }
  }
  return {}
}
const SHOT = { least: 48, big: 0.6 }

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/**
 * The frame for a book. env: the page's { document, crypto, URL, Blob, Event, setTimeout, clearTimeout }; parent: the
 * element of Mote's page that holds it. onGone(): the frame shows something else than Mote wrote, or nothing: it was
 * removed. -> a promise of
 *   { hears,               whether the page's listeners hear the frame's events (asked once, here)
 *     show(tree, source, style),  one piece in place of the last; resolves when the size of every picture is known. style: what
 *                          bookcss.js made of its chapter, or null. 'hidden': the book's layout hid its words and was taken off
 *     update(),            pictures near the window get their address, the others lose it; after every turn or resize
 *     pictures(),          the names that have an address now
 *     destroy(),
 *     pages }              with the option `pages` (a function that gets what hearPages tells): the piece as pages, see pagesOf
 * source: { head(name), whole(name), size(name) }: the first PICTURES.head bytes of an entry, all of them (both
 * promises), and how many it says it has.
 */
export function createFrame (parent, { sheet = SHEET, onGone = () => {}, pages: told = null } = {}, env = globalThis) {
  const frame = env.document.createElement('iframe')
  frame.setAttribute('sandbox', SANDBOX)
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('title', 'the book\'s page')
  frame.setAttribute('tabindex', '-1')
  const nonce = hex(env.crypto.getRandomValues(new Uint8Array(16)))
  frame.setAttribute('srcdoc', frameHtml(nonce, told ? sheet + '\n' + PAGE_SHEET : sheet))

  let doc = null
  let pages = null // the piece as columns, with the option `pages`
  let gone = false
  let shown = 0 // counts the pieces: an answer for an older one is dropped
  let source = null
  let boxes = new Map() // name -> { els, info: { type, w, h } | null, bytes }
  const live = new Map() // name -> address, or '' while its bytes are on the way
  let pixelsWait = Promise.resolve()
  let css = null // the sheet for the book's own layout and letters
  let style = null // what bookcss.js made of this chapter
  let wants = {} // look()'s own: { layout, letters, colors }
  const fonts = new Map() // entry -> address, '' when it is none; held until the book is closed
  let fontRoom = FONT_LIMITS.all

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
    for (const el of box.els) {
      el.classList.remove('wait'); el.setAttribute('data-lost', 'here')
      if (pages && el.namespaceURI !== SVG_NS) el.replaceWith(lostBox(doc))
    }
  }

  const addressOf = bytes => env.URL.createObjectURL(bookBlob(bytes, env))

  /** The fonts this chapter's words ask for get an address, as far as there is room. */
  async function giveFonts (mine) {
    for (const { name } of wants.letters && style ? style.faces : []) {
      if (fonts.has(name)) continue
      const size = source.size(name)
      if (fonts.size >= FONT_LIMITS.faces || size > FONT_LIMITS.file || size > fontRoom) continue
      let bytes = null
      try { bytes = await source.whole(name) } catch { /* the letters of the reader stand in */ }
      if (mine !== shown || gone) return
      const good = bytes?.length <= size && /^font\//.test(blobType(bytes) ?? '')
      if (good) fontRoom -= bytes.length
      fonts.set(name, good ? addressOf(bytes) : '')
    }
  }
  /** Writes the second sheet: Mote's words, then what bookcss.js wrote of the book's. */
  function dress () {
    const parts = style ? [wants.layout && OWN_SHEET, wants.layout && style.layout, wants.layout && wants.colors && style.colors, wants.letters && style.fonts] : []
    const own = parts.slice(1).filter(Boolean).every(isSound) ? parts.filter(Boolean) : []
    const faces = wants.letters && own.length
      ? style.faces.filter(f => fonts.get(f.name)).map(f => `@font-face{font-family:"${f.family}";src:url("${fonts.get(f.name)}");font-weight:${f.weight};font-style:${f.style}${f.range && ';unicode-range:' + f.range}}`)
      : []
    const text = [...faces, ...own].join('\n')
    if (!css && !text) return
    if (!css) { css = doc.createElement('style'); css.setAttribute('nonce', nonce); doc.documentElement.append(css) }
    if (css.textContent !== text) css.replaceChildren(doc.createTextNode(text))
  }
  /** Letters that come later would move the pages: waited for, but not for long. */
  async function fontsReady () {
    const faces = wants.letters && style?.faces.length ? [...doc.fonts ?? []] : []
    if (!faces.length) return
    let timer
    await Promise.race([Promise.allSettled(faces.map(f => f.load())), new Promise(resolve => { timer = env.setTimeout(resolve, FONT_WAIT) })])
    env.clearTimeout(timer)
  }
  /** Does the book's layout take its words away? Then it is taken off. */
  function hides () {
    if (!wants.layout || !style) return false
    const all = pages.seen()
    if (all.of <= 200 || all.seen > all.of / 2) return false
    wants = { ...wants, layout: false }
    dress()
    if (pages.seen().seen > all.seen * 1.5) return true
    wants = { ...wants, layout: true } // it is so without it too
    dress()
    return false
  }

  /** The box keeps the picture's shape while the picture is away. */
  function shape (el, { w, h, type }) {
    if (el.namespaceURI === SVG_NS) {
      if (!el.hasAttribute('width') && !el.hasAttribute('height')) { el.setAttribute('width', String(w)); el.setAttribute('height', String(h)) }
      return
    }
    if (pages && type !== 'image/jpeg') el.classList.add('plate') // it may have no ground of its own
    const room = wants.layout ? '--w' : 'width' // the book's rules may say another width
    const width = el.getAttribute('width')
    const height = el.getAttribute('height')
    el.style.setProperty('aspect-ratio', width && height ? `${width} / ${height}` : `${w} / ${h}`)
    el.style.setProperty(room, `${width ?? (height ? Math.round(height * w / h) : w)}px`)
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
    const still = wants.layout ? stillPicture(bytes, now.type) : bytes
    if (!still) { lose(name); return }
    const url = addressOf(still)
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
    if (pages) pages.clear(); else doc?.body.replaceChildren()
  }

  function destroy () {
    if (gone) return
    empty()
    pages?.stop()
    for (const url of fonts.values()) if (url) env.URL.revokeObjectURL(url)
    gone = true
    doc = null
    frame.remove()
  }

  async function show (tree, from, own = null) {
    if (gone) return
    empty()
    source = from
    style = own
    const mine = shown
    await giveFonts(mine)
    if (mine !== shown) return
    if (pages) dress()
    const marks = pages && { texts: [], ids: new Map(), shots: new Map(), wides: [] }
    const body = build(doc, tree, (el, n) => {
      el.classList.add('wait')
      if (!boxes.has(n.pic)) boxes.set(n.pic, { els: [], info: null, bytes: 0 })
      boxes.get(n.pic).els.push(el)
    }, marks)
    if (pages) pages.hold(body, marks); else doc.body.append(body)
    for (const [name, box] of boxes) {
      await measure(name, box, mine)
      if (mine !== shown) return
    }
    if (pages) await fontsReady()
    if (mine !== shown) return
    pages?.settle() // pictures in a table have their size now
    const hidden = pages && hides()
    update()
    return hidden ? 'hidden' : undefined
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
      if (told) pages = pagesOf(doc, env, told, own => { wants = own; dress() })
      resolve({ hears: hearsIn(doc, env), ...(pages && { pages: pages.api }), show, update, pictures: () => [...live].filter(([, url]) => url).map(([name]) => name), destroy })
    })
    parent.append(frame)
  })
}

const PAPER = { bg: '--bg', text: '--text', dim: '--dim', line: '--line', accent: '--accent', plate: '--plate', chosen: '--chosen' }
const SHAPE = { top: '--top', left: '--left', width: '--width', high: '--high', gap: '--gap', size: '--size' }

/**
 * One piece as pages. api:
 *   look(shape, paper, { face, track, rtl, lang, even, long, own })  shape: reading.js pageShape(). long: one long page that
 *                          scrolls; a "page" is then a screenful, and its number may lie between two. own: { layout, letters,
 *                          colors }: what of the book's own is used; another layout or other letters need show() again
 *   count(), page()        how many pages the piece has now, and the open one, from 0
 *   go(page, slide)        opens one (held inside the piece) -> its number. What is drawn is seen from the first go() on
 *   move(by, slide)        the page after (1) or before (-1); false when the piece has none there
 *   first()                the count of the first character on the open page, null without text
 *   last()                 the count of its last one; null on one long page
 *   pageOf(at), pageOfId(id)   the page a character or an element of the book is on; null when it is not in this piece
 *   boxes(from, to)        where a stretch of the chapter's characters lies, a box for each line, counted from the piece's corner:
 *                          [{ left, top, width, height }]. Mote draws a highlight over the frame with them, never into the book
 *   spot()                 where the piece lies now: { left, top, width, high: its window, x, y: how far it is moved in it, slide }
 *   laid()                 a number that is another one once the lines may lie elsewhere
 *   shows(at)              is this character on the open page?
 *   unselect()             nothing is selected any more
 *   mark(ranges, chosen)   marks stretches [from, to) of the chapter's characters, one of them as the chosen one
 *   lines(from, to, 'each') a box to each line of these characters, as wide as they are; lines(from, to, whole) where the lines that hold these characters stand on the open page, one stretch a column: [{ edge: where the
 *                          lines begin, top, height, width, rtl }]; whole: all of the paragraphs they are in, in px of the window. For a mark Mote draws beside them, outside the frame
 *   shotAt(x, y)           the picture at a point, for a plate above the frame
 *   breaks(lang)           does this browser break words of that language at the end of a line?
 *   linkAt(x, y)           the link at a point, for a plate above the frame
 * It tells besides what hearPages does: { type: 'moved' }, { type: 'select', from, to, touch } once a choice of words rests (from
 * is null when nothing is selected any more), and { type: 'shifted' } when a table was scrolled in its box.
 */
function pagesOf (doc, env, told, wear) {
  const root = doc.documentElement
  const box = doc.createElement('div')
  const flow = doc.createElement('div')
  box.setAttribute('class', 'page wait')
  flow.setAttribute('class', 'flow')
  flow.setAttribute('id', 'own') // the book's rules hold under it
  box.append(flow)
  doc.body.append(box)
  let shape = { width: 1, gap: 0, cols: 1 }
  let rtl = false
  let open = 0
  let texts = []
  let ids = new Map()
  let long = false
  let shots = new Map()
  let wides = []
  let unfit = false // the tables have yet to be measured
  let mine = 0 // where Mote itself scrolled to: any other place is the reader's doing
  let laid = 0

  const step = () => shape.width + shape.gap
  const deep = () => Math.max(1, shape.high - Math.round(shape.size * shape.lead)) // a screenful, less a line
  const most = () => Math.max(0, flow.scrollHeight - shape.high)
  const edges = el => {
    const at = Math.abs(el.scrollLeft)
    el.classList[at > 1 ? 'add' : 'remove']('less')
    el.classList[at < el.scrollWidth - el.clientWidth - 1 ? 'add' : 'remove']('more')
  }
  /** Which tables are wider than the column: those scroll in their box. */
  function fit () {
    if (!unfit) return
    unfit = false
    laid++
    for (const el of wides) {
      for (const c of ['wide', 'more', 'less']) el.classList.remove(c)
      const table = el.firstChild ?? el.children[0]
      if (!(table.offsetWidth > el.clientWidth + 1 || table.offsetHeight > shape.high)) continue
      el.classList.add('wide')
      edges(el)
    }
  }
  const count = () => { fit(); return long ? 1 + Math.ceil(most() / deep()) : Math.max(1, Math.ceil(Math.round((flow.scrollWidth + shape.gap) / (step() / shape.cols)) / shape.cols)) }
  // one long page: how far down the piece something stands, in screenfuls
  const down = rect => Math.max(0, rect.top - flow.getBoundingClientRect().top) / deep()
  const atPage = () => long ? box.scrollTop >= most() - 1 && most() > 0 ? count() - 1 : box.scrollTop / deep() : open
  // what first() searches for: the page that is open, or, on one long page, "not above the window"
  const here = () => long ? 1 : open
  const pageAt = rect => {
    if (long) return rect.bottom - box.getBoundingClientRect().top > 2 ? 1 : 0
    const own = flow.getBoundingClientRect() // moves with the pages, so what is between them does not depend on the open one
    const x = rtl ? own.right - rect.right : rect.left - own.left
    return Math.max(0, Math.floor((x + 1) / step()))
  }
  // words of a wide table that are scrolled out of its box are on the box's page, not further on
  const boxed = el => el?.classList?.contains?.('wide') ? el : null
  const rectOf = (t, from, to) => {
    const r = doc.createRange()
    r.setStart(t.node, from); r.setEnd(t.node, to)
    const rects = r.getClientRects()
    if (!rects.length) return null
    return boxed(t.box) ? [t.box.getBoundingClientRect()] : rects
  }
  /** The page of one character, or null when it is not drawn (a space at a line's end, hidden text). */
  const charPage = (t, i) => { const r = rectOf(t, i, i + 1); return r && pageAt(r[0]) }
  const lastPage = t => { const r = rectOf(t, 0, t.len); return r && pageAt(r[r.length - 1]) }

  // texts stand in the order of the pages: the first one that reaches page p
  function reaching (p) {
    let lo = 0; let hi = texts.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      let k = mid
      let q = null
      while (k < hi && (q = lastPage(texts[k])) == null) k++
      if (q == null) hi = mid
      else if (q < p) lo = k + 1
      else hi = mid
    }
    while (lo < texts.length && lastPage(texts[lo]) == null) lo++
    return lo
  }
  function first (open = here()) {
    fit()
    const n = reaching(open)
    const t = texts[n]
    const before = k => { const b = texts[k]; return b ? b.at + b.len - 1 : null }
    if (!t) return before(n - 1)
    let lo = 0; let hi = t.len - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      let k = mid
      let q = null
      while (k < hi && (q = charPage(t, k)) == null) k++
      if (k >= hi) q = charPage(t, hi)
      if (q == null || q >= open) hi = mid; else lo = k + 1
    }
    while (lo < t.len - 1 && charPage(t, lo) == null) lo++
    // only pictures on this page: the words just before it
    if (charPage(t, lo) > open) return lo ? t.at + lo - 1 : before(n - 1) ?? t.at
    return t.at + lo
  }
  function pageOf (at) {
    fit()
    if (!texts.length) return 0
    let n = texts.findLastIndex(t => t.at <= at)
    if (n < 0) n = 0
    for (let i = Math.max(0, Math.min(at - texts[n].at, texts[n].len - 1)); n < texts.length; n++, i = 0) {
      for (; i < texts[n].len; i++) {
        const r = rectOf(texts[n], i, i + 1)
        if (r) return long ? down(r[0]) : pageAt(r[0])
      }
    }
    return count() - 1
  }

  function scrollDown (top) {
    box.scrollTop = Math.max(0, Math.min(Math.round(top), most()))
    mine = box.scrollTop
  }
  function go (page, slide = false) {
    fit()
    open = Math.max(0, Math.min(page, count() - 1))
    flow.classList[slide && !long ? 'add' : 'remove']('slide')
    flow.style.setProperty('transform', long ? 'none' : `translateX(${(rtl ? 1 : -1) * open * step()}px)`)
    box.classList.remove('wait')
    if (long) scrollDown(open * deep())
    return atPage()
  }
  function move (by, slide) {
    if (long) {
      const was = box.scrollTop
      if (by > 0 ? was >= most() - 1 : was <= 0) return false
      scrollDown(was + by * deep())
      return true
    }
    if (open + by < 0 || open + by >= count()) return false
    go(open + by, slide)
    return true
  }

  // the browser scrolls by itself to what it finds (Ctrl+F) or focuses: that is a page, not a shift
  box.addEventListener('scroll', () => {
    if (long) {
      if (Math.abs(box.scrollTop - mine) <= 1) return
      mine = box.scrollTop
      told({ type: 'moved', scrolled: true })
      return
    }
    const by = Math.round(Math.abs(box.scrollLeft) / step()) * Math.sign(box.scrollLeft)
    box.scrollLeft = 0; box.scrollTop = 0
    if (by) told({ type: 'moved', page: go(open + (rtl ? -by : by)) })
  })
  const size = () => ({ width: root.clientWidth, height: root.clientHeight })
  const inTable = (dx, dy, target, shift) => {
    const el = target?.closest?.('.box.wide')
    if (!el) return false
    return shift || Math.abs(dx) >= Math.abs(dy) ? el.scrollWidth > el.clientWidth : dy > 0 ? el.scrollTop < el.scrollHeight - el.clientHeight - 1 : el.scrollTop > 0
  }
  const free = (dx, dy, target, shift) => inTable(dx, dy, target, shift) || (long && Math.abs(dy) > Math.abs(dx) && (dy > 0 ? box.scrollTop < most() - 1 : box.scrollTop > 0))
  const shot = (el, y) => ({ y, ...shotAt(shots, el, size) })
  // scroll does not bubble: caught on the way down
  doc.addEventListener('scroll', ev => { if (boxed(ev.target)) { edges(ev.target); laid++; told({ type: 'shifted' }) } }, true)
  hearPages(doc, told, { size, chosen: () => !!String(doc.getSelection?.() ?? ''), free, shot: (el, _, y) => shot(el, y) })

  /* what is selected: told when it rests, and with a mouse not before its button is let go */
  let held = false; let touch = false; let rest = null; let late = false // late: it rested while the button was down
  function selected () {
    const s = doc.getSelection?.()
    const r = s?.rangeCount && !s.isCollapsed ? s.getRangeAt(0) : null
    let from = null; let to = null
    for (const t of r ? texts : []) {
      if (!r.intersectsNode(t.node)) { if (from != null) break; continue }
      const a = t.node === r.startContainer ? r.startOffset : 0
      const b = t.node === r.endContainer ? r.endOffset : t.len
      if (b <= a) continue
      from ??= t.at + a
      to = t.at + b
    }
    return { from, to, touch }
  }
  const resting = ms => { env.clearTimeout(rest); rest = env.setTimeout(() => { rest = null; late = held; if (!held) told({ type: 'select', ...selected() }) }, ms) }
  doc.addEventListener('pointerdown', ev => { touch = ev.pointerType !== 'mouse'; held = !touch })
  for (const type of ['pointerup', 'pointercancel']) doc.addEventListener(type, () => { if (held) { held = false; if (rest != null || late) resting(20) } })
  doc.addEventListener('selectionchange', () => resting(250))

  function boxes (from, to) {
    fit()
    const own = flow.getBoundingClientRect()
    const out = []
    for (let n = Math.max(0, texts.findLastIndex(t => t.at <= from)); n < texts.length && texts[n].at < to; n++) {
      const t = texts[n]
      const a = Math.max(0, from - t.at); const b = Math.min(t.len, to - t.at)
      if (b <= a) continue
      const r = doc.createRange()
      r.setStart(t.node, a); r.setEnd(t.node, b)
      const clip = boxed(t.box)?.getBoundingClientRect() // what is scrolled out of a table's box is not drawn beside it
      for (let { left, top, right, bottom } of r.getClientRects()) {
        if (clip) { left = Math.max(left, clip.left); right = Math.min(right, clip.right); top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
        if (right - left < 1 || bottom - top < 1) continue
        const box = { left: left - own.left, top: top - own.top, width: right - left, height: bottom - top }
        const last = out.at(-1)
        // the same line goes on after a word in italics
        if (last && Math.abs(last.top - box.top) < 2 && Math.abs(last.height - box.height) < 4 && box.left <= last.left + last.width + 1 && last.left <= box.left + box.width + 1) {
          const end = Math.max(last.left + last.width, box.left + box.width)
          last.left = Math.min(last.left, box.left); last.width = end - last.left
        } else out.push(box)
      }
    }
    return out
  }
  const spot = () => ({
    left: long ? flow.getBoundingClientRect().left : shape.left,
    top: shape.top,
    width: shape.width,
    high: shape.high,
    x: long ? 0 : (rtl ? 1 : -1) * open * step(),
    y: long ? flow.getBoundingClientRect().top - shape.top : 0,
    slide: flow.classList.contains('slide')
  })
  function shows (at) {
    const last = texts.at(-1)
    if (!last || at < texts[0].at || at > last.at + last.len) return false
    if (!long) return pageOf(at) === open
    const y = pageOf(at) * deep() - box.scrollTop
    return y > -2 && y < shape.high - 2
  }

  function mark (ranges, chosen = -1) {
    const win = doc.defaultView
    const all = win?.CSS?.highlights
    if (!all || !win.Highlight) return // an older browser goes to the place and marks nothing
    all.delete('mote-hit'); all.delete('mote-cur')
    const end = (at, last) => {
      const t = texts[texts.findLastIndex(x => x.at <= at)]
      return t && at - t.at < t.len + (last ? 1 : 0) ? [t.node, at - t.at] : null
    }
    const made = ranges.map(([from, to]) => {
      const a = end(from, false); const b = end(to, true)
      if (!a || !b) return null
      const r = doc.createRange()
      r.setStart(...a); r.setEnd(...b)
      return r
    })
    const cur = made[chosen]
    const rest = made.filter(r => r && r !== cur)
    if (rest.length) all.set('mote-hit', new win.Highlight(...rest))
    if (cur) all.set('mote-cur', new win.Highlight(cur))
    // a hit in a wide table is brought into sight inside its box
    const t = cur && texts[texts.findLastIndex(x => x.at <= ranges[chosen][0])]
    if (t && boxed(t.box)) {
      const at = cur.getBoundingClientRect(); const own = t.box.getBoundingClientRect()
      t.box.scrollLeft += at.left - own.left - 24
      t.box.scrollTop += at.top - own.top - 24
    }
  }

  function lines (from, to, whole = false) {
    fit()
    if (whole === 'each') { // these words alone, a box to each line
      const own = flow.getBoundingClientRect(); const wide = step() / shape.cols
      return boxes(from, to).flatMap(b => {
        const side = rtl ? own.right - own.left - b.left - b.width : b.left
        if (!long && Math.floor(Math.floor((side + 1) / wide) / shape.cols) !== open) return []
        const x = side - (long ? 0 : open * step())
        const left = long ? own.left + b.left : rtl ? shape.left + shape.width - x - b.width : shape.left + x
        const top = Math.max(shape.top, (long ? own.top : shape.top) + b.top); const end = Math.min(shape.top + shape.high, (long ? own.top : shape.top) + b.top + b.height)
        return end > top ? [{ edge: left, top, height: end - top, width: b.width, rtl }] : []
      })
    }
    if (whole) { // the paragraphs these characters are in; a book that has all its text in one box says nothing by it
      const block = at => texts[Math.max(0, texts.findLastIndex(t => t.at <= at))]?.node.parentNode?.closest?.('p, li, blockquote, h1, h2, h3, h4, h5, h6, td, div')
      const [a, b] = [block(from), block(to - 1)]
      const of = texts.filter(t => a?.contains(t.node) || b?.contains(t.node))
      if (of.length && of.at(-1).at + of.at(-1).len - of[0].at <= 6000) { from = of[0].at; to = of.at(-1).at + of.at(-1).len }
    }
    const own = flow.getBoundingClientRect() // it moves with a page that slides, so this holds at once
    const wide = step() / shape.cols
    const down = long ? own.top : shape.top
    const cols = new Map()
    for (let n = Math.max(0, texts.findLastIndex(t => t.at <= from)); n < texts.length && texts[n].at < to; n++) {
      const t = texts[n]
      const a = Math.max(0, from - t.at); const b = Math.min(t.len, to - t.at)
      for (const r of b > a ? rectOf(t, a, b) ?? [] : []) {
        const k = long ? 0 : Math.floor(((rtl ? own.right - r.right : r.left - own.left) + 1) / wide)
        if (!long && Math.floor(k / shape.cols) !== open) continue
        const top = Math.max(shape.top, r.top - own.top + down); const end = Math.min(shape.top + shape.high, r.bottom - own.top + down)
        if (end <= top) continue
        const c = cols.get(k) ?? { top, end }
        cols.set(k, { top: Math.min(c.top, top), end: Math.max(c.end, end) })
      }
    }
    const left = long ? own.left : shape.left
    return [...cols].map(([k, c]) => ({ edge: rtl ? left + shape.width - (k % shape.cols) * wide : left + (k % shape.cols) * wide, top: c.top, height: c.end - c.top, width: shape.cols === 1 ? shape.width : wide - shape.gap, rtl }))
  }

  return {
    stop () { env.clearTimeout(rest) },
    clear () { laid++; mark([]); texts = []; ids = new Map(); shots = new Map(); wides = []; box.classList.add('wait'); flow.replaceChildren(); box.scrollTop = 0; mine = 0 },
    hold (body, marks) { texts = marks.texts; ids = marks.ids; shots = marks.shots; wides = marks.wides; unfit = true; open = 0; flow.classList.remove('slide'); flow.style.setProperty('transform', 'none'); body.classList.add('m-body'); flow.append(body) },
    /** How many characters there are and how many of them are drawn, by a look at some forty places. */
    seen () {
      const out = { of: 0, seen: 0 }
      const step = Math.ceil(texts.length / 40)
      texts.forEach((t, i) => {
        if (i % step) return
        out.of += t.len
        const r = rectOf({ node: t.node }, 0, Math.min(t.len, 200))
        if (r && [...r].some(x => x.right - x.left >= 1 && x.bottom - x.top >= 4)) out.seen += t.len
      })
      return out
    },
    settle () { unfit = true; fit() },
    api: {
      look (next, paper, { face, track = 'normal', rtl: back = false, lang = '', even = false, long: one = false, own = {} }) {
        shape = next; rtl = back; long = one
        unfit = true
        root.setAttribute('class', long ? 'long' : '')
        box.classList[long ? 'add' : 'remove']('long')
        if (!long) { box.scrollTop = 0; mine = 0 }
        root.style.setProperty('--track', track)
        for (const [k, name] of Object.entries(SHAPE)) root.style.setProperty(name, next[k] + 'px')
        for (const [k, name] of Object.entries(PAPER)) root.style.setProperty(name, paper[k])
        root.style.setProperty('--cols', String(next.cols)); root.style.setProperty('--lead', String(next.lead)); root.style.setProperty('--face', face)
        flow.setAttribute('dir', back ? 'rtl' : 'ltr')
        if (lang) root.setAttribute('lang', lang)
        flow.classList[even ? 'add' : 'remove']('even')
        wear(own)
      },
      count,
      page: atPage,
      go,
      move,
      first: () => first(),
      last () {
        if (long || !texts.length) return null
        return open >= count() - 1 ? texts.at(-1).at + texts.at(-1).len - 1 : Math.max(first(), first(open + 1) - 1)
      },
      pageOf,
      pageOfId: id => { fit(); const el = ids.get('b-' + id); return el ? (long ? down : pageAt)((el.closest?.('.box.wide') ?? el).getBoundingClientRect()) : null },
      mark,
      lines,
      boxes,
      spot,
      shows,
      laid: () => { fit(); return laid },
      unselect: () => doc.getSelection?.()?.removeAllRanges?.(),
      shotAt: (x, y) => shot(doc.elementFromPoint(x, y), y),
      linkAt: (x, y) => linkAt(doc.elementFromPoint(x, y)),
      breaks (lang) {
        if (!lang) return false
        const el = doc.createElement('div')
        el.setAttribute('class', 'try'); el.setAttribute('lang', lang)
        el.append(doc.createTextNode(LONG[lang.slice(0, 2).toLowerCase()] ?? 'international'))
        doc.body.append(el)
        const high = way => { el.style.setProperty('hyphens', way); return el.getBoundingClientRect().height }
        const yes = high('auto') > high('manual')
        el.remove()
        return yes
      }
    }
  }
}
// a long word in letters the language is written with, where "international" would prove nothing
const LONG = { ru: 'международный', uk: 'міжнародний', bg: 'международен', el: 'διεθνοποίηση', de: 'Zusammenarbeit', fi: 'kansainvälinen', hu: 'nemzetközi' }
