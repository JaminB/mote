'use strict'
// The screens, as Mote's view trees. Pure: a model in, plain JSON out. Labels and actions stay the same while data
// arrives, so Mote can keep the user's place; what is still on its way is said in a notice.

const { imageUrl, imageFile } = require('./sources.js')
const { cut } = require('./article.js')
const { WITHOUT } = require('./lookup.js')

const TEXT = 1990
const say = (text, o) => ({ type: 'text', text: text.length > TEXT ? cut(text, TEXT) : text, ...o })
// a button by itself in a stack is drawn as wide as the screen: in a row it keeps its size
const stack = kids => ({ type: 'stack', children: kids.flat(3).filter(Boolean).map(k => k.type === 'button' ? row([k]) : k) })
const list = (title, kids) => kids.length ? { type: 'list', title, children: kids } : null
const button = (label, action, o) => ({ type: 'button', label, action, ...o })
const small = (label, action) => button(label, action, { style: 'secondary', small: true })
// Mote styles a `back` that is a link; one that is an event would be a grey block, so there it is a small button.
const back = (label, action) => action.event || typeof action === 'string'
  ? { type: 'button', label, action, icon: 'back', style: 'secondary', small: true }
  : { type: 'back', label, action }
const notice = text => ({ type: 'notice', text })
const empty = text => ({ type: 'empty', text })
const row = kids => ({ type: 'row', children: kids })
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`

const lookingUp = title => notice(`Looking up ${title || 'this'}…`)
// what failed, as far as it is known; the connection is blamed only when nothing else is
const WHY = {
  bridge: s => `Mote's bridge did not pass the request on to ${s}. It may be starting again.`,
  slow: s => `${s} did not answer in time.`,
  error: s => `${s} has a problem of its own just now. Try again later.`,
  refused: s => `${s} refused the request. A newer version of this plugin may help.`,
  broken: s => `${s} gave an answer that could not be read.`,
  busy: s => `${s} asked for a pause. Try again in a few minutes.`,
  limit: () => 'Mote lets a plugin ask only so often. Try again in a minute.'
}
const failure = ({ source, why }) => notice(Object.hasOwn(WHY, why) ? WHY[why](source) : `Could not reach ${source}. Check the connection.`)
const unreachable = (error, action = 'retry') => [failure(error), button('try again', action)]
const fine = (text, o) => say(text, { size: 'small', tone: 'faint', ...o })
const article = name => `Wikipedia, "${name}", CC BY-SA 4.0 · en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`
/** A film or show with its year. */
const named = (t, y) => t + (y ? ` (${y})` : '')
const role = as => as ? 'as ' + as : undefined

// o: { pictures, open(pid) -> action, more(pid, name) -> how many other titles of the library they are in }
function personRow (p, o, { jobs } = {}) {
  const [pid, name] = p
  const img = o.pictures ? imageUrl(jobs ? p[3] : p[4]) : null
  const more = o.more(pid, name)
  const meta = [!jobs && p[3] ? 'voice' : '', more ? `in ${more} more of yours` : ''].filter(Boolean)
  return { type: 'item', ...(img ? { image: img } : { icon: 'circle' }), title: name, subtitle: jobs ? p[2].join(', ') : role(p[2]), ...(meta.length ? { meta } : {}), action: o.open(pid) }
}

const and = f => f.l.join(', ') + (f.more ? ` and ${f.more} more` : '')
/** The fact lines of a record. */
function factLines (f) {
  const out = []
  if (f.based) out.push('based on: ' + and(f.based))
  const when = f.period && and(f.period)
  // one place and its time read as one thing; after several places the time needs its own bracket
  if (f.set) out.push('set in: ' + and(f.set) + (!when ? '' : f.set.l.length > 1 ? ` (${when})` : `, ${when}`))
  else if (when) out.push('set in: ' + when)
  if (f.filmed) out.push('filmed in: ' + and(f.filmed))
  if (f.awards) out.push('awards: ' + f.awards.l.join('; ') + (f.awards.more ? `; and ${f.awards.more} more` : ''))
  if (f.series) out.push('part of: ' + and(f.series))
  return out
}

