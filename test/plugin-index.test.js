import { test, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { NOT_LISTED_YET, indexProblems } from '../scripts/plugin-index.mjs'

test('a plugin is listed, or named with the reason why it is not yet, never both and never neither', () => {
  const listed = new Set(['plugins/a'])
  expect(indexProblems(['a'], listed)).toEqual({ problems: [], notes: [] })
  expect(indexProblems(['a', 'b'], listed).problems).toEqual(['plugins/b is not listed'])
  expect(indexProblems(['a', 'b'], listed, { b: 'it waits' }, { b: 11 }, 10)).toEqual({ problems: [], notes: ['not listed yet: plugins/b, it waits'] })
  expect(indexProblems(['a'], listed, { a: 'it waits' }).problems[0]).toMatch('listed and also named as not listed yet')
  for (const [needs, level] of [[{ b: 11 }, 11], [{ b: 11 }, 12], [{}, 9]]) expect(indexProblems(['b'], listed, { b: 'it waits' }, needs, level).problems[0]).toMatch('has to be listed now')
  expect(indexProblems(['a'], listed, { gone: 'it waits' }).problems[0]).toMatch('is not there')
  expect(indexProblems(['constructor'], new Set()).problems).toHaveLength(1)
})

test('those named are there, with a reason, and not in the index', () => {
  const index = JSON.parse(readFileSync('mote-plugins.json', 'utf8')).plugins.map(p => p.path)
  for (const [d, why] of Object.entries(NOT_LISTED_YET)) {
    expect(existsSync(`plugins/${d}/plugin.json`), d).toBe(true); expect(why.length, d).toBeGreaterThan(20); expect(index).not.toContain('plugins/' + d)
  }
})
