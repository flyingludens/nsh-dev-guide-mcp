import crypto from 'node:crypto'
import { getRuleById } from '../rules/registry.mjs'
import { SINGLE_SNAPSHOT_PROBE_RULES, evaluateSequenceProbeRules } from '../rules/probe-rules/index.mjs'
import { STYLE_GEOMETRY_GLASS_DESCRIPTORS } from '../rules/probe-rules/style-geometry-glass.mjs'
import { MISC_RUNTIME_DESCRIPTORS } from '../rules/probe-rules/misc-runtime-rules.mjs'
import { ACTION_SINGLE_DESCRIPTORS, evaluateCrossSnapshotActionRules } from '../rules/probe-rules/action-sequence-rules.mjs'

const LEGACY_RUNTIME_RULE_IDS = [
  'design/mobile-touch-targets',
  'design/a11y-ax-role-name-and-events',
  'design/unstyled-base-parts',
  'design/font-per-screen-scale-and-min12',
  'design/text-contrast-minimum',
  'design/i18n-adapt-fontscale-rtl-contrast-matrix',
  'design/hover-no-layout-shift-and-real-diff',
  'design/a11y-focus-visible-state',
  'design/keyboard-avoidance-viewport',
]

/** 带 applicable/evaluate 结构的新运行期单快照执行器描述符集合。 */
export const EXTRA_SINGLE_DESCRIPTORS = {
  ...STYLE_GEOMETRY_GLASS_DESCRIPTORS,
  ...MISC_RUNTIME_DESCRIPTORS,
  ...ACTION_SINGLE_DESCRIPTORS,
}

const EXTRA_CROSS_RULE_IDS = [
  'design/alignment-sibling-spines',
  'design/a11y-keyboard-reach-and-activation',
  'design/selection-persists-and-ax',
  'design/button-vs-link-external-only',
  'design/overlay-minimal-and-dismiss-focus',
  'design/component-size-prop-drives-geometry',
]

export const RUNTIME_RULE_IDS = [
  ...new Set([...LEGACY_RUNTIME_RULE_IDS, ...Object.keys(EXTRA_SINGLE_DESCRIPTORS), ...EXTRA_CROSS_RULE_IDS]),
]

const EXTRA_RUNTIME_ID_SET = new Set(RUNTIME_RULE_IDS.filter((id) => !LEGACY_RUNTIME_RULE_IDS.includes(id)))

export function isRuntimeRuleId(ruleId) {
  return RUNTIME_RULE_IDS.includes(ruleId)
}

/** 单快照规则是否在该快照上适用（适用于 9 条旧规则 + 所有新单快照规则）。 */
export function isRuleApplicableToSnapshot(ruleId, snap, policy = {}) {
  if (Object.prototype.hasOwnProperty.call(EXTRA_SINGLE_DESCRIPTORS, ruleId)) {
    return Boolean(EXTRA_SINGLE_DESCRIPTORS[ruleId].applicable(snap, policy))
  }
  if (ruleId === 'design/mobile-touch-targets') {
    return ['initial', 'sample', 'custom'].includes(snap.tag) && (snap.platform === 'ios' || snap.platform === 'android')
  }
  if (ruleId === 'design/a11y-ax-role-name-and-events' || ruleId === 'design/unstyled-base-parts') {
    return ['initial', 'sample', 'custom'].includes(snap.tag) && Boolean(snap.ax || snap.nodes?.length)
  }
  if (ruleId === 'design/font-per-screen-scale-and-min12') {
    return snap.tag !== 'tab' && Array.isArray(snap.nodes)
  }
  if (ruleId === 'design/text-contrast-minimum') {
    return ['initial', 'sample', 'custom'].includes(snap.tag) && Boolean(snap.spanByText)
  }
  if (ruleId === 'design/i18n-adapt-fontscale-rtl-contrast-matrix') {
    return ['initial', 'sample', 'custom'].includes(snap.tag)
  }
  if (ruleId === 'design/hover-no-layout-shift-and-real-diff') {
    return Boolean(snap.hoverInfo && snap.hoverInfo.tested)
  }
  if (ruleId === 'design/keyboard-avoidance-viewport') {
    return snap.tag === 'keyboard-check' && snap.inputAfter && !snap.inputAfter.__err
  }
  return false
}