function aboutTab (m) {
  const { rec } = m
  const at = kind => rec.sec.map((s, n) => ({ title: s[0], kind: s[1], n })).filter(s => s.kind === kind)
  const line = s => ({ type: 'item', icon: 'text', title: s.title, ...(s.kind === 'tells' ? { meta: ['spoilers'] } : {}), action: { event: 'read', value: s.n } })
  const facts = factLines(rec.f)
  const read = [...at('read'), ...at('tells')].map(line)
  if (m.episode && m.episode.tells) read.push({ type: 'item', icon: 'text', title: 'what happens in this episode', meta: ['spoilers'], action: { event: 'read', value: 'episode' } })
  if (!rec.lead && !facts.length && !read.length && !at('real').length) return m.settling || rec.miss.includes('Wikipedia') || rec.miss.includes('Wikidata') ? [] : [empty('Nothing more is known about this title.')]
  return [
    rec.lead && say(rec.lead),
    facts.map(f => say(f)),
    list('the real story', at('real').map(line)),
    list('more to read', read),
    fine('Text from Wikipedia, CC BY-SA 4.0. Facts from Wikidata. TV details from TVmaze, CC BY-SA 4.0.')
  ]
}

const CAST_SHOWN = 12
function castTab (m) {
  const { rec } = m
  const guests = (m.episode && m.episode.guests) || []
  const cast = m.allCast ? rec.c : rec.c.slice(0, CAST_SHOWN)
  const none = !rec.c.length && !guests.length
  return [
    list('in this episode', guests.map(p => personRow(p, m))),
    list('cast', cast.map(p => personRow(p, m))),
    none && !m.settling && !rec.miss.length && empty('Wikidata lists no cast for this title.'),
    !m.allCast && rec.c.length > CAST_SHOWN && small('all ' + rec.c.length, 'allcast'),
    list('made by', rec.w.map(p => personRow(p, m, { jobs: true })))
  ]
}

/** "Pioneer One · S1 E2 · The Man From Mars", "Sintel · 2010" */
function firstLine (m) {
  const { subject: s, rec } = m
  const name = rec ? rec.t : s.title
  if (s.season != null && s.episode != null) return [name, `S${s.season} E${s.episode}`, (m.episode && m.episode.name) || s.epTitle].filter(Boolean).join(' · ')
  const y = rec ? rec.y : s.year
  return s.kind === 'show' ? name : [name, y].filter(Boolean).join(' · ')
}

/**
 * m: { subject, rec, loading, settling, error, tab, allCast, episode, pictures, open, more, back, h (its torrent, in the people tab) }
 */
function titleScreen (m) {
  const { rec } = m
  // in the panel the page behind it already has the title in large letters
  const head = m.h
    ? [m.back, { type: 'heading', level: 1, text: rec ? rec.t : m.subject.title }, rec && rec.y && say(String(rec.y), { tone: 'dim' }), button('open', { open: m.h }, { small: true })]
    : [m.back, (rec || m.subject.title) && say(firstLine(m), { size: 'small', tone: 'dim' })]
  if (!rec) return stack([head, m.error ? unreachable(m.error) : lookingUp(m.subject.title), m.error && small('wrong title?', 'fix')])
  const tab = (id, label) => ({ label, action: { event: 'tab', value: id }, current: m.tab === id })
  return stack([
    head,
    { type: 'tabs', items: [tab('cast', 'cast'), tab('about', 'about')] },
    m.settling && lookingUp(rec.t),
    !m.settling && rec.miss.length > 0 && [rec.miss.filter(x => WITHOUT[x]).map(x => say(`${x} did not answer, ${WITHOUT[x]}.`, { tone: 'dim' })), small('try again', 'retry')],
    m.tab === 'about' ? aboutTab(m) : castTab(m),
    m.tab !== 'about' && fine('From Wikidata, Wikipedia and TVmaze.'),
    row([small('wrong title?', 'fix'), m.pictures && small('picture credits', 'credits')].filter(Boolean))
  ])
}

