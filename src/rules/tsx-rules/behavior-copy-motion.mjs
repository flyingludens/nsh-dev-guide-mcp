import {
  ts, jsxTagName, findJsxAttr, jsxAttrs, classStringsOfElement, executionContext,
  isFunctionLike, functionName, propsParamName,
} from '../../static/ts-parse.mjs'
import { collectTypeDecls, resolvePropsFields } from '../../static/ts-types-lite.mjs'
import { isTestFile, isThemeDefinitionFile } from '../../static/project-graph.mjs'

function allJsx(sf) {
  const out = []
  const walk = (n) => { if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n); ts.forEachChild(n, walk) }
  walk(sf)
  return out
}

function allNodes(node, pred) {
  const out = []
  const walk = (n) => { if (pred(n)) out.push(n); ts.forEachChild(n, walk) }
  walk(node)
  return out
}

function isThemeFile(unit, project) {
  if (unit.roleHint === 'theme') return true
  if (unit.roleHint) return false
  return isThemeDefinitionFile(unit.relPath, project.themeFileRel)
}

export const behaviorCopyMotionRules = {
  'code/api-return-object-union-and-error-code': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      for (const st of u.parsed.sf.statements) {
        if (!ts.isFunctionDeclaration(st) || !st.name || !st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue
        const rt = st.type
        if (!rt) continue
        // 返回 Promise<T> 解包看 T
        let innerRt = rt
        if (ts.isTypeReferenceNode(rt) && rt.typeName.getText() === 'Promise' && rt.typeArguments?.length === 1) innerRt = rt.typeArguments[0]

        if (ts.isTupleTypeNode(innerRt)) {
          findings.push({
            ruleId: 'code/api-return-object-union-and-error-code',
            message: `导出函数 \`${st.name.text}\` 返回元组类型 ${innerRt.getText(u.parsed.sf)}；指南要求函数返回可以增加字段的对象，而不是位置不稳定的元组。`,
            location: u.loc(innerRt),
            evidence: { kind: 'tuple-return', returnType: innerRt.getText(u.parsed.sf) },
            fix: { suggestion: '改为返回命名对象，如 Promise<{ items: Item[]; cursor?: string }>。' },
          })
        }
        if (ts.isUnionTypeNode(innerRt)) {
          const kinds = new Set(innerRt.types.map((t) => t.kind))
          if (kinds.has(ts.SyntaxKind.StringKeyword) && kinds.has(ts.SyntaxKind.NumberKeyword)) {
            findings.push({
              ruleId: 'code/api-return-object-union-and-error-code',
              message: `导出函数 \`${st.name.text}\` 的返回类型同时是 string | number（一个值两种类型），调用方需要到处分支判断；请固定为单一类型。`,
              location: u.loc(innerRt),
              evidence: { kind: 'mixed-primitive-return' },
            })
          }
        }

        // Promise 函数 catch 吞错：catch 块内无 throw 且不向上抛（返回 null/空）的情况
        if (ts.isTypeReferenceNode(rt) && rt.typeName.getText() === 'Promise' && st.body) {
          for (const trySt of allNodes(st.body, (n) => ts.isTryStatement(n))) {
            const cc = trySt.catchClause
            if (!cc) continue
            const throws = allNodes(cc.block, (n) => ts.isThrowStatement(n) && !isNestedFunctionBetween(n, cc.block))
            const hasRethrowOrWrap = throws.some((t) => t.expression) || allNodes(cc.block, (n) => ts.isCallExpression(n) && n.expression.getText().startsWith('Promise.reject')).length > 0
            if (!hasRethrowOrWrap) {
              findings.push({
                ruleId: 'code/api-return-object-union-and-error-code',
                message: `导出 Promise 函数 \`${st.name.text}\` 的 catch 块吞掉了异常（没有 throw/reject 上抛），调用方会把失败当成空结果；请 reject 失败并给可处理的错误带 \`code\`。`,
                location: u.loc(cc),
                evidence: { kind: 'swallowed-promise-error', functionName: st.name.text },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'code/async-explicit-states-error-ui': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      // 1) catch 块里只有 console.* 且没有任何 signal 写入或 throw
      for (const cc of allNodes(u.parsed.sf, (n) => ts.isCatchClause(n))) {
        const stmts = cc.block.statements
        if (!stmts.length) continue
        const onlyConsole = stmts.every((s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && ts.isPropertyAccessExpression(s.expression.expression) && s.expression.expression.expression.getText() === 'console')
        if (onlyConsole) {
          findings.push({
            ruleId: 'code/async-explicit-states-error-ui',
            message: 'catch 块只调用了 console.error/log 打印日志，没有把错误写入界面状态。指南要求可恢复的错误显示在界面中供用户处理。',
            location: u.loc(cc),
            evidence: { pattern: 'catch-only-console' },
            fix: { suggestion: '在 catch 中把错误信息 set 到 error signal，并在组件 JSX 中渲染错误提示与重试入口。' },
          })
        }
      }
      // 2) 使用 resource( 但源码没有任何 errored 分支或 ErrorBoundary
      const hasResource = u.text.includes('resource(') || u.text.includes('resource (')
      if (hasResource && !/errored|ErrorBoundary|onError\b/.test(u.text)) {
        findings.push({
          ruleId: 'code/async-explicit-states-error-ui',
          message: '使用了 `resource(` 异步加载但当前模块未处理 errored 状态（也未看到错误边界）。请确认由外层错误边界处理，或读取 state() 处理 errored/pending。',
          location: u.loc(u.parsed.sf),
          evidence: { pattern: 'resource-without-error-branch' },
        })
      }
    }
    return findings
  },

  'code/async-origin-and-resource-signal': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      // 1) 组件函数体无条件执行 fetch( （executionContext === 'once' 或顶层 module 组件内语句）
      for (const c of allNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'fetch')) {
        const ctx = executionContext(c)
        // module 顶层的 fetch 若在 store 文件加载即发也属于模块副作用——聚焦组件体 once
        if (ctx.kind === 'once') {
          // 若位于组件体的 async 函数声明内部（未立即调用）不查：executionContext 已把所有非组件闭包归为 binding，只有直接组件体为 once
          findings.push({
            ruleId: 'code/async-origin-and-resource-signal',
            message: `组件函数体顶层直接调用了 \`fetch(...)\`（无条件异步副作用）。组件体只运行一次且没有归属者取消，请在事件回调、effect 或 \`resource(...)\` 中启动。`,
            location: u.loc(c),
            evidence: { context: ctx.kind, snippet: c.getText(u.parsed.sf).slice(0, 100) },
            fix: { suggestion: 'const data = resource(() => key(), async (k, { signal }) => { const r = await fetch(url, { signal }); ... })' },
          })
        }
      }
      // 2) TSX resource 的 fetch 未传 signal 中止参数（指南明确传 { signal }，行 723 官方示例合规）
      for (const rc of allNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'resource')) {
        const taskFn = rc.arguments[1]
        if (!taskFn || !isFunctionLike(taskFn)) continue
        for (const fc of allNodes(taskFn.body, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'fetch')) {
          const optsArg = fc.arguments[1]
          const hasSignal = optsArg && ((ts.isObjectLiteralExpression(optsArg) && optsArg.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'signal')) || optsArg.getText().includes('signal'))
          if (!hasSignal) {
            findings.push({
              ruleId: 'code/async-origin-and-resource-signal',
              message: '`resource` 加载函数里的 `fetch` 没有传第二个参数 `{ signal }`（来自回调的 `info.signal`），请求被取代或组件卸载时无法中止底层网络请求。',
              location: u.loc(fc),
              evidence: { snippet: fc.getText(u.parsed.sf).slice(0, 100) },
              fix: { suggestion: 'async (key, { signal }) => fetch(url, { signal }) 或 async (key, info) => fetch(url, { signal: info.signal })。' },
            })
          }
        }
      }
    }
    return findings
  },

  'code/command-single-model-keymap-menu': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const bindKeys = new Map()
      for (const c of allNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'bind' && n.expression.expression.getText() === 'keymap')) {
        const arg = c.arguments[0]
        if (arg && ts.isStringLiteral(arg)) {
          const k = arg.text
          bindKeys.set(k, (bindKeys.get(k) || 0) + 1)
          if (bindKeys.get(k) === 2) {
            findings.push({
              ruleId: 'code/command-single-model-keymap-menu',
              message: `同一文件中快捷键 \`${k}\` 被 \`keymap.bind\` 重复绑定 ${bindKeys.get(k)} 次以上，快捷键归属者不唯一（指南要求每个按键只有一个归属者）。`,
              location: u.loc(arg),
              evidence: { shortcut: k, count: bindKeys.get(k) },
            })
          }
        }
      }
      // 菜单项写死平台键符号（未走 keymap.label）
      for (const attr of allNodes(u.parsed.sf, (n) => ts.isJsxAttribute(n) && n.name.getText() === 'shortcut' && n.initializer && ts.isStringLiteral(n.initializer))) {
        const s = attr.initializer.text
        if (/^(Cmd\+|⌘|Command\+)/.test(s)) {
          findings.push({
            ruleId: 'code/command-single-model-keymap-menu',
            message: `菜单项 shortcut 写死了平台快捷键字符串 "${s}"，跨 Windows/Linux 与 Mac 不一致；建议用 keymap.label('mod+s') 按平台生成并与 keymap.bind 同源。`,
            location: u.loc(attr),
            evidence: { shortcut: s },
          })
        }
      }
    }
    return findings
  },

  'code/controlled-single-source-no-drift': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        const fields = resolvePropsFields(decl, decls, u.parsed.sf)
        const controlledNames = fields.filter((f) => ['value', 'open', 'checked', 'selected'].includes(f.name)).map((f) => f.name)
        if (!controlledNames.length || !fields.some((f) => /^on.*Change$/.test(f.name))) continue
        for (const ctrl of controlledNames) {
          const re = new RegExp(`const\\s+([a-zA-Z_$][\\w$]*)\\s*=\\s*signal\\(\\s*props\\.${ctrl}\\s*\\)`)
          const m = u.text.match(re)
          if (m) {
            findings.push({
              ruleId: 'code/controlled-single-source-no-drift',
              message: `受控 prop \`props.${ctrl}\` 又被复制进了本地 signal \`${m[1]}\`（存在第二份本地真相），外部受控值变化时二者容易漂移；需要受控值就直接在使用处读 props.${ctrl}。`,
              location: u.loc(decl.node),
              evidence: { controlledProp: ctrl, localSignal: m[1] },
            })
          }
        }
      }
    }
    return findings
  },

  'code/focus-managed-not-unconditional-render': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const c of allNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'focus')) {
        const ctx = executionContext(c)
        if (ctx.kind === 'once') {
          findings.push({
            ruleId: 'code/focus-managed-not-unconditional-render',
            message: '在组件函数体同步执行路径（非 effect/事件）直接调用了 `.focus()`，组件每次创建都无条件抢焦点。请在事件处理函数或跟随打开状态的 effect 中移动焦点。',
            location: u.loc(c),
            evidence: { context: ctx.kind, snippet: c.getText(u.parsed.sf).slice(0, 80) },
          })
        }
      }
    }
    return findings
  },

  'code/if-each-over-and-map': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      // 收集本文件 signal 变量名以识别 condSignal() && <...>
      const sigVars = new Set()
      for (const d of allNodes(u.parsed.sf, (n) => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isCallExpression(n.initializer) && n.initializer.expression.getText() === 'signal')) sigVars.add(d.name.text)

      for (const jsxExpr of allNodes(u.parsed.sf, (n) => ts.isJsxExpression(n) && n.expression)) {
        const e = jsxExpr.expression
        if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
          // 左侧是 signal 调用或含 signal() 调用
          let leftIsSig = ts.isCallExpression(e.left) && ts.isIdentifier(e.left.expression) && sigVars.has(e.left.expression.text)
          if (!leftIsSig && allNodes(e.left, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && sigVars.has(n.expression.text)).length) leftIsSig = true
          if (leftIsSig) {
            findings.push({
              ruleId: 'code/if-each-over-and-map',
              message: `JSX 中用 \`${e.left.getText(u.parsed.sf)} && ...\` 渲染分支。分支切换会整体卸载重建子树丢失内部状态；条件界面分支建议用全局 <If when={...}>（要保留原样的轻量文本片段可忽略本提示）。`,
              location: u.loc(e),
              evidence: { condition: e.left.getText(u.parsed.sf), suggestion: '<If when={cond}>{...}</If>' },
            })
          }
        }
        if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'map') {
          const items = e.expression.expression.getText(u.parsed.sf)
          findings.push({
            ruleId: 'code/if-each-over-and-map',
            message: `JSX 中直接 \`${items.slice(0, 30)}.map(...)\` 渲染重复项，数据源变化时可能重建节点丢失行状态；指南建议用 <Each of={...} key={...}> 按 key 增删移动行。`,
            location: u.loc(e),
            evidence: { source: items.slice(0, 50), suggestion: '<Each of={items} key={(item) => item.id}>' },
          })
        }
      }
    }
    return findings
  },

  'code/layout-not-measure-by-default': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        const attr = findJsxAttr(el, 'onLayout')
        if (!attr || !attr.initializer || !ts.isJsxExpression(attr.initializer)) continue
        const fn = attr.initializer.expression
        if (!fn || !isFunctionLike(fn)) continue
        for (const setCall of allNodes(fn.body, (n) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'set')) {
          // 排除在 if 守卫里的阈值判断与写几何尺寸的 set
          let inIf = false
          let p = setCall.parent
          while (p && p !== fn.body) { if (ts.isIfStatement(p)) { inIf = true; break } p = p.parent }
          const target = setCall.expression.expression.getText(u.parsed.sf)
          if (!inIf && !/width|height|size|rect|layout|w\b|h\b|x\b|y\b|pos/i.test(target)) {
            findings.push({
              ruleId: 'code/layout-not-measure-by-default',
              message: `\`onLayout\` 回调里无条件写入了非几何业务状态 \`${target}\`，会在每次布局事件时反复触发更新；请确认普通 flex/grid 布局能否替代测量，或仅在需要时条件更新。`,
              location: u.loc(setCall),
              evidence: { target },
            })
          }
        }
      }
    }
    return findings
  },

  'code/naming-outer-context-and-vague-words': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        const prefix = name.slice(0, -5)
        if (prefix.length >= 4 && !/^(Props|Base|Common|Default)$/.test(prefix)) {
          const lowerPrefix = prefix.charAt(0).toLowerCase() + prefix.slice(1)
          for (const f of resolvePropsFields(decl, decls, u.parsed.sf)) {
            if (f.name.startsWith(lowerPrefix) && f.name.length > lowerPrefix.length && /[A-Z]/.test(f.name[lowerPrefix.length])) {
              findings.push({
                ruleId: 'code/naming-outer-context-and-vague-words',
                message: `props 字段 \`${f.name}\` 重复了外层组件名前缀（${prefix}Props 里不需要再加 ${prefix} 上下文），建议去掉前缀直接叫 ${f.name.slice(lowerPrefix.length).charAt(0).toLowerCase() + f.name.slice(lowerPrefix.length + 1)}。`,
                location: u.loc(f.member),
                evidence: { interface: name, propName: f.name },
              })
            }
          }
        }
      }
      for (const id of allNodes(u.parsed.sf, (n) => ts.isIdentifier(n) && ['handleAction', 'updateUi', 'item2', 'item3'].includes(n.text))) {
        if (ts.isPropertyAccessExpression(id.parent) && id.parent.name === id) continue
        findings.push({
          ruleId: 'code/naming-outer-context-and-vague-words',
          message: `标识符 \`${id.text}\` 是含义含糊的占位命名，指南建议换成精确的领域词汇（具体动作与对象名）。`,
          location: u.loc(id),
          evidence: { identifier: id.text },
        })
      }
    }
    return findings
  },

  'code/no-blind-stop-propagation': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        for (const attrName of ['onTouchStart', 'onTouchMove', 'onTouchEnd']) {
          const attr = findJsxAttr(el, attrName)
          if (!attr || !attr.initializer || !ts.isJsxExpression(attr.initializer)) continue
          const fn = attr.initializer.expression
          if (!fn || !isFunctionLike(fn)) continue
          for (const call of allNodes(fn.body, (n) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'stopPropagation')) {
            let guarded = false
            let p = call.parent
            while (p && p !== fn.body) { if (ts.isIfStatement(p)) { guarded = true; break } p = p.parent }
            if (!guarded) {
              findings.push({
                ruleId: 'code/no-blind-stop-propagation',
                message: `${attrName} 中无条件调用 stopPropagation()，会阻断外层滚动、按压或手势响应；仅在确需嵌套交互隔离时加条件阻止。`,
                location: u.loc(call),
                evidence: { attr: attrName },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'code/nsh-base-behavior-vs-look-boundary': (units, project) => {
    const enabled = project.policy.checkBaseBoundary === true || project.scopeMode === 'library'
    if (!enabled) return { findings: [], applicable: false, reason: '仅对 nsh/base 组件库贡献层启用（设 policy.checkBaseBoundary=true 或 scopeMode="library" 开启）' }
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const isBaseFile = /(^|\/)base\//.test(u.relPath) || u.roleHint === 'base'
      if (!isBaseFile) continue
      for (const m of u.text.matchAll(/#[0-9a-fA-F]{6}\b/g)) {
        findings.push({
          ruleId: 'code/nsh-base-behavior-vs-look-boundary',
          message: `行为层 base 文件里写死了产品颜色字面量 ${m[0]}；Base 拥有可复用行为与必需结构，不应选择品牌色，颜色应由上层 class/token 提供。`,
          location: u.locPos(m.index),
          evidence: { literal: m[0] },
        })
      }
    }
    return findings
  },

  'code/perf-light-handlers-and-native-motion': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        for (const attr of jsxAttrs(el)) {
          if (!attr.name.getText().startsWith('on') || !attr.initializer || !ts.isJsxExpression(attr.initializer)) continue
          const fn = attr.initializer.expression
          if (!fn || !isFunctionLike(fn) || !fn.body) continue
          const lines = fn.body.getText(u.parsed.sf).split('\n').length
          if (lines > 120) {
            findings.push({
              ruleId: 'code/perf-light-handlers-and-native-motion',
              message: `事件处理函数 \`${attr.name.getText()}\` 体长达 ${lines} 行，可能把重解析/业务计算放在了交互主线程路径上；建议提取到 store/computed 或移入 Rust。`,
              location: u.loc(fn),
              evidence: { lines, threshold: 120 },
            })
          }
        }
      }
    }
    return findings
  },

  'code/platform-module-and-props-boundary': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      if (isTestFile(u.relPath)) continue
      // platform.os switch 无 default
      for (const sw of allNodes(u.parsed.sf, (n) => ts.isSwitchStatement(n))) {
        const exprText = sw.expression.getText(u.parsed.sf)
        if (!exprText.includes('platform.os') && !exprText.includes('platform.name')) continue
        const hasDefault = sw.caseBlock.clauses.some((c) => ts.isDefaultClause(c))
        if (!hasDefault) {
          findings.push({
            ruleId: 'code/platform-module-and-props-boundary',
            message: `按 \`${exprText}\` 分支的 switch 缺少 default 分支。NSH 后续版本会增加新平台值，今天下发的应用也要在未来平台上有默认行为。`,
            location: u.loc(sw),
            evidence: { expression: exprText },
          })
        }
      }
      // platform.select({...}) 缺 default 属性
      for (const c of allNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'select' && n.expression.expression.getText() === 'platform')) {
        const arg = c.arguments[0]
        if (arg && ts.isObjectLiteralExpression(arg)) {
          const hasDefault = arg.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'default')
          if (!hasDefault) {
            findings.push({
              ruleId: 'code/platform-module-and-props-boundary',
              message: '`platform.select({ ... })` 对象缺少 `default` 兜底字段，未匹配平台上会返回 undefined。请补 `default` 分支保证向前兼容。',
              location: u.loc(c),
              evidence: { snippet: c.getText(u.parsed.sf).slice(0, 100) },
            })
          }
        }
      }
    }
    return findings
  },

  'code/public-api-docs-complete': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const st of u.parsed.sf.statements) {
        const isExportedInterface = ts.isInterfaceDeclaration(st) && st.name.text.endsWith('Props') && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        const isExportedTypeAlias = ts.isTypeAliasDeclaration(st) && st.name.text.endsWith('Props') && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        if (!isExportedInterface && !isExportedTypeAlias) continue
        const decl = decls.get(st.name.text)
        if (!decl) continue
        const fields = resolvePropsFields(decl, decls, u.parsed.sf)
        const missing = fields.filter((f) => !f.hasDoc)
        if (missing.length) {
          findings.push({
            ruleId: 'code/public-api-docs-complete',
            message: `导出 Props 类型 \`${st.name.text}\` 有 ${missing.length} 个字段缺少 JSDoc 文档注释（${missing.slice(0, 8).map((f) => f.name).join(', ')}${missing.length > 8 ? '…' : ''}）。公开组件的每个 prop/事件都应有文档说明。`,
            location: u.loc(st.name),
            evidence: { interfaceName: st.name.text, missingCount: missing.length, missingFields: missing.map((f) => f.name) },
            fix: { suggestion: '给每个字段上方补 `/** 含义、默认值、回调时机或平台差异 */`。' },
          })
        }
      }
    }
    return findings
  },

  'code/public-api-options-object-and-defaults': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const st of u.parsed.sf.statements) {
        if (!ts.isFunctionDeclaration(st) || !st.name) continue
        if (!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue
        if (/^[A-Z]/.test(st.name.text)) continue // 组件本身只收一个 props 对象
        if (st.parameters.length >= 4) {
          // 最后一个参数已是对象类型时不算问题
          const last = st.parameters[st.parameters.length - 1]
          const lastIsObj = last.type && (ts.isTypeLiteralNode(last.type) || (ts.isTypeReferenceNode(last.type) && /Options|Config|Params/.test(last.type.getText())))
          if (!lastIsObj) {
            findings.push({
              ruleId: 'code/public-api-options-object-and-defaults',
              message: `导出函数 \`${st.name.text}\` 接收 ${st.parameters.length} 个位置参数；指南要求可能增加参数的函数把选项放进对象（如 fn(start, end, { animated })），避免后续追加破坏调用方。`,
              location: u.loc(st.name),
              evidence: { paramCount: st.parameters.length, params: st.parameters.map((p) => p.name.getText()) },
            })
          }
        }
      }
    }
    return findings
  },

  'code/sync-decisions-as-props': (units) => {
    const findings = []
    const askPropRe = /^(should|can|onShould|onBefore|onAllow)/i
    const syncCandidate = (name) => /(Close|Back|Leave|Dismiss|Pop|Input|Edit)/.test(name) || /^(shouldClose|shouldLeave|canPop)/.test(name)
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const decls = collectTypeDecls(u.parsed.sf)
      for (const [name, decl] of decls) {
        if (!name.endsWith('Props')) continue
        for (const f of resolvePropsFields(decl, decls, u.parsed.sf)) {
          const tn = f.typeNode
          if (tn && ts.isFunctionTypeNode(tn) && tn.type && tn.type.kind === ts.SyntaxKind.BooleanKeyword) {
            if ((f.name.startsWith('on') || askPropRe.test(f.name)) && syncCandidate(f.name)) {
              findings.push({
                ruleId: 'code/sync-decisions-as-props',
                message: `props 回调 \`${f.name}\` 要求立即返回 boolean 来决定是否允许关闭/返回/离开。主线程不会等应用异步回调，这种决定应作为事先设置的同步 prop（如 closeOnEscape / popOnBack / disabled）。`,
                location: u.loc(f.member),
                evidence: { prop: f.name, interface: name, returnType: 'boolean' },
                fix: { suggestion: '改成同步布尔 prop（如 closeOnEscape={canClose()} / popOnBack={!dirty()}），另配事件回调通知用户操作。' },
              })
            }
          }
        }
      }
      // JSX 上直接写 onBeforeClose={...} / shouldClose={...} 返回布尔表达式
      for (const el of allJsx(u.parsed.sf)) {
        for (const attr of jsxAttrs(el)) {
          const n = attr.name.getText()
          if (!/^(onBeforeClose|onBeforeLeave|shouldClose|shouldLeave|onCloseRequest)$/.test(n)) continue
          if (attr.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
            const e = attr.initializer.expression
            const bodyText = e.getText(u.parsed.sf)
            if (/=>/.test(bodyText) || ts.isBooleanLiteral(e) || ts.isPrefixUnaryExpression(e)) {
              findings.push({
                ruleId: 'code/sync-decisions-as-props',
                message: `通过返回布尔值的回调 prop \`${n}\` 拦截系统决定。应改用同步布尔 prop（如 closeOnEscape、popOnBack、closeOnBackdropPress）。`,
                location: u.loc(attr),
                evidence: { attr: n, value: bodyText },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/copy-ellipsis-period-case': (units) => {
    const findings = []
    const checkText = (text, kind, node, u, tagName) => {
      if (text.includes('...')) {
        findings.push({
          ruleId: 'design/copy-ellipsis-period-case',
          message: `界面文案「${text.slice(0, 30)}」使用了三个英文句点 "..."，指南要求使用单个省略号字符 "…"。`,
          location: u.loc(node),
          evidence: { kind: 'three-dots', text },
        })
      }
      // 按钮/菜单项/标签页/label/title/placeholder 短文案末尾句号
      const shortUiText = (tagName && ['Button', 'MenuItem', 'Tab'].includes(tagName)) || kind === 'prop'
      const trimmed = text.trim()
      if (shortUiText && trimmed.length <= 25 && /[.。]$/.test(trimmed) && !trimmed.endsWith('…')) {
        const enWords = (trimmed.match(/[A-Za-z]+/g) || []).length
        if (enWords < 6) {
          findings.push({
            ruleId: 'design/copy-ellipsis-period-case',
            message: `短控件/标题/标签文案「${trimmed}」末尾加了句号；指南规定标签、按钮、菜单项、标题、占位文字末尾不加句号（完整说明句除外）。`,
            location: u.loc(node),
            evidence: { kind: 'trailing-period', text: trimmed },
          })
        }
      }
      if (tagName === 'Button') {
        const noSpace = trimmed.replace(/\s+/g, '')
        const letters = (noSpace.match(/[A-Za-z]/g) || []).length
        if (/^[A-Z][A-Z\s]+$/.test(trimmed) && letters >= 4 && !/^(OK|URL|API|HTTP)$/.test(noSpace)) {
          findings.push({
            ruleId: 'design/copy-ellipsis-period-case',
            message: `按钮文案「${trimmed}」全用大写英文。指南规定全大写强调不应用于按钮（按钮用 sentence case，如 Reset layout）。`,
            location: u.loc(node),
            evidence: { kind: 'all-caps-button', text: trimmed },
          })
        } else {
          const words = trimmed.split(/\s+/)
          if (words.length >= 2) {
            const titleWords = words.filter((w) => /^[A-Z][a-z]{2,}$/.test(w))
            if (titleWords.length >= 2 && titleWords.length === words.filter((w) => /^[A-Za-z]+$/.test(w)).length) {
              findings.push({
                ruleId: 'design/copy-ellipsis-period-case',
                message: `按钮英文文案「${trimmed}」使用了 Title Case；指南规定英文 UI 默认 sentence case（如 Reset layout）。`,
                location: u.loc(node),
                evidence: { kind: 'title-case-button', text: trimmed },
              })
            }
          }
        }
      }
    }

    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      for (const n of allNodes(u.parsed.sf, (x) => ts.isJsxText(x))) {
        const txt = n.getText(u.parsed.sf).trim()
        if (!txt || txt.includes('{') || txt.length > 80) continue
        // 找最近的父标签名
        let tag = null
        let p = n.parent
        while (p) { if (ts.isJsxElement(p)) { tag = jsxTagName(p); break } p = p.parent }
        checkText(txt, 'jsx-text', n, u, tag)
      }
      for (const attr of allNodes(u.parsed.sf, (x) => ts.isJsxAttribute(x))) {
        const name = attr.name.getText()
        if (!['label', 'title', 'placeholder'].includes(name)) continue
        if (attr.initializer && ts.isStringLiteral(attr.initializer)) {
          checkText(attr.initializer.text, 'prop', attr.initializer, u, null)
        }
      }
    }
    return findings
  },

  'design/copy-weak-button-and-filler': (units) => {
    const findings = []
    const patterns = [
      { re: /点击进行/, label: '「点击进行…」手势描述' },
      { re: /执行.{1,6}操作/, label: '「执行…操作」冗余包装' },
      { re: /您确定要/, label: '「您确定要…吗」套话' },
      { re: /是否需要/, label: '「是否需要…」套话' },
      { re: /^请注意/, label: '「请注意」套话' },
      { re: /^\s*Sure\s*$/, label: '英文弱回应「Sure」' },
    ]
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const texts = []
      for (const n of allNodes(u.parsed.sf, (x) => ts.isJsxText(x))) texts.push({ text: n.getText(u.parsed.sf).trim(), node: n, tag: n.parent && ts.isJsxElement(n.parent) ? jsxTagName(n.parent) : null })
      for (const attr of allNodes(u.parsed.sf, (x) => ts.isJsxAttribute(x) && ['label', 'title', 'message'].includes(x.name.getText()))) {
        if (attr.initializer && ts.isStringLiteral(attr.initializer)) texts.push({ text: attr.initializer.text.trim(), node: attr.initializer, attrName: attr.name.getText() })
      }
      for (const t of texts) {
        if (!t.text) continue
        const hit = patterns.find((p) => p.re.test(t.text))
        if (hit) {
          findings.push({
            ruleId: 'design/copy-weak-button-and-filler',
            message: `界面文案「${t.text.slice(0, 30)}」命中指南点名不推荐的${hit.label}；按钮应直接写结果动词（如 删除、放弃修改），确认框标题写决策而非「您确定要…吗」。`,
            location: u.loc(t.node),
            evidence: { text: t.text, pattern: hit.label },
          })
          continue
        }
        if (t.attrName === 'label' || t.attrName === 'title') {
          if (/^[\u4e00-\u9fff]{1,10}管理$/.test(t.text) || t.text === 'User Management') {
            findings.push({
              ruleId: 'design/copy-weak-button-and-filler',
              message: `入口/标题文案「${t.text}」用了「管理 / Management」包装词，建议直接用领域名词（如「用户」「Users」「外观」）。`,
              location: u.loc(t.node),
              evidence: { text: t.text, pattern: 'management-wrapper' },
            })
          }
        }
      }
    }
    return findings
  },

  'design/data-dense-selection-by-id': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      if (/\.(sort|filter)\s*\(/.test(u.text) && /(selectedIndex|activeIndex|currentIndex)\s*=\s*signal/.test(u.text)) {
        findings.push({
          ruleId: 'design/data-dense-selection-by-id',
          message: '同一模块包含 sort/filter 数据重排逻辑，同时用 selectedIndex/activeIndex 记录选中位置；筛选或排序后索引对应的条目会变，建议改存领域 id（selectedId）。',
          location: u.loc(u.parsed.sf),
          evidence: { pattern: 'index-selection-with-sort-or-filter' },
        })
      }
    }
    return findings
  },

  'design/feature-no-visual-styling': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      if (!isFeaturePage(u)) continue
      if (project.exemptFile(u.relPath)) continue
      for (const el of allJsx(u.parsed.sf)) {
        // 1) 功能页裸 style 写视觉外观属性（颜色/圆角/字号）而非布局尺寸
        const styleAttr = findJsxAttr(el, 'style')
        if (styleAttr && styleAttr.initializer && ts.isJsxExpression(styleAttr.initializer) && styleAttr.initializer.expression && ts.isObjectLiteralExpression(styleAttr.initializer.expression)) {
          for (const prop of styleAttr.initializer.expression.properties) {
            if (!ts.isPropertyAssignment(prop)) continue
            const key = prop.name.getText()
            if (['backgroundColor', 'color', 'borderRadius', 'fontSize', 'fontWeight'].includes(key) && ts.isStringLiteral(prop.initializer)) {
              findings.push({
                ruleId: 'design/feature-no-visual-styling',
                message: `功能页面在 \`${jsxTagName(el)}\` 的 style 里直接写了视觉样式 \`${key}: ${prop.initializer.text}\`。视觉样式属于 ui 组件内部（来自 token），功能页只传布局/间距属性。`,
                location: u.loc(prop),
                evidence: { styleKey: key, value: prop.initializer.text },
              })
            }
          }
        }
        // 2) 功能页直接用 <View class="...rounded-... bg-*"> 拼卡片圆角底色（应使用 ui 的 Surface/Card）
        const tag = jsxTagName(el)
        if (tag === 'View') {
          for (const { text } of classStringsOfElement(el, u.constMap)) {
            const hasRound = /\brounded-(?!\-\()(?:sm|md|lg|xl|2xl|3xl|full|\d)\b/.test(text)
            const hasBg = /\bbg-(?!background\b)(?:card|muted|primary|secondary|accent|popover)\b/.test(text)
            if (hasRound && hasBg) {
              findings.push({
                ruleId: 'design/feature-no-visual-styling',
                message: `功能页裸 <View> 手搭圆角卡片外观（class="${text.trim().slice(0, 60)}"）。指南要求功能代码组合 ui 组件与布局原语；重复出现的卡片/面板外观应封装进 ui 的 Surface/Card 组件。`,
                location: u.loc(el.openingElement || el),
                evidence: { class: text.trim().slice(0, 120) },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/motion-no-recreate-in-binding': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const hasImport = u.imports.some((im) => im.specifier === 'nsh' && (im.names.includes('createMotion') || im.names.includes('motion')))
      if (!hasImport) continue
      for (const c of allNodes(u.parsed.sf, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ['createMotion', 'motion'].includes(n.expression.text))) {
        const ctx = executionContext(c)
        if (ctx.kind === 'binding' || ctx.kind === 'row') {
          findings.push({
            ruleId: 'design/motion-no-recreate-in-binding',
            message: `在${ctx.kind === 'row' ? '行函数' : '会重跑的绑定'}中创建了 \`${c.expression.text}()\`。每次绑定重跑都会新建 motion 导致动画重播；请在组件函数体中只创建一次，再把它的样式绑定到视图。`,
            location: u.loc(c),
            evidence: { context: ctx.kind, call: c.expression.text },
          })
        }
      }
    }
    return findings
  },

  'design/motion-duration-token-and-budget': (units) => {
    const findings = []
    const re = /^duration-\[(\d+)ms\]$/
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        for (const { text } of classStringsOfElement(el, u.constMap)) {
          for (const tok of text.split(/\s+/).filter(Boolean)) {
            const b = tok.includes(':') ? tok.slice(tok.lastIndexOf(':') + 1) : tok
            const arb = b.match(re)
            const named = b.match(/^duration-(\d+)$/)
            const ms = arb ? Number(arb[1]) : named ? Number(named[1]) : null
            if (ms !== null && ms > 300) {
              findings.push({
                ruleId: 'design/motion-duration-token-and-budget',
                message: `过渡时长类 \`${tok}\` 为 ${ms}ms，超过指南建议的动效短时长上限（大多低于 300ms）；建议使用应用的动效 token（instant 120 / fast 180 / base 240 / slow 360ms 等）。`,
                location: u.loc(el.openingElement || el),
                evidence: { token: b, ms, threshold: 300 },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/motion-anim-transform-over-layout': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      // onScroll 回调内无 if 条件的 signal.set 写入（每帧 JS 写 signal）
      for (const el of allJsx(u.parsed.sf)) {
        const attr = findJsxAttr(el, 'onScroll')
        if (!attr || !attr.initializer || !ts.isJsxExpression(attr.initializer)) continue
        const fn = attr.initializer.expression
        if (!fn || !isFunctionLike(fn)) continue
        for (const setCall of allNodes(fn.body, (n) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'set')) {
          let guarded = false
          let p = setCall.parent
          while (p && p !== fn.body) { if (ts.isIfStatement(p) || ts.isConditionalExpression(p)) { guarded = true; break } p = p.parent }
          if (!guarded) {
            findings.push({
              ruleId: 'design/motion-anim-transform-over-layout',
              message: '`onScroll` 回调每帧无条件 `set` 一个 signal（滚动帧都触发 JS 写入）；指南要求值跟随滚动用原生 `scrollValue` / 动画值 interpolate，不用滚动监听每帧写 signal。',
              location: u.loc(setCall),
              evidence: { snippet: setCall.getText(u.parsed.sf).slice(0, 90) },
            })
          }
        }
      }
    }
    return findings
  },

  'design/motion-gesture-spring-velocity-and-tools': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        for (const attrName of ['onPanEnd', 'onPanRelease', 'onPanResponderRelease']) {
          const attr = findJsxAttr(el, attrName)
          if (!attr || !attr.initializer || !ts.isJsxExpression(attr.initializer)) continue
          const fn = attr.initializer.expression
          if (!fn || !isFunctionLike(fn)) continue
          for (const sp of allNodes(fn.body, (n) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'spring')) {
            if (!sp.getText(u.parsed.sf).includes('velocity')) {
              findings.push({
                ruleId: 'design/motion-gesture-spring-velocity-and-tools',
                message: `手势松开回调 ${attrName} 中调用了 \`.spring(...)\` 但未传 '{ velocity: ... }'（把松手速度交给弹簧才能自然延续抛出惯性）。`,
                location: u.loc(sp),
                evidence: { handler: attrName, snippet: sp.getText(u.parsed.sf).slice(0, 80) },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'design/scroll-edge-fading-not-mask': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        const tag = jsxTagName(el)
        if (tag !== 'Scroll' && tag !== 'List') continue
        const stAttr = findJsxAttr(el, 'style')
        if (stAttr && stAttr.getText(u.parsed.sf).includes('maskImage')) {
          findings.push({
            ruleId: 'design/scroll-edge-fading-not-mask',
            message: `<${tag}> 上用 style.maskImage 自行做渐隐，会把滚动条也一起淡掉且内容到底时仍显示；请改用 \`fadingEdgeLength\`（原生只淡内容且在还有内容时渐隐）。`,
            location: u.loc(stAttr),
          })
        }
        if (findJsxAttr(el, 'maskImage')) {
          findings.push({
            ruleId: 'design/scroll-edge-fading-not-mask',
            message: `<${tag}> 使用了 maskImage 属性做边缘渐隐，会连带淡掉滚动条；请改用原生 fadingEdgeLength。`,
            location: u.loc(findJsxAttr(el, 'maskImage')),
          })
        }
      }
    }
    return findings
  },

  'design/selected-not-left-bar': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const m of u.text.matchAll(/(?:selected:|checked:|data-\[state=selected\]:)border-(?:l|s)-\d/g)) {
        findings.push({
          ruleId: 'design/selected-not-left-bar',
          message: `选中态类 \`${m[0]}\` 使用了左侧/单侧边框竖条作选中标记。指南要求用条目自身选中填充、前景色或字重表达，不用左侧竖条打断圆角轮廓。`,
          location: u.locPos(m.index),
          evidence: { pattern: m[0] },
        })
      }
      for (const m of u.text.matchAll(/['"`]\s*(?:border-l-2|border-l-4|border-l-3)\s+[^'"`]*\$\{[^}]*selected|selected\s*\?\s*['"`][^'"`]*border-l-/g)) {
        findings.push({
          ruleId: 'design/selected-not-left-bar',
          message: '条件选中样式中包含 `border-l-*` 左侧竖条标记，违反选中态表面表达规则。',
          location: u.locPos(m.index),
        })
      }
    }
    return findings
  },

  'design/shader-paused-and-hidden': (units) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      for (const el of allJsx(u.parsed.sf)) {
        if (jsxTagName(el) !== 'Shader') continue
        if (!findJsxAttr(el, 'paused') && !u.text.includes('reduceMotion')) {
          findings.push({
            ruleId: 'design/shader-paused-and-hidden',
            message: '<Shader> 未设置 `paused` prop（或关联 reduceMotion 控制），媒体暂停/不在屏幕/减少动态效果时可能持续空耗 GPU 重绘。',
            location: u.loc(el.openingElement || el),
            evidence: { missing: 'paused' },
          })
        }
        if (!findJsxAttr(el, 'accessibilityElementsHidden')) {
          findings.push({
            ruleId: 'design/shader-paused-and-hidden',
            message: '<Shader> 背景装饰未设置 `accessibilityElementsHidden={true}`，可能对读屏软件暴露无意义的装饰节点（指南行 965 要求对无障碍隐藏）。',
            location: u.loc(el.openingElement || el),
            evidence: { missing: 'accessibilityElementsHidden' },
          })
        }
      }
    }
    return findings
  },

  'design/space-no-offset-fudge': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx' || u.roleHint === 'theme') continue
      for (const m of u.text.matchAll(/\b(mt|mb|ml|mr|top|left|translate-x|translate-y)-\[(?:-?\d+\.\d+|1\.5|2\.5)px\]/g)) {
        findings.push({
          ruleId: 'design/space-no-offset-fudge',
          message: `对齐补偿类 \`${m[0]}\` 写了小数/半像素字面量偏移，说明在修补对齐偏差而非修共同 owner；如需光学校正请附理由并用 nsh-audit-allow 注明。`,
          location: u.locPos(m.index),
          evidence: { token: m[0] },
        })
      }
    }
    return findings
  },
}

function isFeaturePage(unit) {
  if (unit.roleHint) return unit.roleHint === 'feature'
  return /(^|\/)(pages|screens)\//.test(unit.relPath)
}

function isNestedFunctionBetween(node, stopAt) {
  let cur = node.parent
  while (cur && cur !== stopAt) { if (isFunctionLike(cur)) return true; cur = cur.parent }
  return false
}
