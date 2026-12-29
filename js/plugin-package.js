// A plugin package: plugin.json plus exactly the files it lists. One check for a zip, a repository
// and a disk copy alike (checkPackage), then the bytes that are stored and synced are always a zip.
// Pure (crypto.subtle for SHA-256, which browsers and Node both have).
import { readZip, writeZip, ZIP_LIMITS } from './plugin-zip.js'
import { validateManifest, MANIFEST_MAX } from './plugin-manifest.js'
import { runtimeSource } from './plugin-runtime.js'
import { validateDefinition, SOURCE_LIMITS } from './source-def.js'
import { parseScene, SCENE_LIMITS } from './visual-def.js'

const td = new TextDecoder('utf-8', { fatal: true })
const te = new TextEncoder()

export async function sha256hex (bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('')
}

const MAGIC = {
  png: [0x89, 0x50, 0x4e, 0x47],
  jpg: [0xff, 0xd8, 0xff],
  webp: [0x52, 0x49, 0x46, 0x46] // RIFF; WEBP at 8
}
const TEXT_EXT = new Set(['js', 'mjs', 'json', 'md', 'txt', 'svg'])
const extOf = name => (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase()

/**
 * entries: Map(name -> Uint8Array), as read from a zip or fetched from a repository.
 * -> { manifest, errors: [plain sentences] }; manifest is null when there are errors. opts: validateManifest's, here and below.
 */
export function checkPackage (entries, opts) {
  const raw = entries.get('plugin.json')
  if (!raw) return { manifest: null, errors: ['the package has no plugin.json at its root'] }
  if (raw.length > MANIFEST_MAX) return { manifest: null, errors: ['plugin.json is larger than 64 KiB'] }
  let json
  try { json = JSON.parse(td.decode(raw)) } catch { return { manifest: null, errors: ['plugin.json is not valid JSON'] } }
  const { manifest, errors } = validateManifest(json, opts)
  if (!manifest) return { manifest: null, errors }
  const listed = new Set(manifest.files)
  for (const name of entries.keys()) {
    if (name !== 'plugin.json' && !listed.has(name)) errors.push(`"${name}" is in the package but not listed in "files"`)
  }
  for (const name of manifest.files) {
    const data = entries.get(name)
    if (!data) { errors.push(`"${name}" is listed in "files" but missing from the package`); continue }
    const ext = extOf(name)
    if (TEXT_EXT.has(ext)) {
      let s
      try { s = td.decode(data) } catch { errors.push(`"${name}" is not valid UTF-8 text`); continue }
      if (ext === 'json') { try { JSON.parse(s) } catch { errors.push(`"${name}" is not valid JSON: look at line ${faultLine(s)}`) } }
    } else {
      const m = MAGIC[ext === 'jpg' ? 'jpg' : ext]
      const ok = m && m.every((b, i) => data[i] === b) && (ext !== 'webp' || String.fromCharCode(...data.subarray(8, 12)) === 'WEBP')
      if (!ok) errors.push(`"${name}" is not a real .${ext} image`)
    }
  }
  const sources = errors.length ? null : checkSources(manifest, entries, errors)
  const visuals = errors.length ? null : checkVisuals(manifest, entries, errors)
  return errors.length ? { manifest: null, errors } : { manifest, errors, sources, visuals }
}

/**
 * The plugin's source definitions (SOURCES.md), each checked by the interpreter's own validator
 * against the plugin's declared hosts, and what the manifest says about them (search entries and
 * tab shelves name real definitions and lists). -> { id: definition }
 */
function checkSources (manifest, entries, errors) {
  const out = {}
  for (const name of manifest.contributes.sources) {
    const data = entries.get(name)
    if (data.length > SOURCE_LIMITS.bytes) { errors.push(`"${name}" is larger than ${SOURCE_LIMITS.bytes / 1024} KiB`); continue }
    const { def, errors: e } = validateDefinition(JSON.parse(td.decode(data)), { hosts: manifest.hosts, trackers: manifest.permissions.includes('trackers') })
    if (!def) { for (const x of e) errors.push(`${name}: ${x}`); continue }
    if (Object.hasOwn(out, def.id)) errors.push(`${name}: another definition already has the id "${def.id}"`)
    out[def.id] = def
  }
  const noCode = !manifest.main
  for (const s of manifest.contributes.search) {
    const id = s.source || (noCode ? s.id : null)
    if (!id) continue
    if (!Object.hasOwn(out, id)) errors.push(`"contributes.search" entry "${s.id}" needs a source definition with the id "${id}"`)
    else if (!out[id].search) errors.push(`the source definition "${id}" has no "search" for "contributes.search" entry "${s.id}"`)
  }
  for (const t of manifest.contributes.tabs) {
    for (const sh of t.shelves || []) {
      if (!Object.hasOwn(out, sh.source)) errors.push(`tab "${t.id}" shows a shelf of "${sh.source}", which is not one of the plugin's source definitions`)
      else if (!Object.hasOwn(out[sh.source].lists, sh.list)) errors.push(`tab "${t.id}" shows the list "${sh.list}", which the source definition "${sh.source}" does not have`)
    }
  }
  return out
}

/** The line of the first fault in a text JSON.parse refused: browsers name it only for some faults, each in its own words. */
export function faultLine (text) {
  let i = 0
  const eat = re => { re.lastIndex = i; const m = re.exec(text); if (m) i += m[0].length; return !!m }
  // eslint-disable-next-line no-control-regex -- JSON forbids them in a text
  const plain = () => eat(/"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"/y) || eat(/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y) || eat(/(?:true|false|null)/y)
  const space = () => eat(/[ \t\r\n]*/y); const key = () => eat(/(?="(?:[^"\\]|\\.)*"[ \t\r\n]*:)/y) && plain() && space() && eat(/:/y)
  const open = [] // what stands around this place, '}' or ']'
  for (let fresh = false; ;) { // fresh: a list or an object just begun may end at once
    space()
    const end = open.at(-1)
    if (!(fresh && eat(end === '}' ? /\}/y : /\]/y))) {
      if (end === '}' && !key()) break
      space()
      if (eat(/\{/y)) { open.push('}'); fresh = true; continue }
      if (eat(/\[/y)) { open.push(']'); fresh = true; continue }
      if (!plain()) break
    } else open.pop()
    space(); fresh = false
    while (open.length && eat(open.at(-1) === '}' ? /\}/y : /\]/y)) { open.pop(); space() }
    if (!open.length || !eat(/,/y)) break
  }
  return text.slice(0, i).split('\n').length
}

