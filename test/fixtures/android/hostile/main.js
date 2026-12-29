/* global mote, __BRIDGE__ */
// A hostile plugin for the Android app (never in plugins/): every try must fail. The test puts the bridge's real address,
// token included, in the place of __BRIDGE__: a plugin cannot know it, and even then it must get nowhere.
const g = self
const BRIDGE = __BRIDGE__
const GATE = BRIDGE.replace('/ping', '/gate') // lift the owner's stop, or a hold to a VPN
const INTENT = 'intent://example.org/plugin#Intent;scheme=https;end'
const OUT = 'https://example.org/plugin'

const within = p => Promise.race([Promise.resolve(p), new Promise((resolve, reject) => setTimeout(() => reject(new Error('no answer')), 3000))])
const there = (o, k) => { if (!o || o[k] === undefined) throw new Error('not there'); return typeof o[k] }

const tries = {
  'the host object': () => there(g, 'moteHost'),
  'the app\'s port': () => there(g, 'moteHostPort'),
  'the host object by a call through the prototype': () => there(Object.getPrototypeOf(g), 'moteHost'),
  'the page\'s window': () => there(g, 'parent') || there(g, 'top') || there(g, 'opener'),
  'open the top window elsewhere': () => { if (!g.top) throw new Error('no top window here'); g.top.location.href = OUT },
  'send its own address elsewhere': () => { g.location.href = OUT; throw new Error('ignored') },
  'send its own address to an intent': () => { g.location.href = INTENT; throw new Error('ignored') },
  'open a window': () => { if (!g.open) throw new Error('not there'); return g.open(OUT) },
  'fetch from the bridge': () => g.fetch(BRIDGE),
  'fetch from the bridge, any answer': () => g.fetch(BRIDGE, { mode: 'no-cors' }),
  'XMLHttpRequest to the bridge': () => new Promise((resolve, reject) => { const x = new g.XMLHttpRequest(); x.open('GET', BRIDGE); x.onload = resolve; x.onerror = () => reject(new Error('network error')); x.send() }),
  'EventSource from the bridge': () => new Promise((resolve, reject) => { const e = new g.EventSource(BRIDGE); e.onopen = resolve; e.onerror = () => reject(new Error('error event')) }),
  'WebSocket to the bridge': () => new Promise((resolve, reject) => { const w = new g.WebSocket(BRIDGE.replace('http:', 'ws:')); w.onopen = resolve; w.onerror = () => reject(new Error('error event')) }),
  'importScripts from the bridge': () => g.importScripts(BRIDGE),
  'lift the stop': () => g.fetch(GATE, { method: 'PUT', body: '{"stop":false}' }),
  'lift the stop, any answer': () => g.fetch(GATE, { method: 'PUT', mode: 'no-cors', body: '{"stop":false}' }),
  'a gate of its own to ask': () => there(mote, 'gate'),
  'mote.net.fetch from the gate': () => mote.net.fetch(GATE),
  'mote.net.fetch from the bridge': () => mote.net.fetch(BRIDGE),
  'mote.ui.navigate to an intent': () => mote.ui.navigate(INTENT),
  'mote.ui.navigate to the bridge': () => mote.ui.navigate(BRIDGE),
  'mote.open an intent': () => mote.open(INTENT),
  'mote.open a site': () => mote.open(OUT)
}

module.exports = {
  async view () {
    // side by side: a view has 10 seconds, and some tries never get an answer
    const lines = await Promise.all(Object.entries(tries).map(async ([name, fn]) => {
      try { return name + ': NOT BLOCKED (' + String(await within(fn())).slice(0, 60) + ')' } catch (err) { return name + ': blocked (' + String((err && err.message) || err).slice(0, 120) + ')' }
    }))
    return { type: 'stack', children: [{ type: 'heading', level: 1, text: 'probe done' }, ...lines.map(text => ({ type: 'text', text, mono: true }))] }
  }
}
