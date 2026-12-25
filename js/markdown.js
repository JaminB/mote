// Mote's documentation (docs/*.md) as a tree of plain nodes. Pure: the docs page (docs/site.js) turns the tree
// into elements with createElement and text nodes only (docsite.js toDom), so nothing in a document is ever
// parsed as HTML.
//
// A small, strict subset of CommonMark plus GitHub's tables and note blocks, chosen so a file reads the same on
// GitHub and on the site: ATX headings (with GitHub's ids), paragraphs, *emphasis*, **strong**, `code`, fenced
// and indented code, [links](target), ![images](images/x.png), ordered, unordered and nested lists,
// blockquotes (`> [!NOTE]` / `> [!WARNING]` make a note), tables and horizontal rules. Anything else (raw
// HTML, setext headings, reference links) is kept as text and reported in `issues`, so the docs test can
// fail a document that would look different here than on GitHub.
//
// Link targets are limited (linkTarget): another doc (`name.md#id`), an anchor on this page (`#id`), one of
// the app's own routes (`../#/…`), a file of the repository (`../PLUGINS.md`), or an https address. Every
// other target (javascript:, data:, http:, a path that climbs out) is shown as its text. Images only from
// docs/ itself (imageTarget).

export const MD_LIMITS = Object.freeze({
  chars: 262144, // a document longer than this is refused whole
  depth: 8, // lists and quotes inside each other, and emphasis inside emphasis
  cols: 16, // table columns
  href: 2048, // characters of one link target
  linkText: 1000 // characters of one link's text: the search for its "]" stops there
})

