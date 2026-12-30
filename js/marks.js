// Where an item came from: a small mark and a name. Nothing is drawn unless something from a network is there, and what is drawn
// is decided once for a whole draw. The shape comes from the network's facts, never from its id. Pure: it builds with the makers
// it is given, and asks nothing of anyone.
export const MARK_TEXT = { torrent: 'BitTorrent', unnamed: 'from a network' }
const SHAPE_OF = { persons: 'people', servers: 'servers' }
const dot = (cx, cy, r) => ['circle', { cx, cy, r }]
const path = d => ['path', { d }]
const box = y => ['rect', { x: 2.5, y, width: 13, height: 5, rx: 1 }]
// drawn in lines on 18 by 18
export const SHAPES = {
  torrent: [dot(9, 9, 2.2), dot(3, 3.5, 1.5), dot(15, 3.5, 1.5), dot(3, 14.5, 1.5), dot(15, 14.5, 1.5), path('M4.2 4.6 7.3 7.4M13.8 4.6 10.7 7.4M4.2 13.4 7.3 10.6M13.8 13.4 10.7 10.6')],
  people: [dot(4.5, 6, 2.2), dot(13.5, 6, 2.2), path('M1 14.5c0-2.6 1.4-4 3.5-4s3.5 1.4 3.5 4M10 14.5c0-2.6 1.4-4 3.5-4s3.5 1.4 3.5 4')],
  servers: [box(3), box(10), path('M5.5 5.5h.01M5.5 12.5h.01')],
  network: [dot(9, 9, 6.5), dot(9, 9, 1.8)]
}

/** net: null for a torrent, else the network's id (or what stands for one not read). facts: { name, sources }, when this browser has them. */
export function markOf (net, facts = null) {
  if (!net) return { shape: 'torrent', name: MARK_TEXT.torrent, net: false }
  const shape = facts && Object.hasOwn(SHAPE_OF, facts.sources) ? SHAPE_OF[facts.sources] : 'network'
  return { shape, name: facts?.name || MARK_TEXT.unnamed, net: true }
}

/** From netsOf(): only a network that a plugin here names and the bridge has spoken of has a name. -> Map id -> facts */
export const factsNamed = nets => new Map(nets.filter(n => n.facts && n.plugins.length).map(n => [n.id, n.facts]))

/** Whether the marks show at all: the library or the downloads hold something from a network, or the list on screen does. */
export const marking = ({ entries = [], fetched = [], screen = false, netOf }) =>
  screen || fetched.some(x => !!x.net) || entries.some(e => !!netOf(e.h))

/**
 * For one draw. netOf(hash): the item's own network or null.
 * -> { on, of(hashes), net(id), named(id) }: the marks of these items, each once, and of a network; of and net give none while
 * nothing shows.
 */
export function markDraw ({ on, netOf, facts = new Map() }) {
  const net = id => markOf(id, id ? facts.get(id) : null)
  return {
    on,
    named: net, // for what is from a network whether or not anything else is: a find
    net: id => on ? net(id) : null,
    of (hashes) {
      if (!on) return []
      const out = new Map()
      for (const hash of hashes) {
        if (!hash) continue
        const m = net(netOf(hash))
        out.set(m.shape + ' ' + m.name, m)
      }
      return [...out.values()]
    }
  }
}

/** The hashes an item of the catalog is made of. */
export const hashesOf = item => [...new Set((item?.refs || []).map(r => r.h))]

/**
 * A mark as elements. h(tag, attrs, ...kids) makes the page's own, svg(tag, attrs, kids) those of a drawing. alone: where there is
 * little room, the picture only, its name as title and for a screen reader.
 */
export function markNode (h, svg, m, { alone = false } = {}) {
  return h('span', { class: 'src' + (m.net ? ' net' : '') + (alone ? ' alone' : ''), title: m.name },
    svg('svg', { viewBox: '0 0 18 18', 'aria-hidden': 'true', focusable: 'false' }, SHAPES[m.shape].map(([tag, attrs]) => svg(tag, attrs))),
    h('span', { class: alone ? 'sr' : 'st', dir: 'auto' }, m.name))
}