function keyboardAvoidanceRule(snap) {
  const r = snap.inputAfter
  const vp = snap.viewportSize || snap.viewport
  if (!r || r.__err || !vp || !snap.keyboardHeight) return []
  const keyboardTop = vp.height - snap.keyboardHeight
  if (r.y + r.height <= keyboardTop + 1) return []
  return [{
    dedupeKey: `kb-${snap.scenarioId}-${snap.selector}`,
    message: `软键盘高度设为 ${snap.keyboardHeight}pt 后，输入框底部（y=${round1(r.y + r.height)}）低于键盘顶缘（y=${round1(keyboardTop)}）被键盘遮挡。请用 env(keyboard-inset-height) 或键盘避让容器处理。`,
    evidence: { keyboardHeight: snap.keyboardHeight, keyboardTop, inputFrame: r, selector: snap.selector },
    fix: { suggestion: '滚动容器底部加 pb-[env(keyboard-inset-height)]，或使用键盘避让组件后重新跑该场景。' },
  }]
}

/** 同一控件跨场景重复问题折叠成一条并保留 seenInScenarios。 */
function collapseRepeatedRuntimeFindings(rawList) {
  const buckets = new Map()
  const out = []
  for (const f of rawList) {
    const scenId = f.evidence?.scenarioId || ''
    if (f.origin !== 'probe-runtime' || !scenId || !f.dedupeKey) { out.push(f); continue }
    const keyWithoutScenario = String(f.dedupeKey).replace(/^[^|]*\|/, '')
    const k = `${f.ruleId}|${keyWithoutScenario}`
    if (!buckets.has(k)) {
      buckets.set(k, { ...f, evidence: { ...(f.evidence || {}), seenInScenarios: scenId ? [scenId] : [] } })
      continue
    }
    const cur = buckets.get(k)
    if (scenId && !cur.evidence.seenInScenarios.includes(scenId)) cur.evidence.seenInScenarios.push(scenId)
  }
  return [...out, ...buckets.values()]
}

function prefixSampleMessage(snap, msg) {
  if (snap.sampleMeta) return `[ui/${snap.sampleMeta.componentName} · ${snap.sampleMeta.label}] ${msg}`
  return `[场景 ${snap.scenarioId}] ${msg}`
}

export function enrichRuntimeFinding(ruleId, f, forcedSeverity) {
  const meta = getRuleById(ruleId)
  return {
    ruleId,
    sharedGroup: meta?.sharedGroup,
    guide: meta ? [meta.guide] : ['design'],
    title: meta?.title || ruleId,
    level: meta?.level || 'should',
    mode: meta?.mode || 'auto',
    severity: forcedSeverity || f.severity || meta?.severity || 'warn',
    origin: 'probe-runtime',
    location: {},
    locationKind: 'runtime-node',
    dedupeKey: f.dedupeKey || `${ruleId}|${crypto.createHash('sha1').update(String(f.message)).digest('hex').slice(0, 12)}`,
    ...(f.node ? { node: f.node } : {}),
    message: f.message,
    evidence: f.evidence || {},
    fix: f.fix || {},
  }
}

function enrichForSnapshot(rid, f, snap) {
  return enrichRuntimeFinding(rid, {
    ...f,
    message: prefixSampleMessage(snap, f.message),
    evidence: { ...(f.evidence || {}), scenarioId: snap.scenarioId, checkpoint: snap.checkpoint || snap.tag, ...(snap.sampleMeta ? { sample: snap.sampleMeta } : {}) },
  })
}

/**
 * 对一个 runTraceProbes 的结果统一执行运行时规则判定与计数（项目审计与组件样例审计共用，口径完全一致）。
 */
