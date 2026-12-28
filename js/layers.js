// What Back closes: a sheet or a view over the page has a history entry of its own, of the same address, while it is open.
// However it closes, its entry goes with it. One left behind (another page came while it was open, a reload) is stepped
// over when it is met. history: the window's or a stand-in; later: setTimeout.

const at = history => history.state?.moteLayer || 0

export function createLayers (history, later = fn => setTimeout(fn, 0)) {
  const open = [] // how each is closed, the topmost last; the n-th stands on the entry with moteLayer n
  let left = 0 // entries of closed layers still to go back from
  if (at(history)) history.go(-at(history)) // a reload with one open
  const goBack = () => {
    const n = left; left = 0
    // elsewhere already (an address opened in the same breath, a quicker Back): going back now would undo that
    if (n && at(history) === open.length + n) history.go(-n); else settle()
  }
  const settle = () => {
    const to = at(history)
    if (to > open.length) return history.back()
    while (open.length > to) open.pop()()
  }
  return {
    /** close(): closes it, and may call shut. Opened again while open: nothing. */
    open (close) {
      if (open.includes(close)) return
      open.push(close)
      if (left && at(history) >= open.length) left-- // the entry of the one just closed serves
      else history.pushState({ ...history.state, moteLayer: open.length }, '')
    },
    /** It closed by other means than Back. What was opened over it closes too. */
    shut (close) {
      const n = open.indexOf(close)
      if (n < 0) return
      const over = open.splice(n)
      if (!left) later(goBack)
      left += over.length
      for (const c of over.slice(1).reverse()) c()
    },
    /** On popstate. */
    popped () {
      if (!left) settle() // else goBack looks, in a moment
    }
  }
}