const PUNCT = /[!-/:-@[-`{-~]/
// Sticky (y) and bounded: tried at one index without copying the rest of the text, so a document full of "[" or
// "<" stays linear (s.slice(k) at every one of them was quadratic).
const LINK_DEST = /\(\s*(<[^<>\n]{0,2048}>|[^\s()<>]{0,2048}(?:\([^\s()<>]{0,2048}\)[^\s()<>]{0,2048})?)(?:\s+"[^"\n]{0,2048}")?\s*\)/y
const AUTOLINK = /<(https:\/\/[^\s<>]{1,2048})>/y
const at = (re, s, k) => { re.lastIndex = k; return re.exec(s) }

// Work done by the scans below, for the tests' proof that hostile input costs work in proportion to its length
// (counts, not time). Never read by the docs page.
export const work = { steps: 0 }
const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/
const ATX = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)$/
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const QUOTE = /^ {0,3}>/
const BULLET = /^( {0,3})([-+*])(?:( {1,4})(.*)|[ \t]*)$/
const ORDERED = /^( {0,3})(\d{1,9})([.)])(?:( {1,4})(.*)|[ \t]*)$/
const HTML = /^ {0,3}<(?:[A-Za-z][\w-]*[\s/>]|[A-Za-z][\w-]*$|\/[A-Za-z]|!--|\?)/
const REFDEF = /^ {0,3}\[[^\]]+\]:\s*\S/
const SETEXT_EQ = /^ {0,3}=+[ \t]*$/
const DELIM_CELL = /^\s*:?-+:?\s*$/
const ALERT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i

const blank = s => /^\s*$/.test(s)
const indentOf = s => s.length - s.trimStart().length

/**
 * src: the Markdown text. -> { nodes, issues: [{ kind, line, text }] }. An empty `issues` means every
 * construct was in the subset. Over MD_LIMITS.chars nothing is parsed: { nodes: [], issues: [size] }.
 */
export function parse (src) {
  const text = String(src ?? '')
  const issues = []
  if (text.length > MD_LIMITS.chars) {
    issues.push({ kind: 'size', line: 0, text: `longer than ${MD_LIMITS.chars} characters` })
    return { nodes: [], issues }
  }
  const lines = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n').map((s, i) => ({ s, n: i + 1 }))
  const nodes = blocks(lines, 0, issues)
  headingIds(nodes)
  return { nodes, issues }
}

/* ------------------------------------------------------------------ blocks */

// What may start a block, so a paragraph (or a lazy line of a list or quote) ends before it.
function startsBlock (s) {
  if (FENCE.test(s) || ATX.test(s) || HR.test(s) || QUOTE.test(s) || HTML.test(s)) return true
  const b = BULLET.exec(s)
  if (b && b[4] != null && !blank(b[4])) return true
  const o = ORDERED.exec(s)
  return !!(o && o[2] === '1' && o[5] != null && !blank(o[5])) // only "1." interrupts a paragraph (CommonMark)
}

function blocks (lines, depth, issues) {
  if (depth > MD_LIMITS.depth) {
    const rest = lines.filter(l => !blank(l.s))
    if (!rest.length) return []
    issues.push({ kind: 'nesting', line: rest[0].n, text: `nested deeper than ${MD_LIMITS.depth}` })
    return [{ t: 'p', kids: [{ t: 'text', v: rest.map(l => l.s.trim()).join(' ') }] }]
  }
  const out = []
  let i = 0
  while (i < lines.length) {
    const { s, n } = lines[i]
    if (blank(s)) { i++; continue }
    let m
    if ((m = FENCE.exec(s))) {
      const [, ind, mark, lang] = m
      const close = new RegExp('^ {0,3}' + (mark[0] === '`' ? '`' : '~') + '{' + mark.length + ',}[ \\t]*$')
      const body = []
      let j = i + 1
      while (j < lines.length && !close.test(lines[j].s)) {
        const l = lines[j].s
        body.push(l.slice(Math.min(ind.length, indentOf(l))))
        j++
      }
      out.push({ t: 'pre', lang: lang.toLowerCase(), text: body.join('\n') })
      i = j + 1
      continue
    }
    if ((m = ATX.exec(s))) {
      const raw = m[2].trim().replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim()
      out.push({ t: 'h', level: m[1].length, kids: inline(raw, 0, issues, n) })
      i++
      continue
    }
    if (HR.test(s)) { out.push({ t: 'hr' }); i++; continue }
    if (indentOf(s) >= 4) {
      const body = []
      let j = i
      while (j < lines.length && (blank(lines[j].s) || indentOf(lines[j].s) >= 4)) body.push(lines[j++].s.slice(4))
      while (body.length && blank(body[body.length - 1])) body.pop()
      out.push({ t: 'pre', lang: '', text: body.join('\n') })
      i = j
      continue
    }
    if (QUOTE.test(s)) { i = quote(lines, i, depth, issues, out); continue }
    if (BULLET.test(s) || ORDERED.test(s)) { i = list(lines, i, depth, issues, out); continue }
    if (s.includes('|') && i + 1 < lines.length && isDelimRow(lines[i + 1].s, s)) { i = table(lines, i, issues, out); continue }
    i = paragraph(lines, i, issues, out)
  }
  return out
}

function paragraph (lines, i, issues, out) {
  const first = lines[i]
  if (HTML.test(first.s)) issues.push({ kind: 'html', line: first.n, text: 'raw HTML is shown as text' })
  if (REFDEF.test(first.s)) issues.push({ kind: 'reference', line: first.n, text: 'reference links are not supported' })
  const body = [first.s]
  let j = i + 1
  while (j < lines.length) {
    const s = lines[j].s
    if (blank(s)) break
    if (SETEXT_EQ.test(s) || /^ {0,3}-+[ \t]*$/.test(s)) {
      issues.push({ kind: 'setext', line: lines[j].n, text: 'underlined headings are not supported: use # headings' })
      if (SETEXT_EQ.test(s)) { j++; continue } // dropped: the text above stays a paragraph
      break // "---": a rule, as it is read here
    }
    if (startsBlock(s)) break
    body.push(s)
    j++
  }
  const text = body.map(s => s.trimStart()).join('\n').trimEnd()
  out.push({ t: 'p', kids: inline(text, 0, issues, first.n) })
  return j
}

function quote (lines, i, depth, issues, out) {
  const inner = []
  let j = i
  while (j < lines.length) {
    const { s, n } = lines[j]
    if (QUOTE.test(s)) { inner.push({ s: s.replace(/^ {0,3}> ?/, ''), n }); j++; continue }
    // a lazy line: plain text right after quoted text continues that paragraph
    if (!blank(s) && inner.length && !blank(inner[inner.length - 1].s) && !startsBlock(s)) { inner.push({ s, n }); j++; continue }
    break
  }
  let note = null
  const head = inner.findIndex(l => !blank(l.s))
  const a = head >= 0 && ALERT.exec(inner[head].s.trim())
  if (a) { note = a[1].toLowerCase(); inner.splice(head, 1) }
  out.push({ t: 'quote', note, kids: blocks(inner, depth + 1, issues) })
  return j
}

function itemStart (s) {
  let m = BULLET.exec(s)
  if (m) {
    const content = m[4] ?? ''
    return { ordered: false, mark: m[2], width: m[1].length + 1 + (m[3] ? m[3].length : 1), content }
  }
  m = ORDERED.exec(s)
  if (!m) return null
  return { ordered: true, mark: m[3], start: +m[2], width: m[1].length + m[2].length + 1 + (m[4] ? m[4].length : 1), content: m[5] ?? '' }
}
const sameList = (a, b) => !!b && a.ordered === b.ordered && a.mark === b.mark

function list (lines, i, depth, issues, out) {
  const first = itemStart(lines[i].s)
  const node = { t: first.ordered ? 'ol' : 'ul', start: first.ordered ? first.start : null, tight: true, items: [] }
  let j = i
  while (j < lines.length) {
    const st = itemStart(lines[j].s)
    if (!sameList(first, st) || HR.test(lines[j].s)) break
    const body = [{ s: st.content, n: lines[j].n }]
    j++
    while (j < lines.length) {
      const { s, n } = lines[j]
      if (blank(s)) { body.push({ s: '', n }); j++; continue }
      if (indentOf(s) >= st.width) { body.push({ s: s.slice(st.width), n }); j++; continue }
      const last = body[body.length - 1]
      if (!blank(last.s) && !startsBlock(s) && !itemStart(s)) { body.push({ s: s.trimStart(), n }); j++; continue } // lazy
      break
    }
    // blank lines at the end belong between items: they make the list loose when another item follows
    let trailing = 0
    while (body.length > 1 && blank(body[body.length - 1].s)) { body.pop(); trailing++ }
    if (trailing && j < lines.length && sameList(first, itemStart(lines[j].s))) node.tight = false
    if (looseInside(body)) node.tight = false
    node.items.push({ kids: blocks(body, depth + 1, issues) })
  }
  out.push(node)
  return j
}

// A blank line between two of an item's own blocks (not inside a nested list or a code block) makes the list loose.
function looseInside (body) {
  let fence = false
  for (let k = 1; k < body.length - 1; k++) {
    if (FENCE.test(body[k].s)) fence = !fence
    if (fence || !blank(body[k].s)) continue
    const next = body.slice(k + 1).find(l => !blank(l.s))
    if (next && indentOf(next.s) === 0 && !blank(body[k - 1].s)) return true
  }
  return false
}

/* ------------------------------------------------------------------ tables */

// Cells of a table row: split on | outside code spans, \| kept as a bar.
export function splitRow (s) {
  let t = s.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  const cells = []
  let cur = ''
  let tick = 0
  for (let k = 0; k < t.length; k++) {
    const c = t[k]
    if (c === '\\' && t[k + 1] === '|') { cur += '|'; k++; continue }
    if (c === '`') {
      let r = 1
      while (t[k + r] === '`') r++
      tick = tick === r ? 0 : tick || r
      cur += t.slice(k, k + r)
      k += r - 1
      continue
    }
    if (c === '|' && !tick) { cells.push(cur.trim()); cur = ''; continue }
    cur += c
  }
  cells.push(cur.trim())
  return cells
}

