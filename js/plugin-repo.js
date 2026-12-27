// Plugin repositories: a git repository (GitHub, GitLab) or any static https site laid out as
//
//   mote-plugins.json          { "mote": 1, "name": "...", "plugins": [ { "id": "...", "path": "plugins/<dir>" } ] }
//   plugins/<dir>/plugin.json  lists its own files in "files"
//   plugins/<dir>/<files...>
//
// The page fetches the index, each plugin.json and each listed file, assembles the same package a
// zip would give and runs the same checks (plugin-package.js fromFiles). Pure: the fetcher is handed
// in (through the bridge when one is connected, else a direct credential-less fetch).
import { fromFiles } from './plugin-package.js'
import { validateManifest, compareVersions, MANIFEST_MAX } from './plugin-manifest.js'
import { ZIP_LIMITS } from './plugin-zip.js'

export const REPO_LIMITS = { index: 256 * 1024, plugins: 50, name: 60 }
export const INDEX_FILE = 'mote-plugins.json'
// Offered as a suggestion in the plugins section; never added or installed without the user.
export const SUGGESTED = 'github.com/JaminB/mote'

const ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/
const DIR = /^[\w.-]+(\/[\w.-]+)*$/
const REF = /^[\w./-]{1,100}$/
const PART = /^[A-Za-z0-9_.-]{1,100}$/
// "-" is GitLab's own separator (group/project/-/raw/<commit>/...), and dots alone climb to another owner's path
const part = p => PART.test(p) && !/^(-|\.+)$/.test(p)
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const td = new TextDecoder()

/**
 * A repository address as the user types it: "github.com/owner/repo", optionally "@ref"; GitLab the
 * same; or an https base URL. -> { kind, address, base, ref, commitUrl } or null.
 */
export function parseRepo (input) {
  let s = String(input ?? '').trim()
  if (!s || s.length > 500) return null
  let ref = null
  const withRef = /^((?:https?:\/\/)?(?:www\.)?(?:github|gitlab)\.com\/[^@]+)@([^@]*)$/i.exec(s)
  if (withRef) {
    if (!REF.test(withRef[2]) || withRef[2].includes('..')) return null
    ref = withRef[2]
    s = withRef[1]
  }
  const gh = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(s)
  if (gh) {
    const [, owner, repo] = gh
    if (!part(owner) || !part(repo)) return null
    const r = ref || 'HEAD'
    return {
      kind: 'github',
      address: `github.com/${owner}/${repo}` + (ref ? '@' + ref : ''),
      base: `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURI(r)}/`,
      ref,
      commitUrl: `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(r)}`
    }
  }
  const gl = /^(?:https?:\/\/)?gitlab\.com\/((?:[^/]+\/)+?[^/]+?)(?:\.git)?\/?$/i.exec(s)
  if (gl) {
    const path = gl[1]
    if (!path.split('/').every(part)) return null
    return { kind: 'gitlab', address: `gitlab.com/${path}` + (ref ? '@' + ref : ''), base: `https://gitlab.com/${path}/-/raw/${encodeURI(ref || 'HEAD')}/`, ref, commitUrl: null }
  }
  let u
  try { u = new URL(s) } catch { return null }
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]'
  // plain http only for a repository on this machine (developing a plugin)
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback)) || u.username || u.password || u.search || u.hash) return null
  const base = u.href.endsWith('/') ? u.href : u.href + '/'
  return { kind: 'web', address: base, base, ref: null, commitUrl: null }
}

/**
 * Does an address name one commit or a pull request? A forge serves those under the project's own path whoever wrote
 * them: a fork's commits, a stranger's pull request. (A branch or a tag is the owner's.)
 */
export function borrowed (address) {
  const repo = parseRepo(address)
  if (!repo) return false
  const at = (repo.kind === 'web' ? new URL(repo.base).pathname.slice(1).replace(/@/g, '/') : repo.ref || '') + '/'
  return /(^|\/)(refs\/(?!heads\/|tags\/)|pull\/|merge-requests\/|commit\/|(?=[a-f]*\d)[0-9a-f]{7,64}\/)/i.test(at)
}
export const BORROWED = 'This address names one commit or a pull request: its code may be somebody else’s, not the owner’s.'

/** mote-plugins.json -> { name, plugins: [{ id, path }] } or throws with a plain reason. */
export function checkIndex (json) {
  if (!isObj(json)) throw new Error(`${INDEX_FILE} must be a JSON object`)
  for (const k of Object.keys(json)) if (!['mote', 'name', 'plugins'].includes(k)) throw new Error(`${INDEX_FILE} has an unknown field "${k}"`)
  if (json.mote !== 1) throw new Error(`${INDEX_FILE}: "mote" must be 1`)
  if (typeof json.name !== 'string' || !json.name.trim() || json.name.length > REPO_LIMITS.name) throw new Error(`${INDEX_FILE}: "name" must be some text of at most ${REPO_LIMITS.name} characters`)
  if (!Array.isArray(json.plugins) || json.plugins.length > REPO_LIMITS.plugins) throw new Error(`${INDEX_FILE}: "plugins" must be a list of at most ${REPO_LIMITS.plugins}`)
  const seen = new Set()
  const plugins = json.plugins.map(p => {
    if (!isObj(p) || Object.keys(p).some(k => k !== 'id' && k !== 'path')) throw new Error(`${INDEX_FILE}: each plugin is { id, path }`)
    if (typeof p.id !== 'string' || !ID.test(p.id) || p.id.length > 64) throw new Error(`${INDEX_FILE}: bad plugin id ${JSON.stringify(p.id)}`)
    const path = typeof p.path === 'string' ? p.path.replace(/\/+$/, '') : null
    if (!path || !DIR.test(path) || path.split('/').some(x => x === '.' || x === '..') || path.length > 200) throw new Error(`${INDEX_FILE}: bad path for ${p.id}`)
    if (seen.has(p.id)) throw new Error(`${INDEX_FILE} lists ${p.id} twice`)
    seen.add(p.id)
    return { id: p.id, path }
  })
  return { name: json.name.trim(), plugins }
}

