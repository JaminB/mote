// Where a plugin could come from, by somebody's word: which plugins your other Motes say they run (the `plugins`
// of a paired bridge's list, bridge 0.10.1, remotes.js checkPlugins) and the repository a library file names for a
// plugin. Both are hints and nothing more: a plugin comes only from a repository the user added, through the
// consent dialog, and never from the other Mote. Pure: app.js draws the rows and does the fetching.
import { onStep } from './otherstep.js'
import { retired, canonRepo, hostProblem } from './plugin-manifest.js'
import { parseRepo } from './plugin-repo.js'
import { cleanName } from './remotes.js'
import { plural } from './format.js'

const NAMED = 3 // Motes named in one row or sentence
const VERSION_SHOWN = 32
const short = v => v.length > VERSION_SHOWN ? v.slice(0, VERSION_SHOWN - 1) + '…' : v
const listed = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]

// a Mote's name is its owner's: in quotes it cannot pass for a sentence of this page
const quoted = name => `“${name.replace(/[“”"]/g, '’')}”`

export const HINT_TEXT = {
  title: 'on your other Motes',
  lead: 'They say they run these; it is not checked. Nothing comes from them: a plugin is only fetched from a repository you added, and you see what it asks for first. One that is in no repository: save it there in a library file and import that here.',
  own: 'Many come from Mote’s own repository.',
  addOwn: 'add it',
  notHere: 'Not in your repositories.',
  noRepos: 'You have no repository yet.',
  unread: 'Not looked for yet: review reads your repositories.',
  again: 'try again',
  // the answer of a Mote that keeps it to itself, of an older bridge and of one without plugins look the same from here
  silent: 'None of them names its plugins (that needs bridge 0.10.1).',
  silentStep: name => onStep(name, 'settings, network', 'tick “tell your other Motes your plugins”'),
  gone: id => `${id}: your other Motes no longer name it.`,
  here: id => `${id} is installed here by now.`,
  nothing: 'You have every plugin they name.',
  none: 'They have no plugins.',
  looking: 'looking…',
  see: 'see them'
}

/**
 * The plugins your other Motes run and this browser does not have. remotes: GET /remotes; listings: id ->
 * checkListing(); status: id -> its state; installed: ids; repos: [{ address, list, error }] as added here.
 * -> [{ id, motes: [{ name, version, sha256 }], found: { r, e } | null, also: [{ r, e }], unread }] by id. found: the entry
 * of the first of the user's repositories that has it, whatever version a Mote claims; also: the others'. unread: some
 * repository has not been read yet; failed: the address of the first that could not be.
 */
export function pluginHints ({ remotes = [], listings = new Map(), status = new Map(), installed = [], repos = [] }) {
  const have = new Set(installed)
  const byId = new Map()
  for (const x of remotes) {
    if (status.get(x.id) === 'revoked') continue // it no longer tells this bridge anything
    for (const p of listings.get(x.id)?.plugins || []) {
      if (have.has(p.id) || retired(p.id)) continue
      if (!byId.has(p.id)) byId.set(p.id, [])
      byId.get(p.id).push({ name: cleanName(x.name) || 'a Mote', version: p.version, sha256: p.sha256 })
    }
  }
  return [...byId.keys()].sort().map(id => {
    const motes = byId.get(id)
    const at = repos.flatMap(r => (r.list?.plugins || []).filter(e => e.id === id).map(e => ({ r, e })))
    const found = at.find(f => f.e.manifest) || at[0] || null
    return { id, motes, found, also: at.filter(f => f !== found && f.e.manifest), unread: repos.some(r => !r.list && !r.error), failed: repos.find(r => !r.list && r.error)?.address ?? null }
  })
}

/** One hint as a row. looking: the id a review is looking for now. */
export function hintRow (hint, { repos = 0, looking = null } = {}) {
  const { id, motes, found, also = [], unread, failed = null } = hint
  const says = motes.slice(0, NAMED).map(m => `${quoted(m.name)} has ${short(m.version)}`)
  if (motes.length > NAMED) says.push(`and ${motes.length - NAMED} more`)
  const busy = looking === id
  return {
    id,
    key: 'ph:' + id,
    says: says.join(' · '),
    where: found
      ? found.r.address + (found.e.manifest ? ' has ' + short(found.e.manifest.version) : ' lists it')
      : !repos ? HINT_TEXT.noRepos : unread ? HINT_TEXT.unread : failed ? `${failed} could not be read.` : HINT_TEXT.notHere,
    review: busy ? HINT_TEXT.looking : found || (repos && unread) ? 'review' : repos && failed ? HINT_TEXT.again : null,
    // the same id in another repository of the user's: a second choice
    also: also.map(f => ({ address: f.r.address, label: `${f.r.address} has ${short(f.e.manifest.version)}` })),
    busy
  }
}

