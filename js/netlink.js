// A network's own link on the page: its card, what a press on it does, and the words of every refusal. The bridge alone reads a
// link (bridge/API.md, "A network's own link"); this asks it and says what it said, and nothing goes to a network before a
// press. Pure; netlink-view.js draws it. Every name in an answer is a stranger's text. Names no network.
import { quoted, sentencesAt, tooOldForNets, NETS_OLD } from './networks.js'
import { networksOf } from './netitem.js'
import { kindOf } from './infer.js'
import { fmtBytes, plural } from './format.js'

// the bridge takes no more handles than this in one item (bridge/API.md, "Networks")
const MOST = 200
export const LINK_TEXT = {
  title: 'link',
  noBridge: 'This needs the bridge.',
  oldBridge: `Opening this link ${NETS_OLD}.`,
  update: 'update the bridge',
  cannot: 'This bridge cannot open links like this.',
  silent: 'The bridge is not answering.',
  kind: 'Mote cannot open this kind of link yet.',
  there: 'Open it on the computer Mote runs on.',
  reading: 'Asking the bridge…',
  opening: 'Opening…',
  fetching: 'Asking for it…',
  notOpened: 'That link was not opened.',
  gone: 'That file is not in this folder any more.',
  empty: 'There is nothing in this folder.',
  makes: ' Mote makes a name for you there.',
  cancel: 'cancel',
  close: 'close',
  open: 'open',
  again: 'try again',
  play: 'play',
  keep: 'keep',
  more: 'show more',
  linked: 'linked',
  elsewhere: 'look for it elsewhere',
  words: 'words to look for',
  copy: name => `Copy ${name} link`,
  copied: 'Link copied',
  names: who => `This link names ${quoted(who)} and their folder.`,
  shares: (who, name) => `What ${quoted(who)} shares on ${name}.`,
  up: 'back',
  most: `At most ${MOST} files at a time.`
}
const T = LINK_TEXT

/** The fixed words of the bridge (and no answer at all) as sentences. retry: the same press again can help; away: it may be found elsewhere. */
export function linkRefusal (err, { name = 'the network', who = '' } = {}) {
  const word = err?.message
  const say = (text, more) => ({ text, ...more })
  const retry = { retry: true }
  if (!err?.status) return say('The bridge did not answer. Try again.', retry)
  if (word === 'unreachable' || word === 'no-answer') return say(`${who ? quoted(who) : 'That person'} is not there now. Try again later.`, { retry: true, away: true })
  if (word === 'link') return say('This link is damaged.')
  if (word === 'no-driver') return say(T.cannot)
  if (word === 'own') return say('This link names your own account there.')
  if (word === 'not-saved') return say('Mote could not write to its folder, so nothing was sent.', retry)
  if (word === 'no-list') return say('There is no folder to open for this link.')
  if (word === 'not-this-computer') return say(T.there)
  if (word === 'off') return say(`${name} is off. Turn it on under settings, this mote.`, retry)
  if (word === 'signed-out') return say(`You are not signed in to ${name}.`, retry)
  if (word === 'refused') return say(`${name} refused the sign-in.`, retry)
  if (word === 'connecting') return say(`Still signing in to ${name}. Try again in a moment.`, retry)
  if (word === 'choose') return say('Choose how torrents connect first.', retry)
  if (word === 'starting') return say('Mote is still finding its way out. Try again.', retry)
  if (word === 'stopped') return say('Mote sends nothing right now, so nothing was asked.', retry)
  if (word === 'unchecked') return say('Mote could not check your proxy in time. Nothing was sent.', retry)
  if (word === 'too-many-names') return say('Mote has made as many new names as it may for now. Try again later.', retry)
  if (err.status === 429) return say('That was pressed too often. Try again in a moment.', retry)
  if (word === 'busy') return say(`${name} is busy with another folder. Try again.`, retry)
  if (word === 'changed') return say('The folder has changed. Open the link again.')
  if (word === 'unknown') return say('The bridge no longer knows this folder. Open the link again.')
  if (err.status === 404) return say('That is not there any more.', { away: true })
  if (word === 'disk') return say('There is no room on this disk.')
  if (word === 'too-large') return say('That is more than fits in your cache.')
  if (word === 'cache-off') return say('Your cache is off, so only keep works.')
  if (word === 'kind') return say('Mote does not fetch that kind of file.')
  return say('The bridge did not do it. Reload the page, then try again.')
}