export function evaluateProbeRun(run, { policy = {}, allowRule = () => true } = {}) {
  const findings = []
  const evaluatedCounts = new Map()
  const violationCounts = new Map()

  const bumpEval = (rid, by = 1) => evaluatedCounts.set(rid, (evaluatedCounts.get(rid) || 0) + by)
  const bumpViol = (rid, by = 1) => violationCounts.set(rid, (violationCounts.get(rid) || 0) + by)

  // 运行期 warn
  const warnCounts = new Map()
  for (const w of run.runtimeWarnings) warnCounts.set(w, (warnCounts.get(w) || 0) + 1)
  for (const [msg, cnt] of warnCounts) {
    if (!allowRule('code/runtime-warn-view-text-and-style-keys')) continue
    findings.push(enrichRuntimeFinding('code/runtime-warn-view-text-and-style-keys', {
      dedupeKey: `probe-warn|${msg}`,
      message: `样例运行期 NSH 引擎输出警告（出现 ${cnt} 次）：${msg}`,
      evidence: { rawWarning: msg, occurrencesInRun: cnt },
    }, 'warn'))
  }

  for (const snap of run.snapshots) {
    for (const [rid, fn] of Object.entries(SINGLE_SNAPSHOT_PROBE_RULES)) {
      if (!allowRule(rid)) continue
      if (!isRuleApplicableToSnapshot(rid, snap, policy)) continue
      bumpEval(rid)
      const found = fn(snap, policy) || []
      if (found.length) {
        bumpViol(rid, found.length)
        for (const f of found) findings.push(enrichForSnapshot(rid, f, snap))
      }
    }

    for (const [rid, desc] of Object.entries(EXTRA_SINGLE_DESCRIPTORS)) {
      if (!allowRule(rid)) continue
      if (!isRuleApplicableToSnapshot(rid, snap, policy)) continue
      bumpEval(rid)
      const found = desc.evaluate(snap, policy) || []
      if (found.length) {
        bumpViol(rid, found.length)
        for (const f of found) findings.push(enrichForSnapshot(rid, f, snap))
      }
    }

    if (isRuleApplicableToSnapshot('design/keyboard-avoidance-viewport', snap, policy) && allowRule('design/keyboard-avoidance-viewport')) {
      bumpEval('design/keyboard-avoidance-viewport')
      const found = keyboardAvoidanceRule(snap)
      if (found.length) {
        bumpViol('design/keyboard-avoidance-viewport', found.length)
        for (const f of found) findings.push(enrichRuntimeFinding('design/keyboard-avoidance-viewport', f))
      }
    }
  }

  const byScenario = new Map()
  for (const s of run.snapshots) {
    if (!byScenario.has(s.scenarioId)) byScenario.set(s.scenarioId, [])
    byScenario.get(s.scenarioId).push(s)
  }
  const tabGroups = new Map([...byScenario].filter(([, ss]) => ss.some((s) => s.tag === 'tab')))
  if (tabGroups.size > 0 && allowRule('design/a11y-focus-visible-state')) {
    bumpEval('design/a11y-focus-visible-state')
    for (const { finding } of evaluateSequenceProbeRules(tabGroups, policy)) {
      bumpViol('design/a11y-focus-visible-state')
      findings.push(enrichRuntimeFinding('design/a11y-focus-visible-state', finding))
    }
  }

  const cross = evaluateCrossSnapshotActionRules(run, policy)
  for (const rid of EXTRA_CROSS_RULE_IDS) {
    const ev = cross.evaluatedCounts.get(rid) || 0
    if (ev > 0) bumpEval(rid, ev)
    const vc = cross.violationCounts.get(rid) || 0
    if (vc > 0) bumpViol(rid, vc)
  }
  for (const { ruleId, finding } of cross.items) {
    if (!allowRule(ruleId)) continue
    findings.push(enrichRuntimeFinding(ruleId, finding))
  }

  // 被 allowRule 过滤掉的规则不应出现在 evaluatedCounts/violationCounts 里
  for (const k of [...evaluatedCounts.keys()]) if (!allowRule(k)) evaluatedCounts.delete(k)
  for (const k of [...violationCounts.keys()]) if (!allowRule(k)) violationCounts.delete(k)

  return {
    findings: collapseRepeatedRuntimeFindings(findings),
    evaluatedCounts,
    violationCounts,
    extraRuntimeRuleIds: EXTRA_RUNTIME_ID_SET,
  }
}

