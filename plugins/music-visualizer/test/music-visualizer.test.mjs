import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readPluginDir } from '../../../test/pluginkit.js'
import { fromFiles } from '../../../js/plugin-package.js'
import { pacesOf } from '../../../js/visual-scene.js'
import { consentModel } from '../../../js/plugin-page.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('Music Visualizer', () => {
  it('is twelve pictures without code, and asks for nothing else', async () => {
    const { pkg, errors } = await fromFiles(readPluginDir(dir))
    expect(errors).toEqual([])
    expect(pkg.manifest).toMatchObject({ main: null, api: 9, permissions: ['visuals'], hosts: [] })
    const ids = ['rings', 'reeds', 'echo', 'lanterns', 'skyline', 'loom', 'flock', 'stage', 'abacus', 'comets', 'hall', 'harp']
    expect(pkg.visuals.map(v => [v.id, v.name])).toEqual(ids.map(id => [id, id]))
    // something in each follows the sound at once, on a window and on a phone
    for (const v of pkg.visuals) for (const [w, h] of [[1280, 488], [390, 700]]) expect([v.id, pacesOf(v, w, h).includes('at once')]).toEqual([v.id, true])
    const c = consentModel(pkg.manifest, { kind: 'zip' })
    expect(c.permissions.map(p => p.text)).toEqual(['Add pictures to the music player, drawn by Mote from shapes it describes. The pictures tell it nothing about what you play.'])
    expect(c.note).toBe('This plugin contains no code: it describes pictures that Mote draws itself. It contacts no site and learns nothing.')
  })
})
