import { describe, expect, it } from 'vitest'
import { LISTS, changed, problems } from '../scripts/driver-alone.mjs'

const NET = 'bridge/src/net/'
const [REGISTRY, MODS] = LISTS
const own = [NET + 'drivers/two/mod.rs', NET + 'drivers/two/tests.rs', ...LISTS]
const made = '+    "test-drivers" => super::drivers::two::slot().await,'
const cfg = '+#[cfg(any(test, feature = "test-drivers"))]'
const lines = { [REGISTRY]: [made], [MODS]: [cfg, '+pub mod two;'] }

describe('a pull request with a new driver', () => {
  it('may bring its directory, its own lines in the two lists, and anything outside the layer', () => {
    expect(problems([...own, 'bridge/src/testnet.rs', 'CLAUDE.md', 'AGENTS.md', 'bridge/AGENTS.md', 'bridge/GAPS.md'], lines, ['one'])).toEqual([])
    const real = { [REGISTRY]: [made.replace('test-drivers', 'driver-two')], [MODS]: ['+#[cfg(feature = "driver-two")]', '+pub mod two;'] }
    expect(problems(own, real, ['one'])).toEqual([])
  })
  it('may not touch the layer or another driver', () => {
    for (const bad of ['layer.rs', 'mod.rs', 'tests.rs', 'drivers/one/mod.rs']) expect(problems([...own, NET + bad], lines, ['one']), bad).toHaveLength(1)
  })
  it('counts as a driver of one file too', () => {
    expect(problems([NET + 'drivers/two.rs', ...LISTS], lines, ['one'])).toEqual([])
    expect(problems([NET + 'drivers/two.rs', NET + 'layer.rs'], {}, ['one'])).toHaveLength(1)
    expect(problems([NET + 'drivers/one.rs', NET + 'layer.rs'], {}, ['one'])).toEqual([])
  })
  it('may add no other line to the lists, none twice, and take none away', () => {
    for (const bad of ['+pub mod other;', '+pub mod two;', '+mod two;', '-pub mod one;', '+', '+use std::fs;', '+#[cfg(feature = "driver-one")]', '+#[cfg(any(test, feature = "test-drivers"))] pub mod x;']) {
      expect(problems(own, { ...lines, [MODS]: [...lines[MODS], bad] }, ['one']), bad).toHaveLength(1)
    }
    for (const bad of [made, made.replace('two', 'one'), made + ' more()', '-    "test-drivers" => example().await,']) {
      expect(problems(own, { ...lines, [REGISTRY]: [made, bad] }, ['one']), bad).toHaveLength(1)
    }
  })
  it('knows the lines of each of two new ones', () => {
    const paths = [...own, NET + 'drivers/three/mod.rs']
    const both = { [REGISTRY]: [made, made.replace('two', 'three')], [MODS]: [...lines[MODS], cfg, '+pub mod three;'] }
    expect(problems(paths, both, ['one'])).toEqual([])
  })
})

it('a pull request without a new driver may change the layer', () => {
  expect(problems([NET + 'layer.rs', NET + 'drivers/one/mod.rs', MODS], { [MODS]: ['-pub mod one;', '+mod one;'] }, ['one'])).toEqual([])
})

it('reads the changed lines out of a diff', () => {
  expect(changed('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,0 +2,2 @@ mod\n+one\n+two\n@@ -9 +11 @@\n-old\n+new\n')).toEqual(['+one', '+two', '-old', '+new'])
  expect(changed('')).toEqual([])
})
