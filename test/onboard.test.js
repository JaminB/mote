import { describe, it, expect } from 'vitest'
import { bridgeNotice, NOTICE_TEXT, recheckMessage, PREF } from '../js/onboard.js'

describe('bridgeNotice', () => {
  it('a paired browser that is looking for its bridge is told so, never to install one', () => {
    for (const x of [{}, { declined: true }, { webrtc: false }, { platform: 'ios' }]) for (const view of ['home', 'torrent']) expect(bridgeNotice({ looking: true, view, ...x })).toBe('looking')
    expect(bridgeNotice({ looking: true, view: 'other' })).toBe('none')
    expect(bridgeNotice({ looking: true, bridge: true })).toBe('none')
  })
  it('shows nothing anywhere once a bridge is connected', () => {
    for (const view of ['home', 'torrent', 'other']) {
      for (const platform of ['windows', 'ios', null]) {
        expect(bridgeNotice({ bridge: true, view, platform, webrtc: false })).toBe('none')
      }
    }
  })

  it('puts the bridge panel first on the home screen without a bridge', () => {
    expect(bridgeNotice({ view: 'home', platform: 'windows' })).toBe('panel')
    expect(bridgeNotice({ view: 'home', platform: null })).toBe('panel') // unknown device: the panel lists every build
    expect(bridgeNotice({ view: 'home', platform: 'android' })).toBe('panel')
  })

  it('stops showing the panel once the visitor chose to continue without it', () => {
    expect(bridgeNotice({ view: 'home', platform: 'macos', declined: true })).toBe('none')
    expect(bridgeNotice({ view: 'torrent', platform: 'macos', declined: true })).toBe('none')
  })

  it('shows a compact banner, never a block, on a torrent or share-link view', () => {
    expect(bridgeNotice({ view: 'torrent', platform: 'linux-x64' })).toBe('banner')
  })

  it('shows nothing on other catalog screens', () => {
    expect(bridgeNotice({ view: 'other', platform: 'windows' })).toBe('none')
  })

  it('never blocks on iOS: one quiet line on home, nothing elsewhere', () => {
    expect(bridgeNotice({ view: 'home', platform: 'ios' })).toBe('ios')
    expect(bridgeNotice({ view: 'torrent', platform: 'ios' })).toBe('none')
    expect(bridgeNotice({ view: 'home', platform: 'ios', declined: true })).toBe('ios')
    expect(bridgeNotice({ view: 'home', platform: 'ios', webrtc: false })).toBe('ios')
  })

  it('requires the bridge when in-page streaming cannot run, even after declining', () => {
    expect(bridgeNotice({ view: 'home', platform: 'windows', webrtc: false })).toBe('required')
    expect(bridgeNotice({ view: 'torrent', platform: 'windows', webrtc: false, declined: true })).toBe('required')
    expect(bridgeNotice({ view: 'other', platform: 'windows', webrtc: false })).toBe('none')
  })

  it('defaults to the home panel', () => {
    expect(bridgeNotice()).toBe('panel')
  })
})

describe('notice text', () => {
  it('has words for every answer that shows something', () => {
    for (const k of ['panel', 'required', 'banner', 'ios', 'decline']) expect(NOTICE_TEXT[k]).toMatch(/\w/)
  })
  it('explains what happens after "I\'ve started it"', () => {
    expect(recheckMessage(true)).toBe('Bridge connected.')
    expect(recheckMessage(false)).toMatch(/pairing link/)
  })
  it('stores the choice under one pref key', () => expect(PREF).toBe('noBridge'))
})
