import { MARKS, TEXTS } from '../js/markstore.js'

export function database () {
  const stores = new Map([MARKS, TEXTS].map(s => [s, new Map()]))
  let queue = Promise.resolve()
  const db = { stores, fail: null, txs: 0 }
  db.get = async (s, k) => structuredClone(stores.get(s).get(k))
  db.tx = (names, mode, fn) => {
    const run = async () => {
      db.txs++
      if (db.fail) throw db.fail
      const writes = []
      const look = (s, k) => { const w = writes.findLast(x => x[0] === s && x[1] === k); return w ? w[2] : stores.get(s).get(k) }
      const out = await fn({
        get: async (s, k) => structuredClone(look(s, k)),
        put: async (s, k, v) => { if (mode === 'readonly') throw new Error('readonly'); writes.push([s, k, structuredClone(v)]) },
        del: async (s, k) => { writes.push([s, k, undefined]) },
        keys: async s => [...stores.get(s).keys()]
      })
      for (const [s, k, v] of writes) if (v === undefined) stores.get(s).delete(k); else stores.get(s).set(k, v)
      return out
    }
    const p = queue.then(run, run)
    queue = p.catch(() => {})
    return p
  }
  return db
}
