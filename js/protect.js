// Before the first torrent: the one choice (a VPN, a proxy, go on without), the press that waits for it, and the reminder
// that comes from time to time while the bridge finds no protection. Pure: the gate is gateOf's object (gate.js), the time is
// passed in. No gate (an older bridge, no bridge) shows nothing anywhere here.
import { GATE_TEXT, holdPress, whyWords } from './gate.js'

export const WEEK = 7 * 86400; export const MONTH = 30 * 86400 // seconds, as the bridge says ages
export const WAIT_MS = 120000 // how long a press waits, not counted while the choice is on the screen or a proxy is tried
export const MOST_MS = 600000 // and how long at most, all counted

export const PROTECT_TEXT = {
  line: 'Everyone who shares the same torrent can see this computer’s internet address, unless a VPN or a proxy stands in between.',
  head: GATE_TEXT.howHead,
  vpn: 'set up a VPN',
  proxy: 'use a proxy',
  off: 'go on without',
  noVpn: 'Mote sees no VPN on this computer. Turn it on, Mote looks again.', // one in the router is not seen
  offFollows: 'Torrents use this computer’s normal connection, and others can see its address.',
  waiting: 'Waiting: choose first how torrents connect.',
  android: 'Mote cannot see on Android whether a VPN is on.',
  never: 'don’t remind me',
  again: 'remind me about a VPN or proxy'
}

// the choice is open; a gate known by the stream's short form alone says too little to act on
const choosing = g => !!g && !g.silent && !g.brief && g.way === 'closed' && g.why === 'choose'

function vpnRow (g) {
  const row = (state, follows, press) => ({ id: 'vpn', label: PROTECT_TEXT.vpn, follows, state, ...(press && { press }) })
  // Android holds a VPN itself: a sentence, not a choice that does something
  if (!g.can.vpn) return g.can.android ? row('say', GATE_TEXT.android) : null
  const press = holdPress(g)
  if (press.act === 'vpn') return row('ready', `Torrents connect only through ${press.name}, and stop when it is off. Mote cannot check what the VPN does with them.`, press)
  if (g.offer?.some(o => o.usable)) return row('choose', GATE_TEXT.choose, press)
  if (!g.offer) return row('looking', '') // only GET /gate looks which connections there are
  return row('waiting', g.offer.length ? GATE_TEXT.noV4 : PROTECT_TEXT.noVpn)
}

/**
 * The choice, for the sheet, or with first for the block in the first run; null where there is nothing to choose here.
 * -> { line, head (first only), rows: [{ id: 'vpn'|'proxy'|'off', label, follows, state, press? }], canClose: true }
 * state: 'ready' (a press does it; press is holdPress's), 'choose' (several connections, or one that looks like no tunnel),
 * 'waiting' (no VPN to hold to: look again), 'looking' (not asked yet), 'say' (words only), 'form' (the proxy form).
 * Nothing is preselected, and closing sends nothing.
 */
export function choiceModel (gate, { first = false } = {}) {
  if (!choosing(gate) || !gate.editable) return null
  const rows = [
    vpnRow(gate),
    gate.can.proxy && { id: 'proxy', label: PROTECT_TEXT.proxy, follows: GATE_TEXT.proxyNone, state: 'form' },
    { id: 'off', label: PROTECT_TEXT.off, follows: PROTECT_TEXT.offFollows, state: 'ready' }
  ].filter(Boolean)
  return { line: PROTECT_TEXT.line, ...(first && { head: PROTECT_TEXT.head }), rows, canClose: true }
}

/** What a remote or another device is told in the choice's place; '' where there is nothing to say. */
export const notHere = (gate, { remote = false } = {}) => choosing(gate) && (remote || !gate.editable) ? whyWords({ ...gate, editable: false }) : ''

/** For the page of a torrent while the choice is open, or null. choose: a button that opens the choice belongs to it. */
export const choiceWaits = gate => !choosing(gate) ? null : gate.editable ? { text: PROTECT_TEXT.waiting, choose: true } : { text: whyWords(gate), choose: false }