/** m: { title, paras, shown, tells, revealed, loading, error, source: the line that names the text's source } */
function readScreen (m) {
  const head = [back('cast & facts', 'back'), { type: 'heading', text: m.title }]
  if (m.tells && !m.revealed) return stack([head, notice('This tells the whole story.'), button('show it', 'reveal')])
  if (m.loading) return stack([head, lookingUp(m.name)])
  if (m.error) return stack([head, unreachable(m.error)])
  const paras = m.paras.slice(0, m.shown)
  return stack([
    head,
    paras.length ? paras.map(p => p.startsWith('## ') ? { type: 'heading', text: p.slice(3) } : say(p)) : empty('There is nothing to read here any more.'),
    m.paras.length > m.shown && small('more', 'more'),
    fine(m.source, { mono: true })
  ])
}

const life = p => p.born && p.died ? `${p.born.slice(0, 4)} – ${p.died.slice(0, 4)}` : p.born ? 'born ' + p.born.slice(0, 4) : ''
/**
 * m: { back, name, rec (the person, or null), job, img (from the title's cast), here: [{ title, year, as, thumb, route }],
 *      known: [{ title, as, year }], loading, error, pictures }
 */
function personScreen (m) {
  const p = m.rec
  const img = m.pictures ? imageUrl((p && p.img) || m.img, true) : null
  const name = (p && p.name) || m.name
  const line = [p && life(p), m.job].filter(Boolean).join(' · ')
  return stack([
    m.back,
    // not a `detail`: its picture covers the whole page, since Mote draws it without a positioned box. In a row the
    // picture keeps its own size.
    img && row([{ type: 'image', src: img, alt: name, square: true }]),
    { type: 'heading', level: 1, text: name },
    line && say(line, { tone: 'dim' }),
    p && p.lead && say(p.lead),
    m.loading && !(p && p.lead) && lookingUp(m.name),
    m.error && !p && unreachable(m.error),
    m.here.length > 0 && [
      { type: 'heading', text: 'in your library', count: m.here.length },
      { type: 'list', children: m.here.map(w => ({ type: 'item', ...(w.thumb ? { image: w.thumb } : {}), icon: 'video', title: w.title, subtitle: w.as || undefined, ...(w.year ? { meta: [String(w.year)] } : {}), ...(w.route ? { action: { route: w.route } } : {}) })) }
    ],
    list('known for', m.known.map(k => ({ type: 'item', icon: 'video', title: k.title, subtitle: k.as || undefined, ...(k.year ? { meta: [String(k.year)] } : {}) }))),
    p && p.wp && fine(article(p.wp), { mono: true }),
    p && !p.wp && p.known.length > 0 && fine(p.id.startsWith('tm-') ? 'From TVmaze, CC BY-SA 4.0 · tvmaze.com' : 'From Wikidata.', { mono: true })
  ])
}

const EXTRA = 'This is an extra, not the film or episode itself.'
const UNKNOWN = 'Mote does not know what this is. Enter a title or an IMDb id.'
/**
 * m: { back, subject, state, rec, list: candidates, searching, asked (the words looked up), error, message, chosen: the user picked, h }
 */
function fixScreen (m) {
  const { subject: s, rec } = m
  const why = m.state === 'ask'
    ? m.list && !m.asked && m.list.length === 1 ? `The one title called ${s.title} is of another year. Is it this one?` : `Several titles are called ${s.title}. Which one is it?`
    : null
  const list2 = m.list || []
  return stack([
    m.back,
    m.state === 'extra' && empty(EXTRA),
    m.state === 'unknown' && say(UNKNOWN),
    m.state === 'none' && empty(`Nothing found for ${named(s.title, s.year)}.`),
    why && say(why),
    (m.state === 'ok' || m.state === 'new') && say(rec ? `Matched to ${named(rec.t, rec.y)}${rec.tt ? ', ' + rec.tt : ''}.` : 'Not matched yet.', { tone: 'dim' }),
    m.error && failure(m.error),
    m.searching && lookingUp(m.asked || s.title),
    m.message && notice(m.message),
    !m.searching && m.asked && m.list && !m.list.length && say(`Nothing found for ${m.asked}.`),
    list('which one is it?', list2.map(c => ({ type: 'item', icon: 'video', title: c.name, meta: [c.year ? String(c.year) : '', c.imdb || (/^tt/.test(c.id) ? c.id : ''), c.id.startsWith('tm') ? 'show' : ''].filter(Boolean), actions: [button('this one', { event: 'pick', value: c.id }, { small: true })] }))),
    { type: 'form', submit: { label: 'look up', action: 'find' }, children: [{ type: 'input', name: 'title', label: 'title or IMDb id', kind: 'search', value: m.asked || '' }] },
    m.chosen && small('back to automatic', 'auto')
  ])
}

