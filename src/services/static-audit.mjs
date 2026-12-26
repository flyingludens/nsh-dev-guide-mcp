import fs from 'node:fs'
import path from 'node:path'
import { parseSource, collectLocalStringConsts, ts } from '../static/ts-parse.mjs'
import { parseRustFile } from '../static/rust-parse.mjs'
import {
  collectImports, isTestFile, isThemeDefinitionFile, classifyModuleLayer,
  resolveLocalImport, findStronglyConnectedCycles,
} from '../static/project-graph.mjs'
import { walkSourceFiles } from '../infra/fs-walk.mjs'
import { getDefaultPolicy, getRuleById, loadCatalog } from '../rules/registry.mjs'
import { mergeAndSortFindings } from '../domain/finding.mjs'
import { importsStructureRules, computeModuleGraph } from '../rules/tsx-rules/imports-structure.mjs'
import { reactivityStateRules } from '../rules/tsx-rules/reactivity-state.mjs'
import { jsxListsPropsRules } from '../rules/tsx-rules/jsx-lists-props.mjs'
import { stylingNamingApiRules } from '../rules/tsx-rules/styling-naming-api.mjs'
import { rustRules, rustAllowCheck } from '../rules/rust-rules.mjs'
import { manifestRules, inspectMotionInventory } from '../rules/manifest-rules.mjs'
import { collectTypeDecls, resolvePropsFields } from '../static/ts-types-lite.mjs'
import { behaviorCopyMotionRules } from '../rules/tsx-rules/behavior-copy-motion.mjs'
import { uiGlassMiscRules } from '../rules/tsx-rules/ui-glass-misc.mjs'
import { rustExtraRules } from '../rules/rust-extra-rules.mjs'
import { manifestProjectRules } from '../rules/manifest-project-rules.mjs'
import { staticRemainingRules } from '../rules/static-remaining-rules.mjs'

// 单文件内 @ts-ignore / as never 检测 + Rust 宽泛 allow（同属一条抑制纪律规则）
const suppressChecksRule = (units) => {
  const findings = [...rustAllowCheck(units)]
  for (const u of units) {
    if (u.lang !== 'tsx' || isTestFile(u.relPath)) continue
    const sf = u.parsed.sf
    const text = u.text
    for (const m of text.matchAll(/@ts-ignore|@ts-nocheck/g)) {
      const pos = m.index
      // 排除行内已有 nsh-audit-allow 豁免（由后处理统一处理）
      findings.push({
        ruleId: 'code/no-broad-allow-or-ts-ignore',
        sharedGroup: 'ts-ignore',
        message: `源码使用了 \`${m[0]}\` 压制类型检查。指南与官方 skill 要求不要静默忽略 prop/类型错误（不存在 prop 会运行期失效）；请按 .nsh/types 修正类型。`,
        location: u.locPos(pos),
        evidence: { directive: m[0] },
      })
    }

    for (const n of collectTsNodes(sf, (x) => ts.isAsExpression(x) && x.type.kind === ts.SyntaxKind.NeverKeyword)) {
      if (!insideJsxAttribute(n)) continue
      findings.push({
        ruleId: 'code/no-broad-allow-or-ts-ignore',
        sharedGroup: 'ts-ignore',
        message: '在 JSX 属性里使用了 `as never` 强转，说明传入了该元素并不存在的 prop 类型；请按 .nsh/types 声明改成合法 prop。',
        location: u.loc(n),
        evidence: { expr: n.getText(sf) },
      })
    }
  }
  return findings
}

