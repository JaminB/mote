// Tells the bridge which files were watched to the end (PUT /t/{hash}/watched, bridge/API.md), as this page's
// library marks them: there the bridge keeps its own record, so that a full cache can make room by what was
// watched. Nothing is sent twice: a word that does not arrive leaves the file "not watched", which only keeps it.
// Pure; bridge.js sends, and asks first whether the bridge takes it.

export const MAX_FILES = 5000 // store/watched.rs: the bridge refuses more in one request

/** send(hash, files, watched) -> a promise. The answer is told(hash, idx, on): the last word for a file wins. */
export function watchTeller (send) {
  let due = new Map() // hash -> Map(idx -> on)
  let busy = false
  async function pump () {
    busy = true
    await null // what one press marks (a whole show) goes together
    while (due.size) {
      const now = due
      due = new Map()
      for (const [hash, files] of now) {
        for (const on of [false, true]) {
          const all = [...files].filter(f => f[1] === on).map(f => f[0]).sort((a, b) => a - b)
          for (let i = 0; i < all.length; i += MAX_FILES) {
            try { await send(hash, all.slice(i, i + MAX_FILES), on) } catch { /* it counts as not watched */ }
          }
        }
      }
    }
    busy = false
  }
  return (hash, idx, on) => {
    if (!due.has(hash)) due.set(hash, new Map())
    due.get(hash).set(+idx, !!on)
    if (!busy) pump()
  }
}
