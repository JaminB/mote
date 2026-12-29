import { describe, expect, it } from 'vitest'
import { parse, problems } from '../scripts/driver-alone.mjs'

const NET = 'bridge/src/net/'
const c = (path, added = 1, removed = 0) => ({ path, added, removed })
const own = [c(NET + 'drivers/two/mod.rs', 300), c(NET + 'drivers/two/tests.rs', 200)]

describe('a pull request with a new driver', () => {
  it('may bring its directory, its lines in the two lists, and anything outside the layer', () => {
    const all = [...own, c(NET + 'registry.rs'), c(NET + 'drivers/mod.rs', 2), c('bridge/src/testnet.rs', 90, 4), c('CLAUDE.md', 2, 2)]
    expect(problems(all, ['one'])).toEqual([])
  })
  it('may not touch the layer, another driver, or more of the lists', () => {
    for (const bad of [
      c(NET + 'layer.rs'), c(NET + 'tests.rs'), c(NET + 'drivers/one/mod.rs'), c(NET + 'registry.rs', 2),
      c(NET + 'registry.rs', 1, 1), c(NET + 'drivers/mod.rs', 3), c(NET + 'registry.rs', NaN, NaN)
    ]) expect(problems([...own, bad], ['one']), bad.path).toHaveLength(1)
  })
  it('counts the lines of each of two new ones', () => {
    const two = [...own, c(NET + 'drivers/three/mod.rs')]
    expect(problems([...two, c(NET + 'registry.rs', 2)], ['one'])).toEqual([])
    expect(problems([...two, c(NET + 'registry.rs', 3)], ['one'])).toHaveLength(1)
  })
})

it('a pull request without a new driver may change the layer', () => {
  expect(problems([c(NET + 'layer.rs', 50, 20), c(NET + 'drivers/one/mod.rs', 3, 3), c(NET + 'drivers/mod.rs', 1, 1)], ['one'])).toEqual([])
})

it('reads what git says', () => {
  expect(parse('3\t0\tbridge/src/net/registry.rs\0-\t-\ta b.png\0')).toEqual([
    { path: 'bridge/src/net/registry.rs', added: 3, removed: 0 }, { path: 'a b.png', added: NaN, removed: NaN }
  ])
  expect(parse('')).toEqual([])
})