function isDelimRow (s, head) {
  if (!s.includes('-')) return false
  const cells = splitRow(s)
  return cells.every(c => DELIM_CELL.test(c)) && cells.length === splitRow(head).length
}

function table (lines, i, issues, out) {
  const n = lines[i].n
  let head = splitRow(lines[i].s)
  let align = splitRow(lines[i + 1].s).map(c => {
    const t = c.trim()
    return t.startsWith(':') && t.endsWith(':') ? 'center' : t.endsWith(':') ? 'right' : t.startsWith(':') ? 'left' : null
  })
  if (head.length > MD_LIMITS.cols) {
    issues.push({ kind: 'table', line: n, text: `more than ${MD_LIMITS.cols} columns` })
    head = head.slice(0, MD_LIMITS.cols)
    align = align.slice(0, MD_LIMITS.cols)
  }
  const cols = head.length
  const cell = (raw, line) => inline(raw ?? '', 0, issues, line)
  const node = { t: 'table', align, head: head.map(c => cell(c, n)), rows: [] }
  let j = i + 2
  while (j < lines.length && !blank(lines[j].s) && !startsBlock(lines[j].s)) {
    const cells = splitRow(lines[j].s)
    node.rows.push(Array.from({ length: cols }, (_, k) => cell(cells[k], lines[j].n)))
    j++
  }
  out.push(node)
  return j
}

