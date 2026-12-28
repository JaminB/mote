import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { MARKS, IS_BRIDGE, releaseKeys, problems } from '../scripts/no-updater.mjs'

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
  it('the app asks for the bridge without it, and both workflows look', () => {
    expect(read('android/bridge-jni/Cargo.toml')).toMatch(/^mote-bridge = \{ path = "\.\.\/\.\.\/bridge", default-features = false \}$/m)
    for (const w of ['android.yml', 'android-bridge.yml']) expect(read('.github/workflows/' + w)).toContain('node ../scripts/no-updater.mjs ../android/native/*/libmote_bridge_jni.so')
  })
})
