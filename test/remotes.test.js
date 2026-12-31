import { describe, it, expect } from 'vitest'
import { stepText } from '../js/otherstep.js'
import './intl.js'
import {
  parseJoin, joinLink, linkBase, shareLink, joinTries, addrLines, vpnNote, vpnTick, joinAddrs, remoteAddr, addrLabel, isTailscale, linkNote, isPrivate, cleanName, shortName, checkListing, mergeListing, LIST_LIMITS, entryOf, shelves, statusOf,
  stateWords, joinError, joinDone, joinOnPhone, shareLine, shareState, shareChange, shareDone, shareDue, shareUnread, diskShareLine, linkLine, remoteLine, vpnNear, pollDue, POLL, TEXT, STATE_DOT, PIVOT_OFF
} from '../js/remotes.js'
import { SHARED_MAX } from '../js/routes.js'
import { fmtBytes } from '../js/format.js'

const KEY = '3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40'
const HASH = '08ada5a7a6183aae1e09d831df6748d566095a10'
const CODE = '192.168.1.20.6683.' + KEY
const J = { ip: '192.168.1.20', port: 6683, key: KEY }

describe('parseJoin', () => {
  it('reads a play link: its key keeps the p, with either address', () => {
    expect(parseJoin('#j=192.168.1.20.6683.p' + KEY)).toEqual({ ...J, key: 'p' + KEY })
    expect(parseJoin(joinLink('https://example.org/mote/', { ...J, key: 'p' + KEY, alt: '100.101.102.103' }))).toEqual({ ...J, key: 'p' + KEY, alt: '100.101.102.103' })
    for (const bad of ['q' + KEY, 'pp' + KEY, 'p' + KEY + '0', 'P' + KEY]) expect(parseJoin('#j=192.168.1.20.6683.' + bad)).toBe(null)
  })
  it.each([
    'https://example.org/mote/#j=' + CODE,
    '#j=' + CODE,
    CODE,
    'open this: https://example.org/#j=' + CODE + ' thanks',
    '  ' + CODE + '\n'
  ])('reads %s', t => expect(parseJoin(t)).toEqual(J))

  it.each([
    '', null, 'hello',
    '192.168.1.256.6683.' + KEY,
    '192.168.01.20.6683.' + KEY,
    '192.168.1.20.80.' + KEY,
    '192.168.1.20.70000.' + KEY,
    '192.168.1.20.06683.' + KEY,
    '192.168.1.20.6683.' + KEY.slice(1),
    '192.168.1.20.6683.' + KEY.toUpperCase(),
    '192.168.1.20.6683.' + KEY + 'a',
    '300.192.168.1.20.6683.' + KEY,
    '#j=desk-pc.6683.' + KEY
  ])('refuses %s', t => expect(parseJoin(t)).toBe(null))

  it('reads a Tailscale (100.64.0.0/10) address like any other: the bridge decides what it may call', () => {
    expect(parseJoin('#j=100.101.102.103.6683.' + KEY)).toEqual({ ip: '100.101.102.103', port: 6683, key: KEY })
  })

  it('reads no further than shared text is read', () => {
    expect(parseJoin('x'.repeat(SHARED_MAX) + ' #j=' + CODE)).toBe(null)
    const t0 = Date.now(); parseJoin('1.'.repeat(SHARED_MAX)); expect(Date.now() - t0).toBeLessThan(500)
  })

  it('round-trips with joinLink, dropping any old fragment', () => {
    const link = joinLink('https://example.org/mote/#/bridges', J)
    expect(link).toBe('https://example.org/mote/#j=' + CODE)
    expect(parseJoin(link)).toEqual(J)
    // made on the devices view (the bridges view's new address): the same link
    expect(joinLink('https://example.org/mote/#/devices/sharing', J)).toBe(link)
  })
})

