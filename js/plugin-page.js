// What the page shows about plugins and how it handles what they hand back: words for the plugins
// section and the consent dialog, search provider results, the classification pass, the dock's
// chapter order for claimed items. Pure; app.js draws it.
import { consentLines, hostAllowed, compareVersions } from './plugin-manifest.js'
import { toClassify, classifyInput, claimsFrom, remember } from './plugin-registry.js'
import { parseMagnet, buildMagnet, decodeShare, decodeLink, KNOWN_TRACKERS } from './codec.js'
import { resultOf, checkedFields } from './plugin-sources.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v, max) => typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null

/*
 * Links from plugins. A magnet carries addresses the torrent engine (WebTorrent, or the bridge) will
 * contact: trackers (tr=), web seeds (ws=), sources (xs=, as=) and more. A plugin-supplied link must not
 * make the page reach a host the plugin never declared, or carry data out in a tracker URL. So every
 * link that comes from a plugin, by any path (search results, mote.open, library.add, view actions),
 * is reduced to the info-hash, a short plain name and only trackers in KNOWN_TRACKERS (the same public
 * list the share-link format uses). Mote's own engines add their default trackers; nothing else is kept.
 */
export const LINK_NAME_MAX = 200
const KNOWN = new Map(KNOWN_TRACKERS.map(t => [t.replace(/\/+$/, ''), t]))
export const plainName = s => String(s || '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, LINK_NAME_MAX)
const reduced = (hash, name, trackers) => {
  const tr = [...new Set((trackers || []).map(t => KNOWN.get(String(t).replace(/\/+$/, ''))).filter(Boolean))]
  const n = plainName(name)
  return { hash, name: n, trackers: tr, magnet: buildMagnet({ hash, name: n, trackers: tr }) }
}

/** A magnet link or info-hash from a plugin -> { hash, name, trackers, magnet } (reduced), or null. */
export function reduceMagnet (text) {
  if (typeof text !== 'string' || text.length > 8192) return null
  const s = text.trim()
  if (/^[0-9a-f]{40}$/i.test(s)) return reduced(s.toLowerCase(), '', [])
  const m = /^magnet:\?/i.test(s) ? parseMagnet(s) : null
  return m ? reduced(m.hash, m.name, m.trackers) : null
}

/** reduceMagnet, and Mote share links (current `#<code>` and old `#m=`) decoded and reduced the same way. */
export async function reduceLink (text) {
  const m = reduceMagnet(text)
  if (m) return m
  if (typeof text !== 'string' || text.length > 8192) return null
  const s = text.trim()
  try {
    if (/#m=/.test(s)) { const d = await decodeShare(s.slice(s.indexOf('#m=') + 3)); return reduced(d.hash, d.name, d.trackers) }
    const link = /^(?:https?:\/\/\S*)?#([A-Za-z0-9_-]{27,})$/.exec(s)
    if (link) { const d = decodeLink(link[1]); return reduced(d.hash, d.name, d.trackers) }
  } catch { return null }
  return null
}

/*
 * Pictures a plugin names on its declared hosts. With a bridge that fetches, the page loads them through
 * it (credentials never exist there; the declared hosts go with every request) into blob: URLs; without
 * one, as <img crossorigin="anonymous" referrerpolicy="no-referrer">: no cookies, no referrer, and the
 * site must allow cross-origin use or the picture does not show. Default https port only, a bounded
 * number per screen, raster types only (an SVG can carry script and external references).
 */
export const IMAGE_LIMITS = { perView: 120, bytes: 1024 * 1024 }
export const imageType = ct => /^image\/(png|jpeg|webp|gif)(;|$)/i.test(String(ct || '').trim())

/** Where a plugin came from, in words. */
export function sourceText (source) {
  if (!isObj(source)) return 'unknown source'
  const t = v => plainName(v).slice(0, 100) // file names and addresses: bounded plain text
  if (source.kind === 'zip') return 'zip file' + (source.name ? ' ' + t(source.name) : '')
  if (source.kind === 'repo') return 'repository ' + t(source.address) + (source.commit ? ' @ ' + t(source.commit).slice(0, 7) : '')
  if (source.kind === 'disk') return 'the bridge’s disk'
  if (source.kind === 'dir') return 'folder ' + t(source.name)
  return 'unknown source'
}
const sameSource = (a, b) => isObj(a) && isObj(b) && a.kind === b.kind && (a.kind !== 'repo' || a.address === b.address)
/** How a host pattern reads in the dialog: a wildcard is every site under the name. */
export const hostWords = p => p.startsWith('*.') ? 'every site under ' + p.slice(2) : p

/**
 * The consent dialog: what is being installed and everything it may do, in plain words.
 * update: { permissions, hosts } that are new; replaces: the installed { name, version, source }.
 * An older version, or a copy from another source, is called out even when the access is the same.
 */
export function consentModel (manifest, source, { update = null, replaces = null } = {}) {
  const { permissions, hosts } = consentLines(manifest)
  const isNew = p => !update || update.permissions.includes(p)
  const newHost = hst => !update || update.hosts.includes(hst)
  return {
    title: update ? `update ${manifest.name} to ${manifest.version}?` : `install ${manifest.name}?`,
    facts: [
      ['version', manifest.version],
      ['author', manifest.author],
      ['license', manifest.license],
      ['from', sourceText(source)],
      manifest.homepage && ['homepage', manifest.homepage],
      replaces && ['replaces', `${replaces.name} ${replaces.version}, from ${sourceText(replaces.source)}`]
    ].filter(Boolean),
    warnings: replaces
      ? [
          compareVersions(manifest.version, replaces.version) < 0 && `This is an older version (${manifest.version}) than the one installed (${replaces.version}).`,
          !sameSource(source, replaces.source) && 'This copy comes from a different source than the installed one.'
        ].filter(Boolean)
      : [],
    description: manifest.description,
    permissions: permissions.map(p => ({ ...p, added: !!update && isNew(p.id) })),
    hosts: hosts.map(hh => ({ host: hostWords(hh), added: !!update && newHost(hh) })),
    nothing: !permissions.length,
    note: manifest.main
      ? 'Plugins run in a sandbox: they cannot read this page, your other plugins, the bridge or your files. They get only what is listed here.'
      : 'This plugin contains no code: it is a description of ' + (manifest.contributes.sources.length === 1 ? 'a site' : 'sites') + ' that Mote reads itself. It can only search the sites listed here and show what they answer.',
    dataOnly: !manifest.main,
    confirm: replaces && compareVersions(manifest.version, replaces.version) < 0 ? 'replace with the older version' : update || replaces ? 'update' : 'install'
  }
}

export const STATE_TEXT = {
  disabled: 'off',
  idle: 'on',
  starting: 'starting',
  running: 'running',
  crashed: 'stopped after an error',
  invalid: 'failed its checks'
}

/** One row of the plugins section. usage: { bytes } of its storage or null. */
export function rowModel (p, { usage = null, annotated = 0, repo = null, added = 0 } = {}) {
  const m = p.rec.manifest
  return {
    id: p.id,
    name: p.rec.name,
    version: p.rec.version,
    author: m.author,
    description: m.description,
    source: sourceText(p.rec.source),
    state: STATE_TEXT[p.state] || p.state,
    problem: p.state === 'crashed' || p.state === 'invalid' ? p.reason : null,
    canRestart: p.state === 'crashed' || p.state === 'invalid',
    enabled: !!p.rec.enabled,
    access: consentLines(m).permissions.map(x => x.text),
    hosts: m.hosts,
    storage: usage ? usage.bytes : 0,
    package: p.rec.bytes || 0,
    annotated,
    added,
    settings: m.contributes.settings,
    update: repo && repo.status === 'update' ? repo.version : null
  }
}

/**
 * A search provider's answer -> what the page lists. Every field checked: text is text, a link is
 * https, images only from the plugin's declared hosts (or base64 data), a torrent is an info-hash.
 * raw: { items: [{ title, subtitle?, meta?: [texts], magnet?, link?, image?, size?, year? }], more? }
 */
export function searchResults (raw, hosts, max = 30) {
  const items = []
  for (let r of Array.isArray(raw?.items) ? raw.items.slice(0, max) : []) {
    if (!isObj(r)) continue
    // standard fields (a source definition's row, or a plugin's own): checked, then shown the same way
    let fields = null
    if (isObj(r.fields)) {
      fields = checkedFields(r.fields, hosts)
      const v = resultOf(fields)
      r = { ...v, magnet: v.hash || null }
    }
    const title = str(r.title, 200)
    if (!title) continue
    const link = reduceMagnet(r.magnet)
    const magnet = link?.magnet || null
    const hash = link?.hash || null
    items.push({
      title,
      subtitle: str(r.subtitle, 200),
      meta: Array.isArray(r.meta) ? r.meta.map(x => str(x, 60)).filter(Boolean).slice(0, 4) : [],
      magnet: hash ? magnet : null,
      hash,
      link: safeLink(r.link),
      image: safeImage(r.image, hosts),
      size: Number.isFinite(r.size) && r.size >= 0 ? r.size : null,
      year: Number.isInteger(r.year) && r.year > 1800 && r.year < 3000 ? r.year : null,
      // with standard fields: kept for the library, and a result without an info-hash yet can be
      // completed by its source's detail requests when the user opens or adds it
      fields,
      resolvable: !!fields && !hash
    })
  }
  return { items, more: raw?.more === true }
}
function safeLink (v) {
  if (typeof v !== 'string' || v.length > 2048) return null
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null } catch { return null }
}
export function safeImage (v, hosts) {
  if (typeof v !== 'string' || v.length > 256 * 1024) return null
  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(v)) return v
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && hostAllowed(u.hostname, hosts) ? u.href : null
  } catch { return null }
}

