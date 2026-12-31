import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { MARKS, IS_BRIDGE, releaseKeys, problems, missing } from '../scripts/no-updater.mjs'

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const lib = (...texts) => Buffer.from(['\x7fELF', IS_BRIDGE, ...texts, 'end'].join('\0'))

describe('scripts/no-updater.mjs', () => {
  it('finds each mark and each release key, and nothing in a bridge without them', () => {
    expect(releaseKeys().length).toBeGreaterThan(0)
    for (const m of [...MARKS, ...releaseKeys()]) expect(problems(lib('x' + m + 'y'))).toHaveLength(1)
    expect(problems(lib('mote-bridge', 'https://github.com/JaminB/mote'))).toEqual([])
  })
  it('a file that is not the bridge proves nothing', () => {
    expect(problems(Buffer.from('\x7fELF'))).toHaveLength(1)
  })
  it('the marks are what update.rs has, and no other file of the bridge that the app gets', () => {
    const updater = read('bridge/src/update.rs')
    for (const m of MARKS) expect(updater).toContain(m)
    expect(updater).toContain('include_str!("../release-keys.txt")')
    expect(read('bridge/src/api.rs')).toContain(IS_BRIDGE)
    const other = read('bridge/src/no_update.rs')
    for (const m of MARKS) expect(other).not.toContain(m)
  })
  it('a desktop program must have all of it, and one for two kinds of Mac twice', () => {
    const all = [...MARKS, ...releaseKeys()]
    const program = Buffer.from(all.join('\0'))
    const mac = (...halves) => Buffer.concat([Buffer.from('cafebabe00000002', 'hex'), ...halves])
    expect(missing(program)).toEqual([])
    expect(missing(mac(program, program))).toEqual([])
    expect(missing(mac(program, lib()))).toHaveLength(all.length)
    expect(missing(Buffer.alloc(0))).toHaveLength(all.length)
    for (const m of all) expect(missing(Buffer.from(all.filter(x => x !== m).join('\0')))).toHaveLength(1)
  })
  it('the desktop bridges are built with it, and the release looks before it hands them on', () => {
    expect(read('bridge/Cargo.toml')).toMatch(/^default = \["self-update", "networks", "drivers"\]$/m)
    const w = read('.github/workflows/bridge-release.yml')
    const builds = w.match(/^ +cargo (?:ndk .*)?build .*$/gm)
    expect(builds.length).toBeGreaterThanOrEqual(5)
    for (const b of builds) expect(b).not.toMatch(/ (--(no-default-|all-)?features|-F)\b/) // -Zbuild-std-features are the standard library's
    const look = w.indexOf('node ../scripts/no-updater.mjs --must-have')
    expect(look).toBeGreaterThan(w.lastIndexOf(builds.at(-1)))
    expect(look).toBeLessThan(w.indexOf('uses: actions/upload-artifact'))
  })
  it('the app asks for the bridge without it, and every workflow that builds it looks', () => {
    expect(read('android/bridge-jni/Cargo.toml')).toMatch(/^mote-bridge = \{ path = "\.\.\/\.\.\/bridge", default-features = false, features = \["drivers"\] \}$/m)
    for (const w of ['android.yml', 'android-bridge.yml', 'android-release.yml']) expect(read('.github/workflows/' + w)).toContain('node ../scripts/no-updater.mjs ../android/native/*/libmote_bridge_jni.so')
  })
})