describe('links with two addresses', () => {
  const TS = '100.101.102.103'
  const dual = { ...J, alt: TS }
  it('round-trips, also in a sentence', () => {
    const link = joinLink('https://example.org/mote/', dual)
    expect(link).toBe('https://example.org/mote/#j=' + CODE + '-' + TS)
    expect(parseJoin(link)).toEqual(dual)
    expect(parseJoin(`open ${link}. Thanks`)).toEqual(dual)
    expect(parseJoin(CODE + '-' + J.ip)).toEqual(J)
  })
  it('refuses a public address, and never reads half of one', () => {
    expect(parseJoin(CODE + '-203.0.113.7')).toBe(null)
    expect(parseJoin(CODE + '-100.101.102.1034')).toEqual(J)
    expect(parseJoin(CODE + '-100.101.102.103.4')).toEqual(J)
    expect(parseJoin(CODE + '-desk')).toEqual(J)
  })
  it('a page of 0.6 reads the first address and ignores the rest', () => {
    const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
    const old = new RegExp(`(?:^|[^0-9A-Za-z.])(${octet}\\.${octet}\\.${octet}\\.${octet})\\.(\\d{4,5})\\.([0-9a-f]{32})(?![0-9A-Za-z])`)
    expect(old.exec(' ' + CODE + '-' + TS).slice(1)).toEqual([J.ip, '6683', KEY])
  })
  it('gives a bridge both, one before 0.7 each in turn, the home network first', () => {
    const tsFirst = { ...J, ip: TS, alt: J.ip }
    expect(joinTries(dual, true)).toEqual([dual])
    expect(joinTries(tsFirst, true)).toEqual([tsFirst], 'a 0.7 bridge orders them itself')
    expect(joinTries(J, false)).toEqual([J])
    expect(joinTries(dual, false)).toEqual([J, { ...J, ip: TS }])
    // an old bridge cannot tell whether Tailscale runs there: a 100.64.0.0/10 address is never asked first
    expect(joinTries(tsFirst, false)).toEqual([J, { ...J, ip: TS }])
    expect(joinTries(dual, false).some(x => 'alt' in x)).toBe(false)
    const lan2 = { ...J, alt: '10.0.0.2' }
    expect(joinTries(lan2, false)).toEqual([J, { ...J, ip: '10.0.0.2' }], 'two home addresses keep their order')
  })
  it('names every address this bridge has, the home network first for older pages and bridges', () => {
    const at = 'https://example.org/'
    expect(shareLink(at, { addr: J.ip, port: 6683 }, KEY)).toBe(at + '#j=' + CODE)
    expect(shareLink(at, { addr: J.ip, tailscale: TS, port: 6683 }, KEY)).toBe(at + '#j=' + CODE + '-' + TS)
    expect(shareLink(at, { addr: null, tailscale: TS, port: 6683 }, KEY)).toBe(at + `#j=${TS}.6683.${KEY}`)
    expect(shareLink(at, { addr: null, tailscale: null, port: 6683 }, KEY)).toBe(null)
    expect(shareLink(at, null, KEY)).toBe(null)
  })
  it('a bridge before 0.7 answers /share without tailscale: the link is as before', () => {
    const at = 'https://example.org/'
    expect(shareLink(at, { addr: J.ip, port: 6683, on: true }, KEY)).toBe(at + '#j=' + CODE)
    expect(addrLines({ addr: J.ip, port: 6683 })).toEqual([{ label: 'this network', addr: J.ip + ':6683' }])
  })
  it('a link with both round-trips, and a Tailscale-first one (made by hand) still reads', () => {
    const link = shareLink('https://example.org/mote/', { addr: J.ip, tailscale: TS, port: 6683 }, KEY)
    expect(parseJoin(link)).toEqual(dual)
    expect(parseJoin(`see ${link}.`)).toEqual(dual)
    expect(parseJoin(`#j=${TS}.6683.${KEY}-${J.ip}`)).toEqual({ ip: TS, port: 6683, key: KEY, alt: J.ip })
  })
  it('labels each address', () => {
    expect(isTailscale(TS)).toBe(true)
    expect(isTailscale('100.64.0.1')).toBe(true)
    for (const ip of [J.ip, '10.0.0.2', '100.63.255.255', '100.128.0.0', '203.0.113.7', 'x', '']) expect(isTailscale(ip)).toBe(false)
    expect(addrLabel(TS)).toBe('Tailscale')
    expect(addrLabel(J.ip)).toBe('this network')
    expect(addrLines({ addr: J.ip, tailscale: TS, port: 6683 })).toEqual([
      { label: 'Tailscale', addr: TS + ':6683' },
      { label: 'this network', addr: J.ip + ':6683' }
    ])
    expect(addrLines({ tailscale: TS, addr: null, port: 6683 })).toEqual([{ label: 'Tailscale', addr: TS + ':6683' }])
    expect(addrLines({ addr: null, tailscale: null, port: 6683 })).toEqual([])
    expect(addrLines({ addr: J.ip })).toEqual([], 'not listening')
    expect(addrLines(null)).toEqual([])
    expect(vpnNote({ vpn: true })).toMatch(/^A VPN may be on\. .*local network traffic\.$/)
    const V = '10.13.7.9'
    expect(vpnNote({ vpn: true, vpnAddr: V, port: 6683 })).toMatch(/local network traffic\. .*same VPN.* 10\.13\.7\.9:6683\.$/)
    expect(vpnNote({ vpn: true, vpnAddr: V, port: 6683, tailscale: TS })).toMatch(/10\.13\.7\.9:6683\.$/)
    // home first; the VPN's address in the second place only when asked for, and unless Tailscale has it
    const s = { addr: J.ip, tailscale: null, vpn: true, vpnAddr: V, port: 6683 }
    expect(parseJoin(shareLink('https://x.example/', s, J.key)).alt).toBeUndefined()
    expect(parseJoin(shareLink('https://x.example/', s, J.key, V))).toEqual({ ip: J.ip, port: 6683, key: J.key, alt: V })
    // a play code gives nothing away with its first request, so it always has it
    expect(parseJoin(shareLink('https://x.example/', s, 'p' + J.key)).alt).toBe(V)
    expect(vpnTick(s)).toMatchObject({ at: V, label: 'also in links' })
    // another VPN since the tick: its address was never ticked
    const other = { ...s, vpnAddr: '10.44.0.3' }
    expect(parseJoin(shareLink('https://x.example/', other, J.key, V)).alt).toBeUndefined()
    expect(linkNote(other, V)).toMatch(/on this network only\./)
    // no home network: the one address is the VPN's, and it needs the tick too
    const only = { addr: V, addrVpn: true, tailscale: null, vpn: false, vpnAddr: null, port: 6683 }
    expect(shareLink('https://x.example/', only, J.key)).toBe(null)
    expect(shareLink('https://x.example/', only, J.key, '10.44.0.3')).toBe(null)
    expect(linkNote(only)).toBe(TEXT.vpnOnly)
    expect(vpnNote(only)).toMatch(/only on a VPN/)
    expect(vpnTick(only)).toMatchObject({ at: V })
    expect(addrLines(only)).toEqual([{ label: 'VPN', addr: `${V}:6683` }])
    expect(parseJoin(shareLink('https://x.example/', only, J.key, V))).toEqual({ ip: V, port: 6683, key: J.key })
    expect(linkNote(only, V)).toMatch(/same VPN only/)
    expect(parseJoin(shareLink('https://x.example/', only, 'p' + J.key)).ip).toBe(V)
    // two VPNs and no home network: the tick is for one of them, a play code may have both
    const two = { ...only, vpn: true, vpnAddr: '10.44.0.3' }
    expect(vpnTick(two)).toMatchObject({ at: V })
    expect(shareLink('https://x.example/', two, J.key)).toBe(null)
    expect(parseJoin(shareLink('https://x.example/', two, J.key, V))).toEqual({ ip: V, port: 6683, key: J.key })
    expect(parseJoin(shareLink('https://x.example/', two, 'p' + J.key))).toMatchObject({ ip: V, alt: '10.44.0.3' })
    // with Tailscale a link has that alone until the tick
    const both = { ...only, tailscale: TS }
    expect(parseJoin(shareLink('https://x.example/', both, J.key))).toEqual({ ip: TS, port: 6683, key: J.key })
    expect(linkNote(both)).toMatch(/over Tailscale only/)
    expect(parseJoin(shareLink('https://x.example/', both, J.key, V))).toMatchObject({ ip: V, alt: TS })
    expect(joinAddrs({ ip: J.ip, port: 6683, alt: V })).toEqual([`${J.ip}:6683 · this network`, `${V}:6683 · its VPN`])
    for (const no of [{ ...s, tailscale: TS }, { ...s, vpnAddr: null }, {}, null]) expect(vpnTick(no)).toBe(null)
    expect(parseJoin(shareLink('https://x.example/', { ...s, tailscale: TS }, J.key, V)).alt).toBe(TS)
    expect(parseJoin(shareLink('https://x.example/', { ...s, vpnAddr: null }, J.key, V)).alt).toBeUndefined()
    expect(joinTries({ ...J, alt: V }, false).map(x => x.ip)).toEqual([J.ip, V])
    expect(linkNote(s, V)).toMatch(/on this network and for devices on the same VPN\./)
    expect(linkNote(s)).toMatch(/on this network only\./)
    for (const s of [{ vpn: false }, {}, { vpn: 'yes' }, null]) expect(vpnNote(s)).toBe('')
    expect(joinAddrs({ ...J, ip: TS, alt: J.ip })).toEqual([`${TS}:6683 · Tailscale`, `${J.ip}:6683 · this network`])
    expect(joinAddrs(dual)).toEqual([`${TS}:6683 · Tailscale`, `${J.ip}:6683 · this network`], 'Tailscale first on screen only')
    expect(joinAddrs(J)).toEqual([`${J.ip}:6683 · this network`])
  })
  it('says which address a bridge answered at', () => {
    const bare = { ip: J.ip, label: '' }
    expect(remoteAddr({ addr: J.ip + ':6683', reached: TS })).toEqual({ ip: TS, label: 'Tailscale' })
    expect(remoteAddr({ addr: TS + ':6683', reached: J.ip })).toEqual({ ip: J.ip, label: 'this network' })
    expect(remoteAddr({ addr: J.ip + ':6683', reached: null })).toEqual(bare, 'not asked yet in this run, or an older bridge')
    expect(remoteAddr({ addr: J.ip + ':6683' })).toEqual(bare)
    expect(remoteAddr({ addr: J.ip + ':6683', reached: '203.0.113.7' })).toEqual(bare, 'never shown as reached')
    expect(remoteAddr({ addr: J.ip + ':6683', reached: 7 })).toEqual(bare)
    expect(remoteAddr(null)).toEqual({ ip: '', label: '' })
  })
  it('opens the public page when this one is served from here', () => {
    const loc = u => new URL(u)
    const site = 'https://example.org/mote'
    for (const u of ['http://127.0.0.1:8000/', 'http://localhost:8000/x', 'http://192.168.1.20:8000/', 'http://[::1]:8000/']) expect(linkBase(loc(u), site)).toBe(site + '/')
    expect(linkBase(loc('https://fork.example/mote/'), site)).toBe('https://fork.example/mote/')
    for (const bad of [undefined, 'http://127.0.0.1:8000', 'javascript:1', 7]) expect(linkBase(loc('http://127.0.0.1:8000/'), bad)).toBe('http://127.0.0.1:8000/')
  })
  it('says where a link works', () => {
    expect(linkNote({ addr: J.ip, tailscale: TS })).toBe('A link works without asking, on this network and over Tailscale (100.101.102.103) for people on your tailnet or who you shared this computer with. Anyone who has it can see the list until you revoke it.')
    expect(linkNote({ addr: J.ip, tailscale: null })).toBe('A link works without asking, on this network only. Anyone who has it can see the list until you revoke it.')
    expect(linkNote({ addr: null, tailscale: TS })).toContain('over Tailscale only, for people on your tailnet')
    expect(linkNote({ addr: J.ip })).toBe(TEXT.linkNote)
    expect(linkNote(null)).toBe(TEXT.linkNote)
  })
})

