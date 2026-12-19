// Fixtures: how a source definition is tested without the network (SOURCES.md, "testing"). A fixture
// names a definition, what to run (a search, a list or a detail), the saved answers the site gave,
// and the rows expected out of them. The interpreter runs exactly as in the page, with its network
// replaced by the saved answers, in order; every request it makes is checked against the plugin's
// declared hosts first, as in the page. Used by scripts/plugin.mjs (validate, dry-run) and the tests.
// Pure: reading the saved files is handed in.
import { createSource } from './source-run.js'
import { checkRequest } from './plugin-net.js'
import { FIELDS } from './source-fields.js'

export const FIXTURE_FORMAT = 1
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const RUNS = ['search', 'list', 'detail']

/** A fixture file's JSON -> { fixture, errors } */
export function checkFixture (json) {
  const errors = []
  if (!isObj(json)) return { fixture: null, errors: ['a fixture must be a JSON object'] }
  for (const k of Object.keys(json)) if (!['mote-fixture', 'source', 'run', 'input', 'responses', 'expect', 'about'].includes(k)) errors.push(`unknown key "${k}"`)
  if (json['mote-fixture'] !== FIXTURE_FORMAT) errors.push(`"mote-fixture" must be ${FIXTURE_FORMAT}`)
  if (typeof json.source !== 'string') errors.push('"source" must name a definition by its id')
  if (!RUNS.includes(json.run)) errors.push(`"run" must be one of: ${RUNS.join(', ')}`)
  if (json.input != null && !isObj(json.input)) errors.push('"input" must be an object')
  if (json.run === 'list' && typeof json.input?.list !== 'string') errors.push('a list fixture needs "input": { "list": <id> }')
  if (json.run === 'detail' && !isObj(json.input?.fields)) errors.push('a detail fixture needs "input": { "fields": { ... } } (the row to complete)')
  if (!Array.isArray(json.responses) || json.responses.length > 20) errors.push('"responses" must list the saved answers, in the order they are asked for')
  else {
    for (const r of json.responses) {
      if (!isObj(r) || typeof r.file !== 'string' || !/^[\w.-]+(\/[\w.-]+)*$/.test(r.file) || r.file.split('/').includes('..')) errors.push('each response is { "file": <path under fixtures/>, "url"?, "status"?, "type"? }')
      else for (const k of Object.keys(r)) if (!['file', 'url', 'status', 'type'].includes(k)) errors.push(`unknown key "${k}" in a response`)
    }
  }
  if (!isObj(json.expect)) errors.push('"expect" must say what comes out (count, more, items)')
  else {
    for (const k of Object.keys(json.expect)) if (!['count', 'more', 'items', 'fields', 'error'].includes(k)) errors.push(`unknown key "expect.${k}"`)
    // what a run gives: a detail gives fields, a search or a list gives rows; an expectation the run cannot
    // meet would otherwise be skipped and pass
    const fits = json.run === 'detail' ? ['fields', 'error'] : ['count', 'more', 'items', 'error']
    for (const k of Object.keys(json.expect)) if (['count', 'more', 'items', 'fields'].includes(k) && !fits.includes(k)) errors.push(json.run === 'detail' ? `a detail fixture expects "fields", not "${k}"` : `a ${json.run} fixture expects rows (count, more, items), not "fields"`)
    for (const it of [...(json.expect.items || []), ...(json.expect.fields ? [json.expect.fields] : [])]) {
      if (!isObj(it)) { errors.push('expected rows are objects of standard fields'); continue }
      for (const f of Object.keys(it)) if (!FIELDS[f]) errors.push(`"${f}" in "expect" is not a standard field`)
    }
  }
  return errors.length ? { fixture: null, errors } : { fixture: json, errors }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Run a fixture. def: a checked definition; hosts: the plugin's; read(file) -> Uint8Array (a file
 * under the plugin's fixtures/). -> { ok, problems: [sentences], result, requests: [urls] }
 */
export async function runFixture (def, fixture, hosts, read, { now = () => Date.parse('2026-01-01T00:00:00Z') } = {}) {
  const problems = []
  const requests = []
  let n = 0
  const fetch = async req => {
    const checked = checkRequest(req, hosts) // the page's own host check, before any answer is served
    requests.push(checked.url)
    const r = fixture.responses[n++]
    if (!r) throw new Error(`the definition asked for a request the fixture has no answer for: ${checked.url}`)
    if (r.url != null && r.url !== checked.url) problems.push(`request ${n} went to ${checked.url}, the fixture expected ${r.url}`)
    const bytes = await read(r.file)
    return { status: r.status ?? 200, url: checked.url, type: r.type ?? '', truncated: bytes.length > checked.maxBytes, body: req.as === 'bytes' ? bytes : new TextDecoder().decode(bytes) }
  }
  const src = createSource(def, { hosts, fetch, now, sleep: async () => {} })
  let result = null
  let error = null
  try {
    if (fixture.run === 'search') result = await src.search({ page: 1, ...fixture.input })
    else if (fixture.run === 'list') result = await src.list(fixture.input.list, fixture.input)
    else result = { fields: await src.detail(fixture.input.fields) }
  } catch (err) { error = err.message || String(err) }
  const ex = fixture.expect
  if (ex.error != null) {
    if (!error) problems.push(`expected the error "${ex.error}", but it ran`)
    else if (!error.includes(ex.error)) problems.push(`expected the error "${ex.error}", got "${error}"`)
    return { ok: !problems.length, problems, result, requests, error }
  }
  if (error) { problems.push('it failed: ' + error); return { ok: false, problems, result, requests, error } }
  if (n < fixture.responses.length) problems.push(`the fixture has ${fixture.responses.length} answers, only ${n} were asked for`)
  if (result.items) {
    if (ex.count != null && result.items.length !== ex.count) problems.push(`expected ${ex.count} rows, got ${result.items.length}`)
    if (ex.more != null && result.more !== ex.more) problems.push(`expected more: ${ex.more}, got ${result.more}`)
    ;(ex.items || []).forEach((want, k) => {
      const got = result.items[k]
      if (!got) { problems.push(`row ${k + 1} is missing`); return }
      for (const [f, v] of Object.entries(want)) if (!same(got[f], v)) problems.push(`row ${k + 1} ${f}: expected ${JSON.stringify(v)}, got ${JSON.stringify(got[f])}`)
    })
  }
  if (ex.fields) {
    for (const [f, v] of Object.entries(ex.fields)) if (!same(result.fields?.[f], v)) problems.push(`${f}: expected ${JSON.stringify(v)}, got ${JSON.stringify(result.fields?.[f])}`)
  }
  return { ok: !problems.length, problems, result, requests, error }
}
