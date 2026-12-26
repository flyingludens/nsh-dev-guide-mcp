import { ts, jsxTagName, findJsxAttr, jsxAttrs, executionContext, isFunctionLike } from '../../static/ts-parse.mjs'
import { isTestFile } from '../../static/project-graph.mjs'
import { resolvePropsFields } from '../../static/ts-types-lite.mjs'

export const jsxListsPropsRules = {
  'code/stable-domain-keys': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const elements = collectJsx(u.parsed.sf)
      for (const el of elements) {
        const tag = jsxTagName(el)
        if (tag === 'Each' && !u.shadowedGlobals?.has('Each')) {
          const keyAttr = findJsxAttr(el, 'key')
          if (keyAttr && keyAttr.initializer) {
            // key="index" 是 .d.ts 合法字符串字面量模式（原地字符串流），只对非字符串流场景给 info 提示（静态难证类型，跳过字符串字面量本身）
            if (ts.isJsxExpression(keyAttr.initializer)) {
              const expr = keyAttr.initializer.expression
              const bad = keyReturnsIndexOrRandom(expr)
              if (bad) {
                findings.push({
                  ruleId: 'code/stable-domain-keys',
                  message: `<Each> 的 key ${bad.reason}（${expr.getText(u.parsed.sf)}）。可插入或重排的数据必须用稳定领域 id 作 key。`,
                  location: u.loc(keyAttr),
                  evidence: { kind: bad.kind, expr: expr.getText(u.parsed.sf) },
                  fix: { suggestion: 'key={(item) => item.id}（注意 key 回调的 item 是普通值；children 回调里的 item 才是函数，要写 item().id）' },
                })
              }
            }
          }
        }
        if (tag === 'List' && !u.shadowedGlobals?.has('List')) {
          const kAttr = findJsxAttr(el, 'keyExtractor')
          if (kAttr && kAttr.initializer && ts.isJsxExpression(kAttr.initializer) && kAttr.initializer.expression) {
            const bad = keyReturnsIndexOrRandom(kAttr.initializer.expression)
            if (bad && bad.kind !== 'index-callback-default-only') {
              findings.push({
                ruleId: 'code/stable-domain-keys',
                message: `<List> 的 keyExtractor ${bad.reason}，列表复用与选择会串行。请按领域 id 提取。`,
                location: u.loc(kAttr),
                evidence: { expr: kAttr.initializer.expression.getText(u.parsed.sf) },
              })
            }
          } else if (!kAttr && u.listItemHasNoKeyHint?.get(el)) {
            findings.push({
              ruleId: 'code/stable-domain-keys',
              message: `<List> 未传 keyExtractor 且数据元素缺少 id/key 属性，引擎会回退用 index 作 key。请补 keyExtractor 或给数据项稳定 id。`,
              location: u.loc(el),
              evidence: { hint: 'ListProps 回退顺序为 keyExtractor → item.key → item.id → index' },
            })
          }
        }
      }
    }
    return findings
  },

  'code/list-row-no-local-signal-or-snapshot': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const lists = collectJsx(u.parsed.sf).filter((el) => {
        const tag = jsxTagName(el)
        return (tag === 'List' || tag === 'Each') && !u.shadowedGlobals?.has(tag)
      })
      for (const listEl of lists) {
        // 行函数是 List/Each 的直接 children 表达式函数
        const childFns = []
        for (const ch of listEl.children || []) {
          if (ts.isJsxExpression(ch) && ch.expression && isFunctionLike(ch.expression)) childFns.push(ch.expression)
        }
        for (const fn of childFns) {
          const rowParam = fn.parameters[0] && ts.isIdentifier(fn.parameters[0].name) ? fn.parameters[0].name.text : null
          const body = fn.body
          if (!rowParam || !body) continue

          // 1) 行函数体内顶层直接 signal( ... )（不在 JSX 内部事件闭包里）
          for (const stmt of ts.isBlock(body) ? body.statements : [body]) {
            for (const call of collectCallNames(stmt, 'signal')) {
              findings.push({
                ruleId: 'code/list-row-no-local-signal-or-snapshot',
                message: `在 <${jsxTagName(listEl)}> 行函数内创建了 signal。单元格会复用给其他行，本地 signal 会跟着旧行残留；请把条目状态放到以 id 为键的数据中。`,
                location: u.loc(call),
                evidence: { listTag: jsxTagName(listEl), rowParam },
              })
            }
          }

          // 2) 行函数开头把 item() / item().field 拷成局部快照再用于 JSX
          if (ts.isBlock(body)) {
            for (const stmt of body.statements) {
              if (!ts.isVariableStatement(stmt)) continue
              for (const decl of stmt.declarationList.declarations) {
                if (!decl.initializer) continue
                const initText = decl.initializer.getText(u.parsed.sf)
                if (ts.isObjectBindingPattern(decl.name) && initText.startsWith(`${rowParam}(`)) {
                  findings.push({
                    ruleId: 'code/list-row-no-local-signal-or-snapshot',
                    message: `行函数开头从 \`${initText}\` 解构了字段快照，渲染时会停留在单元格最初绑定的数据上。请在 JSX 绑定里直接读 ${rowParam}().字段。`,
                    location: u.loc(decl),
                    evidence: { rowParam, initializer: initText },
                  })
                  continue
                }
                if (!ts.isIdentifier(decl.name)) continue
                const isSnapshot = initText.startsWith(`${rowParam}(`)
                if (!isSnapshot) continue
                // 用于 JSX 中（非事件回调专属）
                if (identifierUsedInJsx(body, decl.name.text)) {
                  findings.push({
                    ruleId: 'code/list-row-no-local-signal-or-snapshot',
                    message: `行函数开头把条目复制成了快照 \`const ${decl.name.text} = ${initText}\`，随后用于渲染。单元格复用后这个快照还停在第一行数据上；请在绑定处直接写 \`{${rowParam}().字段}\`。`,
                    location: u.loc(decl),
                    evidence: { rowParam, initializer: initText },
                    fix: { suggestion: `删除中间快照常量，把 JSX 中用到 ${decl.name.text} 的位置直接写成 ${rowParam}() 的响应式读取（或放在事件/回调闭包内读取最新值）。` },
                  })
                }
              }
            }
          }

          // 3) JSX 里把行参数当普通对象写 {post.title}（实际 post 是 () => item，必须写 post().title）
          if (rowParam) {
            for (const pa of collectNodes(body, (n) => ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === rowParam)) {
              // 必须位于 JSX 表达式内，且不在函数调用参数直接传引用回调（如 handler.bind(null, item)? item 本身是函数不会写 .title）
              if (!hasJsxExpressionAncestor(pa, fn)) continue
              findings.push({
                ruleId: 'code/list-row-no-local-signal-or-snapshot',
                severity: 'error',
                message: `<${jsxTagName(listEl)}> 的行参数 \`${rowParam}\` 是访问器函数，渲染处应写 \`${rowParam}().${pa.name.text}\` 而不是 \`${rowParam}.${pa.name.text}\`（后者得到 undefined）。`,
                location: u.loc(pa),
                evidence: { wrote: pa.getText(u.parsed.sf), shouldWrite: `${rowParam}().${pa.name.text}` },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'code/list-estimated-size-and-immutable': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of collectJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'List' || u.shadowedGlobals?.has('List')) continue
        if (!findJsxAttr(el, 'estimatedItemSize')) {
          findings.push({
            ruleId: 'code/list-estimated-size-and-immutable',
            message: '<List> 没有显式提供接近典型行高的 estimatedItemSize（缺省回退为 50pt）。若实际行高与 50pt 相差较大，首屏占位估算与滚动定位会不准。',
            location: u.loc(el.openingElement || el),
            evidence: { defaultValue: 50 },
            fix: { suggestion: '给 <List estimatedItemSize={实际行高pt} ...> 传入典型行高。' },
          })
        }
      }
    }
    return findings
  },

  'code/render-prop-functions-pure': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const renderAttrs = []
      for (const el of collectJsx(u.parsed.sf)) {
        for (const a of jsxAttrs(el)) {
          const name = a.name.getText()
          if (name.startsWith('render') && name.length > 6 && a.initializer && ts.isJsxExpression(a.initializer)) {
            const fn = a.initializer.expression
            if (fn && isFunctionLike(fn)) renderAttrs.push({ fn, kind: name })
          }
        }
      }
      for (const { fn, kind } of renderAttrs) {
        // 检查同步语句中的副作用调用（不深入内部 onPress/onChange 等事件函数闭包）
        const sideEffects = []
        walkSyncNoNestedFns(fn.body, (n) => {
          if (!ts.isCallExpression(n)) return
          if (ts.isIdentifier(n.expression) && n.expression.text === 'fetch') sideEffects.push({ node: n, what: 'fetch 网络请求' })
          if (ts.isPropertyAccessExpression(n.expression)) {
            const m = n.expression.name.text
            if (m === 'set' || m === 'update') {
              const targetText = n.expression.expression.getText(u.parsed.sf)
              // 局部临时变量写值难静态区分，只报告可疑 store signal .set（带大写 store 引用或信号名）
              sideEffects.push({ node: n, what: `同步调用 .${m} 修改状态（${targetText.slice(0, 40)}）`, soft: true })
            }
          }
        })
        // 只硬报 fetch 等明确网络副作用，.set 可能是写刚创建的局部 signal —— 仅对 fetch 发 error，其他不报避免误伤
        for (const se of sideEffects) {
          if (se.soft) continue
          findings.push({
            ruleId: 'code/render-prop-functions-pure',
            severity: 'error',
            message: `渲染函数 \`${kind}\` 的同步执行路径里直接发起了 \`fetch\`。指南要求渲染函数无副作用（渲染器按需调用它单元格/部件时会意外触发请求）。请移到事件处理或 resource。`,
            location: u.loc(se.node),
            evidence: { prop: kind },
          })
        }
      }
    }
    return findings
  },


  'design/a11y-semantic-base-not-raw-view': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of collectJsx(u.parsed.sf)) {
        const tag = jsxTagName(el)
        if (tag !== 'View' || u.shadowedGlobals?.has('View')) continue
        if (!findJsxAttr(el, 'onPress')) continue
        const roleAttr = findJsxAttr(el, 'role')
        if (!roleAttr) {
          // 裸 <View onPress> 不写 role：实测不会进入无障碍树（读屏完全不可见）
          findings.push({
            ruleId: 'design/a11y-semantic-base-not-raw-view',
            message: '用带 onPress 的裸 `<View>` 手搭交互控件且没有设置 `role`。无障碍树不会收录它，读屏用户无法感知这是可操作控件；请改用 ui 的 Button 或 nsh/base 语义组件（至少补 role 与 accessibilityLabel）。',
            location: u.loc(el.openingElement || el),
            evidence: { roleMissing: true, tag },
            fix: { suggestion: '优先封装 ui 组件（内部用 nsh/base 的 Button）。若确为自定义容器，必须提供 role、accessibilityLabel、键盘激活与 focus-visible 样式。' },
          })
        }
      }
    }
    return findings
  },
}

