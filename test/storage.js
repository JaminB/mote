// An in-memory localStorage: quota in characters, and a write that can be made to fail (a killed tab).
export class MemStorage {
  constructor () { this.m = new Map(); this.quota = Infinity; this.failAt = null; this.writes = 0 }
  get length () { return this.m.size }
  key (i) { return [...this.m.keys()][i] ?? null }
  getItem (k) { return this.m.has(k) ? this.m.get(k) : null }
  setItem (k, v) {
    this.writes++
    if (this.failAt != null && this.writes >= this.failAt) throw new Error('killed')
    const used = [...this.m].reduce((n, [kk, vv]) => n + (kk === k ? 0 : vv.length), 0)
    if (used + String(v).length > this.quota) throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' })
    this.m.set(k, String(v))
  }

  removeItem (k) { this.m.delete(k) }
}
