// A lint rule for a renamed local that left its old name behind where a function of the module has it too: the code
// stays valid and compares the function itself (test/lint-names.test.js holds the line as it was).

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

export default { rules: { 'called-not-compared': calledNotCompared } }