function collectJsx(sf) {
  const out = []
  const visit = (n) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

function collectNodes(node, pred) {
  const out = []
  const visit = (n) => {
    if (pred(n)) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(node)
  return out
}

function collectCallNames(node, callName) {
  // 只查语句直接执行层（不深入 JSX 属性里的箭头函数等内部闭包）
  return collectNodes(node, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === callName && !insideNestedFnFromStatement(n, node))
}

function insideNestedFnFromStatement(node, stmtRoot) {
  let cur = node.parent
  while (cur && cur !== stmtRoot) {
    if (isFunctionLike(cur)) return true
    cur = cur.parent
  }
  return false
}

function identifierUsedInJsx(body, name) {
  return collectNodes(body, (n) => ts.isJsxExpression(n) && n.expression).some((jsxExpr) =>
    collectNodes(jsxExpr.expression, (id) => ts.isIdentifier(id) && id.text === name).length > 0,
  )
}

function hasJsxExpressionAncestor(node, stopFn) {
  let cur = node.parent
  while (cur && cur !== stopFn) {
    if (ts.isJsxExpression(cur)) return true
    if (isFunctionLike(cur)) return false
    cur = cur.parent
  }
  return false
}

function keyReturnsIndexOrRandom(expr) {
  if (!expr) return null
  // 箭头函数：(p, i) => i 或 (p, i) => String(i)
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    const params = expr.parameters
    if (params.length >= 2) {
      const p2 = params[1].name
      if (ts.isIdentifier(p2)) {
        const bodyText = expr.body.getText()
        const body = expr.body
        if (ts.isIdentifier(body) && body.text === p2.text) return { kind: 'index-callback', reason: '直接返回了索引参数作为 key' }
        if (ts.isCallExpression(body) && ts.isIdentifier(body.expression) && body.expression.text === 'String') {
          if (body.arguments[0]?.getText() === p2.text) return { kind: 'index-callback', reason: '把索引参数 String(i) 后作为 key' }
        }
        void bodyText
      }
    }
  }
  // 全表达式含 Math.random / randomUUID / Date.now
  const rand = collectNodes(expr, (n) => ts.isCallExpression(n) && (n.expression.getText().includes('Math.random') || n.expression.getText().includes('randomUUID') || n.expression.getText().includes('Date.now')))
  if (rand.length) return { kind: 'random-key', reason: '在渲染时生成了随机/时间戳 key（每次渲染 key 都变）' }
  return null
}

function walkSyncNoNestedFns(node, visit) {
  if (!node) return
  const walk = (n) => {
    if (isFunctionLike(n)) return
    visit(n)
    ts.forEachChild(n, walk)
  }
  walk(node)
}
