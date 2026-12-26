import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalog } from '../../src/rules/registry.mjs'
import { getImplementedRuleIds } from '../../src/services/executor-registry.mjs'
import { STATIC_DETECTORS } from '../../src/services/static-audit.mjs'
import { RUNTIME_RULE_IDS } from '../../src/services/probe-evaluator.mjs'
import { evaluateReportHonesty } from '../../src/services/report-honesty.mjs'
import { FINISHING_GROUP_TITLES } from '../../src/services/checklists.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * 每条非纯静态检测器的规则 → 真正断言它正/反例行为的测试文件列表。
 * 纯静态检测器（STATIC_DETECTORS 键）由 static-rules.test.mjs 的键集合相等校验 + 正反例配对测试保证。
 */
const SPECIAL_RULE_TEST_FILES = {
  'code/native-build-bundle-errors-and-warnings': ['tests/integration/native-audit.test.mjs'],
  'code/native-check-types-and-classes': ['tests/integration/native-audit.test.mjs'],
  'code/nshm-api-compat-check': ['tests/integration/new-executors-live.test.mjs', 'tests/unit/meta-compat-manual.test.mjs'],
  'code/runtime-warn-view-text-and-style-keys': ['tests/unit/new-runtime-rules.test.mjs'],
  'code/test-and-lint-native-gates': ['tests/integration/native-audit.test.mjs'],
  'design/finishing-groups-coverage-honesty': ['tests/unit/executor-manifest.test.mjs', 'tests/integration/new-executors-live.test.mjs'],
  'design/native-before-novel': ['tests/unit/meta-compat-manual.test.mjs'],
  'design/review-manual-8-questions': ['tests/unit/meta-compat-manual.test.mjs'],
  'design/space-label-group-section-order': ['tests/unit/meta-compat-manual.test.mjs'],
  'design/tui-cell-and-keyboard': ['tests/integration/new-executors-live.test.mjs', 'tests/unit/new-runtime-rules.test.mjs'],
}

const LEGACY_RUNTIME_RULE_TEST_FILES = [
  'tests/unit/new-runtime-rules.test.mjs',
  'tests/unit/probe-rules.test.mjs',
  'tests/integration/project-audit.test.mjs',
  'tests/integration/samples-and-emit.test.mjs',
]

function testFilesForRule(rid) {
  if (STATIC_DETECTORS[rid]) return ['tests/unit/static-rules.test.mjs']
  if (SPECIAL_RULE_TEST_FILES[rid]) return SPECIAL_RULE_TEST_FILES[rid]
  if (RUNTIME_RULE_IDS.includes(rid)) return LEGACY_RUNTIME_RULE_TEST_FILES
  return []
}

test('全部 144 条台账规则都有真实注册的执行器（implementedRuleIds 集合与台账完全相等）', () => {
  const cat = loadCatalog()
  assert.equal(cat.length, 144)
  const impl = [...getImplementedRuleIds()].sort()
  assert.deepEqual(impl, cat.map((r) => r.id).sort())
})

test('执行器测试覆盖清单：144 条规则每条都映射到真实存在、且包含该规则断言代码的测试文件', () => {
  const cat = loadCatalog()
  for (const r of cat) {
    const files = testFilesForRule(r.id)
    assert.ok(files.length > 0, `规则 ${r.id} 没有登记测试文件`)
    for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, f)), `规则 ${r.id} 登记的测试文件不存在：${f}`)
    const referenced = files.some((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').includes(r.id))
    assert.equal(referenced, true, `规则 ${r.id} 在登记的测试文件中找不到它的 id 断言：${files.join(', ')}`)
  }
})

test('报告诚实执行器（design/finishing-groups-coverage-honesty）正反例：合规报告 0 违规，造假报告必报对应 ruleId', () => {
  const honestReport = {
    finishingChecklist: FINISHING_GROUP_TITLES.map((group) => ({
      group,
      autoStatus: 'partial',
      manualReviewStatus: 'pending-human',
      autoRuleCounts: { total: 3, passed: 1, violated: 0, notCovered: 2 },
    })),
    coverage: [
      { ruleId: 'design/native-before-novel', status: 'manual-review' },
      { ruleId: 'design/pointer-cursor-rules', status: 'notCovered', reason: '场景无对应样本' },
    ],
    findings: [],
    totalFindingsBeforeCap: 0,
  }
  assert.deepEqual(evaluateReportHonesty(honestReport), [])

  // 造假 1：未覆盖未清零却标 autoStatus pass
  const fake1 = JSON.parse(JSON.stringify(honestReport))
  fake1.finishingChecklist[2].autoStatus = 'pass'
  const issues1 = evaluateReportHonesty(fake1)
  assert.ok(issues1.length >= 1)
  assert.ok(issues1.every((i) => i.ruleId === 'design/finishing-groups-coverage-honesty'))

  // 造假 2：人工规则被标机器 passed + notCovered 缺原因
  const fake2 = JSON.parse(JSON.stringify(honestReport))
  fake2.coverage[0].status = 'passed'
  fake2.coverage[1].reason = ''
  const issues2 = evaluateReportHonesty(fake2)
  assert.equal(issues2.length, 2)
})
