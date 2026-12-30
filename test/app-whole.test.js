import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { DRIVER, MARKS, problems, noteKeys } from '../scripts/app-whole.mjs'

const url = f => new URL('../' + f, import.meta.url)
const read = f => readFileSync(url(f), 'utf8')
const lib = (text, abi = 'arm64-v8a') => [`lib/${abi}/libmote_bridge_jni.so`, Buffer.from(text)]
const app = (...more) => [['AndroidManifest.xml', Buffer.from('watch.mote.app', 'utf16le')], ['classes.dex', Buffer.from('dex Lwatch/mote/app/MainActivity; Lwatch/mote/app/Extras;')], ...more]

describe('scripts/app-whole.mjs', () => {
  const marks = [...MARKS, 'a'.repeat(64)]
  const whole = (kind = 'utf8') => app(['classes2.dex', Buffer.from(marks.join(' '), kind)], lib(DRIVER.join(' ')))
  it('accepts an app with every mark, in either kind of text', () => {
    for (const kind of ['utf8', 'utf16le']) expect(problems(whole(kind), marks)).toEqual([])
  })
  it('misses each mark of the updater', () => {
    expect(problems(app(lib(DRIVER.join(' '))), marks)).toHaveLength(marks.length)
  })
  it("misses a driver in any library, and is not satisfied by the page's documents", () => {
    const page = ['assets/www/docs/bridge.md', Buffer.from(DRIVER.join(' '))]
    const all = app(['classes2.dex', Buffer.from(marks.join(' '))], page)
    expect(problems(all, marks)).toEqual(["the bridge's library is not in it"])
    expect(problems([...all, lib(DRIVER.join(' ')), lib('no driver', 'x86_64')], marks)).toHaveLength(DRIVER.length)
  })
  it('what is not the app proves nothing', () => {
    expect(problems([])).toHaveLength(1)
    expect(problems(app().slice(1))).toHaveLength(1)
    expect(problems([app()[0], ['classes.dex', Buffer.from('dex')]])).toHaveLength(1)
  })
  it('the marks are what the updater is made of', () => {
    const files = dir => readdirSync(url(dir), { recursive: true, withFileTypes: true }).filter(e => e.isFile() && /\.(kt|xml)$/.test(e.name)).map(e => readFileSync(e.parentPath + '/' + e.name, 'utf8')).join('\n').replaceAll('.', '/')
    const updater = files('android/updater/src/main') + files('android/app/src/main')
    for (const m of MARKS) {
      const name = /^watch\/mote\/app\/(\w+)$/.exec(m)?.[1]
      expect(updater).toMatch(new RegExp(name ? `class ${name}\\b` : m.replaceAll('.', '/').replace(/\/$/, '')))
    }
    expect(noteKeys().every(k => /^[0-9a-f]{64}$/.test(k))).toBe(true)
  })
  it("the driver's marks are its own texts", () => {
    // a server, a page of rules and a name of each; an empty one would be found everywhere and say nothing
    expect(DRIVER.length).toBeGreaterThanOrEqual(3)
    for (const m of DRIVER) expect(m.length, DRIVER.join()).toBeGreaterThan(4)
  })
  it('the app is linked with the updater, and each workflow that builds it looks', () => {
    const gradle = read('android/app/build.gradle.kts')
    expect(gradle).toContain('implementation(project(":updater"))')
    expect(gradle).toContain('jniLibs.directories.add(rootDir.resolve("native").path)')
    for (const w of ['android.yml', 'android-release.yml']) expect(read('.github/workflows/' + w)).toContain('node scripts/app-whole.mjs app-unpacked')
  })
})