function collectTsNodes(node, pred) {
  const out = []
  const visit = (n) => {
    if (pred(n)) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(node)
  return out
}

function insideJsxAttribute(node) {
  let cur = node.parent
  while (cur) {
    if (ts.isJsxAttribute(cur)) return true
    if (ts.isStatement(cur)) return false
    cur = cur.parent
  }
  return false
}

// 依赖只向下 + 循环依赖规则（跨文件）
const layerGraphRule = (units, project) => {
  const findings = []
  const { graph, importLocs } = computeModuleGraph(units, project)
  const layerRank = { shell: 0, page: 1, store: 3, component: 3, ui: 3, theme: 4, other: 3 }

  for (const [key, info] of importLocs) {
    void key
    const { u, imp, target, impName } = info
    const fromLayer = classifyModuleLayer(u.relPath, project.entryRel)
    const toLayer = classifyModuleLayer(target, project.entryRel)
    let violation = null
    if (fromLayer !== 'shell' && toLayer === 'shell') violation = '上层/下层模块反向依赖了 App Shell 入口（入口只应组合页面）'
    else if (fromLayer === 'page' && toLayer === 'page') {
      // page A 直接 import page B 的内部文件（非公共 index）视作跨页私有耦合
      const targetDir = path.posix.dirname(target)
      const fromDir = path.posix.dirname(u.relPath)
      if (targetDir !== fromDir && !/(^|\/)index\.(tsx?|jsx?)$/.test(target)) violation = '页面直接导入了另一个页面的内部文件而非通过 store/路由参数协调'
    } else if ((fromLayer === 'ui' || fromLayer === 'component') && toLayer === 'page') {
      violation = '通用组件/ui 反向依赖了具体页面'
    } else if (fromLayer === 'store' && (toLayer === 'page' || toLayer === 'component' || toLayer === 'ui' || toLayer === 'shell')) {
      violation = 'store 依赖了视图/页面层，造成依赖方向倒置'
    } else if ((toLayer !== 'ui' && toLayer !== 'component') && false) {
      void layerRank
    }
    if (violation) {
      findings.push({
        ruleId: 'code/layer-downward-dependencies',
        message: `${u.relPath} → ${target}（导入 ${impName}）：${violation}。`,
        location: u.loc(imp.importNode),
        evidence: { from: u.relPath, to: target, fromLayer, toLayer },
        fix: { suggestion: '让依赖沿 App Shell → pages/ → store/components/ui → nsh/base 方向流动，跨页共享状态放 store。' },
      })
    }
  }

  const cycles = findStronglyConnectedCycles(graph)
  for (const cyc of cycles) {
    const first = cyc[0]
    const info = [...importLocs.values()].find((x) => x.u.relPath === first && cyc.includes(x.target))
    const anchorUnit = units.find((u) => u.relPath === first)
    findings.push({
      ruleId: 'code/layer-downward-dependencies',
      message: `模块依赖出现循环引用环：${cyc.join(' → ')} → ${first}。无环依赖让模块边界与状态归属清晰可推理。`,
      location: info ? info.u.loc(info.imp.importNode) : anchorUnit ? anchorUnit.loc(anchorUnit.parsed.sf) : {},
      evidence: { cycle: cyc },
    })
  }
  return findings
}

// DESIGN.md 动效清单规则（项目级）
const motionInventoryProjectRule = (units, project) => {
  if (project.isSingleSnippet) return [] // 单片段预检不要求整个项目的 DESIGN.md
  const policy = project.policy
  const md = project.designMdText || null
  const hasInteractiveUi = units.some((u) => u.lang === 'tsx' && !isTestFile(u.relPath) && /\bonPress\s*=/.test(u.text))
  if (!md && !hasInteractiveUi) return []
  if (!policy.motionInventoryRequired && !md) return []
  const inspected = inspectMotionInventory(md)
  if (inspected.ok) return []
  return inspected.issues.map((issue) => ({
    ruleId: 'design/motion-inventory-required',
    severity: policy.motionInventoryRequired === false ? 'warn' : 'error',
    message: `动效清单检查未通过：${issue.message}`,
    location: { file: project.designMdRel || 'DESIGN.md', line: 1, column: 1 },
    locationKind: md ? 'exact' : 'candidate',
    evidence: { kind: issue.kind, parsedRows: inspected.parsedRows, coveredCategories: inspected.coveredCategories },
    fix: { suggestion: '在 DESIGN.md 中补充「动效清单」表格（列：状态变化类别 | 工具与 token | 减少动态效果下的行为），覆盖 9 类变化，不能只写淡入。' },
  }))
}

// theme light/dark 配置规则（项目级，读取 theme 文件 JSON）
const themeLightDarkRule = (units, project) => {
  if (!project.themeJsonObjects || !project.themeJsonObjects.length) return []
  const out = []
  for (const { label, obj, relPath } of project.themeJsonObjects) {
    const issues = []
    // cssVars.light/dark 与 tailwind.colors light/dark 结构
    if (obj.cssVars) {
      const l = obj.cssVars.light || {}
      const d = obj.cssVars.dark || {}
      for (const k of Object.keys(l)) {
        if (!k.startsWith('--')) continue
        const v = typeof l[k] === 'string' ? l[k] : ''
        if (/^#|^rgb|^hsl/.test(v) && !(k in d)) issues.push({ token: k, missing: 'dark' })
      }
      for (const k of Object.keys(d)) {
        if (!k.startsWith('--')) continue
        const v = typeof d[k] === 'string' ? d[k] : ''
        if (/^#|^rgb|^hsl/.test(v) && !(k in l)) issues.push({ token: k, missing: 'light' })
      }
    }
    const colors = obj.colors || (obj.tailwind && obj.tailwind.colors)
    if (colors && typeof colors === 'object') {
      for (const [role, val] of Object.entries(colors)) {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          if (('light' in val || 'dark' in val) && !('500' in val)) {
            if (!('light' in val)) issues.push({ token: role, missing: 'light' })
            if (!('dark' in val)) issues.push({ token: role, missing: 'dark' })
          }
        }
      }
    }
    for (const issue of issues) {
      out.push({
        ruleId: 'design/tokens-light-dark',
        message: `主题颜色 token \`${issue.token}\` 缺少 ${issue.missing} 值（${label}）。自定义语义色必须同时给出浅色与深色两套值。`,
        location: relPath ? { file: relPath, line: 1, column: 1 } : {},
        evidence: issue,
      })
    }
  }
  return out
}

// ui/base 映射（ui 封装映射补）与图标符号检查留在 probe/M4 扩充；这里是已实现的静态检测器全集
function combineDetectors(...fns) {
  return (units, project) => fns.flatMap((fn) => {
    const r = fn(units, project)
    return Array.isArray(r) ? r : (r.findings || [])
  })
}

const themeTokenTsxRule = (units, project) =>
  (stylingNamingApiRules['design/color-semantic-only'](units, project) || []).map((f) => ({
    ...f,
    ruleId: 'code/theme-token-source',
    sharedGroup: 'raw-color',
    relatedRuleIds: ['design/color-semantic-only'],
  }))

export const STATIC_DETECTORS = {
  ...importsStructureRules,
  ...reactivityStateRules,
  ...jsxListsPropsRules,
  ...stylingNamingApiRules,
  ...behaviorCopyMotionRules,
  ...uiGlassMiscRules,
  ...rustRules,
  ...manifestRules,
  'code/theme-token-source': combineDetectors(themeTokenTsxRule, rustExtraRules['code/theme-token-source-rust-part']),
  'design/press-feedback-required': combineDetectors(uiGlassMiscRules['design/press-feedback-required'], rustExtraRules['code/press-feedback-rust-part']),
  'design/variant-state-tokens-complete': combineDetectors(uiGlassMiscRules['design/variant-state-tokens-complete'], rustExtraRules['code/variant-states-rust-part']),
  'code/public-api-docs-complete': combineDetectors(behaviorCopyMotionRules['code/public-api-docs-complete'], rustExtraRules['code/public-api-docs-rust-part']),
  'design/motion-duration-token-and-budget': combineDetectors(behaviorCopyMotionRules['design/motion-duration-token-and-budget'], rustExtraRules['code/motion-duration-rust-part']),
  'design/motion-gesture-spring-velocity-and-tools': combineDetectors(behaviorCopyMotionRules['design/motion-gesture-spring-velocity-and-tools'], rustExtraRules['code/motion-gesture-rust-part']),
  ...manifestProjectRules,
  'code/tsx-unit-choice-plain-vs-persistent': staticRemainingRules['code/tsx-unit-choice-plain-vs-persistent'],
  'design/submit-inflight-and-error-near': staticRemainingRules['design/submit-inflight-and-error-near'],
  'design/tabular-nums-numbers': staticRemainingRules['design/tabular-nums-numbers'],
  'design/ai-api-verified-and-typed': staticRemainingRules['design/ai-api-verified-and-typed'],
  'design/motion-reduce-compliance': staticRemainingRules['design/motion-reduce-compliance-static'],
  'design/liquid-glass-window-material-base': staticRemainingRules['design/liquid-glass-window-material-static'],
  'code/no-broad-allow-or-ts-ignore': suppressChecksRule,
  'code/layer-downward-dependencies': layerGraphRule,
  'design/motion-inventory-required': motionInventoryProjectRule,
  'design/tokens-light-dark': themeLightDarkRule,
  'code/test-strategy-behavior-and-selectors': testStrategyRule,
}

function testStrategyRule(units) {
  const findings = []
  const INTERACTION_RE = /\b(press|type|scroll|submit|longPress|drag|dragAndHold|back|rightClick|hover|chooseMenuItem)\s*\(|keyboard\.press\s*\(/
  for (const u of units) {
    if (u.lang !== 'tsx' || !isTestFile(u.relPath)) continue
    if (!u.imports.some((im) => im.specifier === 'nsh/test')) continue
    const sf = u.parsed.sf
    // 找 test('...', async () => {...}) 调用块
    for (const call of collectTsNodes(sf, (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'test')) {
      const args = call.arguments
      const titleNode = args[0]
      const bodyFn = args[1]
      if (!titleNode || !bodyFn || !ts.isStringLiteral(titleNode) || !ts.isFunctionLike(bodyFn)) continue
      const bodyText = bodyFn.body.getText(sf)
      if (!/\bopen\s*\(/.test(bodyText)) continue
      if (INTERACTION_RE.test(bodyText)) continue
      if (/smoke|冒烟|启动|首帧|mounts|renders without/i.test(titleNode.text)) continue
      findings.push({
        ruleId: 'code/test-strategy-behavior-and-selectors',
        message: `测试 "${titleNode.text}" 用 open() 打开了应用却没有任何按压/输入/滚动/键盘交互，只验证了静态画面或初始文本。指南要求交互组件测试验证语义契约（按角色/标签操作并断言结果）。`,
        location: u.loc(titleNode),
        evidence: { testName: titleNode.text },
        fix: { suggestion: '补上 await app.press("role:button[...]") / app.type / app.keyboard.press 等交互，并用结果文本或 AX 状态断言行为。' },
      })
    }
    // 测试中直接 network:'live' 依赖真实外网
    for (const prop of collectTsNodes(sf, (n) => ts.isPropertyAssignment(n) && n.name.getText(sf) === 'network' && ts.isStringLiteral(n.initializer) && n.initializer.text === 'live')) {
      findings.push({
        ruleId: 'code/test-strategy-behavior-and-selectors',
        message: '测试配置使用了 `network: "live"` 直接打真实网络。测试策略建议用 network 路由桩模拟响应，避免外网波动导致测试不稳定。',
        location: u.loc(prop),
        evidence: { pattern: 'network: "live"' },
      })
    }
  }
  return findings
}

export function implementedStaticRuleIds() {
  const validIds = getRuleIdSet()
  return Object.keys(STATIC_DETECTORS).filter((id) => typeof STATIC_DETECTORS[id] === 'function' && validIds.has(id))
}

function getRuleIdSet() {
  return new Set(loadCatalog().map((r) => r.id))
}

function globToRegExp(glob) {
  const escaped = String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '<<<GLOBSTAR>>>').replace(/\*/g, '[^/]*').replace(/<<<GLOBSTAR>>>/g, '.*')
  return new RegExp(`^${escaped}$`)
}

function buildProjectIndex(relFiles, options, mergedPolicy) {
  const fileSet = new Set(relFiles)
  const nshJson = options.nshJson || null
  const themeKey = nshJson?.theme
  const themeFileRel = options.themeFileRel || (typeof themeKey === 'string' ? path.posix.normalize(themeKey.replace(/\\/g, '/')) : 'theme.json')
  const exemptRegs = (mergedPolicy.exemptGlobs || []).map(globToRegExp)
  return {
    fileSet,
    relFiles: [...relFiles],
    targets: options.targets || nshJson?.targets || [],
    scopeMode: options.scopeMode || (options.scope === 'library' ? 'library' : undefined),
    nshJson,
    themeFileRel,
    entryRel: options.entryRel || nshJson?.entry || 'App.tsx',
    uiDirs: options.uiDirs || mergedPolicy.uiDirs || ['ui', 'src/ui'],
    policy: mergedPolicy,
    isSingleSnippet: options.isSingleSnippet !== undefined ? options.isSingleSnippet : !nshJson,
    allowedPackageDeps: new Set(Object.keys(nshJson?.dependencies || {})),
    designMdText: options.designMdText ?? null,
    designMdRel: options.designMdRel || 'DESIGN.md',
    themeJsonObjects: options.themeJsonObjects || [],
    exemptFile(relPath) {
      return exemptRegs.some((re) => re.test(relPath))
    },
  }
}

function prepareUnits(rawFiles, options, mergedPolicy, project) {
  const roleHints = options.roleHints || {}
  const singleRoleHint = options.roleHint || null
  const units = []
  for (const f of rawFiles) {
    const relPath = f.path.replace(/\\/g, '/')
    const text = String(f.text ?? '')
    if (relPath.endsWith('.rs')) {
      const rust = parseRustFile(relPath, text)
      units.push({
        relPath, text, lang: 'rust', rust,
        roleHint: roleHints[relPath] || singleRoleHint,
        loc: (node) => rust.nodeLoc(node),
        locPos: (pos) => ({ file: relPath, ...rust.lineCol(pos) }),
      })
    } else if (/\.[cm]?[jt]sx?$/.test(relPath)) {
      const parsed = parseSource(relPath, text)
      const constMap = collectLocalStringConsts(parsed.sf)
      const imports = collectImports(parsed.sf)
      const shadowedGlobals = computeShadowedGlobals(parsed.sf, imports)
      const listItemHasNoKeyHint = computeListKeyFallbackHints(parsed.sf, constMap)
      units.push({
        relPath, text, lang: 'tsx', parsed, constMap, imports, shadowedGlobals, listItemHasNoKeyHint,
        roleHint: roleHints[relPath] || singleRoleHint,
        loc: (node) => ({ file: relPath, ...parsed.nodeLoc(node) }),
        locPos: (pos) => ({ file: relPath, ...parsed.lineCol(pos) }),
      })
    }
  }
  return units
}

function computeShadowedGlobals(sf, imports) {
  const shadowed = new Set()
  const declaredNames = new Set()
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) declaredNames.add(st.name.text)
    if (ts.isClassDeclaration(st) && st.name) declaredNames.add(st.name.text)
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) declaredNames.add(d.name.text)
    }
  }
  for (const name of ['If', 'Each', 'List', 'View']) {
    if (declaredNames.has(name)) shadowed.add(name)
  }
  for (const imp of imports) {
    // 从 nsh 导入的 View/List 仍是官方组件；从其他模块导入同名则遮蔽全局
    if (imp.specifier !== 'nsh' && imp.names.includes('If')) shadowed.add('If')
    if (imp.specifier !== 'nsh' && imp.names.includes('Each')) shadowed.add('Each')
    if (imp.specifier !== 'nsh' && imp.names.includes('List')) shadowed.add('List')
    if (imp.specifier !== 'nsh' && imp.names.includes('View')) shadowed.add('View')
  }
  return shadowed
}

function computeListKeyFallbackHints(sf, constMap) {
  const hints = new Map()
  // 仅对 each={[{...}, ...]} 字面量数组能明确看出元素既无 id 也无 key 时给出标记（其余交给类型推断运行时/保守跳过）
  const visit = (n) => {
    if (ts.isJsxSelfClosingElement(n) || ts.isJsxElement(n)) {
      const tag = ts.isJsxElement(n) ? n.openingElement.tagName.getText() : n.tagName.getText()
      if (tag === 'List') {
        const attrs = (ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes).properties
        const eachAttr = attrs.find((a) => ts.isJsxAttribute(a) && a.name.getText() === 'each')
        if (eachAttr && eachAttr.initializer && ts.isJsxExpression(eachAttr.initializer) && eachAttr.initializer.expression && ts.isArrayLiteralExpression(eachAttr.initializer.expression)) {
          const elems = eachAttr.initializer.expression.elements.filter(ts.isObjectLiteralExpression)
          if (elems.length > 0 && elems.length === eachAttr.initializer.expression.elements.length) {
            const allLackKey = elems.every((obj) => !obj.properties.some((p) => ts.isPropertyAssignment(p) && ['id', 'key'].includes(p.name.getText())))
            if (allLackKey) hints.set(n, true)
          }
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return hints
}

/** 行内注释 `// nsh-audit-allow[: ruleId]` 抑制（统计 suppressedCount 公开，不悄悄吞掉）。 */
function applyInlineSuppressions(findings, units, policy) {
  if (policy.allowInlineSuppressions === false) return { findings, suppressedCount: 0 }
  const byFile = new Map(units.map((u) => [u.relPath, u]))
  const kept = []
  let suppressedCount = 0
  for (const f of findings) {
    const file = f.location?.file
    const line = f.location?.line
    const u = file ? byFile.get(file) : null
    if (!u || !line) { kept.push(f); continue }
    const lines = u.text.split(/\r?\n/)
    const current = lines[line - 1] || ''
    const above = line >= 2 ? lines[line - 2] : ''
    const hit = [current, above].find((l) => l.includes('nsh-audit-allow'))
    if (hit) {
      const m = hit.match(/nsh-audit-allow:\s*([a-z0-9/_-]+)/i)
      if (!m || m[1] === f.ruleId || f.ruleId.endsWith(m[1])) {
        suppressedCount++
        continue
      }
    }
    kept.push(f)
  }
  return { findings: kept, suppressedCount }
}

/**
 * 静态审计核心（纯内存输入 files:[{path,text}]，不读写用户目录）：
 * 被 `guide_check_code` 与项目级静态审计共同调用，保证开发期检查与最终审计同一套规则。
 */
export function runStaticOnFiles(rawFiles, options = {}) {
  const basePolicy = getDefaultPolicy()
  const mergedPolicy = { ...basePolicy, ...(options.policy || {}) }
  const relFiles = rawFiles.map((f) => String(f.path).replace(/\\/g, '/'))
  const project = buildProjectIndex(relFiles, options, mergedPolicy)
  const units = prepareUnits(rawFiles, options, mergedPolicy, project)

  let detectorEntries = Object.entries(STATIC_DETECTORS)
  const requestedRuleIds = Array.isArray(options.ruleIds) && options.ruleIds.length ? options.ruleIds : null
  if (requestedRuleIds) {
    const reqSet = new Set(requestedRuleIds)
    detectorEntries = detectorEntries.filter(([id]) => reqSet.has(id))
  }
  if (options.scope && options.scope !== 'all') {
    const guide = options.scope === 'design' ? 'design' : options.scope === 'coding' ? 'coding' : null
    if (guide) detectorEntries = detectorEntries.filter(([id]) => getRuleById(id)?.guide === guide)
  }

  project.hasDesktopModuleImport = units.some((u) => u.imports && u.imports.some((im) => im.specifier === 'nsh/desktop'))
  const findingsPerRule = new Map()
  for (const [ruleId, fn] of detectorEntries) {
    const meta = getRuleById(ruleId)
    if (!meta) throw new Error(`内部错误：STATIC_DETECTORS 注册了台账中不存在的规则 ${ruleId}`)
    const rawOut = fn(units, project) || []
    const isPlainArr = Array.isArray(rawOut)
    const rawFindings = isPlainArr ? rawOut : (rawOut.findings || [])
    const applicable = isPlainArr ? true : rawOut.applicable !== false
    const enriched = rawFindings.map((f) => {
      const loc = f.location || {}
      // 若规则只给了 line/column（片段场景），补上当前文件路径
      let finalLoc = loc.file ? loc : (loc.line !== undefined ? { ...loc, file: f.fallbackFile || project.lastSingleFileRel || singleFileFallback(relFiles) } : loc)
      if (finalLoc.line === undefined && f.locationKind !== 'runtime-node') finalLoc = { ...finalLoc, line: 1, column: 1 }
      return {
        title: meta.title,
        level: meta.level,
        mode: meta.mode,
        guide: meta.guide === 'both' ? ['design', 'coding'] : [meta.guide],
        ...f,
        ruleId: f.ruleId || ruleId,
        severity: f.severity || meta.severity || 'warn',
        origin: f.origin || (units.some((u) => u.lang === 'rust' && f.location?.file === u.relPath) ? 'ast-rust' : meta.engine.startsWith('ast') ? meta.engine : meta.engine),
        location: finalLoc,
      }
    })
    findingsPerRule.set(ruleId, { findings: enriched, applicable, reason: isPlainArr ? undefined : rawOut.reason, details: isPlainArr ? undefined : { foundGallery: rawOut.foundGallery } })
  }

  const allPreSuppress = [...findingsPerRule.values()].flatMap((v) => v.findings)
  const { findings: afterSuppress, suppressedCount } = applyInlineSuppressions(allPreSuppress, units, mergedPolicy)
  // 合并时保留各规则原始计数供 coverage 使用
  const merged = mergeAndSortFindings(afterSuppress)
  const findings = merged.map((f) => {
    const primaryMeta = getRuleById(f.ruleId)
    return {
      level: primaryMeta?.level || f.level,
      mode: primaryMeta?.mode || f.mode,
      guide: primaryMeta ? [primaryMeta.guide] : f.guide,
      ...f,
    }
  })

  const implementedIds = new Set(Object.keys(STATIC_DETECTORS))
  const targetCatalogIds = requestedRuleIds || loadCatalog().map((r) => r.id).filter((id) => implementedIds.has(id))
  const coverage = targetCatalogIds.map((rid) => {
    const meta = getRuleById(rid)
    if (!implementedIds.has(rid)) {
      return { ruleId: rid, status: 'notCovered', findingsCount: 0, reason: '该规则的静态检测器尚未在本阶段实现（未检查不等于通过）' }
    }
    // 被 scope/ruleIds 过滤掉的不在本次执行中
    const ran = detectorEntries.some(([id]) => id === rid)
    if (!ran) return { ruleId: rid, status: 'notCovered', findingsCount: 0, reason: '不在本次 scope/ruleIds 过滤范围内' }
    const entryInfo = findingsPerRule.get(rid) || { findings: [], applicable: true }
    if (!entryInfo.applicable) {
      return { ruleId: rid, mode: meta?.mode, status: 'not-applicable', findingsCount: 0, reason: entryInfo.reason || '当前项目/场景不适用本规则' }
    }
    const directCount = entryInfo.findings.length
    // 若此规则仅作为其他 sharedGroup 主规则的 related 出现，也要把主规则命中计入（避免合并后它看似没抓到）
    const viaMerge = afterSuppress.filter((f) => f.ruleId === rid || (f.relatedRuleIds || []).includes(rid)).length
    const count = Math.max(directCount, viaMerge)
    return {
      ruleId: rid,
      mode: meta?.mode || 'auto',
      status: count > 0 ? 'violated' : 'passed',
      findingsCount: count,
      ...(entryInfo.details && entryInfo.details.foundGallery ? { details: entryInfo.details } : {}),
    }
  })

  const errorCount = findings.filter((f) => f.severity === 'error').length
  const warnCount = findings.filter((f) => f.severity === 'warn').length
  return {
    mode: 'static',
    findings,
    summary: {
      totalFindings: findings.length,
      errors: errorCount,
      warnings: warnCount,
      info: findings.filter((f) => f.severity === 'info').length,
      filesScanned: units.length,
      rulesExecuted: coverage.filter((c) => c.status === 'passed' || c.status === 'violated').length,
      rulesViolated: coverage.filter((c) => c.status === 'violated').length,
      rulesPassed: coverage.filter((c) => c.status === 'passed').length,
      suppressedInline: suppressedCount,
      proxyFindings: findings.filter((f) => f.mode === 'proxy').length,
    },
    coverage,
    rulesNotImplementedInStaticEngine: requestedRuleIds ? requestedRuleIds.filter((id) => !implementedIds.has(id)) : [],
    hasErrorFindings: errorCount > 0,
  }
}

function singleFileFallback(relFiles) {
  return relFiles.length === 1 ? relFiles[0] : undefined
}

/** 读取真实 NSH 项目目录并执行静态规则（供 CLI 项目级静态审计使用；不写任何文件到项目内）。 */
export function runStaticProjectAudit(projectPath, options = {}) {
  const root = path.resolve(projectPath)
  if (!fs.existsSync(root)) throw Object.assign(new Error(`项目路径不存在：${root}`), { code: 'ERR_INVALID_PARAMS' })
  const relFiles = walkSourceFiles(root, { extensions: ['.ts', '.tsx', '.js', '.jsx', '.rs', '.json', '.md'], includeTests: true })
  const rawFiles = relFiles.map((rel) => ({ path: rel, text: fs.readFileSync(path.join(root, rel), 'utf8') }))

  let nshJson = null
  let nshJsonRel = null
  // 找 nsh.json（根目录或最近子目录）
  if (fs.existsSync(path.join(root, 'nsh.json'))) {
    nshJsonRel = 'nsh.json'
    nshJson = JSON.parse(fs.readFileSync(path.join(root, 'nsh.json'), 'utf8'))
  } else {
    const found = relFiles.find((r) => r.endsWith('nsh.json') && r.split('/').length === 2)
    if (found) {
      nshJsonRel = found
      nshJson = JSON.parse(fs.readFileSync(path.join(root, found), 'utf8'))
    }
  }

  let designMdText = null
  let designMdRel = 'DESIGN.md'
  if (fs.existsSync(path.join(root, 'DESIGN.md'))) designMdText = fs.readFileSync(path.join(root, 'DESIGN.md'), 'utf8')
  else if (nshJsonRel) {
    const alt = path.join(path.dirname(path.join(root, nshJsonRel)), 'DESIGN.md')
    if (fs.existsSync(alt)) {
      designMdText = fs.readFileSync(alt, 'utf8')
      designMdRel = nshJsonRel.replace(/nsh\.json$/, 'DESIGN.md')
    }
  }

  // theme 文件读取（json）
  const themeJsonObjects = []
  if (nshJson) {
    if (typeof nshJson.theme === 'string') {
      const baseDir = path.posix.dirname(nshJsonRel || 'nsh.json')
      const tRel = path.posix.join(baseDir === '.' ? '' : baseDir, nshJson.theme)
      if (fs.existsSync(path.join(root, tRel)) && tRel.endsWith('.json')) {
        themeJsonObjects.push({ label: nshJson.theme, obj: JSON.parse(fs.readFileSync(path.join(root, tRel), 'utf8')), relPath: tRel })
      }
    }
    if (nshJson.tailwind) themeJsonObjects.push({ label: 'nsh.json tailwind', obj: { colors: nshJson.tailwind.colors || {} }, relPath: nshJsonRel })
  }

  return runStaticOnFiles(rawFiles, {
    nshJson,
    entryRel: nshJson?.entry ? path.posix.join(path.posix.dirname(nshJsonRel || 'nsh.json') === '.' ? '' : path.posix.dirname(nshJsonRel || 'nsh.json'), nshJson.entry) : undefined,
    designMdText,
    designMdRel,
    themeJsonObjects,
    isSingleSnippet: false,
    ...options,
  })
}
