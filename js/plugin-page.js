// What the page shows about plugins and how it handles what they hand back: words for the plugins
// section and the consent dialog, search provider results, the classification pass, the dock's
// chapter order for claimed items. Pure; app.js draws it.
import { consentLines, hostAllowed } from './plugin-manifest.js'
import { toClassify, classifyInput, claimsFrom, remember } from './plugin-registry.js'

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v, max) => typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null

/** Where a plugin came from, in words. */
export function sourceText (source) {
  if (!isObj(source)) return 'unknown source'
  if (source.kind === 'zip') return 'zip file' + (source.name ? ' ' + source.name : '')
  if (source.kind === 'repo') return 'repository ' + source.address + (source.commit ? ' @ ' + String(source.commit).slice(0, 7) : '')
  if (source.kind === 'disk') return 'the bridge’s disk'
  if (source.kind === 'dir') return 'folder ' + (source.name || '')
  return 'unknown source'
}

/** The consent dialog: what is being installed and everything it may do, in plain words. */
export function consentModel (manifest, source, { update = null } = {}) {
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
      manifest.homepage && ['homepage', manifest.homepage]
    ].filter(Boolean),
    description: manifest.description,
    permissions: permissions.map(p => ({ ...p, added: !!update && isNew(p.id) })),
    hosts: hosts.map(hh => ({ host: hh, added: !!update && newHost(hh) })),
    nothing: !permissions.length,
    note: 'Plugins run in a sandbox: they cannot read this page, your other plugins, the bridge or your files. They get only what is listed here.',
    confirm: update ? 'update' : 'install'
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
export function rowModel (p, { usage = null, annotated = 0, repo = null } = {}) {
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
  for (const r of Array.isArray(raw?.items) ? raw.items.slice(0, max) : []) {
    if (!isObj(r)) continue
    const title = str(r.title, 200)
    if (!title) continue
    const magnet = typeof r.magnet === 'string' && r.magnet.length <= 8192 ? r.magnet : null
    const hash = (magnet && /(?:^|btih:)([0-9a-f]{40})(?![0-9a-f])/i.exec(magnet)?.[1]?.toLowerCase()) || null
    items.push({
      title,
      subtitle: str(r.subtitle, 200),
      meta: Array.isArray(r.meta) ? r.meta.map(x => str(x, 60)).filter(Boolean).slice(0, 4) : [],
      magnet: hash ? magnet : null,
      hash,
      link: safeLink(r.link),
      image: safeImage(r.image, hosts),
      size: Number.isFinite(r.size) && r.size >= 0 ? r.size : null,
      year: Number.isInteger(r.year) && r.year > 1800 && r.year < 3000 ? r.year : null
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
    return u.protocol === 'https:' && !u.username && !u.password && hostAllowed(u.hostname, hosts) ? u.href : null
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
    notes: row.annotated > 0
      ? `It left notes on ${row.annotated} library ${row.annotated === 1 ? 'item' : 'items'} (such as which items are its media type). Keep them, in case you install it again, or clear them?`
      : null
  }
}
