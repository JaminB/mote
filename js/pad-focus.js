// What a TV remote's arrows may land on. A remote is not a mouse: from across the room it reaches what a TV's
// own menus offer (the pivots, the tiles, a row's title, play and resume), never the small things a pointer
// is for (an icon button in a row but a song's menu and the queue's, a field, a select, share and edit, the header's own buttons). So nothing
// is a target unless it says so (default deny): by the table below, or by data-pad="target" on itself.
// Pure: app.js measures and matches the elements and asks here.
//
// The markup's words to this module:
//   data-pad="target"           a target, though the table does not list it
//   data-pad="skip"             not a target, nor anything inside it
//   data-pad="no"               a remote may never press it or anything inside it (pad-tv.js), so never a target
//   data-pad-group="<id>"       a box the arrows move inside; data-pad-enter="memory|current|nearest" how it is entered
//   data-pad-start              where a remote starts in this view (play, resume)
//   data-pad-ring="<selector>"  the ring goes around this part of the target (a tile's picture)

/** The targets, by default. Each is one selector (the page joins them). */
export const PAD_TARGETS = [
  '#tabs a', // the pivots
  '#subnav .stabs a', // a section's tabs, seasons, the apps / devices / settings sub-pivots
  '.apptabs a', // the apps view's tabs
  'a.back',
  '.tile > a', // a tile
  '.tile > .ptile', // a plugin's tile
  'a.rt', 'button.rt', // a row's title: it opens or plays
  '.actions > .btn', // an item's play, resume, mark watched; the up-next card's buttons
  '.diskline:not(.diskbar) > .dacts > .link', // an item's disk line: warm, keep and the way back (its files link says data-pad="skip"); a torrent page's bar is for a pointer
  'button.hline', // an item's stream-health line: it opens why (its glyphs, on tiles and rows, are never targets)
  '.place .pmain', // a library on the devices view
  '.ftile', '.fchip', '.fmore', '.fagain', '.flink', // the search: its cards, filters, and quiet lines
  '.fgo > .btn', '.facts > .btn', 'button.fver', // what the chosen card does, and its copies
  '.scope-item', // the scope menu, when it is open
  '.row > .more', '#row-menu .di', // a song's menu, and what is in it
  '.qact > .ib', // the queue's own buttons: up, down, remove
  '.cand', // "pick a match": a candidate
  '.dlg .btn', // a dialog's buttons (danger and data-pad="no" ones are refused by pad-tv.js)
  '.loader .lact > .btn', // the player's loader: play without sound, cancel
  '.loader .lact > .lpeers', // and hide / show peers
  '#theater footer > .btn', // fix audio
  '#dock.full .ctl > .go', // the full-screen dock: play, the skips, chapters
  '#dock.full .ctl > .tp',
  '#dock.full .chap',
  '#dock.full .dtie button', // this is the place
  '#dock.full .peersb', '#theater header .peersb', // the peers' icon
  '#dock .dagain', // try again, on the player's line of a network's song
  '#dock.pv .pvvis > button', '#dock.pv > .pvhead > .ib', '#dock.pv > .pvmore > .ib', // the playing view: its pictures, queue, leave, the song's menu
  '[data-pv] .btn', '[data-pv] .ptab', '[data-pv] .back', // a plugin's own view: its buttons, tabs, back,
  '.btn[data-pv]', // and a view that is one button
  '.chaps > summary', '.files details > summary' // a book's chapters and a torrent's folders, closed: a press opens them
]

/** Not targets though the table matches them: share and edit are for the person at the screen. */
export const PAD_SKIPS = ['[data-k="share"]', '[data-k="identify"]']

/** The boxes the arrows move inside, innermost first when nested, and how each is entered from outside. */
export const PAD_GROUPS = [
  ['#tabs', 'current'],
  ['#subnav .stabs', 'current'],
  ['.apptabs', 'current'],
  ['.ptabs', 'current'],
  ['.dlg', 'nearest'],
  ['.fchips', 'memory'],
  ['.fgrid', 'memory'],
  ['.fpane', 'nearest'],
  ['.shelf > .grid', 'nearest'], // home's shelves: down from one lands below, not on what was last there
  ['.grid', 'memory'],
  ['.list', 'memory'],
  ['.actions', 'memory'],
  ['.diskline', 'memory'],
  ['.places', 'memory'],
  ['.cands', 'memory'],
  ['#dock .ctl', 'memory']
]

/** Targets whose ring is a bar under them (pivots and tabs), not a box. */
export const PAD_UNDER = ['#tabs a', '#subnav .stabs a', '.apptabs a', '.ptab']

/**
 * Targets whose ring goes around another element: [target, part, 'in' (inside it) | 'up' (the box around it)].
 * A tile's ring is around its picture; a row's title stretches over its row, so the ring is around the row.
 * data-pad-ring="<selector>" (inside the target) overrides.
 */
