import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ready = fileURLToPath(new URL('../android/ready.sh', import.meta.url))
// adb that answers as told; what has to come later is there from the nth question of its kind on
const adb = `#!/usr/bin/env bash
echo "$*" >> "$FAKE/asked"
case "$*" in
  'shell getprop sys.boot_completed') printf '%s\\r\\n' "$BOOT" ;;
  'shell pm path android') [ -z "$PM" ] || printf '%s\\r\\n' "$PM"; [ -n "$PM" ] || { echo "cmd: Can't find service: package" >&2; exit 20; } ;;
  'shell am get-current-user') printf '%s\\r\\n' "$WHO" ;;
  "shell am get-started-user-state $WHO") n=$(grep -cxF -- "$*" "$FAKE/asked"); if [ "$n" -ge "$FROM" ]; then printf 'RUNNING_UNLOCKED\\r\\n'; else printf 'RUNNING_UNLOCKING\\r\\n'; fi ;;
  *) echo "not known: $*" >&2; exit 1 ;;
esac
`
function wait (env, limit = '0') {
  const dir = mkdtempSync(join(tmpdir(), 'mote-ready-'))
  try {
    writeFileSync(join(dir, 'adb'), adb, { mode: 0o755 })
    writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\n', { mode: 0o755 }) // no waiting here
    const r = spawnSync('bash', [ready, limit], { encoding: 'utf8', env: { ...process.env, PATH: dir + delimiter + process.env.PATH, FAKE: dir, BOOT: '1', PM: 'package:/system/framework/framework-res.apk', WHO: '0', FROM: '1', ...env } })
    return { code: r.status, said: r.stdout.trim(), asked: readFileSync(join(dir, 'asked'), 'utf8').trim().split('\n') }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

const SLOW = 30000 // many programs started one after the other: slow on a busy PC

describe('android/ready.sh', () => {
  it('goes on at once when all is there', () => {
    const r = wait({})
    expect(r.code).toBe(0)
    expect(r.said).toMatch(/^Android is ready, after \d+ s$/)
    expect(r.asked).toHaveLength(4)
  }, SLOW)
  it('waits for the user to be unlocked, whichever user it is', () => {
    const r = wait({ FROM: '3', WHO: '10' }, '60')
    expect(r.code).toBe(0)
    expect(r.asked.filter(x => x === 'shell am get-started-user-state 10')).toHaveLength(3)
  }, SLOW)
  it('says what is missing when the time is up', () => {
    for (const [env, why] of [
      [{ BOOT: '' }, 'its start is not completed'],
      [{ PM: '' }, 'the package manager does not answer'],
      [{ WHO: 'Error: no service' }, 'it does not name its user'],
      [{ FROM: '99' }, 'user 0 is not unlocked (RUNNING_UNLOCKING)']
    ]) {
      const r = wait(env)
      expect(r.code).toBe(1)
      expect(r.said).toMatch(/^::error::Android is not ready after \d+ s: /)
      expect(r.said.endsWith(why)).toBe(true)
    }
  }, SLOW)
  it('stands before the first install, on every Android, and no install is repeated', () => {
    const s = readFileSync(new URL('../android/emulator.sh', import.meta.url), 'utf8')
    expect(s).toMatch(/^settled \(\) \{ bash android\/ready\.sh; \}$/m)
    expect(s).toMatch(/\nsettled #.*\nadb install -r "\$apks\/github\/debug\/app-github-debug\.apk"\n/)
    expect(s.slice(0, s.indexOf('\nsettled #'))).not.toMatch(/^\s*adb install/m)
    expect(s).not.toMatch(/(once|for|while|until)\b.*adb install/)
  })
})
