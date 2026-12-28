import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fell, started, refused } from '../scripts/android-log.mjs'

const at = (pid, rest) => `12-28 10:58:44.866  ${pid}  4719 ${rest}`
const crash = (app, why, pid = 4548) => [at(pid, 'E AndroidRuntime: FATAL EXCEPTION: main'), at(pid, `E AndroidRuntime: Process: ${app}, PID: ${pid}`), at(77, 'I Other: between'), at(pid, `E AndroidRuntime: ${why}`)].join('\r\n')

describe('scripts/android-log.mjs', () => {
  it('Mote that crashed, in Kotlin or in its library, or did not answer', () => {
    for (const app of ['watch.mote.app', 'watch.mote.app.debug']) {
      expect(fell(crash(app, 'java.lang.IllegalStateException: made up'))).toHaveLength(1)
      expect(fell(at(1, `F DEBUG   : pid: 1, tid: 2, name: mote  >>> ${app} <<<`))).toHaveLength(1)
      expect(fell(at(1, `E ActivityManager: ANR in ${app} (${app}/watch.mote.app.MainActivity)`))).toHaveLength(1)
    }
    expect(fell(at(1, 'E AndroidRuntime: Process: watch.mote.app.debug, PID: 1'))).toHaveLength(1) // no reason written: it still crashed
  })
  it('other apps, and all that falls with the system, do not count', () => {
    expect(fell('')).toEqual([])
    expect(fell(crash('com.example.launcher', 'java.lang.Error'))).toEqual([])
    expect(fell(crash('watch.mote.app.debug.test', 'java.lang.Error'))).toEqual([])
    expect(fell(crash('watch.mote.app.debug', 'DeadSystemException: The system died; earlier logs will point to the root cause'))).toEqual([])
    expect(fell(at(1, 'E ActivityManager: ANR in com.example.launcher (com.example.launcher/.Home)'))).toEqual([])
    // another process that falls with the system does not excuse Mote
    expect(fell(crash('watch.mote.app.debug', 'java.lang.Error') + '\n' + crash('com.example', 'DeadSystemException: x', 9))).toHaveLength(1)
  })
  it('knows a log in which Mote was started', () => {
    expect(started(at(550, 'I ActivityManager: Start proc 2571:watch.mote.app.debug/u0a209 for added application watch.mote.app.debug'))).toBe(true)
    expect(started('')).toBe(false)
    expect(started(at(550, 'I ActivityManager: Start proc 2571:com.example/u0a209 for watch.mote.app.debug'))).toBe(false)
    expect(started(at(550, 'I ActivityManager: Start proc 2571:watch.mote.app.debug.test/u0a209 for x'))).toBe(false)
  })
  it('counts the taps that were refused', () => {
    expect(refused(at(1, 'I Other: a tap was refused'))).toBe(0)
    expect(refused([1, 2].map(p => at(p, 'W MoteTest: a tap was refused')).join('\r\n'))).toBe(2)
  })
  it('both emulator scripts hide the windows, and ask the log instead', () => {
    for (const f of ['emulator.sh', 'playing.sh']) {
      const s = readFileSync(new URL('../android/' + f, import.meta.url), 'utf8')
      expect(s).toContain('settings put global hide_error_dialogs 1')
      expect(s).toContain('node scripts/android-log.mjs "$out/log.txt" "${ran[@]}"')
    }
  })
})
