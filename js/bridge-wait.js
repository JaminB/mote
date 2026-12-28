// Six connections: a browser gives all of Mote's pages together six to one bridge (HTTP/1.1), counting the tabs out of
// sight and the pages it keeps to go back to. An events stream holds one for as long as it is open, so six of them
// leave none for a request, and every page then waits for ever. Two rules here, pure: which page holds a stream, and
// how long anything waits. bridge.js carries both out.

export const READ_MS = 20000 // the bridge answers a read at once
export const WRITE_MS = 60000 // a change may wait for the disk or for another bridge
export const TOUCH_MS = 30000 // a page out of sight tells the bridge this often that it is there (bridge.js touch)
/** Has another tab told it a moment ago? Browsers run a hidden tab's timers once a minute at worst: 20 + 60 s is under the bridge's 90 s. */
export const toldLately = (heard, now) => heard > 0 && now - heard < 20000
export const FIND_MS = 100000 // file details from peers: the bridge itself gives up after 60 s
export const BOOT_MS = 3000 // the first view is drawn after this, with or without the bridge's answer

/** Does this page hold the events stream? away: the browser put it aside (bfcache); busy: it plays, or a phone controls it. */
export const holdsStream = ({ hidden = false, busy = false, away = false } = {}) => !away && (!hidden || busy)

/**
 * Files this page handed to the browser's download manager, which never says when it is done. While one may still be
 * fetched the page keeps its stream: a tab the browser froze sends nothing, but the bridge still counts an open stream.
 * add(hash, idx, length, now); waits(bytesOf, keeps, now): is one still missing data? bytesOf(hash) -> the bridge's bytes per file,
 * or null (not known: it waits). keeps: the bridge holds what it has without a page (not --no-cache); if not, a
 * complete file counts too. One that got nothing new for 10 minutes was cancelled, or finds no peers: it counts no more.
 */
export const IDLE_SAVE_MS = 10 * 60000
export function handOvers () {
  const files = new Map()
  return {
    add (hash, idx, length, now) { files.set(hash + ':' + idx, { hash, idx, length, had: -1, since: now }) },
    waits (bytesOf, keeps, now) {
      for (const [k, f] of files) {
        const has = bytesOf(f.hash)?.[f.idx] ?? f.had
        if (has !== f.had) { f.had = has; f.since = now }
        if ((keeps && has >= f.length) || now - f.since >= IDLE_SAVE_MS) files.delete(k)
      }
      return files.size > 0
    }
  }
}

/** The words for a request that got no answer. write: it may have been done all the same. */
export const waitWords = write => write
  ? 'The bridge did not answer. It may have done it all the same: look before you try again.'
  : 'The bridge did not answer. Try again; if Mote is open in many windows, close some.'

/**
 * go(signal, beat) -> a request, given up after ms of silence with waitWords: each beat() starts the time again, so a
 * large answer that keeps coming is never cut off. outer: the caller's own AbortSignal, whose reason is
 * passed on as it is.
 */
export async function bounded (go, ms, { write = false, outer = null, timers = globalThis } = {}) {
  const ctl = new AbortController()
  let late = false
  const stop = () => ctl.abort(outer.reason)
  if (outer?.aborted) stop(); else outer?.addEventListener('abort', stop, { once: true })
  const arm = () => timers.setTimeout(() => { late = true; ctl.abort() }, ms)
  let t = arm()
  const beat = () => { timers.clearTimeout(t); if (!ctl.signal.aborted) t = arm() }
  try { return await go(ctl.signal, beat) } catch (e) {
    throw late ? Object.assign(new Error(waitWords(write)), { late: true }) : e
  } finally { timers.clearTimeout(t); outer?.removeEventListener('abort', stop) }
}

/** Does one of these ({ hash }, or null) already read its torrent? One that still waits for the file list has nothing a switch
 * to the bridge would break, and may wait for ever without it. live: hash -> the page's torrent. */
export const underWay = (shown, live) => shown.some(x => !!x && !!live.get(x.hash)?.ready)

/** May the page look for its bridge, and switch to it? waits: the open dialog itself waits for the bridge (a scanned link). */
export const mayLook = ({ busy = false, typing = false, dialog = false, waits = false }) => !busy && !typing && (!dialog || waits)

/** Looks every half second: true as soon as may() allows it, false once same() no longer holds (the page moved on). */
export async function whenFree (may, same, timers = globalThis) {
  for (;;) {
    if (!same()) return false
    if (may()) return true
    await new Promise(resolve => timers.setTimeout(resolve, 500))
  }
}

/** Resolves when p settles or after ms, whichever is first: what came later is drawn when it comes. */
export const soon = (p, ms = BOOT_MS, timers = globalThis) => new Promise(resolve => {
  const t = timers.setTimeout(resolve, ms)
  const done = () => { timers.clearTimeout(t); resolve() }
  p.then(done, done)
})

/* ---- looking for a paired bridge that has not answered ---- */

export const FIRST_MS = 1500 // the page opens after this without the bridge
export const LOOK_MS = 30000 // a look afterwards waits this long: a busy disk can hold the first answer back for many seconds
const GAPS = [0, 1000, 2000, 4000, 8000]
/** ms before look number n (from 0): soon at first, then every 15 s for as long as the page is in sight. */
export const lookGap = n => GAPS[n] ?? 15000
export const LOOK_TEXT = {
  pill: 'looking…',
  title: 'Looking for the bridge. Select for bridge setup.',
  line: 'Looking for the bridge…',
  silent: 'The bridge has not answered yet. Mote keeps looking and switches to it by itself.',
  join: 'Leave this open: it goes on by itself.',
  tabs: ' Close other Mote tabs if this stays.',
  held: 'Mote looks for the bridge again when what plays or downloads here is over.'
}
const lookLine = waited => (waited < 60000 ? LOOK_TEXT.line : LOOK_TEXT.silent) + (waited < 20000 ? '' : LOOK_TEXT.tabs)
/** The words while a paired page has no bridge. held: something plays or downloads in this page, which a switch would break;
 * refused: what to say when it answers and refuses this address (oldbridge.js), '' when it does not;
 * silent: said after a while instead of the lines for a browser (inside the Android app). */
export const lookWords = ({ waited = 0, held = false, refused = '', silent = '' } = {}) => held ? LOOK_TEXT.held : refused || (silent && waited >= 20000 ? silent : lookLine(waited))

/**
 * Looks for the paired bridge until it is there. io: { paired(), connected(), blocked() -> not now (out of sight, or
 * something is going on here), look() -> Promise<found>, changed() (say it again) }. An unpaired page never looks.
 */
export function createLooker (io, timers = globalThis) {
  let on = false; let since = 0; let n = 0; let wake = null
  const pause = ms => new Promise(resolve => {
    const t = timers.setTimeout(done, ms)
    function done () { timers.clearTimeout(t); wake = null; resolve() }
    wake = done
  })
  const wanted = () => !io.connected() && io.paired()
  return {
    get on () { return on },
    waited: () => on ? Date.now() - since : 0,
    /** At once: the tab is in sight again, the browser is online again, or what played is over. */
    wake () { n = 0; wake?.() },
    async start () {
      if (on || !wanted()) return
      on = true; since = Date.now(); n = 0
      io.changed()
      while (wanted()) {
        await pause(io.blocked() ? 1000 : lookGap(n))
        if (!wanted()) break
        if (io.blocked()) n = 0; else { n++; await io.look() } // over: looked for at once
        io.changed()
      }
      on = false
      io.changed()
    }
  }
}