/** 运行时规则在某次运行中 evaluatedCount 为 0 时给出具体原因（不用笼统的“未实现”）。 */
export function explainRuntimeNotCovered(ruleId, ctx = {}) {
  const { mode = 'fast', hasTsxEntry = true, policy = {}, runtimeStats = {} } = ctx
  if (mode === 'static') return `本次 mode="static" 只跑静态规则，未运行 nsh test 运行时探针（改跑 mode="fast" 可执行）`
  if (!hasTsxEntry) return '项目没有可直接挂载的 TSX 入口（例如纯 Rust root 工程），未运行 TSX 场景探针'

  switch (ruleId) {
    case 'code/scroll-owner-insets-content-padding':
      return '运行快照中没有出现 Scroll 滚动容器（无嵌套滚动区域可检查）'
    case 'design/a11y-keyboard-reach-and-activation':
      return '桌面 Tab 序列中无障碍树交互控件少于 2 个（少于 2 个焦点目标不做焦点遍历失败判定），未执行键盘可达序列检查'
    case 'design/alignment-sibling-spines':
      return '未配置 policy.alignSelectors（如 [{ testIDs: ["header", "body"], edge: "left" }]），未指定需要像素级对齐的 testID 组，不臆测普通流式布局为违规'
    case 'code/list-virtualization-runtime-probe':
      return '默认场景未包含大数据列表探针配置；在场景 steps 中加入 { "do": "probeList", "selector": "id:your-list", "expectedItems": 200 } 或在场景的 listProbes 中声明即可运行'
    case 'design/overlay-minimal-and-dismiss-focus':
      return '默认场景不盲目点击可能触发删除等副作用的未知按钮；在自定义场景 steps 中加入 { "do": "probeOverlay", "trigger": "id:open-dialog", "dismissBy": "escape" } 即可实测浮层开关'
    case 'code/control-feedback-loop-sample-test':
      if (!runtimeStats.samplesTested) return '项目中没有可自动合成样本且带 checked 受控 prop 的 ui 组件样本（未执行受控反馈环探针）'
      return '本次组件样本中没有带 checked 布尔受控属性的开关类样本（或在样本中找不到可 press 的 switch/checkbox 控件）'
    case 'design/component-size-prop-drives-geometry':
      return '组件样例矩阵中没有产生 ≥2 个不同 size 档位取值的组件样本（组件 size prop 非字符串联合类型或未合成多个 size 值）'
    case 'design/a11y-states-and-disabled-contract':
      return '没有产生带 disabled=true 变体的组件样例（组件 props 中未声明可选 disabled 布尔属性），因此未执行禁用态输入拒绝探针'
    case 'design/selection-persists-and-ax':
      return '场景页面中没有同时 ≥2 个 role="tab" 的控件（或自定义场景未执行 probeSelection 步骤），未执行选中持久化探针'
    case 'design/button-vs-link-external-only':
      return '测试页面中没有 role="link" 的控件（或自定义场景未执行 probeLink 步骤），未执行外部链接行为探针'
    case 'code/perf-deterministic-work-counts':
      return '默认场景不自动点击副作用未知的按钮（正常展开大抽屉/弹层也会被算成大量挂载而误报）；在自定义场景 steps 中加 { "do": "probeWorkBudget", "selector": "id:轻量按钮" }（或场景级 workBudgetProbe: { selector }）即可指定按钮实测工作量'
    case 'design/sound-restraint-runtime-audio':
      return '运行快照未包含 audio 观测数据（运行器未成功采集 app.audio()）'
    case 'design/pointer-cursor-rules':
    case 'design/liquid-glass-no-nested':
    case 'design/liquid-glass-interactive-unobscured':
    case 'design/glass-continuous-corners-and-hover-wash':
      return '运行快照中没有命中该规则观察对象的节点（如没有 glassEffect/glassInteractive 玻璃节点）'
    default:
      return '本次运行没有产生满足该规则适用条件的快照（如缺少对应平台、Tab 序列、特定控件或自定义场景步骤）'
  }
}

function round1(v) { return Math.round(v * 10) / 10 }
