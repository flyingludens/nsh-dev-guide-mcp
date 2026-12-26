import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalog, filterRules, searchRules, getProvenance } from '../../src/rules/registry.mjs'
import { buildChecklistResult, FINISHING_GROUP_TITLES, getChecklistRaw } from '../../src/services/checklists.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('规则台账：数量、id 唯一、枚举合法、SHA-256 与 provenance 一致', async () => {
  const crypto = await import('node:crypto')
  const catalog = loadCatalog()
  assert.equal(catalog.length, 144)
  const ids = new Set(catalog.map((r) => r.id))
  assert.equal(ids.size, 144)
  for (const r of catalog) {
    assert.match(r.id, /^(design|code)\//)
    assert.ok(['must', 'should', 'may'].includes(r.level))
    assert.ok(['auto', 'proxy', 'manual'].includes(r.mode))
    assert.ok(r.quote.length > 0 && r.how.length > 10 && r.guard.length > 0)
  }
  const prov = getProvenance()
  for (const key of ['design', 'coding']) {
    const file = path.join(ROOT, prov.guides[key].file)
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    assert.equal(hash, prov.guides[key].sha256, `${key} 指南快照哈希不一致`)
  }
})

test('filterRules 按 guide/mode/level 精确过滤', () => {
  assert.equal(filterRules({ guide: 'coding' }).every((r) => r.guide === 'coding'), true)
  assert.equal(filterRules({ mode: 'manual' }).length, 3)
  assert.ok(filterRules({ level: 'must', guide: 'design' }).length > 20)
})

test('guide_lookup 检索：精确 id、未知 id 报告 missing、中文关键词命中目标规则', () => {
  const exact = searchRules({ ruleIds: ['design/color-semantic-only', 'nonexistent/rule'] })
  assert.equal(exact.rules.length, 1)
  assert.deepEqual(exact.missingRuleIds, ['nonexistent/rule'])

  const hexHit = searchRules({ query: '颜色 hex 色板' })
  assert.ok(hexHit.rules.some((r) => r.id === 'design/color-semantic-only' || r.id === 'code/theme-token-source'))

  const submenu = searchRules({ query: 'Submenu 子菜单' })
  assert.ok(submenu.rules.some((r) => r.id === 'design/submenus-not-accordion'))

  const props = searchRules({ query: '解构 props 响应式' })
  assert.ok(props.rules.some((r) => r.id === 'code/no-body-destructure-props' || r.id === 'code/run-once-no-body-snapshot'))
})

test('检查表：所有引用的 ruleId 都真实存在于台账中', () => {
  for (const kind of ['pre-code', 'motion-inventory', 'finishing', 'accessibility', 'implementation']) {
    const res = buildChecklistResult({ kind })
    assert.ok(res.items.length > 0, `${kind} 应有检查项`)
    for (const item of res.items) {
      assert.ok(['auto', 'proxy', 'manual'].includes(item.verification))
      for (const rid of item.ruleIds) assert.ok(getRuleIdExists(rid), `检查项 ${item.id} 引用了不存在的规则 ${rid}`)
    }
  }
})

function getRuleIdExists(id) {
  return loadCatalog().some((r) => r.id === id)
}

test('finishing 检查表严格对应原文 15 个粗体组标题与行号顺序', () => {
  const md = fs.readFileSync(path.join(ROOT, 'standards/guides/design-guides.zh-CN.md'), 'utf8')
  const lines = md.split('\n')
  const start = lines.findIndex((l) => l.startsWith('## 完成检查清单'))
  const end = lines.findIndex((l) => l.startsWith('## 设计评审清单'))
  const titlesInDoc = []
  for (let i = start; i < end; i++) {
    const m = lines[i].match(/^\*\*([^*]+)\*\*/)
    if (m) titlesInDoc.push(m[1])
  }
  assert.equal(titlesInDoc.length, 15)
  assert.deepEqual(titlesInDoc, FINISHING_GROUP_TITLES)
  assert.deepEqual(getChecklistRaw('finishing').groups.map((g) => g.group), FINISHING_GROUP_TITLES)

  const oneGroup = buildChecklistResult({ kind: 'finishing', group: '圆角' })
  assert.ok(oneGroup.items.every((i) => i.group === '圆角'))
  assert.throws(() => buildChecklistResult({ kind: 'finishing', group: '不存在的组' }), /没有分组/)
})

test('implementation 检查表严格为原文 11 条 bullet', () => {
  const res = buildChecklistResult({ kind: 'implementation' })
  assert.equal(res.items.length, 11)
  const md = fs.readFileSync(path.join(ROOT, 'standards/guides/coding-guides.zh-CN.md'), 'utf8').split('\n')
  const start = md.findIndex((l) => l.startsWith('## 实现检查表'))
  const bullets = md.slice(start).filter((l) => l.startsWith('- '))
  assert.equal(bullets.length, 11)
  res.items.forEach((item, i) => {
    const core = bullets[i].replace(/^- /, '').replace(/[；。]$/, '').replace(/`/g, '')
    assert.equal(item.text, core)
  })
})