describe('names and addresses', () => {
  it('knows RFC 1918 and CGNAT/Tailscale', () => {
    for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.20', '100.64.0.1', '100.127.255.254']) expect(isPrivate(ip)).toBe(true)
    // the neighbours just outside each range are computed, so no public address is written down
    const step = (ip, d) => { const n = ip.split('.').reduce((a, o) => a * 256 + +o, 0) + d; return [24, 16, 8, 0].map(s => Math.floor(n / 2 ** s) % 256).join('.') }
    const outside = [step('172.31.255.255', 1), step('192.168.255.255', 1), step('100.64.0.0', -1), step('100.127.255.255', 1), step('10.0.0.0', -1)]
    expect(outside[2]).toMatch(/^100\.63\./)
    for (const ip of ['203.0.113.7', ...outside, '127.0.0.1', 'x', '1.2.3', '1.2.3.400']) expect(isPrivate(ip)).toBe(false)
  })
  it('cleans and shortens names', () => {
    expect(cleanName('  desk-pc ')).toBe('desk-pc')
    expect(cleanName('a\nb\u0007c\u0085')).toBe('abc')
    expect(cleanName('x'.repeat(40))).toHaveLength(32)
    expect(cleanName(null)).toBe('')
    expect(cleanName('an\u202ena\u200b-\u2066lap\u00adtop\u2028\ufeff\u{e0041}')).toBe('anna-laptop')
    expect(cleanName('Büro 2 – 書斎')).toBe('Büro 2 – 書斎')
    expect(shortName('desk-pc')).toBe('desk-pc')
    expect(shortName('a-very-long-bridge-name')).toBe('a-very-long-bri…')
    expect([...shortName('a-very-long-bridge-name')]).toHaveLength(16)
  })
})

const torrent = (over = {}) => ({
  infoHash: HASH.toUpperCase(),
  name: 'Sintel',
  magnet: `magnet:?xt=urn:btih:${HASH}&dn=Sintel&tr=udp%3A%2F%2Ftracker.example%3A1337`,
  added: 5,
  files: [{ path: 'Sintel/Sintel.mp4', length: 100 }, { path: 'Sintel/poster.jpg', length: 4 }],
  ...over
})