/** m: { people: [[name, picture]], loading, error, value: sources.credits() with authors as text } */
function creditsScreen (m) {
  const head = back('cast & facts', 'back')
  const files = m.people.map(([name, code]) => [name, imageFile(code)])
  const tv = files.some(([, f]) => !f)
  const by = new Map((m.value || []).map(c => [c.file, c]))
  return stack([
    head,
    { type: 'heading', text: 'picture credits' },
    m.loading && lookingUp('the pictures'),
    m.error && failure(m.error),
    !m.loading && !m.error && files.filter(([, f]) => f).map(([name, f]) => {
      const c = by.get(f.charAt(0).toUpperCase() + f.slice(1)) || {}
      return say(`${name}: ${[f, c.author || 'author not named', c.license || 'licence on its page', 'commons.wikimedia.org'].join(', ')}`, { size: 'small' })
    }),
    tv && say('Other pictures from TVmaze, tvmaze.com.', { size: 'small' }),
    !files.length && empty('There are no pictures here.')
  ])
}

const PEOPLE = 'people'
/** m: { titles, left, unmatched, most: [{ pid, name, n, img }], found: null or the same, query, ahead, pictures } */
function homeScreen (m) {
  const nTitles = n => plural(n, 'title')
  const form = { type: 'form', submit: { label: 'find', action: 'find' }, children: [{ type: 'input', name: 'q', label: 'find a person', kind: 'search', value: m.query || '' }] }
  const head = { type: 'heading', level: 1, text: PEOPLE }
  const missing = m.unmatched > 0 && { type: 'link', label: `${m.unmatched} could not be matched`, action: { route: 'missing' } }
  if (!m.titles) {
    return stack([head, m.ahead
      ? m.left || m.reading ? notice('Looking up your library…') : empty('Nothing looked up yet. Films and shows in your library are looked up on their own.')
      : empty("Nothing looked up yet. Open cast & facts on a film or show, or turn on look up the whole library in this plugin's settings."), missing])
  }
  const about = m.titles === 1 ? 'The cast and crew of 1 film or show in your library.' : `The cast and crew of ${m.titles} films and shows in your library.`
  return stack([
    head,
    say(about + (m.left ? ` ${m.left} still being looked up.` : ''), { tone: 'dim' }),
    missing,
    form,
    m.found
      ? m.found.length
        ? list('people', m.found.map(p => ({ type: 'item', ...(m.pictures && p.img ? { image: imageUrl(p.img) } : { icon: 'circle' }), title: p.name, subtitle: nTitles(p.n), action: { route: 'p/' + p.pid } })))
        : empty(`Nobody called ${m.query} in your library.`)
      : m.most.length > 0 && { type: 'shelf', title: 'most in your library', square: true, children: m.most.map(p => ({ type: 'tile', square: true, title: p.name, subtitle: nTitles(p.n), ...(m.pictures && p.img ? { image: imageUrl(p.img, true) } : {}), action: { route: 'p/' + p.pid } })) },
    fine('From Wikidata, Wikipedia and TVmaze.')
  ])
}

/** m: { rows: [{ title, state, route }] } */
function missingScreen (m) {
  return stack([
    back(PEOPLE, { route: '' }),
    { type: 'heading', text: 'could not be matched', count: m.rows.length },
    m.rows.length
      ? { type: 'list', children: m.rows.slice(0, 300).map(r => ({ type: 'item', icon: 'video', title: r.title, meta: [r.state === 'ask' ? 'several titles share this name' : 'no title found'], actions: [button('fix', { route: r.route }, { small: true })] })) }
      : empty('Everything looked up so far was matched.')
  ])
}

const goneScreen = () => stack([back(PEOPLE, { route: '' }), empty('That is not in your library any more.')])

module.exports = { titleScreen, readScreen, personScreen, fixScreen, creditsScreen, homeScreen, missingScreen, goneScreen, article, back, factLines }
