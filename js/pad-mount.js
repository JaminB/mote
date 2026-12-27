// One remote, two shells: remote/ (a page of its own, installable) and a layer inside Mote. What differs
// between them, and what one mount started and must take back when it closes. Pure: the clock is passed in.

/**
 * Everything one mount sets going: its timers, its listeners outside its own elements, and the signal that ends
 * a connection still being made. After end() none of them runs, and nothing new starts.
 */
export function lifetime (env = globalThis) {
  const ctl = new AbortController()
  const once = new Set(); const every = new Set(); const heard = new Set()
  const over = () => ctl.signal.aborted
  return {
    signal: ctl.signal,
    over,
    setTimeout (fn, ms) {
      if (over()) return 0
      const t = env.setTimeout(() => { once.delete(t); fn() }, ms)
      once.add(t)
      return t
    },
    clearTimeout (t) { once.delete(t); env.clearTimeout(t) },
    setInterval (fn, ms) {
      if (over()) return 0
      const t = env.setInterval(fn, ms)
      every.add(t)
      return t
    },
    clearInterval (t) { every.delete(t); env.clearInterval(t) },
    /** A try of its own: { signal, stop() }. Its signal ends with stop() and with the mount. */
    attempt () {
      const one = new AbortController()
      const stop = () => { ctl.signal.removeEventListener('abort', stop); one.abort() }
      if (over()) one.abort(); else ctl.signal.addEventListener('abort', stop)
      return { signal: one.signal, stop }
    },
    listen (target, type, fn) {
      if (over()) return
      target.addEventListener(type, fn)
      heard.add(() => target.removeEventListener(type, fn))
    },
    /** What still runs: { timers, listeners }. */
    count: () => ({ timers: once.size + every.size, listeners: heard.size }),
    end () {
      for (const t of once) env.clearTimeout(t)
      for (const t of every) env.clearInterval(t)
      for (const off of heard) off()
      once.clear(); every.clear(); heard.clear()
      ctl.abort()
    }
  }
}

/** The word at the end of the head: 'install' (the page, once a press worked and the browser offers it) | 'close' (in Mote) | null. */
export const headAction = ({ shell, used, offer }) => shell === 'app' ? 'close' : used && offer === 'button' ? 'install' : null

/**
 * The rows of the remote's menu, in order. offer: pwa.js installOffer. Inside Mote the remote is not installed
 * from here: its own page is where that is offered.
 */
export function menuRows ({ shell, offer, vibrate, paired }) {
  const install = shell === 'app' ? 'own-app' : offer === 'button' ? 'install' : offer === 'ios' ? 'install-ios' : null
  return ['surf', vibrate && 'vibrate', 'name', paired && 'forget', shell === 'app' && 'phones', install, 'help'].filter(Boolean)
}

/** Is this pairing one with the very Mote the remote is open in? own: the rooms that Mote hosts ([] at remote/). */
export const isOwn = (tv, own = []) => own.includes(tv?.room)
/** The Mote to start with: the first (last used) that is not this one, or null. */
export const firstMote = (tvs, own = []) => tvs.find(t => !isOwn(t, own)) || null

/**
 * Do the touchpad and what plays stand side by side in a box this large (CSS pixels)? The same rule as remote.css's
 * container query; there the pivots are gone, and a sideways swipe switches nothing.
 */
export const sideBySide = ({ w, h }) => w >= 720 || (w > h && h <= 560)

const STEP_KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }
/**
 * A key pressed in the remote inside Mote -> the press it stands for, or null (the browser's own). field: in a text
 * field or a slider, which use the arrows themselves; control: on a button or link, which Enter presses.
 */
