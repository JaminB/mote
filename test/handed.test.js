import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { handedCode, handedText, handedTorrent } from '../js/handed.js'
import { linkOf, parseConnect } from '../js/connect.js'
import { newRoom, newPad } from '../js/pad-pair.js'
import { encodeLink, encodeShare, decodeLink, decodeShare } from '../js/codec.js'

const hash = 'ab'.repeat(20)

describe('what another app handed over, read for the question', () => {
  it('a magnet link and an info-hash', async () => {
    const m = `magnet:?xt=urn:btih:${hash}&dn=A%20made-up%20film&tr=udp%3A%2F%2Ftracker.example%3A1`
    expect(await handedText(`look: ${m}`)).toEqual({ hash, name: 'A made-up film', target: '#magnet:' + encodeURIComponent(m.slice(7)) })
    expect(await handedText(hash)).toMatchObject({ hash, name: '' })
  })
  it('a share link keeps all but its wish to play', async () => {
    const s = { hash, name: 'Made-up', trackers: ['udp://tracker.example:1/announce'], file: 3, play: true, time: 70 }
    const now = await handedText('https://mote.watch/#' + encodeLink(s))
    expect(now).toMatchObject({ hash, name: 'Made-up' })
    expect(decodeLink(now.target.slice(1))).toEqual({ ...decodeLink(encodeLink(s)), play: false })
    const old = await handedText('https://mote.watch/#m=' + await encodeShare(s))
    expect(old.target).toMatch(/^#m=/)
    expect(await decodeShare(old.target.slice(3))).toEqual({ ...await decodeShare(await encodeShare(s)), play: false })
  })
  it('a name is one short line without hidden characters', async () => {
    const it = await handedText(`magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent('a\u202eb\nc' + 'x'.repeat(500))}`)
    expect(it.name).toMatch(/^abcx{77}$/)
  })
  it('anything else is nothing, a link with a key above all', async () => {
    const key = '0'.repeat(32)
    for (const t of ['', null, 'hello', 'magnet:?dn=a', 'magnet:?xt=urn:btih:zz', `https://mote.watch/#b=43117.${key}`, `https://mote.watch/#p=${key}`, 'https://mote.watch/#m=AAAA', 'https://mote.watch/#' + 'A'.repeat(28) + '_____']) expect(await handedText(t), String(t)).toBeNull()
  })
  it('a .torrent file\'s name and hash, and none of what is not one', async () => {
    const te = new TextEncoder()
    const info = 'd6:lengthi1e4:name7:Made-up12:piece lengthi1e6:pieces20:' + 'x'.repeat(20) + 'e'
    expect(await handedTorrent(te.encode('d4:info' + info + 'e'))).toEqual({ hash: createHash('sha1').update(info).digest('hex'), name: 'Made-up' })
    for (const t of ['', 'd8:', 'hello']) expect(await handedTorrent(te.encode(t))).toBeNull()
  })
})

describe('a connect code another app sent', () => {
  const link = { join: { ip: '192.168.1.20', port: 6683, key: 'p' + '0123456789abcdef'.repeat(2) }, pin: 'f'.repeat(32), pair: { room: newRoom(), ...newPad() }, name: 'Desk' }
  const code = 'mote:' + linkOf('', link) // the data of the page's intent (connect.js appLink)

  it('is read whole: both halves', () => expect(handedCode(code)).toEqual(link))

  it('and nothing else is: not overlong, not in other words, not a web link, not damaged', () => {
    const web = code.replace('mote:', 'https://mote.watch/')
    expect(parseConnect(web)).toEqual(link) // the same code, but not how an app hands it over
    const bad = [null, '', 'mote:', 'mote:#c=', web, 'look: ' + code, code + ' ', code + '\n', code + '%20', code.replace('mote:', 'MOTE:'), code.replace('#c=', '#j='),
      code.replace('192.168.1.20', '8.8.8.8'), code.slice(0, 30), code + 'a'.repeat(1025 - code.length)]
    for (const t of bad) expect(handedCode(t), String(t)).toBeNull()
  })
})
