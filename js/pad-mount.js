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
  return ['surf', vibrate && 'vibrate', 'name', paired && 'forget', install, 'help'].filter(Boolean)
}

/** Is this pairing one with the very Mote the remote is open in? own: the rooms that Mote hosts ([] at remote/). */
export const isOwn = (tv, own = []) => own.includes(tv?.room)
/** The Mote to start with: the first (last used) that is not this one, or null. */
export const firstMote = (tvs, own = []) => tvs.find(t => !isOwn(t, own)) || null
