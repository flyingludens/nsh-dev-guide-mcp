import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildGuidanceBrief } from '../../src/services/guidance-service.mjs'
import { runStaticProjectAudit, runStaticOnFiles } from '../../src/services/static-audit.mjs'
import { collectUiSamplePlans } from '../../src/probes/component-matrix.mjs'
import { mergeOverridesIntoPlan } from '../../src/probes/sample-props.mjs'
import { callTool } from '../../src/services/mcp-tools.mjs'
import { loadCatalog } from '../../src/rules/registry.mjs'

test('guide_advise 新项目默认：返回完整官方样式/编码方案、TSX 默认语言决策与 9 个实测起步文件', () => {
  const b = buildGuidanceBrief({ goal: '从零开发一个新的笔记应用' })
  assert.equal(b.projectStage, 'new')
  assert.ok(b.headlineDirectives.length >= 4)
  assert.equal(b.officialCodingScheme.languageDecision.defaultForNewApps, 'ts')
  assert.equal(b.officialCodingScheme.languageDecision.recommendedTemplate, 'ts')
  assert.ok(b.officialCodingScheme.directoryTreeTsx.includes('ui/'))
  assert.ok(b.officialCodingScheme.newProjectSequence.length >= 6)

  const s = b.officialStyleScheme
  assert.ok(s.coreTruthForAi.length > 20)
  assert.ok(s.componentSources.wrapPairingTable || s.componentSources.uiComponentContract.wrapPairingTable)
  assert.equal((s.componentSources.uiComponentContract.wrapPairingTable || []).length, 9)
  // 明确告诉 AI 哪些常见组件在 nsh/base 里没有、必须自建
  const selfBuiltNames = s.componentSources.appMustBuildInUi.map((x) => x.name)
  for (const need of ['Icon', 'IconButton', 'Field', 'Textarea', 'Badge']) assert.ok(selfBuiltNames.includes(need), `缺少自建提示：${need}`)
  assert.ok(s.componentSources.fromNshBaseBehavior.groups['选择控件'].includes('Switch'))
  assert.ok(s.componentSources.componentImportCheatSheet.some((l) => l.includes('from "nsh/base"') && l.includes('Button')))

  const files = s.starterKit.files
  assert.ok(files)
  assert.deepEqual(Object.keys(files).sort(), [
    'App.test.tsx', 'App.tsx', 'DESIGN.md', 'pages/ComponentGalleryPage.tsx', 'pages/HomePage.tsx',
    'theme.json', 'ui/badge.tsx', 'ui/button.tsx', 'ui/dialog.tsx', 'ui/field.tsx', 'ui/switch.tsx',
  ])
  assert.ok(b.budget.serializedChars > 10000)
  assert.equal(b.budget.trimmedSections.length, 0, '默认预算下不应裁掉起步文件')
})

