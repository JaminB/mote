// Books and zips built in the test. zipOf() writes what it is told, wrong or right: each entry may say
// other things in the directory (`dir`) and in its own header (`head`) than what it holds.
import { deflateRawSync, constants } from 'node:zlib'
import { crc32 } from '../js/plugin-zip.js'

const te = new TextEncoder()
export const bytesOf = v => typeof v === 'string' ? te.encode(v) : v
export const join = list => { const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of list) { out.set(b, at); at += b.length } return out }
function record (sig, fields, ...rest) { // fields: [size, value]
  const b = new Uint8Array(4 + fields.reduce((n, f) => n + f[0], 0))
  const v = new DataView(b.buffer)
  v.setUint32(0, sig, true)
  let at = 4
  for (const [size, value] of fields) { size === 2 ? v.setUint16(at, value, true) : v.setUint32(at, value, true); at += size }
  return join([b, ...rest])
}

/**
 * entries: [{ name, data, store?, raw?, extra?, descriptor?, dir?: {...}, head?: {...}, at? }]; raw: the packed bytes as they are.
 * dir / head override flags, method, crc, packed, size, name (and disk, at in the directory).
 * end: overrides of the end record: disk, count, countHere, dirSize, dirAt; comment; before: bytes ahead of the end record.
 */
export function zipOf (entries, { end = {}, comment = '', before = new Uint8Array(0) } = {}) {
  const parts = []
  const dirs = []
  let at = 0
  for (const e of entries) {
    const data = bytesOf(e.data ?? '')
    const body = e.raw ?? (e.store ? data : new Uint8Array(deflateRawSync(data)))
    const own = { flags: e.descriptor ? 0x0808 : 0x0800, method: e.store ? 0 : 8, crc: crc32(data), packed: body.length, size: data.length, name: e.name }
    const h = { ...own, ...(e.descriptor ? { crc: 0, packed: 0, size: 0 } : {}), ...e.head }
    const d = { ...own, at, disk: 0, ...e.dir }
    const hn = bytesOf(h.name)
    const dn = bytesOf(d.name)
    const extra = e.extra ?? new Uint8Array(0)
    const local = record(0x04034b50, [[2, 20], [2, h.flags], [2, h.method], [2, 0], [2, 0x21], [4, h.crc], [4, h.packed], [4, h.size], [2, hn.length], [2, extra.length]], hn, extra, body,
      e.descriptor ? record(0x08074b50, [[4, own.crc], [4, own.packed], [4, own.size]]) : new Uint8Array(0))
    dirs.push(record(0x02014b50, [[2, 20], [2, 20], [2, d.flags], [2, d.method], [2, 0], [2, 0x21], [4, d.crc], [4, d.packed], [4, d.size], [2, dn.length], [2, 0], [2, 0], [2, d.disk], [2, 0], [4, 0], [4, d.at]], dn))
    parts.push(local)
    at += local.length
  }
  const dir = join(dirs)
  const e = { disk: 0, count: entries.length, countHere: end.count ?? entries.length, dirSize: dir.length, dirAt: at, ...end }
  const note = bytesOf(comment)
  return join([...parts, dir, before, record(0x06054b50, [[2, e.disk], [2, e.disk], [2, e.countHere], [2, e.count], [4, e.dirSize], [4, e.dirAt], [2, note.length]], note)])
}

/** read(start, length) over bytes, and what was asked of it */
export function reader (bytes) {
  const asked = []
  const read = async (start, length) => { asked.push([start, length]); return bytes.slice(start, start + length) }
  return { read, asked, size: bytes.length }
}

/** `mib` MiB of zeros as deflate, a thousandth of that in size. */
export function bomb (mib) {
  const one = new Uint8Array(deflateRawSync(new Uint8Array(1048576), { finishFlush: constants.Z_FULL_FLUSH }))
  return join([...Array(mib).fill(one), new Uint8Array([3, 0])])
}

