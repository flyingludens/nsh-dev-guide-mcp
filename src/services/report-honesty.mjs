import { FINISHING_GROUP_TITLES, getChecklistRaw } from './checklists.mjs'
import { getRuleById } from '../rules/registry.mjs'

/**
 * 纯报告校验器（规则 design/finishing-groups-coverage-honesty 的执行器）：
 * 验证审计报告本身没有违反「未检查不算通过、人工证据与自动证据分开」的诚实性约束。
 * 即使我们自己未来改坏了报告组装代码，这个执行器也会把 bug 抓成 finding。
 */
export function evaluateReportHonesty(report) {
  const issues = []
  const push = (msg, evidence) => issues.push({
    ruleId: 'design/finishing-groups-coverage-honesty',
    severity: 'error',
    message: `[报告诚实性自检失败] ${msg}`,
    evidence,
  })

  if (!Array.isArray(report.finishingChecklist) || report.finishingChecklist.length !== 15) {
    push(`finishingChecklist 应恰好为 15 组，实际为 ${Array.isArray(report.finishingChecklist) ? report.finishingChecklist.length : '非数组'}`, { length: report.finishingChecklist?.length })
  } else {
    const names = report.finishingChecklist.map((g) => g.group)
    if (JSON.stringify(names) !== JSON.stringify(FINISHING_GROUP_TITLES)) {
      push('finishingChecklist 的 15 组名称或顺序与指南原文 15 个粗体组不一致', { names })
    }
    for (const g of report.finishingChecklist) {
      if (!['pass', 'fail', 'partial', 'not-run'].includes(g.autoStatus)) {
        push(`组「${g.group}」的 autoStatus="${g.autoStatus}" 不是合法枚举值`, { group: g.group, autoStatus: g.autoStatus })
      }
      if (g.manualReviewStatus !== 'pending-human') {
        push(`组「${g.group}」未经人工确认却标了 manualReviewStatus="${g.manualReviewStatus}"`, { group: g.group })
      }
      if (g.autoStatus === 'pass' && g.autoRuleCounts && (g.autoRuleCounts.notCovered > 0 || g.autoRuleCounts.violated > 0)) {
        push(`组「${g.group}」存在未覆盖(${g.autoRuleCounts.notCovered})或违规(${g.autoRuleCounts.violated})的 auto 规则却被标为 autoStatus="pass"`, { group: g.group, counts: g.autoRuleCounts })
      }
    }
  }

  if (Array.isArray(report.coverage)) {
    for (const c of report.coverage) {
      const meta = getRuleById(c.ruleId)
      if (meta && meta.mode === 'manual' && c.status === 'passed') {
        push(`人工判断规则 ${c.ruleId} 被标为机器 status="passed"`, { ruleId: c.ruleId })
      }
      if (c.status === 'notCovered' && !c.reason) {
        push(`规则 ${c.ruleId} 标了 notCovered 但没写原因`, { ruleId: c.ruleId })
      }
    }
  }

  if (typeof report.totalFindingsBeforeCap === 'number' && Array.isArray(report.findings)) {
    if (report.totalFindingsBeforeCap < report.findings.length) {
      push('totalFindingsBeforeCap 小于当前返回 findings 长度，计数自相矛盾', { total: report.totalFindingsBeforeCap, len: report.findings.length })
    }
  }

  return issues
}

/** 编码实现检查表 11 项按本次 coverage 状态聚合（与 finishing 分开列在报告 implementationChecklist 中）。 */
export function buildImplementationChecklist(coverageList) {
  const byRule = new Map(coverageList.map((c) => [c.ruleId, c]))
  return getChecklistRaw('implementation').items.map((it) => {
    const ruleStates = it.ruleIds.map((rid) => ({ ruleId: rid, status: byRule.get(rid)?.status || 'notCovered' }))
    const violated = ruleStates.filter((r) => r.status === 'violated').length
    const ranClean = ruleStates.filter((r) => r.status === 'passed').length
    let autoStatus = 'not-run'
    if (violated > 0) autoStatus = 'fail'
    else if (ranClean > 0 && ruleStates.some((r) => r.status === 'notCovered')) autoStatus = 'partial'
    else if (ranClean > 0 && ruleStates.every((r) => r.status === 'passed')) autoStatus = 'pass'
    else autoStatus = 'partial'
    return {
      itemId: it.id,
      item: it.text,
      sourceLines: it.sourceLines || '编码 1112-1122',
      autoStatus,
      ruleStates,
    }
  })
}