/** Why there is no link to copy (GET /t/{h}/link). */
export function noLinkWords (err) {
  const word = err?.message
  if (!err?.status) return 'The bridge did not answer. Try again.'
  if (word === 'own') return 'It would name your own account there, so Mote makes no link.'
  if (word === 'no-link') return 'There is no link for this.'
  if (word === 'unknown') return 'The bridge no longer knows this.'
  if (word === 'no-driver') return T.cannot
  return 'The bridge did not make a link. Try again.'
}

const plain = s => String(s ?? '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/^\d{1,3}(?:[\s._-]+)/, '').replace(/[\s._]+/g, ' ').trim()
/** The words to look for something elsewhere: its folder's and file's names, which the owner reads and may change before the press. */
export function elsewhereWords ({ name, folder }, list) {
  const dirs = list ? [...(Array.isArray(list.path) ? list.path : []), list.name].filter(Boolean).slice(-2) : []
  const all = [...dirs, ...(folder && dirs.length ? [] : [name])].map(plain).filter(Boolean)
  return [...new Set(all)].join(' ').slice(0, 200)
}

const playable = f => ['audio', 'video'].includes(kindOf(f.name))

/**
 * deps: connected() -> is a bridge here; info(), read(link), browse(body), items(body): the bridge's answers; facts() ->
 * { drivers, states } (app.js netFacts); own() -> is this the bridge's own computer (null: not said yet); way() -> gate.js
 * othersSee(), what they see of the address; named(id) -> a plugin that is on names it, and it can be searched; choose(again) -> true when how
 * torrents connect has to be chosen first; pressed(): a press went out; take(item); play(h, i); say(text); changed();
 * elsewhere(words); closed(): the card is done.
 */
export function createNetCard (deps) {
  let turn = 0
  let S = null

  const show = () => deps.changed()
  const stale = mine => mine !== turn || !S

  async function read (mine, nets) {
    const stop = (text, more) => {
      if (stale(mine)) return
      if (nets) { S = null; return deps.say(T.notOpened) } // a plugin's: nothing of why is shown as a card
      S.problem = { text, ...more }; S.busy = null; show()
    }
    if (!deps.connected()) return stop(T.noBridge, { bridge: true })
    let r
    try {
      const info = await deps.info()
      if (tooOldForNets(info)) return stop(T.oldBridge, { update: true })
      if (!networksOf(info)?.length) return stop(T.cannot)
      r = await deps.read(S?.link)
    } catch (err) { const said = linkRefusal(err); return stop(said.text, { retry: said.retry }) }
    const f = await deps.facts()
    if (stale(mine)) return
    // a plugin's link shows only for a network it names, and it is never told whether it did
    if (nets && !nets.includes(r.network)) { S = null; return deps.say(T.notOpened) }
    const facts = f.drivers?.find(d => d.id === r.network)
    if (!facts) return stop(T.silent, { retry: true })
    Object.assign(S, { info: r, facts, account: !!f.states?.find(x => x.id === r.network)?.account, problem: null, busy: null })
    show()
  }

  /** The card of a link. Nothing is asked of a network: only the bridge reads it. nets: it came from a plugin, which names these. */
  function open (link, { nets } = {}) {
    const mine = ++turn
    S = { link, info: null, facts: null, account: false, list: null, linked: null, picks: new Set(), up: [], problem: null, busy: 'reading', hidden: !!nets }
    if (!nets) show()
    return read(mine, nets).then(() => { if (!stale(mine) && S.hidden) { S.hidden = false; show() } })
  }
  function close () {
    if (!S) return
    turn++; S = null
    deps.closed()
  }
  /** The bridge came, or said more: a card that waited for it reads again. */
  function poke () {
    if (!S) return
    if (S.problem?.bridge && deps.connected()) return open(S.link)
    show()
  }

  /**
   * The list of one person that a search found, in the same card: the press on their name is the owner's press, so it is asked
   * at once, and on the bridge's own computer alone. at: the source's handle in the row. No plugin comes this way.
   */
  async function person (who) {
    if (deps.own() !== true) return
    const mine = ++turn
    const { net, at, name } = who
    S = { person: who, link: null, info: { network: net, from: name, name, folder: true }, facts: null, account: true, list: null, linked: null, picks: new Set(), up: [], problem: null, busy: 'reading', hidden: false }
    show()
    const f = await deps.facts()
    if (stale(mine)) return
    S.busy = null
    S.facts = f.drivers?.find(d => d.id === net) || null
    if (!S.facts) { S.problem = { text: T.silent, retry: true }; return show() }
    return whole(at)
  }
  const whole = at => ask('opening', () => deps.browse({ at }), r => {
    deps.pressed()
    S.top = r?.folder
    listed(r, null)
  })

  async function ask (busy, call, done) {
    if (!S || S.busy || !S.info || !S.facts || deps.own() !== true) return
    const mine = turn
    S.busy = busy; S.problem = null; show()
    let r
    try { r = await call() } catch (err) {
      if (stale(mine)) return
      S.busy = null; S.problem = linkRefusal(err, { name: S.facts.name, who: S.info.from })
      // there is no link to open again: the handle came from a search
      if (S.person) S.problem = { ...S.problem, text: S.problem.text.replace('Open the link again.', 'Search again.') }
      return show()
    }
    if (stale(mine)) return
    S.busy = null
    done(r)
  }

  function listed (r, linked) {
    const files = Array.isArray(r?.files) ? r.files : []
    S.list = { ...r, files, folders: Array.isArray(r?.folders) ? r.folders : [] }
    S.linked = linked || null
    // a link to a file means that file, a link to a folder all of it; of a person's whole list nothing is ticked at first
    const all = S.list.folder !== S.top || (S.info.folder && !S.person)
    S.picks = new Set(all ? files.slice(0, MOST).map(f => f.file) : linked ? [linked.file] : [])
    if (!S.info.folder && !linked && S.list.folder === S.top) S.problem = { text: T.gone, away: true }
    show()
  }

  /** The press on the card: the list, and nothing is asked of the network before it. */
  function press () {
    if (!S?.info || S.busy || deps.own() !== true || S.facts.link?.says === 'what' || S.info.says === 'what') return
    const link = S.link
    if (deps.choose(() => open(link))) return
    return ask('opening', () => deps.browse({ link, first: 'pressed' }), r => {
      deps.pressed()
      S.top = r?.folder
      listed(r, r?.linked)
    })
  }
  /** "try again": the press once more, or the reading where there was nothing to press. */
  const again = () => S?.person ? (S.facts ? whole(S.person.at) : person(S.person)) : S?.info ? press() : S && open(S.link)
  const into = folder => ask('opening', () => deps.browse({ at: folder }), r => { S.up.push({ list: S.list, linked: S.linked, picks: S.picks }); listed(r, null) })
  /** Back to the list that was there before: nothing is asked. */
  function back () {
    if (!S?.up.length || S.busy) return
    Object.assign(S, S.up.pop(), { problem: null })
    show()
  }
  function more () {
    if (!S?.list?.next) return
    return ask('opening', () => deps.browse({ at: S.list.folder, after: S.list.next }), r => {
      const files = Array.isArray(r?.files) ? r.files : []
      if (S.info.folder) for (const f of files) if (S.picks.size < MOST) S.picks.add(f.file)
      S.list = { ...S.list, files: [...S.list.files, ...files], next: r?.next ?? null }
      show()
    })
  }
  function pick (file, on) {
    if (!S) return
    if (!on) S.picks.delete(file)
    else if (S.picks.size < MOST) S.picks.add(file)
    show()
  }

  // the linked file first where its page has not come yet
  const rows = () => S.linked && !S.list.files.some(f => f.file === S.linked.file) ? [S.linked, ...S.list.files] : S.list.files
  const picked = () => S.list ? rows().filter(f => S.picks.has(f.file)) : []

  /** mode 'warm' plays the linked file, or the first one ticked; 'keep' keeps. */
  function fetch (mode) {
    const files = picked()
    if (!files.length) return
    const linked = S.linked?.file
    return ask('fetching', () => deps.items({ files: files.map(f => f.file), count: files.length, size: files.reduce((n, f) => n + f.size, 0), mode }), item => {
      deps.take(item)
      if (mode === 'warm') {
        const song = files.find(f => f.file === linked && playable(f)) || files.find(playable)
        const list = item.files || []
        const at = song ? list.findIndex(f => f.length === song.size && String(f.path).endsWith(song.name)) : -1
        if (at >= 0) deps.play(item.infoHash, at)
      } else deps.say(`Keeping ${plural(files.length, 'file')}.`)
      close()
    })
  }

  function look (words) {
    const q = String(words ?? '').trim()
    if (!q || !S) return
    close()
    deps.elsewhere(q)
  }

  /** What the card shows, or null: no card. */
  function model () {
    if (!S || S.hidden) return null
    const { info, facts, problem, list } = S
    const own = deps.own()
    const m = { title: info?.name || T.title, lines: [], busy: S.busy ? T[S.busy] : null, problem: problem?.text || null, files: null, folders: [], more: false, up: !!list && S.up.length > 0, elsewhere: null, way: null, acts: [] }
    const act = (id, label, main) => m.acts.push({ id, label, main: !!main })
    act('cancel', problem && !problem.retry && !list ? T.close : T.cancel)
    if (!info) {
      if (problem?.retry) act('again', T.again, true)
      if (problem?.update) act('update', T.update, true)
      return m
    }
    if (!facts) { if (problem?.retry) act('again', T.again, true); return m }
    const name = facts.name
    const what = info.says === 'what'
    if (S.person) m.lines.push(T.shares(info.from, name), ...sentencesAt('list', facts, { who: quoted(info.from), you: 'you' }))
    else m.lines.push(what ? `A file on ${name}.` : `A ${info.folder ? 'folder' : 'file'} of ${quoted(info.from)} on ${name}.`)
    if (what) { m.problem = T.kind; m.acts[0].label = T.close; return m }
    if (own === false) { m.problem = T.there; m.acts[0].label = T.close; return m }
    m.way = deps.way() // the address they see, said above the buttons and nowhere else on the card
    if (!list && S.person) {
      if (problem?.retry) act('again', T.again, true)
    } else if (!list) {
      const whom = facts.sources === 'persons' ? 'that person' : 'that server'
      m.lines.push(`Opening it connects to ${whom}; they and ${name} see your name there.${facts.makesName && !S.account ? T.makes : ''}`)
      if (own !== true) m.busy = T.reading
      else if (!problem || problem.retry) act('open', problem ? T.again : T.open, true)
    } else {
      const all = rows()
      m.files = all.map(f => ({ file: f.file, name: f.name, size: fmtBytes(f.size), picked: S.picks.has(f.file), linked: f.file === S.linked?.file }))
      m.folders = list.folders.map(d => ({ folder: d.folder, name: d.name }))
      m.more = !!list.next
      if (all.length > MOST) m.lines.push(T.most)
      if (!all.length && !m.folders.length && !m.problem) m.problem = T.empty
      const some = picked()
      // a person's list asks for nothing until something is ticked: there is nothing to cancel
      if (S.person && !some.length) m.acts[0].label = T.close
      if (some.length) act('keep', T.keep, !some.some(playable))
      if (some.some(playable)) act('play', T.play, true)
    }
    if (problem?.away && !S.person && facts.can.includes('search') && deps.named(info.network)) m.elsewhere = elsewhereWords(info, list)
    return m
  }

  return { open, person, close, press, again, back, into, more, pick, fetch, look, poke, model, get shown () { return !!S && !S.hidden } }
}
