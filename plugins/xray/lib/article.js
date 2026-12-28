'use strict'
// A Wikipedia article as plain text (prop=extracts, "== Heading ==" lines) -> its lead, the sections worth reading,
// and who plays whom from its cast list. Pure. What tells the story is marked, never left to look harmless.

const { norm } = require('./match.js')

const LIMITS = { article: 40000, sections: 14, heading: 80, para: 1900, lead: 600, cast: 60 }

const REAL = /\bhistoric|accura|\btrue\b|\breal\b|\bbasis\b|\bbackground\b|inspir/i
const MADE = /production|release|broadcast|publication/i // how it was made is no real story behind it
const TELLS = /plot|synops|premise|episode|ending|summary|\bstory|character|theme|analys|interpret|season|series overview|finale|twist|sequel|continu|spoiler|death/i
const JUNK = /^(references?|external links|see also|notes?|footnotes?|citations?|sources?|bibliography|further reading|works cited|explanatory notes|gallery|home media notes)\b/i
const CAST = /^((voice|main|principal|starring|primary) )?cast( and characters| list| members)?$|^characters( and cast)?$|^cast and crew$|^voices$/i
const KNOWN = /^(production|filming|development|writing|music|soundtrack|release|reception|legacy)\b/i

const tidy = s => s.replace(/\{\\displaystyle[^\n]*\}/g, '').replace(/\(\s*[;,]?\s*\)/g, '').replace(/[ \t\u00a0\u200b]+/g, ' ').replace(/ ([,.;:)])/g, '$1').trim()

