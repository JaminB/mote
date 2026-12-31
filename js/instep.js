// Linked Motes that keep in step (bridge/API.md, "Keeping in step"), for the owner: the switch of each device, when both last
// had everything, what waits, and the question about removals. Pure: app.js fetches (GET /sync) and draws.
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
const MAX = { devices: 24, items: 50, name: 120 }

/** GET /sync -> { devices, held }, or null for no such answer. */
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
      full: num(get(x, 'full'))
    }
  }
  const h = get(json, 'held'); const what = get(h, 'id')
  const n = typeof what === 'string' && /^[0-9a-f]{16}$/.test(what) ? num(get(h, 'n')) : 0
  const list = (k, max) => (Array.isArray(get(h, k)) ? h[k] : []).slice(0, max).map(v => text(v, MAX.name))
  return {
    devices: devices.slice(0, MAX.devices).map(row).filter(Boolean),
    held: n ? { id: what, n, gone: Math.min(n, num(get(h, 'gone'))), from: list('from', MAX.devices).map(s => s || TEXT.noName), items: list('items', MAX.items).filter(Boolean) } : null
  }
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
  take: 'remove here too',
  keep: 'keep them',
  taken: 'Removed here too. The files stay.',
  kept: 'Kept here',
  changed: 'What waits has changed: look again.',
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

/** The question about what others would take away. held: of checkSync. */
export function heldWords (held) {
  const who = held.from.length ? held.from.join(' and ') : TEXT.noName
  const cleared = held.n - held.gone
  const parts = [held.gone && count(held.gone, 'thing') + ' removed', cleared && count(cleared, 'thing') + ' changed so that something would go here'].filter(Boolean)
  const more = held.n - held.items.length
  return {
    title: 'remove so much here too?',
    text: `On ${who}: ${parts.join(', ')}. That is a lot at once, so nothing went here yet. The files stay either way.`,
    items: held.items.join(', ') + (more > 0 && held.items.length ? ` and ${more} more` : '')
  }
}

/** Is this bridge too old, or without a library of its own? Then nothing is shown. */
export const cannot = status => status === 404 || status === 405 || status === 409

export function switchError (status, message) {
  if (status === 403) return TEXT.notHere
  if (status === 404) return 'That device is no longer connected.'
  return message || 'The bridge did not answer.'
}
