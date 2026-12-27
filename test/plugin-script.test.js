// scripts/plugin.mjs, the command-line tool: run as a program, against plugin directories made here.
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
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

// Starting a program is the slow part, seconds each on a busy PC, and nothing here can make it faster.
const SLOW = { timeout: 60_000 }
describe('scripts/plugin.mjs pack', SLOW, () => {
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

// Security review #7: a symbolic link in a plugin directory is never followed (where the OS lets us make one)
describe('scripts/plugin.mjs and symbolic links', SLOW, () => {
  it('refuses to pack a plugin whose listed file is a link', () => {
    const dir = pluginDir('linked')
    const secret = join(scratch, 'secret.txt')
    writeFileSync(secret, 'not for the package')
    try { symlinkSync(secret, join(dir, 'notes.txt')) } catch { return } // no right to make links here (Windows without developer mode)
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ ...manifest, files: ['main.js', 'notes.txt'] }))
    let out = ''
    try { execFileSync(process.execPath, [tool, 'pack', dir, join(scratch, 'linked.zip')], { stdio: 'pipe' }) } catch (e) { out = String(e.stdout) + String(e.stderr) }
    expect(out).toMatch('symbolic link')
    expect(out).not.toMatch('not for the package')
    expect(existsSync(join(scratch, 'linked.zip'))).toBe(false)
  })
})

// CodeRabbit on 572b795: a fixtures/ that is itself a link was followed, and a refused fixture read was
// retried without the check
describe('scripts/plugin.mjs: fixtures are read only through the plugin directory', SLOW, () => {
  const run = args => { try { execFileSync(process.execPath, [tool, ...args], { stdio: 'pipe' }); return '' } catch (e) { return String(e.stdout) + String(e.stderr) } }
  it('refuses a fixtures/ directory that is a link, when listing and when running one', () => {
    const dir = pluginDir('linkedfixtures')
    const outside = join(scratch, 'elsewhere')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'x.json'), '{"secret":"not for the tool"}')
    try { symlinkSync(outside, join(dir, 'fixtures'), 'junction') } catch { return }
    const listed = run(['validate', dir])
    expect(listed).toMatch('symbolic link')
    expect(listed).not.toMatch('not for the tool')
    const one = run(['dry-run', dir, 'x.json'])
    expect(one).toMatch('symbolic link')
    expect(one).not.toMatch('not for the tool')
  })
  it('a fixture file that is a link is refused, never read some other way', () => {
    const dir = pluginDir('linkedfixture')
    mkdirSync(join(dir, 'fixtures'), { recursive: true })
    const outside = join(scratch, 'secret-fixture.json')
    writeFileSync(outside, '{"secret":"not for the tool"}')
    try { symlinkSync(outside, join(dir, 'fixtures', 'y.json')) } catch { return }
    const out = run(['dry-run', dir, join(dir, 'fixtures', 'y.json')])
    expect(out).toMatch('symbolic link')
    expect(out).not.toMatch('not for the tool')
  })
})
