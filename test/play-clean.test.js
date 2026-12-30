import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { DRIVER, MARKS, found, problems, noteKeys } from '../scripts/play-clean.mjs'

const url = f => new URL('../' + f, import.meta.url)
const read = f => readFileSync(url(f), 'utf8')
const app = (...more) => [['AndroidManifest.xml', Buffer.from('watch.mote.app', 'utf16le')], ['classes.dex', Buffer.from('dex Lwatch/mote/app/MainActivity; Lwatch/mote/app/Extras;')], ...more]

describe('scripts/play-clean.mjs', () => {
  it('finds each mark wherever it is planted, in both kinds of text', () => {
    expect(problems(app())).toEqual([])
    for (const m of [...MARKS, ...DRIVER, 'a'.repeat(64)]) {
      for (const kind of ['utf8', 'utf16le']) {
        const file = ['classes2.dex', Buffer.from('x' + m + 'y', kind)]
        expect(problems(app(file), false, [...MARKS, ...DRIVER, 'a'.repeat(64)]).length).toBeGreaterThan(0)
        expect(found([file], [m])).toEqual([[m, 'classes2.dex']])
      }
    }
  })
  it('what is not the app proves nothing', () => {
    expect(problems([])).toHaveLength(1)
    expect(problems(app().slice(1))).toHaveLength(1)
    expect(problems([app()[0], ['classes.dex', Buffer.from('dex')]])).toHaveLength(1)
  })
  it('the app from GitHub must have each of them', () => {
    const all = Buffer.from(MARKS.join(' '))
    expect(problems(app(['classes2.dex', all]), true, MARKS)).toEqual([])
    expect(problems(app(), true, MARKS)).toHaveLength(MARKS.length)
  })
  it('the marks are what the updater is made of, and nothing the Play version is built from has one', () => {
    const files = dir => readdirSync(url(dir), { recursive: true, withFileTypes: true }).filter(e => e.isFile() && /\.(kt|xml)$/.test(e.name)).map(e => readFileSync(e.parentPath + '/' + e.name, 'utf8')).join('\n').replaceAll('.', '/')
    const updater = files('android/updater/src/main') + files('android/app/src/github')
    const others = files('android/core/src/main') + files('android/app/src/main') + files('android/app/src/play')
    for (const m of MARKS) {
      const at = m.replaceAll('.', '/')
      const name = /^watch\/mote\/app\/(\w+)$/.exec(at)?.[1]
      expect(updater).toMatch(new RegExp(name ? `class ${name}\\b` : at.replace(/\/$/, '')))
      expect(others).not.toContain(name ? `class ${name}` : at)
    }
    expect(noteKeys().every(k => /^[0-9a-f]{64}$/.test(k))).toBe(true)
  })
  it("the driver's marks are its own texts, and only the app from GitHub gets a library with it", () => {
    // a server, a page of rules and a name of each; an empty one would be found everywhere and say nothing
    expect(DRIVER.length).toBeGreaterThanOrEqual(3)
    for (const m of DRIVER) expect(m.length, DRIVER.join()).toBeGreaterThan(4)
    expect(problems(app(['lib/arm64-v8a/libmote_bridge_jni.so', Buffer.from(DRIVER[0])]))).toEqual([expect.stringContaining("a network's driver")])
    // the documents may name a network, and are no proof that a driver is there
    const page = ['assets/www/docs/bridge.md', Buffer.from(DRIVER.join(' '))]
    expect(problems(app(page))).toEqual([])
    expect(problems(app(page), true, DRIVER)).toHaveLength(DRIVER.length)
    const gradle = read('android/app/build.gradle.kts')
    expect(gradle).toContain('listOf("github", "play")')
    expect(gradle).toContain('jniLibs.directories.add(rootDir.resolve("native/$channel").path)')
    expect(gradle).not.toContain('resolve("native")')
  })
  it('only the app from GitHub is linked with it, and each workflow that builds the app looks', () => {
    const gradle = read('android/app/build.gradle.kts')
    expect(gradle.match(/project\(":updater"\)/g)).toHaveLength(1)
    expect(gradle).toMatch(/"githubImplementation"\(project\(":updater"\)\)/)
    for (const w of ['android.yml', 'android-release.yml']) {
      const text = read('.github/workflows/' + w)
      expect(text).toContain('node scripts/play-clean.mjs play-app')
      expect(text).toContain('node scripts/play-clean.mjs --must-have github-app')
    }
  })
})