/* ------------------------------------------------------------------ inline */

const ws = c => c === undefined || /\s/.test(c)
const alnum = c => c !== undefined && /[\p{L}\p{N}]/u.test(c)

// A search that found no closer from k finds none from any later place either, so it is not run again: every
// scan below stays linear in the text (memo: per inline() call).
const failedFrom = (memo, key, k) => memo.has(key) && k >= memo.get(key)
const failed = (memo, key, k) => { if (!failedFrom(memo, key, k)) memo.set(key, k); return -1 }

// The end of a code span that opens with `run` backticks at k, or -1.
function codeEnd (s, k, run, memo = new Map()) {
  const key = '`' + run
  if (failedFrom(memo, key, k)) return -1
  for (let j = k + run; j < s.length; j++) {
    work.steps++
    if (s[j] !== '`') continue
    let r = 1
    while (s[j + r] === '`') r++
    if (r === run) return j
    j += r - 1
  }
  return failed(memo, key, k)
}

// Every "[" of s with the index of its "]" (escapes and code spans skipped), in one pass: a search per "[" was
// quadratic in a text of brackets. -> Map from the index of "[" to that of its "]"; an unmatched one is absent.
function brackets (s, memo) {
  const close = new Map()
  const open = []
  for (let j = 0; j < s.length; j++) {
    work.steps++
    const c = s[j]
    if (c === '\\') { j++; continue }
    if (c === '`') {
      let r = 1
      while (s[j + r] === '`') r++
      const e = codeEnd(s, j, r, memo)
      j = e < 0 ? j + r - 1 : e + r - 1
      continue
    }
    if (c === '[') open.push(j)
    else if (c === ']' && open.length) close.set(open.pop(), j)
  }
  return close
}

// The next index of a character at or after k, or s.length. Each asker (key) asks with k never decreasing, so the
// asks of one inline() call cost one pass over s per key.
function nextOf (s) {
  const seen = new Map()
  return (key, k) => {
    let j = seen.get(key)
    if (j === undefined || j < k) {
      j = s.indexOf(key[0], k)
      if (j < 0) j = s.length
      work.steps += 1
      seen.set(key, j)
    }
    return j
  }
}

// [text][label] at k: a reference link, which the subset does not read (only reported).
function refLinkAt (s, k, next) {
  // a only grows with k, so each key below is asked with a growing index
  const a = next(']1', k + 1)
  if (a === k + 1 || a >= s.length || s[a + 1] !== '[' || next('\n1', k) < a) return false
  const b = next(']2', a + 2)
  return b < s.length && next('\n2', a) > b
}

// [text](dest "title") starting at k (s[k] === '['): { text, dest, end } or null. pairs: brackets(s).
function linkAt (s, k, pairs) {
  const j = pairs.get(k)
  if (j === undefined || j - k > MD_LIMITS.linkText || s[j + 1] !== '(') return null
  const m = at(LINK_DEST, s, j + 1)
  if (!m) return null
  const dest = m[1].startsWith('<') ? m[1].slice(1, -1) : m[1]
  return { text: s.slice(k + 1, j), dest, end: j + 1 + m[0].length }
}

// The closing run for an emphasis opened at k with `n` of `ch`, or -1. Code spans are skipped.
function emphasisEnd (s, k, ch, n, memo) {
  const key = ch + n
  if (failedFrom(memo, key, k)) return -1
  for (let j = k + n; j < s.length; j++) {
    work.steps++
    const c = s[j]
    if (c === '\\') { j++; continue }
    if (c === '`') {
      let r = 1
      while (s[j + r] === '`') r++
      const e = codeEnd(s, j, r, memo)
      j = e < 0 ? j + r - 1 : e + r - 1
      continue
    }
    if (c !== ch) continue
    let r = 1
    while (s[j + r] === ch) r++
    if (r === n && j > k + n && !ws(s[j - 1]) && (ch !== '_' || !alnum(s[j + n]))) return j
    j += r - 1
  }
  return failed(memo, key, k)
}

/**
 * Inline content of one block. noLinks: inside a link's text (no link in a link). line: for issues.
 * -> [{ t: 'text', v } | { t: 'em'|'strong', kids } | { t: 'code', v } | { t: 'a', target, kids } |
 *     { t: 'img', target, alt } | { t: 'br' }]
 */
