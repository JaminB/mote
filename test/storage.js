// What Chrome and Edge throw from 138 on when storage is full: a class of its own whose `quota` is read-only.
export class QuotaExceededError extends Error {
  constructor (message = 'The quota has been exceeded.') { super(message) }
  get name () { return 'QuotaExceededError' }
  get code () { return 22 }
  get quota () { return null }
  get requested () { return null }
}

// An in-memory localStorage: quota in characters, and a write that can be made to fail (a killed tab).
export class MemStorage {
  constructor () { this.m = new Map(); this.quota = Infinity; this.failAt = null; this.writes = 0 }
  get length () { return this.m.size }
  key (i) { return [...this.m.keys()][i] ?? null }
  getItem (k) { return this.m.has(k) ? this.m.get(k) : null }
  setItem (k, v) {
    this.writes++
    if (this.failAt != null && this.writes >= this.failAt) throw new Error('killed')
    let used = String(v).length
    for (const [kk, vv] of this.m) if (kk !== k) used += vv.length
    if (used > this.quota) throw new QuotaExceededError()
    this.m.set(k, String(v))
  }

  removeItem (k) { this.m.delete(k) }
}
