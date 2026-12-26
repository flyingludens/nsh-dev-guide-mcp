import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { findManifestDir } from './native-audit-service.mjs'
import { getDefaultPolicy, getRuleById } from '../rules/registry.mjs'
import { mergeAndSortFindings } from '../domain/finding.mjs'
import { walkSourceFiles } from '../infra/fs-walk.mjs'
import { isUiLayerFile } from '../static/project-graph.mjs'
import { collectUiSamplePlans, generateComponentGallerySources } from '../probes/component-matrix.mjs'
import { createProbeWorkspace } from '../runner/probe-workspace.mjs'
import { runTraceProbes } from '../runner/probe-runner.mjs'
import { RUNTIME_RULE_IDS, evaluateProbeRun, explainRuntimeNotCovered } from './probe-evaluator.mjs'

/** 从项目中收集 ui 样本计划（供组件审计与 emit-tests 共用）。 */
export function loadProjectUiPlans(appRoot, policy) {
  const files = walkSourceFiles(appRoot, { extensions: ['.tsx', '.ts', '.jsx'], includeTests: false })
    .filter((rel) => isUiLayerFile(rel, policy.uiDirs) && !/(^|\/)index\.(tsx?)$/.test(rel))
    .map((rel) => ({ path: rel, text: fs.readFileSync(path.join(appRoot, rel), 'utf8') }))
  return collectUiSamplePlans(files, policy)
}

function buildScenarioOverrides(platforms, appearances, includeTab = true) {
  if (!platforms && !appearances) return undefined
  const plats = platforms && platforms.length ? platforms : ['ios']
  const apps = appearances && appearances.length ? appearances : ['light']
  const out = []
  for (const p of plats) {
    for (const a of apps) {
      out.push({ id: `samples-${p}-${a}`, platform: p, colorScheme: a, mode: 'samples' })
    }
  }
  if (includeTab && plats.some((p) => p === 'macos')) {
    out.push({ id: 'samples-desktop-tab', platform: 'macos', colorScheme: 'light', mode: 'tab', tabSteps: 18 })
  }
  return out
}

/** 生成指定组件计划集合的样例源码（共享给 runComponentSampleAudit 与 emit-tests）。 */
export function buildSampleGalleryBundle(appRoot, outDirAbs, policy, options = {}) {
  const plansAll = loadProjectUiPlans(appRoot, policy)
  const compFilter = options.component || options.components
  const wanted = Array.isArray(compFilter) ? compFilter : compFilter ? [compFilter] : null
  let componentPlans = plansAll.componentPlans
  if (wanted) componentPlans = componentPlans.filter((p) => wanted.includes(p.componentName))
  if (wanted && componentPlans.length === 0) {
    const available = plansAll.componentPlans.map((p) => p.componentName).concat(plansAll.skipped.map((s) => s.component + '(需补充 samplePropsOverrides)'))
    throw Object.assign(new Error(`在 ${policy.uiDirs.join(' / ')} 下没有找到可自动采样的组件 "${wanted.join(', ')}"。当前可采样组件：${[...new Set(available)].join(', ') || '（无）'}。若是必填 prop 无法自动合成，请通过 policy.samplePropsOverrides 或 propsVariants 提供。`), { code: 'ERR_INVALID_PARAMS' })
  }

  if (options.propsVariants && (options.component || (wanted && wanted.length === 1))) {
    const targetName = options.component || wanted[0]
    const mergedOverrides = { ...(policy.samplePropsOverrides || {}), [targetName]: options.propsVariants }
    policy = { ...policy, samplePropsOverrides: mergedOverrides }
    // 重新生成该组件计划以合并覆盖 propsVariants
    const replanned = loadProjectUiPlans(appRoot, policy)
    componentPlans = replanned.componentPlans.filter((p) => wanted.includes(p.componentName))
  }

  const scenarioOverrides = buildScenarioOverrides(options.platforms, options.appearances)
  return {
    ...generateComponentGallerySources({ componentPlans, appRoot, testDirAbs: outDirAbs, scenarioOverrides }),
    componentPlans,
    skippedComponents: plansAll.skipped.filter((s) => !wanted || wanted.includes(s.component)),
  }
}

