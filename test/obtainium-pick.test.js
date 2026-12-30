import { describe, it, expect } from 'vitest'
import { pick, wrong } from '../scripts/obtainium-pick.mjs'

const release = (tag_name, hour, files = [], more = {}) => ({ tag_name, draft: false, prerelease: false, published_at: `2027-01-01T${String(hour).padStart(2, '0')}:00:00Z`, assets: files.map(name => ({ name })), ...more })
const bridge = (v, hour) => release('bridge-v' + v, hour, ['mote-bridge-windows-x64.exe', 'SHA256SUMS'])
const app = (v, hour, more) => release(v, hour, [`mote-${v}.apk`, 'SHA256SUMS'], more)
const note = hour => release('app-latest', hour, ['mote-app.manifest'], { prerelease: true })

// as GitHub lists them: the newest first
const states = [
  ['today: the bridge alone', [bridge('0.11.0', 1)], null],
  ['the first app release is a draft', [app('0.11.0', 2, { draft: true }), bridge('0.11.0', 1)], null],
  ['it is out, its note is not yet', [app('0.11.0', 2), bridge('0.11.0', 1)], '0.11.0'],
  ['with the note', [note(3), app('0.11.0', 2), bridge('0.11.0', 1)], '0.11.0'],
  ['a newer bridge release, which has no APK', [bridge('0.12.0', 4), note(3), app('0.11.0', 2)], '0.11.0'],
  ['the next app release is a draft', [app('0.12.0', 5, { draft: true }), bridge('0.12.0', 4), note(3), app('0.11.0', 2)], '0.11.0'],
  ['the next app release is out', [app('0.12.0', 5), bridge('0.12.0', 4), note(3), app('0.11.0', 2)], '0.12.0'],
  ['a prerelease with an APK is passed over', [app('0.13.0', 6, { prerelease: true }), app('0.12.0', 5)], '0.12.0'],
  ['the order of the list says nothing, the day of publication does', [app('0.11.0', 2), app('0.12.0', 5)], '0.12.0']
]

describe('scripts/obtainium-pick.mjs', () => {
  it.each(states)('%s', (_, releases, version) => {
    expect(pick(releases)).toEqual(version && { version, apks: [`mote-${version}.apk`] })
    if (version) expect(wrong(releases, version)).toBe(null)
  })
  it('sees the first 100 releases alone, as Obtainium asks for no more', () => {
    const many = Array.from({ length: 100 }, () => bridge('0.12.0', 4))
    expect(pick([...many, app('0.11.0', 2)])).toBe(null)
  })
  it('says what is wrong', () => {
    expect(wrong([], '0.11.0')).toBe('Obtainium would find no release, not 0.11.0 with mote-0.11.0.apk')
    expect(wrong([release('0.11.0', 1, ['mote-0.11.0.apk', 'x.apk'])], '0.11.0')).toContain('with mote-0.11.0.apk, x.apk')
  })
})