describe('checkListing: plugins of a paired bridge', () => {
  const sha256 = 'a'.repeat(64)
  const p = (over = {}) => ({ id: 'org.example.one', version: '1.2.0', sha256, ...over })
  const read = plugins => checkListing({ v: 1, torrents: [], plugins }).plugins
  it('says nothing when the bridge does not, and keeps what a short answer leaves standing', () => {
    const l = checkListing({ v: 1, torrents: [] })
    expect(l.plugins).toBe(null)
    const full = checkListing({ v: 1, torrents: [], plugins: [p()] })
    expect(full.plugins).toEqual([p()])
    expect(mergeListing(full, checkListing({ v: 1, same: true })).plugins).toEqual([p()])
    expect(mergeListing(full, l).plugins).toBe(null) // turned off there: forgotten
    expect(read([])).toEqual([])
  })
  it('keeps only what is exactly right', () => {
    for (const v of [{}, 'x', 7, true, { length: 1, 0: p() }]) expect(read(v)).toBe(null)
    const bad = [null, 7, [], 'org.example.one', p({ id: '<img src=x>' }), p({ id: 'Org.Example' }), p({ id: 'one' }), p({ id: 'a.' + 'b'.repeat(64) }), p({ id: 5 }),
      p({ version: '1.0' }), p({ version: 'x'.repeat(10 * 1024 * 1024) }), p({ version: '1.0.0-' + 'a'.repeat(60) }), p({ version: '1.0.0\n' }), p({ version: 1 }),
      p({ sha256: 'a'.repeat(63) }), p({ sha256: 'A'.repeat(64) }), p({ sha256: null }), Object.create(p()), JSON.parse('{"__proto__":{"id":"org.example.one","version":"1.0.0","sha256":"' + sha256 + '"}}')]
    expect(read(bad)).toEqual([])
    expect(read([...bad, p({ more: 'x', name: '<b>' })])).toEqual([p()])
    expect(read([p(), p({ version: '9.9.9' })])).toEqual([p()]) // each id once
    expect(read(Array.from({ length: 10000 }, (_, i) => p({ id: 'org.e' + i })))).toHaveLength(64)
  })
})

describe('checkListing: another bridge\'s list is hostile', () => {
  it('keeps well-formed torrents, lowercases hashes and keeps trackers from a matching magnet', () => {
    const l = checkListing({ v: 1, name: 'DESK\n', etag: '0123456789abcdef', truncated: true, torrents: [torrent()] })
    expect(l).toMatchObject({ same: false, name: 'DESK', etag: '0123456789abcdef', truncated: true, dropped: 0 })
    expect(l.torrents[0]).toEqual({ infoHash: HASH, name: 'Sintel', added: 5, trackers: ['udp://tracker.example:1337'], files: torrent().files, size: 104, cut: false })
  })

  it('reads the short "same" answer', () => {
    expect(checkListing({ v: 1, same: true, etag: '0123456789abcdef' })).toMatchObject({ same: true, etag: '0123456789abcdef', torrents: [] })
  })

  it.each([null, [], 'x', { v: 2, torrents: [] }, { torrents: [] }, { v: 1 }, { v: 1, torrents: {} }])('refuses %j', j => {
    expect(checkListing(j)).toBe(null)
  })

  it('drops bad torrents and counts them', () => {
    const bad = [
      null, [], torrent({ infoHash: 'xyz' }), torrent({ name: 7 }), torrent({ name: 'n'.repeat(256) }), torrent({ files: [] }),
      torrent({ files: [{ path: 'a', length: -1 }] }), torrent({ files: [{ path: 'a', length: 1.5 }] }),
      torrent({ files: [{ path: 'a', length: 2 ** 60 }] }), torrent({ files: [{ path: 'a' }] }),
      torrent({ files: [{ path: 'p'.repeat(1025), length: 1 }] }), torrent({ files: [{ path: '', length: 1 }] }),
      torrent({ files: [null] })
    ]
    const l = checkListing({ v: 1, torrents: [torrent(), torrent(), ...bad] })
    expect(l.torrents).toHaveLength(1)
    expect(l.dropped).toBe(1 + bad.length) // the duplicate too
  })

  it('takes what the other Mote says of the trackers, and nothing from an older one', () => {
    const m = `magnet:?xt=urn:btih:${HASH}`
    const told = magnet => entryOf(checkListing({ v: 1, torrents: [torrent({ magnet })] }).torrents[0]).told
    expect(told(m + '&tr=udp%3A%2F%2Ft%3A1&x.mote=all')).toBe('all')
    expect(told(m + '&x.mote=all')).toBe('none')
    expect(told(m + '&tr=udp%3A%2F%2Ft%3A1&x.mote=part')).toBe('part')
    expect(told(m + '&tr=udp%3A%2F%2Ft%3A1')).toBeUndefined()
    expect(told(m + '&tr=udp%3A%2F%2Ft%3A1'.repeat(33) + '&x.mote=all')).toBe('part') // not all of them are taken
    expect(told('magnet:?xt=urn:btih:' + 'b'.repeat(40) + '&x.mote=all')).toBeUndefined()
  })
  it('never follows a magnet that names another torrent', () => {
    const l = checkListing({ v: 1, torrents: [torrent({ magnet: 'magnet:?xt=urn:btih:' + 'b'.repeat(40) + '&tr=udp%3A%2F%2Fevil%3A1' })] })
    expect(l.torrents[0].trackers).toEqual([])
    expect(checkListing({ v: 1, torrents: [torrent({ magnet: 7, added: -1 })] }).torrents[0]).toMatchObject({ trackers: [], added: 0 })
  })

  it('reads own properties only', () => {
    const t = JSON.parse(`{"infoHash":"${HASH}","name":"x","__proto__":{"files":[{"path":"a","length":1}]}}`)
    expect(checkListing({ v: 1, torrents: [t] }).torrents).toEqual([])
    const proto = JSON.parse('{"__proto__":{"v":1,"torrents":[]}}')
    expect(checkListing(proto)).toBe(null)
  })

  it('caps torrents and files in all, and says truncated', () => {
    const one = [{ path: 'a.mkv', length: 1 }]
    const many = Array.from({ length: LIST_LIMITS.torrents + 3 }, (_, i) => torrent({ infoHash: i.toString(16).padStart(40, '0'), files: one }))
    const l = checkListing({ v: 1, torrents: many })
    expect(l.torrents).toHaveLength(LIST_LIMITS.torrents)
    expect(l).toMatchObject({ truncated: true, dropped: 0 })
    expect(checkListing({ v: 1, torrents: many.slice(0, 5) }).truncated).toBe(false)
  })

  it('keeps at most perTorrent files of a torrent, its size from them all', () => {
    const files = Array.from({ length: LIST_LIMITS.perTorrent + 50 }, (_, i) => ({ path: 'Film/extras/' + i + '.mkv', length: 2 }))
    const l = checkListing({ v: 1, torrents: [torrent({ files })] })
    const t = l.torrents[0]
    expect(t.files).toHaveLength(LIST_LIMITS.perTorrent)
    expect(t).toMatchObject({ cut: true, size: 2 * (LIST_LIMITS.perTorrent + 50) })
    expect(l.truncated).toBe(true)
    expect(entryOf(t)).toMatchObject({ cut: true, size: 2 * (LIST_LIMITS.perTorrent + 50) })
    expect(entryOf(t).files).toHaveLength(LIST_LIMITS.perTorrent)
    // a bad file anywhere still drops the torrent, even past the files kept
    const bad = [...files, { path: '', length: 1 }]
    expect(checkListing({ v: 1, torrents: [torrent({ files: bad })] }).torrents).toEqual([])
  })

  it('stops at `kept` files in all, and at `files` read in all', () => {
    const full = n => Array.from({ length: n }, (_, i) => ({ path: 'f' + i, length: 1 }))
    const per = LIST_LIMITS.perTorrent
    const ts = Array.from({ length: LIST_LIMITS.kept / per + 2 }, (_, i) => torrent({ infoHash: i.toString(16).padStart(40, '0'), files: full(per) }))
    const l = checkListing({ v: 1, torrents: ts })
    expect(l.torrents).toHaveLength(LIST_LIMITS.kept / per)
    expect(l.torrents.reduce((n, t) => n + t.files.length, 0)).toBe(LIST_LIMITS.kept)
    expect(l.truncated).toBe(true)
    const huge = checkListing({ v: 1, torrents: [torrent({ files: full(LIST_LIMITS.files) }), torrent({ infoHash: 'c'.repeat(40), files: full(1) })] })
    expect(huge.torrents.map(t => t.infoHash)).toEqual([HASH])
    expect(huge.truncated).toBe(true)
  })
})

