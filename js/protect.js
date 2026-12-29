// Before the first torrent: the one choice (a VPN, a proxy, go on without), the press that waits for it, and the reminder
// that comes from time to time while the bridge finds no protection. Pure: the gate is gateOf's object (gate.js), the time is
// passed in. No gate (an older bridge, no bridge) shows nothing anywhere here.
import { GATE_TEXT, holdPress, whyWords } from './gate.js'

export const WEEK = 7 * 86400; export const MONTH = 30 * 86400 // seconds, as the bridge says ages
export const WAIT_MS = 120000 // how long a press waits, not counted while the choice is on the screen or a proxy is tried
export const MOST_MS = 600000 // and how long at most, all counted
export const UNHEARD_MS = 60000 // a restart for a proxy is over by then: a bridge that is still not heard is not waited for

export const PROTECT_TEXT = {
  line: 'A torrent is loaded from other people’s computers. They, and the servers that help find them, can see this computer’s internet address.',
  head: GATE_TEXT.howHead,
  vpn: 'set up a VPN',
  proxy: 'use a proxy',
  off: 'go on without',
  noVpn: 'Mote sees no VPN on this computer. Turn it on, Mote looks again.', // one in the router is not seen
  vpnShows: 'A VPN shows them its own address instead.',
  proxyFollows: 'A proxy is another computer that passes torrents on. Fewer torrents start this way. Its owner can see what passes, and the way there is not encrypted.',
  offFollows: 'They see this computer’s own address.',
  looking: 'Looking…',
  own: 'choose a connection yourself', // beside noVpn: a VPN that looks like an ordinary connection, or one in the router
  still: 'Still no VPN on this computer. Connect it in its own program; Mote looks again.', // after a press that found none
  waiting: 'Waiting: choose first how torrents connect.',
  android: 'Mote cannot see on Android whether a VPN is on.',
  never: 'don’t remind me',
  again: 'remind me about a VPN or proxy'
}

// the choice is open; a gate known by the stream's short form alone says too little to act on
const choosing = g => !!g && !g.silent && !g.brief && g.way === 'closed' && g.why === 'choose'

// torrents go out on the computer's normal connection, and the page has the whole answer
const direct = g => !!g && !g.silent && !g.brief && g.way === 'direct' && !g.hold && !g.proxy

// the same, or stopped by hand with nothing set: what is chosen then counts once torrents go on
const unheld = g => direct(g) || (!!g && !g.silent && !g.brief && g.why === 'stopped' && !g.hold && !g.proxy)

function vpnRow (g, asked) {
  const row = (state, follows, press) => ({ id: 'vpn', label: PROTECT_TEXT.vpn, follows, state, ...(press && { press }) })
  // Android holds a VPN itself: a sentence, not a choice that does something
  if (!g.can.vpn) return g.can.android ? row('say', GATE_TEXT.android) : null
  const press = holdPress(g)
  if (press.act === 'vpn') return row('ready', `${PROTECT_TEXT.vpnShows} Torrents connect only through ${press.name}, and stop when it is off. Mote cannot check what the VPN does with them.`, press)
  const looking = asked === 'looking' && PROTECT_TEXT.looking
  if (!g.offer) return row('looking', looking || '') // only GET /gate looks which connections there are
  const open = g.offer.filter(o => o.usable)
  // only a tunnel is taken for a VPN, or what the bridge says is probably one; Wi-Fi, a cable and the rest are asked for by name
  if (open.length && (g.likely || open.some(o => o.kind === 'tunnel'))) return row('choose', GATE_TEXT.choose, press)
  const v6 = g.offer.some(o => !o.usable && (o.kind === 'tunnel' || !open.length))
  const r = row('waiting', looking || (v6 ? GATE_TEXT.noV4 : asked === 'looked' ? PROTECT_TEXT.still : PROTECT_TEXT.noVpn))
  return open.length ? { ...r, also: PROTECT_TEXT.own } : r
}

/**
 * The choice, for the sheet, or with first for the block in the first run; null where there is nothing to choose here.
 * -> { line, head (first only), rows: [{ id: 'vpn'|'proxy'|'off', label, follows, state, press? }], canClose: true }
 * state: 'ready' (a press does it; press is holdPress's), 'choose' (a tunnel, or a probable VPN, and more than one usable connection or not a plain tunnel),
 * 'waiting' (no VPN to hold to: look again), 'looking' (not asked yet), 'say' (words only), 'form' (the proxy form).
 * A waiting row may have `also`: the words of a second way, to the list of connections.
 * Nothing is preselected, and closing sends nothing. asked: what came of a press on the VPN row, 'looking' | 'looked'.
 * remind: the same three, opened from the reminder, where torrents go out directly; 'row': from "this mote", also while stopped by hand.
 */
