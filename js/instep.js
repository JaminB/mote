// Linked Motes that keep in step (bridge/API.md, "Keeping in step"), for the owner: the switch of each device, when both last
// had everything, what waits, and what was removed here from there and can be put back. Pure: app.js fetches (GET /sync) and draws.
//
// Names of devices and torrents may come from the other Mote: they are read strictly, cleaned, and always drawn as text.
import { cleanName, cleanText } from './remotes.js'
import { ago } from './sync.js'

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const get = (o, k) => plain(o) && Object.hasOwn(o, k) ? o[k] : undefined
const num = v => Number.isSafeInteger(v) && v >= 0 ? v : 0
const text = (v, max) => typeof v === 'string' ? cleanText(v.slice(0, 4 * max), max) : ''
const ID = /^[0-9a-z]{1,16}$/
const STATES = ['off', 'never', 'ok', 'silent', 'refused', 'clock', 'bad']
const MAX = { devices: 24 }

/** GET /sync -> { devices }, or null for no such answer. */
export function checkSync (json) {
  const devices = get(json, 'devices')
  if (!Array.isArray(devices)) return null
  const row = x => {
    const id = get(x, 'id'); const state = get(x, 'state')
    if (typeof id !== 'string' || !ID.test(id) || !STATES.includes(state)) return null
    return {
      id,
      name: cleanName(text(get(x, 'name'), 256)) || TEXT.noName,
      on: get(x, 'on') === true,
      isNew: get(x, 'new') === true,
      asks: get(x, 'asks') === true,
      state,
      last: num(get(x, 'last')),
      waits: num(get(x, 'waits')),
      kept: num(get(x, 'kept')),
      full: num(get(x, 'full')),
      removed: num(get(x, 'removed'))
    }
  }
  return { devices: devices.slice(0, MAX.devices).map(row).filter(Boolean) }
}

const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`

export const TEXT = {
  title: 'keep in step',
  intro: 'What you add, remove and watch, your places and your playlists: the same on both, over your own connection. No file is sent, and a removal never deletes one. It must be turned on there too.',
  passes: 'With somebody else’s Mote, both of you get everything of the other’s library, also what comes from a third Mote.',
  noName: 'a device without a name',
  first: 'Say first that this device is yours.',
  box: name => `keep in step with ${name}`,
  started: name => `Keeps in step with ${name}`,
  stopped: name => `No longer in step with ${name}. Both libraries stay as they are.`,
  removed: n => count(n, 'thing was', 'things were') + ' removed from there in the last 30 days.',
  back: 'put back',
  notHere: 'This can be changed only on the computer Mote runs on.'
}

/** The lines under a device's switch: how it goes, then what stays here. */
export function linesOf (d, now = Date.now()) {
  if (d.isNew) return [TEXT.first]
  if (!d.on) return []
  const last = d.last ? 'last in step ' + ago(d.last * 1000, now) : ''
  const waits = d.waits ? count(d.waits, 'change waits', 'changes wait') : ''
  const say = (...parts) => parts.filter(Boolean).join(' · ')
  const how = {
    never: () => d.asks ? 'Asking it now' : 'Waits until it is turned on there too',
    ok: () => d.waits ? say(waits, last) : say('In step', last),
    silent: () => say('No answer', last, waits),
    refused: () => say('Not turned on there. It needs Mote 0.11.3 or newer', last, waits),
    clock: () => say('The clocks of the two are more than a day apart: set them right', last),
    bad: () => say('Its answer could not be read. Is Mote up to date there?', last, waits),
    off: () => ''
  }[d.state]()
  return [
    how,
    d.kept && count(d.kept, 'torrent stays', 'torrents stay') + ' here: private, or not known whether it is',
    d.full && count(d.full, 'thing', 'things') + ' from there did not fit: the library here is full'
  ].filter(Boolean)
}

/** Is this bridge too old, or without a library of its own? Then nothing is shown. */
export const cannot = status => status === 404 || status === 405 || status === 409

export function switchError (status, message) {
  if (status === 403) return TEXT.notHere
  if (status === 404) return 'That device is no longer connected.'
  return message || 'The bridge did not answer.'
}
