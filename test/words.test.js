// One word for one thing (docs/devices.md): the old words of linking are gone from the pages and the remote.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = d => readdirSync(join(root, d)).filter(f => /\.(js|html)$/.test(f)).map(f => `${d}/${f}`)
const FILES = [...dir('js'), ...dir('remote'), 'index.html']
// the strings of a file: comments are not what a user reads
const strings = file => readFileSync(join(root, file), 'utf8').split('\n')
  .filter(l => !/^\s*(\/\/|\/?\*|import )/.test(l))
  .flatMap(l => l.match(/'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"/g) ?? [])
  .filter(s => s.includes(' '))

// [the old words, the new ones]
const GONE = [
  [/connect (a|another) device|connect another(?! way)/i, 'link a device'],
  [/\bpair a (remote|mote)\b|\bpair with\b(?! the bridge)|not paired with|paired with this (phone|device)/i, 'link'],
  [/came with a code/i, 'linked by a code'],
  [/this bridge’s list|share this bridge|the list of this bridge/i, 'the library'],
  [/Mote’s list\b|one’s list\b|computer’s list\b/i, 'library'],
  [/\bstop sharing the library\b|\bSharing on\b/, 'sharing, pause sharing, share again'],
  [/share files with it|can play from here”|play from your other Motes”|label: 'play from your other/i, 'play from each other'],
  [/can download on this Mote/i, 'download on each other'],
  [/tell your other Motes/i, 'show each other’s plugins'],
  [/make visible|let them find it/i, 'your home network can find this Mote'],
  [/bridges nearby|found on this network|looking on this network|other bridges/i, 'found on your home network'],
  [/wants to connect|wants to see this/i, 'wants to link'],
  [/four digits are not|those are not the digits/i, 'not the code'],
  [/shares both ways|this one plays from it|lets this one in no more/i, 'plays both ways, unlinked on Laptop'],
  [/not reached now|looking for it\b/i, 'not here now, looking'],
  [/one thing is missing|one press is (left|missing)|one step is left/i, 'one step left'],
  [/meeting point(?!:)/i, 'phones find this Mote'],
  [/waits until it is turned on|not turned on there/i, 'off on the other one'],
  [/My Motes share with each other/, 'My devices share with each other'],
  [/keep(ing|s)? in step|kept in step/i, 'Keep in sync'],
  [/\b(allow|allowed) (it|one) here|press “allow”/i, 'link']
]

describe('plain words', () => {
  it.each(GONE)('%s is said as: %s', (old) => {
    const found = FILES.flatMap(f => strings(f).filter(s => old.test(s)).map(s => `${f}: ${s.slice(0, 120)}`))
    expect(found).toEqual([])
  })
})
