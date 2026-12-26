/**
 * 纯覆盖状态合并器：把同一规则来自原生门禁、静态 AST、运行时探针、专项脚本执行器的多份结论合并成一条 coverage。
 * 硬约束：
 * - 任一执行器发现违规 → violated；
 * - auto 规则有任一执行器真实跑过且无违规（且其余执行器不适用或未跑出样本时如实标 passed 或 partial？此处只在有真实执行结论时标 passed；未跑的原因保留在 reason 里）；
 * - proxy 规则永不写机器硬 passed（干净时写 proxy-checked-clean）；
 * - manual 规则永不写 passed（只写 manual-review）。
 * @param {object} args
 * @param {Array} args.catalogRules 本次范围内的台账规则对象
 * @param {Map<string, Array>} args.contributionsByRule 规则 id → 各阶段执行结论数组 { source, status, reason?, findingsCount?, evaluated? }
 * @param {(rule: object) => string} args.defaultReasonFor 无贡献/未命中时给该规则生成具体 notCovered 原因
 */
export function mergeCoverageContributions({ catalogRules, contributionsByRule, defaultReasonFor }) {
  const out = []
  for (const r of catalogRules) {
    const list = contributionsByRule.get(r.id) || []
    const modes = r.mode || 'auto'

    if (modes === 'manual') {
      const m = list.find((c) => c.status === 'manual-review')
      out.push({
        ruleId: r.id,
        mode: modes,
        status: m ? 'manual-review' : 'notCovered',
        findingsCount: 0,
        stage: m ? m.source : undefined,
        reason: m ? (m.reason || '人工判断规则：已生成测量取证复核卡（见 manualReviewCards），机器永不判 passed') : defaultReasonFor(r),
      })
      continue
    }

    const violatedList = list.filter((c) => c.status === 'violated')
    const cleanList = list.filter((c) => c.status === 'passed')
    const naList = list.filter((c) => c.status === 'not-applicable')

    const findingsCount = list.reduce((acc, c) => acc + (Number(c.findingsCount) || 0), 0)
    const evaluatedSnapshots = list.reduce((acc, c) => acc + (Number(c.evaluated) || 0), 0)
    const stages = [...new Set(list.filter((c) => c.status !== 'notCovered' || c.reason).map((c) => c.source).filter(Boolean))]
    const reasons = [...new Set(list.map((c) => c.reason).filter((s) => typeof s === 'string' && s.trim().length > 0))]

    if (violatedList.length > 0) {
      out.push({
        ruleId: r.id,
        mode: modes,
        status: 'violated',
        findingsCount,
        evaluatedSnapshots: evaluatedSnapshots || undefined,
        stage: stages.join('+') || 'audit',
        ...(reasons.length && modes === 'proxy' ? { note: reasons[0] } : {}),
      })
      continue
    }

    if (modes === 'proxy') {
      if (cleanList.length > 0) {
        out.push({
          ruleId: r.id,
          mode: modes,
          status: 'proxy-checked-clean',
          findingsCount,
          evaluatedSnapshots: evaluatedSnapshots || undefined,
          stage: stages.join('+'),
          reason: '启发式（proxy）规则已执行且本次未发现命中：这是启发式检查的干净结果，不是硬规则的机器通过保证，相关判断仍需结合上下文确认',
        })
      } else if (naList.length > 0 && naList.length === list.length) {
        out.push({ ruleId: r.id, mode: modes, status: 'not-applicable', findingsCount: 0, stage: stages.join('+'), reason: reasons[0] || '当前项目/平台条件不满足该规则的适用前提' })
      } else {
        out.push({ ruleId: r.id, mode: modes, status: 'notCovered', findingsCount: 0, stage: stages.join('+') || undefined, reason: reasons.slice(0, 2).join('；') || defaultReasonFor(r) })
      }
      continue
    }

    // auto 规则
    if (cleanList.length > 0) {
      out.push({
        ruleId: r.id,
        mode: modes,
        status: 'passed',
        findingsCount,
        ...(evaluatedSnapshots ? { evaluatedSnapshots } : {}),
        stage: stages.join('+'),
      })
    } else if (naList.length > 0 && naList.length === list.length) {
      out.push({ ruleId: r.id, mode: modes, status: 'not-applicable', findingsCount: 0, stage: stages.join('+'), reason: reasons[0] || '当前项目/平台条件不满足该规则的适用前提' })
    } else {
      out.push({
        ruleId: r.id,
        mode: modes,
        status: 'notCovered',
        findingsCount: 0,
        stage: stages.join('+') || undefined,
        reason: reasons.slice(0, 2).join('；') || defaultReasonFor(r),
      })
    }
  }
  return out.sort((a, b) => (a.ruleId < b.ruleId ? -1 : 1))
}
