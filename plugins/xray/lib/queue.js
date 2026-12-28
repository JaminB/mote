'use strict'
// One queue for every request: at most two at once (what Mote allows a plugin), what the user is waiting for before
// the library pass, and few enough a minute that neither Mote's limit nor the sites' are reached.

const WINDOW = 60000
const PER_MINUTE = 56 // Mote refuses the 61st in a minute
const PASS_PER_MINUTE = 38 // the library pass leaves room for the user, and stays under 40

/** run(job, first): `first` is a function, so a lookup the user opens moves ahead while it is waiting. */
function makeQueue ({ limit = 2, now = Date.now, later = setTimeout } = {}) {
  let active = 0
  let pausedUntil = 0
  let waking = false
  const waiting = []
  let starts = []

  function next () {
    while (active < limit && waiting.length) {
      const t = now()
      starts = starts.filter(x => x > t - WINDOW)
      const at = waiting.findIndex(w => w.first())
      const pick = at < 0 ? 0 : at
      const cap = at < 0 ? PASS_PER_MINUTE : PER_MINUTE
      const wait = Math.max(pausedUntil - t, starts.length >= cap ? starts[starts.length - cap] + WINDOW - t : 0)
      if (wait > 0) return wake(wait)
      const [{ job, resolve, reject }] = waiting.splice(pick, 1)
      active++
      starts.push(t)
      Promise.resolve().then(job).then(resolve, reject).finally(() => { active--; next() })
    }
  }
  function wake (ms) {
    if (waking) return
    waking = true
    later(() => { waking = false; next() }, Math.min(ms, 1000)) // looked at again soon: the user may have come
  }
  return {
    run (job, first = () => true) { return new Promise((resolve, reject) => { waiting.push({ job, first, resolve, reject }); next() }) },
    pause (ms) { pausedUntil = Math.max(pausedUntil, now() + ms) }
  }
}

module.exports = { makeQueue, PASS_PER_MINUTE, PER_MINUTE }
