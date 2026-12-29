// The file whose bytes and name a released bridge relies on, and who may carry it.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { readFileSync, readdirSync } from 'node:fs'
import { NAME, LENGTH, bytes } from '../scripts/speed-file.mjs'
import '../js/swpolicy.js'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

describe('the speed file', () => {
  it('is the one the bridge knows, and cannot be pressed smaller', () => {
    const b = bytes()
    expect(b.length).toBe(LENGTH)
    expect(gzipSync(b).length).toBeGreaterThan(LENGTH)
    const spec = /SPEED: File = File \{\s*path: "\/([^"]+)",\s*len: 256 \* 1024,\s*hash:\s*"([0-9a-f]{64})"/.exec(read('bridge/src/egress/tamper.rs'))
    expect(spec.slice(1)).toEqual([NAME, createHash('sha256').update(b).digest('hex')])
  })

  it('is on the site, and in no app: only the job that makes the site writes it', () => {
    const makes = readdirSync(new URL('../.github/workflows/', import.meta.url)).filter(f => read('.github/workflows/' + f).includes('speed-file.mjs'))
    expect(makes).toEqual(['ci.yml'])
    const ci = read('.github/workflows/ci.yml')
    const at = s => { const i = ci.indexOf(s); expect(i, s).toBeGreaterThan(0); return i }
    expect(at('npm run build')).toBeLessThan(at('node scripts/speed-file.mjs dist'))
    expect(at('node scripts/speed-file.mjs dist')).toBeLessThan(at('upload-pages-artifact'))
    expect(read('scripts/build.mjs')).not.toContain('speed')
    expect(read('package.json')).not.toContain('speed')
  })

  it('is never kept by the service worker', () => {
    const d = globalThis.MoteSW.decide({ url: 'https://mote.watch/' + NAME, method: 'GET', mode: 'cors', range: null }, 'https://mote.watch/')
    expect(d).toEqual({ handle: false, why: 'not-shell' })
  })
})
