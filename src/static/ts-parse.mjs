import ts from 'typescript'

export { ts }

export function parseSource(fileName, text) {
  const isTsx = /\.(tsx|jsx)$/i.test(fileName) || (!/\.(ts|js|mts|mjs|cts|cjs)$/.test(fileName) && /<[A-Za-z]/.test(text))
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2023, true, isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lineStarts = ts.getLineStarts(sf)
  return {
    fileName,
    text,
    sf,
    tsx: isTsx,
    lineCol(pos) {
      // 二分找当前行号，比每行遍历快且 1-based
      let lo = 0
      let hi = lineStarts.length - 1
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (lineStarts[mid] <= pos) lo = mid
        else hi = mid - 1
      }
      return { line: lo + 1, column: pos - lineStarts[lo] + 1 }
    },
    nodeLoc(node) {
      const start = node.getStart(sf)
      const lc = this.lineCol(start)
      const endLc = this.lineCol(node.getEnd())
      return { line: lc.line, column: lc.column, endLine: endLc.line, endColumn: endLc.column }
    },
  }
}

export function isFunctionLike(n) {
  return ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)
}

export function isJsxNode(n) {
  return ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)
}

export function jsxTagName(n) {
  if (ts.isJsxElement(n)) return n.openingElement.tagName.getText()
  if (ts.isJsxSelfClosingElement(n)) return n.tagName.getText()
  return null
}

export function jsxAttrs(n) {
  const attrs = ts.isJsxElement(n) ? n.openingElement.attributes : ts.isJsxSelfClosingElement(n) ? n.attributes : null
  if (!attrs) return []
  return attrs.properties.filter(ts.isJsxAttribute)
}

export function findJsxAttr(n, name) {
  return jsxAttrs(n).find((a) => a.name.getText() === name) || null
}

/** 收集表达式内所有字符串片段（含三元两分支、模板串静态段、数组元素、classList 对象键）。 */
export function stringFragmentsIn(node) {
  const out = []
  if (!node) return out
  const visit = (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      out.push({ text: n.text, node: n })
      return
    }
    if (ts.isTemplateExpression(n)) {
      if (n.head.text) out.push({ text: n.head.text, node: n.head })
      for (const span of n.templateSpans) {
        if (span.literal.text) out.push({ text: span.literal.text, node: span.literal })
        visit(span.expression)
      }
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return out
}

export function attrStringFragments(attr) {
  if (!attr || !attr.initializer) return []
  const init = attr.initializer
  if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) return [{ text: init.text, node: init }]
  if (ts.isJsxExpression(init)) return stringFragmentsIn(init.expression)
  return []
}

export function hasDynamicAttrValue(attr) {
  if (!attr || !attr.initializer || !ts.isJsxExpression(attr.initializer)) return false
  const expr = attr.initializer.expression
  if (!expr) return false
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return false
  // class={baseClass} 引用局部 const 字符串不算动态拼接未知值（调用方自己决定解析策略）
  return true
}

