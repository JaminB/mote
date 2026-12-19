// Author tooling reads plugin files from disk (scripts/plugin.mjs, here and in the plugin repository's
// CI on pull requests). A pull request can add a symbolic link (`notes.txt -> ../../.git/config`), and
// following it would pack, or echo in a failure line, a file from outside the plugin. So a file is read
// only when it lies inside the directory it belongs to and no part of its path, from that directory down,
// is a link or anything but a directory or (the last part) a regular file. The file system is handed in
// (node's lstat and realpath), so the decision is tested without one. Pure.

/**
 * root, path: absolute paths. fs: { lstat(p) -> { isSymbolicLink(), isDirectory(), isFile() },
 * realpath(p) -> p, sep }. -> null when the file may be read, else the reason.
 */
export async function plainFileIn (root, path, fs) { return plainIn(root, path, fs, 'file') }

/** The same for a directory (one about to be listed): inside root, reached through no link. */
export async function plainDirIn (root, path, fs) { return plainIn(root, path, fs, 'dir') }

async function plainIn (root, path, fs, want) {
  const sep = fs.sep || '/'
  const norm = p => p.endsWith(sep) ? p.slice(0, -1) : p
  const base = norm(root)
  if (path !== base && !path.startsWith(base + sep)) return 'it is outside the plugin directory'
  // the root itself first: a root that is a link would carry every check below somewhere else
  let rootSt
  try { rootSt = await fs.lstat(base) } catch { return 'it does not exist' }
  if (rootSt.isSymbolicLink()) return 'it is (or is inside) a symbolic link'
  if (!rootSt.isDirectory()) return 'a part of its path is not a directory'
  const parts = path.slice(base.length + 1).split(sep).filter(Boolean)
  if (!parts.length) return want === 'dir' ? null : 'it is not a file'
  let at = base
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '..' || parts[i] === '.') return 'it is outside the plugin directory'
    at += sep + parts[i]
    let st
    try { st = await fs.lstat(at) } catch { return 'it does not exist' }
    if (st.isSymbolicLink()) return 'it is (or is inside) a symbolic link'
    const last = i === parts.length - 1
    if (last && want === 'dir') { if (!st.isDirectory()) return 'it is not a directory' } else if (last ? !st.isFile() : !st.isDirectory()) return last ? 'it is not a regular file' : 'a part of its path is not a directory'
  }
  let real
  try { real = norm(await fs.realpath(path)); const realRoot = norm(await fs.realpath(base)); if (!real.startsWith(realRoot + sep)) return 'it is outside the plugin directory' } catch { return 'it does not exist' }
  return null
}
