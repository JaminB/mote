// The bridge's own link (#b=<port>.<token>) in a browser that has a pairing already: the new address is tried before anything
// is saved, so a link never takes a working pairing away. Pure: app.js passes the trying and the timers, asks and saves.
import { FIRST_MS, LOOK_MS } from './bridge-wait.js'

export const isPairing = p => /^\d{2,5}$/.test(p?.port) && /^[0-9a-f]{32}$/.test(p?.token)
/** Is it still the same pairing, or still none? */
export const samePairing = (a, b) => a?.token === b?.token && String(a?.port) === String(b?.port)

export const GRACE_MS = 300 // a bridge that runs here answers as fast as the new one did: the old one gets this much longer, once

/**
 * What a link does. link, saved: { port, token }, saved null where this browser has none; touch(): the page is connected with
 * the saved one now; vain: it has just asked that one, without an answer; answers(pairing, ms) -> does a bridge with this
 * token answer there. Without a pairing nothing is tried: the link is saved, and the page keeps looking.
 * -> { what: 'take' | 'same' | 'ask' (both answer) | 'stay' (the new one does not), later }
 * later: only beside 'stay', where the old one is not in touch either: a bridge that has just started may be slow. A promise of 'take', 'ask' or null.
 */
export async function tryLink ({ link, saved, touch = () => false, vain = false, answers, timers = globalThis }) {
  if (!isPairing(link) || !isPairing(saved)) return { what: 'take', later: null } // a broken link: saving it says so
  if (samePairing(link, saved)) return { what: 'same', later: null }
  const wait = ms => new Promise(resolve => timers.setTimeout(resolve, ms, false))
  const next = answers(link, LOOK_MS)
  const old = touch() ? true : vain ? false : answers(saved, FIRST_MS)
  const decide = async () => touch() || await Promise.race([old, wait(GRACE_MS)]) ? 'ask' : 'take'
  if (await Promise.race([next, wait(FIRST_MS)])) return { what: await decide(), later: null }
  return { what: 'stay', later: touch() ? null : next.then(yes => yes ? decide() : null) }
}

export const LINK_TEXT = {
  stays: 'No bridge answers at this link. This browser stays with the one it had.',
  connect: 'connect',
  stay: 'stay'
}
/** The question where both answer. lan: a page whose bridge is another computer's. -> { title, body } */
export const linkQuestion = lan => ({
  title: `Connect this browser to another bridge${lan ? '' : ' on this computer'}?`,
  body: 'This browser is connected to one bridge, and the link you opened belongs to another. Both are running. Connect only if you opened the link yourself.'
})
