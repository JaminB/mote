import { describe, it, expect } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { code, versionOf, keysOf, note, open } from '../scripts/app-release.mjs'

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
function pair (type = 'ed25519') {
  const { publicKey, privateKey } = generateKeyPairSync(type)
  return { pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'), pem: privateKey.export({ format: 'pem', type: 'pkcs8' }) }
}
const mine = pair()
const apk = Buffer.from('not really an app')
const signed = note(apk, '0.2.0', '2026-12-03', mine.pem)

describe('scripts/app-release.mjs', () => {
  it('a version code rises with the version, and what is no version has none', () => {
    const all = ['0.0.1', '0.1.0', '0.1.1', '0.2.0', '0.999.999', '1.0.0', '1.2.3', '999.999.999'].map(code)
    expect(all).toEqual([...all].sort((a, b) => a - b))
    expect(code('1.2.3')).toBe(1002003)
    expect(all.at(-1)).toBeLessThan(2100000000) // Google Play's most
    for (const v of ['', '0.0.0', '1.2', '1.2.3.4', '01.2.3', '1.2.1000', 'v1.2.3', '1.2.3\n', '1.2.3-beta']) expect(code(v)).toBe(null)
    expect(code(versionOf(read('android/app/build.gradle.kts')))).toBeGreaterThan(0)
    expect(versionOf('')).toBe(null)
  })
  it('a note says what it is about to who has the key', () => {
    expect(open(signed, [pair().pub, mine.pub])).toEqual({ version: '0.2.0', code: 2000, date: '2026-12-03', size: apk.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
  })
  it('refuses another key, no key, and each change', () => {
    expect(open(signed, [])).toBe(null)
    expect(open(signed, [pair().pub])).toBe(null)
    for (const [a, b] of [['version 0.2.0', 'version 0.3.0'], ['size 1', 'size 2'], ['date 2026', 'date 2025'], ['ed25519 ', 'ed25518 '], ['mote-app', 'mote-bridge'], ['.apk\n', '.apk\n\n'], ['.apk\n', '.apk']]) {
      const other = signed.replace(a, b)
      expect(other).not.toBe(signed)
      expect(open(other, [mine.pub])).toBe(null)
    }
    expect(open('', [mine.pub])).toBe(null)
  })
  it('takes a real day in one form, and signed lines for later only at the end and only as x-', () => {
    for (const d of ['', undefined, '2026-02-30', '2026-13-01', '2026-1-01', '3 December', '2026-12-03T00:00Z']) expect(() => note(apk, '0.2.0', d, mine.pem)).toThrow('no day')
    const again = change => { const t = change(signed.slice(signed.indexOf('\n') + 1)); return open(`ed25519 ${sign(null, Buffer.from(t), mine.pem).toString('hex')}\n${t}`, [mine.pub]) }
    expect(again(t => t)).toEqual(open(signed, [mine.pub]))
    expect(again(t => t + 'x-later something\nx-2 b\n')).toEqual(open(signed, [mine.pub]))
    for (const change of [t => t + 'more\n', t => t + 'x-a\n', t => t + 'x-a b', t => t + 'x-A b\n', t => t + 'x-a b\nmore\n', t => 'x-a b\n' + t, t => t.replace('2026-12-03', '2026-02-30'), t => t.replace('date 2026-12-03\n', '')]) expect(again(change)).toBe(null)
  })
  it('writes such lines, and no note longer than the app takes', () => {
    const longer = more => note(apk, '0.2.0', '2026-12-03', mine.pem, more)
    expect(open(longer(['x-later something', 'x-2 b']), [mine.pub])).toEqual(open(signed, [mine.pub]))
    for (const l of ['later', 'x-a', 'x-a b\nsize 1', '']) expect(() => longer([l])).toThrow('x-<name>')
    const line = 'x-a ' + 'b'.repeat(95) // a hundred bytes with its end
    const fits = Array(Math.floor((4096 - signed.length) / 100)).fill(line)
    const left = 4096 - signed.length - fits.length * 100
    const full = left < 6 ? [...fits.slice(1), 'x-a ' + 'b'.repeat(95 + left)] : [...fits, 'x-a ' + 'b'.repeat(left - 5)]
    expect(longer(full)).toHaveLength(4096)
    expect(open(longer(full), [mine.pub])).toEqual(open(signed, [mine.pub]))
    const over = [...full.slice(0, -1), full.at(-1) + 'b']
    expect(() => longer(over)).toThrow('longer than 4096')
    const text = signed.slice(signed.indexOf('\n') + 1) + over.map(l => l + '\n').join('')
    expect(open(`ed25519 ${sign(null, Buffer.from(text), mine.pem).toString('hex')}\n${text}`, [mine.pub])).toBe(null)
  })
  it('makes no note without a version or with another kind of key', () => {
    expect(() => note(apk, '0.2', '2026-12-03', mine.pem)).toThrow('no version')
    expect(() => note(apk, '0.2.0', '2026-12-03', pair('ed448').pem)).toThrow('no Ed25519 key')
  })
  it('reads keys one a line, and there is none before the owner has made one or it is a whole one', () => {
    expect(keysOf(`# ${mine.pub}\n\n${mine.pub}\r\nabc\n`)).toEqual([mine.pub])
    const lines = read('android/release-keys.txt').split('\n').filter(l => l && !l.startsWith('#'))
    expect(keysOf(read('android/release-keys.txt'))).toHaveLength(lines.length)
  })
  it('every release build asks for its key, the one of an app without flavors too', () => {
    const named = /Regex\("(pre[^"]+)"\)\.matches/.exec(read('android/app/build.gradle.kts'))[1].replaceAll('\\\\', '\\')
    for (const task of ['preReleaseBuild', 'preSomeReleaseBuild']) expect(task).toMatch(new RegExp(`^${named}$`))
  })
  it('the certificate, once there is one, stands in the docs for people to compare', () => {
    const shown = read('docs/getting-started.md').replace(/:/g, '').toLowerCase() // written with colons, as phones show it
    for (const cert of keysOf(read('android/release-cert.txt'))) expect(shown).toContain(cert)
  })
  it('the app has the bridge\'s version; a fix of the app alone may be ahead in the last number', () => {
    const app = versionOf(read('android/app/build.gradle.kts')).split('.').map(Number)
    const bridge = /^version = "([^"]+)"$/m.exec(read('bridge/Cargo.toml').replace(/\r/g, ''))[1].split('.').map(Number)
    expect(app.slice(0, 2)).toEqual(bridge.slice(0, 2))
    expect(app[2]).toBeGreaterThanOrEqual(bridge[2])
  })
  it('the workflow gives the keys to the last job alone, and never takes the place of the bridge\'s newest release', () => {
    const w = read('.github/workflows/android-release.yml')
    const [before, publish] = w.split('\n  publish:\n')
    expect(before).not.toMatch(/secrets\.|contents: write|^\s+environment:/m)
    expect(publish).toContain('environment: app-release')
    expect(publish).toContain("startsWith(github.ref, 'refs/tags/app-v')")
    expect(publish).not.toMatch(/gradlew|cargo|npm |\/cache|-cache@|cache: (?!false)/)
    for (const [, by] of publish.matchAll(/uses: \S+@(\S+)/g)) expect(by).toMatch(/^[0-9a-f]{40}$/)
    expect(publish).toContain('persist-credentials: false')
    // no step has a key and the right to write at once, nor the job as a whole
    const [job, ...steps] = publish.split(/\n {6}- /)
    expect(job).not.toMatch(/GH_TOKEN|github\.token|secrets\./)
    for (const s of steps) if (/secrets\./.test(s)) expect(s).not.toMatch(/GH_TOKEN|github\.token/)
    expect(steps.filter(s => s.includes('github.token')).map(s => s.match(/run: (.*)/)[1])).toEqual(['node scripts/app-publish.mjs look "$V" out', 'node scripts/app-publish.mjs out "$V" out'])
    expect(publish.indexOf('sha256sum --check')).toBeLessThan(publish.indexOf('secrets.'))
    expect(w).not.toMatch(/uses: (?:Swatinem\/rust-cache|actions\/cache)|cache: gradle/)
  })
})
