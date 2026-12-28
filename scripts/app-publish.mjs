// Hands a signed release of Mote's Android app to GitHub (the job `publish` of .github/workflows/android-release.yml). No dependencies.
//
//   node scripts/app-publish.mjs look <version> <folder>   nothing newer may be out; fetches the APK of this version when it is out already
//   node scripts/app-publish.mjs out <version> <folder>    publishes <folder>/mote-<version>.apk, then <folder>/mote-app.manifest about it
//
// It may break off anywhere and be run again: a release is a draft, which nobody sees, until its files are there; one that is out is
// never changed, the note is made for the file it has; and the note alone, in the release `app-latest`, is replaced.
//
// By hand, for Mote's owner:
// - It broke off: on the run's page press "Re-run failed jobs"; when its files have expired there, "Re-run all jobs".
// - Its run cannot be repeated any more (after 30 days): delete its draft, if there is one, and release a higher version. Also when only
//   the note is missing: nobody signs one by hand, it would vouch for whatever file lies there.
// - A bad version is out: never exchange its file, phones may have it. Release a higher version.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { code, keysOf, open } from './app-release.mjs'

const LATEST = 'app-latest'
const NOTE = 'mote-app.manifest'
const has = (release, name) => release.assets.some(a => a.name === name && a.state === 'uploaded')

// gh: arguments -> what the program `gh` prints; throws when it fails. Drafts are listed for who may write.
const releases = (gh, repo) => JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`)).flat()

// What an earlier run left behind of [tag] and nobody has seen. -> the release that is out, if any
function settle (gh, repo, tag) {
  const mine = releases(gh, repo).filter(r => r.tag_name === tag)
  for (const r of mine) if (r.draft) gh('api', '-X', 'DELETE', `repos/${repo}/releases/${r.id}`)
  return mine.find(r => !r.draft)
}

/** -> true: this version is out, its APK lies in the folder now. */
export function look (gh, repo, version, dir, keys) {
  if (!code(version)) throw new Error(`${version} is no version`)
  const all = releases(gh, repo).filter(r => !r.draft)
  for (const r of all) if (code(r.tag_name.replace(/^app-v/, '')) > code(version)) throw new Error(`${r.tag_name} is out, and newer than ${version}`)
  mkdirSync(dir, { recursive: true })
  const latest = all.find(r => r.tag_name === LATEST)
  if (latest && has(latest, NOTE)) { // without one an earlier run broke off, and the releases above say enough
    const old = join(dir, 'old')
    gh('release', 'download', LATEST, '-R', repo, '-p', NOTE, '-O', old, '--clobber')
    const n = open(readFileSync(old, 'utf8'), keys)
    if (!n) throw new Error('the note about the newest version is not signed with a key in android/release-keys.txt')
    if (n.code > code(version)) throw new Error(`${n.version} is out, and newer than ${version}`)
  }
  const out = all.find(r => r.tag_name === `app-v${version}`)
  if (!out) return false
  const apk = `mote-${version}.apk`
  if (!has(out, apk)) throw new Error(`app-v${version} is out without ${apk}: release a higher version (scripts/app-publish.mjs)`)
  gh('release', 'download', out.tag_name, '-R', repo, '-p', apk, '-D', dir, '--clobber')
  return true
}

export function publish (gh, repo, version, dir, keys) {
  const tag = `app-v${version}`
  const apk = join(dir, `mote-${version}.apk`)
  const note = join(dir, NOTE)
  const bytes = readFileSync(apk)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const n = open(readFileSync(note, 'utf8'), keys)
  if (!n || n.version !== version || n.size !== bytes.length || n.sha256 !== sha256) throw new Error('the note is not about this file, or not signed with a key in android/release-keys.txt')
  // Never "latest", and marked as a prerelease, which GitHub never takes for the latest by itself: the desktop bridges look there for their own updates.
  const aside = ['--prerelease', '--latest=false']
  const out = settle(gh, repo, tag)
  // The one that look() fetched, or one that came in between: then the note would be about another file than people get.
  if (out && out.assets.find(a => a.name === `mote-${version}.apk`)?.digest !== `sha256:${sha256}`) throw new Error(`${tag} is out with another file than this one`)
  if (!out) {
    const sums = join(dir, 'SHA256SUMS')
    writeFileSync(sums, `${sha256}  mote-${version}.apk\n`)
    gh('release', 'create', tag, '-R', repo, '--verify-tag', '--draft', ...aside, '--title', `Mote for Android ${version}`,
      '--notes', `Mote for Android phones (Android 8 and newer, 64-bit ARM). Open mote-${version}.apk on the phone; Android asks whether it may be installed.`, apk, sums)
    gh('release', 'edit', tag, '-R', repo, '--draft=false', ...aside)
  }
  // The file first, then the note that points at it. For a moment there is none: a phone that asks just then hears of nothing new.
  if (settle(gh, repo, LATEST)) gh('release', 'upload', LATEST, note, '-R', repo, '--clobber')
  else {
    gh('release', 'create', LATEST, '-R', repo, '--target', 'main', ...aside, '--title', 'Mote for Android: which version is the newest',
      '--notes', 'Read by the app itself. The app is in the releases called "Mote for Android" and a version.', note)
  }
}

function main ([what, version, dir, ...rest]) {
  const repo = process.env.GITHUB_REPOSITORY
  if (!['look', 'out'].includes(what) || !dir || rest.length || !repo) { console.error('usage: GITHUB_REPOSITORY=<owner/name> node scripts/app-publish.mjs look|out <version> <folder>'); return 2 }
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 })
  const keys = keysOf(readFileSync(new URL('../android/release-keys.txt', import.meta.url), 'utf8'))
  try {
    if (what === 'out') { publish(gh, repo, version, dir, keys); console.log(`Mote for Android ${version} is out`) } else console.log(look(gh, repo, version, dir, keys) ? `${version} is out already: only its note is made again` : `${version} is new`)
  } catch (e) { console.error(`::error::${e.message}`); return 1 }
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
