import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildGuidanceBrief } from '../../src/services/guidance-service.mjs'
import { runStaticOnFiles } from '../../src/services/static-audit.mjs'

test('guide_advise：按任务类型给出必读 must 规则，should 与 must 分离', () => {
  const b = buildGuidanceBrief({ goal: '实现一个带稳定 key 的长列表，注意复用', kind: 'list' })
  assert.equal(b.taskKind, 'list')
  assert.ok(b.mustRules.length >= 5)
  assert.ok(b.mustRules.every((r) => r.level === 'must'))
  assert.ok(b.mustRules.some((r) => r.id === 'code/list-row-no-local-signal-or-snapshot'))
  assert.ok(b.mustRules.some((r) => r.id === 'code/stable-domain-keys'))
  assert.ok(b.shouldRules.every((r) => r.level === 'should'))
  assert.ok(b.motionInventoryTemplate || b.verificationPlan.length >= 3)
})

test('guide_advise 预算压力：maxChars 很小时 should 被裁掉，mustRules 一条不少', () => {
  const full = buildGuidanceBrief({ goal: '设计并实现新屏幕', kind: 'screen' })
  const tight = buildGuidanceBrief({ goal: '设计并实现新屏幕', kind: 'screen', maxChars: 2500 })
  assert.ok(JSON.stringify(tight).length < JSON.stringify(full).length, '紧缩预算输出应更小')
  assert.equal(tight.mustRules.length, full.mustRules.length, 'mustRules 数量一条都不能被预算裁掉')
  assert.equal(tight.budget.mustRulesPreserved, true)
  assert.ok(tight.budget.trimmedShouldRules > 0 || tight.budget.trimmedSections.length > 0)
})

test('guide_advise 读取项目画像：已有 theme token 与 ui 组件 variant/size 进入上下文供复用', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-profile-'))
  try {
    fs.writeFileSync(path.join(tmp, 'nsh.json'), JSON.stringify({ name: 'p', entry: 'App.tsx', theme: 'theme.json' }))
    fs.writeFileSync(path.join(tmp, 'theme.json'), JSON.stringify({ cssVars: { light: { '--brand': '#112233', '--up': '#00aa00' }, dark: { '--brand': '#ddeeff', '--up': '#00cc00' } } }))
    fs.mkdirSync(path.join(tmp, 'ui'))
    fs.writeFileSync(path.join(tmp, 'ui', 'button.tsx'), [
      'import { Button as BaseButton } from "nsh/base";',
      'export interface ButtonProps {',
      '  variant?: "primary" | "secondary" | "ghost";',
      '  size?: "sm" | "md";',
      '  label: string;',
      '}',
      'export function Button(props: ButtonProps) { return <BaseButton>{props.label}</BaseButton>; }',
    ].join('\n'))

    const b = buildGuidanceBrief({ goal: '做一个主操作按钮', kind: 'component', projectPath: tmp })
    assert.equal(b.projectContext.error, undefined)
    assert.ok(b.projectContext.themeTokens.includes('brand') && b.projectContext.themeTokens.includes('up'))
    const btn = b.projectContext.uiComponents.find((c) => c.name === 'Button')
    assert.deepEqual(btn.variantOptions, ['primary', 'secondary', 'ghost'])
    assert.deepEqual(btn.sizeOptions, ['sm', 'md'])
    assert.ok(b.projectContext.hints.some((h) => h.includes('Button')))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('自检：guide_advise 给出的所有内置起步骨架代码在对应角色路径下通过 must auto 静态规则（自己的示例先过自己检查）', () => {
  const kinds = ['screen', 'component', 'overlay', 'form', 'list']
  for (const kind of kinds) {
    const b = buildGuidanceBrief({ goal: `生成 ${kind} 骨架`, kind, mode: 'tsx' })
    const s = b.starterSnippets
    assert.ok(typeof s.tsx === 'string' && s.fileName, `${kind} 应有 TSX 骨架与文件名`)
    const res = runStaticOnFiles([{ path: s.fileName, text: s.tsx }], { isSingleSnippet: true })
    const mustAutoFindings = res.findings.filter((f) => f.mode === 'auto' && f.level === 'must')
    assert.deepEqual(mustAutoFindings.map((f) => `${f.ruleId}: ${f.message}`), [], `${kind} 骨架代码触发了 must auto 规则`)
  }
  const rb = buildGuidanceBrief({ goal: 'Rust 组件', kind: 'component', mode: 'rust' })
  const rres = runStaticOnFiles([{ path: 'src/lib.rs', text: rb.starterSnippets.rust }], { isSingleSnippet: true })
  assert.equal(rres.findings.filter((f) => f.mode === 'auto' && f.level === 'must').length, 0, 'Rust 骨架也应通过 must auto 检查')
})
