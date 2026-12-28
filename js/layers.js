// What Back closes: a sheet or a view over the page has a history entry of its own, of the same address, while it is open.
// However it closes, its entry goes with it. One left behind (another page came while it was open, a reload) is stepped
// over when it is met. history: the window's or a stand-in; later: setTimeout.
// A step back that this module asked for lands some time later: until its popstate, history.state is not to be trusted.

const at = history => history.state?.moteLayer || 0

export function createLayers (history, later = (fn, ms) => setTimeout(fn, ms)) {
  const open = [] // how each is closed, the topmost last; the n-th stands on the entry with moteLayer n
  let left = 0 // entries of closed layers still to go back from
  let due = false // goBack is about to look
  let going = null // the step under way
  let waits = [] // to be done once it landed
  const landed = () => { going = null; const all = waits; waits = []; return () => all.forEach(settled) }
  const settled = fn => { if (going) waits.push(fn); else fn() }
  const go = n => {
    const step = going = {}
    history.go(-n)
    // with nowhere to go there is no popstate
    later(() => { if (going === step) { const then = landed(); if (left) look(); then() } }, 1000)
  }
  const look = () => { if (!due) { due = true; later(goBack, 0) } }
  const goBack = () => {
    due = false
    if (going) return // popped looks again
    const n = left; left = 0
    // elsewhere already (an address opened in the same breath, a quicker Back): going back now would undo that
    if (n && at(history) === open.length + n) go(n); else settle()
  }
  const settle = () => {
    const to = at(history)
    if (to > open.length) return go(1)
    while (open.length > to) open.pop()()
  }
  if (at(history)) go(at(history)) // a reload with one open
  return {
    /** close(): closes it, and may call shut. Opened again while open: nothing. */
    open (close) {
      if (open.includes(close)) return
      open.push(close)
      if (left && at(history) >= open.length) left-- // the entry of the one just closed serves
      else history.pushState({ ...history.state, moteLayer: open.length }, '')
    },
    /** Is it open, with an entry of its own? */
    has: close => open.includes(close),
    /** It closed by other means than Back. What was opened over it closes too, but for those whose close is in stay. */
    shut (close, stay = []) {
      const n = open.indexOf(close)
      if (n < 0) return
      const over = open.splice(n).slice(1)
      open.push(...over.filter(c => stay.includes(c)))
      const shut = over.filter(c => !stay.includes(c))
      left += 1 + shut.length
      look()
      for (const c of shut.reverse()) c()
    },
    /** On popstate. */
    popped () {
      const then = landed()
      if (left) look(); else settle()
      then()
    },
    /** Do this now, or once the step back under way has landed: an address opened before that would be undone by it. */
    settled
  }
}