export async function runComponentSampleAudit(args) {
  const appRoot = findManifestDir(args.path)
  const policy = { ...getDefaultPolicy(), ...(args.policy || {}) }
  const runId = `comp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
  const ws = createProbeWorkspace(appRoot, runId)
  const startedAt = Date.now()
  try {
    const bundle = buildSampleGalleryBundle(appRoot, ws.runDir, policy, args)
    const entryPath = ws.writeFile(bundle.entryFileName, bundle.entrySource)
    const testPath = ws.writeFile(bundle.testFileName, bundle.testSource)
    const run = await runTraceProbes({ appRoot, testFilesAbs: [testPath], timeoutMs: args.timeoutMs || 180_000 })

    const ev = evaluateProbeRun(run, { policy })
    // 组件样例审计范围内规则覆盖：只把组件样例可评的规则作为执行目标（移动端触摸、无障碍名称/不可见交互、部件、字号、对比度、溢出、焦点环）
    const sampleRuleScope = RUNTIME_RULE_IDS.filter((id) => id !== 'design/hover-no-layout-shift-and-real-diff' && id !== 'design/keyboard-avoidance-viewport' && id !== 'code/runtime-warn-view-text-and-style-keys' && getRuleById(id)?.mode !== 'proxy')
    const coverage = sampleRuleScope.map((rid) => {
      const evalCount = ev.evaluatedCounts.get(rid) || 0
      const violCount = ev.violationCounts.get(rid) || 0
      if (violCount > 0) return { ruleId: rid, status: 'violated', findingsCount: violCount, evaluatedSnapshots: evalCount }
      if (evalCount > 0) return { ruleId: rid, status: 'passed', findingsCount: 0, evaluatedSnapshots: evalCount }
      return { ruleId: rid, status: 'notCovered', findingsCount: 0, evaluatedSnapshots: 0, reason: explainRuntimeNotCovered(rid, { mode: 'fast', hasTsxEntry: true }) }
    })

    const findings = mergeAndSortFindings(ev.findings).map((f) => {
      const meta = getRuleById(f.ruleId)
      return { level: meta?.level || f.level, mode: meta?.mode || f.mode, guide: meta ? [meta.guide] : f.guide, title: meta?.title || f.title, ...f }
    })

    return {
      scope: 'component-samples',
      appRoot,
      componentFilter: args.component || null,
      ok: run.ok && findings.filter((f) => f.mode === 'auto' && f.severity === 'error').length === 0,
      elapsedMs: Date.now() - startedAt,
      componentsAudited: bundle.componentPlans.map((p) => ({ componentName: p.componentName, sourceRelPath: p.sourceRelPath, sampleCount: p.samples.length })),
      skippedComponents: bundle.skippedComponents,
      samplesFlatCount: bundle.samplesFlat.length,
      probeRun: { ok: run.ok, exitCode: run.exitCode, elapsedMs: run.elapsedMs, testFailures: run.testFailures, auditErrors: run.auditErrors },
      summary: {
        findingsTotal: findings.length,
        errors: findings.filter((f) => f.severity === 'error').length,
        warnings: findings.filter((f) => f.severity === 'warn').length,
        rulesPassed: coverage.filter((c) => c.status === 'passed').length,
        rulesViolated: coverage.filter((c) => c.status === 'violated').length,
        rulesNotCovered: coverage.filter((c) => c.status === 'notCovered').length,
      },
      coverage,
      ...(args.includeSource !== false ? { generatedTests: [{ fileName: bundle.entryFileName, source: bundle.entrySource }, { fileName: bundle.testFileName, source: bundle.testSource }] } : {}),
      findings: findings.slice(0, args.maxFindings || 200),
      totalFindingsBeforeCap: findings.length,
    }
  } finally {
    ws.cleanup()
  }
}
