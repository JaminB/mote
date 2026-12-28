// What a plugin's tab of shelves shows and finds without asking a site: the part of a longer list that has its turn
// today, and the titles already on the shelves that match the words typed into the tab's field. Pure.

const DAY = 86400000

/** The number of the calendar day on this device: the same for everybody who has that date. */
export function dayOf (ms) {
  const d = new Date(ms)
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY)
}

// FNV-1a: a fixed order that has nothing to do with the list's own
function hash (s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}

/**
 * n of the items for that day, in the order of the list. The items stand in a fixed order of their own and each day takes
 * the next n of it, so that every one has its turn and two days running show different ones.
 * items: [{ key }]
 */
export function daily (items, n, day) {
  if (!n || items.length <= n) return items
  const ring = items.map(x => x.key).sort((a, b) => hash(a) - hash(b) || (a < b ? -1 : 1))
  const from = ((day * n) % ring.length + ring.length) % ring.length
  const today = new Set(Array.from({ length: n }, (_, i) => ring[(from + i) % ring.length]))
  return items.filter(x => today.has(x.key))
}

const plain = s => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

/** The items (of [{ f }], standard fields) that hold every word. input: { query, kind, year }. */
export function matching (items, { query, kind = null, year = null }) {
  const words = plain(query).split(/\s+/).filter(Boolean)
  return items.filter(({ f }) => {
    if ((kind && f.kind !== kind) || (year && String(f.year || String(f.released || '').slice(0, 4)) !== String(year))) return false
    const text = plain([f.title, f.artist, f.albumArtist, f.author, f.studio, f.show, ...(f.directors || []), f.year].filter(Boolean).join(' '))
    return words.every(w => text.includes(w))
  })
}
