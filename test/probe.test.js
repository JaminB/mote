import { it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import '../js/swpolicy.js'

// probe.txt is what the bridge fetches through a proxy to see whether the proxy changes files.
const read = p => readFileSync(new URL('../' + p, import.meta.url))

it('the probe file has the hash the bridge knows', () => {
  const file = read('probe.txt')
  const rust = read('bridge/src/egress/tamper.rs').toString().split('#[cfg(test)]')[0]
  const row = rust.match(/host: "mote\.watch",\s*path: "\/probe\.txt",[^}]*?sha256: Some\(\s*"([0-9a-f]{64})",?\s*\),\s*len: (\d+)/)
  expect(row, 'the row of mote.watch in TARGETS').toBeTruthy()
  // bridges in use know this hash: the file never changes, a new text needs a new name
  expect(createHash('sha256').update(file).digest('hex')).toBe(row[1])
  expect(file.length).toBe(Number(row[2]))
})

it('the build ships it, and the service worker leaves it alone', () => {
  expect(read('scripts/build.mjs').toString()).toMatch(/const ENTRIES = \[[^\]]*'probe\.txt'/)
  const scope = 'https://mote.watch/'
  const d = globalThis.MoteSW.decide({ url: scope + 'probe.txt', method: 'GET', mode: 'no-cors', range: null }, scope)
  expect(d).toEqual({ handle: false, why: 'not-shell' })
})