describe('entries and shelves', () => {
  it('shapes an entry like the library\'s', () => {
    const t = checkListing({ v: 1, torrents: [torrent()] }).torrents[0]
    expect(entryOf(t)).toEqual({ h: HASH, n: 'Sintel', size: 104, files: [{ p: 'Sintel/Sintel.mp4', l: 100 }, { p: 'Sintel/poster.jpg', l: 4 }], tr: ['udp://tracker.example:1337'], added: 5, cut: false })
    expect(entryOf(t, []).tr).toEqual([])
  })

  it('groups by kind, newest first, and leaves out empty shelves', () => {
    const e = (h, kind, added) => ({ h, cls: kind && { kind }, added })
    const s = shelves([e('a', 'movie', 1), e('b', 'video', 3), e('c', 'series', 2), e('d', 'album', 1), e('e', 'track', 1), e('f', 'images', 9), e('g', null, 0), e('h', 'audiobook', 1), e('i', 'movie', 1)])
    expect(s.map(x => x.id)).toEqual(['movies', 'shows', 'music', 'audiobooks', 'other'])
    expect(s[0].items.map(x => x.h)).toEqual(['b', 'a', 'i'])
    expect(s[4].items.map(x => x.h)).toEqual(['f', 'g'])
    expect(shelves([e('a', 'series', 1)]).map(x => x.id)).toEqual(['shows'])
    expect(shelves([e('a', 'episode', 1)]).map(x => x.id)).toEqual(['shows'])
    expect(shelves([])).toEqual([])
  })
})

