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

  it('shows the front page at home without a bridge and with nothing in the library', () => {
    for (const platform of ['windows', 'android', 'ios', null]) expect(bridgeNotice({ view: 'home', platform })).toBe('front')
  })

  it('never hides a library behind it: one line at the top', () => {
    const at = { view: 'home', platform: 'windows', empty: false }
    expect(bridgeNotice(at)).toBe('banner')
    expect(bridgeNotice({ ...at, declined: true })).toBe('none')
    expect(bridgeNotice({ ...at, webrtc: false })).toBe('required')
    expect(bridgeNotice({ ...at, webrtc: false, declined: true })).toBe('required')
  })

  it('folds the bridge once the visitor chose to continue without it', () => {
    expect(bridgeNotice({ view: 'home', platform: 'macos', declined: true })).toBe('front-folded')
    expect(bridgeNotice({ view: 'torrent', platform: 'macos', declined: true })).toBe('none')
  })

  it('shows a compact banner, never a block, on a torrent or share-link view', () => {
    expect(bridgeNotice({ view: 'torrent', platform: 'linux-x64' })).toBe('banner')
  })

  it('shows nothing on other catalog screens', () => {
    expect(bridgeNotice({ view: 'other', platform: 'windows' })).toBe('none')
  })

  it('never blocks on iOS: one quiet line above a library, nothing elsewhere', () => {
    expect(bridgeNotice({ view: 'home', platform: 'ios', empty: false })).toBe('ios')
    expect(bridgeNotice({ view: 'torrent', platform: 'ios' })).toBe('none')
    expect(bridgeNotice({ view: 'home', platform: 'ios', declined: true, empty: false })).toBe('ios')
    expect(bridgeNotice({ view: 'home', platform: 'ios', webrtc: false, empty: false })).toBe('ios')
  })

  it('requires the bridge when in-page streaming cannot run, even after declining', () => {
    expect(bridgeNotice({ view: 'home', platform: 'windows', webrtc: false })).toBe('front-required')
    expect(bridgeNotice({ view: 'home', platform: 'windows', webrtc: false, declined: true })).toBe('front-required')
    expect(bridgeNotice({ view: 'torrent', platform: 'windows', webrtc: false, declined: true })).toBe('required')
    expect(bridgeNotice({ view: 'other', platform: 'windows', webrtc: false })).toBe('none')
  })

  it('defaults to the front page', () => {
    expect(bridgeNotice()).toBe('front')
  })
})

describe('notice text', () => {
  it('has words for every answer that shows something', () => {
    for (const k of ['required', 'banner', 'ios']) expect(NOTICE_TEXT[k]).toMatch(/\w/)
  })
  it('explains what happens after "I\'ve started it"', () => {
    expect(recheckMessage(true)).toBe('Bridge connected.')
    expect(recheckMessage(false)).toMatch(/pairing link/)
  })
  it('stores the choice under one pref key', () => expect(PREF).toBe('noBridge'))
})
