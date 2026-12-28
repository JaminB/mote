// The bridge's own link (#b=<port>.<token>) in a browser that has a pairing already: a link never takes a working pairing
// away, and is never lost while no bridge answers. Pure: app.js passes the asking, the storage and the words' places.
import { FIRST_MS, LOOK_MS, createLooker } from './bridge-wait.js'

export const isPairing = p => /^\d{2,5}$/.test(p?.port) && /^[0-9a-f]{32}$/.test(p?.token)
/** Is it still the same pairing, or still none? */
export const samePairing = (a, b) => a?.token === b?.token && String(a?.port) === String(b?.port)

/**
 * What a link means now. link, saved: { port, token }, saved null where this browser has none; touch(): the page is connected
 * with the saved one; doubt(link): a new pairing was made in this browser, and the link does not fit its proof;
 * answers(pairing, ms, signal) -> does a bridge with this token answer there.
 * -> 'same' | 'save' (nothing to lose) | 'moved' (the saved token, another port) | 'ask' | 'gone' (ask, and the old one does not answer)
 * | 'stay' (only the old one is there) | 'wait' (neither)
 */
export async function decideLink ({ link, saved, touch, doubt, answers }, ms = FIRST_MS, signal) {
  if (samePairing(link, saved)) return 'same'
  const had = isPairing(saved)
  if (!had && !await doubt(link)) return 'save'
  const there = await answers(link, ms, signal)
  if (there && had && saved.token === link.token) return 'moved'
  const old = had && (touch() || await answers(saved, FIRST_MS, signal))
  if (!there) return old ? 'stay' : 'wait'
  return had && !old ? 'gone' : 'ask'
}

/**
 * Keeps one link until it is taken, refused, replaced by a newer one, or the old bridge is there and its own is not. io: decideLink's
 * touch, doubt, answers, and saved(); kept(), keep(link or null): for this tab, over a reload; blocked(): not now;
 * free(asked): may the page change its bridge now (asked: show a question)? ask(link, gone, signal) -> true, false, or null (another
 * dialog took its place); take(link, was) -> connected, or null (not now); save(link); say(what, link).
 */
export function linkKeeper (io, timers = globalThis) {
  let link = null; let ctl = new AbortController(); let under = null
  const keep = x => { link = x; io.keep(x) }
  async function step (mine, ms, shown) {
    const { signal } = ctl; const here = () => link === mine
    let was; let what
    do { was = io.saved(); what = await decideLink({ ...io, link: mine, saved: was }, ms, signal) } while (here() && !samePairing(was, io.saved())) // another tab paired or parted
    if (!here()) return
    if (what === 'same' || what === 'save') { keep(null); return io.save(mine) }
    if (what === 'stay') { keep(null); return io.say('stays', mine) }
    const waits = () => io.say(io.saved() ? 'both' : 'waits', mine)
    if (what === 'wait') { if (shown) waits(); return }
    const asked = what !== 'moved'
    if (!io.free(asked)) { if (shown) io.say('held', mine); return }
    if (asked) {
      shown?.()
      const yes = await io.ask(mine, what === 'gone', signal)
      if (!here() || yes === null) return
      if (!yes) return keep(null)
    }
    const got = await io.take(mine, io.saved())
    if (!here() || got === null) return
    if (got) keep(null); else if (io.touch()) { keep(null); io.say('stays', mine) } else if (shown || asked) waits()
  }
  const run = (ms, shown) => { const p = step(link, ms, shown).finally(() => { if (under === p) under = null }); under = p; return p }
  const looker = createLooker({ paired: () => !!link, connected: () => false, blocked: io.blocked, look: () => under ?? run(LOOK_MS), changed () {} }, timers)
  return {
    waits: () => !!link,
    wake: () => looker.wake(),
    /** -> resolves once it is decided, or before the question is shown. */
    open (x) {
      ctl.abort(); ctl = new AbortController(); keep(x)
      return new Promise(resolve => { run(FIRST_MS, resolve).finally(() => { resolve(); looker.start() }) })
    },
    /** After a reload. */
    resume () { const x = io.kept(); if (!link && isPairing(x)) { link = x; looker.start() } }
  }
}

export const LINK_TEXT = {
  stays: 'No bridge answers at this link. This browser stays with the one it had.',
  both: 'No bridge answers at this link yet. Mote looks for it and for the one this browser had.',
  waits: 'No bridge answers at this link yet. Mote keeps looking.',
  held: 'This link waits. It goes on when you leave the film or close the player, or when a download, a text or a dialog here is done.',
  connect: 'connect',
  stay: 'stay'
}
/** The question. gone: the old bridge does not answer; lan: a page whose bridge is another computer's. -> { title, body } */
export const linkQuestion = (gone, lan) => ({
  title: `Connect this browser to another bridge${lan ? '' : ' on this computer'}?`,
  body: (gone ? 'The bridge this browser had does not answer. ' : '') + 'Connect only if the link comes from your own bridge: the program opened it when you started it, or you copied it from there. The other bridge gets your library.'
})