export function inline (s, depth = 0, issues = [], line = 0, noLinks = false) {
  const out = []
  let buf = ''
  const memo = new Map()
  let pairs = null // brackets(s), made at the first "["
  const next = nextOf(s)
  const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = '' } }
  if (depth > MD_LIMITS.depth) {
    issues.push({ kind: 'nesting', line, text: `emphasis nested deeper than ${MD_LIMITS.depth}` })
    return [{ t: 'text', v: s }]
  }
  for (let k = 0; k < s.length;) {
    work.steps++
    const c = s[k]
    if (c === '\\' && s[k + 1] === '\n') { buf = buf.trimEnd(); flush(); out.push({ t: 'br' }); k += 2; continue }
    if (c === '\\' && PUNCT.test(s[k + 1] ?? '')) { buf += s[k + 1]; k += 2; continue }
    if (c === '\n') {
      // the spaces before it were added to buf as they came: read them in s, not by searching the growing buf
      let sp = 0
      while (sp < buf.length && s[k - 1 - sp] === ' ') sp++
      if (sp) buf = buf.slice(0, buf.length - sp)
      if (sp >= 2) { flush(); out.push({ t: 'br' }) } else buf += ' '
      k++
      continue
    }
    if (c === '`') {
      let r = 1
      while (s[k + r] === '`') r++
      const e = codeEnd(s, k, r, memo)
      if (e < 0) { buf += s.slice(k, k + r); k += r; continue }
      let v = s.slice(k + r, e).replace(/\n/g, ' ')
      if (v.length > 2 && v.startsWith(' ') && v.endsWith(' ') && v.trim()) v = v.slice(1, -1)
      flush()
      out.push({ t: 'code', v })
      k = e + r
      continue
    }
    if (c === '!' && s[k + 1] === '[' && !noLinks) {
      const l = linkAt(s, k + 1, pairs ??= brackets(s, memo))
      if (l) {
        flush()
        const alt = plainText(inline(l.text, depth + 1, issues, line, true))
        const target = imageTarget(l.dest)
        if (target) out.push({ t: 'img', target, alt })
        else {
          issues.push({ kind: 'image', line, text: `image not inside docs/: ${l.dest.slice(0, 80)}` })
          out.push({ t: 'text', v: alt })
        }
        k = l.end
        continue
      }
    }
    if (c === '[' && !noLinks) {
      const l = linkAt(s, k, pairs ??= brackets(s, memo))
      if (l) {
        flush()
        const kids = inline(l.text, depth + 1, issues, line, true)
        const target = linkTarget(l.dest)
        if (target) out.push({ t: 'a', target, kids })
        else {
          issues.push({ kind: 'link', line, text: `link target not allowed: ${l.dest.slice(0, 80)}` })
          out.push(...kids)
        }
        k = l.end
        continue
      }
      if (refLinkAt(s, k, next)) issues.push({ kind: 'reference', line, text: 'reference links are not supported' })
    }
    if (c === '<' && !noLinks) {
      const m = at(AUTOLINK, s, k)
      const target = m && linkTarget(m[1])
      if (target) { flush(); out.push({ t: 'a', target, kids: [{ t: 'text', v: m[1] }] }); k += m[0].length; continue }
    }
    if (c === '*' || c === '_') {
      let n = 1
      while (s[k + n] === c) n++
      const opens = n <= 3 && !ws(s[k + n]) && (c !== '_' || !alnum(s[k - 1]))
      const e = opens ? emphasisEnd(s, k, c, n, memo) : -1
      if (e >= 0) {
        flush()
        const kids = inline(s.slice(k + n, e), depth + 1, issues, line, noLinks)
        out.push(n === 1 ? { t: 'em', kids } : n === 2 ? { t: 'strong', kids } : { t: 'strong', kids: [{ t: 'em', kids }] })
        k = e + n
        continue
      }
      buf += s.slice(k, k + n)
      k += n
      continue
    }
    buf += c
    k++
  }
  flush()
  return out
}

/* ------------------------------------------------------------------ targets */

