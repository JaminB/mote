import { describe, it, expect } from 'vitest'
import { plainFileIn } from '../js/plugin-paths.js'

// Security review #7: the author tooling followed symbolic links out of a plugin directory.
const fakeFs = tree => ({
  sep: '/',
  lstat: async p => {
    const k = tree[p]
    if (!k) throw new Error('ENOENT')
    return { isSymbolicLink: () => k === 'link', isDirectory: () => k === 'dir', isFile: () => k === 'file' }
  },
  realpath: async p => tree['real:' + p] || p
})
describe('plugin-paths: what the author tooling may read', () => {
  const tree = { '/r/p': 'dir', '/r/p/a.json': 'file', '/r/p/sub': 'dir', '/r/p/sub/b.txt': 'file', '/r/p/link.txt': 'link', '/r/p/ldir': 'link', '/r/p/ldir/x': 'file', '/r/p/fifo': 'other', '/r/p/odd': 'file', 'real:/r/p/odd': '/etc/passwd' }
  const fs = fakeFs(tree)
  it('reads regular files inside the directory', async () => {
    expect(await plainFileIn('/r/p', '/r/p/a.json', fs)).toBe(null)
    expect(await plainFileIn('/r/p/', '/r/p/sub/b.txt', fs)).toBe(null)
  })
  it('refuses links, links on the way, other kinds, paths outside and missing files', async () => {
    expect(await plainFileIn('/r/p', '/r/p/link.txt', fs)).toMatch('symbolic link')
    expect(await plainFileIn('/r/p', '/r/p/ldir/x', fs)).toMatch('symbolic link')
    expect(await plainFileIn('/r/p', '/r/p/fifo', fs)).toMatch('not a regular file')
    expect(await plainFileIn('/r/p', '/r/p/a.json/x', fs)).toMatch('not a directory')
    expect(await plainFileIn('/r/p', '/r/other/a.json', fs)).toMatch('outside')
    expect(await plainFileIn('/r/p', '/r/p/../q', fs)).toMatch('outside')
    expect(await plainFileIn('/r/p', '/r/p', fs)).toMatch('not a file')
    expect(await plainFileIn('/r/p', '/r/p/none', fs)).toMatch('does not exist')
    expect(await plainFileIn('/r/p', '/r/p/odd', fs)).toMatch('outside') // a hard-to-see redirection
    expect(await plainFileIn('/r/p', '/r/p/a.json', { ...fs, realpath: async () => { throw new Error('x') } })).toMatch('does not exist')
  })
})
