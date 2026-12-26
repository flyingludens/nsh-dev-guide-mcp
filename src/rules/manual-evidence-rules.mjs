import { nodeMap, scopedNodeSet, inScope } from './probe-rules/snapshot-utils.mjs'
import { insetsOf } from '../domain/geometry.mjs'

/**
 * 3 条 mode='manual' 规则的测量取证执行器：
 * 它们真实运行并产出确定性的几何/色彩统计与人工复核卡（status 固定 'manual-review'，绝不伪造 pass/fail）。
 */

function gapHistogram(snap) {
  const byId = nodeMap(snap)
  const gaps = new Map()
  // 按父节点分组，比较垂直相邻兄弟的纵向间距
  const byParent = new Map()
  for (const n of snap.nodes) {
    if (n.hidden || n.frame.height <= 0 || n.parentId === null) continue
    if (!byParent.has(n.parentId)) byParent.set(n.parentId, [])
    byParent.get(n.parentId).push(n)
  }
  for (const children of byParent.values()) {
    const sorted = children.slice().sort((a, b) => a.frame.y - b.frame.y)
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]
      const cur = sorted[i]
      // 只看纵向排在下方且水平有重叠的行块（排除横向并排按钮）
      const horizOverlap = Math.min(prev.frame.x + prev.frame.width, cur.frame.x + cur.frame.width) - Math.max(prev.frame.x, cur.frame.x)
      if (horizOverlap < Math.min(prev.frame.width, cur.frame.width) * 0.5) continue
      const gap = Math.round((cur.frame.y - (prev.frame.y + prev.frame.height)) * 10) / 10
      if (gap < -1 || gap > 120) continue
      gaps.set(gap, (gaps.get(gap) || 0) + 1)
    }
  }
  return [...gaps.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([gapPt, count]) => ({ gapPt, count }))
}

function decorativeMetrics(snap) {
  let viewCount = 0
  let paintedBoxes = 0
  let elevatedBoxes = 0
  const distinctBgs = new Set()
  for (const n of snap.nodes) {
    if (n.hidden) continue
    if (n.kind === 'View') {
      viewCount++
      if (n.style?.backgroundColor && n.style.backgroundColor !== '#00000000') {
        paintedBoxes++
        distinctBgs.add(n.style.backgroundColor)
      }
      if ((n.style?.elevation || 0) > 0) elevatedBoxes++
    }
  }
  const textCount = snap.nodes.filter((n) => !n.hidden && n.kind === 'Text' && n.text).length
  return { viewCount, paintedBoxes, elevatedBoxes, distinctBackgroundColors: distinctBgs.size, textCount }
}

export const MANUAL_EVIDENCE_RULE_IDS = [
  'design/native-before-novel',
  'design/review-manual-8-questions',
  'design/space-label-group-section-order',
]

export function runManualEvidenceExecutor(ruleId, { snapshots = [], findings = [] } = {}) {
  // 选第一批非 tab 的代表性屏幕快照（最多取 3 个不同场景）作为测量样本
  const reps = []
  const seen = new Set()
  for (const s of snapshots) {
    if (s.tag === 'tab' || seen.has(s.scenarioId)) continue
    seen.add(s.scenarioId)
    reps.push(s)
    if (reps.length >= 3) break
  }

  if (ruleId === 'design/space-label-group-section-order') {
    const perScenario = reps.map((s) => ({ scenarioId: s.scenarioId, topGaps: gapHistogram(s) }))
    return {
      ruleId,
      status: 'manual-review',
      title: '间距层级关系人工评审卡（label-control < 组内 < 组间 < 区块）',
      sourceLines: '设计 223, 229-246',
      measuredEvidence: { perScenario },
      reviewPrompt: '请对照界面中 label-控件、相关控件、同一组、区块的真实语义分组，确认实测纵向间距分布呈递增关系且「相等间距表示相等关系」。',
    }
  }

  if (ruleId === 'design/native-before-novel') {
    const perScenario = reps.map((s) => ({ scenarioId: s.scenarioId, ...decorativeMetrics(s) }))
    return {
      ruleId,
      status: 'manual-review',
      title: '界面克制与原生感人工评审卡',
      sourceLines: '设计 18-27',
      measuredEvidence: { perScenario },
      reviewPrompt: '对照截图检查装饰性底色块、阴影/抬升、强调色数量是否服务于主要任务，还是喧宾夺主；装饰应支持内容而非堆砌个性。',
    }
  }

  if (ruleId === 'design/review-manual-8-questions') {
    const rep = reps[0]
    const m = rep ? decorativeMetrics(rep) : {}
    const errs = findings.filter((f) => f.mode === 'auto' && f.severity === 'error').length
    const warns = findings.filter((f) => f.severity === 'warn').length
    const questions = [
      { q: '1. 任务清楚吗？新用户能否直接看懂用途、主要操作与下一步？', evidence: `代表屏幕可见文字节点 ${m.textCount ?? 0} 个，不同背景色 ${m.distinctBackgroundColors ?? 0} 种。` },
      { q: '2. 操作兑现承诺吗？文案、控件、状态与结果描述同一件事吗？', evidence: `查看 copy 与 button-vs-link 规则的 finding（总 findings：error ${errs} / warn ${warns}）。` },
      { q: '3. 层级明确而克制吗？强色、主按钮、粗体、徽标稀缺吗？', evidence: `非透明底色块 ${m.paintedBoxes ?? 0} / 视图 ${m.viewCount ?? 0}，抬升块 ${m.elevatedBoxes ?? 0}。` },
      { q: '4. 还能做得更少吗？可否删除、合并或推迟某个入口/状态？', evidence: '结合 AX 树按钮数量与视觉截图由人取舍。' },
      { q: '5. 结构准确吗？同层共享对齐轴，相等间距精确到像素？', evidence: `对齐与间距规则 finding 见列表（参考各场景间距直方图）。` },
      { q: '6. 遵守组件体系吗？控件几何、状态、键盘与 token 是否统一？', evidence: `ui 相关规则 coverage 状态可逐项核对。` },
      { q: '7. 所有状态与约束下都可用吗（键盘/焦点/空载错/长文/大字体/RTL/深浅/减少动态）？', evidence: `本次快照覆盖 ${snapshots.length} 个观测点，场景 ${seen.size} 个（未覆盖场景见 coverage.notCovered 原因）。` },
      { q: '8. 动效解释变化了吗？每屏动效清单与实机动效一致吗？', evidence: `motion-inventory-required 规则 coverage 状态与 DESIGN.md 对照。` },
    ]
    return {
      ruleId,
      status: 'manual-review',
      title: '设计评审 8 问复核卡（附机器实测摘要）',
      sourceLines: '设计 1388-1399',
      measuredEvidence: { representativeScenario: rep?.scenarioId || null, metrics: m, questions },
      reviewPrompt: '逐条阅读 8 个问题并结合所附证据回答；机器指标只是证据，取舍结论由评审人给出。',
    }
  }
  throw new Error(`未知人工取证规则 id: ${ruleId}`)
}