const SHORT = /(?:^|[\s("'“])(?:\p{Lu}|Dr|Mr|Mrs|Ms|St|Sgt|Lt|Capt|Cpt|Jr|Sr|Prof|Col|Gen|Maj|Rev|Det|Cpl|Pvt|Sen|Gov|Insp|Cmdr|No|vs|ca|approx|vol|U\.S|U\.K|a\.m|p\.m)\.$/u
/** Where sentences end in s: indexes just past the full stop (and its closing quote). */
function ends (s) {
  const out = []
  for (const m of s.matchAll(/[.!?]["”’')\]]*(?=\s|$)/gu)) {
    const at = m.index + m[0].length
    if (s[m.index] === '.' && SHORT.test(s.slice(0, m.index + 1))) continue
    if (at < s.length && !/^\s+["“‘'([]?[\p{Lu}\p{N}]/u.test(s.slice(at))) continue
    out.push(at)
  }
  return out
}
/** The text up to max characters, ending with a sentence (or, when the first is longer, at a word with …). */
function cut (s, max) {
  if (s.length <= max) return s
  const at = ends(s).filter(e => e <= max).pop()
  if (at) return s.slice(0, at)
  const w = s.lastIndexOf(' ', max - 1)
  return s.slice(0, w > 0 ? w : max - 1).replace(/[\s,;:(]+$/, '').toWellFormed() + '…'
}
const sentences = (s, n) => { const e = ends(s); return e.length > n ? s.slice(0, e[n - 1]) : s }
/** A long paragraph in pieces a screen takes, each ending with a sentence where there is one. */
function pieces (s, max = LIMITS.para) {
  const out = []
  let rest = s
  while (rest.length > max) {
    const e = ends(rest).filter(x => x <= max).pop() || rest.lastIndexOf(' ', max) || max
    const at = e > 0 ? e : max
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  if (rest) out.push(rest)
  return out
}

/** "Ada Example as Tom Taylor: ..." -> { name, as }, or null when the line is prose. */
function castLine (line) {
  const m = /^(.{2,60}?),? as (?:the voice of )?(.+)$/.exec(tidy(line).replace(/^[•*–-]\s*/, ''))
  if (!m) return null
  const name = m[1].replace(/\s*\([^)]*\)$/, '').trim()
  const words = name.split(' ')
  if (words.length > 5 || !words.every(w => /^["“'‘]?\p{Lu}/u.test(w) || /^(de|del|della|der|den|di|da|dos|du|el|al|la|le|van|von|bin|ibn|ter|y|af|of|the)$/.test(w))) return null
  // the character ends where the description begins
  let end = m[2].search(/[,;:([\n]| [–—-] | who | whose | and as /)
  if (end < 0) end = m[2].length
  let as = m[2].slice(0, end)
  const stop = ends(as + ' ')[0]
  if (stop) as = as.slice(0, stop).replace(/[.!?]+$/, '')
  as = as.replace(/\.$/, x => SHORT.test(as) ? x : '').replace(/^["“']+|["”']+$/g, '').trim()
  if (!as || as.length > 60 || as.split(' ').length > 8) return null
  return { name, as: /^(himself|herself|themselves|themself|self)$/i.test(as) ? 'themselves' : as }
}

/**
 * text: the article. -> { lead, sections: [{ title, kind: 'real' | 'read' | 'tells', paras: [text] }], cast: [{ name, as }] }
 * A paragraph that starts with "## " is a heading inside the section.
 */
function parseArticle (text) {
  const parts = [{ level: 1, title: '', lines: [] }]
  for (const raw of String(text || '').slice(0, 1e6).split('\n')) {
    const m = /^(={2,6})\s*(.+?)\s*\1\s*$/.exec(raw)
    if (m) parts.push({ level: m[1].length, title: tidy(m[2]).slice(0, LIMITS.heading), lines: [] })
    else { const l = tidy(raw); if (/\p{L}/u.test(l)) parts[parts.length - 1].lines.push(l) }
  }
  const lead = cut(parts[0].lines[0] || '', LIMITS.lead)
  // with everything under it, each under a small heading of its own
  const whole = n => {
    const out = [...parts[n].lines]
    for (let k = n + 1; k < parts.length && parts[k].level > parts[n].level; k++) if (parts[k].lines.length) out.push('## ' + parts[k].title, ...parts[k].lines)
    return out
  }
  const cast = []
  const found = []
  let above = null // the section of the first level a deeper one is in
  parts.forEach((p, n) => {
    if (!n) return
    if (p.level === 2) above = p
    if (CAST.test(p.title)) {
      for (const l of whole(n)) {
        const c = cast.length < LIMITS.cast && castLine(l)
        if (c && !cast.some(x => norm(x.name) === norm(c.name))) cast.push(c)
      }
      return
    }
    if (JUNK.test(p.title) || JUNK.test(above?.title || '') || CAST.test(above?.title || '')) return
    const tells = TELLS.test(p.title) || (above !== p && TELLS.test(above?.title || ''))
    const real = REAL.test(p.title) && !MADE.test(p.title)
    if (p.level > 2 && !(real && p.level === 3)) return
    const paras = whole(n)
    if (paras.join(' ').length < 80) return
    // "real story" in a heading is no plot; a heading inside the plot stays one
    found.push({ title: p.title, kind: real && !(above !== p && tells) ? 'real' : tells ? 'tells' : 'read', known: KNOWN.test(p.title), paras })
  })
  const of = kind => found.filter(s => s.kind === kind)
  const read = of('read')
  // the usual sections first, others while there is room, all in the article's order
  const chosen = new Set([...read.filter(s => s.known), ...read.filter(s => !s.known)].slice(0, 8))
  const list = [...of('real').slice(0, 4), ...read.filter(s => chosen.has(s)), ...of('tells').slice(0, 3)].slice(0, LIMITS.sections)
  return { lead, sections: shrink(list.map(({ title, kind, paras }) => ({ title, kind, paras: paras.flatMap(p => p.startsWith('## ') ? [p] : pieces(p)) }))), cast }
}

// At most LIMITS.article characters in all: the longest sections give way first, from their end.
function shrink (sections) {
  const size = s => s.paras.reduce((n, p) => n + p.length, 0)
  const sizes = sections.map(size)
  let share = LIMITS.article
  while (sizes.reduce((n, x) => n + Math.min(x, share), 0) > LIMITS.article) share = Math.floor(share * 0.9)
  for (const s of sections) {
    let left = share
    s.paras = s.paras.filter(p => (left -= p.length) >= 0)
    while (s.paras.length && s.paras[s.paras.length - 1].startsWith('## ')) s.paras.pop()
  }
  return sections.filter(s => s.paras.length)
}

/** The first two sentences about a person, without how the name is said: that reads as noise here. */
function aboutPerson (extract) {
  const first = tidy(String(extract || '').split('\n').find(l => /\p{L}/u.test(l)) || '')
    .replace(/\((?:[^()]|\([^()]*\))*?\b(born|née) /, '($1 ')
    .replace(/(?:\p{Lu}\p{L}+(?: \p{Lu}\p{L}+)*: )?(?:\[[^\]]*[ˈˌːəɪʊɛɔæɑʃʒθðŋ][^\]]*\]|\/[^/()]*[ˈˌːəɪʊɛɔæɑʃʒθðŋ][^/()]*\/)[;,]?\s*/gu, '')
  return cut(sentences(tidy(first), 2), 500)
}

module.exports = { parseArticle, castLine, aboutPerson, cut, pieces, sentences, tidy, LIMITS }
