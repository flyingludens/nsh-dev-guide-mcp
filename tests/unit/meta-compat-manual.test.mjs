import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mapCompatCheckResult, runNshCompatCheck } from '../../src/runner/nsh-cli.mjs'
import { evaluateReportHonesty, buildImplementationChecklist } from '../../src/services/report-honesty.mjs'
import { runManualEvidenceExecutor, MANUAL_EVIDENCE_RULE_IDS } from '../../src/rules/manual-evidence-rules.mjs'
import { callTool } from '../../src/services/mcp-tools.mjs'
import { getDefaultPolicy } from '../../src/rules/registry.mjs'

test('nsh compat check 映射器：0 兼容通过；1 不兼容出 finding；2 无基线标 notCovered 而非误报', () => {
  assert.equal(mapCompatCheckResult({ code: 0, stdout: '{"ok":true}', stderr: '' }, '/c').status, 'passed')

  const inc = mapCompatCheckResult({ code: 1, stdout: '', stderr: 'error: removed method `foo`' }, '/c')
  assert.equal(inc.status, 'violated')
  assert.equal(inc.findings.length, 1)
  assert.match(inc.findings[0].message, /removed method/)

  const incJson = mapCompatCheckResult({ code: 1, stdout: '{"diagnostics":[{"message":"field type narrowed"}]}', stderr: '' }, '/c')
  assert.equal(incJson.status, 'violated')
  assert.match(incJson.findings[0].message, /field type narrowed/)

  const noBase = mapCompatCheckResult({ code: 2, stdout: '', stderr: 'no published version' }, '/c')
  assert.equal(noBase.status, 'notCovered')
  assert.match(noBase.reason, /退出码 2/)

  const timedOut = mapCompatCheckResult({ code: -1, timedOut: true, stdout: '', stderr: '' }, '/c')
  assert.equal(timedOut.status, 'notCovered')
})

test('runNshCompatCheck：无 Cargo.toml 返回 not-applicable；无 cargo 返回 notCovered；有 cargo 时 mock runner 验证参数并映射结果', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-test-'))
  try {
    const noCrate = await runNshCompatCheck(tmp)
    assert.equal(noCrate.status, 'not-applicable')

    fs.writeFileSync(path.join(tmp, 'Cargo.toml'), '[package]\nname = "x"\nversion = "0.1.0"\n')
    const noCargo = await runNshCompatCheck(tmp, { cargoAvailable: false })
    assert.equal(noCargo.status, 'notCovered')
    assert.match(noCargo.reason, /cargo/)

    let calledArgs = null
    const withMockRunner = await runNshCompatCheck(tmp, {
      cargoAvailable: true,
      runner: async (cmd, args) => { calledArgs = args; return { code: 0, stdout: '{"ok":true}', stderr: '' } },
    })
    assert.equal(withMockRunner.status, 'passed')
    assert.deepEqual(calledArgs, ['compat', 'check', tmp, '--format', 'json'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('报告诚实自检器：真实合规报告结构 0 问题；故意造假把未覆盖组标 pass 或给人工规则标 passed 时被抓住', async () => {
  // 取真实清单结构构造一份未通过但有未覆盖组的报告
  const cl = await callTool('guide_checklist', { kind: 'finishing' })
  const groups = cl.groups.map((g) => ({
    group: g.group,
    autoStatus: 'pass',
    manualReviewStatus: 'pending-human',
    autoRuleCounts: { total: 2, passed: 2, violated: 0, notCovered: 0 },
  }))
  const honest = evaluateReportHonesty({ finishingChecklist: groups, coverage: [], findings: [], totalFindingsBeforeCap: 0 })
  assert.deepEqual(honest, [])

  // 篡改第一组：notCovered=3 却标 pass
  const bad = JSON.parse(JSON.stringify(groups))
  bad[0].autoRuleCounts.notCovered = 3
  const res1 = evaluateReportHonesty({
    finishingChecklist: bad,
    coverage: [{ ruleId: 'design/native-before-novel', status: 'passed' }, { ruleId: 'design/liquid-glass-no-nested', status: 'notCovered', reason: '' }],
    findings: [],
    totalFindingsBeforeCap: 5,
  })
  // 应抓出：组标 pass 但有未覆盖、人工规则被标 passed、notCovered 没写 reason 共 3 类问题
  assert.ok(res1.length >= 3, `期望至少 3 条自检违规，实际 ${res1.length}: ${JSON.stringify(res1)}`)

  const impl = buildImplementationChecklist([
    { ruleId: 'code/store-private-signals', status: 'violated' },
    { ruleId: 'code/ownership-cleanup-and-owner-scope', status: 'passed' },
  ])
  assert.equal(impl.length, 11)
  assert.equal(impl[0].autoStatus, 'fail')
})

test('3 条 manual 规则的测量取证执行器：产出带实测统计数据的复核卡，状态恒为 manual-review', () => {
  const snap = {
    scenarioId: 's1', tag: 'initial', nodes: [
      { id: 1, parentId: null, kind: 'Root', childIds: [2], frame: { x: 0, y: 0, width: 390, height: 844 }, hidden: false, style: {} },
      { id: 2, parentId: 1, kind: 'View', childIds: [3, 4, 5], frame: { x: 0, y: 0, width: 390, height: 200 }, hidden: false, style: { backgroundColor: '#ffffff', elevation: 4 } },
      { id: 3, parentId: 2, kind: 'Text', text: 'label', childIds: [], frame: { x: 16, y: 20, width: 100, height: 20 }, hidden: false, style: {} },
      { id: 4, parentId: 2, kind: 'Text', text: 'control', childIds: [], frame: { x: 16, y: 44, width: 200, height: 32 }, hidden: false, style: {} },
      { id: 5, parentId: 2, kind: 'Text', text: 'next group', childIds: [], frame: { x: 16, y: 100, width: 200, height: 30 }, hidden: false, style: {} },
    ],
  }
  for (const rid of MANUAL_EVIDENCE_RULE_IDS) {
    const card = runManualEvidenceExecutor(rid, { snapshots: [snap], findings: [] })
    assert.equal(card.ruleId, rid)
    assert.equal(card.status, 'manual-review')
    assert.ok(card.reviewPrompt.length > 10)
    if (rid === 'design/space-label-group-section-order') {
      const gaps = card.measuredEvidence.perScenario[0].topGaps.map((g) => g.gapPt)
      assert.ok(gaps.includes(4), `应测出 label 到 control 的 4pt 间距，实际 gaps=${JSON.stringify(gaps)}`)
      assert.ok(gaps.includes(24), `应测出组间距 24pt，实际 gaps=${JSON.stringify(gaps)}`)
    }
    if (rid === 'design/native-before-novel') {
      assert.equal(card.measuredEvidence.perScenario[0].elevatedBoxes, 1)
      assert.equal(card.measuredEvidence.perScenario[0].textCount, 3)
    }
    if (rid === 'design/review-manual-8-questions') {
      assert.equal(card.measuredEvidence.questions.length, 8)
    }
  }
})
