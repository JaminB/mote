// Mote's own lint rules, each for a mistake that passed every test (test/lint-names.test.js holds the lines as they were).

// A renamed local that left its old name behind where a function of the module has it too: the code stays valid and
// compares the function itself.

/** The variable a name refers to when it is a function of the module itself (function f, or const f = () => …), else null. */
function moduleFunction (scope, name) {
  for (let s = scope; s; s = s.upper) {
    const v = s.set.get(name)
    if (!v) continue
    const d = v.defs[0]
    const fn = s.type === 'module' && d && (d.type === 'FunctionName' || (d.type === 'Variable' && d.parent.kind === 'const' && /FunctionExpression$/.test(d.node.init?.type)))
    return fn ? v : null
  }
  return null
}

// f === x, where f is a function of the module: f() was meant
const calledNotCompared = {
  meta: { type: 'problem', schema: [], messages: { compared: "'{{name}}' is a function: call it, or compare something else" } },
  create (context) {
    return {
      BinaryExpression (node) {
        for (const side of [node.left, node.right]) {
          if (side.type === 'Identifier' && moduleFunction(context.sourceCode.getScope(node), side.name)) context.report({ node: side, messageId: 'compared', data: { name: side.name } })
        }
      }
    }
  }
}

// A const, let or class of the module that is not ready at its first top-level await, used inside a function: what runs while the
// module still waits there (the first page drawn, an event) would read it too early. A function may stand anywhere.
const readyBeforeStart = {
  meta: { type: 'problem', schema: [], messages: { late: "'{{name}}' is used by a function that may run before the module gets here: make it a function, or put it above the start" } },
  create (context) {
    let start = null
    const begin = node => { if (!start && !inFunction(node)) start = node }
    const inFunction = node => { for (let p = node.parent; p; p = p.parent) if (/Function/.test(p.type)) return true; return false }
    return {
      AwaitExpression: begin,
      'ForOfStatement[await=true]': begin,
      'Program:exit' (program) {
        const scope = start && context.sourceCode.getScope(program).childScopes.find(s => s.type === 'module')
        for (const v of scope?.variables || []) {
          const d = v.defs[0]
          if (!d || !(d.type === 'ClassName' || (d.type === 'Variable' && d.parent.kind !== 'var')) || d.node.range[1] < start.range[0]) continue // ready before it waits
          if (v.references.some(r => r.from.variableScope !== scope)) context.report({ node: d.name, messageId: 'late', data: { name: v.name } })
        }
      }
    }
  }
}

export default { rules: { 'called-not-compared': calledNotCompared, 'ready-before-start': readyBeforeStart } }
