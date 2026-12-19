// scripts/plugin.mjs, the command-line tool: run as a program, against plugin directories made here.
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const tool = fileURLToPath(new URL('../scripts/plugin.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'mote-plugin-script-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const manifest = { mote: 1, id: 'org.example.p', name: 'P', version: '1.0.0', description: 'd', author: 'a', license: 'MIT', main: 'main.js', files: ['main.js'], permissions: [] }
function pluginDir (name) {
  const dir = join(scratch, name)
  mkdirSync(dir)
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'main.js'), 'module.exports = {}')
  return dir
}

describe('scripts/plugin.mjs pack', () => {
  // the directory name becomes part of a file: URL; # and % must not be read as a fragment or an escape
  for (const name of ['my#plugin', 'p%41x', 'plain']) {
    it(`packs a plugin in a directory named ${name}`, () => {
      const dir = pluginDir(name)
      const out = join(scratch, name.replace(/\W/g, '_') + '.zip')
      execFileSync(process.execPath, [tool, 'pack', dir, out], { stdio: 'pipe' })
      expect(existsSync(out)).toBe(true)
    })
  }
})