/**
 * What a press that starts a torrent meets. byHand: this page's own press; remote: a remote's; firstRun: the first run is on
 * the screen. -> 'sheet' (keep the press, show the choice) | 'wait' (keep it, the first run's block is there) |
 * 'told' (notHere) | null (not the choice's business; nothing is kept).
 */
export function atPress (gate, { byHand = false, remote = false, firstRun = false } = {}) {
  if (!choosing(gate)) return null
  if (remote) return 'told'
  if (!byHand) return null
  if (!gate.editable) return 'told'
  return firstRun ? 'wait' : 'sheet'
}

export const pendingPress = {
  keep: (press, now) => ({ press, at: now, since: now, held: false }),
  /**
   * kept: of keep(). gate: the one read now, or null while there is none (a proxy's restart). -> 'again' | 'say' (closed for
   * another reason) | 'wait' | 'drop' (nothing kept, over 2 minutes and not held or over 10 in all, or the clock was set back).
   */
  due (kept, gate, now) {
    if (!kept) return 'drop'
    const all = now - kept.since; const idle = now - kept.at
    if (!(all >= 0 && all <= MOST_MS && (kept.held || (idle >= 0 && idle <= WAIT_MS)))) return 'drop'
    if (!gate || gate.silent) return 'wait'
    if (gate.way !== 'closed') return 'again'
    // a proxy is stored closed, proved ('starting') and then needs a new run ('retie', with no VPN held)
    return ['choose', 'starting'].includes(gate.why) || (gate.why === 'retie' && !gate.hold) ? 'wait' : 'say'
  }
}

/** The one press that waits, the newest. look() hands it out once. */
export function waitingPress () {
  let kept = null
  return {
    keep (press, now) { kept = pendingPress.keep(press, now) },
    drop () { kept = null },
    /** busy: the choice, the connections or the proxy's form is open, or a proxy is tried. The 2 minutes start when that ends. */
    hold (busy, now) {
      if (!kept || (!busy && !kept.held)) return
      kept.held = busy
      if (!busy) kept.at = now
    },
    /** -> { act: 'again', press } | { act: 'say', text } | { act: 'wait' } | { act: 'drop' } */
    look (gate, now) {
      const act = pendingPress.due(kept, gate, now)
      if (act === 'wait') return { act }
      const { press } = kept || {}
      kept = null
      return act === 'again' ? { act, press } : act === 'say' ? { act, text: whyWords(gate) } : { act }
    }
  }
}

/**
 * Is the reminder due at this press? Draw it only after the start was sent. gate.remind: { age (s), n, never }.
 * -> null | { kind: 'remind', android } (android: the bridge cannot see a VPN there). A VPN that runs unheld is markOf's line.
 */
export function reminderOf ({ gate, byHand = false, playing = false, remote = false }) {
  if (!gate || gate.silent || gate.brief || gate.way !== 'direct' || gate.hold || gate.proxy || gate.likely || !gate.editable) return null
  if (!gate.can.vpn && !gate.can.proxy) return null
  const r = gate.remind
  if (!r || r.never !== false || typeof r.age !== 'number' || !(r.age >= (r.n === 0 ? WEEK : MONTH))) return null
  if (!byHand || playing || remote) return null
  return { kind: 'remind', android: gate.can.android === true || gate.can.look === false }
}

/** The line of a reminder. -> { text, acts: [{ id: 'more'|'hint'|'never', label }] } */
export const remindWords = ({ android }) => ({
  text: android ? `${GATE_TEXT.advice} ${PROTECT_TEXT.android}` : GATE_TEXT.advice,
  acts: [{ id: 'more', label: GATE_TEXT.adviceMore }, { id: 'hint', label: GATE_TEXT.adviceNo }, { id: 'never', label: PROTECT_TEXT.never }]
})

/** The row of the network settings that undoes "don't remind me", or null. */
export const remindRow = gate => gate && !gate.silent && !gate.brief && gate.editable && gate.remind?.never === true
  ? { k: 'remind', label: PROTECT_TEXT.again, acts: [{ id: 'again', label: PROTECT_TEXT.again }] }
  : null
