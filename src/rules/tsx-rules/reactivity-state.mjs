import {
  ts, isFunctionLike, functionName, functionReturnsJsx, propsParamName, enclosingComponentFn,
  walkSyncBody, executionContext, isInsideNode,
} from '../../static/ts-parse.mjs'
import { isTestFile } from '../../static/project-graph.mjs'

/** 收集组件内 `const x = signal(...)` 声明的 signal 变量名。 */
function collectSignalVars(scopeFnOrSf) {
  const names = new Set()
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isCallExpression(n.initializer) && ts.isIdentifier(n.initializer.expression) && n.initializer.expression.text === 'signal') {
      names.add(n.name.text)
    }
    // 当 scopeFnOrSf 是单个函数时不深入其他嵌套函数体；传 SourceFile 时遍历全文件
    if (isFunctionLike(n) && n !== scopeFnOrSf && isFunctionLike(scopeFnOrSf)) return
    ts.forEachChild(n, visit)
  }
  visit(scopeFnOrSf)
  return names
}

export const reactivityStateRules = {
  'code/no-body-destructure-props': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const nodes = collectNodes(u.parsed.sf, (n) => ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && ts.isIdentifier(n.initializer))
      for (const d of nodes) {
        const propIdent = d.initializer.text
        // 找该变量声明所属组件函数的 props 参数名（支持体内 `const {x} = props` 或别名）
        const fn = enclosingComponentFn(d)
        const expectedProps = fn ? propsParamName(fn) : null
        if (expectedProps && propIdent === expectedProps) {
          const ctx = executionContext(d)
          if (ctx.kind === 'once' || ctx.kind === 'module') {
            findings.push({
              ruleId: 'code/no-body-destructure-props',
              message: `组件体内执行了 \`const { ... } = ${propIdent}\` 解构。组件函数体只运行一次，解构出的值不会随 props 更新；请在使用处写 \`${expectedProps}.xxx\`。`,
              location: u.loc(d),
              evidence: { destructuredFrom: propIdent, quote: '组件函数体在创建时只描述一次它那部分的树' },
              fix: { suggestion: `保留 props 参数，把 JSX 中的属性改为 \`${expectedProps}.<字段名>\`（事件回调内部也直接用 \`${expectedProps}.<字段名>\`）。` },
            })
          }
        }
      }
    }
    return findings
  },

  'code/run-once-no-body-snapshot': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const sf = u.parsed.sf
      const visitFn = (fn) => {
        if (!functionReturnsJsx(fn)) {
          ts.forEachChild(fn, visitFn)
          return
        }
        const sigVars = collectSignalVars(fn)
        const pName = propsParamName(fn)
        const body = fn.body
        if (body && ts.isBlock(body)) {
          for (const stmt of body.statements) {
            if (!ts.isVariableStatement(stmt)) continue
            for (const decl of stmt.declarationList.declarations) {
              if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
              const init = decl.initializer
              let reason = null
              // 1) const v = count() 直接快照 signal 调用
              if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && sigVars.has(init.expression.text)) {
                reason = `const ${decl.name.text} = ${init.expression.text}() 只取了 signal 的首次值快照`
              }
              // 2) props.xxx.toUpperCase() 等属性/方法链快照（在组件体顶层）
              if (pName && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression)) {
                let rootObj = init.expression.expression
                while (ts.isPropertyAccessExpression(rootObj)) rootObj = rootObj.expression
                if (ts.isIdentifier(rootObj) && rootObj.text === pName) {
                  reason = `${init.getText(sf)} 在组件体顶层一次性求值，不会跟随 props 更新`
                }
              }
              if (!reason) continue
              // 确认变量后续在 JSX 中被用到（不含闭包外部仅初始化 signal/computed 的场景）
              const usedInJsx = jsxReferencesIdentifier(body, decl.name.text)
              if (usedInJsx) {
                findings.push({
                  ruleId: 'code/run-once-no-body-snapshot',
                  message: `组件函数体只运行一次：${reason}，且结果 \`${decl.name.text}\` 被用于渲染。请直接在 JSX 表达式位置读取（如 \`{${init.getText(sf)}}\`）让绑定跟随变化。`,
                  location: u.loc(decl),
                  evidence: { initializer: init.getText(sf), variable: decl.name.text },
                })
              }
            }
          }
        }
        ts.forEachChild(fn, visitFn)
      }
      ts.forEachChild(sf, visitFn)
    }
    return findings
  },

  'code/no-same-ref-mutate-set': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const mutMethods = new Set(['push', 'pop', 'splice', 'sort', 'reverse', 'shift', 'unshift', 'fill'])
      // 收集 signal 标识（已知 signal(...) 变量 + .set 调用本身也可推定，但结合已知 signal 名降低误报）
      const sf = u.parsed.sf
      const sigVars = collectSignalVars(sf)
      const calls = collectNodes(sf, (n) => ts.isCallExpression(n))
      const mutateCalls = calls.filter((c) => {
        // items().push(...)
        if (!ts.isPropertyAccessExpression(c.expression)) return false
        if (!mutMethods.has(c.expression.name.text)) return false
        const target = c.expression.expression
        return ts.isCallExpression(target) && ts.isIdentifier(target.expression) && sigVars.has(target.expression.text)
      })
      for (const setCall of calls) {
        if (!ts.isPropertyAccessExpression(setCall.expression) || setCall.expression.name.text !== 'set') continue
        const obj = setCall.expression.expression
        if (!ts.isIdentifier(obj) || !sigVars.has(obj.text)) continue
        const arg = setCall.arguments[0]
        // 模式 A：x.set(x()) 同引用 set（无论前面有没有 push，直接自 set 都无更新效果）
        const isSelfSet = arg && ts.isCallExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === obj.text
        // 模式 B：同函数内 x().push(...) 后 x.set(x()) 或 x.set(...) —— isSelfSet 已覆盖
        if (isSelfSet) {
          // 排除在 `x.update(...)` 内部？update 参数是回调不是 set
          findings.push({
            ruleId: 'code/no-same-ref-mutate-set',
            message: `\`${setCall.getText(u.parsed.sf)}\` 把同一个值/引用 set 回 signal。NSH signal 默认相等比较，同引用不会触发更新；请返回新数组/新对象（如 \`${obj.text}.update(list => [...list, item])\`）。`,
            location: u.loc(setCall),
            evidence: { statement: setCall.getText(u.parsed.sf), nearbyMutation: mutateCalls.length > 0 },
            fix: { suggestion: `数组追加用 ${obj.text}.update(list => [...list, item])，删除用 filter，修改某项用 map 返回新对象。` },
          })
        }
      }
    }
    return findings
  },

  'code/no-signal-effect-in-binding-or-row': (units) => {
    const findings = []
    const forbidden = new Set(['signal', 'effect'])
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const calls = collectNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && (ts.isIdentifier(n.expression) || (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'bind' && n.expression.expression.getText() === 'keymap')))
      for (const c of calls) {
        const isKeymapBind = ts.isPropertyAccessExpression(c.expression)
        const fnName = isKeymapBind ? 'keymap.bind' : c.expression.text
        const isForbiddenCall = isKeymapBind || forbidden.has(fnName)
        if (!isForbiddenCall) continue

        const ctx = executionContext(c)
        // binding / row 中禁 signal、effect 与 keymap.bind；组件体 once 顶层创建合法
        const badHere = (ctx.kind === 'row' || ctx.kind === 'binding') && (forbidden.has(fnName) || isKeymapBind)
        if (badHere) {
          // 排除 List/Each 行参数直接 JSX 内联的属性读取之外的误伤：只针对真正 CallExpression 的 signal/effect 创建
          const where = ctx.kind === 'row' ? (ctx.listTag ? `<${ctx.listTag}> 行渲染函数` : '集合迭代回调') : '会重跑的绑定/渲染回调'
          findings.push({
            ruleId: 'code/no-signal-effect-in-binding-or-row',
            message: `在${where}内创建了 \`${fnName}()\`。这里每次执行都会新建状态/副作用导致重播或失控；请移到组件函数体顶层创建一次（computed 派生值允许放在行内）。`,
            location: u.loc(c),
            evidence: { context: ctx.kind, call: fnName, snippet: c.getText(u.parsed.sf).slice(0, 120) },
          })
        }
      }
    }
    return findings
  },

  'code/effect-no-self-write-or-signal-copy': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const effectCalls = collectNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'effect' && n.arguments.length > 0)
      for (const ec of effectCalls) {
        const fn = ec.arguments[0]
        if (!isFunctionLike(fn)) continue
        // 读取跟踪 signal：同步读取标识 x()（排除 untracked(...) 内部）
        const readIds = new Set()
        collectSync(fn, (n) => {
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text !== 'untracked') {
            // untracked 参数内部已经跳过收集
            readIds.add(n.expression.text)
          }
        }, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'untracked')
        // 写操作：顶层无条件（不在 If/Switch/三元 内）的 x.set(...) / x.update(...)
        const writes = []
        collectTopLevelWrites(fn, writes)
        for (const w of writes) {
          if (readIds.has(w.target)) {
            findings.push({
              ruleId: 'code/effect-no-self-write-or-signal-copy',
              severity: 'error',
              message: `effect 内无条件写入了它同时读取的 signal \`${w.target}\`（读写交集触发反馈死循环）。请改为 derived/computed 或加条件守卫并避免无条件写入。`,
              location: u.loc(w.node),
              evidence: { signal: w.target, snippet: w.node.getText(u.parsed.sf) },
            })
          }
        }
        // signal 复制 effect：effect(() => b.set(a())) 简写体
        if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body) && writes.length === 1) {
          const single = writes[0]
          if (single.target !== single.argSignalName || single.argSignalName === null) {
            // b.set(a())：target 是被写 signal，argSignalName 是被读 signal
            if (single.argSignalName && single.argSignalName !== single.target) {
              findings.push({
                ruleId: 'code/effect-no-self-write-or-signal-copy',
                severity: 'warn',
                message: `用 effect 把 signal \`${single.argSignalName}\` 复制到 \`${single.target}\` 会产生额外一轮更新并易引入双源；若只是派生值请改用 \`computed\`。`,
                location: u.loc(single.node),
                evidence: { pattern: `${single.target}.set(${single.argSignalName}())` },
                fix: { suggestion: `const ${single.target} = computed(() => ...${single.argSignalName}()...)（直接在使用处读取派生值）` },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'code/ownership-cleanup-and-owner-scope': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      // 1) 事件回调或定时器回调里创建 effect / computed（无归属者永不释放）
      const calls = collectNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ['effect', 'computed'].includes(n.expression.text))
      for (const c of calls) {
        const ctx = executionContext(c)
        if (ctx.kind === 'event') {
          findings.push({
            ruleId: 'code/ownership-cleanup-and-owner-scope',
            severity: 'error',
            message: `在事件处理函数或定时器回调中创建了 \`${c.expression.text}()\`。组件之外/无归属者创建的 ${c.expression.text} 不会随组件卸载释放，会一直运行。请在组件体顶层创建并让它自己跟踪依赖。`,
            location: u.loc(c),
            evidence: { context: ctx.kind, snippet: c.getText(u.parsed.sf).slice(0, 100) },
          })
        }
      }
      // 2) setInterval 在同一组件/effect 内没有 cleanup 清理
      const intervals = collectNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'setInterval')
      for (const iv of intervals) {
        // 找外层函数作用域内是否有 cleanup(
        let scope = iv.parent
        while (scope && !isFunctionLike(scope)) scope = scope.parent
        if (!scope) continue
        const cleanups = collectNodes(scope, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'cleanup')
        if (cleanups.length === 0) {
          findings.push({
            ruleId: 'code/ownership-cleanup-and-owner-scope',
            severity: 'error',
            message: '组件/effect 中启动了 `setInterval` 但没有注册 `cleanup` 停止它，组件销毁后定时器仍在跑。请用 `cleanup(() => clearInterval(id))`。',
            location: u.loc(iv),
            evidence: { snippet: iv.getText(u.parsed.sf).slice(0, 100) },
            fix: { suggestion: 'const id = setInterval(...); cleanup(() => clearInterval(id));' },
          })
        }
      }
    }
    return findings
  },

  'code/context-read-in-owner-not-handler': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const ctxNames = new Set()
      for (const n of collectNodes(u.parsed.sf, (x) => ts.isVariableDeclaration(x) && ts.isIdentifier(x.name) && x.initializer && ts.isCallExpression(x.initializer))) {
        const cal = n.initializer.expression
        if (ts.isIdentifier(cal) && cal.text === 'context') ctxNames.add(n.name.text)
      }
      if (!ctxNames.size) continue
      for (const c of collectNodes(u.parsed.sf, (x) => ts.isCallExpression(x) && ts.isIdentifier(x.expression) && ctxNames.has(x.expression.text))) {
        const ctx = executionContext(c)
        if (ctx.kind === 'event') {
          findings.push({
            ruleId: 'code/context-read-in-owner-not-handler',
            message: `在事件/定时器回调里调用了 Context \`${c.expression.text}()\`。那里没有组件上下文用于查找；请在组件函数体中先读取保留它的值再传给回调。`,
            location: u.loc(c),
            evidence: { contextVar: c.expression.text },
          })
        }
      }
    }
    return findings
  },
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

