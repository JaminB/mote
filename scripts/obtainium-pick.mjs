// What Obtainium takes from the releases of a repository that was added by its address alone, with its default settings. No dependencies.
//
//   gh api 'repos/JaminB/mote/releases?per_page=100' > releases.json
//   node scripts/obtainium-pick.mjs releases.json [<version>]    prints the pick; warns when it is not <version>
//
// As its GitHub source behaves (read in December 2026): it asks for the first 100 releases, drops drafts and prereleases, puts the one
// published last first, passes over releases without an APK, and shows the tag of the first that is left as the version. It offers an
// update while that text is not the installed versionName (a leading "v" aside): so a release with the app has the bare version as its
// tag. Nobody has to change a setting for this; who does (title filter, prereleases) is on their own.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const apks = r => r.assets.filter(a => a.name.toLowerCase().endsWith('.apk')).map(a => a.name)

/** releases: as GitHub's API lists them. -> { version, apks }, or null when Obtainium finds no release */
export function pick (releases) {
  const [r] = releases.slice(0, 100)
    .filter(r => !r.draft && !r.prerelease && apks(r).length)
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))
  return r ? { version: r.tag_name, apks: apks(r) } : null
}

/** -> what is wrong when Obtainium would not offer exactly the app of this version, or null */
export function wrong (releases, version) {
  const p = pick(releases)
  if (p?.version === version && p.apks.join() === `mote-${version}.apk`) return null
  return `Obtainium would ${p ? `show ${p.version} with ${p.apks.join(', ')}` : 'find no release'}, not ${version} with mote-${version}.apk`
}

function main ([file, version]) {
  if (!file) { console.error('usage: node scripts/obtainium-pick.mjs <releases.json> [<version>]'); return 2 }
  const releases = JSON.parse(readFileSync(file, 'utf8'))
  const p = pick(releases)
  console.log(p ? `${p.version} ${p.apks.join(' ')}` : 'no release')
  const said = version && wrong(releases, version)
  if (said) console.log(`::warning::${said}`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