/**
 * Look again at what a hint stands on, before its package is offered: fetching takes a while. -> { stop } the words when
 * the plugin is installed by now (a hint never updates or replaces one), else { motes } that still say so, or null.
 */
export function hintNow (id, hints, installed) {
  if (installed.includes(id)) return { stop: HINT_TEXT.here(id), motes: null }
  return { stop: null, motes: hints.find(x => x.id === id)?.motes ?? null }
}

/** Changes when what the rows say changes. */
export const hintsSig = hints => JSON.stringify(hints.map(h => [h.id, h.motes, h.found?.r.address, h.found?.e.manifest?.version, h.also.map(f => [f.r.address, f.e.manifest.version]), h.unread, h.failed]))

/** The section's line when it lists nothing: '' without linked Motes, or before one has answered. */
export function hintsEmpty (remotes, listings) {
  const read = remotes.map(x => listings.get(x.id)).filter(Boolean)
  return !read.length ? '' : read.some(l => l.plugins?.length) ? HINT_TEXT.nothing : read.some(l => l.plugins) ? HINT_TEXT.none : HINT_TEXT.silent
}

/** The quiet line on a linked library's page, '' when that Mote has nothing this browser lacks. */
export function hintLine (hints) {
  return hints.length ? `It has ${plural(hints.length, 'plugin')} you do not have here.` : ''
}

/**
 * The dialog's line about a package from a repository, against what the Motes say they run. Never that it is safe: the
 * same bytes say nothing about that. The same version packed another way has another checksum too.
 */
export function hintWords (motes, pkg) {
  if (!motes?.length) return null
  const { version } = pkg.manifest
  const names = list => listed([...list.slice(0, NAMED).map(m => quoted(m.name)), ...(list.length > NAMED ? [`${list.length - NAMED} more`] : [])])
  const same = motes.filter(m => m.sha256 === pkg.sha256)
  const other = motes.filter(m => m.sha256 !== pkg.sha256)
  const twin = other.filter(m => m.version === version)
  const rest = other.filter(m => m.version !== version).slice(0, NAMED)
  const say = n => n === 1 ? 'says it runs' : 'say they run'
  return [
    same.length && `${names(same)} ${say(same.length)} this same package.`,
    twin.length && `${names(twin)} ${say(twin.length)} ${short(version)} too, but its checksum differs: it was changed, or only packed another way.`,
    rest.length && rest.map(m => `${quoted(m.name)} says it runs ${short(m.version)}.`).join(' '),
    'That does not mean the plugin is safe.'
  ].filter(Boolean).join(' ')
}

/**
 * The repository a library file named for an installed plugin, when it can be offered: not yet added, and an address on
 * the internet (a file is a stranger's: it must not make this page ask this computer or the home network). Never a
 * branch, commit or pull request: a forge serves a stranger's code under the owner's name there, so only the
 * project itself is offered, and no web address that reaches into a forge or a mirror of one.
 */
export function claimedRepo (rec, repos) {
  if (rec?.source?.kind !== 'library') return null
  const repo = parseRepo(String(rec.source.address ?? '').replace(/^((?:https?:\/\/)?(?:www\.)?git(?:hub|lab)\.com\/[^@]*)@.*$/is, '$1'))
  if (!repo || repos.some(r => canonRepo(r.address) === canonRepo(repo.address))) return null
  if (repo.kind === 'web') {
    const u = new URL(repo.base)
    if (u.protocol !== 'https:' || u.port || hostProblem(u.hostname) || /(^|\.)(ts\.net|github\.com|gitlab\.com|githubusercontent\.com)$/.test(u.hostname)) return null
    if (/[%@]|\/(-|raw|refs|commit|pull|[0-9a-f]{7,64})\//i.test(u.pathname)) return null
  }
  return repo.address
}
export const CLAIM_TEXT = {
  line: address => `It gets no updates: it came from a library file. The file says its repository is ${address}.`,
  add: 'add that repository',
  title: 'add this repository?',
  body: (address, name) => [
    `The library file named ${address} for ${name}. Nobody checked that.`,
    'Adding it reads its list of plugins now, which shows it your address, and installs nothing. An update from it shows the usual dialog: it counts as another source, so a key you typed in and what the plugin stored do not go along by themselves.'
  ]
}

/** Beside HINT_TEXT.silent -> the step that would mend it, on the first of them whose list was read; else []. */
export function hintsSteps (remotes, listings) {
  const read = (remotes || []).map(r => ({ r, l: listings?.get(r.id) })).filter(x => x.l)
  return hintsEmpty(remotes, listings) === HINT_TEXT.silent ? [HINT_TEXT.silentStep(read[0].r.name)] : []
}
