import { describe, it, expect } from 'vitest'
import { detectPlatform, currentPlatform, downloadUrl, guideFor, installs, BUILDS, RELEASES, SOURCE } from '../js/platform.js'

const UA = {
  winChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  winFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
  linuxChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  linuxArmFirefox: 'Mozilla/5.0 (X11; Linux aarch64; rv:140.0) Gecko/20100101 Firefox/140.0',
  chromeOs: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
  ipadOld: 'Mozilla/5.0 (iPad; CPU OS 12_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
}

describe('detectPlatform', () => {
  it.each([
    ['winChrome', 'windows'], ['winFirefox', 'windows'], ['macSafari', 'macos'], ['linuxChrome', 'linux-x64'],
    ['linuxArmFirefox', 'linux-arm64'], ['chromeOs', 'linux-x64'], ['android', 'android'], ['androidFirefox', 'android'],
    ['iphone', 'ios'], ['ipadOld', 'ios']
  ])('%s -> %s', (k, want) => expect(detectPlatform({ ua: UA[k] })).toBe(want))

  it('checks Android before Linux, since Android user agents contain both', () => {
    expect(detectPlatform({ ua: UA.android })).toBe('android')
  })
  it('treats a touch-screen "Mac" as an iPad', () => {
    expect(detectPlatform({ ua: UA.macSafari, maxTouchPoints: 5 })).toBe('ios')
    expect(detectPlatform({ ua: UA.macSafari, maxTouchPoints: 0 })).toBe('macos')
  })
  it('prefers the architecture hint on Linux, because Chrome always says x86_64', () => {
    expect(detectPlatform({ ua: UA.linuxChrome, arch: 'arm' })).toBe('linux-arm64')
    expect(detectPlatform({ ua: UA.linuxArmFirefox, arch: 'x86' })).toBe('linux-x64')
  })
  it('gives up on anything else', () => {
    expect(detectPlatform({ ua: 'Mozilla/5.0 (PlayStation; PlayStation 5/2.26)' })).toBeNull()
    expect(detectPlatform({ ua: '' })).toBeNull()
    expect(detectPlatform()).toBeNull()
  })
})

describe('currentPlatform', () => {
  it('uses the architecture hint when the browser offers one', async () => {
    const nav = { userAgent: UA.linuxChrome, userAgentData: { getHighEntropyValues: async keys => { expect(keys).toEqual(['architecture']); return { architecture: 'arm' } } } }
    expect(await currentPlatform(nav)).toBe('linux-arm64')
  })
  it('works without hints, with a refused hint, and with no navigator at all', async () => {
    expect(await currentPlatform({ userAgent: UA.macSafari, maxTouchPoints: 0 })).toBe('macos')
    expect(await currentPlatform({ userAgent: UA.android, userAgentData: { getHighEntropyValues: async () => { throw new Error('denied') } } })).toBe('android')
    expect(await currentPlatform({ userAgent: UA.winChrome, userAgentData: { getHighEntropyValues: async () => ({}) } })).toBe('windows')
    expect(await currentPlatform(null)).toBeNull()
  })
})

describe('BUILDS', () => {
  it('covers every platform detectPlatform can name, except iOS', () => {
    for (const k of Object.keys(UA)) { const id = detectPlatform({ ua: UA[k] }); if (id !== 'ios') expect(BUILDS[id]).toBeTruthy() }
    expect(BUILDS.ios).toBeUndefined()
  })
  it.each(Object.keys(BUILDS))('%s has a label, a safe file name and install steps', id => {
    const b = BUILDS[id]
    expect(b.label).toBeTruthy()
    expect(b.file).toMatch(/^mote-bridge-[a-z0-9-]+\.(exe|tar\.gz)$/)
    expect(b.steps.length).toBeGreaterThan(0)
    for (const s of b.steps) expect(s.text).toBeTruthy()
    expect(downloadUrl(id)).toBe(RELEASES + b.file)
  })
  it('gives every non-Windows build a paste-able command that fetches its own file over https', () => {
    for (const [id, b] of Object.entries(BUILDS)) {
      if (id === 'windows') continue
      const code = b.steps.map(s => s.code || '').join('\n')
      expect(code).toContain(`curl -LO ${RELEASES}${b.file}`)
      expect(code).toContain(`tar xzf ${b.file}`)
      expect(code).toContain('./mote-bridge')
    }
    expect(RELEASES).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/latest\/download\/$/)
  })
})

describe('SOURCE', () => {
  it('links to the same GitHub repository the downloads come from', () => {
    const repo = RELEASES.replace(/\/releases\/latest\/download\/$/, '')
    expect(SOURCE.repo).toBe(repo)
    expect(SOURCE.bridge).toBe(repo + '/tree/main/bridge')
    expect(SOURCE.releases).toBe(repo + '/releases/latest')
    for (const u of Object.values(SOURCE)) expect(u).toMatch(/^https:\/\/github\.com\//)
  })
})

describe('installs', () => {
  it('desktop builds install themselves and start at login; Android runs where it is', () => {
    for (const id of ['windows', 'macos', 'linux-x64', 'linux-arm64']) {
      expect(installs(id)).toBe(true)
      expect(BUILDS[id].steps.at(-1).text).toBe('It installs itself for this user and starts at login. Turn that off under bridge.')
    }
    expect(installs('android')).toBe(false)
    expect(installs('ios')).toBe(false)
  })
})
describe('the bridge dialog', () => {
  it('Windows: a button for the file, and the steps as they are', () => {
    expect(guideFor('windows')).toEqual({ said: '', download: { text: 'download', button: true }, steps: BUILDS.windows.steps })
  })
  it('after the press that started the download: says so, and asks for no second one', () => {
    const { said, download, steps } = guideFor('windows', true)
    expect([said, download]).toEqual(['Your download should start now.', { text: 'download again', button: false }])
    expect(steps[0].text).toBe('Run the program once it has downloaded.')
    expect(steps.slice(1)).toEqual(BUILDS.windows.steps.slice(1))
  })
  it.each(Object.keys(BUILDS).filter(id => id !== 'windows'))('%s: its own lines, the file as a quiet link', id => {
    for (const got of [false, true]) expect(guideFor(id, got)).toEqual({ said: '', download: { text: 'download the file instead', button: false }, steps: BUILDS[id].steps })
  })
})
