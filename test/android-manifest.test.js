import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { IDS, PERMISSIONS, TEST_KEY, elements, problems, signature, versions } from '../scripts/android-manifest.mjs'

// as aapt2 prints a manifest (made up here, in its form)
const ns = 'http://schemas.android.com/apk/res/android'
const tree = ({ more = '', app = '', backup = 'false', exported = 'true', id = IDS.debug } = {}) => `N: android=${ns} (line=2)
  E: manifest (line=2)
    A: ${ns}:versionCode(0x0101021b)=1
    A: package="${id}" (Raw: "${id}")
      E: uses-permission (line=11)
        A: ${ns}:name(0x01010003)="android.permission.INTERNET" (Raw: "android.permission.INTERNET")
${more}
      E: application (line=13)
        A: ${ns}:allowBackup(0x01010280)=${backup}
        A: ${ns}:networkSecurityConfig(0x01010527)=@0x7f0a0002
        A: ${ns}:dataExtractionRules(0x0101063e)=@0x7f0a0001
${app}
          E: activity (line=30)
            A: ${ns}:name(0x01010003)="watch.mote.app.MainActivity" (Raw: "watch.mote.app.MainActivity")
            A: ${ns}:exported(0x01010010)=${exported}
`
const release = o => tree({ ...o, id: IDS.release })
const permission = p => `      E: uses-permission (line=12)\n        A: ${ns}:name(0x01010003)="${p}" (Raw: "${p}")`
const part = (kind, exported) => `          E: ${kind} (line=20)\n            A: ${ns}:name(0x01010003)="x.Y" (Raw: "x.Y")${exported ? `\n            A: ${ns}:exported(0x01010010)=${exported}` : ''}`

describe('scripts/android-manifest.mjs', () => {
  it('knows the version by its name and its number', () => {
    const t = (name, number) => release().replace('=1\n', `=${number}\n    A: ${ns}:versionName(0x0101021c)="${name}" (Raw: "${name}")\n`)
    expect(versions(t('0.2.0', 2000), '0.2.0')).toEqual([])
    for (const [name, number] of [['0.2.0', 1], ['0.2.1', 2000], ['0.1.0', 1000]]) expect(versions(t(name, number), '0.2.0')).toHaveLength(1)
    expect(versions(release(), '0.2.0')).toHaveLength(1)
    expect(versions(release(), 'x')).toHaveLength(1)
  })
  it('reads elements with their attributes', () => {
    const els = elements(tree())
    expect(els.map(e => e.name)).toEqual(['manifest', 'uses-permission', 'application', 'activity'])
    expect(els[0].attrs).toEqual({ 'android:versionCode': '1', package: 'watch.mote.app.debug' })
  })
  it('accepts what the manifest promises', () => {
    for (const c of ['github', 'play']) for (const b of ['debug', 'release']) expect(problems(tree({ id: IDS[b] }), c, b)).toEqual([])
    expect(PERMISSIONS.play).toEqual([]) // an updater's among them would take the app off the store
    expect(PERMISSIONS.github).toEqual(['android.permission.REQUEST_INSTALL_PACKAGES', 'android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION'])
    expect(problems(release({ app: part('receiver', 'false') }), 'play', 'release')).toEqual([])
    expect(problems(release({ more: permission('android.permission.FOREGROUND_SERVICE_DATA_SYNC') }), 'play', 'release')).toEqual([])
  })
  it('refuses a permission nobody listed, an updater\'s above all', () => {
    for (const p of ['android.permission.REQUEST_INSTALL_PACKAGES', 'android.permission.CAMERA', 'android.permission.FOREGROUND_SERVICE_SPECIAL_USE', 'android.permission.RECEIVE_BOOT_COMPLETED']) expect(problems(release({ more: permission(p) }), 'play', 'release')).toEqual([`asks for ${p}`])
  })
  it('refuses another exported part, also one that does not say', () => {
    for (const x of ['true', '']) expect(problems(tree({ app: part('provider', x) }), 'github', 'debug')).toEqual(['exports the provider x.Y'])
  })
  it('holds each filter as a whole', () => {
    const one = (name, k, v) => `              E: ${name} (line=40)\n                A: ${ns}:${k}(0x01010003)="${v}" (Raw: "${v}")`
    const filter = (action, categories, ...data) => ['            E: intent-filter (line=39)', one('action', 'name', 'android.intent.action.' + action), ...categories.map(c => one('category', 'name', 'android.intent.category.' + c)), ...data.map(([k, v]) => one('data', k, v))].join('\n')
    const of = (...fs) => problems(tree({ app: fs.join('\n') }), 'play', 'debug')
    const files = [['scheme', 'content'], ['mimeType', 'application/x-bittorrent'], ['mimeType', 'application/x-mote-library']]
    expect(of(filter('MAIN', ['LAUNCHER']), filter('VIEW', ['DEFAULT', 'BROWSABLE'], ['scheme', 'magnet']), filter('VIEW', ['DEFAULT'], ...files), filter('SEND', ['DEFAULT'], ['mimeType', 'text/plain']))).toEqual([])
    // each part is known, but not together: a web page could send files, and an app shared ones
    for (const f of [filter('VIEW', ['DEFAULT', 'BROWSABLE'], ...files), filter('SEND', ['DEFAULT'], ...files), filter('VIEW', ['DEFAULT']), filter('VIEW', ['DEFAULT'], ['scheme', 'content']), filter('SEND_MULTIPLE', ['DEFAULT'], ['mimeType', 'text/plain'])]) expect(of(f)).toHaveLength(1)
    expect(of(filter('VIEW', ['DEFAULT'], ['scheme', 'file'], ['mimeType', '*/*']))).toEqual(['takes from other apps: action VIEW, category DEFAULT, mimeType */*, scheme file'])
    expect(of(one('data', 'scheme', 'magnet'))).toHaveLength(1)
  })
  it('refuses backup, plain http everywhere and a release that can be debugged', () => {
    expect(problems(release({ backup: 'true' }), 'github', 'release')).toEqual(['lets its data be backed up'])
    expect(problems(tree({ app: `        A: ${ns}:usesCleartextTraffic(0x010104ec)=true` }), 'github', 'debug')).toEqual(['allows plain http everywhere'])
    const app = `        A: ${ns}:debuggable(0x0101000f)=true`
    expect(problems(tree({ app }), 'github', 'debug')).toEqual([])
    expect(problems(release({ app }), 'github', 'release')).toEqual(['can be debugged'])
  })
  it('the two builds have different names, and neither has the other\'s', () => {
    expect(IDS.debug).not.toBe(IDS.release)
    expect(problems(tree(), 'github', 'release')).toEqual(['is called watch.mote.app.debug, not watch.mote.app'])
    expect(problems(release(), 'github', 'debug')).toEqual(['is called watch.mote.app, not watch.mote.app.debug'])
  })
  it('the public test key signs debug builds, and nothing else', () => {
    const signed = (...keys) => keys.map((k, i) => `Signer #${i + 1} certificate DN: CN=x\nSigner #${i + 1} certificate SHA-256 digest: ${k}\n`).join('')
    const own = 'ab'.repeat(32)
    expect(signature(signed(TEST_KEY), 'debug')).toEqual([])
    expect(signature(signed(own), 'release')).toEqual([])
    expect(signature(signed(own), 'release', own)).toEqual([])
    for (const keys of [[own], [own, 'b'.repeat(64)]]) expect(signature(signed(...keys), 'release', 'b'.repeat(64))).toEqual(['is not signed with the key named for it alone'])
    expect(signature(signed(TEST_KEY), 'release', TEST_KEY)).toEqual(['is a release signed with the public test key'])
    for (const keys of [[TEST_KEY], [own, TEST_KEY]]) expect(signature(signed(...keys), 'release')).toEqual(['is a release signed with the public test key'])
    for (const keys of [[own], [own, TEST_KEY]]) expect(signature(signed(...keys), 'debug')).toEqual(['is not signed with the test key alone'])
    for (const b of ['debug', 'release']) expect(signature('', b)).toEqual(['is not signed'])
  })
  it('refuses what is no manifest', () => {
    expect(problems('', 'github', 'debug')).toHaveLength(1)
    expect(problems(tree(), 'beta', 'debug')).toHaveLength(1)
  })
})