describe('states and words', () => {
  it.each([
    [null, 'asking'],
    [{ ok: true }, 'online'],
    [{ status: 0 }, 'nobridge'],
    [{ status: 404, error: 'no such bridge' }, 'gone'],
    [{ status: 403, error: 'refused' }, 'revoked'],
    [{ status: 502, error: 'unreachable' }, 'offline'],
    [{ status: 502, error: 'bad answer' }, 'bad'],
    [{ status: 403, error: 'blocked (address)' }, 'bad'],
    [{ status: 500 }, 'bad']
  ])('%j -> %s', (r, s) => expect(statusOf(r)).toBe(s))

  it('has words, a dot and a pivot look for every state', () => {
    for (const s of ['asking', 'online', 'offline', 'revoked', 'gone', 'nobridge', 'bad']) {
      const w = stateWords(s, { name: 'desk-pc', addr: '192.168.1.20:6683', count: 2 })
      expect(w.row).toBeTruthy()
      expect(s in STATE_DOT).toBe(true)
    }
    expect(stateWords('online', { count: 42 }).row).toBe('42 torrents')
    expect(stateWords('online', { name: 'desk-pc' })).toEqual({ row: 'no torrents yet', view: 'desk-pc has no torrents yet.' })
    expect(stateWords('offline', { name: 'attic', addr: '10.0.0.4:6683' }).view).toBe('attic is not answering at 10.0.0.4:6683. It may be off, on another network, or have a new address.')
    expect(stateWords('revoked', { name: 'x' }).view).toBe('x no longer accepts this link.')
    expect(stateWords('revoked', { name: 'x' }).steps.map(stepText)).toEqual(['On x: devices, sharing, press “new link”, then “copy link”.'])
    expect(stateWords('revoked', { name: 'x', via: 'nearby' }).view).toBe('x no longer allows this computer.')
    expect(stateWords('offline', { name: 'x', via: 'nearby' })).toMatchObject({ view: 'x is not answering. It may be off or on another network.', hint: 'If it has a new address on this network, open devices, then nearby: it is found again by itself.' })
    expect(remoteLine({ state: 'revoked', via: 'nearby', addr: '10.0.0.2:1' })).toBe('no longer allowed · 10.0.0.2')
    expect(stateWords().row).toBe('unexpected answer')
    expect(PIVOT_OFF.has('online')).toBe(false)
    expect(PIVOT_OFF.has('offline')).toBe(true)
  })

  it.each([
    [0, '', 'goes through the bridge on this computer'],
    [403, 'refused', 'does not accept this link'],
    [403, 'blocked (address): other bridges are reached on a private network or Tailscale only', 'not on a home network'],
    [409, 'this bridge already remembers 8 others; remove one first', 'already remembers 8'],
    [409, 'sharing and other bridges need the bridge\'s data directory', '--no-cache'],
    [404, '', '0.6.0'],
    [502, 'unreachable', 'No bridge answered at 192.168.1.20:6683'],
    [400, 'ip must be', 'not a link from a bridge'],
    [502, 'bad answer', 'cannot read (bad answer)'],
    [500, '', 'cannot read.']
  ])('connect error %s %s', (status, error, words) => expect(joinError(status, error, '192.168.1.20:6683').text).toContain(words))

  it('says connected or address updated', () => {
    expect(joinDone({ name: 'desk-pc', updated: false })).toBe('Connected to desk-pc')
    expect(joinDone({ name: 'desk-pc', updated: true })).toBe('Address updated for desk-pc')
  })

  it('words the sharing lines', () => {
    expect(shareLine(null)).toBe('reading…')
    expect(shareLine({ available: false })).toBe(TEXT.noData)
    expect(shareLine({ available: true, on: false })).toBe(TEXT.shareOff)
    expect(shareLine({ available: true, on: true, torrents: 42 })).toContain('the 42 torrents this bridge knows: names, file lists, magnet links. Never the files.')
    expect(shareLine({ available: true, on: true })).toContain('0 torrents')
    expect(shareLine({ available: true, on: true, torrents: 12 }, true)).toBe('On. Bridges you allow can see the 12 torrents this bridge knows: names, file lists, magnet links. Never the files.')
    expect(shareLine({ available: true, on: true, torrents: 12 }, true, true)).toBe('On. Bridges you allow can see the 12 torrents this bridge knows: names, file lists, magnet links. Not the files, unless you let one play from here.')
    expect(shareLine({ available: true, on: true, torrents: 12 }, false, true)).toContain('Never the files.')
    expect(shareLine({ available: true, on: true, torrents: 12 })).toContain('Bridges with a link')
    expect(diskShareLine(null)).toBe(null)
    expect(diskShareLine({ share: { available: false } })).toBe(null)
    expect(diskShareLine({ share: { available: true, on: false } })).toEqual({ text: 'sharing: off · ', link: 'share this bridge’s list' })
    expect(diskShareLine({ share: { available: true, on: true, links: 2 } })).toEqual({ text: 'sharing: on · 2 links · ', link: 'manage' })
    expect(diskShareLine({ share: { available: true, on: true } }).text).toBe('sharing: on · 0 links · ')
  })

  it('a read that failed says so and is asked again, never that the bridge has no data directory', () => {
    const none = shareUnread(null, 500)
    expect(shareLine(none)).toBe(TEXT.shareUnread)
    expect(shareState(none)).toBe('off')
    expect(shareDue(none, { now: 2000, at: 0 })).toBe(true)
    expect(shareDue(none, { now: 1999, at: 0 })).toBe(false)
    expect(shareDue(none, { now: 9000, at: 0, visible: false })).toBe(false)
    expect(shareUnread({ available: true, on: true }, undefined)).toEqual(none) // 0.9: what it said may no longer hold
    const wish = { available: true, on: false, wanted: true, waiting: 'port' }
    expect(shareUnread(wish, 500)).toBe(wish) // the way to take it back stays
    expect(shareLine(shareUnread(null, 404))).toBe(TEXT.noData) // a bridge without sharing: not asked again
    expect(shareDue(shareUnread(null, 404), { now: 1e6, at: 0 })).toBe(false)
  })

  // GET /share of a 0.10 bridge
  const W = { available: true, on: false, wanted: true, waiting: 'network', port: 6683, addr: null, tailscale: null, links: [] }
  it('tells a wish that waits from sharing that is off or on', () => {
    expect(shareState(null)).toBe('off')
    expect(shareState({ on: true })).toBe('on') // 0.9
    expect(shareState({ on: false })).toBe('off')
    expect(shareState(W)).toBe('waiting')
    expect(shareState({ ...W, waiting: null })).toBe('waiting') // wanted, the first try still to come
    expect(shareState({ ...W, on: true })).toBe('waiting') // the network went away while it runs
    expect(shareState({ ...W, on: true, waiting: null })).toBe('on')
    expect(shareState({ ...W, wanted: false, waiting: null })).toBe('off')
  })

  it('says what sharing waits for', () => {
    expect(shareLine(W)).toBe('On, but this computer is on no network now. Sharing starts once this computer is on a network.')
    expect(shareLine({ ...W, on: true })).toBe(shareLine(W))
    expect(shareLine({ ...W, waiting: 'port' })).toBe('On, but another program uses its port (6683). Sharing starts once that port is free.')
    expect(shareLine({ ...W, waiting: 'port', port: null })).toContain('uses its port. Sharing')
    expect(shareLine({ ...W, waiting: 'save' })).toContain('could not write its sharing file')
    expect(shareLine({ ...W, waiting: null })).toBe('On, but not started yet. The bridge keeps trying.')
    expect(shareLine({ ...W, waiting: 'constructor' })).toBe('On, but not started yet. The bridge keeps trying.')
    expect(shareLine({ ...W, wanted: false })).toBe(TEXT.shareOff)
    expect(shareDone(W)).toBe(TEXT.sharingLater)
    expect(shareDone({ ...W, waiting: 'port' })).toBe(TEXT.sharingWaits)
    expect(shareDone({ on: true })).toBe(TEXT.sharingOn)
    const state = { share: { available: true, on: false } }
    expect(diskShareLine(state, W)).toEqual({ text: 'sharing: on, waiting for a network · ', link: 'manage' })
    expect(diskShareLine(state, { ...W, waiting: 'port' }).text).toBe('sharing: on, waiting for its port · ')
    expect(diskShareLine(state, { ...W, waiting: null }).text).toBe('sharing: on, waiting · ')
    expect(diskShareLine(state, { on: false }).text).toBe('sharing: off · ')
  })

  it('asks for a wish that waits only of a bridge that says how it stands', () => {
    expect(shareChange(true, { available: true, on: false })).toEqual({ on: true }) // 0.9: the same request as ever
    expect(shareChange(true, null)).toEqual({ on: true })
    expect(shareChange(true, { ...W, wanted: false, waiting: null })).toEqual({ on: true, wait: true })
    expect(shareChange(false, W)).toEqual({ on: false })
  })

  it('reads GET /share again while the pane is open, never on a bridge before 0.10', () => {
    expect(shareDue(null, { now: 1e6, at: 0 })).toBe(false)
    expect(shareDue({ available: true, on: true }, { now: 1e6, at: 0 })).toBe(false)
    expect(shareDue(W, { now: 2000, at: 0 })).toBe(true)
    expect(shareDue(W, { now: 1999, at: 0 })).toBe(false)
    expect(shareDue(W, { now: 9000, at: 0, visible: false })).toBe(false)
    const on = { ...W, on: true, waiting: null }
    expect(shareDue(on, { now: 4999, at: 0 })).toBe(false)
    expect(shareDue(on, { now: 5000, at: 0 })).toBe(true)
  })

  it('says that a VPN may be why, only where one was not reached while the bridge sees a VPN', () => {
    expect(vpnNear({ status: 502, vpn: true })).toBe(true)
    for (const e of [{ status: 502, vpn: false }, { status: 502, vpn: 'yes' }, { status: 502 }, { status: 403, vpn: true }, new Error('no bridge'), undefined]) expect(vpnNear(e)).toBe(false)
    const text = 'Your VPN may block devices at home. Allow local devices (LAN) in its settings, on both sides.'
    for (const via of ['nearby', 'link']) {
      const plain = stateWords('offline', { name: 'attic', via })
      expect(stateWords('offline', { name: 'attic', via, vpn: true })).toEqual({ ...plain, vpn: text })
      expect(plain.vpn).toBeUndefined()
    }
    for (const s of ['online', 'asking', 'revoked', 'bad', 'gone', 'nobridge']) expect(stateWords(s, { vpn: true }).vpn, s).toBeUndefined()
  })

  it('words a link\'s use', () => {
    const made = new Date(2026, 11, 12, 12).getTime() / 1000
    expect(linkLine({ made }, made)).toBe('made 12 Dec · not used since the bridge started')
    expect(linkLine({ made, used: made, from: '192.168.1.33' }, made + 120)).toBe('made 12 Dec · last used 2 min ago by 192.168.1.33')
    expect(linkLine({ made, used: made }, made + 5)).toBe('made 12 Dec · last used just now')
    expect(linkLine({ made, used: made }, made + 7200)).toContain('2 hours ago')
    expect(linkLine({ made, used: made }, made + 86400 * 3)).toContain('3 days ago')
    expect(TEXT.footerLends('desk-pc')).toContain('What desk-pc has downloaded can come from there')
    expect(TEXT.footer('desk-pc')).toBe('Opening one adds it to your library, and this computer fetches it from peers. Nothing is copied from desk-pc.')
    expect(TEXT.removeAsk('attic')).toBe('remove attic?')
    expect(TEXT.shown(5)).toBe('Showing 5 torrents of a longer list.')
  })

  it('words a bridge\'s heading', () => {
    expect(remoteLine({ state: 'online', count: 42, bytes: 2e9, addr: '192.168.1.20:6683' })).toBe('42 torrents · ' + fmtBytes(2e9) + ' · 192.168.1.20')
    expect(remoteLine({ state: 'online', addr: '10.0.0.2:1' })).toBe('no torrents yet · 10.0.0.2')
    expect(remoteLine({ state: 'offline', addr: '10.0.0.2:1' })).toBe('not answering · 10.0.0.2')
    expect(remoteLine({ state: 'revoked' })).toBe('link revoked')
    expect(remoteLine({ state: 'online', count: 1, addr: '192.168.1.20:6683', reached: '100.101.102.103' })).toBe('1 torrent · 100.101.102.103 (Tailscale)')
    expect(remoteLine({ state: 'online', addr: '100.101.102.103:6683', reached: '192.168.1.20' })).toBe('no torrents yet · 192.168.1.20 (this network)')
    expect(remoteLine({ state: 'offline', addr: '10.0.0.2:1', reached: '100.101.102.103' })).toBe('not answering · 10.0.0.2', 'no route claimed while it does not answer')
  })
})

