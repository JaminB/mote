// A note's mark and what the note says. A book says it is one (EPUB 3's `noteref` and `footnote`) or writes it the older
// way: a raised or bracketed number, or a sign such as an asterisk, that leads to a short block of its own. The note comes
// out as plain paragraphs, to be drawn by the reader in its own card. Works on bookclean.js' clean tree. Pure.

/** The most of a note that the card holds; the rest is read in the book. */
export const NOTE_MAX = 10_000
/** A block that nobody called a note and that is longer than this is taken for a part of the book: the link is a jump. */
const PLAIN_MAX = 4000

const BLOCK = new Set('address article aside blockquote caption dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section table tbody tfoot thead tr ul'.split(' '))
const HOLDS = new Set('p li div aside dd section blockquote tr article footer'.split(' '))
const SIGN = /^(?:[*†‡§¶#]{1,3})$/
const BRACKETED = /^(?:[[(]\s*(?:\d{1,4}|[ivxl]{1,6}|[a-z]|[*†‡§])\s*[\])]|\d{1,4}\))$/
const BARE = /^(?:\d{1,4}|[ivxl]{1,6}|[a-z])$/
const NOTE_ID = /^b-(?:fn|ftn|foot|footnote|note|endnote|en|nt|n)[-_.]?\d/i
const NOTE_CLASS = /(?:^|\s)b-(?:foot|end)?note(?:-?ref)?s?(?:\s|$)/i
const BACK_ID = /^b-.*(?:ref|back|return|source)/i

const typed = (n, want) => (n.attrs?.['data-type'] ?? '').split(' ').some(t => want.test(t))
const isRef = n => typed(n, /^noteref$/i)
const isBack = n => typed(n, /^(?:backlink|referrer)$/i)
const isNote = n => typed(n, /^(?:footnote|endnote|rearnote|note)$/i)
const textOf = n => n.text != null ? n.text : (n.children ?? []).map(textOf).join('')
const marker = s => s.replace(/\s+/g, ' ').trim()
const hidden = n => n.style?.display === 'none' || n.style?.visibility === 'hidden'

/** The first element that fits, with those around it: [root, …, el], or null. */
function path (roots, fits) {
  const walk = (n, trail) => {
    if (n.text != null) return null
    const here = [...trail, n]
    if (fits(n)) return here
    for (const c of n.children ?? []) { const got = walk(c, here); if (got) return got }
    return null
  }
  for (const r of roots) { const got = walk(r, []); if (got) return got }
  return null
}

/** The link of the open piece that leads to `to`, with those around it. */
export const findLink = (tree, to) => path([tree], n => n.attrs?.['data-to'] === to)

/** A link inside a note that leads back to its mark: its words are no part of the note. */
const leadsBack = n => n.attrs?.['data-to'] != null && (isBack(n) || (() => { const m = marker(textOf(n)).replace(/\.$/, ''); return SIGN.test(m) || BRACKETED.test(m) || BARE.test(m) || /^[↩↵⤴^]︎?$/.test(m) })())

function paragraphs (block) {
  const out = ['']
  const brk = () => { if (out.at(-1).trim()) out.push('') }
  const walk = n => {
    if (n.text != null) { out[out.length - 1] += n.text; return }
    if (hidden(n) || leadsBack(n)) return
    const own = BLOCK.has(n.tag)
    if (own || n.tag === 'br') brk()
    if (n.tag === 'td' || n.tag === 'th') out[out.length - 1] += ' '
    for (const c of n.children ?? []) walk(c)
    if (own) brk()
  }
  for (const c of block.children) walk(c)
  return out.map(p => p.replace(/\s+/g, ' ').replace(/^[\s.:\])]+/, '').trim()).filter(Boolean)
}

/**
 * link: findLink's answer; trees: the pieces of the item the link leads to; id: the book's own id there.
 * -> { label: 'note 1', parts: [paragraph, …], cut } when it is a note, else null (a link is then a jump).
 */
export function noteOf ({ link, trees, id }) {
  const a = link?.at(-1)
  if (!a || !id || isBack(a)) return null
  const to = path(trees, n => n.attrs?.id === 'b-' + id)
  if (!to) return null
  const target = to.at(-1)
  const says = isRef(a) || to.some(isNote)
  const m = marker(textOf(a))
  if (!says) {
    // a link that stands in a note, or leads to a mark, is the way back
    if (link.some(isNote) || BACK_ID.test(target.attrs.id) || to.some(n => n.tag === 'sup')) return null
    const raised = link.some(n => n.tag === 'sup') || !!path([a], n => n.tag === 'sup')
    const like = NOTE_ID.test(target.attrs.id) || NOTE_CLASS.test(a.attrs.class ?? '')
    if (!(SIGN.test(m) || BRACKETED.test(m) || (BARE.test(m) && (raised || like)))) return null
  }
  if (/^h[1-6]$/.test(target.tag)) return null
  // the block that is the note: the element named, or the nearest block around it that says something
  let i = to.findLastIndex(isNote)
  let block = i > 0 ? to[i] : null
  let parts = block ? paragraphs(block) : []
  if (!parts.length) {
    for (i = to.length - 1; i > 0 && !parts.length; i--) {
      if (to[i].tag === 'dt') {
        const kids = to[i - 1].children
        block = kids.slice(kids.indexOf(to[i]) + 1).find(c => c.tag === 'dd') ?? null
      } else block = HOLDS.has(to[i].tag) ? to[i] : null
      if (block) parts = paragraphs(block)
    }
  }
  if (!parts.length) return null
  const long = parts.reduce((n, p) => n + p.length, 0)
  if (!says && long > PLAIN_MAX) return null
  let room = NOTE_MAX
  const kept = []
  for (const p of parts) {
    if (room <= 0) break
    kept.push(p.length <= room ? p : p.slice(0, room).replace(/\s+\S*$/, '') + ' …')
    room -= p.length
  }
  const name = m.replace(/^[[(]\s*|\s*[\])]$/g, '')
  return { label: BARE.test(name) || SIGN.test(name) ? 'note ' + name : 'note', parts: kept, cut: long > NOTE_MAX }
}

export const NOTE_TEXT = { go: 'go to the notes', more: 'The rest of this note is in the book.' }
