// An <audio> as far as decks.js uses it, and a clock whose timers run only when a test says so.
export const ranges = (...r) => ({ length: r.length, start: n => r[n][0], end: n => r[n][1] })

export class Deck extends EventTarget {
  volume = 1; currentTime = 0; duration = 200; ended = false; buffered = ranges([0, 200]); refuse = null; preservesPitch = true; defaultPlaybackRate = 1; playbackRate = 1; muted = false; readyState = 0; error = null; paused = true; attr = null; onloadedmetadata = null
  set src (v) { this.attr = v; this.readyState = 0 }
  get src () { return this.attr }
  removeAttribute () { this.attr = null }
  load () { this.readyState = 0; this.error = null }
  pause () { this.paused = true }
  async play () { this.paused = false; if (this.refuse) { this.paused = true; throw Object.assign(new Error('no'), { name: this.refuse }) } }
  say (type) { this.dispatchEvent(new Event(type)) }
}

/** run(ms, every, each): the time goes on in steps, each(seconds) before the timers of that step. */
export function standInClock () {
  let t = 1000; let n = 0
  const all = new Map()
  return {
    clock: () => t,
    timers: { setInterval: (fn, ms) => { all.set(++n, { fn, ms, at: t + ms }); return n }, clearInterval: id => { all.delete(id) } },
    get waiting () { return all.size },
    run (ms, every = 25, each = () => {}) {
      for (const end = t + ms; t < end;) {
        t += every; each(every / 1000)
        for (const [id, x] of [...all]) if (all.has(id) && t >= x.at) { x.at = t + x.ms; x.fn() }
      }
    }
  }
}
