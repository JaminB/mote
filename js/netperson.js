// What a person on a network wrote: about themselves, asked only at the press that opens this, and to the owner, as the bridge
// kept it. Reading alone: there is no way to answer. netperson-view.js draws it. Every word here but Mote's own is a stranger's.

export const PERSON_TEXT = {
  about: 'about them, in their words',
  sent: 'sent to you',
  asking: 'asking…',
  nothing: 'They wrote nothing about themselves.',
  more: 'This is only the beginning of it.',
  answer: 'Mote cannot send an answer.',
  hide: 'hide this person',
  hidden: 'Hidden until the bridge restarts. What they sent is gone.',
  again: 'try again',
  close: 'close',
  unhidden: 'Mote could not hide them. Try again.',
  open: name => `what ${name} wrote`,
  wrote: name => `${name} sent you a message`,
  writers: n => `${n} ${n === 1 ? 'person' : 'people'} wrote to you`,
  read: 'read'
}
const T = PERSON_TEXT

/** Why the bridge gave no words, in words. */
export function personWords (err) {
  const { status, message: word } = err || {}
  if (!status) return 'The bridge did not answer.'
  if (word === 'gone' || word === 'unreachable' || word === 'no-answer') return 'They are not there now.'
  if (word === 'busy') return 'Somebody else is still being asked.'
  if (word === 'unknown') return 'This is no longer known. Search again.'
  if (status === 429) return 'That was pressed too often. Try again in a moment.'
  if (status === 409) return 'Mote is not signed in there right now.'
  return 'They did not answer.'
}

const said = v => typeof v === 'string' ? v : ''

/**
 * deps: bridge { messages(id, at), about(id, at), hide(id, at) }; changed(): draw again; when(seconds) -> a day in words;
 * hid(): one was hidden.
 */
export function createNetPerson (deps) {
  let S = null
  let turn = 0
  const show = () => deps.changed()

  async function ask () {
    const mine = turn
    if (!S?.who.profile || S.hidden || S.about?.busy) return
    S.about = { busy: true }
    show()
    let about
    try {
      const r = await deps.bridge.about(S.who.net, S.who.at)
      about = { text: said(r?.about), cut: r?.cut === true }
    } catch (e) { about = { problem: personWords(e) } }
    if (mine !== turn) return
    S.about = about
    show()
  }

  /** The press on the icon: who = { net, at, name, profile }. */
  async function open (who) {
    const mine = ++turn
    S = { who, messages: [], about: null, hidden: false, problem: null }
    show()
    ask()
    try {
      const r = await deps.bridge.messages(who.net, who.at)
      if (mine !== turn) return
      S.messages = (Array.isArray(r?.messages) ? r.messages : []).map(m => ({ text: said(m?.text), cut: m?.cut === true, at: m?.at })).filter(m => m.text)
      S.hidden ||= r?.hidden === true // an answer from before the press to hide does not undo it
    } catch (e) {
      if (mine !== turn) return
      S.problem = personWords(e)
    }
    show()
  }

  async function hide () {
    if (!S || S.hidden || S.hiding) return
    const mine = turn
    S.hiding = true
    try {
      await deps.bridge.hide(S.who.net, S.who.at)
    } catch {
      if (mine !== turn) return
      S.hiding = false
      S.problem = T.unhidden
      return show()
    }
    deps.hid()
    if (mine !== turn) return
    Object.assign(S, { hidden: true, hiding: false, problem: null })
    show()
  }

  function model () {
    if (!S) return null
    const a = S.hidden ? null : S.about
    return {
      name: S.who.name,
      hidden: S.hidden,
      about: a && { busy: !!a.busy, problem: a.problem || null, text: a.text || '', cut: !!a.cut },
      messages: S.hidden ? [] : S.messages.map(m => ({ text: m.text, cut: m.cut, when: Number.isFinite(m.at) ? deps.when(m.at) : '' })),
      problem: S.problem
    }
  }
  return { open, again: ask, hide, model, close: () => { turn++; S = null } }
}

/**
 * Who wrote, for the row of a network in the settings: whoever is in no search result is found there.
 * deps: wrote(id) -> { from: [{ at, name }] }; changed(): draw again.
 */
export function createNetWriters (deps) {
  const nets = new Map() // network id -> { serial, from, open }

  function ask (id, n) {
    const mine = n.asked = (n.asked || 0) + 1 // only the latest question's answer counts
    const late = () => nets.get(id) !== n || n.asked !== mine
    return deps.wrote(id).then(r => {
      if (late()) return
      n.from = (Array.isArray(r?.from) ? r.from : []).filter(w => said(w?.at) && said(w.name)).map(w => ({ at: w.at, name: w.name }))
      if (!n.from.length) n.open = false
      deps.changed()
    }, () => { if (!late()) n.serial = null })
  }

  return {
    /** serial: the network's `wrote` number; asked anew when it is another one. */
    heard (id, serial) {
      if (!serial) return void nets.delete(id)
      const n = nets.get(id) || { serial: null, from: [], open: false }
      if (n.serial === serial) return
      n.serial = serial
      nets.set(id, n)
      ask(id, n)
    },
    /** null: nobody wrote. */
    of: id => { const n = nets.get(id); return n?.from.length ? { from: n.from, open: n.open } : null },
    toggle (id) {
      const n = nets.get(id)
      if (!n) return
      n.open = !n.open
      deps.changed()
      if (n.open) ask(id, n) // handles end when nobody uses them
    },
    reread: () => { for (const [id, n] of nets) ask(id, n) },
    reset: () => nets.clear()
  }
}
