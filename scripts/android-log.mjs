// Did Mote itself fall over in an emulator's log? The tests hide Android's windows about that (the launcher's lay over Mote once), so
// the log is asked. No dependencies.
//
//   node scripts/android-log.mjs <log.txt> [--ran]
//
// Exits 1 when the app crashed, in Kotlin or in the bridge's library, or did not answer (ANR). Other apps do not count, nor does what
// falls because Android's own system process died under it. --ran, when all tests passed: the log must then also say that Mote was
// started, or it is not the log of that run. A tap that was refused is only a warning: another app's window lay over Mote.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = String.raw`watch\.mote\.app(?:\.debug)?`
const ANR = new RegExp(String.raw`ANR in ${APP}(?=[\s(:]|$)`)
const NATIVE = new RegExp(String.raw`>>> ${APP} <<<`)
const JAVA = new RegExp(String.raw`\s(\d+)\s+\d+ E AndroidRuntime: Process: ${APP}, PID`)
const STARTED = new RegExp(String.raw`Start proc \d+:${APP}/`)
const REFUSED = /MoteTest\s*: a tap was refused/
const RUNTIME = /\s(\d+)\s+\d+ E AndroidRuntime: (.*)/

// `adb logcat` text -> the lines that say it
export function fell (log) {
  const lines = log.split(/\r?\n/)
  return lines.filter((line, i) => {
    if (ANR.test(line) || NATIVE.test(line)) return true
    const pid = JAVA.exec(line)?.[1]
    if (!pid) return false
    // the reason is that process's next line; others write in between
    const why = lines.slice(i + 1, i + 200).map(l => RUNTIME.exec(l)).find(m => m?.[1] === pid)
    return !why?.[2].includes('DeadSystemException')
  })
}

export const started = log => STARTED.test(log)
export const refused = log => log.split(/\r?\n/).filter(l => REFUSED.test(l)).length

function main ([file, flag, ...rest]) {
  if (!file || rest.length || (flag && flag !== '--ran')) { console.error('usage: node scripts/android-log.mjs <log.txt> [--ran]'); return 2 }
  const text = readFileSync(file, 'utf8')
  if (!text.trim()) { console.log('::error::the log is empty, so nobody knows whether Mote fell over'); return 1 }
  const taps = refused(text)
  if (taps) console.log(`::warning::${taps} times a tap was refused: a window of another app lay over Mote`)
  if (flag && !started(text)) { console.log('::error::the log does not say that Mote was started: it is not the log of these tests'); return 1 }
  const found = fell(text)
  for (const l of found) console.log(`::error::Mote itself fell over: ${l.trim()}`)
  return found.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
