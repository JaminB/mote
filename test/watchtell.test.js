import { describe, it, expect } from 'vitest'
import { watchTeller, MAX_FILES } from '../js/watchtell.js'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('watchtell', () => {
  it('sends what one press marks together, per torrent, unmarked first', async () => {
    const sent = []
    const tell = watchTeller(async (...a) => { sent.push(a) })
    tell('a', 2, true); tell('b', 0, true); tell('a', '1', true); tell('a', 3, false)
    expect(sent).toEqual([])
    await settle()
    expect(sent).toEqual([['a', [3], false], ['a', [1, 2], true], ['b', [0], true]])
  })
  it('the last word for a file wins, also one said while another is on its way', async () => {
    const sent = []; let done
    const tell = watchTeller((...a) => { sent.push(a); return new Promise(resolve => { done = resolve }) })
    tell('a', 0, true); tell('a', 0, false)
    await settle()
    expect(sent).toEqual([['a', [0], false]])
    tell('a', 0, true); tell('a', 0, false); tell('a', 0, true)
    await settle()
    expect(sent.length, 'one at a time').toBe(1)
    done(); await settle()
    expect(sent[1]).toEqual(['a', [0], true])
  })
  it('one that fails is not sent again and holds nothing up', async () => {
    const sent = []
    const tell = watchTeller(async h => { sent.push(h); if (h === 'a') throw new Error('gone') })
    tell('a', 0, true); tell('b', 0, true)
    await settle()
    tell('c', 0, true)
    await settle()
    expect(sent).toEqual(['a', 'b', 'c'])
  })
  it('never names more files than the bridge takes', async () => {
    const sent = []
    const tell = watchTeller(async (h, files) => { sent.push(files.length) })
    for (let i = 0; i <= MAX_FILES; i++) tell('a', i, true)
    await settle()
    expect(sent).toEqual([MAX_FILES, 1])
  })
})
