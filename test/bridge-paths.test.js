// scripts/bridge-paths.mjs: the release builds' flags, the check of the built program, and that the workflow uses both.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildEnv, named } from '../scripts/bridge-paths.mjs'

const yml = readFileSync(new URL('../.github/workflows/bridge-release.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n')

describe('buildEnv', () => {
  const home = '/home/ci/.cargo'
  const registries = [home + '/registry/src/index.crates.io-1949cf8c6b5b557f']

  it('cuts the registry and the git checkouts, and sets nothing else', () => {
    expect(buildEnv('x86_64-unknown-linux-musl', { home, sep: '/', registries })).toEqual({
      RUSTFLAGS: `--remap-path-prefix=${registries[0]}=r --remap-path-prefix=/home/ci/.cargo/git/checkouts=g`
    })
  })
  it('keeps the static C runtime on Windows, and trims the C files under both names', () => {
    const win = String.raw`C:\Users\ci\.cargo`
    const long = win + String.raw`\registry\src\index`
    const short = String.raw`C:\Users\ci\CARGO~1\registry\src\index`
    const env = buildEnv('x86_64-pc-windows-msvc', { home: win, sep: '\\', registries: [long], shorts: [short] })
    expect(env.RUSTFLAGS).toBe(`-C target-feature=+crt-static -C link-arg=/NODEFAULTLIB:libucrt.lib -C link-arg=/DEFAULTLIB:ucrt.lib --remap-path-prefix=${long}=r --remap-path-prefix=${win}\\git\\checkouts=g`)
    expect(env.CFLAGS_x86_64_pc_windows_msvc).toBe(`-d1trimfile:${long}\\ -d1trimfile:${short}\\`)
    const same = buildEnv('x86_64-pc-windows-msvc', { home: win, sep: '\\', registries: [long], shorts: [long] })
    expect(same.CFLAGS_x86_64_pc_windows_msvc).toBe(`-d1trimfile:${long}\\`)
  })
  it('refuses to go on without sources, or with a directory the flags cannot carry', () => {
    expect(() => buildEnv('x', { home, sep: '/', registries: [] })).toThrow('cargo fetch')
    expect(() => buildEnv('x', { home: '/a b', sep: '/', registries: ['/a b/r'] })).toThrow('space')
  })
})

describe('named', () => {
  it('counts a directory with either slash, and says nothing when there is none', () => {
    const p = Buffer.from('x/h/.cargo/registry/a\0\\h\\.cargo\\git/b\0/h/.cargo/git/c')
    expect(named(p, ['/h/.cargo'])).toEqual([['/h/.cargo', 2], ['\\h\\.cargo', 1]])
    expect(named(Buffer.from('r/tokio-1.54.2/src/lib.rs'), ['/h/.cargo'])).toEqual([])
  })
})

describe('bridge-release.yml', () => {
  it('makes the flags once, before every build, and checks what was built', () => {
    const flags = yml.indexOf('node ../scripts/bridge-paths.mjs env ${{ matrix.target }} | tee -a "$GITHUB_ENV"')
    const builds = [...yml.matchAll(/^ +cargo (?:ndk .*)?build --release --locked/gm)].map(m => m.index)
    const check = yml.indexOf('node ../scripts/bridge-paths.mjs check')
    expect(yml.indexOf('cargo fetch --locked')).toBeGreaterThan(0)
    expect(flags).toBeGreaterThan(yml.indexOf('cargo fetch --locked'))
    expect(builds).toHaveLength(5)
    for (const b of builds) {
      expect(b).toBeGreaterThan(flags)
      expect(b).toBeLessThan(check)
    }
    expect(check).toBeLessThan(yml.indexOf('actions/upload-artifact'))
  })
  it('sets RUSTFLAGS in no step: that would replace the ones made', () => {
    expect(yml).not.toMatch(/^\s*(?:CARGO_ENCODED_)?RUSTFLAGS\s*:/m)
    expect(yml).not.toContain('RUSTFLAGS=')
  })
})
