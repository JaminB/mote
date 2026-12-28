import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readPluginDir } from '../../../test/pluginkit.js'
import { fromFiles } from '../../../js/plugin-package.js'
import { consentModel } from '../../../js/plugin-page.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('Rings and Lanterns', () => {
  it('is two pictures without code, and asks for nothing else', async () => {
    const { pkg, errors } = await fromFiles(readPluginDir(dir))
    expect(errors).toEqual([])
    expect(pkg.manifest).toMatchObject({ main: null, api: 8, permissions: ['visuals'], hosts: [] })
    expect(pkg.visuals.map(v => [v.id, v.layers.length])).toEqual([['rings', 5], ['lanterns', 5]])
    const c = consentModel(pkg.manifest, { kind: 'zip' })
    expect(c.permissions.map(p => p.text)).toEqual(['Add pictures to the music player, drawn by Mote from shapes it describes. The pictures tell it nothing about what you play.'])
    expect(c.note).toBe('This plugin contains no code: it describes pictures that Mote draws itself. It contacts no site and learns nothing.')
  })
})
