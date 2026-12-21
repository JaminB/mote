'use strict'

/** Runs at most `limit` jobs at a time; run(job, true) goes before the jobs that are waiting. */
function makeQueue (limit) {
  let active = 0
  const waiting = []
  const next = () => {
    if (active >= limit || !waiting.length) return
    active++
    const { job, resolve, reject } = waiting.shift()
    Promise.resolve().then(job).then(resolve, reject).finally(() => { active--; next() })
  }
  return {
    run (job, first) {
      return new Promise((resolve, reject) => {
        waiting[first ? 'unshift' : 'push']({ job, resolve, reject })
        next()
      })
    }
  }
}

module.exports = { makeQueue }
