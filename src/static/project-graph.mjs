import path from 'node:path'
import { ts } from './ts-parse.mjs'

/**
 * 解析 import specifier 到项目内相对路径（不带扩展名目标也可匹配 .ts/.tsx/index.ts）。
 */
export function resolveLocalImport(fromFileRel, specifier, allFileSet) {
  if (!specifier.startsWith('.')) return null
  const baseDir = path.posix.dirname(fromFileRel)
  const joined = path.posix.normalize(path.posix.join(baseDir, specifier))
  const candidates = [
    joined,
    `${joined}.tsx`,
    `${joined}.ts`,
    `${joined}.jsx`,
    `${joined}.js`,
    `${joined}/index.tsx`,
    `${joined}/index.ts`,
  ]
  for (const c of candidates) {
    if (allFileSet.has(c)) return c
  }
  return null
}

/** 收集文件的运行时 import（排除 import type 与纯类型命名导入），返回 [{ specifier, clauseNode, importNode, isTypeOnly, names }]。 */
export function collectImports(sf) {
  const out = []
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st)) continue
    const specifier = ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : ''
    const clause = st.importClause
    const isTypeOnly = Boolean(clause?.isTypeOnly)
    const names = []
    const localNames = []
    if (clause?.namedBindings) {
      const nb = clause.namedBindings
      if (ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          if (!el.isTypeOnly) {
            names.push(el.propertyName ? el.propertyName.text : el.name.text)
            localNames.push(el.name.text)
          }
        }
      } else if (ts.isNamespaceImport(nb)) {
        names.push(nb.name.text + '.*')
        localNames.push(nb.name.text)
      }
    }
    out.push({ specifier, importNode: st, isTypeOnly, names, localNames, defaultName: clause?.name?.text || null })
  }
  return out
}

export function classifyModuleLayer(relFile, entryRel) {
  const p = relFile.replace(/\\/g, '/')
  if (relFile === entryRel || /(^|\/)App\.tsx$/.test(p)) return 'shell'
  if (/(^|\/)pages\//.test(p) || /(^|\/)screens\//.test(p)) return 'page'
  if (/(^|\/)(ui)\//.test(p)) return 'ui'
  if (/(^|\/)components\//.test(p)) return 'component'
  if (/(^|\/)store\.ts$|(^|\/)stores\//.test(p)) return 'store'
  if (/(^|\/)(theme|tokens)(\/|\.)/.test(p)) return 'theme'
  if (/(^|\/)nsh\/base/.test(p)) return 'base'
  return 'other'
}

/** 判断文件是否是 theme/token 定义文件（用于豁免裸色字面量等定义层检查）。 */
export function isThemeDefinitionFile(relFile, themeFileRel = null) {
  const p = relFile.replace(/\\/g, '/')
  if (themeFileRel && p === themeFileRel) return true
  return /(^|\/)(theme|themes|tokens|design-tokens)(\/|\.|$)/i.test(p)
}

/** 判断文件是否是 ui 层文件。 */
export function isUiLayerFile(relFile, uiDirs = ['ui', 'src/ui']) {
  const p = relFile.replace(/\\/g, '/')
  return uiDirs.some((d) => p === d || p.startsWith(`${d}/`))
}

export function isStoreFile(relFile) {
  const p = relFile.replace(/\\/g, '/')
  return /(^|\/)store\.ts$/.test(p) || /(^|\/)stores\/.+\.ts$/.test(p)
}

export function isTestFile(relFile) {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(relFile)
}

/** Tarjan 强连通分量算法：找出依赖图里节点数 >1 的环，返回每个环的节点数组。 */
export function findStronglyConnectedCycles(graph) {
  let index = 0
  const stack = []
  const onStack = new Set()
  const indices = new Map()
  const lowlink = new Map()
  const cycles = []

  function strongconnect(v) {
    indices.set(v, index)
    lowlink.set(v, index)
    index++
    stack.push(v)
    onStack.add(v)
    for (const w of graph.get(v) || []) {
      if (!indices.has(w)) {
        strongconnect(w)
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)))
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)))
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const component = []
      let w
      do {
        w = stack.pop()
        onStack.delete(w)
        component.push(w)
      } while (w !== v)
      if (component.length > 1) cycles.push(component.sort())
    }
  }

  for (const v of [...graph.keys()].sort()) {
    if (!indices.has(v)) strongconnect(v)
  }
  return cycles.sort((a, b) => (a.join(',') < b.join(',') ? -1 : 1))
}
