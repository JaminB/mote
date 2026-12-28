import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { MARKS, found, problems, noteKeys } from '../scripts/play-clean.mjs'

const url = f => new URL('../' + f, import.meta.url)
const read = f => readFileSync(url(f), 'utf8')
const app = (...more) => [['AndroidManifest.xml', Buffer.from('watch.mote.app', 'utf16le')], ['classes.dex', Buffer.from('dex Lwatch/mote/app/MainActivity; Lwatch/mote/app/Extras;')], ...more]

describe('scripts/play-clean.mjs', () => {
  it('finds each mark wherever it is planted, in both kinds of text', () => {
    expect(problems(app())).toEqual([])
    for (const m of [...MARKS, 'a'.repeat(64)]) {
      for (const kind of ['utf8', 'utf16le']) {
        const file = ['classes2.dex', Buffer.from('x' + m + 'y', kind)]
        expect(problems(app(file), false, [...MARKS, 'a'.repeat(64)]).length).toBeGreaterThan(0)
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