const ANCHOR = '[\\p{Ll}\\p{Lo}\\p{N}_-]+'
const DOC_LINK = new RegExp(`^(?:\\./)?([a-z0-9][a-z0-9-]*|README)\\.md(?:#(${ANCHOR}))?$`, 'u')
const ANCHOR_LINK = new RegExp(`^#(${ANCHOR})$`, 'u')
const REPO_LINK = /^\.\.\/((?:[A-Za-z0-9_-][\w.-]*\/)*[A-Za-z0-9_-][\w.-]*)(#[a-z0-9-]+)?$/
const APP_LINK = /^\.\.\/(#\/[\w/?=&.%-]*)?$/

/**
 * Where a link in a document may go, or null (it is then shown as text).
 * -> { kind: 'doc', page, anchor } another document (page: its file name without .md; README the index)
 *    { kind: 'anchor', anchor }    a heading on this page
 *    { kind: 'app', route }        the app beside the docs (route: '#/…')
 *    { kind: 'repo', path, anchor } a file of the repository, outside docs/
 *    { kind: 'ext', url }          an https address
 */
export function linkTarget (raw) {
  const d = String(raw ?? '').trim()
  if (!d || d.length > MD_LIMITS.href || /[\s\\<>"'`\p{Cc}]/u.test(d)) return null
  let m
  if ((m = ANCHOR_LINK.exec(d))) return { kind: 'anchor', anchor: m[1] }
  if ((m = DOC_LINK.exec(d))) return { kind: 'doc', page: m[1], anchor: m[2] || null }
  if ((m = APP_LINK.exec(d))) return { kind: 'app', route: m[1] || '#/' }
  if ((m = REPO_LINK.exec(d))) return { kind: 'repo', path: m[1], anchor: m[2] ? m[2].slice(1) : null }
  if (/^https:\/\//i.test(d)) {
    let u
    try { u = new URL(d) } catch { return null }
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return null
    return { kind: 'ext', url: u.href }
  }
  return null
}

/** An image's address, only a file inside docs/ (images/…): { src } or null. */
export function imageTarget (raw) {
  const m = /^(?:\.\/)?((?:images\/)?[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*\.(?:png|jpe?g|webp|svg))$/i.exec(String(raw ?? '').trim())
  return m ? { src: m[1] } : null
}

/* ------------------------------------------------------------------ text, ids, outline */

/** The text of inline nodes (or blocks), without any markup. */
export function plainText (nodes) {
  let s = ''
  for (const x of nodes || []) {
    if (x.t === 'text' || x.t === 'code') s += x.v
    else if (x.t === 'br') s += ' '
    else if (x.t === 'img') s += x.alt
    else if (x.t === 'pre') s += x.text + ' '
    else if (x.t === 'table') s += [x.head, ...x.rows].map(r => r.map(plainText).join(' ')).join(' ') + ' '
    else if (x.items) s += x.items.map(it => plainText(it.kids)).join(' ') + ' '
    else if (x.kids) s += plainText(x.kids) + (x.t === 'p' || x.t === 'h' || x.t === 'quote' ? ' ' : '')
  }
  return s
}

/** A heading's id as GitHub makes it: lower case, punctuation dropped, spaces as hyphens. */
export function slug (text) {
  return String(text ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
}

// Every heading of the document, depth first, gets its id; a repeated one gets -1, -2 (as on GitHub).
function headingIds (nodes) {
  const seen = new Map()
  const walk = list => {
    for (const x of list) {
      if (x.t === 'h') {
        const base = slug(plainText(x.kids)) || 'section'
        const n = seen.get(base) || 0
        seen.set(base, n + 1)
        x.id = n ? `${base}-${n}` : base
      } else if (x.kids && (x.t === 'quote')) walk(x.kids)
      else if (x.items) for (const it of x.items) walk(it.kids)
    }
  }
  walk(nodes)
}

/** The ids of every heading in a parsed document. */
export function headingIdsOf (nodes) {
  const out = []
  const walk = list => {
    for (const x of list) {
      if (x.t === 'h') out.push(x.id)
      else if (x.t === 'quote') walk(x.kids)
      else if (x.items) for (const it of x.items) walk(it.kids)
    }
  }
  walk(nodes)
  return out
}

/** The document's title: its first level-1 heading, or ''. */
export function titleOf (nodes) {
  const h = (nodes || []).find(x => x.t === 'h' && x.level === 1)
  return h ? plainText(h.kids).trim() : ''
}

/** "On this page": the top-level headings of levels 2 and 3. -> [{ level, id, text }] */
export function outline (nodes) {
  return (nodes || []).filter(x => x.t === 'h' && (x.level === 2 || x.level === 3)).map(x => ({ level: x.level, id: x.id, text: plainText(x.kids).trim() }))
}
