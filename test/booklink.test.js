// Which links of a book the reader is asked about. A link is a stranger's: what leads inward is never offered.
import { describe, it, expect } from 'vitest'
import { bookLink, LINK_TEXT, MOTE_SITES } from '../js/booklink.js'

const never = a => expect([a, bookLink(a, ['pages.example.net'])]).toEqual([a, { never: true }])

describe('a link out of a book', () => {
  it('is asked about with the host as the browser reads it and the whole address', () => {
    expect(bookLink('https://www.example.org/a b?q=1#x')).toEqual({ ask: true, host: 'www.example.org', href: 'https://www.example.org/a%20b?q=1#x' })
    expect(bookLink('HTTP://EXAMPLE.ORG')).toMatchObject({ host: 'example.org' })
    expect(bookLink('https://exаmple.org/').host).toBe('xn--exmple-4nf.org') // a letter of another alphabet shows
    expect(bookLink('http://8.8.8.8:8080/x')).toMatchObject({ ask: true, host: '8.8.8.8' })
    expect(bookLink('http://172.32.0.1/')).toMatchObject({ ask: true })
    expect(bookLink('https://mote.watch.example.org/')).toMatchObject({ ask: true })
    expect(bookLink('https://notmote.watch/')).toMatchObject({ ask: true })
    expect(bookLink('https://localhost.example.org/')).toMatchObject({ ask: true })
  })
  it('is no link at all with another scheme, a name or a password', () => {
    for (const a of ['ftp://example.org/', 'javascript:alert(1)', 'file:///c:/x', 'data:text/html,x', 'magnet:?xt=urn:btih:0', 'https://user@example.org/', 'https://user:pw@example.org/', 'https://:pw@example.org/', 'not an address', '', 'http://']) {
      expect([a, bookLink(a)]).toEqual([a, null])
    }
  })
  it('is never offered when it leads to this computer or the network, however it is written', () => {
    for (const a of ['http://localhost/', 'http://LOCALHOST:6683/x', 'http://localhost./', 'http://a.localhost/', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'http://0.0.0.0/', 'http://0/',
      'http://10.0.0.1/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/', 'http://192.0.0.8/', 'http://198.18.0.1/', 'http://169.254.169.254/', 'http://100.64.0.1/', 'http://224.0.0.1/', 'http://255.255.255.255/',
      'http://１９２.１６８.１.１/', 'http://192%2e168.1.1/', 'http://192。168。1。1/',
      'http://[::1]/', 'http://[fe80::1]/', 'http://[fd00::1]/', 'http://[::ffff:192.168.1.1]/', 'http://[2001:db8::1]/',
      'http://printer/', 'http://router./', 'http://nas.local/', 'http://nas.local./', 'http://x.lan/', 'http://x.home.arpa/', 'http://x.internal/', 'http://fritz.box/', 'http://127.0.0.1.nip.io/', 'http://app.localtest.me/']) never(a)
  })
  it('is never offered when it leads to Mote itself, where a pairing or join link could hide', () => {
    for (const a of ['https://mote.watch/#p=1', 'https://MOTE.WATCH./', 'https://www.mote.watch/', 'https://jaminb.github.io/mote/', 'https://appassets.androidplatform.net/', 'https://pages.example.net/x']) never(a)
    expect(MOTE_SITES).toContain('mote.watch')
    expect(bookLink('https://pages.example.net/x')).toMatchObject({ ask: true }) // another copy of Mote is not this one
    expect(bookLink('https://example.org/', ['', undefined])).toMatchObject({ ask: true })
  })
  it('has the words of the issue', () => {
    expect(LINK_TEXT.ask('example.org')).toBe('Open example.org in your browser?')
    expect(LINK_TEXT.never).toBe('Mote does not open this link. It leads into your own network or to Mote itself, where a book has no business.')
  })
})
