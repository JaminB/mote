import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { NAME_MAX, onStep, shortDevice, stepText, stepWho, stepWords, thisMote } from '../js/otherstep.js'
import { TEXT as NEARBY, outWords } from '../js/nearby.js'
import { TEXT as CONNECT, answer } from '../js/connect.js'
import { TEXT as PLAY, codeSteps, howSteps } from '../js/playlink.js'
import { TEXT as REMOTES, joinError, stateWords } from '../js/remotes.js'
import { PAD_TEXT as PADS } from '../js/pad-tv.js'
import { statusLine, STATES } from '../js/pad-remote.js'

describe('a step on another device', () => {
  it('is one line: the device, the path, the press', () => {
    expect(stepText(onStep('study', 'settings, this mote', ['tick ', thisMote('desk'), ' under “x”']))).toBe('On study: settings, this mote, tick desk under “x”.')
    expect(stepText(onStep('', '', 'open it'))).toBe('On your other Mote: open it.')
    expect(stepWho(onStep('', '', 'x', 'your phone'))).toBe('your phone')
    expect(stepText(onStep('a', ['on the card about ', thisMote('')], 'press'))).toBe('On a: on the card about this computer, press.')
  })
  it('keeps a stranger\'s name apart, cleaned and cut', () => {
    const s = onStep('a\u202eb' + 'c'.repeat(40), '', ['remove ', { name: '' }])
    expect(s.name).toHaveLength(NAME_MAX)
    expect(s.name.startsWith('a bc')).toBe(true)
    expect(s.name).not.toContain('\u202e')
    expect(s.name.endsWith('…')).toBe(true)
    expect(s.parts.at(-1)).toEqual({ name: 'this device' })
    expect(shortDevice(null)).toBe('')
  })
  it('takes another shell\'s words, and leaves names alone', () => {
    const s = onStep('', '', ['the TV ', { name: 'the TV' }], 'the TV')
    expect(stepText(stepWords(s, t => t.replace('the TV', 'the other Mote')))).toBe('On the other Mote: the other Mote the TV.')
  })
})

// every state that asks for something on another device, with the path's words and the press
describe('what is asked for on another device', () => {
  const study = { name: 'study', mine: 'desk' }
  const ends = [
    ['bridges nearby: none found', NEARBY.nothingStep],
    ['asked, a code to type', ...outWords({ state: 'wait', name: 'study', code: '1234' }).steps],
    ['asked, beside an old bridge', ...outWords({ state: 'wait', name: 'study', code: '1234' }, false).steps],
    ['not taking requests', ...outWords({ state: 'off', name: 'study' }).steps],
    ['no answer', ...outWords({ state: 'timeout', name: 'study' }).steps],
    ['scan', CONNECT.scan],
    ['the other computer, same Wi-Fi', CONNECT.findsStep],
    ['this very link', CONNECT.selfStep],
    ['the digits', CONNECT.typeThis('study')],
    ['the digits, an old bridge', CONNECT.typeOldStep('study')],
    ['a play code on screen', PLAY.qrStep],
    ...['used', 'expired', 'void', 'full', 'no', 'refused', 'unreachable', 'bad', 'lost'].map(why => [why, ...codeSteps(409, why, '', study)]),
    ['allow playing, paired', ...howSteps('study', { paired: true, mine: 'desk' })],
    ['allow playing, a link', ...howSteps('study')],
    ['no library linked', REMOTES.noneStep],
    ['a join code on a phone', ...REMOTES.phoneSteps],
    ['address changed', ...stateWords('offline', { name: 'study' }).steps],
    ['link revoked', ...stateWords('revoked', { name: 'study' }).steps],
    ['no bridge answered', ...joinError(502, 'unreachable', 'x').steps],
    ['pair a remote', PADS.controlStep],
    ['forget a Mote', PADS.forgetStep('study', 'desk')],
    ['a remote\'s link on a computer', PADS.onDesktopStep],
    ['a remote\'s code', PADS.qrStep],
    ...[...STATES].map(s => [`remote: ${s}`, ...statusLine(s, 'study', { fresh: true, gesture: true, saw: { mine: { near: true }, theirs: {} } }).steps || []])
  ]
  it.each(ends.filter(e => e.length > 1))('%s', (_, ...steps) => {
    expect(steps.length).toBeLessThanOrEqual(2)
    for (const s of steps) {
      expect(stepWho(s)).toBeTruthy()
      expect(stepText(s)).toMatch(/^On .+: .*(press|tick|open|type|scan|check|remove|install|allow|turn|join|let)/)
      expect(stepText(s).length).toBeLessThanOrEqual(105)
    }
  })
  it('the answer after connecting says it as steps too', () => {
    const steps = answer({ name: 'study', takes: 'offline', gives: 'mine', mine: 'desk' }).lines.filter(l => typeof l !== 'string')
    expect(steps.map(stepText)).toEqual(['On study: if asked, let the bridge use private networks.', 'On study: on the card about desk, press “it is mine”.'])
  })
})

describe('no sentence sends somebody "there"', () => {
  const files = ['uses', 'nearby', 'connect', 'playlink', 'remotes', 'wants', 'there', 'pad-remote', 'pad-tv', 'pairlink', 'plugin-hints', 'app']
  const sends = /\b(open|press|tick|remove|make|turn|allow|type|look|sign in|pair|choose)\b[^.!?]*\bthere\b|\bthere,? (under|open|press|tick)|the other side/i
  it.each(files)('js/%s.js', f => {
    const src = readFileSync(new URL(`../js/${f}.js`, import.meta.url), 'utf8')
    const said = [...src.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$| \/\/ .*$/gm, '').matchAll(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)].map(m => m[0])
    expect(said.filter(s => sends.test(s))).toEqual([])
  })
})