test('guide_advise 已有项目：识别为 existing 并复用现有 ui 组件画像，仍给官方样式/编码规则；theme.json 不带 -- 的键也能读出', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scheme-exist-'))
  try {
    fs.mkdirSync(path.join(tmp, 'ui'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'nsh.json'), JSON.stringify({ name: 'p', entry: 'App.tsx', theme: 'theme.json' }))
    fs.writeFileSync(path.join(tmp, 'theme.json'), JSON.stringify({
      cssVars: { light: { primary: '#123456', 'primary-hover': '#111111', syntax: { comment: { color: '#999999' } } }, dark: { primary: '#abcdef' } },
    }))
    fs.writeFileSync(path.join(tmp, 'ui', 'button.tsx'), [
      'import { Button as BaseBtn } from "nsh/base";',
      'export interface ButtonProps { variant?: "primary" | "ghost"; size?: "sm" | "md" }',
      'export function Button(props: ButtonProps) { return <BaseBtn>{props.variant}{props.size}</BaseBtn>; }',
    ].join('\n'))

    const b = buildGuidanceBrief({ goal: '给现有项目加一个设置页', projectPath: tmp, kind: 'screen' })
    assert.equal(b.projectStage, 'existing')
    assert.ok(b.projectContext.themeTokens.includes('primary') && b.projectContext.themeTokens.includes('primary-hover'))
    assert.equal(b.projectContext.themeTokens.includes('syntax'), false, 'syntax 嵌套对象不是颜色 token，不应混入颜色 token 列表')
    assert.ok(b.officialStyleScheme && b.officialCodingScheme, '老项目也始终提供官方样式/编码方案规则')
    // 已有 ui 组件时默认不重复塞大段 starter 源码，但保留清单与开启方式说明
    assert.equal(b.officialStyleScheme.starterKit.files, undefined)
    assert.ok(b.officialStyleScheme.starterKit.filesSummary['ui/button.tsx'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('guide_advise 起步骨架代码自身通过静态 auto 规则；显式小预算裁减但不裁 mustRules', () => {
  const b = buildGuidanceBrief({ goal: '新项目搭建', projectStage: 'new' })
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-static-'))
  let st
  try {
    for (const [rel, entry] of Object.entries(b.officialStyleScheme.starterKit.files)) {
      const abs = path.join(tmp, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, entry.content)
    }
    fs.writeFileSync(path.join(tmp, 'nsh.json'), JSON.stringify({ name: 'kit', theme: 'theme.json' }))
    st = runStaticProjectAudit(tmp, { scope: 'all' })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const autoF = st.findings.filter((f) => f.mode === 'auto')
  assert.deepEqual(autoF.map((f) => `${f.ruleId}@${f.location?.file}:${f.location?.line} ${f.message}`), [], '官方起步 TSX 文件不得触发我们自己的静态 auto 规则')

  const full = buildGuidanceBrief({ goal: '新项目搭建', kind: 'screen' })
  const tight = buildGuidanceBrief({ goal: '新项目搭建', kind: 'screen', maxChars: 8000 })
  assert.equal(tight.mustRules.length, full.mustRules.length)
  assert.ok(tight.budget.trimmedShouldRules > 0 || tight.budget.trimmedSections.length > 0)
  assert.ok(JSON.stringify(tight).length < JSON.stringify(full).length)
})

test('MCP schema 与 callTool 验证：guide_checklist new-project 合法且 ruleIds 全在台账中；guide_advise projectStage 枚举生效', async () => {
  const cl = await callTool('guide_checklist', { kind: 'new-project' })
  assert.ok(Array.isArray(cl.items) && cl.items.length >= 10)
  const catIds = new Set(loadCatalog().map((r) => r.id))
  for (const it of cl.items) {
    assert.ok(it.ruleIds.every((rid) => catIds.has(rid)), `非法 ruleId：${it.id}`)
    if (it.verification === 'auto') assert.ok(it.ruleIds.every((rid) => catIds.has(rid)))
  }

  const adv = await callTool('guide_advise', { goal: '新项目', projectStage: 'new', includeStarterFiles: true })
  assert.equal(adv.projectStage, 'new')
  assert.ok(adv.officialStyleScheme.starterKit.files['theme.json'])

  // 非法 projectStage 应被 schema 校验拒绝（显式 enum）
  await assert.rejects(
    () => callTool('guide_advise', { goal: '测试', projectStage: 'invalid-stage' }),
    /projectStage|enum|invalid/i,
  )
})

test('schema 单一事实一致性：每个工具的 VALIDATORS 属性键集合与 enum 必须与对外公布的 inputSchema 完全同步（防两份 schema 漂移）', async () => {
  const { getToolValidators, MCP_TOOLS } = await import('../../src/services/mcp-tools.mjs')
  const validators = getToolValidators()
  for (const tool of MCP_TOOLS) {
    const v = validators[tool.name]
    assert.ok(v, `工具 ${tool.name} 缺少 VALIDATORS 项`)
    const pubProps = Object.keys(tool.inputSchema.properties || {}).sort()
    const valProps = Object.keys(v.properties || {}).sort()
    assert.deepEqual(valProps, pubProps, `工具 ${tool.name} 的 inputSchema 与 VALIDATORS 属性集合不一致（MCP 客户端能传但 callTool 会拒绝，或反过来）`)
    for (const key of pubProps) {
      const pe = tool.inputSchema.properties[key].enum
      const ve = v.properties[key].enum
      if (pe || ve) assert.deepEqual(ve || null, pe || null, `工具 ${tool.name}.${key} 的 enum 在 inputSchema 与 VALIDATORS 中不一致`)
    }
  }
})

test('回归防护：open 浮层可见性不被默认平铺成 open=true 样本（防模态框劫持 Tab 焦点误报），但允许用户显式覆盖', () => {
  const plans = collectUiSamplePlans([{
    path: 'ui/dialog.tsx',
    text: 'import { Dialog as B } from "nsh/base";\nexport interface DialogProps { open: boolean; onOpenChange?: (e: { open: boolean }) => void }\nexport function Dialog(props: DialogProps) { return <B open={props.open} onOpenChange={props.onOpenChange} />; }',
  }], { uiDirs: ['ui'] })
  assert.equal(plans.componentPlans.length, 1)
  const labels = plans.componentPlans[0].samples.map((x) => x.label)
  assert.equal(labels.includes('open=true'), false, `不应自动合成平铺 open=true 样本，实际 ${labels.join(', ')}`)
  const overridden = mergeOverridesIntoPlan(plans.componentPlans[0], 'Dialog', { Dialog: [{ open: true }] })
  assert.ok(overridden.samples.some((x) => x.isDisabledExpected === false && x.pairs.some((p) => p.name === 'open' && p.exprCode === 'true')))
})

test('Rust 官方起步片段通过我们自己的 Rust 静态规则（auto 0 误报），并诚实注明未做本机 cargo 编译验证', () => {
  const b = buildGuidanceBrief({ goal: 'rust 起步', mode: 'rust' })
  const r = runStaticOnFiles([{ path: 'src/ui/form_actions.rs', text: b.officialStyleScheme.rustStyleStarter }], { isSingleSnippet: true })
  assert.deepEqual(r.findings.filter((f) => f.mode === 'auto'), [])
  assert.match(b.officialStyleScheme.rustVerificationNote, /未做 Rust 编译/)
})

test('纯 Rust 模式的新项目：不直接把 TSX 起步源码冒充 Rust 起步代码，给出实测 rust 模板 nsh.json 与目录结构', () => {
  const b = buildGuidanceBrief({ goal: '从零做一个纯 Rust 原生应用', mode: 'rust', projectStage: 'new' })
  assert.equal(b.officialCodingScheme.languageDecision.recommendedTemplate, 'rust')
  assert.ok(b.officialCodingScheme.rustTemplateVerified.directoryTreeRust.includes('lib.rs') && b.officialCodingScheme.rustTemplateVerified.directoryTreeRust.includes('main.rs'))
  assert.ok(b.officialCodingScheme.rustTemplateVerified.generatedFiles.some((f) => f.includes('src/lib.rs')))
  assert.equal(b.officialStyleScheme.starterKit.files, undefined)
  assert.deepEqual(b.officialStyleScheme.starterKit.realRustNshJson, { rust: '.', root: 'App' })
  // 显式要求看 TSX 参考模板原文时仍可拿到
  const explicit = buildGuidanceBrief({ goal: 'rust 与 tsx 混用', mode: 'rust', projectStage: 'new', includeStarterFiles: true })
  assert.ok(explicit.officialStyleScheme.starterKit.files['ui/button.tsx'])
})