export function choiceModel (gate, { first = false, asked = null, remind = false } = {}) {
  if (!(remind === 'row' ? unheld(gate) : remind ? direct(gate) : choosing(gate)) || !gate.editable) return null
  const rows = [
    vpnRow(gate, asked),
    gate.can.proxy && { id: 'proxy', label: PROTECT_TEXT.proxy, follows: PROTECT_TEXT.proxyFollows, state: 'form' },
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
 * the screen; coming: waitingPress().coming. -> 'sheet' (keep the press, show the choice) | 'wait' (keep it, the first
 * run's block is there) | 'checking' (keep it, the choice is being proved) | 'quiet' (nothing starts, nothing is kept: a
 * redraw meanwhile) | 'told' (notHere) | null (not the choice's business; nothing is kept).
 */
export function atPress (gate, { byHand = false, remote = false, firstRun = false, coming = false } = {}) {
  if (coming && !remote) return byHand ? 'checking' : 'quiet'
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
    return gate.why === 'choose' || proving(gate) ? 'wait' : 'say'
  }
}

// a proxy is stored closed, proved ('starting') and then needs a new run ('retie', with no VPN held)
const proving = g => g.way === 'closed' && (g.why === 'starting' || (g.why === 'retie' && !g.hold))
/** Is this gate, as heard, a choice that is being proved? */
export const beingProved = gate => !!gate && !gate.silent && proving(gate)
/** What a press is told while the choice is being proved. */
export const checkingWords = gate => whyWords({ way: 'closed', why: 'starting', proxy: !gate?.hold })

/**
 * The one press that waits, the newest. look() hands it out once. A press lives only while something of the choice is open
 * on the page it was made on, or is being tried because of it.
 */
export function waitingPress () {
  let kept = null
  let chosen = false // the choice was seen open where it can be made, and the gate has not opened or closed otherwise since
  let onWay = false // and it was being proved when the bridge was last heard
  let said = false
  let lost = null // since when no gate has been heard, while it was being proved
  const end = () => { chosen = onWay = said = false; kept = null; lost = null }
  // older: a bridge is connected and has no gate. Asked before anything else is made of a gate.
  const listen = (gate, now, older) => {
    if (older || (lost !== null && !(now - lost >= 0 && now - lost < UNHEARD_MS))) end()
    if (gate && !gate.silent) lost = null
    else if (onWay && lost === null) lost = now
  }
  const hold = (busy, now) => {
    if (!kept || (!busy && !kept.held)) return
    kept.held = busy
    if (!busy) kept.at = now
  }
  return {
    /** page: the address the press was made at, or the one it put there itself. */
    keep (press, now, page) { kept = { ...pendingPress.keep(press, now), page } },
    drop () { kept = null },
    /** The page is another one, by nothing the press did: it is dropped. */
    turned (page) { if (kept && kept.page !== page) kept = null },
    /**
     * Is the choice being proved: a press now takes the place of the one before, and waits. A restart leaves the gate
     * unheard for a while; after UNHEARD_MS that is over, and the waiting press with it.
     */
    coming (gate, now, older = false) {
      listen(gate, now, older)
      return chosen && (!gate || gate.silent ? onWay : !!gate.trying || proving(gate))
    },
    /** True once for each time the choice is proved: the words are said once. */
    sayOnce () { const first = !said; said = true; return first },
    /** busy: the choice, the connections or the proxy's form is open, or a proxy is tried. The 2 minutes start when that ends. */
    hold,
    /**
     * After a dialog closed, a try ended or a gate was heard. open: something of the choice is on the screen; tried: it
     * is being asked for or tried. With neither, and the choice still to be made, nothing waits any more.
     */
    settle (gate, { open = false, tried = false }, now) {
      hold(open || tried, now)
      if (!open && !tried && choosing(gate)) kept = null
    },
    /** -> { act: 'again', press } | { act: 'say', text } | { act: 'wait' } | { act: 'drop' } */
    look (gate, now, older = false) {
      listen(gate, now, older)
      if (choosing(gate) && gate.editable) chosen = true
      else if (gate && !gate.silent && !gate.brief && !proving(gate)) chosen = false
      if (gate && !gate.silent) onWay = chosen && (!!gate.trying || proving(gate))
      if (!chosen || (gate && !gate.trying && !proving(gate))) said = false
      const act = pendingPress.due(kept, gate, now)
      if (act === 'wait') return { act }
      const { press } = kept || {}
      kept = null
      return act === 'again' ? { act, press } : act === 'say' ? { act, text: whyWords(gate) } : { act }
    }
  }
}

export const HINT_MS = 2000
/** Resolves once p is settled, either way, and after ms at the latest: what waits for it is never held back or failed by it. */
export const atMost = (p, ms) => new Promise(resolve => {
  const t = setTimeout(resolve, ms)
  const done = () => { clearTimeout(t); resolve() }
  Promise.resolve(p).then(done, done)
})
export const DAY = 86400000
/**
 * A line nobody answers is drawn at most once a day. last: when it was last drawn, as kept (ms, a string or null); now: ms.
 * A clock set back far counts as long ago, so that it never ends the reminder for good.
 */
export const shownLately = (last, now) => Math.abs(now - Number(last ?? NaN)) < DAY

/**
 * Is the reminder due at this press? Draw it only after the start was sent. gate.remind: { age (s), n, never }.
 * -> null | { kind: 'remind', android } (android: the bridge cannot see a VPN there). A VPN that runs unheld is markOf's line.
 */
export function reminderOf ({ gate, byHand = false, playing = false, remote = false }) {
  if (!direct(gate) || gate.likely || !gate.editable) return null
  if (!gate.can.vpn && !gate.can.proxy) return null
  const r = gate.remind
  if (!r || r.never !== false || typeof r.age !== 'number' || !(r.age >= (r.n === 0 ? WEEK : MONTH))) return null
  if (!byHand || playing || remote) return null
  return { kind: 'remind', android: gate.can.android === true || gate.can.look === false }
}

/** The line of a reminder. -> { text, acts: [{ id: 'ways'|'hint'|'never', label }] } */
export const remindWords = ({ android }) => ({
  text: android ? `${GATE_TEXT.advice} ${PROTECT_TEXT.android}` : GATE_TEXT.advice,
  acts: [{ id: 'ways', label: GATE_TEXT.adviceMore }, { id: 'hint', label: GATE_TEXT.adviceNo }, { id: 'never', label: PROTECT_TEXT.never }]
})

/** The row of the network settings that undoes "don't remind me", or null. */
export const remindRow = gate => gate && !gate.silent && !gate.brief && gate.editable && gate.remind?.never === true
  ? { k: 'remind', label: PROTECT_TEXT.again, acts: [{ id: 'again', label: PROTECT_TEXT.again }] }
  : null