// fetcher(url, maxBytes) -> Uint8Array (throws on a failed request or a non-200 answer)
async function json (fetcher, url, max) {
  const bytes = await fetcher(url, max)
  if (bytes.length > max) throw new Error(`${url.split('/').pop()} is too large`)
  try { return JSON.parse(td.decode(bytes)) } catch { throw new Error(`${url.split('/').pop()} is not valid JSON`) }
}

/**
 * The repository's index and each plugin's manifest (for listing: versions, what each asks for).
 * -> { name, plugins: [{ id, path, manifest | null, errors }] }
 */
export async function listRepo (repo, fetcher) {
  const index = checkIndex(await json(fetcher, repo.base + INDEX_FILE, REPO_LIMITS.index))
  const plugins = []
  for (const p of index.plugins) {
    try {
      const m = validateManifest(await json(fetcher, repo.base + p.path + '/plugin.json', MANIFEST_MAX))
      if (m.manifest && m.manifest.id !== p.id) plugins.push({ ...p, manifest: null, errors: [`its plugin.json says it is ${m.manifest.id}`] })
      else plugins.push({ ...p, manifest: m.manifest, errors: m.errors })
    } catch (err) { plugins.push({ ...p, manifest: null, errors: [err.message] }) }
  }
  return { name: index.name, plugins }
}

/**
 * A GitHub repository's ref resolved to one commit first, then listed from that commit: the listing, the
 * package installed from it (assemble with the returned repo) and the commit the consent dialog names are
 * then the same. A commit that cannot be verified is never named, and the ref is read as it is.
 * -> { list, commit: sha | null, repo: the repository to assemble from }
 */
export async function readPinned (repo, fetcher) {
  let commit = null
  if (repo.kind === 'github' && repo.commitUrl) {
    try {
      const sha = JSON.parse(td.decode(await fetcher(repo.commitUrl, 512 * 1024)))?.sha
      if (typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha)) commit = sha
    } catch { commit = null }
  }
  const at = commit ? pinnedRepo(repo, commit) : repo
  return { list: await listRepo(at, fetcher), commit, repo: at }
}
/** A GitHub repository read at one commit. */
export function pinnedRepo (repo, sha) {
  const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\//.exec(repo.base)
  return { ...repo, base: `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${sha}/` }
}

/** Fetch every file of one plugin and check the package exactly as a zip would be checked. */
export async function assemble (repo, entry, fetcher) {
  const dir = repo.base + entry.path + '/'
  const raw = await fetcher(dir + 'plugin.json', MANIFEST_MAX)
  const pre = (() => { try { return validateManifest(JSON.parse(td.decode(raw))) } catch { return { manifest: null, errors: ['plugin.json is not valid JSON'] } } })()
  if (!pre.manifest) return { ok: false, errors: pre.errors, pkg: null }
  if (pre.manifest.id !== entry.id) return { ok: false, errors: [`its plugin.json says it is ${pre.manifest.id}, the index says ${entry.id}`], pkg: null }
  const files = new Map([['plugin.json', raw]])
  let total = raw.length
  for (const name of pre.manifest.files) {
    const data = await fetcher(dir + name, ZIP_LIMITS.unpacked - total)
    total += data.length
    if (total > ZIP_LIMITS.unpacked) return { ok: false, errors: [`the package is larger than ${ZIP_LIMITS.unpacked / 1048576} MiB unpacked`], pkg: null }
    files.set(name, data)
  }
  return fromFiles(files)
}

/** A repository's plugin against what is installed: 'install' | 'installed' | 'update' | 'older'. */
export function repoStatus (manifest, installed) {
  if (!installed) return 'install'
  const c = compareVersions(manifest.version, installed.version)
  return c > 0 ? 'update' : c < 0 ? 'older' : 'installed'
}

/**
 * Refresh a repository's listing in place. read() -> { list, commit }. Overlapping refreshes may finish
 * in any order: only the newest one writes, and it writes list, commit and error together, so an older
 * answer arriving late can neither replace a newer listing nor pair one listing with another's commit.
 * -> true when this refresh was the one that wrote.
 */
export async function refreshRepo (r, read) {
  const gen = (r.gen || 0) + 1
  r.gen = gen
  r.loading = true
  let out
  try { const v = await read(); out = { list: v.list, commit: v.commit ?? null, error: null } } catch (err) { out = { list: null, commit: null, error: err.message } }
  if (r.gen !== gen) return false
  Object.assign(r, out, { loading: false })
  return true
}
