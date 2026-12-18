// What enabled plugins add to the page, and the rules between them. Pure.
//
// Contribution points (manifest "contributes"): search providers, tabs, media types, settings, item
// actions. Reserved for a later version: cast target providers (PLUGINS.md, "reserved").
//
// Media types: a plugin claims a library item by annotating it with { kind: <its media id> }. The
// claim is kept in the item itself (library.js `pa`), so the catalog places the item correctly while
// the plugin is not running. A claim counts only while its plugin is installed and enabled: disabling
// or removing the plugin puts the item back where it was. When two enabled plugins claim one item, the
// one installed first wins.

export const CONTRIBUTION_POINTS = ['search', 'tabs', 'media', 'settings', 'actions']
export const RESERVED_POINTS = ['cast'] // documented seam; no plugin can contribute one yet

/**
 * plugins: [{ rec, state }] in install order (plugin-host list()). Only enabled plugins whose package
 * checked out contribute anything. -> { tabs, search, media, actions }, each entry carrying pid + name.
 */
export function contributions (plugins) {
  const out = { tabs: [], search: [], media: [], actions: [] }
  for (const p of plugins) {
    if (!p.rec.enabled || p.state === 'invalid') continue
    const { id, name, manifest } = p.rec
    const c = manifest.contributes
    for (const t of c.tabs) out.tabs.push({ pid: id, name, id: t.id, label: t.label })
    for (const s of c.search) out.search.push({ pid: id, name, id: s.id, label: s.label })
    for (const m of c.media) out.media.push({ pid: id, name, id: m.id, label: m.label, tab: m.tab, from: m.from })
    for (const a of c.actions) out.actions.push({ pid: id, name, id: a.id, label: a.label, on: a.on })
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
    if (m.kind === 'audio') return from.has('music')
    if (m.kind === 'video') return m.type === 'episode' ? from.has('shows') : from.has('movies')
    return false
  }
}

const isMedia = f => (f?.m?.kind === 'video' || f?.m?.kind === 'audio') && !f.m.sample
// Would this entry show up in one of these built-in sections? (Then the media type may claim it.)
function inSections (e, from) {
  return (e.files || []).some(f => isMedia(f) && leaves({ from })(f))
}

/** A short signature of what a classifier saw of an entry: when it changes, classify again. */
export function entrySig (e) {
  let n = 0; let len = 0
  for (const f of e.files || []) if (isMedia(f)) { n++; len += f.l || 0 }
  return [e.files?.length ?? 0, n, len, e.n || '', e.partial ? 'p' : 'f'].join('|')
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

/** The memo after a classifier answered about `asked` entries. */
export function remember (memo, version, asked) {
  const seen = memo?.version === version ? { ...(memo.seen || {}) } : {}
  for (const e of asked) seen[e.h] = entrySig(e)
  return { version, seen }
}