describe('pollDue', () => {
  it('asks at start, then every 30 s while watched or 2 min otherwise, never hidden', () => {
    expect(pollDue({ now: 1000 })).toBe(true)
    expect(pollDue({ now: 1000, visible: false })).toBe(false)
    expect(pollDue({ now: 1000 + POLL.watching, last: 1000, watching: true })).toBe(true)
    expect(pollDue({ now: 999 + POLL.watching, last: 1000, watching: true })).toBe(false)
    expect(pollDue({ now: 1000 + POLL.watching, last: 1000 })).toBe(false)
    expect(pollDue({ now: 1000 + POLL.background, last: 1000 })).toBe(true)
  })
})


describe('pollDue while a stream plays', () => {
  it('asks only for the list the user is on', () => {
    expect(pollDue({ now: 1e6, last: 1, busy: true })).toBe(false)
    expect(pollDue({ now: 1e6, last: 1, busy: true, watching: true })).toBe(true)
    expect(pollDue({ now: 1e6, last: 0, busy: true })).toBe(false)
  })
})
describe('lenders: which of your other Motes gives a torrent (0.9)', async () => {
  const { checkListing, lenderName, mergeListing } = await import('../js/remotes.js')
  it('mergeListing: a full list replaces, "same" keeps it with what it says about lending, a failure never names', () => {
    const prev = checkListing({ v: 1, relay: 1, torrents: [torrent()] })
    const full = checkListing({ v: 1, torrents: [torrent()] })
    expect(mergeListing(prev, full)).toBe(full)
    expect(mergeListing(undefined, full)).toBe(full)
    expect(mergeListing(prev, { same: true, relay: true }), 'nothing changed: the same object').toBe(prev)
    expect(mergeListing(prev, { same: true, relay: false })).toEqual({ ...prev, relay: false })
    expect(mergeListing({ ...prev, relay: false }, { same: true, relay: true })).toEqual({ ...prev, relay: true })
    expect(mergeListing(prev, null), 'a failed read: kept to show, not to name by').toEqual({ ...prev, relay: false })
    expect(mergeListing(prev, null).torrents).toBe(prev.torrents)
    expect(mergeListing(undefined, null)).toBe(undefined)
    expect(mergeListing(undefined, { same: true, relay: true }), 'same, with nothing kept').toBe(undefined)
    expect(mergeListing(prev, { same: true, relay: 1 }), 'relay must be true').toEqual({ ...prev, relay: false })
    // a stale yes never names a bridge after a failed read
    const remotes = [{ id: 'x1', name: 'Desk' }]
    const A = prev.torrents[0].infoHash
    expect(lenderName(remotes, new Map([['x1', prev]]), A)).toBe('Desk')
    expect(lenderName(remotes, new Map([['x1', mergeListing(prev, null)]]), A)).toBe('')
  })
  it('lenderOf: whether any of your other Motes lends it, and its name when only one does', async () => {
    const { lenderOf } = await import('../js/remotes.js')
    const prev = checkListing({ v: 1, relay: 1, torrents: [torrent()] })
    const A = prev.torrents[0].infoHash
    const one = [{ id: 'x1', name: 'Desk' }]
    const two = [...one, { id: 'x2', name: 'Den' }]
    expect(lenderOf(one, new Map([['x1', prev]]), A)).toBe('Desk')
    expect(lenderOf(two, new Map([['x1', prev], ['x2', prev]]), A), 'two: one of them, unnamed').toBe('')
    expect(lenderOf(one, new Map([['x1', prev]]), A.toUpperCase())).toBe('Desk')
    expect(lenderOf(one, new Map([['x1', prev]]), 'f'.repeat(40)), 'it does not list it').toBeNull()
    expect(lenderOf(one, new Map([['x1', mergeListing(prev, null)]]), A), 'a failed read lends nothing').toBeNull()
    expect(lenderOf(one, new Map([['x1', { ...prev, relay: false }]]), A), 'does not let this one stream').toBeNull()
    expect(lenderOf(null, null, A)).toBeNull()
    expect(lenderOf(one, new Map(), A)).toBeNull()
  })
  it('checkListing reads "relay": exactly 1, in full and "same" answers', () => {
    expect(checkListing({ v: 1, relay: 1, torrents: [torrent()] }).relay).toBe(true)
    expect(checkListing({ v: 1, relay: 1, same: true }).relay).toBe(true)
    for (const relay of [undefined, 0, 2, true, '1', null]) expect(checkListing({ v: 1, relay, torrents: [torrent()] }).relay, String(relay)).toBe(false)
    expect(checkListing(Object.assign(Object.create({ relay: 1 }), { v: 1, torrents: [torrent()] })).relay, 'only its own').toBe(false)
  })
  it('lenderName: the only bridge that lends and lists it, else none', () => {
    const lends = (hashes, relay = true) => ({ relay, torrents: hashes.map(h => ({ infoHash: h })) })
    const A = 'a'.repeat(40); const B = 'b'.repeat(40)
    const remotes = [{ id: 'x1', name: 'Desk' }, { id: 'x2', name: 'Attic\u200b PC' }]
    const L = m => new Map(Object.entries(m))
    expect(lenderName(remotes, L({ x1: lends([A]), x2: lends([B]) }), A)).toBe('Desk')
    expect(lenderName(remotes, L({ x1: lends([A]), x2: lends([B]) }), A.toUpperCase()), 'any case').toBe('Desk')
    expect(lenderName(remotes, L({ x1: lends([A]), x2: lends([B]) }), B), 'cleaned').toBe('Attic PC')
    expect(lenderName(remotes, L({ x1: lends([A]), x2: lends([A]) }), A), 'two could be').toBe('')
    expect(lenderName(remotes, L({ x1: lends([A], false), x2: lends([B]) }), A), 'does not lend').toBe('')
    expect(lenderName(remotes, L({ x2: lends([B]) }), A), 'no list yet').toBe('')
    expect(lenderName(remotes, new Map(), A)).toBe('')
    expect(lenderName(null, null, A)).toBe('')
    expect(lenderName([{ id: 'x1', name: 7 }], L({ x1: lends([A]) }), A), 'a name that is not text').toBe('')
    expect(lenderName(remotes, L({ x1: { relay: true } }), A), 'no torrents').toBe('')
  })
})

