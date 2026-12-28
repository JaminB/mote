// The numbers and the signed note of a release of Mote's Android app (.github/workflows/android-release.yml). No dependencies.
//
//   node scripts/app-release.mjs version                                the version in android/app/build.gradle.kts
//   node scripts/app-release.mjs code <version>                         its version code for Android: 1.2.3 -> 1002003
//   node scripts/app-release.mjs note <file.apk> <version> <yyyy-mm-dd> [<x-line>...]   signs the note with the key in MOTE_APP_NOTE_KEY (PEM)
//   node scripts/app-release.mjs check <note> [<file.apk>]              its version and day; against android/release-keys.txt
//
// The note says which version is the newest. It is one file, so nobody gets a new text with an old signature:
//   ed25519 <128 hex digits: the signature of every byte after this line>
//   mote-app-manifest 1
//   version <x.y.z>
//   code <version code>
//   date <yyyy-mm-dd: the day of the released commit, in UTC>
//   size <bytes of the APK>
//   sha256 <64 hex digits> mote-<x.y.z>.apk
// Every app that is out reads it, and takes no other line, with one exception for later: lines `x-<name> <text>` at the end are signed
// too and then ignored. No release writes one yet. More than 4096 bytes in all are no note either. What an old app must not ignore needs a new first line.
import { createHash, createPublicKey, createPrivateKey, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const SPKI = Buffer.from('302a300506032b6570032100', 'hex') // what comes before the 32 bytes of an Ed25519 public key
const PART = '(0|[1-9]\\d{0,2})'
const VERSION = new RegExp(`^${PART}\\.${PART}\\.${PART}$`)
const NOTE = new RegExp(`^mote-app-manifest 1\\nversion (${VERSION.source.slice(1, -1)})\\ncode ([1-9]\\d*)\\ndate (\\d{4}-\\d\\d-\\d\\d)\\nsize ([1-9]\\d*)\\nsha256 ([0-9a-f]{64}) mote-(\\S+)\\.apk\\n(?:x-[a-z0-9-]{1,30} [ -~]{1,200}\\n)*$`)
const MOST = 4096 // Note.kt has the same
/** A day of the calendar, written yyyy-mm-dd. */
const isDay = d => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d)

/** A number that rises with the version; null when it is no version. */
export function code (version) {
  const m = VERSION.exec(version)
  const n = m ? m[1] * 1e6 + m[2] * 1e3 + +m[3] : 0
  return n || null
}

export const versionOf = gradle => /^\s*versionName = "([^"]*)"$/m.exec(gradle)?.[1] ?? null
export const keysOf = text => text.split(/\r?\n/).map(l => l.trim()).filter(l => /^[0-9a-f]{64}$/.test(l))
const sha256 = b => createHash('sha256').update(b).digest('hex')

export function note (apk, version, date, pem, more = []) {
  if (!code(version)) throw new Error(`${version} is no version`)
  if (!isDay(date)) throw new Error(`${date} is no day`)
  const text = `mote-app-manifest 1\nversion ${version}\ncode ${code(version)}\ndate ${date}\nsize ${apk.length}\nsha256 ${sha256(apk)} mote-${version}.apk\n${more.map(l => l + '\n').join('')}`
  if (!NOTE.test(text)) throw new Error('a line for later is "x-<name> <text>"')
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the key for the note is no Ed25519 key')
  const signed = `ed25519 ${sign(null, Buffer.from(text), key).toString('hex')}\n${text}`
  if (signed.length > MOST) throw new Error(`the note is longer than ${MOST} bytes`)
  return signed
}

// The signature first, before anything in the text is read. -> { version, code, date, size, sha256 }, or null
export function open (signed, keys) {
  const m = /^ed25519 ([0-9a-f]{128})\n/.exec(signed)
  if (!m || Buffer.byteLength(signed) > MOST) return null
  const text = signed.slice(m[0].length)
  const good = keys.some(k => verify(null, Buffer.from(text), createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(k, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(m[1], 'hex')))
  const n = good && NOTE.exec(text)
  if (!n || n[9] !== n[1] || +n[5] !== code(n[1]) || !isDay(n[6])) return null
  return { version: n[1], code: +n[5], date: n[6], size: +n[7], sha256: n[8] }
}

function main ([what, a, b, c, ...more]) {
  if (what === 'version') {
    const v = versionOf(read('android/app/build.gradle.kts'))
    if (!code(v ?? '')) { console.error(`::error::${v} is no version`); return 1 }
    console.log(v)
  } else if (what === 'code' && a) {
    if (!code(a)) { console.error(`::error::${a} is no version`); return 1 }
    console.log(code(a))
  } else if (what === 'note' && c) {
    if (!process.env.MOTE_APP_NOTE_KEY) { console.error('::error::no key for the note (MOTE_APP_NOTE_KEY)'); return 1 }
    process.stdout.write(note(readFileSync(a), b, c, process.env.MOTE_APP_NOTE_KEY, more))
  } else if (what === 'check' && a) {
    const n = open(readFileSync(a, 'utf8'), keysOf(read('android/release-keys.txt')))
    if (!n) { console.error('::error::the note is not signed with a key in android/release-keys.txt, or is no note'); return 1 }
    const apk = b && readFileSync(b)
    if (apk && (apk.length !== n.size || sha256(apk) !== n.sha256)) { console.error('::error::the note is about another file'); return 1 }
    console.log(n.version, n.date)
  } else { console.error('usage: node scripts/app-release.mjs version | code <version> | note <file.apk> <version> <yyyy-mm-dd> [<x-line>...] | check <note> [<file.apk>]'); return 2 }
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
