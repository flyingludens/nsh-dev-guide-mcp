import { ts, jsxTagName, findJsxAttr } from '../../static/ts-parse.mjs'
import { classifyModuleLayer, isStoreFile, isUiLayerFile, isThemeDefinitionFile, isTestFile } from '../../static/project-graph.mjs'

/** 判断文件是否属于「功能页面层」（pages/ screens/ 或调用方 roleHint='feature'），不含 ui/ 与 components/。 */
function isFeaturePageUnit(unit, project) {
  if (unit.roleHint === 'feature') return true
  if (isUiLayerFile(unit.relPath, project.uiDirs) || isTestFile(unit.relPath)) return false
  if (isThemeDefinitionFile(unit.relPath, project.themeFileRel)) return false
  const layer = classifyModuleLayer(unit.relPath, project.entryRel)
  if (layer === 'page') return true
  // 非目录约束布局下，pages 之外非 components/ui/store/theme/shell 的业务模块给 roleHint 才算，避免把 components/ 误判为功能页
  return false
}

export const importsStructureRules = {
  'design/feature-compose-ui-only': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      if (!isFeaturePageUnit(u, project)) continue
      for (const imp of u.imports) {
        if (imp.specifier !== 'nsh/base' || imp.isTypeOnly || imp.names.length === 0) continue
        findings.push({
          ruleId: 'design/feature-compose-ui-only',
          message: `功能页面代码直接从 nsh/base 导入了 ${imp.names.join(', ')}。应先封装或复用 ui 层组件，再在页面组合。`,
          location: u.loc(imp.importNode),
          evidence: { module: 'nsh/base', importedNames: imp.names, quote: '功能代码…不直接从 `nsh/base` 导入控件' },
          fix: { suggestion: `在 ${project.uiDirs[0] || 'ui'}/ 中检查是否已有对应组件；没有则在 ui 封装后由页面导入。` },
        })
      }
    }
    return findings
  },

  'code/store-private-signals': (units, project) => {
    const findings = []
    for (const u of units) {
      if (u.lang !== 'tsx') continue
      const isStore = u.roleHint === 'store' || (!u.roleHint && isStoreFile(u.relPath))
      if (!isStore) continue
      const sf = u.parsed.sf
      const signalVarNames = new Map()
      for (const st of sf.statements) {
        if (!ts.isVariableStatement(st)) continue
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer && ts.isCallExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) && d.initializer.expression.text === 'signal') {
            signalVarNames.set(d.name.text, d)
          }
        }
      }
      for (const st of sf.statements) {
        if (!ts.isVariableStatement(st)) continue
        const isExported = st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        if (!isExported) continue
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer && ts.isCallExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) && d.initializer.expression.text === 'signal') {
            findings.push({
              ruleId: 'code/store-private-signals',
              message: `store 直接导出了可写 signal \`${d.name.text}\`，外部可绕过函数随意 .set。请保持 signal 私有，导出读取与修改函数。`,
              location: u.loc(d.name),
              evidence: { variable: d.name.text, quote: 'store 的 signal 保持私有，只导出读取和修改它们的函数' },
              fix: { suggestion: `改为 const ${d.name.text} = signal(...)（去掉 export），再导出 () => ${d.name.text}() 和具名修改函数。` },
            })
          }
        }
      }
      // export { name } 别名导出检查
      for (const st of sf.statements) {
        if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) {
            const localName = (el.propertyName || el.name).text
            if (signalVarNames.has(localName)) {
              const d = signalVarNames.get(localName)
              findings.push({
                ruleId: 'code/store-private-signals',
                message: `store 通过 export { ${localName} } 导出了可写 signal，请改为私有 signal + 导出函数。`,
                location: u.loc(el),
                evidence: { variable: localName },
              })
            }
          }
        }
      }
    }
    return findings
  },

  'code/single-mount-root-flex-theme': (units, project) => {
    const findings = []
    const mountCalls = []
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      for (const n of walkCollect(u.parsed.sf, (x) => ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === 'mount')) {
        mountCalls.push({ u, node: n })
      }
    }
    if (mountCalls.length > 1) {
      // 官方允许多入口工程时给可配置豁免 policy.extraEntryFiles；默认多 mount 报错但豁免测试入口
      for (let i = 1; i < mountCalls.length; i++) {
        const { u, node } = mountCalls[i]
        findings.push({
          ruleId: 'code/single-mount-root-flex-theme',
          message: `应用中检测到 ${mountCalls.length} 处 mount() 调用。指南要求应用只挂载一次根视图，不应为每个页面/窗口再挂载一个根。`,
          location: u.loc(node.expression),
          evidence: { mountCount: mountCalls.length, allMountFiles: mountCalls.map((m) => m.u.relPath) },
          fix: { suggestion: '只保留入口文件的一次 mount；多窗口在同一个 mount 内用 nsh/desktop 的 Window 组件声明。' },
        })
      }
    }
    return findings
  },

  'code/no-dom-node-react-imports': (units, project = {}) => {
    const findings = []
    const bannedModules = new Set(['react', 'react-dom', 'react-native', 'node:fs', 'fs', 'node:fs/promises', 'node:child_process', 'child_process', 'node:os', 'node:net'])
    // 官方 skill 列出的 11 个标准模块为 path / fs/promises 等；裸 fs/node:fs 在 NSH TSX 中不属于许可列表
    const allowedBare = new Set(['nsh', 'nsh/test', 'buffer', 'console', 'crypto', 'fs/promises', 'net', 'os', 'path', 'process', 'url', 'websocket', 'zlib'])
    for (const u of units) {
      if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
      for (const imp of u.imports) {
        if (imp.isTypeOnly) continue
        const spec = imp.specifier
        if (spec.startsWith('.') || spec.startsWith('nsh/') || allowedBare.has(spec)) continue
        const firstSeg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
        // nsh.json dependencies 中声明的 nshm 包允许（由 project.allowedPackageDeps 提供）
        if (project.allowedPackageDeps && project.allowedPackageDeps.has(firstSeg)) continue
        if (bannedModules.has(spec) || bannedModules.has(firstSeg) || (!spec.startsWith('.') && (spec === 'react' || spec.startsWith('react-') || spec.startsWith('node:')))) {
          findings.push({
            ruleId: 'code/no-dom-node-react-imports',
            message: `TSX 不应导入模块 "${spec}"。NSH TSX 没有 DOM/React/Node 内置模块，原语从 nsh、基础组件从 nsh/base、标准模块用许可的 11 个模块。`,
            location: u.loc(imp.importNode),
            evidence: { specifier: spec, quote: 'TSX 没有 DOM、Node 或 npm UI' },
          })
        }
      }
      // window/document/localStorage 标识符检查（排除属性名 xxx.document 与本地变量声明同名遮蔽的保守判断）
      for (const idNode of walkCollect(u.parsed.sf, (n) => ts.isIdentifier(n) && ['window', 'document', 'localStorage'].includes(n.text))) {
        const parent = idNode.parent
        if (ts.isPropertyAccessExpression(parent) && parent.name === idNode) continue
        if (ts.isPropertyAssignment(parent) && parent.name === idNode) continue
        if (ts.isBindingElement(parent) || ts.isParameter(parent) || ts.isVariableDeclaration(parent)) continue
        findings.push({
          ruleId: 'code/no-dom-node-react-imports',
          message: `使用了浏览器 DOM 全局 \`${idNode.text}\`。NSH 原生视图没有 DOM，运行期会抛错。`,
          location: u.loc(idNode),
          evidence: { globalName: idNode.text },
          fix: { suggestion: '布局/尺寸用 windowSize()、onLayout 或 nsh/desktop 窗口 API；存储用 nsh 的 Storage。' },
        })
      }
    }
    return findings
  },
}

function walkCollect(node, pred) {
  const out = []
  const visit = (n) => {
    if (pred(n)) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(node)
  return out
}

import { findStronglyConnectedCycles, resolveLocalImport } from '../../static/project-graph.mjs'

function computeModuleGraph(units, project) {
  const graph = new Map()
  const importLocs = new Map()
  const fileSet = project.fileSet
  for (const u of units) {
    if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
    const deps = new Set()
    for (const imp of u.imports) {
      const target = resolveLocalImport(u.relPath, imp.specifier, fileSet)
      if (!target || target === u.relPath) continue
      deps.add(target)
      if (!importLocs.has(u.relPath + '->' + target)) importLocs.set(u.relPath + '->' + target, { u, imp, target, impName: imp.names.join(', ') || imp.specifier })
    }
    graph.set(u.relPath, deps)
  }
  return { graph, importLocs }
}

export { isFeaturePageUnit, computeModuleGraph, findStronglyConnectedCycles }