describe('a join link where no bridge runs', () => {
  it('tells a phone what the code is for, and which one it needs', () => {
    for (const p of ['ios', 'android']) {
      const { title, lines } = joinOnPhone(p)
      expect(title).toBe('this code is for another device')
      expect(lines[0]).toMatch(/for another device that runs the bridge/)
      expect(lines.slice(1, 3).map(stepText)).toEqual(['On that computer: devices, remotes, press “pair a remote”.', 'On this phone: scan that code with the camera.'])
      expect(lines.join(' ').includes('Termux')).toBe(p === 'android')
    }
  })
  it('leaves a computer to the bridge', () => {
    for (const p of ['windows', 'macos', 'linux-x64', null]) expect(joinOnPhone(p)).toBeNull()
  })
  it('names a changed address as a possible reason for a dead link', () => {
    expect(joinError(502, 'unreachable', '192.168.1.20:6683').steps.map(stepText)).toEqual(['On the other computer: devices, sharing, turn sharing on if off, and copy a new link.'])
    expect(stateWords('offline', { name: 'attic', addr: 'x' }).hint).toBe('If its address changed, open a new link here.')
    expect(stateWords('offline', { name: 'attic', addr: 'x' }).steps.map(stepText)).toEqual(['On attic: devices, sharing, press “new link”, then “copy link”.'])
  })
})
