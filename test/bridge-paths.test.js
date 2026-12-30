// scripts/bridge-paths.mjs: the release builds' flags, the check of the built program, and that the workflow uses both.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildEnv, named, privateDirs } from '../scripts/bridge-paths.mjs'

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
  it('gives the standard library\'s sources a short name, for a program built with them', () => {
    const sysroot = '/home/ci/.rustup/toolchains/1'
    expect(buildEnv('x86_64-unknown-linux-musl', { home, sep: '/', registries, sysroot }).RUSTFLAGS)
      .toContain(` --remap-path-prefix=${sysroot}/lib/rustlib/src/rust=s `)
    expect(() => buildEnv('x', { home, sep: '/', registries, sysroot: '/a b' })).toThrow('space')
  })
  describe('the linking of a released program', () => {
    const of = (target, sysroot = '/t') => buildEnv(target, { home, sep: '/', registries, sysroot })
    const links = env => env.RUSTFLAGS.split(' -C ').join('\n-C ').split(/\s(?=--remap)|\n/).filter(f => !f.startsWith('--remap'))
    const linux = ['-C link-arg=-fuse-ld=lld', '-C link-arg=-Wl,--icf=safe', '-C link-arg=-Wl,--build-id=none', '-C force-unwind-tables=no']

    it('packs, folds and drops the unwind tables on Linux x64, in the C code too', () => {
      const env = of('x86_64-unknown-linux-musl')
      expect(links(env)).toEqual([...linux, '-C link-arg=-Wl,-z,pack-relative-relocs'])
      expect(env.CFLAGS_x86_64_unknown_linux_musl).toBe('-fno-asynchronous-unwind-tables -fno-unwind-tables')
    })
    it('does the same on Linux arm64 without the packing', () => {
      const env = of('aarch64-unknown-linux-musl')
      expect(links(env)).toEqual(linux)
      expect(env.CFLAGS_aarch64_unknown_linux_musl).toBe('-fno-asynchronous-unwind-tables -fno-unwind-tables')
    })
    it('keeps Android\'s unwind tables: it unwinds', () => {
      const env = of('aarch64-linux-android')
      expect(links(env)).toEqual(['-C link-arg=-Wl,--pack-dyn-relocs=android', '-C link-arg=-Wl,--icf=safe'])
      expect(Object.keys(env)).toEqual(['RUSTFLAGS'])
    })
    it('only drops the unwind tables on macOS', () => {
      expect(links(of('universal-apple-darwin'))).toEqual(['-C force-unwind-tables=no'])
    })
    it('adds nothing to the app\'s library', () => {
      for (const target of ['aarch64-linux-android', 'x86_64-linux-android', 'x86_64-unknown-linux-musl']) {
        const env = buildEnv(target, { home, sep: '/', registries })
        expect(env.RUSTFLAGS).not.toContain('-C ')
        expect(Object.keys(env)).toEqual(['RUSTFLAGS'])
      }
    })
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

describe('privateDirs', () => {
  it('looks for cargo\'s directory, the toolchain\'s and the workspace, under both names', () => {
    expect(privateDirs({ home: 'c', sysroot: 't' })).toEqual(['c', 't'])
    expect(privateDirs({ home: 'c', sysroot: 't', workspace: 'w', short: d => d + '~1' })).toEqual(['c', 'c~1', 't', 't~1', 'w'])
  })
})

describe('bridge-release.yml', () => {
  it('makes the flags once, before every build, and checks what was built', () => {
    const flags = yml.indexOf('node ../scripts/bridge-paths.mjs env ${{ matrix.target }} --program | tee -a "$GITHUB_ENV"')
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
  it('builds every released file with a standard library of its own, on one named compiler', () => {
    expect(yml).toMatch(/^ {2}RUST: '\d+\.\d+\.\d+'$/m)
    expect(yml).not.toContain('rust-toolchain@stable')
    expect([...yml.matchAll(/toolchain: \$\{\{ env\.RUST \}\}/g)].length).toBeGreaterThanOrEqual(2)
    const builds = yml.match(/^ +cargo (?:ndk .*)?build .*$/gm)
    for (const b of builds) expect(b).toMatch(/-Zbuild-std=std,.*-Zbuild-std-features=optimize_for_size/)
    // Android unwinds (CARGO_PROFILE_RELEASE_PANIC), the others do not carry the code for it
    for (const b of builds) expect(b.includes('panic_unwind')).toBe(b.includes('cargo ndk'))
  })
  it('sets RUSTFLAGS in no step: that would replace the ones made', () => {
    expect(yml).not.toMatch(/^\s*(?:CARGO_ENCODED_)?RUSTFLAGS\s*:/m)
    expect(yml).not.toContain('RUSTFLAGS=')
  })
})