export function containsJsx(node) {
  let found = false
  const visit = (n) => {
    if (found) return
    if (isJsxNode(n)) { found = true; return }
    if (isFunctionLike(n) && n !== node) return // 不深入内部回调判断外层函数返回
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

export function functionReturnsJsx(fn) {
  const body = fn.body
  if (!body) return false
  if (ts.isArrowFunction(fn) && !ts.isBlock(body)) return containsJsx(body)
  let found = false
  const visit = (n) => {
    if (found || isFunctionLike(n)) return
    if (ts.isReturnStatement(n) && n.expression && containsJsx(n.expression)) { found = true; return }
    ts.forEachChild(n, visit)
  }
  visit(body)
  return found
}

export function functionName(fn) {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text
  // const Foo = () => ... / const Foo = function() {}
  if (ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text
  if (ts.isPropertyAssignment(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text
  return null
}

export function propsParamName(fn) {
  const p = fn.parameters?.[0]
  if (p && ts.isIdentifier(p.name)) return p.name.text
  return null
}

/** 向上找最近的命名组件函数（PascalCase 或返回 JSX 的顶层命名函数），用于判断 props 参数归属。 */
export function enclosingComponentFn(node) {
  let cur = node.parent
  while (cur) {
    if (isFunctionLike(cur)) {
      const name = functionName(cur)
      const pName = propsParamName(cur)
      if ((name && /^[A-Z]/.test(name)) || (pName && functionReturnsJsx(cur))) return cur
    }
    cur = cur.parent
  }
  return null
}

/** 判断节点所处执行时机：module（顶层）/ once（组件体）/ event（on* 事件回调或定时器回调）/ row（map/List/Each 行函数）/ binding（会重跑的其他函数绑定）。 */
export function executionContext(node) {
  let cur = node.parent
  while (cur) {
    if (isFunctionLike(cur)) {
      const p = cur.parent
      // onXxx JSX 属性回调
      if (p && ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent)) {
        const attrName = p.parent.name.getText()
        if (attrName.startsWith('on')) return { kind: 'event', fn: cur, attrName }
        // 非 on* 的 JSX 属性函数（如 render* / 自定义 slot 函数）视作可能重跑的渲染函数
        if (attrName.startsWith('render')) return { kind: 'row', fn: cur, attrName }
        return { kind: 'binding', fn: cur, attrName }
      }
      // .map(fn) 或数组高阶方法回调
      if (p && ts.isCallExpression(p) && p.arguments.includes(cur)) {
        const callee = p.expression
        if (ts.isPropertyAccessExpression(callee)) {
          const m = callee.name.text
          if (['map', 'filter', 'flatMap', 'forEach'].includes(m)) return { kind: 'row', fn: cur, method: m }
        }
        // setTimeout / setInterval 回调
        if (ts.isIdentifier(callee) && ['setTimeout', 'setInterval', 'setImmediate'].includes(callee.text)) return { kind: 'event', fn: cur, timer: callee.text }
        // effect / computed / resource 等函数回调（会按依赖重跑或由引擎调度）
        const callName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
        if (['effect', 'computed', 'resource'].includes(callName)) return { kind: 'binding', fn: cur, callee: callName }
      }
      // <List>{(item) => ...}</List> 或 <Each> 子函数
      if (p && ts.isJsxExpression(p) && p.parent && ts.isJsxElement(p.parent)) {
        const tag = jsxTagName(p.parent)
        if (tag === 'List' || tag === 'Each') return { kind: 'row', fn: cur, listTag: tag }
      }
      const name = functionName(cur)
      if (name && /^[A-Z]/.test(name)) return { kind: 'once', fn: cur, componentName: name }
      if (functionReturnsJsx(cur) && cur.parameters.length === 1 && propsParamName(cur)) return { kind: 'once', fn: cur }
      return { kind: 'binding', fn: cur }
    }
    cur = cur.parent
  }
  return { kind: 'module', fn: null }
}

/** 收集文件/作用域内 `const x = "字符串"` 简单常量映射，用于解析 class={buttonClass} 这类命名常量。 */
export function collectLocalStringConsts(sf) {
  const map = new Map()
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const v = evalStaticString(n.initializer, map, 0)
      if (v !== null) map.set(n.name.text, v)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return map
}

export function evalStaticString(node, constMap = new Map(), depth = 0) {
  if (!node || depth > 6) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isIdentifier(node)) return constMap.has(node.text) ? constMap.get(node.text) : null
  if (ts.isParenthesizedExpression(node)) return evalStaticString(node.expression, constMap, depth + 1)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = evalStaticString(node.left, constMap, depth + 1)
    const r = evalStaticString(node.right, constMap, depth + 1)
    return l !== null && r !== null ? l + r : null
  }
  if (ts.isTemplateExpression(node)) {
    let s = node.head.text
    for (const span of node.templateSpans) {
      const v = evalStaticString(span.expression, constMap, depth + 1)
      if (v === null) return null
      s += v + span.literal.text
    }
    return s
  }
  return null
}

/** 从 JSX class 属性拿所有可静态解析的类字符串（合并局部 const 字符串变量与拼接结果）。 */
export function classStringsOfElement(el, constMap = new Map()) {
  const attr = findJsxAttr(el, 'class') || findJsxAttr(el, 'className')
  if (!attr || !attr.initializer) return []
  const init = attr.initializer
  if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) return [{ text: init.text, node: init }]
  if (ts.isJsxExpression(init) && init.expression) {
    const direct = evalStaticString(init.expression, constMap)
    if (direct !== null) return [{ text: direct, node: init.expression }]
    return stringFragmentsIn(init.expression)
  }
  return []
}

/** 在函数体内收集同步执行语句中的节点（不进入内部嵌套函数体），排除 if/条件分支内的可选节点（由 includeConditionals 控制）。 */
export function walkSyncBody(fn, visit, { includeConditionals = true } = {}) {
  const rootBody = fn.body
  if (!rootBody) return
  const walk = (n, inConditional) => {
    if (isFunctionLike(n)) return // 嵌套函数有自己的执行时机
    if (!includeConditionals && (ts.isIfStatement(n) || ts.isConditionalExpression(n) || ts.isSwitchStatement(n))) return
    visit(n)
    ts.forEachChild(n, (c) => walk(c, inConditional))
  }
  walk(rootBody, false)
}

export function isInsideNode(node, ancestor) {
  let cur = node.parent
  while (cur) {
    if (cur === ancestor) return true
    cur = cur.parent
  }
  return false
}