/**
 * One classification pass for one plugin media type: ask about entries it has not seen, write the
 * claims it made, remember what it saw. deps: { call(entries) -> results, annotate(h, value),
 * memo, saveMemo(memo), version }. -> number of claims written.
 */
export async function classifyPass (entries, media, deps, batch = 25) {
  const asked = toClassify(entries, media, deps.memo, deps.version, batch)
  if (!asked.length) return 0
  const results = await deps.call(asked.map(classifyInput))
  const claims = claimsFrom(results, asked.map(e => e.h), [media.id])
  for (const c of claims) deps.annotate(c.h, c.value)
  await deps.saveMemo(remember(deps.memo, deps.version, asked))
  return claims.length
}

/** The next or previous audio file in the same torrent (chapters of a claimed book), or null. */
export function nextInTorrent (e, i, d, order) {
  const files = []
  ;(e?.files || []).forEach((f, k) => { if (f?.m?.kind === 'audio' && !f.m.sample) files.push({ f, i: k }) })
  files.sort((a, b) => order(a, b))
  const at = files.findIndex(x => x.i === i)
  if (at < 0) return null
  const n = files[at + (d < 0 ? -1 : 1)]
  return n ? { h: e.h, i: n.i } : null
}

/** A plugin's storage and package size, for the list. */
export function sizeWords (bytes) {
  if (!bytes) return '0 B'
  const u = ['B', 'KB', 'MB']
  let i = 0; let n = bytes
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i]
}

/** The remove dialog's words. */
export function removeModel (row) {
  return {
    title: `remove ${row.name}?`,
    body: `${row.name} ${row.version}, its settings and its stored data (${sizeWords(row.storage)}) are deleted from this browser` +
      ', and its copy on the bridge’s disk when one is connected.',
    // items it added that were never opened since: offered for removal with it (a checkbox, off)
    added: row.added > 0 ? `Also remove the ${row.added} ${row.added === 1 ? 'item' : 'items'} it added to the library that you never opened` : null,
    notes: row.annotated > 0
      ? `It left notes on ${row.annotated} library ${row.annotated === 1 ? 'item' : 'items'} (such as which items are its media type). Keep them, in case you install it again, or clear them?`
      : null
  }
}