describe('the Android project', () => {
  const read = f => readFileSync(new URL('../android/' + f, import.meta.url), 'utf8')
  const sources = readdirSync(new URL('../android/app/src/main/kotlin/', import.meta.url), { recursive: true }).filter(f => f.endsWith('.kt')).map(f => read('app/src/main/kotlin/' + f.replaceAll('\\', '/')))
  it('knows the page\'s origin by the same name everywhere', () => {
    expect(read('core/src/main/kotlin/watch/mote/core/Page.kt')).toContain('const val HOST = "appassets.androidplatform.net"')
  })
  it('gives the page no object that every frame would get', () => {
    expect(sources.length).toBeGreaterThan(3)
    for (const s of sources) expect(s).not.toMatch(/addJavascriptInterface\s*\(/)
  })
  it('carries no stand-in for the bridge', () => {
    for (const s of sources) expect(s).not.toMatch(/fake/i)
  })
  it('allows plain http to 127.0.0.1 alone', () => {
    const xml = read('app/src/main/res/xml/network_security_config.xml')
    expect([...xml.matchAll(/<domain [^>]*>([^<]*)</g)].map(m => m[1])).toEqual(['127.0.0.1'])
    expect(xml).toContain('<base-config cleartextTrafficPermitted="false" />')
  })
  it('leaves every kind of data out of a backup and out of a move to a new phone', () => {
    const all = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']
    const left = xml => [...xml.matchAll(/<exclude domain="(\w+)" path="\." \/>/g)].map(m => m[1])
    const rules = read('app/src/main/res/xml/data_extraction_rules.xml')
    for (const part of ['cloud-backup', 'device-transfer']) expect(left(rules.split(`<${part}>`)[1].split(`</${part}>`)[0])).toEqual(all)
    expect(left(read('app/src/main/res/xml/backup_rules.xml'))).toEqual(all)
    expect(rules + read('app/src/main/res/xml/backup_rules.xml')).not.toContain('<include')
  })
  it('pins the wrapper\'s download by its checksum', () => {
    expect(read('gradle/wrapper/gradle-wrapper.properties')).toMatch(/^distributionSha256Sum=[0-9a-f]{64}$/m)
  })
})
