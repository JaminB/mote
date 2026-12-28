#!/usr/bin/env node
// Compares two lists of checksums of what the Android app's build fetches (android/gradle/verification-metadata.xml):
//
//   node scripts/gradle-checksums.mjs <old> <new>
//
// A raised version brings new files, and old ones go. A file that is in both under the same version but with other contents is something
// else: whoever published it, or somebody in between, changed it after the fact. That fails.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** -> Map of 'group:name:version file' -> its checksums, sorted and joined. Throws when it is no such list. */
export function checksums (xml) {
  const out = new Map()
  const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? ''
  for (const [, head, files] of xml.matchAll(/<component(\s[^>]*[^/])>([^]*?)<\/component>/g)) {
    for (const [, file, sums] of files.matchAll(/<artifact(\s[^>]*[^/])>([^]*?)<\/artifact>/g)) {
      const all = [...sums.matchAll(/<(sha\d+|md5|also-trust)\s[^>]*?value="([^"]+)"/g)].map(m => m[2].toLowerCase()).sort()
      out.set(`${attr(head, 'group')}:${attr(head, 'name')}:${attr(head, 'version')} ${attr(file, 'name')}`, all.join(' '))
    }
  }
  if (out.size !== xml.split('<artifact ').length - 1 || [...out.values()].includes('')) throw new Error('not a list of checksums that can be read')
  return out
}

/** -> { changed: [[file, old, new]], added: [file], removed: [file] } */
export function compare (before, after) {
  const a = checksums(before); const b = checksums(after)
  return {
    changed: [...b].filter(([k, v]) => a.has(k) && a.get(k) !== v).map(([k, v]) => [k, a.get(k), v]),
    added: [...b.keys()].filter(k => !a.has(k)),
    removed: [...a.keys()].filter(k => !b.has(k))
  }
}

function main (args) {
  if (args.length !== 2) { console.error('usage: node scripts/gradle-checksums.mjs <old> <new>'); return 2 }
  const { changed, added, removed } = compare(...args.map(f => readFileSync(f, 'utf8')))
  for (const k of removed) console.log('gone  ' + k)
  for (const k of added) console.log('new   ' + k)
  for (const [k, was, is] of changed) console.log(`::error::same version, other contents: do not commit this, find out why. ${k}: was ${was}, is ${is}`)
  return changed.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
