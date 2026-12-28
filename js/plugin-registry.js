// What enabled plugins add to the page, and the rules between them. Pure.
//
// Contribution points (manifest "contributes"): search providers, tabs, media types, settings, item
// actions, pictures for the music player. Reserved for a later version: cast target providers (PLUGINS.md, "reserved").
//
// Media types: a plugin claims a library item by annotating it with { kind: <its media id> }. The
// claim is kept in the item itself (library.js `pa`), so the catalog places the item correctly while
// the plugin is not running. A claim counts only while its plugin is installed and enabled: disabling
// or removing the plugin puts the item back where it was. When two enabled plugins claim one item, the
// one installed first wins.

import { retired } from './plugin-manifest.js'

export const CONTRIBUTION_POINTS = ['search', 'tabs', 'media', 'settings', 'actions', 'visuals']
export const RESERVED_POINTS = ['cast'] // documented seam; no plugin can contribute one yet

// a retired one adds nothing in any state, also while its removal is pending
const contributing = p => p.rec.enabled && p.state !== 'invalid' && p.state !== 'changed' && !retired(p.rec.id)

/** Ids of the plugins whose subtitles may stay on the video: on, sound, and still granted it. */
export const subtitlePlugins = plugins => new Set(plugins.filter(p => contributing(p) && p.rec.granted.permissions.includes('player.subtitles')).map(p => p.rec.id))

/**
 * plugins: [{ rec, state }] in install order (plugin-host list()). Only enabled plugins whose package
 * checked out contribute anything. -> { tabs, search, media, actions, visuals }, each entry carrying pid + name; visuals: the
 * plugins that have pictures, with the package they are in.
 */
export function contributions (plugins) {
  const out = { tabs: [], search: [], media: [], actions: [], visuals: [] }
  for (const p of plugins) {
    if (!contributing(p)) continue
    const { id, name, manifest } = p.rec
    const c = manifest.contributes
    for (const t of c.tabs) out.tabs.push({ pid: id, name, id: t.id, label: t.label })
    for (const s of c.search) out.search.push({ pid: id, name, id: s.id, label: s.label })
    for (const m of c.media) out.media.push({ pid: id, name, id: m.id, label: m.label, tab: m.tab, from: m.from })
    for (const a of c.actions) out.actions.push({ pid: id, name, id: a.id, label: a.label, on: a.on })
    if (c.visuals?.length) out.visuals.push({ pid: id, name, sha: p.rec.sha256 }) // records from before level 8 have none
  }
  return out
}

/** The claim that wins for one library entry, or null. media: contributions().media, in install order. */
export function claimOf (e, media) {
  const pa = e?.pa
  if (!pa) return null
  for (const m of media) if (pa[m.pid]?.kind === m.id) return m
  return null
}

/** Which of a claimed item's files leave which built-in section. -> (file) => boolean */
export function leaves (claim) {
  if (!claim) return () => false
  const from = new Set(claim.from)
  return f => {
    const m = f?.m
    if (!m) return false
    if (m.kind === 'audio') return from.has(m.type === 'chapter' ? 'audiobooks' : 'music')
    if (m.kind === 'video') return m.type === 'episode' ? from.has('shows') : from.has('movies')
    return false
  }
}

const isMedia = f => (f?.m?.kind === 'video' || f?.m?.kind === 'audio') && !f.m.sample
// Would this entry show up in one of these built-in sections? (Then the media type may claim it.)
function inSections (e, from) {
  return (e.files || []).some(f => isMedia(f) && leaves({ from })(f))
}

/**
 * A short signature of what a classifier saw of an entry: when it changes, classify again. Tags read
 * later (title, artist, album, track, duration) are part of it, through a short hash, so a book
 * recognisable only by its tags is asked about again once they arrive.
 */
export function entrySig (e) {
  let n = 0; let len = 0; let tags = ''
  for (const f of e.files || []) {
    if (!isMedia(f)) continue
    n++; len += f.l || 0
    const m = f.m
    if (m.title || m.artist || m.album || m.track != null || m.dur != null) tags += `${n}\u0001${m.title || ''}\u0001${m.artist || ''}\u0001${m.album || ''}\u0001${m.track ?? ''}\u0001${m.dur ?? ''}\u0002`
  }
  const base = [e.files?.length ?? 0, n, len, e.n || '', e.partial ? 'p' : 'f'].join('|')
  return tags ? base + '|' + fnv(tags) : base
}
function fnv (s) {
  let x = 0x811c9dc5
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 0x01000193)
  return (x >>> 0).toString(36)
}

/**
 * Entries a media type's classifier has not seen in their current shape. memo: { version, seen: { h: sig } }
 * (null for none); a new plugin version sees everything again. -> entries, at most `max`.
 */
export function toClassify (entries, m, memo, version, max = 50) {
  const seen = memo?.version === version ? memo.seen || {} : {}
  const out = []
  for (const e of entries) {
    if (!e.files || !inSections(e, m.from)) continue
    if (seen[e.h] === entrySig(e)) continue
    out.push(e)
    if (out.length >= max) break
  }
  return out
}

/** What a classifier gets for one entry: names and media files, no pictures, no other plugin's notes. */
export function classifyInput (e) {
  const files = []
  ;(e.files || []).forEach((f, i) => {
    if (!isMedia(f) || files.length >= 500) return
    const m = f.m
    files.push({ i, path: f.p, size: f.l, kind: m.kind, title: m.title || null, artist: m.artist || null, album: m.album || null, track: m.track ?? null, dur: m.dur ?? null })
  })
  return { h: e.h, name: e.n || null, size: e.size || 0, files }
}

/**
 * A classifier's answer -> the annotations to write. results: [{ h, kind: media id | null, data? }].
 * Only items that were asked about, only the plugin's own media ids, data a small object.
 * -> [{ h, value: annotation }]
 */
export function claimsFrom (results, asked, mediaIds) {
  const want = new Set(asked)
  const out = []
  for (const r of Array.isArray(results) ? results.slice(0, 500) : []) {
    if (!r || typeof r !== 'object' || !want.has(r.h)) continue
    want.delete(r.h)
    // "not mine" changes nothing: a claim the plugin made another way (an item action) stays
    if (r.kind == null || !mediaIds.includes(r.kind)) continue
    const data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : {}
    let text
    try { text = JSON.stringify({ ...data, kind: r.kind }) } catch { continue }
    if (text.length > 4096) continue
    out.push({ h: r.h, value: JSON.parse(text) })
  }
  return out
}

/**
 * The memo after a classifier answered about `asked` entries. sigs (optional): { h: signature } taken
 * when they were sent, so an entry that changed while the plugin was answering stays to be asked.
 */
export function remember (memo, version, asked, sigs = null) {
  const seen = memo?.version === version ? { ...(memo.seen || {}) } : {}
  for (const e of asked) seen[e.h] = sigs ? sigs[e.h] : entrySig(e)
  return { version, seen }
}

/**
 * Whether a classifying round recorded anything new. A round whose notes were all refused by the library
 * leaves the memo as it was; the page then stops instead of asking the plugin about the same items again.
 */
export function memoMoved (before, after) {
  if ((before?.version ?? null) !== (after?.version ?? null)) return true
  const a = before?.seen || {}; const b = after?.seen || {}
  const ka = Object.keys(a); const kb = Object.keys(b)
  return ka.length !== kb.length || kb.some(k => a[k] !== b[k])
}