function jsxReferencesIdentifier(fnBody, name) {
  let found = false
  const visit = (n) => {
    if (found) return
    if (ts.isJsxExpression(n) && n.expression) {
      for (const id of collectNodes(n.expression, (x) => ts.isIdentifier(x) && x.text === name)) {
        void id
        found = true
        return
      }
    }
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(fnBody, visit)
  return found
}

function collectSync(fn, visit, skipSubtree) {
  const walk = (n) => {
    if (isFunctionLike(n) && n !== fn) return
    if (skipSubtree && skipSubtree(n)) return
    visit(n)
    ts.forEachChild(n, walk)
  }
  walk(fn.body)
}

function collectTopLevelWrites(fn, out) {
  const walk = (n, guarded) => {
    if (isFunctionLike(n) && n !== fn) return
    if (ts.isIfStatement(n) || ts.isSwitchStatement(n) || ts.isConditionalExpression(n)) return // 条件分支内写入不算无条件写入
    if (ts.isBinaryExpression(n)) {
      const k = n.operatorToken.kind
      if (k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) return
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const m = n.expression.name.text
      if (m === 'set' || m === 'update') {
        const obj = n.expression.expression
        if (ts.isIdentifier(obj)) {
          const arg = n.arguments[0]
          let argSignalName = null
          if (arg && ts.isCallExpression(arg) && ts.isIdentifier(arg.expression)) argSignalName = arg.expression.text
          out.push({ target: obj.text, argSignalName, node: n })
        }
      }
    }
    ts.forEachChild(n, (c) => walk(c, guarded))
  }
  walk(fn.body, false)
}
