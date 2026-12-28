'use strict'
// A Wikipedia article as plain text (prop=extracts, "== Heading ==" lines) -> its lead, the sections worth reading,
// and who plays whom from its cast list. Pure. What tells the story is marked, never left to look harmless.

const { norm } = require('./match.js')

const LIMITS = { article: 40000, sections: 14, heading: 80, para: 1900, lead: 600, cast: 60 }

const REAL = /\bhistoric|accura|\btrue\b|\breal\b|\bbasis\b|\bbackground\b|inspir/i
const MADE = /production|release|broadcast|publication/i // how it was made is no real story behind it
const TELLS = /plot|synops|premise|episode|ending|summary|\bstory|character|theme|analys|interpret|season|series overview|finale|twist|sequel|continu|spoiler|death|deleted|scene|symbol|motif|climax|epilogue|reveal|\bfate\b|murder/i
const FACT = /\btrue[ -](story|stories|events?)\b|\breal[ -](life|story|stories|events?|people)\b|\bhistorical (accuracy|basis|background|context|events?)\b/gi // names no story of the film's
const JUNK = /^(references?|external links|see also|notes?|footnotes?|citations?|sources?|bibliography|further reading|works cited|explanatory notes|gallery|home media notes)\b/i
const CAST = /^((voice|main|principal|starring|primary) )?cast( and characters| list| members)?$|^characters( and cast)?$|^cast and crew$|^voices$/i
const KNOWN = /^(production|filming|development|writing|music|soundtrack|release|reception|legacy)\b/i

// These run on whatever a site sends, so none may take longer than its text is long: spaces are made one first, runs
// are bounded, and a line has at most LINE characters.
const LINE = 20000
const noMath = s => { const [a, b] = [s.indexOf('{\\displaystyle'), s.lastIndexOf('}')]; return a >= 0 && b > a ? s.slice(0, a) + s.slice(b + 1) : s }
const tidy = s => noMath(s).replace(/[\s\u200b]+/g, ' ').replace(/\( ?[;,]? ?\)/g, '').replace(/ {2,}/g, ' ').replace(/ ([,.;:)])/g, '$1').trim()

const SHORT = /(?:^|[\s("'“])(?:\p{Lu}|Dr|Mr|Mrs|Ms|St|Sgt|Lt|Capt|Cpt|Jr|Sr|Prof|Col|Gen|Maj|Rev|Det|Cpl|Pvt|Sen|Gov|Insp|Cmdr|No|vs|ca|approx|vol|U\.S|U\.K|a\.m|p\.m)\.$/u
/** Where sentences end in s: indexes just past the full stop (and its closing quote). */
function ends (s) {
  const out = []
  for (const m of s.matchAll(/[.!?]["”’')\]]*(?=\s|$)/gu)) {
    const at = m.index + m[0].length
    if (s[m.index] === '.' && SHORT.test(s.slice(Math.max(0, m.index - 12), m.index + 1))) continue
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
  let as = m[2].slice(0, Math.min(end, 200))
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
    const line = raw.trim().slice(0, LINE).toWellFormed()
    const h = headingOf(line)
    if (h) parts.push({ level: h.level, title: tidy(h.title).slice(0, LIMITS.heading), lines: [] })
    else { const l = tidy(line); if (/\p{L}/u.test(l)) parts[parts.length - 1].lines.push(l) }
  }
  const lead = cut(parts[0].lines[0] || '', LIMITS.lead)
  // with everything under it, each under a small heading of its own; from a section that is shown at once, what tells
  // the story is left out with all that is under it, and gets a place of its own
  const whole = (n, open = false) => {
    const out = [...parts[n].lines]
    let skip = 0
    for (let k = n + 1; k < parts.length && parts[k].level > parts[n].level; k++) {
      if (skip && parts[k].level > skip) continue
      skip = open && (tellsStory(parts[k].title) || CAST.test(parts[k].title)) ? parts[k].level : 0
      if (!skip && parts[k].lines.length) out.push('## ' + parts[k].title, ...parts[k].lines)
    }
    return out
  }
  const cast = []
  const found = []
  let above = null // the section of the first level a deeper one is in
  let told = 0 // the level of the story section this one is in
  const titles = new Set()
  parts.forEach((p, n) => {
    if (!n) return
    if (p.level === 2) above = p
    const inside = told && p.level > told
    if (!inside) told = 0
    if (CAST.test(p.title)) {
      for (const l of whole(n)) {
        const c = cast.length < LIMITS.cast && castLine(l)
        if (c && !cast.some(x => norm(x.name) === norm(c.name))) cast.push(c)
      }
      return
    }
    if (JUNK.test(p.title) || JUNK.test(above?.title || '') || CAST.test(above?.title || '')) return
    if (inside) return // told with the section it is in
    const tells = tellsStory(p.title)
    if (tells) told = p.level
    const real = !tells && REAL.test(p.title) && !MADE.test(p.title)
    if (p.level > 2 && !tells && !(real && p.level === 3)) return
    const paras = whole(n, !tells)
    if (paras.join(' ').length < 80) return
    // a section is found again by its name, so no two have the same
    let title = p.title
    for (let k = 2; titles.has(title); k++) title = `${p.title.slice(0, LIMITS.heading - 6)} (${k})`
    titles.add(title)
    found.push({ title, kind: tells ? 'tells' : real ? 'real' : 'read', known: KNOWN.test(p.title), paras })
  })
  const of = kind => found.filter(s => s.kind === kind)
  const read = of('read')
  // the usual sections first, others while there is room, all in the article's order
  const chosen = new Set([...read.filter(s => s.known), ...read.filter(s => !s.known)].slice(0, 8))
  const list = [...of('real').slice(0, 4), ...read.filter(s => chosen.has(s)), ...of('tells').slice(0, 4)].slice(0, LIMITS.sections)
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

/** Does a heading announce the story? In doubt it does: that costs a press, the other mistake an ending. */
const tellsStory = title => TELLS.test(title.replace(FACT, ' '))
/** "== Heading ==" -> { level, title }, or null. */
function headingOf (line) {
  if (!line.startsWith('==') || !line.endsWith('==') || line.length > 400) return null
  let level = 2
  while (level < 6 && line[level] === '=' && line[line.length - 1 - level] === '=') level++
  const title = line.slice(level, -level).trim()
  return title && line.length > 2 * level ? { level, title } : null
}

/** The first two sentences about a person, without how the name is said: that reads as noise here. */
function aboutPerson (extract) {
  const first = tidy(String(extract || '').split('\n').find(l => /\p{L}/u.test(l)) || '').slice(0, 3000).toWellFormed()
    .replace(/\((?:[^()]|\([^()]*\))*?\b(born|née) /, '($1 ')
    .replace(/(?:\p{Lu}\p{L}+(?: \p{Lu}\p{L}+)*: )?(?:\[[^\][]{0,120}[ˈˌːəɪʊɛɔæɑʃʒθðŋ][^\][]{0,120}\]|\/[^/()]{0,120}[ˈˌːəɪʊɛɔæɑʃʒθðŋ][^/()]{0,120}\/)[;,]?\s*/gu, '')
  return cut(sentences(tidy(first), 2), 500)
}

module.exports = { parseArticle, castLine, aboutPerson, cut, pieces, sentences, tidy, LIMITS }