// The plugin's pictures (visual-def.js), in the manifest's order. -> [{ id, name, layers }]
function checkVisuals (manifest, entries, errors) {
  const out = []
  for (const name of manifest.contributes.visuals) {
    const data = entries.get(name)
    if (data.length > SCENE_LIMITS.bytes) { errors.push(`"${name}" is larger than ${SCENE_LIMITS.bytes / 1024} KiB`); continue }
    const { def, errors: e } = parseScene(JSON.parse(td.decode(data)))
    if (!def) { for (const x of e) errors.push(`${name}: ${x}`); continue }
    if (out.some(v => v.id === def.id)) errors.push(`${name}: another picture already has the id "${def.id}"`)
    out.push(def)
  }
  return out
}

async function finish (entries, zip, opts) {
  const { manifest, errors, sources, visuals } = checkPackage(entries, opts)
  if (!manifest) return { ok: false, errors, pkg: null }
  return { ok: true, errors: [], pkg: { manifest, files: entries, zip, sha256: await sha256hex(zip), bytes: zip.length, sources, visuals } }
}

/** A zip as uploaded, synced or stored. -> { ok, errors, pkg: { manifest, files, zip, sha256, bytes } } */
export async function fromZip (bytes, opts) {
  let entries
  try { ({ entries } = await readZip(bytes)) } catch (err) { return { ok: false, errors: [err.message], pkg: null } }
  return finish(entries, bytes, opts)
}

/**
 * Files fetched one by one (a repository, a directory on disk): the same checks, the same limits,
 * then packed into the deterministic zip that is stored and synced.
 */
export async function fromFiles (files, opts) {
  const entries = files instanceof Map ? files : new Map(files)
  if (entries.size > ZIP_LIMITS.entries) return { ok: false, errors: [`the package has more than ${ZIP_LIMITS.entries} files`], pkg: null }
  let total = 0
  for (const v of entries.values()) total += v.length
  if (total > ZIP_LIMITS.unpacked) return { ok: false, errors: [`the package is larger than ${ZIP_LIMITS.unpacked / 1048576} MiB unpacked`], pkg: null }
  const pre = checkPackage(entries, opts)
  if (!pre.manifest) return { ok: false, errors: pre.errors, pkg: null }
  const zip = await writeZip(entries)
  if (zip.length > ZIP_LIMITS.bytes) return { ok: false, errors: [`the package is larger than ${ZIP_LIMITS.bytes / 1048576} MiB packed`], pkg: null }
  // the stored zip is what every later start reads (fromZip): refuse what that reader refuses (names
  // differing only in case, a file that is also a folder) now, not after it is saved
  try { await readZip(zip) } catch (err) { return { ok: false, errors: [err.message], pkg: null } }
  return finish(entries, zip, opts)
}

/** A package file as a data: URL, for `asset:` images in view trees. Images only; null otherwise. */
export function assetUrl (pkg, name) {
  const data = pkg?.files?.get(name)
  const ext = extOf(name)
  const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' }[ext]
  if (!data || !type) return null
  let s = ''
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000))
  return `data:${type};base64,${btoa(s)}`
}

/**
 * The one script the plugin's worker runs: the lockdown and runtime (trusted text, written here),
 * then every .js and .json file of the package as a module the runtime's require() can load.
 * Plugin code is never evaluated as a string at run time: it is part of this script's source.
 * Not checked: that each file parses on its own. Without a JavaScript parser of our own only running or evaluating it
 * would tell. So the script must stand a file that closes the function around it (runtimeSource).
 */
export function workerSource (pkg) {
  const mods = []
  for (const name of pkg.manifest.files) {
    const ext = extOf(name)
    // images and other assets stay bytes (assetUrl); the fatal decoder would refuse a real PNG or JPG
    if (!['js', 'mjs', 'json'].includes(ext)) continue
    const src = td.decode(pkg.files.get(name))
    if (ext === 'js' || ext === 'mjs') mods.push(`${JSON.stringify(name)}: function (module, exports, require, mote) {\n${src}\n}`)
    else if (ext === 'json') mods.push(`${JSON.stringify(name)}: { json: ${JSON.stringify(src)} }`)
  }
  const info = { id: pkg.manifest.id, name: pkg.manifest.name, version: pkg.manifest.version, main: pkg.manifest.main }
  return runtimeSource(info, '{\n' + mods.join(',\n') + '\n}')
}

export const encodeText = s => te.encode(s)
