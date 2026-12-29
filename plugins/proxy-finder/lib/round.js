'use strict'
// Asking the bridge: a round over new addresses, and those that passed again. One call at a time, as Mote wants it.

const { settle, heard, told, dueCheck, dueRate } = require('./book.js')

const MOST = { greet: 32, check: 8, rate: 1 } // addresses of one call
const PAUSE = 6000 // after "too many" or "still running"
const TRIES = 20
const STOPS = ['held', 'not-now'] // nothing can be tried now, so asking on is no use

/** Ends a round early; `word` says why (page.js has the sentence). */
class Stop extends Error { constructor (word) { super(word); this.word = word } }

/** ctx: { test(step, list), wait(ms), now(), alive(), book, m, count(what, n), changed() } */
async function ask (ctx, step, list) {
  for (let i = 0; ; i++) {
    if (!ctx.alive()) throw new Stop('stopped')
    try { return await ctx.test(step, list.map(({ host, port }) => ({ host, port }))) } catch (err) {
      const code = err && err.code
      if (code !== 'limit' || i >= TRIES) throw new Stop(['unavailable', 'activation', 'limit'].includes(code) ? code : 'failed')
      await ctx.wait(PAUSE)
    }
  }
}
/** One step for all of `list`, in calls of the size it takes. -> those for which `go` came back */
async function step (ctx, name, list, go) {
  const on = []
  for (let i = 0; i < list.length; i += MOST[name]) {
    const part = list.slice(i, i + MOST[name])
    const got = await ask(ctx, name, part)
    let word = null
    const mute = !heard(ctx.book, got, ctx.now())
    part.forEach((at, k) => {
      const r = got[k]
      const what = told(ctx.book, ctx.m, name, at, r, ctx.now(), mute)
      ctx.count(name, r.is, what, at)
      if (what === go) on.push(at)
      if (STOPS.includes(r.is)) word = r.is
    })
    await ctx.changed()
    if (word) throw new Stop(word)
  }
  return on
}

/** New addresses: each group of them goes through all steps before the next, so that the first results come soon. */
async function round (ctx, list) {
  const steps = ctx.m.steps
  for (let i = 0; i < list.length; i += MOST.greet) {
    let on = list.slice(i, i + MOST.greet)
    for (const s of steps) {
      if (s === 'rate') { const due = new Set(dueRate(ctx.book, ctx.m, ctx.now()).map(p => p.host)); on = on.filter(a => due.has(a.host)) }
      if (on.length) on = await step(ctx, s, on, s === 'greet' ? 'on' : 'pass')
    }
  }
}
/** One step for proxies that answered before. A bridge that knows of no greeting (it was started again, or it is a day ago) wants one first. */
async function known (ctx, name, list) {
  if (!list.length) return
  const cold = await step(ctx, name, list, 'greet')
  if (!cold.length) return
  const on = await step(ctx, 'greet', cold, 'on')
  if (on.length) await step(ctx, name, on, 'pass')
}
/** Those that passed and are due. */
async function again (ctx) {
  settle(ctx.book, ctx.now())
  const due = dueCheck(ctx.book, ctx.m, ctx.now())
  await known(ctx, 'check', due)
  if (!ctx.m.steps.includes('rate')) return
  const slow = dueRate(ctx.book, ctx.m, ctx.now())
  await known(ctx, 'rate', slow)
}

module.exports = { round, again, Stop }
