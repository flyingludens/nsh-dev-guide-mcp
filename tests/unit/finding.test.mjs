import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeAndSortFindings } from '../../src/domain/finding.mjs'

test('同 sharedGroup 同位置合并 relatedRuleIds 并取最高严重度，不同规则不合并', () => {
  const merged = mergeAndSortFindings([
    { ruleId: 'design/color-semantic-only', sharedGroup: 'raw-color', severity: 'error', mode: 'auto', origin: 'ast-tsx', location: { file: 'a.tsx', line: 5 }, message: '设计：裸色' },
    { ruleId: 'code/theme-token-source', sharedGroup: 'raw-color', severity: 'warn', mode: 'auto', origin: 'ast-both', location: { file: 'a.tsx', line: 5 }, message: '编码：裸色' },
    { ruleId: 'code/other-rule', severity: 'warn', mode: 'auto', origin: 'ast-tsx', location: { file: 'a.tsx', line: 5 }, message: '另一条规则' },
  ])
  assert.equal(merged.length, 2)
  assert.equal(merged[0].ruleId, 'design/color-semantic-only')
  assert.deepEqual(merged[0].relatedRuleIds, ['code/theme-token-source'])
  assert.equal(merged[0].severity, 'error')
  assert.deepEqual(merged[0].evidence.primary ? 'merged' : 'raw', 'raw')
  assert.equal(merged[1].ruleId, 'code/other-rule')
  assert.deepEqual(merged.map((f) => f.id), ['F0001', 'F0002'])
})

test('同一 sharedGroup 不同文件或不同行不合并，排序稳定按严重度→文件→行', () => {
  const merged = mergeAndSortFindings([
    { ruleId: 'r1', sharedGroup: 'g', severity: 'info', location: { file: 'b.tsx', line: 1 } },
    { ruleId: 'r1', sharedGroup: 'g', severity: 'warn', location: { file: 'a.tsx', line: 2 } },
    { ruleId: 'r1', sharedGroup: 'g', severity: 'error', location: { file: 'a.tsx', line: 9 } },
    { ruleId: 'r1', sharedGroup: 'g', severity: 'error', location: { file: 'a.tsx', line: 9 } },
  ])
  assert.equal(merged.length, 3)
  assert.deepEqual(merged.map((f) => `${f.severity}:${f.location.file}:${f.location.line}`), [
    'error:a.tsx:9',
    'warn:a.tsx:2',
    'info:b.tsx:1',
  ])
  // 幂等性：对同一批输入再合并一次结果一致
  assert.deepEqual(mergeAndSortFindings(merged), merged)
})
