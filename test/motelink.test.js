import { describe, it, expect } from 'vitest'
import { linkIn, addressLink } from '../js/motelink.js'
import { href, parseRoute } from '../js/routes.js'
import { pairLink, newRoom, newPad } from '../js/pad-pair.js'
import { connectLink } from '../js/connect.js'

const HEX = '0123456789abcdef0123456789abcdef'
const SITE = 'https://example.org/mote/'
const J = SITE + '#j=192.168.1.20.6683.' + HEX
const P = SITE + '#j=192.168.1.20.6683.p' + HEX + '-100.101.102.103'
const R = pairLink(SITE + 'remote/', { room: newRoom(), ...newPad() })
const B = SITE + '#b=6680.' + HEX
const C = connectLink(SITE, { share: { addr: '192.168.1.20', tailscale: '100.101.102.103', port: 6683, pin: HEX }, key: 'p' + HEX, pair: { room: newRoom(), ...newPad() }, name: 'Desk' })

describe('a Mote link in a text', () => {
  it('each kind is known for what it is, also inside a sentence', () => {
    for (const [t, kind] of [[C, 'connect'], [J, 'join'], [P, 'join'], [R, 'remote'], [B, 'bridge'], [SITE + '#m=abc_-9', 'share'], [SITE + '#' + 'A'.repeat(40), 'share']]) {
      expect(linkIn(t)?.kind).toBe(kind); expect(linkIn(`  open ${t} please`)?.kind).toBe(kind)
    }
    expect(linkIn(P).value).toEqual({ ip: '192.168.1.20', port: 6683, key: 'p' + HEX, alt: '100.101.102.103' })
  })
  it('cut short, still being typed or encoded: never null, since it holds the key or a part of it', () => {
    const at = P.indexOf('#j=') + 3
    for (let n = at; n <= P.length; n++) expect(linkIn(P.slice(0, n))).not.toBeNull()
    // a connect link cut short is none, and never one of its halves; only the name at its end may be short
    for (let n = at; n <= C.lastIndexOf('~'); n++) expect(linkIn(C.slice(0, n))?.kind).toBe('bad')
    for (let n = C.lastIndexOf('~') + 1; n <= C.length; n++) expect(linkIn(C.slice(0, n))?.kind).toBe('connect')
    for (const t of ['p' + HEX, 'P' + HEX.toUpperCase(), P.toUpperCase(), '192.168.1.20.6683.p0123', '#p=abc', '#b=1']) expect(linkIn(t)?.kind).toBe('bad')
  })
  it('encoded once or twice it is the same link, and deeper still never a search', () => {
    const enc = encodeURIComponent; const all = t => [...t].map(c => '%' + c.charCodeAt(0).toString(16)).join('')
    for (const t of [J, P, R, B, C]) {
      for (const x of [enc(t), enc(enc(t)), enc(t).replace(/%3D/g, '%3d'), all(t), 'look: ' + enc(t) + ' 100% %zz']) expect(linkIn(x)).toEqual(linkIn(t))
      expect(linkIn(enc(enc(enc(t))))?.kind).toBe('bad'); expect(linkIn(enc(t.slice(0, t.indexOf('=') + 9)))?.kind).toBe('bad')
      expect(addressLink(href.search(enc(t))).link).toEqual(linkIn(t))
    }
  })
  it('a search stays a search', () => {
    for (const t of ['', null, 'sintel', 'c# in 21 days', '100% wolf', '%zz %', 'a%20b', 'version 1.2.3.4', 'peers:>3 #1', 'magnet:?xt=urn:btih:' + 'a'.repeat(40), 'a'.repeat(40), 'https://example.org/page#top', HEX]) expect(linkIn(t)).toBeNull()
  })
})
describe('an address that holds one', () => {
  it('gives it up: as the fragment, and as a search made of it', () => {
    for (const [t, hash] of [[J, '#/devices'], [P, '#/devices'], [R, '#/'], [B, '#/'], [C, '#/'], [P.slice(0, 50), '#/']]) {
      expect(addressLink(t.slice(t.indexOf('#')))?.hash).toBe(hash)
      const q = addressLink(href.search(t)); expect(q.hash).toBe(hash); expect(q.link).toEqual(linkIn(t))
    }
    for (const h of ['#j=junk', '#c=junk']) expect(addressLink(h)).toEqual({ link: { kind: 'bad', value: null }, hash: '#/' })
    expect(addressLink(href.search(SITE + '#m=abc')).link.kind).toBe('share')
  })
  it('other addresses are left alone', () => {
    for (const h of ['', '#/', '#/devices/sharing', '#m=abc', '#' + 'A'.repeat(40), href.search('sintel')]) expect(addressLink(h)).toBeNull()
    expect(parseRoute(href.search('sintel')).query.q).toBe('sintel')
  })
})
