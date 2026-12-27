import { describe, it, expect } from 'vitest'
import { Linter } from 'eslint'
import config from '../eslint.config.js'

// The page's own lint settings on a few lines. Both mistakes below once passed lint and every test, and broke the page.
const says = code => new Linter({ configType: 'flat' }).verify(code, config, 'js/app.js').map(m => m.ruleId).filter(id => id !== 'no-unused-vars')

describe('lint', () => {
  it('a local read above its own line, where a function of the module has its name', () => {
    expect(says("const here = () => ({ tab: '' })\nsetInterval(() => {\n  const r = here()\n  const here = r.tab === 'nearby'\n  if (here) r.tab = ''\n}, 500)")).toEqual(['no-use-before-define'])
  })
  it('a function compared instead of called', () => {
    const was = "const here = () => ''\nfunction show () {\n  const from = here()\n  const kept = show.shown === here ? 1 : 2\n  show.shown = here\n  return [from, kept]\n}\nshow()"
    expect(says(was)).toEqual(['names/called-not-compared'])
    expect(says(was.replace('=== here', '=== from').replace('shown = here', 'shown = from'))).toEqual([])
    expect(says('function f () {}\nif (f !== globalThis.f) f()')).toEqual(['names/called-not-compared'])
  })
  it('not a local or a parameter, nor a function used further up than it stands', () => {
    expect(says('const f = () => 1\nexport const g = f => f === 2\nexport const k = () => later() + f()\nfunction later () { const f = 3; return f === 3 }')).toEqual([])
  })
  it('a const, let or class below the start, used by a function that may run before it', () => {
    const was = "await draw()\nconst list = () => []\nfunction draw () { return list() }"
    expect(says(was)).toEqual(['names/ready-before-start'])
    expect(says(was.replace('const list = () => []', 'function list () { return [] }'))).toEqual([])
    expect(says("const list = () => []\nawait draw()\nfunction draw () { return list() }")).toEqual([])
    expect(says('await 0\nlet n = 0\nclass A {}\nexport function f () { n++; return new A() }')).toEqual(['names/ready-before-start', 'names/ready-before-start'])
  })
  it('the wait may be a loop, or the value of the const itself', () => {
    expect(says('for await (const x of []) console.log(x)\nconst a = 1\nexport function f () { return a }')).toEqual(['names/ready-before-start'])
    expect(says('const a = await 0\nexport function f () { return a }')).toEqual(['names/ready-before-start'])
    expect(says('const a = await 0\nconsole.log(a)')).toEqual([])
    expect(says('let a = null\na = await 0\nexport function f () { return a }')).toEqual([])
  })
  it('not one used only where the module itself runs, nor in a module that never waits', () => {
    expect(says('await 0\nconst a = 1\nconsole.log(a)')).toEqual([])
    expect(says('export async function g () { await 0; return a }\nconst a = 1')).toEqual([])
  })
})
