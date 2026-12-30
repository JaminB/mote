// Keeps the build machine's directories out of the released bridge. No dependencies.
//
//   node scripts/bridge-paths.mjs env <target> [--program] >> "$GITHUB_ENV"   after `cargo fetch`: the build's RUSTFLAGS
//   node scripts/bridge-paths.mjs check <program> [--warn]   exits 1 when the program names cargo's directory, the toolchain's or the workspace
//
// --program: a released program, not the library in the Android app. Those builds compile the standard library
// themselves, from the toolchain's own directory, which gets a short name too.
//
// The compiler writes a crate's source path into the program at every place that can panic or log, each with cargo's
// whole directory in front. `r` stands for the registry's directory, `g` for the git checkouts. log.rs `src_tail` keeps
// such a path from its last `src` on, so bridge.log reads the same. `s` stands for the standard library's sources.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const WINDOWS = 'x86_64-pc-windows-msvc'

// No Visual C++ runtime to install (+crt-static), and the universal part of the C runtime taken from Windows, which
// has had it since Windows 10, instead of carried: the compiler's own part stays inside the program.
const WINDOWS_RUNTIME = ['-C target-feature=+crt-static', '-C link-arg=/NODEFAULTLIB:libucrt.lib', '-C link-arg=/DEFAULTLIB:ucrt.lib']

// What makes a released program smaller when it is linked, by target. Not for the app's library.
// --icf=safe: code that is twice in it is kept once, unless its address may be told apart (C code does that; `all`
// would not ask). The relocations of a program that may be loaded anywhere, packed: Linux's C library applies them
// itself at the start, Android's loader reads its own form. No unwind tables where a panic aborts, which is
// the Linux builds: a panic's line in bridge.log does not come from them. Not on macOS, where leaving them
// out saved one byte of the archive.
const LINUX = ['-C link-arg=-fuse-ld=lld', '-C link-arg=-Wl,--icf=safe', '-C link-arg=-Wl,--build-id=none', '-C force-unwind-tables=no']
const LINKING = {
  'x86_64-unknown-linux-musl': [...LINUX, '-C link-arg=-Wl,-z,pack-relative-relocs'],
  'aarch64-unknown-linux-musl': LINUX,
  'aarch64-linux-android': ['-C link-arg=-Wl,--pack-dyn-relocs=android', '-C link-arg=-Wl,--icf=safe']
}
const NO_C_TABLES = '-fno-asynchronous-unwind-tables -fno-unwind-tables' // the same for the C code (aws-lc)

// home: cargo's directory; registries: the directories the crates' sources are in; shorts: those by their Windows
// short names; sysroot: the toolchain's directory, for a released program only -> { name: value } for the environment.
// RUSTFLAGS set here replaces any other, so all of it is here.
export function buildEnv (target, { home, sep, registries, shorts = [], sysroot }) {
  if (!registries.length) throw new Error('no registry sources: run cargo fetch first')
  const std = sysroot ? [[sysroot, 'lib', 'rustlib', 'src', 'rust'].join(sep)] : []
  const all = [home, ...registries, ...shorts, ...std]
  if (all.some(d => /[\s=]/.test(d))) throw new Error('a space or = in cargo\'s directory: RUSTFLAGS cannot carry it')
  const win = target === WINDOWS
  const env = {
    RUSTFLAGS: [
      ...(win ? WINDOWS_RUNTIME : []),
      ...(sysroot ? LINKING[target] ?? [] : []),
      ...registries.map(d => `--remap-path-prefix=${d}=r`),
      ...std.map(d => `--remap-path-prefix=${d}=s`),
      `--remap-path-prefix=${[home, 'git', 'checkouts'].join(sep)}=g`
    ].join(' ')
  }
  if (sysroot && target.endsWith('-linux-musl')) env[`CFLAGS_${target.replaceAll('-', '_')}`] = NO_C_TABLES
  // aws-lc's C code names its files too. Its build cuts them itself except with Microsoft's compiler, which
  // it hands some files under their short names.
  if (win) env.CFLAGS_x86_64_pc_windows_msvc = [...new Set([...registries, ...shorts])].map(d => `-d1trimfile:${d}${sep}`).join(' ')
  return env
}

// How often the program names one of the directories, with either slash -> [[dir, count], ...], only those found
export function named (program, dirs) {
  const forms = new Set(dirs.flatMap(d => [d.replaceAll('\\', '/'), d.replaceAll('/', '\\')]))
  return [...forms].map(d => {
    let n = 0
    for (let at = program.indexOf(d); at >= 0; at = program.indexOf(d, at + d.length)) n++
    return [d, n]
  }).filter(([, n]) => n)
}

const cargoHome = () => resolve(process.env.CARGO_HOME || join(homedir(), '.cargo'))

// C:\Users\RUNNER~1\... ; the long name again on a disk without short names
function shortName (dir) {
  const line = `for %I in ("${dir}") do @echo %~sI`
  return execFileSync('cmd.exe', ['/d', '/c', line], { encoding: 'utf8', windowsVerbatimArguments: true }).trim()
}

const toolchain = () => execFileSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' }).trim()

// The directories of this machine that no released program may name
export function privateDirs ({ home, sysroot, workspace, short = d => d }) {
  return [...new Set([home, short(home), sysroot, short(sysroot), ...(workspace ? [workspace] : [])])]
}

function main ([what, arg, flag, ...rest]) {
  const home = cargoHome()
  if (what === 'env' && arg && (!flag || flag === '--program') && !rest.length) {
    const src = join(home, 'registry', 'src')
    const registries = readdirSync(src).map(n => join(src, n))
    const shorts = process.platform === 'win32' ? registries.map(shortName) : []
    const env = buildEnv(arg, { home, sep: process.platform === 'win32' ? '\\' : '/', registries, shorts, sysroot: flag ? toolchain() : undefined })
    for (const [k, v] of Object.entries(env)) console.log(`${k}=${v}`)
    return 0
  }
  if (what === 'check' && arg && (!flag || flag === '--warn') && !rest.length) {
    const dirs = privateDirs({ home, sysroot: toolchain(), workspace: process.env.GITHUB_WORKSPACE, short: process.platform === 'win32' ? shortName : undefined })
    const found = named(readFileSync(arg), dirs)
    for (const [dir, n] of found) console.log(`::${flag ? 'warning' : 'error'}::${arg} names ${dir} ${n} times (scripts/bridge-paths.mjs)`)
    if (!found.length) console.log(`${arg} names neither cargo's directory, the toolchain's nor the workspace`)
    return found.length && !flag ? 1 : 0
  }
  console.error('usage: node scripts/bridge-paths.mjs env <target> [--program] | check <program> [--warn]')
  return 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