export function stepKey (e, { field = false, control = false } = {}) {
  if (field || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null
  if (Object.hasOwn(STEP_KEYS, e.key)) return STEP_KEYS[e.key]
  return e.key === 'Enter' && !control && !e.repeat ? 'ok' : null
}

/**
 * Another window of this browser changed the shared record. rec: the record as it is now (checked); tv: the Mote this
 * remote is on. -> { rec, tv, gone }: gone when that Mote was forgotten there. A pairing made anew there is not
 * connected to from here: the Mote knows one connection per phone, and it is the other window's now.
 */
export function otherWindow ({ rec, tv }) {
  const now = tv ? rec.tvs.find(t => t.room === tv.room) || null : null
  return { rec, tv: now, gone: !!tv && !now }
}

/**
 * Two windows of one browser are the same phone to a Mote, which keeps one connection per phone. The window whose user
 * asked last has it: claims are { room, at (ms), id }, and a window lets go when another's is newer (the id settles a
 * tie), so that exactly one of two holds on. mine: this window's last claim, or null.
 */
export const yieldsTo = (mine, theirs) => !!mine && !!theirs && mine.room === theirs.room && mine.id !== theirs.id &&
  Number.isFinite(theirs.at) && (theirs.at > mine.at || (theirs.at === mine.at && String(theirs.id) > mine.id))

const TAKING_MS = 60000 // longer than the slowest try to connect takes (pad-client.js)
/**
 * This window's part in that. A window that has the connection keeps it while another only tries for it, so that a try
 * that fails leaves someone in control; the Mote itself closes the older connection once the newer one stands.
 * claim(room), have(), giveUp() -> the message for the other windows, or null; hear(msg, live) -> does this window let
 * go now; taken() -> asked when the connection was closed: did another window take it (or did it break)?
 */
export function turns ({ now = Date.now, id = () => crypto.randomUUID() } = {}) {
  let mine = null; let rival = null
  return {
    room: () => mine?.room ?? null,
    claim (room) { mine = { room, at: now(), id: id() }; rival = null; return mine },
    have: () => mine && { ...mine, got: true },
    giveUp: () => mine && { ...mine, end: true },
    hear (msg, live) {
      if (msg?.end) { if (rival?.id === msg.id) rival = null; return false }
      if (!yieldsTo(mine, msg)) return false
      if (msg.got || !live) return true
      rival = { id: msg.id, at: now() }
      return false
    },
    taken: () => !!rival && now() - rival.at < TAKING_MS
  }
}

/* ---- the layer inside Mote (app.js) ---- */

/** Can this browser be a remote? env: its window. Being controlled needs more (Web Locks: app.js padOk). */
export const remoteAble = env => !!env.isSecureContext && typeof env.RTCPeerConnection === 'function' && !!env.crypto?.subtle

/**
 * The Motes this device controls, for the page around the layer: rec's (checkPhone), the one used last first, never this
 * one. now: { room, live }, the Mote the open remote is on. -> [{ room, id, name, live, used }]
 */
export const controlled = ({ rec, own = [], now = {} }) => rec.tvs.filter(t => !isOwn(t, own)).sort((a, b) => b.used - a.used)
  .map(t => ({ room: t.room, id: t.id, name: t.name, live: !!now.live && now.room === t.room, used: t.used }))
/** The one of them the header names: the connected one, else the one used last; null: none. */
export const controlMark = list => { const t = list.find(x => x.live) || list[0]; return t ? { name: t.name, live: t.live } : null }

const HOME = '#/'
/**
 * The page under the layer. #/remote is an address of its own, but the page it was opened over stays as it is under
 * it, so everything in Mote that asks "which page is this" must get that one. isLayer(hash): is it the layer's?
 */
export function overPage (isLayer) {
  let page = HOME; let drawn = false; let open = false
  return {
    open: () => open,
    /** The address of the page itself: the one under the layer while hash is the layer's. */
    under: hash => isLayer(hash) ? page : hash || HOME,
    /** Would going to hash leave the page as it is (only the layer opens or closes)? Asked before visit. */
    stays: hash => isLayer(hash) || (open && (hash || HOME) === page),
    /**
     * The address changed, or the page asked to be drawn again. -> { layer: 'open' | 'close' | null, draw }: what the
     * layer does, and whether the page is drawn. Opened first thing (a bookmark), it lies over home.
     */
    visit (hash) {
      if (isLayer(hash)) {
        const layer = open ? null : 'open'; const draw = open || !drawn
        open = drawn = true
        return { layer, draw }
      }
      const at = hash || HOME
      const layer = open ? 'close' : null; const draw = !(open && at === page)
      page = at; open = false; drawn = true
      return { layer, draw }
    }
  }
}

/**
 * Puts hash in the address in place of the one there, and tells at (overPage) that this is the page now: replaceState
 * fires no hashchange, and a page not told of would be drawn as the one before it. The layer may have been opened
 * meanwhile (a share link takes a moment to read): then shut() closes it, as going to another page does.
 */
export function putAddress (at, hash, shut, { history, location } = globalThis) {
  history.replaceState(history.state, '', location.pathname + location.search + hash)
  if (at.visit(location.hash).layer === 'close') shut()
}

/**
 * How the layer closes itself. fresh: its history entry was made by opening it, so the page is one step back; after
 * a reload, a bookmark or a way back into it, the entry becomes the page's (nothing to go back over).
 */
export const layerExit = ({ fresh }) => fresh ? 'back' : 'replace'

/**
 * Where the focus goes when the list of those Motes is drawn again. had: the key of the button that had it ('co:<id>'
 * opens, 'cf:<id>' forgets); was, now: the ids of the rows before and after. The same button; its row gone, the one of
 * the row that took its place, else of the last row; none left, the list's heading (a field would open a keyboard).
 */
export function rowFocus (had, was, now) {
  const [, kind, id] = /^(c[of]:)(.*)$/.exec(had) || []
  if (!kind || now.includes(id)) return had
  const at = was.indexOf(id)
  const next = was.slice(at + 1).find(x => now.includes(x)) ?? now.at(-1)
  return next === undefined ? 'controls' : kind + next
}