export const PAD_RINGS = [['.ftile', '.art', 'in'], ['.tile > a', '.art', 'in'], ['.tile > .ptile', '.art', 'in'], ['a.rt', '.row', 'up'], ['button.rt', '.row', 'up']]

/** The scale a tile's picture lifts to while a remote is on it (style.css body.pad). */
export const LIFT = 1.06

export const PAD_SELECT = {
  target: PAD_TARGETS.join(', '),
  skip: PAD_SKIPS.join(', '),
  groups: PAD_GROUPS.map(g => g[0]).join(', '),
  under: PAD_UNDER.join(', '),
  ring: PAD_RINGS.map(r => r[0]).join(', ')
}

export const ENTERS = new Set(['memory', 'current', 'nearest'])

/**
 * Is this element a remote's target? -> 'target' | 'skip'. The facts, gathered by app.js:
 *   hidden    not drawn (inside [hidden], no box)       disabled  a disabled control
 *   pad       its own data-pad ('target', 'skip', 'no' or '')
 *   no        it or a box around it is data-pad="no"    skipped   a box around it (or itself) is data-pad="skip"
 *   bySkip    PAD_SKIPS matches it                      field     input, select, textarea, video, editable text
 *   byTarget  PAD_TARGETS matches it                    mayPress  pad-tv.js padMayPress lets a remote press it
 * In this order: hidden or disabled, no, a field, its own target, an inherited skip, the table, else skip.
 */
export function classify ({ hidden = false, disabled = false, pad = '', no = false, skipped = false, bySkip = false, field = false, byTarget = false, mayPress = false } = {}) {
  if (hidden || disabled) return 'skip'
  if (no || pad === 'no') return 'skip'
  if (field) return 'skip' // a field is typed into from the phone's own box, never landed on, whatever it says
  if (pad === 'target') return mayPress ? 'target' : 'skip'
  if (pad === 'skip' || skipped || bySkip) return 'skip'
  return byTarget && mayPress ? 'target' : 'skip'
}

/** How a group is entered: its own data-pad-enter, else the table's, else nearest. */
export const enterOf = (own, table) => ENTERS.has(own) ? own : ENTERS.has(table) ? table : 'nearest'

/**
 * What memory remembers a target by: its data-k, else its link, else its place in its group. Redraws build new
 * elements; these survive them.
 */
export function itemKey ({ k = '', href = '', group = null, index = 0 } = {}) {
  // with its group: one album on two home shelves is two tiles, and back lands on the one it left
  if (k) return 'k:' + k + '@' + (group ?? '')
  if (href) return 'h:' + href + '@' + (group ?? '')
  return 'i:' + (group ?? '') + ':' + index
}

/**
 * Where the remote was, per route: the target last focused in each group and on the route as a whole, so
 * back to a grid lands on the tile it left, and a redraw puts focus back. The `cap` routes used last are kept,
 * in memory only (never stored).
 */
export function routeMemory (cap = 40) {
  const routes = new Map() // route -> { last, groups: { [group]: key } }
  const touch = route => {
    let r = routes.get(route)
    if (r) routes.delete(route)
    else r = { last: null, groups: {} }
    routes.set(route, r)
    while (routes.size > cap) routes.delete(routes.keys().next().value)
    return r
  }
  return {
    remember (route, group, key) {
      if (typeof route !== 'string' || !key) return
      const r = touch(route)
      r.last = key
      if (group != null) r.groups[group] = key
    },
    groups: route => ({ ...routes.get(route)?.groups }),
    last: route => routes.get(route)?.last ?? null,
    forget (route) { routes.delete(route) },
    get size () { return routes.size }
  }
}

/**
 * After the page was drawn again (a new route, a list refreshed about once a second while lookups run): what
 * the remote's focus does. -> 'restore' (the target memory names), 'start' (the view's start target) or 'leave'.
 *   padMode    a remote is driving (body.pad)   focusLost  the focused element went with the redraw
 *   had        memory names a target on this route that is there now
 *   land       a remote's search was just sent: focus goes to the first result
 */
export function afterDraw ({ focusLost = false, padMode = false, had = false, land = false } = {}) {
  if (!padMode) return 'leave'
  if (land) return 'start'
  if (!focusLost) return 'leave'
  return had ? 'restore' : 'start'
}

/**
 * Whether a redraw is the one a remote's home or search asked to land on: `pending` the view asked for
 * ('home', 'search' or ''), `view` the view drawn, `content` whether it has targets of its own yet (search
 * results may come a moment later; the request waits for them).
 */
export function landing ({ pending = '', view = '', content = false } = {}) {
  return !!pending && pending === view && !!content
}
