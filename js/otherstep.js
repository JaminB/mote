// A next step that is to be taken on another device (or on this one, where both need something): one form
// everywhere. "On study: settings, this mote, tick desk under …". Pure: ui.js `stepLine` draws it.
//
// Names come from other people: they stay apart from Mote's own words (`parts`), so that they are drawn
// as text with a direction of their own, and are cut when long.
import { cleanName } from './pad-pair.js'

export const NAME_MAX = 16

export function shortDevice (name) {
  const chars = [...cleanName(typeof name === 'string' ? name : '')]
  return chars.length > NAME_MAX ? chars.slice(0, NAME_MAX - 1).join('').trimEnd() + '…' : chars.join('')
}

const part = x => typeof x === 'string' ? x : { name: shortDevice(x.name) || x.else || 'this device' }

/**
 * name: the device's, where one is known; other: what it is called where none is. path: the words that stand on
 * that screen. press: the one thing to do, a string or parts of which `{ name, else }` is a name.
 * -> { name, other, press: parts }
 */
export function onStep (name, path, press, other = 'your other Mote') {
  const where = [path].flat().filter(x => x !== '')
  const parts = [...where, where.length ? ', ' : '', ...[press].flat()].filter(x => x !== '').map(part)
  return { name: shortDevice(name), other, parts }
}

export const stepWho = s => s.name || s.other
const said = s => s.parts.map(p => typeof p === 'string' ? p : p.name).join('')
/** The whole line as plain text: for what reads it out, and for the tests. */
export const stepText = s => `On ${stepWho(s)}: ${said(s)}.`

/** The same step in the words of another shell (pad-remote.js): names stay as they are. */
export const stepWords = (s, w) => ({ ...s, other: w(s.other), parts: s.parts.map(p => typeof p === 'string' ? w(p) : p) })

/** What this Mote is called on the other one, as a part of `press`. name: this bridge's (GET /nearby). */
export const thisMote = (name, other = 'this computer') => ({ name: name || '', else: other })