export const CONTAINER = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
export const page = body => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`
const TYPES = { xhtml: 'application/xhtml+xml', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml', ncx: 'application/x-dtbncx+xml', ttf: 'font/ttf' }

/**
 * An EPUB from parts. files: { path under OEBPS: text or bytes }, each in the manifest with the id its name
 * has without the ending; props: { path: properties }; spine: [id or { id, more }] (every .xhtml when left
 * out); meta: the inside of <metadata>; root: files from the zip's root (null takes one away); zip: entries' overrides by full name.
 */
export function epubOf ({ version = 3, meta = '<dc:title>The Paper Lighthouse</dc:title>', files = { 'one.xhtml': page('<p>One.</p>') }, props = {}, spine, spineAttrs = '', guide = '', items = '', root = {}, zip = {}, opf } = {}) {
  const id = p => p.replace(/^.*\//, '').replace(/\.\w+$/, '')
  const order = spine ?? Object.keys(files).filter(p => p.endsWith('.xhtml')).map(id)
  const pkg = opf ?? `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="${version}.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">${meta}</metadata><manifest>${
    Object.keys(files).map(p => `<item id="${id(p)}" href="${p}" media-type="${TYPES[p.split('.').pop()] ?? ''}"${props[p] ? ` properties="${props[p]}"` : ''}/>`).join('')}${items}</manifest><spine ${spineAttrs}>${
    order.map(s => typeof s === 'string' ? `<itemref idref="${s}"/>` : `<itemref idref="${s.id}" ${s.more}/>`).join('')}</spine>${guide}</package>`
  const every = { mimetype: 'application/epub+zip', 'META-INF/container.xml': CONTAINER, 'OEBPS/book.opf': pkg }
  for (const [p, v] of Object.entries(files)) if (v !== null) every['OEBPS/' + p] = v
  Object.assign(every, root)
  return zipOf(Object.entries(every).filter(([, v]) => v !== null).map(([name, data]) => ({ name, data, store: name === 'mimetype', ...zip[name] })))
}

/**
 * An EPUB that says itself which words are spoken when. chapters: [[sentence, ...], ...]; secs(chapter, sentence, text): how long one
 * takes; par(chapter, sentence, t0, t1): [begin, end] as its timing file writes them; files: one sound file to a chapter, or
 * one for all; tag: the element that is named. -> { bytes, lens: seconds of each chapter, at: [[t0, t1], ...] of each chapter }
 */
export function spokenEpub ({ chapters, secs = (_, __, text) => text.length / 13.9, par = (c, s, a, b) => [a.toFixed(3) + 's', b.toFixed(3) + 's'], one = false, tag = 'span', sound = c => `audio/${c}.mp3`, smil = null, meta = '<dc:title>The Salt Gate</dc:title><dc:language>en</dc:language>' }) {
  const root = {}; const lens = []; const at = []; let before = 0
  const items = []
  chapters.forEach((list, c) => {
    let t = one ? before : 0; const begin = t; const mine = []
    const pars = list.map((text, s) => { const a = t; t += secs(c, s, text); mine.push([a - begin, t - begin]); const [x, y] = par(c, s, a, t); return `<par id="p${s}"><text src="c${c}.xhtml#s${s}"/><audio src="${sound(one ? 0 : c)}" clipBegin="${x}" clipEnd="${y}"/></par>` })
    before = t; lens.push(t - begin); at.push(mine)
    root[`OEBPS/c${c}.xhtml`] = page(`<h1>Chapter ${c + 1}</h1>` + list.map((text, s) => tag === 'p' ? `<p id="s${s}">${text}</p>` : `<p><${tag} id="s${s}">${text}</${tag}></p>`).join('\n'))
    root[`OEBPS/c${c}.smil`] = smil?.(c, pars) ?? `<?xml version="1.0"?><smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><seq>${pars.join('')}</seq></body></smil>`
    items.push(`<item id="c${c}" href="c${c}.xhtml" media-type="application/xhtml+xml" media-overlay="o${c}"/><item id="o${c}" href="c${c}.smil" media-type="application/smil+xml"/>`)
  })
  root['OEBPS/nav.xhtml'] = page(`<nav epub:type="toc"><ol>${chapters.map((_, c) => `<li><a href="c${c}.xhtml">Chapter ${c + 1}</a></li>`).join('')}</ol></nav>`)
  items.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>')
  return { bytes: epubOf({ meta, files: {}, items: items.join(''), spine: chapters.map((_, c) => 'c' + c), root }), lens, at }
}
