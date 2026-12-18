import { describe, it, expect } from 'vitest'
import { installOffer, updateNotice, controllerChanged, launchEntry, warmUrls, workerSupported, INSTALL_TEXT, UPDATE_TEXT } from '../js/pwa.js'

describe('workerSupported', () => {
  it('needs the API and a secure context; plain http on the LAN gets no worker', () => {
    expect(workerSupported({ serviceWorker: true, secure: true })).toBe(true)
    expect(workerSupported({ serviceWorker: true, secure: false })).toBe(false)
    expect(workerSupported({ serviceWorker: false, secure: true })).toBe(false)
    expect(workerSupported()).toBe(false)
  })
})

describe('installOffer', () => {
  it('a quiet button only while the browser offers the prompt', () => {
    expect(installOffer({ prompt: true })).toBe('button')
    expect(installOffer({ prompt: false })).toBe('none')
    expect(installOffer()).toBe('none')
  })
  it('never inside the installed app, after installing, or after a no', () => {
    expect(installOffer({ prompt: true, standalone: true })).toBe('none')
    expect(installOffer({ prompt: true, installed: true })).toBe('none')
    expect(installOffer({ prompt: true, dismissed: true })).toBe('none')
    expect(installOffer({ platform: 'ios', dismissed: true })).toBe('none')
  })
  it('iOS has no prompt: one line of instructions, not inside the app', () => {
    expect(installOffer({ platform: 'ios' })).toBe('ios')
    expect(installOffer({ platform: 'ios', standalone: true })).toBe('none')
    expect(installOffer({ platform: 'android' })).toBe('none')
    expect(installOffer({ platform: 'windows' })).toBe('none')
  })
  it('the words', () => {
    expect(INSTALL_TEXT.button).toBe('install')
    expect(INSTALL_TEXT.ios).toMatch(/Add to Home Screen/)
  })
})

describe('updateNotice', () => {
  it('the first worker of a first visit is not an update', () => {
    expect(updateNotice({ hadController: false, changed: true })).toBe('none')
  })
  it('nothing until a new worker takes over', () => {
    expect(updateNotice({ hadController: true, changed: false })).toBe('none')
    expect(updateNotice()).toBe('none')
  })
  it('says so when idle, waits while something plays or saves', () => {
    expect(updateNotice({ hadController: true, changed: true, busy: false })).toBe('show')
    expect(updateNotice({ hadController: true, changed: true, busy: true })).toBe('wait')
  })
  it('the words', () => {
    expect(UPDATE_TEXT.button).toMatch(/reload/)
  })
})

describe('controllerChanged: the first worker is not an update, every later one is', () => {
  it('a tab that started without a worker records the first one quietly', () => {
    let st = { hadController: false, changed: false }
    st = controllerChanged(st)
    expect(st).toEqual({ hadController: true, changed: false })
    expect(updateNotice(st)).toBe('none')
    st = controllerChanged(st) // a deploy later in the life of the same tab
    expect(st).toEqual({ hadController: true, changed: true })
    expect(updateNotice(st)).toBe('show')
  })
  it('a tab that started with a worker treats the first change as an update', () => {
    expect(controllerChanged({ hadController: true, changed: false })).toEqual({ hadController: true, changed: true })
    expect(controllerChanged(undefined)).toEqual({ hadController: true, changed: false })
  })
})

describe('updateNotice drives visibility both ways', () => {
  it('shown when idle, hidden again while something plays, back when idle', () => {
    const st = { hadController: true, changed: true }
    expect([false, true, false].map(busy => updateNotice({ ...st, busy }) === 'show')).toEqual([true, false, true])
  })
})

describe('launchEntry', () => {
  const boot = 'https://jaminb.github.io/mote/?text=magnet%3Ax'
  it('the first entry repeating the boot address is already handled', () => {
    expect(launchEntry({ targetURL: boot }, boot, true)).toEqual({ files: false, url: null })
  })
  it('a later launch to the same address as the boot one is opened (the page may have moved on)', () => {
    expect(launchEntry({ targetURL: boot }, boot, false)).toEqual({ files: false, url: boot })
    expect(launchEntry({ targetURL: boot }, boot)).toEqual({ files: false, url: boot })
  })
  it('a later launch into this window is opened here', () => {
    const t = 'https://jaminb.github.io/mote/#open=magnet%3A%3Fxt%3Durn%3Abtih%3Aabc'
    expect(launchEntry({ targetURL: t }, boot)).toEqual({ files: false, url: t })
  })
  it('launched files are opened', () => {
    expect(launchEntry({ targetURL: boot, fileCount: 2 }, boot, true)).toEqual({ files: true, url: null })
    expect(launchEntry({ fileCount: 1 }, boot)).toEqual({ files: true, url: null })
  })
  it('an empty entry asks for nothing', () => {
    expect(launchEntry(undefined, boot)).toEqual({ files: false, url: null })
  })
})

describe('warmUrls', () => {
  const entries = [{ name: 'https://x.test/js/app.js' }, { name: 'https://x.test/style.css' }, null, {}]
  it('only when the page loaded without a worker in control', () => {
    expect(warmUrls({ controlled: true, page: 'https://x.test/', entries })).toEqual([])
    expect(warmUrls({ controlled: false, page: 'https://x.test/', entries })).toEqual(['https://x.test/', 'https://x.test/js/app.js', 'https://x.test/style.css'])
    expect(warmUrls()).toEqual([])
  })
})
